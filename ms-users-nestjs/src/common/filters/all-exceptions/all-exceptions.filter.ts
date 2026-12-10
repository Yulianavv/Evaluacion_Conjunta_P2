import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';

import { Request, Response } from 'express';
import { isSodViolation, SOD_VIOLATION_MESSAGE } from '../../security/role-conflicts.js';

type RequestWithId = Request & {
  requestId?: string;
};

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();

    const response = ctx.getResponse<Response>();

    const request = ctx.getRequest<RequestWithId>();

    const isHttpException = exception instanceof HttpException;

    /*
     * Respaldo: si el trigger de separación de
     * funciones rechaza una fila por una ruta no
     * controlada, se responde 409 y no 500.
     */
    const sodViolation = !isHttpException && isSodViolation(exception);

    const status = isHttpException
      ? exception.getStatus()
      : sodViolation ? HttpStatus.CONFLICT : HttpStatus.INTERNAL_SERVER_ERROR;

    let message: string | string[] = sodViolation ? SOD_VIOLATION_MESSAGE : 'Internal server error';

    if (isHttpException) {
      const exceptionResponse = exception.getResponse();

      if (typeof exceptionResponse === 'string') {
        message = exceptionResponse;
      } else if (
        typeof exceptionResponse === 'object' &&
        exceptionResponse !== null &&
        'message' in exceptionResponse
      ) {
        message = (
          exceptionResponse as {
            message: string | string[];
          }
        ).message;
      }
    }

    if (status >= HttpStatus.INTERNAL_SERVER_ERROR) {
      this.logger.error(
        `${request.method} ${request.url}`,
        exception instanceof Error ? exception.stack : undefined,
      );
    }

    response.status(status).json({
      statusCode: status,
      message,
      timestamp: new Date().toISOString(),
      path: request.url,
      requestId: request.requestId,
    });
  }
}
