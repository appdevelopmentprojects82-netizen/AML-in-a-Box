import { all, one } from '../../platform/db.ts';
import type { Db } from '../../platform/db.ts';
import { isEntitled } from '../../platform/modules.ts';
import type { DocumentStore } from './documents.ts';
import { caseTrail } from './case-trail.ts';
import type { TrailEntry } from './case-trail.ts';
import { show } from './export-pdf.ts';
import { HOLDER_ROLES, PARTY_ROLES, RISK_ROLES, shown } from './template.ts';
import type { DataRole } from './template.ts';

/**
 * Versioned outbound contract of M01. Future modules (M03 risk, M07 SAR, ...) must read CDD data
 * through this function only, never through M01's tables. The caller passes the tenant id it took
 * from its own authenticated server-side context.
 */
export interface CddProfileV1 {
  contract: 'CddProfile.v1';
  customerNumber: string;
  customerType: 'INDIVIDUAL' | 'COMPANY';
  status: string;
  approvedRevision: {
    revisionNo: number;
    approvedAt: string;
    templateVersion: number;
    /** Answers keyed by stable section/field ids of that template version. */
    answers: Record<string, unknown>;
    documents: { id: string; categoryId: string; partyRef: string | null; sha256: string }[];
  } | null;
}

export function getCddProfileV1(db: Db, orgId: string, customerNumber: string): CddProfileV1 | null {
  if (!isEntitled(db, orgId, 'M01')) return null;
  const c = one(db, 'SELECT * FROM cdd_customers WHERE org_id = ? AND customer_number = ?', orgId, customerNumber);
  if (!c) return null;
  const rev = c.approved_revision_id
    ? one(db, `SELECT r.*, v.version AS tv FROM cdd_revisions r JOIN cdd_template_versions v ON v.id = r.template_version_id WHERE r.id = ?`, c.approved_revision_id)
    : null;
  return {
    contract: 'CddProfile.v1',
    customerNumber: c.customer_number,
    customerType: c.customer_type,
    status: c.status,
    approvedRevision: rev && {
      revisionNo: rev.revision_no,
      approvedAt: rev.closed_at,
      templateVersion: rev.tv,
      answers: JSON.parse(rev.answers),
      documents: all(db, `SELECT d.id, d.category_id, d.party_ref, d.sha256 FROM cdd_documents d
                          JOIN cdd_revision_documents rd ON rd.document_id = d.id WHERE rd.revision_id = ?`, rev.id)
        .map((d) => ({ id: d.id, categoryId: d.category_id, partyRef: d.party_ref, sha256: d.sha256 })),
    },
  };
}

/**
 * Contract `CddEvidence.v1`: the evidence documents attached to APPROVED CDD revisions, for modules that
 * retain or archive them (M10). Draft, pending, returned and rejected revisions are never exposed.
 * No storage path leaves M01; content is read through `readCddEvidenceContentV1`.
 */
export interface CddEvidenceV1 {
  contract: 'CddEvidence.v1';
  documentId: string;
  customerId: string;
  customerNumber: string;
  /** First approved revision the document belongs to. */
  revisionId: string;
  approvedAt: string;
  categoryId: string;
  docType: string | null;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  uploadedAt: string;
}

export function listCddEvidenceV1(db: Db, orgId: string, filter: { revisionId?: string } = {}): CddEvidenceV1[] {
  if (!isEntitled(db, orgId, 'M01')) return [];
  const rows = all(db,
    `SELECT d.*, c.customer_number, r.id AS rev_id, r.closed_at AS approved_at
       FROM cdd_documents d
       JOIN cdd_revision_documents rd ON rd.document_id = d.id
       JOIN cdd_revisions r ON r.id = rd.revision_id AND r.state IN ('APPROVED', 'REJECTED')
       JOIN cdd_customers c ON c.id = d.customer_id
      WHERE d.org_id = ? ${filter.revisionId ? 'AND r.id = ?' : ''}
      ORDER BY r.closed_at, d.uploaded_at`,
    ...(filter.revisionId ? [orgId, filter.revisionId] : [orgId]));
  const seen = new Set<string>();
  const out: CddEvidenceV1[] = [];
  for (const d of rows) {
    if (seen.has(d.id)) continue; // a document carried into a later approved revision is listed once
    seen.add(d.id);
    out.push({
      contract: 'CddEvidence.v1', documentId: d.id, customerId: d.customer_id, customerNumber: d.customer_number,
      revisionId: d.rev_id, approvedAt: d.approved_at, categoryId: d.category_id, docType: d.doc_type ?? null, fileName: d.original_name,
      mimeType: d.mime_type, sizeBytes: d.size_bytes, sha256: d.sha256, uploadedAt: d.uploaded_at,
    });
  }
  return out;
}

