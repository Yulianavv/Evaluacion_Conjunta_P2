import { ConflictException, Global, Injectable, Logger, Module, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager, QueryFailedError } from 'typeorm';
import { AuditLogger } from '../audit/audit.service.js';

/*
 * ============================================================
 * SEPARACIÓN DE FUNCIONES (SoD)
 * ============================================================
 *
 * STRIDE: Elevation of Privilege.
 * CWE-269: Improper Privilege Management.
 *
 * Única fuente de verdad de los pares de roles
 * que una misma persona NO puede tener activos
 * a la vez:
 *
 * - CLIENTE + OPERADOR: la misma persona crearía
 *   y aprobaría/cobraría su propio pedido.
 * - CLIENTE + ADMIN: el administrador no debe
 *   crear pedidos.
 *
 * Se aplican en la capa de aplicación
 * (RoleConflicts.assertCompatible) y en la base
 * de datos (trigger generado a partir de esta
 * misma lista).
 */
export const ROLE_CONFLICTS: ReadonlyArray<readonly [string, string]> = [
  ['CLIENTE', 'OPERADOR'],
  ['CLIENTE', 'ADMIN'],
];

export const SOD_VIOLATION_MESSAGE =
  'Roles incompatibles: separación de funciones (CLIENTE no puede combinarse con OPERADOR o ADMIN)';

/*
 * SQLSTATE propio (clase "SD", no usada por
 * PostgreSQL) para distinguir la violación de
 * cualquier otro RAISE EXCEPTION.
 */
export const SOD_SQLSTATE = 'SD409';

export const SOD_TRIGGER_FUNCTION = 'fn_user_roles_sod_check';
export const SOD_TRIGGER = 'trg_user_roles_sod_check';

export function conflictingRoles(roleName: string): string[] {
  const name = roleName.trim().toUpperCase();
  return ROLE_CONFLICTS.flatMap(([a, b]) => (a === name ? [b] : b === name ? [a] : []));
}

export function isSodViolation(error: unknown): boolean {
  return error instanceof QueryFailedError &&
    (error.driverError as { code?: string } | undefined)?.code === SOD_SQLSTATE;
}

/*
 * Pares en ambos sentidos como literal SQL.
 * Solo contiene constantes de este archivo
 * (A-Z), nunca datos del usuario.
 */
function conflictPairsSql(): string {
  const literal = (value: string) => {
    if (!/^[A-Z0-9_]+$/.test(value)) throw new Error(`Nombre de rol inválido en ROLE_CONFLICTS: ${value}`);
    return `'${value}'`;
  };
  return ROLE_CONFLICTS
    .flatMap(([a, b]) => [`(${literal(a)}, ${literal(b)})`, `(${literal(b)}, ${literal(a)})`])
    .join(', ');
}

/*
 * Defensa en profundidad: aunque se salte la API
 * (SQL directo, otro servicio, error de código),
 * PostgreSQL rechaza la fila que dejaría al
 * usuario con dos roles activos incompatibles.
 *
 * Se bloquea la fila del usuario (FOR UPDATE)
 * para serializar asignaciones concurrentes
 * del mismo usuario.
 */
export function sodTriggerSql(): string[] {
  return [
    `CREATE OR REPLACE FUNCTION ${SOD_TRIGGER_FUNCTION}() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  nuevo_rol text;
  rol_conflicto text;
BEGIN
  IF NEW.estado IS DISTINCT FROM TRUE THEN
    RETURN NEW;
  END IF;

  PERFORM 1 FROM users WHERE id = NEW.user_id FOR UPDATE;

  SELECT UPPER(r.rol) INTO nuevo_rol FROM roles r WHERE r.id = NEW.role_id;
  IF nuevo_rol IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT UPPER(r.rol) INTO rol_conflicto
    FROM user_roles ur
    JOIN roles r ON r.id = ur.role_id
   WHERE ur.user_id = NEW.user_id
     AND ur.estado = TRUE
     AND ur.role_id <> NEW.role_id
     AND NOT (TG_OP = 'UPDATE' AND ur.user_id = OLD.user_id AND ur.role_id = OLD.role_id)
     AND (nuevo_rol, UPPER(r.rol)) IN (${conflictPairsSql()})
   LIMIT 1;

  IF rol_conflicto IS NOT NULL THEN
    RAISE EXCEPTION 'Roles incompatibles: separación de funciones (% no puede combinarse con %)', nuevo_rol, rol_conflicto
      USING ERRCODE = '${SOD_SQLSTATE}',
            HINT = 'CLIENTE no puede combinarse con OPERADOR o ADMIN';
  END IF;

  RETURN NEW;
END;
$$`,
    `DROP TRIGGER IF EXISTS ${SOD_TRIGGER} ON user_roles`,
    `CREATE TRIGGER ${SOD_TRIGGER}
BEFORE INSERT OR UPDATE ON user_roles
FOR EACH ROW EXECUTE FUNCTION ${SOD_TRIGGER_FUNCTION}()`,
  ];
}

@Injectable()
export class RoleConflicts implements OnApplicationBootstrap {
  private readonly logger = new Logger('RoleConflicts');

