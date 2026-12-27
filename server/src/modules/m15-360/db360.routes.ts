import { Router } from 'express';
import type { Request, Response } from 'express';
import { all, one } from '../../platform/db.ts';
import { audit } from '../../platform/audit.ts';
import { requireRole } from '../../platform/auth.ts';
import { currentUser, notFound, str, tenantOf } from '../../platform/http.ts';
import type { AuthUser, Deps } from '../../platform/http.ts';
import { isEntitled } from '../../platform/modules.ts';
import { getCddCaseDetailV1, getCddIdentityV1, listCddIdentitiesV1, listCustomerDocumentsV1, visibleCddCustomersV1 } from '../m01-cdd/contracts.ts';
import type { CddIdentityV1 } from '../m01-cdd/contracts.ts';
import { latestRiskRatingsV1 } from '../m03-risk/assessments.ts';
import { latestScreeningStatusV1 } from '../m02-sanctions/screening.ts';
import { allAdverseOutcomes } from '../m02-sanctions/adverse-media.ts';
import { DOC_CATEGORIES } from '../m01-cdd/documents.ts';
import { customerHistory } from './history.ts';
import { alertsForCustomer } from '../m06-alerts/alerts.ts';
import { reportsForCustomer } from '../m07-sar/goaml.ts';

/**
 * M15 360 Database: one place to find a customer and see everything the system holds about them. It reads other modules only
 * through their contracts. Searching is by name, passport number, national ID number (typed with or without dashes), phone
 * number, e-mail address or customer number, and respects exactly the same visibility as the CDD module.
 */
const digits = (s: string) => s.replace(/\D/g, '');
const alnum = (s: string) => s.toLowerCase().replace(/[\s-]/g, '');
const words = (s: string) => s.toLowerCase().split(/[\s,.]+/).filter(Boolean);

export type MatchKind = 'NAME' | 'PASSPORT' | 'NATIONAL_ID' | 'PHONE' | 'EMAIL' | 'CUSTOMER_NUMBER';

/** Which of the customer's identifiers the query matches (empty list = no match). */
export function matchesOf(id: CddIdentityV1, query: string): MatchKind[] {
  const q = query.trim();
  if (q.length < 2) return [];
  const out: MatchKind[] = [];
  const ql = q.toLowerCase();
  const qa = alnum(q);
  const qd = digits(q);
  const tokens = words(q);
  const nameWords = words(id.name);
  if (tokens.length && tokens.every((t) => nameWords.some((w) => w.includes(t)))) out.push('NAME');
  else if (id.parties.some((p) => tokens.length && tokens.every((t) => words(p.name).some((w) => w.includes(t))))) out.push('NAME');
  if (id.customerNumber.toLowerCase().includes(ql)) out.push('CUSTOMER_NUMBER');
  const passport = id.data.PASSPORT_NUMBER;
  if (passport && qa.length >= 3 && alnum(passport).includes(qa)) out.push('PASSPORT');
  const nid = id.data.NATIONAL_ID_NUMBER;
  if (nid && qa.length >= 3 && alnum(nid).includes(qa)) out.push('NATIONAL_ID');
  const phone = id.data.PHONE;
  if (phone && qd.length >= 4 && digits(phone).includes(qd)) out.push('PHONE');
  const email = id.data.EMAIL;
  if (email && (q.includes('@') || ql.length >= 4) && email.toLowerCase().includes(ql)) out.push('EMAIL');
  return out;
}

/** Cases merged under the same customer number (CIF) as this one, the master included, that the person may see. */
export function cifGroup(db: Deps['db'], orgId: string, customerId: string, visible: (id: string) => boolean): { id: string; number: string; type: string; status: string; name: string; isMaster: boolean }[] {
  const row = one(db, 'SELECT * FROM cdd_customers WHERE id = ? AND org_id = ?', customerId, orgId);
  if (!row) return [];
  const masterNumber = row.cif_number ?? row.customer_number;
  const names = new Map<string, string>(listCddIdentitiesV1(db, orgId).map((i) => [i.customerId, i.name]));
  return all(db, 'SELECT * FROM cdd_customers WHERE org_id = ? AND (customer_number = ? OR cif_number = ?) ORDER BY created_at', orgId, masterNumber, masterNumber)
    .filter((c) => c.id === customerId || visible(c.id))
    .map((c) => ({ id: c.id, number: c.customer_number, type: c.customer_type, status: c.status, name: names.get(c.id) ?? c.display_label, isMaster: c.customer_number === masterNumber }));
}

