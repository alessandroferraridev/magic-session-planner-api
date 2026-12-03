import { randomUUID } from 'node:crypto';

/** Minimal SQL surface shared by Nest services and Workflow steps. */
export interface Sql {
  query<T = Record<string, unknown>>(
    text: string,
    params?: unknown[],
  ): Promise<{ rows: T[] }>;
}

/** Runs `fn` in one transaction. Implemented per driver (pg pool, TypeORM). */
export type TransactionRunner = <T>(fn: (tx: Sql) => Promise<T>) => Promise<T>;

export const TERMINAL_STATUSES = ['succeeded', 'rejected', 'expired'] as const;
export type CommandStatus =
  'prepared' | 'queued' | 'running' | (typeof TERMINAL_STATUSES)[number];

export const EXECUTION_DEADLINE_MS = 2 * 60 * 1000;

export interface CommandOperation {
  id: string;
  actorKey: string;
  idempotencyKey: string;
  action: string;
  requestDigest: string;
  status: CommandStatus;
  revision: number;
  runId: string | null;
  input: unknown;
  result: unknown;
  errorCode: string | null;
  preparedAt: Date;
  acceptedAt: Date | null;
  executionDeadlineAt: Date;
  completedAt: Date | null;
  targetId: string | null;
  syncRevision: number | null;
}

interface Row {
  id: string;
  actor_key: string;
  idempotency_key: string;
  action: string;
  request_digest: string;
  status: CommandStatus;
  revision: number;
  run_id: string | null;
  input: unknown;
  result: unknown;
  error_code: string | null;
  prepared_at: Date;
  accepted_at: Date | null;
  execution_deadline_at: Date;
  completed_at: Date | null;
  target_id: string | null;
  sync_revision: string | null;
}

const toOperation = (r: Row): CommandOperation => ({
  id: r.id,
  actorKey: r.actor_key,
  idempotencyKey: r.idempotency_key,
  action: r.action,
  requestDigest: r.request_digest,
  status: r.status,
  revision: r.revision,
  runId: r.run_id,
  input: r.input,
  result: r.result,
  errorCode: r.error_code,
  preparedAt: new Date(r.prepared_at),
  acceptedAt: r.accepted_at ? new Date(r.accepted_at) : null,
  executionDeadlineAt: new Date(r.execution_deadline_at),
  completedAt: r.completed_at ? new Date(r.completed_at) : null,
  targetId: r.target_id ?? null,
  syncRevision:
    r.sync_revision === null || r.sync_revision === undefined
      ? null
      : Number(r.sync_revision),
});

export const isTerminal = (status: CommandStatus): boolean =>
  (TERMINAL_STATUSES as readonly string[]).includes(status);

export async function findByKey(
  tx: Sql,
  actorKey: string,
  idempotencyKey: string,
  lock = false,
): Promise<CommandOperation | null> {
  const { rows } = await tx.query<Row>(
    `SELECT * FROM command_operations WHERE actor_key = $1 AND idempotency_key = $2${lock ? ' FOR UPDATE' : ''}`,
    [actorKey, idempotencyKey],
  );
  return rows[0] ? toOperation(rows[0]) : null;
}

export async function findById(
  tx: Sql,
  id: string,
): Promise<CommandOperation | null> {
  const { rows } = await tx.query<Row>(
    'SELECT * FROM command_operations WHERE id = $1',
    [id],
  );
  return rows[0] ? toOperation(rows[0]) : null;
}

/**
 * Step 1 of the durable protocol: store a prepared receipt without any game
 * effect. Concurrent duplicates converge on one row via the unique key.
 */
export async function prepare(
  tx: Sql,
  input: {
    actorKey: string;
    idempotencyKey: string;
    action: string;
    requestDigest: string;
    payload: unknown;
    now: Date;
    deadlineMs?: number;
    targetId?: string;
  },
): Promise<{ operation: CommandOperation; created: boolean }> {
  const deadline = new Date(
    input.now.getTime() + (input.deadlineMs ?? EXECUTION_DEADLINE_MS),
  );
  const { rows } = await tx.query<Row>(
    `INSERT INTO command_operations
       (id, actor_key, idempotency_key, action, request_digest, status, input,
        prepared_at, execution_deadline_at, target_id)
     VALUES ($1, $2, $3, $4, $5, 'prepared', $6, $7, $8, $9)
     ON CONFLICT (actor_key, idempotency_key) DO NOTHING
     RETURNING *`,
    [
      randomUUID(),
      input.actorKey,
      input.idempotencyKey,
      input.action,
      input.requestDigest,
      JSON.stringify(input.payload),
      input.now,
      deadline,
      input.targetId ?? null,
    ],
  );
  if (rows[0]) return { operation: toOperation(rows[0]), created: true };
  const existing = await findByKey(
    tx,
    input.actorKey,
    input.idempotencyKey,
    true,
  );
  if (!existing) throw new Error('command receipt vanished during preparation');
  return { operation: existing, created: false };
}

/**
 * Step 2 acknowledgement: prepared -> queued only. Never regresses a terminal
 * outcome or resets the deadline if a worker already finished.
 */
