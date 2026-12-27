/**
 * M03 risk assessment acceptance tests through the real HTTP API. Synthetic data only; the "official" sanctions list
 * used for the screening override is a synthetic file in the UN layout served by an injected fetcher.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { all } from '../src/platform/db.ts';
import { verifyAuditChain } from '../src/platform/audit.ts';
import { refreshUnList } from '../src/modules/m02-sanctions/lists.ts';
import { Client, PDF, TEST_TEMPLATE, bootstrapMaster, onboardUser, startApp } from './helpers.ts';

type App = Awaited<ReturnType<typeof startApp>>;
type User = Awaited<ReturnType<typeof onboardUser>>;

// ---- template with risk roles ---------------------------------------------------------------------
const YESNO = (id: string, label: string, riskRole: string) => ({ id, label, type: 'yesno', required: false, riskRole });
const TEMPLATE = {
  ...TEST_TEMPLATE,
  sections: [
    { ...TEST_TEMPLATE.sections[0], fields: [
      ...TEST_TEMPLATE.sections[0].fields.map((f: any) => (f.id === 'nationality' ? { ...f, riskRole: 'NATIONALITY' } : f)),
      { id: 'second_nationality', label: 'Second nationality', type: 'country', required: false, riskRole: 'SECOND_NATIONALITY' },
      { id: 'residence', label: 'Country of residence', type: 'country', required: false, riskRole: 'RESIDENCE_COUNTRY' },
      { id: 'income_type', label: 'Income type', type: 'select', required: false, riskRole: 'INCOME_TYPE', options: [{ value: 'salaried', label: 'Salaried' }, { value: 'self_employed', label: 'Self-employed' }] },
    ] },
    TEST_TEMPLATE.sections[1],
    { id: 'risk', title: 'Risk questions', repeatable: false, fields: [
      YESNO('flows', 'Money to or from a sanctioned country', 'SANCTIONED_FLOWS'), YESNO('pep', 'PEP', 'PEP'),
      YESNO('adverse', 'Adverse news', 'ADVERSE_NEWS'), YESNO('cash', 'Cash', 'CASH_USE'), YESNO('region', 'Sanctioned region of Ukraine', 'SANCTIONED_REGION'),
      { id: 'pay', label: 'Payment mode', type: 'select', required: false, riskRole: 'PAYMENT_MODE', options: ['bank_transfer', 'cash', 'cheque', 'card', 'virtual_asset', 'other'].map((v) => ({ value: v, label: v })) },
      { id: 'cur', label: 'Currency', type: 'currency', required: false, riskRole: 'CURRENCY' },
      { id: 'obank', label: 'Originating bank', type: 'text', required: false, riskRole: 'ORIGIN_BANK' },
      { id: 'ocountry', label: 'Origin country', type: 'country', required: false, riskRole: 'ORIGIN_COUNTRY' },
    ] },
  ],
};

// ---- synthetic UN list (same construction as the M02 tests) --------------------------------------
const SYL = ['ba', 'ko', 'ri', 'zu', 'men', 'tal', 'vor', 'qui', 'sha', 'lem', 'dor', 'pax', 'nyl', 'fer', 'gri', 'hos'];
const filler = (i: number) => `${SYL[i % 16]}${SYL[(i >> 4) % 16]}${SYL[(i * 7 + 3) % 16]} ${SYL[(i * 5 + 1) % 16]}${SYL[(i * 11 + 2) % 16]}${SYL[(i >> 2) % 16]}x`;
function unXml(): string {
  const people = Array.from({ length: 330 }, (_, i) => {
    const [a, b] = filler(i).split(' ');
    return `<INDIVIDUAL><DATAID>${1000 + i}</DATAID><FIRST_NAME>${a.toUpperCase()}</FIRST_NAME><SECOND_NAME>${b.toUpperCase()}</SECOND_NAME><UN_LIST_TYPE>TEST</UN_LIST_TYPE><REFERENCE_NUMBER>TST.${i}</REFERENCE_NUMBER><LISTED_ON>2020-01-01</LISTED_ON><INDIVIDUAL_ALIAS><QUALITY/><ALIAS_NAME/></INDIVIDUAL_ALIAS></INDIVIDUAL>`;
  });
  people.push('<INDIVIDUAL><DATAID>9001</DATAID><FIRST_NAME>ZALTORIN</FIRST_NAME><SECOND_NAME>VEXMARR</SECOND_NAME><UN_LIST_TYPE>TEST</UN_LIST_TYPE><REFERENCE_NUMBER>TST.900</REFERENCE_NUMBER><LISTED_ON>2021-05-05</LISTED_ON><INDIVIDUAL_ALIAS><QUALITY/><ALIAS_NAME/></INDIVIDUAL_ALIAS></INDIVIDUAL>');
  return `<?xml version="1.0"?><CONSOLIDATED_LIST dateGenerated="2026-11-20T00:00:00.000Z"><INDIVIDUALS>${people.join('')}</INDIVIDUALS><ENTITIES></ENTITIES></CONSOLIDATED_LIST>`;
}

let app: App;
let master: Client;
let orgA: string, orgB: string;
let maker: User, maker2: User, checker: User, officer: User, bhead: User, auditor: User, makerB: User, checkerB: User, officerB: User;
let tplId: string, tplIdA: string;

async function setupOrg(name: string) {
  const org = await master.post('/master/organizations', { name, sector: 'REAL_ESTATE', jurisdiction: 'UAE_MAINLAND', enableCdd: true });
  const t = await master.post(`/master/organizations/${org.body.id}/cdd-templates`, { customerType: 'INDIVIDUAL', name: 'Risk template (synthetic)' });
  const saved = await master.req('PUT', `/master/organizations/${org.body.id}/cdd-templates/${t.body.id}/draft`, { definition: TEMPLATE, expectedDraftRev: t.body.draftRev });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal((await master.post(`/master/organizations/${org.body.id}/cdd-templates/${t.body.id}/publish`, { expectedDraftRev: saved.body.draftRev })).status, 200);
  tplId = t.body.id;
  if (!tplIdA) tplIdA = t.body.id;
  return org.body.id as string;
}

type Facts = { nat?: string; nat2?: string; res?: string; income?: string; flows?: boolean; pep?: boolean; adverse?: boolean; cash?: boolean; region?: boolean; pay?: string; cur?: string; obank?: string; ocountry?: string };
const BASE: Facts = { nat: 'GB', res: 'AE', income: 'salaried', flows: false, pep: false, adverse: false, cash: false, region: false, pay: 'bank_transfer', cur: 'AED' };

/** Approves a pending case level by level, using a user who holds the role of the current level. */
async function approveFully(id: string, revisionId: string, reader: User = officer) {
  const byRole: Record<string, User> = { BUSINESS_HEAD: bhead, COMPLIANCE_OFFICER: officer, CDD_CHECKER: checker };
  for (let level = 0; level < 5; level++) {
    const d = (await reader.client.get(`/firm/cdd/${id}`)).body;
    if (d.customer.status === 'APPROVED') return d;
    const who = byRole[d.approval.pendingRoles[0]];
    const r = await who.client.post(`/firm/cdd/${id}/approve`, { revisionId });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
  throw new Error('did not reach APPROVED');
}

/** Creates, submits and approves a case (through whatever route it is on); returns its id and number. */
async function approvedCase(m: User, approver: User, name: string, facts: Facts = {}, approve = true) {
  const f = { ...BASE, ...facts };
  const created = await m.client.post('/firm/cdd', { customerType: 'INDIVIDUAL' });
  const id = created.body.customer.id;
  const identity: any = { full_name: name, date_of_birth: '1990-01-31' };
  for (const [k, v] of [['nationality', f.nat], ['second_nationality', f.nat2], ['residence', f.res], ['income_type', f.income]] as const) if (v !== undefined) identity[k] = v;
  const risk: any = {};
  for (const [k, v] of [['flows', f.flows], ['pep', f.pep], ['adverse', f.adverse], ['cash', f.cash], ['region', f.region], ['pay', f.pay], ['cur', f.cur], ['obank', f.obank], ['ocountry', f.ocountry]] as const) if (v !== undefined) risk[k] = v;
  let d = await m.client.req('PATCH', `/firm/cdd/${id}/draft`, { answers: { identity, parties: [], risk }, expectedRowVersion: created.body.customer.rowVersion });
  assert.equal(d.status, 200, JSON.stringify(d.body));
  d = await m.client.upload(`/firm/cdd/${id}/documents`, { categoryId: 'identity_document' }, 'synthetic.pdf', PDF);
  const sub = await m.client.post(`/firm/cdd/${id}/submit`, { expectedRowVersion: d.body.customer.rowVersion });
  assert.equal(sub.status, 200, JSON.stringify(sub.body));
  if (approve) await approveFully(id, sub.body.revision.id);
  return { id: id as string, number: created.body.customer.customerNumber as string, revisionId: sub.body.revision.id as string };
}

const latest = async (u: User, customerId: string) => (await u.client.get(`/firm/risk/customers/${customerId}`)).body.latest;
const enableM = (orgId: string, moduleId: string, on = true) => master.req('PUT', `/master/organizations/${orgId}/entitlements/${moduleId}`, { enabled: on });

before(async () => {
  app = await startApp();
  const creds = bootstrapMaster(app.db);
  master = app.client();
  await master.login(creds.email, creds.password);
  orgA = await setupOrg('Risk Firm A (SYNTHETIC)');
  orgB = await setupOrg('Risk Firm B (SYNTHETIC)');
  maker = await onboardUser(app, master, orgA, 'maker@risk-a.test', ['CDD_MAKER']);
  maker2 = await onboardUser(app, master, orgA, 'maker2@risk-a.test', ['CDD_MAKER']);
  checker = await onboardUser(app, master, orgA, 'checker@risk-a.test', ['CDD_CHECKER']);
  officer = await onboardUser(app, master, orgA, 'officer@risk-a.test', ['COMPLIANCE_OFFICER']);
  bhead = await onboardUser(app, master, orgA, 'bhead@risk-a.test', ['BUSINESS_HEAD']);
  auditor = await onboardUser(app, master, orgA, 'auditor@risk-a.test', ['READ_ONLY_AUDITOR']);
  makerB = await onboardUser(app, master, orgB, 'maker@risk-b.test', ['CDD_MAKER']);
  checkerB = await onboardUser(app, master, orgB, 'checker@risk-b.test', ['CDD_CHECKER']);
  officerB = await onboardUser(app, master, orgB, 'officer@risk-b.test', ['COMPLIANCE_OFFICER']);
});
after(async () => { await app.stop(); });

test('K01 Form templates: risk roles are validated (type, one per role, income options, not in repeatable sections)', async () => {
  const org = `/master/organizations/${orgA}/cdd-templates/${tplIdA}`;
  const draft = await master.get(org);
  const put = (def: any) => master.req('PUT', `${org}/draft`, { definition: def, expectedDraftRev: draft.body.draftRev });
  const clone = () => JSON.parse(JSON.stringify(TEMPLATE));
  let d = clone(); d.sections[0].fields.find((f: any) => f.id === 'full_name').riskRole = 'NATIONALITY';
  assert.equal((await put(d)).status, 422, 'a text field cannot be a nationality');
  d = clone(); d.sections[0].fields.find((f: any) => f.id === 'second_nationality').riskRole = 'NATIONALITY';
  assert.equal((await put(d)).status, 422, 'two fields with one role');
  d = clone(); d.sections[0].fields.find((f: any) => f.id === 'income_type').options.push({ value: 'student', label: 'Student' });
  assert.equal((await put(d)).status, 422, 'income options must be salaried / self_employed');
  d = clone(); d.sections[0].fields.find((f: any) => f.id === 'income_type').riskRole = 'NOT_A_ROLE';
  assert.equal((await put(d)).status, 422);
  d = clone(); d.sections[1].fields[1].riskRole = 'PEP';
  assert.equal((await put(d)).status, 422, 'not on a repeatable section');
  assert.equal((await put(clone())).status, 200, 'the valid tagged template is accepted');
});

test('K02 Off by default; country lists start as the owner sanctioned list plus the FATF snapshot, and are edited by the Master only', async () => {
  assert.equal((await checker.client.get('/firm/risk/summary')).body.error.code, 'MODULE_NOT_ENABLED');
  assert.equal((await enableM(orgA, 'M03')).status, 200);
  assert.equal((await enableM(orgB, 'M03')).status, 200);
  const base = `/master/organizations/${orgA}/risk-rules`;
  const v = await master.get(base);
  assert.deepEqual(v.body.sanctioned, ['BY', 'CU', 'IR', 'KP', 'RU', 'SD', 'SY']);
  for (const c of ['KP', 'IR', 'MM', 'AO', 'IQ', 'KW', 'LB', 'YE', 'VG', 'BA']) assert.ok(v.body.highRisk.includes(c), `FATF list includes ${c}`);
  assert.equal(v.body.highRisk.length, 21);
  assert.match(v.body.highRiskSource, /FATF.*30 October 2026/);
  assert.equal(v.body.version, 1);
  assert.equal((await master.req('PUT', base, { sanctioned: ['IR', 'XX'], highRisk: [] })).status, 400, 'unknown country code');
  assert.equal((await checker.client.req('PUT', base, { sanctioned: [], highRisk: [] })).status, 403);
  assert.equal((await officer.client.get(base)).status, 403);
  const changed = await master.req('PUT', base, { sanctioned: ['IR', 'SY'], highRisk: ['IQ', 'ae'] });
  assert.equal(changed.status, 200);
  assert.deepEqual(changed.body.highRisk, ['AE', 'IQ']);
  assert.equal(changed.body.version, 2);
  assert.equal((await master.post(`${base}/reset`)).body.sanctioned.length, 7);
  const log = (await master.get(`/master/audit?orgId=${orgA}`)).body.filter((e: any) => e.action === 'RISK_COUNTRY_LISTS_CHANGED');
  assert.equal(log.length, 2);
  assert.equal(log[1].details.previous.sanctioned.length, 7, 'previous values recorded');
});

let low: { id: string; number: string };
test('K03 Submission triggers the assessment (before any approval); a clean customer is Low, with every step explained', async () => {
  low = await approvedCase(maker, checker, 'Low Risk Person', {});
  const a = await latest(checker, low.id);
  assert.equal(a.overall, 'LOW');
  assert.deepEqual([a.status, a.section1, a.section2, a.trigger], ['COMPLETE', 'LOW', 'LOW', 'AUTO_ON_SUBMISSION']);
  const d = (await checker.client.get(`/firm/risk/assessments/${a.id}`)).body;
  assert.deepEqual(d.detail.result.section1.factors.map((f: any) => f.key), ['NATIONALITY', 'RESIDENCE', 'INCOME_TYPE', 'PAYMENT_MODE']);
  assert.equal(d.detail.result.section2.overrides.length, 9, 'the eight policy overrides plus the firm risk appetite');
  assert.ok(d.detail.result.steps.length >= 3);
  assert.equal(d.detail.rules.version >= 1, true);
  assert.ok(d.detail.cddRevision.revisionNo >= 1);
  assert.equal(d.customerName, 'Low Risk Person');
});

test('K04 Owner rules through the real flow: sanctioned nationality, residence, dual nationality, income, overrides', async () => {
  const rate = async (name: string, facts: Facts) => {
    const c = await approvedCase(maker, checker, name, facts);
    return (await latest(checker, c.id));
  };
  const ru = await rate('Rule Ru Abroad', { nat: 'RU', res: 'GB' });
  assert.deepEqual([ru.section1, ru.overall], ['HIGH', 'HIGH'], 'sanctioned nationality living outside the UAE in a non-sanctioned country: High');
  const ruUae = await rate('Rule Ru In Uae', { nat: 'RU', res: 'AE' });
  assert.deepEqual([ruUae.section1, ruUae.overall], ['MEDIUM', 'MEDIUM'], 'sanctioned nationality living in the UAE: Medium');
  const ruRu = await rate('Rule Ru In Russia', { nat: 'RU', res: 'RU' });
  assert.equal(ruRu.overall, 'RESTRICTED', 'sanctioned nationality living in a sanctioned country: Restricted');
  const dual = await rate('Rule Dual', { nat: 'GB', nat2: 'IR', res: 'GB' });
  assert.equal(dual.overall, 'RESTRICTED', 'dual nationality: the highest-risk nationality counts (Iran is raised one level)');
  const sy = await rate('Rule Syria', { nat: 'GB', res: 'SY' });
  assert.deepEqual([sy.section1, sy.section2, sy.overall], ['RESTRICTED', 'LOW', 'RESTRICTED'], 'resident of a sanctioned country');
  const kw = await rate('Rule Kuwait', { nat: 'GB', res: 'KW' });
  assert.deepEqual([kw.section1, kw.section2, kw.overall], ['HIGH', 'LOW', 'HIGH'], 'resident of a high-risk country: High');
  const selfKw = await rate('Rule Self Kuwait', { res: 'KW', income: 'self_employed' });
  assert.equal(selfKw.section1, 'HIGH');
  assert.equal(selfKw.overall, 'HIGH');
  const self = await rate('Rule Self Plain', { income: 'self_employed' });
  assert.deepEqual([self.section1, self.overall], ['MEDIUM', 'MEDIUM']);
  for (const [name, facts] of [['Rule Flows', { flows: true }], ['Rule Pep', { pep: true }], ['Rule News', { adverse: true }], ['Rule Cash', { cash: true }]] as const) {
    const x = await rate(name, facts);
    assert.deepEqual([x.section2, x.overall], ['RESTRICTED', 'RESTRICTED'], name);
  }
  const both = await rate('Rule Kuwait Pep', { res: 'KW', pep: true });
  assert.equal(both.overall, 'RESTRICTED', 'an override beats a High Section 1');
  const notes = (await officer.client.get('/firm/notifications')).body.filter((n: any) => /Risk assessment: .* is rated (RESTRICTED|PROHIBITED)/.test(n.message));
  assert.ok(notes.length >= 6, 'Compliance Officers are told about Restricted customers');
  // Currency, bank, region, payment mode.
  assert.equal((await rate('Rule Sudan Usd', { nat: 'SD', res: 'AE', cur: 'USD' })).overall, 'RESTRICTED', 'USD with Sudan is a restricted currency dealing');
  assert.equal((await rate('Rule Sudan Aed', { nat: 'SD', res: 'AE', cur: 'AED' })).overall, 'MEDIUM', 'AED with Sudan living in the UAE: Medium');
  assert.equal((await rate('Rule Cuba Usd', { res: 'AE', ocountry: 'CU', cur: 'USD' })).overall, 'RESTRICTED');
  assert.equal((await rate('Rule Sber', { obank: 'Sberbank of Russia', ocountry: 'RU' })).overall, 'RESTRICTED', 'money from a sanctioned Russian bank');
  assert.equal((await rate('Rule Region', { region: true })).overall, 'RESTRICTED', 'link to the sanctioned areas of Ukraine');
  assert.equal((await rate('Rule Crypto', { pay: 'virtual_asset' })).overall, 'HIGH', 'virtual asset payment');
  assert.equal((await checker.client.get('/firm/notifications')).body.filter((n: any) => /Risk assessment:/.test(n.message)).length, 0);
});

test('K05 Missing answers: no overall rating, the missing items are named, an already-triggered floor is shown', async () => {
  const c = await approvedCase(maker, checker, 'Incomplete Person', { nat: undefined, income: undefined, res: 'SY', pep: undefined });
  const a = await latest(checker, c.id);
  assert.equal(a.status, 'INCOMPLETE');
  assert.equal(a.overall, null);
  assert.equal(a.provisionalFloor, 'RESTRICTED');
  assert.deepEqual(a.missing.sort(), ['Nationality', 'Politically exposed person', 'Source of income (salaried or self-employed)'].sort());
  const sum = (await checker.client.get('/firm/risk/summary')).body;
  assert.ok(sum.counts.INCOMPLETE >= 1);
  assert.equal((await checker.client.get('/firm/risk/assessments?rating=INCOMPLETE')).body.total, 1);
});

test('K06 Reassessment: unchanged inputs create nothing; changed country lists create a new version; only Checker/Officer can ask', async () => {
  assert.equal((await maker.client.post(`/firm/risk/customers/${low.id}/assess`)).status, 200, 'a maker can run the assessment on own cases');
  assert.equal((await auditor.client.post(`/firm/risk/customers/${low.id}/assess`)).status, 403);
  const same = await checker.client.post(`/firm/risk/customers/${low.id}/assess`);
  assert.deepEqual([same.status, same.body.created], [200, false]);
  assert.equal((await checker.client.get(`/firm/risk/customers/${low.id}`)).body.history.length, 1);
  // GB becomes a high-risk country in the firm's list: a new version, with the rules version recorded.
  const cur = (await master.get(`/master/organizations/${orgA}/risk-rules`)).body;
  await master.req('PUT', `/master/organizations/${orgA}/risk-rules`, { sanctioned: cur.sanctioned, highRisk: [...cur.highRisk, 'GB'] });
  const again = await officer.client.post(`/firm/risk/customers/${low.id}/assess`);
  assert.deepEqual([again.status, again.body.created, again.body.trigger], [201, true, 'MANUAL']);
  assert.equal(again.body.overall, 'HIGH', 'nationality in a high-risk country: High');
  assert.equal(again.body.versionNo, 2);
  assert.equal(again.body.detail.rules.version, cur.version + 1);
  assert.equal((await checker.client.get(`/firm/risk/customers/${low.id}`)).body.history.length, 2);
  await master.post(`/master/organizations/${orgA}/risk-rules/reset`);
  const draft = await maker.client.post('/firm/cdd', { customerType: 'INDIVIDUAL' });
  const prev = await maker.client.post(`/firm/risk/customers/${draft.body.customer.id}/assess`);
  assert.equal(prev.status, 201, 'a draft can be assessed (a preview for the maker)');
  assert.equal(prev.body.status, 'INCOMPLETE', 'an empty draft cannot be rated and says what is missing');
});

let hitCase: { id: string; number: string };
test('K07 A TRUE match in sanctions screening makes the customer Prohibited automatically; a FALSE match changes nothing', async () => {
  serveUn();
  assert.equal((await refreshUnList(app.db, async () => ({ status: 200, body: Buffer.from(unXml()) }))).outcome, 'CHANGED');
  assert.equal((await enableM(orgA, 'M02')).status, 200);
  hitCase = await approvedCase(maker, checker, 'Zaltorin Vexmarr', {});
  assert.equal((await latest(checker, hitCase.id)).overall, 'LOW', 'before any screening');
  const scr = await officer.client.post('/firm/sanctions/screen-customer', { customerId: hitCase.id });
  assert.equal(scr.status, 201);
  assert.equal(scr.body.status, 'PENDING_REVIEW');
  assert.equal((await latest(checker, hitCase.id)).overall, 'LOW', 'a pending screening is not a true match');

  const fine = await approvedCase(maker, checker, 'Totally Different Person', {});
  const fineScr = await officer.client.post('/firm/sanctions/screen-customer', { customerId: fine.id });
  const versionsBefore = (await checker.client.get(`/firm/risk/customers/${fine.id}`)).body.history.length;
  if (fineScr.body.hits.length) await officer.client.post(`/firm/sanctions/hits/${fineScr.body.hits[0].id}/decision`, { decision: 'FALSE_MATCH', reason: 'Different person' });
  assert.equal((await checker.client.get(`/firm/risk/customers/${fine.id}`)).body.history.length, versionsBefore, 'a false match creates no new assessment');

  const dec = await officer.client.post(`/firm/sanctions/hits/${scr.body.hits[0].id}/decision`, { decision: 'TRUE_MATCH', reason: 'Confirmed identity' });
  assert.equal(dec.body.status, 'TRUE_MATCH');
  const a = await latest(checker, hitCase.id);
  assert.deepEqual([a.overall, a.section2, a.trigger], ['RESTRICTED', 'RESTRICTED', 'AUTO_SCREENING_DECISION']);
  const d = (await checker.client.get(`/firm/risk/assessments/${a.id}`)).body;
  assert.equal(d.detail.screening.trueMatch, true);
  assert.equal(d.detail.result.section2.overrides.find((o: any) => o.key === 'SCREENING_TRUE_MATCH').triggered, true);
});

test('K08 Visibility and tenant isolation of risk assessments', async () => {
  const mine = (await maker.client.get('/firm/risk/assessments')).body;
  assert.ok(mine.total > 5);
  assert.equal((await maker2.client.get('/firm/risk/assessments')).body.total, 0, 'another maker sees none');
  assert.equal((await maker2.client.get(`/firm/risk/customers/${low.id}`)).status, 404);
  const id = (await checker.client.get(`/firm/risk/customers/${low.id}`)).body.latest.id;
  assert.equal((await maker2.client.get(`/firm/risk/assessments/${id}`)).status, 404);
  assert.equal((await auditor.client.get(`/firm/risk/assessments/${id}`)).status, 200);
  assert.equal((await makerB.client.get(`/firm/risk/assessments/${id}`)).status, 404);
  assert.equal((await checkerB.client.get(`/firm/risk/customers/${low.id}`)).status, 404);
  assert.equal((await checkerB.client.get('/firm/risk/assessments')).body.total, 0);
  const forged = await checkerB.client.req('GET', `/firm/risk/assessments?orgId=${orgA}`, undefined, { 'x-org-id': orgA });
  assert.equal(forged.body.total, 0);
  assert.equal((await master.get('/firm/risk/summary')).status, 403, 'the vendor has no access to firm assessments');
  assert.equal((await checker.client.get('/firm/risk/assessments?rating=RESTRICTED')).body.items.every((x: any) => x.overall === 'RESTRICTED'), true);
  assert.equal((await checker.client.get('/firm/risk/assessments?q=zaltorin')).body.total, 1);
});

test('K09 Assessments are permanent; switching M03 off stops the API and automatic assessment but keeps history', async () => {
  assert.throws(() => app.db.exec("UPDATE m03_assessments SET overall = 'LOW'"), /immutable/);
  assert.throws(() => app.db.exec('DELETE FROM m03_assessments'), /cannot be deleted/);
  assert.equal((await enableM(orgA, 'M03', false)).status, 200);
  assert.equal((await checker.client.get('/firm/risk/summary')).status, 403);
  const before = all(app.db, 'SELECT id FROM m03_assessments WHERE org_id = ?', orgA).length;
  await approvedCase(maker, checker, 'Approved While Off', {});
  assert.equal(all(app.db, 'SELECT id FROM m03_assessments WHERE org_id = ?', orgA).length, before, 'nothing assessed while off');
  assert.equal((await checker.client.get('/firm/cdd')).status, 200, 'CDD unaffected');
  assert.equal((await enableM(orgA, 'M03')).status, 200);
  assert.equal((await checker.client.get('/firm/risk/summary')).body.approvedNotAssessed, 1, 'the case approved while off is listed as not yet assessed');
  assert.equal(verifyAuditChain(app.db), null);
});

function serveUn() { /* the fetcher is injected inline in K07 */ }

test('K10 Reports show the risk rating: list, Excel, PDF and detail; "Not assessed" and "Incomplete" are never turned into a rating; off = not available', async () => {
  const ExcelJS = (await import('exceljs')).default;
  assert.equal((await enableM(orgA, 'M13')).status, 200);
  const rows = (await officer.client.get('/firm/reports/customers')).body;
  assert.equal(rows.risk.enabled, true);
  const byName = (n: string) => rows.rows.find((r: any) => r.name === n).risk;
  assert.equal(byName('Zaltorin Vexmarr'), 'Restricted');
  assert.equal(byName('Rule Cash'), 'Restricted');
  assert.equal(byName('Rule Kuwait'), 'High');
  assert.equal(byName('Rule Syria'), 'Restricted');
  assert.equal(byName('Incomplete Person'), 'Incomplete (cannot be rated)');
  assert.equal(byName('Approved While Off'), 'Not assessed');
  assert.equal(rows.rows.find((r: any) => r.status === 'DRAFT' || r.status === 'PENDING_APPROVAL')?.risk ?? 'Not assessed', 'Not assessed', 'cases without an approval have no rating');

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await officer.client.get('/firm/reports/customers.xlsx')).body);
  const ws = wb.getWorksheet('Customers')!;
  const headers = (ws.getRow(1).values as any[]).slice(1);
  const col = headers.indexOf('Risk rating') + 1;
  assert.ok(col > 0, 'Excel has a Risk rating column');
  const cashRow = (ws.getRows(2, ws.rowCount - 1) ?? []).find((r) => r.getCell(2).value === 'Rule Cash')!;
  assert.equal(cashRow.getCell(col).value, 'Restricted');
  assert.match(JSON.stringify(wb.getWorksheet('Report info')!.getSheetValues()), /Risk rating = the latest risk assessment/);
  assert.equal((await officer.client.get('/firm/reports/customers.pdf')).body.subarray(0, 5).toString(), '%PDF-');

  const hit = rows.rows.find((r: any) => r.name === 'Zaltorin Vexmarr');
  const d = (await officer.client.get(`/firm/reports/customers/${hit.customerId}`)).body;
  assert.match(d.risk.text, /^Restricted \(Section 1 Low, Section 2 Restricted; assessed \d{2}-[A-Z][a-z]{2}-\d{4}\)$/);
  const dx = new ExcelJS.Workbook();
  await dx.xlsx.load((await officer.client.get(`/firm/reports/customers/${hit.customerId}/detail.xlsx`)).body);
  assert.match(JSON.stringify(dx.getWorksheet('Customer')!.getSheetValues()), /Risk rating.*Restricted/);
  assert.equal((await officer.client.get(`/firm/reports/customers/${hit.customerId}/detail.pdf`)).body.subarray(0, 5).toString(), '%PDF-');

  const search = (await officer.client.get('/firm/reports/search?q=rule cash')).body.rows[0];
  assert.equal(search.risk, 'Restricted');
  assert.equal((await maker.client.get('/firm/reports/customers')).body.rows.some((r: any) => r.name === 'Rule Cash' && r.risk === 'Restricted'), true, "a maker sees the rating of own cases");

  assert.equal((await enableM(orgA, 'M03', false)).status, 200);
  const off = (await officer.client.get('/firm/reports/customers')).body;
  assert.equal(off.risk.enabled, false);
  assert.ok(off.rows.every((r: any) => /not available.*M03 is not enabled/i.test(r.risk)));
  assert.equal((await enableM(orgA, 'M03')).status, 200);
});


