import type { Sql } from '../commands/command-store.js';
import type { AppleClient } from './apple-client.js';
import { decryptCredential } from './credential-cipher.js';

const MINUTE = 60 * 1000;
const MAX_BACKOFF_MS = 24 * 60 * MINUTE;

export interface RevocationRunResult {
  revoked: number;
  failed: number;
}

/**
 * Retryable provider grant revocation (unlink/deletion). Rows hold only the
 * encrypted credential; a success deletes the row, a failure backs off
 * exponentially (1 minute doubling, at most 24 hours). Rows are claimed with
 * SKIP LOCKED so concurrent runners never revoke twice.
 */
export async function processProviderRevocations(
  tx: Sql,
  deps: { apple: AppleClient; credentialKey: Buffer },
  now: Date,
  limit = 20,
): Promise<RevocationRunResult> {
  const { rows } = await tx.query<{
    id: string;
    credential: Buffer;
    attempts: number;
  }>(
    `SELECT id, credential, attempts FROM provider_revocations
      WHERE next_attempt_at <= $1
      ORDER BY next_attempt_at LIMIT $2 FOR UPDATE SKIP LOCKED`,
    [now, limit],
  );
  const result: RevocationRunResult = { revoked: 0, failed: 0 };
  for (const row of rows) {
    try {
      const credential = decryptCredential(deps.credentialKey, row.credential);
      await deps.apple.revoke(credential);
      await tx.query('DELETE FROM provider_revocations WHERE id = $1', [
        row.id,
      ]);
      result.revoked += 1;
    } catch (error) {
      const attempts = row.attempts + 1;
      const delay = Math.min(MAX_BACKOFF_MS, MINUTE * 2 ** (attempts - 1));
      await tx.query(
        `UPDATE provider_revocations
            SET attempts = $2, next_attempt_at = $3, last_error = $4
          WHERE id = $1`,
        [
          row.id,
          attempts,
          new Date(now.getTime() + delay),
          ((error as { reason?: string }).reason ?? 'error').slice(0, 64),
        ],
      );
      result.failed += 1;
    }
  }
  return result;
}
