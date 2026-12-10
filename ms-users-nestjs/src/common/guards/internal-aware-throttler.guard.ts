import { ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import {
  InjectThrottlerOptions,
  InjectThrottlerStorage,
  ThrottlerGuard,
  type ThrottlerModuleOptions,
  type ThrottlerStorage,
} from '@nestjs/throttler';
import {
  INTERNAL_API_KEY_HEADER,
  internalKeyDigest,
  matchesInternalApiKey,
} from '../security/internal-api-key.js';

/*
 * Product Service y Order Service llaman
 * a /auth/me y /internal/users/:id desde
 * una misma IP de contenedor: con el límite
 * por IP compartirían un único contador.
 * Solo se omite el rate limiting cuando la
 * petición trae una X-Internal-Api-Key válida;
 * el resto del tráfico se limita igual que antes.
 */
@Injectable()
export class InternalAwareThrottlerGuard extends ThrottlerGuard {
  private readonly expectedKey: Buffer;

  constructor(
    @InjectThrottlerOptions() options: ThrottlerModuleOptions,
    @InjectThrottlerStorage() storageService: ThrottlerStorage,
    reflector: Reflector,
    config: ConfigService,
  ) {
    super(options, storageService, reflector);
    this.expectedKey = internalKeyDigest(config.getOrThrow<string>('INTERNAL_API_KEY'));
  }

  protected override async shouldSkip(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<{
      headers: Record<string, string | string[] | undefined>;
    }>();
    return matchesInternalApiKey(request.headers?.[INTERNAL_API_KEY_HEADER], this.expectedKey);
  }
}
