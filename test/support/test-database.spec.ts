import { describe, expect, it } from '@jest/globals';
import { assertSafeTestServer, testDatabaseName } from './test-database.js';

describe('test database guard', () => {
  it.each([
    'postgres://u:p@localhost:5432/postgres',
    'postgres://u:p@127.0.0.1:5432/postgres',
    'postgres://u:p@[::1]:5432/postgres',
  ])('accepts loopback server %s', (url) => {
    expect(() => assertSafeTestServer(url)).not.toThrow();
  });

  it.each([
    'postgres://u:p@ep-cool-name.eu-central-1.aws.neon.tech/neondb',
    'postgres://u:p@10.0.0.5:5432/postgres',
  ])('refuses remote server %s before destructive work', (url) => {
    expect(() => assertSafeTestServer(url)).toThrow(/only loopback hosts/);
  });

  it('generates unique, quoted-identifier-safe names', () => {
    const a = testDatabaseName();
    const b = testDatabaseName();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^msp_test_\d+_[0-9a-f]{8}$/);
  });
});
