import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { InjectRepository } from '@nestjs/typeorm';

import { EntityManager, QueryFailedError, Repository } from 'typeorm';

import { RolesService } from '../roles/roles.service.js';

import { UsersService } from '../users/users.service.js';

import { UpdateUserRoleDto } from './dto/update-user-role.dto.js';
import { CreateUserRoleDto } from './dto/create-user-role.dto.js';

import { User } from '../users/entities/user.entity.js';
import { UserNotices } from '../users/user-notices.service.js';
import { UserRole } from './entities/user-role.entity.js';
import { AuditLogger } from '../common/audit/audit.service.js';
import { RoleConflicts, isSodViolation } from '../common/security/role-conflicts.js';

@Injectable()
export class UserRolesService {
  constructor(
    @InjectRepository(UserRole)
    private readonly userRolesRepository: Repository<UserRole>,

    private readonly usersService: UsersService,

    private readonly rolesService: RolesService,
    private readonly notices: UserNotices,
    private readonly audit: AuditLogger,
    private readonly roleConflicts: RoleConflicts,
  ) {}

  async create(dto: CreateUserRoleDto) {
    const [userExists, roleExists] = await Promise.all([
      this.usersService.exists(dto.userId),

      this.rolesService.exists(dto.roleId),
    ]);

    if (!userExists) {
      throw new NotFoundException('Usuario no encontrado');
    }

    if (!roleExists) {
      throw new NotFoundException('Rol no encontrado');
    }

    const relation = this.userRolesRepository.create(dto);

    try {
      const created = await this.userRolesRepository.manager.transaction(async manager => {
        const email = await this.userEmail(manager, dto.userId);
        /*
         * Separación de funciones (capa de aplicación);
         * el trigger de PostgreSQL es la segunda barrera.
         */
        await this.roleConflicts.assertCompatible(manager, dto.userId, dto.roleId);
        await manager.insert(UserRole, relation);
        await this.notices.enqueue(manager, email, 'Rol asignado a tu cuenta');
        return manager.findOneByOrFail(UserRole, { userId: dto.userId, roleId: dto.roleId });
      });
      this.audit.log({
        action: 'user-role.create', resource: 'user-role', resourceId: `${dto.userId}:${dto.roleId}`,
        changes: this.audit.diff({}, { roleId: created.roleId, estado: created.estado }),
      });
      return created;
    } catch (error) {
      if (isSodViolation(error)) this.roleConflicts.rethrow(error, dto.userId, dto.roleId);
      if (
        error instanceof QueryFailedError &&
        (
          error.driverError as {
            code?: string;
          }
        )?.code === '23505'
      ) {
        throw new ConflictException('El usuario ya posee este rol');
      }

      throw error;
    }
  }

  async findByUser(userId: string) {
    const exists = await this.usersService.exists(userId);

    if (!exists) {
      throw new NotFoundException('Usuario no encontrado');
    }

    return this.userRolesRepository.find({
      where: {
        userId,
      },

      relations: {
        role: true,
      },

      order: {
        fechaAsignacion: 'DESC',
      },
    });
  }

  async update(userId: string, roleId: string, dto: UpdateUserRoleDto): Promise<void> {
    if (!(await this.rolesService.exists(dto.roleId))) {
      throw new NotFoundException('Rol no encontrado');
    }
    try {
      const changes = await this.userRolesRepository.manager.transaction(async manager => {
        const email = await this.userEmail(manager, userId);
        const previous = await manager.findOneBy(UserRole, { userId, roleId });
        if (!previous) throw new NotFoundException('La asignación usuario-rol no existe');
        if (previous.roleId === dto.roleId && previous.estado === dto.estado) return null;
        /*
         * Activar o cambiar a un rol incompatible
         * (incluye reactivar una asignación).
         */
        if (dto.estado) await this.roleConflicts.assertCompatible(manager, userId, dto.roleId, roleId);
        await manager.update(UserRole, { userId, roleId }, dto);
        await this.notices.enqueue(manager, email, 'Asignación de rol actualizada');
        return this.audit.diff(previous, { roleId: dto.roleId, estado: dto.estado });
      });
      if (changes) {
        this.audit.log({ action: 'user-role.update', resource: 'user-role', resourceId: `${userId}:${roleId}`, changes });
      }
    } catch (error) {
      if (isSodViolation(error)) this.roleConflicts.rethrow(error, userId, dto.roleId);
      if (error instanceof QueryFailedError && (error.driverError as { code?: string }).code === '23505') {
        throw new ConflictException('El usuario ya posee este rol');
      }
      throw error;
    }
  }

  async remove(userId: string, roleId: string): Promise<void> {
    await this.userRolesRepository.manager.transaction(async manager => {
      const email = await this.userEmail(manager, userId);
      const result = await manager.delete(UserRole, { userId, roleId });
      if (!result.affected) throw new NotFoundException('La asignación usuario-rol no existe');
      await this.notices.enqueue(manager, email, 'Rol retirado de tu cuenta');
    });
    this.audit.log({ action: 'user-role.delete', resource: 'user-role', resourceId: `${userId}:${roleId}` });
  }

  private async userEmail(manager: EntityManager, userId: string) {
    const user = await manager.findOne(User, { where: { id: userId }, lock: { mode: 'pessimistic_write' } });
    if (!user) throw new NotFoundException('Usuario no encontrado');
    return user.email;
  }
}
