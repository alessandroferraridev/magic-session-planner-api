import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
} from '@jest/globals';
import type { NestExpressApplication } from '@nestjs/platform-express';
import pg from 'pg';
import request from 'supertest';
import {
  COMMAND_STARTER,
  COMMAND_WAIT_MS,
} from '../../src/commands/command-starter.js';
import { countProbeEffects } from '../../src/commands/command-store.js';
import { MAX_KEY_AGE_MS } from '../../src/commands/idempotency.js';
import { pgTransactionRunner } from '../../src/commands/pg-transaction.js';
import { InlineCommandStarter } from '../support/inline-command-starter.js';
import { migrate, startTestApp } from '../support/test-app.js';
import {
  createTestDatabase,
  testConfig,
  type TestDatabase,
} from '../support/test-database.js';

const PROBE_ENV = {
  COMMAND_PROBE_ENABLED: 'true',
  COMMAND_DIGEST_KEY: 'test-digest-key-'.padEnd(40, 'x'),
};
const WAIT_MS = 300;

let counter = 0;
/** Fresh UUIDv7 for "now" (or an offset), unique per call. */
function uuidV7(offsetMs = 0): string {
  const hex = (Date.now() + offsetMs).toString(16).padStart(12, '0');
  const tail = (++counter).toString(16).padStart(12, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7000-8000-${tail}`;
}

describe('durable command probe over HTTP', () => {
  let db: TestDatabase;
  let app: NestExpressApplication;
  let pool: pg.Pool;
  let starter: InlineCommandStarter;
  const tx = () => pgTransactionRunner(pool);
  const submit = (
    key: string | undefined,
    body: Record<string, unknown> = {},
  ) => {
    const req = request(app.getHttpServer()).post(
      '/v1/diagnostics/command-probe',
    );
    return (key ? req.set('Idempotency-Key', key) : req).send(body);
  };
  const effects = (id: string) => tx()((t) => countProbeEffects(t, id));

  beforeAll(async () => {
    db = await createTestDatabase();
    const config = testConfig(db.url, PROBE_ENV);
    await migrate(db.url, config);
    pool = new pg.Pool({ connectionString: db.url, max: 4 });
    starter = new InlineCommandStarter(pgTransactionRunner(pool));
    app = await startTestApp(config, {
      workflowRuntime: false,
      diagnostics: {
        providers: [
          { provide: COMMAND_STARTER, useValue: starter },
          { provide: COMMAND_WAIT_MS, useValue: WAIT_MS },
        ],
      },
    });
  });

  afterEach(async () => {
    await starter.settleAll();
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await db?.drop();
  });

  it('commits once and replays the same outcome for the same key', async () => {
    const key = uuidV7();
    const first = await submit(key).expect(200);
    expect(first.body).toMatchObject({
      status: 'succeeded',
      result: { effectId: first.body.operationId },
      errorCode: null,
    });
    expect(first.headers['cache-control']).toBe('no-store');

    const replay = await submit(key).expect(200);
    expect(replay.body.operationId).toBe(first.body.operationId);
    expect(replay.body.revision).toBe(first.body.revision);
    expect(starter.starts).toBe(1);
    expect(await effects(first.body.operationId)).toBe(1);
  });

  it('collapses concurrent duplicate requests into one operation and effect', async () => {
    const key = uuidV7();
    const responses = await Promise.all([1, 2, 3].map(() => submit(key)));
    const ids = new Set(responses.map((r) => r.body.operationId));
    expect(ids.size).toBe(1);
    await starter.settleAll();
    expect(await effects([...ids][0] as string)).toBe(1);
  });

  it('answers 202 with the pending contract when the outcome takes longer', async () => {
    const res = await submit(uuidV7(), { delayMs: WAIT_MS * 4 }).expect(202);
    expect(res.body).toMatchObject({
      status: 'queued',
      revision: 2,
      completedAt: null,
    });
    for (const field of [
      'operationId',
      'acceptedAt',
      'executionDeadlineAt',
      'serverTime',
    ]) {
      expect(typeof res.body[field]).toBe('string');
    }
    const deadline =
      Date.parse(res.body.executionDeadlineAt) -
      Date.parse(res.body.acceptedAt);
    expect(deadline).toBeGreaterThan(110_000);
    expect(deadline).toBeLessThanOrEqual(120_000);

    // The client does not poll: one explicit read after the work finished.
    await starter.settleAll();
    const read = await request(app.getHttpServer())
      .get(`/v1/diagnostics/command-probe/${res.body.operationId}`)
      .expect(200);
    expect(read.body).toMatchObject({
      status: 'succeeded',
      operationId: res.body.operationId,
    });
  });

  it('recovers from crashed step attempts before and after the commit', async () => {
    const before = await submit(uuidV7(), { failAttempts: 2 }).expect(200);
    expect(before.body.status).toBe('succeeded');
    expect(await effects(before.body.operationId)).toBe(1);

    const after = await submit(uuidV7(), { failAfterCommit: true }).expect(200);
    expect(after.body.status).toBe('succeeded');
    expect(await effects(after.body.operationId)).toBe(1);
  });

  it('returns a stable domain rejection without an effect', async () => {
    const key = uuidV7();
    const res = await submit(key, { outcome: 'reject' }).expect(409);
    expect(res.body).toMatchObject({ code: 'PROBE_REJECTED' });
    const replay = await submit(key, { outcome: 'reject' }).expect(409);
    expect(replay.body.code).toBe('PROBE_REJECTED');
  });

  it('rejects a reused key with a different request', async () => {
    const key = uuidV7();
    await submit(key).expect(200);
    const res = await submit(key, { delayMs: 5 }).expect(409);
    expect(res.body).toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  });

  it.each([
    ['missing', undefined, 400, 'INVALID_IDEMPOTENCY_KEY'],
    [
      'not a UUIDv7',
      '0b5d8a52-4c1f-4c53-9c4d-6f2f1a0b7c11',
      400,
      'INVALID_IDEMPOTENCY_KEY',
    ],
    ['from the future', uuidV7(60 * 60_000), 400, 'INVALID_IDEMPOTENCY_KEY'],
    [
      'older than 24 hours',
      uuidV7(-MAX_KEY_AGE_MS - 60_000),
      409,
      'IDEMPOTENCY_KEY_EXPIRED',
    ],
  ])(
    'refuses a %s key without storing a receipt',
    async (_label, key, status, code) => {
      const before = await pool.query(
        'SELECT count(*)::int AS n FROM command_operations',
      );
      const res = await submit(key).expect(status);
      expect(res.body.code).toBe(code);
      const after = await pool.query(
        'SELECT count(*)::int AS n FROM command_operations',
      );
      expect(after.rows[0].n).toBe(before.rows[0].n);
    },
  );

  it('validates the command body with the global pipe', async () => {
    const res = await submit(uuidV7(), { delayMs: -1, extra: true }).expect(
      400,
    );
    expect(res.body.code).toBe('VALIDATION_FAILED');
  });

  it('expires accepted work whose deadline passed, on explicit read', async () => {
    const res = await submit(uuidV7(), { delayMs: WAIT_MS * 3 }).expect(202);
    // Simulate the clock passing the deadline before the worker's lock.
    await pool.query(
      "UPDATE command_operations SET execution_deadline_at = now() - interval '1 second' WHERE id = $1",
      [res.body.operationId],
    );
    const read = await request(app.getHttpServer())
      .get(`/v1/diagnostics/command-probe/${res.body.operationId}`)
      .expect(200);
    expect(read.body).toMatchObject({
      status: 'expired',
      errorCode: 'OPERATION_EXPIRED',
    });
    await starter.settleAll();
    expect(await effects(res.body.operationId)).toBe(0);
  });

  it('hides unknown operations and rejects malformed IDs', async () => {
    const res = await request(app.getHttpServer())
      .get('/v1/diagnostics/command-probe/0b5d8a52-4c1f-4c53-9c4d-6f2f1a0b7c11')
      .expect(404);
    expect(res.body.code).toBe('OPERATION_NOT_FOUND');
    await request(app.getHttpServer())
      .get('/v1/diagnostics/command-probe/not-a-uuid')
      .expect(400);
  });

  it('documents the probe in OpenAPI on non-production environments', async () => {
    const doc = await request(app.getHttpServer())
      .get('/docs-json')
      .expect(200);
    expect(Object.keys(doc.body.paths)).toEqual(
      expect.arrayContaining([
        '/v1/diagnostics/command-probe',
        '/v1/diagnostics/command-probe/{operationId}',
      ]),
    );
  });
});

describe('command probe disabled', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await startTestApp(
      testConfig('postgres://nobody:nothing@127.0.0.1:1/missing'),
    );
  });

  afterAll(async () => {
    await app?.close();
  });

  it('does not register the route when the flag is off', async () => {
    const res = await request(app.getHttpServer())
      .post('/v1/diagnostics/command-probe')
      .set('Idempotency-Key', uuidV7())
      .send({})
      .expect(404);
    expect(res.body.code).toBe('NOT_FOUND');
  });
});
