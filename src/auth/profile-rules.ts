/**
 * Public display-name rules (authentication.md "Identity and onboarding",
 * data-and-api.md limits): 2-40 Unicode code points after trimming, no control
 * or format characters, plus a small versioned deterministic filter.
 */
export const DISPLAY_NAME_FILTER_VERSION = '2026-12-02.1';

/**
 * Terms that would let a public name impersonate staff or the service.
 * Operators extend this list with a new version; it is matched on a
 * normalized form (case, width, diacritics and separators removed).
 */
const BLOCKED_TERMS = [
  'admin',
  'administrator',
  'moderator',
  'support',
  'staff',
  'official',
  'operator',
  'magicsessionplanner',
];

/**
 * Policy (terms, community rules, privacy information) version users must
 * acknowledge. Bump it when the published policy changes.
 */
export const CURRENT_POLICY_VERSION = '2026-12-02';

export type DisplayNameCheck =
  | { ok: true; value: string }
  | { ok: false; reason: 'length' | 'characters' | 'blocked' };

function compact(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

export function checkDisplayName(input: string): DisplayNameCheck {
  const value = input.normalize('NFC').trim();
  if (/[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}]/u.test(value))
    return { ok: false, reason: 'characters' };
  // Code points, as specified (not UTF-16 units or grapheme clusters).
  const length = Array.from(value).length;
  if (length < 2 || length > 40) return { ok: false, reason: 'length' };
  const key = compact(value);
  if (BLOCKED_TERMS.some((term) => key.includes(term)))
    return { ok: false, reason: 'blocked' };
  return { ok: true, value };
}
