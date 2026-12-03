import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ApiException, ErrorCode } from '../common/errors/api-error.js';
import type { Sql, TransactionRunner } from '../commands/command-store.js';
import { typeormTransactionRunner } from '../commands/typeorm-transaction.js';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { DatabaseConnection } from '../database/database-connection.js';
import { APPLE_CLIENT, type AppleClient } from './apple-client.js';
import { keyedHash, s256, safeEqual } from './auth-crypto.js';
import { AuthKeysService } from './auth-keys.service.js';
import * as store from './auth-store.js';
import { AUTH_CLOCK } from './auth-clock.js';
import { encryptCredential } from './credential-cipher.js';
import type { IdentityProviderId } from './identity-providers.js';
import {
  ProviderTokenVerifier,
  type VerifiedIdentity,
} from './provider-token-verifier.js';
import { hit, type ThrottleRule } from './throttle.js';

/** Linking, unlinking (and deletion) need proofs issued within five minutes. */
export const FRESH_PROOF_MS = 5 * 60 * 1000;

export const otherProvider = (p: IdentityProviderId): IdentityProviderId =>
  p === 'google' ? 'apple' : 'google';

/** Providers whose fresh proof a transaction requires. */
export function requiredProofs(
  action: store.TransactionAction,
  provider: IdentityProviderId,
): IdentityProviderId[] {
  // Sign-in and deletion prove the named provider itself.
  if (action === 'sign-in' || action === 'delete') return [provider];
  if (action === 'link') return [otherProvider(provider), provider];
  return [otherProvider(provider)];
}

export interface TransactionProofInput {
  transactionId: string;
  installationId: string;
  codeVerifier: string;
}

export interface ProofInput {
  idToken?: string;
  authorizationCode?: string;
  completionCode?: string;
}

export interface ProvenIdentity extends VerifiedIdentity {
  /** Encrypted Apple revocation credential, when one was obtained. */
  credential: Buffer | null;
}

const transactionInvalid = () =>
  new ApiException(
    ErrorCode.AUTH_TRANSACTION_INVALID,
    HttpStatus.BAD_REQUEST,
    'The sign-in attempt expired or was already used; start again',
  );

export const credentialInvalid = () =>
  new ApiException(
    ErrorCode.PROVIDER_CREDENTIAL_INVALID,
    HttpStatus.UNAUTHORIZED,
    'The sign-in credential could not be verified',
  );

export function rateLimited(retryAfterSeconds: number): ApiException {
  const error = new ApiException(
    ErrorCode.RATE_LIMITED,
    HttpStatus.TOO_MANY_REQUESTS,
    'Too many requests',
  );
  (error as ApiException & { retryAfterSeconds?: number }).retryAfterSeconds =
    retryAfterSeconds;
  return error;
}

/**
 * Single-use transactions and provider proofs shared by sign-in, browser
 * completion, linking and unlinking (authentication.md "Transactions,
 * callbacks, and abuse prevention").
 */
