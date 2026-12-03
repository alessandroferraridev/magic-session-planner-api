import type { Sql } from '../commands/command-store.js';
import { domainError } from '../commands/domain-error.js';
import { blockRelation, ensureNoBlock } from './blocks-core.js';
import * as participation from './participation-store.js';
import {
  checkMembershipCap,
  conflict,
  ensureOpen,
  ensureVersion,
  lockOwned,
  lockUser,
  notFound,
  userStatus,
} from './session-rules.js';
import { emitSessionEvent } from './session-events.js';
import * as store from './sessions-store.js';
import { checkSlot, defaultSlot } from './slot-rules.js';

/**
 * Seat requests, host decisions, withdrawal and assignments
 * (data-and-api.md "Participation transitions" and "Prevent overbooking").
 *
 * Framework-free: the HTTP layer runs these directly, and the durable command
 * worker (a Workflow step bundled without Nest) runs request and decision
 * commands. Every mutation follows the documented lock order: actor user,
 * session, memberships, then recipient sync cursors (via the event). Seats
 * are recounted under the session lock, so the last seat goes to one player.
 */

/** data-and-api.md "Validation and admission limits". */
export const PARTICIPATION_LIMITS = { pendingPerSession: 50 } as const;

export interface SeatRequestInput {
  expectedVersion: number;
  preferredGroupIndex?: number;
  preferredTeamIndex?: number;
  preferredRole?: string;
}

export interface SlotInput {
  groupIndex: number;
  teamIndex?: number | null;
  role?: string | null;
}

export interface DecisionInput {
  decision: 'approve' | 'reject';
  expectedVersion: number;
  assignment?: SlotInput;
}

/** Shape checks that need no database (also run before a command starts). */
export function checkSeatRequestShape(input: SeatRequestInput): void {
  if (input.preferredGroupIndex !== undefined) return;
  const stray: { field: string; constraints: string[] }[] = [];
  if (input.preferredTeamIndex !== undefined)
    stray.push({ field: 'preferredTeamIndex', constraints: ['needsGroup'] });
  if (input.preferredRole !== undefined)
    stray.push({ field: 'preferredRole', constraints: ['needsGroup'] });
  if (stray.length > 0) throw domainError('VALIDATION_FAILED', 400, stray);
}

export function checkDecisionShape(input: DecisionInput): void {
  if (input.decision === 'reject' && input.assignment)
    throw domainError('VALIDATION_FAILED', 400, [
      { field: 'assignment', constraints: ['approveOnly'] },
    ]);
}

/** Locks a session the actor does not own; drafts stay hidden. */
async function lockVisible(tx: Sql, sessionId: string) {
  if (!(await store.lockSession(tx, sessionId))) throw notFound();
  const row = (await store.findSession(tx, sessionId)) as store.SessionRow;
  if (row.lifecycle === 'draft') throw notFound();
  if ((await userStatus(tx, row.host_id)) !== 'active') throw notFound();
  return row;
}

async function requireActiveActor(tx: Sql, userId: string) {
  if ((await lockUser(tx, userId)) !== 'active')
    throw domainError('ACCOUNT_UNAVAILABLE', 403);
}

/** One-seat request. A retry returns the existing pending/approved membership. */
export async function requestSeat(
  tx: Sql,
  userId: string,
  sessionId: string,
  input: SeatRequestInput,
  now: Date,
): Promise<{ sessionId: string; participationId: string }> {
  checkSeatRequestShape(input);
  await requireActiveActor(tx, userId);
  const row = await lockVisible(tx, sessionId);
  if (row.host_id === userId) throw conflict('session', 'isHost');
  // A block with the host hides the game, like discovery does.
  if (await blockRelation(tx, userId, row.host_id)) throw notFound();
  const own = await participation.lockOwn(tx, sessionId, userId);
  if (own?.status === 'pending' || own?.status === 'approved')
    return { sessionId, participationId: own.id };
  ensureOpen(row, now);
  if (row.starts_at.getTime() <= now.getTime())
    throw domainError('JOINING_CLOSED', 409);
  ensureVersion(row, input.expectedVersion);
  if (own?.status === 'rejected') throw domainError('REQUEST_REJECTED', 409);
  if (row.confirmed >= row.capacity) throw domainError('TABLE_FULL', 409);
  await ensureNoBlock(tx, sessionId, row.host_id, userId);
  if (
    (await participation.countByStatus(tx, sessionId, 'pending')) >=
    PARTICIPATION_LIMITS.pendingPerSession
  )
    throw domainError('REQUEST_LIMIT_REACHED', 409);
  await checkMembershipCap(tx, userId, now);
  const preferences = await preferencesOf(tx, sessionId, input);
  await participation.upsertPending(tx, sessionId, userId, preferences, now);
  await emitSessionEvent(
    tx,
    sessionId,
    [row.host_id],
    'request.received',
    userId,
    now,
  );
  const created = (await participation.findOwn(
    tx,
    sessionId,
    userId,
  )) as participation.ParticipationRow;
  return { sessionId, participationId: created.id };
}

/** Preferences must name an existing group/team/role; fullness is ignored. */
async function preferencesOf(
  tx: Sql,
  sessionId: string,
  input: SeatRequestInput,
): Promise<participation.Preferences> {
  if (input.preferredGroupIndex === undefined)
    return { groupIndex: null, teamIndex: null, role: null };
  const groups = await store.listGroups(tx, sessionId);
  const check = checkSlot(groups, [], '', {
    groupIndex: input.preferredGroupIndex,
    teamIndex: input.preferredTeamIndex ?? null,
    role: input.preferredRole?.trim() || null,
  });
  if (check.ok) return check.slot;
  const field =
    check.field === 'groupIndex'
      ? 'preferredGroupIndex'
      : check.field === 'teamIndex'
        ? 'preferredTeamIndex'
        : 'preferredRole';
  throw domainError('VALIDATION_FAILED', 400, [
    { field, constraints: [check.reason] },
  ]);
}

