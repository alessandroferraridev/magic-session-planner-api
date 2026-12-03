import { Inject, Injectable } from '@nestjs/common';
import { DatabaseConnection } from '../database/database-connection.js';
import { commandPushSource } from '../push/push-delivery.js';
import {
  PUSH_DISPATCHER,
  type PushDispatcher,
} from '../push/push-dispatcher.js';
import { participationHandlers } from '../sessions/participation-commands.js';
import type { CommandStarter, CommandWorkflow } from './command-starter.js';
import { runProbeAttempt } from './probe-execution.js';
import { typeormTransactionRunner } from './typeorm-transaction.js';
import { runUserCommandAttempt } from './user-command-execution.js';

/**
 * Runs the same execution steps in this process, with the same retry budget
 * as the Workflow step (1 + 3 attempts). Selected only when APP_ENV=test (the
 * HTTP test suites and the device E2E server), never in staging/production,
 * where commands start real Workflow runs. It bypasses no business rule.
 */
@Injectable()
export class InProcessCommandStarter implements CommandStarter {
  private readonly runs = new Map<string, Promise<void>>();
  private count = 0;

  constructor(
    private readonly database: DatabaseConnection,
    @Inject(PUSH_DISPATCHER) private readonly push: PushDispatcher,
  ) {}

  async start(
    operationId: string,
    workflow: CommandWorkflow = 'probe',
  ): Promise<string> {
    this.count += 1;
    const runId = `in-process-${this.count}-${operationId}`;
    this.runs.set(runId, this.execute(operationId, workflow));
    return runId;
  }

  private async execute(id: string, workflow: CommandWorkflow) {
    const transaction = typeormTransactionRunner(
      await this.database.ensureInitialized(),
    );
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      try {
        if (workflow === 'participation') {
          await runUserCommandAttempt(transaction, id, participationHandlers);
          await this.push.dispatch(await commandPushSource(transaction, id));
        } else await runProbeAttempt(transaction, id, attempt);
        return;
      } catch {
        // Retry like a failed step delivery; reads expire it after the deadline.
      }
    }
  }

  async waitForSettlement(
    runId: string,
    timeoutMs: number,
  ): Promise<'settled' | 'timeout'> {
    const run = this.runs.get(runId);
    if (!run) return 'timeout';
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        run.then(() => 'settled' as const),
        new Promise<'timeout'>((resolve) => {
          timer = setTimeout(() => resolve('timeout'), timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      this.runs.delete(runId);
    }
  }
}
