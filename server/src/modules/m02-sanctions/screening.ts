import { all, newId, now, one, run, tx } from '../../platform/db.ts';
import type { Db } from '../../platform/db.ts';
import { audit } from '../../platform/audit.ts';
import { bad, conflict } from '../../platform/http.ts';
import type { AuthUser } from '../../platform/http.ts';
import { isEntitled } from '../../platform/modules.ts';
import { notify } from '../../platform/firm.routes.ts';
import { listCddReportRowsV1 } from '../m01-cdd/contracts.ts';
import { LIST_SOURCES, entriesOfVersion, latestVersion } from './lists.ts';
import type { ListSource } from './lists.ts';
import { normalizeName, scoreTokens } from './matching.ts';
import { watchlistEntries, matchWatchlist } from '../m04-watchlist/watchlist.ts';
import { appetiteHits } from '../m03-risk/appetite.ts';
import { dmy, dmyTime } from '../../platform/dates.ts';
import { raiseAlertForScreening } from '../m06-alerts/alerts.ts';

/** Only results of 80% or more are kept and shown; anything lower is simply "No Match Found". */
export const DEFAULT_THRESHOLD = 80;
export const DEFAULT_FLOOR = 80;
const MAX_HITS = 50;

export function settingsFor(db: Db, orgId: string) {
  const s = one(db, 'SELECT * FROM m02_settings WHERE org_id = ?', orgId);
  return { thresholdPct: (s?.threshold_pct ?? DEFAULT_THRESHOLD) as number, floorPct: (s?.floor_pct ?? DEFAULT_FLOOR) as number, isDefault: !s, updatedAt: (s?.updated_at ?? null) as string | null };
}

export type ScreeningStatus = 'NO_MATCH' | 'PENDING_REVIEW' | 'TRUE_MATCH' | 'FALSE_MATCH';

export interface ScreenInput {
  orgId: string;
  name: string;
  subjectType: 'INDIVIDUAL' | 'ENTITY';
  birthYear: number | null;
  customerId: string | null;
  customerNumber: string | null;
  trigger: 'MANUAL' | 'CDD_CASE' | 'DAILY_RESCREEN';
  actor: AuthUser | null;
  /** Free text the user gives about the name (who the person is). Stored with the screening and used by the adverse-media search. */
  contextNote?: string | null;
  /** Identifiers known from the case; an exact passport / ID match with an internal watchlist entry is a potential match whatever the name. */
  passportNo?: string | null;
  nationalId?: string | null;
  /** Every passport and national ID the customer holds (one per nationality). */
  passportNos?: string[];
  nationalIds?: string[];
  /** Country codes of the person's nationalities, checked against the firm's risk appetite. */
  nationalityCodes?: string[];
}

/**
 * Compares one name with every entry of the newest stored version of each official list. Results at or above the
 * firm's threshold are "potential matches" that need a reviewer decision. Results between the floor and the
 * threshold are still stored and shown ("below threshold"); nothing the algorithm finds above the floor is hidden.
 * Lists that were not available are recorded on the screening so a result is never read as covering them.
 */