export function searchCustomers(db: Deps['db'], orgId: string, user: AuthUser, query: string, limit = 50) {
  const vis = visibleCddCustomersV1(db, orgId, user);
  const risk = latestRiskRatingsV1(db, orgId);
  const screening = latestScreeningStatusV1(db, orgId);
  const adverse = allAdverseOutcomes(db, orgId);
  const items = [];
  const cifOf = new Map<string, string | null>(all(db, 'SELECT id, cif_number FROM cdd_customers WHERE org_id = ?', orgId).map((r) => [r.id, r.cif_number ?? null]));
  const idents = listCddIdentitiesV1(db, orgId);
  const masterId = new Map<string, string>(idents.map((i) => [i.customerNumber, i.customerId]));
  const seen = new Set<string>();
  for (const id0 of idents) {
    if (vis !== 'ALL' && !vis.has(id0.customerId)) continue;
    // A case merged under another customer number is found, but listed as that customer (the CIF).
    const cif = cifOf.get(id0.customerId);
    const target = cif ? idents.find((i) => i.customerId === masterId.get(cif) && (vis === 'ALL' || vis.has(i.customerId))) : undefined;
    const id = target ?? id0;
    const m = matchesOf(id0, query);
    if (seen.has(id.customerId) && m.length) continue;
    if (m.length) seen.add(id.customerId);
    if (m.length === 0) continue;
    const rk = risk.get(id.customerId);
    items.push({
      customerId: id.customerId, customerNumber: id.customerNumber, customerType: id.customerType, status: id.status, name: id.name, matchedOn: m,
      passportNumber: id.data.PASSPORT_NUMBER ?? null, nationalId: id.data.NATIONAL_ID_NUMBER ?? null, phone: id.data.PHONE ?? null, email: id.data.EMAIL ?? null,
      risk: rk ? (rk.status === 'INCOMPLETE' ? 'INCOMPLETE' : rk.overall) : null, screening: screening.get(id.customerId)?.status ?? null, adverseMedia: adverse.get(id.customerId) ?? null,
      createdAt: id.createdAt,
    });
  }
  return items.slice(0, limit);
}

/** Every onboarded customer (approved, or approved and being amended) the person may see, in alphabetical order by name. */
export function listOnboardedCustomers(db: Deps['db'], orgId: string, user: AuthUser) {
  const vis = visibleCddCustomersV1(db, orgId, user);
  const risk = latestRiskRatingsV1(db, orgId);
  const screening = latestScreeningStatusV1(db, orgId);
  const items = [];
  const cifOf = new Map<string, string | null>(all(db, 'SELECT id, cif_number FROM cdd_customers WHERE org_id = ?', orgId).map((r) => [r.id, r.cif_number ?? null]));
  const idents = listCddIdentitiesV1(db, orgId);
  const listed = new Set(idents.filter((i) => (i.status === 'APPROVED' || i.status === 'AMENDMENT_DRAFT') && (vis === 'ALL' || vis.has(i.customerId)) && !cifOf.get(i.customerId)).map((i) => i.customerNumber));
  for (const id of idents) {
    if (id.status !== 'APPROVED' && id.status !== 'AMENDMENT_DRAFT') continue;
    if (vis !== 'ALL' && !vis.has(id.customerId)) continue;
    const cif = cifOf.get(id.customerId);
    if (cif && listed.has(cif)) continue; // merged under a customer that is listed: shown there
    const rk = risk.get(id.customerId);
    items.push({
      customerId: id.customerId, customerNumber: id.customerNumber, customerType: id.customerType, status: id.status, name: id.name, matchedOn: [] as string[],
      passportNumber: id.data.PASSPORT_NUMBER ?? null, nationalId: id.data.NATIONAL_ID_NUMBER ?? null, phone: id.data.PHONE ?? null, email: id.data.EMAIL ?? null,
      risk: rk ? (rk.status === 'INCOMPLETE' ? 'INCOMPLETE' : rk.overall) : null, screening: screening.get(id.customerId)?.status ?? null, adverseMedia: null, createdAt: id.createdAt,
    });
  }
  return items.sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || a.customerNumber.localeCompare(b.customerNumber));
}

