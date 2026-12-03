import { randomUUID } from 'node:crypto';
import type { Sql } from '../commands/command-store.js';
import { recordEvent } from './event-sink.js';

export const NOTIFICATION_TYPES = [
  'request.received',
  'request.approved',
  'request.rejected',
  'request.withdrawn',
  'session.updated',
  'session.cancelled',
  'membership.ended',
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

/**
 * Safe session projection carried by a notification and, later, its push:
 * public fields only (delivery-and-recovery.md "Notification contract").
 */
export interface SessionProjection {
  id: string;
  title: string;
  lifecycle: string;
  startsAt: string;
  timezone: string;
  city: string | null;
  version: number;
  availableSeats: number;
}

export interface NotificationPayload {
  session: SessionProjection;
  /** Display name of the player or host who caused the event, if any. */
  actorName: string | null;
}

export interface NotificationRow {
  id: string;
  recipient_id: string;
  event_id: string;
  revision: string;
  session_id: string | null;
  type: NotificationType;
  payload: NotificationPayload;
  created_at: Date;
  read_at: Date | null;
  read_revision: string | null;
}

/**
 * Advances one recipient's revision. Cursor rows are locked after session and
 * membership locks, in UUID order when several are touched (callers sort).
 */
export async function nextRevision(tx: Sql, userId: string): Promise<number> {
  await tx.query(
    `INSERT INTO user_sync_cursors (user_id) VALUES ($1) ON CONFLICT DO NOTHING`,
    [userId],
  );
  const { rows } = await tx.query<{ revision: string }>(
    `UPDATE user_sync_cursors SET revision = revision + 1 WHERE user_id = $1
     RETURNING revision`,
    [userId],
  );
  return Number((rows[0] as { revision: string }).revision);
}

export async function currentRevision(
  tx: Sql,
  userId: string,
): Promise<number> {
  const { rows } = await tx.query<{ revision: string }>(
    `SELECT revision FROM user_sync_cursors WHERE user_id = $1`,
    [userId],
  );
  return Number(rows[0]?.revision ?? 0);
}

/**
 * Records one event for each recipient in the caller's transaction: the same
 * event ID, a fresh revision per recipient (taken in UUID order) and the
 * notification row. Returns the rows for delivery.
 */
export async function notify(
  tx: Sql,
  recipients: string[],
  type: NotificationType,
  payload: NotificationPayload,
  now: Date,
): Promise<NotificationRow[]> {
  const eventId = randomUUID();
  const out: NotificationRow[] = [];
  for (const recipient of [...new Set(recipients)].sort()) {
    const revision = await nextRevision(tx, recipient);
    const { rows } = await tx.query<NotificationRow>(
      `INSERT INTO notifications
         (recipient_id, event_id, revision, session_id, type, payload, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [
        recipient,
        eventId,
        revision,
        payload.session.id,
        type,
        JSON.stringify(payload),
        now,
      ],
    );
    out.push(rows[0] as NotificationRow);
  }
  if (out.length > 0) recordEvent(tx, eventId);
  return out;
}

export interface InboxCursor {
  createdAt: Date;
  id: string;
}

export const encodeCursor = (row: { created_at: Date; id: string }) =>
  Buffer.from(`${row.created_at.toISOString()}|${row.id}`).toString(
    'base64url',
  );

export function decodeCursor(value: string): InboxCursor | null {
  const [at, id] = Buffer.from(value, 'base64url').toString('utf8').split('|');
  const createdAt = new Date(at ?? '');
  if (!id || Number.isNaN(createdAt.getTime())) return null;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  return { createdAt, id };
}

/** Newest first, optionally before a cursor and at or below a watermark. */
export async function listInbox(
  tx: Sql,
  userId: string,
  limit: number,
  before: InboxCursor | null,
  watermark: number | null,
): Promise<NotificationRow[]> {
  const params: unknown[] = [userId, limit];
  const where = ['recipient_id = $1'];
  if (before) {
    params.push(before.createdAt, before.id);
    where.push(`(created_at, id) < ($${params.length - 1}, $${params.length})`);
  }
  if (watermark !== null) {
    params.push(watermark);
    where.push(`revision <= $${params.length}`);
  }
  const { rows } = await tx.query<NotificationRow>(
    `SELECT * FROM notifications WHERE ${where.join(' AND ')}
      ORDER BY created_at DESC, id DESC LIMIT $2`,
    params,
  );
  return rows;
}

export async function unreadCount(tx: Sql, userId: string): Promise<number> {
  const { rows } = await tx.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM notifications WHERE recipient_id = $1 AND read_at IS NULL`,
    [userId],
  );
  return (rows[0] as { n: number }).n;
}

/**
 * Read acknowledgement: a synchronous control update on the existing inbox
 * row. It advances the recipient revision (so other devices order it) and
 * never creates another notification.
 */
export async function markRead(
  tx: Sql,
  userId: string,
  id: string,
  now: Date,
): Promise<NotificationRow | null> {
  const { rows } = await tx.query<NotificationRow>(
    `SELECT * FROM notifications WHERE id = $1 AND recipient_id = $2 FOR UPDATE`,
    [id, userId],
  );
  const row = rows[0];
  if (!row) return null;
  if (row.read_at) return row;
  const revision = await nextRevision(tx, userId);
  const { rows: updated } = await tx.query<NotificationRow>(
    `UPDATE notifications SET read_at = $2, read_revision = $3 WHERE id = $1 RETURNING *`,
    [id, now, revision],
  );
  return updated[0] as NotificationRow;
}
