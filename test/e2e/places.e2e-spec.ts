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
import { MAX_VENUES_PER_USER } from '../../src/places/places.service.js';
import {
  ControlledIssuer,
  TEST_GOOGLE_CLIENT_ID,
} from '../support/controlled-issuer.js';
import {
  ADDRESSES,
  ControlledGeocoder,
} from '../support/controlled-geocoder.js';
import { signIn, type TestUser } from '../support/signed-in.js';
import { migrate, startTestApp } from '../support/test-app.js';
import {
  createTestDatabase,
  testConfig,
  type TestDatabase,
} from '../support/test-database.js';

const MILAN_VENUE = {
  name: 'Corner Game Store',
  category: 'public_space',
  address: 'Via Roma 1, 20121 Milan, Italy',
  latitude: 45.4701,
  longitude: 9.1872,
};

describe('places: address lookup, cities and venues (real PostGIS)', () => {
  let db: TestDatabase;
  let app: NestExpressApplication;
  let pool: pg.Pool;
  let issuer: ControlledIssuer;
  let geocoder: ControlledGeocoder;
  let host: TestUser;
  let other: TestUser;
  const http = () => request(app.getHttpServer());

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
    host = await signIn(app, issuer, { displayName: 'Host' });
    other = await signIn(app, issuer, { displayName: 'Other' });
  });

  // All traffic shares one IP and the global geocoding bucket.
  beforeEach(async () => {
    await pool.query('DELETE FROM auth_throttle_buckets');
    await pool.query('DELETE FROM venues');
    geocoder.unavailable = false;
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await db?.drop();
  });

  const createVenue = (user: TestUser, body: object = MILAN_VENUE) =>
    http().post('/v1/venues').set(user.auth).send(body);

  it('looks up addresses worldwide from the request body', async () => {
    const res = await http()
      .post('/v1/locations/search')
      .set(host.auth)
      .send({ query: 'via roma', language: 'it' })
      .expect(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.results).toEqual([ADDRESSES[0], ADDRESSES[1]]);
    await http()
      .post('/v1/locations/search')
      .set(host.auth)
      .send({ query: 'ab' })
      .expect(400);
  });

  it('answers 503 GEOCODING_UNAVAILABLE without a fallback', async () => {
    geocoder.unavailable = true;
    const res = await http()
      .post('/v1/locations/search')
      .set(host.auth)
      .send({ query: 'Via Roma' })
      .expect(503);
    expect(res.body.code).toBe('GEOCODING_UNAVAILABLE');
    const venue = await createVenue(host).expect(503);
    expect(venue.body.code).toBe('GEOCODING_UNAVAILABLE');
  });

  it('throttles address lookup per user', async () => {
    for (let i = 0; i < 10; i += 1) {
      await http()
        .post('/v1/locations/search')
        .set(host.auth)
        .send({ query: 'Via Roma' })
        .expect(200);
      // Stay under the global 5/second bucket: this test is about the user cap.
      await pool.query(
        `DELETE FROM auth_throttle_buckets WHERE bucket = 'geo:global'`,
      );
    }
    const res = await http()
      .post('/v1/locations/search')
      .set(host.auth)
      .send({ query: 'Via Roma' })
      .expect(429);
    expect(res.body.code).toBe('RATE_LIMITED');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('caps upstream lookups at five per second across all users', async () => {
    for (let i = 0; i < 5; i += 1) {
      await http()
        .post('/v1/locations/search')
        .set(i % 2 ? host.auth : other.auth)
        .send({ query: 'Tokyo' })
        .expect(200);
    }
    const calls = geocoder.calls;
    await http()
      .post('/v1/locations/search')
      .set(other.auth)
      .send({ query: 'Tokyo' })
      .expect(429);
    expect(geocoder.calls).toBe(calls);
  });

  it('creates a venue with the canonical city, its centroid and timezone', async () => {
    const res = await createVenue(host).expect(201);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toMatchObject({
      name: 'Corner Game Store',
      category: 'public_space',
      city: { name: 'Milan', countryCode: 'IT' },
      timezone: 'Europe/Rome',
      accessibilityNotes: null,
      address: MILAN_VENUE.address,
      latitude: MILAN_VENUE.latitude,
      longitude: MILAN_VENUE.longitude,
      revision: 1,
    });
    // The city stores the shared provider centroid, never the venue point.
    const { rows } = await pool.query(
      `SELECT ST_Y(centroid::geometry) AS lat, ST_X(centroid::geometry) AS lon FROM cities WHERE id = $1`,
      [res.body.city.id],
    );
    expect(rows[0]).toEqual({ lat: 45.4642, lon: 9.19 });

    // A second venue in the same city reuses the city row.
    const again = await createVenue(host, {
      ...MILAN_VENUE,
      name: 'Home table',
      category: 'private_home',
      latitude: 45.48,
      longitude: 9.2,
      timezone: 'Europe/Rome',
      accessibilityNotes: 'Second floor, no lift',
    }).expect(201);
    expect(again.body.city.id).toBe(res.body.city.id);
    expect(again.body.accessibilityNotes).toBe('Second floor, no lift');
  });

  it('supports worldwide venues with their own timezone', async () => {
    const res = await createVenue(host, {
      name: 'Shibuya Cafe',
      category: 'public_space',
      address: ADDRESSES[2]?.address,
      latitude: 35.6595,
      longitude: 139.7005,
    }).expect(201);
    expect(res.body).toMatchObject({
      city: { name: 'Tokyo', countryCode: 'JP' },
      timezone: 'Asia/Tokyo',
    });
  });

  it('rejects a point without a known city and invalid fields', async () => {
    const sea = await createVenue(host, {
      ...MILAN_VENUE,
      latitude: 40.0,
      longitude: -30.0,
    }).expect(422);
    expect(sea.body.code).toBe('CITY_UNRESOLVED');

    const bad = await createVenue(host, {
      ...MILAN_VENUE,
      name: 'x',
      timezone: 'Mars/Olympus',
      accessibilityNotes: 'a\u0000b',
    }).expect(400);
    expect(bad.body.fieldErrors).toEqual(
      expect.arrayContaining([
        { field: 'name', constraints: ['length'] },
        { field: 'timezone', constraints: ['timezone'] },
        { field: 'accessibilityNotes', constraints: ['characters'] },
      ]),
    );
    await createVenue(host, { ...MILAN_VENUE, latitude: 91 }).expect(400);
    await createVenue(host, { ...MILAN_VENUE, category: 'shop' }).expect(400);
    await createVenue(host, { ...MILAN_VENUE, extra: 1 }).expect(400);
  });

  it('keeps venues and exact locations owner-only', async () => {
    const venue = (await createVenue(host).expect(201)).body;
    const theirs = await http()
      .get('/v1/venues/mine')
      .set(other.auth)
      .expect(200);
    expect(theirs.body.venues).toEqual([]);
    await http()
      .patch(`/v1/venues/${venue.id}`)
      .set(other.auth)
      .send({ expectedRevision: 1, name: 'Mine now' })
      .expect(404);
    await http().delete(`/v1/venues/${venue.id}`).set(other.auth).expect(404);
    const mine = await http().get('/v1/venues/mine').set(host.auth).expect(200);
    expect(mine.body.venues).toHaveLength(1);
    await http().get('/v1/venues/mine').expect(401);
  });

  it('edits with revision checks and re-resolves the city when moved', async () => {
    const venue = (await createVenue(host).expect(201)).body;
    const renamed = await http()
      .patch(`/v1/venues/${venue.id}`)
      .set(host.auth)
      .send({
        expectedRevision: 1,
        name: 'Corner Store',
        accessibilityNotes: 'Step-free',
      })
      .expect(200);
    expect(renamed.body).toMatchObject({
      name: 'Corner Store',
      revision: 2,
      accessibilityNotes: 'Step-free',
      city: { name: 'Milan' },
    });
    const stale = await http()
      .patch(`/v1/venues/${venue.id}`)
      .set(host.auth)
      .send({ expectedRevision: 1, name: 'Old view' })
      .expect(409);
    expect(stale.body.code).toBe('CONFLICT');

    await http()
      .patch(`/v1/venues/${venue.id}`)
      .set(host.auth)
      .send({ expectedRevision: 2, latitude: 45.58 })
      .expect(400);
    const moved = await http()
      .patch(`/v1/venues/${venue.id}`)
      .set(host.auth)
      .send({
        expectedRevision: 2,
        latitude: 45.5831,
        longitude: 9.2729,
        address: 'Via Roma 1, 20900 Monza, Italy',
        accessibilityNotes: '',
      })
      .expect(200);
    expect(moved.body).toMatchObject({
      city: { name: 'Monza' },
      address: 'Via Roma 1, 20900 Monza, Italy',
      latitude: 45.5831,
      accessibilityNotes: null,
      revision: 3,
    });
    await http()
      .patch(`/v1/venues/${venue.id}`)
      .set(host.auth)
      .send({
        expectedRevision: 3,
        accessibilityNotes: null,
        category: 'private_home',
      })
      .expect(200);
  });

  it(`limits saved venues to ${MAX_VENUES_PER_USER} per user`, async () => {
    const first = (await createVenue(host).expect(201)).body;
    await pool.query(
      `INSERT INTO venues (owner_id, name, category, city_id, timezone)
       SELECT $1, 'Venue ' || g, 'public_space', $2, 'Europe/Rome'
         FROM generate_series(2, $3) g`,
      [host.id, first.city.id, MAX_VENUES_PER_USER],
    );
    const res = await createVenue(host).expect(409);
    expect(res.body.code).toBe('VENUE_LIMIT_REACHED');
  });

  it('deletes an owned venue and its location', async () => {
    const venue = (await createVenue(host).expect(201)).body;
    await http().delete(`/v1/venues/${venue.id}`).set(host.auth).expect(204);
    const { rows } = await pool.query(
      `SELECT count(*)::int AS n FROM venue_locations WHERE venue_id = $1`,
      [venue.id],
    );
    expect(rows[0].n).toBe(0);
    await http().delete(`/v1/venues/${venue.id}`).set(host.auth).expect(404);
  });

  it('requires completed onboarding', async () => {
    const fresh = await signIn(app, issuer, { displayName: null });
    const res = await http()
      .post('/v1/locations/search')
      .set(fresh.auth)
      .send({ query: 'Via Roma' })
      .expect(403);
    expect(res.body.code).toBe('ONBOARDING_REQUIRED');
  });
});
