import { describe, expect, it } from '@jest/globals';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Writable } from 'node:stream';
import { pino } from 'pino';
import { loadConfig } from '../../config/app-config.js';
import {
  buildLoggerParams,
  REDACTED_PATHS,
  requestIdMiddleware,
  resolveRequestId,
  stripQuery,
} from './logger-options.js';

function captureLogger() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _enc, done) {
      lines.push(chunk.toString());
      done();
    },
  });
  const logger = pino(
    { redact: { paths: [...REDACTED_PATHS], censor: '[REDACTED]' } },
    stream,
  );
  return { logger, output: () => lines.join('') };
}

function fakeExchange(header?: string) {
  const headers: Record<string, string> = {};
  const req = {
    headers: header ? { 'x-request-id': header } : {},
  } as unknown as IncomingMessage & { id?: unknown };
  const res = {
    setHeader: (k: string, v: string) => {
      headers[k] = v;
    },
  } as unknown as ServerResponse;
  return { req, res, headers };
}

describe('log redaction', () => {
  it('redacts credentials, tokens, location and contact data', () => {
    const { logger, output } = captureLogger();
    logger.info({
      req: {
        headers: { authorization: 'Bearer abc.def.ghi', cookie: 'sid=1' },
      },
      body: {
        refreshToken: 'rt-secret',
        idToken: 'google-id-token',
        latitude: 45.4642,
        longitude: 9.19,
        exactAddress: 'Via Roma 1',
        email: 'player@example.com',
      },
      config: { databaseUrl: 'postgres://u:pw@h/db' },
    });
    const text = output();
    for (const secret of [
      'abc.def.ghi',
      'sid=1',
      'rt-secret',
      'google-id-token',
      '45.4642',
      '9.19',
      'Via Roma',
      'player@example.com',
      'pw@h',
    ]) {
      expect(text).not.toContain(secret);
    }
    expect(text).toContain('[REDACTED]');
  });

  it('logs request paths without query strings', () => {
    expect(stripQuery('/v1/search?lat=45.46&lng=9.19')).toBe('/v1/search');
    expect(stripQuery('/health/ready')).toBe('/health/ready');
    expect(stripQuery(undefined)).toBe('');
  });

  it('serializes only minimal request metadata', () => {
    const params = buildLoggerParams(
      loadConfig({ APP_ENV: 'test', DATABASE_URL: 'postgres://u:p@h/db' }),
    );
    const options = params.pinoHttp as {
      serializers: { req: (r: unknown) => unknown };
    };
    expect(
      options.serializers.req({
        id: 'r1',
        method: 'POST',
        url: '/v1/x?token=abc',
        headers: { authorization: 'Bearer x' },
        body: { latitude: 1 },
      }),
    ).toEqual({ id: 'r1', method: 'POST', path: '/v1/x' });
  });
});

describe('request IDs', () => {
  it('reuses a well-formed incoming request ID and echoes it', () => {
    const { req, res, headers } = fakeExchange('client-req-12345678');
    expect(resolveRequestId(req, res)).toBe('client-req-12345678');
    expect(headers['X-Request-Id']).toBe('client-req-12345678');
  });

  it('replaces malformed incoming IDs to prevent log injection', () => {
    const { req, res } = fakeExchange('bad\nid');
    expect(resolveRequestId(req, res)).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('assigns the ID before body parsing and keeps it stable', () => {
    const { req, res } = fakeExchange();
    let called = false;
    requestIdMiddleware(req, res, () => {
      called = true;
    });
    expect(called).toBe(true);
    const first = req.id;
    expect(resolveRequestId(req, res)).toBe(first);
  });
});
