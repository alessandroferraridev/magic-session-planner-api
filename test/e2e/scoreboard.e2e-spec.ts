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
import { purgeDeletion } from '../../src/account/account-deletion.js';
import { FORMAT_CATALOGUE } from '../../src/formats/catalogue/catalogue.js';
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

const commander = {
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
    commander: { bracketRevision: FORMAT_CATALOGUE.revision, targetBracket: 2 },
  },
  logistics: { deckSupply: 'bring-own', proxyPolicy: 'by-agreement' },
};

interface Side {
  id: string;
  life: number;
  poison: number;
  placement: number | null;
  members: { id: string; kind: string; displayName: string | null }[];
  commanderDamage: { sourceMemberId: string; amount: number }[];
}

describe('session games and scoreboard', () => {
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

  /** Published session where the host plays and Alice is approved. */
  async function session(): Promise<string> {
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
        capacity: 4,
        formatSelection: commander,
      })
      .expect(201);
    const id = created.body.id as string;
    await http()
      .post(`/v1/sessions/${id}/publish`)
      .set(host.auth)
      .send({ expectedVersion: 1 })
      .expect(200);
    const asked = await http()
      .post(`/v1/sessions/${id}/requests`)
      .set(alice.auth)
      .set('Idempotency-Key', uuidV7())
      .send({ expectedVersion: 2 })
      .expect(200);
    await http()
      .patch(`/v1/sessions/${id}/requests/${asked.body.ownParticipation.id}`)
      .set(host.auth)
      .set('Idempotency-Key', uuidV7())
      .send({ expectedVersion: 2, decision: 'approve' })
      .expect(200);
    return id;
  }

  const board = (user: TestUser, id: string) =>
    http().get(`/v1/sessions/${id}/games`).set(user.auth);
  const addGuest = (user: TestUser, id: string, displayName: string) =>
    http()
      .post(`/v1/sessions/${id}/guests`)
      .set(user.auth)
      .send({ displayName });
  const newGame = (user: TestUser, id: string, body: object, key = uuidV7()) =>
    http()
      .post(`/v1/sessions/${id}/games`)
      .set(user.auth)
      .set('Idempotency-Key', key)
      .send(body);
  const adjust = (
    user: TestUser,
    id: string,
    gameId: string,
    changes: object[],
    operationId = uuidV7(),
  ) =>
    http()
      .post(`/v1/sessions/${id}/games/${gameId}/adjustments`)
      .set(user.auth)
      .send({ operationId, changes });
  const patchGame = (
    user: TestUser,
    id: string,
    gameId: string,
    body: object,
  ) =>
    http()
      .patch(`/v1/sessions/${id}/games/${gameId}`)
      .set(user.auth)
      .send(body);

  /** Host, Alice and a guest, one side each. */
  async function threeWay(id: string) {
    const guest = await addGuest(host, id, 'Marco').expect(201);
    const game = await newGame(host, id, {
      sides: [
        { members: [{ userId: host.id }] },
        { members: [{ userId: alice.id }] },
        { members: [{ guestId: guest.body.id }] },
      ],
    }).expect(201);
    return { game: game.body, guestId: guest.body.id as string };
  }

  beforeAll(async () => {
    db = await createTestDatabase();
    const config = testConfig(db.url, {
      GOOGLE_WEB_CLIENT_ID: TEST_GOOGLE_CLIENT_ID,
    });
    await migrate(db.url, config);
    pool = new pg.Pool({ connectionString: db.url, max: 4 });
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
    await pool.query('DELETE FROM command_operations');
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await db?.drop();
  });

  it('starts a game with commander defaults, players and a guest', async () => {
    const id = await session();
    const empty = await board(alice, id).expect(200);
    expect(empty.headers['cache-control']).toBe('private, no-store');
    expect(empty.body).toMatchObject({
      canChange: true,
      defaults: { startingLife: 40, commanderDamage: true, teamSize: null },
      players: [
        { userId: host.id, displayName: 'Host', isHost: true },
        { userId: alice.id, displayName: 'Alice', isHost: false },
      ],
      guests: [],
      games: [],
      summary: [],
    });
    const key = uuidV7();
    const guest = await addGuest(alice, id, '  Marco ').expect(201);
    expect(guest.body).toMatchObject({ displayName: 'Marco', inUse: false });
    const body = {
      sides: [
        { members: [{ userId: host.id }] },
        { members: [{ userId: alice.id }, { guestId: guest.body.id }] },
      ],
    };
    const game = await newGame(host, id, body, key).expect(201);
    expect(game.body).toMatchObject({
      number: 1,
      status: 'in_progress',
      startingLife: 40,
      commanderDamage: true,
      adjusted: false,
      version: 1,
      sides: [
        {
          position: 0,
          life: 40,
          poison: 0,
          members: [{ kind: 'user', displayName: 'Host' }],
        },
        {
          position: 1,
          life: 40,
          members: [
            { kind: 'user', displayName: 'Alice' },
            { kind: 'guest', displayName: 'Marco' },
          ],
        },
      ],
    });
    // Same key and body: same game; same key, other body: conflict.
    const again = await newGame(host, id, body, key).expect(201);
    expect(again.body.id).toBe(game.body.id);
    const other = await newGame(
      host,
      id,
      { ...body, startingLife: 20 },
      key,
    ).expect(409);
    expect(other.body.code).toBe('IDEMPOTENCY_CONFLICT');
    // The guest played: rename only.
    const del = await http()
      .delete(`/v1/sessions/${id}/guests/${guest.body.id}`)
      .set(host.auth)
      .expect(409);
    expect(del.body.code).toBe('GUEST_IN_USE');
    await http()
      .patch(`/v1/sessions/${id}/guests/${guest.body.id}`)
      .set(alice.auth)
      .send({ displayName: 'Marco R.' })
      .expect(200);
    const after = await board(host, id).expect(200);
    expect(after.body.guests).toEqual([
      { id: guest.body.id, displayName: 'Marco R.', inUse: true },
    ]);
    expect(after.body.games[0].sides[1].members[1].displayName).toBe(
      'Marco R.',
    );
    const second = await newGame(alice, id, {
      sides: [
        { members: [{ userId: alice.id }] },
        { members: [{ userId: host.id }] },
      ],
      startingLife: 20,
      commanderDamage: false,
    }).expect(201);
    expect(second.body).toMatchObject({
      number: 2,
      startingLife: 20,
      commanderDamage: false,
    });
  });

  it('applies delta batches once, adds up concurrent batches and keeps ranges', async () => {
    const id = await session();
    const { game } = await threeWay(id);
    const [a, b, c] = game.sides as Side[];
    const op = uuidV7();
    const first = await adjust(
      host,
      id,
      game.id,
      [
        { sideId: b?.id, kind: 'life', delta: -7 },
        { sideId: b?.id, kind: 'poison', delta: 3 },
        {
          sideId: b?.id,
          kind: 'commander',
          sourceMemberId: a?.members[0]?.id,
          delta: 7,
        },
      ],
      op,
    ).expect(200);
    expect(first.body.sides[1]).toMatchObject({
      life: 33,
      poison: 3,
      commanderDamage: [{ sourceMemberId: a?.members[0]?.id, amount: 7 }],
    });
    expect(first.body).toMatchObject({ adjusted: true, version: 2 });
    // A lost response retried with the same operation is not applied twice.
    const replay = await adjust(
      host,
      id,
      game.id,
      [{ sideId: b?.id, kind: 'life', delta: -7 }],
      op,
    ).expect(200);
    expect(replay.body.sides[1].life).toBe(33);
    // Two devices at once: both batches count.
    await Promise.all([
      adjust(host, id, game.id, [
        { sideId: c?.id, kind: 'life', delta: -5 },
      ]).expect(200),
      adjust(alice, id, game.id, [
        { sideId: c?.id, kind: 'life', delta: -3 },
      ]).expect(200),
    ]);
    const refreshed = await http()
      .get(`/v1/sessions/${id}/games/${game.id}`)
      .set(alice.auth)
      .expect(200);
    expect(refreshed.body.sides[2].life).toBe(32);
    // Totals stay in range; poison never below 0.
    const clamped = await adjust(host, id, game.id, [
      { sideId: a?.id, kind: 'poison', delta: -5 },
      { sideId: a?.id, kind: 'life', delta: -999 },
      { sideId: a?.id, kind: 'life', delta: -999 },
    ]).expect(200);
    expect(clamped.body.sides[0]).toMatchObject({ life: -999, poison: 0 });
    // Commander damage needs a member of another side.
    const own = await adjust(host, id, game.id, [
      {
        sideId: a?.id,
        kind: 'commander',
        sourceMemberId: a?.members[0]?.id,
        delta: 1,
      },
    ]).expect(400);
    expect(own.body.fieldErrors).toEqual([
      { field: 'changes.0.sourceMemberId', constraints: ['commanderSource'] },
    ]);
    await adjust(host, id, game.id, [
      { sideId: a?.id, kind: 'life', delta: 1000 },
    ]).expect(400);
    await adjust(host, id, game.id, []).expect(400);
  });

  it('finishes with a winner, rejects stale versions, reopens and summarizes', async () => {
    const id = await session();
    const { game, guestId } = await threeWay(id);
    const [a, b, c] = game.sides as Side[];
    const done = await patchGame(host, id, game.id, {
      expectedVersion: 1,
      action: 'finish',
      winnerSideId: b?.id,
    }).expect(200);
    expect(done.body.status).toBe('finished');
    expect(done.body.sides.map((s: Side) => s.placement)).toEqual([2, 1, 2]);
    const stale = await patchGame(alice, id, game.id, {
      expectedVersion: 1,
      action: 'draw',
    }).expect(409);
    expect(stale.body.code).toBe('CONFLICT');
    const finished = await adjust(host, id, game.id, [
      { sideId: a?.id, kind: 'life', delta: -1 },
    ]).expect(409);
    expect(finished.body.code).toBe('GAME_FINISHED');
    const reopened = await patchGame(alice, id, game.id, {
      expectedVersion: 2,
      action: 'reopen',
    }).expect(200);
    expect(reopened.body.sides.map((s: Side) => s.placement)).toEqual([
      null,
      null,
      null,
    ]);
    const bad = await patchGame(host, id, game.id, {
      expectedVersion: 3,
      action: 'finish',
      placements: [{ sideId: a?.id, placement: 1 }],
    }).expect(400);
    expect(bad.body.fieldErrors[0]).toEqual({
      field: 'placements',
      constraints: ['sides'],
    });
    await patchGame(host, id, game.id, {
      expectedVersion: 3,
      action: 'finish',
      placements: [
        { sideId: a?.id, placement: 1 },
        { sideId: b?.id, placement: 2 },
        { sideId: c?.id, placement: 3 },
      ],
    }).expect(200);
    const second = await newGame(host, id, {
      sides: [
        { members: [{ userId: host.id }] },
        { members: [{ userId: alice.id }] },
      ],
    }).expect(201);
    await patchGame(host, id, second.body.id, {
      expectedVersion: 1,
      action: 'draw',
    }).expect(200);
    const third = await newGame(host, id, {
      sides: [{ members: [{ userId: host.id }] }, { members: [{ guestId }] }],
    }).expect(201);
    await patchGame(host, id, third.body.id, {
      expectedVersion: 1,
      action: 'void',
    }).expect(200);
    const summary = (await board(alice, id).expect(200)).body.summary;
    expect(summary).toEqual([
      {
        userId: host.id,
        guestId: null,
        displayName: 'Host',
        played: 2,
        wins: 2,
        averagePlacement: 1,
      },
      {
        userId: alice.id,
        guestId: null,
        displayName: 'Alice',
        played: 2,
        wins: 1,
        averagePlacement: 1.5,
      },
      {
        userId: null,
        guestId,
        displayName: 'Marco',
        played: 1,
        wins: 0,
        averagePlacement: 3,
      },
    ]);
  });

  it('changes starting life only before any adjustment', async () => {
    const id = await session();
    const { game } = await threeWay(id);
    const changed = await patchGame(host, id, game.id, {
      expectedVersion: 1,
      action: 'startingLife',
      startingLife: 25,
    }).expect(200);
    expect(changed.body.sides.map((s: Side) => s.life)).toEqual([25, 25, 25]);
    await adjust(host, id, game.id, [
      { sideId: game.sides[0].id, kind: 'life', delta: -1 },
    ]).expect(200);
    const late = await patchGame(host, id, game.id, {
      expectedVersion: 3,
      action: 'startingLife',
      startingLife: 30,
    }).expect(409);
    expect(late.body.code).toBe('GAME_FINISHED');
  });

  it('hides games from everyone but the host and approved players', async () => {
    const id = await session();
    const { game } = await threeWay(id);
    await http()
      .post(`/v1/sessions/${id}/requests`)
      .set(bob.auth)
      .set('Idempotency-Key', uuidV7())
      .send({ expectedVersion: 2 })
      .expect(200);
    for (const user of [bob, carol]) {
      expect((await board(user, id).expect(404)).body.code).toBe('NOT_FOUND');
      await adjust(user, id, game.id, [
        { sideId: game.sides[0].id, kind: 'life', delta: -1 },
      ]).expect(404);
      await addGuest(user, id, 'Sneaky').expect(404);
    }
    // Not eligible: a pending player or a stranger; nobody twice.
    const pending = await newGame(host, id, {
      sides: [
        { members: [{ userId: host.id }] },
        { members: [{ userId: bob.id }] },
      ],
    }).expect(422);
    expect(pending.body.code).toBe('MEMBER_NOT_ELIGIBLE');
    const twice = await newGame(host, id, {
      sides: [
        { members: [{ userId: host.id }] },
        { members: [{ userId: host.id }] },
      ],
    }).expect(409);
    expect(twice.body.code).toBe('DUPLICATE_MEMBER');
    const both = await newGame(host, id, {
      sides: [
        {
          members: [
            { userId: host.id, guestId: game.sides[2].members[0].guestId },
          ],
        },
      ],
    }).expect(400);
    expect(both.body.fieldErrors[0].constraints).toEqual(['exactlyOne']);
    // Withdrawal ends access at once; the game keeps her side.
    await http()
      .delete(`/v1/sessions/${id}/participation`)
      .set(alice.auth)
      .expect(200);
    await board(alice, id).expect(404);
    const kept = await board(host, id).expect(200);
    expect(kept.body.games[0].sides[1].members[0].displayName).toBe('Alice');
    expect(kept.body.players).toHaveLength(1);
  });

  it('closes changes for cancelled sessions and after the grace period', async () => {
    const id = await session();
    const { game } = await threeWay(id);
    await pool.query(
      `UPDATE sessions SET starts_at = now() - interval '30 hours',
                           ends_at = now() - interval '25 hours' WHERE id = $1`,
      [id],
    );
    const late = await board(alice, id).expect(200);
    expect(late.body.canChange).toBe(false);
    const closed = await adjust(alice, id, game.id, [
      { sideId: game.sides[0].id, kind: 'life', delta: -1 },
    ]).expect(409);
    expect(closed.body.code).toBe('SCOREBOARD_CLOSED');
    await pool.query(
      `UPDATE sessions SET starts_at = now() - interval '2 hours',
                           ends_at = now() - interval '1 hour' WHERE id = $1`,
      [id],
    );
    // Within the grace period after the end the last game can be finished.
    await patchGame(host, id, game.id, {
      expectedVersion: 1,
      action: 'draw',
    }).expect(200);

    const other = await session();
    const { game: g2 } = await threeWay(other);
    await http()
      .post(`/v1/sessions/${other}/cancel`)
      .set(host.auth)
      .send({})
      .expect(200);
    expect((await board(alice, other).expect(200)).body.canChange).toBe(false);
    for (const res of [
      await newGame(host, other, {
        sides: [{ members: [{ userId: host.id }] }],
      }),
      await addGuest(host, other, 'Late Guest'),
      await patchGame(host, other, g2.id, {
        expectedVersion: 1,
        action: 'void',
      }),
    ])
      expect([res.status, res.body.code]).toEqual([409, 'SCOREBOARD_CLOSED']);
  });

  it('enforces game and guest limits and guest name rules', async () => {
    const id = await session();
    for (let i = 0; i < 20; i++) {
      if (i % 10 === 0) await pool.query('DELETE FROM auth_throttle_buckets');
      await addGuest(host, id, `Guest ${i + 1}`).expect(201);
    }
    expect((await addGuest(host, id, 'One more').expect(409)).body.code).toBe(
      'GUEST_LIMIT_REACHED',
    );
    await addGuest(host, id, 'x').expect(400);
    const unused = (await board(host, id).expect(200)).body.guests[0].id;
    await http()
      .delete(`/v1/sessions/${id}/guests/${unused}`)
      .set(host.auth)
      .expect(204);
    await pool.query(
      `INSERT INTO session_games (session_id, number, starting_life, commander_damage,
         creation_key, creation_digest, started_at, updated_at)
       SELECT $1, n, 40, true, 'k' || n, 'd', now(), now() FROM generate_series(1, 30) n`,
      [id],
    );
    const full = await newGame(host, id, {
      sides: [{ members: [{ userId: host.id }] }],
    }).expect(409);
    expect(full.body.code).toBe('GAME_LIMIT_REACHED');
  });

  it('shows a deleted account as "Deleted player" and keeps the numbers', async () => {
    const dana = await signIn(app, issuer, { displayName: 'Dana' });
    const id = await session();
    const asked = await http()
      .post(`/v1/sessions/${id}/requests`)
      .set(dana.auth)
      .set('Idempotency-Key', uuidV7())
      .send({ expectedVersion: 2 })
      .expect(200);
    await http()
      .patch(`/v1/sessions/${id}/requests/${asked.body.ownParticipation.id}`)
      .set(host.auth)
      .set('Idempotency-Key', uuidV7())
      .send({ expectedVersion: 2, decision: 'approve' })
      .expect(200);
    const game = await newGame(host, id, {
      sides: [
        { members: [{ userId: host.id }] },
        { members: [{ userId: dana.id }] },
      ],
    }).expect(201);
    await adjust(host, id, game.body.id, [
      { sideId: game.body.sides[1].id, kind: 'life', delta: -12 },
    ]).expect(200);
    await pool.query(`UPDATE users SET status = 'deleting' WHERE id = $1`, [
      dana.id,
    ]);
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO deletion_requests (user_id, requested_at, effects_committed_at)
       VALUES ($1, now(), now()) RETURNING id`,
      [dana.id],
    );
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const sql = { query: client.query.bind(client) } as never;
      expect(await purgeDeletion(sql, rows[0]?.id as string, new Date())).toBe(
        true,
      );
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    const side = (await board(host, id).expect(200)).body.games[0].sides[1];
    expect(side).toMatchObject({
      life: 28,
      members: [
        { kind: 'deleted', userId: null, guestId: null, displayName: null },
      ],
    });
    const stored = await pool.query(
      `SELECT display_name FROM game_side_members WHERE side_id = $1`,
      [side.id],
    );
    expect(stored.rows).toEqual([{ display_name: null }]);
  });
});
