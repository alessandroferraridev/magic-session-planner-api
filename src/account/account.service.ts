import { Inject, Injectable, Logger } from '@nestjs/common';
import { AUTH_CLOCK } from '../auth/auth-clock.js';
import {
  AuthProofsService,
  FRESH_PROOF_MS,
} from '../auth/auth-proofs.service.js';
import { AuthProvidersService } from '../auth/auth-providers.service.js';
import type {
  AuthStartRequestDto,
  AuthStartResponseDto,
} from '../auth/auth.dto.js';
import { AuthService } from '../auth/auth.service.js';
import { THROTTLE_RULES } from '../auth/throttle.js';
import { collectEvents } from '../notifications/event-sink.js';
import {
  PUSH_DISPATCHER,
  type PushDispatcher,
} from '../push/push-dispatcher.js';
import { deleteAccount, purgeDeletion } from './account-deletion.js';
import type {
  DeleteAccountRequestDto,
  DeletionResultDto,
} from './account.dto.js';

/**
 * Own account deletion after a fresh provider proof (authentication.md,
 * product-scope.md). Effects commit synchronously; the physical purge is
 * attempted right after and resumed by the daily maintenance run.
 */
@Injectable()
export class AccountService {
  private readonly logger = new Logger(AccountService.name);

  constructor(
    private readonly providers: AuthProvidersService,
    private readonly proofs: AuthProofsService,
    private readonly auth: AuthService,
    @Inject(AUTH_CLOCK) private readonly clock: () => Date,
    @Inject(PUSH_DISPATCHER) private readonly push: PushDispatcher,
  ) {}

  start(
    userId: string,
    provider: string,
    input: AuthStartRequestDto,
    ip: string,
  ): Promise<AuthStartResponseDto> {
    const id = this.providers.requireEnabled(provider).id;
    return this.auth.createTransaction(id, 'delete', userId, input, ip);
  }

  async delete(
    userId: string,
    input: DeleteAccountRequestDto,
  ): Promise<DeletionResultDto> {
    const provider = this.providers.requireEnabled(input.provider).id;
    const record = await this.proofs.redeem(
      input,
      { action: 'delete', provider, actorUserId: userId },
      {
        buckets: [`sensitive:user:${userId}`],
        rule: THROTTLE_RULES.sensitive,
      },
    );
    const proof = await this.proofs.prove(
      record,
      provider,
      {
        idToken: input.proofs?.[provider]?.idToken,
        authorizationCode: input.proofs?.[provider]?.authorizationCode,
        completionCode: input.completionCode,
      },
      { freshWithinMs: FRESH_PROOF_MS },
    );
    const transaction = await this.proofs.transaction();
    const { requestId, events } = await transaction(async (tx) => {
      const collected = collectEvents(tx);
      const result = await deleteAccount(tx, userId, proof, this.clock());
      return { requestId: result.requestId, events: [...collected] };
    });
    await this.push.dispatch({ eventIds: events });
    try {
      await transaction((tx) => purgeDeletion(tx, requestId, this.clock()));
    } catch (error) {
      // Committed effects stand; the daily run resumes the purge.
      this.logger.warn({ err: (error as Error).name }, 'purge deferred');
    }
    return { requestId, status: 'deleted' };
  }
}