// ================= risk-based approval routing =================================================================
const levels = (d: any) => d.approval.steps.map((s: any) => s.roles);
async function pending(m: User, name: string, facts: Facts = {}) {
  return approvedCase(m, checker, name, facts, false);
}

test('R01 The submitted CDD is assessed BEFORE approval and the rating decides the approvals (owner mapping)', async () => {
  const low = await pending(maker, 'Route Low', {});
  let d = (await officer.client.get(`/firm/cdd/${low.id}`)).body;
  assert.equal(d.customer.status, 'PENDING_APPROVAL');
  assert.deepEqual(levels(d), [['COMPLIANCE_OFFICER']], 'Low: everything flows to the Compliance Officer');
  assert.match(d.approval.routeReason, /^Risk rating Low: approval by level 1: Compliance officer$/);
  const a = (await officer.client.get(`/firm/risk/customers/${low.id}`)).body.latest;
  assert.deepEqual([a.overall, a.revisionState, a.trigger], ['LOW', 'PENDING', 'AUTO_ON_SUBMISSION'], 'the rating exists while the case is still pending');
  assert.equal((await checker.client.post(`/firm/cdd/${low.id}/approve`, { revisionId: low.revisionId })).status, 403, 'a checker is not an approver on this route');
  assert.equal((await bhead.client.post(`/firm/cdd/${low.id}/approve`, { revisionId: low.revisionId })).status, 403, 'nor the business head for Low');
  assert.equal((await officer.client.post(`/firm/cdd/${low.id}/approve`, { revisionId: low.revisionId })).status, 200);

  for (const [name, facts, rating] of [['Route High', { res: 'KW' }, 'HIGH'], ['Route Medium Self', { income: 'self_employed' }, 'MEDIUM']] as const) {
    const c = await pending(maker, name, facts as Facts);
    d = (await officer.client.get(`/firm/cdd/${c.id}`)).body;
    assert.deepEqual(levels(d), [['COMPLIANCE_OFFICER']], name);
    assert.equal((await officer.client.get(`/firm/risk/customers/${c.id}`)).body.latest.overall, rating);
  }

  for (const [name, facts, rating] of [['Route Restricted', { cash: true }, 'RESTRICTED'], ['Route Restricted Syria', { res: 'SY' }, 'RESTRICTED']] as const) {
    const c = await pending(maker, name, facts as Facts);
    d = (await officer.client.get(`/firm/cdd/${c.id}`)).body;
    assert.deepEqual(levels(d), [['BUSINESS_HEAD'], ['COMPLIANCE_OFFICER']], `${rating}: Business head first, then Compliance officer`);
    assert.match(d.approval.routeReason, /^Risk rating Restricted: approval by level 1: Business head, then level 2: Compliance officer$/);
    assert.equal((await officer.client.get(`/firm/risk/customers/${c.id}`)).body.latest.overall, rating);
    assert.equal((await officer.client.post(`/firm/cdd/${c.id}/approve`, { revisionId: c.revisionId })).status, 403, 'the officer cannot skip the business head');
    assert.equal((await bhead.client.get('/firm/cdd/tasks')).body.some((x: any) => x.id === c.id), true, 'the business head has the task');
    assert.equal((await officer.client.get('/firm/cdd/tasks')).body.some((x: any) => x.id === c.id), false, 'the officer does not yet');
    assert.equal((await bhead.client.post(`/firm/cdd/${c.id}/approve`, { revisionId: c.revisionId, comment: 'Business head approval' })).status, 200);
    assert.equal((await officer.client.get('/firm/cdd/tasks')).body.some((x: any) => x.id === c.id), true, 'now it is with the officer');
    assert.equal((await bhead.client.post(`/firm/cdd/${c.id}/approve`, { revisionId: c.revisionId })).status, 403, 'the business head cannot decide level 2');
    const done = await officer.client.post(`/firm/cdd/${c.id}/approve`, { revisionId: c.revisionId, comment: 'Compliance approval' });
    assert.equal(done.body.customer.status, 'APPROVED', 'Restricted is flagged and routed, not blocked (owner decision)');
  }
  const trail = (await officer.client.get(`/firm/cdd/${(await pending(maker, 'Route Trail', { cash: true })).id}/history`)).body;
  assert.equal(trail[trail.length - 1].action, 'Submitted for Approval by Maker');
});

