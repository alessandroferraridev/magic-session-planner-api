import { generateKeyPairSync, randomBytes } from 'node:crypto';
import pg from 'pg';
import { loadConfig, type AppConfig } from '../../src/config/app-config.js';

const DEFAULT_ADMIN_URL =
  'postgres://msp:msp_local_only@localhost:5432/postgres';
const SAFE_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/**
 * Refuses any non-loopback server before destructive fixture work, so a
 * misconfigured variable can never create/drop databases on staging or
 * production.
 */
export function assertSafeTestServer(url: string): URL {
  const parsed = new URL(url);
  if (!SAFE_HOSTS.has(parsed.hostname)) {
    throw new Error(
      `Refusing to use test database server "${parsed.hostname}": only loopback hosts are allowed`,
    );
  }
  return parsed;
}

export function testDatabaseName(): string {
  return `msp_test_${Date.now()}_${randomBytes(4).toString('hex')}`;
}

export interface TestDatabase {
  readonly name: string;
  readonly url: string;
  drop(): Promise<void>;
}

async function withAdmin<T>(
  adminUrl: string,
  fn: (client: pg.Client) => Promise<T>,
): Promise<T> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/**
 * Creates an empty, uniquely named database from template0 (no PostGIS
 * preinstalled), so migrations are verified from an empty schema.
 */
export async function createTestDatabase(): Promise<TestDatabase> {
  const adminUrl = process.env.TEST_DATABASE_ADMIN_URL ?? DEFAULT_ADMIN_URL;
  const admin = assertSafeTestServer(adminUrl);
  const name = testDatabaseName();
  await withAdmin(adminUrl, (c) =>
    c.query(`CREATE DATABASE "${name}" TEMPLATE template0`),
  );
  const url = new URL(admin.toString());
  url.pathname = `/${name}`;
  return {
    name,
    url: url.toString(),
    drop: () =>
      withAdmin(adminUrl, (c) =>
        c.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`),
      ).then(() => undefined),
  };
}

export function testConfig(
  databaseUrl: string,
  overrides: NodeJS.ProcessEnv = {},
): AppConfig {
  return loadConfig({
    APP_ENV: 'test',
    DATABASE_URL: databaseUrl,
    DATABASE_POOL_MAX: '2',
    DATABASE_CONNECT_TIMEOUT_MS: '2000',
    LOG_LEVEL: 'silent',
    ...overrides,
  });
}

const { privateKey: REMOTE_TEST_PEM } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

/**
 * Test-only values for the secrets that staging/production configuration
 * requires, so E2E suites can boot those deployment environments.
 */
export const REMOTE_ENV_SECRETS: NodeJS.ProcessEnv = {
  DATABASE_SSL: 'true',
  AUTH_JWT_PRIVATE_KEYS: JSON.stringify([
    { kid: 'e2e', privateKeyPem: REMOTE_TEST_PEM },
  ]),
  AUTH_HASH_KEY: 'e2e-hash-key-'.padEnd(40, 'x'),
  GOOGLE_WEB_CLIENT_ID: 'e2e-web-client.apps.googleusercontent.com',
};
