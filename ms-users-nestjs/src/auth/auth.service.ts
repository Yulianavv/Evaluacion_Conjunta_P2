import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';

import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { InjectRepository } from '@nestjs/typeorm';
import { OAuth2Client } from 'google-auth-library';
import { IsNull, LessThanOrEqual, MoreThan, Repository } from 'typeorm';
import { User } from '../users/entities/user.entity.js';
import { AuthChallenge } from './auth-challenge.entity.js';
import { RefreshToken } from './refresh-token.entity.js';
import { AuditLogger } from '../common/audit/audit.service.js';
import { GmailSender } from './gmail-sender.service.js';
import { EmailCodeDto, GoogleCompleteDto, GoogleRegisterDto, PasswordChangeRequiredDto } from './verification.dto.js';
import { DuplicateUserException, REGISTER_MESSAGE, UsersService } from '../users/users.service.js';
import { UserNotices } from '../users/user-notices.service.js';
import { passwordPolicyError } from '../common/security/password-policy.js';
import { LoginDto } from './dto/login.dto/login.dto.js';
import { JwtPayload } from './interfaces/jwt-payload/jwt-payload.interface.js';

/*
 * El refresh token se adjunta al resultado con
 * una clave Symbol: JSON.stringify y
 * class-transformer ignoran los símbolos, así
 * que nunca puede filtrarse en el cuerpo de la
 * respuesta. El controlador lo envía solo como
 * cookie HttpOnly.
 */
export const REFRESH_TOKEN = Symbol('refreshToken');

export type WithRefreshToken = { [REFRESH_TOKEN]?: string };

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

@Injectable()
export class AuthService implements OnModuleInit {
  private dummyHash = '';

  constructor(
    private readonly usersService: UsersService,

    private readonly jwtService: JwtService,

    private readonly configService: ConfigService,
    private readonly gmail: GmailSender,
    @InjectRepository(AuthChallenge) private readonly challenges: Repository<AuthChallenge>,
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(RefreshToken) private readonly refreshTokens: Repository<RefreshToken>,
    private readonly audit: AuditLogger,
    private readonly notices: UserNotices,
  ) {}

  async onModuleInit(): Promise<void> {
    /*
     * Hash ficticio para reducir
     * diferencias temporales entre:
     *
     * usuario inexistente
     * contraseña incorrecta.
     */
    this.dummyHash = await argon2.hash(randomBytes(32).toString('hex'), {
      type: argon2.argon2id,
    });
  }

  async login(dto: LoginDto) {
    const user = await this.usersService.findForAuthentication(dto.identifier);
    const locked = !!user?.lockedUntil && user.lockedUntil.getTime() > Date.now();

    /*
     * Aunque no exista el usuario o la cuenta
     * esté bloqueada, ejecutamos argon2.verify()
     * contra un hash ficticio para igualar tiempos.
     */
    const hash = user && !locked ? user.passwordHash : this.dummyHash;

    const validPassword = await argon2.verify(hash, dto.password);

    /*
     * Nunca se registra el identificador enviado:
     * podría ser una contraseña escrita por error.
     */
    if (!user) {
      this.audit.log({ action: 'auth.login', resource: 'session', actorId: null, outcome: 'failure' });
      throw new UnauthorizedException('Credenciales inválidas');
    }

    /*
     * Cuenta bloqueada: misma respuesta genérica
     * (sin enumeración) y sin sumar intentos.
     */
    if (locked) {
      this.audit.log({ action: 'auth.login.locked', resource: 'session', actorId: user.id, outcome: 'failure' });
      throw new UnauthorizedException('Credenciales inválidas');
    }

    if (!validPassword) {
      const state = await this.usersService.registerFailedLogin(user.id);
      this.audit.log({
        action: 'auth.login', resource: 'session', actorId: user.id, outcome: 'failure',
        details: { failedAttempts: state?.attempts ?? null },
      });
      if (state?.lockedUntil && new Date(state.lockedUntil).getTime() > Date.now()) {
        this.audit.log({
          action: 'auth.account.locked', resource: 'user', resourceId: user.id, actorId: user.id, outcome: 'failure',
          details: { lockedUntil: new Date(state.lockedUntil).toISOString() },
        });
      }
      throw new UnauthorizedException('Credenciales inválidas');
    }

    await this.usersService.clearFailedLogins(user.id);
    const result = await this.afterPrimary(user, true);
    this.audit.log({
      action: 'auth.login', resource: 'session', actorId: user.id,
      details: { mfaPending: 'requiresEmailCode' in result, passwordChangePending: 'requiresPasswordChange' in result },
    });
    return result;
  }

