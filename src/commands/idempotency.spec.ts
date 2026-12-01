import { describe, expect, it } from '@jest/globals';
import {
  admitNewKey,
  canonicalJson,
  MAX_KEY_AGE_MS,
  requestDigest,
  uuidV7Timestamp,
} from './idempotency.js';

/** Builds a UUIDv7 for a given millisecond timestamp. */
export function uuidV7At(ms: number): string {
  const hex = ms.toString(16).padStart(12, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7abc-8def-0123456789ab`;
}

const NOW = new Date('2026-12-01T12:00:00.000Z');

describe('UUIDv7 idempotency keys', () => {
  it('extracts the embedded timestamp', () => {
    expect(uuidV7Timestamp(uuidV7At(NOW.getTime()))).toBe(NOW.getTime());
  });

  it.each([
    'not-a-uuid',
    '0b5d8a52-4c1f-4c53-9c4d-6f2f1a0b7c11', // v4
    '0190f5e2-1c2b-7abc-cdef-0123456789ab', // wrong variant
  ])('rejects non-v7 value %s', (key) => {
    expect(uuidV7Timestamp(key)).toBeNull();
    expect(admitNewKey(key, NOW)).toBe('invalid');
  });

  it('admits keys up to 24 hours old and up to 5 minutes ahead', () => {
    expect(admitNewKey(uuidV7At(NOW.getTime()), NOW)).toBe('ok');
    expect(admitNewKey(uuidV7At(NOW.getTime() - MAX_KEY_AGE_MS), NOW)).toBe(
      'ok',
    );
    expect(admitNewKey(uuidV7At(NOW.getTime() + 5 * 60_000), NOW)).toBe('ok');
  });

  it('classifies old keys as expired and far-future keys as invalid', () => {
    expect(admitNewKey(uuidV7At(NOW.getTime() - MAX_KEY_AGE_MS - 1), NOW)).toBe(
      'expired',
    );
    expect(admitNewKey(uuidV7At(NOW.getTime() + 5 * 60_000 + 1), NOW)).toBe(
      'invalid',
    );
  });
});

describe('request digests', () => {
  it('canonicalizes key order and ignores undefined fields', () => {
    expect(
      canonicalJson({ b: 1, a: { d: [1, { z: 1, y: 2 }], c: undefined } }),
    ).toBe('{"a":{"d":[1,{"y":2,"z":1}]},"b":1}');
  });

  it('is keyed, action-bound and order-independent', () => {
    const a = requestDigest('k'.repeat(32), 'POST /x', { a: 1, b: 2 });
    expect(requestDigest('k'.repeat(32), 'POST /x', { b: 2, a: 1 })).toBe(a);
    expect(requestDigest('k'.repeat(32), 'POST /y', { a: 1, b: 2 })).not.toBe(
      a,
    );
    expect(requestDigest('j'.repeat(32), 'POST /x', { a: 1, b: 2 })).not.toBe(
      a,
    );
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });
});
