import { describe, expect, it, jest } from '@jest/globals';
import { createPublicKey, randomBytes } from 'node:crypto';
import { jwtVerify } from 'jose';
import { APPLE_TEST_ENV } from '../../test/support/apple-env.js';
import type { Sql } from '../commands/command-store.js';
import {
  appleClientSecret,
  AppleRequestError,
  createAppleClient,
  DisabledAppleClient,
  HttpAppleClient,
} from './apple-client.js';
import { parseAppleConfig, parseCredentialKey } from './apple-config.js';
import { decryptCredential, encryptCredential } from './credential-cipher.js';
import { processProviderRevocations } from './provider-revocations.js';

const config = parseAppleConfig(APPLE_TEST_ENV).config!;

describe('parseAppleConfig', () => {
  it('accepts a complete configuration and unescapes \\n in the key', () => {
    const escaped = (APPLE_TEST_ENV.APPLE_PRIVATE_KEY as string).replace(
      /\n/g,
      '\\n',
    );
    const parsed = parseAppleConfig({
      ...APPLE_TEST_ENV,
      APPLE_PRIVATE_KEY: escaped,
    });
    expect(parsed.problems).toEqual([]);
    expect(parsed.config?.privateKeyPem).toBe(APPLE_TEST_ENV.APPLE_PRIVATE_KEY);
  });

  it('names every missing variable without echoing values', () => {
    const { config: none, problems } = parseAppleConfig({});
    expect(none).toBeNull();
    expect(problems).toHaveLength(7);
    expect(problems[0]).toBe(
      'APPLE_BUNDLE_ID is required when Apple sign-in is enabled',
    );
  });

  it('rejects a non-PEM key, a non-HTTPS callback and a foreign return scheme', () => {
    const { config: none, problems } = parseAppleConfig({
      ...APPLE_TEST_ENV,
      APPLE_PRIVATE_KEY: 'secret',
      APPLE_REDIRECT_URI: 'http://api.example.test/cb',
      APPLE_APP_RETURN_URL: 'https://evil.example/return',
    });
    expect(none).toBeNull();
    expect(problems).toEqual([
      'APPLE_PRIVATE_KEY must be a PKCS#8 PEM',
      'APPLE_REDIRECT_URI must be an https:// URL',
      'APPLE_APP_RETURN_URL must use the app scheme',
    ]);
    expect(
      parseAppleConfig({
        ...APPLE_TEST_ENV,
        APPLE_REDIRECT_URI: 'not a url',
        APPLE_APP_RETURN_URL: 'not a url',
      }).problems,
    ).toHaveLength(2);
  });

  it('parses the credential key', () => {
    expect(parseCredentialKey(undefined)).toBeNull();
    expect(parseCredentialKey('  ')).toBeNull();
    expect(parseCredentialKey('c2hvcnQ=')).toBe('invalid');
    expect(parseCredentialKey(randomBytes(32).toString('base64'))).toHaveLength(
      32,
    );
  });
});

describe('credential cipher', () => {
  const key = randomBytes(32);
  const credential = { clientId: 'c', refreshToken: 'r' };

  it('round-trips with a fresh IV each time', () => {
    const a = encryptCredential(key, credential);
    expect(decryptCredential(key, a)).toEqual(credential);
    expect(encryptCredential(key, credential).equals(a)).toBe(false);
  });

  it('rejects tampering, another key, unknown versions and malformed content', () => {
    const sealed = encryptCredential(key, credential);
    const tampered = Buffer.from(sealed);
    tampered.writeUInt8(
      tampered.readUInt8(tampered.length - 1) ^ 1,
      tampered.length - 1,
    );
    expect(() => decryptCredential(key, tampered)).toThrow();
    expect(() => decryptCredential(randomBytes(32), sealed)).toThrow();
    expect(() =>
      decryptCredential(key, Buffer.from([2, ...sealed.subarray(1)])),
    ).toThrow('Unsupported credential envelope');
    expect(() => decryptCredential(key, Buffer.alloc(5))).toThrow();
    const malformed = encryptCredential(key, { clientId: 1 } as never);
    expect(() => decryptCredential(key, malformed)).toThrow(
      'Malformed credential',
    );
  });
});

