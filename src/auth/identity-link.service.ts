import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ApiException, ErrorCode } from '../common/errors/api-error.js';
import type { Sql } from '../commands/command-store.js';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { APPLE_CLIENT, type AppleClient } from './apple-client.js';
import { AUTH_CLOCK } from './auth-clock.js';
import {
  AuthProofsService,
  credentialInvalid,
  FRESH_PROOF_MS,
  otherProvider,
  type ProofInput,
} from './auth-proofs.service.js';
import { AuthProvidersService } from './auth-providers.service.js';
import * as store from './auth-store.js';
import type {
  AuthStartResponseDto,
  IdentityChangeRequestDto,
  IdentityListDto,
  IdentityStartRequestDto,
} from './auth.dto.js';
import { AuthService } from './auth.service.js';
import type { IdentityProviderId } from './identity-providers.js';
import { processProviderRevocations } from './provider-revocations.js';
import { THROTTLE_RULES } from './throttle.js';

const conflict = (code: ErrorCode, message: string) =>
  new ApiException(code, HttpStatus.CONFLICT, message);

/**
 * Explicit linking and unlinking of sign-in providers (authentication.md
 * "Identity and account rules"): fresh proofs bound to one single-use
 * transaction, the user row locked, identity uniqueness enforced in the
 * same transaction. Never merges accounts.
 */
