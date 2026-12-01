import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import pg from 'pg';
import {
  countProbeEffects,
  executeProbe,
  expireIfPending,
  findById,
  markAccepted,
  prepare,
  readOutcome,
  type TransactionRunner,
} from '../../src/commands/command-store.js';
import { pgTransactionRunner } from '../../src/commands/pg-transaction.js';
import {
  runProbeAttempt,
  SimulatedCrash,
} from '../../src/commands/probe-execution.js';
import { migrate } from '../support/test-app.js';
import {
  createTestDatabase,
  testConfig,
  type TestDatabase,
} from '../support/test-database.js';

const ACTOR = 'actor-1';
const probe = (overrides: Partial<Record<string, unknown>> = {}) => ({
  delayMs: 0,
  failAttempts: 0,
  failAfterCommit: false,
  outcome: 'succeed',
  ...overrides,
});
let keySeq = 0;
const newKey = () =>
  `0190f5e2-1c2b-7abc-8def-${(++keySeq).toString(16).padStart(12, '0')}`;

describe('durable command store (real PostgreSQL)', () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  let tx: TransactionRunner;

  const prepared = async (
    payload = probe(),
    deadlineMs?: number,
    now = new Date(),
  ) =>
    (
      await tx((t) =>
        prepare(t, {
          actorKey: ACTOR,
          idempotencyKey: newKey(),
          action: 'probe',
          requestDigest: 'digest',
          payload,
          now,
          ...(deadlineMs !== undefined ? { deadlineMs } : {}),
        }),
      )
    ).operation;

  beforeAll(async () => {
    db = await createTestDatabase();
    await migrate(db.url, testConfig(db.url));
    pool = new pg.Pool({ connectionString: db.url, max: 4 });
    tx = pgTransactionRunner(pool);
  });

  afterAll(async () => {
    await pool?.end();
    await db?.drop();
  });

  it('converges concurrent duplicates on one receipt', async () => {
    const key = newKey();
    const results = await Promise.all(
      [1, 2, 3, 4].map(() =>
        tx((t) =>
          prepare(t, {
            actorKey: ACTOR,
            idempotencyKey: key,
            action: 'probe',
            requestDigest: 'digest',
            payload: probe(),
            now: new Date(),
          }),
        ),
      ),
    );
    expect(new Set(results.map((r) => r.operation.id)).size).toBe(1);
    expect(results.filter((r) => r.created)).toHaveLength(1);
  });

  it('prepares without any business effect and a two-minute deadline', async () => {
    const now = new Date('2026-12-01T12:00:00Z');
    const op = await prepared(probe(), undefined, now);
    expect(op.status).toBe('prepared');
    expect(op.executionDeadlineAt.getTime() - now.getTime()).toBe(120_000);
    expect(await tx((t) => countProbeEffects(t, op.id))).toBe(0);
  });

  it('accepts only prepared commands and never regresses a terminal outcome', async () => {
    const op = await prepared();
    const accepted = await tx((t) =>
      markAccepted(t, op.id, 'run-1', new Date()),
    );
    expect(accepted).toMatchObject({
      status: 'queued',
      runId: 'run-1',
      revision: 2,
    });

    const done = await tx((t) => executeProbe(t, op.id, new Date()));
    expect(done.status).toBe('succeeded');
    expect(
      await tx((t) => markAccepted(t, op.id, 'run-2', new Date())),
    ).toBeNull();
    expect((await tx((t) => findById(t, op.id)))?.status).toBe('succeeded');
  });

  it('commits the effect exactly once across redeliveries', async () => {
    const op = await prepared();
    const outcomes = await Promise.all(
      [1, 2, 3].map(() => tx((t) => executeProbe(t, op.id, new Date()))),
    );
    expect(outcomes.every((o) => o.status === 'succeeded')).toBe(true);
    expect(await tx((t) => countProbeEffects(t, op.id))).toBe(1);
    const stored = await tx((t) => findById(t, op.id));
    expect(stored?.input).toBeNull();
    expect(stored?.result).toEqual({ effectId: op.id });
  });

  it('records a domain rejection without a business effect', async () => {
    const op = await prepared(probe({ outcome: 'reject' }));
    const done = await tx((t) => executeProbe(t, op.id, new Date()));
    expect(done).toMatchObject({
      status: 'rejected',
      errorCode: 'PROBE_REJECTED',
    });
    expect(await tx((t) => countProbeEffects(t, op.id))).toBe(0);
  });

  it('lets expiry and execution race under one lock with a single winner', async () => {
    const op = await prepared(probe(), 1);
    const later = new Date(Date.now() + 10_000);
    const [a, b] = await Promise.all([
      tx((t) => executeProbe(t, op.id, later)),
      tx((t) => expireIfPending(t, op.id, later)),
    ]);
    expect(a.status).toBe('expired');
    expect(b.status).toBe('expired');
    expect(await tx((t) => countProbeEffects(t, op.id))).toBe(0);

    const winner = await prepared();
    await tx((t) => executeProbe(t, winner.id, new Date()));
    const late = await tx((t) =>
      expireIfPending(t, winner.id, new Date(Date.now() + 600_000)),
    );
    expect(late.status).toBe('succeeded');
  });

  it('retries after crashes before and after commit with one effect', async () => {
    const before = await prepared(probe({ failAttempts: 2 }));
    await expect(runProbeAttempt(tx, before.id, 1)).rejects.toBeInstanceOf(
      SimulatedCrash,
    );
    await expect(runProbeAttempt(tx, before.id, 2)).rejects.toBeInstanceOf(
      SimulatedCrash,
    );
    expect(await tx((t) => countProbeEffects(t, before.id))).toBe(0);
    await expect(runProbeAttempt(tx, before.id, 3)).resolves.toMatchObject({
      status: 'succeeded',
    });

    const after = await prepared(probe({ failAfterCommit: true }));
    await expect(runProbeAttempt(tx, after.id, 1)).rejects.toThrow(
      'after-commit',
    );
    await expect(runProbeAttempt(tx, after.id, 2)).resolves.toMatchObject({
      status: 'succeeded',
    });
    expect(await tx((t) => countProbeEffects(t, after.id))).toBe(1);
  });

  it('reads outcomes with a bounded lock, hides foreign rows and expires late work', async () => {
    const op = await prepared(probe(), 1_000);
    await tx((t) => markAccepted(t, op.id, 'run', new Date()));

    // A concurrent holder of the row lock makes the read report busy, not a guess.
    const holder = await pool.connect();
    await holder.query('BEGIN');
    await holder.query(
      'SELECT 1 FROM command_operations WHERE id = $1 FOR UPDATE',
      [op.id],
    );
    await expect(
      tx((t) => readOutcome(t, op.id, ACTOR, new Date())),
    ).resolves.toEqual({ kind: 'busy' });
    await holder.query('ROLLBACK');
    holder.release();

    await expect(
      tx((t) => readOutcome(t, op.id, 'someone-else', new Date())),
    ).resolves.toEqual({
      kind: 'not-found',
    });
    const read = await tx((t) =>
      readOutcome(t, op.id, ACTOR, new Date(Date.now() + 60_000)),
    );
    expect(read).toMatchObject({
      kind: 'found',
      operation: { status: 'expired', errorCode: 'OPERATION_EXPIRED' },
    });
  });

  it('enforces terminal consistency in the schema', async () => {
    const op = await prepared();
    await expect(
      tx((t) =>
        t.query(
          "UPDATE command_operations SET status = 'succeeded' WHERE id = $1",
          [op.id],
        ),
      ),
    ).rejects.toThrow(/command_operations_terminal_ck/);
  });
});
