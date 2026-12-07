import { describe, expect, it } from '@jest/globals';
import { generateKeyPairSync } from 'node:crypto';
import {
  ConfigValidationError,
  loadConfig,
  parseJwtKeys,
} from './app-config.js';
import { APPLE_TEST_ENV } from '../../test/support/apple-env.js';

const SECRET_URL = 'postgres://msp:super-secret-pw@db.internal:5432/msp_dev';
const base = { APP_ENV: 'local', DATABASE_URL: SECRET_URL };
const { privateKey: TEST_PEM } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
/** Secrets required outside local/test. */
const remoteAuth = {
  AUTH_JWT_PRIVATE_KEYS: JSON.stringify([
    { kid: 'k1', privateKeyPem: TEST_PEM },
  ]),
  AUTH_HASH_KEY: 'h'.repeat(32),
  GOOGLE_WEB_CLIENT_ID: 'web-client.apps.googleusercontent.com',
};

function problemsOf(env: NodeJS.ProcessEnv): string[] {
  try {
    loadConfig(env);
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigValidationError);
    return (error as ConfigValidationError).problems;
  }
  throw new Error('expected configuration to be rejected');
}

describe('loadConfig', () => {
  it('applies documented defaults for optional variables', () => {
    const config = loadConfig(base);
    expect(config).toEqual({
      appEnv: 'local',
      port: 3000,
      database: {
        url: SECRET_URL,
        poolMax: 5,
        ssl: false,
        connectTimeoutMs: 3000,
      },
      logLevel: 'info',
      apiDocsEnabled: true,
      authProviders: ['google'],
      auth: {
        jwtPrivateKeys: null,
        jwtIssuer: 'magic-session-planner-api',
        jwtAudience: 'magic-session-planner-app',
        hashKey: null,
        googleWebClientId: null,
        apple: null,
        credentialKey: null,
      },
      places: { geoapifyApiKey: null },
      web: { allowedOrigins: ['http://localhost:8081'] },
      commands: { probeEnabled: false, digestKey: null },
    });
    expect(Object.isFrozen(config)).toBe(true);
  });

  it('parses numeric and boolean strings', () => {
    const config = loadConfig({
      ...base,
      PORT: '8080',
      DATABASE_POOL_MAX: '2',
      DATABASE_SSL: 'TRUE',
      LOG_LEVEL: 'warn',
    });
    expect(config.port).toBe(8080);
    expect(config.database.poolMax).toBe(2);
    expect(config.database.ssl).toBe(true);
    expect(config.logLevel).toBe('warn');
  });

  it('requires an explicit deployment environment and database URL', () => {
    expect(problemsOf({})).toEqual(
      expect.arrayContaining(['APP_ENV is invalid', 'DATABASE_URL is invalid']),
    );
  });

  it.each([
    ['APP_ENV', 'prod'],
    ['PORT', '0'],
    ['PORT', 'abc'],
    ['DATABASE_POOL_MAX', '50'],
    ['DATABASE_SSL', 'yes'],
    ['LOG_LEVEL', 'verbose'],
  ])('rejects invalid %s=%s', (name, value) => {
    expect(problemsOf({ ...base, [name]: value })).toContain(
      `${name} is invalid`,
    );
  });

  it('rejects non-PostgreSQL database URLs', () => {
    expect(problemsOf({ ...base, DATABASE_URL: 'mysql://u:p@h/db' })).toContain(
      'DATABASE_URL must be a postgres:// URL with a database name',
    );
    expect(problemsOf({ ...base, DATABASE_URL: 'not a url' })).toHaveLength(1);
  });

  it.each(['staging', 'production'])('requires TLS in %s', (appEnv) => {
    expect(problemsOf({ ...base, APP_ENV: appEnv })).toContain(
      'DATABASE_SSL must be true in staging and production',
    );
    expect(() =>
      loadConfig({
        ...base,
        ...remoteAuth,
        APP_ENV: appEnv,
        DATABASE_SSL: 'true',
      }),
    ).not.toThrow();
  });

  it('parses exact web origins for CORS', () => {
    const tls = { ...base, ...remoteAuth, DATABASE_SSL: 'true' };
    expect(
      loadConfig({
        ...tls,
        APP_ENV: 'staging',
        WEB_ALLOWED_ORIGINS:
          ' https://msp-web-staging.vercel.app , https://msp-web-staging.vercel.app/',
      }).web,
    ).toEqual({ allowedOrigins: ['https://msp-web-staging.vercel.app'] });
    // No default outside local development.
    expect(
      loadConfig({ ...tls, APP_ENV: 'staging' }).web.allowedOrigins,
    ).toEqual([]);
    expect(loadConfig({ ...base, APP_ENV: 'test' }).web.allowedOrigins).toEqual(
      [],
    );
    for (const bad of [
      'https://*.vercel.app',
      'http://msp-web-staging.vercel.app',
      'https://msp.vercel.app/app',
      'https://user:pw@msp.vercel.app',
      'not a url',
    ]) {
      expect(
        problemsOf({ ...tls, APP_ENV: 'staging', WEB_ALLOWED_ORIGINS: bad }),
      ).toEqual([
        'WEB_ALLOWED_ORIGINS must list exact https origins without paths or wildcards',
      ]);
    }
  });

  it('disables API docs only for the production deployment environment', () => {
    const tls = { ...base, ...remoteAuth, DATABASE_SSL: 'true' };
    expect(loadConfig({ ...tls, APP_ENV: 'production' }).apiDocsEnabled).toBe(
      false,
    );
    // Staging can run with NODE_ENV=production and must keep docs available.
    expect(
      loadConfig({ ...tls, APP_ENV: 'staging', NODE_ENV: 'production' })
        .apiDocsEnabled,
    ).toBe(true);
  });

  it('enables the command probe only outside production and with a digest key', () => {
    const key = 'k'.repeat(32);
    expect(
      loadConfig({
        ...base,
        COMMAND_PROBE_ENABLED: 'true',
        COMMAND_DIGEST_KEY: key,
      }).commands,
    ).toEqual({ probeEnabled: true, digestKey: key });
    expect(problemsOf({ ...base, COMMAND_PROBE_ENABLED: 'true' })).toContain(
      'COMMAND_DIGEST_KEY is required when COMMAND_PROBE_ENABLED is true',
    );
    expect(
      problemsOf({
        ...base,
        APP_ENV: 'production',
        DATABASE_SSL: 'true',
        COMMAND_PROBE_ENABLED: 'true',
        COMMAND_DIGEST_KEY: key,
      }),
    ).toContain('COMMAND_PROBE_ENABLED must be false in production');
    expect(problemsOf({ ...base, COMMAND_DIGEST_KEY: 'short' })).toContain(
      'COMMAND_DIGEST_KEY is invalid',
    );
  });

  it('enables Google only by default and Apple only when configured', () => {
    expect(loadConfig(base).authProviders).toEqual(['google']);
    expect(
      loadConfig({
        ...base,
        ...APPLE_TEST_ENV,
        AUTH_PROVIDERS: ' Google , apple ',
      }).authProviders,
    ).toEqual(['google', 'apple']);
    expect(
      loadConfig({ ...base, ...APPLE_TEST_ENV, AUTH_PROVIDERS: 'apple' })
        .authProviders,
    ).toEqual(['apple']);
  });

  it.each(['', ' , ', 'facebook', 'google,google', 'google,password'])(
    'rejects AUTH_PROVIDERS=%j',
    (value) => {
      expect(problemsOf({ ...base, AUTH_PROVIDERS: value })).toContain(
        'AUTH_PROVIDERS must be a non-empty comma-separated subset of: google, apple',
      );
    },
  );

  it('requires signing keys, hash key and Google client in staging and production', () => {
    const problems = problemsOf({
      ...base,
      APP_ENV: 'staging',
      DATABASE_SSL: 'true',
    });
    expect(problems).toEqual(
      expect.arrayContaining([
        'AUTH_JWT_PRIVATE_KEYS is required in staging and production',
        'AUTH_HASH_KEY is required in staging and production',
        'GOOGLE_WEB_CLIENT_ID is required when Google sign-in is enabled',
      ]),
    );
    const config = loadConfig({
      ...base,
      ...remoteAuth,
      APP_ENV: 'staging',
      DATABASE_SSL: 'true',
    });
    expect(config.auth.jwtPrivateKeys?.[0]?.kid).toBe('k1');
    expect(config.auth.googleWebClientId).toBe(
      'web-client.apps.googleusercontent.com',
    );
  });

  it.each([
    'not json',
    '[]',
    '{}',
    JSON.stringify([
      { kid: 'bad kid!', privateKeyPem: '-----BEGIN PRIVATE KEY-----' },
    ]),
    JSON.stringify([{ kid: 'a', privateKeyPem: 'x' }]),
    JSON.stringify([
      { kid: 'a', privateKeyPem: '-----BEGIN PRIVATE KEY-----' },
      { kid: 'a', privateKeyPem: '-----BEGIN PRIVATE KEY-----' },
    ]),
  ])('rejects malformed AUTH_JWT_PRIVATE_KEYS %#', (value) => {
    expect(parseJwtKeys(value)).toBe('invalid');
    expect(problemsOf({ ...base, AUTH_JWT_PRIVATE_KEYS: value })).toContain(
      'AUTH_JWT_PRIVATE_KEYS must be a JSON array of {kid, privateKeyPem}',
    );
  });

  it('never echoes variable values in validation errors', () => {
    try {
      loadConfig({ ...base, APP_ENV: 'production' });
      throw new Error('expected rejection');
    } catch (error) {
      expect((error as Error).message).not.toContain('super-secret-pw');
      expect((error as Error).message).not.toContain('db.internal');
    }
  });
});