/** Returns the file content of an approved evidence document, or null if it is not approved, not this tenant's, or missing. */
export function readCddEvidenceContentV1(db: Db, store: DocumentStore, orgId: string, documentId: string): Buffer | null {
  if (!isEntitled(db, orgId, 'M01')) return null;
  const d = one(db,
    `SELECT d.storage_key, d.size_bytes FROM cdd_documents d
      WHERE d.id = ? AND d.org_id = ? AND EXISTS (
        SELECT 1 FROM cdd_revision_documents rd JOIN cdd_revisions r ON r.id = rd.revision_id
         WHERE rd.document_id = d.id AND r.state IN ('APPROVED', 'REJECTED'))`, documentId, orgId);
  if (!d || !store.isAvailable(d.storage_key, d.size_bytes)) return null;
  return store.readAll(d.storage_key);
}

/**
 * Which CDD customers a user may see, by M01's own visibility rule: reviewers and auditors see the whole firm,
 * a maker sees the records they created or revised. Other modules use this so they never show more than M01 does.
 */
export function visibleCddCustomersV1(db: Db, orgId: string, user: { id: string; roles: string[] }): 'ALL' | Set<string> {
  if (user.roles.some((r) => ['CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER', 'READ_ONLY_AUDITOR'].includes(r))) return 'ALL';
  if (!user.roles.includes('CDD_MAKER')) return new Set();
  return new Set(all(db,
    `SELECT c.id FROM cdd_customers c WHERE c.org_id = ? AND (c.created_by = ?
       OR EXISTS (SELECT 1 FROM cdd_revisions r WHERE r.customer_id = c.id AND r.maker_id = ?))`, orgId, user.id, user.id).map((x) => x.id as string));
}

/** Document categories of the firm's published CDD templates (ids and labels only), for configuration screens. */
export function listCddDocumentCategoriesV1(db: Db, orgId: string): { id: string; label: string }[] {
  const out = new Map<string, string>();
  for (const v of all(db,
    `SELECT v.definition FROM cdd_template_versions v JOIN cdd_templates t ON t.id = v.template_id WHERE t.org_id = ?
      ORDER BY v.version`, orgId)) {
    for (const c of JSON.parse(v.definition).documentCategories ?? []) out.set(c.id, c.label);
  }
  return [...out].map(([id, label]) => ({ id, label }));
}

/**
 * Inbound port M01 would call to DISPLAY a risk rating once M03 exists. NOT IMPLEMENTED: there is
 * deliberately no implementation and no test double wired into the application, so no rating,
 * score or SDD/EDD classification can appear anywhere.
 */
export interface RiskAssessmentResultV1 {
  contract: 'RiskAssessmentResult.v1';
  customerNumber: string;
  rating: string;
  assessedAt: string;
  policyVersion: string;
}
export interface RiskAssessmentPort {
  getLatestRiskAssessment(orgId: string, customerNumber: string): RiskAssessmentResultV1 | null;
}

/**
 * Contract `CddReport.v1`: read-only reporting view of CDD cases for modules such as M13 (reports). Includes
 * names and contact details taken from the case's answers, so callers must apply M01's visibility rule
 * (`visibleCddCustomersV1`) before showing rows to a user.
 */
export interface CddReportRowV1 {
  contract: 'CddReportRow.v1';
  customerId: string;
  customerNumber: string;
  customerType: 'INDIVIDUAL' | 'COMPANY';
  status: string;
  name: string;
  emails: string[];
  phones: string[];
  createdAt: string;
  createdBy: string;
  firstSubmittedAt: string | null;
  /** Latest final approval. */
  approvedAt: string | null;
  approvedBy: string | null;
  revisionCount: number;
  currentRevisionNo: number;
}

// Phone numbers are found by field id because templates are configurable; emails by field type.
const PHONE_ID = /phone|mobile|(^|_)tel(ephone)?($|_)/i;