@Injectable()
export class AuthProofsService {
  private readonly logger = new Logger(AuthProofsService.name);

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly database: DatabaseConnection,
    private readonly keys: AuthKeysService,
    private readonly verifier: ProviderTokenVerifier,
    @Inject(APPLE_CLIENT) private readonly apple: AppleClient,
    @Inject(AUTH_CLOCK) private readonly clock: () => Date,
  ) {}

  async transaction(): Promise<TransactionRunner> {
    return typeormTransactionRunner(await this.database.ensureInitialized());
  }

  hash(value: string): string {
    return keyedHash(this.keys.hashKey, value);
  }

  installationHash(installationId: string): string {
    return this.hash(`installation:${installationId}`);
  }

  completionHash(code: string): string {
    return this.hash(`completion:${code}`);
  }

  async throttle(tx: Sql, buckets: string[], rule: ThrottleRule) {
    const now = this.clock();
    for (const bucket of buckets) {
      const result = await hit(tx, bucket, rule, now);
      if (!result.allowed) throw rateLimited(result.retryAfterSeconds);
    }
  }

  /**
   * Consumes the transaction (any attempt uses it up, committed even when
   * the attempt then fails) after the throttles, and checks that it belongs
   * to this installation/verifier, action, provider and actor.
   */
  async redeem(
    input: TransactionProofInput,
    expected: {
      action: store.TransactionAction;
      provider: IdentityProviderId;
      actorUserId: string | null;
    },
    throttle: { buckets: string[]; rule: ThrottleRule },
  ): Promise<store.AuthTransactionRow> {
    const installationHash = this.installationHash(input.installationId);
    const transaction = await this.transaction();
    const record = await transaction(async (tx) => {
      await this.throttle(tx, throttle.buckets, throttle.rule);
      return store.consumeTransaction(tx, input.transactionId, this.clock());
    });
    if (
      !record ||
      record.consumed_at !== null ||
      record.action !== expected.action ||
      record.provider !== expected.provider ||
      record.actor_user_id !== expected.actorUserId ||
      new Date(record.expires_at) <= this.clock() ||
      !safeEqual(record.installation_hash, installationHash) ||
      !safeEqual(record.challenge_hash, s256(input.codeVerifier))
    ) {
      throw transactionInvalid();
    }
    return record;
  }

  /**
   * Proof of one provider identity for a redeemed transaction: a browser
   * verification (with its completion code) or a native ID token carrying
   * the transaction nonce. With `needCredential`, Apple native proofs also
   * exchange the authorization code for a revocation credential.
   */
  async prove(
    record: store.AuthTransactionRow,
    provider: IdentityProviderId,
    proof: ProofInput,
    options: { freshWithinMs?: number; needCredential?: boolean } = {},
  ): Promise<ProvenIdentity> {
    const now = this.clock();
    const fresh = (issuedAtMs: number) =>
      options.freshWithinMs === undefined ||
      issuedAtMs >= now.getTime() - options.freshWithinMs;

    if (record.verified_provider === provider) {
      if (
        !proof.completionCode ||
        !record.completion_code_hash ||
        !record.completion_expires_at ||
        new Date(record.completion_expires_at) <= now ||
        !safeEqual(
          record.completion_code_hash,
          this.completionHash(proof.completionCode),
        ) ||
        !fresh(new Date(record.verified_at as Date).getTime())
      ) {
        this.reject(provider, 'completion-invalid');
      }
      return {
        provider,
        issuer: record.verified_issuer as string,
        subject: record.verified_subject as string,
        issuedAt: Math.floor(
          new Date(record.verified_at as Date).getTime() / 1000,
        ),
        credential: record.provider_credential,
      };
    }

    if (!proof.idToken) this.reject(provider, 'missing-proof');
    const verified = await this.verifier.check(
      provider,
      proof.idToken as string,
      record.nonce_hash,
    );
    if (!verified.ok) this.reject(provider, verified.reason);
    const identity = (verified as { identity: VerifiedIdentity }).identity;
    if (!fresh(identity.issuedAt * 1000)) this.reject(provider, 'stale-proof');

    let credential: Buffer | null = null;
    if (provider === 'apple' && options.needCredential) {
      credential = await this.appleNativeCredential(
        identity.subject,
        proof.authorizationCode,
      );
    }
    return { ...identity, credential };
  }

  /** Apple on iOS: authorization code → refresh token bound to the same subject. */
  private async appleNativeCredential(
    subject: string,
    code: string | undefined,
  ): Promise<Buffer> {
    const apple = this.config.auth.apple;
    const key = this.config.auth.credentialKey;
    if (!code || !apple || !key)
      this.reject('apple', 'missing-authorization-code');
    try {
      const response = await this.apple.exchangeCode({
        code: code as string,
        clientId: (apple as { bundleId: string }).bundleId,
      });
      const tokenSubject = await this.verifier.verifyAppleTokenSubject(
        response.idToken,
        (apple as { bundleId: string }).bundleId,
      );
      if (tokenSubject !== subject || !response.refreshToken) {
        this.reject('apple', 'code-subject-mismatch');
      }
      return encryptCredential(key as Buffer, {
        clientId: (apple as { bundleId: string }).bundleId,
        refreshToken: response.refreshToken as string,
      });
    } catch (error) {
      if (error instanceof ApiException) throw error;
      this.reject('apple', 'code-exchange-failed');
    }
  }

  private reject(provider: IdentityProviderId, reason: string): never {
    this.logger.warn({ provider, reason }, 'Provider credential rejected');
    throw credentialInvalid();
  }
}
