import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Params } from 'nestjs-pino';
import type { AppConfig } from '../../config/app-config.js';

export const REQUEST_ID_HEADER = 'x-request-id';
const REQUEST_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;

/**
 * Paths removed from every log line. Covers credentials and the personal or
 * location data defined as sensitive by the privacy specification, wherever
 * they appear in structured log objects.
 */
export const REDACTED_PATHS: readonly string[] = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.secret',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.idToken',
  '*.identityToken',
  '*.authorizationCode',
  '*.code_verifier',
  '*.databaseUrl',
  '*.connectionString',
  '*.latitude',
  '*.longitude',
  '*.address',
  '*.exactAddress',
  '*.email',
];

type RequestWithId = IncomingMessage & { id?: unknown };

/**
 * Accepts a well-formed incoming request ID, otherwise generates one, and
 * stores it on the request. Reuses an ID already assigned earlier in the chain.
 */
export function resolveRequestId(
  req: RequestWithId,
  res: ServerResponse,
): string {
  if (typeof req.id === 'string') return req.id;
  const header = req.headers[REQUEST_ID_HEADER];
  const incoming = Array.isArray(header) ? header[0] : header;
  const id =
    incoming && REQUEST_ID_PATTERN.test(incoming) ? incoming : randomUUID();
  res.setHeader('X-Request-Id', id);
  req.id = id;
  return id;
}

/**
 * Express middleware registered before body parsing, so errors raised by the
 * parser (413, malformed JSON) still carry a request ID.
 */
export function requestIdMiddleware(
  req: RequestWithId,
  res: ServerResponse,
  next: () => void,
): void {
  resolveRequestId(req, res);
  next();
}

/** Logs the path only: query strings may carry data that must not be retained. */
export function stripQuery(url: string | undefined): string {
  if (!url) return '';
  const index = url.indexOf('?');
  return index === -1 ? url : url.slice(0, index);
}

export function buildLoggerParams(config: AppConfig): Params {
  return {
    pinoHttp: {
      level: config.logLevel,
      genReqId: resolveRequestId,
      redact: { paths: [...REDACTED_PATHS], censor: '[REDACTED]' },
      // Request bodies are never logged; only minimal request metadata.
      serializers: {
        req: (req: { id: unknown; method: string; url: string }) => ({
          id: req.id,
          method: req.method,
          path: stripQuery(req.url),
        }),
        res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
      },
      customProps: () => ({ appEnv: config.appEnv }),
    },
  };
}