  private async afterPrimary(user: User, allowDemo = false) {
    const current = await this.usersService.findActiveWithRoles(user.id);
    if (!current || current.tokenVersion !== user.tokenVersion) {
      throw new UnauthorizedException('La sesión ha expirado');
    }
    if (this.configService.get('EMAIL_MFA_ENABLED') !== 'true') return this.completeLogin(current);

    const demoCode = allowDemo ? this.demoAccessCode(current) : undefined;
    const code = demoCode ?? String(randomInt(1000000)).padStart(6, '0');
    const salt = randomBytes(16).toString('hex');

    /*
     * Solo un código válido por usuario:
     * se eliminan los desafíos pendientes
     * anteriores (consulta parametrizada).
     */
    await this.challenges.createQueryBuilder()
      .delete()
      .from(AuthChallenge)
      .where('kind = :kind', { kind: 'email-code' })
      .andWhere(`payload ->> 'userId' = :userId`, { userId: current.id })
      .execute();

    const challenge = await this.createChallenge('email-code', {
      userId: current.id, tokenVersion: current.tokenVersion, email: current.email, method: demoCode ? 'demo' : 'email', salt, digest: this.codeDigest(code, salt),
    }, 300000);
    try {
      if (!demoCode) await this.gmail.sendCode(current.email, code);
    } catch (error) {
      await this.challenges.delete(challenge.id);
      throw error;
    }
    return { requiresEmailCode: true as const, challengeId: challenge.id, method: demoCode ? 'demo' : 'email' };
  }

  async verifyEmail({ challengeId, code }: EmailCodeDto) {
    let failedUserId: string | null = null;
    const challenge = await this.challenges.manager.transaction(async manager => {
      const repository = manager.getRepository(AuthChallenge);
      const pending = await repository.findOne({
        where: { id: challengeId, kind: 'email-code', expiresAt: MoreThan(new Date()), attempts: MoreThan(0) },
        lock: { mode: 'pessimistic_write' },
      });
      if (!pending || pending.expiresAt.getTime() <= Date.now()) return null;

      const actual = Buffer.from(this.codeDigest(code, String(pending.payload.salt)), 'hex');
      const expected = Buffer.from(String(pending.payload.digest), 'hex');
      if (!timingSafeEqual(actual, expected)) {
        failedUserId = String(pending.payload.userId);
        await repository.decrement({ id: pending.id }, 'attempts', 1);
        return null;
      }
      await repository.delete(pending.id);
      return pending;
    });
    if (!challenge) {
      this.audit.log({ action: 'auth.mfa.verify', resource: 'session', actorId: failedUserId, outcome: 'failure' });
      throw new UnauthorizedException('Código incorrecto o expirado');
    }
    const userId = String(challenge.payload.userId);
    const user = await this.usersService.findActiveWithRoles(userId);
    if (!user || user.tokenVersion !== challenge.payload.tokenVersion || user.email !== challenge.payload.email ||
        (challenge.payload.method === 'demo' && this.demoAccessCode(user) !== code)) {
      this.audit.log({ action: 'auth.mfa.verify', resource: 'session', actorId: userId, outcome: 'failure' });
      throw new UnauthorizedException('La verificación ya no es válida');
    }
    this.audit.log({ action: 'auth.mfa.verify', resource: 'session', actorId: user.id });
    return this.completeLogin(user);
  }

  /*
   * CWE-1393: una cuenta creada por un
   * administrador no recibe sesión hasta
   * cambiar la contraseña inicial. Se ejecuta
   * tras la contraseña (y tras el MFA si está
   * activo).
   */
  private async completeLogin(user: User) {
    const flags = await this.users.findOne({ where: { id: user.id }, select: { id: true, mustChangePassword: true } });
    if (!flags?.mustChangePassword) return this.issueSession(user);

    await this.challenges.createQueryBuilder()
      .delete()
      .from(AuthChallenge)
      .where('kind = :kind', { kind: 'password-change' })
      .andWhere(`payload ->> 'userId' = :userId`, { userId: user.id })
      .execute();
    const challenge = await this.createChallenge('password-change', {
      userId: user.id, tokenVersion: user.tokenVersion,
    }, 300000);
    this.audit.log({ action: 'auth.password.change-required', resource: 'session', actorId: user.id, details: { stage: 'challenge' } });
    return { requiresPasswordChange: true as const, challengeId: challenge.id };
  }

