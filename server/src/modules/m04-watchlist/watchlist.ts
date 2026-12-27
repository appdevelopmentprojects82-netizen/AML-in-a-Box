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
export type WatchStatus = 'PENDING_APPROVAL' | 'ACTIVE' | 'REJECTED' | 'SUSPENDED';
export const LISTING_CATEGORIES = ['Sanctions Concerns', 'Money Laundering Concerns', 'Unsatisfactory KYC', 'Fraud Concerns', 'Pending Dues', 'Potential Customer'] as const;
export const WATCH_APPROVER_ROLES = ['CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER'];
export interface WatchEntry {
  status: WatchStatus; decidedBy: string | null; decidedAt: string | null; decisionNote: string | null; sourceAlertId: string | null;
  id: string; number: string; name: string; passportNo: string | null; nationalId: string | null; dateOfBirth: string | null; address: string | null;
  nationality: string | null; placeOfBirth: string | null; restriction: Restriction; reason: string; createdAt: string; createdBy: string | null; createdById: string | null;
  category: string | null; suspendedAt: string | null; suspensionReason: string | null;
  /** A removal or amendment request waiting for a checker. */
  pendingRequest: { id: string; type: 'REMOVAL' | 'AMENDMENT'; requestedBy: string; requestedById: string } | null;
  files: { id: string; fileName: string; sizeBytes: number; uploadedAt: string }[];
}
const KNOWN = new Set(COUNTRY_CODES);
const alnum = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
const clip = (v: unknown, n: number): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);

/** WL00001, WL00002, ... */
export const watchNumber = (n: number | null | undefined) => `WL${String(n ?? 0).padStart(5, '0')}`;

const dto = (r: any, who?: Map<string, string>, extra?: { pending?: Map<string, any>; files?: Map<string, any[]> }): WatchEntry => ({
  id: r.id, number: watchNumber(r.number), name: r.name, passportNo: r.passport_no, nationalId: r.national_id, dateOfBirth: r.date_of_birth, address: r.address, nationality: r.nationality,
  placeOfBirth: r.place_of_birth, restriction: r.restriction, reason: r.reason, createdAt: r.created_at, createdBy: r.created_by ? (who?.get(r.created_by) ?? 'user') : null, createdById: r.created_by ?? null,
  status: r.suspended_at ? 'SUSPENDED' : r.status, decidedBy: r.decided_by ? (who?.get(r.decided_by) ?? 'user') : null, decidedAt: r.decided_at, decisionNote: r.decision_note, sourceAlertId: r.source_alert_id,
  category: r.category ?? null, suspendedAt: r.suspended_at ?? null, suspensionReason: r.suspension_reason ?? null,
  pendingRequest: extra?.pending?.get(r.id) ?? null, files: extra?.files?.get(r.id) ?? [],
});

/** The entries that are in force: approved by a checker and not removed. Only these are used when screening. */
export function watchlistEntries(db: Db, orgId: string): WatchEntry[] {
  return all(db, "SELECT * FROM m04_watchlist WHERE org_id = ? AND removed_at IS NULL AND status = 'ACTIVE' AND suspended_at IS NULL ORDER BY created_at DESC, rowid DESC", orgId).map((r) => dto(r));
}

