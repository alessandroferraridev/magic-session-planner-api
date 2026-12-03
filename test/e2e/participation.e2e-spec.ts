import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import request from 'supertest';
import { FORMAT_CATALOGUE } from '../../src/formats/catalogue/catalogue.js';
import { PARTICIPATION_LIMITS } from '../../src/sessions/participation.service.js';
import {
  ControlledIssuer,
  TEST_GOOGLE_CLIENT_ID,
} from '../support/controlled-issuer.js';
import { ControlledGeocoder } from '../support/controlled-geocoder.js';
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

const VENUE = {
  name: 'Corner Game Store',
  category: 'public_space',
  address: 'Via Roma 1, 20121 Milan, Italy',
  latitude: 45.4701,
  longitude: 9.1872,
};

const commander = (playersPerGame: number) => ({
  formatCode: 'commander',
  formatRevision: FORMAT_CATALOGUE.revision,
  profileCode: 'commander-multiplayer',
  schemaVersion: 1,
  medium: 'paper',
  playIntent: 'casual',
  gamePlan: { mode: 'single-game', structure: 'free-for-all', playersPerGame },
  settings: {
    commander: { bracketRevision: FORMAT_CATALOGUE.revision, targetBracket: 2 },
  },
  logistics: { deckSupply: 'bring-own', proxyPolicy: 'by-agreement' },
});