@Injectable()
export class IdentityLinkService {
  private readonly logger = new Logger(IdentityLinkService.name);

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly providers: AuthProvidersService,
    private readonly proofs: AuthProofsService,
    private readonly auth: AuthService,
    @Inject(APPLE_CLIENT) private readonly apple: AppleClient,
    @Inject(AUTH_CLOCK) private readonly clock: () => Date,
  ) {}

  /** Link: both providers must be enabled. Unlink: the remaining one must be. */
  private gate(
    action: 'link' | 'unlink',
    provider: string,
  ): IdentityProviderId {
    if (action === 'link') {
      const target = this.providers.requireEnabled(provider).id;
      this.providers.requireEnabled(otherProvider(target));
      return target;
    }
    if (provider !== 'google' && provider !== 'apple') {
      // Unknown provider: same refusal as every provider route.
      this.providers.requireEnabled(provider);
    }
    const target = provider as IdentityProviderId;
    this.providers.requireEnabled(otherProvider(target));
    return target;
  }

  start(
    userId: string,
    provider: string,
    input: IdentityStartRequestDto,
    ip: string,
  ): Promise<AuthStartResponseDto> {
    const target = this.gate(input.action, provider);
    return this.auth.createTransaction(target, input.action, userId, input, ip);
  }

  private proofInput(
    input: IdentityChangeRequestDto,
    provider: IdentityProviderId,
  ): ProofInput {
    const native = input.proofs?.[provider];
    return {
      idToken: native?.idToken,
      authorizationCode: native?.authorizationCode,
      completionCode: input.completionCode,
    };
  }

  private redeem(
    userId: string,
    action: 'link' | 'unlink',
    provider: IdentityProviderId,
    input: IdentityChangeRequestDto,
  ) {
    return this.proofs.redeem(
      input,
      { action, provider, actorUserId: userId },
      { buckets: [`sensitive:user:${userId}`], rule: THROTTLE_RULES.sensitive },
    );
  }

  private async lockActiveUser(tx: Sql, userId: string) {
    const user = await store.lockUser(tx, userId);
    if (!user || user.status !== 'active') {
      throw new ApiException(
        ErrorCode.ACCOUNT_UNAVAILABLE,
        HttpStatus.FORBIDDEN,
        'This account is not available',
      );
    }
    return store.lockUserIdentities(tx, userId);
  }

  async link(
    userId: string,
    provider: string,
    input: IdentityChangeRequestDto,
  ): Promise<IdentityListDto> {
    const target = this.gate('link', provider);
    const current = otherProvider(target);
    const record = await this.redeem(userId, 'link', target, input);
    const currentProof = await this.proofs.prove(
      record,
      current,
      this.proofInput(input, current),
      { freshWithinMs: FRESH_PROOF_MS },
    );
    const newProof = await this.proofs.prove(
      record,
      target,
      this.proofInput(input, target),
      { freshWithinMs: FRESH_PROOF_MS, needCredential: target === 'apple' },
    );

    const transaction = await this.proofs.transaction();
    await transaction(async (tx) => {
      const identities = await this.lockActiveUser(tx, userId);
      if (identities.some((i) => i.provider === target)) {
        throw conflict(
          ErrorCode.PROVIDER_ALREADY_LINKED,
          'This sign-in method is already linked',
        );
      }
      if (
        !identities.some(
          (i) =>
            i.issuer === currentProof.issuer &&
            i.subject === currentProof.subject,
        )
      ) {
        throw credentialInvalid();
      }
      const inserted = await store.insertIdentity(tx, {
        userId,
        provider: target,
        issuer: newProof.issuer,
        subject: newProof.subject,
        credential: newProof.credential,
        now: this.clock(),
      });
      if (!inserted) {
        const owner = await store.findIdentity(
          tx,
          newProof.issuer,
          newProof.subject,
        );
        throw owner
          ? conflict(
              ErrorCode.IDENTITY_ALREADY_LINKED,
              'This sign-in account belongs to another profile',
            )
          : conflict(
              ErrorCode.PROVIDER_ALREADY_LINKED,
              'This sign-in method is already linked',
            );
      }
    });
    return this.list(userId);
  }

  /**
   * Removes a provider after a fresh proof of the one that remains, queues
   * its grant revocation and revokes every application session (including
   * the current one).
   */
  async unlink(
    userId: string,
    provider: string,
    input: IdentityChangeRequestDto,
  ): Promise<void> {
    const target = this.gate('unlink', provider);
    const remaining = otherProvider(target);
    const record = await this.redeem(userId, 'unlink', target, input);
    const proof = await this.proofs.prove(
      record,
      remaining,
      this.proofInput(input, remaining),
      { freshWithinMs: FRESH_PROOF_MS },
    );

    const transaction = await this.proofs.transaction();
    const queued = await transaction(async (tx) => {
      const identities = await this.lockActiveUser(tx, userId);
      const removed = identities.find((i) => i.provider === target);
      if (!removed) {
        throw new ApiException(
          ErrorCode.IDENTITY_NOT_LINKED,
          HttpStatus.NOT_FOUND,
          'This sign-in method is not linked',
        );
      }
      if (identities.length < 2) {
        throw conflict(
          ErrorCode.LAST_IDENTITY,
          'The last sign-in method cannot be removed',
        );
      }
      if (
        !identities.some(
          (i) =>
            i.provider === remaining &&
            i.issuer === proof.issuer &&
            i.subject === proof.subject,
        )
      ) {
        throw credentialInvalid();
      }
      const now = this.clock();
      await store.deleteIdentity(tx, removed.id);
      if (removed.revocation_credential) {
        await store.insertRevocation(tx, {
          provider: 'apple',
          credential: removed.revocation_credential,
          now,
        });
      }
      await store.revokeUserSessions(tx, userId, 'identity-unlinked', now);
      return removed.revocation_credential !== null;
    });
    if (queued) await this.revokeDueGrants();
  }

  /** Best effort right after unlinking; the maintenance run retries the rest. */
  private async revokeDueGrants(): Promise<void> {
    // Credentials are only stored while Apple (and so the key) is configured.
    const key = this.config.auth.credentialKey as Buffer;
    try {
      const transaction = await this.proofs.transaction();
      await transaction((tx) =>
        processProviderRevocations(
          tx,
          { apple: this.apple, credentialKey: key },
          this.clock(),
          5,
        ),
      );
    } catch (error) {
      this.logger.warn(
        { error: (error as Error).name },
        'Provider revocation deferred',
      );
    }
  }

  private async list(userId: string): Promise<IdentityListDto> {
    const transaction = await this.proofs.transaction();
    const rows = await transaction((tx) => store.listIdentities(tx, userId));
    return {
      identities: rows.map((r) => ({
        provider: r.provider,
        linkedAt: new Date(r.created_at).toISOString(),
      })),
    };
  }
}
