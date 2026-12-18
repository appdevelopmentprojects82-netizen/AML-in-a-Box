import { all, one } from '../../platform/db.ts';
import type { Db } from '../../platform/db.ts';
import { isEntitled } from '../../platform/modules.ts';
import { caseTrail } from '../m01-cdd/case-trail.ts';
import { DOC_CATEGORIES } from '../m01-cdd/documents.ts';
import { statusOf } from '../m02-sanctions/screening.ts';
import { alertsForCustomer } from '../m06-alerts/alerts.ts';
import { reportsForCustomer } from '../m07-sar/goaml.ts';

export interface HistoryEntry { at: string; kind: 'ONBOARDING' | 'DOCUMENT' | 'ID_RENEWAL' | 'SCREENING' | 'RISK' | 'ALERT' | 'GOAML'; title: string; detail: string; status?: string; link?: string }

const SCREEN_TEXT: Record<string, string> = { NO_MATCH: 'No match', PENDING_REVIEW: 'Potential match, awaiting review', TRUE_MATCH: 'True match', FALSE_MATCH: 'False match' };
const TRIGGER_TEXT: Record<string, string> = { MANUAL: 'Manual screening', CDD_CASE: 'Screening from the onboarding case', DAILY_RESCREEN: 'Overnight screening' };
const word = (s: string) => s.replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase());

/**
 * Everything that has happened to one customer, newest first: onboarding steps, documents (including renewed ID documents
 * uploaded after approval), screenings, risk assessments, alerts and their outcome, and GoAML reports. Used by the 360 Database and the
 * customer reports so both show the same history.
 */
export function customerHistory(db: Db, orgId: string, customerId: string): HistoryEntry[] {
  const c = one(db, 'SELECT * FROM cdd_customers WHERE id = ? AND org_id = ?', customerId, orgId);
  if (!c) return [];
  const out: HistoryEntry[] = [];
  for (const t of caseTrail(db, c)) out.push({ at: t.at, kind: 'ONBOARDING', title: t.action, detail: [`Revision ${t.revisionNo}`, `by ${t.actor}`, t.comment].filter(Boolean).join(' · '), link: `/cdd/${customerId}` });

  const approvedAt: string | null = one(db, "SELECT MIN(decided_at) AS a FROM cdd_decisions WHERE customer_id = ? AND decision NOT IN ('RETURN','REJECT')", customerId)?.a ?? null;
  const who = new Map<string, string>(all(db, 'SELECT id, display_name FROM users WHERE org_id = ?', orgId).map((u) => [u.id, u.display_name]));
  for (const d of all(db, 'SELECT * FROM cdd_documents WHERE customer_id = ? AND org_id = ? ORDER BY uploaded_at', customerId, orgId)) {
    const cat = DOC_CATEGORIES.find((x) => x.id === d.category_id);
    const type = cat?.types.find((x) => x.id === d.doc_type)?.label ?? (d.doc_type ? word(d.doc_type) : '');
    const renewal = d.category_id === 'identity' && !!approvedAt && d.uploaded_at > approvedAt;
    out.push({ at: d.uploaded_at, kind: renewal ? 'ID_RENEWAL' : 'DOCUMENT', title: renewal ? `Renewed ID document uploaded${type ? `: ${type}` : ''}` : `Document uploaded${type ? `: ${type}` : ''}`,
      detail: [cat?.label ?? word(d.category_id), d.original_name, `by ${who.get(d.uploaded_by) ?? 'user'}`].join(' · ') });
  }

  if (isEntitled(db, orgId, 'M02')) {
    for (const s of all(db, 'SELECT * FROM m02_screenings WHERE org_id = ? AND customer_id = ? ORDER BY run_at', orgId, customerId)) {
      const st = statusOf(db, s.id);
      out.push({ at: s.run_at, kind: 'SCREENING', title: TRIGGER_TEXT[s.trigger_type] ?? 'Screening', detail: SCREEN_TEXT[st] ?? st, status: st, link: `/screening/results/${s.id}` });
    }
  }
  if (isEntitled(db, orgId, 'M03')) {
    for (const a of all(db, 'SELECT id, run_at, overall, status, trigger_type FROM m03_assessments WHERE org_id = ? AND customer_id = ? ORDER BY run_at', orgId, customerId)) {
      out.push({ at: a.run_at, kind: 'RISK', title: 'Risk assessment', detail: a.status === 'INCOMPLETE' ? 'Incomplete' : `Rated ${word(a.overall ?? '')}`, status: a.overall ?? undefined, link: `/risk/assessments/${a.id}` });
    }
  }
  if (isEntitled(db, orgId, 'M06')) {
    for (const a of alertsForCustomer(db, orgId, customerId)) {
      out.push({ at: a.createdAt, kind: 'ALERT', title: `Alert ${a.number} raised`, detail: 'Overnight screening found a potential match', status: 'OPEN', link: `/alerts/${a.id}` });
      if (a.closedAt) out.push({ at: a.closedAt, kind: 'ALERT', title: `Alert ${a.number} closed`, detail: `${word(a.disposition ?? '')}${a.actions.length ? ` · actions: ${a.actions.map(word).join(', ')}` : ''}`, status: 'CLOSED', link: `/alerts/${a.id}` });
    }
  }
  if (isEntitled(db, orgId, 'M07')) {
    for (const r of reportsForCustomer(db, orgId, customerId)) {
      out.push({ at: r.createdAt, kind: 'GOAML', title: `${r.code} report ${r.reference} created`, detail: `Prepared by ${r.author}`, status: r.status, link: `/goaml/${r.id}` });
      if (r.decidedAt) out.push({ at: r.decidedAt, kind: 'GOAML', title: `${r.code} report ${r.reference} ${r.status === 'APPROVED' ? 'approved' : 'returned'}`, detail: `by ${r.reviewer ?? 'checker'}`, status: r.status, link: `/goaml/${r.id}` });
    }
  }
  return out.sort((a, b) => b.at.localeCompare(a.at));
}