function contactsOf(def: any, answers: any): { emails: string[]; phones: string[] } {
  const emails: string[] = [];
  const phones: string[] = [];
  for (const s of def.sections ?? []) {
    if (s.repeatable) {
      if (!(s.fields ?? []).some((f: any) => f.dataRole === 'PHONE_NUMBER')) continue;
      const codeF = s.fields.find((f: any) => f.dataRole === 'PHONE_CODE'); const numF = s.fields.find((f: any) => f.dataRole === 'PHONE_NUMBER');
      for (const item of Array.isArray(answers?.[s.id]) ? answers[s.id] : []) { const n = item?.[numF.id]; if (typeof n === 'string' && n) phones.push(`${codeF && typeof item?.[codeF.id] === 'string' && item[codeF.id] ? '+' + item[codeF.id] : ''}${n}`); }
      continue;
    }
    for (const f of s.fields ?? []) {
      const v = answers?.[s.id]?.[f.id];
      if (typeof v !== 'string' || !v.trim()) continue;
      if (f.dataRole === 'PHONE') phones.push(v.trim());
      else if (f.type === 'email') emails.push(v.trim());
      else if ((f.type === 'text') && PHONE_ID.test(f.id)) phones.push(v.trim());
    }
  }
  return { emails, phones };
}

function reportRow(db: Db, c: any): { row: CddReportRowV1; rev: any } {
  const rev = one(db, `SELECT r.*, v.definition FROM cdd_revisions r JOIN cdd_template_versions v ON v.id = r.template_version_id WHERE r.id = ?`,
    c.approved_revision_id ?? c.current_revision_id);
  const approvedRev = c.approved_revision_id ? one(db, 'SELECT closed_at FROM cdd_revisions WHERE id = ?', c.approved_revision_id) : null;
  const approver = c.approved_revision_id
    ? one(db, `SELECT u.display_name FROM cdd_decisions d JOIN users u ON u.id = d.actor_id
               WHERE d.revision_id = ? AND d.decision = 'APPROVE' ORDER BY d.decided_at DESC LIMIT 1`, c.approved_revision_id)
    : null;
  const stats = one(db, `SELECT MIN(submitted_at) AS first_sub, COUNT(*) AS n, MAX(revision_no) AS last_no FROM cdd_revisions WHERE customer_id = ?`, c.id);
  const { emails, phones } = contactsOf(JSON.parse(rev.definition), JSON.parse(rev.answers));
  return {
    rev,
    row: {
      contract: 'CddReportRow.v1', customerId: c.id, customerNumber: c.customer_number, customerType: c.customer_type, status: c.status,
      name: c.display_label ?? '', emails, phones, createdAt: c.created_at, createdBy: c.creator ?? '',
      firstSubmittedAt: stats.first_sub ?? null, approvedAt: approvedRev?.closed_at ?? null, approvedBy: approver?.display_name ?? null,
      revisionCount: stats.n, currentRevisionNo: stats.last_no,
    },
  };
}

export function listCddReportRowsV1(db: Db, orgId: string): CddReportRowV1[] {
  if (!isEntitled(db, orgId, 'M01')) return [];
  return all(db, `SELECT c.*, u.display_name AS creator FROM cdd_customers c JOIN users u ON u.id = c.created_by
                  WHERE c.org_id = ? ORDER BY c.created_at`, orgId).map((c) => reportRow(db, c).row);
}

export interface CddCaseDetailV1 {
  contract: 'CddCaseDetail.v1';
  row: CddReportRowV1;
  /** The approved revision if there is one, otherwise the current revision. */
  revision: { revisionNo: number; state: string; maker: string; submittedAt: string | null; closedAt: string | null; templateName: string; templateVersion: number };
  /** Answers already formatted for people (dates, countries, amounts, option labels). */
  sections: { title: string; entries: { heading: string | null; fields: { label: string; value: string }[] }[] }[];
  documents: { fileName: string; category: string; sizeBytes: number; sha256: string; uploadedBy: string; uploadedAt: string; documentDate: string | null }[];
  revisions: { revisionNo: number; state: string; maker: string; createdAt: string; submittedAt: string | null; templateVersion: number }[];
  decisions: { revisionNo: number; level: number; decision: string; actor: string; decidedAt: string; comment: string }[];
  trail: TrailEntry[];
}

