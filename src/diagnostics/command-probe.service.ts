import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ApiException, ErrorCode } from '../common/errors/api-error.js';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import {
  COMMAND_CLOCK,
  COMMAND_STARTER,
  COMMAND_WAIT_MS,
  type CommandStarter,
} from '../commands/command-starter.js';
import {
  findById,
  isTerminal,
  markAccepted,
  prepare,
  readOutcome,
  type CommandOperation,
  type TransactionRunner,
} from '../commands/command-store.js';
import { admitNewKey, requestDigest } from '../commands/idempotency.js';
import { DatabaseConnection } from '../database/database-connection.js';
import { typeormTransactionRunner } from '../commands/typeorm-transaction.js';
import type {
  CommandOperationDto,
  CommandProbeRequestDto,
} from './command-probe.dto.js';

/** The prototype has no identity yet: one synthetic actor (roadmap step 2). */
export const PROBE_ACTOR = 'diagnostics-probe';
export const PROBE_ACTION = 'POST /v1/diagnostics/command-probe';

export type SubmitResult =
  | { kind: 'completed'; operation: CommandOperationDto }
  | { kind: 'pending'; operation: CommandOperationDto };

const KEY_SHAPE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class CommandProbeService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(COMMAND_STARTER) private readonly starter: CommandStarter,
    @Inject(COMMAND_CLOCK) private readonly clock: () => Date,
    @Inject(COMMAND_WAIT_MS) private readonly waitMs: number,
    private readonly database: DatabaseConnection,
  ) {}

  private async transaction(): Promise<TransactionRunner> {
    return typeormTransactionRunner(await this.database.ensureInitialized());
  }

  /**
   * Durable command protocol: prepare a receipt (no effect), start the run,
   * acknowledge acceptance, then wait at most `waitMs` for the outcome.
   */
  async submit(
    idempotencyKey: string | undefined,
    input: CommandProbeRequestDto,
  ): Promise<SubmitResult> {
    if (!idempotencyKey || !KEY_SHAPE.test(idempotencyKey)) {
      throw new ApiException(
        ErrorCode.INVALID_IDEMPOTENCY_KEY,
        HttpStatus.BAD_REQUEST,
        'Idempotency-Key must be a current UUIDv7',
      );
    }
    const key = idempotencyKey.toLowerCase();
    const payload = {
      delayMs: input.delayMs,
      failAttempts: input.failAttempts,
      failAfterCommit: input.failAfterCommit,
      outcome: input.outcome,
    };
    const digest = requestDigest(this.digestKey(), PROBE_ACTION, payload);
    const transaction = await this.transaction();

    const { operation } = await transaction(async (tx) => {
      const now = this.clock();
      // Admission rules apply only to keys without an existing receipt.
      const prepared = await prepare(tx, {
        actorKey: PROBE_ACTOR,
        idempotencyKey: key,
        action: PROBE_ACTION,
        requestDigest: digest,
        payload,
        now,
      });
      if (prepared.created) {
        const admission = admitNewKey(key, now);
        if (admission !== 'ok') {
          // Throwing rolls back the receipt: nothing is stored for refused keys.
          throw admission === 'expired'
            ? new ApiException(
                ErrorCode.IDEMPOTENCY_KEY_EXPIRED,
                HttpStatus.CONFLICT,
                'This idempotency key is too old; start a new request',
              )
            : new ApiException(
                ErrorCode.INVALID_IDEMPOTENCY_KEY,
                HttpStatus.BAD_REQUEST,
                'Idempotency-Key must be a current UUIDv7',
              );
        }
      } else if (
        prepared.operation.requestDigest !== digest ||
        prepared.operation.action !== PROBE_ACTION
      ) {
        throw new ApiException(
          ErrorCode.IDEMPOTENCY_CONFLICT,
          HttpStatus.CONFLICT,
          'This idempotency key was used for a different request',
        );
      }
      return prepared;
    });

    let current = operation;
    if (!isTerminal(current.status)) {
      let runId = current.runId;
      if (current.status === 'prepared') {
        // A crash before start leaves a prepared receipt; the same key resumes it.
        runId = await this.starter.start(current.id);
        await transaction((tx) =>
          markAccepted(tx, current.id, runId as string, this.clock()),
        );
      }
      if (runId) await this.starter.waitForSettlement(runId, this.waitMs);
      current =
        (await transaction((tx) => findById(tx, current.id))) ?? current;
    }

    const dto = this.toDto(current);
    if (current.status === 'succeeded')
      return { kind: 'completed', operation: dto };
    if (current.status === 'rejected') {
      throw new ApiException(
        ErrorCode.PROBE_REJECTED,
        HttpStatus.CONFLICT,
        'The probe command was rejected',
      );
    }
    if (current.status === 'expired') {
      throw new ApiException(
        ErrorCode.OPERATION_EXPIRED,
        HttpStatus.CONFLICT,
        'The operation expired before it could run',
      );
    }
    return { kind: 'pending', operation: dto };
  }

  /** Explicit outcome read (user action or app re-entry), never a poller. */
  async read(operationId: string): Promise<CommandOperationDto> {
    const transaction = await this.transaction();
    const result = await transaction((tx) =>
      readOutcome(tx, operationId, PROBE_ACTOR, this.clock()),
    );
    if (result.kind === 'busy') {
      throw new ApiException(
        ErrorCode.SERVICE_UNAVAILABLE,
        HttpStatus.SERVICE_UNAVAILABLE,
        'The operation is being updated; try again',
      );
    }
    if (result.kind === 'not-found') {
      throw new ApiException(
        ErrorCode.OPERATION_NOT_FOUND,
        HttpStatus.NOT_FOUND,
        'Operation not found',
      );
    }
    return this.toDto(result.operation);
  }

  private digestKey(): string {
    const key = this.config.commands.digestKey;
    if (!key) throw new Error('COMMAND_DIGEST_KEY is not configured');
    return key;
  }

  private toDto(op: CommandOperation): CommandOperationDto {
    return {
      operationId: op.id,
      status: op.status,
      revision: op.revision,
      acceptedAt: op.acceptedAt?.toISOString() ?? null,
      executionDeadlineAt: op.executionDeadlineAt.toISOString(),
      completedAt: op.completedAt?.toISOString() ?? null,
      errorCode: op.errorCode,
      result: (op.result as Record<string, unknown> | null) ?? null,
      serverTime: this.clock().toISOString(),
    };
  }
}