/** The whole watchlist database, newest first, including suspended entries (with the reason they were removed) and entries waiting for approval. */
export function listWatchlist(db: Db, orgId: string, q: string, filter: { status?: string; category?: string } = {}) {
  const who = new Map<string, string>(all(db, 'SELECT id, display_name FROM users WHERE org_id = ?', orgId).map((u) => [u.id, u.display_name]));
  const pending = new Map<string, any>(all(db, "SELECT * FROM m04_watchlist_requests WHERE org_id = ? AND status = 'PENDING'", orgId).map((r) => [r.entry_id, { id: r.id, type: r.type, requestedBy: who.get(r.requested_by) ?? 'user', requestedById: r.requested_by }]));
  const files = new Map<string, any[]>();
  for (const f of all(db, 'SELECT * FROM m04_watchlist_files WHERE org_id = ? ORDER BY uploaded_at', orgId)) {
    const l = files.get(f.entry_id) ?? []; l.push({ id: f.id, fileName: f.file_name, sizeBytes: f.size_bytes, uploadedAt: f.uploaded_at }); files.set(f.entry_id, l);
  }
  const text = q.trim().toLowerCase();
  const qa = alnum(q);
  return all(db, 'SELECT * FROM m04_watchlist WHERE org_id = ? AND removed_at IS NULL ORDER BY created_at DESC, rowid DESC', orgId).map((r) => dto(r, who, { pending, files }))
    .filter((e) => (!filter.status || e.status === filter.status) && (!filter.category || e.category === filter.category))
    .filter((e) => !text || e.number.toLowerCase().includes(text) || e.name.toLowerCase().includes(text) || (e.category ?? '').toLowerCase().includes(text) || (qa.length >= 3 && (alnum(e.passportNo ?? '').includes(qa) || alnum(e.nationalId ?? '').includes(qa))));
}

/** Reads and checks the details of an entry (used for a new entry and for an amendment). */
function readDetails(body: any, sourceAlertId: string | null = null) {
  const name = clip(body?.name, 200);
  if (!name || name.length < 2) throw bad('Enter the name (at least 2 characters)');
  if (!/[\p{L}\p{N}]/u.test(name)) throw bad('The name must contain letters');
  const restriction = body?.restriction;
  if (restriction !== 'RESTRICTED' && restriction !== 'PROHIBITED') throw bad('Choose Restricted or Prohibited');
  const reason = clip(body?.reason, 2000);
  if (!reason || reason.length < 3) throw bad('Give the reason for the restriction');
  const category = clip(body?.category, 60) ?? (sourceAlertId ? 'Sanctions Concerns' : null);
  if (!category || !(LISTING_CATEGORIES as readonly string[]).includes(category)) throw bad('Choose the listing category');
  const dob = clip(body?.dateOfBirth, 10);
  if (dob && (!/^\d{4}-\d{2}-\d{2}$/.test(dob) || new Date(`${dob}T00:00:00Z`).toISOString().slice(0, 10) !== dob)) throw bad('Date of birth must be a real date');
  const nationality = clip(body?.nationality, 2)?.toUpperCase() ?? null;
  if (nationality && !KNOWN.has(nationality)) throw bad('Nationality is not a recognised country');
  return { name, restriction: restriction as Restriction, reason, category, dob, nationality, nationalId: clip(body?.nationalId, 40)?.replace(/[\s-]/g, '') ?? null,
    passportNo: clip(body?.passportNo, 40), address: clip(body?.address, 500), placeOfBirth: clip(body?.placeOfBirth, 120) };
}