  /*
   * Cambio obligatorio de contraseña. Mismo
   * patrón que el código por correo: desafío
   * de 5 minutos y 5 intentos; los fallos se
   * descuentan sin revertir la transacción.
   */
  async completePasswordChange({ challengeId, newPassword }: PasswordChangeRequiredDto) {
    const outcome = await this.challenges.manager.transaction(async manager => {
      const repository = manager.getRepository(AuthChallenge);
      const pending = await repository.findOne({
        where: { id: challengeId, kind: 'password-change', expiresAt: MoreThan(new Date()), attempts: MoreThan(0) },
        lock: { mode: 'pessimistic_write' },
      });
      if (!pending) return { status: 'invalid' as const, userId: null };
      const userId = String(pending.payload.userId);

      const users = manager.getRepository(User);
      const user = await users.createQueryBuilder('user')
        .addSelect(['user.passwordHash', 'user.mustChangePassword'])
        .where('user.id = :id AND user.estado = TRUE AND user.fechaEliminacion IS NULL', { id: userId })
        .setLock('pessimistic_write')
        .getOne();
      if (!user || !user.mustChangePassword || user.tokenVersion !== pending.payload.tokenVersion) {
        await repository.delete(pending.id);
        return { status: 'invalid' as const, userId };
      }

      const policy = passwordPolicyError(newPassword, user) ??
        (await argon2.verify(user.passwordHash, newPassword) ? 'La nueva contraseña debe ser diferente de la contraseña inicial' : null);
      if (policy) {
        await repository.decrement({ id: pending.id }, 'attempts', 1);
        return { status: 'policy' as const, userId, message: policy };
      }

      const passwordHash = await argon2.hash(newPassword, { type: argon2.argon2id });
      await users.update(user.id, { passwordHash, mustChangePassword: false, tokenVersion: () => '"token_version" + 1' });
      await repository.delete(pending.id);
      await this.notices.enqueue(manager, user.email, 'Contraseña modificada');
      return { status: 'ok' as const, userId };
    });

    if (outcome.status === 'policy') {
      this.audit.log({
        action: 'auth.password.change-required', resource: 'user', resourceId: outcome.userId, actorId: outcome.userId,
        outcome: 'failure', details: { reason: 'policy' },
      });
      throw new BadRequestException(outcome.message);
    }
    if (outcome.status === 'invalid') {
      this.audit.log({ action: 'auth.password.change-required', resource: 'user', resourceId: outcome.userId, actorId: outcome.userId, outcome: 'failure' });
      throw new UnauthorizedException('La verificación expiró o se agotaron los intentos');
    }
    const user = await this.usersService.findActiveWithRoles(outcome.userId);
    if (!user) throw new UnauthorizedException('La sesión ha expirado');
    this.audit.log({ action: 'auth.password.change-required', resource: 'user', resourceId: user.id, actorId: user.id });
    this.audit.log({ action: 'auth.login', resource: 'session', actorId: user.id, details: { after: 'password-change' } });
    return this.issueSession(user);
  }

  private demoAccessCode(user: User): string | undefined {
    if (this.configService.get('NODE_ENV') !== 'development' || !user.demoSeedAccount ||
        !user.email.toLowerCase().endsWith('@example.com')) return undefined;
    return this.configService.get<string>('DEMO_ACCESS_CODE');
  }

  async startGoogle() {
    const client = this.googleClient();
    const verifier = randomBytes(32).toString('base64url');
    const nonce = randomBytes(32).toString('base64url');
    const state = await this.createChallenge('google-state', { verifier, nonce }, 600000);
    const url = new URL(client.generateAuthUrl({
      scope: ['openid', 'email', 'profile'],
      state: state.id,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    }));
    url.searchParams.set('code_challenge_method', 'S256');
    url.searchParams.set('nonce', nonce);
    return { state: state.id, url: url.toString() };
  }

