import { Injectable } from '@nestjs/common';
import { requestContext } from '../context/request-context.js';

export type AuditOutcome = 'success' | 'failure';

export type AuditChanges = Record<string, { old: unknown; new: unknown }>;

export interface AuditEvent {
  action: string;
  resource: string;
  resourceId?: string | null;
  /*
   * Si no se indica, se toma el usuario
   * autenticado de la petición en curso.
   */
  actorId?: string | null;
  changes?: AuditChanges;
  details?: Record<string, string | number | boolean | null>;
  outcome?: AuditOutcome;
}

/*
 * Campos que nunca se registran, aunque
 * lleguen dentro de "changes".
 */
const SENSITIVE_FIELDS = new Set([
  'password', 'passwordHash', 'confirmPassword', 'currentPassword', 'avatar', 'googleSub',
  'code', 'token', 'tokenHash', 'accessToken', 'refreshToken', 'digest', 'salt',
]);

/*
 * Registro de auditoría (no repudio):
 * una línea JSON por evento en stdout,
 * separada del log de errores.
 */
@Injectable()
export class AuditLogger {
  log(event: AuditEvent): void {
    const context = requestContext.getStore();
    const changes = event.changes
      ? Object.fromEntries(Object.entries(event.changes).filter(([field]) => !SENSITIVE_FIELDS.has(field)))
      : undefined;

    const entry = {
      type: 'AUDIT',
      ts: new Date().toISOString(),
      service: 'user-service',
      action: event.action,
      actorId: event.actorId !== undefined ? event.actorId : context?.request.user?.userId ?? null,
      ip: context?.ip ?? null,
      requestId: context?.requestId ?? null,
      resource: event.resource,
      resourceId: event.resourceId ?? null,
      changes: changes && Object.keys(changes).length ? changes : undefined,
      details: event.details,
      outcome: event.outcome ?? 'success',
    };

    process.stdout.write(`${JSON.stringify(entry)}\n`);
  }

  /*
   * Diferencias campo a campo entre el estado
   * anterior y los cambios aplicados.
   */
  diff(before: object, after: object): AuditChanges {
    const previous = before as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(after)
        .filter(([field, value]) => value !== undefined && !SENSITIVE_FIELDS.has(field) && previous[field] !== value)
        .map(([field, value]) => [field, { old: previous[field] ?? null, new: value }]),
    );
  }
}
