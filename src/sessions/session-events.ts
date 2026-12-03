import type { Sql } from '../commands/command-store.js';
import {
  notify,
  type NotificationRow,
  type NotificationType,
  type SessionProjection,
} from '../notifications/notifications-store.js';
import { findSession, type SessionRow } from './sessions-store.js';

/** Public session fields safe for the inbox and push (no venue, no address). */
export function projectSession(row: SessionRow): SessionProjection {
  return {
    id: row.id,
    title: row.title,
    lifecycle: row.lifecycle,
    startsAt: row.starts_at.toISOString(),
    timezone: row.timezone,
    city: row.city_name,
    version: row.version,
    availableSeats: Math.max(0, row.capacity - row.confirmed),
  };
}

/** Pending and approved players other than the host. */
export async function memberIds(tx: Sql, sessionId: string): Promise<string[]> {
  const { rows } = await tx.query<{ user_id: string }>(
    `SELECT user_id FROM participations
      WHERE session_id = $1 AND NOT is_host AND status IN ('pending', 'approved')`,
    [sessionId],
  );
  return rows.map((r) => r.user_id);
}

/**
 * Records a session event for its recipients inside the business
 * transaction, using the state after the change. Runs last, after the session
 * and membership locks, as the documented lock order requires.
 */
export async function emitSessionEvent(
  tx: Sql,
  sessionId: string,
  recipients: string[],
  type: NotificationType,
  actorId: string | null,
  now: Date,
): Promise<NotificationRow[]> {
  if (recipients.length === 0) return [];
  const row = (await findSession(tx, sessionId)) as SessionRow;
  let actorName: string | null = null;
  if (actorId) {
    const { rows } = await tx.query<{ display_name: string | null }>(
      `SELECT display_name FROM users WHERE id = $1`,
      [actorId],
    );
    actorName = rows[0]?.display_name ?? null;
  }
  return notify(
    tx,
    recipients,
    type,
    { session: projectSession(row), actorName },
    now,
  );
}