export function runScreening(db: Db, input: ScreenInput): string {
  const q = normalizeName(input.name);
  if (q.length === 0) throw bad('Enter a name to screen');
  const { thresholdPct, floorPct } = settingsFor(db, input.orgId);
  const used: { source: ListSource | 'INTERNAL'; versionId: string; fetchedAt: string; generatedAt: string | null }[] = [];
  const missing: string[] = [];
  const entries = [];
  for (const source of Object.keys(LIST_SOURCES) as ListSource[]) {
    const v = latestVersion(db, source);
    if (!v) { missing.push(source); continue; }
    used.push({ source, versionId: v.id, fetchedAt: v.fetched_at, generatedAt: v.source_generated_at });
    entries.push(...entriesOfVersion(db, v.id));
  }
  const watch = watchlistEntries(db, input.orgId);
  const internalFound = matchWatchlist(watch, q, input, floorPct, thresholdPct);
  if (used.length === 0 && watch.length === 0) throw conflict('NO_LISTS_LOADED', 'No official sanctions list has been loaded yet, so nothing can be screened');

  const found: { entry: (typeof entries)[number]; name: string; kind: string; score: number; birth: 'MATCH' | 'NO_MATCH' | 'UNKNOWN' }[] = [];
  for (const entry of entries) {
    let best: { name: string; kind: string; score: number } | null = null;
    for (const n of entry.names) {
      const score = scoreTokens(q, n.tokens);
      if (!best || score > best.score) best = { name: n.name, kind: n.kind, score };
    }
    if (!best || best.score < floorPct) continue;
    const birth = input.birthYear && entry.birthYears.length ? (entry.birthYears.includes(input.birthYear) ? 'MATCH' : 'NO_MATCH') : 'UNKNOWN';
    found.push({ entry, ...best, birth });
  }
  found.sort((a, b) => b.score - a.score || a.entry.primaryName.localeCompare(b.entry.primaryName));
  // Never drop a potential match to fit the cap: keep all of them, then fill with below-threshold results.
  const potential = found.filter((f) => f.score >= thresholdPct);
  const below = found.filter((f) => f.score < thresholdPct).slice(0, Math.max(0, MAX_HITS - potential.length));
  const hits = [...potential, ...below];
  // The firm's own watchlist is always searched; it is listed as a source even when it is empty.
  used.push({ source: 'INTERNAL', versionId: 'internal', fetchedAt: now(), generatedAt: null });

  const id = newId();
  tx(db, () => {
    run(db, `INSERT INTO m02_screenings (id, org_id, subject_name, subject_type, birth_year, customer_id, customer_number, trigger_type, run_by, run_at, threshold_pct, floor_pct, lists_used, lists_missing, context_note, appetite)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, input.orgId, input.name.trim(), input.subjectType, input.birthYear, input.customerId, input.customerNumber, input.trigger, input.actor?.id ?? null, now(),
      thresholdPct, floorPct, JSON.stringify(used), JSON.stringify(missing), input.contextNote?.trim() || null,
      JSON.stringify(appetiteHits(db, input.orgId, input.nationalityCodes ?? [])));
    for (const h of hits) {
      const hitId = newId();
      run(db, `INSERT INTO m02_hits (id, screening_id, org_id, entry_id, source, ref, matched_name, matched_kind, score, band, birth_year_match)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        hitId, id, input.orgId, h.entry.id, h.entry.source, h.entry.ref, h.name, h.kind, h.score, h.score >= thresholdPct ? 'POTENTIAL' : 'BELOW_THRESHOLD', h.birth);
      if (input.customerId) carryForward(db, input.orgId, input.customerId, hitId, h.entry.source, h.entry.ref, h.entry.contentHash, h.name);
    }
    for (const w of internalFound) {
      run(db, `INSERT INTO m02_hits (id, screening_id, org_id, entry_id, source, ref, matched_name, matched_kind, score, band, birth_year_match, watch_snapshot)
               VALUES (?, ?, ?, NULL, 'INTERNAL', ?, ?, ?, ?, ?, ?, ?)`,
        newId(), id, input.orgId, w.entry.number, w.name, w.kind, w.score, w.score >= thresholdPct ? 'POTENTIAL' : 'BELOW_THRESHOLD', w.birth, JSON.stringify(w.entry));
    }
    // Names are personal data: the audit event holds ids and counts only.
    audit(db, { orgId: input.orgId, actor: input.actor, category: 'CDD', action: 'SANCTIONS_SCREENING_RUN', objectType: 'SCREENING', objectId: id,
      details: { trigger: input.trigger, customerId: input.customerId, potential: potential.length + internalFound.filter((w) => w.score >= thresholdPct).length, belowThreshold: below.length, internalHits: internalFound.length, listsMissing: missing } });
  });
  return id;
}

/**
 * A reviewer's FALSE_MATCH for the same customer, same list entry (unchanged content) and same matched name is
 * carried into the new screening as a visibly labelled decision, so a settled false match does not need to be
 * re-decided every day. A TRUE_MATCH is never carried forward.
 */
