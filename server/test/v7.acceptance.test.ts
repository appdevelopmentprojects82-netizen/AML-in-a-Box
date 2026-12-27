/**
 * Platform 0.11 acceptance tests, through the real HTTP API: the internal watchlist database (listing categories, removal and
 * amendment by maker and checker, suspension instead of deletion, Excel export), Run Dedupe merging a case under an existing
 * customer number, and the firm's risk appetite used by risk assessments and screening.
 * Synthetic data only; no network and no AI.
 */
import { modernise } from './cdd-answers.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { DEMO_INDIVIDUAL } from '../scripts/demo-templates.ts';
import { Client, PDF, bootstrapMaster, onboardUser, startApp } from './helpers.ts';

type App = Awaited<ReturnType<typeof startApp>>;
type User = Awaited<ReturnType<typeof onboardUser>>;
let app: App;
let master: Client;
let orgA: string;
let maker: User, checker: User, officer: User, admin: User, bhead: User;
const MODULES = ['M02', 'M03', 'M04', 'M15'];

before(async () => {
  app = await startApp();
  const creds = bootstrapMaster(app.db);
  master = app.client();
  await master.login(creds.email, creds.password);
  const org = await master.post('/master/organizations', { name: 'V7 Firm', sector: 'REAL_ESTATE', jurisdiction: 'UAE_MAINLAND', enableCdd: true });
  orgA = org.body.id;
  const t = await master.post(`/master/organizations/${orgA}/cdd-templates`, { customerType: 'INDIVIDUAL', name: 'Individual v7' });
  const saved = await master.req('PUT', `/master/organizations/${orgA}/cdd-templates/${t.body.id}/draft`, { definition: DEMO_INDIVIDUAL, expectedDraftRev: t.body.draftRev });
  assert.equal((await master.post(`/master/organizations/${orgA}/cdd-templates/${t.body.id}/publish`, { expectedDraftRev: saved.body.draftRev })).status, 200);
  for (const m of MODULES) assert.equal((await master.req('PUT', `/master/organizations/${orgA}/entitlements/${m}`, { enabled: true })).status, 200);
  maker = await onboardUser(app, master, orgA, 'maker@v7.test', ['CDD_MAKER']);
  checker = await onboardUser(app, master, orgA, 'checker@v7.test', ['CDD_CHECKER']);
  officer = await onboardUser(app, master, orgA, 'officer@v7.test', ['COMPLIANCE_OFFICER']);
  admin = await onboardUser(app, master, orgA, 'admin@v7.test', ['FIRM_ADMIN']);
  bhead = await onboardUser(app, master, orgA, 'bhead@v7.test', ['BUSINESS_HEAD']);
});
after(async () => { await app.stop(); });

const answersFor = (name: string, nationality = 'GB', passport = 'X1234567') => modernise({
  business: { business_sector: 'real_estate', re_transaction: 'purchase', re_property_type: 'residential' },
  identity: { full_name: name, date_of_birth: '1985-03-12', nationality, country_of_residence: 'AE', passport_number: passport, address_line1: 'Synthetic Street 1', city: 'Dubai', address_country: 'AE' },
  funds: { occupation: 'Engineer', income_type: 'salaried', annual_income_currency: 'AED', estimated_wealth: 1000000, source_of_wealth: 'Savings' },
  income_sources: [{ _id: 'inc1', income_source: 'business', income_amount: 120000 }],
  relationship: { purpose: 'Buy a flat', payment_mode: 'bank_transfer', currency: 'AED', sanctioned_region: false },
  risk_questions: { sanctioned_flows: false, cash_use: false, pep_declared: false },
});
async function draft(m: User, name: string, nationality = 'GB', passport = 'X1234567') {
  const created = await m.client.post('/firm/cdd', { customerType: 'INDIVIDUAL' });
  const id = created.body.customer.id as string;
  const d = await m.client.req('PATCH', `/firm/cdd/${id}/draft`, { answers: answersFor(name, nationality, passport), expectedRowVersion: created.body.customer.rowVersion });
  assert.equal(d.status, 200, JSON.stringify(d.body));
  return { id, number: created.body.customer.customerNumber as string, rowVersion: d.body.customer.rowVersion as number };
}
async function approved(name: string, passport: string) {
  const c = await draft(maker, name, 'GB', passport);
  const files = await maker.client.upload(`/firm/cdd/${c.id}/documents`, { categoryId: 'customer' }, 'passport.pdf', PDF);
  const sub = await maker.client.post(`/firm/cdd/${c.id}/submit`, { expectedRowVersion: files.body.customer.rowVersion });
  assert.equal(sub.status, 200, JSON.stringify(sub.body));
  // With risk routing the approval level can be a Compliance Officer or Business Head; whoever is asked opens the document first.
  for (const approver of [checker, officer, bhead, checker, officer, bhead]) {
    await approver.client.get(`/firm/cdd/${c.id}/documents/${files.body.documents[0].id}/content`);
    const ap = await approver.client.post(`/firm/cdd/${c.id}/approve`, { revisionId: sub.body.revision.id });
    if (ap.status === 200 && (await maker.client.get(`/firm/cdd/${c.id}`)).body.customer.status === 'APPROVED') break;
  }
  assert.equal((await maker.client.get(`/firm/cdd/${c.id}`)).body.customer.status, 'APPROVED');
  return c;
}

