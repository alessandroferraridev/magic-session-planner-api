import { Inject, Injectable, Logger } from '@nestjs/common';
import { typeormTransactionRunner } from '../commands/typeorm-transaction.js';
import { DatabaseConnection } from '../database/database-connection.js';
import {
  checkReceipts,
  hasPushWork,
  prepareDeliveries,
  sendDeliveries,
  type PushSource,
} from './push-delivery.js';
import type { PushMessage } from './push-messages.js';
import type { PushTransport } from './push-transport.js';

/**
 * Hands committed push work to delivery. Never throws: a failed handoff
 * leaves the business effect committed and the inbox authoritative
 * (delivery-and-recovery.md); operators can replay by event ID.
 */
export interface PushDispatcher {
  dispatch(source: PushSource): Promise<void>;
}

export const PUSH_DISPATCHER = Symbol('PUSH_DISPATCHER');
export const PUSH_TRANSPORT = Symbol('PUSH_TRANSPORT');

/** Staging/production: one durable Workflow run per committed change. */
export class WorkflowPushDispatcher implements PushDispatcher {
  private readonly logger = new Logger('PushDispatcher');

  async dispatch(source: PushSource): Promise<void> {
    if (!hasPushWork(source)) return;
    try {
      const { start } = await import('workflow/api');
      const { pushDeliveryWorkflow } =
        await import('../workflows/push-delivery.workflow.js');
      await start(pushDeliveryWorkflow, [source]);
    } catch (error) {
      this.logger.warn(
        { err: (error as Error).name, events: source.eventIds?.length ?? 0 },
        'push dispatch failed',
      );
    }
  }
}

/** Test transport: records messages and answers with ok tickets/receipts. */
export class RecordingPushTransport implements PushTransport {
  readonly sent: PushMessage[] = [];
  private count = 0;

  async send(messages: PushMessage[]) {
    this.sent.push(...messages);
    return {
      outcomes: messages.map(() => ({
        ok: true as const,
        ticketId: `ticket-${(this.count += 1)}`,
      })),
      retryAfterMs: null,
    };
  }

  async receipts(ticketIds: string[]) {
    return Object.fromEntries(
      ticketIds.map((id) => [id, { ok: true as const }]),
    );
  }
}

/**
 * APP_ENV=test (HTTP suites, device E2E server): the same delivery steps
 * in-process, one attempt and an immediate final receipt check, through an
 * injected transport. Never reaches Expo.
 */
@Injectable()
export class InProcessPushDispatcher implements PushDispatcher {
  private readonly runs = new Set<Promise<void>>();

  constructor(
    private readonly database: DatabaseConnection,
    @Inject(PUSH_TRANSPORT) private readonly transport: PushTransport,
  ) {}

  dispatch(source: PushSource): Promise<void> {
    if (!hasPushWork(source)) return Promise.resolve();
    const run = this.deliver(source).catch(() => undefined);
    this.runs.add(run);
    void run.finally(() => this.runs.delete(run));
    return Promise.resolve();
  }

  private async deliver(source: PushSource) {
    const transaction = typeormTransactionRunner(
      await this.database.ensureInitialized(),
    );
    const ids = await prepareDeliveries(transaction, source, new Date());
    await sendDeliveries(transaction, ids, this.transport, 1, new Date());
    await checkReceipts(transaction, ids, this.transport, true, new Date());
  }

  /** Test helper: waits for every delivery started so far. */
  async settled(): Promise<void> {
    await Promise.all(this.runs);
  }
}
