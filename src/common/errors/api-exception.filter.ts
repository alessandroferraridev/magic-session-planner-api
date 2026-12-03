import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { DomainError } from '../../commands/domain-error.js';
import {
  ApiErrorDto,
  ApiException,
  codeForStatus,
  defaultMessage,
  ErrorCode,
} from './api-error.js';

type RequestWithId = Request & { id?: unknown };

/** Errors raised by body-parser before routing (e.g. oversized bodies). */
interface HttpLikeError {
  status?: unknown;
  statusCode?: unknown;
  type?: unknown;
}

function statusOf(exception: unknown): number {
  if (exception instanceof HttpException) return exception.getStatus();
  if (exception instanceof DomainError) return exception.status;
  const candidate = exception as HttpLikeError | null;
  const status = candidate?.status ?? candidate?.statusCode;
  if (
    typeof status === 'number' &&
    status >= 400 &&
    status < 600 &&
    typeof candidate?.type === 'string'
  ) {
    return status;
  }
  return HttpStatus.INTERNAL_SERVER_ERROR;
}

/**
 * Converts every error into the documented envelope
 * `{ code, message, fieldErrors?, requestId }`.
 * Messages of non-ApiException errors are replaced by stable defaults so
 * internal details (SQL, stack traces, connection strings) never reach clients.
 */
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ApiExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<RequestWithId>();
    const response = http.getResponse<Response>();
    const status = statusOf(exception);
    const requestId =
      typeof request.id === 'string' || typeof request.id === 'number'
        ? String(request.id)
        : 'unknown';

    let body: ApiErrorDto;
    if (exception instanceof ApiException || exception instanceof DomainError) {
      body = {
        code: exception.code as ErrorCode,
        message:
          exception.message || defaultMessage(exception.code as ErrorCode),
        ...(exception.fieldErrors
          ? { fieldErrors: exception.fieldErrors }
          : {}),
        requestId,
      };
    } else {
      const code = codeForStatus(status);
      body = { code, message: defaultMessage(code), requestId };
    }

    if (status >= 500) {
      this.logger.error(
        { err: exception, requestId, code: body.code },
        'Unhandled request error',
      );
    }

    if (
      body.code === ErrorCode.RATE_LIMITED &&
      !response.getHeader('Retry-After')
    ) {
      const retryAfter = (exception as { retryAfterSeconds?: unknown })
        .retryAfterSeconds;
      response.setHeader(
        'Retry-After',
        String(typeof retryAfter === 'number' ? retryAfter : 60),
      );
    }
    response.status(status).json(body);
  }
}