describe('Apple client', () => {
  const okJson = (body: unknown) =>
    Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));

  it('signs a short-lived ES256 client secret for the given client', async () => {
    const secret = await appleClientSecret(config, 'svc', 1_000);
    const publicKey = createPublicKey(config.privateKeyPem);
    const { payload, protectedHeader } = await jwtVerify(secret, publicKey, {
      currentDate: new Date(1_000_000),
    });
    expect(protectedHeader).toMatchObject({ alg: 'ES256', kid: 'TESTKEY001' });
    expect(payload).toMatchObject({
      iss: 'TESTTEAM01',
      sub: 'svc',
      aud: 'https://appleid.apple.com',
      iat: 1_000,
      exp: 1_300,
    });
  });

  it('exchanges codes and revokes grants with form posts', async () => {
    const calls: { url: string; form: URLSearchParams }[] = [];
    const fetchImpl = jest.fn((url: string, init?: { body?: string }) => {
      calls.push({
        url: url,
        form: new URLSearchParams(init?.body),
      });
      return url.endsWith('/token')
        ? okJson({ id_token: 'id', refresh_token: 'rt' })
        : Promise.resolve(new Response(null, { status: 200 }));
    }) as unknown as typeof fetch;
    const client = new HttpAppleClient(config, fetchImpl);

    await expect(
      client.exchangeCode({
        code: 'c',
        clientId: 'svc',
        redirectUri: 'https://cb',
      }),
    ).resolves.toEqual({ idToken: 'id', refreshToken: 'rt' });
    await client.exchangeCode({ code: 'c2', clientId: 'app' });
    await client.revoke({ refreshToken: 'rt', clientId: 'svc' });

    expect(calls[0]?.form.get('redirect_uri')).toBe('https://cb');
    expect(calls[0]?.form.get('grant_type')).toBe('authorization_code');
    expect(calls[1]?.form.has('redirect_uri')).toBe(false);
    expect(calls[2]?.url).toBe('https://appleid.apple.com/auth/revoke');
    expect(calls[2]?.form.get('token_type_hint')).toBe('refresh_token');
  });

  it('maps HTTP errors and incomplete responses to AppleRequestError', async () => {
    const failing = new HttpAppleClient(config, (() =>
      Promise.resolve(
        new Response(null, { status: 400 }),
      )) as unknown as typeof fetch);
    await expect(
      failing.revoke({ refreshToken: 'r', clientId: 'c' }),
    ).rejects.toMatchObject({
      reason: 'http-400',
    });
    const noToken = new HttpAppleClient(config, (() =>
      okJson({})) as unknown as typeof fetch);
    await expect(
      noToken.exchangeCode({ code: 'c', clientId: 'c' }),
    ).rejects.toMatchObject({
      reason: 'missing-id-token',
    });
    const noRefresh = new HttpAppleClient(config, (() =>
      okJson({ id_token: 'x' })) as unknown as typeof fetch);
    await expect(
      noRefresh.exchangeCode({ code: 'c', clientId: 'c' }),
    ).resolves.toEqual({
      idToken: 'x',
      refreshToken: null,
    });
  });

  it('never calls Apple while it is not configured', async () => {
    const disabled = createAppleClient(null);
    expect(disabled).toBeInstanceOf(DisabledAppleClient);
    expect(createAppleClient(config)).toBeInstanceOf(HttpAppleClient);
    await expect(
      disabled.exchangeCode({ code: 'c', clientId: 'c' }),
    ).rejects.toBeInstanceOf(AppleRequestError);
    await expect(
      disabled.revoke({ refreshToken: 'r', clientId: 'c' }),
    ).rejects.toBeInstanceOf(AppleRequestError);
  });
});

describe('processProviderRevocations', () => {
  const key = randomBytes(32);
  const now = new Date('2026-12-02T10:00:00Z');

  function fakeTx(
    rows: { id: string; credential: Buffer; attempts: number }[],
  ) {
    const updates: unknown[][] = [];
    const deletes: unknown[] = [];
    const tx = {
      query: (sql: string, params: unknown[]) => {
        if (sql.startsWith('SELECT')) return Promise.resolve({ rows });
        if (sql.startsWith('DELETE')) deletes.push(params[0]);
        else updates.push(params);
        return Promise.resolve({ rows: [] });
      },
    } as unknown as Sql;
    return { tx, updates, deletes };
  }

  it('deletes revoked rows and backs off failures exponentially up to a day', async () => {
    const good = encryptCredential(key, { clientId: 'c', refreshToken: 'ok' });
    const bad = encryptCredential(key, { clientId: 'c', refreshToken: 'fail' });
    const { tx, updates, deletes } = fakeTx([
      { id: 'a', credential: good, attempts: 0 },
      { id: 'b', credential: bad, attempts: 2 },
      { id: 'c', credential: bad, attempts: 30 },
      { id: 'd', credential: Buffer.alloc(3), attempts: 0 },
    ]);
    const apple = {
      exchangeCode: () => Promise.reject(new Error('unused')),
      revoke: (c: { refreshToken: string }) =>
        c.refreshToken === 'ok'
          ? Promise.resolve()
          : Promise.reject(new AppleRequestError('http-503')),
    };
    const result = await processProviderRevocations(
      tx,
      { apple, credentialKey: key },
      now,
    );
    expect(result).toEqual({ revoked: 1, failed: 3 });
    expect(deletes).toEqual(['a']);
    expect(updates).toEqual([
      ['b', 3, new Date(now.getTime() + 4 * 60_000), 'http-503'],
      ['c', 31, new Date(now.getTime() + 24 * 60 * 60_000), 'http-503'],
      ['d', 1, new Date(now.getTime() + 60_000), 'error'],
    ]);
  });
});
