import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

import { randomBytes } from 'node:crypto';
import { AuthChallenge } from '../auth/auth-challenge.entity.js';
import { IsNull, Like, MoreThan, QueryFailedError, Repository } from 'typeorm';
import { InjectRepository } from '@nestjs/typeorm';
import * as argon2 from 'argon2';
import { RegisterUserDto } from './dto/register-user.dto.js';
import { CreateUserDto } from './dto/create-user.dto.js';
import { UpdateUserDto } from './dto/update-user.dto.js';
import { ChangePasswordDto } from './dto/change-password.dto.js';
import { UpdateProfileDto } from './dto/update-profile.dto.js';
import { UserNotices } from './user-notices.service.js';
import { User } from './entities/user.entity.js';
import { Role } from '../roles/entities/role.entity.js';
import { UserRole } from '../user-roles/entities/user-role.entity.js';
import { PaginationQueryDto } from '../common/dto/pagination-query.dto/pagination-query.dto.js';
import { AuditLogger, type AuditChanges } from '../common/audit/audit.service.js';
import { RoleConflicts } from '../common/security/role-conflicts.js';
import { RefreshToken } from '../auth/refresh-token.entity.js';
import { assertPasswordPolicy } from '../common/security/password-policy.js';

/*
 * Intentos fallidos consecutivos antes
 * del primer bloqueo de la cuenta.
 */
export const MAX_FAILED_LOGINS = 5;

/*
 * CWE-204: respuesta idéntica del registro
 * público, se cree o no la cuenta.
 */
export const REGISTER_MESSAGE = 'Si los datos son válidos, recibirás un correo de confirmación.';

export const DUPLICATE_REGISTRATION_NOTICE = 'Alguien intentó registrarse con tus datos';

/*
 * Cédula, correo o teléfono ya registrados.
 * El registro público la traduce a la
 * respuesta genérica; el alta por
 * administrador conserva el 409.
 */
export class DuplicateUserException extends ConflictException {}

function isUniqueViolation(error: unknown): boolean {
  if (!(error instanceof QueryFailedError)) {
    return false;
  }

  const driverError = error.driverError as {
    code?: string;
  };

  return driverError?.code === '23505';
}

function usernameBase(nombres: string, apellidos: string): string {
  const words = (value: string) => value.trim().split(/\s+/)
    .map(word => word.normalize('NFKD').toLowerCase().replace(/[^a-z]/g, ''))
    .filter(Boolean);
  const [firstName] = words(nombres);
  const [firstSurname, secondSurname] = words(apellidos);
  if (!firstName || !firstSurname) {
    throw new BadRequestException('Ingresa nombres y apellidos válidos para generar el usuario');
  }
  return `${firstName}.${firstSurname}${secondSurname?.[0] ?? ''}`.slice(0, 50);
}

async function availableUsername(users: Repository<User>, base: string): Promise<string> {
  const taken = await users.find({
    where: { username: Like(`${base.slice(0, 40)}%`) },
    select: { username: true },
    withDeleted: true,
  });
  const used = new Set(taken.map(user => user.username));
  let username = base;
  for (let number = 1; used.has(username); number++) {
    const suffix = String(number);
    username = base.slice(0, 50 - suffix.length) + suffix;
  }
  return username;
}

@Injectable()
export class UsersService {
  constructor(
    @InjectRepository(User)
    private readonly usersRepository: Repository<User>,
    private readonly notices: UserNotices,
    private readonly audit: AuditLogger,
    private readonly roleConflicts: RoleConflicts,
  ) {}

  /*
   * CWE-204 (enumeración de cuentas): si la
   * cédula, el correo o el teléfono ya existen
   * se responde exactamente lo mismo que en un
   * alta correcta y se avisa al titular de la
   * cuenta existente. El hash argon2 se calcula
   * en ambos caminos (tiempos similares).
   */
  async register({ password, confirmPassword, ...data }: RegisterUserDto) {
    if (password !== confirmPassword) throw new BadRequestException('Las contraseñas no coinciden');
    assertPasswordPolicy(password, data);
    try {
      const user = await this.persistNewUser(data, password, { rol: 'CLIENTE' });
      this.audit.log({ action: 'user.register', resource: 'user', resourceId: user.id, actorId: user.id });
    } catch (error) {
      if (!(error instanceof DuplicateUserException)) throw error;
      await this.notifyDuplicateRegistration(data);
      this.audit.log({ action: 'user.register', resource: 'user', actorId: null, outcome: 'failure', details: { reason: 'duplicate' } });
    }
    return { message: REGISTER_MESSAGE };
  }

