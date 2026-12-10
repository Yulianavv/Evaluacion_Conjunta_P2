import {
  ConflictException,
  Logger,
} from '@nestjs/common';

import {
  NestFactory,
} from '@nestjs/core';

import * as argon2 from 'argon2';
import { config as loadEnv } from 'dotenv';
import { seedAdministracion } from './seed-administracion.js';

import {
  DataSource,
  EntityManager,
  Repository,
} from 'typeorm';

import {
  User,
} from '../users/entities/user.entity.js';

import {
  Role,
} from '../roles/entities/role.entity.js';

import {
  UserRole,
} from '../user-roles/entities/user-role.entity.js';

import {
  RoleConflicts,
  conflictingRoles,
} from '../common/security/role-conflicts.js';

const logger =
  new Logger('DatabaseSeed');

/*
 * ============================================================
 * ROLES
 * ============================================================
 */

const rolesSeed = [
  'ADMIN',
  'CLIENTE',
  'OPERADOR',
] as const;

type SeedRole = (typeof rolesSeed)[number];

/*
 * ============================================================
 * USUARIOS
 * ============================================================
 *
 * Ningún usuario combina roles incompatibles
 * (ver ROLE_CONFLICTS): CLIENTE nunca junto a
 * OPERADOR ni a ADMIN.
 *
 * La contraseña NO está en el código: se toma
 * de SEED_USERS_PASSWORD.
 */

interface SeedUser {
  cedula: string;
  nombres: string;
  apellidos: string;
  fechaNacimiento: string;
  username: string;
  email: string;
  telefono: string;
  estado: boolean;
  roles: readonly SeedRole[];
}

const usersSeed: readonly SeedUser[] = [

  {
    cedula: '1712345675',
    nombres: 'Juan Carlos',
    apellidos: 'Pérez López',
    fechaNacimiento: '1990-05-15',
    username: 'jperez',
    email: 'jperez@example.com',
    telefono: '0991000001',
    estado: true,
    roles: ['ADMIN'],
  },

  {
    cedula: '1723456784',
    nombres: 'María Fernanda',
    apellidos: 'Gómez Ruiz',
    fechaNacimiento: '1992-08-20',
    username: 'mgomez',
    email: 'mgomez@example.com',
    telefono: '0991000002',
    estado: true,
    roles: ['CLIENTE'],
  },

  {
    cedula: '0503495350',
    nombres: 'Carlos Andrés',
    apellidos: 'Vega Torres',
    fechaNacimiento: '1988-11-10',
    username: 'cvega',
    email: 'cvega@example.com',
    telefono: '0991000003',
    estado: true,
    /*
     * Antes tenía CLIENTE + OPERADOR
     * (violaba la separación de funciones).
     */
    roles: ['OPERADOR'],
  },

  {
    cedula: '1102345673',
    nombres: 'Ana Lucía',
    apellidos: 'Mendoza Silva',
    fechaNacimiento: '1995-03-25',
    username: 'amendoza',
    email: 'amendoza@example.com',
    telefono: '0991000004',
    estado: true,
    roles: ['OPERADOR'],
  },

  {
    cedula: '0912345675',
    nombres: 'Luis Alberto',
    apellidos: 'Castro Molina',
    fechaNacimiento: '1998-07-12',
    username: 'lcastro',
    email: 'lcastro@example.com',
    telefono: '0991000005',
    estado: true,
    roles: ['CLIENTE'],
  },

];

/*
 * ============================================================
 * PRECONDICIONES
 * ============================================================
 */

function seedPassword(): string | null {

  /*
   * Los usuarios demo nunca se crean en
   * producción: comparten contraseña. Sin
   * NODE_ENV explícito se asume producción
   * (igual que env.schema.ts). En producción
   * el seed solo crea el esquema, el trigger
   * y los roles base.
   */
  if (
    (process.env.NODE_ENV ?? 'production') === 'production'
  ) {

    logger.warn(
      'NODE_ENV=production: se crea el esquema y los roles, sin usuarios de demostración',
    );

    return null;
  }

  const password =
    process.env.SEED_USERS_PASSWORD;

  if (
    !password ||
    password.length < 12 ||
    password.length > 128
  ) {

    throw new Error(
      'Configura SEED_USERS_PASSWORD (entre 12 y 128 caracteres) para ejecutar el seed',
    );
  }

  /*
   * La definición del propio seed también
   * debe respetar la separación de funciones.
   */
  for (
    const data
    of usersSeed
  ) {

    const conflict =
      data.roles.find(
        (role) =>
          conflictingRoles(role).some(
            (other) =>
              (data.roles as readonly string[]).includes(other),
          ),
      );

    if (
      conflict
    ) {

      throw new Error(
        `El seed define roles incompatibles para ${data.username}`,
      );
    }
  }

  return password;
}

