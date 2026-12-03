import type { Sql } from '../commands/command-store.js';
import { domainError } from '../commands/domain-error.js';
import * as store from './sessions-store.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/**
 * Framework-free session rules shared by the HTTP services and Workflow
 * steps (which are bundled without Nest). Errors are DomainErrors.
 */

/** data-and-api.md "Validation and admission limits". */
export const SESSION_LIMITS = {
  drafts: 10,
  published: 5,
  activeMemberships: 20,
  startHorizonMs: 90 * DAY,
  maxDurationMs: 24 * HOUR,
} as const;

export const notFound = () => domainError('NOT_FOUND', 404);
export const conflict = (field: string, constraint: string) =>
  domainError('CONFLICT', 409, [{ field, constraints: [constraint] }]);

/** Actor lock: always the first lock of a business mutation. */
export async function lockUser(
  tx: Sql,
  userId: string,
): Promise<string | null> {
  await tx.query(`SELECT id FROM users WHERE id = $1 FOR UPDATE`, [userId]);
  return userStatus(tx, userId);
}

/** Account status, or null for an unknown user (always one row). */
export async function userStatus(
  tx: Sql,
  userId: string,
): Promise<string | null> {
  const { rows } = await tx.query<{ status: string | null }>(
    `SELECT (SELECT status FROM users WHERE id = $1) AS status`,
    [userId],
  );
  return (rows[0] as { status: string | null }).status;
}

/**
 * Loads a session for a host-only mutation under the session lock: hides
 * drafts of others, forbids visible sessions of others.
 */
export async function lockOwned(
  tx: Sql,
  userId: string,
  sessionId: string,
): Promise<store.SessionRow> {
  if (!(await store.lockSession(tx, sessionId))) throw notFound();
  const row = (await store.findSession(tx, sessionId)) as store.SessionRow;
  if (row.host_id !== userId) {
    throw row.lifecycle === 'published'
      ? domainError('FORBIDDEN', 403)
      : notFound();
  }
  return row;
}

export function ensureOpen(row: store.SessionRow, now: Date): void {
  if (
    row.lifecycle === 'cancelled' ||
    row.lifecycle === 'completed' ||
    row.ends_at.getTime() <= now.getTime()
  )
    throw domainError('SESSION_CLOSED', 409);
}

export function ensureVersion(row: store.SessionRow, expected: number): void {
  if (row.version !== expected) throw conflict('expectedVersion', 'stale');
}

export async function checkMembershipCap(
  tx: Sql,
  userId: string,
  now: Date,
): Promise<void> {
  if (
    (await store.countActiveMemberships(tx, userId, now)) >=
    SESSION_LIMITS.activeMemberships
  )
    throw domainError('MEMBERSHIP_LIMIT_REACHED', 409);
}
