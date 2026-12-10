import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';

import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import {
  EmailCodeDto, GoogleCompleteDto, GoogleRegisterDto, PasswordChangeRequiredDto, PasswordResetConfirmDto, PasswordResetRequestDto,
} from './verification.dto.js';
import { PasswordResetService } from '../users/password-reset.service.js';
import { Throttle } from '@nestjs/throttler';
import { AuthService, REFRESH_TOKEN, type WithRefreshToken } from './auth.service.js';
import { Public } from './decorators/public/public.decorator.js';
import { LoginDto } from './dto/login.dto/login.dto.js';
import { CurrentUser } from './decorators/current-user/current-user.decorator.js';
import type { AuthenticatedUser } from './interfaces/authenticated-user/authenticated-user.interface.js';

/*
 * Refresh token: solo en cookie HttpOnly,
 * SameSite=Strict y limitada a /api/v1/auth.
 */
const REFRESH_COOKIE = 'secureshop_refresh';
const REFRESH_COOKIE_PATH = '/api/v1/auth';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly config: ConfigService,
    private readonly passwordReset: PasswordResetService,
  ) {}

  private refreshCookieOptions() {
    return {
      httpOnly: true,
      sameSite: 'strict' as const,
      secure: this.config.get<string>('NODE_ENV') === 'production',
      path: REFRESH_COOKIE_PATH,
    };
  }

  /*
   * Si el resultado trae refresh token (sesión
   * emitida), se envía como cookie y se retira
   * del objeto; el cuerpo conserva su forma.
   */
  private deliver<T extends object>(response: Response, result: T): T {
    const token = (result as WithRefreshToken)[REFRESH_TOKEN];
    if (typeof token === 'string') {
      response.cookie(REFRESH_COOKIE, token, {
        ...this.refreshCookieOptions(),
        maxAge: (this.config.get<number>('REFRESH_TOKEN_TTL_SECONDS') ?? 604800) * 1000,
      });
      response.setHeader('Cache-Control', 'no-store');
      delete (result as WithRefreshToken)[REFRESH_TOKEN];
    }
    return result;
  }

  private clearRefreshCookie(response: Response) {
    response.clearCookie(REFRESH_COOKIE, this.refreshCookieOptions());
  }

  @Public()
  @Get('google')
  @Throttle({ default: { limit: 15, ttl: 60_000 } })
  async google(@Res() response: Response) {
    const { state, url } = await this.authService.startGoogle();
    const secure = this.config.getOrThrow<string>('GOOGLE_REDIRECT_URI').startsWith('https:');
    response.cookie('secureshop_google_state', state, { httpOnly: true, sameSite: 'lax', secure, maxAge: 600000, path: '/api/v1/auth/google' });
    response.setHeader('Cache-Control', 'no-store');
    response.redirect(url);
  }

  @Public()
  @Get('google/callback')
  async googleCallback(
    @Query('state') state: string | undefined,
    @Query('code') code: string | undefined,
    @Req() request: Request,
    @Res() response: Response,
  ) {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    if (typeof state === 'string' && state.startsWith('gmail.')) {
      response.type('text').send('Copia la URL completa de esta pagina en la terminal local de configuracion de Gmail.');
      return;
    }
    const target = new URL('/auth/login', this.config.getOrThrow<string>('AUTH_FRONTEND_URL'));
    const cookie = request.headers.cookie?.match(/(?:^|;\s*)secureshop_google_state=([a-f0-9-]+)(?:;|$)/)?.[1];
    response.clearCookie('secureshop_google_state', { path: '/api/v1/auth/google' });
    try {
      if (typeof code !== 'string' || !code || typeof state !== 'string' || state !== cookie) throw new Error();
      target.hash = new URLSearchParams({ googleTicket: await this.authService.finishGoogle(state, code) }).toString();
    } catch {
      target.hash = 'googleError=1';
    }
    response.redirect(target.toString());
  }

  @Public()
  @Post('google/complete')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 15, ttl: 60_000 } })
  async completeGoogle(@Body() dto: GoogleCompleteDto, @Res({ passthrough: true }) response: Response) {
    return this.deliver(response, await this.authService.completeGoogle(dto));
  }

  @Public()
  @Post('google/register')
  @HttpCode(HttpStatus.ACCEPTED)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  registerGoogle(@Body() dto: GoogleRegisterDto) {
    return this.authService.registerGoogle(dto);
  }

  /*
   * CWE-1393: cambio obligatorio de la
   * contraseña inicial; emite la sesión igual
   * que el login (cuerpo + cookie de refresh).
   */
  @Public()
  @Post('password-change-required')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async passwordChangeRequired(@Body() dto: PasswordChangeRequiredDto, @Res({ passthrough: true }) response: Response) {
    return this.deliver(response, await this.authService.completePasswordChange(dto));
  }

  /*
   * CWE-640 / CWE-204: solicitud de enlace de
   * restablecimiento. Siempre 202 con el
   * mismo mensaje.
   */
  @Public()
  @Post('password-reset/request')
  @HttpCode(HttpStatus.ACCEPTED)
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  requestPasswordReset(@Body() dto: PasswordResetRequestDto) {
    return this.passwordReset.requestPublic(dto.identifier);
  }

  @Public()
  @Post('password-reset/confirm')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  confirmPasswordReset(@Body() dto: PasswordResetConfirmDto) {
    return this.passwordReset.confirm(dto.token, dto.newPassword);
  }

  @Public()
  @Post('email-code/verify')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async verifyEmail(@Body() dto: EmailCodeDto, @Res({ passthrough: true }) response: Response) {
    return this.deliver(response, await this.authService.verifyEmail(dto));
  }

  /*
   * Rotación del refresh token (cookie).
   * Devuelve la misma forma que el login.
   */
  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async refresh(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    response.setHeader('Cache-Control', 'no-store');
    const cookie = request.headers.cookie?.match(/(?:^|;\s*)secureshop_refresh=([A-Za-z0-9_-]{43})(?:;|$)/)?.[1];
    try {
      return this.deliver(response, await this.authService.refresh(cookie));
    } catch (error) {
      this.clearRefreshCookie(response);
      throw error;
    }
  }

  /*
   * Ruta pública.
   */
  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @Throttle({
    default: {
      limit: 5,
      ttl: 60_000,
    },
  })
  async login(
    @Body()
    dto: LoginDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    return this.deliver(response, await this.authService.login(dto));
  }

  /*
   * Requiere JWT.
   *
   * No requiere rol particular.
   */
  @Get('me')
  me(
    @CurrentUser()
    user: AuthenticatedUser,
  ) {
    return user;
  }

  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(
    @CurrentUser()
    user: AuthenticatedUser,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    await this.authService.logout(user.userId);
    this.clearRefreshCookie(response);
  }
}
