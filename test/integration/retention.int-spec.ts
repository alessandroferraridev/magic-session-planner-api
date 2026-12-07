import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type { TransactionRunner } from '../../src/commands/command-store.js';
import { pgTransactionRunner } from '../../src/commands/pg-transaction.js';
import { runRetention } from '../../src/maintenance/retention.js';
import { migrate } from '../support/test-app.js';
import {
  createTestDatabase,
  testConfig,
  type TestDatabase,
} from '../support/test-database.js';

const NOW = new Date('2026-12-02T03:00:00Z');
const days = (n: number) => new Date(NOW.getTime() - n * 24 * 60 * 60 * 1000);

describe('auth and command retention (real PostgreSQL)', () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  let tx: TransactionRunner;
  let userId: string;

  beforeAll(async () => {
    db = await createTestDatabase();
    await migrate(db.url, testConfig(db.url));
    pool = new pg.Pool({ connectionString: db.url, max: 2 });
    tx = pgTransactionRunner(pool);
  });

  afterAll(async () => {
    await pool?.end();
    await db?.drop();
  });

  beforeEach(async () => {
    for (const t of [
      'push_devices',
      'refresh_tokens',
      'auth_sessions',
      'auth_transactions',
      'auth_throttle_buckets',
      'command_operations',
    ]) {
      await pool.query(`DELETE FROM ${t}`);
    }
    userId = randomUUID();
    await pool.query(
      'INSERT INTO users (id, created_at, updated_at, last_authenticated_at) VALUES ($1, $2, $2, $2)',
      [userId, days(100)],
    );
  });

  async function session(input: {
    lastUsed: Date;
    absolute: Date;
    revoked?: Date;
  }) {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO auth_sessions (id, user_id, installation_hash, platform, created_at, last_used_at, absolute_expires_at, revoked_at)
       VALUES ($1, $2, 'h', 'android', $3, $3, $4, $5)`,
      [id, userId, input.lastUsed, input.absolute, input.revoked ?? null],
    );
    await pool.query(
      'INSERT INTO refresh_tokens (id, session_id, token_hash, created_at, expires_at) VALUES ($1, $2, $3, $4, $4)',
      [randomUUID(), id, randomUUID(), input.lastUsed],
    );
    return id;
  }

  const exists = async (table: string, id: string) =>
    (await pool.query(`SELECT 1 FROM ${table} WHERE id = $1`, [id]))
      .rowCount === 1;

  it('keeps active sessions and recent tombstones, purges sessions ended over 30 days ago', async () => {
    const active = await session({ lastUsed: days(1), absolute: days(-60) });
    const revokedRecently = await session({
      lastUsed: days(5),
      absolute: days(-60),
      revoked: days(10),
    });
    const revokedLongAgo = await session({
      lastUsed: days(40),
      absolute: days(-60),
      revoked: days(31),
    });
    const inactive = await session({ lastUsed: days(61), absolute: days(-30) });
    const inactiveRecently = await session({
      lastUsed: days(45),
      absolute: days(-30),
    });
    const absoluteExpired = await session({
      lastUsed: days(31),
      absolute: days(31),
    });

    const result = await tx((t) => runRetention(t, NOW));
    expect(result.authSessions).toBe(3);
    expect(await exists('auth_sessions', active)).toBe(true);
    expect(await exists('auth_sessions', revokedRecently)).toBe(true);
    expect(await exists('auth_sessions', inactiveRecently)).toBe(true);
    for (const id of [revokedLongAgo, inactive, absoluteExpired]) {
      expect(await exists('auth_sessions', id)).toBe(false);
    }
    // Refresh hashes of purged sessions go with them.
    const orphans = await pool.query(
      'SELECT count(*)::int AS n FROM refresh_tokens t LEFT JOIN auth_sessions s ON s.id = t.session_id WHERE s.id IS NULL',
    );
    expect(orphans.rows[0].n).toBe(0);
  });

  it('purges expired transactions, old consumed tokens, old buckets and old terminal receipts only', async () => {
    const live = await session({ lastUsed: days(1), absolute: days(-60) });
    await pool.query(
      `INSERT INTO refresh_tokens (id, session_id, token_hash, created_at, expires_at, consumed_at) VALUES
        ($1, $3, 'old', $4, $4, $4), ($2, $3, 'recent', $5, $5, $5)`,
      [randomUUID(), randomUUID(), live, days(31), days(29)],
    );
    for (const [id, expires] of [
      [randomUUID(), days(0.01)],
      [randomUUID(), new Date(NOW.getTime() + 60_000)],
    ] as const) {
      await pool.query(
        `INSERT INTO auth_transactions (id, provider, action, installation_hash, platform, nonce_hash, challenge_hash, created_at, expires_at)
         VALUES ($1, 'google', 'sign-in', 'h', 'android', 'n', 'c', $2, $3)`,
        [id, days(1), expires],
      );
    }
    await pool.query(
      `INSERT INTO auth_throttle_buckets (bucket, window_started_at, hits) VALUES ('old', $1, 3), ('new', $2, 3)`,
      [days(1.1), days(0.5)],
    );
    const receipt = (completed: Date | null, status: string) =>
      pool.query(
        `INSERT INTO command_operations (id, actor_key, idempotency_key, action, request_digest, status, prepared_at, execution_deadline_at, completed_at)
         VALUES ($1, 'a', $2, 'x', 'd', $3, $4, $4, $5)`,
        [randomUUID(), randomUUID(), status, days(20), completed],
      );
    await receipt(days(9), 'succeeded');
    await receipt(days(6), 'succeeded');
    await receipt(null, 'queued');
    const recipient = randomUUID();
    await pool.query(
      `INSERT INTO users (id, created_at, updated_at, last_authenticated_at) VALUES ($1, $2, $2, $2)`,
      [recipient, days(100)],
    );
    for (const [created, revision] of [
      [days(91), 1],
      [days(10), 2],
    ] as const) {
      await pool.query(
        `INSERT INTO notifications (recipient_id, event_id, revision, type, payload, created_at)
         VALUES ($1, $2, $3, 'request.received', '{}', $4)`,
        [recipient, randomUUID(), revision, created],
      );
    }
    // Push associations: 90 days without foreground use; diagnostics 7 days.
    const devices: string[] = [];
    for (const [seen, n] of [
      [days(91), 1],
      [days(10), 2],
    ] as const) {
      const { rows } = await pool.query<{ id: string }>(
        `INSERT INTO push_devices (user_id, auth_session_id, installation_hash, token, platform, enabled, created_at, updated_at, last_seen_at)
         VALUES ($1, $2, $3, $4, 'android', true, $5, $5, $5) RETURNING id`,
        [userId, live, `inst-${n}`, `ExpoPushToken[t${n}]`, seen],
      );
      devices.push((rows[0] as { id: string }).id);
    }
    for (const created of [days(8), days(1)])
      await pool.query(
        `INSERT INTO push_deliveries (device_id, operation_id, status, created_at, updated_at)
         VALUES ($1, $2, 'sent', $3, $3)`,
        [devices[1], randomUUID(), created],
      );

    const result = await tx((t) => runRetention(t, NOW));
    expect(result).toEqual({
      authTransactions: 1,
      authSessions: 0,
      consumedRefreshTokens: 1,
      throttleBuckets: 1,
      commandOperations: 1,
      notifications: 1,
      pushDevices: 1,
      pushDeliveries: 1,
      gameAdjustments: 0,
      completedSessions: 0,
      purgedAccounts: 0,
    });
    // A second pass is a no-op.
    expect(
      Object.values(await tx((t) => runRetention(t, NOW))).every(
        (n) => n === 0,
      ),
    ).toBe(true);
  });

  it('deletes at most one batch per table per run', async () => {
    for (let i = 0; i < 5; i += 1)
      await session({ lastUsed: days(70), absolute: days(31) });
    expect((await tx((t) => runRetention(t, NOW, 2))).authSessions).toBe(2);
    expect((await tx((t) => runRetention(t, NOW, 2))).authSessions).toBe(2);
    expect((await tx((t) => runRetention(t, NOW, 2))).authSessions).toBe(1);
  });
});
