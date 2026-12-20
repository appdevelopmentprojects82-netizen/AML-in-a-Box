import { Router } from 'express';
import type { Request, Response } from 'express';
import { all, one } from '../../platform/db.ts';
import { requireRole } from '../../platform/auth.ts';
import { conflict, currentUser, int, notFound, oneOf, tenantOf } from '../../platform/http.ts';
import type { Deps } from '../../platform/http.ts';
import { isEntitled } from '../../platform/modules.ts';
import { getCddRiskInputsV1, listCddReportRowsV1, visibleCddCustomersV1 } from '../m01-cdd/contracts.ts';
import { assessmentDto, latestAssessments, runAssessment, summaryDto } from './assessments.ts';
import { RATINGS, assess } from './engine.ts';
import type { RiskInputs } from './engine.ts';
import { COUNTRY_CODES, CURRENCY_CODES, PAYMENT_MODE_VALUES } from '../m01-cdd/template.ts';
import { stepsText } from '../../platform/routing.ts';
import multer from 'multer';
import { all as allRows, now as nowIso, run as runSql, tx as inTx, newId } from '../../platform/db.ts';
import { audit } from '../../platform/audit.ts';
import { bad } from '../../platform/http.ts';
import { countryRiskStatus, importCountryRisk, refreshCountryRiskFeed } from './country-risk.ts';
import { DEFAULT_ROUTES, ROUTE_KEYS, countryName, resetRules, routeRulesFor, rulesFor, saveRouteRules, saveRules, FATF_SNAPSHOT } from './rules.ts';
import type { RouteKey } from './rules.ts';

const roleLabel = (r: string) => r.replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase());
const ratingKey = (a: { status: string; overall: string | null }): RouteKey => (a.status === 'INCOMPLETE' ? 'INCOMPLETE' : (a.overall as RouteKey));
const ratingWord = (k: RouteKey) => (k === 'INCOMPLETE' ? 'Incomplete (cannot be rated yet, so the strictest route applies)' : k.charAt(0) + k.slice(1).toLowerCase());

/**
 * M03 plugs into the approval-routing port: when a CDD is submitted the answers are assessed straight away and the
 * rating decides which approvals the case needs. Also reassesses when a case is approved or a screening decision is
 * recorded. Does nothing for firms without M03.
 */
export function registerRiskSubscriptions(deps: Deps): void {
  const { db, events } = deps;
  deps.routing.register({
    resolve: ({ db: tdb, orgId, customerId, revisionId, actor }) => {
      if (!isEntitled(tdb, orgId, 'M03')) return null;
      const out = runAssessment(tdb, orgId, customerId, 'AUTO_ON_SUBMISSION', actor, { revisionId, inTx: true });
      if (!out) return null;
      const key = ratingKey(one(tdb, 'SELECT status, overall FROM m03_assessments WHERE id = ?', out.id));
      const steps = routeRulesFor(tdb, orgId)[key];
      return { steps, reason: `Risk rating ${ratingWord(key)}: approval by ${stepsText(steps, roleLabel)}` };
    },
    // A case is refused approval when its risk rating has changed since it was submitted (for example a TRUE screening match
    // recorded while it waited): it must go back to the maker so it is resubmitted on the route the new rating needs.
    verify: ({ db: tdb, orgId, revisionId, routeId }) => {
      if (!isEntitled(tdb, orgId, 'M03')) return null;
      const first = one(tdb, "SELECT status, overall FROM m03_assessments WHERE org_id = ? AND revision_id = ? AND trigger_type = 'AUTO_ON_SUBMISSION' ORDER BY version_no ASC LIMIT 1", orgId, revisionId);
      const last = one(tdb, 'SELECT status, overall FROM m03_assessments WHERE org_id = ? AND revision_id = ? ORDER BY version_no DESC LIMIT 1', orgId, revisionId);
      if (!first || !last || ratingKey(first) === ratingKey(last)) return null;
      const route = routeId ? one(tdb, 'SELECT steps FROM approval_routes WHERE id = ?', routeId) : null;
      const now = ratingKey(last);
      return `The risk rating of this customer changed after submission (now ${ratingWord(now)}), which needs approval by ${stepsText(routeRulesFor(tdb, orgId)[now], roleLabel)}, but the case was submitted for ${route ? stepsText(JSON.parse(route.steps), roleLabel) : 'a different route'}. Return it to the maker so it is resubmitted on the correct route, or reject it.`;
    },
  });
  const safely = (orgId: string, customerId: string, trigger: 'AUTO_ON_APPROVAL' | 'AUTO_SCREENING_DECISION') => {
    if (!isEntitled(db, orgId, 'M03')) return;
    runAssessment(db, orgId, customerId, trigger, null);
  };
  events.on('cdd.approved.v1', ({ orgId, customerId }) => safely(orgId, customerId, 'AUTO_ON_APPROVAL'));
  events.on('screening.decided.v1', ({ orgId, customerId }) => safely(orgId, customerId, 'AUTO_SCREENING_DECISION'));
}

