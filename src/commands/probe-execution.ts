import { setTimeout as delay } from 'node:timers/promises';
import {
  executeProbe,
  expireIfPending,
  findById,
  isTerminal,
  type CommandOperation,
  type CommandStatus,
  type ProbeInput,
  type TransactionRunner,
} from './command-store.js';

/** Redacted outcome: IDs and status only, safe for workflow history. */
export interface ProbeOutcome {
  operationId: string;
  status: CommandStatus;
  deadlineAt: string;
}

const summarize = (op: CommandOperation): ProbeOutcome => ({
  operationId: op.id,
  status: op.status,
  deadlineAt: op.executionDeadlineAt.toISOString(),
});

export class SimulatedCrash extends Error {
  constructor(stage: 'before-commit' | 'after-commit') {
    super(`Simulated crash ${stage}`);
    this.name = 'SimulatedCrash';
  }
}

/**
 * One delivery of the execution step. `attempt` starts at 1. The probe input
 * can simulate slow work and crashes before or after the commit, to prove
 * that retries converge on exactly one committed effect.
 */
export async function runProbeAttempt(
  transaction: TransactionRunner,
  operationId: string,
  attempt: number,
  now: () => Date = () => new Date(),
): Promise<ProbeOutcome> {
  const current = await transaction((tx) => findById(tx, operationId));
  if (!current) throw new Error('command operation not found');
  if (isTerminal(current.status)) return summarize(current);

  const input = current.input as ProbeInput;
  if (input.delayMs > 0) await delay(input.delayMs);
  if (attempt <= input.failAttempts) throw new SimulatedCrash('before-commit');

  const result = await transaction((tx) =>
    executeProbe(tx, operationId, now()),
  );
  if (input.failAfterCommit && attempt === input.failAttempts + 1) {
    throw new SimulatedCrash('after-commit');
  }
  return summarize(result);
}

export async function runDeadlineArbitration(
  transaction: TransactionRunner,
  operationId: string,
  now: () => Date = () => new Date(),
): Promise<ProbeOutcome> {
  return summarize(
    await transaction((tx) => expireIfPending(tx, operationId, now())),
  );
}