export function getCddCaseDetailV1(db: Db, orgId: string, customerId: string): CddCaseDetailV1 | null {
  if (!isEntitled(db, orgId, 'M01')) return null;
  const c = one(db, `SELECT c.*, u.display_name AS creator FROM cdd_customers c JOIN users u ON u.id = c.created_by WHERE c.id = ? AND c.org_id = ?`, customerId, orgId);
  if (!c) return null;
  const { row, rev } = reportRow(db, c);
  const def = JSON.parse(rev.definition);
  const answers = JSON.parse(rev.answers);
  const docs = all(db, `SELECT d.*, u.display_name AS uploader FROM cdd_documents d JOIN cdd_revision_documents rd ON rd.document_id = d.id
                        JOIN users u ON u.id = d.uploaded_by WHERE rd.revision_id = ? ORDER BY d.uploaded_at`, rev.id);
  const docRefs = docs.map((d) => ({ id: d.id, fileName: d.original_name }));
  const empty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
  const sections = def.sections.map((s: any) => {
    const items: any[] = s.repeatable ? (Array.isArray(answers[s.id]) ? answers[s.id] : []) : [answers[s.id] ?? {}];
    return {
      title: s.title as string,
      entries: items.map((item, i) => ({
        heading: s.repeatable ? `Entry ${i + 1}` : null,
        fields: s.fields.filter((f: any) => !f.deprecated || !empty(item?.[f.id]))
          .map((f: any) => ({ label: f.label as string, value: show(f, item?.[f.id], docRefs as any) })),
      })),
    };
  });
  const tv = one(db, `SELECT v.version, t.name FROM cdd_template_versions v JOIN cdd_templates t ON t.id = v.template_id WHERE v.id = ?`, rev.template_version_id);
  const name = (id: string) => one(db, 'SELECT display_name FROM users WHERE id = ?', id)?.display_name ?? 'unknown';
  return {
    contract: 'CddCaseDetail.v1', row,
    revision: { revisionNo: rev.revision_no, state: rev.state, maker: name(rev.maker_id), submittedAt: rev.submitted_at, closedAt: rev.closed_at, templateName: tv.name, templateVersion: tv.version },
    sections,
    documents: docs.map((d) => ({
      fileName: d.original_name, category: (def.documentCategories ?? []).find((x: any) => x.id === d.category_id)?.label ?? d.category_id,
      sizeBytes: d.size_bytes, sha256: d.sha256, uploadedBy: d.uploader, uploadedAt: d.uploaded_at, documentDate: d.document_date,
    })),
    revisions: all(db, `SELECT r.*, v.version AS tv FROM cdd_revisions r JOIN cdd_template_versions v ON v.id = r.template_version_id
                        WHERE r.customer_id = ? ORDER BY r.revision_no`, c.id)
      .map((r) => ({ revisionNo: r.revision_no, state: r.state, maker: name(r.maker_id), createdAt: r.created_at, submittedAt: r.submitted_at, templateVersion: r.tv })),
    decisions: all(db, `SELECT d.*, r.revision_no FROM cdd_decisions d JOIN cdd_revisions r ON r.id = d.revision_id WHERE d.customer_id = ? ORDER BY d.decided_at`, c.id)
      .map((d) => ({ revisionNo: d.revision_no, level: d.level, decision: d.decision, actor: name(d.actor_id), decidedAt: d.decided_at, comment: d.comment ?? '' })),
    trail: caseTrail(db, c),
  };
}

/**
 * Contract `CddRiskInputs.v1` (used by M03): the answers, as entered in the CDD, that the Master Configurer tagged with
 * a risk role in the form template. Which revision is read: the one asked for; otherwise the revision awaiting approval
 * (so the rating is known BEFORE approval), otherwise the approved one. Drafts and returned revisions are never assessed.
 * `present` = the template has a field with that role; `answered` = the answer is not empty.
 */
export interface CddRiskInputsV1 {
  contract: 'CddRiskInputs.v1';
  customerId: string;
  customerNumber: string;
  customerType: 'INDIVIDUAL' | 'COMPANY';
  status: string;
  revision: { id: string; revisionNo: number; state: string; submittedAt: string | null; approvedAt: string | null; templateVersion: number } | null;
  roles: Record<string, { present: boolean; answered: boolean; value: unknown }>;
  /** Owners / beneficial owners / directors entered in repeatable sections, with the answers tagged by owner roles. */
  parties: { id: string; name: string; nationality: string | null; residence: string | null; percent: number | null }[];
  /** Which owner roles the template has a field for. */
  partyRolesPresent: Record<string, boolean>;
  /** Every nationality the customer holds, from a repeatable list of nationalities when the form has one (the first two also fill the NATIONALITY and SECOND_NATIONALITY roles). */
  nationalities: string[];
}

