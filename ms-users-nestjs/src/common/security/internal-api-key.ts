import { createHash, timingSafeEqual } from 'node:crypto';

export const INTERNAL_API_KEY_HEADER = 'x-internal-api-key';

export const internalKeyDigest = (value: string) => createHash('sha256').update(value).digest();

/*
 * Se comparan digests SHA-256 para que la
 * comparación sea de tiempo constante y
 * no dependa de la longitud recibida.
 */
export function matchesInternalApiKey(provided: unknown, expected: Buffer): boolean {
  return typeof provided === 'string' && timingSafeEqual(internalKeyDigest(provided), expected);
}
