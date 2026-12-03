import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { APPLE_TEST_ENV } from '../support/apple-env.js';
import { startTestApp } from '../support/test-app.js';
import { testConfig } from '../support/test-database.js';

const NO_DB = 'postgres://nobody:nothing@127.0.0.1:1/missing';

describe.each([
  ['default deployment (Apple disabled)', {}, ['google']],
  [
    'Apple enabled',
    { AUTH_PROVIDERS: 'google,apple', ...APPLE_TEST_ENV },
    ['google', 'apple'],
  ],
])('GET /v1/auth/providers — %s', (_name, env, expected) => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await startTestApp(testConfig(NO_DB, env));
  });

  afterAll(async () => {
    await app?.close();
  });

  it('lists the enabled providers without authentication or a database', async () => {
    const res = await request(app.getHttpServer())
      .get('/v1/auth/providers')
      .expect(200);
    expect(res.body.providers.map((p: { id: string }) => p.id)).toEqual(
      expected,
    );
    expect(res.headers['cache-control']).toBe('public, max-age=300');
  });

  it('is documented in OpenAPI', async () => {
    const doc = await request(app.getHttpServer())
      .get('/docs-json')
      .expect(200);
    expect(doc.body.paths['/v1/auth/providers'].get.operationId).toBe(
      'listAuthProviders',
    );
  });
});
