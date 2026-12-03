import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import SwaggerParser from '@apidevtools/swagger-parser';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { startTestApp } from '../support/test-app.js';
import { REMOTE_ENV_SECRETS, testConfig } from '../support/test-database.js';

// Documentation exposure only: skip compiling the Workflow routes.
const NO_WORKFLOW_RUNTIME = { workflowRuntime: false };

const UNREACHABLE_DB = 'postgres://nobody:nothing@127.0.0.1:1/missing';

type OpenApiDoc = {
  paths: Record<string, Record<string, { operationId?: string }>>;
  components?: { securitySchemes?: Record<string, { scheme?: string }> };
};

describe.each([
  ['test', {}],
  // Staging may run with NODE_ENV=production; exposure follows APP_ENV only.
  ['staging', { ...REMOTE_ENV_SECRETS, NODE_ENV: 'production' }],
])('OpenAPI exposure in %s', (appEnv, extra) => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await startTestApp(
      testConfig(UNREACHABLE_DB, { APP_ENV: appEnv, ...extra }),
      NO_WORKFLOW_RUNTIME,
    );
  });

  afterAll(async () => {
    await app?.close();
  });

  it('serves Swagger UI at /docs', async () => {
    const res = await request(app.getHttpServer()).get('/docs').expect(200);
    expect(res.text).toContain('swagger-ui');
  });

  it('serves a valid OpenAPI document at /docs-json', async () => {
    const res = await request(app.getHttpServer())
      .get('/docs-json')
      .expect(200);
    const doc = res.body as OpenApiDoc;
    await expect(
      SwaggerParser.validate(structuredClone(res.body)),
    ).resolves.toBeDefined();

    const operationIds = Object.values(doc.paths).flatMap((methods) =>
      Object.values(methods).map((op) => op.operationId),
    );
    expect(operationIds).not.toContain(undefined);
    expect(new Set(operationIds).size).toBe(operationIds.length);
    expect(operationIds).toEqual(
      expect.arrayContaining(['getLiveness', 'getReadiness']),
    );
    expect(doc.components?.securitySchemes?.bearer?.scheme).toBe('bearer');
  });

  it('does not expose a YAML document', async () => {
    await request(app.getHttpServer()).get('/docs-yaml').expect(404);
  });
});

describe('OpenAPI on a deployed function (VERCEL set)', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    process.env.VERCEL = '1';
    app = await startTestApp(
      testConfig(UNREACHABLE_DB, { APP_ENV: 'staging', ...REMOTE_ENV_SECRETS }),
      NO_WORKFLOW_RUNTIME,
    );
  });

  afterAll(async () => {
    delete process.env.VERCEL;
    await app?.close();
  });

  it('serves a Swagger UI page with pinned CDN assets', async () => {
    const res = await request(app.getHttpServer()).get('/docs').expect(200);
    expect(res.headers['content-type']).toMatch('text/html');
    expect(res.text).toContain('cdn.jsdelivr.net/npm/swagger-ui-dist@');
    expect(res.text).not.toContain('./docs/swagger-ui-bundle.js');
  });

  it('still serves the OpenAPI JSON document', async () => {
    const res = await request(app.getHttpServer())
      .get('/docs-json')
      .expect(200);
    await expect(
      SwaggerParser.validate(structuredClone(res.body)),
    ).resolves.toBeDefined();
  });
});

describe('OpenAPI exposure in production', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await startTestApp(
      testConfig(UNREACHABLE_DB, {
        APP_ENV: 'production',
        ...REMOTE_ENV_SECRETS,
      }),
      NO_WORKFLOW_RUNTIME,
    );
  });

  afterAll(async () => {
    await app?.close();
  });

  it.each(['/docs', '/docs-json', '/docs-yaml', '/docs/swagger-ui-init.js'])(
    '%s is not registered',
    async (path) => {
      const res = await request(app.getHttpServer()).get(path).expect(404);
      expect(res.body).toMatchObject({ code: 'NOT_FOUND' });
    },
  );

  it('still serves health routes', async () => {
    await request(app.getHttpServer()).get('/health/live').expect(200);
  });
});
