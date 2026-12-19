import { all, newId, now, one, run, tx } from '../../platform/db.ts';
import type { Db } from '../../platform/db.ts';
import { audit } from '../../platform/audit.ts';
import { bad, conflict } from '../../platform/http.ts';
import type { AuthUser } from '../../platform/http.ts';
import { notify } from '../../platform/firm.routes.ts';
import { COUNTRY_CODES } from '../m01-cdd/template.ts';
import { normalizeName, scoreTokens } from '../m02-sanctions/matching.ts';

/**
 * Internal watchlist (M04): the firm's own list of people and companies it will not deal with (RESTRICTED) or must not
 * deal with at all (PROHIBITED), each with the reason. Every screening also searches this list. Only the name, the
 * restriction and the reason are mandatory; the other identity details sharpen the match. The "passport number" field also
 * holds a company registration number.
 */
export type Restriction = 'RESTRICTED' | 'PROHIBITED';
export type WatchStatus = 'PENDING_APPROVAL' | 'ACTIVE' | 'REJECTED';
export const WATCH_APPROVER_ROLES = ['CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER'];
export interface WatchEntry {
  status: WatchStatus; decidedBy: string | null; decidedAt: string | null; decisionNote: string | null; sourceAlertId: string | null;
  id: string; number: string; name: string; passportNo: string | null; nationalId: string | null; dateOfBirth: string | null; address: string | null;
  nationality: string | null; placeOfBirth: string | null; restriction: Restriction; reason: string; createdAt: string; createdBy: string | null; createdById: string | null;
}
const KNOWN = new Set(COUNTRY_CODES);
const alnum = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
const clip = (v: unknown, n: number): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);

/** WL00001, WL00002, ... */
export const watchNumber = (n: number | null | undefined) => `WL${String(n ?? 0).padStart(5, '0')}`;

const dto = (r: any, who?: Map<string, string>): WatchEntry => ({
  id: r.id, number: watchNumber(r.number), name: r.name, passportNo: r.passport_no, nationalId: r.national_id, dateOfBirth: r.date_of_birth, address: r.address, nationality: r.nationality,
  placeOfBirth: r.place_of_birth, restriction: r.restriction, reason: r.reason, createdAt: r.created_at, createdBy: r.created_by ? (who?.get(r.created_by) ?? 'user') : null, createdById: r.created_by ?? null,
  status: r.status, decidedBy: r.decided_by ? (who?.get(r.decided_by) ?? 'user') : null, decidedAt: r.decided_at, decisionNote: r.decision_note, sourceAlertId: r.source_alert_id,
});

/** The entries that are in force: approved by a checker and not removed. Only these are used when screening. */
export function watchlistEntries(db: Db, orgId: string): WatchEntry[] {
  return all(db, "SELECT * FROM m04_watchlist WHERE org_id = ? AND removed_at IS NULL AND status = 'ACTIVE' ORDER BY created_at DESC, rowid DESC", orgId).map((r) => dto(r));
}

export function listWatchlist(db: Db, orgId: string, q: string) {
  const who = new Map<string, string>(all(db, 'SELECT id, display_name FROM users WHERE org_id = ?', orgId).map((u) => [u.id, u.display_name]));
  const text = q.trim().toLowerCase();
  const qa = alnum(q);
  return all(db, 'SELECT * FROM m04_watchlist WHERE org_id = ? AND removed_at IS NULL ORDER BY created_at DESC, rowid DESC', orgId).map((r) => dto(r, who))
    .filter((e) => !text || e.number.toLowerCase().includes(text) || e.name.toLowerCase().includes(text) || (qa.length >= 3 && (alnum(e.passportNo ?? '').includes(qa) || alnum(e.nationalId ?? '').includes(qa))));
}

