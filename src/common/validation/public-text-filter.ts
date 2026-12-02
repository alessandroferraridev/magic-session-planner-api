/**
 * Deterministic, versioned filter for public session text (product-scope.md
 * "Account deletion and safety": no harassment, threats, impersonation or
 * disclosure of private information in public text). It runs on titles,
 * descriptions, notes and format labels before anything is saved.
 *
 * Contact details are rejected because public text is visible before host
 * approval: an email address or phone number would bypass approval-gated
 * disclosure. Operators extend the term lists with a new version.
 */
export const PUBLIC_TEXT_FILTER_VERSION = '2026-12-02.1';

/** Wording that presents user text as the service or its staff. */
const IMPERSONATION = [
  'magicsessionplanner',
  'msp staff',
  'msp team',
  'staff di msp',
  'team di msp',
];

/** Explicit threats (en/it), matched on normalized words. */
const THREATS = [
  'i will kill you',
  'ill kill you',
  'i will hurt you',
  'ti ammazzo',
  'ti uccido',
  'ti faccio del male',
];

const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/u;
/** Seven or more digits, optionally separated: a phone number. */
const PHONE = /(?:\+|\b)\d(?:[\s.()-]*\d){6,}/u;

function words(value: string): string {
  return ` ${value
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()} `;
}

export type PublicTextIssue = 'contact-details' | 'impersonation' | 'threat';

/** Null when allowed; otherwise the first rule the text breaks. */
export function publicTextIssue(value: string): PublicTextIssue | null {
  if (EMAIL.test(value) || PHONE.test(value)) return 'contact-details';
  const normalized = words(value);
  const compact = normalized.replace(/\s+/g, '');
  if (
    IMPERSONATION.some((term) =>
      term.includes(' ')
        ? normalized.includes(` ${term} `)
        : compact.includes(term),
    )
  )
    return 'impersonation';
  if (THREATS.some((term) => normalized.includes(` ${term} `))) return 'threat';
  return null;
}
