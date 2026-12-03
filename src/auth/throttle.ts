import type { Sql } from '../commands/command-store.js';

export interface ThrottleRule {
  limit: number;
  windowMs: number;
}

export interface ThrottleResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

/**
 * Atomic fixed-window counter shared by all serverless instances
 * (PostgreSQL upsert). Bucket keys carry only keyed hashes, and buckets are
 * reset after their window, never longer than 24 hours (operations.md).
 */
export async function hit(
  tx: Sql,
  bucket: string,
  rule: ThrottleRule,
  now: Date,
): Promise<ThrottleResult> {
  const windowStart = new Date(now.getTime() - rule.windowMs);
  const { rows } = await tx.query<{ hits: number; window_started_at: Date }>(
    `INSERT INTO auth_throttle_buckets (bucket, window_started_at, hits)
     VALUES ($1, $2, 1)
     ON CONFLICT (bucket) DO UPDATE SET
       hits = CASE WHEN auth_throttle_buckets.window_started_at <= $3 THEN 1
                   ELSE auth_throttle_buckets.hits + 1 END,
       window_started_at = CASE WHEN auth_throttle_buckets.window_started_at <= $3 THEN $2
                   ELSE auth_throttle_buckets.window_started_at END
     RETURNING hits, window_started_at`,
    [bucket, now, windowStart],
  );
  // INSERT ... ON CONFLICT DO UPDATE ... RETURNING always yields one row.
  const row = rows[0] as { hits: number; window_started_at: Date };
  if (row.hits <= rule.limit) return { allowed: true, retryAfterSeconds: 0 };
  const resetAt = new Date(row.window_started_at).getTime() + rule.windowMs;
  return {
    allowed: false,
    retryAfterSeconds: Math.max(1, Math.ceil((resetAt - now.getTime()) / 1000)),
  };
}

export const THROTTLE_RULES = {
  /** Start/exchange: 10 per ten minutes per installation and per IP bucket. */
  signIn: { limit: 10, windowMs: 10 * 60 * 1000 },
  /** Refresh: 60 per minute per auth session. */
  refresh: { limit: 60, windowMs: 60 * 1000 },
  /** Linking/unlinking/deletion: 5 per hour per user. */
  sensitive: { limit: 5, windowMs: 60 * 60 * 1000 },
} as const satisfies Record<string, ThrottleRule>;
