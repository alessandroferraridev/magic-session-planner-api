import type { Sql } from '../commands/command-store.js';
import { domainError } from '../commands/domain-error.js';
import * as participation from './participation-store.js';
import { lockUser, notFound } from './session-rules.js';
import { emitSessionEvent } from './session-events.js';
import * as store from './sessions-store.js';

/**
 * Directed user blocks and their immediate safety effects
 * (product-scope.md "Account deletion and safety", data-and-api.md
 * "Immediate security transactions"). Framework-free.
 *
 * Under the blocker's user lock, every shared active game is locked in UUID
 * order and the target's current membership is rechecked inside each lock:
 * - the blocker hosts: the target's pending/approved participation ends;
 * - the target hosts: the blocker withdraws;
 * - both are players: the blocker withdraws.
 * The other party only sees a generic withdrawal or `membership.ended`.
 */
export const BLOCK_LIMITS = { owned: 500 } as const;

const ACTIVE = ['pending', 'approved'];

/** Either direction blocked. */
export async function blockRelation(
  tx: Sql,
  a: string,
  b: string,
): Promise<boolean> {
  const { rows } = await tx.query(
    `SELECT 1 FROM user_blocks
      WHERE (owner_id = $1 AND blocked_id = $2) OR (owner_id = $2 AND blocked_id = $1)`,
    [a, b],
  );
  return rows.length > 0;
}

/** Block relation between a candidate and any of the given users (never empty). */
export async function blockedWithAny(
  tx: Sql,
  candidate: string,
  others: string[],
): Promise<boolean> {
  const { rows } = await tx.query(
    `SELECT 1 FROM user_blocks
      WHERE (owner_id = $1 AND blocked_id = ANY($2::uuid[]))
         OR (blocked_id = $1 AND owner_id = ANY($2::uuid[]))
      LIMIT 1`,
    [candidate, others],
  );
  return rows.length > 0;
}

/**
 * Join guard: a candidate cannot request or be approved when a block relation
 * exists with the host or any approved player. Generic error: it never says
 * who blocked whom.
 */
export async function ensureNoBlock(
  tx: Sql,
  sessionId: string,
  hostId: string,
  candidate: string,
): Promise<void> {
  const { rows } = await tx.query<{ user_id: string }>(
    `SELECT user_id FROM participations
      WHERE session_id = $1 AND status = 'approved' AND user_id <> $2`,
    [sessionId, candidate],
  );
  if (
    await blockedWithAny(tx, candidate, [hostId, ...rows.map((r) => r.user_id)])
  )
    throw domainError('PARTICIPATION_UNAVAILABLE', 409);
}

/** The target is visible to the actor: shared a game, or hosts a public one. */
async function isKnown(tx: Sql, actor: string, target: string) {
  const { rows } = await tx.query(
    `SELECT 1 FROM sessions s
      WHERE s.host_id = $2 AND s.lifecycle IN ('published', 'cancelled', 'completed')
     UNION ALL
     SELECT 1 FROM participations a
       JOIN participations b ON b.session_id = a.session_id
      WHERE a.user_id = $1 AND b.user_id = $2
     UNION ALL
     SELECT 1 FROM sessions s JOIN participations p ON p.session_id = s.id
      WHERE (s.host_id = $1 AND p.user_id = $2) OR (s.host_id = $2 AND p.user_id = $1)
     LIMIT 1`,
    [actor, target],
  );
  return rows.length > 0;
}

/** Active games where both users currently hold a role. */
async function sharedActiveSessions(
  tx: Sql,
  actor: string,
  target: string,
  now: Date,
): Promise<string[]> {
  const { rows } = await tx.query<{ id: string }>(
    `SELECT DISTINCT s.id FROM sessions s
      WHERE s.lifecycle = 'published' AND s.ends_at > $3
        AND (s.host_id IN ($1, $2) OR EXISTS (
              SELECT 1 FROM participations p
               WHERE p.session_id = s.id AND p.user_id = $1
                 AND p.status IN ('pending', 'approved')))
        AND (s.host_id IN ($1, $2) OR EXISTS (
              SELECT 1 FROM participations p
               WHERE p.session_id = s.id AND p.user_id = $2
                 AND p.status IN ('pending', 'approved')))
      ORDER BY s.id`,
    [actor, target, now],
  );
  return rows.map((r) => r.id);
}