/*
 * ============================================================
 * CREAR O RECUPERAR ROL
 * ============================================================
 */

async function createOrGetRole(
  repository: Repository<Role>,
  roleName: string,
): Promise<Role | null> {

  const existingRole =
    await repository.findOne({

      where: {
        rol: roleName,
      },

      /*
       * También busca roles eliminados
       * mediante soft delete.
       */
      withDeleted: true,
    });

  /*
   * Si ya existe se reutiliza tal cual:
   * NO se restaura ni se reactiva lo que
   * un administrador eliminó o desactivó.
   */
  if (existingRole) {

    if (
      existingRole.fechaEliminacion
    ) {

      logger.warn(
        `Rol ${roleName} eliminado por un administrador; no se restaura`,
      );

      return null;
    }

    if (
      !existingRole.estado
    ) {

      logger.warn(
        `Rol ${roleName} desactivado; se conserva su estado`,
      );
    }

    return existingRole;
  }

  /*
   * Si no existe, lo creamos.
   */
  logger.log(
    `Creando rol: ${roleName}`,
  );

  return repository.save(
    repository.create({

      rol: roleName,

      estado: true,
    }),
  );
}

/*
 * ============================================================
 * BUSCAR USUARIO POR CAMPOS ÚNICOS
 * ============================================================
 */

async function findExistingUser(
  repository: Repository<User>,
  data: SeedUser,
): Promise<User | null> {

  /*
   * La entidad User tiene índices únicos en:
   *
   * cedula
   * username
   * email
   * telefono
   *
   * Por eso debemos revisar TODOS.
   */
  const users =
    await repository.find({

      where: [
        { cedula: data.cedula },
        { username: data.username },
        { email: data.email },
        { telefono: data.telefono },
      ],

      /*
       * Incluimos usuarios eliminados
       * lógicamente porque sus valores
       * UNIQUE siguen existiendo en PostgreSQL.
       */
      withDeleted: true,
    });

  if (
    users.length === 0
  ) {

    return null;
  }

  /*
   * Si distintos campos pertenecen a
   * usuarios diferentes hay un conflicto
   * real: no se modifica ninguno.
   *
   * Solo se registran IDs (sin datos
   * personales).
   */
  const uniqueIds =
    new Set(
      users.map(
        (user) =>
          user.id,
      ),
    );

  if (
    uniqueIds.size > 1
  ) {

    throw new Error(
      [
        'Existen varios usuarios que coinciden',
        'con diferentes campos únicos.',
        `Usuario seed: ${data.username}.`,
        `IDs: ${[...uniqueIds].join(', ')}`,
      ].join(' '),
    );
  }

  return users[0];
}

/*
 * ============================================================
 * CREAR USUARIO (SOLO SI FALTA)
 * ============================================================
 */

async function createUserIfMissing(
  repository: Repository<User>,
  data: SeedUser,
  password: string,
): Promise<{ user: User; created: boolean } | null> {

  const existing =
    await findExistingUser(
      repository,
      data,
    );

  /*
   * Usuario existente: NO se cambia su
   * contraseña ni sus datos, y si un
   * administrador lo eliminó no se restaura.
   */
  if (existing) {

    if (
      existing.fechaEliminacion
    ) {

      logger.warn(
        `Usuario ${data.username} eliminado por un administrador; no se restaura`,
      );

      return null;
    }

    logger.log(
      `Usuario existente, sin cambios: ${existing.username}`,
    );

    return {
      user: existing,
      created: false,
    };
  }

  logger.log(
    `Creando usuario: ${data.username}`,
  );

  /*
   * Password nunca se almacena directamente.
   */
  const passwordHash =
    await argon2.hash(
      password,
      {
        type:
          argon2.argon2id,
      },
    );

  const { roles: _roles, ...profile } =
    data;

  const user =
    await repository.save(
      repository.create({
        ...profile,
        passwordHash,
        demoSeedAccount: true,
      }),
    );

  return {
    user,
    created: true,
  };
}

/*
 * ============================================================
 * CORREGIR ASIGNACIONES PREVIAS INCOMPATIBLES
 * ============================================================
 *
 * Datos sembrados por versiones anteriores
 * (p. ej. cvega con CLIENTE + OPERADOR): se
 * desactiva el rol activo que choca con los
 * roles definidos para ese usuario del seed.
 */

async function deactivateLegacyConflicts(
  manager: EntityManager,
  user: User,
  data: SeedUser,
): Promise<void> {

  const active =
    await manager.find(UserRole, {
      where: {
        userId: user.id,
        estado: true,
      },
      relations: {
        role: true,
      },
      withDeleted: true,
    });

  for (
    const relation
    of active
  ) {

    const roleName =
      relation.role.rol.toUpperCase();

    if (
      (data.roles as readonly string[]).includes(roleName)
    ) {

      continue;
    }

    const clashes =
      conflictingRoles(roleName).some(
        (other) =>
          (data.roles as readonly string[]).includes(other),
      );

    if (
      clashes
    ) {

      await manager.update(
        UserRole,
        {
          userId: user.id,
          roleId: relation.roleId,
        },
        {
          estado: false,
        },
      );

      logger.warn(
        `Rol ${roleName} desactivado para ${user.username}: separación de funciones`,
      );
    }
  }
}

