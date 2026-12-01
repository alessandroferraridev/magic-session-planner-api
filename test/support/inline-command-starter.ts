import type { CommandStarter } from '../../src/commands/command-starter.js';
import type { TransactionRunner } from '../../src/commands/command-store.js';
import { runProbeAttempt } from '../../src/commands/probe-execution.js';

/**
 * In-process stand-in for the Workflow runtime: runs the same step function
 * with the same retry budget (1 + maxRetries attempts) in the background.
 * The real Workflow wiring is verified on a running server and on staging.
 */
export class InlineCommandStarter implements CommandStarter {
  readonly runs = new Map<string, Promise<void>>();
  starts = 0;

  constructor(
    private readonly transaction: TransactionRunner,
    private readonly maxRetries = 3,
  ) {}

  async start(operationId: string): Promise<string> {
    this.starts += 1;
    const runId = `inline-${this.starts}-${operationId}`;
    this.runs.set(runId, this.execute(operationId));
    return runId;
  }

  private async execute(operationId: string): Promise<void> {
    for (let attempt = 1; attempt <= this.maxRetries + 1; attempt += 1) {
      try {
        await runProbeAttempt(this.transaction, operationId, attempt);
        return;
      } catch {
        // Retry like a failed step delivery.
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
    }
  }

  async settleAll(): Promise<void> {
    await Promise.all(this.runs.values());
  }
}
