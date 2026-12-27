import crypto from 'node:crypto';
import { all, newId, now, one, run, tx } from '../../platform/db.ts';
import type { Db } from '../../platform/db.ts';
import { audit } from '../../platform/audit.ts';
import { notFound } from '../../platform/http.ts';
import type { AuthUser } from '../../platform/http.ts';
import { isEntitled } from '../../platform/modules.ts';
import { notify } from '../../platform/firm.routes.ts';
import { getCddRiskInputsV1 } from '../m01-cdd/contracts.ts';
import { trueMatchFor } from '../m02-sanctions/screening.ts';
import { adverseRanFor, adverseTrueFor } from '../m02-sanctions/adverse-media.ts';
import { assess } from './engine.ts';
import type { Assessment, Rating, RiskInputs } from './engine.ts';
import { countryName, rulesFor } from './rules.ts';

export type Trigger = 'AUTO_ON_SUBMISSION' | 'AUTO_ON_APPROVAL' | 'AUTO_SCREENING_DECISION' | 'MANUAL';

const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

/**
 * Assesses one customer from the CDD answers AS ENTERED (the revision awaiting approval, so the rating is known before
 * anyone approves; or the approved revision), the firm's country lists and the M02 screening result.
 * Stores a new immutable version only when something that matters changed since the latest one; otherwise the
 * latest is returned with `created: false`. Returns null when there is no submitted or approved revision to assess.
 * `inTx` = the caller already holds a transaction (the CDD submission does).
 */
