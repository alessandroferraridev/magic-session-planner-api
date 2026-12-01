import { getStepMetadata, sleep } from 'workflow';
import { loadConfig } from '../config/app-config.js';
import {
  createPgPool,
  pgTransactionRunner,
} from '../commands/pg-transaction.js';
import {
  runDeadlineArbitration,
  runProbeAttempt,
  type ProbeOutcome,
} from '../commands/probe-execution.js';

/**
 * Durable execution of one prototype command. Arguments and results carry
 * only the operation ID and redacted status, never command input.
 *
 * Steps run outside Nest's dependency injection (separate bundles on Vercel),
 * so they open a small pg pool from the validated environment.
 */
export async function commandProbeWorkflow(
  operationId: string,
): Promise<ProbeOutcome> {
  'use workflow';
  try {
    return await executeProbeStep(operationId);
  } catch {
    // Retries exhausted without a committed outcome: arbitrate at the deadline.
    const pending = await readDeadlineStep(operationId);
    await sleep(new Date(pending.deadlineAt));
    return await expireStep(operationId);
  }
}

let pool: ReturnType<typeof createPgPool> | undefined;
function transaction() {
  pool ??= createPgPool({ ...loadConfig(process.env).database, poolMax: 1 });
  return pgTransactionRunner(pool);
}

async function executeProbeStep(operationId: string): Promise<ProbeOutcome> {
  'use step';
  return runProbeAttempt(transaction(), operationId, getStepMetadata().attempt);
}
executeProbeStep.maxRetries = 3;

async function readDeadlineStep(operationId: string): Promise<ProbeOutcome> {
  'use step';
  return runDeadlineArbitration(transaction(), operationId, () => new Date(0));
}

async function expireStep(operationId: string): Promise<ProbeOutcome> {
  'use step';
  return runDeadlineArbitration(transaction(), operationId);
}