function carryForward(db: Db, orgId: string, customerId: string, hitId: string, source: string, ref: string, contentHash: string, matchedName: string) {
  const prior = one(db, `SELECT d.id, d.decided_at, d.reason FROM m02_current_decisions d
                           JOIN m02_hits h ON h.id = d.hit_id JOIN m02_screenings s ON s.id = h.screening_id JOIN m02_list_entries e ON e.id = h.entry_id
                          WHERE d.org_id = ? AND s.customer_id = ? AND h.source = ? AND h.ref = ? AND h.matched_name = ? AND e.content_hash = ?
                            AND d.decision = 'FALSE_MATCH' ORDER BY d.decided_at DESC LIMIT 1`, orgId, customerId, source, ref, matchedName, contentHash);
  if (!prior) return;
  run(db, `INSERT INTO m02_decisions (id, org_id, hit_id, decision, reason, actor_id, decided_at, carried_from) VALUES (?, ?, ?, 'FALSE_MATCH', ?, NULL, ?, ?)`,
    newId(), orgId, hitId, `Carried forward from the false-match decision of ${dmy(prior.decided_at)} (same customer, same unchanged list entry). Original reason: ${prior.reason}`.slice(0, 2000), now(), prior.id);
}

export function statusOf(db: Db, screeningId: string): ScreeningStatus {
  const rows = all(db, `SELECT h.band, d.decision FROM m02_hits h LEFT JOIN m02_current_decisions d ON d.hit_id = h.id WHERE h.screening_id = ?`, screeningId);
  if (rows.some((r) => r.decision === 'TRUE_MATCH')) return 'TRUE_MATCH';
  const potential = rows.filter((r) => r.band === 'POTENTIAL');
  if (potential.some((r) => !r.decision)) return 'PENDING_REVIEW';
  if (potential.length > 0) return 'FALSE_MATCH';
  return 'NO_MATCH';
}

/**
 * Records a true / false match decision. A result that already has one can be changed only when `canAmend` is true (the
 * maker, while the case is a draft or was referred back). The change is a new row that points at the one it replaces;
 * the earlier decision and its reason stay on record.
 */
export function decideHit(db: Db, actor: AuthUser, hitId: string, decision: 'TRUE_MATCH' | 'FALSE_MATCH', reason: string, canAmend = false) {
  tx(db, () => {
    const hit = one(db, 'SELECT * FROM m02_hits WHERE id = ? AND org_id = ?', hitId, actor.orgId);
    if (!hit) return null;
    const current = one(db, 'SELECT id, decision FROM m02_current_decisions WHERE hit_id = ?', hitId);
    if (current && !canAmend) throw conflict('ALREADY_DECIDED', 'This result already has a decision, and it can no longer be changed: the case has been submitted or you are not its maker');
    if (current && current.decision === decision) throw conflict('NO_CHANGE', `This result is already recorded as ${decision === 'TRUE_MATCH' ? 'a true match' : 'a false match'}`);
    run(db, 'INSERT INTO m02_decisions (id, org_id, hit_id, decision, reason, actor_id, decided_at, supersedes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', newId(), hit.org_id, hitId, decision, reason, actor.id, now(), current?.id ?? null);
    audit(db, { orgId: hit.org_id, actor, category: 'CDD', action: current ? 'SANCTIONS_DECISION_AMENDED' : 'SANCTIONS_DECISION', objectType: 'SCREENING', objectId: hit.screening_id, details: { hitId, decision } });
    return hit;
  });
  return one(db, 'SELECT screening_id FROM m02_hits WHERE id = ?', hitId)?.screening_id as string | undefined;
}

/** Latest screening result per customer, for CDD screens and reports (Contract `ScreeningStatus.v1`). */
export function latestScreeningStatusV1(db: Db, orgId: string): Map<string, { status: ScreeningStatus; runAt: string; screeningId: string; listsMissing: string[] }> {
  const out = new Map<string, { status: ScreeningStatus; runAt: string; screeningId: string; listsMissing: string[] }>();
  if (!isEntitled(db, orgId, 'M02')) return out;
  for (const s of all(db, `SELECT s.* FROM m02_screenings s WHERE s.org_id = ? AND s.customer_id IS NOT NULL
                            AND s.rowid = (SELECT MAX(s2.rowid) FROM m02_screenings s2 WHERE s2.org_id = s.org_id AND s2.customer_id = s.customer_id)`, orgId)) {
    out.set(s.customer_id, { status: statusOf(db, s.id), runAt: s.run_at, screeningId: s.id, listsMissing: JSON.parse(s.lists_missing) });
  }
  return out;
}

