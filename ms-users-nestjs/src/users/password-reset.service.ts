import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import * as argon2 from 'argon2';
import { createHash, randomBytes } from 'node:crypto';
import { IsNull, LessThanOrEqual, MoreThan, Repository } from 'typeorm';
import { GmailSender } from '../auth/gmail-sender.service.js';
import { RefreshToken } from '../auth/refresh-token.entity.js';
import { AuditLogger } from '../common/audit/audit.service.js';
import { passwordPolicyError } from '../common/security/password-policy.js';
import { PasswordResetToken } from './entities/password-reset-token.entity.js';
import { User } from './entities/user.entity.js';
import { UserNotices } from './user-notices.service.js';
import { UsersService } from './users.service.js';

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/*
 * Vigencia del enlace de restablecimiento.
 */
export const RESET_TOKEN_TTL_MS = 15 * 60 * 1000;

export const RESET_REQUEST_MESSAGE =
  'Si los datos corresponden a una cuenta activa, recibirás un correo con instrucciones para restablecer tu contraseña.';

export const INVALID_RESET_MESSAGE = 'Enlace inválido o expirado';

/*
 * ============================================================
 * RECUPERACIÓN DE CONTRASEÑA
 * ============================================================
 *
 * CWE-640: Weak Password Recovery Mechanism.
 * Antes el administrador generaba una
 * contraseña y se enviaba en texto plano.
 * Ahora se envía un token aleatorio de 256
 * bits, de un solo uso y 15 minutos; en BD
 * solo se guarda su SHA-256.
 *
 * CWE-204: la solicitud pública responde
 * siempre lo mismo, exista o no la cuenta.
 */
@Injectable()
export class PasswordResetService {
  private readonly logger = new Logger('PasswordReset');

  constructor(
    @InjectRepository(PasswordResetToken) private readonly tokens: Repository<PasswordResetToken>,
    private readonly usersService: UsersService,
    private readonly gmail: GmailSender,
    private readonly notices: UserNotices,
    private readonly config: ConfigService,
    private readonly audit: AuditLogger,
  ) {}

  /*
   * Administrador: envía el enlace al titular.
   * El administrador nunca conoce la
   * contraseña ni el token.
   */
  async sendByAdmin(userId: string): Promise<boolean> {
    const user = await this.tokens.manager.getRepository(User).findOne({
      where: { id: userId, fechaEliminacion: IsNull() },
      select: { id: true, email: true, estado: true },
    });
    if (!user) throw new NotFoundException('Usuario no encontrado');
    this.audit.log({ action: 'user.password.reset.request', resource: 'user', resourceId: user.id, details: { by: 'admin' } });
    return this.issueAndDeliver(user);
  }

  /*
   * Público: misma respuesta y sin esperar el
   * envío del correo (tiempos similares).
   */
  async requestPublic(identifier: string): Promise<{ message: string }> {
    const user = await this.usersService.findForAuthentication(identifier);
    if (user) {
      this.audit.log({
        action: 'user.password.reset.request', resource: 'user', resourceId: user.id, actorId: null, details: { by: 'self' },
      });
      void this.issueAndDeliver(user).catch(() => {
        this.logger.warn('No se pudo procesar una solicitud de restablecimiento');
      });
    } else {
      /*
       * Nunca se registra el identificador
       * (podría ser una contraseña escrita por error).
       */
      this.audit.log({ action: 'user.password.reset.request', resource: 'user', actorId: null, outcome: 'failure' });
    }
    return { message: RESET_REQUEST_MESSAGE };
  }

