import { describe, expect, it } from '@jest/globals';
import { stepDatabaseConfig } from './step-database-config.js';

const URL_OK = 'postgres://u:secret@db.example:5432/app';

describe('stepDatabaseConfig', () => {
  it('reads the database variables used by Workflow steps', () => {
    expect(
      stepDatabaseConfig({
        DATABASE_URL: URL_OK,
        DATABASE_SSL: 'TRUE',
        DATABASE_CONNECT_TIMEOUT_MS: '5000',
      }),
    ).toEqual({ url: URL_OK, ssl: true, poolMax: 1, connectTimeoutMs: 5000 });
    expect(stepDatabaseConfig({ DATABASE_URL: URL_OK })).toMatchObject({
      ssl: false,
      connectTimeoutMs: 3000,
    });
  });

  it.each([
    [{}, 'DATABASE_URL is invalid'],
    [{ DATABASE_URL: 'mysql://u:p@h/db' }, 'DATABASE_URL is invalid'],
    [{ DATABASE_URL: URL_OK, DATABASE_SSL: 'yes' }, 'DATABASE_SSL is invalid'],
    [
      { DATABASE_URL: URL_OK, APP_ENV: 'staging' },
      'DATABASE_SSL must be true in staging and production',
    ],
  ])('rejects %j without echoing values', (env, message) => {
    expect(() => stepDatabaseConfig(env)).toThrow(message);
    try {
      stepDatabaseConfig(env);
    } catch (error) {
      expect((error as Error).message).not.toContain('secret');
    }
  });
});
