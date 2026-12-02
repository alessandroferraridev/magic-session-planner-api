import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ApiException, ErrorCode } from '../common/errors/api-error.js';
import type { Sql, TransactionRunner } from '../commands/command-store.js';
import { typeormTransactionRunner } from '../commands/typeorm-transaction.js';
import { DatabaseConnection } from '../database/database-connection.js';
import {
  ACCESS_TOKEN_TTL_SECONDS,
  AUTH_TRANSACTION_TTL_MS,
  keyedHash,
  randomSecret,
  s256,
  safeEqual,
  SESSION_ABSOLUTE_MS,
  SESSION_INACTIVITY_MS,
  sha256Hex,
} from './auth-crypto.js';
import { AuthKeysService } from './auth-keys.service.js';
import { AuthProvidersService } from './auth-providers.service.js';
import * as store from './auth-store.js';
import type {
  AuthExchangeRequestDto,
  AuthStartRequestDto,
  AuthStartResponseDto,
  AuthTokensDto,
} from './auth.dto.js';
import { ProviderTokenVerifier } from './provider-token-verifier.js';
import { hit, THROTTLE_RULES } from './throttle.js';

export const AUTH_CLOCK = Symbol('AUTH_CLOCK');

const unauthenticated = (code: ErrorCode, message: string) =>
  new ApiException(code, HttpStatus.UNAUTHORIZED, message);

/**
 * Sign-in, refresh rotation and logout (authentication.md). Provider
 * credentials are verified, then mapped to internal identities; the API
 * issues its own short access token and an opaque rotating refresh token.
 */
