import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ApiException, ErrorCode } from '../common/errors/api-error.js';
import type { Sql } from '../commands/command-store.js';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { APPLE_CLIENT, type AppleClient } from './apple-client.js';
import type { AppleConfig } from './apple-config.js';
import { AUTH_CLOCK } from './auth-clock.js';
import {
  ACCESS_TOKEN_TTL_SECONDS,
  AUTH_TRANSACTION_TTL_MS,
  randomSecret,
  SESSION_ABSOLUTE_MS,
  SESSION_INACTIVITY_MS,
  sha256Hex,
} from './auth-crypto.js';
import { AuthKeysService } from './auth-keys.service.js';
import {
  AuthProofsService,
  requiredProofs,
  type ProvenIdentity,
} from './auth-proofs.service.js';
import { AuthProvidersService } from './auth-providers.service.js';
import * as store from './auth-store.js';
import type {
  AppleCallbackDto,
  AuthCompleteRequestDto,
  AuthExchangeRequestDto,
  AuthStartRequestDto,
  AuthStartResponseDto,
  AuthTokensDto,
} from './auth.dto.js';
import { encryptCredential } from './credential-cipher.js';
import {
  IDENTITY_PROVIDERS,
  type IdentityProviderId,
} from './identity-providers.js';
import {
  type ProviderCredentialError,
  ProviderTokenVerifier,
} from './provider-token-verifier.js';
import { THROTTLE_RULES } from './throttle.js';

export { AUTH_CLOCK } from './auth-clock.js';

/** Browser return codes are redeemable for 60 seconds (authentication.md). */
export const COMPLETION_CODE_TTL_MS = 60 * 1000;

const APPLE_AUTHORIZE_URL = 'https://appleid.apple.com/auth/authorize';

/** Apple events after which the grant is gone: sessions must end. */
const REVOKING_APPLE_EVENTS = new Set(['consent-revoked', 'account-delete']);

/**
 * Sign-in, refresh rotation and logout (authentication.md). Provider
 * credentials are verified, then mapped to internal identities; the API
 * issues its own short access token and an opaque rotating refresh token.
 */
