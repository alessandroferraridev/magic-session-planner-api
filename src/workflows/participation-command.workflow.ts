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
import { participationHandlers } from '../sessions/participation-commands.js';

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
  try {
    return await executeParticipationStep(operationId);
  } catch {
    // Retries exhausted without a committed outcome: arbitrate at the deadline.
    const pending = await readParticipationDeadlineStep(operationId);
    await sleep(new Date(pending.deadlineAt));
    return await expireParticipationStep(operationId);
  }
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