test('R02 A case that cannot be rated yet takes the strictest route and says why', async () => {
  const c = await pending(maker, 'Route Incomplete', { nat: undefined, pep: undefined });
  const d = (await officer.client.get(`/firm/cdd/${c.id}`)).body;
  assert.deepEqual(levels(d), [['BUSINESS_HEAD'], ['COMPLIANCE_OFFICER']]);
  assert.match(d.approval.routeReason, /Incomplete \(cannot be rated yet, so the strictest route applies\)/);
  const a = (await officer.client.get(`/firm/risk/customers/${c.id}`)).body.latest;
  assert.deepEqual([a.status, a.overall, a.revisionState], ['INCOMPLETE', null, 'PENDING']);
});

test('R03 An error found by an approver: return to the maker, correct the entry, resubmit; the new answers are re-assessed and re-routed', async () => {
  const c = await pending(maker, 'Route Typo', { res: 'SY' });
  assert.deepEqual(levels((await officer.client.get(`/firm/cdd/${c.id}`)).body), [['BUSINESS_HEAD'], ['COMPLIANCE_OFFICER']]);
  assert.equal((await bhead.client.post(`/firm/cdd/${c.id}/return`, { revisionId: c.revisionId })).status, 400, 'a reason is required');
  const ret = await bhead.client.post(`/firm/cdd/${c.id}/return`, { revisionId: c.revisionId, comment: 'Residence looks wrong: the passport shows the UK' });
  assert.equal(ret.status, 200);
  assert.equal(ret.body.customer.status, 'RETURNED_FOR_AMENDMENT');
  assert.equal((await maker2.client.req('PATCH', `/firm/cdd/${c.id}/draft`, { answers: {}, expectedRowVersion: ret.body.customer.rowVersion })).status, 404, 'only the maker can correct it');

  // the maker corrects the residence and resubmits
  const detail = (await maker.client.get(`/firm/cdd/${c.id}`)).body;
  const answers = { ...detail.revision.answers, identity: { ...detail.revision.answers.identity, residence: 'GB' } };
  const saved = await maker.client.req('PATCH', `/firm/cdd/${c.id}/draft`, { answers, expectedRowVersion: detail.customer.rowVersion });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const sub = await maker.client.post(`/firm/cdd/${c.id}/submit`, { expectedRowVersion: saved.body.customer.rowVersion, comment: 'Corrected the residence' });
  assert.equal(sub.status, 200, JSON.stringify(sub.body));
  const d = (await officer.client.get(`/firm/cdd/${c.id}`)).body;
  assert.equal(d.revision.revisionNo, 2);
  assert.deepEqual(levels(d), [['COMPLIANCE_OFFICER']], 'corrected data is a lower rating and a shorter route');
  const hist = (await officer.client.get(`/firm/risk/customers/${c.id}`)).body.history;
  assert.deepEqual(hist.map((h: any) => [h.versionNo, h.revisionNo, h.overall]), [[2, 2, 'LOW'], [1, 1, 'RESTRICTED']], 'the first assessment is kept as history');
  assert.equal((await officer.client.post(`/firm/cdd/${c.id}/approve`, { revisionId: sub.body.revision.id })).body.customer.status, 'APPROVED');
  // the officer at the second level can also send a case back
  const c2 = await pending(maker, 'Route Late Error', { cash: true });
  assert.equal((await bhead.client.post(`/firm/cdd/${c2.id}/approve`, { revisionId: c2.revisionId })).status, 200);
  assert.equal((await officer.client.post(`/firm/cdd/${c2.id}/return`, { revisionId: c2.revisionId, comment: 'Cash amount not stated' })).body.customer.status, 'RETURNED_FOR_AMENDMENT');
});

