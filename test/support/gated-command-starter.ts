import type {
  CommandStarter,
  CommandWorkflow,
} from '../../src/commands/command-starter.js';
import type { TransactionRunner } from '../../src/commands/command-store.js';
import { runUserCommandAttempt } from '../../src/commands/user-command-execution.js';
import { participationHandlers } from '../../src/sessions/participation-commands.js';

/**
 * Durable starter whose runs wait for an explicit release: it holds a command
 * between acceptance and execution, like a slow queue, so tests can observe
 * 202 responses, explicit outcome reads, superseding and expiry.
 */
export class GatedCommandStarter implements CommandStarter {
  private gate: Promise<void> = Promise.resolve();
  private open: () => void = () => undefined;
  private readonly runs = new Map<string, Promise<void>>();
  private count = 0;

  constructor(private readonly transaction: TransactionRunner) {}

  /** Holds every run started from now on until release(). */
  hold(): void {
    this.gate = new Promise((resolve) => {
      this.open = resolve;
    });
  }

  release(): void {
    this.open();
  }

  async start(operationId: string, _workflow?: CommandWorkflow) {
    this.count += 1;
    const runId = `gated-${this.count}`;
    const gate = this.gate;
    this.runs.set(
      runId,
      gate.then(async () => {
        await runUserCommandAttempt(
          this.transaction,
          operationId,
          participationHandlers,
        );
      }),
    );
    return runId;
  }

  async waitForSettlement(runId: string, timeoutMs: number) {
    const run = this.runs.get(runId);
    if (!run) return 'timeout' as const;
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
