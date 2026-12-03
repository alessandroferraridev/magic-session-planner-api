import type { DataSourceOptions } from 'typeorm';
import type { AppConfig } from '../config/app-config.js';
import { migrations } from './migrations/index.js';

export const MIGRATIONS_TABLE = 'schema_migrations';

/**
 * Single source of TypeORM options for the application, the migration runner
 * and tests. Migrations never run automatically on startup: they are a
 * controlled release step (see README).
 */
export function buildDataSourceOptions(
  database: AppConfig['database'],
): DataSourceOptions {
  return {
    type: 'postgres',
    url: database.url,
    ssl: database.ssl ? { rejectUnauthorized: true } : false,
    entities: [],
    migrations,
    migrationsTableName: MIGRATIONS_TABLE,
    migrationsRun: false,
    synchronize: false,
    logging: false,
    extra: {
      max: database.poolMax,
      connectionTimeoutMillis: database.connectTimeoutMs,
      idleTimeoutMillis: 10_000,
      application_name: 'magic-session-planner-api',
    },
  };
}
