import fs from 'node:fs';
import { all, newId, now, one, run, tx } from '../../platform/db.ts';
import type { Db } from '../../platform/db.ts';
import { audit } from '../../platform/audit.ts';
import { bad, conflict } from '../../platform/http.ts';
import type { AuthUser } from '../../platform/http.ts';
import { notify } from '../../platform/firm.routes.ts';
import { getCddIdentityV1 } from '../m01-cdd/contracts.ts';
import { countryName } from '../m03-risk/rules.ts';

/**
 * M07 GoAML Reporting. Six internal report forms (SAR, STR, CNMR, PNMR, DPMSR, REAR) whose fields come from the supplied kit
 * (forms/fields.json, template version 1.0). A maker prepares a report, a checker approves it, and then either can download it
 * as Word (the original template, filled in) or PDF. Nothing here files anything with the FIU: filing is done in goAML.
 * Business rules are prompts from the kit, shown as warnings; they are not legal determinations.
 */
export interface FieldDef { key: string; label: string; type: 'text' | 'textarea' | 'date' | 'datetime' | 'decimal' }
export interface SectionDef { title: string; repeat: string; fields: FieldDef[] }
export interface FormDef { name: string; sections: SectionDef[] }
export const FORMS: Record<string, FormDef> = JSON.parse(fs.readFileSync(new URL('./forms/fields.json', import.meta.url), 'utf8'));
export const REPORT_CODES = Object.keys(FORMS);
/** One short line per report type, shown under the report-type dropdown. Wording follows the kit's instructions for each form. */
export const REPORT_DESCRIPTIONS: Record<string, string> = {
  SAR: 'Suspicious Activity Report: suspicious conduct and its chronology, including attempted activity, where no specific reportable transaction is identified.',
  STR: 'Suspicious Transaction Report: identified transactions that raise suspicion, with the parties, dates, values and the grounds for suspicion.',
  CNMR: 'Confirmed Name Match Report: a confirmed match to a sanctions list entry, with the identifiers, the action taken and any assets held.',
  PNMR: 'Partial Name Match Report: a potential list match that is still unresolved, with the comparison, why it is unresolved and any suspension.',
  DPMSR: 'Dealers in Precious Metals and Stones Report: cash transactions with individuals, and cash or wire transactions with companies, from AED 55,000.',
  REAR: 'Real Estate Activity Report: a freehold property sale or purchase, including cash of AED 55,000 or more or payment in virtual assets.',
};
export const TEMPLATE_VERSION = '1.0';
export const RULE_VERSION = 'internal-prompts-1.0 (from the DNFBP kit; verify current supervisor circulars and portal rules before relying on them)';
export const APPROVER_ROLES = ['CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER'];
export const STATUS_TEXT: Record<string, string> = { DRAFT: 'Draft', PENDING_APPROVAL: 'Pending approval', RETURNED: 'Returned for changes', APPROVED: 'Approved (internal record, not filed)' };

export type Payload = Record<string, any>;

// ---- exact decimal arithmetic (no binary floating point) -------------------------------------------------------
const DEC = /^-?\d{1,15}(\.\d{1,8})?$/;
const SCALE = 8;
function scaled(s: string): bigint {
  const neg = s.startsWith('-'); const [i, f = ''] = s.replace('-', '').split('.');
  const v = BigInt(i + f.padEnd(SCALE, '0').slice(0, SCALE));
  return neg ? -v : v;
}
function fmt2(v: bigint, scaleDigits: number): string {
  const neg = v < 0n; let a = neg ? -v : v;
  const div = 10n ** BigInt(scaleDigits - 2);
  a = (a + div / 2n) / div;                         // half-up to 2 decimals
  const s = a.toString().padStart(3, '0');
  return `${neg ? '-' : ''}${s.slice(0, -2)}.${s.slice(-2)}`;
}
export const mulDec = (a: string, b: string): string => fmt2(scaled(a) * scaled(b), SCALE * 2);
export const sumDec = (xs: string[]): string => fmt2(xs.reduce((t, x) => t + scaled(x), 0n), SCALE);
const isDec = (s: unknown): s is string => typeof s === 'string' && DEC.test(s);
const sameMoney = (a: string, b: string) => { const d = scaled(a) - scaled(b); return (d < 0n ? -d : d) <= 1_000_000n; }; // within 0.01

