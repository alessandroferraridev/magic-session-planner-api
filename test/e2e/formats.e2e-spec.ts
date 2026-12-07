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
import { signIn, type TestUser } from '../support/signed-in.js';
import { migrate, startTestApp } from '../support/test-app.js';
import {
  createTestDatabase,
  testConfig,
  type TestDatabase,
} from '../support/test-database.js';

describe('format catalogue and suggestions over HTTP', () => {
  let db: TestDatabase;
  let app: NestExpressApplication;
  let pool: pg.Pool;
  let issuer: ControlledIssuer;
  let user: TestUser;
  const http = () => request(app.getHttpServer());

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
    });
    user = await signIn(app, issuer);
  });

  beforeEach(async () => {
    await pool.query('DELETE FROM auth_throttle_buckets');
    await pool.query('DELETE FROM format_suggestions');
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await db?.drop();
  });

  it('serves the whole catalogue with a revision ETag', async () => {
    const res = await http().get('/v1/formats').set(user.auth).expect(200);
    expect(res.body.revision).toBe(FORMAT_CATALOGUE.revision);
    expect(res.body.formats).toHaveLength(FORMAT_CATALOGUE.definitions.length);
    expect(res.body.officialHub).toHaveLength(25);
    expect(res.headers['cache-control']).toBe('private, max-age=3600');
    const etag = res.headers.etag as string;
    expect(etag).toBe(`"formats-${FORMAT_CATALOGUE.revision}-1"`);
    await http()
      .get('/v1/formats')
      .set(user.auth)
      .set('If-None-Match', etag)
      .expect(304);
    await http().get('/v1/formats').expect(401);
  });

  it('searches names and aliases with explicit disambiguation', async () => {
    const edh = await http()
      .get('/v1/formats?q=EDH')
      .set(user.auth)
      .expect(200);
    expect(edh.body.resolution).toEqual({ kind: 'exact', code: 'commander' });
    expect(edh.body.formats.map((f: { code: string }) => f.code)).toContain(
      'commander',
    );

    const highlander = await http()
      .get('/v1/formats?q=Highlander')
      .set(user.auth)
      .expect(200);
    expect(highlander.body.resolution).toMatchObject({
      kind: 'choice',
      codes: [
        'canadian-highlander',
        'australian-highlander',
        'european-highlander',
      ],
    });

    // Brawl was removed from the catalogue on 7 December 2026.
    const brawl = await http()
      .get('/v1/formats?q=Brawl')
      .set(user.auth)
      .expect(200);
    expect(brawl.body.resolution).toEqual({ kind: 'none' });
    expect(brawl.body.formats).toEqual([]);

    const cubes = await http()
      .get('/v1/formats?family=cube&medium=paper&lifecycle=active&limit=2')
      .set(user.auth)
      .expect(200);
    expect(cubes.body.formats.length).toBeLessThanOrEqual(2);
    for (const f of cubes.body.formats) expect(f.families).toContain('cube');

    await http().get('/v1/formats?q=x').set(user.auth).expect(400);
    await http().get('/v1/formats?family=chess').set(user.auth).expect(400);
    await http().get('/v1/formats?limit=500').set(user.auth).expect(400);
  });

  it('reads one immutable revision and hides unknown ones', async () => {
    const res = await http()
      .get(`/v1/formats/commander/revisions/${FORMAT_CATALOGUE.revision}`)
      .set(user.auth)
      .expect(200);
    expect(res.body.format).toMatchObject({ code: 'commander', kind: 'base' });
    expect(res.body.format.profiles[0].hostFields).toContain('commander');
    await http()
      .get('/v1/formats/commander/revisions/2020-01-01.1')
      .set(user.auth)
      .expect(404);
    await http()
      .get(`/v1/formats/calvinball/revisions/${FORMAT_CATALOGUE.revision}`)
      .set(user.auth)
      .expect(404);
  });

  it('accepts private suggestions with daily and open limits', async () => {
    const res = await http()
      .post('/v1/format-suggestions')
      .set(user.auth)
      .send({
        name: 'Kitchen Table Cube',
        authorityReference: 'Our playgroup rules doc',
        rationale: 'Popular in our area',
      })
      .expect(201);
    expect(res.body).toMatchObject({ state: 'pending' });
    const days =
      (Date.parse(res.body.expiresAt) - Date.parse(res.body.createdAt)) /
      86_400_000;
    expect(days).toBe(90);

    await http()
      .post('/v1/format-suggestions')
      .set(user.auth)
      .send({ name: 'Second', rationale: 'Another one' })
      .expect(201);
    const limited = await http()
      .post('/v1/format-suggestions')
      .set(user.auth)
      .send({ name: 'Third', rationale: 'One too many' })
      .expect(429);
    expect(limited.body.code).toBe('RATE_LIMITED');
  });

  it('caps open suggestions and filters their text', async () => {
    await pool.query(
      `INSERT INTO format_suggestions (submitter_id, name, rationale, created_at, updated_at, expires_at)
       SELECT $1, 'Open ' || g, 'Reason', now(), now(), now() + interval '30 days'
         FROM generate_series(1, 5) g`,
      [user.id],
    );
    const full = await http()
      .post('/v1/format-suggestions')
      .set(user.auth)
      .send({ name: 'Sixth', rationale: 'Too many open' })
      .expect(409);
    expect(full.body.code).toBe('SUGGESTION_LIMIT_REACHED');

    await pool.query('DELETE FROM format_suggestions');
    const bad = await http()
      .post('/v1/format-suggestions')
      .set(user.auth)
      .send({ name: 'Call me 333 123 4567', rationale: 'Contact' })
      .expect(422);
    expect(bad.body.code).toBe('CONTENT_NOT_ALLOWED');
    const short = await http()
      .post('/v1/format-suggestions')
      .set(user.auth)
      .send({ name: 'x', rationale: 'y' })
      .expect(400);
    expect(short.body.fieldErrors).toEqual(
      expect.arrayContaining([
        { field: 'name', constraints: ['length'] },
        { field: 'rationale', constraints: ['length'] },
      ]),
    );
  });
});