const listing = (name: string, over: Record<string, unknown> = {}) => ({ name, restriction: 'PROHIBITED', category: 'Fraud Concerns', reason: 'Convicted of fraud', passportNo: 'WLPASS9911', ...over });

test('AB01 Internal watchlist: the listing category is mandatory; an entry is searched only once a checker approves it', async () => {
  const bad = await maker.client.post('/firm/watchlist', listing('Mala Fide', { category: undefined }));
  assert.equal(bad.status, 400);
  assert.equal((await maker.client.post('/firm/watchlist', listing('Mala Fide', { category: 'Not a category' }))).status, 400);
  const ok = await maker.client.post('/firm/watchlist', listing('Mala Fide'));
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.category, 'Fraud Concerns');
  assert.match(ok.body.number, /^WL\d{5}$/);
  const other = await maker.client.post('/firm/watchlist', listing('Otto Other', { passportNo: 'WLPASS2222', category: 'Pending Dues', restriction: 'RESTRICTED' }));
  assert.equal(other.status, 201);
  for (const e of [ok.body, other.body]) assert.equal((await checker.client.post(`/firm/watchlist/${e.id}/decide`, { decision: 'APPROVE' })).status, 200);
  const scr = await officer.client.post('/firm/sanctions/screen', { name: 'Mala Fide' });
  assert.equal(scr.status, 201, JSON.stringify(scr.body));
  assert.ok(scr.body.hits.some((h: any) => h.source === 'INTERNAL'), 'an approved entry is screened');
});