  /*
   * Aviso al titular de cada cuenta que
   * coincide (sin revelar nada al solicitante).
   */
  async notifyDuplicateRegistration(data: Partial<Pick<User, 'cedula' | 'email' | 'telefono'>>): Promise<void> {
    const where = (['cedula', 'email', 'telefono'] as const)
      .filter(key => data[key])
      .map(key => ({ [key]: data[key], fechaEliminacion: IsNull() }));
    if (!where.length) return;
    await this.usersRepository.manager.transaction(async manager => {
      const existing = await manager.getRepository(User).find({ where, select: { id: true, email: true } });
      for (const email of new Set(existing.map(user => user.email))) {
        await this.notices.enqueue(manager, email, DUPLICATE_REGISTRATION_NOTICE);
      }
    });
  }

  /*
   * CWE-1393: la contraseña inicial la define
   * el administrador (nunca la cédula) y la
   * cuenta queda marcada para cambiarla en el
   * primer acceso.
   */
  async create({ roleId, password, ...data }: CreateUserDto): Promise<User> {
    assertPasswordPolicy(password, data);
    const user = await this.persistNewUser(data, password, roleId ? { id: roleId } : undefined, undefined, {
      mustChangePassword: true,
    });
    this.audit.log({
      action: 'user.create', resource: 'user', resourceId: user.id,
      details: { roleId: roleId ?? null, estado: user.estado, mustChangePassword: true },
    });
    return user;
  }

  registerWithGoogle(data: Omit<CreateUserDto, 'roleId' | 'estado' | 'password'>, sub: string, ticket: string) {
    return this.persistNewUser(data, randomBytes(48).toString('base64url'), { rol: 'CLIENTE' }, { sub, ticket });
  }

  private async persistNewUser(
    data: Omit<CreateUserDto, 'roleId' | 'password'>,
    password: string,
    roleFilter?: { id: string } | { rol: string },
    google?: { sub: string; ticket: string },
    options: { mustChangePassword?: boolean } = {},
  ): Promise<User> {
    const base = usernameBase(data.nombres, data.apellidos);
    const passwordHash = await argon2.hash(password, { type: argon2.argon2id });

    for (;;) {
      try {
        return await this.usersRepository.manager.transaction(async manager => {
          const role = roleFilter ? await manager.findOne(Role, {
            where: { ...roleFilter, estado: true },
            lock: { mode: 'pessimistic_read' },
          }) : null;
          if (roleFilter && !role) {
            if ('rol' in roleFilter) throw new ServiceUnavailableException('El registro no está disponible en este momento');
            throw new NotFoundException('Rol activo no encontrado');
          }
          if (google) {
            const consumed = await manager.delete(AuthChallenge, {
              id: google.ticket, kind: 'google-login', expiresAt: MoreThan(new Date()), attempts: MoreThan(0),
            });
            if (!consumed.affected) throw new UnauthorizedException('La verificación con Google ha expirado');
          }
          const users = manager.getRepository(User);
          const username = await availableUsername(users, base);
          /*
           * La política también prohíbe usar el
           * nombre de usuario generado.
           */
          if (!google) assertPasswordPolicy(password, { username });
          const { id } = await users.save(users.create({
            ...data, username, passwordHash, googleSub: google?.sub, mustChangePassword: options.mustChangePassword ?? false,
          }));
          if (role) {
            /*
             * Separación de funciones: se valida en la
             * aplicación y el trigger lo vuelve a validar.
             */
            await this.roleConflicts.assertCompatible(manager, id, role.id);
            await manager.insert(UserRole, { userId: id, roleId: role.id })
              .catch((error: unknown) => this.roleConflicts.rethrow(error, id, role.id));
          }
          await this.notices.enqueue(manager, data.email, `${google ? 'Cuenta creada con Google' : 'Cuenta creada'}. Tu usuario es ${username}`);
          return users.findOneOrFail({ where: { id }, relations: { userRoles: { role: true } } });
        });
      } catch (error) {
        if (error instanceof QueryFailedError &&
          (error.driverError as { constraint?: string }).constraint === 'UQ_users_username') continue;
        if (isUniqueViolation(error)) {
          throw new DuplicateUserException('Los datos del usuario entran en conflicto con un registro existente');
        }
        throw error;
      }
    }
  }

