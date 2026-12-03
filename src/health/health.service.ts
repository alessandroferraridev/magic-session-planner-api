import { Injectable } from '@nestjs/common';
import { DatabaseConnection } from '../database/database-connection.js';
import type { ReadinessDto } from './health.dto.js';

@Injectable()
export class HealthService {
  constructor(private readonly database: DatabaseConnection) {}

  /**
   * Ready means: database reachable, PostGIS installed, and no migration of
   * this build pending. Failure details stay in server logs, never in the
   * public response.
   */
  async readiness(): Promise<ReadinessDto> {
    try {
      const dataSource = await this.database.ensureInitialized();
      const rows: unknown = await dataSource.query(
        "SELECT 1 AS ok FROM pg_extension WHERE extname = 'postgis'",
      );
      if (!Array.isArray(rows) || rows.length !== 1) {
        return unavailable('down', 'unknown');
      }
      const pending = await dataSource.showMigrations();
      return pending ? unavailable('up', 'pending') : ready();
    } catch {
      return unavailable('down', 'unknown');
    }
  }
}

const ready = (): ReadinessDto => ({
  status: 'ok',
  checks: { database: 'up', schema: 'current' },
});

const unavailable = (
  database: 'up' | 'down',
  schema: 'pending' | 'unknown',
): ReadinessDto => ({ status: 'unavailable', checks: { database, schema } });
