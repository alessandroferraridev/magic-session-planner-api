import { collectEvents, discardEvents } from '../notifications/event-sink.js';
import { nextRevision } from '../notifications/notifications-store.js';
import {
  complete,
  findById,
  isTerminal,
  TERMINAL_STATUSES,
  type CommandOperation,
  type CommandStatus,
  type Sql,
  type TransactionRunner,
} from './command-store.js';
import { DomainError } from './domain-error.js';

/**
 * Durable execution of business commands (delivery-and-recovery.md "Durable
 * command boundary", step 3). Framework-free: it runs inside Workflow steps.
 *
 * Lock order: the actor's user row, then the command row; the handler then
 * takes session/membership locks and the event takes recipient cursors.
 * A domain rejection rolls back to a savepoint and commits only the terminal
 * outcome; success commits the business effect and the outcome atomically.
 * Every terminal transition advances the actor's sync revision, which orders
 * the outcome against other projections on the actor's devices.
 */
export type CommandHandler = (
  tx: Sql,
  actorId: string,
  input: unknown,
  now: Date,
) => Promise<Record<string, unknown>>;

export type CommandHandlers = Record<string, CommandHandler>;

/** Redacted outcome: IDs and status only, safe for workflow history. */
export interface CommandSummary {
  operationId: string;
  status: CommandStatus;
  deadlineAt: string;
}

export const summarize = (op: CommandOperation): CommandSummary => ({
  operationId: op.id,
  status: op.status,
  deadlineAt: op.executionDeadlineAt.toISOString(),
});

type Terminal = (typeof TERMINAL_STATUSES)[number];

/** Terminal outcome plus the actor's terminal event revision. */
export async function finish(
  tx: Sql,
  op: CommandOperation,
  status: Terminal,
  now: Date,
  result: unknown,
  errorCode: string | null,
  eventIds: string[] = [],
): Promise<CommandOperation> {
  const done = await complete(tx, op.id, status, now, result, errorCode);
  const revision = await nextRevision(tx, op.actorKey);
  // Events of the committed effect, dispatched after commit by ID.
  await tx.query(
    `UPDATE command_operations SET sync_revision = $2, event_ids = $3 WHERE id = $1`,
    [op.id, revision, eventIds],
  );
  return { ...done, syncRevision: revision };
}

async function lockActorThenCommand(
  tx: Sql,
  id: string,
): Promise<{ op: CommandOperation; actorStatus: string | null } | null> {
  const peek = await findById(tx, id);
  if (!peek) return null;
  const { rows } = await tx.query<{ status: string }>(
    `SELECT status FROM users WHERE id = $1 FOR UPDATE`,
    [peek.actorKey],
  );
  await tx.query(`SELECT id FROM command_operations WHERE id = $1 FOR UPDATE`, [
    id,
  ]);
  const op = (await findById(tx, id)) as CommandOperation;
  return { op, actorStatus: rows[0]?.status ?? null };
}

export async function executeUserCommand(
  tx: Sql,
  id: string,
  now: Date,
  handlers: CommandHandlers,
): Promise<CommandOperation> {
  const locked = await lockActorThenCommand(tx, id);
  if (!locked) throw new Error('command operation not found');
  const { op, actorStatus } = locked;
  if (isTerminal(op.status)) return op;
  if (now >= op.executionDeadlineAt)
    return finish(tx, op, 'expired', now, null, 'OPERATION_EXPIRED');
  if (actorStatus !== 'active')
    return finish(
      tx,
      op,
      'rejected',
      now,
      { status: 403 },
      'ACCOUNT_UNAVAILABLE',
    );
  const handler = handlers[op.action];
  if (!handler) throw new Error(`no handler for ${op.action}`);
  await tx.query('SAVEPOINT command_effect');
  const events = collectEvents(tx);
  try {
    const result = await handler(tx, op.actorKey, op.input, now);
    return await finish(tx, op, 'succeeded', now, result, null, [...events]);
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
    await tx.query('ROLLBACK TO SAVEPOINT command_effect');
    discardEvents(tx);
    return finish(
      tx,
      op,
      'rejected',
      now,
      { status: error.status, fieldErrors: error.fieldErrors ?? null },
      error.code,
    );
  }
}