export function runAssessment(db: Db, orgId: string, customerId: string, trigger: Trigger, actor: AuthUser | null,
  opts: { revisionId?: string; inTx?: boolean } = {}): { id: string; created: boolean } | null {
  const cdd = getCddRiskInputsV1(db, orgId, customerId, opts.revisionId);
  if (!cdd) throw notFound();
  if (!cdd.revision) return null;
  const r = cdd.roles;
  const value = (role: string) => (r[role].answered ? r[role].value : null);
  const inputs: RiskInputs = {
    customerType: cdd.customerType,
    nationality: str(value('NATIONALITY')), secondNationality: str(value('SECOND_NATIONALITY')), extraNationalities: cdd.nationalities.slice(2), residence: str(value('RESIDENCE_COUNTRY')),
    incomeType: value('INCOME_TYPE') === 'salaried' ? 'salaried' : value('INCOME_TYPE') === 'self_employed' ? 'self_employed' : null,
    paymentMode: str(value('PAYMENT_MODE')), currency: str(value('CURRENCY')), originBank: str(value('ORIGIN_BANK')), originCountry: str(value('ORIGIN_COUNTRY')),
    sanctionedRegion: bool(value('SANCTIONED_REGION')),
    sanctionedFlows: bool(value('SANCTIONED_FLOWS')), pep: bool(value('PEP')), adverseNews: bool(value('ADVERSE_NEWS')), cashUse: bool(value('CASH_USE')),
    parties: cdd.parties.map((p) => ({ name: p.name, nationality: p.nationality, residence: p.residence, percent: p.percent })),
    screening: { available: false, trueMatch: false }, adverseMediaTrue: adverseTrueFor(db, orgId, customerId), adverseMediaRan: adverseRanFor(db, orgId, customerId),
  };
  const screening = trueMatchFor(db, orgId, customerId);
  inputs.screening = { available: screening.available, trueMatch: screening.trueMatch };
  const rules = rulesFor(db, orgId);
  const present: Record<string, boolean> = { ...Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v.present])), PARTIES: cdd.partyRolesPresent.PARTY_NATIONALITY && cdd.partyRolesPresent.PARTY_RESIDENCE, ...cdd.partyRolesPresent };
  const result: Assessment = assess(inputs, { sanctioned: rules.sanctioned, highRisk: rules.highRisk, countryRatings: rules.countryRatings, countryScores: rules.countryScores, countryScoreScale: rules.countryScoreScale, currencyRules: rules.currencyRules, sanctionedBanks: rules.sanctionedBanks, firmAppetite: rules.firmAppetite }, countryName, present);
  // A revision that is being submitted is still a draft row at this moment; for the record it is "awaiting approval".
  const revisionState = trigger === 'AUTO_ON_SUBMISSION' ? 'PENDING' : cdd.revision.state;
  // A draft rating is a preview for the maker; it is labelled as such and replaced by the rating made on submission.

  const signature = crypto.createHash('sha256').update(JSON.stringify([cdd.revision.id, rules.version, rules.firmAppetite, inputs, revisionState === 'DRAFT' ? 'DRAFT' : 'SUBMITTED'])).digest('hex');
  const latest = one(db, 'SELECT id, signature, overall FROM m03_assessments WHERE org_id = ? AND customer_id = ? ORDER BY version_no DESC LIMIT 1', orgId, customerId);
  if (latest?.signature === signature) return { id: latest.id, created: false };

  const id = newId();
  const versionNo = (one(db, 'SELECT MAX(version_no) AS n FROM m03_assessments WHERE org_id = ? AND customer_id = ?', orgId, customerId).n ?? 0) + 1;
  const detail = {
    customerType: cdd.customerType,
    inputs: {
      nationalities: [inputs.nationality, inputs.secondNationality, ...(inputs.extraNationalities ?? [])].filter(Boolean).map((c) => ({ code: c, name: countryName(c as string) })),
      residence: inputs.residence ? { code: inputs.residence, name: countryName(inputs.residence) } : null,
      incomeType: inputs.incomeType, paymentMode: inputs.paymentMode, currency: inputs.currency, originBank: inputs.originBank,
      originCountry: inputs.originCountry ? { code: inputs.originCountry, name: countryName(inputs.originCountry) } : null, sanctionedRegion: inputs.sanctionedRegion,
      sanctionedFlows: inputs.sanctionedFlows, pep: inputs.pep, adverseNews: inputs.adverseNews, cashUse: inputs.cashUse, adverseMediaTrue: inputs.adverseMediaTrue,
      parties: inputs.parties,
    },
    result,
    rules: { version: rules.version, sanctioned: rules.sanctioned, highRisk: rules.highRisk, sanctionedSource: rules.sanctionedSource, highRiskSource: rules.highRiskSource, countryRatingsCount: Object.keys(rules.countryRatings).length },
    screening: { available: screening.available, trueMatch: screening.trueMatch, basis: screening.basis, screeningId: screening.screeningId, status: screening.status },
    cddRevision: { id: cdd.revision.id, revisionNo: cdd.revision.revisionNo, state: revisionState, submittedAt: cdd.revision.submittedAt, approvedAt: cdd.revision.approvedAt, templateVersion: cdd.revision.templateVersion },
  };
  const store = () => {
    run(db, `INSERT INTO m03_assessments (id, org_id, customer_id, customer_number, version_no, revision_id, revision_no, revision_state, trigger_type, run_by, run_at, status, overall, section1, section2, provisional_floor, detail, signature)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, orgId, customerId, cdd.customerNumber, versionNo, cdd.revision!.id, cdd.revision!.revisionNo, revisionState, trigger, actor?.id ?? null, now(),
      result.status, result.overall, result.section1?.rating ?? null, result.section2?.rating ?? null, result.provisionalFloor, JSON.stringify(detail), signature);
    audit(db, { orgId, actor, category: 'CDD', action: 'RISK_ASSESSED', objectType: 'RISK_ASSESSMENT', objectId: id,
      details: { customerId, versionNo, trigger, revisionNo: cdd.revision!.revisionNo, status: result.status, overall: result.overall, previousOverall: latest?.overall ?? null } });
  };
  if (opts.inTx) store(); else tx(db, store);
  // Tell Compliance Officers when a customer newly becomes Restricted or Prohibited.
  const serious = (x: string | null) => x === 'RESTRICTED' || x === 'PROHIBITED';
  if (serious(result.overall) && result.overall !== latest?.overall) {
    for (const u of all(db, `SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id WHERE u.org_id = ? AND u.status = 'ACTIVE' AND ur.role = 'COMPLIANCE_OFFICER'`, orgId)) {
      notify(db, orgId, u.id, `Risk assessment: ${cdd.customerNumber} is rated ${result.overall}${revisionState === 'PENDING' ? ' (awaiting approval)' : ''}`, `/risk/assessments/${id}`);
    }
  }
  return { id, created: true };
}

export const assessmentDto = (a: any, nameOf: (id: string) => string) => {
  const d = JSON.parse(a.detail);
  return {
    id: a.id, customerId: a.customer_id, customerNumber: a.customer_number, versionNo: a.version_no, revisionNo: a.revision_no, revisionState: a.revision_state as string,
    trigger: a.trigger_type, runBy: a.run_by ? nameOf(a.run_by) : 'system', runAt: a.run_at, status: a.status as 'COMPLETE' | 'INCOMPLETE', overall: a.overall as Rating | null,
    section1: a.section1 as Rating | null, section2: a.section2 as Rating | null, provisionalFloor: a.provisional_floor as Rating | null, detail: d,
  };
};
export const summaryDto = (a: any, nameOf: (id: string) => string) => {
  const { detail, ...rest } = assessmentDto(a, nameOf);
  return { ...rest, missing: (detail.result.missing as { label: string }[]).map((m) => m.label) };
};

/** The newest assessment of every customer of the firm. */
export function latestAssessments(db: Db, orgId: string) {
  return all(db, `SELECT a.* FROM m03_assessments a WHERE a.org_id = ?
                   AND a.version_no = (SELECT MAX(b.version_no) FROM m03_assessments b WHERE b.org_id = a.org_id AND b.customer_id = a.customer_id)
                  ORDER BY a.run_at DESC`, orgId);
}

/** Contract `RiskRating.v1`: the latest rating of each customer, for CDD screens and reports. Empty when M03 is not entitled. */
export type RiskRatingV1 = { overall: Rating | null; section1: Rating | null; section2: Rating | null; status: 'COMPLETE' | 'INCOMPLETE'; runAt: string; assessmentId: string };
export function latestRiskRatingsV1(db: Db, orgId: string): Map<string, RiskRatingV1> {
  const out = new Map<string, RiskRatingV1>();
  if (!isEntitled(db, orgId, 'M03')) return out;
  // Draft previews (a maker pressing Run Risk Assessment) are not ratings of the customer: reports and the 360 view skip them.
  const rows = all(db, `SELECT a.* FROM m03_assessments a WHERE a.org_id = ? AND a.revision_state <> 'DRAFT'
                   AND a.version_no = (SELECT MAX(b.version_no) FROM m03_assessments b WHERE b.org_id = a.org_id AND b.customer_id = a.customer_id AND b.revision_state <> 'DRAFT')`, orgId);
  for (const a of rows) out.set(a.customer_id, { overall: a.overall, section1: a.section1, section2: a.section2, status: a.status, runAt: a.run_at, assessmentId: a.id });
  return out;
}