  async previewUsername(nombres: string, apellidos: string) {
    return { username: await availableUsername(this.usersRepository, usernameBase(nombres, apellidos)) };
  }

  async getProfile(id: string) {
    const user = await this.usersRepository.createQueryBuilder('usuario')
      .select(['usuario.username', 'usuario.nombres', 'usuario.apellidos', 'usuario.email',
        'usuario.telefono', 'usuario.fechaNacimiento', 'usuario.avatar'])
      .where('usuario.id = :id AND usuario.estado = TRUE', { id })
      .getOne();
    if (!user) throw new NotFoundException('Usuario no encontrado');
    const { username, nombres, apellidos, email, telefono, fechaNacimiento, avatar } = user;
    return { username, nombres, apellidos, email, telefono, fechaNacimiento, avatar };
  }

  async getAvatar(id: string) {
    const user = await this.usersRepository.createQueryBuilder('usuario')
      .select(['usuario.id', 'usuario.avatar'])
      .where('usuario.id = :id', { id })
      .getOne();
    if (!user) throw new NotFoundException('Usuario no encontrado');
    return { avatar: user.avatar };
  }

  /*
   * CWE-620 (cambio de correo sin verificar):
   * cambiar correo o teléfono exige la
   * contraseña actual; un fallo cuenta para el
   * bloqueo por intentos. Cambiar el correo
   * invalida todas las sesiones (tokenVersion
   * y refresh tokens).
   * CWE-223: todo cambio queda auditado como
   * user.profile.update (sin valores secretos).
   */
  async updateProfile(id: string, { currentPassword, ...dto }: UpdateProfileDto) {
    let audited: AuditChanges = {};
    let emailChanged = false;
    try {
      const outcome = await this.usersRepository.manager.transaction(async manager => {
        const users = manager.getRepository(User);
        const user = await users.createQueryBuilder('user')
          .addSelect(['user.avatar', 'user.passwordHash', 'user.lockedUntil'])
          .where('user.id = :id AND user.estado = TRUE', { id }).setLock('pessimistic_write').getOne();
        if (!user) throw new NotFoundException('Usuario no encontrado');
        const changes = Object.entries(dto).filter(([key, value]) => value !== undefined && user[key as keyof User] !== value);
        if (!changes.length) return 'unchanged' as const;
        const values = Object.fromEntries(changes) as Omit<UpdateProfileDto, 'currentPassword'>;
        emailChanged = values.email !== undefined && values.email !== user.email;
        const sensitive = emailChanged || (values.telefono !== undefined && values.telefono !== user.telefono);
        if (sensitive) {
          if (!currentPassword) {
            throw new BadRequestException('Ingresa tu contraseña actual para cambiar el correo o el teléfono');
          }
          const locked = !!user.lockedUntil && user.lockedUntil.getTime() > Date.now();
          if (locked || !(await argon2.verify(user.passwordHash, currentPassword))) return 'wrong-password' as const;
        }
        audited = this.audit.diff(user, values);
        await users.update(id, emailChanged ? { ...values, tokenVersion: () => '"token_version" + 1' } : values);
        if (emailChanged) {
          await manager.update(RefreshToken, { userId: id, revokedAt: IsNull() }, { revokedAt: new Date() });
        }
        const event = emailChanged ? 'Correo de la cuenta actualizado' : 'Perfil actualizado';
        await this.notices.enqueue(manager, user.email, event);
        if (emailChanged && values.email) await this.notices.enqueue(manager, values.email, event);
        return 'updated' as const;
      });
      if (outcome === 'wrong-password') {
        /*
         * Fuera de la transacción: el contador
         * de intentos debe persistir.
         */
        const state = await this.registerFailedLogin(id);
        this.audit.log({
          action: 'user.profile.update', resource: 'user', resourceId: id, actorId: id, outcome: 'failure',
          details: { reason: 'invalid-current-password', failedAttempts: state?.attempts ?? null },
        });
        throw new UnauthorizedException('Contraseña actual incorrecta');
      }
      if (outcome === 'updated') {
        this.audit.log({
          action: 'user.profile.update', resource: 'user', resourceId: id, actorId: id,
          changes: audited, details: { sessionsRevoked: emailChanged },
        });
      }
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('El correo o teléfono ya está en uso');
      throw error;
    }
    const profile = await this.getProfile(id);
    return emailChanged ? { ...profile, reauthenticationRequired: true } : profile;
  }

