import { Logger } from '@nestjs/common';
import type { CompletionTarget } from './session-completion.js';

/**
 * Hands a completion schedule to the durable runtime after commit. Never
 * throws: a lost schedule is caught by the daily overdue batch, and access
 * already follows the current end time.
 */
export interface CompletionScheduler {
  schedule(target: CompletionTarget): Promise<void>;
}

export const COMPLETION_SCHEDULER = Symbol('COMPLETION_SCHEDULER');

export class WorkflowCompletionScheduler implements CompletionScheduler {
  private readonly logger = new Logger('CompletionScheduler');

  async schedule(target: CompletionTarget): Promise<void> {
    try {
      const { start } = await import('workflow/api');
      const { sessionCompletionWorkflow } =
        await import('../workflows/session-completion.workflow.js');
      await start(sessionCompletionWorkflow, [target]);
    } catch (error) {
      this.logger.warn(
        { err: (error as Error).name },
        'completion schedule failed',
      );
    }
  }
}

/** APP_ENV=test: records schedules; tests run them with completeSession. */
export class RecordingCompletionScheduler implements CompletionScheduler {
  readonly scheduled: CompletionTarget[] = [];

  async schedule(target: CompletionTarget): Promise<void> {
    this.scheduled.push(target);
  }
}
