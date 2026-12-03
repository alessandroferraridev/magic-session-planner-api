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
import {
  ControlledIssuer,
  TEST_GOOGLE_CLIENT_ID,
} from '../support/controlled-issuer.js';
import { CITIES, ControlledGeocoder } from '../support/controlled-geocoder.js';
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

/** Venue points are deliberately away from the city centroids. */
const VENUES = {
  milan: {
    address: 'Via Roma 1, 20121 Milan, Italy',
    latitude: 45.4701,
    longitude: 9.1872,
  },
  monza: {
    address: 'Via Roma 1, 20900 Monza, Italy',
    latitude: 45.5831,
    longitude: 9.2729,
  },
  tokyo: {
    address: '1-1 Shibuya, Tokyo, Japan',
    latitude: 35.6595,
    longitude: 139.7005,
  },
  parramatta: {
    address: '1 Church St, Parramatta, Australia',
    latitude: -33.817,
    longitude: 151.004,
  },
  barentsburg: {
    address: 'Barentsburg 1, Svalbard',
    latitude: 78.066,
    longitude: 14.24,
  },
  datelineWest: {
    address: 'Dateline Rd 1, Taveuni, Fiji',
    latitude: -16.86,
    longitude: -179.96,
  },
} as const;

const at = (city: { latitude: number; longitude: number }) => ({
  latitude: city.latitude,
  longitude: city.longitude,
});

