import { sleep } from 'workflow';
import { stepDatabaseConfig } from '../commands/step-database-config.js';
import {
  createPgPool,
  pgTransactionRunner,
} from '../commands/pg-transaction.js';
import {
  readCommandDeadline,
  runUserCommandAttempt,
  runUserCommandExpiry,
  type CommandSummary,
} from '../commands/user-command-execution.js';
import { commandPushSource, hasPushWork } from '../push/push-delivery.js';
import { participationHandlers } from '../sessions/participation-commands.js';
import { pushDeliveryWorkflow } from './push-delivery.workflow.js';

/**
 * Durable execution of one participation command (seat request or host
 * decision). Arguments and results carry only the operation ID and a
 * redacted status, never the command input. Steps run outside Nest (separate
 * bundles on Vercel), so they open a small pg pool from the environment.
 */
export async function participationCommandWorkflow(
  operationId: string,
): Promise<CommandSummary> {
  'use workflow';
  let summary: CommandSummary;
  try {
    summary = await executeParticipationStep(operationId);
  } catch {
    // Retries exhausted without a committed outcome: arbitrate at the deadline.
    const pending = await readParticipationDeadlineStep(operationId);
    await sleep(new Date(pending.deadlineAt));
    summary = await expireParticipationStep(operationId);
  }
  try {
    // Separate run: a 24-hour delivery must not hold the command outcome.
    await dispatchParticipationPushStep(operationId);
  } catch {
    // Best effort: the inbox and the outcome stay authoritative.
  }
  return summary;
}

let pool: ReturnType<typeof createPgPool> | undefined;
function transaction() {
  pool ??= createPgPool(stepDatabaseConfig(process.env));
  return pgTransactionRunner(pool);
}

async function executeParticipationStep(
  operationId: string,
): Promise<CommandSummary> {
  'use step';
  return runUserCommandAttempt(
    transaction(),
    operationId,
    participationHandlers,
  );
}
executeParticipationStep.maxRetries = 3;

async function dispatchParticipationPushStep(
  operationId: string,
): Promise<void> {
  'use step';
  const source = await commandPushSource(transaction(), operationId);
  if (!hasPushWork(source)) return;
  const { start } = await import('workflow/api');
  await start(pushDeliveryWorkflow, [source]);
}
dispatchParticipationPushStep.maxRetries = 2;

async function readParticipationDeadlineStep(
  operationId: string,
): Promise<CommandSummary> {
  'use step';
  return readCommandDeadline(transaction(), operationId);
}

async function expireParticipationStep(
  operationId: string,
): Promise<CommandSummary> {
  'use step';
  return runUserCommandExpiry(transaction(), operationId);
}
