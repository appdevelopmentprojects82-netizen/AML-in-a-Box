/**
 * Platform 0.9 acceptance tests, through the real HTTP API: internal watchlist (module M04), true / false match by the screening roles,
 * the extra-information note and the adverse-media table fields, phone-number format, dd-mmm-yyyy dates, report filters,
 * the per-organisation user allowance and the Basel AML Index scores. The AI model is a fake; no network is used.
 */
import { modernise } from './cdd-answers.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { all } from '../src/platform/db.ts';
import { setAiClientForTests } from '../src/platform/ai.ts';
import { isoFromSerperDate, setNewsSearchForTests } from '../src/platform/search.ts';
import { buildStructure, layoutTree } from '../src/modules/m16-docreader/structure.ts';
import { validateExtraction, mergeDocuments } from '../src/modules/m16-docreader/extract.ts';
import type { AiRequest } from '../src/platform/ai.ts';
import { DEMO_INDIVIDUAL } from '../scripts/demo-templates.ts';
import { Client, PDF, bootstrapMaster, onboardUser, startApp } from './helpers.ts';
import { dmy, dmyTime } from '../src/platform/dates.ts';
import { normalizePhone } from '../src/platform/phone.ts';
import { ratingFromBaselScore } from '../src/modules/m03-risk/country-risk.ts';

type App = Awaited<ReturnType<typeof startApp>>;
type User = Awaited<ReturnType<typeof onboardUser>>;
let app: App;
let master: Client;
let orgA: string, orgB: string;
let maker: User, officer: User, auditor: User, bhead: User, makerB: User, checker: User;
const MODULES = ['M02', 'M03', 'M04', 'M13', 'M15', 'M16'];
/** A watchlist entry takes effect only after a checker approves it. */
const approveWatch = async (id: string) => assert.equal((await checker.client.post(`/firm/watchlist/${id}/decide`, { decision: 'APPROVE' })).status, 200);

async function setupOrg(name: string) {
  const org = await master.post('/master/organizations', { name, sector: 'REAL_ESTATE', jurisdiction: 'UAE_MAINLAND', enableCdd: true });
  const id = org.body.id as string;
  const t = await master.post(`/master/organizations/${id}/cdd-templates`, { customerType: 'INDIVIDUAL', name: 'Individual v3 (synthetic)' });
  const saved = await master.req('PUT', `/master/organizations/${id}/cdd-templates/${t.body.id}/draft`, { definition: DEMO_INDIVIDUAL, expectedDraftRev: t.body.draftRev });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal((await master.post(`/master/organizations/${id}/cdd-templates/${t.body.id}/publish`, { expectedDraftRev: saved.body.draftRev })).status, 200);
  for (const m of MODULES) assert.equal((await master.req('PUT', `/master/organizations/${id}/entitlements/${m}`, { enabled: true })).status, 200);
  return id;
}
const answersFor = (name: string, over: Record<string, any> = {}) => modernise({
  business: { business_sector: 'real_estate', re_transaction: 'purchase', re_property_type: 'residential' },
  identity: { full_name: name, date_of_birth: '1985-03-12', nationality: 'GB', country_of_residence: 'AE', address_line1: 'Synthetic Street 1', city: 'Dubai', address_country: 'AE', ...(over.identity ?? {}) },
  funds: { occupation: 'Engineer', income_type: 'salaried', annual_income_currency: 'AED', estimated_wealth: 1000000, source_of_wealth: 'Savings', ...(over.funds ?? {}) },
  income_sources: over.income_sources ?? [{ _id: 'inc1', income_source: 'business', income_amount: 120000 }],
  relationship: { purpose: 'Buy a flat', payment_mode: 'bank_transfer', currency: 'AED', sanctioned_region: false },
  risk_questions: { sanctioned_flows: false, adverse_news: false, cash_use: false, pep_declared: false },
  ...(over.phones ? { phones: over.phones } : {}),
});
async function draftCase(m: User, name: string, over: Record<string, any> = {}) {
  const created = await m.client.post('/firm/cdd', { customerType: 'INDIVIDUAL' });
  const id = created.body.customer.id as string;
  const d = await m.client.req('PATCH', `/firm/cdd/${id}/draft`, { answers: answersFor(name, over), expectedRowVersion: created.body.customer.rowVersion });
  return { id, status: d.status, body: d.body };
}

before(async () => {
  process.env.ANTHROPIC_API_KEY = 'test-key-not-real';
  app = await startApp();
  const creds = bootstrapMaster(app.db);
  master = app.client();
  await master.login(creds.email, creds.password);
  orgA = await setupOrg('V3 Firm A (SYNTHETIC)');
  orgB = await setupOrg('V3 Firm B (SYNTHETIC)');
  maker = await onboardUser(app, master, orgA, 'maker@v3-a.test', ['CDD_MAKER']);
  officer = await onboardUser(app, master, orgA, 'officer@v3-a.test', ['COMPLIANCE_OFFICER']);
  auditor = await onboardUser(app, master, orgA, 'auditor@v3-a.test', ['READ_ONLY_AUDITOR']);
  bhead = await onboardUser(app, master, orgA, 'bhead@v3-a.test', ['BUSINESS_HEAD']);
  makerB = await onboardUser(app, master, orgB, 'maker@v3-b.test', ['CDD_MAKER']);
  checker = await onboardUser(app, master, orgA, 'checker@v3-a.test', ['CDD_CHECKER']);
});
after(async () => { setAiClientForTests(null); delete process.env.ANTHROPIC_API_KEY; await app.stop(); });

