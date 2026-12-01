import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import {
  createTestDatabase,
  testConfig,
  type TestDatabase,
} from '../support/test-database.js';
import { migrate, startTestApp } from '../support/test-app.js';

describe('health over HTTP with a migrated PostGIS database', () => {
  let db: TestDatabase;
  let app: NestExpressApplication;

  beforeAll(async () => {
    db = await createTestDatabase();
    const config = testConfig(db.url);
    await migrate(db.url, config);
    app = await startTestApp(config);
  });

  afterAll(async () => {
    await app?.close();
    await db?.drop();
  });

  it('GET /health/live returns ok without caching', async () => {
    const res = await request(app.getHttpServer())
      .get('/health/live')
      .expect(200);
    expect(res.body).toEqual({ status: 'ok' });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('GET /health/ready reports database and schema readiness', async () => {
    const res = await request(app.getHttpServer())
      .get('/health/ready')
      .expect(200);
    expect(res.body).toEqual({
      status: 'ok',
      checks: { database: 'up', schema: 'current' },
    });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('reports the deployed revision on health routes', async () => {
    const res = await request(app.getHttpServer()).get('/health/live');
    expect(res.headers['x-api-revision']).toBe('local');
  });

  it('echoes a client request ID and generates one otherwise', async () => {
    const echoed = await request(app.getHttpServer())
      .get('/health/live')
      .set('X-Request-Id', 'app-request-0001');
    expect(echoed.headers['x-request-id']).toBe('app-request-0001');

    const generated = await request(app.getHttpServer()).get('/health/live');
    expect(generated.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('keeps health outside the /v1 prefix', async () => {
    const res = await request(app.getHttpServer())
      .get('/v1/health/ready')
      .expect(404);
    expect(res.body).toEqual({
      code: 'NOT_FOUND',
      message: 'Resource not found',
      requestId: res.headers['x-request-id'],
    });
  });

  it('rejects oversized bodies with PAYLOAD_TOO_LARGE before routing', async () => {
    const res = await request(app.getHttpServer())
      .post('/v1/anything')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ text: 'x'.repeat(17 * 1024) }))
      .expect(413);
    expect(res.body).toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
    expect(res.body.requestId).toBe(res.headers['x-request-id']);
  });

  it('rejects malformed JSON with the error envelope', async () => {
    const res = await request(app.getHttpServer())
      .post('/v1/anything')
      .set('Content-Type', 'application/json')
      .send('{"broken":')
      .expect(400);
    expect(res.body).toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});

describe('health over HTTP when the database is unreachable', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    // Port 1 on loopback refuses connections immediately.
    app = await startTestApp(
      testConfig('postgres://nobody:nothing@127.0.0.1:1/missing'),
    );
  });

  afterAll(async () => {
    await app?.close();
  });

  it('stays live', async () => {
    await request(app.getHttpServer()).get('/health/live').expect(200);
  });

  it('is not ready and returns only minimal status', async () => {
    const res = await request(app.getHttpServer())
      .get('/health/ready')
      .expect(503);
    expect(res.body).toEqual({
      status: 'unavailable',
      checks: { database: 'down', schema: 'unknown' },
    });
    expect(JSON.stringify(res.body)).not.toMatch(
      /127\.0\.0\.1|ECONNREFUSED|nobody/,
    );
  });
});