export async function markAccepted(
  tx: Sql,
  id: string,
  runId: string,
  now: Date,
): Promise<CommandOperation | null> {
  const { rows } = await tx.query<Row>(
    `UPDATE command_operations
        SET status = 'queued', run_id = $2, accepted_at = $3, revision = revision + 1
      WHERE id = $1 AND status = 'prepared'
      RETURNING *`,
    [id, runId, now],
  );
  if (rows[0]) return toOperation(rows[0]);
  // Already advanced by the worker: only record the run reference if missing.
  await tx.query(
    'UPDATE command_operations SET run_id = COALESCE(run_id, $2) WHERE id = $1',
    [id, runId],
  );
  return null;
}

/** Terminal transition; erases private input in the same statement. */
export async function complete(
  tx: Sql,
  id: string,
  status: (typeof TERMINAL_STATUSES)[number],
  now: Date,
  result: unknown,
  errorCode: string | null,
): Promise<CommandOperation> {
  const { rows } = await tx.query<Row>(
    `UPDATE command_operations
        SET status = $2, result = $3, error_code = $4, completed_at = $5,
            input = NULL, revision = revision + 1
      WHERE id = $1
      RETURNING *`,
    [
      id,
      status,
      result === null ? null : JSON.stringify(result),
      errorCode,
      now,
    ],
  );
  if (!rows[0]) throw new Error('command operation not found');
  return toOperation(rows[0]);
}

export interface ProbeInput {
  delayMs: number;
  failAttempts: number;
  failAfterCommit: boolean;
  outcome: 'succeed' | 'reject';
}

/**
 * Step 3: execute under the command row lock. Returns the stored terminal
 * outcome when one exists, so a redelivered or retried step never repeats the
 * business effect. Deadline arbitration happens under the same lock.
 */
export async function executeProbe(
  tx: Sql,
  id: string,
  now: Date,
): Promise<CommandOperation> {
  const { rows } = await tx.query<Row>(
    'SELECT * FROM command_operations WHERE id = $1 FOR UPDATE',
    [id],
  );
  if (!rows[0]) throw new Error('command operation not found');
  const operation = toOperation(rows[0]);
  if (isTerminal(operation.status)) return operation;
  if (now >= operation.executionDeadlineAt) {
    return complete(tx, id, 'expired', now, null, 'OPERATION_EXPIRED');
  }
  const input = operation.input as ProbeInput;
  if (input.outcome === 'reject') {
    return complete(tx, id, 'rejected', now, null, 'PROBE_REJECTED');
  }
  // The business effect: exactly one row per operation, committed atomically
  // with the terminal outcome.
  await tx.query('INSERT INTO probe_effects (operation_id) VALUES ($1)', [id]);
  return complete(tx, id, 'succeeded', now, { effectId: id }, null);
}

/** Deadline step: expires a still-pending command; a winner stays the winner. */
export async function expireIfPending(
  tx: Sql,
  id: string,
  now: Date,
): Promise<CommandOperation> {
  const { rows } = await tx.query<Row>(
    'SELECT * FROM command_operations WHERE id = $1 FOR UPDATE',
    [id],
  );
  if (!rows[0]) throw new Error('command operation not found');
  const operation = toOperation(rows[0]);
  if (isTerminal(operation.status) || now < operation.executionDeadlineAt)
    return operation;
  return complete(tx, id, 'expired', now, null, 'OPERATION_EXPIRED');
}

export type ReadResult =
  | { kind: 'found'; operation: CommandOperation }
  | { kind: 'not-found' }
  | { kind: 'busy' };

/**
 * Explicit outcome read with a bounded (NOWAIT) lock, so an in-flight commit
 * is never misreported. Past-deadline pending work is expired here as
 * request-driven housekeeping, not by a poller.
 */
export async function readOutcome(
  tx: Sql,
  id: string,
  actorKey: string,
  now: Date,
): Promise<ReadResult> {
  let rows: Row[];
  try {
    ({ rows } = await tx.query<Row>(
      'SELECT * FROM command_operations WHERE id = $1 AND actor_key = $2 FOR UPDATE NOWAIT',
      [id, actorKey],
    ));
  } catch (error) {
    if ((error as { code?: string }).code === '55P03') return { kind: 'busy' };
    throw error;
  }
  if (!rows[0]) return { kind: 'not-found' };
  const operation = toOperation(rows[0]);
  if (
    !isTerminal(operation.status) &&
    operation.acceptedAt &&
    now >= operation.executionDeadlineAt
  ) {
    return {
      kind: 'found',
      operation: await complete(
        tx,
        id,
        'expired',
        now,
        null,
        'OPERATION_EXPIRED',
      ),
    };
  }
  return { kind: 'found', operation };
}

export async function countProbeEffects(tx: Sql, id: string): Promise<number> {
  const { rows } = await tx.query<{ n: string }>(
    'SELECT count(*)::text AS n FROM probe_effects WHERE operation_id = $1',
    [id],
  );
  return Number(rows[0]?.n ?? 0);
}
