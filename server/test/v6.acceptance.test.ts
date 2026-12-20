/**
 * Acceptance tests, through the real HTTP API: uploading several documents at once, accepted formats and size limits, passport-only reads, English-only names, and the income calculation.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { all, one } from '../src/platform/db.ts';
import { DEMO_COMPANY, DEMO_INDIVIDUAL } from '../scripts/demo-templates.ts';
import { setAiClientForTests } from '../src/platform/ai.ts';
import { Client, bootstrapMaster, onboardUser, startApp } from './helpers.ts';

type App = Awaited<ReturnType<typeof startApp>>;
type User = Awaited<ReturnType<typeof onboardUser>>;
let app: App;
let maker: User, checker: User, officer: User, auditor: User;

before(async () => {
  process.env.ANTHROPIC_API_KEY = 'test-key-not-real';
  app = await startApp();
  const creds = bootstrapMaster(app.db);
  const master: Client = app.client();
  await master.login(creds.email, creds.password);
  const org = await master.post('/master/organizations', { name: 'V6 Firm', sector: 'REAL_ESTATE', jurisdiction: 'UAE_MAINLAND', enableCdd: true });
  const orgId = org.body.id;
  for (const [type, def] of [['INDIVIDUAL', DEMO_INDIVIDUAL], ['COMPANY', DEMO_COMPANY]] as const) {
    const t = await master.post(`/master/organizations/${orgId}/cdd-templates`, { customerType: type, name: `${type} v6` });
    const saved = await master.req('PUT', `/master/organizations/${orgId}/cdd-templates/${t.body.id}/draft`, { definition: def, expectedDraftRev: t.body.draftRev });
    assert.equal((await master.post(`/master/organizations/${orgId}/cdd-templates/${t.body.id}/publish`, { expectedDraftRev: saved.body.draftRev })).status, 200);
  }
  for (const m of ['M02', 'M03', 'M15']) assert.equal((await master.req('PUT', `/master/organizations/${orgId}/entitlements/${m}`, { enabled: true })).status, 200);
  maker = await onboardUser(app, master, orgId, 'maker@v6.test', ['CDD_MAKER']);
  checker = await onboardUser(app, master, orgId, 'checker@v6.test', ['CDD_CHECKER']);
  officer = await onboardUser(app, master, orgId, 'officer@v6.test', ['COMPLIANCE_OFFICER']);
  auditor = await onboardUser(app, master, orgId, 'auditor@v6.test', ['READ_ONLY_AUDITOR']);
});
after(async () => { setAiClientForTests(null); delete process.env.ANTHROPIC_API_KEY; await app.stop(); });


const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]);
const OLE = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(16)]);

test('AA01 Several documents go in together under Customer or Related Party; Word and Excel files are accepted', async () => {
  const c = await maker.client.post('/firm/cdd', { customerType: 'INDIVIDUAL' });
  const url = `/firm/cdd/${c.body.customer.id}/documents`;
  const r = await maker.client.uploadMany(url, { categoryId: 'customer' }, [{ name: 'a.pdf', content: PDF }, { name: 'b.png', content: PNG }, { name: 'c.doc', content: OLE }, { name: 'd.xls', content: OLE }]);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.documents.length, 4);
  const rp = await maker.client.uploadMany(url, { categoryId: 'related_party' }, [{ name: 'p.pdf', content: PDF }]);
  assert.equal(rp.status, 201);
  assert.equal(rp.body.documents.length, 5, 'there is no overall limit on the number of documents');
});

test('AA02 At most 10 files at a time, 10 MB each, and a bad file stops the whole upload', async () => {
  const c = await maker.client.post('/firm/cdd', { customerType: 'INDIVIDUAL' });
  const url = `/firm/cdd/${c.body.customer.id}/documents`;
  const eleven = Array.from({ length: 11 }, (_, i) => ({ name: `f${i}.pdf`, content: PDF }));
  assert.equal((await maker.client.uploadMany(url, { categoryId: 'customer' }, eleven)).status, 400, 'eleven files are refused');
  const ten = Array.from({ length: 10 }, (_, i) => ({ name: `f${i}.pdf`, content: PDF }));
  assert.equal((await maker.client.uploadMany(url, { categoryId: 'customer' }, ten)).status, 201, 'ten files are accepted');
  const big = Buffer.concat([PDF, Buffer.alloc(10 * 1024 * 1024)]);
  assert.equal((await maker.client.uploadMany(url, { categoryId: 'customer' }, [{ name: 'big.pdf', content: big }])).status, 413, 'a file over 10 MB is refused');
  const before = (await maker.client.get(`/firm/cdd/${c.body.customer.id}`)).body.documents.length;
  const mixed = await maker.client.uploadMany(url, { categoryId: 'customer' }, [{ name: 'ok.pdf', content: PDF }, { name: 'fake.pdf', content: Buffer.from('MZ not a pdf') }]);
  assert.equal(mixed.status, 415);
  assert.equal((await maker.client.get(`/firm/cdd/${c.body.customer.id}`)).body.documents.length, before, 'nothing was attached when one file was bad');
  assert.equal((await maker.client.uploadMany(url, { categoryId: 'customer' }, [{ name: 'x.html', content: PDF }])).status, 415, 'html is not accepted');
});

test('AA03 A passport gives passport details only (never a national ID) and names are kept in English letters', async () => {
  const c = await maker.client.post('/firm/cdd', { customerType: 'INDIVIDUAL' });
  const id = c.body.customer.id;
  await maker.client.upload(`/firm/cdd/${id}/documents`, { categoryId: 'customer' }, 'passport.pdf', PDF);
  setAiClientForTests(async () => ({ model: 'fake', searched: false, text: JSON.stringify({
    documentType: 'passport',
    fields: {
      fullName: { value: 'محمد Ahmed Khan', confidence: 0.9, evidence: '' }, passportNumber: { value: 'P1234567', confidence: 0.9, evidence: '' },
      nationalIdNumber: { value: '784-1985-1234567-1', confidence: 0.9, evidence: '' }, nationalIdExpiryDate: { value: '2030-01-01', confidence: 0.9, evidence: '' },
    }, owners: [], links: [], mrz: [] }) }));
  const r = await maker.client.post(`/firm/cdd/${id}/autofill`, {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const by = (f: string) => r.body.suggestions.find((s: any) => s.fieldId === f);
  assert.equal(by('passport_number').value, 'P1234567');
  assert.equal(by('national_id_number'), undefined);
  assert.equal(by('national_id_expiry_date'), undefined);
  assert.ok(/^[\x20-\x7e]+$/.test(by('full_name').value), `the name is in English letters: ${by('full_name').value}`);
  assert.ok(by('full_name').value.includes('Ahmed Khan'));
});

test('AA04 Annual income is monthly salary x 12 plus the additional sources; the additional sources are optional', async () => {
  const c = await maker.client.post('/firm/cdd', { customerType: 'INDIVIDUAL' });
  const r = await maker.client.req('PATCH', `/firm/cdd/${c.body.customer.id}/draft`, { answers: { funds: { annual_income_currency: 'AED', monthly_salary: 10000 }, income_sources: [] }, expectedRowVersion: c.body.customer.rowVersion });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.revision.answers.income_total.annual_income, 120000);
  const withMore = await maker.client.req('PATCH', `/firm/cdd/${c.body.customer.id}/draft`, { answers: { funds: { annual_income_currency: 'AED', monthly_salary: 10000 }, income_sources: [{ _id: 'x', income_source: 'investment', income_amount: 5000.5 }] }, expectedRowVersion: r.body.customer.rowVersion });
  assert.equal(withMore.body.revision.answers.income_total.annual_income, 125000.5);
  const def = DEMO_INDIVIDUAL.sections.find((s) => s.id === 'income_sources')!;
  assert.equal(def.minItems, 0, 'the section is not mandatory');
  assert.equal(DEMO_INDIVIDUAL.sections.find((s) => s.id === 'relationship')!.fields.some((f) => f.id === 'deal_value'), false, 'the value of the dealing is no longer asked');
});

test('AA05 The signed-in firm has a currency (used to start the income currency) and both forms ask for the reason for onboarding', async () => {
  const me = (await maker.client.get('/auth/me')).body;
  assert.equal(me.user?.firmCurrency ?? me.firmCurrency, 'AED');
  for (const def of [DEMO_INDIVIDUAL, DEMO_COMPANY]) {
    const f = def.sections.flatMap((s) => s.fields).find((x) => x.id === 'business_sector');
    assert.equal(f?.label, 'Reason for onboarding');
  }
});
