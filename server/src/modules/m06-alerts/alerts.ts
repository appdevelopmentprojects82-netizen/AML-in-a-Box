import { all, newId, now, one, run, tx } from '../../platform/db.ts';
import type { Db } from '../../platform/db.ts';
import { audit } from '../../platform/audit.ts';
import { loadUser } from '../../platform/auth.ts';
import { bad, conflict } from '../../platform/http.ts';
import type { AuthUser } from '../../platform/http.ts';
import { isEntitled } from '../../platform/modules.ts';
import { notify } from '../../platform/firm.routes.ts';
import { getCddIdentityV1 } from '../m01-cdd/contracts.ts';
import { decideHit } from '../m02-sanctions/screening.ts';
import { addWatchEntry, watchNumber } from '../m04-watchlist/watchlist.ts';
import { createGoamlReport } from '../m07-sar/goaml.ts';

/**
 * M06 Alerts & Investigations. The overnight re-screening raises one alert per customer when a potential list match is
 * not yet decided. A maker takes the alert, investigates (notes, documents) and proposes a closure; a checker (never the same
 * person) approves it or returns it. Closing can also add the name to the internal watchlist and open a SAR draft; both of
 * those go through their own approval.
 */
export const DISPOSITIONS = ['FALSE_MATCH', 'TRUE_MATCH', 'CLOSED_SATISFACTORY', 'CLOSED_UNSATISFACTORY'] as const;
export type Disposition = (typeof DISPOSITIONS)[number];
export const ALERT_ACTIONS = ['ADD_TO_WATCHLIST', 'SAR_FILING'] as const;
export const ALERT_APPROVER_ROLES = ['CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER'];

export const alertNumber = (n: number) => `AL${String(n).padStart(5, '0')}`;

export function addAlertEvent(db: Db, alertId: string, orgId: string, actorId: string | null, action: string, note: string | null) {
  run(db, 'INSERT INTO m06_alert_events (id, alert_id, org_id, at, actor_id, action, note) VALUES (?, ?, ?, ?, ?, ?, ?)', newId(), alertId, orgId, now(), actorId, action, note);
}

/** Called after each overnight screening of a customer. Raises an alert only for matches that are still undecided and new. */
export function raiseAlertForScreening(db: Db, orgId: string, screeningId: string): string | null {
  if (!isEntitled(db, orgId, 'M06')) return null;
  const s = one(db, 'SELECT * FROM m02_screenings WHERE id = ? AND org_id = ?', screeningId, orgId);
  if (!s) return null;
  const hits = all(db, `SELECT h.source, h.ref FROM m02_hits h LEFT JOIN m02_current_decisions d ON d.hit_id = h.id
                         WHERE h.screening_id = ? AND h.band = 'POTENTIAL' AND d.hit_id IS NULL`, screeningId);
  if (hits.length === 0) return null;
  const signature = hits.map((h) => `${h.source}:${h.ref}`).sort().join('|');
  if (one(db, 'SELECT 1 AS x FROM m06_alerts WHERE org_id = ? AND COALESCE(customer_id, subject_name) = COALESCE(?, ?) AND signature = ?', orgId, s.customer_id, s.subject_name, signature)) return null;
  const id = newId();
  tx(db, () => {
    const number = (one(db, 'SELECT COALESCE(MAX(number), 0) AS n FROM m06_alerts WHERE org_id = ?', orgId)?.n ?? 0) + 1;
    run(db, `INSERT INTO m06_alerts (id, org_id, number, customer_id, customer_number, subject_name, screening_id, signature, status, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?)`, id, orgId, number, s.customer_id, s.customer_number, s.subject_name, screeningId, signature, now());
    addAlertEvent(db, id, orgId, null, 'RAISED', `Overnight screening: ${hits.length} potential match(es) need investigation`);
    audit(db, { orgId, actor: null, category: 'CDD', action: 'ALERT_RAISED', objectType: 'ALERT', objectId: id, details: { number: alertNumber(number), customerId: s.customer_id, hits: hits.length } });
    for (const m of all(db, `SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id WHERE u.org_id = ? AND u.status = 'ACTIVE' AND ur.role = 'CDD_MAKER'`, orgId)) {
      notify(db, orgId, m.id, `${alertNumber(number)}: new screening alert${s.customer_number ? ` for ${s.customer_number}` : ''} to investigate`, `/alerts/${id}`);
    }
  });
  return id;
}

const who = (db: Db, orgId: string) => new Map<string, string>(all(db, 'SELECT id, display_name FROM users WHERE org_id = ?', orgId).map((u) => [u.id, u.display_name]));