export function getCddRiskInputsV1(db: Db, orgId: string, customerId: string, revisionId?: string): CddRiskInputsV1 | null {
  if (!isEntitled(db, orgId, 'M01')) return null;
  const c = one(db, 'SELECT * FROM cdd_customers WHERE id = ? AND org_id = ?', customerId, orgId);
  if (!c) return null;
  const roles: CddRiskInputsV1['roles'] = {};
  const nationalities: string[] = [];
  for (const role of RISK_ROLES.filter((x) => !PARTY_ROLES.includes(x) && !HOLDER_ROLES.includes(x))) {
    roles[role] = { present: false, answered: false, value: null };
  }
  const parties: CddRiskInputsV1['parties'] = [];
  const partyRolesPresent: Record<string, boolean> = { PARTY_NATIONALITY: false, PARTY_RESIDENCE: false, PARTY_PERCENT: false };
  const wanted = revisionId ?? (c.status === 'PENDING_APPROVAL' ? c.current_revision_id : c.approved_revision_id);
  const rev = wanted
    ? one(db, `SELECT r.*, v.definition, v.version AS tv FROM cdd_revisions r JOIN cdd_template_versions v ON v.id = r.template_version_id
               WHERE r.id = ? AND r.customer_id = ? AND r.org_id = ?`, wanted, c.id, orgId)
    : null;
  if (rev) {
    const answers = JSON.parse(rev.answers);
    for (const s of JSON.parse(rev.definition).sections) {
      if (s.repeatable) {
        const holderField = s.fields.find((f: any) => f.riskRole === 'HOLDER_NATIONALITY');
        if (holderField) {
          for (const item of Array.isArray(answers?.[s.id]) ? answers[s.id] : []) { const v = item?.[holderField.id]; if (typeof v === 'string' && v && !nationalities.includes(v)) nationalities.push(v); }
          roles.NATIONALITY = { present: true, answered: nationalities.length > 0, value: nationalities[0] ?? null };
          roles.SECOND_NATIONALITY = { present: true, answered: nationalities.length > 1, value: nationalities[1] ?? null };
          continue;
        }
        const nameField = s.fields.find((f: any) => f.dataRole === 'PARTY_NAME');
        const roleField = (r: string) => s.fields.find((f: any) => f.riskRole === r);
        for (const r of PARTY_ROLES) if (roleField(r)) partyRolesPresent[r] = true;
        if (!nameField && !s.fields.some((f: any) => PARTY_ROLES.includes(f.riskRole))) continue;
        for (const item of Array.isArray(answers?.[s.id]) ? answers[s.id] : []) {
          const get = (r: string) => { const f = roleField(r); const v = f ? item?.[f.id] : undefined; return v === undefined || v === '' ? null : v; };
          const pct = get('PARTY_PERCENT');
          parties.push({ id: item._id, name: nameField ? String(item?.[nameField.id] ?? '') : '', nationality: get('PARTY_NATIONALITY'), residence: get('PARTY_RESIDENCE'), percent: typeof pct === 'number' ? pct : null });
        }
        continue;
      }
      for (const f of s.fields) {
        if (!f.riskRole || !roles[f.riskRole]) continue;
        if (!shown(f, answers?.[s.id])) continue;
        const v = answers?.[s.id]?.[f.id];
        const answered = v !== undefined && v !== null && v !== '';
        roles[f.riskRole] = { present: true, answered, value: answered ? v : null };
      }
    }
  }
  return {
    contract: 'CddRiskInputs.v1', customerId: c.id, customerNumber: c.customer_number, customerType: c.customer_type, status: c.status,
    revision: rev ? { id: rev.id, revisionNo: rev.revision_no, state: rev.state, submittedAt: rev.submitted_at, approvedAt: rev.state === 'APPROVED' ? rev.closed_at : null, templateVersion: rev.tv } : null,
    roles, parties, partyRolesPresent, nationalities,
  };
}