test('AB02 Amendment and removal go to a checker; an approved removal suspends the entry instead of deleting it', async () => {
  const db = (await officer.client.get('/firm/watchlist')).body;
  assert.equal(db.canAmend, true);
  const entry = db.items.find((i: any) => i.name === 'Mala Fide');
  // Amendment: nothing changes until a checker approves.
  const am = await maker.client.post(`/firm/watchlist/${entry.id}/amendment`, { ...listing('Mala Fide'), reason: 'Convicted of fraud and money laundering', amendmentReason: 'Court record updated' });
  assert.equal(am.status, 201, JSON.stringify(am.body));
  assert.equal((await maker.client.post(`/firm/watchlist/${entry.id}/amendment`, { ...listing('Mala Fide'), amendmentReason: 'again' })).status, 409, 'one request at a time');
  assert.equal((await officer.client.get('/firm/watchlist')).body.items.find((i: any) => i.id === entry.id).reason, 'Convicted of fraud');
  assert.equal((await maker.client.post(`/firm/watchlist/requests/${am.body.requestId}/decide`, { decision: 'APPROVE' })).status, 403, 'a maker cannot decide');
  const queue = (await checker.client.get('/firm/watchlist/queue')).body;
  assert.equal(queue.requests.length, 1, 'the request is in the checker queue');
  assert.equal((await maker.client.get('/firm/watchlist/queue')).body.requests.length, 0, 'not in the maker queue');
  assert.equal((await checker.client.post(`/firm/watchlist/requests/${am.body.requestId}/decide`, { decision: 'APPROVE' })).status, 200);
  assert.equal((await officer.client.get('/firm/watchlist')).body.items.find((i: any) => i.id === entry.id).reason, 'Convicted of fraud and money laundering');

  // Removal: asked for with the details of the customer and a reason.
  assert.equal((await maker.client.post('/firm/watchlist/removals', { name: 'Mala Fide' })).status, 400, 'a reason is needed');
  assert.equal((await maker.client.post('/firm/watchlist/removals', { name: 'Nobody Known', reason: 'x y z' })).status, 400, 'the entry must exist');
  const rm = await maker.client.post('/firm/watchlist/removals', { name: 'Mala Fide', passportNo: 'WLPASS9911', reason: 'Conviction was overturned on appeal' });
  assert.equal(rm.status, 201, JSON.stringify(rm.body));
  assert.equal((await officer.client.post(`/firm/watchlist/requests/${rm.body.requestId}/decide`, { decision: 'REJECT' })).status, 400, 'a rejection needs a reason');
  assert.equal((await checker.client.post(`/firm/watchlist/requests/${rm.body.requestId}/decide`, { decision: 'APPROVE' })).status, 200);
  const after = (await officer.client.get('/firm/watchlist')).body.items.find((i: any) => i.id === entry.id);
  assert.equal(after.status, 'SUSPENDED', 'kept in the database');
  assert.equal(after.suspensionReason, 'Conviction was overturned on appeal');
  const scr = await officer.client.post('/firm/sanctions/screen', { name: 'Mala Fide' });
  assert.equal(scr.status, 201);
  assert.ok(!scr.body.hits.some((h: any) => h.source === 'INTERNAL' && /Mala/.test(h.entry.primaryName)), 'a suspended entry is not screened');
  assert.equal((await maker.client.post(`/firm/watchlist/${entry.id}/amendment`, { ...listing('Mala Fide'), amendmentReason: 'late' })).status, 409, 'a suspended entry cannot be amended');
  // Search finds it with its status; the database exports to Excel with every status.
  const found = (await officer.client.get('/firm/watchlist?q=WL' + String(entry.number).slice(2))).body.items;
  assert.equal(found.length, 1);
  assert.equal((await officer.client.get('/firm/watchlist?status=SUSPENDED')).body.items.length, 1);
  const x = await officer.client.get('/firm/watchlist/export.xlsx');
  assert.equal(x.status, 200);
});

