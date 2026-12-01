/**
 * Durable execution boundary. The production implementation starts a Vercel
 * Workflow run; tests substitute an in-process runner over the same steps.
 */
export interface CommandStarter {
  /** Durably starts execution of one operation and returns its run ID. */
  start(operationId: string): Promise<string>;
  /** Waits up to `timeoutMs` for the run to settle; never polls the database. */
  waitForSettlement(
    runId: string,
    timeoutMs: number,
  ): Promise<'settled' | 'timeout'>;
}

export const COMMAND_STARTER = Symbol('COMMAND_STARTER');
export const COMMAND_CLOCK = Symbol('COMMAND_CLOCK');
export const COMMAND_WAIT_MS = Symbol('COMMAND_WAIT_MS');

/** Maximum synchronous wait before answering 202 (delivery-and-recovery.md). */
export const DEFAULT_WAIT_MS = 10_000;

export class WorkflowCommandStarter implements CommandStarter {
  async start(operationId: string): Promise<string> {
    const [{ start }, { commandProbeWorkflow }] = await Promise.all([
      import('workflow/api'),
      import('../workflows/command-probe.workflow.js'),
    ]);
    const run = await start(commandProbeWorkflow, [operationId]);
    return run.runId;
  }

  async waitForSettlement(
    runId: string,
    timeoutMs: number,
  ): Promise<'settled' | 'timeout'> {
    const { getRun } = await import('workflow/api');
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs);
    });
    try {
      return await Promise.race([
        getRun(runId).returnValue.then(
          () => 'settled' as const,
          () => 'settled' as const,
        ),
        timeout,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
}