test('W01 Dates are dd-mmm-yyyy and phone numbers are kept as +<country code><number>', () => {
  assert.equal(dmy('2026-01-05'), '05-Jan-2026');
  assert.equal(dmy('2026-12-31T23:59:00.000Z'), '31-Dec-2026');
  assert.equal(dmyTime('2026-01-05T14:30:00.000Z'), '05-Jan-2026 14:30 UTC');
  assert.equal(dmyTime(null), '-');
  const ok = (s: string) => { const r = normalizePhone(s); return r.ok ? r.value : null; };
  assert.equal(ok('+971551234567'), '+971551234567');
  assert.equal(ok('+971 55 123 4567'), '+971551234567');
  assert.equal(ok('055 123 4567'), '+971551234567', 'UAE national form');
  assert.equal(ok('00971551234567'), '+971551234567');
  assert.equal(ok('+44 (7911) 123456'), '+447911123456');
  assert.equal(ok('+4479111'), null, 'too short');
  assert.equal(ok('+97155123'), null, 'a UAE number needs 9 digits after +971');
  assert.equal(ok('abc'), null);
  assert.equal(ok(''), '');
});

test('W02 Phones are a country code from the drop-down plus the number; a wrong number is refused', async () => {
  const good = await draftCase(maker, 'Phone Pia', { phones: [{ _id: 'p1', phone_code: '971', phone_number: '55 123 4567' }, { _id: 'p2', phone_code: '44', phone_number: '7911-123456' }] });
  assert.equal(good.status, 200, JSON.stringify(good.body));
  const d = (await maker.client.get(`/firm/cdd/${good.id}`)).body;
  assert.deepEqual(d.revision.answers.phones.map((p: any) => [p.phone_code, p.phone_number]), [['971', '551234567'], ['44', '7911123456']], 'the number is kept as digits');
  const bad = await draftCase(maker, 'Phone Bad', { phones: [{ _id: 'p1', phone_code: '971', phone_number: '12' }] });
  assert.equal(bad.status, 422, 'a number that is too short is refused');
});

test('W03 Annual income is calculated from the listed sources, beside its currency drop-down', async () => {
  const fields = DEMO_INDIVIDUAL.sections.flatMap((s) => s.fields);
  const income = fields.find((f) => f.id === 'annual_income')!;
  assert.equal(income.currencyFrom?.fieldId, 'annual_income_currency');
  assert.deepEqual(income.sumOf, { sectionId: 'income_sources', fieldId: 'income_amount', plus: { sectionId: 'funds', fieldId: 'monthly_salary', times: 12 } });
  const c = await draftCase(maker, 'Income Ivo', {
    funds: { annual_income_currency: 'AED', monthly_salary: 1000, estimated_wealth: 5_000_000, source_of_wealth: 'Savings' },
    income_total: { annual_income: 1 },
    income_sources: [{ _id: 'a1', income_source: 'business', income_amount: 6_000_000.5 }, { _id: 'a2', income_source: 'investment', income_amount: 4_000_000 }, { _id: 'a3', income_source: 'family_support', income_amount: 0.1 }],
  });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  const all = (await maker.client.get(`/firm/cdd/${c.id}`)).body.revision.answers;
  const a = all.funds;
  assert.equal(all.income_total.annual_income, 10_012_000.6, 'monthly salary x 12 plus the sources, worked out by the server; the typed 1 is ignored');
  assert.equal(a.annual_income_currency, 'AED');
  assert.equal(a.estimated_wealth, 5_000_000);
});

