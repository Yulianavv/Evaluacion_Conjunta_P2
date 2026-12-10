import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  INTERNAL_API_KEY_HEADER,
  internalKeyDigest,
  matchesInternalApiKey,
} from '../../common/security/internal-api-key.js';

export { INTERNAL_API_KEY_HEADER };

/*
 * Solo servicios internos (Order Service)
 * conocen la clave compartida.
 * Se comparan digests para que la
 * comparación sea de tiempo constante.
 */
@Injectable()
export class InternalApiKeyGuard implements CanActivate {
  private readonly expected: Buffer;

  constructor(config: ConfigService) {
    this.expected = internalKeyDigest(config.getOrThrow<string>('INTERNAL_API_KEY'));
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<{
      headers: Record<string, string | string[] | undefined>;
    }>();
    const provided = request.headers[INTERNAL_API_KEY_HEADER];

    if (!matchesInternalApiKey(provided, this.expected)) {
      throw new UnauthorizedException('Acceso no autorizado');
    }

    return true;
  }
}
