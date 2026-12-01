import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { Test, type TestingModule } from '@nestjs/testing';
import { Global, Module } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { APP_CONFIG } from '../../src/config/app-config.js';
import { DatabaseModule } from '../../src/database/database.module.js';
import { buildDataSourceOptions } from '../../src/database/typeorm-options.js';
import { HealthService } from '../../src/health/health.service.js';
import {
  createTestDatabase,
  testConfig,
  type TestDatabase,
} from '../support/test-database.js';

describe('readiness with the real database module', () => {
  let db: TestDatabase;
  let moduleRef: TestingModule;
  let health: HealthService;

  beforeAll(async () => {
    db = await createTestDatabase();
    const config = testConfig(db.url);

    @Global()
    @Module({
      providers: [{ provide: APP_CONFIG, useValue: config }],
      exports: [APP_CONFIG],
    })
    class TestConfigModule {}

    moduleRef = await Test.createTestingModule({
      imports: [TestConfigModule, DatabaseModule],
      providers: [HealthService],
    }).compile();
    await moduleRef.init();
    health = moduleRef.get(HealthService);
  });

  afterAll(async () => {
    await moduleRef?.close();
    await db?.drop();
  });

  it('reports the database down while PostGIS is not installed', async () => {
    await expect(health.readiness()).resolves.toEqual({
      status: 'unavailable',
      checks: { database: 'down', schema: 'unknown' },
    });
  });

  it('reports pending schema when an applied migration record is missing', async () => {
    const admin = new DataSource(
      buildDataSourceOptions(testConfig(db.url).database),
    );
    await admin.initialize();
    // PostGIS present but migration table empty: schema is behind this build.
    await admin.query('CREATE EXTENSION postgis');
    await expect(health.readiness()).resolves.toEqual({
      status: 'unavailable',
      checks: { database: 'up', schema: 'pending' },
    });
    await admin.query('DROP EXTENSION postgis');
    await admin.runMigrations({ transaction: 'all' });
    await admin.destroy();
  });

  it('is ready once migrations are applied', async () => {
    await expect(health.readiness()).resolves.toEqual({
      status: 'ok',
      checks: { database: 'up', schema: 'current' },
    });
  });
});
