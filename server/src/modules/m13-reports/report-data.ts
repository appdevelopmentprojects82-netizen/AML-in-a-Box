import { one } from '../../platform/db.ts';
import type { Db } from '../../platform/db.ts';
import { isEntitled } from '../../platform/modules.ts';
import { latestScreeningStatusV1 } from '../m02-sanctions/screening.ts';
import { latestRiskRatingsV1 } from '../m03-risk/assessments.ts';
import { bad } from '../../platform/http.ts';
import type { AuthUser } from '../../platform/http.ts';
import { getCddRiskInputsV1, listCddIdentitiesV1, listCddReportRowsV1, visibleCddCustomersV1 } from '../m01-cdd/contracts.ts';
import { countryName } from '../m03-risk/rules.ts';
import type { CddReportRowV1 } from '../m01-cdd/contracts.ts';
import { dmy, dmyTime } from '../../platform/dates.ts';

/**
 * The screening column shows the latest M02 result for the customer (reviewer-decided true / false match, or
 * pending review, or no match), only for firms that have M02 enabled. Otherwise it says so; it never invents a result.
 */
export const SCREENING = {
  text: 'Not available (sanctions screening module M02 is not enabled for this firm)',
  note: 'Screening final result = the latest sanctions screening of the customer name (module M02). Lists screened are shown with each result (UN Security Council, UAE Local Terrorist List, US OFAC SDN, EU consolidated and UK sanctions lists, when loaded). "Not screened" means no screening has been run for that customer. No PEP screening exists; adverse media is shown on the screening itself.',
} as const;

/**
 * The risk column shows the latest M03 rating of the customer, only for firms that have M03 enabled. A customer that
 * was never assessed, or whose CDD lacks required answers, is reported as such; no rating is ever guessed.
 */
export const RISK = {
  text: 'Not available (risk assessment module M03 is not enabled for this firm)',
  note: 'Risk rating = the latest risk assessment (module M03) from the approved CDD, the firm country lists and the sanctions-screening result: Low, Medium, High, Restricted or Prohibited. "Not assessed" means the customer has no approved CDD assessment yet; "Incomplete" means required CDD answers are missing, so no rating can be given.',
} as const;
const RISK_LABEL: Record<string, string> = { LOW: 'Low', MEDIUM: 'Medium', HIGH: 'High', RESTRICTED: 'Restricted', PROHIBITED: 'Prohibited' };

/** Short text for list reports and longer text (with the two sections) for the customer detail report. */
export function riskTexts(db: Db, orgId: string): { enabled: boolean; shortFor: (customerId: string) => string; longFor: (customerId: string) => string } {
  if (!isEntitled(db, orgId, 'M03')) return { enabled: false, shortFor: () => RISK.text, longFor: () => RISK.text };
  const latest = latestRiskRatingsV1(db, orgId);
  const short = (id: string) => {
    const r = latest.get(id);
    return !r ? 'Not assessed' : r.status === 'INCOMPLETE' ? 'Incomplete (cannot be rated)' : RISK_LABEL[r.overall as string];
  };
  return {
    enabled: true, shortFor: short,
    longFor: (id) => {
      const r = latest.get(id);
      if (!r) return 'Not assessed';
      if (r.status === 'INCOMPLETE') return `Incomplete: required CDD answers are missing (assessed ${dmy(r.runAt)})`;
      return `${RISK_LABEL[r.overall as string]} (Section 1 ${RISK_LABEL[r.section1 ?? 'LOW']}, Section 2 ${RISK_LABEL[r.section2 ?? 'LOW']}; assessed ${dmy(r.runAt)})`;
    },
  };
}

const LABELS: Record<string, string> = { NO_MATCH: 'No match', PENDING_REVIEW: 'Pending review', TRUE_MATCH: 'True match', FALSE_MATCH: 'False match' };

/** Returns a function giving the screening text for a customer of this firm. */
export function screeningTexts(db: Db, orgId: string): { enabled: boolean; textFor: (customerId: string) => string } {
  if (!isEntitled(db, orgId, 'M02')) return { enabled: false, textFor: () => SCREENING.text };
  const latest = latestScreeningStatusV1(db, orgId);
  return {
    enabled: true,
    textFor: (id) => {
      const s = latest.get(id);
      if (!s) return 'Not screened';
      return `${LABELS[s.status]} (screened ${dmy(s.runAt)}${s.listsMissing.length ? `; lists not available: ${s.listsMissing.join(', ')}` : '; UN, UAE, OFAC, EU and UK lists'})`;
    },
  };
}

