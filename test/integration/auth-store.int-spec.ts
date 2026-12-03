import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type { TransactionRunner } from '../../src/commands/command-store.js';
import { pgTransactionRunner } from '../../src/commands/pg-transaction.js';
import * as store from '../../src/auth/auth-store.js';
import { hit } from '../../src/auth/throttle.js';
import { MeService } from '../../src/auth/me.service.js';
import { DatabaseConnection } from '../../src/database/database-connection.js';
import { buildDataSourceOptions } from '../../src/database/typeorm-options.js';
import { DataSource } from 'typeorm';
import { migrate } from '../support/test-app.js';
import {
  createTestDatabase,
  testConfig,
  type TestDatabase,
} from '../support/test-database.js';

describe('auth store and throttle (real PostgreSQL)', () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  let tx: TransactionRunner;

  beforeAll(async () => {
    db = await createTestDatabase();
    await migrate(db.url, testConfig(db.url));
    pool = new pg.Pool({ connectionString: db.url, max: 6 });
    tx = pgTransactionRunner(pool);
  });

  afterAll(async () => {
    await pool?.end();
    await db?.drop();
  });

  it('enforces one account per issuer/subject and one identity per provider per user', async () => {
    const now = new Date();
    const { userId } = await tx((t) =>
      store.createUserWithIdentity(t, {
        provider: 'google',
        issuer: 'https://accounts.google.com',
        subject: 's1',
        now,
      }),
    );
    await expect(
      tx((t) =>
        store.createUserWithIdentity(t, {
          provider: 'google',
          issuer: 'https://accounts.google.com',
          subject: 's1',
          now,
        }),
      ),
    ).rejects.toMatchObject({ code: '23505' });
    await expect(
      tx((t) =>
        t.query(
          `INSERT INTO auth_identities (id, user_id, provider, issuer, subject, created_at, last_used_at)
           VALUES ($1, $2, 'google', 'https://accounts.google.com', 's2', now(), now())`,
          [randomUUID(), userId],
        ),
      ),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('converges two overlapping first sign-ins of one identity on one account', async () => {
    const identity = {
      provider: 'google' as const,
      issuer: 'https://accounts.google.com',
      subject: randomUUID(),
    };
    const a = await pool.connect();
    const b = await pool.connect();
    try {
      await a.query('BEGIN');
      await b.query('BEGIN');
      const first = await store.findOrCreateIdentity(
        a as never,
        identity,
        new Date(),
      );
      // b blocks on the unique index until a commits, then takes the conflict path.
      const second = store.findOrCreateIdentity(
        b as never,
        identity,
        new Date(),
      );
      await new Promise((r) => setTimeout(r, 200));
      await a.query('COMMIT');
      const resolved = await second;
      await b.query('COMMIT');
      expect(resolved).toEqual(first);
      const users = await pool.query(
        'SELECT count(*)::int AS n FROM auth_identities WHERE subject = $1',
        [identity.subject],
      );
      expect(users.rows[0].n).toBe(1);
    } finally {
      a.release();
      b.release();
    }
  });

  it('propagates unexpected errors from account creation', async () => {
    const failing = {
      query: async (text: string) => {
        if (text.startsWith('INSERT INTO users'))
          throw Object.assign(new Error('disk full'), { code: '53100' });
        return { rows: [] };
      },
    };
    await expect(
      store.findOrCreateIdentity(
        failing,
        { provider: 'google', issuer: 'i', subject: 's' },
        new Date(),
      ),
    ).rejects.toThrow('disk full');
  });

  it('refuses to mark onboarding complete without its required fields', async () => {
    const { userId } = await tx((t) =>
      store.createUserWithIdentity(t, {
        provider: 'google',
        issuer: 'https://accounts.google.com',
        subject: randomUUID(),
        now: new Date(),
      }),
    );
    await expect(
      tx((t) =>
        t.query('UPDATE users SET onboarded_at = now() WHERE id = $1', [
          userId,
        ]),
      ),
    ).rejects.toThrow(/users_onboarding_ck/);
  });

  it('consumes a transaction once even under concurrent redemption', async () => {
    const now = new Date();
    const id = await tx((t) =>
      store.insertTransaction(t, {
        provider: 'google',
        action: 'sign-in',
        actorUserId: null,
        installationHash: 'i',
        platform: 'android',
        nonceHash: 'n',
        challengeHash: 'c',
        now,
        expiresAt: new Date(now.getTime() + 60_000),
      }),
    );
    const results = await Promise.all(
      [1, 2, 3, 4].map(() =>
        tx((t) => store.consumeTransaction(t, id, new Date())),
      ),
    );
    expect(results.filter((r) => r && r.consumed_at === null)).toHaveLength(1);
    expect(
      await tx((t) => store.consumeTransaction(t, randomUUID(), new Date())),
    ).toBeNull();
  });

  it('counts throttle hits atomically and resets after the window', async () => {
    const rule = { limit: 5, windowMs: 60_000 };
    const now = new Date('2026-12-02T10:00:00Z');
    const results = await Promise.all(
      Array.from({ length: 8 }, () => tx((t) => hit(t, 'bucket-a', rule, now))),
    );
    expect(results.filter((r) => r.allowed)).toHaveLength(5);
    expect(
      results
        .filter((r) => !r.allowed)
        .every((r) => r.retryAfterSeconds === 60),
    ).toBe(true);

    const later = new Date(now.getTime() + 61_000);
    expect(await tx((t) => hit(t, 'bucket-a', rule, later))).toEqual({
      allowed: true,
      retryAfterSeconds: 0,
    });
  });

  it('returns null for unknown users, refresh tokens and sessions', async () => {
    expect(await tx((t) => store.findUser(t, randomUUID()))).toBeNull();
    expect(await tx((t) => store.lockUser(t, randomUUID()))).toBeNull();
    expect(
      await tx((t) => store.lockRefreshToken(t, 'no-such-hash')),
    ).toBeNull();
    expect(
      await tx((t) =>
        store.findActiveSession(
          t,
          randomUUID(),
          randomUUID(),
          new Date(),
          1000,
        ),
      ),
    ).toBeNull();
    expect(
      await tx((t) => store.revokeSession(t, randomUUID(), 'x', new Date())),
    ).toBe(false);
  });

  it('reports unknown users and foreign sessions as not found in profile operations', async () => {
    const dataSource = new DataSource(
      buildDataSourceOptions(testConfig(db.url).database),
    );
    const connection = new DatabaseConnection(dataSource);
    const me = new MeService(connection, () => new Date());
    try {
      for (const call of [
        () => me.get(randomUUID()),
        () => me.update(randomUUID(), { preferredLocale: 'it' }),
        () => me.revokeSession(randomUUID(), randomUUID()),
      ]) {
        await expect(call()).rejects.toMatchObject({ code: 'NOT_FOUND' });
      }
      expect(await me.identities(randomUUID())).toEqual({ identities: [] });
    } finally {
      await connection.onApplicationShutdown();
    }
  });
});
