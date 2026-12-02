import { randomUUID } from 'node:crypto';
import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  SignJWT,
  type CryptoKey,
} from 'jose';
import {
  PROVIDER_KEY_SETS,
  type ProviderKeySets,
} from '../../src/auth/provider-token-verifier.js';

export const TEST_GOOGLE_CLIENT_ID =
  'test-web-client.apps.googleusercontent.com';

/**
 * Deterministic stand-in for Google's signing keys (testing-strategy.md
 * "controlled issuer keys make credentials deterministic without disabling
 * validation"). Injected through DI only; production configuration cannot
 * select it.
 */
export class ControlledIssuer {
  private constructor(
    private readonly privateKey: CryptoKey,
    readonly kid: string,
    readonly keySets: ProviderKeySets,
  ) {}

  static async create(): Promise<ControlledIssuer> {
    const { privateKey, publicKey } = await generateKeyPair('RS256', {
      extractable: true,
    });
    const kid = `controlled-${randomUUID()}`;
    const jwk = {
      ...(await exportJWK(publicKey)),
      kid,
      alg: 'RS256',
      use: 'sig',
    };
    const jwks = createLocalJWKSet({ keys: [jwk] });
    return new ControlledIssuer(privateKey, kid, { google: jwks, apple: jwks });
  }

  /** Provider override for AppModule options. */
  get provider() {
    return { provide: PROVIDER_KEY_SETS, useValue: this.keySets };
  }

  async googleIdToken(claims: {
    sub: string;
    nonce?: string;
    aud?: string;
    iss?: string;
    expiresInSeconds?: number;
    signWith?: CryptoKey;
    kid?: string;
  }): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const payload: Record<string, unknown> = {
      email: 'player@example.com',
      email_verified: true,
      name: 'Should Not Be Stored',
    };
    if (claims.nonce !== undefined) payload.nonce = claims.nonce;
    return new SignJWT(payload)
      .setProtectedHeader({
        alg: 'RS256',
        kid: claims.kid ?? this.kid,
        typ: 'JWT',
      })
      .setIssuer(claims.iss ?? 'https://accounts.google.com')
      .setAudience(claims.aud ?? TEST_GOOGLE_CLIENT_ID)
      .setSubject(claims.sub)
      .setIssuedAt(now)
      .setExpirationTime(now + (claims.expiresInSeconds ?? 3600))
      .sign(claims.signWith ?? this.privateKey);
  }

  /** Apple ID token (native: App ID audience; browser: Services ID audience). */
  async appleIdToken(claims: {
    sub: string;
    aud: string;
    nonce?: string;
    issuedAtOffsetSeconds?: number;
    signWith?: CryptoKey;
  }): Promise<string> {
    const now =
      Math.floor(Date.now() / 1000) + (claims.issuedAtOffsetSeconds ?? 0);
    const payload: Record<string, unknown> = {
      email: 'relay@privaterelay.appleid.com',
      is_private_email: true,
    };
    if (claims.nonce !== undefined) payload.nonce = claims.nonce;
    return new SignJWT(payload)
      .setProtectedHeader({ alg: 'RS256', kid: this.kid })
      .setIssuer('https://appleid.apple.com')
      .setAudience(claims.aud)
      .setSubject(claims.sub)
      .setIssuedAt(now)
      .setExpirationTime(now + 600)
      .sign(claims.signWith ?? this.privateKey);
  }

  /** Apple server-to-server notification payload. */
  async appleNotification(input: {
    aud: string;
    type: string;
    sub: string;
    signWith?: CryptoKey;
    rawEvents?: unknown;
  }): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({
      events:
        input.rawEvents ??
        JSON.stringify({
          type: input.type,
          sub: input.sub,
          event_time: now * 1000,
        }),
    })
      .setProtectedHeader({ alg: 'RS256', kid: this.kid })
      .setIssuer('https://appleid.apple.com')
      .setAudience(input.aud)
      .setIssuedAt(now)
      .setJti(randomUUID())
      .sign(input.signWith ?? this.privateKey);
  }
}