  async finishGoogle(state: string, code: string) {
    const flow = await this.getChallenge(state, 'google-state');
    await this.consume(flow);
    try {
      const client = this.googleClient();
      const { tokens } = await client.getToken({ code, codeVerifier: String(flow.payload.verifier) });
      if (!tokens.id_token) throw new Error();
      const verified = await client.verifyIdToken({
        idToken: tokens.id_token,
        audience: this.configService.get<string>('GOOGLE_CLIENT_ID'),
      });
      const payload = verified.getPayload();
      if (!payload?.sub || !payload.email || !payload.email_verified ||
          (payload as { nonce?: string }).nonce !== flow.payload.nonce) throw new Error();
      const result = await this.createChallenge('google-login', { sub: payload.sub, email: payload.email.toLowerCase() }, 600000);
      return result.id;
    } catch {
      throw new UnauthorizedException('No se pudo verificar la identidad con Google');
    }
  }

  async completeGoogle({ ticket }: GoogleCompleteDto) {
    const proof = await this.getChallenge(ticket, 'google-login');
    const sub = String(proof.payload.sub);
    const email = String(proof.payload.email);
    const linked = await this.users.findOne({ where: { googleSub: sub }, withDeleted: true });
    if (linked?.estado && !linked.fechaEliminacion) {
      await this.consume(proof);
      const result = await this.afterPrimary(linked);
      this.audit.log({
        action: 'auth.login.google', resource: 'session', actorId: linked.id,
        details: { mfaPending: 'requiresEmailCode' in result },
      });
      return result;
    }
    if (linked || await this.users.exists({ where: { email }, withDeleted: true })) {
      await this.consume(proof);
      throw new UnauthorizedException('Ese correo ya está registrado. Usa el método de acceso de tu cuenta existente.');
    }

    return { requiresGoogleRegistration: true as const, email };
  }

  /*
   * CWE-204: igual que el registro público,
   * responde siempre el mismo 202 (sin sesión)
   * aunque la cédula o el teléfono ya existan;
   * el titular existente recibe un aviso. Tras
   * registrarse, se inicia sesión con Google.
   */
  async registerGoogle({ ticket, ...profile }: GoogleRegisterDto) {
    const proof = await this.getChallenge(ticket, 'google-login');
    const data = { ...profile, email: String(proof.payload.email) };
    try {
      const user = await this.usersService.registerWithGoogle(data, String(proof.payload.sub), proof.id);
      this.audit.log({ action: 'user.register.google', resource: 'user', resourceId: user.id, actorId: user.id });
    } catch (error) {
      if (!(error instanceof DuplicateUserException)) throw error;
      await this.challenges.delete({ id: proof.id });
      await this.usersService.notifyDuplicateRegistration(data);
      this.audit.log({ action: 'user.register.google', resource: 'user', actorId: null, outcome: 'failure', details: { reason: 'duplicate' } });
    }
    return { message: REGISTER_MESSAGE };
  }

  private googleClient() {
    const clientId = this.configService.get<string>('GOOGLE_CLIENT_ID');
    const clientSecret = this.configService.get<string>('GOOGLE_CLIENT_SECRET');
    if (!clientId || !clientSecret) throw new ServiceUnavailableException('Google no está configurado');
    return new OAuth2Client({
      clientId, clientSecret, redirectUri: this.configService.getOrThrow<string>('GOOGLE_REDIRECT_URI'),
    });
  }

  private codeDigest(code: string, salt: string) {
    return createHmac('sha256', this.configService.getOrThrow<string>('JWT_SECRET'))
      .update(`email-code:${salt}:${code}`).digest('hex');
  }

  private async createChallenge(kind: AuthChallenge['kind'], payload: AuthChallenge['payload'], lifetime: number) {
    await this.challenges.delete({ expiresAt: LessThanOrEqual(new Date()) });
    return this.challenges.save(this.challenges.create({ kind, payload, expiresAt: new Date(Date.now() + lifetime), attempts: 5 }));
  }

  private async getChallenge(id: string, kind: AuthChallenge['kind']) {
    const challenge = await this.challenges.findOneBy({ id, kind, expiresAt: MoreThan(new Date()), attempts: MoreThan(0) });
    if (!challenge) throw new UnauthorizedException('La verificación expiró o se agotaron los intentos');
    return challenge;
  }

  private async consume(challenge: AuthChallenge) {
    const result = await this.challenges.delete({ id: challenge.id, expiresAt: MoreThan(new Date()), attempts: MoreThan(0) });
    if (!result.affected) throw new UnauthorizedException('La verificación ya no es válida');
  }

