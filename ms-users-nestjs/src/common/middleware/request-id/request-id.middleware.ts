import { Injectable, NestMiddleware } from '@nestjs/common';

import { NextFunction, Request, Response } from 'express';

import { randomUUID } from 'node:crypto';

import { requestContext } from '../../context/request-context.js';

type RequestWithId = Request & {
  requestId?: string;
};

@Injectable()
export class RequestIdMiddleware implements NestMiddleware {
  use(req: RequestWithId, res: Response, next: NextFunction): void {
    const received = req.header('x-request-id');

    const isValid = received && /^[A-Za-z0-9._-]{1,64}$/.test(received);

    const requestId = isValid ? received : randomUUID();

    req.requestId = requestId;

    res.setHeader('X-Request-Id', requestId);

    /*
     * El resto de la petición se ejecuta dentro
     * de un contexto AsyncLocalStorage para que
     * la auditoría conozca requestId e IP.
     * req.ip respeta 'trust proxy'.
     */
    requestContext.run(
      { requestId, ip: req.ip ?? null, request: req as RequestWithId & { user?: { userId?: string } } },
      () => next(),
    );
  }
}
