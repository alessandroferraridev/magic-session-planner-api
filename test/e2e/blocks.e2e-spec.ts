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
import { randomUUID } from 'node:crypto';
import { CITIES, ControlledGeocoder } from '../support/controlled-geocoder.js';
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

describe('user blocks and their immediate safety effects', () => {
  let db: TestDatabase;
  let app: NestExpressApplication;
  let pool: pg.Pool;
  let issuer: ControlledIssuer;
  let host: TestUser;
  let alice: TestUser;
  let bob: TestUser;
  let stranger: TestUser;
  let venueId: string;
  const http = () => request(app.getHttpServer());

  async function game(): Promise<string> {
    const created = await http()
      .post('/v1/sessions')
      .set(host.auth)
      .set('Idempotency-Key', uuidV7())
      .send({
        venueId,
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
      .set(host.auth)
      .send({ expectedVersion: 1 })
      .expect(200);
    return created.body.id as string;
  }

  const ask = (user: TestUser, id: string) =>
    http()
      .post(`/v1/sessions/${id}/requests`)
      .set(user.auth)
      .set('Idempotency-Key', uuidV7())
      .send({ expectedVersion: 2 });
  const requestIdOf = async (id: string, user: TestUser) =>
    (
      await pool.query<{ id: string }>(
        `SELECT id FROM participations WHERE session_id = $1 AND user_id = $2`,
        [id, user.id],
      )
    ).rows[0]?.id as string;
  const approve = (id: string, requestId: string) =>
    http()
      .patch(`/v1/sessions/${id}/requests/${requestId}`)
      .set(host.auth)
      .set('Idempotency-Key', uuidV7())
      .send({ decision: 'approve', expectedVersion: 2 });
  const join = async (user: TestUser, id: string) => {
    await ask(user, id).expect(200);
    await approve(id, await requestIdOf(id, user)).expect(200);
  };
  const block = (by: TestUser, target: TestUser | string) =>
    http()
      .put(`/v1/me/blocks/${typeof target === 'string' ? target : target.id}`)
      .set(by.auth);
  const statusOf = async (id: string, user: TestUser) =>
    (
      await pool.query<{ status: string }>(
        `SELECT status FROM participations WHERE session_id = $1 AND user_id = $2`,
        [id, user.id],
      )
    ).rows[0]?.status;
  const latestInbox = async (user: TestUser) =>
    (await http().get('/v1/me/notifications').set(user.auth).expect(200)).body
      .items[0];
  const discover = async (user: TestUser) => {
    await pool.query(
      `DELETE FROM auth_throttle_buckets WHERE bucket = 'geo:global'`,
    );
    const res = await http()
      .post('/v1/discovery/search')
      .set(user.auth)
      .send({
        latitude: CITIES.milan.latitude,
        longitude: CITIES.milan.longitude,
        radiusKm: 25,
      })
      .expect(200);
    return res.body.sessions.map((s: { id: string }) => s.id);
  };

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
    host = await signIn(app, issuer, { displayName: 'Host' });
    alice = await signIn(app, issuer, { displayName: 'Alice' });
    bob = await signIn(app, issuer, { displayName: 'Bob' });
    stranger = await signIn(app, issuer, { displayName: 'Stranger' });
    venueId = (
      await http()
        .post('/v1/venues')
        .set(host.auth)
        .send({
          name: 'Corner Game Store',
          category: 'public_space',
          address: 'Via Roma 1, 20121 Milan, Italy',
          latitude: 45.4701,
          longitude: 9.1872,
        })
        .expect(201)
    ).body.id;
  });

  beforeEach(async () => {
    await pool.query('DELETE FROM auth_throttle_buckets');
    await pool.query('DELETE FROM sessions');
    await pool.query('DELETE FROM user_blocks');
    await pool.query(`UPDATE users SET status = 'active'`);
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await db?.drop();
  });

  it('host blocking a player ends their seat generically and hides nothing else', async () => {
    const id = await game();
    await join(alice, id);
    await join(bob, id);
    const res = await block(host, alice).expect(200);
    expect(res.body).toMatchObject({ userId: alice.id, displayName: 'Alice' });
    expect(await statusOf(id, alice)).toBe('withdrawn');
    expect(await statusOf(id, bob)).toBe('approved');
    // Alice learns only that her seat ended, not who blocked whom.
    expect(await latestInbox(alice)).toMatchObject({
      type: 'membership.ended',
      actorName: null,
    });
    // She cannot ask again and the game is gone from her discovery.
    expect((await ask(alice, id).expect(404)).body.code).toBe('NOT_FOUND');
    expect(await discover(alice)).toEqual([]);
    expect(await discover(bob)).toEqual([id]);
    await http().get(`/v1/sessions/${id}/location`).set(alice.auth).expect(403);
    // Idempotent.
    await block(host, alice).expect(200);
  });

  it('a player blocking the host leaves; blocking a co-player leaves too', async () => {
    const id = await game();
    await join(alice, id);
    await join(bob, id);
    // Another active game of the host that Alice never joined: untouched.
    await game();
    await block(alice, host).expect(200);
    expect(await statusOf(id, alice)).toBe('withdrawn');
    expect(await latestInbox(host)).toMatchObject({
      type: 'request.withdrawn',
      actorName: 'Alice',
    });
    // Unrelated game hosted by the blocked host is hidden as well.
    await http()
      .get(`/v1/sessions/${await game()}`)
      .set(alice.auth)
      .expect(404);

    const other = await game();
    await join(bob, other);
    await join(stranger, other);
    await block(bob, stranger).expect(200);
    expect(await statusOf(other, bob)).toBe('withdrawn');
    expect(await statusOf(other, stranger)).toBe('approved');
  });

  it('rejects requests and approvals across a block with an approved player', async () => {
    const id = await game();
    await join(alice, id);
    // Bob and Alice share a past game, so Bob can block her.
    const past = await game();
    await join(bob, past);
    await join(alice, past);
    await block(bob, alice).expect(200);
    expect(await statusOf(past, bob)).toBe('withdrawn');
    const denied = await ask(bob, id).expect(409);
    expect(denied.body.code).toBe('PARTICIPATION_UNAVAILABLE');
    // Two blocked pending applicants: approving the first stops the second.
    await pool.query('DELETE FROM user_blocks');
    const fresh = await game();
    await ask(alice, fresh).expect(200);
    await ask(bob, fresh).expect(200);
    await pool.query(
      `INSERT INTO user_blocks (owner_id, blocked_id, created_at) VALUES ($1, $2, now())`,
      [bob.id, alice.id],
    );
    await approve(fresh, await requestIdOf(fresh, alice)).expect(200);
    const second = await approve(fresh, await requestIdOf(fresh, bob)).expect(
      409,
    );
    expect(second.body.code).toBe('PARTICIPATION_UNAVAILABLE');
  });

  it('validates targets, lists pages, caps blocks and never restores on unblock', async () => {
    expect((await block(alice, alice).expect(400)).body.code).toBe(
      'VALIDATION_FAILED',
    );
    await block(alice, randomUUID()).expect(404);
    // Never met and hosts nothing public: not a visible user.
    await block(alice, stranger).expect(404);
    const id = await game();
    await join(alice, id);
    await block(alice, host).expect(200);
    await block(alice, stranger).expect(404);
    const list = await http().get('/v1/me/blocks').set(alice.auth).expect(200);
    expect(list.body).toMatchObject({
      items: [{ userId: host.id, displayName: 'Host' }],
      nextCursor: null,
    });
    expect(list.headers['cache-control']).toContain('no-store');
    await http().get('/v1/me/blocks?before=%%%').set(alice.auth).expect(400);

    await http().delete(`/v1/me/blocks/${host.id}`).set(alice.auth).expect(204);
    await http().delete(`/v1/me/blocks/${host.id}`).set(alice.auth).expect(204);
    expect(await statusOf(id, alice)).toBe('withdrawn');
    // The normal flow applies again after unblocking.
    await ask(alice, id).expect(200);
    expect(await statusOf(id, alice)).toBe('pending');

    // Pagination and the 500 cap (filled directly).
    await pool.query(
      `INSERT INTO users (id, created_at, updated_at, last_authenticated_at)
       SELECT gen_random_uuid(), now(), now(), now() FROM generate_series(1, 500)`,
    );
    await pool.query(
      `INSERT INTO user_blocks (owner_id, blocked_id, created_at)
       SELECT $1, id, now() - (row_number() OVER ()) * interval '1 second'
         FROM users WHERE display_name IS NULL LIMIT 500`,
      [alice.id],
    );
    const first = await http()
      .get('/v1/me/blocks?limit=50')
      .set(alice.auth)
      .expect(200);
    expect(first.body.items).toHaveLength(50);
    const next = await http()
      .get(`/v1/me/blocks?limit=50&before=${first.body.nextCursor}`)
      .set(alice.auth)
      .expect(200);
    expect(next.body.items[0].userId).not.toBe(first.body.items[49].userId);
    const capped = await block(alice, host).expect(409);
    expect(capped.body.code).toBe('BLOCK_LIMIT_REACHED');
  });

  it('hides games of unavailable hosts from outsiders', async () => {
    const id = await game();
    await join(alice, id);
    await pool.query(`UPDATE users SET status = 'suspended' WHERE id = $1`, [
      host.id,
    ]);
    expect(await discover(bob)).toEqual([]);
    await http().get(`/v1/sessions/${id}`).set(bob.auth).expect(404);
    // A player still sees their own record, without the address.
    await http().get(`/v1/sessions/${id}`).set(alice.auth).expect(200);
    await http().get(`/v1/sessions/${id}/location`).set(alice.auth).expect(403);
  });
  it.each([
    [
      'the target already left',
      `UPDATE participations SET status = 'withdrawn' WHERE session_id = $1 AND user_id = $2`,
    ],
    [
      'the game was cancelled',
      `UPDATE sessions SET lifecycle = 'cancelled' WHERE id = $1 AND $2::uuid IS NOT NULL`,
    ],
    [
      'the game was deleted',
      `DELETE FROM sessions WHERE id = $1 AND $2::uuid IS NOT NULL`,
    ],
  ])(
    'rechecks each shared game under its lock (race: %s)',
    async (_label, change) => {
      const id = await game();
      await join(alice, id);
      await join(bob, id);
      // A concurrent transaction holds the session lock and changes it first.
      const holder = await pool.connect();
      try {
        await holder.query('BEGIN');
        await holder.query(`SELECT id FROM sessions WHERE id = $1 FOR UPDATE`, [
          id,
        ]);
        await holder.query(change, [id, bob.id]);
        const pending = block(alice, bob).then((res) => res.status);
        await new Promise((resolve) => setTimeout(resolve, 300));
        await holder.query('COMMIT');
        expect(await pending).toBe(200);
      } finally {
        holder.release();
      }
      // Alice keeps her seat: the block found nothing shared to undo.
      const status = await statusOf(id, alice);
      expect(status === undefined || status === 'approved').toBe(true);
    },
  );
});