const STATUSES = ['DRAFT', 'PENDING_APPROVAL', 'RETURNED_FOR_AMENDMENT', 'REJECTED', 'APPROVED', 'AMENDMENT_DRAFT'];
const TYPES = ['INDIVIDUAL', 'COMPANY'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface ReportFilter {
  from: string | null;
  to: string | null;
  basis: 'created' | 'approved';
  status: string | null;
  type: string | null;
  /** Country code of the nationality (individuals) or of incorporation (companies). */
  nationality: string | null;
  /** UAE_RESIDENT = lives in the UAE; NON_RESIDENT = lives anywhere else. */
  residenceStatus: 'UAE_RESIDENT' | 'NON_RESIDENT' | null;
  residence: string | null;
  occupation: string | null;
  incomeType: 'salaried' | 'self_employed' | null;
  risk: string | null;
  screening: string | null;
}
const RISKS = ['LOW', 'MEDIUM', 'HIGH', 'RESTRICTED', 'PROHIBITED', 'NOT_ASSESSED'];
const SCREENINGS = ['NO_MATCH', 'PENDING_REVIEW', 'TRUE_MATCH', 'FALSE_MATCH', 'NOT_SCREENED'];

export function parseFilter(q: Record<string, unknown>): ReportFilter {
  const date = (v: unknown, name: string) => {
    if (v === undefined || v === '') return null;
    if (typeof v !== 'string' || !DATE_RE.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`)) || new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) !== v) throw bad(`${name} must be a real date (YYYY-MM-DD)`);
    return v;
  };
  const from = date(q.from, 'from');
  const to = date(q.to, 'to');
  if (from && to && from > to) throw bad('The start date cannot be after the end date');
  const basis = q.basis === undefined || q.basis === '' ? 'created' : q.basis;
  if (basis !== 'created' && basis !== 'approved') throw bad('basis must be "created" or "approved"');
  const pick = (v: unknown, allowed: string[], name: string) => {
    if (v === undefined || v === '') return null;
    if (typeof v !== 'string' || !allowed.includes(v)) throw bad(`${name} must be one of: ${allowed.join(', ')}`);
    return v;
  };
  const code = (v: unknown, name: string) => {
    if (v === undefined || v === '') return null;
    if (typeof v !== 'string' || !/^[A-Za-z]{2}$/.test(v)) throw bad(`${name} must be a country code`);
    return v.toUpperCase();
  };
  const occ = typeof q.occupation === 'string' && q.occupation.trim() ? q.occupation.trim().slice(0, 100) : null;
  return { from, to, basis, status: pick(q.status, STATUSES, 'status'), type: pick(q.type, TYPES, 'type'),
    nationality: code(q.nationality, 'nationality'), residenceStatus: pick(q.residenceStatus, ['UAE_RESIDENT', 'NON_RESIDENT'], 'residenceStatus') as ReportFilter['residenceStatus'],
    residence: code(q.residence, 'residence'), occupation: occ, incomeType: pick(q.incomeType, ['salaried', 'self_employed'], 'incomeType') as ReportFilter['incomeType'],
    risk: pick(q.risk, RISKS, 'risk'), screening: pick(q.screening, SCREENINGS, 'screening') };
}

export interface ReportLine {
  customerId: string;
  customerNumber: string;
  name: string;
  customerType: string;
  status: string;
  createdAt: string;
  createdBy: string;
  firstSubmittedAt: string | null;
  approvedAt: string | null;
  approvedBy: string | null;
  phone: string;
  email: string;
  revisions: number;
  screening: string;
  risk: string;
}

const line = (r: CddReportRowV1, screening: string, risk: string): ReportLine => ({
  customerId: r.customerId, customerNumber: r.customerNumber, name: r.name, customerType: r.customerType, status: r.status,
  createdAt: r.createdAt, createdBy: r.createdBy, firstSubmittedAt: r.firstSubmittedAt, approvedAt: r.approvedAt, approvedBy: r.approvedBy,
  phone: r.phones.join(', '), email: r.emails.join(', '), revisions: r.revisionCount, screening, risk,
});

/** Rows the user may see (M01's own visibility rule), narrowed by the filter. Dates are compared in UTC. */
export function visibleRows(db: Db, orgId: string, user: AuthUser): CddReportRowV1[] {
  const vis = visibleCddCustomersV1(db, orgId, user);
  const rows = listCddReportRowsV1(db, orgId);
  return vis === 'ALL' ? rows : rows.filter((r) => vis.has(r.customerId));
}

/** Attributes used by the extra filters, read from the customer's CDD answers by role. */
function attributesOf(db: Db, orgId: string) {
  const out = new Map<string, { nationality: string | null; residence: string | null; occupation: string; incomeType: string | null }>();
  for (const id of listCddIdentitiesV1(db, orgId)) {
    // Same revision the identity was read from: the approved one, else the current (draft or pending) one.
    const c = one(db, 'SELECT approved_revision_id, current_revision_id FROM cdd_customers WHERE id = ?', id.customerId);
    const income = getCddRiskInputsV1(db, orgId, id.customerId, (c?.approved_revision_id ?? c?.current_revision_id) ?? undefined)?.roles.INCOME_TYPE;
    out.set(id.customerId, { nationality: id.countries.nationality, residence: id.countries.residence, occupation: id.data.OCCUPATION ?? '', incomeType: income?.answered ? String(income.value) : null });
  }
  return out;
}

/** Values the report filters can offer: the nationalities, residence countries and occupations that actually occur in the customers the user may see. */
export function filterOptions(db: Db, orgId: string, user: AuthUser) {
  const attrs = attributesOf(db, orgId);
  const nat = new Set<string>(); const res = new Set<string>(); const occ = new Map<string, string>();
  for (const r of visibleRows(db, orgId, user)) {
    const a = attrs.get(r.customerId);
    if (!a) continue;
    if (a.nationality) nat.add(a.nationality);
    if (a.residence) res.add(a.residence);
    if (a.occupation.trim()) occ.set(a.occupation.trim().toLowerCase(), a.occupation.trim());
  }
  const byName = (codes: Set<string>) => [...codes].map((code) => ({ code, name: countryName(code) })).sort((x, y) => x.name.localeCompare(y.name));
  return { nationalities: byName(nat), residences: byName(res), occupations: [...occ.values()].sort((x, y) => x.localeCompare(y)) };
}

export function customerReport(db: Db, orgId: string, user: AuthUser, f: ReportFilter): ReportLine[] {
  const scr = screeningTexts(db, orgId);
  const rsk = riskTexts(db, orgId);
  const attrs = attributesOf(db, orgId);
  const latestRisk = latestRiskRatingsV1(db, orgId);
  const latestScr = latestScreeningStatusV1(db, orgId);
  return visibleRows(db, orgId, user)
    .filter((r) => !f.status || r.status === f.status)
    .filter((r) => !f.type || r.customerType === f.type)
    .filter((r) => {
      const a = attrs.get(r.customerId);
      if (f.nationality && a?.nationality !== f.nationality) return false;
      if (f.residence && a?.residence !== f.residence) return false;
      if (f.residenceStatus === 'UAE_RESIDENT' && a?.residence !== 'AE') return false;
      if (f.residenceStatus === 'NON_RESIDENT' && (!a?.residence || a.residence === 'AE')) return false;
      if (f.occupation && !(a?.occupation ?? '').toLowerCase().includes(f.occupation.toLowerCase())) return false;
      if (f.incomeType && a?.incomeType !== f.incomeType) return false;
      if (f.risk) { const o = latestRisk.get(r.customerId)?.overall ?? 'NOT_ASSESSED'; if (o !== f.risk) return false; }
      if (f.screening) { const o = latestScr.get(r.customerId)?.status ?? 'NOT_SCREENED'; if (o !== f.screening) return false; }
      return true;
    })
    .filter((r) => {
      if (!f.from && !f.to) return true;
      const d = (f.basis === 'approved' ? r.approvedAt : r.createdAt)?.slice(0, 10);
      if (!d) return false;
      return (!f.from || d >= f.from) && (!f.to || d <= f.to);
    })
    .sort((a, b) => (f.basis === 'approved' ? (a.approvedAt ?? '') < (b.approvedAt ?? '') : a.createdAt < b.createdAt) ? -1 : 1)
    .map((r) => line(r, scr.textFor(r.customerId), rsk.shortFor(r.customerId)));
}

/** Search by customer name, customer number, e-mail address or phone number (digits are compared ignoring spaces and dashes). */
export function searchCustomers(db: Db, orgId: string, user: AuthUser, q: string): ReportLine[] {
  const text = q.trim().toLowerCase();
  if (text.length < 2) return [];
  const scr = screeningTexts(db, orgId);
  const rsk = riskTexts(db, orgId);
  // Local numbers are often typed with a leading 0 (050...) but stored with a country code (+971 50...), so leading zeros are ignored.
  const digits = text.replace(/\D/g, '').replace(/^0+/, '');
  return visibleRows(db, orgId, user)
    .filter((r) =>
      r.customerNumber.toLowerCase().includes(text) || r.name.toLowerCase().includes(text) ||
      r.emails.some((e) => e.toLowerCase().includes(text)) ||
      r.phones.some((p) => p.toLowerCase().includes(text) || (digits.length >= 3 && p.replace(/\D/g, '').includes(digits))))
    .slice(0, 100)
    .map((r) => line(r, scr.textFor(r.customerId), rsk.shortFor(r.customerId)));
}

export const word = (code: string) => code.toLowerCase().replaceAll('_', ' ').replace(/^./, (ch) => ch.toUpperCase());