/**
 * Contract `ScreeningTrueHit.v1` (used by M03): does this customer have a recorded TRUE match? The latest screening
 * decides, with one conservative exception: while the latest screening is merely pending review, an earlier TRUE match
 * still counts (the rating can only go down after a reviewer has looked again and decided otherwise).
 */
export function trueMatchFor(db: Db, orgId: string, customerId: string): { available: boolean; trueMatch: boolean; screeningId: string | null; status: ScreeningStatus | null; basis: 'LATEST' | 'EARLIER_STILL_PENDING' | 'NONE' } {
  if (!isEntitled(db, orgId, 'M02')) return { available: false, trueMatch: false, screeningId: null, status: null, basis: 'NONE' };
  const rows = all(db, 'SELECT id FROM m02_screenings WHERE org_id = ? AND customer_id = ? ORDER BY rowid DESC', orgId, customerId);
  if (rows.length === 0) return { available: true, trueMatch: false, screeningId: null, status: null, basis: 'NONE' };
  const latest = statusOf(db, rows[0].id);
  if (latest === 'TRUE_MATCH') return { available: true, trueMatch: true, screeningId: rows[0].id, status: latest, basis: 'LATEST' };
  if (latest === 'PENDING_REVIEW') {
    const earlier = rows.slice(1).find((r) => statusOf(db, r.id) === 'TRUE_MATCH');
    if (earlier) return { available: true, trueMatch: true, screeningId: earlier.id, status: 'TRUE_MATCH', basis: 'EARLIER_STILL_PENDING' };
  }
  return { available: true, trueMatch: false, screeningId: rows[0].id, status: latest, basis: 'NONE' };
}

// ---- daily re-screening ---------------------------------------------------------------------

/**
 * Re-screens the NAME of every approved customer of every firm that has M02 (and M01) enabled, against the newest
 * stored lists. Officers are notified only when a customer newly shows a potential match that needs a decision.
 */
export function runDailyRescreen(db: Db, onlyOrgId?: string): { firms: number; screened: number; newPending: number; failed: number } {
  const total = { firms: 0, screened: 0, newPending: 0, failed: 0 };
  for (const org of all(db, "SELECT id FROM organizations WHERE status = 'ACTIVE'").filter((o) => !onlyOrgId || o.id === onlyOrgId)) {
    if (!isEntitled(db, org.id, 'M02') || !isEntitled(db, org.id, 'M01')) continue;
    total.firms++;
    const officers = all(db, `SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id WHERE u.org_id = ? AND u.status = 'ACTIVE' AND ur.role = 'COMPLIANCE_OFFICER'`, org.id);
    for (const c of listCddReportRowsV1(db, org.id).filter((r) => r.status === 'APPROVED' && r.name.trim())) {
      try {
        const before = one(db, 'SELECT id FROM m02_screenings WHERE org_id = ? AND customer_id = ? ORDER BY rowid DESC LIMIT 1', org.id, c.customerId);
        const beforePending = before ? statusOf(db, before.id) === 'PENDING_REVIEW' : false;
        const id = runScreening(db, { orgId: org.id, name: c.name, subjectType: c.customerType === 'COMPANY' ? 'ENTITY' : 'INDIVIDUAL', birthYear: null,
          customerId: c.customerId, customerNumber: c.customerNumber, trigger: 'DAILY_RESCREEN', actor: null });
        total.screened++;
        // Overnight screening: a match that is still undecided becomes an alert for a maker to investigate (once per set of matches).
        raiseAlertForScreening(db, org.id, id);
        if (statusOf(db, id) === 'PENDING_REVIEW' && !beforePending) {
          total.newPending++;
          for (const o of officers) notify(db, org.id, o.id, `Sanctions screening: ${c.customerNumber} has a potential match that needs your decision`, `/sanctions/screenings/${id}`);
        }
      } catch {
        total.failed++;
      }
    }
  }
  return total;
}
