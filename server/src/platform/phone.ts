/**
 * Phone numbers are kept in international form: "+" and the country code, then the number, with no spaces or dashes
 * (for example +971551234567 or +447911123456). A number typed with spaces, dashes, brackets, "00" or a UAE leading 0 is
 * converted; anything that cannot be made into that form is rejected.
 */
export const PHONE_HELP = 'Use the international format, for example +971551234567 (UAE) or +447911123456 (UK).';

export function normalizePhone(raw: string): { ok: true; value: string } | { ok: false } {
  let s = raw.trim().replace(/[\s\-.()]/g, '');
  if (s === '') return { ok: true, value: '' };
  if (s.startsWith('00')) s = '+' + s.slice(2);
  else if (/^0[2-9]\d{7,8}$/.test(s)) s = '+971' + s.slice(1);          // UAE national form: 0551234567 -> +971551234567
  else if (/^971\d{9}$/.test(s)) s = '+' + s;
  if (!/^\+[1-9]\d{7,14}$/.test(s)) return { ok: false };
  if (s.startsWith('+971') && s.length !== 13) return { ok: false };     // UAE numbers have 9 digits after +971
  return { ok: true, value: s };
}

/** For searching: the digits of whatever the user typed (a leading UAE 0 or 00 is dropped). */
export function phoneDigits(raw: string): string {
  const d = raw.replace(/\D/g, '');
  return d.startsWith('00') ? d.slice(2) : d;
}
