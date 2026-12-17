/** One date format for the whole product: dd-mmm-yyyy (for example 05-Jan-2026). Stored values stay ISO (yyyy-mm-dd). */
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-01-05" or "2026-01-05T14:30:00Z" -> "05-Jan-2026". Anything else is returned unchanged. */
export function dmy(v: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v ?? '');
  if (!m) return v ?? '';
  const mon = MON[Number(m[2]) - 1];
  return mon ? `${m[3]}-${mon}-${m[1]}` : (v ?? '');
}
/** ISO timestamp -> "05-Jan-2026 14:30 UTC"; "-" when empty. */
export function dmyTime(iso: string | null | undefined): string {
  return iso ? `${dmy(iso)} ${iso.slice(11, 16)} UTC` : '-';
}
/** Excel number format for date cells. */
export const XL_DATE = 'dd-mmm-yyyy';
export const XL_DATETIME = 'dd-mmm-yyyy hh:mm';