export function alertDto(db: Db, a: any, names = who(db, a.org_id)) {
  return {
    id: a.id, number: alertNumber(a.number), customerId: a.customer_id, customerNumber: a.customer_number, subjectName: a.subject_name, status: a.status,
    assignedTo: a.assigned_to ? names.get(a.assigned_to) ?? 'user' : null, assignedToId: a.assigned_to, createdAt: a.created_at,
    disposition: a.disposition, actions: JSON.parse(a.actions ?? '[]') as string[], findings: a.findings, proposedBy: a.proposed_by ? names.get(a.proposed_by) ?? 'user' : null, proposedById: a.proposed_by,
    submittedAt: a.submitted_at, decidedBy: a.decided_by ? names.get(a.decided_by) ?? 'user' : null, decidedAt: a.decided_at, decisionNote: a.decision_note, closedAt: a.closed_at,
    screeningId: a.screening_id,
  };
}

export function alertDetail(db: Db, orgId: string, id: string, user: AuthUser) {
  const a = one(db, 'SELECT * FROM m06_alerts WHERE id = ? AND org_id = ?', id, orgId);
  if (!a) return null;
  const names = who(db, orgId);
  const hits = all(db, `SELECT h.*, d.decision, d.reason AS decision_reason FROM m02_hits h LEFT JOIN m02_current_decisions d ON d.hit_id = h.id
                         WHERE h.screening_id = ? AND h.band = 'POTENTIAL' ORDER BY h.score DESC`, a.screening_id)
    .map((h) => ({ id: h.id, source: h.source, ref: h.ref, matchedName: h.matched_name, kind: h.matched_kind, score: h.score, birthYear: h.birth_year_match, decision: h.decision ?? null, decisionReason: h.decision_reason ?? null }));
  const isMaker = user.roles.includes('CDD_MAKER');
  const isApprover = user.roles.some((r) => ALERT_APPROVER_ROLES.includes(r));
  const mine = a.assigned_to === user.id;
  return {
    ...alertDto(db, a, names), hits,
    documents: all(db, 'SELECT * FROM m06_alert_documents WHERE alert_id = ? ORDER BY uploaded_at DESC', a.id).map((d) => ({ id: d.id, fileName: d.original_name, sizeBytes: d.size_bytes, uploadedAt: d.uploaded_at, uploadedBy: names.get(d.uploaded_by) ?? 'user' })),
    events: all(db, 'SELECT * FROM m06_alert_events WHERE alert_id = ? ORDER BY at, rowid', a.id).map((e) => ({ at: e.at, by: e.actor_id ? names.get(e.actor_id) ?? 'user' : 'System (overnight screening)', action: e.action, note: e.note })),
    permissions: {
      canTake: isMaker && a.status === 'OPEN' && !a.assigned_to,
      canInvestigate: isMaker && a.status === 'OPEN' && mine,
      canDecide: isApprover && a.status === 'PENDING_APPROVAL' && a.proposed_by !== user.id,
      selfApprovalBlocked: isApprover && a.status === 'PENDING_APPROVAL' && a.proposed_by === user.id,
    },
  };
}

export function takeAlert(db: Db, actor: AuthUser, id: string) {
  tx(db, () => {
    const a = one(db, 'SELECT * FROM m06_alerts WHERE id = ? AND org_id = ?', id, actor.orgId);
    if (!a) throw conflict('NOT_FOUND', 'Alert not found');
    if (a.status !== 'OPEN') throw conflict('NOT_OPEN', 'This alert is not open');
    if (a.assigned_to && a.assigned_to !== actor.id) throw conflict('ASSIGNED', 'This alert is already assigned to another maker');
    if (a.assigned_to === actor.id) return;
    run(db, 'UPDATE m06_alerts SET assigned_to = ? WHERE id = ?', actor.id, id);
    addAlertEvent(db, id, actor.orgId!, actor.id, 'TAKEN', 'Maker took the alert for investigation');
    audit(db, { orgId: actor.orgId, actor, category: 'CDD', action: 'ALERT_TAKEN', objectType: 'ALERT', objectId: id, details: {} });
  });
}

export function addAlertNote(db: Db, actor: AuthUser, id: string, text: string) {
  const a = one(db, 'SELECT * FROM m06_alerts WHERE id = ? AND org_id = ?', id, actor.orgId);
  if (!a || a.status !== 'OPEN' || a.assigned_to !== actor.id) throw conflict('NOT_YOURS', 'Only the maker who took an open alert can add investigation notes');
  if (text.trim().length < 2) throw bad('Write the note');
  addAlertEvent(db, id, actor.orgId!, actor.id, 'NOTE', text.trim().slice(0, 4000));
}