/*
 * ============================================================
 * ASIGNAR ROL AL USUARIO
 * ============================================================
 */

async function assignRole(
  manager: EntityManager,
  roleConflicts: RoleConflicts,
  user: User,
  role: Role,
): Promise<void> {

  /*
   * PK: user_id + role_id
   */
  const existingRelation =
    await manager.findOne(UserRole, {
      where: {
        userId: user.id,
        roleId: role.id,
      },
    });

  /*
   * Si existe no se toca: una asignación
   * desactivada por un administrador NO
   * se reactiva.
   */
  if (
    existingRelation
  ) {

    logger.log(
      existingRelation.estado
        ? `Rol ${role.rol} ya asignado a ${user.username}`
        : `Rol ${role.rol} desactivado para ${user.username}; no se reactiva`,
    );

    return;
  }

  /*
   * Misma validación de separación de
   * funciones que la API (y el trigger
   * de PostgreSQL como segunda barrera).
   */
  await roleConflicts.assertCompatible(
    manager,
    user.id,
    role.id,
  );

  await manager
    .insert(UserRole, {
      userId: user.id,
      roleId: role.id,
      estado: true,
    })
    .catch((error: unknown) =>
      roleConflicts.rethrow(error, user.id, role.id),
    );

  logger.log(
    `Rol ${role.rol} asignado a ${user.username}`,
  );
}

/*
 * ============================================================
 * FUNCIÓN PRINCIPAL DEL SEED
 * ============================================================
 */