describe('participation: requests, approvals, withdrawal and the last seat', () => {
  let db: TestDatabase;
  let app: NestExpressApplication;
  let pool: pg.Pool;
  let issuer: ControlledIssuer;
  let host: TestUser;
  let alice: TestUser;
  let bob: TestUser;
  let carol: TestUser;
  let venueId: string;
  const http = () => request(app.getHttpServer());

  /** Published game where the host plays: capacity − 1 open seats. */
  async function game(capacity = 4): Promise<{ id: string; version: number }> {
    const created = await http()
      .post('/v1/sessions')
      .set(host.auth)
      .set('Idempotency-Key', uuidV7())
      .send({
        venueId,
        title: 'Commander night',
        playLanguage: 'it',
        startsAt: new Date(Date.now() + 48 * HOUR).toISOString(),
        endsAt: new Date(Date.now() + 52 * HOUR).toISOString(),
        capacity,
        formatSelection: commander(capacity),
      })
      .expect(201);
    const published = await http()
      .post(`/v1/sessions/${created.body.id}/publish`)
      .set(host.auth)
      .send({ expectedVersion: 1 })
      .expect(200);
    return { id: created.body.id, version: published.body.version };
  }

  const ask = (user: TestUser, id: string, body: object = {}) =>
    http()
      .post(`/v1/sessions/${id}/requests`)
      .set(user.auth)
      .set('Idempotency-Key', uuidV7())
      .send({ expectedVersion: 2, ...body });
  const decide = (id: string, requestId: string, body: object) =>
    http()
      .patch(`/v1/sessions/${id}/requests/${requestId}`)
      .set(host.auth)
      .set('Idempotency-Key', uuidV7())
      .send({ expectedVersion: 2, ...body });
  const withdraw = (user: TestUser, id: string) =>
    http().delete(`/v1/sessions/${id}/participation`).set(user.auth);
  const participants = (user: TestUser, id: string) =>
    http().get(`/v1/sessions/${id}/participants`).set(user.auth);
  const location = (user: TestUser, id: string) =>
    http().get(`/v1/sessions/${id}/location`).set(user.auth);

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
    carol = await signIn(app, issuer, { displayName: 'Carol' });
    venueId = (
      await http().post('/v1/venues').set(host.auth).send(VENUE).expect(201)
    ).body.id;
  });

  beforeEach(async () => {
    await pool.query('DELETE FROM auth_throttle_buckets');
    await pool.query('DELETE FROM sessions');
    await pool.query('DELETE FROM notifications');
    await pool.query('DELETE FROM user_sync_cursors');
    await pool.query('DELETE FROM command_operations');
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await db?.drop();
  });

  it('requests a seat without reserving it; the host sees the request and the requester sees no address', async () => {
    const { id } = await game();
    const asked = await ask(alice, id, { preferredGroupIndex: 1 }).expect(200);
    expect(asked.body).toMatchObject({
      viewerRole: 'requester',
      confirmedPlayers: 1,
      availableSeats: 3,
      ownParticipation: { status: 'pending', assignment: null },
    });
    // A retry returns the same pending membership.
    const again = await ask(alice, id).expect(200);
    expect(again.body.ownParticipation.id).toBe(asked.body.ownParticipation.id);

    const list = await participants(host, id).expect(200);
    expect(list.body.viewerRole).toBe('host');
    expect(list.body.participants).toMatchObject([
      {
        displayName: 'Alice',
        status: 'pending',
        isHost: false,
        preference: { groupIndex: 1, teamIndex: null, role: null },
        assignment: null,
      },
      {
        displayName: 'Host',
        status: 'approved',
        isHost: true,
        assignment: { groupIndex: 1 },
      },
    ]);
    await participants(alice, id).expect(403);
    await participants(bob, id).expect(403);
    await location(alice, id).expect(403);
  });

  it('approves into a slot, unlocks the address and keeps approval idempotent', async () => {
    const { id } = await game();
    const requestId = (await ask(alice, id).expect(200)).body.ownParticipation
      .id as string;
    const approved = await decide(id, requestId, {
      decision: 'approve',
    }).expect(200);
    expect(approved.body.participation).toMatchObject({
      id: requestId,
      status: 'approved',
      assignment: { groupIndex: 1, teamIndex: null, role: null },
    });
    expect(approved.body.session).toMatchObject({
      confirmedPlayers: 2,
      availableSeats: 2,
      groups: [{ assigned: 2 }],
    });
    // Same decision again: success without another seat.
    const repeat = await decide(id, requestId, {
      decision: 'approve',
    }).expect(200);
    expect(repeat.body.session.confirmedPlayers).toBe(2);

    const detail = await http()
      .get(`/v1/sessions/${id}`)
      .set(alice.auth)
      .expect(200);
    expect(detail.body).toMatchObject({
      viewerRole: 'participant',
      ownParticipation: { status: 'approved', assignment: { groupIndex: 1 } },
    });
    expect((await location(alice, id).expect(200)).body.address).toBe(
      VENUE.address,
    );

    // Approved players see confirmed players only, without preferences.
    await ask(bob, id).expect(200);
    const seen = await participants(alice, id).expect(200);
    expect(seen.body.viewerRole).toBe('participant');
    expect(
      seen.body.participants.map((p: { displayName: string }) => p.displayName),
    ).toEqual(['Host', 'Alice']);
    expect(
      seen.body.participants.every(
        (p: { preference: unknown }) => p.preference === null,
      ),
    ).toBe(true);
  });

  it('rejects a request for good and lists the confirmed games of each player', async () => {
    const { id } = await game();
    const requestId = (await ask(bob, id).expect(200)).body.ownParticipation
      .id as string;
    const rejected = await decide(id, requestId, {
      decision: 'reject',
    }).expect(200);
    expect(rejected.body.participation.status).toBe('rejected');
    const again = await ask(bob, id).expect(409);
    expect(again.body.code).toBe('REQUEST_REJECTED');
    // A rejected request can no longer be approved.
    const late = await decide(id, requestId, { decision: 'approve' }).expect(
      409,
    );
    expect(late.body.fieldErrors).toEqual([
      { field: 'status', constraints: ['notPending'] },
    ]);

    const aliceRequest = (await ask(alice, id).expect(200)).body
      .ownParticipation.id as string;
    const requested = await http()
      .get('/v1/me/sessions?role=requested')
      .set(alice.auth)
      .expect(200);
    expect(requested.body.sessions.map((s: { id: string }) => s.id)).toEqual([
      id,
    ]);
    await decide(id, aliceRequest, { decision: 'approve' }).expect(200);
    const confirmed = await http()
      .get('/v1/me/sessions?role=confirmed')
      .set(alice.auth)
      .expect(200);
    expect(confirmed.body.sessions).toMatchObject([
      { id, viewerRole: 'participant' },
    ]);
  });

  it('withdraws immediately, frees the seat, revokes the address and allows asking again', async () => {
    const { id } = await game();
    const requestId = (await ask(alice, id).expect(200)).body.ownParticipation
      .id as string;
    await decide(id, requestId, { decision: 'approve' }).expect(200);
    const left = await withdraw(alice, id).expect(200);
    expect(left.body).toMatchObject({
      viewerRole: 'visitor',
      confirmedPlayers: 1,
      availableSeats: 3,
      ownParticipation: { status: 'withdrawn', assignment: null },
      groups: [{ assigned: 1 }],
    });
    await location(alice, id).expect(403);
    await withdraw(alice, id).expect(200);
    const back = await ask(alice, id).expect(200);
    expect(back.body.ownParticipation).toMatchObject({
      id: requestId,
      status: 'pending',
    });
    // The host keeps their seat through hostParticipates, not withdrawal.
    const hostLeaves = await withdraw(host, id).expect(409);
    expect(hostLeaves.body.fieldErrors).toEqual([
      { field: 'session', constraints: ['isHost'] },
    ]);
    await withdraw(bob, id).expect(404);
  });

  it('rejects stale versions, own games, drafts and full tables', async () => {
    const { id } = await game(2);
    const stale = await ask(alice, id, { expectedVersion: 1 }).expect(409);
    expect(stale.body.fieldErrors).toEqual([
      { field: 'expectedVersion', constraints: ['stale'] },
    ]);
    const own = await ask(host, id).expect(409);
    expect(own.body.fieldErrors).toEqual([
      { field: 'session', constraints: ['isHost'] },
    ]);
    const unknownPreference = await ask(alice, id, {
      preferredGroupIndex: 3,
    }).expect(400);
    expect(unknownPreference.body.fieldErrors).toEqual([
      { field: 'preferredGroupIndex', constraints: ['unknown'] },
    ]);
    await ask(alice, id, { preferredTeamIndex: 1 }).expect(400);

    const requestId = (await ask(alice, id).expect(200)).body.ownParticipation
      .id as string;
    await decide(id, requestId, { decision: 'approve' }).expect(200);
    const full = await ask(bob, id).expect(409);
    expect(full.body.code).toBe('TABLE_FULL');

    const draft = await http()
      .post('/v1/sessions')
      .set(host.auth)
      .set('Idempotency-Key', uuidV7())
      .send({
        venueId,
        title: 'Draft only',
        playLanguage: 'it',
        startsAt: new Date(Date.now() + 48 * HOUR).toISOString(),
        endsAt: new Date(Date.now() + 52 * HOUR).toISOString(),
        capacity: 4,
        formatSelection: commander(4),
      })
      .expect(201);
    await ask(alice, draft.body.id, { expectedVersion: 1 }).expect(404);
    // Deciding on another host's draft does not reveal it.
    await http()
      .patch(`/v1/sessions/${draft.body.id}/requests/${randomUUID()}`)
      .set(alice.auth)
      .set('Idempotency-Key', uuidV7())
      .send({ decision: 'reject', expectedVersion: 1 })
      .expect(404);
    await participants(alice, draft.body.id).expect(404);
  });

  it('gives the last seat to exactly one of two concurrent approvals', async () => {
    const { id } = await game(2);
    const a = (await ask(alice, id).expect(200)).body.ownParticipation.id;
    const b = (await ask(bob, id).expect(200)).body.ownParticipation.id;
    const results = await Promise.all([
      decide(id, a as string, { decision: 'approve' }),
      decide(id, b as string, { decision: 'approve' }),
    ]);
    const statuses = results.map((r) => r.status).sort((x, y) => x - y);
    expect(statuses).toEqual([200, 409]);
    expect(results.find((r) => r.status === 409)?.body.code).toBe('TABLE_FULL');
    const { rows } = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM participations
        WHERE session_id = $1 AND status = 'approved'`,
      [id],
    );
    expect(rows[0]?.n).toBe(2);
  });

  it('closes joining at the start but still lets players leave until the end', async () => {
    const { id } = await game();
    const a = (await ask(alice, id).expect(200)).body.ownParticipation.id;
    await decide(id, a as string, { decision: 'approve' }).expect(200);
    await ask(bob, id).expect(200);
    const b = (await participants(host, id).expect(200)).body.participants[0]
      .id as string;
    await pool.query(
      `UPDATE sessions SET starts_at = now() - interval '1 hour', ends_at = now() + interval '2 hours' WHERE id = $1`,
      [id],
    );
    expect((await ask(carol, id).expect(409)).body.code).toBe('JOINING_CLOSED');
    expect(
      (await decide(id, b, { decision: 'approve' }).expect(409)).body.code,
    ).toBe('JOINING_CLOSED');
    await withdraw(alice, id).expect(200);
    // Leaving after the start does not reopen joining.
    expect((await ask(alice, id).expect(409)).body.code).toBe('JOINING_CLOSED');
  });

  it('caps pending requests per game and places players in an explicit slot', async () => {
    const { id } = await game();
    const ids: string[] = [];
    for (let i = 0; i < PARTICIPATION_LIMITS.pendingPerSession; i++) {
      const userId = randomUUID();
      ids.push(userId);
      await pool.query(
        `INSERT INTO users (id, display_name, created_at, updated_at, last_authenticated_at)
         VALUES ($1, 'Filler', now(), now(), now())`,
        [userId],
      );
      await pool.query(
        `INSERT INTO participations (session_id, user_id, status, requested_at)
         VALUES ($1, $2, 'pending', now())`,
        [id, userId],
      );
    }
    expect((await ask(alice, id).expect(409)).body.code).toBe(
      'REQUEST_LIMIT_REACHED',
    );
    await pool.query(`DELETE FROM users WHERE id = ANY($1)`, [ids]);

    const requestId = (await ask(alice, id).expect(200)).body.ownParticipation
      .id as string;
    const wrong = await decide(id, requestId, {
      decision: 'approve',
      assignment: { groupIndex: 2 },
    }).expect(409);
    expect(wrong.body).toMatchObject({
      code: 'SLOT_UNAVAILABLE',
      fieldErrors: [{ field: 'groupIndex', constraints: ['unknown'] }],
    });
    await decide(id, requestId, {
      decision: 'approve',
      assignment: { groupIndex: 1 },
    }).expect(200);
    const moved = await http()
      .patch(`/v1/sessions/${id}/participants/${requestId}/assignment`)
      .set(host.auth)
      .send({ expectedVersion: 2, groupIndex: 1 })
      .expect(200);
    expect(moved.body.participation.assignment).toEqual({
      groupIndex: 1,
      teamIndex: null,
      role: null,
    });
    await http()
      .patch(`/v1/sessions/${id}/participants/${requestId}/assignment`)
      .set(alice.auth)
      .send({ expectedVersion: 2, groupIndex: 1 })
      .expect(403);
  });
  it('hides unknown or unavailable games and refuses requests that are not pending or approved', async () => {
    const missing = randomUUID();
    await ask(alice, missing).expect(404);
    await withdraw(alice, missing).expect(404);
    await participants(alice, missing).expect(404);

    const { id } = await game();
    expect(
      (await ask(alice, id, { preferredRole: 'Monarch' }).expect(400)).body
        .fieldErrors,
    ).toEqual([{ field: 'preferredRole', constraints: ['needsGroup'] }]);
    expect(
      (
        await ask(alice, id, {
          preferredGroupIndex: 1,
          preferredTeamIndex: 1,
        }).expect(400)
      ).body.fieldErrors,
    ).toEqual([{ field: 'preferredTeamIndex', constraints: ['unknown'] }]);
    expect(
      (
        await ask(alice, id, {
          preferredGroupIndex: 1,
          preferredRole: 'Monarch',
        }).expect(400)
      ).body.fieldErrors,
    ).toEqual([{ field: 'preferredRole', constraints: ['unknown'] }]);

    const requestId = (await ask(alice, id).expect(200)).body.ownParticipation
      .id as string;
    await decide(id, randomUUID(), { decision: 'approve' }).expect(404);
    const hostSeat = (await participants(host, id).expect(200)).body
      .participants[1].id as string;
    await decide(id, hostSeat, { decision: 'reject' }).expect(404);
    await decide(id, requestId, {
      decision: 'reject',
      assignment: { groupIndex: 1 },
    }).expect(400);
    const assign = (participationId: string) =>
      http()
        .patch(`/v1/sessions/${id}/participants/${participationId}/assignment`)
        .set(host.auth)
        .send({ expectedVersion: 2, groupIndex: 1, role: ' ' });
    await assign(randomUUID()).expect(404);
    expect((await assign(requestId).expect(409)).body.fieldErrors).toEqual([
      { field: 'status', constraints: ['notApproved'] },
    ]);

    // A candidate whose account became unavailable cannot be approved.
    await pool.query(`UPDATE users SET status = 'suspended' WHERE id = $1`, [
      alice.id,
    ]);
    try {
      expect(
        (await decide(id, requestId, { decision: 'approve' }).expect(409)).body
          .fieldErrors,
      ).toEqual([{ field: 'status', constraints: ['notPending'] }]);
    } finally {
      await pool.query(`UPDATE users SET status = 'active' WHERE id = $1`, [
        alice.id,
      ]);
    }
    // Games of an unavailable host disappear for players.
    await pool.query(`UPDATE users SET status = 'suspended' WHERE id = $1`, [
      host.id,
    ]);
    try {
      await ask(bob, id).expect(404);
    } finally {
      await pool.query(`UPDATE users SET status = 'active' WHERE id = $1`, [
        host.id,
      ]);
    }
  });

  it('keeps cancelled games unchanged on withdrawal and closes it after the end', async () => {
    const cancelled = await game();
    await ask(alice, cancelled.id).expect(200);
    await http()
      .post(`/v1/sessions/${cancelled.id}/cancel`)
      .set(host.auth)
      .send({})
      .expect(200);
    const after = await withdraw(alice, cancelled.id).expect(200);
    expect(after.body.ownParticipation.status).toBe('pending');

    const ended = await game();
    await ask(alice, ended.id).expect(200);
    await pool.query(
      `UPDATE sessions SET starts_at = now() - interval '3 hours', ends_at = now() - interval '1 hour' WHERE id = $1`,
      [ended.id],
    );
    expect((await withdraw(alice, ended.id).expect(409)).body.code).toBe(
      'SESSION_CLOSED',
    );
  });
  const snapshot = (user: TestUser) =>
    http().get('/v1/me/snapshot').set(user.auth);

  it('records one inbox event per transition and serves a consistent snapshot', async () => {
    const { id } = await game();
    await ask(alice, id).expect(200);
    const hostView = (await snapshot(host).expect(200)).body;
    expect(hostView).toMatchObject({
      userId: host.id,
      watermark: 1,
      hosted: [{ id, viewerRole: 'host' }],
      requested: [],
      confirmed: [],
      inbox: {
        unreadCount: 1,
        nextCursor: null,
        items: [
          {
            type: 'request.received',
            revision: 1,
            actorName: 'Alice',
            readAt: null,
            session: { id, title: 'Commander night', city: 'Milan' },
          },
        ],
      },
    });
    expect(typeof hostView.serverTime).toBe('string');
    const aliceView = (await snapshot(alice).expect(200)).body;
    // Alice's own request outcome is her first sync revision.
    expect(aliceView).toMatchObject({
      watermark: 1,
      hosted: [],
      requested: [{ id, viewerRole: 'requester' }],
      inbox: { items: [], unreadCount: 0 },
      operations: [
        {
          action: 'session.request',
          targetId: id,
          status: 'succeeded',
          syncRevision: 1,
        },
      ],
    });

    const requestId = (await participants(host, id).expect(200)).body
      .participants[0].id as string;
    await decide(id, requestId, { decision: 'approve' }).expect(200);
    await http()
      .patch(`/v1/sessions/${id}`)
      .set(host.auth)
      .send({ expectedVersion: 2, title: 'Commander night (moved)' })
      .expect(200);
    const approved = (await snapshot(alice).expect(200)).body;
    expect(approved).toMatchObject({
      watermark: 3,
      requested: [],
      confirmed: [{ id, viewerRole: 'participant' }],
      inbox: { unreadCount: 2 },
    });
    expect(
      approved.inbox.items.map((n: { type: string; revision: number }) => [
        n.type,
        n.revision,
      ]),
    ).toEqual([
      ['session.updated', 3],
      ['request.approved', 2],
    ]);
    expect(approved.inbox.items[0].session).toMatchObject({
      title: 'Commander night (moved)',
      version: 3,
      availableSeats: 2,
    });

    await withdraw(alice, id).expect(200);
    await ask(bob, id, { expectedVersion: 3 }).expect(200);
    await http()
      .post(`/v1/sessions/${id}/cancel`)
      .set(host.auth)
      .send({})
      .expect(200);
    const bobView = (await snapshot(bob).expect(200)).body;
    expect(bobView.requested).toEqual([]);
    expect(bobView.inbox.items[0]).toMatchObject({
      type: 'session.cancelled',
      actorName: 'Host',
      session: { id, lifecycle: 'cancelled' },
    });
    const hostInbox = (await snapshot(host).expect(200)).body.inbox;
    expect(hostInbox.items.map((n: { type: string }) => n.type)).toEqual([
      'request.received',
      'request.withdrawn',
      'request.received',
    ]);
    // Inbox payloads never carry the venue or the address.
    expect(JSON.stringify([bobView, hostInbox])).not.toMatch(
      /Via Roma|Corner Game Store|45\.4701/,
    );
  });

  it('acknowledges reads without new notifications and pages the inbox', async () => {
    const { id } = await game();
    await ask(alice, id).expect(200);
    await withdraw(alice, id).expect(200);
    await ask(alice, id).expect(200);
    const page1 = await http()
      .get('/v1/me/notifications?limit=2')
      .set(host.auth)
      .expect(200);
    expect(page1.body.items).toHaveLength(2);
    expect(page1.body.unreadCount).toBe(3);
    const page2 = await http()
      .get(`/v1/me/notifications?limit=2&before=${page1.body.nextCursor}`)
      .set(host.auth)
      .expect(200);
    expect(page2.body).toMatchObject({ nextCursor: null });
    expect(page2.body.items).toHaveLength(1);
    await http()
      .get('/v1/me/notifications?before=nonsense')
      .set(host.auth)
      .expect(400);

    const target = page1.body.items[0] as { id: string; revision: number };
    const read = await http()
      .patch(`/v1/me/notifications/${target.id}`)
      .set(host.auth)
      .send({ read: true })
      .expect(200);
    expect(read.body).toMatchObject({
      unreadCount: 2,
      notification: { id: target.id, revision: 4 },
    });
    expect(read.body.notification.readAt).not.toBeNull();
    // Repeating it changes nothing and creates no new entry.
    const again = await http()
      .patch(`/v1/me/notifications/${target.id}`)
      .set(host.auth)
      .send({ read: true })
      .expect(200);
    expect(again.body.notification.revision).toBe(4);
    const after = (await snapshot(host).expect(200)).body;
    expect(after).toMatchObject({ watermark: 4, inbox: { unreadCount: 2 } });
    expect(after.inbox.items).toHaveLength(3);
    await http()
      .patch(`/v1/me/notifications/${target.id}`)
      .set(alice.auth)
      .send({ read: true })
      .expect(404);
    await http()
      .patch(`/v1/me/notifications/${target.id}`)
      .set(host.auth)
      .send({ read: false })
      .expect(400);
  });

  it('limits snapshots to six per minute per user', async () => {
    for (let i = 0; i < 6; i++) await snapshot(carol).expect(200);
    const limited = await snapshot(carol).expect(429);
    expect(limited.headers['retry-after']).toBeDefined();
  });
});
