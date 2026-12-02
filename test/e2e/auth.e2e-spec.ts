import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals';
import { Controller, Get, Module } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { generateKeyPair } from 'jose';
import pg from 'pg';
import request from 'supertest';
import {
  Authenticated,
  CurrentAuth,
  type AuthContext,
} from '../../src/auth/auth.guard.js';
import { CURRENT_POLICY_VERSION } from '../../src/auth/profile-rules.js';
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

/** A product route: requires completed onboarding. */
@Controller('auth-probe')
@Authenticated()
class ProductProbeController {
  @Get()
  get(@CurrentAuth() auth: AuthContext) {
    return { userId: auth.userId };
  }
}

const b64url = (b: Buffer) => b.toString('base64url');
function pkce() {
  const verifier = b64url(randomBytes(32));
  return {
    verifier,
    challenge: createHash('sha256').update(verifier).digest('base64url'),
  };
}

describe('authentication over HTTP (controlled Google issuer, real PostGIS)', () => {
  let db: TestDatabase;
  let app: NestExpressApplication;
  let pool: pg.Pool;
  let issuer: ControlledIssuer;
  const http = () => request(app.getHttpServer());

  /** Full native sign-in: start, provider ID token with the nonce, exchange. */
  async function signIn(sub: string, installationId = randomUUID()) {
    const { verifier, challenge } = pkce();
    const start = await http()
      .post('/v1/auth/google/start')
      .send({ installationId, platform: 'android', codeChallenge: challenge })
      .expect(200);
    const idToken = await issuer.googleIdToken({
      sub,
      nonce: start.body.nonce,
    });
    const res = await http()
      .post('/v1/auth/google/exchange')
      .send({
        transactionId: start.body.transactionId,
        codeVerifier: verifier,
        installationId,
        idToken,
      })
      .expect(200);
    return res.body as {
      accessToken: string;
      refreshToken: string;
      user: { id: string; onboardingComplete: boolean };
    };
  }

  async function onboard(accessToken: string) {
    return http()
      .patch('/v1/me')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        displayName: 'Jace',
        adultDeclaration: true,
        acceptPolicyVersion: CURRENT_POLICY_VERSION,
      })
      .expect(200);
  }

  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

  beforeAll(async () => {
    db = await createTestDatabase();
    const config = testConfig(db.url, {
      GOOGLE_WEB_CLIENT_ID: TEST_GOOGLE_CLIENT_ID,
    });
    await migrate(db.url, config);
    pool = new pg.Pool({ connectionString: db.url, max: 2 });
    issuer = await ControlledIssuer.create();
    @Module({ controllers: [ProductProbeController] })
    class ProbeModule {}
    app = await startTestApp(config, {
      auth: { providers: [issuer.provider] },
      imports: [ProbeModule],
    });
  });

  // All test traffic shares one IP: start every case with empty throttle buckets.
  beforeEach(async () => {
    await pool.query('DELETE FROM auth_throttle_buckets');
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await db?.drop();
  });

  it('creates an account on first sign-in and stores no provider profile data', async () => {
    const sub = `g-${randomUUID()}`;
    const tokens = await signIn(sub);
    expect(tokens.user.onboardingComplete).toBe(false);
    expect(tokens.refreshToken).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const me = await http()
      .get('/v1/me')
      .set(bearer(tokens.accessToken))
      .expect(200);
    expect(me.body).toMatchObject({
      id: tokens.user.id,
      displayName: null,
      onboardingComplete: false,
    });
    expect(me.headers['cache-control']).toBe('no-store');

    const stored = await pool.query(
      `SELECT row_to_json(u)::text AS u, row_to_json(i)::text AS i
         FROM users u JOIN auth_identities i ON i.user_id = u.id WHERE u.id = $1`,
      [tokens.user.id],
    );
    const dump = JSON.stringify(stored.rows);
    expect(dump).toContain(sub);
    expect(dump).not.toMatch(/player@example\.com|Should Not Be Stored/);
    const secrets = await pool.query('SELECT token_hash FROM refresh_tokens');
    expect(JSON.stringify(secrets.rows)).not.toContain(tokens.refreshToken);
  });

  it('resolves a returning sign-in to the same account', async () => {
    const sub = `g-${randomUUID()}`;
    const first = await signIn(sub);
    const second = await signIn(sub);
    expect(second.user.id).toBe(first.user.id);
  });

  it('gates product routes on the 18+ declaration, policy and display name', async () => {
    const tokens = await signIn(`g-${randomUUID()}`);
    const blocked = await http()
      .get('/v1/auth-probe')
      .set(bearer(tokens.accessToken))
      .expect(403);
    expect(blocked.body.code).toBe('ONBOARDING_REQUIRED');

    const auth = bearer(tokens.accessToken);
    expect(
      (
        await http()
          .patch('/v1/me')
          .set(auth)
          .send({ displayName: 'A' })
          .expect(400)
      ).body.fieldErrors,
    ).toEqual([{ field: 'displayName', constraints: ['length'] }]);
    expect(
      (
        await http()
          .patch('/v1/me')
          .set(auth)
          .send({ displayName: 'Site Admin' })
          .expect(422)
      ).body.code,
    ).toBe('CONTENT_NOT_ALLOWED');
    expect(
      (
        await http()
          .patch('/v1/me')
          .set(auth)
          .send({ acceptPolicyVersion: '2020-01-01' })
          .expect(409)
      ).body.code,
    ).toBe('POLICY_VERSION_OUTDATED');
    await http()
      .patch('/v1/me')
      .set(auth)
      .send({ adultDeclaration: false })
      .expect(400);
    await http()
      .patch('/v1/me')
      .set(auth)
      .send({ userId: 'someone-else' })
      .expect(400);

    // Partial progress does not complete onboarding.
    const partial = await http()
      .patch('/v1/me')
      .set(auth)
      .send({ displayName: '  Liliana  ', preferredLocale: 'it' })
      .expect(200);
    expect(partial.body).toMatchObject({
      displayName: 'Liliana',
      preferredLocale: 'it',
      onboardingComplete: false,
    });

    const done = await http()
      .patch('/v1/me')
      .set(auth)
      .send({
        adultDeclaration: true,
        acceptPolicyVersion: CURRENT_POLICY_VERSION,
      })
      .expect(200);
    expect(done.body).toMatchObject({
      adultDeclared: true,
      policyVersion: CURRENT_POLICY_VERSION,
      onboardingComplete: true,
    });
    expect(
      (await http().get('/v1/auth-probe').set(auth).expect(200)).body.userId,
    ).toBe(tokens.user.id);
  });

  describe('transaction and credential checks', () => {
    async function started(installationId = randomUUID()) {
      const { verifier, challenge } = pkce();
      const start = await http()
        .post('/v1/auth/google/start')
        .send({ installationId, platform: 'android', codeChallenge: challenge })
        .expect(200);
      return { ...start.body, verifier, installationId } as {
        transactionId: string;
        nonce: string;
        verifier: string;
        installationId: string;
      };
    }
    const exchange = (
      t: { transactionId: string; verifier: string; installationId: string },
      idToken: string,
    ) =>
      http().post('/v1/auth/google/exchange').send({
        transactionId: t.transactionId,
        codeVerifier: t.verifier,
        installationId: t.installationId,
        idToken,
      });

    it('rejects a replayed transaction', async () => {
      const t = await started();
      const idToken = await issuer.googleIdToken({
        sub: `g-${randomUUID()}`,
        nonce: t.nonce,
      });
      await exchange(t, idToken).expect(200);
      expect((await exchange(t, idToken).expect(400)).body.code).toBe(
        'AUTH_TRANSACTION_INVALID',
      );
    });

    it('rejects a wrong verifier or another installation, consuming the transaction', async () => {
      const t = await started();
      const idToken = await issuer.googleIdToken({
        sub: `g-${randomUUID()}`,
        nonce: t.nonce,
      });
      await exchange({ ...t, verifier: pkce().verifier }, idToken).expect(400);
      await exchange(t, idToken).expect(400);
      const other = await started();
      await exchange(
        { ...other, installationId: randomUUID() },
        idToken,
      ).expect(400);
    });

    it('rejects an expired transaction', async () => {
      const t = await started();
      await pool.query(
        "UPDATE auth_transactions SET expires_at = now() - interval '1 second' WHERE id = $1",
        [t.transactionId],
      );
      const idToken = await issuer.googleIdToken({
        sub: `g-${randomUUID()}`,
        nonce: t.nonce,
      });
      await exchange(t, idToken).expect(400);
    });

    const forged: [string, (nonce: string) => Promise<string>][] = [
      [
        'a different nonce',
        () => issuer.googleIdToken({ sub: 's', nonce: 'other-nonce' }),
      ],
      ['no nonce', () => issuer.googleIdToken({ sub: 's' })],
      [
        'another audience',
        (nonce) =>
          issuer.googleIdToken({
            sub: 's',
            nonce,
            aud: 'someone-else.apps.googleusercontent.com',
          }),
      ],
      [
        'another issuer',
        (nonce) =>
          issuer.googleIdToken({
            sub: 's',
            nonce,
            iss: 'https://evil.example.com',
          }),
      ],
      [
        'an expired token',
        (nonce) =>
          issuer.googleIdToken({ sub: 's', nonce, expiresInSeconds: -120 }),
      ],
      [
        'an unknown signing key',
        async (nonce) =>
          issuer.googleIdToken({
            sub: 's',
            nonce,
            signWith: (await generateKeyPair('RS256')).privateKey,
          }),
      ],
      ['garbage', async () => 'not.a.jwt'],
    ];
    it.each(forged)(
      'rejects a provider token with %s, and the transaction is spent',
      async (_name, make) => {
        const t = await started();
        const res = await exchange(t, await make(t.nonce)).expect(401);
        expect(res.body.code).toBe('PROVIDER_CREDENTIAL_INVALID');
        const valid = await issuer.googleIdToken({ sub: 's', nonce: t.nonce });
        await exchange(t, valid).expect(400);
      },
    );

    it('refuses the disabled Apple provider before any work', async () => {
      const res = await http()
        .post('/v1/auth/apple/start')
        .send({
          installationId: randomUUID(),
          platform: 'ios',
          codeChallenge: pkce().challenge,
        })
        .expect(403);
      expect(res.body.code).toBe('AUTH_PROVIDER_DISABLED');
    });

    it('throttles sign-in starts per installation with Retry-After', async () => {
      const installationId = randomUUID();
      for (let i = 0; i < 10; i += 1) await started(installationId);
      const res = await http()
        .post('/v1/auth/google/start')
        .send({
          installationId,
          platform: 'android',
          codeChallenge: pkce().challenge,
        })
        .expect(429);
      expect(res.body.code).toBe('RATE_LIMITED');
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
      await pool.query('DELETE FROM auth_throttle_buckets');
    });

    it('creates one account when the same identity signs in concurrently', async () => {
      const sub = `g-${randomUUID()}`;
      const [a, b] = await Promise.all([signIn(sub), signIn(sub)]);
      expect(a.user.id).toBe(b.user.id);
      await pool.query('DELETE FROM auth_throttle_buckets');
    });
  });

  describe('sessions', () => {
    it('rotates refresh tokens and revokes the session when one is reused', async () => {
      const tokens = await signIn(`g-${randomUUID()}`);
      const rotated = await http()
        .post('/v1/auth/refresh')
        .send({ refreshToken: tokens.refreshToken })
        .expect(200);
      expect(rotated.body.refreshToken).not.toBe(tokens.refreshToken);
      await http()
        .get('/v1/me')
        .set(bearer(rotated.body.accessToken))
        .expect(200);

      const reuse = await http()
        .post('/v1/auth/refresh')
        .send({ refreshToken: tokens.refreshToken })
        .expect(401);
      expect(reuse.body.code).toBe('REFRESH_TOKEN_INVALID');
      // The whole session is revoked: even the newest tokens stop working now.
      await http()
        .get('/v1/me')
        .set(bearer(rotated.body.accessToken))
        .expect(401);
      await http()
        .post('/v1/auth/refresh')
        .send({ refreshToken: rotated.body.refreshToken })
        .expect(401);
    });

    it('logs out immediately, without waiting for access token expiry', async () => {
      const tokens = await signIn(`g-${randomUUID()}`);
      await http()
        .post('/v1/auth/logout')
        .set(bearer(tokens.accessToken))
        .expect(204);
      await http().get('/v1/me').set(bearer(tokens.accessToken)).expect(401);
      await http()
        .post('/v1/auth/refresh')
        .send({ refreshToken: tokens.refreshToken })
        .expect(401);
    });

    it('lists devices and revokes one, or all of them', async () => {
      const sub = `g-${randomUUID()}`;
      const phone = await signIn(sub);
      const tablet = await signIn(sub);
      const list = await http()
        .get('/v1/me/auth-sessions')
        .set(bearer(phone.accessToken))
        .expect(200);
      expect(list.body.sessions).toHaveLength(2);
      expect(
        list.body.sessions.filter((s: { current: boolean }) => s.current),
      ).toHaveLength(1);
      expect(JSON.stringify(list.body)).not.toMatch(/installation/i);

      const other = list.body.sessions.find(
        (s: { current: boolean }) => !s.current,
      );
      await http()
        .delete(`/v1/me/auth-sessions/${other.id}`)
        .set(bearer(phone.accessToken))
        .expect(204);
      await http().get('/v1/me').set(bearer(tablet.accessToken)).expect(401);
      await http()
        .delete(`/v1/me/auth-sessions/${other.id}`)
        .set(bearer(phone.accessToken))
        .expect(404);

      const third = await signIn(sub);
      await http()
        .post('/v1/auth/logout-all')
        .set(bearer(phone.accessToken))
        .expect(204);
      await http().get('/v1/me').set(bearer(third.accessToken)).expect(401);
      await http().get('/v1/me').set(bearer(phone.accessToken)).expect(401);
    });

    it('cannot revoke another user’s session', async () => {
      const a = await signIn(`g-${randomUUID()}`);
      const b = await signIn(`g-${randomUUID()}`);
      const bSessions = await http()
        .get('/v1/me/auth-sessions')
        .set(bearer(b.accessToken))
        .expect(200);
      await http()
        .delete(`/v1/me/auth-sessions/${bSessions.body.sessions[0].id}`)
        .set(bearer(a.accessToken))
        .expect(404);
      await http().get('/v1/me').set(bearer(b.accessToken)).expect(200);
    });

    it('expires sessions after 30 days of inactivity', async () => {
      const tokens = await signIn(`g-${randomUUID()}`);
      await pool.query(
        "UPDATE auth_sessions SET last_used_at = now() - interval '31 days' WHERE user_id = $1",
        [tokens.user.id],
      );
      await http().get('/v1/me').set(bearer(tokens.accessToken)).expect(401);
      await http()
        .post('/v1/auth/refresh')
        .send({ refreshToken: tokens.refreshToken })
        .expect(401);
    });

    it('blocks suspended accounts immediately and on sign-in', async () => {
      const sub = `g-${randomUUID()}`;
      const tokens = await signIn(sub);
      await pool.query("UPDATE users SET status = 'suspended' WHERE id = $1", [
        tokens.user.id,
      ]);
      await http().get('/v1/me').set(bearer(tokens.accessToken)).expect(401);

      const { verifier, challenge } = pkce();
      const installationId = randomUUID();
      const start = await http()
        .post('/v1/auth/google/start')
        .send({ installationId, platform: 'android', codeChallenge: challenge })
        .expect(200);
      const res = await http()
        .post('/v1/auth/google/exchange')
        .send({
          transactionId: start.body.transactionId,
          codeVerifier: verifier,
          installationId,
          idToken: await issuer.googleIdToken({ sub, nonce: start.body.nonce }),
        })
        .expect(403);
      expect(res.body.code).toBe('ACCOUNT_UNAVAILABLE');
    });

    it('rejects missing, malformed and foreign access tokens', async () => {
      await http().get('/v1/me').expect(401);
      await http()
        .get('/v1/me')
        .set('Authorization', 'Bearer nope')
        .expect(401);
      const foreign = await issuer.googleIdToken({ sub: 'x', nonce: 'n' });
      await http().get('/v1/me').set(bearer(foreign)).expect(401);
    });

    it('lists linked identities without credentials', async () => {
      const tokens = await signIn(`g-${randomUUID()}`);
      await onboard(tokens.accessToken);
      const res = await http()
        .get('/v1/me/identities')
        .set(bearer(tokens.accessToken))
        .expect(200);
      expect(res.body.identities).toEqual([
        { provider: 'google', linkedAt: expect.any(String) },
      ]);
    });
  });

  it('documents protected operations with the bearer scheme', async () => {
    const doc = await http().get('/docs-json').expect(200);
    expect(doc.body.paths['/v1/me'].get.security).toEqual([{ bearer: [] }]);
    expect(doc.body.paths['/v1/auth/google/start']).toBeUndefined();
    expect(doc.body.paths['/v1/auth/{provider}/start'].post.operationId).toBe(
      'startSignIn',
    );
  });
});