// ---- payload shape ---------------------------------------------------------------------------------------------
const MAX_ROWS = 200;
const blankRow = (s: SectionDef) => ({ _id: newId(), ...Object.fromEntries(s.fields.map((f) => [f.key, ''])) });

export function blankPayload(code: string): Payload {
  const p: Payload = {};
  for (const s of FORMS[code].sections) {
    if (s.repeat) p[s.repeat] = [blankRow(s)];
    else for (const f of s.fields) p[f.key] = '';
  }
  return p;
}

function cleanValue(f: FieldDef, v: unknown): string {
  if (v === null || v === undefined) return '';
  // eslint-disable-next-line no-control-regex
  const s = String(v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/\r\n?/g, '\n');
  switch (f.type) {
    case 'text': return s.replace(/\n/g, ' ').slice(0, 500).trim();
    case 'textarea': return s.slice(0, 20000);
    case 'date': return /^\d{4}-\d{2}-\d{2}$/.test(s.trim()) && !Number.isNaN(Date.parse(s.trim())) ? s.trim() : '';
    // UAE local time with offset, e.g. 2026-12-18T14:30:00+04:00; a bare local time is kept as typed.
    case 'datetime': return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?([+-]\d{2}:\d{2}|Z)?$/.test(s.trim()) ? s.trim() : '';
    case 'decimal': return isDec(s.trim().replace(/,/g, '')) ? s.trim().replace(/,/g, '') : '';
  }
}

/** Keeps only known fields, trims each to its type and keeps a stable row id. Anything that is not valid for its type becomes empty. */
export function sanitizePayload(code: string, input: unknown): Payload {
  const src = (input && typeof input === 'object' ? input : {}) as Payload;
  const out: Payload = {};
  for (const s of FORMS[code].sections) {
    if (s.repeat) {
      const rows = Array.isArray(src[s.repeat]) ? src[s.repeat].slice(0, MAX_ROWS) : [];
      out[s.repeat] = (rows.length ? rows : [{}]).map((r: any) => ({
        _id: typeof r?._id === 'string' && /^[0-9a-f-]{36}$/.test(r._id) ? r._id : newId(),
        ...Object.fromEntries(s.fields.map((f) => [f.key, cleanValue(f, r?.[f.key])])),
      }));
    } else for (const f of s.fields) out[f.key] = cleanValue(f, src[f.key]);
  }
  return out;
}

// ---- validation: blocking errors, separate warnings, and calculated figures kept apart from entered ones --------
export interface Validation { errors: string[]; warnings: string[]; info: string[]; calculated: { aedByRow: Record<string, Record<string, string>>; cashAed?: string; totalAed?: string } }
const CASH_THRESHOLD_AED = '55000';