test('W04 Internal watchlist: name, restriction and reason are mandatory; roles; tenant isolation', async () => {
  const add = (u: User, body: any) => u.client.post('/firm/watchlist', body);
  assert.equal((await add(maker, { restriction: 'PROHIBITED', reason: 'Fraud conviction' })).status, 400, 'name is mandatory');
  assert.equal((await add(maker, { name: 'Zaltorin Testwatch', reason: 'Fraud conviction' })).status, 400, 'restriction is mandatory');
  assert.equal((await add(maker, { name: 'Zaltorin Testwatch', restriction: 'PROHIBITED' })).status, 400, 'reason is mandatory');
  assert.equal((await add(maker, { name: 'Zaltorin Testwatch', restriction: 'PROHIBITED', reason: 'Fraud', dateOfBirth: '1980-02-31' })).status, 400, 'a real date is required');
  assert.equal((await add(auditor, { name: 'Zaltorin Testwatch', restriction: 'PROHIBITED', reason: 'Fraud conviction' })).status, 403, 'the auditor can read, not write');
  assert.equal((await add(maker, { name: 'Zaltorin Testwatch', restriction: 'PROHIBITED', reason: 'Fraud conviction' })).status, 400, 'the listing category is mandatory');
  const ok = await add(maker, { category: 'Fraud Concerns', name: 'Zaltorin Testwatch', restriction: 'PROHIBITED', reason: 'Convicted of fraud in 2021 (synthetic)', passportNo: 'ZZ-998877', nationalId: '784-1980-7654321-0', dateOfBirth: '1980-02-14', nationality: 'GB', placeOfBirth: 'Leeds', address: 'Synthetic Road 4' });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.nationalId, '78419807654321' + '0', 'national IDs are kept without dashes');
  assert.equal((await add(maker, { category: 'Fraud Concerns', name: 'zaltorin testwatch', restriction: 'RESTRICTED', reason: 'again', passportNo: 'ZZ-998877' })).status, 409, 'not listed twice');
  const list = (await officer.client.get('/firm/watchlist')).body;
  assert.equal(list.items.length, 1);
  assert.equal(list.canRemove, true);
  assert.equal((await maker.client.get('/firm/watchlist')).body.canRemove, true, 'a maker can raise a removal; a checker approves it');
  assert.equal((await officer.client.get('/firm/watchlist?q=998877')).body.items.length, 1, 'found by passport number');
  assert.equal((await makerB.client.get('/firm/watchlist')).body.items.length, 0, 'another firm sees nothing');
  assert.equal((await makerB.client.get('/firm/watchlist')).status, 200);

  // Approval: a new entry is pending and unused until a checker (not its author) approves it.
  assert.equal(list.items[0].status, 'PENDING_APPROVAL');
  assert.equal((await checker.client.get('/firm/watchlist/queue')).body.approvals.length, 1, 'it is in the checker queue');
  assert.equal((await maker.client.get('/firm/watchlist/queue')).body.approvals.length, 0, 'not in the maker queue');
  assert.equal((await maker.client.post(`/firm/watchlist/${ok.body.id}/decide`, { decision: 'APPROVE' })).status, 403, 'a maker profile cannot approve');
  assert.equal((await checker.client.post(`/firm/watchlist/${ok.body.id}/decide`, { decision: 'REJECT' })).status, 400, 'a rejection needs a reason');
  await approveWatch(ok.body.id);
  assert.equal((await officer.client.get('/firm/watchlist')).body.items[0].status, 'ACTIVE');
  assert.equal((await checker.client.post(`/firm/watchlist/${ok.body.id}/decide`, { decision: 'APPROVE' })).status, 409, 'already decided');
});

