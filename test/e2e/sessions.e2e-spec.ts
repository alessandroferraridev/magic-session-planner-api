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
import { SESSION_LIMITS } from '../../src/sessions/sessions.service.js';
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
/** Fresh UUIDv7 for "now" (or an offset), unique per call. */
function uuidV7(offsetMs = 0): string {
  const hex = (Date.now() + offsetMs).toString(16).padStart(12, '0');
  const tail = (++counter).toString(16).padStart(12, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7000-8000-${tail}`;
}

const MILAN = {
  name: 'Corner Game Store',
  category: 'public_space',
  address: 'Via Roma 1, 20121 Milan, Italy',
  latitude: 45.4701,
  longitude: 9.1872,
};
const MONZA = {
  name: 'Kitchen table',
  category: 'private_home',
  address: 'Via Roma 1, 20900 Monza, Italy',
  latitude: 45.5831,
  longitude: 9.2729,
};

const COMMANDER = {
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

describe('sessions: drafts, publication, host seat and privacy', () => {
  let db: TestDatabase;
  let app: NestExpressApplication;
  let pool: pg.Pool;
  let issuer: ControlledIssuer;
  let host: TestUser;
  let other: TestUser;
  let venueId: string;
  let monzaId: string;
  const http = () => request(app.getHttpServer());

  const body = (patch: Record<string, unknown> = {}) => ({
    venueId,
    title: 'Commander night',
    description: 'Bring two decks',
    playLanguage: 'it',
    startsAt: new Date(Date.now() + 48 * HOUR).toISOString(),
    endsAt: new Date(Date.now() + 52 * HOUR).toISOString(),
    capacity: 4,
    formatSelection: COMMANDER,
    ...patch,
  });
  const create = (patch: Record<string, unknown> = {}, key = uuidV7()) =>
    send(body(patch), key);
  const send = (payload: object, key: string) =>
    http()
      .post('/v1/sessions')
      .set(host.auth)
      .set('Idempotency-Key', key)
      .send(payload);
  const publish = (id: string, expectedVersion: number) =>
    http()
      .post(`/v1/sessions/${id}/publish`)
      .set(host.auth)
      .send({ expectedVersion });

  beforeAll(async () => {
    db = await createTestDatabase();
    const config = testConfig(db.url, {
      GOOGLE_WEB_CLIENT_ID: TEST_GOOGLE_CLIENT_ID,
    });
    await migrate(db.url, config);
    pool = new pg.Pool({ connectionString: db.url, max: 2 });
    issuer = await ControlledIssuer.create();
    const geocoder = new ControlledGeocoder();
    app = await startTestApp(config, {
      auth: { providers: [issuer.provider] },
      places: { providers: [geocoder.provider] },
    });
    host = await signIn(app, issuer, { displayName: 'Host' });
    other = await signIn(app, issuer, { displayName: 'Other' });
    venueId = (
      await http().post('/v1/venues').set(host.auth).send(MILAN).expect(201)
    ).body.id;
    monzaId = (
      await http().post('/v1/venues').set(host.auth).send(MONZA).expect(201)
    ).body.id;
  });

  beforeEach(async () => {
    await pool.query('DELETE FROM auth_throttle_buckets');
    await pool.query('DELETE FROM sessions');
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await db?.drop();
  });

  it('shows 3 open seats when the host plays and 4 when not; others see city only', async () => {
    const playing = await create().expect(201);
    expect(playing.body).toMatchObject({
      lifecycle: 'draft',
      version: 1,
      hostParticipates: true,
      capacity: 4,
      confirmedPlayers: 1,
      availableSeats: 3,
      viewerRole: 'host',
      city: { name: 'Milan', countryCode: 'IT' },
      timezone: 'Europe/Rome',
      venue: { id: venueId, name: MILAN.name, category: 'public_space' },
      format: { formatCode: 'commander', targetBracket: 2, medium: 'paper' },
      groups: [
        { index: 1, size: 4, assigned: 1, readiness: 'waiting-for-players' },
      ],
    });
    expect(JSON.stringify(playing.body)).not.toContain('Via Roma');

    const notPlaying = await create({ hostParticipates: false }).expect(201);
    expect(notPlaying.body).toMatchObject({
      hostParticipates: false,
      confirmedPlayers: 0,
      availableSeats: 4,
      groups: [{ assigned: 0 }],
    });

    // Drafts are invisible to others.
    await http()
      .get(`/v1/sessions/${playing.body.id}`)
      .set(other.auth)
      .expect(404);

    const published = await publish(playing.body.id, 1).expect(200);
    expect(published.body).toMatchObject({
      lifecycle: 'published',
      version: 2,
    });

    const seen = await http()
      .get(`/v1/sessions/${playing.body.id}`)
      .set(other.auth)
      .expect(200);
    expect(seen.body).toMatchObject({
      viewerRole: 'visitor',
      availableSeats: 3,
      city: { name: 'Milan' },
      venue: null,
      host: { displayName: 'Host' },
    });
    expect(JSON.stringify(seen.body)).not.toMatch(
      /Via Roma|45\.47|Corner Game Store/,
    );
    await http()
      .get(`/v1/sessions/${playing.body.id}/location`)
      .set(other.auth)
      .expect(403);
    await http()
      .patch(`/v1/sessions/${playing.body.id}`)
      .set(other.auth)
      .send({ expectedVersion: 2, title: 'Hijacked' })
      .expect(403);
    await http()
      .post(`/v1/sessions/${playing.body.id}/cancel`)
      .set(other.auth)
      .send({})
      .expect(403);

    const location = await http()
      .get(`/v1/sessions/${playing.body.id}/location`)
      .set(host.auth)
      .expect(200);
    expect(location.body).toMatchObject({
      venueName: MILAN.name,
      address: MILAN.address,
      latitude: MILAN.latitude,
    });
    expect(location.headers['cache-control']).toBe('private, no-store');
  });

  it('replays the same creation key and rejects reuse with another body', async () => {
    const key = uuidV7();
    const payload = body();
    const first = await send(payload, key).expect(201);
    const again = await send(payload, key).expect(201);
    expect(again.body.id).toBe(first.body.id);
    const reused = await create({ title: 'Something else' }, key).expect(409);
    expect(reused.body.code).toBe('IDEMPOTENCY_CONFLICT');
    await create({}, 'not-a-key').expect(400);
    const old = await create({}, uuidV7(-25 * HOUR)).expect(409);
    expect(old.body.code).toBe('IDEMPOTENCY_KEY_EXPIRED');
    const { rows } = await pool.query(
      'SELECT count(*)::int AS n FROM sessions',
    );
    expect(rows[0].n).toBe(1);
  });

  it('validates fields, schedule, venue ownership and the format', async () => {
    const fields = async (patch: Record<string, unknown>) =>
      (await create(patch).expect(400)).body.fieldErrors;
    expect(await fields({ title: 'x' })).toContainEqual({
      field: 'title',
      constraints: ['length'],
    });
    expect(await fields({ playLanguage: 'not a tag' })).toContainEqual({
      field: 'playLanguage',
      constraints: ['languageTag'],
    });
    expect(
      await fields({ endsAt: new Date(Date.now() + 47 * HOUR).toISOString() }),
    ).toContainEqual({ field: 'endsAt', constraints: ['afterStart'] });
    expect(
      await fields({ endsAt: new Date(Date.now() + 80 * HOUR).toISOString() }),
    ).toContainEqual({ field: 'endsAt', constraints: ['maxDuration'] });
    expect(
      await fields({
        startsAt: new Date(Date.now() + 91 * 24 * HOUR).toISOString(),
        endsAt: new Date(Date.now() + 91 * 24 * HOUR + HOUR).toISOString(),
      }),
    ).toContainEqual({ field: 'startsAt', constraints: ['horizon'] });
    expect(await fields({ capacity: 5 })).toContainEqual({
      field: 'capacity',
      constraints: ['mismatchGamePlan'],
    });
    const foreign = (
      await http().post('/v1/venues').set(other.auth).send(MILAN).expect(201)
    ).body.id;
    expect(await fields({ venueId: foreign })).toContainEqual({
      field: 'venueId',
      constraints: ['notFound'],
    });

    const content = await create({
      description: 'Write me at jace@example.com',
    }).expect(422);
    expect(content.body.code).toBe('CONTENT_NOT_ALLOWED');
    const schema = await create({
      formatSelection: { ...COMMANDER, schemaVersion: 2 },
    }).expect(422);
    expect(schema.body.code).toBe('UNSUPPORTED_FORMAT_SCHEMA');
    const revision = await create({
      formatSelection: { ...COMMANDER, formatRevision: '2020-01-01.1' },
    }).expect(409);
    expect(revision.body.code).toBe('FORMAT_PROFILE_CHANGED');
  });

  it('lets the host edit everything with versions and keeps capacity consistent', async () => {
    const created = (await create().expect(201)).body;
    const edit = (patch: Record<string, unknown>) =>
      http().patch(`/v1/sessions/${created.id}`).set(host.auth).send(patch);

    const stale = await edit({ expectedVersion: 7, title: 'Late' }).expect(409);
    expect(stale.body.code).toBe('CONFLICT');

    const optOut = await edit({
      expectedVersion: 1,
      hostParticipates: false,
    }).expect(200);
    expect(optOut.body).toMatchObject({
      version: 2,
      availableSeats: 4,
      confirmedPlayers: 0,
    });

    const moved = await edit({
      expectedVersion: 2,
      venueId: monzaId,
      title: 'Moved night',
    }).expect(200);
    expect(moved.body).toMatchObject({
      version: 3,
      title: 'Moved night',
      city: { name: 'Monza' },
      venue: { name: MONZA.name, category: 'private_home' },
    });

    const pods = await edit({
      expectedVersion: 3,
      capacity: 8,
      hostParticipates: true,
      formatSelection: {
        ...COMMANDER,
        gamePlan: {
          mode: 'multiple-pods',
          structure: 'free-for-all',
          playersPerGame: 4,
          groupCount: 2,
        },
      },
    }).expect(200);
    expect(pods.body).toMatchObject({
      version: 4,
      capacity: 8,
      availableSeats: 7,
      groups: [
        { index: 1, size: 4, assigned: 1 },
        { index: 2, size: 4, assigned: 0 },
      ],
    });

    // One other approved player (requests arrive in step 4).
    await pool.query(
      `INSERT INTO participations (session_id, user_id, status, requested_at)
       VALUES ($1, $2, 'approved', now())`,
      [created.id, other.id],
    );
    const shrink = await edit({ expectedVersion: 4, capacity: 1 }).expect(409);
    expect(shrink.body.fieldErrors).toContainEqual({
      field: 'capacity',
      constraints: ['belowConfirmed'],
    });
    const mismatch = await edit({ expectedVersion: 4, capacity: 6 }).expect(
      400,
    );
    expect(mismatch.body.fieldErrors).toContainEqual({
      field: 'capacity',
      constraints: ['mismatchGamePlan'],
    });
  });

  it('rejects host opt-in on a full table and capacity below confirmed', async () => {
    const created = (await create({ hostParticipates: false }).expect(201))
      .body;
    const others = await Promise.all(
      [1, 2, 3, 4].map(() => signIn(app, issuer, { displayName: 'Player' })),
    );
    for (const p of others)
      await pool.query(
        `INSERT INTO participations (session_id, user_id, status, requested_at)
         VALUES ($1, $2, 'approved', now())`,
        [created.id, p.id],
      );
    const full = await http()
      .patch(`/v1/sessions/${created.id}`)
      .set(host.auth)
      .send({ expectedVersion: 1, hostParticipates: true })
      .expect(409);
    expect(full.body.code).toBe('TABLE_FULL');
  });

  it('publishes within limits and cancels idempotently', async () => {
    const ids: string[] = [];
    for (let i = 0; i < SESSION_LIMITS.published + 1; i++) {
      ids.push((await create({ hostParticipates: false }).expect(201)).body.id);
      await pool.query('DELETE FROM auth_throttle_buckets');
    }
    for (const id of ids.slice(0, SESSION_LIMITS.published))
      await publish(id, 1).expect(200);
    const over = await publish(
      ids[SESSION_LIMITS.published] as string,
      1,
    ).expect(409);
    expect(over.body.code).toBe('PUBLISHED_LIMIT_REACHED');
    await publish(ids[0] as string, 2).expect(409);

    const cancel = () =>
      http()
        .post(`/v1/sessions/${ids[0]}/cancel`)
        .set(host.auth)
        .send({})
        .expect(200);
    const cancelled = await cancel();
    expect(cancelled.body).toMatchObject({
      lifecycle: 'cancelled',
      cancelReason: 'HOST_CANCELLED',
    });
    expect((await cancel()).body.version).toBe(cancelled.body.version);
    const closed = await http()
      .patch(`/v1/sessions/${ids[0]}`)
      .set(host.auth)
      .send({ expectedVersion: cancelled.body.version, title: 'Again' })
      .expect(409);
    expect(closed.body.code).toBe('SESSION_CLOSED');
    await http()
      .get(`/v1/sessions/${ids[0]}/location`)
      .set(host.auth)
      .expect(403);
    await http().get(`/v1/sessions/${ids[0]}`).set(other.auth).expect(404);

    const history = await http()
      .get('/v1/me/sessions?role=hosted&status=history')
      .set(host.auth)
      .expect(200);
    expect(history.body.sessions.map((s: { id: string }) => s.id)).toEqual([
      ids[0],
    ]);
    const active = await http()
      .get('/v1/me/sessions')
      .set(host.auth)
      .expect(200);
    expect(active.body.sessions).toHaveLength(SESSION_LIMITS.published);
    const none = await http()
      .get('/v1/me/sessions?role=confirmed')
      .set(other.auth)
      .expect(200);
    expect(none.body.sessions).toEqual([]);
  });

  it('covers schedule edits, cleared notes, requests and membership caps', async () => {
    await http()
      .get('/v1/sessions/0b5d8a52-4c1f-4c53-9c4d-6f2f1a0b7c11')
      .set(host.auth)
      .expect(404);
    const future = await create({}, uuidV7(60 * 60_000)).expect(400);
    expect(future.body.code).toBe('INVALID_IDEMPOTENCY_KEY');
    expect(
      (await create({ playLanguage: 'xx-1' }).expect(400)).body.fieldErrors,
    ).toContainEqual({ field: 'playLanguage', constraints: ['languageTag'] });
    const custom = await create({
      formatSelection: {
        ...COMMANDER,
        settings: { ...COMMANDER.settings, houseRules: 'Call 333 123 4567' },
      },
    }).expect(422);
    expect(custom.body.code).toBe('CONTENT_NOT_ALLOWED');

    const created = (await create({ playStyleNotes: 'Chill' }).expect(201))
      .body;
    const later = new Date(Date.now() + 72 * HOUR).toISOString();
    const moved = await http()
      .patch(`/v1/sessions/${created.id}`)
      .set(host.auth)
      .send({
        expectedVersion: 1,
        endsAt: later,
        startsAt: new Date(Date.now() + 70 * HOUR).toISOString(),
        description: null,
        playStyleNotes: '   ',
        playLanguage: 'en-GB',
      })
      .expect(200);
    expect(moved.body).toMatchObject({
      endsAt: later,
      description: null,
      playStyleNotes: null,
      playLanguage: 'en-GB',
    });
    await http()
      .patch(`/v1/sessions/${created.id}`)
      .set(host.auth)
      .send({ expectedVersion: 2, title: null })
      .expect(400);

    await publish(created.id, 2).expect(200);
    await pool.query(
      `INSERT INTO participations (session_id, user_id, status, requested_at)
       VALUES ($1, $2, 'pending', now())`,
      [created.id, other.id],
    );
    const requested = await http()
      .get('/v1/me/sessions?role=requested')
      .set(other.auth)
      .expect(200);
    expect(requested.body.sessions).toMatchObject([
      { id: created.id, viewerRole: 'requester', city: { name: 'Milan' } },
    ]);
    const asRequester = await http()
      .get(`/v1/sessions/${created.id}`)
      .set(other.auth)
      .expect(200);
    expect(asRequester.body.viewerRole).toBe('requester');
    await pool.query(
      `UPDATE participations SET status = 'approved' WHERE user_id = $1`,
      [other.id],
    );
    const exact = await http()
      .get(`/v1/sessions/${created.id}/location`)
      .set(other.auth)
      .expect(200);
    expect(exact.body.address).toBe(MILAN.address);

    // Membership cap: 20 active pending/approved seats, including playing-host seats.
    await pool.query(
      `WITH extra AS (
         INSERT INTO sessions (host_id, city_id, title, play_language, starts_at, ends_at,
                               timezone, capacity, creation_key, creation_digest, created_at, updated_at)
         SELECT $2, city_id, 'Other game ' || g, 'it', now() + interval '2 days',
                now() + interval '3 days', timezone, 4, gen_random_uuid(), 'd', now(), now()
           FROM sessions, generate_series(1, $3::int) g WHERE id = $1
         RETURNING id)
       INSERT INTO participations (session_id, user_id, status, requested_at)
       SELECT id, $4, 'approved', now() FROM extra`,
      [created.id, other.id, SESSION_LIMITS.activeMemberships, host.id],
    );
    const capped = await create().expect(409);
    expect(capped.body.code).toBe('MEMBERSHIP_LIMIT_REACHED');
    await create({ hostParticipates: false }).expect(201);
  });

  it('caps drafts and creation frequency', async () => {
    for (let i = 0; i < 5; i++)
      await create({ hostParticipates: false }).expect(201);
    const limited = await create().expect(429);
    expect(limited.body.code).toBe('RATE_LIMITED');
    await pool.query('DELETE FROM auth_throttle_buckets');
    for (let i = 0; i < SESSION_LIMITS.drafts - 5; i++) {
      await create({ hostParticipates: false }).expect(201);
      await pool.query('DELETE FROM auth_throttle_buckets');
    }
    const drafts = await create().expect(409);
    expect(drafts.body.code).toBe('DRAFT_LIMIT_REACHED');
  });
});