export function submitAlert(db: Db, actor: AuthUser, id: string, body: any) {
  const disposition = body?.disposition as Disposition;
  if (!DISPOSITIONS.includes(disposition)) throw bad('Choose how the alert is closed: false match, true match, closed satisfactory or closed unsatisfactory');
  const actions: string[] = Array.isArray(body?.actions) ? [...new Set<string>(body.actions.map(String))] : [];
  if (actions.some((x) => !(ALERT_ACTIONS as readonly string[]).includes(x))) throw bad('Unknown action');
  const findings = typeof body?.findings === 'string' ? body.findings.trim().slice(0, 6000) : '';
  if (findings.length < 10) throw bad('Describe the investigation and why you are closing the alert this way (at least 10 characters)');
  tx(db, () => {
    const a = one(db, 'SELECT * FROM m06_alerts WHERE id = ? AND org_id = ?', id, actor.orgId);
    if (!a || a.status !== 'OPEN' || a.assigned_to !== actor.id) throw conflict('NOT_YOURS', 'Only the maker who took an open alert can submit it for closure');
    run(db, `UPDATE m06_alerts SET status = 'PENDING_APPROVAL', disposition = ?, actions = ?, findings = ?, proposed_by = ?, submitted_at = ? WHERE id = ?`, disposition, JSON.stringify(actions), findings, actor.id, now(), id);
    addAlertEvent(db, id, actor.orgId!, actor.id, 'SUBMITTED', `Proposed closure: ${disposition.replace(/_/g, ' ').toLowerCase()}${actions.length ? `; actions: ${actions.join(', ').replace(/_/g, ' ').toLowerCase()}` : ''}`);
    audit(db, { orgId: actor.orgId, actor, category: 'CDD', action: 'ALERT_SUBMITTED', objectType: 'ALERT', objectId: id, details: { disposition, actions } });
    for (const c of all(db, `SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id WHERE u.org_id = ? AND u.status = 'ACTIVE' AND u.id <> ? AND ur.role IN ('CDD_CHECKER','BUSINESS_HEAD','COMPLIANCE_OFFICER')`, actor.orgId, actor.id)) {
      notify(db, actor.orgId!, c.id, `${alertNumber(a.number)} is waiting for your approval (alert closure)`, '/queue');
    }
  });
}

