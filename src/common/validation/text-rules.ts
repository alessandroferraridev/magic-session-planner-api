/**
 * Plain-text field rules (data-and-api.md "Validation and admission limits"):
 * NFC, trimmed, lengths in Unicode code points, no control/format characters.
 * Multi-line fields additionally allow line breaks.
 */
export type TextCheck =
  { ok: true; value: string } | { ok: false; reason: 'length' | 'characters' };

const FORBIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}]/u;
const FORBIDDEN_MULTILINE = /[^\P{Cc}\n]|[\p{Cf}\p{Cs}\p{Co}\p{Cn}]/u;

export function checkText(
  input: string,
  min: number,
  max: number,
  options: { multiline?: boolean } = {},
): TextCheck {
  const value = input.normalize('NFC').replace(/\r\n?/g, '\n').trim();
  const forbidden = options.multiline ? FORBIDDEN_MULTILINE : FORBIDDEN;
  if (forbidden.test(value)) return { ok: false, reason: 'characters' };
  const length = Array.from(value).length;
  if (length < min || length > max) return { ok: false, reason: 'length' };
  return { ok: true, value };
}

/** True for an IANA timezone name the runtime knows (e.g. Europe/Rome). */
export function isTimeZone(value: string): boolean {
  if (!/^[A-Za-z][A-Za-z0-9_+\-/]{0,63}$/.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
