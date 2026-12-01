import { createHmac } from 'node:crypto';

const UUID_V7 =
  /^([0-9a-f]{8})-([0-9a-f]{4})-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const MAX_KEY_AGE_MS = 24 * 60 * 60 * 1000;
export const MAX_KEY_FUTURE_MS = 5 * 60 * 1000;

/** Unix milliseconds embedded in a UUIDv7 (RFC 9562), or null if not v7. */
export function uuidV7Timestamp(key: string): number | null {
  const match = UUID_V7.exec(key);
  if (!match?.[1] || !match[2]) return null;
  return Number.parseInt(`${match[1]}${match[2]}`, 16);
}

export type KeyAdmission = 'ok' | 'invalid' | 'expired';

/**
 * Admission for keys without an existing receipt: at most 24 hours old and
 * 5 minutes ahead of server time. Existing receipts are checked first by the
 * caller, so a known key replays regardless of its age within retention.
 */
export function admitNewKey(key: string, now: Date): KeyAdmission {
  const ts = uuidV7Timestamp(key);
  if (ts === null) return 'invalid';
  const delta = now.getTime() - ts;
  if (delta < -MAX_KEY_FUTURE_MS) return 'invalid';
  if (delta > MAX_KEY_AGE_MS) return 'expired';
  return 'ok';
}

/** Deterministic JSON with sorted keys, used for request digests. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

/** Keyed digest of route/action and normalized input. */
export function requestDigest(
  key: string,
  action: string,
  input: unknown,
): string {
  return createHmac('sha256', key)
    .update(`${action}\n${canonicalJson(input)}`)
    .digest('hex');
}