export function decideAlert(db: Db, actor: AuthUser, id: string, decision: 'APPROVE' | 'RETURN', note: string) {
  if (!actor.roles.some((r) => ALERT_APPROVER_ROLES.includes(r))) throw bad('Your profile cannot approve alerts');
  tx(db, () => {
    const a = one(db, 'SELECT * FROM m06_alerts WHERE id = ? AND org_id = ?', id, actor.orgId);
    if (!a || a.status !== 'PENDING_APPROVAL') throw conflict('NOT_PENDING', 'This alert is not waiting for approval');
    if (a.proposed_by === actor.id) throw conflict('SELF_APPROVAL', 'You cannot approve a closure you proposed yourself');
    if (decision === 'RETURN') {
      if (note.trim().length < 3) throw bad('Say what the maker needs to change');
      run(db, `UPDATE m06_alerts SET status = 'OPEN', decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ?`, actor.id, now(), note.trim(), id);
      addAlertEvent(db, id, actor.orgId!, actor.id, 'RETURNED', note.trim());
      audit(db, { orgId: actor.orgId, actor, category: 'CDD', action: 'ALERT_RETURNED', objectType: 'ALERT', objectId: id, details: {} });
      notify(db, actor.orgId!, a.proposed_by, `${alertNumber(a.number)} was returned to you`, `/alerts/${id}`);
      return;
    }
    const maker = loadUser(db, a.proposed_by);
    if (!maker) throw conflict('MAKER_GONE', 'The maker of this closure no longer exists');
    const actions: string[] = JSON.parse(a.actions);
    run(db, `UPDATE m06_alerts SET status = 'CLOSED', decided_by = ?, decided_at = ?, decision_note = ?, closed_at = ? WHERE id = ?`, actor.id, now(), note.trim() || null, now(), id);
    addAlertEvent(db, id, actor.orgId!, actor.id, 'APPROVED', note.trim() || 'Closure approved');
    // True or false match: the same decision is recorded on every undecided potential hit, so risk and screening status follow it.
    if (a.disposition === 'FALSE_MATCH' || a.disposition === 'TRUE_MATCH') {
      for (const h of all(db, `SELECT h.id FROM m02_hits h LEFT JOIN m02_current_decisions d ON d.hit_id = h.id WHERE h.screening_id = ? AND h.band = 'POTENTIAL' AND d.hit_id IS NULL`, a.screening_id)) {
        decideHit(db, maker, h.id, a.disposition, `Alert ${alertNumber(a.number)}: ${a.findings}`.slice(0, 2000), false);
      }
      addAlertEvent(db, id, actor.orgId!, null, 'HIT_DECISIONS', `All undecided potential matches recorded as ${a.disposition === 'TRUE_MATCH' ? 'true' : 'false'} matches`);
    }
    if (actions.includes('ADD_TO_WATCHLIST')) {
      const idn = a.customer_id ? getCddIdentityV1(db, a.org_id, a.customer_id) : null;
      const dob = idn?.data.DATE_OF_BIRTH && /^\d{4}-\d{2}-\d{2}$/.test(idn.data.DATE_OF_BIRTH) ? idn.data.DATE_OF_BIRTH : null;
      try {
        const w = addWatchEntry(db, maker, {
          name: a.subject_name, restriction: a.disposition === 'TRUE_MATCH' || a.disposition === 'CLOSED_UNSATISFACTORY' ? 'PROHIBITED' : 'RESTRICTED',
          reason: `From alert ${alertNumber(a.number)}: ${a.findings}`.slice(0, 2000), passportNo: idn?.data.PASSPORT_NUMBER, nationalId: idn?.data.NATIONAL_ID_NUMBER, dateOfBirth: dob,
          nationality: idn?.countries.nationality, address: idn?.data.ADDRESS,
        }, id);
        addAlertEvent(db, id, actor.orgId!, null, 'WATCHLIST_REQUESTED', `${w.number} was added to the internal watchlist and is waiting for approval`);
      } catch (e: any) {
        addAlertEvent(db, id, actor.orgId!, null, 'WATCHLIST_NOT_ADDED', e?.code === 'ALREADY_LISTED' ? 'Already on the internal watchlist' : String(e?.message ?? e).slice(0, 200));
      }
    }
    if (actions.includes('SAR_FILING')) {
      const rid = createGoamlReport(db, maker, { code: 'SAR', customerId: a.customer_id, sourceAlertId: id, narrative: `Raised from alert ${alertNumber(a.number)}.\n${a.findings}` });
      addAlertEvent(db, id, actor.orgId!, null, 'SAR_DRAFT_CREATED', `A SAR draft was created for the maker to complete (${one(db, 'SELECT reference FROM m07_reports WHERE id = ?', rid)?.reference})`);
    }
    audit(db, { orgId: actor.orgId, actor, category: 'CDD', action: 'ALERT_CLOSED', objectType: 'ALERT', objectId: id, details: { disposition: a.disposition, actions } });
    notify(db, actor.orgId!, a.proposed_by, `${alertNumber(a.number)} was approved and closed`, `/alerts/${id}`);
  });
}

/** Alerts waiting for this person: a maker's open alerts (their own and unassigned ones); an approver's closures to decide. */
export function alertQueue(db: Db, orgId: string, user: AuthUser) {
  const names = who(db, orgId);
  const isMaker = user.roles.includes('CDD_MAKER');
  const isApprover = user.roles.some((r) => ALERT_APPROVER_ROLES.includes(r));
  const maker = isMaker ? all(db, `SELECT * FROM m06_alerts WHERE org_id = ? AND status = 'OPEN' AND (assigned_to = ? OR assigned_to IS NULL) ORDER BY created_at`, orgId, user.id).map((a) => alertDto(db, a, names)) : [];
  const approvals = isApprover ? all(db, `SELECT * FROM m06_alerts WHERE org_id = ? AND status = 'PENDING_APPROVAL' AND proposed_by <> ? ORDER BY submitted_at`, orgId, user.id).map((a) => alertDto(db, a, names)) : [];
  return { maker, approvals };
}

/** Alerts of one customer, for the 360 database and reports. */
export function alertsForCustomer(db: Db, orgId: string, customerId: string) {
  const names = who(db, orgId);
  return all(db, 'SELECT * FROM m06_alerts WHERE org_id = ? AND customer_id = ? ORDER BY created_at DESC', orgId, customerId).map((a) => alertDto(db, a, names));
}

export { watchNumber };