export function db360Routes(deps: Deps): Router {
  const { db, store } = deps;
  const r = Router();
  r.use(requireRole('CDD_MAKER', 'CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER', 'READ_ONLY_AUDITOR'));
  const visible = (res: Response, customerId: string) => { const v = visibleCddCustomersV1(db, tenantOf(res), currentUser(res)); return v === 'ALL' || v.has(customerId); };

  r.get('/search', (req: Request, res) => {
    const q = str(req.query.q, 'q', { min: 2, max: 100 });
    const items = searchCustomers(db, tenantOf(res), currentUser(res), q);
    // The query is personal data: only its length is logged.
    audit(db, { orgId: tenantOf(res), actor: currentUser(res), category: 'CDD', action: 'DB360_SEARCH', objectType: 'DB360', objectId: 'search', details: { queryLength: q.length, results: items.length } });
    res.json({ total: items.length, items });
  });

  /** All onboarded customers, A to Z, for the list under the search box. */
  r.get('/customers', (_req, res) => {
    const items = listOnboardedCustomers(db, tenantOf(res), currentUser(res));
    res.json({ total: items.length, items });
  });

  /** Everything held about one customer, assembled from the modules' contracts. */
  r.get('/customers/:id', (req, res) => {
    const orgId = tenantOf(res);
    const customerId = String(req.params.id);
    if (!visible(res, customerId)) throw notFound();
    const identity = getCddIdentityV1(db, orgId, customerId);
    const detail = getCddCaseDetailV1(db, orgId, customerId);
    if (!identity || !detail) throw notFound();
    const risk = latestRiskRatingsV1(db, orgId).get(customerId) ?? null;
    const screening = latestScreeningStatusV1(db, orgId).get(customerId) ?? null;
    const adverse = allAdverseOutcomes(db, orgId).get(customerId) ?? null;
    const sar = isEntitled(db, orgId, 'M07') && currentUser(res).roles.some((x) => ['COMPLIANCE_OFFICER', 'READ_ONLY_AUDITOR'].includes(x))
      ? all(db, 'SELECT id, reference, report_type, status, updated_at FROM sar_reports WHERE org_id = ? AND customer_id = ? ORDER BY updated_at DESC', orgId, customerId).map((s) => ({ id: s.id, reference: s.reference, type: s.report_type, status: s.status, updatedAt: s.updated_at }))
      : null;
    const group = cifGroup(db, orgId, customerId, (id) => visible(res, id));
    const documents = group.flatMap((g) => listCustomerDocumentsV1(db, store, orgId, g.id).map(({ read, ...d }) => ({ ...d, caseId: g.id, fromCase: g.id === customerId ? null : g.number }))).sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt));
    const typeLabel = (cat: string, type: string | null) => DOC_CATEGORIES.find((c) => c.id === cat)?.types.find((t) => t.id === type)?.label ?? null;
    // Grouped by category in the firm's standard order, the most recently uploaded document first in each group.
    const known = DOC_CATEGORIES.map((c) => c.id);
    const groupIds = [...known.filter((id) => documents.some((d) => d.categoryId === id)), ...[...new Set(documents.map((d) => d.categoryId))].filter((id) => !known.includes(id))];
    const documentGroups = groupIds.map((id) => ({
      categoryId: id, label: DOC_CATEGORIES.find((c) => c.id === id)?.label ?? id.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()),
      documents: documents.filter((d) => d.categoryId === id).sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt))
        .map((d) => ({ ...d, typeLabel: typeLabel(d.categoryId, d.docType) })),
    }));
    audit(db, { orgId, actor: currentUser(res), category: 'CDD', action: 'DB360_PROFILE_VIEWED', objectType: 'CDD', objectId: customerId, details: {} });
    res.json({
      identity, case: detail, documents, documentGroups, sarReports: sar,
      cif: { number: group.find((g) => g.isMaster)?.number ?? identity.customerNumber, cases: group.map((g) => ({ id: g.id, number: g.number, type: g.type, status: g.status, name: g.name, isMaster: g.isMaster })) },
      history: group.flatMap((g) => customerHistory(db, orgId, g.id).map((h) => (g.id === customerId ? h : { ...h, title: `${h.title} (${g.number})` }))).sort((a, b) => b.at.localeCompare(a.at)),
      alerts: isEntitled(db, orgId, 'M06') ? alertsForCustomer(db, orgId, customerId) : null,
      goamlReports: isEntitled(db, orgId, 'M07') ? reportsForCustomer(db, orgId, customerId).filter((g) => currentUser(res).roles.some((x) => ['COMPLIANCE_OFFICER', 'BUSINESS_HEAD', 'READ_ONLY_AUDITOR', 'CDD_CHECKER'].includes(x)) || g.authorId === currentUser(res).id) : null,
      risk: risk ? { overall: risk.overall, status: risk.status, runAt: risk.runAt, assessmentId: risk.assessmentId } : null,
      screening: screening ? { status: screening.status, runAt: screening.runAt, screeningId: screening.screeningId } : null, adverseMedia: adverse,
    });
  });
  return r;
}