async function seed(): Promise<void> {

  /*
   * Mismo .env que usa ConfigModule; las
   * variables ya definidas en el entorno
   * tienen prioridad.
   */
  /*
   * CWE-250: el seed es el único proceso que
   * crea o actualiza el esquema (tablas,
   * extensión uuid y trigger de separación de
   * funciones). Se ejecuta con el rol dueño;
   * la API corre después con un rol solo DML.
   * Se fija antes de cargar .env para que un
   * DB_SYNCHRONIZE=false del .env de la API no
   * lo desactive; solo una variable de entorno
   * explícita puede hacerlo.
   */
  process.env.DB_SYNCHRONIZE ??= 'true';

  loadEnv({ quiet: true });

  let password: string | null;

  try {

    password =
      seedPassword();

  } catch (
    error: unknown
  ) {

    logger.error(
      error instanceof Error
        ? error.message
        : String(error),
    );

    process.exitCode =
      1;

    return;
  }

  /*
   * createApplicationContext()
   *
   * Levanta NestJS pero NO levanta
   * el servidor HTTP. Reutiliza AppModule,
   * ConfigModule, TypeOrmModule y el
   * trigger de separación de funciones.
   */
  /*
   * Import dinámico: ConfigModule.forRoot lee y
   * valida process.env al evaluar app.module,
   * así que debe cargarse después de fijar
   * DB_SYNCHRONIZE.
   */
  const { AppModule } =
    await import('../app.module.js');

  const app =
    await NestFactory
      .createApplicationContext(
        AppModule,
        {

          logger: [
            'log',
            'error',
            'warn',
          ],
        },
      );

  try {

    logger.log(
      '========================================',
    );

    logger.log(
      'Iniciando siembra de base de datos...',
    );

    logger.log(
      '========================================',
    );

    const dataSource =
      app.get(
        DataSource,
      );

    const roleConflicts =
      app.get(
        RoleConflicts,
      );

    /*
     * ========================================================
     * REPOSITORIOS
     * ========================================================
     */

    const roleRepository =
      dataSource.getRepository(
        Role,
      );

    const userRepository =
      dataSource.getRepository(
        User,
      );

    const userRoleRepository =
      dataSource.getRepository(
        UserRole,
      );

    if (password && process.argv.includes('--mark-demo')) {
      let marked = 0;
      for (const data of usersSeed) {
        const candidate = await userRepository.createQueryBuilder('user').addSelect('user.passwordHash')
          .where({ username: data.username, cedula: data.cedula, email: data.email, demoSeedAccount: false }).getOne();
        if (!candidate || !(await argon2.verify(candidate.passwordHash, password))) continue;
        const result = await userRepository.update({
          id: candidate.id, username: data.username, cedula: data.cedula, email: data.email,
          passwordHash: candidate.passwordHash, demoSeedAccount: false,
        }, { demoSeedAccount: true });
        marked += result.affected ?? 0;
      }
      logger.log(`Cuentas del seed verificadas y marcadas: ${marked}`);
      return;
    }

    /*
     * ========================================================
     * CREAR ROLES
     * ========================================================
     */

    logger.log(
      'Registrando roles...',
    );

    const roles =
      new Map<
        string,
        Role
      >();

    for (
      const roleName
      of rolesSeed
    ) {

      const role =
        await createOrGetRole(
          roleRepository,
          roleName,
        );

      if (
        role
      ) {

        roles.set(
          roleName,
          role,
        );

        logger.log(
          `Rol disponible: ${role.rol}`,
        );
      }
    }

    const admin = roles.get('ADMIN');
    if (admin) {
      await seedAdministracion(dataSource, admin.id);
      logger.log('Módulo Administración y menús disponibles para ADMIN');
    }

    /*
     * ========================================================
     * CREAR USUARIOS Y ASIGNAR ROLES
     * ========================================================
     */

    logger.log(
      'Registrando usuarios...',
    );

    for (
      const userData
      of usersSeed
    ) {

      /*
       * Producción: sin usuarios demo.
       */
      if (
        !password
      ) {
        break;
      }

      const result =
        await createUserIfMissing(
          userRepository,
          userData,
          password,
        );

      if (
        !result
      ) {

        continue;
      }

      const { user, created } =
        result;

      try {

        await dataSource.transaction(async (manager) => {

          /*
           * Bloquea al usuario para serializar
           * con asignaciones concurrentes.
           */
          await manager.findOne(User, {
            where: {
              id: user.id,
            },
            lock: {
              mode: 'pessimistic_write',
            },
          });

          if (
            !created
          ) {

            await deactivateLegacyConflicts(
              manager,
              user,
              userData,
            );
          }

          for (
            const roleName
            of userData.roles
          ) {

            const role =
              roles.get(
                roleName,
              );

            if (
              !role
            ) {

              logger.warn(
                `Rol ${roleName} no disponible; no se asigna a ${user.username}`,
              );

              continue;
            }

            await assignRole(
              manager,
              roleConflicts,
              user,
              role,
            );
          }
        });

      } catch (
        error: unknown
      ) {

        /*
         * Un administrador asignó a este usuario
         * un rol incompatible con el del seed:
         * se respeta y se continúa.
         */
        if (
          error instanceof ConflictException
        ) {

          logger.warn(
            `No se asignaron roles a ${user.username}: roles incompatibles (separación de funciones)`,
          );

          continue;
        }

        throw error;
      }
    }

    /*
     * ========================================================
     * RESUMEN
     * ========================================================
     */

    const summary =
      (await userRepository
        .createQueryBuilder('user')
        .leftJoin('user.userRoles', 'userRole', 'userRole.estado = TRUE')
        .leftJoin('userRole.role', 'role')
        .select('user.username', 'username')
        .addSelect(`STRING_AGG(role.rol, ', ' ORDER BY role.rol)`, 'roles')
        .where('user.username IN (:...usernames)', {
          usernames: usersSeed.map(
            (data) =>
              data.username,
          ),
        })
        .groupBy('user.username')
        .orderBy('user.username')
        .getRawMany()) as Array<{ username: string; roles: string | null }>;

    const totalUsers =
      await userRepository.count();

    const totalRoles =
      await roleRepository.count();

    const totalUserRoles =
      await userRoleRepository.count();

    logger.log(
      '========================================',
    );

    logger.log(
      'SIEMBRA COMPLETADA CORRECTAMENTE',
    );

    logger.log(
      '========================================',
    );

    for (
      const row
      of summary
    ) {

      logger.log(
        `${row.username}: ${row.roles ?? '(sin roles activos)'}`,
      );
    }

    logger.log(
      '----------------------------------------',
    );

    logger.log(
      `Usuarios activos en BD: ${totalUsers}`,
    );

    logger.log(
      `Roles activos en BD: ${totalRoles}`,
    );

    logger.log(
      `Asignaciones usuario-rol: ${totalUserRoles}`,
    );

    logger.log(
      '========================================',
    );

  } catch (
    error: unknown
  ) {

    logger.error(
      '========================================',
    );

    logger.error(
      'ERROR DURANTE LA SIEMBRA',
    );

    logger.error(
      '========================================',
    );

    if (
      error instanceof Error
    ) {

      logger.error(
        error.message,
      );

      logger.error(
        error.stack,
      );

    } else {

      logger.error(
        String(
          error,
        ),
      );
    }

    /*
     * El proceso finalizará con código 1.
     */
    process.exitCode =
      1;

  } finally {

    /*
     * Cerramos NestJS y la conexión
     * PostgreSQL correctamente.
     */
    await app.close();
  }
}

/*
 * ============================================================
 * EJECUTAR
 * ============================================================
 */

await seed();