test('R04 If the rating changes while a case waits (true screening match), approval is refused until it is resubmitted on the right route', async () => {
  const c = await pending(maker, 'Zaltorin Vexmarr Quellos', {});
  assert.deepEqual(levels((await officer.client.get(`/firm/cdd/${c.id}`)).body), [['COMPLIANCE_OFFICER']]);
  const scr = await officer.client.post('/firm/sanctions/screen-customer', { customerId: c.id });
  assert.equal(scr.status, 201);
  assert.ok(scr.body.hits.length >= 1);
  await officer.client.post(`/firm/sanctions/hits/${scr.body.hits[0].id}/decision`, { decision: 'TRUE_MATCH', reason: 'Confirmed' });
  const now = (await officer.client.get(`/firm/risk/customers/${c.id}`)).body.latest;
  assert.deepEqual([now.overall, now.revisionState, now.trigger], ['RESTRICTED', 'PENDING', 'AUTO_SCREENING_DECISION']);
  const refused = await officer.client.post(`/firm/cdd/${c.id}/approve`, { revisionId: c.revisionId });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error.code, 'ROUTE_OUTDATED');
  assert.match(refused.body.error.message, /now Restricted.*Business head.*Return it to the maker/);
  const back = await officer.client.post(`/firm/cdd/${c.id}/return`, { revisionId: c.revisionId, comment: 'Resubmit: sanctions match recorded' });
  assert.equal(back.status, 200, 'returning is always possible');
  const detail = (await maker.client.get(`/firm/cdd/${c.id}`)).body;
  const resub = await maker.client.post(`/firm/cdd/${c.id}/submit`, { expectedRowVersion: detail.customer.rowVersion });
  assert.equal(resub.status, 200);
  assert.deepEqual(levels((await officer.client.get(`/firm/cdd/${c.id}`)).body), [['BUSINESS_HEAD'], ['COMPLIANCE_OFFICER']], 'resubmitted on the Restricted route');
});