export function riskRoutes(deps: Deps): Router {
  const { db } = deps;
  const r = Router();
  r.use(requireRole('CDD_MAKER', 'CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER', 'READ_ONLY_AUDITOR'));
  const assessors = requireRole('CDD_MAKER', 'CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER');
  const nameOf = (orgId: string) => {
    const m = new Map<string, string>(all(db, 'SELECT id, display_name FROM users WHERE org_id = ?', orgId).map((u) => [u.id, u.display_name]));
    return (id: string) => m.get(id) ?? 'user';
  };
  const visible = (res: Response, customerId: string) => {
    const vis = visibleCddCustomersV1(db, tenantOf(res), currentUser(res));
    return vis === 'ALL' || vis.has(customerId);
  };
  const rulesDto = (orgId: string) => {
    const x = rulesFor(db, orgId);
    return { ...x, sanctionedNames: x.sanctioned.map(countryName), highRiskCount: x.highRisk.length };
  };

  r.get('/summary', (_req, res) => {
    const orgId = tenantOf(res);
    const rows = latestAssessments(db, orgId).filter((a) => visible(res, a.customer_id));
    const counts: Record<string, number> = Object.fromEntries([...RATINGS, 'INCOMPLETE'].map((k) => [k, 0]));
    for (const a of rows) { const k = a.status === 'INCOMPLETE' ? 'INCOMPLETE' : a.overall === 'PROHIBITED' ? 'RESTRICTED' : a.overall; counts[k] = (counts[k] ?? 0) + 1; }
    const assessed = new Set(rows.map((a) => a.customer_id));
    const approvedNotAssessed = listCddReportRowsV1(db, orgId).filter((c) => c.status === 'APPROVED' && visible(res, c.customerId) && !assessed.has(c.customerId)).length;
    res.json({
      counts, approvedNotAssessed, rules: rulesDto(orgId), canAssess: currentUser(res).roles.some((x) => ['CDD_MAKER', 'CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER'].includes(x)), countryRisk: countryRiskStatus(db),
      routes: Object.fromEntries(ROUTE_KEYS.map((k) => [k, stepsText(routeRulesFor(db, orgId)[k], roleLabel)])),
      fatfSnapshotDate: FATF_SNAPSHOT.asOf,
    });
  });

  r.get('/assessments', (req, res) => {
    const orgId = tenantOf(res);
    const page = req.query.page ? int(req.query.page, 'page', 1, 100000) : 1;
    const pageSize = req.query.pageSize ? int(req.query.pageSize, 'pageSize', 1, 100) : 25;
    const wanted = req.query.rating ? oneOf(req.query.rating, [...RATINGS, 'INCOMPLETE'] as const, 'rating') : null;
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase().slice(0, 100) : '';
    const names = new Map(listCddReportRowsV1(db, orgId).map((c) => [c.customerId, c.name]));
    const nm = nameOf(orgId);
    const rows = latestAssessments(db, orgId).filter((a) => visible(res, a.customer_id))
      .filter((a) => !wanted || (wanted === 'INCOMPLETE' ? a.status === 'INCOMPLETE' : a.overall === wanted))
      .filter((a) => !q || a.customer_number.toLowerCase().includes(q) || (names.get(a.customer_id) ?? '').toLowerCase().includes(q))
      .map((a) => ({ ...summaryDto(a, nm), customerName: names.get(a.customer_id) ?? '' }));
    res.json({ total: rows.length, page, pageSize, items: rows.slice((page - 1) * pageSize, page * pageSize) });
  });

  const load = (req: Request, res: Response) => {
    const a = one(db, 'SELECT * FROM m03_assessments WHERE id = ? AND org_id = ?', String(req.params.id), tenantOf(res));
    if (!a || !visible(res, a.customer_id)) throw notFound();
    return a;
  };
  r.get('/assessments/:id', (req, res) => {
    const a = load(req, res);
    const name = listCddReportRowsV1(db, a.org_id).find((c) => c.customerId === a.customer_id)?.name ?? '';
    res.json({ ...assessmentDto(a, nameOf(a.org_id)), customerName: name });
  });

  /** Latest assessment and history of one customer (the CDD case screen uses this). */
  r.get('/customers/:customerId', (req, res) => {
    const orgId = tenantOf(res);
    const customerId = String(req.params.customerId);
    if (!visible(res, customerId) || !getCddRiskInputsV1(db, orgId, customerId)) throw notFound();
    const nm = nameOf(orgId);
    const history = all(db, 'SELECT * FROM m03_assessments WHERE org_id = ? AND customer_id = ? ORDER BY version_no DESC LIMIT 30', orgId, customerId).map((a) => summaryDto(a, nm));
    res.json({ latest: history[0] ?? null, history });
  });

  r.post('/customers/:customerId/assess', assessors, (req, res) => {
    const orgId = tenantOf(res);
    const customerId = String(req.params.customerId);
    if (!visible(res, customerId)) throw notFound();
    // A case still being prepared is assessed from its current draft (a preview, labelled as such); otherwise from the submitted or approved CDD.
    const cdd = getCddRiskInputsV1(db, orgId, customerId);
    if (!cdd) throw notFound();
    const draft = ['DRAFT', 'AMENDMENT_DRAFT', 'RETURNED_FOR_AMENDMENT'].includes(cdd.status);
    const draftRev = draft ? one(db, 'SELECT current_revision_id AS id FROM cdd_customers WHERE id = ? AND org_id = ?', customerId, orgId)?.id : undefined;
    const out = runAssessment(db, orgId, customerId, 'MANUAL', currentUser(res), draftRev ? { revisionId: draftRev } : {});
    if (!out) throw conflict('NOT_SUBMITTED', 'There is nothing to assess yet: fill in the CDD form and save it first.');
    const a = one(db, 'SELECT * FROM m03_assessments WHERE id = ?', out.id);
    res.status(out.created ? 201 : 200).json({ created: out.created, ...assessmentDto(a, nameOf(orgId)) });
  });

  // Quick risk rating check: the few answers that drive the rating, no customer record and no screening. Nothing is saved.
  // Questions left unanswered are treated as "No" and listed in `assumed`, so the result can never look more certain than it is.
  r.post('/quick-check', assessors, (req, res) => {
    const orgId = tenantOf(res);
    const b = req.body ?? {};
    const customerType = oneOf(b.customerType, ['INDIVIDUAL', 'COMPANY'], 'customerType');
    const code = (v: unknown, what: string, optional = false): string | null => {
      if ((v === undefined || v === null || v === '') && optional) return null;
      const c = typeof v === 'string' ? v.toUpperCase() : '';
      if (!COUNTRY_CODES.includes(c)) throw bad(`Choose ${what}`);
      return c;
    };
    const company = customerType === 'COMPANY';
    const paymentMode = oneOf(b.paymentMode, PAYMENT_MODE_VALUES, 'paymentMode');
    const currency = typeof b.currency === 'string' && CURRENCY_CODES.includes(b.currency.toUpperCase()) ? b.currency.toUpperCase() : null;
    if (!currency) throw bad('Choose the currency of the dealing');
    const incomeType = company ? null : oneOf(b.incomeType, ['salaried', 'self_employed'], 'incomeType');
    const parties = company ? (Array.isArray(b.parties) ? b.parties : []).slice(0, 20).map((p: any, i: number) => ({
      name: typeof p?.name === 'string' && p.name.trim() ? p.name.trim().slice(0, 200) : `Owner ${i + 1}`,
      nationality: code(p?.nationality, `the nationality of owner ${i + 1}`), residence: code(p?.residence, `the country of residence of owner ${i + 1}`),
      percent: typeof p?.percent === 'number' && p.percent >= 0 && p.percent <= 100 ? p.percent : null,
    })) : [];
    if (company && parties.length === 0) throw bad('Add at least one owner of the company with nationality and country of residence');
    const flag = (k: string): boolean | null => (typeof b[k] === 'boolean' ? b[k] : null);
    const assumed: string[] = [];
    const flagOrNo = (k: string, label: string) => { const v = flag(k); if (v === null) { assumed.push(label); return false; } return v; };
    const inputs: RiskInputs = {
      customerType, nationality: code(b.nationality, company ? 'the country of incorporation' : 'the nationality'), secondNationality: code(b.secondNationality, 'the second nationality', true),
      residence: code(b.residence, company ? 'the country the company operates from' : 'the country of residence'), incomeType: incomeType as RiskInputs['incomeType'],
      paymentMode, currency, originBank: typeof b.originBank === 'string' && b.originBank.trim() ? b.originBank.trim().slice(0, 120) : null,
      originCountry: code(b.originCountry, 'the country the money comes from', true),
      sanctionedRegion: flagOrNo('sanctionedRegion', 'Link to the sanctioned areas of Ukraine'), sanctionedFlows: flagOrNo('sanctionedFlows', 'Income from or payments to a sanctioned country'),
      pep: flagOrNo('pep', 'Politically exposed person'), adverseNews: flagOrNo('adverseNews', 'Adverse news'), cashUse: flagOrNo('cashUse', 'Part payment in cash'),
      parties, screening: { available: false, trueMatch: false }, adverseMediaTrue: false,
    };
    const rules = rulesFor(db, orgId);
    const result = assess(inputs, { sanctioned: rules.sanctioned, highRisk: rules.highRisk, countryRatings: rules.countryRatings, countryScores: rules.countryScores, countryScoreScale: rules.countryScoreScale, currencyRules: rules.currencyRules, sanctionedBanks: rules.sanctionedBanks }, countryName, {});
    // The audit log records that a check ran and its outcome, never the answers.
    audit(db, { orgId, actor: currentUser(res), category: 'CDD', action: 'RISK_QUICK_CHECK', objectType: 'RISK_QUICK_CHECK', objectId: 'session', details: { customerType, overall: result.overall, status: result.status } });
    res.json({ ...result, assumed, rulesVersion: rules.version, ranAt: nowIso() });
  });

  return r;
}