/** A new entry waits for a checker (someone other than the person who added it) before it is used in any screening. */
export function addWatchEntry(db: Db, actor: AuthUser, body: any, sourceAlertId: string | null = null): WatchEntry {
  const name = clip(body?.name, 200);
  if (!name || name.length < 2) throw bad('Enter the name (at least 2 characters)');
  if (!/[\p{L}\p{N}]/u.test(name)) throw bad('The name must contain letters');
  const restriction = body?.restriction;
  if (restriction !== 'RESTRICTED' && restriction !== 'PROHIBITED') throw bad('Choose Restricted or Prohibited');
  const reason = clip(body?.reason, 2000);
  if (!reason || reason.length < 3) throw bad('Give the reason for the restriction');
  const dob = clip(body?.dateOfBirth, 10);
  if (dob && (!/^\d{4}-\d{2}-\d{2}$/.test(dob) || new Date(`${dob}T00:00:00Z`).toISOString().slice(0, 10) !== dob)) throw bad('Date of birth must be a real date');
  const nationality = clip(body?.nationality, 2)?.toUpperCase() ?? null;
  if (nationality && !KNOWN.has(nationality)) throw bad('Nationality is not a recognised country');
  const nationalId = clip(body?.nationalId, 40)?.replace(/[\s-]/g, '') ?? null;
  const id = newId();
  tx(db, () => {
    if (one(db, 'SELECT 1 AS x FROM m04_watchlist WHERE org_id = ? AND removed_at IS NULL AND status <> \'REJECTED\' AND lower(name) = lower(?) AND coalesce(passport_no, \'\') = coalesce(?, \'\')', actor.orgId, name, clip(body?.passportNo, 40))) {
      throw conflict('ALREADY_LISTED', 'This name is already on the watchlist');
    }
    // The next number for this firm; removed entries keep theirs, so a number is never reused.
    const number = (one(db, 'SELECT COALESCE(MAX(number), 0) AS n FROM m04_watchlist WHERE org_id = ?', actor.orgId)?.n ?? 0) + 1;
    run(db, `INSERT INTO m04_watchlist (id, number, org_id, name, passport_no, national_id, date_of_birth, address, nationality, place_of_birth, restriction, reason, created_by, created_at, status, source_alert_id)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?)`,
      id, number, actor.orgId, name, clip(body?.passportNo, 40), nationalId, dob, clip(body?.address, 500), nationality, clip(body?.placeOfBirth, 120), restriction, reason, actor.id, now(), sourceAlertId);
    // The audit trail holds ids and the restriction level, never the name.
    audit(db, { orgId: actor.orgId, actor, category: 'CDD', action: 'WATCHLIST_ADDED', objectType: 'WATCHLIST', objectId: id, details: { restriction, number: watchNumber(number), pendingApproval: true } });
    for (const a of all(db, `SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id WHERE u.org_id = ? AND u.status = 'ACTIVE' AND u.id <> ? AND ur.role IN ('CDD_CHECKER','BUSINESS_HEAD','COMPLIANCE_OFFICER')`, actor.orgId, actor.id)) {
      notify(db, actor.orgId!, a.id, `${watchNumber(number)} was submitted for your approval (internal watchlist)`, '/queue');
    }
  });
  return dto(one(db, 'SELECT * FROM m04_watchlist WHERE id = ?', id));
}

/** Entries waiting for this person to approve or reject. Never the ones they added themselves. */
export function watchApprovals(db: Db, orgId: string, user: AuthUser): WatchEntry[] {
  if (!user.roles.some((r) => WATCH_APPROVER_ROLES.includes(r))) return [];
  const who = new Map<string, string>(all(db, 'SELECT id, display_name FROM users WHERE org_id = ?', orgId).map((u) => [u.id, u.display_name]));
  return all(db, "SELECT * FROM m04_watchlist WHERE org_id = ? AND removed_at IS NULL AND status = 'PENDING_APPROVAL' AND created_by <> ? ORDER BY created_at, rowid", orgId, user.id).map((r) => dto(r, who));
}

