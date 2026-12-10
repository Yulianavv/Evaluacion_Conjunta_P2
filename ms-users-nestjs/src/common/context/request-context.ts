import { AsyncLocalStorage } from 'node:async_hooks';

/*
 * Contexto por petición (requestId, IP y
 * la petición misma para leer req.user
 * después de la autenticación).
 * Evita pasar estos datos por cada método
 * solo para registrarlos en auditoría.
 */
export interface RequestContext {
  requestId: string;
  ip: string | null;
  request: { user?: { userId?: string } };
}

export const requestContext = new AsyncLocalStorage<RequestContext>();
