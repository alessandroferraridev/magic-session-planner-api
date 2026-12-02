import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import request from 'supertest';
import { AUTH_CLOCK } from '../../src/auth/auth-clock.js';
import { decryptCredential } from '../../src/auth/credential-cipher.js';
import {
  APPLE_TEST_ENV,
  TEST_APPLE_BUNDLE_ID,
  TEST_APPLE_RETURN_URL,
  TEST_APPLE_SERVICE_ID,
} from '../support/apple-env.js';
import { ControlledAppleClient } from '../support/controlled-apple-client.js';
import {
  ControlledIssuer,
  TEST_GOOGLE_CLIENT_ID,
} from '../support/controlled-issuer.js';
import { migrate, startTestApp } from '../support/test-app.js';
import {
  createTestDatabase,
  testConfig,
  type TestDatabase,
} from '../support/test-database.js';

type Platform = 'android' | 'ios';
interface Started {
  transactionId: string;
  nonce: string;
  authorizationUrl?: string;
  verifier: string;
  installationId: string;
}
interface Tokens {
  accessToken: string;
  refreshToken: string;
  user: { id: string };
}

const credentialKey = Buffer.from(
  APPLE_TEST_ENV.AUTH_CREDENTIAL_KEY as string,
  'base64',
);

function pkce() {
  const verifier = randomBytes(32).toString('base64url');
  return {
    verifier,
    challenge: createHash('sha256').update(verifier).digest('base64url'),
  };
}