export function validatePayload(code: string, p: Payload): Validation {
  const errors: string[] = []; const warnings: string[] = []; const info: string[] = [];
  const calc: Validation['calculated'] = { aedByRow: {} };
  for (const [k, l] of [['case_id', 'Internal case reference'], ['report_date', 'Report date'], ['entity', 'Registered business name']] as const) {
    if (!p[k]) errors.push(`${l} is required before the report can be submitted for approval`);
  }
  const parties: any[] = p.parties ?? [];
  if (!parties.some((x) => x.name)) errors.push('Add at least one party with a full legal name');
  for (const k of ['org_id', 'officer', 'contact', 'indicator']) if (!p[k]) warnings.push(`${FORMS[code].sections[0].fields.find((f) => f.key === k)?.label ?? k} is blank`);
  const filled = (rows: any[] | undefined) => (rows ?? []).filter((r) => Object.entries(r).some(([k, v]) => k !== '_id' && v));
  const need = (group: string, label: string, text: string) => { if (filled(p[group]).length === 0) warnings.push(`${label}: ${text}`); };
  if (code === 'SAR') need('events', 'Activity record', 'describe the suspicious conduct and chronology, including attempted activity. If specific reportable transactions exist, consider an STR.');
  if (code === 'STR') need('transactions', 'Transaction record', 'a transaction record is needed for identified movements, with status, parties, dates and values');
  if (code === 'CNMR' || code === 'PNMR') { need('checks', 'Identifier comparison', 'compare the listed and observed identifiers'); need('exposures', 'Exposure', 'record assets, transactions or services, or state explicitly that there are no current holdings'); }
  if (code === 'DPMSR') { need('items', 'Trade details', 'capture the merchandise and invoice evidence'); need('payments', 'Payments', 'record each payment'); }
  if (code === 'REAR') need('payments', 'Payments', 'record each payment, including mixed payments');

  // Per-row AED checks for every group that has an amount, a currency and an AED figure.
  for (const s of FORMS[code].sections) {
    if (!s.repeat || !s.fields.some((f) => f.key === 'aed') || !s.fields.some((f) => f.key === 'amount')) continue;
    const label = s.title.split('/')[0].trim();
    filled(p[s.repeat]).forEach((r: any, i: number) => {
      if (r.amount && r.rate) {
        const c = mulDec(r.amount, r.rate);
        (calc.aedByRow[s.repeat] ??= {})[r._id] = c;
        if (r.aed && !sameMoney(r.aed, c)) warnings.push(`${label} ${i + 1}: the AED value entered (${r.aed}) differs from amount x rate (${c})`);
      }
      if (r.amount && !r.aed && !r.rate && String(r.currency).trim().toUpperCase() !== 'AED') warnings.push(`${label} ${i + 1}: no AED equivalent or exchange rate has been entered, so the AED value is unknown (it is not treated as zero)`);
    });
  }
  // Reconcile cash and total for the payment groups.
  if (code === 'REAR' || code === 'DPMSR') {
    const pay = filled(p.payments).filter((r: any) => isDec(r.aed));
    const cash = pay.filter((r: any) => /cash/i.test(String(r.method)));
    calc.cashAed = sumDec(cash.map((r: any) => r.aed)); calc.totalAed = sumDec(pay.map((r: any) => r.aed));
    if (code === 'REAR') {
      if (p.cash_aed && isDec(p.cash_aed) && !sameMoney(p.cash_aed, calc.cashAed)) warnings.push(`Aggregate cash entered (${p.cash_aed}) differs from the sum of payments marked as cash (${calc.cashAed})`);
      if (p.total_aed && isDec(p.total_aed) && !sameMoney(p.total_aed, calc.totalAed)) warnings.push(`Total settlement entered (${p.total_aed}) differs from the sum of all payments (${calc.totalAed})`);
    }
    if (scaled(calc.cashAed) >= scaled(CASH_THRESHOLD_AED)) info.push(`Cash payments total AED ${calc.cashAed}, which is at or above AED ${Number(CASH_THRESHOLD_AED).toLocaleString('en-US')}. Confirm the reporting trigger against the current circular; virtual assets are not counted as cash.`);
  }
  return { errors, warnings, info, calculated: calc };
}

// ---- reports ---------------------------------------------------------------------------------------------------
const names = (db: Db, orgId: string) => new Map<string, string>(all(db, 'SELECT id, display_name FROM users WHERE org_id = ?', orgId).map((u) => [u.id, u.display_name]));

export function reportDto(db: Db, r: any, nm = names(db, r.org_id)) {
  const latest = one(db, 'SELECT MAX(revision_no) AS n FROM m07_report_revisions WHERE report_id = ?', r.id)?.n ?? 1;
  return {
    id: r.id, reference: r.reference, code: r.report_code, formName: FORMS[r.report_code]?.name ?? r.report_code, status: r.status, statusText: STATUS_TEXT[r.status] ?? r.status,
    customerId: r.customer_id, customerNumber: r.customer_number, templateVersion: r.template_version, ruleVersion: r.rule_version, version: latest,
    author: nm.get(r.created_by) ?? 'user', authorId: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at, submittedAt: r.submitted_at,
    reviewer: r.decided_by ? nm.get(r.decided_by) ?? 'user' : null, decidedAt: r.decided_at, decisionNote: r.decision_note, sourceAlertId: r.source_alert_id,
  };
}