  async findAll(pagination: PaginationQueryDto) {
    const { page, limit } = pagination;

    const [data, total] = await this.usersRepository.findAndCount({
      relations: {
        userRoles: {
          role: true,
        },
      },

      skip: (page - 1) * limit,

      take: limit,

      order: {
        fechaCreacion: 'DESC',
      },
    });

    return {
      data,

      meta: {
        page,
        limit,
        total,

        totalPages: Math.ceil(total / limit),
      },
    };
  }

  /*
   * Listado mínimo para sincronizar users_ref en Order Service:
   * incluye eliminados lógicos (estado=false), orden estable por id
   * y solo id/username/estado (sin datos personales).
   */
  async findReferences(page: number, limit: number) {
    const [users, total] = await this.usersRepository.findAndCount({
      withDeleted: true,

      select: {
        id: true,
        username: true,
        estado: true,
        fechaEliminacion: true,
      },

      order: {
        id: 'ASC',
      },

      skip: (page - 1) * limit,

      take: limit,
    });

    return {
      items: users.map(user => ({
        id: user.id,
        username: user.username,
        estado: user.estado && user.fechaEliminacion == null,
      })),
      total,
      page,
      limit,
    };
  }

  async findOne(id: string): Promise<User> {
    const user = await this.usersRepository.findOne({
      where: {
        id,
      },

      relations: {
        userRoles: {
          role: true,
        },
      },
    });

    if (!user) {
      throw new NotFoundException('Usuario no encontrado');
    }
    return user;
  }

  async findByCedula(cedula: string): Promise<User> {
    const user = await this.usersRepository.findOne({
      where: {
        cedula,
      },

      relations: {
        userRoles: {
          role: true,
        },
      },
    });

    if (!user) {
      throw new NotFoundException('Usuario no encontrado');
    }

    return user;
  }

  async exists(id: string): Promise<boolean> {
    return this.usersRepository.exists({
      where: {
        id,
      },
    });
  }