describe('Apple flows, linking and unlinking (controlled issuers, real PostGIS)', () => {
  let db: TestDatabase;
  let app: NestExpressApplication;
  let pool: pg.Pool;
  let issuer: ControlledIssuer;
  const apple = new ControlledAppleClient();
  let skewMs = 0;
  const http = () => request(app.getHttpServer());
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  // All test traffic shares one IP; the per-IP sign-in bucket is covered elsewhere.
  const resetIpBucket = () =>
    pool.query(
      "DELETE FROM auth_throttle_buckets WHERE bucket LIKE 'signin:ip:%'",
    );

  async function start(
    path: string,
    platform: Platform,
    extra: Record<string, unknown> = {},
    auth?: string,
  ): Promise<Started> {
    await resetIpBucket();
    const { verifier, challenge } = pkce();
    const installationId = randomUUID();
    let req = http().post(path);
    if (auth) req = req.set(bearer(auth));
    const res = await req
      .send({ installationId, platform, codeChallenge: challenge, ...extra })
      .expect(200);
    return { ...res.body, verifier, installationId };
  }

  const proofOf = (s: Started) => ({
    transactionId: s.transactionId,
    codeVerifier: s.verifier,
    installationId: s.installationId,
  });

  const googleToken = (sub: string, nonce: string) =>
    issuer.googleIdToken({ sub, nonce });

  /** iOS Apple proof: ID token with the nonce plus a registered authorization code. */
  async function appleNative(sub: string, nonce: string) {
    const code = `code-${randomUUID()}`;
    apple.register(code, TEST_APPLE_BUNDLE_ID, {
      idToken: await issuer.appleIdToken({ sub, aud: TEST_APPLE_BUNDLE_ID }),
      refreshToken: `apple-rt-${sub}`,
    });
    return {
      idToken: await issuer.appleIdToken({
        sub,
        aud: TEST_APPLE_BUNDLE_ID,
        nonce,
      }),
      authorizationCode: code,
    };
  }

  /** Android browser proof: Apple form-post to the callback; returns the app return URL. */
  async function appleCallback(s: Started, sub: string, nonce = s.nonce) {
    const code = `code-${randomUUID()}`;
    apple.register(code, TEST_APPLE_SERVICE_ID, {
      idToken: await issuer.appleIdToken({
        sub,
        aud: TEST_APPLE_SERVICE_ID,
        nonce,
      }),
      refreshToken: `apple-web-rt-${sub}`,
    });
    await resetIpBucket();
    const res = await http()
      .post('/v1/auth/apple/callback')
      .type('form')
      .send({ code, state: s.transactionId, user: '{"name":{}}' })
      .expect(303);
    expect(res.headers['cache-control']).toBe('no-store');
    return new URL(res.headers.location as string);
  }

  async function googleSignIn(sub: string): Promise<Tokens> {
    const s = await start('/v1/auth/google/start', 'android');
    return (
      await http()
        .post('/v1/auth/google/exchange')
        .send({ ...proofOf(s), idToken: await googleToken(sub, s.nonce) })
        .expect(200)
    ).body;
  }

  async function appleIosSignIn(sub: string): Promise<Tokens> {
    const s = await start('/v1/auth/apple/start', 'ios');
    return (
      await http()
        .post('/v1/auth/apple/exchange')
        .send({ ...proofOf(s), ...(await appleNative(sub, s.nonce)) })
        .expect(200)
    ).body;
  }

  async function linkAppleOnIos(
    tokens: Tokens,
    googleSub: string,
    appleSub: string,
  ) {
    const s = await start(
      '/v1/me/identities/apple/start',
      'ios',
      { action: 'link' },
      tokens.accessToken,
    );
    return http()
      .post('/v1/me/identities/apple/link')
      .set(bearer(tokens.accessToken))
      .send({
        ...proofOf(s),
        proofs: {
          google: { idToken: await googleToken(googleSub, s.nonce) },
          apple: await appleNative(appleSub, s.nonce),
        },
      });
  }

  const identityRows = async (userId: string) =>
    (
      await pool.query(
        'SELECT provider, subject, revocation_credential FROM auth_identities WHERE user_id = $1 ORDER BY provider',
        [userId],
      )
    ).rows as {
      provider: string;
      subject: string;
      revocation_credential: Buffer | null;
    }[];

  beforeAll(async () => {
    db = await createTestDatabase();
    const config = testConfig(db.url, {
      GOOGLE_WEB_CLIENT_ID: TEST_GOOGLE_CLIENT_ID,
      AUTH_PROVIDERS: 'google,apple',
      ...APPLE_TEST_ENV,
    });
    await migrate(db.url, config);
    pool = new pg.Pool({ connectionString: db.url, max: 2 });
    issuer = await ControlledIssuer.create();
    app = await startTestApp(config, {
      auth: {
        providers: [
          issuer.provider,
          apple.provider,
          {
            provide: AUTH_CLOCK,
            useValue: () => new Date(Date.now() + skewMs),
          },
        ],
      },
    });
  });

  beforeEach(async () => {
    skewMs = 0;
    apple.failRevocations = false;
    await pool.query('DELETE FROM auth_throttle_buckets');
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await db?.drop();
  });

  describe('Apple on iOS (native)', () => {
    it('signs in and keeps only an encrypted revocation credential', async () => {
      const sub = `a-${randomUUID()}`;
      const tokens = await appleIosSignIn(sub);
      const [row] = await identityRows(tokens.user.id);
      expect(row?.provider).toBe('apple');
      const sealed = row?.revocation_credential as Buffer;
      expect(sealed.toString('latin1')).not.toContain(`apple-rt-${sub}`);
      expect(decryptCredential(credentialKey, sealed)).toEqual({
        clientId: TEST_APPLE_BUNDLE_ID,
        refreshToken: `apple-rt-${sub}`,
      });
      // Returning sign-in resolves the same account.
      expect((await appleIosSignIn(sub)).user.id).toBe(tokens.user.id);
    });

    it('rejects a missing, unknown or foreign authorization code', async () => {
      const sub = `a-${randomUUID()}`;
      for (const variant of ['missing', 'unknown', 'other-subject'] as const) {
        const s = await start('/v1/auth/apple/start', 'ios');
        const proof = await appleNative(sub, s.nonce);
        if (variant === 'unknown') proof.authorizationCode = 'never-issued';
        if (variant === 'other-subject') {
          proof.authorizationCode = `code-${randomUUID()}`;
          apple.register(proof.authorizationCode, TEST_APPLE_BUNDLE_ID, {
            idToken: await issuer.appleIdToken({
              sub: 'someone-else',
              aud: TEST_APPLE_BUNDLE_ID,
            }),
            refreshToken: 'x',
          });
        }
        const body: Record<string, unknown> = {
          ...proofOf(s),
          idToken: proof.idToken,
        };
        if (variant !== 'missing')
          body.authorizationCode = proof.authorizationCode;
        const res = await http()
          .post('/v1/auth/apple/exchange')
          .send(body)
          .expect(401);
        expect(res.body.code).toBe('PROVIDER_CREDENTIAL_INVALID');
      }
    });

    it('rejects an Apple token issued for the Services ID on the native exchange', async () => {
      const s = await start('/v1/auth/apple/start', 'ios');
      const idToken = await issuer.appleIdToken({
        sub: 'x',
        aud: TEST_APPLE_SERVICE_ID,
        nonce: s.nonce,
      });
      await http()
        .post('/v1/auth/apple/exchange')
        .send({ ...proofOf(s), idToken, authorizationCode: 'c' })
        .expect(401);
    });
  });

  describe('Apple on Android (browser callback)', () => {
    it('returns an authorization URL, redirects with a one-time code and completes', async () => {
      const s = await start('/v1/auth/apple/start', 'android');
      const url = new URL(s.authorizationUrl as string);
      expect(url.origin + url.pathname).toBe(
        'https://appleid.apple.com/auth/authorize',
      );
      expect(Object.fromEntries(url.searchParams)).toEqual({
        client_id: TEST_APPLE_SERVICE_ID,
        redirect_uri: APPLE_TEST_ENV.APPLE_REDIRECT_URI,
        response_type: 'code',
        response_mode: 'form_post',
        state: s.transactionId,
        nonce: s.nonce,
      });

      const sub = `a-${randomUUID()}`;
      const back = await appleCallback(s, sub);
      expect(`${back.protocol}//${back.host}${back.pathname}`).toBe(
        TEST_APPLE_RETURN_URL,
      );
      expect([...back.searchParams.keys()]).toEqual(['code']);

      // The native exchange cannot redeem a browser-verified transaction.
      const idToken = await issuer.appleIdToken({
        sub,
        aud: TEST_APPLE_BUNDLE_ID,
        nonce: s.nonce,
      });
      expect(
        (
          await http()
            .post('/v1/auth/apple/exchange')
            .send({ ...proofOf(s), idToken })
            .expect(400)
        ).body.code,
      ).toBe('AUTH_TRANSACTION_INVALID');
    });

    it('completes once with the verifier and code; replays and wrong codes fail', async () => {
      const sub = `a-${randomUUID()}`;
      const s = await start('/v1/auth/apple/start', 'android');
      const code = (await appleCallback(s, sub)).searchParams.get(
        'code',
      ) as string;

      const wrong = await start('/v1/auth/apple/start', 'android');
      const wrongCode = (await appleCallback(wrong, sub)).searchParams.get(
        'code',
      ) as string;
      await http()
        .post('/v1/auth/complete')
        .send({ ...proofOf(wrong), completionCode: code })
        .expect(401);
      await http()
        .post('/v1/auth/complete')
        .send({ ...proofOf(wrong), completionCode: wrongCode })
        .expect(400);

      const tokens = (
        await http()
          .post('/v1/auth/complete')
          .send({ ...proofOf(s), completionCode: code })
          .expect(200)
      ).body as Tokens;
      const [row] = await identityRows(tokens.user.id);
      expect(
        decryptCredential(credentialKey, row?.revocation_credential as Buffer),
      ).toEqual({
        clientId: TEST_APPLE_SERVICE_ID,
        refreshToken: `apple-web-rt-${sub}`,
      });
      await http()
        .post('/v1/auth/complete')
        .send({ ...proofOf(s), completionCode: code })
        .expect(400);
    });

    it('expires completion codes after 60 seconds', async () => {
      const s = await start('/v1/auth/apple/start', 'android');
      const code = (
        await appleCallback(s, `a-${randomUUID()}`)
      ).searchParams.get('code') as string;
      skewMs = 61_000;
      await http()
        .post('/v1/auth/complete')
        .send({ ...proofOf(s), completionCode: code })
        .expect(401);
    });

    it('redirects failures to the app with only an error marker', async () => {
      const post = (form: Record<string, string>) =>
        http()
          .post('/v1/auth/apple/callback')
          .type('form')
          .send(form)
          .expect(303);
      const errorOf = async (form: Record<string, string>) =>
        new URL((await post(form)).headers.location as string).searchParams.get(
          'error',
        );

      expect(await errorOf({ error: 'user_cancelled_authorize' })).toBe(
        'cancelled',
      );
      expect(await errorOf({ code: 'c', state: 'not-a-uuid' })).toBe('failed');
      expect(await errorOf({ code: 'c', state: randomUUID() })).toBe('failed');

      const ios = await start('/v1/auth/apple/start', 'ios');
      expect(ios.authorizationUrl).toBeUndefined();
      expect(await errorOf({ code: 'c', state: ios.transactionId })).toBe(
        'failed',
      );

      const s = await start('/v1/auth/apple/start', 'android');
      expect(
        await errorOf({ code: 'unregistered', state: s.transactionId }),
      ).toBe('failed');
      // Token carrying another nonce.
      const bad = await start('/v1/auth/apple/start', 'android');
      const back = await appleCallback(bad, 'x', 'other-nonce');
      expect(back.searchParams.get('error')).toBe('failed');
      // Only the first callback of a transaction counts.
      const once = await start('/v1/auth/apple/start', 'android');
      await appleCallback(once, 'y');
      expect((await appleCallback(once, 'y')).searchParams.get('error')).toBe(
        'failed',
      );
    });

    it('completes without a stored credential when Apple returns no refresh token', async () => {
      const sub = `a-${randomUUID()}`;
      const s = await start('/v1/auth/apple/start', 'android');
      const code = `code-${randomUUID()}`;
      apple.register(code, TEST_APPLE_SERVICE_ID, {
        idToken: await issuer.appleIdToken({
          sub,
          aud: TEST_APPLE_SERVICE_ID,
          nonce: s.nonce,
        }),
        refreshToken: null,
      });
      const res = await http()
        .post('/v1/auth/apple/callback')
        .type('form')
        .send({ code, state: s.transactionId })
        .expect(303);
      const completionCode = new URL(
        res.headers.location as string,
      ).searchParams.get('code');
      const tokens = (
        await http()
          .post('/v1/auth/complete')
          .send({ ...proofOf(s), completionCode })
          .expect(200)
      ).body as Tokens;
      expect(
        (await identityRows(tokens.user.id))[0]?.revocation_credential,
      ).toBeNull();
    });

    it('accepts only one of two concurrent callbacks for a transaction', async () => {
      const s = await start('/v1/auth/apple/start', 'android');
      const codes = [`code-${randomUUID()}`, `code-${randomUUID()}`];
      for (const code of codes) {
        apple.register(code, TEST_APPLE_SERVICE_ID, {
          idToken: await issuer.appleIdToken({
            sub: 'race',
            aud: TEST_APPLE_SERVICE_ID,
            nonce: s.nonce,
          }),
          refreshToken: null,
        });
      }
      const results = await Promise.all(
        codes.map((code) =>
          http()
            .post('/v1/auth/apple/callback')
            .type('form')
            .send({ code, state: s.transactionId }),
        ),
      );
      const params = results.map(
        (r) => new URL(r.headers.location as string).searchParams,
      );
      expect(params.filter((p) => p.has('code'))).toHaveLength(1);
      expect(params.filter((p) => p.get('error') === 'failed')).toHaveLength(1);
    });

    it('rate-limits callbacks per IP bucket and still returns to the app', async () => {
      await resetIpBucket();
      const last = [];
      for (let i = 0; i < 11; i += 1) {
        last.push(
          await http()
            .post('/v1/auth/apple/callback')
            .type('form')
            .send({ code: 'c', state: randomUUID() })
            .expect(303),
        );
      }
      expect(
        new URL(last[10]?.headers.location as string).searchParams.get('error'),
      ).toBe('failed');
      await resetIpBucket();
    });

    it('rejects unknown callback fields', async () => {
      await http()
        .post('/v1/auth/apple/callback')
        .type('form')
        .send({ code: 'c', state: randomUUID(), injected: 'x' })
        .expect(400);
    });
  });

  describe('linking', () => {
    it('links Apple to a Google account with fresh proofs of both, without revoking sessions', async () => {
      const googleSub = `g-${randomUUID()}`;
      const appleSub = `a-${randomUUID()}`;
      const tokens = await googleSignIn(googleSub);
      const res = await linkAppleOnIos(tokens, googleSub, appleSub);
      expect(res.status).toBe(200);
      expect(
        res.body.identities.map((i: { provider: string }) => i.provider),
      ).toEqual(['google', 'apple']);
      await http().get('/v1/me').set(bearer(tokens.accessToken)).expect(200);
      // Either identity now resolves the same account.
      expect((await appleIosSignIn(appleSub)).user.id).toBe(tokens.user.id);
      // A second link of the same provider is refused.
      const again = await linkAppleOnIos(
        tokens,
        googleSub,
        `a-${randomUUID()}`,
      );
      expect(again.status).toBe(409);
      expect(again.body.code).toBe('PROVIDER_ALREADY_LINKED');
    });

    it('links Google to an Apple account through the Android browser proof', async () => {
      const appleSub = `a-${randomUUID()}`;
      const googleSub = `g-${randomUUID()}`;
      const tokens = await appleIosSignIn(appleSub);
      const s = await start(
        '/v1/me/identities/google/start',
        'android',
        { action: 'link' },
        tokens.accessToken,
      );
      expect(s.authorizationUrl).toContain('appleid.apple.com');
      const code = (await appleCallback(s, appleSub)).searchParams.get('code');
      const res = await http()
        .post('/v1/me/identities/google/link')
        .set(bearer(tokens.accessToken))
        .send({
          ...proofOf(s),
          completionCode: code,
          proofs: {
            google: { idToken: await googleToken(googleSub, s.nonce) },
          },
        })
        .expect(200);
      expect(res.body.identities).toHaveLength(2);
    });

    it('refuses an identity that belongs to another account (never merges)', async () => {
      const appleSub = `a-${randomUUID()}`;
      await appleIosSignIn(appleSub);
      const googleSub = `g-${randomUUID()}`;
      const tokens = await googleSignIn(googleSub);
      const res = await linkAppleOnIos(tokens, googleSub, appleSub);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('IDENTITY_ALREADY_LINKED');
      expect(await identityRows(tokens.user.id)).toHaveLength(1);
    });

    it('requires a current proof of this account, fresh proofs and the own transaction', async () => {
      const googleSub = `g-${randomUUID()}`;
      const tokens = await googleSignIn(googleSub);

      // Current proof of a different Google account.
      const foreign = await linkAppleOnIos(
        tokens,
        `g-${randomUUID()}`,
        `a-${randomUUID()}`,
      );
      expect(foreign.status).toBe(401);

      // Missing proof of the current provider.
      const s1 = await start(
        '/v1/me/identities/apple/start',
        'ios',
        { action: 'link' },
        tokens.accessToken,
      );
      await http()
        .post('/v1/me/identities/apple/link')
        .set(bearer(tokens.accessToken))
        .send({
          ...proofOf(s1),
          proofs: { apple: await appleNative(`a-${randomUUID()}`, s1.nonce) },
        })
        .expect(401);

      // Proofs older than five minutes.
      const s2 = await start(
        '/v1/me/identities/apple/start',
        'ios',
        { action: 'link' },
        tokens.accessToken,
      );
      const proofs = {
        google: { idToken: await googleToken(googleSub, s2.nonce) },
        apple: await appleNative(`a-${randomUUID()}`, s2.nonce),
      };
      skewMs = 6 * 60 * 1000;
      await http()
        .post('/v1/me/identities/apple/link')
        .set(bearer(tokens.accessToken))
        .send({ ...proofOf(s2), proofs })
        .expect(401);
      skewMs = 0;

      // Another user's link transaction.
      const other = await googleSignIn(`g-${randomUUID()}`);
      const s3 = await start(
        '/v1/me/identities/apple/start',
        'ios',
        { action: 'link' },
        other.accessToken,
      );
      const stolen = await http()
        .post('/v1/me/identities/apple/link')
        .set(bearer(tokens.accessToken))
        .send({
          ...proofOf(s3),
          proofs: {
            google: { idToken: await googleToken(googleSub, s3.nonce) },
            apple: await appleNative(`a-${randomUUID()}`, s3.nonce),
          },
        })
        .expect(400);
      expect(stolen.body.code).toBe('AUTH_TRANSACTION_INVALID');
      expect(await identityRows(tokens.user.id)).toHaveLength(1);
    });

    it('allows five linking/unlinking attempts per hour per user', async () => {
      const tokens = await googleSignIn(`g-${randomUUID()}`);
      for (let i = 0; i < 6; i += 1) {
        const s = await start(
          '/v1/me/identities/apple/start',
          'ios',
          { action: 'link' },
          tokens.accessToken,
        );
        await pool.query(
          "DELETE FROM auth_throttle_buckets WHERE bucket LIKE 'signin:%'",
        );
        const res = await http()
          .post('/v1/me/identities/apple/link')
          .set(bearer(tokens.accessToken))
          .send(proofOf(s));
        expect(res.status).toBe(i < 5 ? 401 : 429);
      }
    });

    it('requires authentication and a valid action', async () => {
      await http().post('/v1/me/identities/apple/start').send({}).expect(401);
      const tokens = await googleSignIn(`g-${randomUUID()}`);
      const { challenge } = pkce();
      await http()
        .post('/v1/me/identities/apple/start')
        .set(bearer(tokens.accessToken))
        .send({
          installationId: randomUUID(),
          platform: 'ios',
          codeChallenge: challenge,
          action: 'merge',
        })
        .expect(400);
      await http()
        .post('/v1/me/identities/facebook/start')
        .set(bearer(tokens.accessToken))
        .send({
          installationId: randomUUID(),
          platform: 'ios',
          codeChallenge: challenge,
          action: 'unlink',
        })
        .expect(403);
    });
  });

  describe('unlinking', () => {
    async function linkedAccount() {
      const googleSub = `g-${randomUUID()}`;
      const appleSub = `a-${randomUUID()}`;
      const tokens = await googleSignIn(googleSub);
      expect((await linkAppleOnIos(tokens, googleSub, appleSub)).status).toBe(
        200,
      );
      const second = await googleSignIn(googleSub);
      return { tokens, second, googleSub, appleSub };
    }

    async function unlink(
      tokens: Tokens,
      provider: 'google' | 'apple',
      prove: (nonce: string) => Promise<Record<string, unknown>>,
    ) {
      const s = await start(
        `/v1/me/identities/${provider}/start`,
        'ios',
        { action: 'unlink' },
        tokens.accessToken,
      );
      return http()
        .delete(`/v1/me/identities/${provider}`)
        .set(bearer(tokens.accessToken))
        .send({ ...proofOf(s), proofs: await prove(s.nonce) });
    }

    it('unlinks Apple with a Google proof, revokes the Apple grant and every session', async () => {
      const { tokens, second, googleSub, appleSub } = await linkedAccount();
      await unlink(tokens, 'apple', async (nonce) => ({
        google: { idToken: await googleToken(googleSub, nonce) },
      })).then((r) => expect(r.status).toBe(204));

      expect(
        (await identityRows(tokens.user.id)).map((r) => r.provider),
      ).toEqual(['google']);
      expect(apple.revoked).toContainEqual({
        clientId: TEST_APPLE_BUNDLE_ID,
        refreshToken: `apple-rt-${appleSub}`,
      });
      expect(
        (
          await pool.query(
            'SELECT count(*)::int AS n FROM provider_revocations',
          )
        ).rows[0].n,
      ).toBe(0);
      for (const t of [tokens, second]) {
        await http().get('/v1/me').set(bearer(t.accessToken)).expect(401);
      }
    });

    it('keeps a failed grant revocation queued with backoff', async () => {
      const { tokens, googleSub } = await linkedAccount();
      apple.failRevocations = true;
      await unlink(tokens, 'apple', async (nonce) => ({
        google: { idToken: await googleToken(googleSub, nonce) },
      })).then((r) => expect(r.status).toBe(204));
      const { rows } = await pool.query(
        'SELECT attempts, last_error, next_attempt_at > now() AS later FROM provider_revocations',
      );
      expect(rows).toEqual([
        { attempts: 1, last_error: 'http-503', later: true },
      ]);
      await pool.query('DELETE FROM provider_revocations');
    });

    it('unlinks Google with an Apple proof', async () => {
      const { tokens, appleSub } = await linkedAccount();
      await unlink(tokens, 'google', async (nonce) => ({
        apple: await appleNative(appleSub, nonce),
      })).then((r) => expect(r.status).toBe(204));
      expect(
        (await identityRows(tokens.user.id)).map((r) => r.provider),
      ).toEqual(['apple']);
    });

    it('never removes the last identity and requires a proof of the remaining one', async () => {
      const googleSub = `g-${randomUUID()}`;
      const only = await googleSignIn(googleSub);
      // Remaining provider (Apple) is not linked: no valid proof can exist.
      const last = await unlink(only, 'google', async (nonce) => ({
        apple: await appleNative(`a-${randomUUID()}`, nonce),
      }));
      expect(last.status).toBe(409);
      expect(last.body.code).toBe('LAST_IDENTITY');
      const missing = await unlink(only, 'apple', async (nonce) => ({
        google: { idToken: await googleToken(googleSub, nonce) },
      }));
      expect(missing.status).toBe(404);
      expect(missing.body.code).toBe('IDENTITY_NOT_LINKED');

      const { tokens } = await linkedAccount();
      const wrong = await unlink(tokens, 'apple', async (nonce) => ({
        google: { idToken: await googleToken(`g-${randomUUID()}`, nonce) },
      }));
      expect(wrong.status).toBe(401);
      expect(await identityRows(tokens.user.id)).toHaveLength(2);
    });
  });

  describe('Apple server notifications', () => {
    it('revokes sessions and the stored credential on consent revocation', async () => {
      const sub = `a-${randomUUID()}`;
      const tokens = await appleIosSignIn(sub);
      await http()
        .post('/v1/auth/apple/notifications')
        .send({
          payload: await issuer.appleNotification({
            aud: TEST_APPLE_BUNDLE_ID,
            type: 'email-disabled',
            sub,
          }),
        })
        .expect(200);
      await http().get('/v1/me').set(bearer(tokens.accessToken)).expect(200);

      for (let i = 0; i < 2; i += 1) {
        await http()
          .post('/v1/auth/apple/notifications')
          .send({
            payload: await issuer.appleNotification({
              aud: TEST_APPLE_SERVICE_ID,
              type: 'consent-revoked',
              sub,
            }),
          })
          .expect(200);
      }
      await http().get('/v1/me').set(bearer(tokens.accessToken)).expect(401);
      expect(
        (await identityRows(tokens.user.id))[0]?.revocation_credential,
      ).toBeNull();
      // Unknown subjects are acknowledged without effect.
      await http()
        .post('/v1/auth/apple/notifications')
        .send({
          payload: await issuer.appleNotification({
            aud: TEST_APPLE_BUNDLE_ID,
            type: 'account-delete',
            sub: 'unknown',
          }),
        })
        .expect(200);
    });

    it('rejects unsigned, foreign-audience or malformed notifications', async () => {
      const foreign = await ControlledIssuer.create();
      const payloads = [
        'not-a-jwt',
        await foreign.appleNotification({
          aud: TEST_APPLE_BUNDLE_ID,
          type: 'consent-revoked',
          sub: 's',
        }),
        await issuer.appleNotification({
          aud: 'com.other.app',
          type: 'consent-revoked',
          sub: 's',
        }),
        await issuer.appleNotification({
          aud: TEST_APPLE_BUNDLE_ID,
          type: 'x',
          sub: 's',
          rawEvents: '{not json',
        }),
        await issuer.appleNotification({
          aud: TEST_APPLE_BUNDLE_ID,
          type: 'x',
          sub: 's',
          rawEvents: { type: 'x' },
        }),
      ];
      for (const payload of payloads) {
        const res = await http()
          .post('/v1/auth/apple/notifications')
          .send({ payload })
          .expect(401);
        expect(res.body.code).toBe('PROVIDER_CREDENTIAL_INVALID');
      }
    });
  });
});