/** A report that was never submitted can be deleted for good by the maker who started it; anything submitted stays on record. */
export function deleteGoamlDraft(db: Db, actor: AuthUser, id: string): boolean {
  return tx(db, () => {
    const r = one(db, 'SELECT * FROM m07_reports WHERE id = ? AND org_id = ?', id, actor.orgId);
    if (!r) return false;
    if (!actor.roles.includes('CDD_MAKER')) throw bad('Only a maker can delete a draft');
    if (r.created_by !== actor.id) throw bad('Only the maker who started this draft can delete it');
    if (r.status !== 'DRAFT' || r.submitted_at) throw conflict('NOT_A_DRAFT', 'Only a draft that has never been submitted can be deleted');
    run(db, 'DELETE FROM m07_report_revisions WHERE report_id = ?', id);
    run(db, 'DELETE FROM m07_reports WHERE id = ?', id);
    audit(db, { orgId: actor.orgId, actor, category: 'CDD', action: 'GOAML_DRAFT_DELETED', objectType: 'GOAML', objectId: id, details: { code: r.report_code, reference: r.reference } });
    return true;
  });
}

export function latestRevision(db: Db, reportId: string, revisionNo?: number) {
  return revisionNo
    ? one(db, 'SELECT * FROM m07_report_revisions WHERE report_id = ? AND revision_no = ?', reportId, revisionNo)
    : one(db, 'SELECT * FROM m07_report_revisions WHERE report_id = ? ORDER BY revision_no DESC LIMIT 1', reportId);
}

const SECTOR_TEXT: Record<string, string> = { REAL_ESTATE: 'Real estate', DPMS: 'Dealers in precious metals and stones', LAWYERS: 'Legal practitioners', ACCOUNTANTS: 'Accountants and auditors' };

/** Creates a draft. When a customer is chosen, the entity and party details are filled in from the CDD record; judgement fields stay blank. */
export function createGoamlReport(db: Db, actor: AuthUser, opts: { code: string; customerId?: string | null; sourceAlertId?: string | null; narrative?: string }): string {
  if (!REPORT_CODES.includes(opts.code)) throw bad('Unknown report type');
  const orgId = actor.orgId!;
  const org = one(db, 'SELECT name, sector FROM organizations WHERE id = ?', orgId);
  const p = blankPayload(opts.code);
  const idn = opts.customerId ? getCddIdentityV1(db, orgId, opts.customerId) : null;
  if (opts.customerId && !idn) throw bad('Customer not found');
  p.entity = org?.name ?? '';
  p.sector = SECTOR_TEXT[org?.sector] ?? '';
  p.report_date = new Date().toISOString().slice(0, 10);
  p.officer = actor.displayName;
  if (idn) {
    p.case_id = idn.customerNumber;
    const row = (p.parties[0] ??= {});
    const iso = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : '');
    Object.assign(row, {
      id: `${idn.customerNumber} - Customer`, kind: idn.customerType === 'COMPANY' ? 'Entity' : 'Individual', name: idn.name,
      birth_date: iso(idn.data.DATE_OF_BIRTH) || iso(idn.data.INCORPORATION_DATE), country: idn.countries.nationality ? countryName(idn.countries.nationality) : '',
      document: [idn.data.PASSPORT_NUMBER ? `Passport ${idn.data.PASSPORT_NUMBER}` : '', idn.data.NATIONAL_ID_NUMBER ? `National ID ${idn.data.NATIONAL_ID_NUMBER}` : '', idn.data.LICENCE_NUMBER ? `Licence ${idn.data.LICENCE_NUMBER}` : ''].filter(Boolean).join('; '),
      expiry_date: iso(idn.data.PASSPORT_EXPIRY_DATE), address: [idn.data.ADDRESS, idn.data.PHONE, idn.data.EMAIL].filter(Boolean).join('; '),
    });
    idn.parties.slice(0, 20).forEach((x) => p.parties.push({ _id: newId(), id: x.role, kind: '', name: x.name, birth_date: '', country: x.nationality ? countryName(x.nationality) : '', document: '', issuer: '', expiry_date: '', address: '', business: '', ownership: x.percent ? `${x.percent}%` : '', links: `Related to ${idn.name}` }));
  }
  if (opts.narrative) {
    const body = FORMS[opts.code].sections.find((s) => !s.repeat && ['Body', 'Report description', 'Description for goAML'].includes(s.title));
    const k = ['summary', 'chronology', 'intro'].find((x) => body?.fields.some((f) => f.key === x)) ?? body?.fields[0]?.key; if (k) p[k] = opts.narrative;
  }
  const id = newId();
  tx(db, () => {
    const year = new Date().getUTCFullYear();
    // The highest number used so far, plus one: counting rows would reuse a number after a draft was deleted and collide with a later report.
    const n = (one(db, `SELECT COALESCE(MAX(CAST(substr(reference, length(?) + 1) AS INTEGER)), 0) AS n FROM m07_reports WHERE org_id = ? AND report_code = ? AND reference LIKE ?`, `${opts.code}-${year}-`, orgId, opts.code, `${opts.code}-${year}-%`)?.n ?? 0) + 1;
    const reference = `${opts.code}-${year}-${String(n).padStart(4, '0')}`;
    run(db, `INSERT INTO m07_reports (id, org_id, reference, report_code, customer_id, customer_number, status, template_version, rule_version, created_by, created_at, updated_at, source_alert_id)
             VALUES (?, ?, ?, ?, ?, ?, 'DRAFT', ?, ?, ?, ?, ?, ?)`, id, orgId, reference, opts.code, opts.customerId ?? null, idn?.customerNumber ?? null, TEMPLATE_VERSION, RULE_VERSION, actor.id, now(), now(), opts.sourceAlertId ?? null);
    run(db, 'INSERT INTO m07_report_revisions (id, report_id, org_id, revision_no, payload, saved_by, saved_at) VALUES (?, ?, ?, 1, ?, ?, ?)', newId(), id, orgId, JSON.stringify(sanitizePayload(opts.code, p)), actor.id, now());
    // Names and case content stay out of the audit trail: ids, type and reference only.
    audit(db, { orgId, actor, category: 'CDD', action: 'GOAML_REPORT_CREATED', objectType: 'GOAML', objectId: id, details: { code: opts.code, reference, customerId: opts.customerId ?? null, fromAlert: !!opts.sourceAlertId } });
  });
  return id;
}