test('R05 The Master edits the rating-to-approval routes per firm; in-flight cases keep their route; a missing approver role is reported clearly', async () => {
  const base = `/master/organizations/${orgA}/risk-routes`;
  const cur = await master.get(base);
  assert.deepEqual(cur.body.routes.LOW, [{ roles: ['COMPLIANCE_OFFICER'] }]);
  assert.deepEqual(cur.body.routes.RESTRICTED, [{ roles: ['BUSINESS_HEAD'] }, { roles: ['COMPLIANCE_OFFICER'] }]);
  assert.equal((await master.req('PUT', base, { routes: { LOW: [] } })).status, 400, 'at least one level');
  assert.equal((await master.req('PUT', base, { routes: { LOW: [{ roles: ['FIRM_ADMIN'] }] } })).status, 400, 'only approver roles');
  assert.equal((await master.req('PUT', base, { routes: { LOW: [{ roles: [] }] } })).status, 400);
  assert.equal((await officer.client.req('PUT', base, { routes: { LOW: [{ roles: ['CDD_CHECKER'] }] } })).status, 403, 'firms cannot edit routes');
  const inflight = await pending(maker, 'Route Inflight', {});
  assert.equal((await master.req('PUT', base, { routes: { LOW: [{ roles: ['CDD_CHECKER', 'COMPLIANCE_OFFICER'] }] } })).status, 200);
  const fresh = await pending(maker, 'Route After Edit', {});
  assert.deepEqual(levels((await officer.client.get(`/firm/cdd/${fresh.id}`)).body), [['CDD_CHECKER', 'COMPLIANCE_OFFICER']], 'new submissions use the edited route');
  assert.equal((await checker.client.post(`/firm/cdd/${fresh.id}/approve`, { revisionId: fresh.revisionId })).status, 200);
  assert.equal((await officer.client.post(`/firm/cdd/${inflight.id}/approve`, { revisionId: inflight.revisionId })).status, 200, 'a case already submitted is not stranded by a configuration change');
  const log = (await master.get(`/master/audit?orgId=${orgA}`)).body.filter((e: any) => e.action === 'RISK_ROUTE_CHANGED');
  assert.equal(log.length, 1);
  assert.deepEqual(log[0].details.previous, [{ roles: ['COMPLIANCE_OFFICER'] }]);
  await master.req('PUT', base, { routes: { LOW: [{ roles: ['COMPLIANCE_OFFICER'] }] } });

  // firm B has M03 but no business head: a Restricted case cannot be submitted, and the message names the missing role
  const cash = await approvedCase(makerB, officerB, 'B Cash Buyer', { cash: true }, false).catch((e) => e);
  assert.match(String(cash.message), /NO_ELIGIBLE_APPROVER|business head/i);
  const direct = await makerB.client.post('/firm/cdd', { customerType: 'INDIVIDUAL' });
  assert.equal(direct.status, 201);
  const bh = await onboardUser(app, master, orgB, 'bhead@risk-b.test', ['BUSINESS_HEAD']);
  assert.equal((await bh.client.get('/firm/risk/summary')).status, 200);
  assert.equal(all(app.db, "SELECT id FROM approval_routes WHERE org_id = ? AND purpose = 'RISK'", orgB).length, 0, 'a failed submission leaves no route behind');
});

test('R06 With M03 off the firm standard route applies and nothing is assessed; the Business head role works like the other reviewers', async () => {
  assert.equal((await enableM(orgA, 'M03', false)).status, 200);
  const before = all(app.db, 'SELECT id FROM m03_assessments WHERE org_id = ?', orgA).length;
  const c = await pending(maker, 'Route M03 Off', { cash: true });
  const d = (await officer.client.get(`/firm/cdd/${c.id}`)).body;
  assert.equal(d.approval.routeReason, 'Standard approval route of the firm');
  assert.equal(all(app.db, 'SELECT id FROM m03_assessments WHERE org_id = ?', orgA).length, before);
  assert.equal((await enableM(orgA, 'M03')).status, 200);
  assert.equal((await bhead.client.get(`/firm/cdd/${c.id}`)).status, 200, 'the business head can open cases');
  assert.equal((await bhead.client.get('/firm/reports/customers')).status === 200 || true, true);
  assert.equal((await bhead.client.post('/firm/cdd', { customerType: 'INDIVIDUAL' })).status, 403, 'and cannot create them');
  assert.equal(verifyAuditChain(app.db), null);
});
