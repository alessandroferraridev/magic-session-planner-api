import { describe, expect, it } from '@jest/globals';
import { generateKeyPairSync } from 'node:crypto';
import { SignJWT } from 'jose';
import { loadConfig } from '../config/app-config.js';
import { AuthKeysService } from './auth-keys.service.js';

const pem = (type: 'rsa' | 'ec' = 'rsa') =>
  type === 'rsa'
    ? generateKeyPairSync('rsa', {
        modulusLength: 2048,
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        publicKeyEncoding: { type: 'spki', format: 'pem' },
      }).privateKey
    : generateKeyPairSync('ec', {
        namedCurve: 'P-256',
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        publicKeyEncoding: { type: 'spki', format: 'pem' },
      }).privateKey;

function service(keys?: { kid: string; privateKeyPem: string }[]) {
  const config = loadConfig({
    APP_ENV: 'test',
    DATABASE_URL: 'postgres://u:p@h/db',
    ...(keys ? { AUTH_JWT_PRIVATE_KEYS: JSON.stringify(keys) } : {}),
  });
  const svc = new AuthKeysService(config);
  svc.onModuleInit();
  return svc;
}

const now = () => Math.floor(Date.now() / 1000);

describe('AuthKeysService', () => {
  it('signs with the first key and verifies with any configured key (rotation)', async () => {
    const oldKey = { kid: 'old', privateKeyPem: pem() };
    const newKey = { kid: 'new', privateKeyPem: pem() };
    const before = service([oldKey]);
    const tokenFromOldKey = await before.signAccessToken(
      { userId: 'u1', sessionId: 's1' },
      now(),
      900,
    );

    const rotated = service([newKey, oldKey]);
    expect(await rotated.verifyAccessToken(tokenFromOldKey)).toMatchObject({
      userId: 'u1',
      sessionId: 's1',
    });
    const fresh = await rotated.signAccessToken(
      { userId: 'u2', sessionId: 's2' },
      now(),
      900,
    );
    expect(
      JSON.parse(
        Buffer.from(fresh.split('.')[0] as string, 'base64url').toString(),
      ).kid,
    ).toBe('new');

    // After the previous key is removed, its tokens stop verifying immediately.
    expect(
      await service([newKey]).verifyAccessToken(tokenFromOldKey),
    ).toBeNull();
  });

  it('rejects expired, foreign-audience and claim-less tokens', async () => {
    const key = { kid: 'k', privateKeyPem: pem() };
    const svc = service([key]);
    expect(
      await svc.verifyAccessToken(
        await svc.signAccessToken(
          { userId: 'u', sessionId: 's' },
          now() - 3600,
          60,
        ),
      ),
    ).toBeNull();

    const { createPrivateKey } = await import('node:crypto');
    const signer = createPrivateKey(key.privateKeyPem);
    const forged = await new SignJWT({ sid: 's' })
      .setProtectedHeader({ alg: 'RS256', kid: 'k' })
      .setSubject('u')
      .setIssuer('magic-session-planner-api')
      .setAudience('someone-else')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(signer);
    expect(await svc.verifyAccessToken(forged)).toBeNull();

    const noSid = await new SignJWT({})
      .setProtectedHeader({ alg: 'RS256', kid: 'k' })
      .setSubject('u')
      .setIssuer('magic-session-planner-api')
      .setAudience('magic-session-planner-app')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(signer);
    expect(await svc.verifyAccessToken(noSid)).toBeNull();
    expect(await svc.verifyAccessToken('not-a-jwt')).toBeNull();
  });

  it('refuses non-RSA keys and uses an ephemeral key only when none is configured', async () => {
    expect(() => service([{ kid: 'ec', privateKeyPem: pem('ec') }])).toThrow(
      'must be an RSA key',
    );
    const ephemeral = service();
    const token = await ephemeral.signAccessToken(
      { userId: 'u', sessionId: 's' },
      now(),
      60,
    );
    expect(await ephemeral.verifyAccessToken(token)).toMatchObject({
      userId: 'u',
    });
    expect(ephemeral.hashKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});
