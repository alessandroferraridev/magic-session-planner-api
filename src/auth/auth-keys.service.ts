import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomUUID,
  type KeyObject,
} from 'node:crypto';
import { jwtVerify, SignJWT, type JWTPayload } from 'jose';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { randomSecret } from './auth-crypto.js';

interface LoadedKey {
  kid: string;
  privateKey: KeyObject;
  publicKey: KeyObject;
}

export interface AccessTokenClaims {
  userId: string;
  sessionId: string;
}

const ALG = 'RS256';

/**
 * Application JWT keys (authentication.md "Application sessions"). The first
 * configured key signs; every configured key verifies, which allows rotation
 * with a previous key kept for 24 hours. Local/test runs without configured
 * keys get an ephemeral key; staging/production configuration requires keys.
 */
@Injectable()
export class AuthKeysService implements OnModuleInit {
  private readonly logger = new Logger(AuthKeysService.name);
  private keys: LoadedKey[] = [];
  private hashKeyValue = '';

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  onModuleInit(): void {
    const configured = this.config.auth.jwtPrivateKeys;
    if (configured) {
      this.keys = configured.map((k) => {
        const privateKey = createPrivateKey(k.privateKeyPem);
        if (privateKey.asymmetricKeyType !== 'rsa') {
          throw new Error(`JWT key ${k.kid} must be an RSA key`);
        }
        return {
          kid: k.kid,
          privateKey,
          publicKey: createPublicKey(privateKey),
        };
      });
    } else {
      const { privateKey, publicKey } = generateKeyPairSync('rsa', {
        modulusLength: 2048,
      });
      this.keys = [{ kid: `ephemeral-${randomUUID()}`, privateKey, publicKey }];
      this.logger.warn(
        'Using an ephemeral JWT signing key (AUTH_JWT_PRIVATE_KEYS not set)',
      );
    }
    this.hashKeyValue = this.config.auth.hashKey ?? randomSecret();
  }

  /** HMAC key for installation and IP buckets. */
  get hashKey(): string {
    return this.hashKeyValue;
  }

  async signAccessToken(
    claims: AccessTokenClaims,
    nowSeconds: number,
    ttlSeconds: number,
  ): Promise<string> {
    const [signing] = this.keys;
    if (!signing) throw new Error('No JWT signing key loaded');
    return new SignJWT({ sid: claims.sessionId })
      .setProtectedHeader({ alg: ALG, kid: signing.kid, typ: 'JWT' })
      .setSubject(claims.userId)
      .setIssuer(this.config.auth.jwtIssuer)
      .setAudience(this.config.auth.jwtAudience)
      .setIssuedAt(nowSeconds)
      .setExpirationTime(nowSeconds + ttlSeconds)
      .setJti(randomUUID())
      .sign(signing.privateKey);
  }

  /** Verifies signature, algorithm, kid, issuer, audience and expiry; null if invalid. */
  async verifyAccessToken(
    token: string,
  ): Promise<(AccessTokenClaims & JWTPayload) | null> {
    try {
      const { payload } = await jwtVerify(
        token,
        (header) => {
          const key = this.keys.find((k) => k.kid === header.kid);
          if (!key) throw new Error('unknown kid');
          return key.publicKey;
        },
        {
          algorithms: [ALG],
          issuer: this.config.auth.jwtIssuer,
          audience: this.config.auth.jwtAudience,
          requiredClaims: ['sub', 'sid', 'exp', 'iat'],
        },
      );
      if (typeof payload.sub !== 'string' || typeof payload.sid !== 'string')
        return null;
      return { ...payload, userId: payload.sub, sessionId: payload.sid };
    } catch {
      return null;
    }
  }
}
