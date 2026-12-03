import type { Sql } from '../commands/command-store.js';
import type { GroupRow } from './sessions-store.js';

export type ParticipationStatus =
  'pending' | 'approved' | 'rejected' | 'withdrawn';

export interface ParticipationRow {
  id: string;
  session_id: string;
  user_id: string;
  display_name: string | null;
  status: ParticipationStatus;
  is_host: boolean;
  requested_at: Date;
  decided_at: Date | null;
  preferred_group_index: number | null;
  preferred_team_index: number | null;
  preferred_role: string | null;
  group_index: number | null;
  team_index: number | null;
  role: string | null;
}

export interface Preferences {
  groupIndex: number | null;
  teamIndex: number | null;
  role: string | null;
}

export interface Slot {
  groupIndex: number;
  teamIndex: number | null;
  role: string | null;
}

const SELECT = `
  SELECT p.id, p.session_id, p.user_id, u.display_name, p.status, p.is_host,
         p.requested_at, p.decided_at, p.preferred_group_index,
         p.preferred_team_index, p.preferred_role,
         g.group_index, a.team_index, a.role
    FROM participations p
    JOIN users u ON u.id = p.user_id
    LEFT JOIN participant_assignments a ON a.participation_id = p.id
    LEFT JOIN session_groups g ON g.id = a.group_id`;

/**
 * Membership lock (data-and-api.md lock order: actor user, session, then
 * memberships). Callers already hold the session lock.
 */
export async function lockOwn(
  tx: Sql,
  sessionId: string,
  userId: string,
): Promise<ParticipationRow | null> {
  await tx.query(
    `SELECT id FROM participations WHERE session_id = $1 AND user_id = $2 FOR UPDATE`,
    [sessionId, userId],
  );
  return findOwn(tx, sessionId, userId);
}

export async function findOwn(
  tx: Sql,
  sessionId: string,
  userId: string,
): Promise<ParticipationRow | null> {
  const { rows } = await tx.query<ParticipationRow>(
    `${SELECT} WHERE p.session_id = $1 AND p.user_id = $2`,
    [sessionId, userId],
  );
  return rows[0] ?? null;
}

export async function lockById(
  tx: Sql,
  sessionId: string,
  participationId: string,
): Promise<ParticipationRow | null> {
  const { rows: locked } = await tx.query(
    `SELECT id FROM participations WHERE id = $1 AND session_id = $2 FOR UPDATE`,
    [participationId, sessionId],
  );
  if (locked.length === 0) return null;
  const { rows } = await tx.query<ParticipationRow>(
    `${SELECT} WHERE p.id = $1`,
    [participationId],
  );
  return rows[0] ?? null;
}

/** Host view: pending requests first (oldest first), then approved players. */
export async function listForSession(
  tx: Sql,
  sessionId: string,
  statuses: ParticipationStatus[],
): Promise<ParticipationRow[]> {
  const { rows } = await tx.query<ParticipationRow>(
    `${SELECT} WHERE p.session_id = $1 AND p.status = ANY($2)
      ORDER BY CASE p.status WHEN 'pending' THEN 0 ELSE 1 END,
               p.requested_at, p.id`,
    [sessionId, statuses],
  );
  return rows;
}

export async function countByStatus(
  tx: Sql,
  sessionId: string,
  status: ParticipationStatus,
): Promise<number> {
  const { rows } = await tx.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM participations WHERE session_id = $1 AND status = $2`,
    [sessionId, status],
  );
  return (rows[0] as { n: number }).n;
}

/** New request, or a withdrawn membership asking again. */
export async function upsertPending(
  tx: Sql,
  sessionId: string,
  userId: string,
  preferences: Preferences,
  now: Date,
): Promise<void> {
  await tx.query(
    `INSERT INTO participations
       (session_id, user_id, status, requested_at, preferred_group_index,
        preferred_team_index, preferred_role)
     VALUES ($1, $2, 'pending', $3, $4, $5, $6)
     ON CONFLICT (session_id, user_id) DO UPDATE
       SET status = 'pending', requested_at = $3, decided_at = NULL,
           decided_by = NULL, preferred_group_index = $4,
           preferred_team_index = $5, preferred_role = $6`,
    [
      sessionId,
      userId,
      now,
      preferences.groupIndex,
      preferences.teamIndex,
      preferences.role,
    ],
  );
}

export async function setStatus(
  tx: Sql,
  participationId: string,
  status: ParticipationStatus,
  decidedBy: string | null,
  now: Date,
): Promise<void> {
  await tx.query(
    `UPDATE participations SET status = $2, decided_at = $3, decided_by = $4 WHERE id = $1`,
    [participationId, status, now, decidedBy],
  );
  if (status !== 'approved')
    await tx.query(
      `DELETE FROM participant_assignments WHERE participation_id = $1`,
      [participationId],
    );
}

export interface SlotUse {
  participation_id: string;
  group_index: number;
  team_index: number | null;
  role: string | null;
}

export async function slotUse(tx: Sql, sessionId: string): Promise<SlotUse[]> {
  const { rows } = await tx.query<SlotUse>(
    `SELECT a.participation_id, g.group_index, a.team_index, a.role
       FROM participant_assignments a
       JOIN participations p ON p.id = a.participation_id AND p.status = 'approved'
       JOIN session_groups g ON g.id = a.group_id
      WHERE a.session_id = $1`,
    [sessionId],
  );
  return rows;
}

export async function assign(
  tx: Sql,
  sessionId: string,
  participationId: string,
  group: GroupRow,
  slot: Slot,
): Promise<void> {
  await tx.query(
    `INSERT INTO participant_assignments (participation_id, session_id, group_id, team_index, role)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (participation_id) DO UPDATE
       SET group_id = EXCLUDED.group_id, team_index = EXCLUDED.team_index,
           role = EXCLUDED.role`,
    [participationId, sessionId, group.id, slot.teamIndex, slot.role],
  );
}

export async function unassign(
  tx: Sql,
  participationId: string,
): Promise<void> {
  await tx.query(
    `DELETE FROM participant_assignments WHERE participation_id = $1`,
    [participationId],
  );
}
