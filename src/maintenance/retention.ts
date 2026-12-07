import type { Sql } from '../commands/command-store.js';
import { purgePendingDeletions } from '../account/account-deletion.js';
import { completeOverdue } from '../sessions/session-completion.js';

const DAY = 24 * 60 * 60 * 1000;

/** Retention rules from operations.md "Retention schedule". */
export const RETENTION = {
  /** Expired, revoked or inactive sessions keep a minimal tombstone this long. */
  sessionTombstoneMs: 30 * DAY,
  /** Inactivity limit that ends a session (authentication.md). */
  sessionInactivityMs: 30 * DAY,
  /** Consumed refresh tokens stay for reuse detection this long. */
  consumedRefreshTokenMs: 30 * DAY,
  /** Throttle buckets never outlive 24 hours. */
  throttleBucketMs: 1 * DAY,
  /** Terminal command receipts: 7-day logical replay, physical purge within 8 days. */
  commandReceiptMs: 8 * DAY,
  /** In-app notifications: 90 days from creation. */
  notificationMs: 90 * DAY,
  /** Push association: 90 days without a foreground registration. */
  pushDeviceInactivityMs: 90 * DAY,
  /** Per-device delivery diagnostics (tickets, receipts, errors). */
  pushDeliveryMs: 7 * DAY,
  /**
   * Scoreboard batch receipts: 30 days after the session end. Batches are
   * accepted until the end plus 24 hours, so 31 days after the last one.
   */
  gameAdjustmentMs: 31 * DAY,
} as const;

/** Rows deleted per table per run: bounded serverless-friendly batches. */
export const DEFAULT_BATCH = 5000;

export interface RetentionResult {
  authTransactions: number;
  authSessions: number;
  consumedRefreshTokens: number;
  throttleBuckets: number;
  commandOperations: number;
  notifications: number;
  pushDevices: number;
  pushDeliveries: number;
  gameAdjustments: number;
  completedSessions: number;
  purgedAccounts: number;
}

async function deleteBatch(
  tx: Sql,
  table: string,
  where: string,
  params: unknown[],
  batch: number,
) {
  const { rows } = await tx.query<{ n: number }>(
    `WITH doomed AS (SELECT ctid FROM ${table} WHERE ${where} LIMIT ${Number(batch)})
     , gone AS (DELETE FROM ${table} WHERE ctid IN (SELECT ctid FROM doomed) RETURNING 1)
     SELECT count(*)::int AS n FROM gone`,
    params,
  );
  return rows[0]?.n ?? 0;
}

/**
 * One bounded retention pass. Idempotent and safe to repeat; each table is
 * capped at `batch` rows so a backlog drains over several daily runs.
 */
export async function runRetention(
  tx: Sql,
  now: Date,
  batch = DEFAULT_BATCH,
): Promise<RetentionResult> {
  const ago = (ms: number) => new Date(now.getTime() - ms);
  return {
    // Single-use transactions are rejected by timestamp; rows go once expired.
    authTransactions: await deleteBatch(
      tx,
      'auth_transactions',
      'expires_at < $1',
      [now],
      batch,
    ),
    // A session ends at revocation, its absolute limit or after 30 days of
    // inactivity; its tombstone (and refresh hashes, by cascade) goes 30 days later.
    authSessions: await deleteBatch(
      tx,
      'auth_sessions',
      `LEAST(COALESCE(revoked_at, 'infinity'::timestamptz), absolute_expires_at, last_used_at + $2::interval) < $1`,
      [
        ago(RETENTION.sessionTombstoneMs),
        `${RETENTION.sessionInactivityMs / 1000} seconds`,
      ],
      batch,
    ),
    consumedRefreshTokens: await deleteBatch(
      tx,
      'refresh_tokens',
      'consumed_at < $1',
      [ago(RETENTION.consumedRefreshTokenMs)],
      batch,
    ),
    throttleBuckets: await deleteBatch(
      tx,
      'auth_throttle_buckets',
      'window_started_at < $1',
      [ago(RETENTION.throttleBucketMs)],
      batch,
    ),
    // Only terminal receipts: a nonterminal receipt is never purged and re-admitted.
    commandOperations: await deleteBatch(
      tx,
      'command_operations',
      'completed_at IS NOT NULL AND completed_at < $1',
      [ago(RETENTION.commandReceiptMs)],
      batch,
    ),
    notifications: await deleteBatch(
      tx,
      'notifications',
      'created_at < $1',
      [ago(RETENTION.notificationMs)],
      batch,
    ),
    pushDevices: await deleteBatch(
      tx,
      'push_devices',
      'last_seen_at < $1',
      [ago(RETENTION.pushDeviceInactivityMs)],
      batch,
    ),
    pushDeliveries: await deleteBatch(
      tx,
      'push_deliveries',
      'created_at < $1',
      [ago(RETENTION.pushDeliveryMs)],
      batch,
    ),
    gameAdjustments: await deleteBatch(
      tx,
      'game_adjustments',
      'applied_at < $1',
      [ago(RETENTION.gameAdjustmentMs)],
      batch,
    ),
    // Safety net for lost completion schedules (games ended over an hour ago).
    completedSessions: await completeOverdue(tx, now, batch),
    // Resumes account purges whose immediate attempt failed.
    purgedAccounts: await purgePendingDeletions(tx, now, Math.min(batch, 100)),
  };
}
