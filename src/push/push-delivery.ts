import {
  findById,
  isTerminal,
  type TransactionRunner,
} from '../commands/command-store.js';
import type { NotificationRow } from '../notifications/notifications-store.js';
import {
  notificationMessage,
  operationMessage,
  type Locale,
  type PushMessage,
} from './push-messages.js';
import * as store from './push-store.js';
import type { PushTransport } from './push-transport.js';

/**
 * Bounded push execution (delivery-and-recovery.md): at most five sends over
 * a 24-hour deadline with jittered delays around 1, 5, 15 and 60 minutes or
 * the provider's Retry-After; permanent errors are never retried. One receipt
 * check about 15 minutes after the sends and at most one more for receipts
 * still pending. Everything is addressed by IDs passed in: nothing scans the
 * notification table. Framework-free: runs inside Workflow steps.
 */
export const PUSH_DELIVERY = {
  maxAttempts: 5,
  deadlineMs: 24 * 60 * 60 * 1000,
  retryDelaysMs: [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000],
  receiptDelayMs: 15 * 60_000,
  secondReceiptDelayMs: 30 * 60_000,
} as const;

/** What one committed change asks to deliver: IDs only. */
export interface PushSource {
  eventIds?: string[];
  operationIds?: string[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const hasPushWork = (source: PushSource) =>
  (source.eventIds?.length ?? 0) + (source.operationIds?.length ?? 0) > 0;

/** Jittered delay before attempt `attempt + 1` (attempt counts from 1). */
export function retryDelayMs(
  attempt: number,
  retryAfterMs: number | null,
  random: () => number = Math.random,
): number {
  const index = Math.min(attempt, PUSH_DELIVERY.retryDelaysMs.length) - 1;
  const base = PUSH_DELIVERY.retryDelaysMs[Math.max(0, index)] as number;
  const jittered = Math.round(base * (0.8 + 0.4 * random()));
  return Math.max(jittered, retryAfterMs ?? 0);
}

/**
 * Creates pending deliveries for every eligible device of the recipients of
 * the given events and of the actors of the given terminal commands.
 * Idempotent: a repeated step returns the same delivery IDs.
 */
export async function prepareDeliveries(
  transaction: TransactionRunner,
  source: PushSource,
  now: Date,
): Promise<string[]> {
  return transaction(async (tx) => {
    const eventIds = (source.eventIds ?? []).filter((id) => UUID.test(id));
    const { rows: notifications } = eventIds.length
      ? await tx.query<{ id: string; recipient_id: string }>(
          `SELECT id, recipient_id FROM notifications
            WHERE event_id = ANY($1::uuid[]) ORDER BY id`,
          [eventIds],
        )
      : { rows: [] };
    const operations: { id: string; actor: string }[] = [];
    for (const id of source.operationIds ?? []) {
      const op = UUID.test(id) ? await findById(tx, id) : null;
      if (op && isTerminal(op.status) && UUID.test(op.actorKey))
        operations.push({ id: op.id, actor: op.actorKey });
    }
    const recipients = [
      ...notifications.map((n) => n.recipient_id),
      ...operations.map((o) => o.actor),
    ];
    const devices = await store.eligibleDevices(tx, recipients, now);
    const byUser = new Map<string, string[]>();
    for (const d of devices)
      byUser.set(d.user_id, [...(byUser.get(d.user_id) ?? []), d.id]);
    await store.insertDeliveries(
      tx,
      [
        ...notifications.flatMap((n) =>
          (byUser.get(n.recipient_id) ?? []).map((deviceId) => ({
            deviceId,
            notificationId: n.id,
          })),
        ),
        ...operations.flatMap((o) =>
          (byUser.get(o.actor) ?? []).map((deviceId) => ({
            deviceId,
            operationId: o.id,
          })),
        ),
      ],
      now,
    );
    return store.deliveriesFor(
      tx,
      notifications.map((n) => n.id),
      operations.map((o) => o.id),
    );
  });
}

async function buildMessages(
  tx: Parameters<Parameters<TransactionRunner>[0]>[0],
  candidates: store.SendCandidate[],
): Promise<Map<string, PushMessage>> {
  const notificationIds = candidates
    .map((c) => c.notification_id)
    .filter((id): id is string => id !== null);
  const { rows } = notificationIds.length
    ? await tx.query<NotificationRow & { locale: Locale }>(
        `SELECT n.*, u.preferred_locale AS locale FROM notifications n
           JOIN users u ON u.id = n.recipient_id
          WHERE n.id = ANY($1::uuid[])`,
        [notificationIds],
      )
    : { rows: [] };
  const notifications = new Map(rows.map((r) => [r.id, r]));
  const messages = new Map<string, PushMessage>();
  for (const c of candidates) {
    if (c.notification_id) {
      const n = notifications.get(c.notification_id);
      if (n) messages.set(c.id, notificationMessage(c.token, n));
    } else if (c.operation_id) {
      const op = await findById(tx, c.operation_id);
      if (op) messages.set(c.id, operationMessage(c.token, op));
    }
  }
  return messages;
}

/**
 * One send attempt for the listed deliveries still pending. Devices that are
 * no longer eligible (logout, revoked session, disabled push, unavailable
 * account) are skipped. Returns the deliveries to retry and the delay.
 */
export async function sendDeliveries(
  transaction: TransactionRunner,
  ids: string[],
  transport: PushTransport,
  attempt: number,
  now: Date,
  random: () => number = Math.random,
): Promise<{ retry: string[]; delayMs: number }> {
  const batch = await transaction(async (tx) => {
    const candidates = await store.lockPending(tx, ids, now);
    const ready = candidates.filter((c) => c.eligible);
    for (const c of candidates.filter((c) => !c.eligible))
      await store.setDelivery(
        tx,
        c.id,
        { status: 'failed', errorCode: 'NOT_ELIGIBLE' },
        now,
      );
    const messages = await buildMessages(tx, ready);
    for (const c of ready.filter((c) => !messages.has(c.id)))
      await store.setDelivery(
        tx,
        c.id,
        { status: 'failed', errorCode: 'SOURCE_GONE' },
        now,
      );
    return ready
      .filter((c) => messages.has(c.id))
      .map((c) => ({ id: c.id, message: messages.get(c.id) as PushMessage }));
  });
  if (batch.length === 0) return { retry: [], delayMs: 0 };
  const { outcomes, retryAfterMs } = await transport.send(
    batch.map((b) => b.message),
  );
  const retry: string[] = [];
  await transaction(async (tx) => {
    for (const [index, item] of batch.entries()) {
      const outcome = outcomes[index] ?? {
        ok: false as const,
        error: 'TransportError',
        permanent: false,
        deviceGone: false,
      };
      if (outcome.ok) {
        await store.setDelivery(
          tx,
          item.id,
          { status: 'sent', attempted: true, ticketId: outcome.ticketId },
          now,
        );
        continue;
      }
      if (outcome.deviceGone) await store.disableDevice(tx, item.id, now);
      const last = outcome.permanent || attempt >= PUSH_DELIVERY.maxAttempts;
      await store.setDelivery(
        tx,
        item.id,
        {
          status: outcome.permanent ? 'failed' : last ? 'unknown' : 'pending',
          attempted: true,
          errorCode: outcome.error,
        },
        now,
      );
      if (!last) retry.push(item.id);
    }
  });
  return {
    retry,
    delayMs: retry.length ? retryDelayMs(attempt, retryAfterMs, random) : 0,
  };
}

/**
 * Receipt check for the listed sent deliveries. Returns how many receipts are
 * still unavailable; on the final check those become `unknown`.
 */
export async function checkReceipts(
  transaction: TransactionRunner,
  ids: string[],
  transport: PushTransport,
  final: boolean,
  now: Date,
): Promise<number> {
  const sent = await transaction((tx) => store.awaitingReceipt(tx, ids));
  if (sent.length === 0) return 0;
  const receipts = await transport.receipts(
    sent.map((d) => d.ticket_id as string),
  );
  let missing = 0;
  await transaction(async (tx) => {
    for (const d of sent) {
      const receipt = receipts[d.ticket_id as string];
      if (!receipt) {
        missing += 1;
        if (final)
          await store.setDelivery(
            tx,
            d.id,
            { status: 'unknown', errorCode: 'NO_RECEIPT' },
            now,
          );
        continue;
      }
      if (receipt.ok) {
        await store.setDelivery(tx, d.id, { status: 'delivered' }, now);
        continue;
      }
      if (receipt.deviceGone) await store.disableDevice(tx, d.id, now);
      await store.setDelivery(
        tx,
        d.id,
        { status: 'failed', errorCode: receipt.error },
        now,
      );
    }
  });
  return missing;
}

/** Past the 24-hour deadline: anything still pending becomes unknown. */
export async function abandonDeliveries(
  transaction: TransactionRunner,
  ids: string[],
  now: Date,
): Promise<void> {
  await transaction(async (tx) => {
    for (const c of await store.lockPending(tx, ids, now))
      await store.setDelivery(
        tx,
        c.id,
        { status: 'unknown', errorCode: 'DEADLINE' },
        now,
      );
  });
}

/** Push work of a terminal command: its events and the actor's outcome. */
export async function commandPushSource(
  transaction: TransactionRunner,
  operationId: string,
): Promise<PushSource> {
  return transaction(async (tx) => {
    const { rows } = await tx.query<{ event_ids: string[] | null }>(
      `SELECT event_ids FROM command_operations WHERE id = $1`,
      [operationId],
    );
    const row = rows[0];
    if (!row) return {};
    return { eventIds: row.event_ids ?? [], operationIds: [operationId] };
  });
}
