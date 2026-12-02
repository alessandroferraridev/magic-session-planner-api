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
}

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

@Injectable()
export class ProviderTokenVerifier {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(PROVIDER_KEY_SETS) private readonly keySets: ProviderKeySets,
  ) {}

  /**
   * Verifies an OpenID Connect ID token: RS256 signature from the provider's
   * keys, issuer, audience, expiry and the transaction nonce (compared by
   * hash, constant time).
   */
  async verifyIdToken(
    provider: IdentityProviderId,
    idToken: string,
    expectedNonceHash: string,
  ): Promise<VerifiedIdentity> {
    const audience = this.audience(provider);
    let payload;
    try {
      ({ payload } = await jwtVerify(idToken, this.keySets[provider], {
        algorithms: ['RS256'],
        issuer: [...ISSUERS[provider]],
        audience,
        requiredClaims: ['sub', 'exp', 'iat', 'nonce'],
        clockTolerance: 30,
      }));
    } catch (error) {
      throw new ProviderCredentialError(
        (error as { code?: string }).code ?? 'invalid',
      );
    }
    if (
      typeof payload.nonce !== 'string' ||
      !safeEqual(sha256Hex(payload.nonce), expectedNonceHash)
    ) {
      throw new ProviderCredentialError('nonce-mismatch');
    }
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
    };
  }

  /** Same verification as verifyIdToken, as a result instead of an exception. */
  async check(
    provider: IdentityProviderId,
    idToken: string,
    expectedNonceHash: string,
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

  private audience(provider: IdentityProviderId): string {
    if (provider === 'google') {
      const id = this.config.auth.googleWebClientId;
      if (!id) throw new ProviderCredentialError('google-not-configured');
      return id;
    }
    // Apple audiences (bundle/service IDs) are configured when Apple is enabled.
    throw new ProviderCredentialError('apple-not-configured');
  }
}