export function saveReport(db: Db, actor: AuthUser, id: string, input: unknown): number {
  const r = one(db, 'SELECT * FROM m07_reports WHERE id = ? AND org_id = ?', id, actor.orgId);
  if (!r) throw conflict('NOT_FOUND', 'Report not found');
  if (r.created_by !== actor.id || !actor.roles.includes('CDD_MAKER')) throw conflict('NOT_YOURS', 'Only the maker who prepared this report can edit it');
  if (!['DRAFT', 'RETURNED'].includes(r.status)) throw conflict('LOCKED', 'A report that was submitted or approved cannot be edited');
  const payload = sanitizePayload(r.report_code, input);
  return tx(db, () => {
    const last = latestRevision(db, id)!;
    if (last.payload === JSON.stringify(payload) && r.status === 'DRAFT') return last.revision_no;
    const no = last.revision_no + 1;
    run(db, 'INSERT INTO m07_report_revisions (id, report_id, org_id, revision_no, payload, saved_by, saved_at) VALUES (?, ?, ?, ?, ?, ?, ?)', newId(), id, r.org_id, no, JSON.stringify(payload), actor.id, now());
    run(db, `UPDATE m07_reports SET updated_at = ?, status = 'DRAFT' WHERE id = ?`, now(), id);
    audit(db, { orgId: r.org_id, actor, category: 'CDD', action: 'GOAML_REPORT_SAVED', objectType: 'GOAML', objectId: id, details: { version: no } });
    return no;
  });
}