@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly keys: AuthKeysService,
    private readonly providers: AuthProvidersService,
    private readonly proofs: AuthProofsService,
    private readonly verifier: ProviderTokenVerifier,
    @Inject(APPLE_CLIENT) private readonly apple: AppleClient,
    @Inject(AUTH_CLOCK) private readonly clock: () => Date,
  ) {}

  private signInBuckets(installationHash: string, ip: string) {
    return [
      `signin:inst:${installationHash}`,
      `signin:ip:${this.proofs.hash(`ip:${ip}`)}`,
    ];
  }

  /** Creates a single-use sign-in transaction bound to this installation. */
  async start(
    provider: string,
    input: AuthStartRequestDto,
    ip: string,
  ): Promise<AuthStartResponseDto> {
    const definition = this.providers.requireEnabled(provider);
    return this.createTransaction(definition.id, 'sign-in', null, input, ip);
  }

  /**
   * Single-use, ten-minute transaction with nonce and app challenge. When a
   * required proof uses a browser flow on this platform (Apple on Android),
   * the response carries the provider authorization URL.
   */
  async createTransaction(
    provider: IdentityProviderId,
    action: store.TransactionAction,
    actorUserId: string | null,
    input: AuthStartRequestDto,
    ip: string,
  ): Promise<AuthStartResponseDto> {
    // A provider whose proof cannot be produced on this platform (Apple on
    // web until enabled) is refused before any transaction exists.
    if (
      requiredProofs(action, provider).some(
        (p) => IDENTITY_PROVIDERS[p].flows[input.platform] === 'unavailable',
      )
    ) {
      throw new ApiException(
        ErrorCode.AUTH_PROVIDER_DISABLED,
        HttpStatus.FORBIDDEN,
        'This sign-in method is not available on this platform',
      );
    }
    const installationHash = this.proofs.installationHash(input.installationId);
    const nonce = randomSecret();
    const now = this.clock();
    const expiresAt = new Date(now.getTime() + AUTH_TRANSACTION_TTL_MS);
    const transaction = await this.proofs.transaction();
    const transactionId = await transaction(async (tx) => {
      await this.proofs.throttle(
        tx,
        this.signInBuckets(installationHash, ip),
        THROTTLE_RULES.signIn,
      );
      return store.insertTransaction(tx, {
        provider,
        action,
        actorUserId,
        installationHash,
        platform: input.platform,
        nonceHash: sha256Hex(nonce),
        challengeHash: input.codeChallenge,
        now,
        expiresAt,
      });
    });
    const response: AuthStartResponseDto = {
      transactionId,
      nonce,
      expiresAt: expiresAt.toISOString(),
    };
    const apple = this.config.auth.apple;
    if (
      apple &&
      requiredProofs(action, provider).includes('apple') &&
      IDENTITY_PROVIDERS.apple.flows[input.platform] === 'browser'
    ) {
      const url = new URL(APPLE_AUTHORIZE_URL);
      url.search = new URLSearchParams({
        client_id: apple.serviceId,
        redirect_uri: apple.redirectUri,
        response_type: 'code',
        response_mode: 'form_post',
        state: transactionId,
        nonce,
      }).toString();
      response.authorizationUrl = url.toString();
    }
    return response;
  }

  /**
   * Redeems a transaction with the native provider ID token. The transaction
   * is consumed before verification, so any attempt (valid or not) uses it up.
   */
  async exchange(
    provider: string,
    input: AuthExchangeRequestDto,
    ip: string,
  ): Promise<AuthTokensDto> {
    const definition = this.providers.requireEnabled(provider);
    const installationHash = this.proofs.installationHash(input.installationId);
    const record = await this.proofs.redeem(
      input,
      { action: 'sign-in', provider: definition.id, actorUserId: null },
      {
        buckets: this.signInBuckets(installationHash, ip),
        rule: THROTTLE_RULES.signIn,
      },
    );
    // Browser-verified transactions complete through /auth/complete only.
    if (record.verified_provider !== null) {
      throw new ApiException(
        ErrorCode.AUTH_TRANSACTION_INVALID,
        HttpStatus.BAD_REQUEST,
        'The sign-in attempt expired or was already used; start again',
      );
    }
    const identity = await this.proofs.prove(record, definition.id, input, {
      needCredential: definition.id === 'apple',
    });
    return this.signIn(identity, record, installationHash);
  }

  /** Redeems a browser completion code (Apple on Android) with the app-held verifier. */
  async complete(
    input: AuthCompleteRequestDto,
    ip: string,
  ): Promise<AuthTokensDto> {
    const definition = this.providers.requireEnabled('apple');
    const installationHash = this.proofs.installationHash(input.installationId);
    const record = await this.proofs.redeem(
      input,
      { action: 'sign-in', provider: definition.id, actorUserId: null },
      {
        buckets: this.signInBuckets(installationHash, ip),
        rule: THROTTLE_RULES.signIn,
      },
    );
    const identity = await this.proofs.prove(record, 'apple', {
      completionCode: input.completionCode,
    });
    return this.signIn(identity, record, installationHash);
  }

  /**
   * Apple's form-post return on the registered HTTPS callback. Verifies
   * state (transaction), code and nonce, then redirects to the fixed app
   * return route with only a one-time 60-second completion code.
   */
  async appleCallback(form: AppleCallbackDto, ip: string): Promise<string> {
    this.providers.requireEnabled('apple');
    // Configuration validation guarantees both whenever Apple is enabled.
    const apple = this.config.auth.apple as AppleConfig;
    const key = this.config.auth.credentialKey as Buffer;
    const back = (params: Record<string, string>) => {
      const url = new URL(apple.appReturnUrl);
      url.search = new URLSearchParams(params).toString();
      return url.toString();
    };
    const fail = (reason: string) => {
      this.logger.warn(
        { provider: 'apple', reason },
        'Apple callback rejected',
      );
      return back({
        error: reason === 'user_cancelled_authorize' ? 'cancelled' : 'failed',
      });
    };
    if (form.error) return fail(form.error);
    if (!form.code || !form.state || !/^[0-9a-f-]{36}$/i.test(form.state)) {
      return fail('malformed');
    }

    const transaction = await this.proofs.transaction();
    let record: store.AuthTransactionRow | null;
    try {
      record = await transaction(async (tx) => {
        await this.proofs.throttle(
          tx,
          [`signin:ip:${this.proofs.hash(`ip:${ip}`)}`],
          THROTTLE_RULES.signIn,
        );
        return store.lockTransaction(tx, form.state as string);
      });
    } catch (error) {
      if (error instanceof ApiException) return fail('rate-limited');
      throw error;
    }
    const now = this.clock();
    if (
      !record ||
      record.consumed_at !== null ||
      record.verified_provider !== null ||
      new Date(record.expires_at) <= now ||
      IDENTITY_PROVIDERS.apple.flows[record.platform] !== 'browser' ||
      !requiredProofs(
        record.action as store.TransactionAction,
        record.provider as IdentityProviderId,
      ).includes('apple')
    ) {
      return fail('transaction-invalid');
    }

    let tokens;
    try {
      tokens = await this.apple.exchangeCode({
        code: form.code,
        clientId: apple.serviceId,
        redirectUri: apple.redirectUri,
      });
    } catch {
      return fail('code-exchange-failed');
    }
    const verified = await this.verifier.check(
      'apple',
      tokens.idToken,
      record.nonce_hash,
      'browser',
    );
    if (!verified.ok) return fail(verified.reason);

    const completionCode = randomSecret();
    const recorded = await transaction((tx) =>
      store.recordBrowserVerification(tx, {
        transactionId: record.id,
        provider: 'apple',
        issuer: verified.identity.issuer,
        subject: verified.identity.subject,
        credential: tokens.refreshToken
          ? encryptCredential(key, {
              clientId: apple.serviceId,
              refreshToken: tokens.refreshToken,
            })
          : null,
        completionCodeHash: this.proofs.completionHash(completionCode),
        completionExpiresAt: new Date(
          this.clock().getTime() + COMPLETION_CODE_TTL_MS,
        ),
        now: this.clock(),
      }),
    );
    if (!recorded) return fail('transaction-invalid');
    return back({ code: completionCode });
  }

  /**
   * Apple server-to-server notifications (authentication.md "Provider
   * revocation"). Only signed Apple payloads are accepted; a revoked consent
   * or deleted Apple account revokes every application session of the linked
   * account and drops the stored credential. Idempotent.
   */
  async handleAppleNotification(signedPayload: string): Promise<void> {
    this.providers.requireEnabled('apple');
    let event;
    try {
      event = await this.verifier.verifyAppleNotification(signedPayload);
    } catch (error) {
      this.logger.warn(
        { reason: (error as ProviderCredentialError).reason },
        'Apple notification rejected',
      );
      throw new ApiException(
        ErrorCode.PROVIDER_CREDENTIAL_INVALID,
        HttpStatus.UNAUTHORIZED,
        'The notification could not be verified',
      );
    }
    if (!REVOKING_APPLE_EVENTS.has(event.type)) return;
    const transaction = await this.proofs.transaction();
    const revoked = await transaction(async (tx) => {
      const identity = await store.findIdentity(
        tx,
        'https://appleid.apple.com',
        event.subject,
      );
      if (!identity) return 0;
      await store.setIdentityCredential(tx, identity.id, null);
      return store.revokeUserSessions(
        tx,
        identity.user_id,
        `apple-${event.type}`,
        this.clock(),
      );
    });
    this.logger.log(
      { type: event.type, revokedSessions: revoked },
      'Apple notification applied',
    );
  }

  /** Resolves or creates the account for a proven identity and opens a session. */
  private async signIn(
    identity: ProvenIdentity,
    record: store.AuthTransactionRow,
    installationHash: string,
  ): Promise<AuthTokensDto> {
    const transaction = await this.proofs.transaction();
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
      if (identity.credential) {
        await store.setIdentityCredential(tx, existing.id, identity.credential);
      }
      const absoluteExpiresAt = new Date(
        signedInAt.getTime() + SESSION_ABSOLUTE_MS,
      );
      const sessionId = await store.createSession(tx, {
        userId: user.id,
        identityId: existing.id,
        installationHash,
        platform: record.platform,
        now: signedInAt,
        absoluteExpiresAt,
      });
      return this.issueTokens(tx, {
        userId: user.id,
        sessionId,
        onboarded: user.onboarded_at !== null,
        absoluteExpiresAt,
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
    const transaction = await this.proofs.transaction();
    const outcome = await transaction(async (tx) => {
      const now = this.clock();
      const found = await store.lockRefreshToken(tx, tokenHash);
      if (!found) return { error: true as const };
      await this.proofs.throttle(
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
      throw new ApiException(
        ErrorCode.REFRESH_TOKEN_INVALID,
        HttpStatus.UNAUTHORIZED,
        'The session is no longer valid; sign in again',
      );
    }
    return outcome.tokens;
  }

  async logout(sessionId: string): Promise<void> {
    const transaction = await this.proofs.transaction();
    await transaction((tx) =>
      store.revokeSession(tx, sessionId, 'logout', this.clock()),
    );
  }

  async logoutAll(userId: string): Promise<void> {
    const transaction = await this.proofs.transaction();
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
