import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Logger } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { DatabaseConnection } from './database-connection.js';

function fakeDataSource(initialize: () => Promise<void>) {
  const ds = {
    isInitialized: false,
    initialize: jest.fn(async () => {
      await initialize();
      ds.isInitialized = true;
      return ds;
    }),
    destroy: jest.fn(async () => {
      ds.isInitialized = false;
    }),
  };
  return ds;
}

describe('DatabaseConnection', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  it('initializes once for concurrent callers', async () => {
    const ds = fakeDataSource(async () => undefined);
    const connection = new DatabaseConnection(ds as unknown as DataSource);
    await Promise.all([
      connection.ensureInitialized(),
      connection.ensureInitialized(),
    ]);
    await connection.ensureInitialized();
    expect(ds.initialize).toHaveBeenCalledTimes(1);
  });

  it('allows an explicit retry after a failed connection', async () => {
    let fail = true;
    const ds = fakeDataSource(async () => {
      if (fail) throw new Error('ECONNREFUSED');
    });
    const connection = new DatabaseConnection(ds as unknown as DataSource);
    await expect(connection.ensureInitialized()).rejects.toThrow(
      'ECONNREFUSED',
    );
    fail = false;
    await expect(connection.ensureInitialized()).resolves.toBe(ds);
    expect(ds.initialize).toHaveBeenCalledTimes(2);
  });

  it('closes the pool on shutdown only when connected', async () => {
    const ds = fakeDataSource(async () => undefined);
    const connection = new DatabaseConnection(ds as unknown as DataSource);
    await connection.onApplicationShutdown();
    expect(ds.destroy).not.toHaveBeenCalled();
    await connection.ensureInitialized();
    await connection.onApplicationShutdown();
    expect(ds.destroy).toHaveBeenCalledTimes(1);
  });
});