@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly database: DatabaseConnection,
    private readonly keys: AuthKeysService,
    private readonly providers: AuthProvidersService,
    private readonly verifier: ProviderTokenVerifier,
    @Inject(AUTH_CLOCK) private readonly clock: () => Date,
  ) {}

  private async transaction(): Promise<TransactionRunner> {
    return typeormTransactionRunner(await this.database.ensureInitialized());
  }

  private hash(value: string): string {
    return keyedHash(this.keys.hashKey, value);
  }

  private async throttle(
    tx: Sql,
    buckets: string[],
    rule: { limit: number; windowMs: number },
  ) {
    const now = this.clock();
    for (const bucket of buckets) {
      const result = await hit(tx, bucket, rule, now);
      if (!result.allowed) {
        const error = new ApiException(
          ErrorCode.RATE_LIMITED,
          HttpStatus.TOO_MANY_REQUESTS,
          'Too many requests',
        );
        (
          error as ApiException & { retryAfterSeconds?: number }
        ).retryAfterSeconds = result.retryAfterSeconds;
        throw error;
      }
    }
  }

  /** Creates a single-use, ten-minute sign-in transaction bound to this installation. */
  async start(
    provider: string,
    input: AuthStartRequestDto,
    ip: string,
  ): Promise<AuthStartResponseDto> {
    this.providers.requireEnabled(provider);
    const installationHash = this.hash(`installation:${input.installationId}`);
    const nonce = randomSecret();
    const now = this.clock();
    const expiresAt = new Date(now.getTime() + AUTH_TRANSACTION_TTL_MS);
    const transaction = await this.transaction();
    const transactionId = await transaction(async (tx) => {
      await this.throttle(
        tx,
        [
          `signin:inst:${installationHash}`,
          `signin:ip:${this.hash(`ip:${ip}`)}`,
        ],
        THROTTLE_RULES.signIn,
      );
      return store.insertTransaction(tx, {
        provider: provider as 'google' | 'apple',
        action: 'sign-in',
        actorUserId: null,
        installationHash,
        platform: input.platform,
        nonceHash: sha256Hex(nonce),
        challengeHash: input.codeChallenge,
        now,
        expiresAt,
      });
    });
    return { transactionId, nonce, expiresAt: expiresAt.toISOString() };
  }

  /**
   * Redeems a transaction with the provider ID token. The transaction is
   * consumed before verification, so any attempt (valid or not) uses it up.
   */
  async exchange(
    provider: string,
    input: AuthExchangeRequestDto,
    ip: string,
  ): Promise<AuthTokensDto> {
    const definition = this.providers.requireEnabled(provider);
    const installationHash = this.hash(`installation:${input.installationId}`);
    const transaction = await this.transaction();

    const record = await transaction(async (tx) => {
      await this.throttle(
        tx,
        [
          `signin:inst:${installationHash}`,
          `signin:ip:${this.hash(`ip:${ip}`)}`,
        ],
        THROTTLE_RULES.signIn,
      );
      return store.consumeTransaction(tx, input.transactionId, this.clock());
    });
    const now = this.clock();
    if (
      !record ||
      record.consumed_at !== null ||
      record.action !== 'sign-in' ||
      record.provider !== definition.id ||
      new Date(record.expires_at) <= now ||
      !safeEqual(record.installation_hash, installationHash) ||
      !safeEqual(record.challenge_hash, s256(input.codeVerifier))
    ) {
      throw new ApiException(
        ErrorCode.AUTH_TRANSACTION_INVALID,
        HttpStatus.BAD_REQUEST,
        'The sign-in attempt expired or was already used; start again',
      );
    }

    const verified = await this.verifier.check(
      definition.id,
      input.idToken,
      record.nonce_hash,
    );
    if (!verified.ok) {
      this.logger.warn(
        { provider: definition.id, reason: verified.reason },
        'Provider credential rejected',
      );
      throw unauthenticated(
        ErrorCode.PROVIDER_CREDENTIAL_INVALID,
        'The sign-in credential could not be verified',
      );
    }
    const identity = verified.identity;

    return transaction(async (tx) => {
      const signedInAt = this.clock();
      const existing = await store.findOrCreateIdentity(
        tx,
        identity,
        signedInAt,
      );
      const user = await store.lockUser(tx, existing.user_id);
      if (!user || user.status !== 'active') {
        throw new ApiException(
          ErrorCode.ACCOUNT_UNAVAILABLE,
          HttpStatus.FORBIDDEN,
          'This account is not available',
        );
      }
      await store.touchSignIn(tx, user.id, existing.id, signedInAt);
      const sessionId = await store.createSession(tx, {
        userId: user.id,
        identityId: existing.id,
        installationHash,
        platform: record.platform,
        now: signedInAt,
        absoluteExpiresAt: new Date(signedInAt.getTime() + SESSION_ABSOLUTE_MS),
      });
      return this.issueTokens(tx, {
        userId: user.id,
        sessionId,
        onboarded: user.onboarded_at !== null,
        absoluteExpiresAt: new Date(signedInAt.getTime() + SESSION_ABSOLUTE_MS),
        now: signedInAt,
      });
    });
  }

  /**
   * Single-use rotation. Presenting an already consumed token revokes the
   * whole session (reuse detection); expired or revoked sessions fail.
   */
  async refresh(refreshToken: string): Promise<AuthTokensDto> {
    const tokenHash = sha256Hex(refreshToken);
    const transaction = await this.transaction();
    const outcome = await transaction(async (tx) => {
      const now = this.clock();
      const found = await store.lockRefreshToken(tx, tokenHash);
      if (!found) return { error: true as const };
      await this.throttle(
        tx,
        [`refresh:session:${found.session_id}`],
        THROTTLE_RULES.refresh,
      );
      if (found.consumed_at) {
        await store.revokeSession(tx, found.session_id, 'refresh-reuse', now);
        this.logger.warn(
          { sessionId: found.session_id },
          'Refresh token reuse detected; session revoked',
        );
        return { error: true as const };
      }
      const absolute = new Date(found.absolute_expires_at);
      if (
        found.session_revoked_at ||
        found.user_status !== 'active' ||
        new Date(found.token_expires_at) <= now ||
        absolute <= now ||
        new Date(found.last_used_at).getTime() <=
          now.getTime() - SESSION_INACTIVITY_MS
      ) {
        return { error: true as const };
      }
      await store.consumeRefreshToken(tx, found.token_id, now);
      await store.touchSession(tx, found.session_id, now);
      const user = await store.findUser(tx, found.user_id);
      return {
        error: false as const,
        tokens: await this.issueTokens(tx, {
          userId: found.user_id,
          sessionId: found.session_id,
          onboarded: user?.onboarded_at != null,
          absoluteExpiresAt: absolute,
          now,
        }),
      };
    });
    if (outcome.error) {
      throw unauthenticated(
        ErrorCode.REFRESH_TOKEN_INVALID,
        'The session is no longer valid; sign in again',
      );
    }
    return outcome.tokens;
  }

  async logout(sessionId: string): Promise<void> {
    const transaction = await this.transaction();
    await transaction((tx) =>
      store.revokeSession(tx, sessionId, 'logout', this.clock()),
    );
  }

  async logoutAll(userId: string): Promise<void> {
    const transaction = await this.transaction();
    await transaction((tx) =>
      store.revokeUserSessions(tx, userId, 'logout-all', this.clock()),
    );
  }

  private async issueTokens(
    tx: Sql,
    input: {
      userId: string;
      sessionId: string;
      onboarded: boolean;
      absoluteExpiresAt: Date;
      now: Date;
    },
  ): Promise<AuthTokensDto> {
    const refreshToken = randomSecret();
    const refreshExpiresAt = new Date(
      Math.min(
        input.now.getTime() + SESSION_INACTIVITY_MS,
        input.absoluteExpiresAt.getTime(),
      ),
    );
    await store.insertRefreshToken(tx, {
      sessionId: input.sessionId,
      tokenHash: sha256Hex(refreshToken),
      now: input.now,
      expiresAt: refreshExpiresAt,
    });
    const nowSeconds = Math.floor(input.now.getTime() / 1000);
    const accessToken = await this.keys.signAccessToken(
      { userId: input.userId, sessionId: input.sessionId },
      nowSeconds,
      ACCESS_TOKEN_TTL_SECONDS,
    );
    return {
      accessToken,
      accessTokenExpiresAt: new Date(
        (nowSeconds + ACCESS_TOKEN_TTL_SECONDS) * 1000,
      ).toISOString(),
      refreshToken,
      refreshTokenExpiresAt: refreshExpiresAt.toISOString(),
      user: { id: input.userId, onboardingComplete: input.onboarded },
    };
  }
}