export interface BlockResult {
  created: boolean;
  /** Sessions whose memberships changed. */
  sessions: string[];
}

export async function blockUser(
  tx: Sql,
  actor: string,
  target: string,
  now: Date,
): Promise<BlockResult> {
  if (actor === target)
    throw domainError('VALIDATION_FAILED', 400, [
      { field: 'userId', constraints: ['notSelf'] },
    ]);
  await lockUser(tx, actor);
  const { rows: existing } = await tx.query(
    `SELECT 1 FROM user_blocks WHERE owner_id = $1 AND blocked_id = $2`,
    [actor, target],
  );
  const created = existing.length === 0;
  if (created) {
    const { rows: user } = await tx.query(`SELECT 1 FROM users WHERE id = $1`, [
      target,
    ]);
    if (user.length === 0 || !(await isKnown(tx, actor, target)))
      throw notFound();
    const { rows: count } = await tx.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM user_blocks WHERE owner_id = $1`,
      [actor],
    );
    if ((count[0] as { n: number }).n >= BLOCK_LIMITS.owned)
      throw domainError('BLOCK_LIMIT_REACHED', 409);
    await tx.query(
      `INSERT INTO user_blocks (owner_id, blocked_id, created_at) VALUES ($1, $2, $3)`,
      [actor, target, now],
    );
  }
  // Effects run on every call, so a retry after a crash completes them.
  const changed: string[] = [];
  for (const sessionId of await sharedActiveSessions(tx, actor, target, now)) {
    if (!(await store.lockSession(tx, sessionId))) continue;
    const row = (await store.findSession(tx, sessionId)) as store.SessionRow;
    if (row.lifecycle !== 'published' || row.ends_at <= now) continue;
    if (row.host_id === actor) {
      const other = await participation.lockOwn(tx, sessionId, target);
      if (!other || !ACTIVE.includes(other.status)) continue;
      await participation.setStatus(tx, other.id, 'withdrawn', null, now);
      await emitSessionEvent(
        tx,
        sessionId,
        [target],
        'membership.ended',
        null,
        now,
      );
      changed.push(sessionId);
      continue;
    }
    const own = await participation.lockOwn(tx, sessionId, actor);
    if (!own || !ACTIVE.includes(own.status) || own.is_host) continue;
    if (row.host_id !== target) {
      const other = await participation.findOwn(tx, sessionId, target);
      if (!other || !ACTIVE.includes(other.status)) continue;
    }
    await participation.setStatus(tx, own.id, 'withdrawn', actor, now);
    await emitSessionEvent(
      tx,
      sessionId,
      [row.host_id],
      'request.withdrawn',
      actor,
      now,
    );
    changed.push(sessionId);
  }
  return { created, sessions: changed };
}

/** Removes only the owned directed relation; never restores memberships. */
export async function unblockUser(
  tx: Sql,
  actor: string,
  target: string,
): Promise<void> {
  await lockUser(tx, actor);
  await tx.query(
    `DELETE FROM user_blocks WHERE owner_id = $1 AND blocked_id = $2`,
    [actor, target],
  );
}

export interface BlockRow {
  blocked_id: string;
  display_name: string | null;
  created_at: Date;
}

export async function listBlocks(
  tx: Sql,
  actor: string,
  limit: number,
  before: { createdAt: Date; id: string } | null,
): Promise<BlockRow[]> {
  const params: unknown[] = [actor, limit];
  let where = 'b.owner_id = $1';
  if (before) {
    params.push(before.createdAt, before.id);
    where += ' AND (b.created_at, b.blocked_id) < ($3, $4)';
  }
  const { rows } = await tx.query<BlockRow>(
    `SELECT b.blocked_id, u.display_name, b.created_at
       FROM user_blocks b JOIN users u ON u.id = b.blocked_id
      WHERE ${where}
      ORDER BY b.created_at DESC, b.blocked_id DESC LIMIT $2`,
    params,
  );
  return rows;
}
