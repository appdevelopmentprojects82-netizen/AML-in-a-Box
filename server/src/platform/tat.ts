import { all } from './db.ts';
import type { Db } from './db.ts';

/**
 * Turnaround time (TAT) for the items in My Queue. 24 hours means one working day and 48 hours two working days. The clock runs only on
 * working days: Saturdays, Sundays and the public holidays the firm has listed for the country of its head office are left out.
 * Day boundaries are those of the head office. Every supported jurisdiction is in the UAE (UTC+4, no daylight saving).
 */
export const HEAD_OFFICE_UTC_OFFSET_HOURS = 4;
export type TatKind = 'ONBOARDING' | 'WATCHLIST' | 'ALERT' | 'GOAML';
export const TAT_HOURS: Record<TatKind, number> = { ALERT: 24, ONBOARDING: 48, WATCHLIST: 24, GOAML: 48 };
export type TatStatus = 'GREEN' | 'YELLOW' | 'RED';
export interface Tat { kind: TatKind; tatHours: number; elapsedHours: number; remainingHours: number; status: TatStatus }

const DAY_MS = 24 * 3600 * 1000;
const OFFSET_MS = HEAD_OFFICE_UTC_OFFSET_HOURS * 3600 * 1000;
const dayKey = (localMs: number) => new Date(localMs).toISOString().slice(0, 10);

export function holidayDates(db: Db, orgId: string): Set<string> {
  return new Set(all(db, 'SELECT holiday_date FROM firm_holidays WHERE org_id = ?', orgId).map((r) => r.holiday_date as string));
}

/** Hours between two moments that fall on working days (Monday to Friday, not a listed holiday). */
export function workingHoursBetween(fromIso: string, toIso: string, holidays: Set<string>): number {
  const from = Date.parse(fromIso); const to = Date.parse(toIso);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return 0;
  const a = from + OFFSET_MS; const b = to + OFFSET_MS; // head-office local time, read with the UTC getters
  let total = 0;
  for (let dayStart = Math.floor(a / DAY_MS) * DAY_MS; dayStart < b; dayStart += DAY_MS) {
    const dow = new Date(dayStart).getUTCDay();
    if (dow === 0 || dow === 6 || holidays.has(dayKey(dayStart))) continue;
    total += (Math.min(b, dayStart + DAY_MS) - Math.max(a, dayStart)) / 3600000;
  }
  return total;
}

/** Green while less than half the TAT has passed, yellow from half until the TAT is used up, red once it is overdue. */
export function evaluateTat(kind: TatKind, startedAt: string, holidays: Set<string>, nowIso: string = new Date().toISOString()): Tat {
  const tatHours = TAT_HOURS[kind];
  const elapsed = workingHoursBetween(startedAt, nowIso, holidays);
  const status: TatStatus = elapsed >= tatHours ? 'RED' : elapsed >= tatHours / 2 ? 'YELLOW' : 'GREEN';
  return { kind, tatHours, elapsedHours: Math.round(elapsed * 10) / 10, remainingHours: Math.round((tatHours - elapsed) * 10) / 10, status };
}
