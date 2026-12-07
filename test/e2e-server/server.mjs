// Device E2E server: the compiled API (dist/) with controlled Google/Apple
// issuer keys injected through dependency injection, plus a test-only route
// that signs ID tokens for a transaction nonce.
//
// Lives under test/: it is never compiled into dist/ nor bundled for Vercel,
// and no configuration variable can enable it. It refuses to start unless
// APP_ENV=test. Usage (after `npm run build` and migrations):
//   APP_ENV=test DATABASE_URL=... node test/e2e-server/server.mjs
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Controller, Module, Post, Req } from '@nestjs/common';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createApp } from '../../dist/app.setup.js';
import { loadConfig } from '../../dist/config/app-config.js';
import { PROVIDER_KEY_SETS } from '../../dist/auth/provider-token-verifier.js';
import { GEOCODER } from '../../dist/places/geocoder.js';
import { THROTTLE_RULES } from '../../dist/auth/throttle.js';
import { e2eGeocoder } from './e2e-geocoder.mjs';

if (process.env.APP_ENV !== 'test') {
  console.error('The E2E server only runs with APP_ENV=test');
  process.exit(1);
}

// Device and web E2E runs sign in many times from one address (several
// flows, two accounts, sign-out and back). Only this test server widens the
// sign-in limit; the deployed rules and their tests are unchanged.
Object.assign(THROTTLE_RULES.signIn, { limit: 1000 });

const E2E_GOOGLE_CLIENT_ID = 'e2e-web-client.apps.googleusercontent.com';
const config = loadConfig({
  GOOGLE_WEB_CLIENT_ID: E2E_GOOGLE_CLIENT_ID,
  ...process.env,
});

const { privateKey, publicKey } = await generateKeyPair('RS256', {
  extractable: true,
});
const kid = `e2e-${randomUUID()}`;
const keySet = createLocalJWKSet({
  keys: [{ ...(await exportJWK(publicKey)), kid, alg: 'RS256', use: 'sig' }],
});

/**
 * POST /v1/e2e/google-id-token {nonce, subject?} → {idToken}. Stands in for
 * Android Credential Manager in e2e builds: the token is verified by the
 * real verifier (signature, issuer, audience, expiry, nonce).
 */
class E2eTokenController {
  async googleIdToken(request) {
    const body = request.body;
    const nonce = typeof body?.nonce === 'string' ? body.nonce : '';
    const subject =
      typeof body?.subject === 'string' && body.subject
        ? body.subject
        : 'e2e-player';
    const now = Math.floor(Date.now() / 1000);
    const idToken = await new SignJWT({ nonce, email: 'e2e@example.test' })
      .setProtectedHeader({ alg: 'RS256', kid, typ: 'JWT' })
      .setIssuer('https://accounts.google.com')
      .setAudience(config.auth.googleWebClientId ?? E2E_GOOGLE_CLIENT_ID)
      .setSubject(subject)
      .setIssuedAt(now)
      .setExpirationTime(now + 600)
      .sign(privateKey);
    return { idToken };
  }
}
// Decorators applied as functions (plain JavaScript, no transpilation).
// Req, not Body: the payload is read as-is (no DTO metadata in plain JS).
Req()(E2eTokenController.prototype, 'googleIdToken', 0);
Post('google-id-token')(
  E2eTokenController.prototype,
  'googleIdToken',
  Object.getOwnPropertyDescriptor(E2eTokenController.prototype, 'googleIdToken'),
);
Controller('e2e')(E2eTokenController);

class E2eModule {}
Module({ controllers: [E2eTokenController] })(E2eModule);

const app = await createApp(config, {
  imports: [E2eModule],
  auth: {
    providers: [
      { provide: PROVIDER_KEY_SETS, useValue: { google: keySet, apple: keySet } },
    ],
  },
  // Fixture addresses/cities instead of Geoapify (no key, no network).
  places: { providers: [{ provide: GEOCODER, useValue: e2eGeocoder }] },
});
await app.listen(config.port, '0.0.0.0');
console.log(`E2E API listening on ${config.port} (controlled issuer)`);