export function submitReport(db: Db, actor: AuthUser, id: string) {
  const r = one(db, 'SELECT * FROM m07_reports WHERE id = ? AND org_id = ?', id, actor.orgId);
  if (!r) throw conflict('NOT_FOUND', 'Report not found');
  if (r.created_by !== actor.id) throw conflict('NOT_YOURS', 'Only the maker who prepared this report can submit it');
  if (!['DRAFT', 'RETURNED'].includes(r.status)) throw conflict('LOCKED', 'This report is already submitted');
  const v = validatePayload(r.report_code, JSON.parse(latestRevision(db, id)!.payload));
  if (v.errors.length) throw Object.assign(bad('The report cannot be submitted yet'), { details: v.errors });
  tx(db, () => {
    run(db, `UPDATE m07_reports SET status = 'PENDING_APPROVAL', submitted_at = ?, updated_at = ?, decided_by = NULL, decided_at = NULL, decision_note = NULL WHERE id = ?`, now(), now(), id);
    audit(db, { orgId: r.org_id, actor, category: 'CDD', action: 'GOAML_REPORT_SUBMITTED', objectType: 'GOAML', objectId: id, details: { reference: r.reference } });
    for (const a of all(db, `SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id WHERE u.org_id = ? AND u.status = 'ACTIVE' AND u.id <> ? AND ur.role IN ('CDD_CHECKER','BUSINESS_HEAD','COMPLIANCE_OFFICER')`, r.org_id, actor.id)) {
      notify(db, r.org_id, a.id, `${r.reference} (${r.report_code}) is waiting for your approval`, '/queue');
    }
  });
}

export function decideReport(db: Db, actor: AuthUser, id: string, decision: 'APPROVE' | 'RETURN', note: string) {
  if (!actor.roles.some((x) => APPROVER_ROLES.includes(x))) throw bad('Your profile cannot approve reports');
  tx(db, () => {
    const r = one(db, 'SELECT * FROM m07_reports WHERE id = ? AND org_id = ?', id, actor.orgId);
    if (!r || r.status !== 'PENDING_APPROVAL') throw conflict('NOT_PENDING', 'This report is not waiting for approval');
    if (r.created_by === actor.id) throw conflict('SELF_APPROVAL', 'You cannot approve a report you prepared yourself');
    if (decision === 'RETURN' && note.trim().length < 3) throw bad('Say what needs to change');
    run(db, 'UPDATE m07_reports SET status = ?, decided_by = ?, decided_at = ?, decision_note = ?, updated_at = ? WHERE id = ?', decision === 'APPROVE' ? 'APPROVED' : 'RETURNED', actor.id, now(), note.trim() || null, now(), id);
    audit(db, { orgId: r.org_id, actor, category: 'CDD', action: decision === 'APPROVE' ? 'GOAML_REPORT_APPROVED' : 'GOAML_REPORT_RETURNED', objectType: 'GOAML', objectId: id, details: { reference: r.reference } });
    notify(db, r.org_id, r.created_by, `${r.reference} was ${decision === 'APPROVE' ? 'approved: you can download it' : 'returned to you'}`, `/goaml/${id}`);
  });
}

export function canSeeReport(user: AuthUser, r: any): boolean {
  if (user.roles.some((x) => ['COMPLIANCE_OFFICER', 'BUSINESS_HEAD', 'READ_ONLY_AUDITOR', 'CDD_CHECKER'].includes(x))) return true;
  return r.created_by === user.id;
}

/** For My queue: a maker's drafts and returned reports; an approver's reports waiting for a decision. */
export function reportQueue(db: Db, orgId: string, user: AuthUser) {
  const nm = names(db, orgId);
  const maker = user.roles.includes('CDD_MAKER')
    ? all(db, `SELECT * FROM m07_reports WHERE org_id = ? AND created_by = ? AND status IN ('DRAFT','RETURNED') ORDER BY updated_at DESC`, orgId, user.id).map((r) => reportDto(db, r, nm)) : [];
  const approvals = user.roles.some((x) => APPROVER_ROLES.includes(x))
    ? all(db, `SELECT * FROM m07_reports WHERE org_id = ? AND status = 'PENDING_APPROVAL' AND created_by <> ? ORDER BY submitted_at`, orgId, user.id).map((r) => reportDto(db, r, nm)) : [];
  return { maker, approvals };
}

export function reportsForCustomer(db: Db, orgId: string, customerId: string) {
  const nm = names(db, orgId);
  return all(db, 'SELECT * FROM m07_reports WHERE org_id = ? AND customer_id = ? ORDER BY updated_at DESC', orgId, customerId).map((r) => reportDto(db, r, nm));
}