/**
 * Contract `CddIdentity.v1`: who the customer is, read by meaning (the form fields tagged with a data role), for the 360 Database,
 * the SAR / STR form and any module that needs to find or describe a customer. Uses the approved revision when there is one,
 * otherwise the current one. Callers must apply `visibleCddCustomersV1` before showing a row to a user.
 */
export interface CddIdentityV1 {
  contract: 'CddIdentity.v1';
  customerId: string;
  customerNumber: string;
  customerType: 'INDIVIDUAL' | 'COMPANY';
  status: string;
  approved: boolean;
  createdAt: string;
  /** Values of the fields tagged with a data role (dates as YYYY-MM-DD). */
  data: Partial<Record<DataRole, string>>;
  /** Country codes from the risk-tagged fields. */
  countries: { nationality: string | null; secondNationality: string | null; residence: string | null };
  parties: { name: string; role: string; percent: number | null; nationality: string | null; residence: string | null }[];
  name: string;
  /** Everything held on the customer that can identify them: every nationality, passport, national ID and phone number on the form. */
  all: { nationalities: string[]; passports: string[]; nationalIds: string[]; phones: string[]; emails: string[] };
}

function identityOf(db: Db, c: any): CddIdentityV1 {
  const rev = one(db, `SELECT r.answers, v.definition FROM cdd_revisions r JOIN cdd_template_versions v ON v.id = r.template_version_id WHERE r.id = ?`,
    c.approved_revision_id ?? c.current_revision_id);
  const def = JSON.parse(rev.definition);
  const answers = JSON.parse(rev.answers);
  const data: CddIdentityV1['data'] = {};
  const countries: CddIdentityV1['countries'] = { nationality: null, secondNationality: null, residence: null };
  const parties: CddIdentityV1['parties'] = [];
  const all_: CddIdentityV1['all'] = { nationalities: [], passports: [], nationalIds: [], phones: [], emails: [] };
  const push = (list: string[], v: unknown) => { if (typeof v === 'string' && v.trim() && !list.includes(v.trim())) list.push(v.trim()); };
  for (const s of def.sections) {
    if (s.repeatable) {
      const roleOf = (item: any, role: string) => { const f = s.fields.find((x: any) => x.dataRole === role || x.riskRole === role); return f ? item?.[f.id] : undefined; };
      if (s.fields.some((f: any) => f.riskRole === 'HOLDER_NATIONALITY')) {
        // The customer's nationalities: the first one fills the single-value fields the rest of the system reads; every one is kept in `all`.
        for (const item of Array.isArray(answers[s.id]) ? answers[s.id] : []) {
          push(all_.nationalities, roleOf(item, 'HOLDER_NATIONALITY')); push(all_.passports, roleOf(item, 'PASSPORT_NUMBER')); push(all_.nationalIds, roleOf(item, 'NATIONAL_ID_NUMBER'));
          for (const dr of ['PASSPORT_NUMBER', 'PASSPORT_ISSUE_DATE', 'PASSPORT_EXPIRY_DATE', 'NATIONAL_ID_NUMBER', 'NATIONAL_ID_ISSUE_DATE', 'NATIONAL_ID_EXPIRY_DATE'] as DataRole[]) {
            const v = roleOf(item, dr); if (typeof v === 'string' && v && data[dr] === undefined) data[dr] = v;
          }
        }
        countries.nationality = all_.nationalities[0] ?? null; countries.secondNationality = all_.nationalities[1] ?? null;
        continue;
      }
      if (s.fields.some((f: any) => f.dataRole === 'PHONE_NUMBER')) {
        // The number ticked as primary comes first and is the one the rest of the system reads.
        const entries = (Array.isArray(answers[s.id]) ? answers[s.id] : []).slice().sort((x: any, y: any) => Number(y?.phone_primary === true) - Number(x?.phone_primary === true));
        for (const item of entries) {
          const code = roleOf(item, 'PHONE_CODE'); const num = roleOf(item, 'PHONE_NUMBER');
          if (typeof num === 'string' && num) { const full = `${typeof code === 'string' && code ? '+' + code : ''}${num}`; push(all_.phones, full); if (data.PHONE === undefined) data.PHONE = full; }
        }
        continue;
      }
      const nameF = s.fields.find((f: any) => f.dataRole === 'PARTY_NAME');
      if (!nameF) continue; // a repeatable section that is not a list of people (for example the sources of income) holds no related parties
      const roleF = s.fields.find((f: any) => f.id === 'party_role' || /role/.test(f.id));
      const f = (r: string) => s.fields.find((x: any) => x.riskRole === r);
      for (const item of Array.isArray(answers[s.id]) ? answers[s.id] : []) {
        const val = (fd: any) => (fd && item?.[fd.id] !== undefined && item[fd.id] !== '' ? item[fd.id] : null);
        const roleLabel = roleF ? (roleF.options?.find((o: any) => o.value === item?.[roleF.id])?.label ?? val(roleF) ?? '') : '';
        parties.push({ name: nameF ? String(val(nameF) ?? '') : '', role: String(roleLabel), percent: typeof val(f('PARTY_PERCENT')) === 'number' ? val(f('PARTY_PERCENT')) : null,
          nationality: val(f('PARTY_NATIONALITY')), residence: val(f('PARTY_RESIDENCE')) });
      }
      continue;
    }
    for (const f of s.fields) {
      if (!shown(f, answers[s.id])) continue;
      const v = answers[s.id]?.[f.id];
      if (v === undefined || v === null || v === '') continue;
      if (f.dataRole && typeof v === 'string') data[f.dataRole as DataRole] = v;
      if (f.dataRole === 'PASSPORT_NUMBER') push(all_.passports, v);
      if (f.dataRole === 'NATIONAL_ID_NUMBER' || f.dataRole === 'RESIDENT_ID_NUMBER') push(all_.nationalIds, v);
      if (f.dataRole === 'PHONE') push(all_.phones, v);
      if (f.dataRole === 'EMAIL') push(all_.emails, v);
      if (f.riskRole === 'NATIONALITY') push(all_.nationalities, v);
      if (f.riskRole === 'NATIONALITY') countries.nationality = v;
      else if (f.riskRole === 'SECOND_NATIONALITY') countries.secondNationality = v;
      else if (f.riskRole === 'RESIDENCE_COUNTRY') countries.residence = v;
    }
  }
  if (data.NATIONAL_ID_NUMBER === undefined && data.RESIDENT_ID_NUMBER) data.NATIONAL_ID_NUMBER = data.RESIDENT_ID_NUMBER;
  const name = data.FULL_NAME ?? data.COMPANY_NAME ?? c.display_label ?? '';
  return { contract: 'CddIdentity.v1', customerId: c.id, customerNumber: c.customer_number, customerType: c.customer_type, status: c.status, approved: !!c.approved_revision_id,
    createdAt: c.created_at, data, countries, parties, name, all: all_ };
}

