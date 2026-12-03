import { sleep } from 'workflow';
import { stepDatabaseConfig } from '../commands/step-database-config.js';
import {
  createPgPool,
  pgTransactionRunner,
} from '../commands/pg-transaction.js';
import {
  completeSession,
  type CompletionResult,
  type CompletionTarget,
} from '../sessions/session-completion.js';

/**
 * Sleeps until the expected end, then completes the game if its completion
 * generation still matches. A changed end time starts a new run with a new
 * generation, which makes this one stale. Arguments carry IDs and times only.
 */
export async function sessionCompletionWorkflow(
  target: CompletionTarget,
): Promise<CompletionResult> {
  'use workflow';
  let result: CompletionResult = 'early';
  for (let i = 0; i < 3 && result === 'early'; i += 1) {
    await sleep(new Date(new Date(target.endsAt).getTime() + i * 60_000));
    result = await completeSessionStep(target);
  }
  return result;
}

let pool: ReturnType<typeof createPgPool> | undefined;

async function completeSessionStep(
  target: CompletionTarget,
): Promise<CompletionResult> {
  'use step';
  pool ??= createPgPool(stepDatabaseConfig(process.env));
  return pgTransactionRunner(pool)((tx) =>
    completeSession(tx, target, new Date()),
  );
}