/**
 * Supersedes the actor's earlier request commands for this session that have
 * not run yet: a delayed worker can never recreate a withdrawn membership.
 * Runs under the actor lock, before the session lock (actor → command order).
 */
export async function supersedeRequests(
  tx: Sql,
  userId: string,
  sessionId: string,
): Promise<string[]> {
  const { rows } = await tx.query<{ id: string }>(
    `SELECT id FROM command_operations
      WHERE actor_key = $1 AND target_id = $2 AND action = 'session.request'
        AND status IN ('prepared', 'queued', 'running')
      ORDER BY id FOR UPDATE`,
    [userId, sessionId],
  );
  return rows.map((r) => r.id);
}

/**
 * Immediate own withdrawal (a safety action): allowed until the game ends,
 * including after it started; it never reopens joining by itself.
 */
export async function withdrawSeat(
  tx: Sql,
  userId: string,
  sessionId: string,
  now: Date,
  supersededRequest = false,
): Promise<void> {
  if (!(await store.lockSession(tx, sessionId))) {
    if (supersededRequest) return;
    throw notFound();
  }
  const row = (await store.findSession(tx, sessionId)) as store.SessionRow;
  const own = await participation.lockOwn(tx, sessionId, userId);
  // A request still queued as a command counts: withdrawing cancels it.
  if (!own && supersededRequest) return;
  if (!own || (row.lifecycle === 'draft' && row.host_id !== userId))
    throw notFound();
  if (own.is_host) throw conflict('session', 'isHost');
  if (own.status !== 'pending' && own.status !== 'approved') return;
  // Cancelled/completed games already hold no seat for anyone.
  if (row.lifecycle !== 'published') return;
  if (row.ends_at.getTime() <= now.getTime())
    throw domainError('SESSION_CLOSED', 409);
  await participation.setStatus(tx, own.id, 'withdrawn', userId, now);
  await emitSessionEvent(
    tx,
    sessionId,
    [row.host_id],
    'request.withdrawn',
    userId,
    now,
  );
}

/** Host approves or rejects one pending request; repeats succeed unchanged. */
export async function decideRequest(
  tx: Sql,
  userId: string,
  sessionId: string,
  requestId: string,
  input: DecisionInput,
  now: Date,
): Promise<{ sessionId: string; participationId: string }> {
  checkDecisionShape(input);
  await requireActiveActor(tx, userId);
  const row = await lockOwned(tx, userId, sessionId);
  const target = await participation.lockById(tx, sessionId, requestId);
  if (!target || target.is_host) throw notFound();
  const result = { sessionId, participationId: target.id };
  const done = input.decision === 'approve' ? 'approved' : 'rejected';
  if (target.status === done) return result;
  ensureOpen(row, now);
  if (row.starts_at.getTime() <= now.getTime())
    throw domainError('JOINING_CLOSED', 409);
  ensureVersion(row, input.expectedVersion);
  if (target.status !== 'pending') throw conflict('status', 'notPending');
  if (input.decision === 'reject') {
    await participation.setStatus(tx, target.id, 'rejected', userId, now);
    await emitSessionEvent(
      tx,
      sessionId,
      [target.user_id],
      'request.rejected',
      userId,
      now,
    );
    return result;
  }
  if ((await userStatus(tx, target.user_id)) !== 'active')
    throw conflict('status', 'notPending');
  await ensureNoBlock(tx, sessionId, row.host_id, target.user_id);
  if (row.confirmed >= row.capacity) throw domainError('TABLE_FULL', 409);
  await participation.setStatus(tx, target.id, 'approved', userId, now);
  await place(tx, sessionId, target, input.assignment ?? null);
  await emitSessionEvent(
    tx,
    sessionId,
    [target.user_id],
    'request.approved',
    userId,
    now,
  );
  return result;
}

/** Explicit slot (must fit) or default placement (preference, then first free). */
async function place(
  tx: Sql,
  sessionId: string,
  target: participation.ParticipationRow,
  wanted: SlotInput | null,
): Promise<void> {
  const groups = await store.listGroups(tx, sessionId);
  const used = await participation.slotUse(tx, sessionId);
  if (wanted) {
    const check = checkSlot(groups, used, target.id, {
      groupIndex: wanted.groupIndex,
      teamIndex: wanted.teamIndex ?? null,
      role: wanted.role?.trim() || null,
    });
    if (!check.ok)
      throw domainError('SLOT_UNAVAILABLE', 409, [
        { field: check.field, constraints: [check.reason] },
      ]);
    await participation.assign(
      tx,
      sessionId,
      target.id,
      check.group,
      check.slot,
    );
    return;
  }
  const fit = defaultSlot(groups, used, target.id, {
    groupIndex: target.preferred_group_index ?? undefined,
    teamIndex: target.preferred_team_index,
    role: target.preferred_role,
  });
  if (fit)
    await participation.assign(tx, sessionId, target.id, fit.group, fit.slot);
}

/** Host moves an approved player to another slot; never adds a seat. */
export async function assignSlot(
  tx: Sql,
  userId: string,
  sessionId: string,
  participationId: string,
  input: SlotInput & { expectedVersion: number },
  now: Date,
): Promise<void> {
  const row = await lockOwned(tx, userId, sessionId);
  const target = await participation.lockById(tx, sessionId, participationId);
  if (!target) throw notFound();
  ensureOpen(row, now);
  ensureVersion(row, input.expectedVersion);
  if (target.status !== 'approved') throw conflict('status', 'notApproved');
  await place(tx, sessionId, target, input);
}