  async update(id: string, dto: UpdateUserDto): Promise<User> {
    try {
      let audited: AuditChanges = {};
      await this.usersRepository.manager.transaction(async manager => {
        const users = manager.getRepository(User);
        const user = await users.findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
        if (!user) throw new NotFoundException('Usuario no encontrado');
        const changes = Object.entries(dto).filter(([key, value]) => value !== undefined && user[key as keyof User] !== value);
        if (!changes.length) return;
        audited = this.audit.diff(user, Object.fromEntries(changes));
        await users.update(id, Object.fromEntries(changes) as UpdateUserDto);
        const event = dto.estado !== undefined && dto.estado !== user.estado
          ? (dto.estado ? 'Cuenta activada' : 'Cuenta desactivada')
          : dto.email && dto.email !== user.email ? 'Correo de la cuenta actualizado' : 'Datos de la cuenta actualizados';
        await this.notices.enqueue(manager, user.email, event);
        if (dto.email && dto.email !== user.email) await this.notices.enqueue(manager, dto.email, 'Correo de la cuenta actualizado');
      });
      if (Object.keys(audited).length) {
        this.audit.log({ action: 'user.update', resource: 'user', resourceId: id, changes: audited });
      }
      return this.findOne(id);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException(
          'Los datos del usuario entran en conflicto con un registro existente',
        );
      }
      throw error;
    }
  }

  async changePassword(id: string, { currentPassword, password, confirmPassword }: ChangePasswordDto): Promise<void> {
    if (password !== confirmPassword) throw new BadRequestException('Las contraseñas no coinciden');
    if (password === currentPassword) throw new BadRequestException('La nueva contraseña debe ser diferente');

    const user = await this.usersRepository.createQueryBuilder('usuario')
      .addSelect('usuario.passwordHash')
      .where('usuario.id = :id AND usuario.estado = TRUE', { id })
      .getOne();
    if (!user || !(await argon2.verify(user.passwordHash, currentPassword))) {
      throw new BadRequestException('La contraseña actual es incorrecta');
    }
    assertPasswordPolicy(password, user);

    const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
    await this.usersRepository.manager.transaction(async manager => {
      const result = await manager.update(User,
        { id, estado: true, fechaEliminacion: IsNull(), passwordHash: user.passwordHash, email: user.email },
        { passwordHash, mustChangePassword: false, tokenVersion: () => '"token_version" + 1' },
      );
      if (!result.affected) throw new ConflictException('La cuenta cambió durante la operación. Intenta nuevamente.');
      await this.notices.enqueue(manager, user.email, 'Contraseña modificada');
    });
    this.audit.log({ action: 'user.password.change', resource: 'user', resourceId: id, actorId: id });
  }

  async remove(id: string): Promise<void> {
    await this.usersRepository.manager.transaction(async manager => {
      const users = manager.getRepository(User);
      const user = await users.findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
      if (!user) throw new NotFoundException('Usuario no encontrado');
      await users.softDelete(id);
      await this.notices.enqueue(manager, user.email, 'Cuenta eliminada');
    });
    this.audit.log({ action: 'user.delete', resource: 'user', resourceId: id });
  }

  async findForAuthentication(identifier: string): Promise<User | null> {
    const normalized = identifier.trim().toLowerCase();

    return (
      this.usersRepository
        .createQueryBuilder('user')

        /*
         * passwordHash tiene:
         *
         * select: false
         *
         * por eso se solicita explícitamente.
         */
        .addSelect('user.passwordHash')

        /*
         * Estado del bloqueo por cuenta.
         */
        .addSelect(['user.failedLoginAttempts', 'user.lockedUntil'])

        .where(
          `
        (
          LOWER(user.username) = :identifier
          OR
          LOWER(user.email) = :identifier
        )
      `,
          {
            identifier: normalized,
          },
        )

        .andWhere('user.estado = :estado', {
          estado: true,
        })

        .andWhere('user.fechaEliminacion IS NULL')

        .getOne()
    );
  }

  async findActiveWithRoles(id: string): Promise<User | null> {
    return this.usersRepository
      .createQueryBuilder('user')

      .leftJoinAndSelect(
        'user.userRoles',
        'userRole',
        `
        userRole.estado = :userRoleActive
      `,
        {
          userRoleActive: true,
        },
      )

      .leftJoinAndSelect(
        'userRole.role',
        'role',
        `
        role.estado = :roleActive
        AND role.fechaEliminacion IS NULL
      `,
        {
          roleActive: true,
        },
      )

      .where('user.id = :id', {
        id,
      })

      .andWhere('user.estado = :userActive', {
        userActive: true,
      })

      .andWhere('user.fechaEliminacion IS NULL')

      .getOne();
  }

  /*
   * Registra un intento fallido de forma atómica
   * (un solo UPDATE, sin carreras entre peticiones
   * concurrentes). Desde el 5.º intento bloquea la
   * cuenta min(30 min, 1 min * 2^(intentos - 5)).
   * El exponente se acota para evitar desbordes.
   */
  async registerFailedLogin(userId: string): Promise<{ attempts: number; lockedUntil: Date | null } | null> {
    const [rows] = (await this.usersRepository.query(
      `UPDATE "users"
          SET "failed_login_attempts" = "failed_login_attempts" + 1,
              "locked_until" = CASE
                WHEN "failed_login_attempts" + 1 >= $2
                THEN NOW() + LEAST(
                  INTERVAL '30 minutes',
                  INTERVAL '1 minute' * POWER(2, LEAST("failed_login_attempts" + 1 - $2, 5))
                )
                ELSE "locked_until"
              END
        WHERE "id" = $1
        RETURNING "failed_login_attempts" AS "attempts", "locked_until" AS "lockedUntil"`,
      [userId, MAX_FAILED_LOGINS],
    )) as [Array<{ attempts: number; lockedUntil: Date | null }>, number];

    return rows?.[0] ?? null;
  }

  /*
   * Contraseña correcta: reinicia el contador
   * y elimina el bloqueo.
   */
  async clearFailedLogins(userId: string): Promise<void> {
    await this.usersRepository.query(
      `UPDATE "users"
          SET "failed_login_attempts" = 0, "locked_until" = NULL
        WHERE "id" = $1 AND ("failed_login_attempts" <> 0 OR "locked_until" IS NOT NULL)`,
      [userId],
    );
  }

  async incrementTokenVersion(userId: string): Promise<void> {
    const result = await this.usersRepository.increment(
      {
        id: userId,

        estado: true,

        fechaEliminacion: IsNull(),
      },
      'tokenVersion',
      1,
    );

    if (!result.affected) {
      throw new NotFoundException('Usuario no encontrado');
    }
  }
}
