import { Inject, Injectable } from '@nestjs/common';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { safeEqual, sha256Hex } from './auth-crypto.js';
import {
  IDENTITY_PROVIDERS,
  type IdentityProviderId,
} from './identity-providers.js';

/** Verified, minimal provider identity. Email/name/avatar are ignored. */
export interface VerifiedIdentity {
  provider: IdentityProviderId;
  issuer: string;
  subject: string;
  /** `iat` of the verified token (seconds), for fresh-proof checks. */
  issuedAt: number;
}

/**
 * Which client obtained the credential: the native SDK (Google web client /
 * Apple App ID audience) or the Apple browser flow (Services ID audience).
 */
export type CredentialChannel = 'native' | 'browser';

/**
 * Provider public keys. Production uses the providers' published JWKS
 * (cached and rotated by jose); tests inject local key sets through this
 * token. There is no configuration switch that disables verification.
 */
export const PROVIDER_KEY_SETS = Symbol('PROVIDER_KEY_SETS');
export type ProviderKeySets = Readonly<
  Record<IdentityProviderId, JWTVerifyGetKey>
>;

export function remoteProviderKeySets(): ProviderKeySets {
  return {
    google: createRemoteJWKSet(new URL(IDENTITY_PROVIDERS.google.jwksUri)),
    apple: createRemoteJWKSet(new URL(IDENTITY_PROVIDERS.apple.jwksUri)),
  };
}

/** Accepted issuer spellings per provider. */
const ISSUERS: Readonly<Record<IdentityProviderId, readonly string[]>> = {
  google: ['https://accounts.google.com', 'accounts.google.com'],
  apple: ['https://appleid.apple.com'],
};

export class ProviderCredentialError extends Error {
  constructor(readonly reason: string) {
    super(`Provider credential rejected: ${reason}`);
    this.name = 'ProviderCredentialError';
  }
}

export interface AppleServerEvent {
  type: string;
  subject: string;
}

@Injectable()
export class ProviderTokenVerifier {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(PROVIDER_KEY_SETS) private readonly keySets: ProviderKeySets,
  ) {}

  private async verify(
    provider: IdentityProviderId,
    token: string,
    audience: string | string[],
    requiredClaims: string[],
  ) {
    try {
      const { payload } = await jwtVerify(token, this.keySets[provider], {
        algorithms: ['RS256'],
        issuer: [...ISSUERS[provider]],
        audience,
        requiredClaims,
        clockTolerance: 30,
      });
      return payload;
    } catch (error) {
      throw new ProviderCredentialError(
        (error as { code?: string }).code ?? 'invalid',
      );
    }
  }

  /**
   * Verifies an OpenID Connect ID token: RS256 signature from the provider's
   * keys, issuer, audience, expiry and the transaction nonce (compared by
   * hash, constant time).
   */
  async verifyIdToken(
    provider: IdentityProviderId,
    idToken: string,
    expectedNonceHash: string,
    channel: CredentialChannel = 'native',
  ): Promise<VerifiedIdentity> {
    const payload = await this.verify(
      provider,
      idToken,
      this.audience(provider, channel),
      ['sub', 'exp', 'iat', 'nonce'],
    );
    if (
      typeof payload.nonce !== 'string' ||
      !safeEqual(sha256Hex(payload.nonce), expectedNonceHash)
    ) {
      throw new ProviderCredentialError('nonce-mismatch');
    }
    return this.identity(provider, payload);
  }

  /**
   * Verifies the ID token Apple returns from the token endpoint for a native
   * authorization code (no nonce there); used only to bind the code's grant
   * to the already verified subject.
   */
  async verifyAppleTokenSubject(
    idToken: string,
    clientId: string,
  ): Promise<string> {
    const payload = await this.verify('apple', idToken, clientId, [
      'sub',
      'exp',
    ]);
    return this.identity('apple', payload).subject;
  }

  /**
   * Verifies an Apple server-to-server notification (signed JWT, Apple
   * issuer, our App or Services ID audience) and returns its event.
   */
  async verifyAppleNotification(
    signedPayload: string,
  ): Promise<AppleServerEvent> {
    const apple = this.config.auth.apple;
    if (!apple) throw new ProviderCredentialError('apple-not-configured');
    const payload = await this.verify(
      'apple',
      signedPayload,
      [apple.bundleId, apple.serviceId],
      ['iat', 'events'],
    );
    let events: { type?: unknown; sub?: unknown };
    try {
      events = (
        typeof payload.events === 'string'
          ? JSON.parse(payload.events)
          : payload.events
      ) as { type?: unknown; sub?: unknown };
    } catch {
      throw new ProviderCredentialError('malformed-events');
    }
    if (
      typeof events?.type !== 'string' ||
      typeof events.sub !== 'string' ||
      events.sub.length === 0
    ) {
      throw new ProviderCredentialError('malformed-events');
    }
    return { type: events.type, subject: events.sub };
  }

  /** Same verification as verifyIdToken, as a result instead of an exception. */
  async check(
    provider: IdentityProviderId,
    idToken: string,
    expectedNonceHash: string,
    channel: CredentialChannel = 'native',
  ): Promise<
    { ok: true; identity: VerifiedIdentity } | { ok: false; reason: string }
  > {
    try {
      return {
        ok: true,
        identity: await this.verifyIdToken(
          provider,
          idToken,
          expectedNonceHash,
          channel,
        ),
      };
    } catch (error) {
      return {
        ok: false,
        reason:
          error instanceof ProviderCredentialError
            ? error.reason
            : 'unexpected',
      };
    }
  }

  private identity(
    provider: IdentityProviderId,
    payload: { sub?: unknown; iss?: unknown; iat?: unknown },
  ): VerifiedIdentity {
    if (
      typeof payload.sub !== 'string' ||
      payload.sub.length === 0 ||
      typeof payload.iss !== 'string'
    ) {
      throw new ProviderCredentialError('missing-subject');
    }
    // Normalize the issuer so one account never splits across spellings.
    return {
      provider,
      issuer: ISSUERS[provider][0] as string,
      subject: payload.sub,
      issuedAt: typeof payload.iat === 'number' ? payload.iat : 0,
    };
  }

  private audience(
    provider: IdentityProviderId,
    channel: CredentialChannel,
  ): string {
    if (provider === 'google') {
      const id = this.config.auth.googleWebClientId;
      if (!id) throw new ProviderCredentialError('google-not-configured');
      return id;
    }
    const apple = this.config.auth.apple;
    if (!apple) throw new ProviderCredentialError('apple-not-configured');
    return channel === 'browser' ? apple.serviceId : apple.bundleId;
  }
}