  /*
   * Emite la sesión: access token en el cuerpo
   * (sin cambios de forma) y refresh token
   * adjunto con REFRESH_TOKEN para la cookie.
   * Sin refreshToken se abre una familia nueva.
   */
  private async issueSession(user: User, refreshToken?: string) {
    const payload: JwtPayload = {
      sub: user.id, username: user.username, tokenVersion: user.tokenVersion, typ: 'access',
    };
    const accessToken = await this.jwtService.signAsync(payload);
    const roles = user.userRoles?.filter(role => role.estado && role.role?.estado).map(role => role.role.rol) ?? [];
    const session = {
      accessToken,
      tokenType: 'Bearer',
      expiresIn: this.configService.get<number>('JWT_EXPIRES_IN_SECONDS') ?? 900,
      user: { id: user.id, username: user.username, email: user.email, roles: [...new Set(roles)] },
    };
    const token = refreshToken ?? await this.createRefreshToken(this.refreshTokens, user, randomUUID());
    return Object.assign(session, { [REFRESH_TOKEN]: token } as WithRefreshToken);
  }

  private async createRefreshToken(repository: Repository<RefreshToken>, user: User, familyId: string) {
    await repository.delete({ expiresAt: LessThanOrEqual(new Date()) });
    const token = randomBytes(32).toString('base64url');
    const ttl = this.configService.get<number>('REFRESH_TOKEN_TTL_SECONDS') ?? 604800;
    await repository.insert({
      userId: user.id,
      familyId,
      tokenHash: sha256(token),
      tokenVersion: user.tokenVersion,
      expiresAt: new Date(Date.now() + ttl * 1000),
      revokedAt: null,
    });
    return token;
  }

  /*
   * Rotación de refresh tokens (CWE-294).
   * Un token ya rotado que vuelve a llegar indica
   * robo: se revoca toda la familia y se incrementa
   * tokenVersion (invalida también los access tokens).
   */
  async refresh(rawToken: string | undefined) {
    if (!rawToken) throw new UnauthorizedException('Sesión inválida');
    const tokenHash = sha256(rawToken);

    const outcome = await this.refreshTokens.manager.transaction(async manager => {
      const tokens = manager.getRepository(RefreshToken);
      const current = await tokens.findOne({ where: { tokenHash }, lock: { mode: 'pessimistic_write' } });
      if (!current) return { status: 'invalid' as const, userId: null };

      if (current.revokedAt) {
        await tokens.update({ familyId: current.familyId, revokedAt: IsNull() }, { revokedAt: new Date() });
        await manager.increment(User, { id: current.userId }, 'tokenVersion', 1);
        return { status: 'reuse' as const, userId: current.userId, familyId: current.familyId };
      }

      const user = current.expiresAt.getTime() > Date.now()
        ? await this.usersService.findActiveWithRoles(current.userId)
        : null;
      if (!user || user.tokenVersion !== current.tokenVersion) {
        /*
         * Sesión expirada, usuario inactivo o tokenVersion
         * distinto (logout / cambio de contraseña): la
         * familia ya no sirve y se elimina.
         */
        await tokens.delete({ familyId: current.familyId });
        return { status: 'invalid' as const, userId: current.userId };
      }

      await tokens.update({ id: current.id }, { revokedAt: new Date() });
      const token = await this.createRefreshToken(tokens, user, current.familyId);
      return { status: 'rotated' as const, user, token };
    });

    if (outcome.status === 'reuse') {
      this.audit.log({
        action: 'auth.refresh.reuse', resource: 'session', actorId: outcome.userId,
        resourceId: outcome.familyId, outcome: 'failure',
      });
      throw new UnauthorizedException('Sesión inválida');
    }
    if (outcome.status === 'invalid') {
      this.audit.log({ action: 'auth.refresh', resource: 'session', actorId: outcome.userId, outcome: 'failure' });
      throw new UnauthorizedException('Sesión inválida');
    }
    this.audit.log({ action: 'auth.refresh', resource: 'session', actorId: outcome.user.id });
    return this.issueSession(outcome.user, outcome.token);
  }

  async logout(userId: string): Promise<void> {
    await this.usersService.incrementTokenVersion(userId);
    await this.refreshTokens.update({ userId, revokedAt: IsNull() }, { revokedAt: new Date() });
    this.audit.log({ action: 'auth.logout', resource: 'session', actorId: userId });
  }
}