/** A new entry waits for a checker (someone other than the person who added it) before it is used in any screening. */
export function addWatchEntry(db: Db, actor: AuthUser, body: any, sourceAlertId: string | null = null): WatchEntry {
  const d = readDetails(body, sourceAlertId);
  const { name, restriction, reason, category, dob, nationality, nationalId } = d;
  const id = newId();
  tx(db, () => {
    if (one(db, 'SELECT 1 AS x FROM m04_watchlist WHERE org_id = ? AND removed_at IS NULL AND status <> \'REJECTED\' AND lower(name) = lower(?) AND coalesce(passport_no, \'\') = coalesce(?, \'\') AND suspended_at IS NULL', actor.orgId, name, d.passportNo)) {
      throw conflict('ALREADY_LISTED', 'This name is already on the watchlist');
    }
    // The next number for this firm; removed entries keep theirs, so a number is never reused.
    const number = (one(db, 'SELECT COALESCE(MAX(number), 0) AS n FROM m04_watchlist WHERE org_id = ?', actor.orgId)?.n ?? 0) + 1;
    run(db, `INSERT INTO m04_watchlist (id, number, org_id, name, passport_no, national_id, date_of_birth, address, nationality, place_of_birth, restriction, reason, created_by, created_at, status, source_alert_id, category)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?, ?)`,
      id, number, actor.orgId, name, d.passportNo, nationalId, dob, d.address, nationality, d.placeOfBirth, restriction, reason, actor.id, now(), sourceAlertId, category);
    // The audit trail holds ids and the restriction level, never the name.
    audit(db, { orgId: actor.orgId, actor, category: 'CDD', action: 'WATCHLIST_ADDED', objectType: 'WATCHLIST', objectId: id, details: { restriction, category, number: watchNumber(number), pendingApproval: true } });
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
export function matchWatchlist(entries: WatchEntry[], queryTokens: string[], input: { birthYear: number | null; passportNo?: string | null; nationalId?: string | null; passportNos?: string[]; nationalIds?: string[] }, floorPct: number, _thresholdPct: number): WatchHit[] {
  const out: WatchHit[] = [];
  // Every passport and national ID the customer holds is checked, not only the first.
  const pas = new Set([input.passportNo, ...(input.passportNos ?? [])].map((x) => alnum(x ?? '')).filter((x) => x.length >= 4));
  const nas = new Set([input.nationalId, ...(input.nationalIds ?? [])].map((x) => alnum(x ?? '')).filter((x) => x.length >= 4));
  for (const e of entries) {
    const tokens = normalizeName(e.name);
    let score = tokens.length ? scoreTokens(queryTokens, tokens) : 0;
    let kind = 'NAME';
    if (e.passportNo && pas.has(alnum(e.passportNo))) { score = 100; kind = 'PASSPORT_OR_REGISTRATION_NUMBER'; }
    else if (e.nationalId && nas.has(alnum(e.nationalId))) { score = 100; kind = 'NATIONAL_ID'; }
    if (score < floorPct) continue;
    const y = e.dateOfBirth ? Number(e.dateOfBirth.slice(0, 4)) : null;
    out.push({ entry: e, name: e.name, kind, score, birth: input.birthYear && y ? (input.birthYear === y ? 'MATCH' : 'NO_MATCH') : 'UNKNOWN' });
  }
  return out.sort((a, b) => b.score - a.score);
}


// ---- removal and amendment requests (maker-checker) -----------------------------------------------------------------

export interface WatchRequest { id: string; type: 'REMOVAL' | 'AMENDMENT'; entryId: string; number: string; name: string; reason: string; changes: Record<string, unknown>; requestedBy: string; requestedById: string; requestedAt: string; status: string; decisionNote: string | null }

const requestDto = (r: any, who: Map<string, string>): WatchRequest => {
  const e = r._entry;
  return { id: r.id, type: r.type, entryId: r.entry_id, number: watchNumber(e?.number), name: e?.name ?? '', reason: r.reason, changes: JSON.parse(r.payload), requestedBy: who.get(r.requested_by) ?? 'user', requestedById: r.requested_by, requestedAt: r.requested_at, status: r.status, decisionNote: r.decision_note };
};

const notifyApprovers = (db: Db, actor: AuthUser, text: string) => {
  for (const a of all(db, `SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id WHERE u.org_id = ? AND u.status = 'ACTIVE' AND u.id <> ? AND ur.role IN ('CDD_CHECKER','BUSINESS_HEAD','COMPLIANCE_OFFICER')`, actor.orgId, actor.id)) {
    notify(db, actor.orgId!, a.id, text, '/queue');
  }
};

/** Finds the one active entry a removal request is about, from what the maker typed: the WL number, or the name with the passport / registration number or national ID. */
export function findEntryForRequest(db: Db, orgId: string, body: any): any {
  const rows = all(db, "SELECT * FROM m04_watchlist WHERE org_id = ? AND removed_at IS NULL AND status = 'ACTIVE' AND suspended_at IS NULL", orgId);
  const idIn = typeof body?.entryId === 'string' ? body.entryId : null;
  if (idIn) { const e = rows.find((r) => r.id === idIn); if (!e) throw bad('That entry is not on the active watchlist'); return e; }
  const num = clip(body?.number, 20)?.toUpperCase().replace(/^WL0*/, '');
  if (num) { const e = rows.find((r) => String(r.number) === num); if (!e) throw bad('No active watchlist entry has that number'); return e; }
  const name = clip(body?.name, 200)?.toLowerCase(); const pa = alnum(clip(body?.passportNo, 40) ?? ''); const na = alnum(clip(body?.nationalId, 40) ?? '');
  if (!name && !pa && !na) throw bad('Give the WL number, or the name with the passport / registration number or national ID');
  const found = rows.filter((r) => (!name || r.name.toLowerCase() === name) && (!pa || alnum(r.passport_no ?? '') === pa) && (!na || alnum(r.national_id ?? '') === na));
  if (found.length === 0) throw bad('No active entry on the watchlist matches those details');
  if (found.length > 1) throw bad(`More than one entry matches (${found.map((r) => watchNumber(r.number)).join(', ')}). Give the WL number.`);
  return found[0];
}

function openRequest(db: Db, actor: AuthUser, entry: any, type: 'REMOVAL' | 'AMENDMENT', reason: string, payload: object): string {
  if (entry.status !== 'ACTIVE' || entry.suspended_at) throw conflict('NOT_ACTIVE', 'Only an active entry can be removed or amended');
  if (one(db, "SELECT 1 AS x FROM m04_watchlist_requests WHERE entry_id = ? AND status = 'PENDING'", entry.id)) throw conflict('REQUEST_PENDING', 'A request for this entry is already waiting for a checker');
  const id = newId();
  tx(db, () => {
    run(db, 'INSERT INTO m04_watchlist_requests (id, org_id, entry_id, type, payload, reason, requested_by, requested_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', id, actor.orgId, entry.id, type, JSON.stringify(payload), reason, actor.id, now());
    audit(db, { orgId: actor.orgId, actor, category: 'CDD', action: type === 'REMOVAL' ? 'WATCHLIST_REMOVAL_REQUESTED' : 'WATCHLIST_AMENDMENT_REQUESTED', objectType: 'WATCHLIST', objectId: entry.id, details: { number: watchNumber(entry.number), requestId: id } });
    notifyApprovers(db, actor, `${type === 'REMOVAL' ? 'Removal' : 'Amendment'} of ${watchNumber(entry.number)} was submitted for your approval (internal watchlist)`);
  });
  return id;
}

export function requestRemoval(db: Db, actor: AuthUser, body: any): { requestId: string; entryId: string } {
  const reason = clip(body?.reason, 2000);
  if (!reason || reason.length < 3) throw bad('Give the reason for removing the entry');
  const entry = findEntryForRequest(db, actor.orgId!, body);
  return { requestId: openRequest(db, actor, entry, 'REMOVAL', reason, {}), entryId: entry.id };
}

export function requestAmendment(db: Db, actor: AuthUser, entryId: string, body: any): { requestId: string; entryId: string } {
  const entry = one(db, 'SELECT * FROM m04_watchlist WHERE id = ? AND org_id = ? AND removed_at IS NULL', entryId, actor.orgId);
  if (!entry) throw bad('That entry was not found');
  const why = clip(body?.amendmentReason, 2000);
  if (!why || why.length < 3) throw bad('Give the reason for the amendment');
  const d = readDetails(body, entry.source_alert_id);
  const next = { name: d.name, restriction: d.restriction, category: d.category, reason: d.reason, passportNo: d.passportNo, nationalId: d.nationalId, dateOfBirth: d.dob, address: d.address, nationality: d.nationality, placeOfBirth: d.placeOfBirth };
  return { requestId: openRequest(db, actor, entry, 'AMENDMENT', why, next), entryId: entry.id };
}

/** Removal and amendment requests waiting for this person to decide. Never the ones they raised themselves. */
export function watchRequests(db: Db, orgId: string, user: AuthUser): WatchRequest[] {
  if (!user.roles.some((r) => WATCH_APPROVER_ROLES.includes(r))) return [];
  const who = new Map<string, string>(all(db, 'SELECT id, display_name FROM users WHERE org_id = ?', orgId).map((u) => [u.id, u.display_name]));
  return all(db, "SELECT * FROM m04_watchlist_requests WHERE org_id = ? AND status = 'PENDING' AND requested_by <> ? ORDER BY requested_at", orgId, user.id)
    .map((r) => requestDto({ ...r, _entry: one(db, 'SELECT number, name FROM m04_watchlist WHERE id = ?', r.entry_id) }, who));
}

export function decideRequest(db: Db, actor: AuthUser, requestId: string, decision: 'APPROVE' | 'REJECT', note: string): boolean {
  if (!actor.roles.some((r) => WATCH_APPROVER_ROLES.includes(r))) throw bad('Your profile cannot approve watchlist requests');
  return tx(db, () => {
    const r = one(db, 'SELECT * FROM m04_watchlist_requests WHERE id = ? AND org_id = ?', requestId, actor.orgId);
    if (!r) return false;
    if (r.status !== 'PENDING') throw conflict('ALREADY_DECIDED', 'This request has already been decided');
    if (r.requested_by === actor.id) throw conflict('SELF_APPROVAL', 'You cannot approve a request you raised yourself');
    if (decision === 'REJECT' && note.trim().length < 3) throw bad('Give the reason for rejecting');
    const e = one(db, 'SELECT * FROM m04_watchlist WHERE id = ?', r.entry_id);
    run(db, 'UPDATE m04_watchlist_requests SET status = ?, decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ?', decision === 'APPROVE' ? 'APPROVED' : 'REJECTED', actor.id, now(), note.trim() || null, requestId);
    if (decision === 'APPROVE') {
      if (r.type === 'REMOVAL') {
        // The entry is kept, as suspended: screenings no longer use it, the database still shows it with the reason.
        run(db, 'UPDATE m04_watchlist SET suspended_at = ?, suspended_by = ?, suspension_reason = ? WHERE id = ?', now(), actor.id, r.reason, r.entry_id);
      } else {
        const p = JSON.parse(r.payload);
        run(db, `UPDATE m04_watchlist SET name = ?, restriction = ?, category = ?, reason = ?, passport_no = ?, national_id = ?, date_of_birth = ?, address = ?, nationality = ?, place_of_birth = ? WHERE id = ?`,
          p.name, p.restriction, p.category, p.reason, p.passportNo, p.nationalId, p.dateOfBirth, p.address, p.nationality, p.placeOfBirth, r.entry_id);
      }
    }
    audit(db, { orgId: actor.orgId, actor, category: 'CDD', action: `WATCHLIST_${r.type}_${decision === 'APPROVE' ? 'APPROVED' : 'REJECTED'}`, objectType: 'WATCHLIST', objectId: r.entry_id, details: { number: watchNumber(e?.number), requestId } });
    notify(db, actor.orgId!, r.requested_by, `${r.type === 'REMOVAL' ? 'Removal' : 'Amendment'} of ${watchNumber(e?.number)} was ${decision === 'APPROVE' ? 'approved' : 'rejected'} (internal watchlist)`, '/watchlist');
    return true;
  });
}

/** Records files attached to an addition or a request. The file contents are kept by the document store. */
export function attachWatchFiles(db: Db, actor: AuthUser, entryId: string, requestId: string | null, files: { name: string; mime: string; size: number; key: string }[]): void {
  for (const f of files) run(db, 'INSERT INTO m04_watchlist_files (id, org_id, entry_id, request_id, file_name, mime_type, size_bytes, storage_key, uploaded_by, uploaded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    newId(), actor.orgId, entryId, requestId, f.name, f.mime, f.size, f.key, actor.id, now());
}
