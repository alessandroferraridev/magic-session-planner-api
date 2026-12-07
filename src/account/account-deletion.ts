import * as authStore from '../auth/auth-store.js';
import type { Sql } from '../commands/command-store.js';
import { domainError } from '../commands/domain-error.js';
import { supersede } from '../commands/user-command-execution.js';
import * as participation from '../sessions/participation-store.js';
import { emitSessionEvent, memberIds } from '../sessions/session-events.js';
import * as store from '../sessions/sessions-store.js';

/**
 * Immediate account deletion (product-scope.md "Account deletion and
 * safety", data-and-api.md "Immediate security transactions"). One
 * transaction, under the user's lock: the account becomes unavailable, every
 * auth session and push association is revoked, queued commands are
 * superseded, active hosted games are cancelled (HOST_UNAVAILABLE) and active
 * memberships elsewhere are withdrawn, with recipient events, plus the
 * deletion ledger. Physical purge runs afterwards and is resumable.
 * Framework-free.
 */
export interface DeletionResult {
  requestId: string;
  /** True when this call committed the effects (false: replay). */
  created: boolean;
}

export async function deleteAccount(
  tx: Sql,
  userId: string,
  proof: { issuer: string; subject: string },
  now: Date,
): Promise<DeletionResult> {
  const user = await authStore.lockUser(tx, userId);
  if (!user) throw domainError('ACCOUNT_UNAVAILABLE', 403);
  if (user.status === 'deleting') {
    const { rows } = await tx.query<{ id: string }>(
      `SELECT id FROM deletion_requests WHERE user_id = $1`,
      [userId],
    );
    return { requestId: (rows[0] as { id: string }).id, created: false };
  }
  if (user.status !== 'active') throw domainError('ACCOUNT_UNAVAILABLE', 403);
  const identities = await authStore.lockUserIdentities(tx, userId);
  if (
    !identities.some(
      (i) => i.issuer === proof.issuer && i.subject === proof.subject,
    )
  )
    throw domainError('PROVIDER_CREDENTIAL_INVALID', 401);

  await tx.query(
    `UPDATE users SET status = 'deleting', updated_at = $2 WHERE id = $1`,
    [userId, now],
  );
  // Own queued commands can never run for an unavailable account.
  const { rows: open } = await tx.query<{ id: string }>(
    `SELECT id FROM command_operations
      WHERE actor_key = $1 AND status IN ('prepared', 'queued', 'running')
      ORDER BY id FOR UPDATE`,
    [userId],
  );
  await supersede(
    tx,
    open.map((r) => r.id),
    now,
  );

  // Every active game the account hosts or plays in, locked in UUID order.
  const { rows: affected } = await tx.query<{ id: string }>(
    `SELECT s.id FROM sessions s
      WHERE s.host_id = $1 AND s.lifecycle IN ('draft', 'published')
     UNION
     SELECT p.session_id FROM participations p
       JOIN sessions s ON s.id = p.session_id
      WHERE p.user_id = $1 AND NOT p.is_host
        AND p.status IN ('pending', 'approved')
        AND s.lifecycle = 'published'
     ORDER BY 1`,
    [userId],
  );
  for (const { id } of affected) {
    await store.lockSession(tx, id);
    const row = (await store.findSession(tx, id)) as store.SessionRow;
    if (row.host_id === userId) {
      if (row.lifecycle !== 'draft' && row.lifecycle !== 'published') continue;
      await store.updateSession(
        tx,
        id,
        {
          lifecycle: 'cancelled',
          cancel_reason: 'HOST_UNAVAILABLE',
          cancelled_at: now,
          completion_generation: row.completion_generation + 1,
        },
        now,
      );
      if (row.lifecycle === 'published')
        await emitSessionEvent(
          tx,
          id,
          await memberIds(tx, id),
          'session.cancelled',
          null,
          now,
        );
      continue;
    }
    const own = await participation.lockOwn(tx, id, userId);
    if (!own || (own.status !== 'pending' && own.status !== 'approved'))
      continue;
    await participation.setStatus(tx, own.id, 'withdrawn', userId, now);
    // No name: the host only learns that a seat was released.
    await emitSessionEvent(
      tx,
      id,
      [row.host_id],
      'request.withdrawn',
      null,
      now,
    );
  }

  for (const identity of identities)
    if (identity.revocation_credential)
      await authStore.insertRevocation(tx, {
        provider: 'apple',
        credential: identity.revocation_credential,
        now,
      });
  await authStore.revokeUserSessions(tx, userId, 'account-deleted', now);
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO deletion_requests (user_id, requested_at, effects_committed_at)
     VALUES ($1, $2, $2) RETURNING id`,
    [userId, now],
  );
  return { requestId: (rows[0] as { id: string }).id, created: true };
}

/**
 * Physical purge of one deletion request: deletes the account row, which
 * cascades to identities, sessions, venues, memberships, notifications,
 * blocks and push devices. Idempotent; the ledger row stays.
 */
export async function purgeDeletion(
  tx: Sql,
  requestId: string,
  now: Date,
): Promise<boolean> {
  const { rows } = await tx.query<{ user_id: string }>(
    `SELECT user_id FROM deletion_requests
      WHERE id = $1 AND purged_at IS NULL FOR UPDATE SKIP LOCKED`,
    [requestId],
  );
  const row = rows[0];
  if (!row) return false;
  // Scoreboards keep the numbers and show "Deleted player" (scoreboard.md).
  await tx.query(
    `UPDATE game_side_members SET display_name = NULL WHERE user_id = $1`,
    [row.user_id],
  );
  await tx.query(`DELETE FROM users WHERE id = $1 AND status = 'deleting'`, [
    row.user_id,
  ]);
  await tx.query(`UPDATE deletion_requests SET purged_at = $2 WHERE id = $1`, [
    requestId,
    now,
  ]);
  return true;
}

/** Daily resume of purges whose handoff failed (bounded batch). */
export async function purgePendingDeletions(
  tx: Sql,
  now: Date,
  batch: number,
): Promise<number> {
  const { rows } = await tx.query<{ id: string }>(
    `SELECT id FROM deletion_requests WHERE purged_at IS NULL
      ORDER BY requested_at LIMIT ${Number(batch)}`,
  );
  let purged = 0;
  for (const { id } of rows) if (await purgeDeletion(tx, id, now)) purged += 1;
  return purged;
}