/** Vendor side: which approval levels each risk rating needs, per firm. */
export function masterRiskRouteRoutes(deps: Deps): Router {
  const { db } = deps;
  const r = Router({ mergeParams: true });
  const orgIdOf = (req: Request) => {
    const id = String((req.params as any).orgId);
    if (!one(db, 'SELECT 1 AS x FROM organizations WHERE id = ?', id)) throw notFound();
    return id;
  };
  const view = (orgId: string) => ({ routes: routeRulesFor(db, orgId), defaults: DEFAULT_ROUTES, keys: ROUTE_KEYS });
  r.get('/', (req, res) => res.json(view(orgIdOf(req))));
  r.put('/', (req, res) => {
    const orgId = orgIdOf(req);
    saveRouteRules(db, currentUser(res), orgId, req.body?.routes ?? {});
    res.json(view(orgId));
  });
  return r;
}

/** Vendor side: the global country-risk table, the currency rules and the sanctioned-bank list. Configuration only. */
export function masterCountryRiskRoutes(deps: Deps): Router {
  const { db } = deps;
  const r = Router();
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1 } });
  r.get('/', (_req, res) => res.json(countryRiskStatus(db)));
  r.get('/log', (_req, res) => res.json(allRows(db, 'SELECT * FROM m03_country_risk_log ORDER BY at DESC, rowid DESC LIMIT 30')));
  r.get('/ratings', (_req, res) => res.json(allRows(db, 'SELECT country_code, rating FROM m03_country_risk ORDER BY country_code').map((x) => ({ code: x.country_code, name: countryName(x.country_code), rating: x.rating }))));
  r.post('/upload', upload.single('file'), (req, res) => {
    if (!req.file) throw bad('Choose a CSV file with two columns: country and rating (Low, Medium or High)');
    const source = typeof req.body?.source === 'string' && req.body.source.trim() ? req.body.source.trim().slice(0, 120) : 'Uploaded country-risk file';
    const out = importCountryRisk(db, req.file.buffer.toString('utf8'), source, 'UPLOAD', currentUser(res));
    res.json({ ...out, status: countryRiskStatus(db) });
  });
  r.post('/refresh', async (_req, res) => { const out = await refreshCountryRiskFeed(db); res.json({ ...out, status: countryRiskStatus(db) }); });

  r.get('/policy', (_req, res) => res.json({
    currencyRules: allRows(db, 'SELECT * FROM m03_currency_rules ORDER BY country_code, currency').map((c) => ({ country: c.country_code, countryName: countryName(c.country_code), currency: c.currency, rating: c.rating, note: c.note })),
    banks: allRows(db, 'SELECT * FROM m03_sanctioned_banks ORDER BY country_code, name').map((b) => ({ id: b.id, name: b.name, country: b.country_code, note: b.note, active: !!b.active })),
  }));
  r.put('/policy', (req, res) => {
    const actor = currentUser(res);
    const rulesIn: any[] = Array.isArray(req.body?.currencyRules) ? req.body.currencyRules : [];
    const banksIn: any[] = Array.isArray(req.body?.banks) ? req.body.banks : [];
    if (rulesIn.length > 100 || banksIn.length > 500) throw bad('Too many entries');
    inTx(db, () => {
      runSql(db, 'DELETE FROM m03_currency_rules');
      for (const c of rulesIn) {
        const country = String(c?.country ?? '').toUpperCase(); const currency = String(c?.currency ?? '').toUpperCase();
        if (!/^[A-Z]{2}$/.test(country) || !/^[A-Z]{3}$/.test(currency) || !['HIGH', 'RESTRICTED'].includes(c?.rating)) throw bad('Each currency rule needs a country code, a currency code and the rating High or Restricted');
        runSql(db, 'INSERT OR REPLACE INTO m03_currency_rules (country_code, currency, rating, note) VALUES (?, ?, ?, ?)', country, currency, c.rating, String(c.note ?? '').slice(0, 300));
      }
      runSql(db, 'DELETE FROM m03_sanctioned_banks');
      for (const b of banksIn) {
        const name = String(b?.name ?? '').trim(); const country = String(b?.country ?? '').toUpperCase();
        if (name.length < 2 || name.length > 120 || !/^[A-Z]{2}$/.test(country)) throw bad('Each bank needs a name and a country code');
        runSql(db, 'INSERT INTO m03_sanctioned_banks (id, name, country_code, note, active) VALUES (?, ?, ?, ?, ?)', typeof b.id === 'string' && b.id ? b.id.slice(0, 60) : newId(), name, country, String(b.note ?? '').slice(0, 300), b.active === false ? 0 : 1);
      }
      audit(db, { orgId: null, actor, category: 'CONFIG', action: 'RISK_POLICY_CHANGED', objectType: 'RISK_POLICY', objectId: 'GLOBAL', details: { currencyRules: rulesIn.length, banks: banksIn.length, at: nowIso() } });
    });
    res.json({ ok: true });
  });
  return r;
}

/** Vendor side: the sanctioned and high-risk country lists of one firm. Configuration only. */
export function masterRiskRoutes(deps: Deps): Router {
  const { db } = deps;
  const r = Router({ mergeParams: true });
  const orgIdOf = (req: Request) => {
    const id = String((req.params as any).orgId);
    if (!one(db, 'SELECT 1 AS x FROM organizations WHERE id = ?', id)) throw notFound();
    return id;
  };
  const view = (orgId: string) => ({ ...rulesFor(db, orgId), fatfSnapshotDate: FATF_SNAPSHOT.asOf });
  r.get('/', (req, res) => res.json(view(orgIdOf(req))));
  r.put('/', (req, res) => {
    const orgId = orgIdOf(req);
    saveRules(db, currentUser(res), orgId, { sanctioned: req.body?.sanctioned, highRisk: req.body?.highRisk });
    res.json(view(orgId));
  });
  r.post('/reset', (req, res) => {
    const orgId = orgIdOf(req);
    resetRules(db, currentUser(res), orgId);
    res.json(view(orgId));
  });
  return r;
}
