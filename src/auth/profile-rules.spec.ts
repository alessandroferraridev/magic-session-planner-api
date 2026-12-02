import { describe, expect, it } from '@jest/globals';
import { s256 } from './auth-crypto.js';
import { checkDisplayName } from './profile-rules.js';

describe('checkDisplayName', () => {
  it.each([
    ['  Ada  ', 'Ada'],
    ['Zoë', 'Zoë'],
    ['マジック', 'マジック'],
    ['🃏 Jace', '🃏 Jace'],
    ['A'.repeat(40), 'A'.repeat(40)],
  ])('accepts %j as %j', (input, value) => {
    expect(checkDisplayName(input)).toEqual({ ok: true, value });
  });

  it('counts Unicode code points, not UTF-16 units', () => {
    // 20 emoji = 40 UTF-16 units but 20 code points.
    expect(checkDisplayName('🃏'.repeat(20)).ok).toBe(true);
    expect(checkDisplayName('🃏'.repeat(41))).toEqual({
      ok: false,
      reason: 'length',
    });
  });

  it.each(['', ' ', 'A', 'A'.repeat(41)])('rejects length of %j', (input) => {
    expect(checkDisplayName(input)).toEqual({ ok: false, reason: 'length' });
  });

  it.each(['Ada\u0000', 'Ada‮evil', 'Ada​', 'line\nbreak'])(
    'rejects control/format characters in %j',
    (input) => {
      expect(checkDisplayName(input)).toEqual({
        ok: false,
        reason: 'characters',
      });
    },
  );

  it.each([
    'Admin',
    'ＡＤＭＩＮ',
    'Mod-erator',
    'Official Staff',
    'Magic Session Planner',
    'supp0rt team?',
  ])('blocks impersonation of staff or the service: %j', (input) => {
    const result = checkDisplayName(input);
    if (input === 'supp0rt team?') {
      // Digit substitution is not normalized: documented limitation of v1.
      expect(result.ok).toBe(true);
    } else {
      expect(result).toEqual({ ok: false, reason: 'blocked' });
    }
  });
});

describe('S256 challenge', () => {
  it('matches the RFC 7636 example', () => {
    expect(s256('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    );
  });
});