describe('discovery: nearby city-level search from the current position', () => {
  let db: TestDatabase;
  let app: NestExpressApplication;
  let pool: pg.Pool;
  let issuer: ControlledIssuer;
  let geocoder: ControlledGeocoder;
  let hosts: TestUser[];
  let player: TestUser;
  const venue: Record<string, string> = {};
  const http = () => request(app.getHttpServer());

  /**
   * The shared upstream bucket (5 provider calls a second for everyone) is
   * reset so consecutive test searches exercise only the per-user limits.
   */
  const search = (body: Record<string, unknown>, user = player) => ({
    expect: async (status: number) => {
      await pool.query(
        `DELETE FROM auth_throttle_buckets WHERE bucket = 'geo:global'`,
      );
      return http()
        .post('/v1/discovery/search')
        .set(user.auth)
        .send(body)
        .expect(status);
    },
  });

  /** Creates (and by default publishes) a game for one host at a venue. */
  async function game(
    host: TestUser,
    venueKey: keyof typeof VENUES,
    patch: Record<string, unknown> = {},
    publish = true,
  ): Promise<string> {
    const created = await http()
      .post('/v1/sessions')
      .set(host.auth)
      .set('Idempotency-Key', uuidV7())
      .send({
        venueId: venue[`${host.id}:${venueKey}`],
        title: `Game in ${venueKey}`,
        playLanguage: 'it',
        startsAt: new Date(Date.now() + 48 * HOUR).toISOString(),
        endsAt: new Date(Date.now() + 52 * HOUR).toISOString(),
        capacity: 4,
        formatSelection: COMMANDER,
        ...patch,
      })
      .expect(201);
    if (publish)
      await http()
        .post(`/v1/sessions/${created.body.id}/publish`)
        .set(host.auth)
        .send({ expectedVersion: created.body.version })
        .expect(200);
    return created.body.id as string;
  }

  beforeAll(async () => {
    db = await createTestDatabase();
    const config = testConfig(db.url, {
      GOOGLE_WEB_CLIENT_ID: TEST_GOOGLE_CLIENT_ID,
    });
    await migrate(db.url, config);
    pool = new pg.Pool({ connectionString: db.url, max: 2 });
    issuer = await ControlledIssuer.create();
    geocoder = new ControlledGeocoder();
    app = await startTestApp(config, {
      auth: { providers: [issuer.provider] },
      places: { providers: [geocoder.provider] },
    });
    hosts = [
      await signIn(app, issuer, { displayName: 'Host One' }),
      await signIn(app, issuer, { displayName: 'Host Two' }),
    ];
    player = await signIn(app, issuer, { displayName: 'Player' });
    for (const host of hosts) {
      for (const [key, point] of Object.entries(VENUES)) {
        await pool.query(`DELETE FROM auth_throttle_buckets`);
        const res = await http()
          .post('/v1/venues')
          .set(host.auth)
          .send({
            name: `Venue ${key}`,
            category: key === 'monza' ? 'private_home' : 'public_space',
            ...point,
          })
          .expect(201);
        venue[`${host.id}:${key}`] = res.body.id as string;
      }
    }
  });

  beforeEach(async () => {
    geocoder.unavailable = false;
    await pool.query('DELETE FROM auth_throttle_buckets');
    await pool.query('DELETE FROM sessions');
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await db?.drop();
  });

  it('lists published open games in the city and nearby cities, city-only and nearest city first', async () => {
    const [one, two] = hosts as [TestUser, TestUser];
    const monza = await game(one, 'monza');
    const milan = await game(two, 'milan');
    await game(one, 'tokyo');
    await game(two, 'milan', { title: 'Still a draft' }, false);
    const cancelled = await game(one, 'milan', { title: 'Cancelled game' });
    await http()
      .post(`/v1/sessions/${cancelled}/cancel`)
      .set(one.auth)
      .send({})
      .expect(200);
    const started = await game(two, 'milan', { title: 'Already started' });
    await pool.query(
      `UPDATE sessions SET starts_at = now() - interval '1 hour', ends_at = now() + interval '2 hours' WHERE id = $1`,
      [started],
    );
    // Full: the playing host takes the only seat (approvals arrive in step 5).
    const full = await game(one, 'milan', { title: 'Full table' });
    await pool.query(`UPDATE sessions SET capacity = 1 WHERE id = $1`, [full]);

    const res = await search({ ...at(CITIES.milan), radiusKm: 25 }).expect(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.body.origin).toMatchObject({ name: 'Milan', countryCode: 'IT' });
    expect(res.body.radiusKm).toBe(25);
    expect(res.body.sessions.map((s: { id: string }) => s.id)).toEqual([
      milan,
      monza,
    ]);
    expect(res.body.sessions.map((s: { id: string }) => s.id)).not.toContain(
      full,
    );
    expect(res.body.nextOffset).toBeNull();

    const [card] = res.body.sessions;
    expect(card).toMatchObject({
      title: 'Game in milan',
      lifecycle: 'published',
      city: { name: 'Milan', countryCode: 'IT' },
      capacity: 4,
      confirmedPlayers: 1,
      availableSeats: 3,
      playLanguage: 'it',
      host: { displayName: 'Host Two' },
      viewerRole: 'visitor',
      format: { formatCode: 'commander', targetBracket: 2 },
    });
    // No venue, address, coordinates or distance for any venue type.
    const raw = JSON.stringify(res.body);
    for (const leak of [
      'Venue ',
      'Via Roma',
      'latitude',
      'longitude',
      'distance',
      'address',
    ])
      expect(raw).not.toContain(leak);
    // Venue coordinates as numbers anywhere in the payload (a substring check
    // would also match timestamps such as "…:59.187Z").
    const numbers: number[] = [];
    JSON.stringify(res.body, (_key, value: unknown) => {
      if (typeof value === 'number') numbers.push(value);
      return value;
    });
    for (const coordinate of [45.47, 9.18])
      expect(numbers.some((n) => Math.abs(n - coordinate) < 0.01)).toBe(false);
  });

  it('marks the caller own games as host', async () => {
    const [one] = hosts as [TestUser];
    await game(one, 'milan');
    const res = await search(at(CITIES.milan), one).expect(200);
    expect(res.body.sessions[0].viewerRole).toBe('host');
  });

  it('always includes the caller city, and nearby cities only within the radius', async () => {
    const [one, two] = hosts as [TestUser, TestUser];
    const milan = await game(one, 'milan');
    const monza = await game(two, 'monza');
    // Edge of a large city: about 12 km from the Milan centroid.
    const edge = { latitude: 45.5, longitude: 9.04 };
    const near = await search({ ...edge, radiusKm: 1 }).expect(200);
    expect(near.body.origin.name).toBe('Milan');
    expect(near.body.sessions.map((s: { id: string }) => s.id)).toEqual([
      milan,
    ]);
    const wide = await search({ ...edge, radiusKm: 15 }).expect(200);
    expect(wide.body.sessions.map((s: { id: string }) => s.id)).toEqual([
      milan,
      monza,
    ]);
  });

  it('works across hemispheres, at high latitude and across the antimeridian', async () => {
    const [one, two] = hosts as [TestUser, TestUser];
    const parramatta = await game(one, 'parramatta');
    const barentsburg = await game(two, 'barentsburg');
    const dateline = await game(one, 'datelineWest');
    const ids = async (
      city: { latitude: number; longitude: number },
      radiusKm: number,
    ) =>
      (await search({ ...at(city), radiusKm }).expect(200)).body.sessions.map(
        (s: { id: string }) => s.id,
      );
    expect(await ids(CITIES.sydney, 30)).toEqual([parramatta]);
    expect(await ids(CITIES.sydney, 10)).toEqual([]);
    expect(await ids(CITIES.longyearbyen, 50)).toEqual([barentsburg]);
    expect(await ids(CITIES.datelineEast, 25)).toEqual([dateline]);
    expect(await ids(CITIES.milan, 100)).toEqual([]);
  });

  it('filters by facets (OR within, AND across), seats and date window', async () => {
    const [one, two] = hosts as [TestUser, TestUser];
    const casual = await game(one, 'milan');
    const competitive = await game(two, 'milan', {
      formatSelection: { ...COMMANDER, playIntent: 'competitive' },
      startsAt: new Date(Date.now() + 10 * 24 * HOUR).toISOString(),
      endsAt: new Date(Date.now() + 10 * 24 * HOUR + 4 * HOUR).toISOString(),
    });
    const ids = async (body: Record<string, unknown>) =>
      (
        await search({ ...at(CITIES.milan), ...body }).expect(200)
      ).body.sessions.map((s: { id: string }) => s.id);
    expect(await ids({ formatCodes: ['commander'] })).toEqual([
      casual,
      competitive,
    ]);
    expect(await ids({ formatCodes: ['modern'] })).toEqual([]);
    expect(
      await ids({
        formatCodes: ['modern', 'commander'],
        playIntents: ['competitive'],
      }),
    ).toEqual([competitive]);
    expect(await ids({ mediums: ['device-play'] })).toEqual([]);
    expect(await ids({ playLanguages: ['IT'] })).toEqual([casual, competitive]);
    expect(await ids({ playLanguages: ['en'] })).toEqual([]);
    expect(await ids({ families: ['no-such-family'] })).toEqual([]);
    expect(await ids({ modifierCodes: ['no-such-modifier'] })).toEqual([]);
    expect(await ids({ minAvailableSeats: 4 })).toEqual([]);
    expect(
      await ids({
        startsBefore: new Date(Date.now() + 5 * 24 * HOUR).toISOString(),
      }),
    ).toEqual([casual]);
    expect(
      await ids({
        startsAfter: new Date(Date.now() + 5 * 24 * HOUR).toISOString(),
        startsBefore: new Date(Date.now() + 20 * 24 * HOUR).toISOString(),
      }),
    ).toEqual([competitive]);
  });

  it('pages with a stable order', async () => {
    const [one, two] = hosts as [TestUser, TestUser];
    const first = await game(one, 'milan');
    const second = await game(two, 'milan', {
      startsAt: new Date(Date.now() + 72 * HOUR).toISOString(),
      endsAt: new Date(Date.now() + 76 * HOUR).toISOString(),
    });
    const page1 = await search({ ...at(CITIES.milan), limit: 1 }).expect(200);
    expect(page1.body.sessions.map((s: { id: string }) => s.id)).toEqual([
      first,
    ]);
    expect(page1.body.nextOffset).toBe(1);
    const page2 = await search({
      ...at(CITIES.milan),
      limit: 1,
      offset: 1,
    }).expect(200);
    expect(page2.body.sessions.map((s: { id: string }) => s.id)).toEqual([
      second,
    ]);
    expect(page2.body.nextOffset).toBeNull();
  });

  it('explains positions without a city and an unavailable provider', async () => {
    const sea = await search({ latitude: 40, longitude: -40 }).expect(422);
    expect(sea.body.code).toBe('CITY_UNRESOLVED');
    geocoder.unavailable = true;
    const down = await search(at(CITIES.milan)).expect(503);
    expect(down.body.code).toBe('GEOCODING_UNAVAILABLE');
  });

  it('validates the position, radius, page and date window', async () => {
    for (const body of [
      { latitude: 91, longitude: 0 },
      { latitude: 0, longitude: 181 },
      { ...at(CITIES.milan), radiusKm: 0 },
      { ...at(CITIES.milan), radiusKm: 101 },
      { ...at(CITIES.milan), limit: 51 },
      { ...at(CITIES.milan), offset: 1001 },
      { ...at(CITIES.milan), formatCodes: ['Not A Code'] },
      { longitude: 9 },
    ])
      expect((await search(body).expect(400)).body.code).toBe(
        'VALIDATION_FAILED',
      );
    const window = await search({
      ...at(CITIES.milan),
      startsBefore: new Date(Date.now() + 91 * 24 * HOUR).toISOString(),
    }).expect(400);
    expect(window.body.fieldErrors?.[0]?.constraints).toContain(
      'window-too-long',
    );
    const reversed = await search({
      ...at(CITIES.milan),
      startsAfter: new Date(Date.now() + 5 * 24 * HOUR).toISOString(),
      startsBefore: new Date(Date.now() + 2 * 24 * HOUR).toISOString(),
    }).expect(400);
    expect(reversed.body.fieldErrors?.[0]?.constraints).toContain(
      'after-start',
    );
  });

  it('requires sign-in and limits each user to 20 searches a minute', async () => {
    await http()
      .post('/v1/discovery/search')
      .send(at(CITIES.milan))
      .expect(401);
    for (let i = 0; i < 20; i += 1) await search(at(CITIES.milan)).expect(200);
    const limited = await search(at(CITIES.milan)).expect(429);
    expect(limited.body.code).toBe('RATE_LIMITED');
  });
});
