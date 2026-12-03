import { describe, expect, it, jest } from '@jest/globals';
import type { DataSource } from 'typeorm';
import type { DatabaseConnection } from '../database/database-connection.js';
import { HealthService } from './health.service.js';

function serviceWith(options: {
  connect?: () => Promise<DataSource>;
  postgisRows?: unknown;
  pending?: boolean;
}) {
  const dataSource = {
    query: jest.fn(async () => options.postgisRows ?? [{ ok: 1 }]),
    showMigrations: jest.fn(async () => options.pending ?? false),
  } as unknown as DataSource;
  const connection = {
    ensureInitialized: options.connect ?? (async () => dataSource),
  } as unknown as DatabaseConnection;
  return new HealthService(connection);
}

describe('HealthService.readiness', () => {
  it('is ready when the database is up with PostGIS and no pending migrations', async () => {
    await expect(serviceWith({}).readiness()).resolves.toEqual({
      status: 'ok',
      checks: { database: 'up', schema: 'current' },
    });
  });

  it('reports pending migrations as not ready', async () => {
    await expect(serviceWith({ pending: true }).readiness()).resolves.toEqual({
      status: 'unavailable',
      checks: { database: 'up', schema: 'pending' },
    });
  });

  it('treats a database without PostGIS as down', async () => {
    await expect(serviceWith({ postgisRows: [] }).readiness()).resolves.toEqual(
      {
        status: 'unavailable',
        checks: { database: 'down', schema: 'unknown' },
      },
    );
  });

  it('reports an unreachable database without leaking error details', async () => {
    const result = await serviceWith({
      connect: async () => {
        throw new Error('getaddrinfo ENOTFOUND secret-host');
      },
    }).readiness();
    expect(result).toEqual({
      status: 'unavailable',
      checks: { database: 'down', schema: 'unknown' },
    });
  });
});