  private async issueAndDeliver(user: Pick<User, 'id' | 'email'>): Promise<boolean> {
    const token = randomBytes(32).toString('base64url');
    await this.tokens.manager.transaction(async manager => {
      const repository = manager.getRepository(PasswordResetToken);
      await repository.delete({ expiresAt: LessThanOrEqual(new Date()) });
      /*
       * Un solo enlace vigente por usuario: los
       * anteriores sin usar quedan invalidados.
       */
      await repository.update({ userId: user.id, usedAt: IsNull() }, { usedAt: new Date() });
      await repository.insert({
        userId: user.id,
        tokenHash: sha256(token),
        expiresAt: new Date(Date.now() + RESET_TOKEN_TTL_MS),
        usedAt: null,
      });
    });

    const link = new URL('/auth/reset-password', this.config.getOrThrow<string>('AUTH_FRONTEND_URL'));
    link.hash = new URLSearchParams({ token }).toString();
    try {
      await this.gmail.sendPasswordResetLink(user.email, token, link.toString());
      this.audit.log({ action: 'user.password.reset.delivery', resource: 'user', resourceId: user.id, actorId: null });
      return true;
    } catch {
      /*
       * Sin Gmail: solo en desarrollo se muestra
       * el token para poder demostrar el flujo.
       * En producción nunca se registra.
       */
      if (this.config.get<string>('NODE_ENV') === 'development') {
        this.logger.warn(`[DEV] token de restablecimiento para ${user.id}: ${token}`);
      }
      this.audit.log({
        action: 'user.password.reset.delivery', resource: 'user', resourceId: user.id, actorId: null, outcome: 'failure',
      });
      return false;
    }
  }

  async confirm(token: string, newPassword: string): Promise<{ message: string }> {
    const tokenHash = sha256(token);

    const outcome = await this.tokens.manager.transaction(async manager => {
      const repository = manager.getRepository(PasswordResetToken);
      const pending = await repository.findOne({
        where: { tokenHash, usedAt: IsNull(), expiresAt: MoreThan(new Date()) },
        lock: { mode: 'pessimistic_write' },
      });
      if (!pending) return { status: 'invalid' as const, userId: null };

      const users = manager.getRepository(User);
      const user = await users.findOne({
        where: { id: pending.userId, estado: true, fechaEliminacion: IsNull() },
        select: { id: true, cedula: true, username: true, email: true },
        lock: { mode: 'pessimistic_write' },
      });
      if (!user) {
        await repository.update(pending.id, { usedAt: new Date() });
        return { status: 'invalid' as const, userId: pending.userId };
      }

      const policy = passwordPolicyError(newPassword, user);
      if (policy) return { status: 'policy' as const, userId: user.id, message: policy };

      /*
       * argon2 solo después de validar el token
       * (evita trabajo costoso con tokens falsos).
       */
      const passwordHash = await argon2.hash(newPassword, { type: argon2.argon2id });
      const now = new Date();
      await users.update(user.id, {
        passwordHash,
        mustChangePassword: false,
        failedLoginAttempts: 0,
        lockedUntil: null,
        tokenVersion: () => '"token_version" + 1',
      });
      await repository.update({ userId: user.id, usedAt: IsNull() }, { usedAt: now });
      await manager.update(RefreshToken, { userId: user.id, revokedAt: IsNull() }, { revokedAt: now });
      await this.notices.enqueue(manager, user.email, 'Contraseña restablecida');
      return { status: 'ok' as const, userId: user.id };
    });

    if (outcome.status === 'policy') {
      this.audit.log({ action: 'user.password.reset.confirm', resource: 'user', resourceId: outcome.userId, actorId: outcome.userId, outcome: 'failure', details: { reason: 'policy' } });
      throw new BadRequestException(outcome.message);
    }
    if (outcome.status === 'invalid') {
      this.audit.log({ action: 'user.password.reset.confirm', resource: 'user', resourceId: outcome.userId, actorId: outcome.userId, outcome: 'failure' });
      throw new BadRequestException(INVALID_RESET_MESSAGE);
    }
    this.audit.log({ action: 'user.password.reset.confirm', resource: 'user', resourceId: outcome.userId, actorId: outcome.userId });
    return { message: 'Contraseña restablecida. Inicia sesión con tu nueva contraseña.' };
  }
}
