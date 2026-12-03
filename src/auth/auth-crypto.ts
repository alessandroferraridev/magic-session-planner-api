import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

/** URL-safe random secret (default 256 bits). */
export function randomSecret(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** PKCE-style S256 challenge of a verifier (base64url, no padding). */
export function s256(value: string): string {
  return createHash('sha256').update(value).digest('base64url');
}

/** Keyed, privacy-preserving hash for installation IDs and IP buckets. */
export function keyedHash(key: string, value: string): string {
  return createHmac('sha256', key).update(value).digest('base64url');
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
export const AUTH_TRANSACTION_TTL_MS = 10 * 60 * 1000;
export const SESSION_INACTIVITY_MS = 30 * 24 * 60 * 60 * 1000;
export const SESSION_ABSOLUTE_MS = 90 * 24 * 60 * 60 * 1000;