  constructor(
    private readonly dataSource: DataSource,
    private readonly audit: AuditLogger,
    private readonly config: ConfigService,
  ) {}

  /*
   * CWE-250 (mínimo privilegio): el trigger
   * (CREATE FUNCTION/TRIGGER) solo se instala
   * cuando DB_SYNCHRONIZE=true, es decir, en el
   * job de esquema/seed conectado con el rol
   * dueño. synchronize ya creó las tablas
   * cuando se ejecuta este hook; la instalación
   * es idempotente y el advisory lock evita
   * carreras si arrancan varias instancias.
   *
   * La API (rol solo DML, DB_SYNCHRONIZE=false)
   * únicamente verifica que el trigger exista;
   * si falta, lo registra como error sin
   * detener el servicio (la validación en la
   * aplicación sigue activa).
   */
  async onApplicationBootstrap(): Promise<void> {
    if (this.config.get<string>('DB_SYNCHRONIZE') === 'true') {
      await this.dataSource.transaction(async manager => {
        await manager.query(`SELECT pg_advisory_xact_lock(hashtext('${SOD_TRIGGER}'))`);
        for (const statement of sodTriggerSql()) await manager.query(statement);
      });
      this.logger.log(`Trigger ${SOD_TRIGGER} instalado en user_roles`);
    } else if (await this.triggerInstalled()) {
      this.logger.log(`Trigger ${SOD_TRIGGER} presente en user_roles`);
    } else {
      this.logger.error(
        `Trigger ${SOD_TRIGGER} NO encontrado en user_roles: ejecuta el seed con el rol dueño y DB_SYNCHRONIZE=true`,
      );
      return;
    }

    const [row] = (await this.dataSource.query(
      `SELECT COUNT(DISTINCT a.user_id)::int AS total
         FROM user_roles a
         JOIN roles ra ON ra.id = a.role_id
         JOIN user_roles b ON b.user_id = a.user_id AND b.role_id <> a.role_id AND b.estado = TRUE
         JOIN roles rb ON rb.id = b.role_id
        WHERE a.estado = TRUE AND (UPPER(ra.rol), UPPER(rb.rol)) IN (${conflictPairsSql()})`,
    )) as Array<{ total: number }>;
    if (row?.total) {
      this.logger.warn(`Existen ${row.total} usuario(s) con roles incompatibles previos al trigger; revísalos`);
    }
  }

  /*
   * pg_trigger es legible por cualquier rol:
   * no requiere privilegios de DDL.
   */
  async triggerInstalled(): Promise<boolean> {
    try {
      const rows = (await this.dataSource.query(
        `SELECT 1
           FROM pg_trigger t
           JOIN pg_class c ON c.oid = t.tgrelid
          WHERE t.tgname = $1 AND c.relname = 'user_roles' AND NOT t.tgisinternal AND t.tgenabled <> 'D'
          LIMIT 1`,
        [SOD_TRIGGER],
      )) as unknown[];
      return rows.length > 0;
    } catch {
      return false;
    }
  }

  /*
   * Capa de aplicación: rechaza (409) activar
   * roleId para userId si el usuario ya tiene
   * activo un rol incompatible. replacingRoleId
   * es la asignación que se está reemplazando
   * (PATCH), que no cuenta como conflicto.
   */
  async assertCompatible(manager: EntityManager, userId: string, roleId: string, replacingRoleId?: string): Promise<void> {
    const [conflict] = (await manager.query(
      `SELECT UPPER(nuevo.rol) AS "role", UPPER(r.rol) AS "conflictsWith"
         FROM roles nuevo
         JOIN user_roles ur ON ur.user_id = $1 AND ur.estado = TRUE AND ur.role_id <> nuevo.id
                           AND ur.role_id IS DISTINCT FROM $3::uuid
         JOIN roles r ON r.id = ur.role_id
        WHERE nuevo.id = $2 AND (UPPER(nuevo.rol), UPPER(r.rol)) IN (${conflictPairsSql()})
        LIMIT 1`,
      [userId, roleId, replacingRoleId ?? null],
    )) as Array<{ role: string; conflictsWith: string }>;
    if (conflict) {
      this.reject(userId, roleId, { role: conflict.role, conflictsWith: conflict.conflictsWith, layer: 'application' });
    }
  }

  /*
   * Traduce el error del trigger (SQLSTATE propio)
   * al mismo 409; cualquier otro error se relanza.
   */
  rethrow(error: unknown, userId: string, roleId: string): never {
    if (isSodViolation(error)) this.reject(userId, roleId, { layer: 'database' });
    throw error;
  }

  private reject(userId: string, roleId: string, details: Record<string, string>): never {
    this.audit.log({
      action: 'user_role.sod_violation', resource: 'user-role', resourceId: `${userId}:${roleId}`,
      details, outcome: 'failure',
    });
    throw new ConflictException(SOD_VIOLATION_MESSAGE);
  }
}

@Global()
@Module({
  providers: [RoleConflicts],
  exports: [RoleConflicts],
})
export class RoleConflictsModule {}
