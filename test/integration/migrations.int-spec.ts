import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { DataSource } from 'typeorm';
import { migrations } from '../../src/database/migrations/index.js';
import {
  buildDataSourceOptions,
  MIGRATIONS_TABLE,
} from '../../src/database/typeorm-options.js';
import {
  createTestDatabase,
  testConfig,
  type TestDatabase,
} from '../support/test-database.js';

const hasPostgis = async (ds: DataSource): Promise<boolean> =>
  (
    (await ds.query(
      "SELECT 1 FROM pg_extension WHERE extname = 'postgis'",
    )) as unknown[]
  ).length === 1;

describe('database migrations (real PostgreSQL/PostGIS)', () => {
  let db: TestDatabase;
  let dataSource: DataSource;

  beforeAll(async () => {
    db = await createTestDatabase();
    dataSource = new DataSource(
      buildDataSourceOptions(testConfig(db.url).database),
    );
    await dataSource.initialize();
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) await dataSource.destroy();
    await db?.drop();
  });

  it('starts from an empty database without PostGIS', async () => {
    expect(await hasPostgis(dataSource)).toBe(false);
    expect(await dataSource.showMigrations()).toBe(true);
  });

  it('installs every migration from empty in one transaction', async () => {
    const applied = await dataSource.runMigrations({ transaction: 'all' });
    expect(applied.map((m) => m.name)).toEqual(migrations.map((m) => m.name));
    expect(await dataSource.showMigrations()).toBe(false);

    const recorded = (await dataSource.query(
      `SELECT name FROM ${MIGRATIONS_TABLE} ORDER BY id`,
    )) as { name: string }[];
    expect(recorded.map((r) => r.name)).toEqual(migrations.map((m) => m.name));
  });

  it('provides working geography functions in meters', async () => {
    // Milan Duomo to Milano Centrale is about 2.3 km.
    const [row] = (await dataSource.query(
      `SELECT
         ST_DWithin(a, b, $1) AS within,
         round(ST_Distance(a, b)) AS meters
       FROM (SELECT
         ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography AS a,
         ST_SetSRID(ST_MakePoint($4, $5), 4326)::geography AS b) p`,
      [3000, 9.1919, 45.4641, 9.2048, 45.4843],
    )) as { within: boolean; meters: string }[];
    expect(row?.within).toBe(true);
    expect(Number(row?.meters)).toBeGreaterThan(2000);
    expect(Number(row?.meters)).toBeLessThan(2700);
  });

  it('is a no-op when run again', async () => {
    expect(await dataSource.runMigrations({ transaction: 'all' })).toEqual([]);
  });

  it('reverts every migration down to empty and re-applies them', async () => {
    for (let i = 0; i < migrations.length; i += 1) {
      await dataSource.undoLastMigration({ transaction: 'all' });
    }
    expect(await hasPostgis(dataSource)).toBe(false);
    const tables = (await dataSource.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name <> $1",
      [MIGRATIONS_TABLE],
    )) as unknown[];
    expect(tables).toEqual([]);
    expect(await dataSource.showMigrations()).toBe(true);

    await dataSource.runMigrations({ transaction: 'all' });
    expect(await hasPostgis(dataSource)).toBe(true);
    expect(await dataSource.showMigrations()).toBe(false);
  });
});
