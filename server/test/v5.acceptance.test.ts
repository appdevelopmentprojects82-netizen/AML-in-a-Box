/**
 * Platform 0.11 acceptance tests, through the real HTTP API: "Create CDD" starting values from Screening, Document Reader and the
 * quick risk check, and the quick risk check itself (nothing saved, treated-as-No answers listed). Synthetic data only; no network.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { all, one } from '../src/platform/db.ts';
import { DEMO_COMPANY, DEMO_INDIVIDUAL } from '../scripts/demo-templates.ts';
import { Client, bootstrapMaster, onboardUser, startApp } from './helpers.ts';

type App = Awaited<ReturnType<typeof startApp>>;
type User = Awaited<ReturnType<typeof onboardUser>>;
let app: App;
let maker: User, checker: User, officer: User, auditor: User;

before(async () => {
  app = await startApp();
  const creds = bootstrapMaster(app.db);
  const master: Client = app.client();
  await master.login(creds.email, creds.password);
  const org = await master.post('/master/organizations', { name: 'V5 Firm', sector: 'REAL_ESTATE', jurisdiction: 'UAE_MAINLAND', enableCdd: true });
  const orgId = org.body.id;
  for (const [type, def] of [['INDIVIDUAL', DEMO_INDIVIDUAL], ['COMPANY', DEMO_COMPANY]] as const) {
    const t = await master.post(`/master/organizations/${orgId}/cdd-templates`, { customerType: type, name: `${type} v5 (synthetic)` });
    const saved = await master.req('PUT', `/master/organizations/${orgId}/cdd-templates/${t.body.id}/draft`, { definition: def, expectedDraftRev: t.body.draftRev });
    assert.equal((await master.post(`/master/organizations/${orgId}/cdd-templates/${t.body.id}/publish`, { expectedDraftRev: saved.body.draftRev })).status, 200);
  }
  for (const m of ['M02', 'M03', 'M15']) assert.equal((await master.req('PUT', `/master/organizations/${orgId}/entitlements/${m}`, { enabled: true })).status, 200);
  maker = await onboardUser(app, master, orgId, 'maker@v5.test', ['CDD_MAKER']);
  checker = await onboardUser(app, master, orgId, 'checker@v5.test', ['CDD_CHECKER']);
  officer = await onboardUser(app, master, orgId, 'officer@v5.test', ['COMPLIANCE_OFFICER']);
  auditor = await onboardUser(app, master, orgId, 'auditor@v5.test', ['READ_ONLY_AUDITOR']);
});
after(async () => { await app.stop(); });

test('Y01 Create CDD (individual): the draft starts with the values given, matched by what each field holds, and stays amendable', async () => {
  const r = await maker.client.post('/firm/cdd', { customerType: 'INDIVIDUAL', source: 'DOCUMENT_READER', prefill: { fields: {
    FULL_NAME: 'Zain Ahmed Qureshi', DATE_OF_BIRTH: '1988-04-12', NATIONALITY: 'Pakistan', PASSPORT_NUMBER: 'AB1234567', NATIONAL_ID_NUMBER: '35201-1234567-1',
    ADDRESS: 'Dubai Marina', PAYMENT_MODE: 'cash', CURRENCY: 'aed', CASH_USE: true } } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const a = r.body.revision.answers;
  assert.equal(a.identity.full_name, 'Zain Ahmed Qureshi');
  assert.equal(a.identity.date_of_birth, '1988-04-12');
  assert.equal(a.nationalities[0].nationality, 'PK', 'a country name becomes its code');
  assert.equal(a.nationalities[0].passport_number, 'AB1234567');
  assert.equal(a.nationalities[0].national_id_number, '3520112345671', 'national IDs are stored without dashes');
  assert.equal(a.contact.address_line1, 'Dubai Marina');
  assert.equal(a.relationship.payment_mode, 'cash');
  assert.equal(a.relationship.currency, 'AED', 'currency codes are upper-cased');
  assert.equal(a.risk_questions.cash_use, true);
  assert.equal(r.body.customer.displayLabel, 'Zain Ahmed Qureshi');
  assert.equal(r.body.customer.status, 'DRAFT');
  // still a normal draft: it can be amended
  const amend = await maker.client.req('PATCH', `/firm/cdd/${r.body.customer.id}/draft`, { answers: { ...a, identity: { ...a.identity, full_name: 'Zain A. Qureshi' } }, expectedRowVersion: r.body.customer.rowVersion });
  assert.equal(amend.status, 200);
  const ev = one(app.db, "SELECT details FROM audit_events WHERE action = 'CDD_CREATED' ORDER BY rowid DESC LIMIT 1");
  assert.match(ev.details, /DOCUMENT_READER/);
  assert.ok(!ev.details.includes('Zain') && !ev.details.includes('AB1234567'), 'the audit log keeps field names, never values');
});

test('Y02 Create CDD: values the form would refuse are dropped, so the draft always saves; unknown keys are ignored', async () => {
  const r = await maker.client.post('/firm/cdd', { customerType: 'INDIVIDUAL', prefill: { fields: {
    FULL_NAME: 'Only A Name', DATE_OF_BIRTH: '2999-01-01', NATIONALITY: 'Atlantis', PAYMENT_MODE: 'barter', CURRENCY: 'XXX', 'not a role': 'x', ADDRESS: 'A'.repeat(900) } } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const a = r.body.revision.answers;
  assert.equal(a.identity.full_name, 'Only A Name');
  assert.equal(a.identity.date_of_birth, undefined, 'a date in the future is dropped');
  assert.ok(!(a.nationalities ?? []).some((n: any) => n.nationality), 'an unknown country is dropped');
  assert.equal(a.relationship.payment_mode, undefined);
  assert.equal(a.relationship.currency, undefined);
  assert.equal(a.contact?.address_line1, undefined, 'too long for the field: dropped');
  assert.equal((await maker.client.post('/firm/cdd', { customerType: 'INDIVIDUAL', prefill: 'nonsense' })).status, 201, 'a malformed prefill just starts an empty draft');
  assert.equal((await checker.client.post('/firm/cdd', { customerType: 'INDIVIDUAL', prefill: { fields: { FULL_NAME: 'X Y' } } })).status, 403, 'only a maker can create a CDD');
});

test('Y03 Create CDD (company): company details and the owners and officers fill the related-parties list', async () => {
  const r = await maker.client.post('/firm/cdd', { customerType: 'COMPANY', source: 'DOCUMENT_READER', prefill: {
    fields: { COMPANY_NAME: 'Gulf Trading LLC', LICENCE_NUMBER: 'CN-123456', NATIONALITY: 'AE', INCORPORATION_DATE: '2015-06-01', ADDRESS: 'Dubai', FULL_NAME: 'ignored on a company form' },
    parties: [
      { name: 'Aisha Khan', role: 'ubo', percent: 60, nationality: 'Pakistan', residence: 'AE' },
      { name: 'Omar Siddiqui', role: 'director', percent: null, nationality: 'GB', residence: null },
      { name: '', role: 'ubo', percent: 5, nationality: null, residence: null },
    ] } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const a = r.body.revision.answers;
  assert.equal(a.company.legal_name, 'Gulf Trading LLC');
  assert.equal(a.company.trade_licence_number, 'CN-123456');
  assert.equal(a.company.country_of_incorporation, 'AE');
  assert.equal(a.related_parties.length, 2, 'a party without a name is skipped');
  assert.equal(a.related_parties[0].party_name, 'Aisha Khan');
  assert.equal(a.related_parties[0].party_role, 'ubo');
  assert.equal(a.related_parties[0].ownership_percent, 60);
  assert.equal(a.related_parties[0].nationality, 'PK');
  assert.equal(a.related_parties[0].country_of_residence, 'AE');
  assert.equal(a.related_parties[1].party_role, 'director');
  assert.match(a.related_parties[0]._id, /^[0-9a-f-]{36}$/);
});

test('Y04 quick risk check: the answers that drive the rating give a rating with reasons; nothing is saved and no customer is created', async () => {
  const before = { assessments: all(app.db, 'SELECT 1 FROM m03_assessments').length, customers: all(app.db, 'SELECT 1 FROM cdd_customers').length };
  const q = (b: object) => maker.client.post('/firm/risk/quick-check', b);
  const base = { customerType: 'INDIVIDUAL', nationality: 'PK', residence: 'AE', incomeType: 'salaried', paymentMode: 'bank_transfer', currency: 'AED' };
  const low = await q(base);
  assert.equal(low.status, 200, JSON.stringify(low.body));
  assert.equal(low.body.status, 'COMPLETE');
  assert.ok(['LOW', 'MEDIUM'].includes(low.body.overall), `a salaried Pakistani national living in the UAE: ${low.body.overall}`);
  assert.ok(low.body.assumed.length >= 4, 'the optional yes/no questions were not asked and are listed as treated as No');
  assert.ok(low.body.section1.factors.length >= 3 && low.body.steps.length >= 2);
  assert.equal((await q({ ...base, paymentMode: 'cash' })).body.overall, 'RESTRICTED', 'cash is restricted');
  const iran = await q({ ...base, nationality: 'IR' });
  assert.equal(iran.body.overall, 'HIGH', 'an Iranian national living in the UAE: Medium, raised one level');
  assert.equal((await q({ ...base, pep: true })).body.overall, 'RESTRICTED');
  assert.equal((await q({ ...base, pep: false })).body.assumed.some((x: string) => /politically/i.test(x)), false, 'answered questions are not listed as assumed');
  assert.equal((await q({ ...base, nationality: 'IR', residence: 'IR' })).body.overall, 'RESTRICTED', 'living in a sanctioned country');
  // a company needs its owners
  assert.equal((await q({ customerType: 'COMPANY', nationality: 'AE', residence: 'AE', paymentMode: 'bank_transfer', currency: 'AED' })).status, 400);
  const co = await q({ customerType: 'COMPANY', nationality: 'AE', residence: 'AE', paymentMode: 'bank_transfer', currency: 'AED', parties: [{ name: 'Owner', nationality: 'SY', residence: 'AE', percent: 100 }] });
  assert.equal(co.status, 200, JSON.stringify(co.body));
  assert.ok(['MEDIUM', 'HIGH'].includes(co.body.overall), `a Syrian owner living in the UAE: ${co.body.overall}`);
  // bad input is refused, not guessed
  assert.equal((await q({ ...base, nationality: '' })).status, 400);
  assert.equal((await q({ ...base, currency: 'XXX' })).status, 400);
  assert.equal((await q({ ...base, paymentMode: 'barter' })).status, 400);
  assert.deepEqual({ assessments: all(app.db, 'SELECT 1 FROM m03_assessments').length, customers: all(app.db, 'SELECT 1 FROM cdd_customers').length }, before, 'nothing was saved');
  assert.equal((await checker.client.post('/firm/risk/quick-check', base)).status, 200);
  assert.equal((await officer.client.post('/firm/risk/quick-check', base)).status, 200);
  assert.equal((await auditor.client.post('/firm/risk/quick-check', base)).status, 403, 'a read-only auditor cannot run assessments');
  const ev = all(app.db, "SELECT details FROM audit_events WHERE action = 'RISK_QUICK_CHECK'");
  assert.ok(ev.length >= 5 && ev.every((e) => !/PK|Owner/.test(e.details)), 'the audit log records the outcome, never the answers');
});

test('Y05 quick risk check then Create CDD: the same answers start the CDD and the risk assessment of the draft agrees with the quick check', async () => {
  const answers = { customerType: 'INDIVIDUAL', nationality: 'IR', residence: 'AE', incomeType: 'self_employed', paymentMode: 'bank_transfer', currency: 'AED' };
  const quick = await maker.client.post('/firm/risk/quick-check', { ...answers, pep: false, sanctionedFlows: false, adverseNews: false, cashUse: false, sanctionedRegion: false });
  const created = await maker.client.post('/firm/cdd', { customerType: 'INDIVIDUAL', source: 'RISK_CHECK', prefill: { fields: {
    NATIONALITY: 'IR', RESIDENCE_COUNTRY: 'AE', INCOME_TYPE: 'self_employed', PAYMENT_MODE: 'bank_transfer', CURRENCY: 'AED', PEP: false, SANCTIONED_FLOWS: false, ADVERSE_NEWS: false, CASH_USE: false, SANCTIONED_REGION: false } } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const run = await maker.client.post(`/firm/risk/customers/${created.body.customer.id}/assess`, {});
  assert.ok([200, 201].includes(run.status), JSON.stringify(run.body));
  assert.equal(run.body.overall, quick.body.overall, 'the full assessment of the prefilled draft gives the quick-check rating');
});

test('Z01 CDD forms: phone is stored as +code number, the address is split with mandatory lines, the company form carries the UBO experience, sources of income add up', async () => {
  const ind = DEMO_INDIVIDUAL.sections.flatMap((s) => s.fields);
  assert.equal(DEMO_INDIVIDUAL.sections.find((x) => x.id === 'nationalities')!.addLabel, 'Add nationality', 'nationalities are added one by one');
  assert.equal(ind.find((f) => f.id === 'national_id_number')!.label, 'National ID (no dashes)');
  assert.ok(!ind.some((f) => ['source_of_funds', 'source_of_funds_detail', 'other_source_of_income', 'residential_address'].includes(f.id)), 'the old fields are gone');
  assert.ok(!ind.some((f) => /Demo: use made-up|Dashes and spaces/.test(f.help ?? '')), 'the helper texts are removed');
  const need = (id: string) => ind.find((f) => f.id === id)!.required;
  assert.deepEqual([need('address_line1'), need('address_line2'), need('city'), need('state'), need('address_country')], [true, false, true, false, true]);
  assert.equal(need('source_of_wealth'), true);
  assert.ok(DEMO_COMPANY.sections.flatMap((s) => s.fields).some((f) => f.id === 'ubo_experience'), 'the company form asks for the experience of the UBOs');
  assert.ok(DEMO_COMPANY.sections.flatMap((s) => s.fields).some((f) => f.id === 'registered_city' && f.required), 'the company address is split like the individual one');

  const created = await maker.client.post('/firm/cdd', { customerType: 'INDIVIDUAL', prefill: { fields: { PHONE: '+44 7700 900123', FULL_NAME: 'Phone Pat' } } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.deepEqual(created.body.revision.answers.phones.map((p: any) => [p.phone_code, p.phone_number]), [['44', '7700900123']], 'the code goes to the drop-down, the digits to the number');
});

test('Z02 a draft cannot be saved with sources of income that are not amounts, and the total ignores whatever was typed', async () => {
  const c = await maker.client.post('/firm/cdd', { customerType: 'INDIVIDUAL' });
  const first = await maker.client.req('PATCH', `/firm/cdd/${c.body.customer.id}/draft`, { answers: { funds: { annual_income_currency: 'USD', monthly_salary: 1000 }, income_total: { annual_income: 999 },
    income_sources: [{ _id: 'a', income_source: 'business', income_amount: 250000 }, { _id: 'b', income_source: 'inheritance', income_amount: 50000.25 }] }, expectedRowVersion: c.body.customer.rowVersion });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.revision.answers.income_total.annual_income, 312000.25, 'monthly salary x 12 plus the sources');
  const bad = await maker.client.req('PATCH', `/firm/cdd/${c.body.customer.id}/draft`, { answers: { income_sources: [{ _id: 'a', income_source: 'lottery', income_amount: 5 }] }, expectedRowVersion: first.body.customer.rowVersion });
  assert.equal(bad.status, 422, 'a source that is not in the list is refused');
});

test('Z03 Fill from documents (company): owners, directors, signatories and ID holders are all caught once each; an individual form gets no related parties', async () => {
  const { validateExtraction } = await import('../src/modules/m16-docreader/extract.ts');
  const { suggestFromExtraction } = await import('../src/modules/m01-cdd/autofill.ts');
  const { mergeDocuments } = await import('../src/modules/m16-docreader/extract.ts');
  const licence = validateExtraction('licence.pdf', {
    documentType: 'trade_license', fields: { companyName: { value: 'Test Trading LLC', confidence: 1 } },
    owners: [{ name: 'Ahmed Khan', kind: 'person', percent: 57, nationality: 'Pakistan', roles: ['Shareholder'] }, { name: 'Holdco Ltd', kind: 'company', percent: 43, roles: [] }, { name: 'Zed Small', kind: 'person', percent: 3, roles: [] }],
    officers: [{ name: 'Layla Hassan', kind: 'person', role: 'Director', nationality: 'UAE' }, { name: 'Ahmed Khan', kind: 'person', role: 'Manager' }, { name: 'Omar Clerk', kind: 'person', role: 'Secretary' }],
  });
  const passport = validateExtraction('passport.pdf', {
    documentType: 'passport', fields: { fullName: { value: 'KHAN AHMED', confidence: 0.95 }, dateOfBirth: { value: '1980-02-03', confidence: 0.99 }, passportNumber: { value: 'AB1234567', confidence: 0.99 }, nationality: { value: 'Pakistan', confidence: 0.99 } },
  });
  const merged = mergeDocuments([licence, passport]);
  const r = suggestFromExtraction(DEMO_COMPANY as any, merged, [licence, passport]);
  const byName = (n: string) => r.parties.find((p) => p.name === n)!;
  assert.equal(r.parties.length, 4, `owners, one director and one holder, each once: ${r.parties.map((p) => p.name).join(', ')}`);
  assert.equal(byName('Ahmed Khan').role, 'ubo', 'a person holding 25% or more is a beneficial owner');
  assert.equal(byName('Ahmed Khan').percent, 57);
  assert.equal(byName('Ahmed Khan').dateOfBirth, '1980-02-03', 'the passport of the same person (names in another order) adds the birth date');
  assert.equal(byName('Ahmed Khan').idNumber, 'AB1234567');
  assert.equal(byName('Holdco Ltd').role, 'shareholder', 'a company owner is a shareholder, not a beneficial owner');
  assert.equal(byName('Zed Small').role, 'shareholder');
  assert.equal(byName('Layla Hassan').role, 'director');
  assert.deepEqual(r.otherNames, [{ name: 'Omar Clerk', role: 'Secretary' }], 'a role the form has no place for is listed, not dropped');
  const ind = suggestFromExtraction(DEMO_INDIVIDUAL as any, merged, [licence, passport]);
  assert.deepEqual(ind.parties, [], 'an individual form has no related parties');
});

test('Z04 Turnaround time: working days only (no Saturday, Sunday or listed holiday), green below half, yellow from half, red when overdue', async () => {
  const { evaluateTat, workingHoursBetween } = await import('../src/platform/tat.ts');
  const none = new Set<string>();
  // Head-office time is UTC+4. Friday 2027-01-08 10:00 local = 06:00 UTC.
  const fri10 = '2027-01-08T06:00:00Z';
  assert.equal(workingHoursBetween(fri10, '2027-01-08T12:00:00Z', none), 6, 'Friday 10:00 to 16:00 local is 6 hours');
  // Over the weekend only Friday's remaining 14 hours count; Monday adds from midnight.
  assert.equal(workingHoursBetween(fri10, '2027-01-11T06:00:00Z', none), 14 + 10, 'Friday 14h left + Monday 10h; Saturday and Sunday count for nothing');
  assert.equal(evaluateTat('ALERT', fri10, none, '2027-01-08T08:00:00Z').status, 'GREEN', '24 h TAT, 4 h used');
  assert.equal(evaluateTat('ALERT', fri10, none, '2027-01-11T06:00:00Z').status, 'RED', 'Friday 10:00 to Monday 10:00 local is a full working day: overdue');
  assert.equal(evaluateTat('ALERT', fri10, none, '2027-01-09T20:00:00Z').status, 'YELLOW', 'only the 14 h left of Friday have run, which is past half of 24');
  assert.equal(evaluateTat('ONBOARDING', fri10, none, '2027-01-11T06:00:00Z').status, 'YELLOW', '48 h TAT, 24 h used is exactly half: yellow starts at half');
  assert.equal(evaluateTat('ONBOARDING', fri10, none, '2027-01-08T20:00:00Z').status, 'GREEN', '48 h TAT, 14 h used');
  // A listed holiday is not counted either: with Monday off, Friday 10:00 to Tuesday 10:00 local is 14 + 10 hours.
  assert.equal(workingHoursBetween(fri10, '2027-01-12T06:00:00Z', new Set(['2027-01-11'])), 24, 'Monday listed as a holiday');
});

test('Z05 Country ratings read from the complead.ai page: score bands become Low / Medium / High, Critical counts as High, unknown names are reported', async () => {
  const { parseCompleadHtml, ratingFromCompleadScore } = await import('../src/modules/m03-risk/country-risk.ts');
  const li = (name: string, rank: number, score: number) => `<li><button type="button" data-name="${name}"><span class="no">${rank}</span><span>${name}</span><i class="sw" style="background:#000"></i><span class="s">${score}</span></button></li>`;
  const html = [li('Iran', 1, 91), li('Pakistan', 46, 47), li('Norway', 150, 20), li('C&#xF4;te d&#x27;Ivoire', 80, 55), li('Narnia', 90, 40)].join('\n');
  const r = parseCompleadHtml(html);
  const by = Object.fromEntries(r.rows.map((x) => [x.code, x]));
  assert.equal(by.IR.rating, 'HIGH'); assert.equal(by.IR.score, 91);
  assert.equal(by.PK.rating, 'MEDIUM');
  assert.equal(by.NO.rating, 'LOW');
  assert.equal(by.CI.rating, 'HIGH', 'an HTML-encoded name is read, and 55 is the start of High');
  assert.deepEqual(r.skipped, ['Narnia']);
  assert.deepEqual([34, 35, 54, 55, 74, 75].map(ratingFromCompleadScore), ['LOW', 'MEDIUM', 'MEDIUM', 'HIGH', 'HIGH', 'HIGH']);
});
