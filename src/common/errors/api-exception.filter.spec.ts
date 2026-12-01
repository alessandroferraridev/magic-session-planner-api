import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  ArgumentsHost,
  BadRequestException,
  HttpStatus,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiException, ErrorCode } from './api-error.js';
import { ApiExceptionFilter } from './api-exception.filter.js';

function createHost(requestId: unknown = 'req-1') {
  const headers: Record<string, string> = {};
  const response = {
    statusCode: 0,
    body: undefined as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    },
    getHeader: (name: string) => headers[name],
    setHeader: (name: string, value: string) => {
      headers[name] = value;
    },
  };
  const host = {
    switchToHttp: () => ({
      getRequest: () => ({ id: requestId }),
      getResponse: () => response,
    }),
  } as unknown as ArgumentsHost;
  return { host, response, headers };
}

describe('ApiExceptionFilter', () => {
  const filter = new ApiExceptionFilter();

  let errorSpy: ReturnType<typeof jest.spyOn>;

  beforeEach(() => {
    errorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
  });

  it('keeps code, message and field errors of application exceptions', () => {
    const { host, response } = createHost();
    filter.catch(
      new ApiException(
        ErrorCode.VALIDATION_FAILED,
        HttpStatus.BAD_REQUEST,
        'Bad',
        [{ field: 'radiusKm', constraints: ['max'] }],
      ),
      host,
    );
    expect(response.statusCode).toBe(400);
    expect(response.body).toEqual({
      code: 'VALIDATION_FAILED',
      message: 'Bad',
      fieldErrors: [{ field: 'radiusKm', constraints: ['max'] }],
      requestId: 'req-1',
    });
  });

  it.each([
    [new NotFoundException('Cannot GET /secret/path'), 404, 'NOT_FOUND'],
    [new UnauthorizedException(), 401, 'UNAUTHENTICATED'],
    [new BadRequestException('raw parser detail'), 400, 'VALIDATION_FAILED'],
  ])(
    'maps framework exceptions to stable codes without their messages',
    (error, status, code) => {
      const { host, response } = createHost();
      filter.catch(error, host);
      expect(response.statusCode).toBe(status);
      expect(response.body).toMatchObject({ code, requestId: 'req-1' });
      expect(JSON.stringify(response.body)).not.toMatch(/secret|raw parser/);
    },
  );

  it('hides unexpected errors behind INTERNAL_ERROR and logs them', () => {
    const { host, response } = createHost();
    filter.catch(new Error('connect ECONNREFUSED postgres://u:pw@db'), host);
    expect(response.statusCode).toBe(500);
    expect(response.body).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'An unexpected error occurred',
      requestId: 'req-1',
    });
    expect(errorSpy).toHaveBeenCalled();
  });

  it('maps body-parser errors raised before routing', () => {
    const { host, response } = createHost();
    filter.catch(
      Object.assign(new Error('request entity too large'), {
        status: 413,
        type: 'entity.too.large',
      }),
      host,
    );
    expect(response.statusCode).toBe(413);
    expect(response.body).toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
  });

  it('adds Retry-After to throttling responses', () => {
    const { host, response, headers } = createHost();
    filter.catch(
      new ApiException(
        ErrorCode.RATE_LIMITED,
        HttpStatus.TOO_MANY_REQUESTS,
        'Slow down',
      ),
      host,
    );
    expect(response.statusCode).toBe(429);
    expect(headers['Retry-After']).toBe('60');
  });

  it('falls back when the request has no ID', () => {
    const { host, response } = createHost(null);
    filter.catch(new NotFoundException(), host);
    expect(response.body).toMatchObject({ requestId: 'unknown' });
  });
});
