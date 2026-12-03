import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { AuthKeysService } from '../auth/auth-keys.service.js';
import {
  ApiException,
  ErrorCode,
  defaultMessage,
} from '../common/errors/api-error.js';
import { DatabaseConnection } from '../database/database-connection.js';
import {
  COMMAND_CLOCK,
  COMMAND_STARTER,
  COMMAND_WAIT_MS,
  type CommandStarter,
  type CommandWorkflow,
} from './command-starter.js';
import {
  findById,
  isTerminal,
  markAccepted,
  prepare,
  type CommandOperation,
} from './command-store.js';
import { DomainError } from './domain-error.js';
import { admitNewKey, requestDigest } from './idempotency.js';
import type { OperationDto } from './operations.dto.js';
import { typeormTransactionRunner } from './typeorm-transaction.js';
import { readUserOutcome } from './user-command-execution.js';

const KEY_SHAPE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = 24 * 60 * 60 * 1000;

/** data-and-api.md "Validation and admission limits". */
export const COMMAND_LIMITS = {
  /** Unfinished interactive commands per user within their deadline. */
  open: 3,
  /** Logical replay window of a terminal receipt. */
  replayMs: 7 * DAY,
} as const;

const apiError = (code: ErrorCode, status: HttpStatus) =>
  new ApiException(code, status, defaultMessage(code));

export type Submitted =
  | { kind: 'succeeded'; operation: CommandOperation }
  | { kind: 'pending'; operation: CommandOperation };

/**
 * HTTP side of the durable command protocol for business actions
 * (delivery-and-recovery.md "Durable command boundary" steps 1, 2 and 5):
 * prepare a keyed receipt with no game effect, start the durable run,
 * acknowledge acceptance, then wait at most ten seconds for the outcome.
 * Rejections and expiry surface as their stored error; otherwise 202.
 */
@Injectable()
export class UserCommandsService {
  constructor(
    private readonly database: DatabaseConnection,
    private readonly keys: AuthKeysService,
    @Inject(COMMAND_STARTER) private readonly starter: CommandStarter,
    @Inject(COMMAND_CLOCK) private readonly clock: () => Date,
    @Inject(COMMAND_WAIT_MS) private readonly waitMs: number,
  ) {}

  private async transaction() {
    return typeormTransactionRunner(await this.database.ensureInitialized());
  }

  async submit(input: {
    actorId: string;
    idempotencyKey: string | undefined;
    action: string;
    targetId: string;
    payload: unknown;
    workflow: CommandWorkflow;
  }): Promise<Submitted> {
    if (!input.idempotencyKey || !KEY_SHAPE.test(input.idempotencyKey))
      throw apiError(ErrorCode.INVALID_IDEMPOTENCY_KEY, HttpStatus.BAD_REQUEST);
    const key = input.idempotencyKey.toLowerCase();
    const digest = requestDigest(this.keys.hashKey, input.action, {
      targetId: input.targetId,
      payload: input.payload,
    });
    const transaction = await this.transaction();
    const prepared = await transaction(async (tx) => {
      const now = this.clock();
      // Actor first: serializes the open-command cap across instances.
      await tx.query(`SELECT id FROM users WHERE id = $1 FOR UPDATE`, [
        input.actorId,
      ]);
      const result = await prepare(tx, {
        actorKey: input.actorId,
        idempotencyKey: key,
        action: input.action,
        requestDigest: digest,
        payload: input.payload,
        targetId: input.targetId,
        now,
      });
      const op = result.operation;
      if (result.created) {
        // Throwing rolls back the receipt: nothing is stored for refused keys.
        const admission = admitNewKey(key, now);
        if (admission === 'expired')
          throw apiError(
            ErrorCode.IDEMPOTENCY_KEY_EXPIRED,
            HttpStatus.CONFLICT,
          );
        if (admission === 'invalid')
          throw apiError(
            ErrorCode.INVALID_IDEMPOTENCY_KEY,
            HttpStatus.BAD_REQUEST,
          );
        const { rows } = await tx.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM command_operations
            WHERE actor_key = $1 AND id <> $2
              AND status IN ('prepared', 'queued', 'running')
              AND execution_deadline_at > $3`,
          [input.actorId, op.id, now],
        );
        if ((rows[0] as { n: number }).n >= COMMAND_LIMITS.open)
          throw apiError(ErrorCode.COMMAND_LIMIT_REACHED, HttpStatus.CONFLICT);
        return op;
      }
      if (op.requestDigest !== digest || op.action !== input.action)
        throw apiError(ErrorCode.IDEMPOTENCY_CONFLICT, HttpStatus.CONFLICT);
      if (
        op.completedAt &&
        now.getTime() - op.completedAt.getTime() > COMMAND_LIMITS.replayMs
      )
        throw apiError(ErrorCode.IDEMPOTENCY_KEY_EXPIRED, HttpStatus.CONFLICT);
      return op;
    });

    let current = prepared;
    if (!isTerminal(current.status)) {
      let runId = current.runId;
      if (current.status === 'prepared') {
        // A crash before start leaves a prepared receipt; the same key resumes it.
        runId = await this.starter.start(current.id, input.workflow);
        await transaction((tx) =>
          markAccepted(tx, current.id, runId as string, this.clock()),
        );
      }
      if (runId) await this.starter.waitForSettlement(runId, this.waitMs);
      current = (await transaction((tx) =>
        findById(tx, current.id),
      )) as CommandOperation;
    }
    return this.outcome(current);
  }

  /** Terminal failures become errors; success or pending are returned. */
  private outcome(op: CommandOperation): Submitted {
    if (op.status === 'succeeded') return { kind: 'succeeded', operation: op };
    if (op.status === 'expired')
      throw apiError(ErrorCode.OPERATION_EXPIRED, HttpStatus.CONFLICT);
    if (op.status === 'rejected') {
      // Rejections always store their code, HTTP status and field errors.
      const stored = op.result as {
        status: number;
        fieldErrors?: { field: string; constraints: string[] }[] | null;
      };
      throw new DomainError(
        op.errorCode as string,
        stored.status,
        '',
        stored.fieldErrors || undefined,
      );
    }
    return { kind: 'pending', operation: op };
  }

  /** Explicit outcome read (Check result, re-entry), never a poller. */
  async read(actorId: string, id: string): Promise<OperationDto> {
    const transaction = await this.transaction();
    const result = await transaction((tx) =>
      readUserOutcome(tx, id, actorId, this.clock()),
    );
    if (result.kind === 'busy')
      throw apiError(
        ErrorCode.SERVICE_UNAVAILABLE,
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    if (result.kind === 'not-found')
      throw apiError(ErrorCode.OPERATION_NOT_FOUND, HttpStatus.NOT_FOUND);
    return this.toDto(result.operation);
  }

  toDto(op: CommandOperation): OperationDto {
    return {
      operationId: op.id,
      action: op.action,
      targetId: op.targetId,
      status: op.status,
      revision: op.revision,
      syncRevision: op.syncRevision,
      acceptedAt: op.acceptedAt?.toISOString() ?? null,
      executionDeadlineAt: op.executionDeadlineAt.toISOString(),
      completedAt: op.completedAt?.toISOString() ?? null,
      errorCode: op.errorCode,
      result:
        op.status === 'succeeded'
          ? ((op.result as Record<string, unknown> | null) ?? null)
          : null,
      serverTime: this.clock().toISOString(),
    };
  }
}