export function listCddIdentitiesV1(db: Db, orgId: string): CddIdentityV1[] {
  if (!isEntitled(db, orgId, 'M01')) return [];
  return all(db, 'SELECT * FROM cdd_customers WHERE org_id = ? ORDER BY created_at DESC', orgId).map((c) => identityOf(db, c));
}
export function getCddIdentityV1(db: Db, orgId: string, customerId: string): CddIdentityV1 | null {
  if (!isEntitled(db, orgId, 'M01')) return null;
  const c = one(db, 'SELECT * FROM cdd_customers WHERE id = ? AND org_id = ?', customerId, orgId);
  return c ? identityOf(db, c) : null;
}

/** Contract `CddDocuments.v1`: every file ever attached to a customer's case (any revision), with its category and type, for packages and 360 views. */
export function listCustomerDocumentsV1(db: Db, store: DocumentStore, orgId: string, customerId: string) {
  if (!isEntitled(db, orgId, 'M01')) return [];
  const rows = all(db, `SELECT DISTINCT d.* FROM cdd_documents d WHERE d.org_id = ? AND d.customer_id = ? ORDER BY d.uploaded_at`, orgId, customerId);
  return rows.map((d) => ({
    id: d.id as string, categoryId: d.category_id as string, docType: (d.doc_type ?? null) as string | null, fileName: d.original_name as string, mimeType: d.mime_type as string,
    sizeBytes: d.size_bytes as number, uploadedAt: d.uploaded_at as string, sha256: d.sha256 as string,
    available: store.isAvailable(d.storage_key, d.size_bytes),
    read: () => (store.isAvailable(d.storage_key, d.size_bytes) ? store.readAll(d.storage_key) : null),
  }));
}