test('W05 A screening searches the watchlist, shows the reason, and the screening roles record a true / false match', async () => {
  const r = await maker.client.post('/firm/sanctions/screen', { name: 'Zaltorin Testwatch', additionalInfo: 'Synthetic test subject' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const hit = r.body.hits.find((h: any) => h.source === 'INTERNAL');
  assert.ok(hit, 'the watchlist entry was found');
  assert.equal(hit.score, 100);
  assert.equal(hit.band, 'POTENTIAL');
  assert.equal(hit.entry.watch.restriction, 'PROHIBITED');
  assert.match(hit.entry.comments, /Convicted of fraud/);
  assert.equal(r.body.contextNote, 'Synthetic test subject');
  assert.ok(r.body.listsUsed.some((l: any) => l.source === 'INTERNAL'));
  assert.equal(r.body.status, 'PENDING_REVIEW');
  assert.equal((await auditor.client.post(`/firm/sanctions/hits/${hit.id}/decision`, { decision: 'TRUE_MATCH', reason: 'cannot' })).status, 403);
  assert.equal((await bhead.client.post(`/firm/sanctions/hits/${hit.id}/decision`, { decision: 'TRUE_MATCH', reason: 'cannot' })).status, 403);
  const d = await maker.client.post(`/firm/sanctions/hits/${hit.id}/decision`, { decision: 'TRUE_MATCH', reason: 'Same passport and date of birth' });
  assert.equal(d.status, 200, JSON.stringify(d.body));
  assert.equal(d.body.status, 'TRUE_MATCH');
  assert.equal(d.body.hits.find((h: any) => h.id === hit.id).decision.by, 'maker (test)');
  assert.equal((await makerB.client.post('/firm/sanctions/screen', { name: 'Zaltorin Testwatch' })).status, 409, 'firm B has no list and no watchlist, and is told so');
  const pdf = await maker.client.get(`/firm/sanctions/screenings/${r.body.id}/report.pdf`);
  assert.equal(pdf.status, 200);
});

test('W06 A CDD screening matches the watchlist by passport number even when the name differs', async () => {
  const c = await draftCase(maker, 'Z. T. Different Spelling', { identity: { passport_number: 'zz 998877' } });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  const r = await maker.client.post('/firm/sanctions/screen-customer', { customerId: c.id });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const hit = r.body.hits.find((h: any) => h.source === 'INTERNAL');
  assert.ok(hit, 'found by passport number');
  assert.equal(hit.matchedKind, 'PASSPORT_OR_REGISTRATION_NUMBER');
  assert.equal(hit.score, 100);
  // The decision buttons also work from the CDD screening, for the maker.
  assert.equal((await maker.client.post(`/firm/sanctions/hits/${hit.id}/decision`, { decision: 'FALSE_MATCH', reason: 'Different person, checked the passport scan' })).status, 200);
});

test('W07 The extra information reaches the AI search; findings carry the matched name and a category; unsourced findings are dropped', async () => {
  let seen: AiRequest | null = null;
  setAiClientForTests(async (req) => {
    seen = req;
    return { model: 'fake', searched: true, text: JSON.stringify({ summary: 'two items', findings: [
      { sameSubject: true, matchedName: 'Hasan Testname', category: 'Money Laundering', headline: 'Probe into transfers', source: 'Example News', url: 'https://news.example.test/a', date: '2020-05-01', excerpt: 'An investigation of the subject, son of a former minister.' },
      { sameSubject: true, matchedName: 'Hasan Testname', category: 'Something unusual', headline: 'Other item', source: 'Example News', url: 'https://news.example.test/b', date: '2019-01-01', excerpt: 'Another.' },
      { sameSubject: false, matchedName: 'Hasan Testname', category: 'Fraud', headline: 'A namesake, not the subject', source: 'Example News', url: 'https://news.example.test/c', date: '2018-01-01', excerpt: 'Another man with the same name.' },
      { sameSubject: true, matchedName: 'Hasan Testname', category: 'Fraud', headline: 'No address given', source: 'Nowhere', url: '', date: '', excerpt: 'Dropped.' },
    ] }) };
  });
  const r = await maker.client.post('/firm/sanctions/screen', { name: 'Hasan Testname', additionalInfo: 'Son of the former Prime Minister of Testland' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.match(JSON.stringify((seen as any).content), /Son of the former Prime Minister of Testland/, 'the note is given to the model');
  const f = r.body.adverseMedia.findings;
  assert.equal(f.length, 1, 'a finding without a web address, a namesake, and a category outside the list are all dropped');
  assert.equal(f[0].matchedName, 'Hasan Testname');
  assert.equal(f[0].category, 'Money Laundering');
  assert.equal(r.body.adverseMedia.subjectName, 'Hasan Testname');
  const pdf = await maker.client.get(`/firm/sanctions/screenings/${r.body.id}/report.pdf`);
  assert.equal(pdf.status, 200);
  assert.match(pdf.body.toString('latin1').slice(0, 8), /%PDF/);
  setAiClientForTests(null);
});

test('W07b With a news search key, articles come from the search service and the AI only judges them', async () => {
  process.env.SERPER_API_KEY = 'test-key';
  const queries: string[] = [];
  setNewsSearchForTests(async (q) => { queries.push(q); return [
    { title: 'Probe into transfers', link: 'https://news.example.test/a', snippet: 'Investigators examine transfers by the son of a former minister.', source: 'Example News', date: '2020-05-01' },
    { title: 'Namesake convicted', link: 'https://news.example.test/b', snippet: 'A different man of the same name.', source: 'Example News', date: '2019-01-01' },
    { title: 'Unrelated item', link: 'https://news.example.test/c', snippet: 'Something else.', source: 'Example News', date: '2018-01-01' },
  ]; });
  let seen: AiRequest | null = null;
  setAiClientForTests(async (req) => { seen = req; return { model: 'fake', searched: false, text: JSON.stringify({ summary: 'one', judgements: [
    { n: 1, sameSubject: true, matchedName: 'Hasan Testname', category: 'Money Laundering', excerpt: 'Ties to the subject through his father.' },
    { n: 2, sameSubject: false, matchedName: 'Hasan Testname', category: 'Fraud', excerpt: 'Namesake.' },
    { n: 9, sameSubject: true, matchedName: 'X', category: 'Fraud', excerpt: 'No such result.' },
    { n: 3, sameSubject: true, matchedName: 'Hasan Testname', category: 'Other', excerpt: 'A category that is not in the list.' },
  ] }) }; });
  try {
    const r = await maker.client.post('/firm/sanctions/screen', { name: 'Hasan Testname', additionalInfo: 'Son of the former Prime Minister of Testland', birthYear: 1975, nationality: 'Testlandian' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const am = r.body.adverseMedia;
    assert.equal(am.status, 'POTENTIAL_ADVERSE');
    assert.equal(am.findings.length, 1, 'the namesake and the made-up result number are dropped');
    assert.equal(am.findings[0].url, 'https://news.example.test/a', 'the address comes from the search service');
    assert.equal(am.findings[0].date, '2020-05-01');
    assert.match(am.provider, /Serper/);
    assert.equal((seen as any).webSearch, undefined, 'the model is not asked to search itself');
    assert.equal(queries.length, 4, 'exactly four searches per screening');
    assert.ok(queries.every((q) => q.startsWith('"Hasan Testname" (') && !/site:|Testland|1975/.test(q)), 'only the name and the keywords are searched');
    const msg = JSON.stringify((seen as any).content);
    assert.match(msg, /Testland/, 'the extra information goes to the model');
    assert.match(msg, /Year of birth: 1975/); assert.match(msg, /Nationality: Testlandian/);
    queries.length = 0;
    await maker.client.post('/firm/sanctions/screen', { name: 'Acme Trading', subjectType: 'ENTITY', nationality: 'Testland' });
    assert.equal(queries.length, 4, 'four searches with or without extra information');
    assert.match(JSON.stringify((seen as any).content), /Country: Testland/);
    assert.doesNotMatch(JSON.stringify((seen as any).content), /Year of birth/, 'year of birth is for individuals only');
    setNewsSearchForTests(async () => []);
    const none = await maker.client.post('/firm/sanctions/screen', { name: 'Nobody Atall' });
    assert.equal(none.body.adverseMedia.status, 'CLEAR');
    assert.equal(none.body.adverseMedia.summary, 'No Match Found');
    setNewsSearchForTests(async () => { throw new Error('Search service answered HTTP 429'); });
    const bad = await maker.client.post('/firm/sanctions/screen', { name: 'Search Down' });
    assert.equal(bad.body.adverseMedia.status, 'FAILED', 'a failed search is never shown as clear');
  } finally { setNewsSearchForTests(null); setAiClientForTests(null); delete process.env.SERPER_API_KEY; }
  assert.equal(isoFromSerperDate('Mar 5, 2021'), '2021-03-05');
  assert.equal(isoFromSerperDate('3 days ago', new Date('2026-12-17T10:00:00Z')), '2026-12-14');
  assert.equal(isoFromSerperDate('nonsense'), '');
});

test('W13 Company structure: full chart with marked empty boxes for missing information; share counts become percentages in code', () => {
  const full = buildStructure({ companyName: 'Synthetic Trading LLC', jurisdiction: 'United Arab Emirates',
    owners: [{ name: 'Olga Owner', percent: 60, kind: 'person', nationality: 'Russia' }, { name: 'Holdco Limited', percent: 40, kind: 'company' }],
    officers: [{ name: 'Dan Director', role: 'Director' }], links: [{ owner: 'Pavel Partner', owned: 'Holdco Limited', percent: 100 }] });
  const root = full.nodes.find((n) => n.parentId === null)!;
  assert.equal(root.name, 'Synthetic Trading LLC', 'the company is the single box at the top');
  assert.equal(full.nodes.filter((n) => n.parentId === null).length, 1);
  assert.equal(full.nodes.filter((n) => n.kind === 'placeholder').length, 0, 'nothing is missing, so no empty boxes');
  const pavel = full.nodes.find((n) => n.name === 'Pavel Partner')!;
  const holdco = full.nodes.find((n) => n.name === 'Holdco Limited')!;
  assert.equal(pavel.parentId, holdco.id, "a shareholder's owner hangs below that shareholder");
  assert.equal(holdco.parentId, root.id);
  assert.equal(holdco.percent, '40', 'every ownership box carries its percentage');
  assert.equal(full.nodes.find((n) => n.name === 'Olga Owner')!.percent, '60');
  assert.match(pavel.detail, /Effective 40%/, 'effective ownership is multiplied along the chain');
  assert.match(pavel.role, /UBO/, 'a person with 25% or more is marked UBO');
  assert.equal(full.nodes.find((n) => n.name === 'Dan Director')!.edge, 'management');
  const lay = layoutTree(full.nodes);
  const y = (name: string) => lay.placed.find((n) => n.name === name)!.y;
  assert.ok(y('Synthetic Trading LLC') < y('Olga Owner') && y('Olga Owner') < y('Pavel Partner'), 'the company is at the top, its owners below it, their owners below those');
  const xs = lay.placed.map((n) => n.x);
  assert.ok(Math.min(...xs) >= 0 && Math.max(...xs) + 190 <= lay.width, 'every box sits inside the drawing');

  const empty = buildStructure({ companyName: '', owners: [], officers: [], links: [] });
  const ph = empty.nodes.filter((n) => n.kind === 'placeholder');
  assert.equal(ph.length, 2, 'unknown owners and unknown directors both get an empty box');
  assert.ok(ph.every((n) => /Upload/.test(n.detail)), 'each empty box says to upload documents');
  assert.ok(empty.missing.length >= 3 && /not available/i.test(empty.nodes[0].name));

  const partial = buildStructure({ companyName: 'Part Co', owners: [{ name: 'Sam Seventy', percent: 70, kind: 'person' }], officers: [{ name: 'Dee Director', role: 'Director' }], links: [] });
  assert.ok(partial.nodes.some((n) => n.kind === 'placeholder' && /30%/.test(n.name)), 'the 30% not accounted for gets an empty box');
  const corp = buildStructure({ companyName: 'Sub Co', owners: [{ name: 'Parent Holdings Ltd', percent: 100, kind: 'company' }], officers: [{ name: 'X', role: 'Director' }], links: [] });
  const parent = corp.nodes.find((n) => n.name === 'Parent Holdings Ltd')!;
  assert.ok(corp.nodes.some((n) => n.kind === 'placeholder' && /Owners of Parent Holdings Ltd/.test(n.name) && n.parentId === parent.id), 'a holding company with no known owners gets an empty box below it');

  const doc = validateExtraction('cert.pdf', { documentType: 'register_of_members', totalShares: 1000, owners: [{ name: 'Sam', kind: 'person', shares: 250 }, { name: 'Band Co', kind: 'company', percentText: '75% or more' }], officers: [{ name: 'Dee', kind: 'person', role: 'director' }] });
  assert.equal(doc.owners[0].percent, 25, 'percent is calculated from the share counts by code');
  assert.match(doc.owners[0].warnings.join(' '), /Calculated from 250 of 1000/);
  assert.equal(doc.owners[1].percent, null);
  assert.equal(doc.owners[1].percentText, '75% or more');
  assert.equal(doc.officers[0].role, 'Director');
  const merged = mergeDocuments([doc, validateExtraction('inc.pdf', { owners: [{ name: 'sam', percent: 25, roles: ['UBO'] }] })]);
  assert.equal(merged.owners.length, 2, 'the same person in two documents is one owner');
  assert.ok(merged.owners.find((o) => o.name === 'Sam')!.roles.includes('UBO'));
});

test('W14 Document Reader: an individual gets no owners; a company does, with officers, a structure and a PDF', async () => {
  process.env.ANTHROPIC_API_KEY = 'test-key-not-real';
  const company = JSON.stringify({ documentType: 'certificate_of_incumbency', fields: { companyName: { value: 'Synthetic Trading LLC', confidence: 0.95, evidence: 'x' }, jurisdiction: { value: 'British Virgin Islands', confidence: 0.9, evidence: 'x' } },
    owners: [{ name: 'Olga Owner', kind: 'person', percent: 60, nationality: 'Russian' }], officers: [{ name: 'Dan Director', kind: 'person', role: 'Director' }], links: [{ owner: 'Olga Owner', owned: 'Synthetic Trading LLC', percent: 60 }] });
  setAiClientForTests(async () => ({ model: 'fake', searched: false, text: company }));
  const send = async (type: string) => { const form = new FormData(); form.append('subjectType', type); form.append('files', new Blob([PDF], { type: 'application/pdf' }), 'inc.pdf'); return maker.client.req('POST', '/firm/doc-reader/extract', form); };
  try {
    const ind = await send('INDIVIDUAL');
    assert.equal(ind.status, 200, JSON.stringify(ind.body));
    assert.deepEqual([ind.body.owners.length, ind.body.officers.length, ind.body.links.length], [0, 0, 0], 'owners are not returned for an individual');
    assert.ok(!ind.body.fields.some((f: any) => f.key === 'companyName'), 'company fields are not returned for an individual');
    const co = await send('COMPANY');
    assert.equal(co.body.owners.length, 1);
    assert.equal(co.body.officers[0].role, 'Director');
    assert.equal(co.body.hasCorporateDocs, true);
    const st = await maker.client.post('/firm/doc-reader/structure', { companyName: 'Synthetic Trading LLC', owners: co.body.owners, officers: co.body.officers, links: co.body.links });
    assert.equal(st.status, 200, JSON.stringify(st.body));
    assert.ok(st.body.nodes.some((n: any) => n.kind === 'placeholder' && /40%/.test(n.name)), 'the remaining 40% is shown as an empty box');
    const pdf = await maker.client.post('/firm/doc-reader/pdf', { fields: [], owners: co.body.owners, links: co.body.links, sources: ['inc.pdf'], structureNodes: st.body.nodes, structureMissing: st.body.missing, companyName: 'Synthetic Trading LLC', officers: co.body.officers });
    assert.equal(pdf.status, 200);
    assert.equal(pdf.body.subarray(0, 5).toString(), '%PDF-');
  } finally { setAiClientForTests(null); delete process.env.ANTHROPIC_API_KEY; }
});

test('W15 Watchlist numbers WL00001, WL00002 per firm, never reused; adverse media has no decision route; the stand-alone PDF builds', async () => {
  const a = await officer.client.post('/firm/watchlist', { category: 'Sanctions Concerns', name: 'Numbered One', restriction: 'RESTRICTED', reason: 'Test reason one' });
  const b = await officer.client.post('/firm/watchlist', { category: 'Sanctions Concerns', name: 'Numbered Two', restriction: 'PROHIBITED', reason: 'Test reason two' });
  assert.equal(a.status, 201, JSON.stringify(a.body));
  await approveWatch(a.body.id); await approveWatch(b.body.id);
  const na = a.body.number as string, nb = b.body.number as string;
  assert.match(na, /^WL\d{5}$/);
  assert.equal(Number(nb.slice(2)), Number(na.slice(2)) + 1);
  const list = await officer.client.get('/firm/watchlist?q=' + na);
  assert.ok(list.body.items.some((i: any) => i.number === na), 'the list can be searched by number');
  const s = await maker.client.post('/firm/sanctions/screen', { name: 'Numbered One' });
  assert.equal(s.body.hits.find((h: any) => h.source === 'INTERNAL').ref, na, 'a watchlist hit shows the entry number');
  const pdf = await maker.client.get(`/firm/sanctions/screenings/${s.body.id}/report.pdf`);
  assert.equal(pdf.status, 200);
  assert.equal(pdf.body.subarray(0, 5).toString(), '%PDF-');
});

test('W08 Report filters: nationality, residence status, occupation, income type, customer type, with options taken from the data', async () => {
  const a = await draftCase(maker, 'Filter Fay', { identity: { nationality: 'GB', country_of_residence: 'AE' }, funds: { occupation: 'Architect', income_type: 'salaried' } });
  const b = await draftCase(maker, 'Filter Pete', { identity: { nationality: 'PK', country_of_residence: 'GB' }, funds: { occupation: 'Trader', income_type: 'self_employed' } });
  assert.equal(a.status, 200); assert.equal(b.status, 200);
  const rows = async (qs: string) => ((await officer.client.get(`/firm/reports/customers${qs}`)).body.rows as any[]).map((x) => x.name);
  assert.ok((await rows('')).includes('Filter Pete'));
  assert.deepEqual((await rows('?nationality=PK')).filter((n) => n.startsWith('Filter')), ['Filter Pete']);
  assert.deepEqual((await rows('?residenceStatus=UAE_RESIDENT')).filter((n) => n.startsWith('Filter')), ['Filter Fay']);
  assert.deepEqual((await rows('?residenceStatus=NON_RESIDENT')).filter((n) => n.startsWith('Filter')), ['Filter Pete']);
  assert.deepEqual((await rows('?occupation=archi')).filter((n) => n.startsWith('Filter')), ['Filter Fay']);
  assert.deepEqual((await rows('?incomeType=self_employed')).filter((n) => n.startsWith('Filter')), ['Filter Pete']);
  assert.deepEqual((await rows('?type=COMPANY')).filter((n) => n.startsWith('Filter')), []);
  assert.deepEqual((await rows('?risk=NOT_ASSESSED&nationality=GB')).filter((n) => n.startsWith('Filter')), ['Filter Fay']);
  assert.equal((await officer.client.get('/firm/reports/customers?nationality=gbr')).status, 400, 'a bad country code is refused');
  const opts = (await officer.client.get('/firm/reports/filter-options')).body;
  assert.ok(opts.nationalities.some((n: any) => n.code === 'PK' && n.name === 'Pakistan'));
  assert.ok(opts.occupations.includes('Trader'));
  const xlsx = await officer.client.get('/firm/reports/customers.xlsx?nationality=PK');
  assert.equal(xlsx.status, 200);
  const pdf = await officer.client.get('/firm/reports/customers.pdf?residenceStatus=NON_RESIDENT');
  assert.equal(pdf.status, 200);
});

test('W09 The master creates an organisation with its admin and a user allowance; the admin cannot go beyond it', async () => {
  const o = await master.post('/master/organizations', { name: 'Capped Firm (SYNTHETIC)', sector: 'REAL_ESTATE', jurisdiction: 'UAE_MAINLAND', maxUsers: 2, adminEmail: 'admin@capped.test', adminName: 'Cap Admin' });
  assert.equal(o.status, 201, JSON.stringify(o.body));
  assert.equal(o.body.maxUsers, 2);
  assert.ok(o.body.admin.temporaryPassword);
  const admin = app.client();
  await admin.login('admin@capped.test', o.body.admin.temporaryPassword);
  assert.equal((await admin.post('/auth/change-password', { currentPassword: o.body.admin.temporaryPassword, newPassword: 'Capped-Admin-Pass-7391' })).status, 204);
  assert.deepEqual((await admin.get('/firm/admin/user-allowance')).body, { maxUsers: 2, used: 1 });
  assert.equal((await admin.post('/firm/admin/users', { email: 'u1@capped.test', displayName: 'U1', roles: ['CDD_MAKER'] })).status, 201);
  const over = await admin.post('/firm/admin/users', { email: 'u2@capped.test', displayName: 'U2', roles: ['CDD_MAKER'] });
  assert.equal(over.status, 409, JSON.stringify(over.body));
  assert.equal(over.body.error?.code ?? over.body.code, 'USER_LIMIT_REACHED');
  assert.equal((await master.req('PATCH', `/master/organizations/${o.body.id}`, { maxUsers: 1 })).status, 400, 'cannot set the limit below the users already active');
  assert.equal((await master.req('PATCH', `/master/organizations/${o.body.id}`, { maxUsers: 5 })).status, 200);
  assert.equal((await admin.post('/firm/admin/users', { email: 'u2@capped.test', displayName: 'U2', roles: ['CDD_MAKER'] })).status, 201, 'raised limit works');
  assert.equal((await master.post('/master/organizations', { name: 'Bad Cap', sector: 'REAL_ESTATE', jurisdiction: 'UAE_MAINLAND', maxUsers: 0 })).status, 400);
});

test('W10 Basel AML Index: scores are grouped Lower < 4.53, Medium 4.53 to 5.90, Higher > 5.90; the score is shown with the rating', async () => {
  assert.equal(ratingFromBaselScore(4.52), 'LOW');
  assert.equal(ratingFromBaselScore(4.53), 'MEDIUM');
  assert.equal(ratingFromBaselScore(5.9), 'MEDIUM');
  assert.equal(ratingFromBaselScore(5.91), 'HIGH');
  const { COUNTRY_CODES } = await import('../src/modules/m01-cdd/template.ts');
  const others = COUNTRY_CODES.filter((c: string) => !['GB', 'IN', 'AE'].includes(c)).slice(0, 80);
  const csv = `country,score\nGB,6.5\nIndia,5.2\nAE,3.1\n${others.map((c: string, i: number) => `${c},${(2 + (i % 40) / 10).toFixed(2)}`).join('\n')}\n`;
  const form = new FormData();
  form.set('file', new Blob([csv]), 'basel.csv');
  const up = await master.req('POST', '/master/country-risk/upload', form);
  assert.equal(up.status, 200, JSON.stringify(up.body));
  const st = (await master.get('/master/country-risk')).body;
  assert.match(st.source, /Basel AML Index/);
  const c = await draftCase(maker, 'Basel Bea', { identity: { nationality: 'GB', country_of_residence: 'GB' } });
  assert.equal(c.status, 200);
  const a = (await maker.client.post(`/firm/risk/customers/${c.id}/assess`)).body;
  assert.equal(a.overall, 'HIGH');
  assert.match(JSON.stringify(a), /Basel AML Index score 6\.50 of 10/);
});

test('W11 A maker can change a true / false match while the case is a draft or was returned; after submission it is locked; history is kept', async () => {
  const c = await draftCase(maker, 'Zaltorin Testwatch', { identity: { passport_number: 'ZZ-998877' } });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  const r = await maker.client.post('/firm/sanctions/screen-customer', { customerId: c.id });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.canAmend, true, 'a draft case: the maker may change decisions');
  const hit = r.body.hits.find((h: any) => h.source === 'INTERNAL');
  assert.ok(hit);
  const first = await maker.client.post(`/firm/sanctions/hits/${hit.id}/decision`, { decision: 'FALSE_MATCH', reason: 'First view: different person' });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal((await maker.client.post(`/firm/sanctions/hits/${hit.id}/decision`, { decision: 'FALSE_MATCH', reason: 'Same again' })).status, 409, 'changing to the same decision is refused');
  const changed = await maker.client.post(`/firm/sanctions/hits/${hit.id}/decision`, { decision: 'TRUE_MATCH', reason: 'Second view: passport number is identical' });
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  const h2 = changed.body.hits.find((h: any) => h.id === hit.id);
  assert.equal(h2.decision.decision, 'TRUE_MATCH');
  assert.equal(h2.history.length, 1);
  assert.equal(h2.history[0].decision, 'FALSE_MATCH', 'the earlier decision stays on record');
  assert.equal(changed.body.status, 'TRUE_MATCH', 'the screening status follows the current decision');
  assert.equal((await maker.client.post(`/firm/sanctions/hits/${hit.id}/decision`, { decision: 'FALSE_MATCH', reason: '' })).status, 400, 'a reason is needed for a change too');
  assert.equal((await officer.client.post(`/firm/sanctions/hits/${hit.id}/decision`, { decision: 'FALSE_MATCH', reason: 'officer tries' })).status, 409, 'only the maker can change it');
  assert.ok(all(app.db, "SELECT 1 FROM audit_events WHERE action = 'SANCTIONS_DECISION_AMENDED'").length >= 1);
  assert.throws(() => app.db.exec("UPDATE m02_decisions SET decision = 'FALSE_MATCH'"), /immutable/, 'rows are never overwritten');
  // Submitted: locked.
  const files = await maker.client.upload(`/firm/cdd/${c.id}/documents`, { categoryId: 'customer' }, 'passport.pdf', PDF);
  assert.equal(files.status, 201, JSON.stringify(files.body));
  const sub = await maker.client.post(`/firm/cdd/${c.id}/submit`, { expectedRowVersion: files.body.customer.rowVersion });
  assert.equal(sub.status, 200, JSON.stringify(sub.body));
  {
    const after = (await maker.client.get(`/firm/sanctions/screenings/${r.body.id}`)).body;
    assert.equal(after.canAmend, false, 'submitted: no longer changeable');
    assert.equal((await maker.client.post(`/firm/sanctions/hits/${hit.id}/decision`, { decision: 'FALSE_MATCH', reason: 'too late' })).status, 409);
  }
});

test('W12 Queues: a maker sees only the cases in their hands; an approver only the cases waiting for them; finished cases are in the dashboard list', async () => {
  const mine = await draftCase(maker, 'Queue Quinn');
  const q = (await maker.client.get('/firm/cdd/queue')).body;
  assert.equal(q.isMaker, true);
  assert.ok(q.maker.some((x: any) => x.id === mine.id));
  assert.ok(q.maker.every((x: any) => ['DRAFT', 'AMENDMENT_DRAFT', 'RETURNED_FOR_AMENDMENT'].includes(x.status)), 'nothing submitted or finished in the maker queue');
  assert.deepEqual(q.approvals, []);
  const oq = (await officer.client.get('/firm/cdd/queue')).body;
  assert.equal(oq.isMaker, false);
  assert.equal(oq.isApprover, true);
  assert.deepEqual(oq.maker, []);
  assert.ok(!oq.approvals.some((x: any) => x.id === mine.id), 'a draft is not waiting for approval');
  const aq = (await auditor.client.get('/firm/cdd/queue')).body;
  assert.deepEqual([aq.isMaker, aq.isApprover], [false, false]);
  assert.ok((await maker.client.get('/firm/cdd')).body.items.some((x: any) => x.id === mine.id), 'the dashboard list still shows every case');
});
