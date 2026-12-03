import type { Sql } from '../commands/command-store.js';

/**
 * Completion jobs (delivery-and-recovery.md "Scheduled lifecycle and
 * maintenance"). Publishing or moving the end time schedules completion by
 * session ID, completionGeneration and expected end; only end/lifecycle
 * changes advance the generation, so unrelated edits and membership changes
 * cannot suppress completion. Access and joining already follow the current
 * server time, so a late job changes no authorization. Framework-free.
 */
export interface CompletionTarget {
  sessionId: string;
  generation: number;
  endsAt: string;
}

export type CompletionResult = 'completed' | 'stale' | 'early';

export async function completeSession(
  tx: Sql,
  target: CompletionTarget,
  now: Date,
): Promise<CompletionResult> {
  const { rows } = await tx.query<{
    lifecycle: string;
    completion_generation: number;
    ends_at: Date;
  }>(
    `SELECT lifecycle, completion_generation, ends_at FROM sessions
      WHERE id = $1 FOR UPDATE`,
    [target.sessionId],
  );
  const row = rows[0];
  if (
    !row ||
    row.lifecycle !== 'published' ||
    row.completion_generation !== target.generation
  )
    return 'stale';
  if (row.ends_at.getTime() > now.getTime()) return 'early';
  await tx.query(
    `UPDATE sessions SET lifecycle = 'completed', version = version + 1, updated_at = $2
      WHERE id = $1`,
    [target.sessionId, now],
  );
  return 'completed';
}

/**
 * Daily safety net for schedules whose handoff failed: completes published
 * games that ended over an hour ago, in a bounded batch. It scans sessions,
 * never notifications.
 */
export async function completeOverdue(
  tx: Sql,
  now: Date,
  batch: number,
): Promise<number> {
  const { rows } = await tx.query<{ n: number }>(
    `WITH due AS (
       SELECT id FROM sessions
        WHERE lifecycle = 'published' AND ends_at < $1
        ORDER BY ends_at LIMIT ${Number(batch)}
        FOR UPDATE SKIP LOCKED)
     , done AS (
       UPDATE sessions s SET lifecycle = 'completed', version = version + 1, updated_at = $2
         FROM due WHERE s.id = due.id RETURNING 1)
     SELECT count(*)::int AS n FROM done`,
    [new Date(now.getTime() - 60 * 60 * 1000), now],
  );
  return (rows[0] as { n: number }).n;
}
