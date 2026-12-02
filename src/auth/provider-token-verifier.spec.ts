import { describe, expect, it, jest } from '@jest/globals';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { loadConfig } from '../config/app-config.js';
import { sha256Hex } from './auth-crypto.js';
import {
  ProviderCredentialError,
  ProviderTokenVerifier,
} from './provider-token-verifier.js';

const AUD = 'web.apps.googleusercontent.com';

async function setup(googleClientId: string | null = AUD) {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwks = createLocalJWKSet({
    keys: [{ ...(await exportJWK(publicKey)), kid: 'k', alg: 'RS256' }],
  });
  const verifier = new ProviderTokenVerifier(
    loadConfig({
      APP_ENV: 'test',
      DATABASE_URL: 'postgres://u:p@h/db',
      ...(googleClientId ? { GOOGLE_WEB_CLIENT_ID: googleClientId } : {}),
    }),
    { google: jwks, apple: jwks },
  );
  const sign = (
    claims: Record<string, unknown>,
    sub: string | null = 'subject-1',
    iss = 'accounts.google.com',
  ) => {
    const jwt = new SignJWT(claims)
      .setProtectedHeader({ alg: 'RS256', kid: 'k' })
      .setIssuer(iss)
      .setAudience(AUD)
      .setIssuedAt()
      .setExpirationTime('5m');
    if (sub !== null) jwt.setSubject(sub);
    return jwt.sign(privateKey);
  };
  return { verifier, sign };
}

const reasonOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (error) {
    expect(error).toBeInstanceOf(ProviderCredentialError);
    return (error as ProviderCredentialError).reason;
  }
  throw new Error('expected rejection');
};

describe('ProviderTokenVerifier', () => {
  it('normalizes both Google issuer spellings to one canonical issuer', async () => {
    const { verifier, sign } = await setup();
    const token = await sign({ nonce: 'n1' });
    await expect(
      verifier.verifyIdToken('google', token, sha256Hex('n1')),
    ).resolves.toEqual({
      provider: 'google',
      issuer: 'https://accounts.google.com',
      subject: 'subject-1',
      issuedAt: expect.any(Number),
    });
  });

  it('requires a subject', async () => {
    const { verifier, sign } = await setup();
    expect(
      await reasonOf(
        verifier.verifyIdToken(
          'google',
          await sign({ nonce: 'n' }, null),
          sha256Hex('n'),
        ),
      ),
    ).toBe('ERR_JWT_CLAIM_VALIDATION_FAILED');
    expect(
      await reasonOf(
        verifier.verifyIdToken(
          'google',
          await sign({ nonce: 'n' }, ''),
          sha256Hex('n'),
        ),
      ),
    ).toBe('missing-subject');
  });

  it('refuses providers whose audience is not configured', async () => {
    const { verifier: unconfigured, sign } = await setup(null);
    expect(
      await reasonOf(
        unconfigured.verifyIdToken(
          'google',
          await sign({ nonce: 'n' }),
          sha256Hex('n'),
        ),
      ),
    ).toBe('google-not-configured');
    const { verifier } = await setup();
    expect(
      await reasonOf(
        verifier.verifyIdToken(
          'apple',
          await sign({ nonce: 'n' }),
          sha256Hex('n'),
        ),
      ),
    ).toBe('apple-not-configured');
  });

  it('maps key-resolution failures to a rejection and exposes a result-based check', async () => {
    const config = loadConfig({
      APP_ENV: 'test',
      DATABASE_URL: 'postgres://u:p@h/db',
      GOOGLE_WEB_CLIENT_ID: AUD,
    });
    const broken = () => {
      throw new Error('key store unavailable');
    };
    const verifier = new ProviderTokenVerifier(config, {
      google: broken,
      apple: broken,
    });
    const { verifier: good, sign } = await setup();
    const token = await sign({ nonce: 'n' });
    expect(
      await reasonOf(verifier.verifyIdToken('google', token, sha256Hex('n'))),
    ).toBe('invalid');
    expect(await verifier.check('google', token, sha256Hex('n'))).toEqual({
      ok: false,
      reason: 'invalid',
    });
    expect(await good.check('google', token, sha256Hex('n'))).toMatchObject({
      ok: true,
    });
  });

  it('reports unexpected internal errors as a rejection without details', async () => {
    const { verifier } = await setup();
    jest
      .spyOn(verifier, 'verifyIdToken')
      .mockRejectedValueOnce(new Error('boom'));
    expect(await verifier.check('google', 'x', 'y')).toEqual({
      ok: false,
      reason: 'unexpected',
    });
  });
});
