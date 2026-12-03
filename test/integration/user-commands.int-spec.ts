import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import {
  findById,
  prepare,
  type TransactionRunner,
} from '../../src/commands/command-store.js';
import { DomainError } from '../../src/commands/domain-error.js';
import { pgTransactionRunner } from '../../src/commands/pg-transaction.js';
import {
  executeUserCommand,
  readCommandDeadline,
  readUserOutcome,
  runUserCommandAttempt,
  runUserCommandExpiry,
  type CommandHandlers,
} from '../../src/commands/user-command-execution.js';
import { migrate } from '../support/test-app.js';
import {
  createTestDatabase,
  testConfig,
  type TestDatabase,
} from '../support/test-database.js';

let keySeq = 0;
const newKey = () =>
  `0190f5e2-1c2b-7abc-8def-${(++keySeq).toString(16).padStart(12, '0')}`;

/** Handlers that write a marker row, fail with a domain error, or crash. */
const handlers: CommandHandlers = {
  'test.ok': async (tx, actorId) => {
    await tx.query(
      `INSERT INTO user_sync_cursors (user_id, revision) VALUES ($1, 0)
       ON CONFLICT DO NOTHING`,
      [actorId],
    );
    return { done: true };
  },
  'test.domain': async (tx, actorId) => {
    // This write must be rolled back with the savepoint.
    await tx.query(`UPDATE users SET display_name = 'Changed' WHERE id = $1`, [
      actorId,
    ]);
    throw new DomainError('TABLE_FULL', 409, '', [
      { field: 'session', constraints: ['full'] },
    ]);
  },
  'test.crash': async () => {
    throw new Error('worker crashed');
  },
};

describe('durable business command execution (real PostgreSQL)', () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  let tx: TransactionRunner;

  const user = async (status = 'active') => {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO users (id, status, display_name, created_at, updated_at, last_authenticated_at)
       VALUES ($1, $2, 'Original', now(), now(), now())`,
      [id, status],
    );
    return id;
  };
  const command = async (actorId: string, action: string, now = new Date()) =>
    (
      await tx((t) =>
        prepare(t, {
          actorKey: actorId,
          idempotencyKey: newKey(),
          action,
          requestDigest: 'digest',
          payload: { secret: 'input' },
          targetId: randomUUID(),
          now,
        }),
      )
    ).operation;
  const accept = (id: string) =>
    pool.query(
      `UPDATE command_operations SET status = 'queued', accepted_at = now() WHERE id = $1`,
      [id],
    );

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

  it('commits success with the actor revision and erases the input', async () => {
    const actor = await user();
    const op = await command(actor, 'test.ok');
    const summary = await runUserCommandAttempt(tx, op.id, handlers);
    expect(summary.status).toBe('succeeded');
    const stored = await tx((t) => findById(t, op.id));
    expect(stored).toMatchObject({
      status: 'succeeded',
      input: null,
      result: { done: true },
      syncRevision: 1,
    });
    // A redelivered step returns the stored outcome without a second effect.
    const again = await tx((t) =>
      executeUserCommand(t, op.id, new Date(), handlers),
    );
    expect(again.syncRevision).toBe(1);
  });

  it('rolls back a domain rejection to the savepoint and keeps only the outcome', async () => {
    const actor = await user();
    const op = await command(actor, 'test.domain');
    const done = await tx((t) =>
      executeUserCommand(t, op.id, new Date(), handlers),
    );
    expect(done).toMatchObject({
      status: 'rejected',
      errorCode: 'TABLE_FULL',
      result: {
        status: 409,
        fieldErrors: [{ field: 'session', constraints: ['full'] }],
      },
    });
    const { rows } = await pool.query(
      `SELECT display_name FROM users WHERE id = $1`,
      [actor],
    );
    expect(rows[0].display_name).toBe('Original');
  });

  it('rejects for an unavailable actor and expires past the deadline', async () => {
    const suspended = await user('suspended');
    const refused = await command(suspended, 'test.ok');
    expect(
      await tx((t) => executeUserCommand(t, refused.id, new Date(), handlers)),
    ).toMatchObject({ status: 'rejected', errorCode: 'ACCOUNT_UNAVAILABLE' });

    const actor = await user();
    const late = await command(actor, 'test.ok');
    const after = new Date(late.executionDeadlineAt.getTime() + 1);
    expect(
      await tx((t) => executeUserCommand(t, late.id, after, handlers)),
    ).toMatchObject({ status: 'expired', errorCode: 'OPERATION_EXPIRED' });
  });

  it('propagates crashes without an outcome so the step retries', async () => {
    const actor = await user();
    const op = await command(actor, 'test.crash');
    await expect(runUserCommandAttempt(tx, op.id, handlers)).rejects.toThrow(
      'worker crashed',
    );
    expect((await tx((t) => findById(t, op.id)))?.status).toBe('prepared');
    await expect(
      tx((t) => executeUserCommand(t, randomUUID(), new Date(), handlers)),
    ).rejects.toThrow('command operation not found');
    const unknown = await command(actor, 'test.unknown');
    await expect(
      runUserCommandAttempt(tx, unknown.id, handlers),
    ).rejects.toThrow('no handler');
  });

  it('arbitrates the deadline: before it nothing changes, after it the command expires once', async () => {
    const actor = await user();
    const op = await command(actor, 'test.ok');
    const deadline = await readCommandDeadline(tx, op.id);
    expect(deadline.deadlineAt).toBe(op.executionDeadlineAt.toISOString());
    expect((await runUserCommandExpiry(tx, op.id)).status).toBe('prepared');
    const later = () => new Date(op.executionDeadlineAt.getTime() + 1);
    expect((await runUserCommandExpiry(tx, op.id, later)).status).toBe(
      'expired',
    );
    // A late execution cannot win after expiry.
    expect((await runUserCommandAttempt(tx, op.id, handlers)).status).toBe(
      'expired',
    );
    await expect(readCommandDeadline(tx, randomUUID())).rejects.toThrow();
    await expect(runUserCommandExpiry(tx, randomUUID())).rejects.toThrow();
  });

  it('reads outcomes with a bounded lock: busy while a worker holds the row', async () => {
    const actor = await user();
    const op = await command(actor, 'test.ok');
    await accept(op.id);
    const holder = await pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query(
        `SELECT id FROM command_operations WHERE id = $1 FOR UPDATE`,
        [op.id],
      );
      expect(
        (await tx((t) => readUserOutcome(t, op.id, actor, new Date()))).kind,
      ).toBe('busy');
    } finally {
      await holder.query('ROLLBACK');
      holder.release();
    }
    expect(
      (await tx((t) => readUserOutcome(t, op.id, randomUUID(), new Date())))
        .kind,
    ).toBe('not-found');
    const read = await tx((t) =>
      readUserOutcome(
        t,
        op.id,
        actor,
        new Date(op.executionDeadlineAt.getTime() + 1),
      ),
    );
    expect(read).toMatchObject({
      kind: 'found',
      operation: { status: 'expired' },
    });
  });
});
