import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import type { NestExpressApplication } from '@nestjs/platform-express';
import pg from 'pg';
import request from 'supertest';
import { FORMAT_CATALOGUE } from '../../src/formats/catalogue/catalogue.js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { ControlledGeocoder } from '../support/controlled-geocoder.js';
import {
  ControlledIssuer,
  TEST_GOOGLE_CLIENT_ID,
} from '../support/controlled-issuer.js';
import { signIn, type TestUser } from '../support/signed-in.js';
import { migrate, startTestApp } from '../support/test-app.js';
import {
  createTestDatabase,
  testConfig,
  type TestDatabase,
} from '../support/test-database.js';

const HOUR = 3_600_000;
let counter = 0;
function uuidV7(): string {
  const hex = Date.now().toString(16).padStart(12, '0');
  const tail = (++counter).toString(16).padStart(12, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7000-8000-${tail}`;
}

describe('account deletion with immediate effects', () => {
  let db: TestDatabase;
  let app: NestExpressApplication;
  let pool: pg.Pool;
  let issuer: ControlledIssuer;
  let host: TestUser;
  let alice: TestUser;
  const subs = new Map<string, string>();
  const venues = new Map<string, string>();
  const http = () => request(app.getHttpServer());

  async function game(owner: TestUser = host): Promise<string> {
    const created = await http()
      .post('/v1/sessions')
      .set(owner.auth)
      .set('Idempotency-Key', uuidV7())
      .send({
        venueId: venues.get(owner.id),
        title: 'Pauper league',
        playLanguage: 'it',
        startsAt: new Date(Date.now() + 48 * HOUR).toISOString(),
        endsAt: new Date(Date.now() + 52 * HOUR).toISOString(),
        capacity: 4,
        formatSelection: {
          formatCode: 'commander',
          formatRevision: FORMAT_CATALOGUE.revision,
          profileCode: 'commander-multiplayer',
          schemaVersion: 1,
          medium: 'paper',
          playIntent: 'casual',
          gamePlan: {
            mode: 'single-game',
            structure: 'free-for-all',
            playersPerGame: 4,
          },
          settings: {
            commander: {
              bracketRevision: FORMAT_CATALOGUE.revision,
              targetBracket: 2,
            },
          },
          logistics: { deckSupply: 'bring-own', proxyPolicy: 'by-agreement' },
        },
      })
      .expect(201);
    await http()
      .post(`/v1/sessions/${created.body.id}/publish`)
      .set(owner.auth)
      .send({ expectedVersion: 1 })
      .expect(200);
    return created.body.id as string;
  }

  const user = async (name: string) => {
    const sub = `g-${randomUUID()}`;
    const u = await signIn(app, issuer, { displayName: name, sub });
    subs.set(u.id, sub);
    venues.set(
      u.id,
      (
        await http()
          .post('/v1/venues')
          .set(u.auth)
          .send({
            name: `${name} table`,
            category: 'public_space',
            address: 'Via Roma 1, 20121 Milan, Italy',
            latitude: 45.4701,
            longitude: 9.1872,
          })
          .expect(201)
      ).body.id,
    );
    return u;
  };
  const join = async (u: TestUser, id: string, owner: TestUser = host) => {
    await http()
      .post(`/v1/sessions/${id}/requests`)
      .set(u.auth)
      .set('Idempotency-Key', uuidV7())
      .send({ expectedVersion: 2 })
      .expect(200);
    const { rows } = await pool.query<{ id: string }>(
      `SELECT id FROM participations WHERE session_id = $1 AND user_id = $2`,
      [id, u.id],
    );
    await http()
      .patch(`/v1/sessions/${id}/requests/${rows[0]?.id}`)
      .set(owner.auth)
      .set('Idempotency-Key', uuidV7())
      .send({ decision: 'approve', expectedVersion: 2 })
      .expect(200);
  };
  /** Starts a deletion transaction and returns the body for DELETE /me. */
  const proof = async (u: TestUser, sub = subs.get(u.id) as string) => {
    await pool.query(`DELETE FROM auth_throttle_buckets`);
    const verifier = randomBytes(32).toString('base64url');
    const started = await http()
      .post('/v1/me/deletion/google/start')
      .set(u.auth)
      .send({
        installationId: u.installationId,
        platform: 'android',
        codeChallenge: createHash('sha256')
          .update(verifier)
          .digest('base64url'),
      })
      .expect(200);
    return {
      provider: 'google',
      transactionId: started.body.transactionId,
      codeVerifier: verifier,
      installationId: u.installationId,
      proofs: {
        google: {
          idToken: await issuer.googleIdToken({
            sub,
            nonce: started.body.nonce,
          }),
        },
      },
    };
  };
  const statusOf = async (id: string, u: TestUser) =>
    (
      await pool.query<{ status: string }>(
        `SELECT status FROM participations WHERE session_id = $1 AND user_id = $2`,
        [id, u.id],
      )
    ).rows[0]?.status;

  beforeAll(async () => {
    db = await createTestDatabase();
    const config = testConfig(db.url, {
      GOOGLE_WEB_CLIENT_ID: TEST_GOOGLE_CLIENT_ID,
    });
    await migrate(db.url, config);
    pool = new pg.Pool({ connectionString: db.url, max: 2 });
    issuer = await ControlledIssuer.create();
    app = await startTestApp(config, {
      auth: { providers: [issuer.provider] },
      places: { providers: [new ControlledGeocoder().provider] },
    });
  });

  beforeEach(async () => {
    host = await user('Host');
    alice = await user('Alice');
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await db?.drop();
  });

  it('ends access, cancels hosted games, releases seats and purges the account', async () => {
    const hosted = await game(alice);
    await join(host, hosted, alice);
    const elsewhere = await game();
    await join(alice, elsewhere);

    const res = await http()
      .delete('/v1/me')
      .set(alice.auth)
      .send(await proof(alice))
      .expect(200);
    expect(res.body).toMatchObject({ status: 'deleted' });
    expect(res.headers['cache-control']).toContain('no-store');

    // Access is gone immediately.
    await http().get('/v1/me').set(alice.auth).expect(401);
    // Her hosted game was cancelled for the other player (then purged with her
    // account): the inbox keeps the title, never her name.
    await http().get(`/v1/sessions/${hosted}`).set(host.auth).expect(404);
    // Her seat elsewhere is released; the host is told generically.
    const inbox = await http()
      .get('/v1/me/notifications')
      .set(host.auth)
      .expect(200);
    const types = inbox.body.items.map((n: { type: string }) => n.type);
    expect(types).toEqual(
      expect.arrayContaining(['session.cancelled', 'request.withdrawn']),
    );
    const withdrawn = inbox.body.items.find(
      (n: { type: string }) => n.type === 'request.withdrawn',
    );
    expect(withdrawn.actorName).toBeNull();
    const seats = await http()
      .get(`/v1/sessions/${elsewhere}`)
      .set(host.auth)
      .expect(200);
    expect(seats.body.approvedCount ?? seats.body.seats?.approved ?? 0).toBe(0);

    // Purged: the account row is gone; the ledger row stays.
    const users = await pool.query(`SELECT 1 FROM users WHERE id = $1`, [
      alice.id,
    ]);
    expect(users.rowCount).toBe(0);
    const ledger = await pool.query<{ purged_at: Date | null }>(
      `SELECT purged_at FROM deletion_requests WHERE id = $1`,
      [res.body.requestId],
    );
    expect(ledger.rows[0]?.purged_at).not.toBeNull();
    expect(await statusOf(elsewhere, alice)).toBeUndefined();
  });

  it('requires a fresh proof of a linked identity', async () => {
    // A proof for another Google account is refused and changes nothing.
    const foreign = await http()
      .delete('/v1/me')
      .set(alice.auth)
      .send(await proof(alice, `g-${randomUUID()}`))
      .expect(401);
    expect(foreign.body.code).toBe('PROVIDER_CREDENTIAL_INVALID');
    // No transaction at all.
    const missing = await http()
      .delete('/v1/me')
      .set(alice.auth)
      .send({ ...(await proof(alice)), transactionId: randomUUID() })
      .expect(400);
    expect(missing.body.code).toBe('AUTH_TRANSACTION_INVALID');
    // An expired transaction is refused.
    const body = await proof(alice);
    await pool.query(
      `UPDATE auth_transactions SET created_at = created_at - interval '10 minutes', expires_at = now() - interval '1 minute' WHERE id = $1`,
      [body.transactionId],
    );
    await http().delete('/v1/me').set(alice.auth).send(body).expect(400);
    await http().get('/v1/me').set(alice.auth).expect(200);
    // Unknown provider.
    await http()
      .post('/v1/me/deletion/nope/start')
      .set(alice.auth)
      .send({})
      .expect((r) => expect([400, 404]).toContain(r.status));
  });

  it('resumes a deferred purge from the daily run and keeps effects idempotent', async () => {
    const elsewhere = await game();
    await join(alice, elsewhere);
    const { deleteAccount, purgePendingDeletions } =
      await import('../../src/account/account-deletion.js');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const sql = { query: client.query.bind(client) } as never;
      const proofOf = {
        issuer: 'https://accounts.google.com',
        subject: subs.get(alice.id) as string,
      };
      const { rows } = await client.query<{ issuer: string }>(
        `SELECT issuer FROM auth_identities WHERE user_id = $1`,
        [alice.id],
      );
      proofOf.issuer = rows[0]?.issuer as string;
      const first = await deleteAccount(sql, alice.id, proofOf, new Date());
      const again = await deleteAccount(sql, alice.id, proofOf, new Date());
      expect(first.created).toBe(true);
      expect(again).toEqual({ requestId: first.requestId, created: false });
      await client.query('COMMIT');
      expect(await statusOf(elsewhere, alice)).toBe('withdrawn');
      await client.query('BEGIN');
      expect(
        await purgePendingDeletions(sql, new Date(), 10),
      ).toBeGreaterThanOrEqual(1);
      expect(await purgePendingDeletions(sql, new Date(), 10)).toBe(0);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    const users = await pool.query(`SELECT 1 FROM users WHERE id = $1`, [
      alice.id,
    ]);
    expect(users.rowCount).toBe(0);
  });
  it('rechecks each game under its lock when it changed concurrently', async () => {
    const hosted = await game(alice);
    const elsewhere = await game();
    await join(alice, elsewhere);
    const holder = await pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query(
        `SELECT id FROM sessions WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
        [[hosted, elsewhere]],
      );
      await holder.query(
        `UPDATE sessions SET lifecycle = 'cancelled', cancel_reason = 'HOST_CANCELLED', cancelled_at = now() WHERE id = $1`,
        [hosted],
      );
      await holder.query(
        `UPDATE participations SET status = 'withdrawn' WHERE session_id = $1 AND user_id = $2`,
        [elsewhere, alice.id],
      );
      const body = await proof(alice);
      const pending = http().delete('/v1/me').set(alice.auth).send(body);
      const done = pending.then((r) => r.status);
      await new Promise((resolve) => setTimeout(resolve, 300));
      await holder.query('COMMIT');
      expect(await done).toBe(200);
    } finally {
      holder.release();
    }
    // Nothing else was emitted for the host: the seat was already released.
    const inbox = await http()
      .get('/v1/me/notifications')
      .set(host.auth)
      .expect(200);
    expect(
      inbox.body.items.filter(
        (n: { type: string; session: { id: string } }) =>
          n.type === 'request.withdrawn' && n.session.id === elsewhere,
      ),
    ).toHaveLength(0);
  });

  it('refuses unavailable accounts and queues provider grant revocation', async () => {
    const { deleteAccount, purgeDeletion } =
      await import('../../src/account/account-deletion.js');
    const client = await pool.connect();
    const sql = { query: client.query.bind(client) } as never;
    const fake = { issuer: 'x', subject: 'y' };
    try {
      await expect(
        deleteAccount(sql, randomUUID(), fake, new Date()),
      ).rejects.toMatchObject({ code: 'ACCOUNT_UNAVAILABLE' });
      await client.query(
        `UPDATE users SET status = 'suspended' WHERE id = $1`,
        [host.id],
      );
      await expect(
        deleteAccount(sql, host.id, fake, new Date()),
      ).rejects.toMatchObject({ code: 'ACCOUNT_UNAVAILABLE' });
      await client.query(`UPDATE users SET status = 'active' WHERE id = $1`, [
        host.id,
      ]);
      // A stored grant credential is queued for revocation before the purge.
      await client.query(
        `UPDATE auth_identities SET revocation_credential = $2 WHERE user_id = $1`,
        [alice.id, Buffer.from('sealed')],
      );
      const before = await client.query(
        `SELECT count(*)::int AS n FROM provider_revocations`,
      );
      const res = await http()
        .delete('/v1/me')
        .set(alice.auth)
        .send(await proof(alice))
        .expect(200);
      const after = await client.query(
        `SELECT count(*)::int AS n FROM provider_revocations`,
      );
      expect(after.rows[0].n).toBe(before.rows[0].n + 1);
      expect(await purgeDeletion(sql, res.body.requestId, new Date())).toBe(
        false,
      );
    } finally {
      client.release();
    }
  });
});
