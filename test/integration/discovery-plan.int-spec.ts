import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type { TransactionRunner } from '../../src/commands/command-store.js';
import { pgTransactionRunner } from '../../src/commands/pg-transaction.js';
import {
  searchSessions,
  searchSql,
  type DiscoveryQuery,
} from '../../src/discovery/discovery-store.js';
import { migrate } from '../support/test-app.js';
import {
  createTestDatabase,
  testConfig,
  type TestDatabase,
} from '../support/test-database.js';

const CITIES = 5000;
const SESSIONS = 2000;
const NOW = new Date('2026-12-03T12:00:00Z');
const DAY = 86_400_000;

/**
 * Representative data for the geographic plan (roadmap step 4): thousands of
 * canonical cities spread worldwide, a dense metropolitan cluster around the
 * origin, and published sessions referencing them.
 */
describe('discovery query plan and units (real PostgreSQL/PostGIS)', () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  let tx: TransactionRunner;
  let origin: string;

  const query = (patch: Partial<DiscoveryQuery> = {}): DiscoveryQuery => ({
    originCityId: origin,
    radiusMeters: 25_000,
    viewerId: randomUUID(),
    startsAfter: NOW,
    startsBefore: new Date(NOW.getTime() + 30 * DAY),
    minAvailableSeats: 1,
    formatCodes: [],
    families: [],
    modifierCodes: [],
    mediums: [],
    playIntents: [],
    playLanguages: [],
    limit: 21,
    offset: 0,
    ...patch,
  });

  beforeAll(async () => {
    db = await createTestDatabase();
    await migrate(db.url, testConfig(db.url));
    pool = new pg.Pool({ connectionString: db.url, max: 2 });
    tx = pgTransactionRunner(pool);
    const host = randomUUID();
    await pool.query(
      `INSERT INTO users (id, display_name, created_at, updated_at, last_authenticated_at)
       VALUES ($1, 'Host', $2, $2, $2)`,
      [host, NOW],
    );
    // Worldwide cities on a pseudo-random grid; the first 200 form a cluster
    // within about 40 km of the origin (Milan).
    await pool.query(
      `INSERT INTO cities (provider, provider_place_id, name, country_code, timezone, centroid)
       SELECT 'controlled', 'city-' || i, 'City ' || i, 'IT', 'Europe/Rome',
              CASE WHEN i <= 200
                THEN ST_SetSRID(ST_MakePoint(9.19 + ((i * 37) % 100 - 50) / 200.0,
                                             45.4642 + ((i * 53) % 100 - 50) / 280.0), 4326)::geography
                ELSE ST_SetSRID(ST_MakePoint(((i * 7919) % 36000) / 100.0 - 180,
                                             ((i * 104729) % 16000) / 100.0 - 80), 4326)::geography
              END
         FROM generate_series(1, $1) AS i`,
      [CITIES],
    );
    origin = (
      await pool.query<{ id: string }>(
        `INSERT INTO cities (provider, provider_place_id, name, country_code, timezone, centroid)
         VALUES ('controlled', 'origin', 'Milan', 'IT', 'Europe/Rome',
                 ST_SetSRID(ST_MakePoint(9.19, 45.4642), 4326)::geography)
         RETURNING id`,
      )
    ).rows[0]!.id;
    await pool.query(
      `INSERT INTO sessions (host_id, city_id, title, play_language, starts_at, ends_at, timezone,
                             capacity, lifecycle, creation_key, creation_digest, created_at,
                             updated_at, published_at)
       SELECT $1, (SELECT id FROM cities WHERE provider_place_id = 'city-' || (1 + (i * 13) % $3)),
              'Game ' || i, 'it',
              $2::timestamptz + (i % 60) * interval '1 day' + interval '2 hours',
              $2::timestamptz + (i % 60) * interval '1 day' + interval '6 hours',
              'Europe/Rome', 4, 'published', gen_random_uuid(), 'digest', $2, $2, $2
         FROM generate_series(1, $4) AS i`,
      [host, NOW, CITIES, SESSIONS],
    );
    await pool.query(
      `INSERT INTO session_formats (session_id, format_code, format_revision, profile_code,
                                    schema_version, medium, play_intent, families, selection)
       SELECT id, 'commander', 'r1', 'commander-multiplayer', 1, 'paper', 'casual',
              '{commander}', '{"settings":{}}'::jsonb
         FROM sessions`,
    );
    await pool.query('ANALYZE');
  });

  afterAll(async () => {
    await pool?.end();
    await db?.drop();
  });

  it('finds nearby cities through the centroid GiST index', async () => {
    const { text, params } = searchSql(query());
    const plan = await tx(async (sql) => {
      // Small fixtures can make a sequential scan cheaper; force the planner to
      // show that the geographic predicate is index-capable.
      await sql.query('SET LOCAL enable_seqscan = off');
      const { rows } = await sql.query<{ 'QUERY PLAN': string }>(
        `EXPLAIN ${text}`,
        params,
      );
      return rows.map((r) => r['QUERY PLAN']).join('\n');
    });
    expect(plan).toMatch(/cities_centroid_gist/);
  });

  it('answers a metropolitan search quickly and uses meters for the radius', async () => {
    const started = performance.now();
    const rows = await tx((sql) => searchSessions(sql, query()));
    const elapsed = performance.now() - started;
    expect(rows.length).toBeGreaterThan(0);
    expect(elapsed).toBeLessThan(500);
    // Every returned city lies within 25 km (meters, not degrees) of the origin.
    const ids = [...new Set(rows.map((r) => r.city_id))];
    const { rows: far } = await pool.query(
      `SELECT c.id FROM cities c, cities o
        WHERE o.id = $1 AND c.id = ANY($2)
          AND ST_Distance(c.centroid, o.centroid) > 25000`,
      [origin, ids],
    );
    expect(far).toEqual([]);
    // Longitude first: a swapped point would land in the Indian Ocean.
    const { rows: point } = await pool.query<{ lon: number; lat: number }>(
      `SELECT ST_X(centroid::geometry) AS lon, ST_Y(centroid::geometry) AS lat
         FROM cities WHERE id = $1`,
      [origin],
    );
    expect(point[0]).toEqual({ lon: 9.19, lat: 45.4642 });
  });

  it('pages stably by city distance, start time and ID', async () => {
    const first = await tx((sql) => searchSessions(sql, query({ limit: 10 })));
    const second = await tx((sql) =>
      searchSessions(sql, query({ limit: 10, offset: 10 })),
    );
    const both = await tx((sql) => searchSessions(sql, query({ limit: 20 })));
    expect([...first, ...second].map((r) => r.id)).toEqual(
      both.map((r) => r.id),
    );
  });
});