test('AB03 Run Dedupe merges a case under the customer number the firm already holds; 360 shows one customer', async () => {
  const first = await approved('Dee Dupe', 'PPDUP1234');
  const second = await draft(maker, 'D. Dupe', 'GB', 'ppdup 1234');
  const r = await maker.client.post(`/firm/cdd/${second.id}/dedupe`, {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.merged, true);
  assert.equal(r.body.cif, first.number);
  assert.equal(r.body.matches[0].strength, 'STRONG');
  assert.match(r.body.matches[0].reasons.join(' '), /passport/i);
  const d = (await maker.client.get(`/firm/cdd/${second.id}`)).body;
  assert.equal(d.customer.cifNumber, first.number, 'the CIF is shown on the case');
  const found = (await maker.client.get('/firm/db360/search?q=PPDUP1234')).body.items;
  assert.equal(found.length, 1, 'one customer, not two');
  assert.equal(found[0].customerNumber, first.number);
  const prof = (await maker.client.get(`/firm/db360/customers/${first.id}`)).body;
  assert.equal(prof.cif.cases.length, 2, 'both cases are held under the CIF');
  // A different person is not merged.
  const third = await draft(maker, 'Someone Else', 'GB', 'ZZ7777777');
  const r3 = await maker.client.post(`/firm/cdd/${third.id}/dedupe`, {});
  assert.equal(r3.body.merged, false);
  assert.equal((await checker.client.post(`/firm/cdd/${third.id}/dedupe`, {})).status, 403, 'only the maker');
});

test('AB04 Risk appetite: the Admin lists restricted and prohibited nationalities with a comment; assessments and screening use it', async () => {
  assert.equal((await maker.client.post('/firm/risk-appetite', { country: 'PK', level: 'PROHIBITED', comment: 'Policy 4.2' })).status, 403, 'only the firm Admin');
  assert.equal((await admin.client.post('/firm/risk-appetite', { country: 'PK', level: 'PROHIBITED', comment: '' })).status, 400, 'a comment is needed');
  assert.equal((await admin.client.post('/firm/risk-appetite', { country: 'XX', level: 'PROHIBITED', comment: 'Policy 4.2' })).status, 400);
  const ok = await admin.client.post('/firm/risk-appetite', { country: 'PK', level: 'PROHIBITED', comment: 'Policy 4.2: no onboarding of this nationality' });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal((await maker.client.get('/firm/risk-appetite')).body.items.length, 1);

  const c = await draft(maker, 'Pakistani Customer', 'PK', 'PKPASS12345');
  const a = await maker.client.post(`/firm/risk/customers/${c.id}/assess`, {});
  assert.equal(a.status === 200 || a.status === 201, true, JSON.stringify(a.body));
  const ov = JSON.stringify(a.body);
  assert.match(ov, /FIRM_APPETITE/);
  assert.match(ov, /Policy 4\.2/);
  assert.equal(a.body.overall, 'PROHIBITED', 'a prohibited nationality gives a Prohibited rating');
  const uk = await draft(maker, 'British Customer', 'GB', 'GBPASS12345');
  const a2 = await maker.client.post(`/firm/risk/customers/${uk.id}/assess`, {});
  assert.notEqual(a2.body.overall, 'PROHIBITED');

  const scr = await officer.client.post('/firm/sanctions/screen', { name: 'Some Pakistani', nationality: 'Pakistan' });
  assert.equal(scr.status, 201, JSON.stringify(scr.body));
  assert.equal(scr.body.appetite[0].country, 'PK', 'screening shows the firm\'s appetite note');
  assert.equal((await admin.client.req('DELETE', `/firm/risk-appetite/${ok.body.id}`)).status, 204);
  assert.equal((await maker.client.get('/firm/risk-appetite')).body.items.length, 0);
});

test('AB05 Phones: one primary number, and it is the one other modules read; uploads carry Upload 1, Upload 2 references with the values read from them', async () => {
  const c = await draft(maker, 'Phil Phones');
  const answers = { ...answersFor('Phil Phones'),
    phones: [{ _id: 'p1', phone_code: '44', phone_number: '7911123456', phone_primary: false }, { _id: 'p2', phone_code: '971', phone_number: '501234567', phone_primary: true }] };
  const cur = (await maker.client.get(`/firm/cdd/${c.id}`)).body;
  const two = await maker.client.req('PATCH', `/firm/cdd/${c.id}/draft`, { answers: { ...answers, phones: answers.phones.map((p: any) => ({ ...p, phone_primary: true })) }, expectedRowVersion: cur.customer.rowVersion });
  assert.equal(two.status, 422, 'two primary numbers are refused');
  assert.match(JSON.stringify(two.body), /Only one entry can be ticked/);
  const ok = await maker.client.req('PATCH', `/firm/cdd/${c.id}/draft`, { answers, expectedRowVersion: cur.customer.rowVersion });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const prof = (await maker.client.get(`/firm/db360/customers/${c.id}`)).body;
  assert.equal(prof.identity.data.PHONE, '+971501234567', 'the primary number is the one read');
  assert.deepEqual(prof.identity.all.phones, ['+971501234567', '+447911123456'], 'the primary number comes first');

  const u1 = await maker.client.upload(`/firm/cdd/${c.id}/documents`, { categoryId: 'customer' }, 'passport.pdf', PDF);
  const u2 = await maker.client.upload(`/firm/cdd/${c.id}/documents`, { categoryId: 'customer' }, 'visa.pdf', PDF);
  assert.equal(u2.status, 201, JSON.stringify(u2.body));
  const docs = (await maker.client.get(`/firm/cdd/${c.id}`)).body;
  assert.deepEqual(docs.documents.map((d: any) => [d.refLabel, d.fileName]), [['Upload 1', 'passport.pdf'], ['Upload 2', 'visa.pdf']]);
  const sources = { 'nationalities[nat1].passport_number': { docIds: [docs.documents[0].id], source: 'passport.pdf', confidence: 0.95, warnings: [], verified: false } };
  assert.equal((await checker.client.req('PUT', `/firm/cdd/${c.id}/field-sources`, { sources })).status, 403, 'only a maker can record where values came from');
  assert.equal((await maker.client.req('PUT', `/firm/cdd/${c.id}/field-sources`, { sources })).status, 200);
  const back = (await maker.client.get(`/firm/cdd/${c.id}`)).body;
  assert.deepEqual(back.fieldSources['nationalities[nat1].passport_number'].docIds, [docs.documents[0].id], 'the reference is kept with the case');
});