/** Deadline step: expires a still-pending command; a winner stays the winner. */
export async function expireUserCommand(
  tx: Sql,
  id: string,
  now: Date,
): Promise<CommandOperation> {
  const locked = await lockActorThenCommand(tx, id);
  if (!locked) throw new Error('command operation not found');
  const { op } = locked;
  if (isTerminal(op.status) || now < op.executionDeadlineAt) return op;
  return finish(tx, op, 'expired', now, null, 'OPERATION_EXPIRED');
}

/** Marks queued commands superseded (e.g. requests overtaken by withdrawal). */
export async function supersede(
  tx: Sql,
  ids: string[],
  now: Date,
): Promise<void> {
  for (const id of ids) {
    const op = (await findById(tx, id)) as CommandOperation;
    if (!isTerminal(op.status))
      await finish(
        tx,
        op,
        'rejected',
        now,
        { status: 409 },
        'OPERATION_SUPERSEDED',
      );
  }
}

/** One delivery of the execution step (a Workflow step or in-process run). */
export async function runUserCommandAttempt(
  transaction: TransactionRunner,
  id: string,
  handlers: CommandHandlers,
  now: () => Date = () => new Date(),
): Promise<CommandSummary> {
  return summarize(
    await transaction((tx) => executeUserCommand(tx, id, now(), handlers)),
  );
}

export async function runUserCommandExpiry(
  transaction: TransactionRunner,
  id: string,
  now: () => Date = () => new Date(),
): Promise<CommandSummary> {
  return summarize(await transaction((tx) => expireUserCommand(tx, id, now())));
}

export async function readCommandDeadline(
  transaction: TransactionRunner,
  id: string,
): Promise<CommandSummary> {
  const op = await transaction((tx) => findById(tx, id));
  if (!op) throw new Error('command operation not found');
  return summarize(op);
}

export type UserReadResult =
  | { kind: 'found'; operation: CommandOperation }
  | { kind: 'not-found' }
  | { kind: 'busy' };

/**
 * Explicit outcome read with a bounded (NOWAIT) command lock, so an in-flight
 * commit is never misreported. Accepted work past its deadline is expired
 * here as request-driven housekeeping, not by a poller.
 */
export async function readUserOutcome(
  tx: Sql,
  id: string,
  actorId: string,
  now: Date,
): Promise<UserReadResult> {
  const owned = await tx.query<{ id: string }>(
    `SELECT id FROM command_operations WHERE id = $1 AND actor_key = $2`,
    [id, actorId],
  );
  if (owned.rows.length === 0) return { kind: 'not-found' };
  try {
    await tx.query(
      `SELECT id FROM command_operations WHERE id = $1 FOR UPDATE NOWAIT`,
      [id],
    );
  } catch (error) {
    if ((error as { code?: string }).code === '55P03') return { kind: 'busy' };
    throw error;
  }
  const op = (await findById(tx, id)) as CommandOperation;
  if (!isTerminal(op.status) && op.acceptedAt && now >= op.executionDeadlineAt)
    return {
      kind: 'found',
      operation: await finish(
        tx,
        op,
        'expired',
        now,
        null,
        'OPERATION_EXPIRED',
      ),
    };
  return { kind: 'found', operation: op };
}

/** Recent outcomes and every unfinished command of an actor, for the snapshot. */
export async function listForActor(
  tx: Sql,
  actorId: string,
  watermark: number,
): Promise<CommandOperation[]> {
  const { rows } = await tx.query<{ id: string }>(
    `(SELECT id, prepared_at FROM command_operations
       WHERE actor_key = $1 AND status IN ('prepared', 'queued', 'running'))
     UNION
     (SELECT id, prepared_at FROM command_operations
       WHERE actor_key = $1 AND completed_at IS NOT NULL
         AND (sync_revision IS NULL OR sync_revision <= $2)
       ORDER BY completed_at DESC LIMIT 20)
     ORDER BY prepared_at DESC`,
    [actorId, watermark],
  );
  const out: CommandOperation[] = [];
  for (const { id } of rows)
    out.push((await findById(tx, id)) as CommandOperation);
  return out;
}
