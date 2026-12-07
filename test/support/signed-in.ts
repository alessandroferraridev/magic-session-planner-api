import type { NestExpressApplication } from '@nestjs/platform-express';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { CURRENT_POLICY_VERSION } from '../../src/auth/profile-rules.js';
import type { ControlledIssuer } from './controlled-issuer.js';

export interface TestUser {
  id: string;
  installationId: string;
  accessToken: string;
  auth: { Authorization: string };
}

/**
 * Real native sign-in against the controlled issuer (start → ID token with
 * the nonce → exchange), optionally followed by onboarding.
 */
export async function signIn(
  app: NestExpressApplication,
  issuer: ControlledIssuer,
  options: {
    sub?: string;
    displayName?: string | null;
    installationId?: string;
    platform?: 'android' | 'ios' | 'web';
  } = {},
): Promise<TestUser> {
  const http = () => request(app.getHttpServer());
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const installationId = options.installationId ?? randomUUID();
  const start = await http()
    .post('/v1/auth/google/start')
    .send({
      installationId,
      platform: options.platform ?? 'android',
      codeChallenge: challenge,
    })
    .expect(200);
  const idToken = await issuer.googleIdToken({
    sub: options.sub ?? `g-${randomUUID()}`,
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
  const accessToken = res.body.accessToken as string;
  const auth = { Authorization: `Bearer ${accessToken}` };
  if (options.displayName !== null) {
    await http()
      .patch('/v1/me')
      .set(auth)
      .send({
        displayName: options.displayName ?? 'Jace',
        adultDeclaration: true,
        acceptPolicyVersion: CURRENT_POLICY_VERSION,
      })
      .expect(200);
  }
  return {
    id: res.body.user.id as string,
    installationId,
    accessToken,
    auth,
  };
}