export function decideWatchEntry(db: Db, actor: AuthUser, id: string, decision: 'APPROVE' | 'REJECT', note: string): WatchEntry | null {
  if (!actor.roles.some((r) => WATCH_APPROVER_ROLES.includes(r))) throw bad('Your profile cannot approve watchlist entries');
  tx(db, () => {
    const e = one(db, "SELECT * FROM m04_watchlist WHERE id = ? AND org_id = ? AND removed_at IS NULL", id, actor.orgId);
    if (!e) return;
    if (e.status !== 'PENDING_APPROVAL') throw conflict('ALREADY_DECIDED', 'This entry has already been decided');
    if (e.created_by === actor.id) throw conflict('SELF_APPROVAL', 'You cannot approve an entry you added yourself');
    if (decision === 'REJECT' && note.trim().length < 3) throw bad('Give the reason for rejecting');
    run(db, 'UPDATE m04_watchlist SET status = ?, decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ?', decision === 'APPROVE' ? 'ACTIVE' : 'REJECTED', actor.id, now(), note.trim() || null, id);
    audit(db, { orgId: actor.orgId, actor, category: 'CDD', action: decision === 'APPROVE' ? 'WATCHLIST_APPROVED' : 'WATCHLIST_REJECTED', objectType: 'WATCHLIST', objectId: id, details: { number: watchNumber(e.number) } });
    if (e.created_by) notify(db, actor.orgId!, e.created_by, `${watchNumber(e.number)} was ${decision === 'APPROVE' ? 'approved' : 'rejected'} (internal watchlist)`, '/watchlist');
  });
  const r = one(db, 'SELECT * FROM m04_watchlist WHERE id = ? AND org_id = ?', id, actor.orgId);
  return r ? dto(r) : null;
}

/**
 * An entry still waiting for a checker is the maker's unfinished work: the person who added it can delete it for good.
 * Once a checker has decided, or when it came from an alert closure, it stays on record (it can only be removed with a reason).
 */
export function deleteWatchDraft(db: Db, actor: AuthUser, id: string): boolean {
  return tx(db, () => {
    const e = one(db, 'SELECT * FROM m04_watchlist WHERE id = ? AND org_id = ? AND removed_at IS NULL', id, actor.orgId);
    if (!e) return false;
    if (e.created_by !== actor.id) throw bad('Only the person who added this entry can delete it');
    if (e.status !== 'PENDING_APPROVAL' || e.source_alert_id) throw conflict('NOT_A_DRAFT', 'Only an entry that is still waiting for approval can be deleted');
    run(db, 'DELETE FROM m04_watchlist WHERE id = ?', id);
    audit(db, { orgId: actor.orgId, actor, category: 'CDD', action: 'WATCHLIST_DRAFT_DELETED', objectType: 'WATCHLIST', objectId: id, details: { number: watchNumber(e.number) } });
    return true;
  });
}

export function removeWatchEntry(db: Db, actor: AuthUser, id: string, reason: string): boolean {
  return tx(db, () => {
    const e = one(db, 'SELECT * FROM m04_watchlist WHERE id = ? AND org_id = ? AND removed_at IS NULL', id, actor.orgId);
    if (!e) return false;
    run(db, 'UPDATE m04_watchlist SET removed_at = ?, removed_by = ?, removal_reason = ? WHERE id = ?', now(), actor.id, reason, id);
    audit(db, { orgId: actor.orgId, actor, category: 'CDD', action: 'WATCHLIST_REMOVED', objectType: 'WATCHLIST', objectId: id, details: { restriction: e.restriction } });
    return true;
  });
}

export interface WatchHit { entry: WatchEntry; name: string; kind: string; score: number; birth: 'MATCH' | 'NO_MATCH' | 'UNKNOWN' }

/** Compares a screened name (and, when known, passport / ID number) with the watchlist. Identifier matches score 100. */
export function matchWatchlist(entries: WatchEntry[], queryTokens: string[], input: { birthYear: number | null; passportNo?: string | null; nationalId?: string | null }, floorPct: number, _thresholdPct: number): WatchHit[] {
  const out: WatchHit[] = [];
  const pa = alnum(input.passportNo ?? '');
  const na = alnum(input.nationalId ?? '');
  for (const e of entries) {
    const tokens = normalizeName(e.name);
    let score = tokens.length ? scoreTokens(queryTokens, tokens) : 0;
    let kind = 'NAME';
    if (pa.length >= 4 && e.passportNo && alnum(e.passportNo) === pa) { score = 100; kind = 'PASSPORT_OR_REGISTRATION_NUMBER'; }
    else if (na.length >= 4 && e.nationalId && alnum(e.nationalId) === na) { score = 100; kind = 'NATIONAL_ID'; }
    if (score < floorPct) continue;
    const y = e.dateOfBirth ? Number(e.dateOfBirth.slice(0, 4)) : null;
    out.push({ entry: e, name: e.name, kind, score, birth: input.birthYear && y ? (input.birthYear === y ? 'MATCH' : 'NO_MATCH') : 'UNKNOWN' });
  }
  return out.sort((a, b) => b.score - a.score);
}
