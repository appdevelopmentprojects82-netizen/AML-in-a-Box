import { now, one, run } from '../../platform/db.ts';
import type { Db } from '../../platform/db.ts';
import { defaultFetch, refreshAllLists } from './lists.ts';
import type { Fetcher } from './lists.ts';
import { runDailyRescreen } from './screening.ts';
import { refreshCountryRiskFeed } from '../m03-risk/country-risk.ts';

export const REFRESH_EVERY_MS = 60 * 60 * 1000;      // official lists: every hour
export const RESCREEN_EVERY_MS = 24 * 60 * 60 * 1000; // customer names: once a day
const TICK_MS = 5 * 60 * 1000;

function due(db: Db, job: string, everyMs: number): boolean {
  const s = one(db, 'SELECT last_started_at, last_outcome FROM m02_job_state WHERE job = ?', job);
  // A run that failed is tried again within the hour instead of waiting for the next day.
  const wait = s?.last_outcome === 'FAILED' ? Math.min(everyMs, REFRESH_EVERY_MS) : everyMs;
  return !s?.last_started_at || Date.now() - Date.parse(s.last_started_at) >= wait;
}
/** The overnight screening runs once a night, after 02:00 UAE time (22:00 UTC). If the application was off, it catches up on the next pass. */
export const OVERNIGHT_UTC_HOUR = 22;
export function dueOvernight(db: Db, job: string, at = new Date()): boolean {
  const s = one(db, 'SELECT last_started_at FROM m02_job_state WHERE job = ?', job);
  if (!s?.last_started_at) return true;
  const today = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate(), OVERNIGHT_UTC_HOUR);
  const lastBoundary = today > at.getTime() ? today - 24 * 60 * 60 * 1000 : today;
  return Date.parse(s.last_started_at) < lastBoundary;
}
function mark(db: Db, job: string, started: string, outcome: string, message: string) {
  run(db, `INSERT INTO m02_job_state (job, last_started_at, last_finished_at, last_outcome, message) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(job) DO UPDATE SET last_started_at = excluded.last_started_at, last_finished_at = excluded.last_finished_at, last_outcome = excluded.last_outcome, message = excluded.message`,
    job, started, now(), outcome, message.slice(0, 300));
}

/**
 * One scheduler pass. Jobs are "due" by wall-clock time stored in the database, so a laptop that slept or an
 * application that was stopped catches up on the next pass instead of silently skipping a refresh.
 * Order matters: lists are refreshed before the daily re-screening uses them.
 */
export async function runDueJobs(db: Db, fetcher: Fetcher = defaultFetch): Promise<{ refreshed: boolean; rescreened: boolean }> {
  const result = { refreshed: false, rescreened: false };
  if (due(db, 'LIST_REFRESH', REFRESH_EVERY_MS)) {
    const started = now();
    const r = await refreshAllLists(db, fetcher);
    const results = Object.values(r);
    const outcome = results.some((x) => x.outcome === 'FAILED') ? 'FAILED' : results.some((x) => x.outcome === 'CHANGED') ? 'CHANGED' : 'UNCHANGED';
    mark(db, 'LIST_REFRESH', started, outcome, Object.entries(r).map(([k, v]) => `${k}: ${v.message}`).join('. '));
    result.refreshed = true;
  }
  if (due(db, 'COUNTRY_RISK', RESCREEN_EVERY_MS)) {
    const started = now();
    try { const r = await refreshCountryRiskFeed(db); mark(db, 'COUNTRY_RISK', started, r.outcome, r.message); } catch (e: any) { mark(db, 'COUNTRY_RISK', started, 'FAILED', String(e?.message ?? e)); }
  }
  if (dueOvernight(db, 'DAILY_RESCREEN')) {
    const started = now();
    try {
      const r = runDailyRescreen(db);
      mark(db, 'DAILY_RESCREEN', started, 'DONE', `${r.screened} customer name(s) screened in ${r.firms} firm(s); ${r.newPending} new potential match(es); ${r.failed} failed`);
    } catch (e: any) {
      mark(db, 'DAILY_RESCREEN', started, 'FAILED', String(e?.message ?? e));
    }
    result.rescreened = true;
  }
  return result;
}

export function startScreeningJobs(db: Db): () => void {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try { await runDueJobs(db); } catch (e: any) { console.error(`[m02] scheduler pass failed: ${e?.message ?? e}`); } finally { running = false; }
  };
  const first = setTimeout(tick, 2_000);
  const timer = setInterval(tick, TICK_MS);
  return () => { clearTimeout(first); clearInterval(timer); };
}

export function jobStates(db: Db) {
  return ['LIST_REFRESH', 'DAILY_RESCREEN'].map((job) => {
    const s = one(db, 'SELECT * FROM m02_job_state WHERE job = ?', job);
    return { job, everyHours: job === 'LIST_REFRESH' ? 1 : 24, lastStartedAt: s?.last_started_at ?? null, lastFinishedAt: s?.last_finished_at ?? null, lastOutcome: s?.last_outcome ?? null, message: s?.message ?? '' };
  });
}
