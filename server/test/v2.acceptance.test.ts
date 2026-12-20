/**
 * Platform 0.8 acceptance tests, through the real HTTP API: the new CDD forms (sector, currency, document types, mandatory extra checks),
 * auto-fill from documents, the document reader, adverse media, 360 Database, goAML SAR/STR, policies, archive of rejected cases and
 * the country-risk table. The AI model is replaced by a fake that returns fixed, synthetic answers; no network is used.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { all, one } from '../src/platform/db.ts';
import { verifyAuditChain } from '../src/platform/audit.ts';
import { setAiClientForTests } from '../src/platform/ai.ts';
import { DEMO_COMPANY, DEMO_INDIVIDUAL } from '../scripts/demo-templates.ts';
import { Client, PDF, bootstrapMaster, onboardUser, startApp } from './helpers.ts';

type App = Awaited<ReturnType<typeof startApp>>;
type User = Awaited<ReturnType<typeof onboardUser>>;
let app: App;
let master: Client;
let orgA: string, orgB: string;
let maker: User, maker2: User, checker: User, officer: User, bhead: User, auditor: User, makerB: User, officerB: User;

const MODULES = ['M02', 'M03', 'M07', 'M09', 'M10', 'M13', 'M15', 'M16'];
async function setupOrg(name: string) {
  const org = await master.post('/master/organizations', { name, sector: 'REAL_ESTATE', jurisdiction: 'UAE_MAINLAND', enableCdd: true });
  const id = org.body.id as string;
  for (const [type, def] of [['INDIVIDUAL', DEMO_INDIVIDUAL], ['COMPANY', DEMO_COMPANY]] as const) {
    const t = await master.post(`/master/organizations/${id}/cdd-templates`, { customerType: type, name: `${type} v2 (synthetic)` });
    const saved = await master.req('PUT', `/master/organizations/${id}/cdd-templates/${t.body.id}/draft`, { definition: def, expectedDraftRev: t.body.draftRev });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal((await master.post(`/master/organizations/${id}/cdd-templates/${t.body.id}/publish`, { expectedDraftRev: saved.body.draftRev })).status, 200);
  }
  for (const m of MODULES) assert.equal((await master.req('PUT', `/master/organizations/${id}/entitlements/${m}`, { enabled: true })).status, 200);
  return id;
}

const answersFor = (name: string, over: Record<string, any> = {}) => ({
  business: { business_sector: 'real_estate', re_transaction: 'purchase', re_property_type: 'residential' },
  identity: { full_name: name, date_of_birth: '1985-03-12', place_of_birth: 'London', nationality: 'GB', country_of_residence: 'AE', passport_number: 'X1234567',
    passport_issue_date: '2020-01-01', passport_expiry_date: '2030-01-01', national_id_number: '784-1985-1234567-1', email: `${name.split(' ')[0].toLowerCase()}@example.test`,
    phone: '+971 50 000 0001', address_line1: 'Synthetic Street 1', city: 'Dubai', address_country: 'AE' },
  funds: { occupation: 'Engineer', income_type: 'salaried', annual_income_currency: 'AED', estimated_wealth: 1000000, source_of_wealth: 'Savings from salary' },
  income_sources: [{ _id: 'inc1', income_source: 'salary', income_amount: 120000 }],
  relationship: { purpose: 'Buy a flat to live in', payment_mode: 'bank_transfer', currency: 'AED', sanctioned_region: false },
  risk_questions: { sanctioned_flows: false, adverse_news: false, cash_use: false, pep_declared: false },
  ...over,
});

async function createCase(m: User, name: string, over: Record<string, any> = {}, submit = true) {
  const created = await m.client.post('/firm/cdd', { customerType: 'INDIVIDUAL' });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.customer.id as string;
  let d = await m.client.req('PATCH', `/firm/cdd/${id}/draft`, { answers: answersFor(name, over), expectedRowVersion: created.body.customer.rowVersion });
  assert.equal(d.status, 200, JSON.stringify(d.body));
  d = await m.client.upload(`/firm/cdd/${id}/documents`, { categoryId: 'identity', docType: 'passport' }, 'passport.pdf', PDF);
  assert.equal(d.status, 201, JSON.stringify(d.body));
  let revisionId = '';
  if (submit) {
    const sub = await m.client.post(`/firm/cdd/${id}/submit`, { expectedRowVersion: d.body.customer.rowVersion });
    assert.equal(sub.status, 200, JSON.stringify(sub.body));
    revisionId = sub.body.revision.id;
  }
  return { id, number: created.body.customer.customerNumber as string, revisionId };
}

before(async () => {
  process.env.ANTHROPIC_API_KEY = 'test-key-not-real';
  app = await startApp();
  const creds = bootstrapMaster(app.db);
  master = app.client();
  await master.login(creds.email, creds.password);
  orgA = await setupOrg('V2 Firm A (SYNTHETIC)');
  orgB = await setupOrg('V2 Firm B (SYNTHETIC)');
  maker = await onboardUser(app, master, orgA, 'maker@v2-a.test', ['CDD_MAKER']);
  maker2 = await onboardUser(app, master, orgA, 'maker2@v2-a.test', ['CDD_MAKER']);
  checker = await onboardUser(app, master, orgA, 'checker@v2-a.test', ['CDD_CHECKER']);
  officer = await onboardUser(app, master, orgA, 'officer@v2-a.test', ['COMPLIANCE_OFFICER']);
  bhead = await onboardUser(app, master, orgA, 'bhead@v2-a.test', ['BUSINESS_HEAD']);
  auditor = await onboardUser(app, master, orgA, 'auditor@v2-a.test', ['READ_ONLY_AUDITOR']);
  makerB = await onboardUser(app, master, orgB, 'maker@v2-b.test', ['CDD_MAKER']);
  officerB = await onboardUser(app, master, orgB, 'officer@v2-b.test', ['COMPLIANCE_OFFICER']);
});
after(async () => { setAiClientForTests(null); delete process.env.ANTHROPIC_API_KEY; await app.stop(); });

const SYL = ['ba', 'ko', 'ri', 'zu', 'men', 'tal', 'vor', 'qui', 'sha', 'lem', 'dor', 'pax', 'nyl', 'fer', 'gri', 'hos'];
const filler = (i: number) => `${SYL[i % 16]}${SYL[(i >> 4) % 16]}${SYL[(i * 7 + 3) % 16]} ${SYL[(i * 5 + 1) % 16]}${SYL[(i * 11 + 2) % 16]}${SYL[(i >> 2) % 16]}x`;
const unXml = () => `<?xml version="1.0"?><CONSOLIDATED_LIST dateGenerated="2026-11-20T00:00:00.000Z"><INDIVIDUALS>${Array.from({ length: 330 }, (_, i) => {
  const [a, b] = filler(i).split(' ');
  return `<INDIVIDUAL><DATAID>${1000 + i}</DATAID><FIRST_NAME>${a.toUpperCase()}</FIRST_NAME><SECOND_NAME>${b.toUpperCase()}</SECOND_NAME><UN_LIST_TYPE>TEST</UN_LIST_TYPE><REFERENCE_NUMBER>TST.${i}</REFERENCE_NUMBER><LISTED_ON>2020-01-01</LISTED_ON><INDIVIDUAL_ALIAS><QUALITY/><ALIAS_NAME/></INDIVIDUAL_ALIAS></INDIVIDUAL>`;
}).join('')}</INDIVIDUALS><ENTITIES></ENTITIES></CONSOLIDATED_LIST>`;

let one1: { id: string; number: string; revisionId: string };

test('V01 The CDD form: sector questions follow the sector, extra checks are mandatory, national IDs are stored without dashes, currency is checked', async () => {
  one1 = await createCase(maker, 'Anna Testperson');
  const d = (await officer.client.get(`/firm/cdd/${one1.id}`)).body;
  assert.equal(d.revision.answers.identity.national_id_number, '784198512345671', 'dashes are removed');
  assert.equal(d.revision.answers.funds.annual_income, 120000, 'the annual income is the total of the listed sources, worked out by the server');
  assert.equal(d.revision.answers.funds.other_source_of_income, undefined, 'the free-text other income field no longer exists');
  assert.equal(d.revision.answers.edd, undefined, 'the extra-checks section no longer exists: its question is Source of wealth, under Occupation and source of funds');

  const miss = async (over: Record<string, any>) => {
    const c = await maker.client.post('/firm/cdd', { customerType: 'INDIVIDUAL' });
    const s = await maker.client.req('PATCH', `/firm/cdd/${c.body.customer.id}/draft`, { answers: answersFor('Missing Mina', over), expectedRowVersion: c.body.customer.rowVersion });
    if (s.status !== 200) return s;
    const up = await maker.client.upload(`/firm/cdd/${c.body.customer.id}/documents`, { categoryId: 'identity', docType: 'passport' }, 'p.pdf', PDF);
    return maker.client.post(`/firm/cdd/${c.body.customer.id}/submit`, { expectedRowVersion: up.body.customer.rowVersion });
  };
  const noWealth = await miss({ funds: { occupation: 'Engineer', income_type: 'salaried', annual_income_currency: 'AED', estimated_wealth: 1000000 } });
  assert.equal(noWealth.status, 422);
  assert.match(JSON.stringify(noWealth.body), /funds\.source_of_wealth/, 'the source of wealth is mandatory');
  const noNature = await miss({ funds: { occupation: 'Consultant', income_type: 'self_employed', annual_income_currency: 'AED', estimated_wealth: 1000000, source_of_wealth: 'x' } });
  assert.equal(noNature.status, 422);
  assert.match(JSON.stringify(noNature.body), /funds\.nature_of_business/, 'a self-employed customer must describe the business');
  const noAddr = await miss({ identity: { full_name: 'No Address', date_of_birth: '1985-03-12', nationality: 'GB', country_of_residence: 'AE', address_line1: 'x' } });
  assert.equal(noAddr.status, 422);
  assert.match(JSON.stringify(noAddr.body), /identity\.city/, 'city is mandatory');
  assert.match(JSON.stringify(noAddr.body), /identity\.address_country/, 'the address country is mandatory');
  assert.equal((await miss({ business: { business_sector: 'real_estate' } })).status, 422, 'a real-estate case must answer the real-estate questions');
  assert.equal((await miss({ business: { business_sector: 'dpms', dpms_item: 'gold', dpms_transaction: 'buy' } })).status, 200, 'a DPMS case answers the DPMS questions instead');
  assert.equal((await miss({ business: { business_sector: 'lawyer', law_service: 'conveyancing', re_transaction: 'purchase' } })).status, 200, 'questions of another sector are ignored');
  assert.equal((await miss({ relationship: { purpose: 'x', payment_mode: 'bank_transfer', currency: 'XXX', sanctioned_region: false } })).status, 422, 'an unknown currency is refused');
  assert.equal((await miss({ business: { business_sector: 'banker' } })).status, 422, 'the sector must be one of the four');
});

test('V02 Documents are uploaded by category and type', async () => {
  const c = await maker.client.post('/firm/cdd', { customerType: 'INDIVIDUAL' });
  const url = `/firm/cdd/${c.body.customer.id}/documents`;
  assert.equal((await maker.client.upload(url, { categoryId: 'identity' }, 'a.pdf', PDF)).status, 400, 'type required');
  assert.equal((await maker.client.upload(url, { categoryId: 'identity', docType: 'trade_license' }, 'a.pdf', PDF)).status, 400, 'a trade licence is not an identity document');
  const ok = await maker.client.upload(url, { categoryId: 'incorporation', docType: 'moa_aoa' }, 'moa.pdf', PDF);
  assert.equal(ok.status, 201);
  const docs = (await maker.client.get(`/firm/cdd/${c.body.customer.id}`)).body.documents;
  assert.deepEqual(docs.map((x: any) => [x.categoryId, x.docType]), [['incorporation', 'moa_aoa']]);
  const meta = (await maker.client.get('/meta')).body;
  assert.deepEqual(meta.docCategories.map((x: any) => x.label), ['Identity Documents', 'Company Incorporation Documents', 'Financial Statements', 'Client Visit Call Reports', 'Miscellaneous']);
  assert.deepEqual(meta.docCategories[0].types.map((x: any) => x.label), ['Passport', 'Emirates ID', 'National ID', 'Residence Visa', 'Work Permit', 'Green Card']);
  assert.deepEqual(meta.docCategories[1].types.map((x: any) => x.label), ['Trade License', 'Certificate of Incorporation', 'Certificate of Incumbency', 'Good Standing Certificate', 'MoA & AoA']);
});

test('V03 Auto-fill from documents: suggestions only, checked by code, never saved by themselves; needs AI to be configured', async () => {
  const c = await maker.client.post('/firm/cdd', { customerType: 'INDIVIDUAL' });
  const id = c.body.customer.id;
  await maker.client.upload(`/firm/cdd/${id}/documents`, { categoryId: 'identity', docType: 'passport' }, 'passport.pdf', PDF);
  setAiClientForTests(async () => ({ model: 'fake', searched: false, text: JSON.stringify({
    documentType: 'passport',
    fields: {
      fullName: { value: 'ANNA TESTPERSON', confidence: 0.97, evidence: 'ANNA TESTPERSON' }, dateOfBirth: { value: '1985-03-12', confidence: 0.95, evidence: '12 MAR 1985' },
      passportNumber: { value: 'X1234567', confidence: 0.9, evidence: 'X1234567' }, passportExpiryDate: { value: '2019-01-01', confidence: 0.9, evidence: '' },
      passportIssueDate: { value: '2020-01-01', confidence: 0.9, evidence: '' }, nationality: { value: 'British', confidence: 0.9, evidence: '' },
      nationalIdNumber: { value: '784-1985-1234567-1', confidence: 0.85, evidence: '' },
    }, owners: [], links: [], mrz: [] }) }));
  const r = await maker.client.post(`/firm/cdd/${id}/autofill`, {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const by = (f: string) => r.body.suggestions.find((s: any) => s.fieldId === f);
  assert.equal(by('full_name').value, 'ANNA TESTPERSON');
  assert.equal(by('passport_number').value, 'X1234567');
  assert.equal(by('nationality').value, 'GB', 'a country name becomes a country code');
  assert.equal(by('national_id_number').value, '784198512345671', 'no dashes');
  assert.ok(by('passport_expiry_date').warnings.some((w: string) => /not after the issue date|expired/.test(w)), 'a bad date is flagged');
  assert.ok(by('passport_expiry_date').confidence <= 0.5);
  const saved = (await maker.client.get(`/firm/cdd/${id}`)).body.revision.answers;
  assert.deepEqual(saved, {}, 'nothing was saved by the suggestion');
  assert.equal((await maker2.client.post(`/firm/cdd/${id}/autofill`, {})).status, 404, 'only the maker of the case');
  assert.equal((await checker.client.post(`/firm/cdd/${id}/autofill`, {})).status, 403);
  setAiClientForTests(async () => { throw new Error('model down'); });
  const failed = await maker.client.post(`/firm/cdd/${id}/autofill`, {});
  assert.equal(failed.status, 200);
  assert.deepEqual(failed.body.suggestions, [], 'a file that cannot be read gives no suggestions, not invented ones');
  assert.equal(failed.body.documents[0].readable, false);
  assert.match(failed.body.documents[0].warnings.join(' '), /Could not be read/);
  setAiClientForTests(null);
  delete process.env.ANTHROPIC_API_KEY;
  assert.equal((await maker.client.post(`/firm/cdd/${id}/autofill`, {})).body.error.code, 'AI_NOT_CONFIGURED');
  process.env.ANTHROPIC_API_KEY = 'test-key-not-real';
});

test('V04 Passport check digits: values confirmed by the machine-readable lines are marked, conflicts are flagged', async () => {
  const { mrzCheckDigit, readMrz, validateExtraction, mergeDocuments } = await import('../src/modules/m16-docreader/extract.ts');
  assert.equal(mrzCheckDigit('520727'), 3, 'ICAO 9303 example date');
  assert.equal(mrzCheckDigit('L898902C3'), 6, 'ICAO 9303 example passport number');
  const line2 = 'L898902C36UTO7408122F1204159ZE184226B<<<<<10';
  assert.deepEqual(readMrz(['P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<', line2]), { passportNumber: 'L898902C3', dateOfBirth: '1974-08-12', passportExpiryDate: '2012-04-15' });
  assert.equal(readMrz(['x', line2.replace('L898902C36', 'L898902C37')])?.passportNumber, undefined, 'a wrong check digit is not trusted');
  const doc = validateExtraction('p.pdf', { fields: { passportNumber: { value: 'L898902C3', confidence: 0.6 }, dateOfBirth: { value: '1974-08-13', confidence: 0.9 } }, mrz: ['x', line2] });
  assert.equal(doc.fields.find((f) => f.key === 'passportNumber')!.verifiedByMrz, true);
  assert.ok(doc.fields.find((f) => f.key === 'passportNumber')!.confidence >= 0.99);
  assert.match(doc.fields.find((f) => f.key === 'dateOfBirth')!.warnings.join(' '), /machine-readable lines say 1974-08-12/);
  const a = validateExtraction('a.pdf', { fields: { fullName: { value: 'Ann Tester', confidence: 0.9 } } });
  const b = validateExtraction('b.pdf', { fields: { fullName: { value: 'Anne Tester', confidence: 0.8 } } });
  const merged = mergeDocuments([a, b]);
  assert.match(merged.fields[0].warnings.join(' '), /disagree/);
  const own = validateExtraction('c.pdf', { owners: [{ name: 'A', percent: 70 }, { name: 'B', percent: 50 }] });
  assert.match(own.warnings.join(' '), /more than 100%/);
});

test('V05 Document reader: several files in, editable suggestions out, a PDF report from the edited values', async () => {
  const status = await maker.client.get('/firm/doc-reader/status');
  assert.equal(status.body.ai.configured, true);
  setAiClientForTests(async (req) => ({ model: 'fake', searched: false, text: JSON.stringify(req.content.some((b: any) => b.type === 'image')
    ? { documentType: 'trade_license', fields: { companyName: { value: 'Synthetic Trading LLC', confidence: 0.96, evidence: '' }, licenceNumber: { value: 'TL-001', confidence: 0.9, evidence: '' } },
        owners: [{ name: 'Olga Owner', percent: 60, nationality: 'Russian' }, { name: 'Pavel Partner', percent: 40, nationality: 'British' }], links: [{ owner: 'Olga Owner', owned: 'Synthetic Trading LLC', percent: 60 }, { owner: 'Pavel Partner', owned: 'Synthetic Trading LLC', percent: 40 }] }
    : { documentType: 'passport', fields: { fullName: { value: 'Olga Owner', confidence: 0.9, evidence: '' } } }) }));
  const form = new FormData();
  form.append('files', new Blob([new Uint8Array(PDF)]), 'passport.pdf');
  form.append('files', new Blob([new Uint8Array(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]))]), 'licence.png');
  form.append('files', new Blob([new Uint8Array(Buffer.from('PK\u0003\u0004 docx'))]), 'notes.docx');
  const r = await maker.client.req('POST', '/firm/doc-reader/extract', form);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.documents.length, 3);
  assert.equal(r.body.documents.find((d: any) => d.fileName === 'notes.docx').readable, false, 'unreadable types are reported');
  assert.equal(r.body.fields.find((f: any) => f.key === 'companyName').value, 'Synthetic Trading LLC');
  assert.deepEqual(r.body.owners.map((o: any) => [o.name, o.percent, o.nationality]), [['Olga Owner', 60, 'Russia'], ['Pavel Partner', 40, 'United Kingdom']]);
  assert.equal(r.body.links.length, 2);
  const pdf = await maker.client.post('/firm/doc-reader/pdf', { fields: [{ label: 'Company name', value: 'Synthetic Trading LLC (edited)', confidence: 0.96, edited: true, warnings: [] }], owners: r.body.owners, links: r.body.links, sources: ['passport.pdf', 'licence.png'] });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.body.subarray(0, 5).toString(), '%PDF-');
  assert.equal((await auditor.client.get('/firm/doc-reader/status')).status, 200);
  assert.equal((await makerB.client.get('/firm/doc-reader/status')).status, 200, 'firm B has the module too');
  const rowsAfter = all(app.db, "SELECT details FROM audit_events WHERE action = 'DOCUMENT_READER_RUN'");
  assert.ok(rowsAfter.length >= 1);
  assert.doesNotMatch(JSON.stringify(rowsAfter), /Olga|Synthetic Trading/, 'no document content in the audit log');
  setAiClientForTests(null);
});

test('V06 Organogram layout: owners above, owned companies below', async () => {
  const { layoutOrganogram } = await import('../src/modules/m16-docreader/organogram.ts');
  const l = layoutOrganogram([{ owner: 'Person X', owned: 'Holding', percent: 60 }, { owner: 'Person Y', owned: 'Holding', percent: 40 }, { owner: 'Holding', owned: 'Operating Co', percent: 100 }]);
  const lvl = (n: string) => l.nodes.find((x) => x.label === n)!.level;
  assert.deepEqual([lvl('Person X'), lvl('Person Y'), lvl('Holding'), lvl('Operating Co')], [0, 0, 1, 2]);
  assert.equal(l.edges.length, 3);
  const cyc = layoutOrganogram([{ owner: 'A', owned: 'B', percent: 50 }, { owner: 'B', owned: 'A', percent: 50 }]);
  assert.equal(cyc.nodes.length, 2, 'a cycle in the data does not hang the layout');
});

test('V07 Adverse media: a search with sources, never without them; "not configured" is never shown as clear', async () => {
  const findings = [{ sameSubject: true, headline: 'Synthetic fraud probe', source: 'Example News', url: 'https://news.example.test/a', date: '2026-01-02', topic: 'fraud', excerpt: 'Probe into a person of this name' },
    { headline: 'No source', source: 'x', url: '', date: '', topic: 'fraud', excerpt: 'dropped' }];
  const { refreshUnList } = await import('../src/modules/m02-sanctions/lists.ts');
  assert.equal((await refreshUnList(app.db, async () => ({ status: 200, body: Buffer.from(unXml()) }))).outcome, 'CHANGED');
  setAiClientForTests(async () => ({ model: 'fake', searched: true, text: JSON.stringify({ summary: 'One article', findings }) }));
  const r = await officer.client.post('/firm/sanctions/screen', { name: 'Nobody Matches Here' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.adverseMedia.status, 'POTENTIAL_ADVERSE');
  assert.equal(r.body.adverseMedia.findings.length, 1, 'a finding without a web address is dropped');
  assert.equal(r.body.adverseMedia.findings[0].url, 'https://news.example.test/a');
  setAiClientForTests(async () => ({ model: 'fake', searched: false, text: JSON.stringify({ summary: 'nothing', findings: [] }) }));
  const noSearch = await officer.client.post('/firm/sanctions/screen', { name: 'Never Searched Person' });
  assert.notEqual(noSearch.body.adverseMedia.status, 'CLEAR', 'an answer that did not search is not a clear result');
  setAiClientForTests(async () => ({ model: 'fake', searched: true, text: JSON.stringify({ summary: 'nothing found', findings: [] }) }));
  assert.equal((await officer.client.post('/firm/sanctions/screen', { name: 'Clean Person' })).body.adverseMedia.status, 'CLEAR');
  setAiClientForTests(null);
  delete process.env.ANTHROPIC_API_KEY;
  assert.equal((await officer.client.post('/firm/sanctions/screen', { name: 'Unchecked Person' })).body.adverseMedia.status, 'NOT_CONFIGURED');
  process.env.ANTHROPIC_API_KEY = 'test-key-not-real';

  // Articles the AI judged to be about the customer make the customer Restricted, with no manual decision.
  setAiClientForTests(async () => ({ model: 'fake', searched: true, text: JSON.stringify({ summary: 'one', findings }) }));
  const c = await createCase(maker, 'Media Mark');
  const scr = await officer.client.post('/firm/sanctions/screen-customer', { customerId: c.id });
  assert.equal(scr.status, 201);
  assert.equal(scr.body.adverseMedia.status, 'POTENTIAL_ADVERSE');
  assert.equal((await officer.client.post(`/firm/sanctions/adverse-media/${scr.body.adverseMedia.id}/decision`, { decision: 'TRUE_MATCH', reason: 'The article is about this customer' })).status, 404, 'no person records a true / false decision on adverse media: the AI judges it');
  assert.equal((await officer.client.get(`/firm/risk/customers/${c.id}`)).body.latest.overall, 'RESTRICTED');
  const report = await officer.client.get(`/firm/sanctions/screenings/${scr.body.id}/report.pdf`);
  assert.equal(report.status, 200);
  assert.equal(report.body.subarray(0, 5).toString(), '%PDF-');
  setAiClientForTests(null);
});

test('V08 Sanctions lists: OFAC, EU and UK files are read; a list that was not loaded is named in the result', async () => {
  const { parseOfacSdn, parseEuList, parseUkList } = await import('../src/modules/m02-sanctions/more-parsers.ts');
  const row = (id: number, name: string, kind: string, program: string, remarks = '-0-') => `${id},"${name}","${kind}","${program}","-0-","-0-","-0-","-0-","-0-","-0-","-0-","${remarks}"`;
  const sdn = [row(1, 'DOE, John', 'individual', 'SDGT', 'DOB 12 Mar 1970; nationality Syria'), row(2, 'BIG SHIP', 'vessel', 'SDGT'), row(3, 'ACME TRADING FZE', '-0-', 'IRAN'),
    ...Array.from({ length: 120 }, (_, i) => row(100 + i, `FILLER ${i}`, 'individual', 'TEST'))].join('\r\n');
  const alt = '1,10,"aka","JOHNNY DOE","-0-"';
  const o = parseOfacSdn(sdn, alt);
  assert.equal(o.entries.length, 2 + 120, 'vessels are skipped');
  const doe = o.entries.find((e) => /DOE/i.test(e.primaryName))!;
  assert.match(doe.primaryName, /John Doe|JOHN DOE/i, '"Surname, Given" is turned around');
  assert.ok(doe.names.some((n) => /JOHNNY DOE/i.test(n.name)));
  const eu = parseEuList(`<?xml version="1.0"?><export><sanctionEntity logicalId="1"><subjectType code="person"/><nameAlias wholeName="Ivan Petrov" strong="true"/><nameAlias wholeName="Vanya Petrov" strong="false"/><birthdate year="1969"/></sanctionEntity><sanctionEntity logicalId="2"><subjectType code="enterprise"/><nameAlias wholeName="Northern Trade JSC"/></sanctionEntity></export>`);
  assert.equal(eu.entries.length, 2);
  assert.ok(eu.entries.find((e) => e.primaryName === 'Ivan Petrov')!.names.some((n) => n.name === 'Vanya Petrov'));
  const uk = parseUkList(`<?xml version="1.0"?><Designations><Designation><UniqueID>X1</UniqueID><IndividualEntityShip>Individual</IndividualEntityShip><Names><Name><Name1>Karim</Name1><Name6>Sample</Name6><NameType>Primary Name</NameType></Name></Names></Designation></Designations>`);
  assert.equal(uk.entries.length, 1);
  assert.match(uk.entries[0].primaryName, /Karim Sample/);
  assert.throws(() => parseEuList('<html/>'), /Not an EU sanctions list/);
});

let policyCat = '';
test('V09 Policies: categories, newest on top with the upload date, trash can removes the file; managers only', async () => {
  const cat = await officer.client.post('/firm/policies/categories', { name: 'AML Policy' });
  assert.equal(cat.status, 201);
  policyCat = cat.body.id;
  assert.equal((await officer.client.post('/firm/policies/categories', { name: 'aml policy' })).status, 409, 'no duplicate categories');
  assert.equal((await maker.client.post('/firm/policies/categories', { name: 'Nope' })).status, 403);
  const up = (u: User, title: string) => u.client.upload('/firm/policies/documents', { categoryId: policyCat, title }, `${title}.pdf`, PDF);
  assert.equal((await up(maker, 'x')).status, 403);
  assert.equal((await up(officer, 'Policy v1')).status, 201);
  await new Promise((r) => setTimeout(r, 15));
  const second = await up(officer, 'Policy v2');
  assert.equal(second.status, 201);
  const list = (await maker.client.get('/firm/policies')).body;
  const docs = list.categories.find((c: any) => c.id === policyCat).documents;
  assert.deepEqual(docs.map((d: any) => d.title), ['Policy v2', 'Policy v1'], 'newest first');
  assert.deepEqual(docs.map((d: any) => d.isLatest), [true, false]);
  assert.match(docs[0].uploadedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(list.canManage, false);
  const content = await maker.client.get(`/firm/policies/documents/${docs[1].id}/content`);
  assert.equal(content.status, 200);
  assert.ok(Buffer.compare(content.body, PDF) === 0);
  assert.equal((await officerB.client.get(`/firm/policies/documents/${docs[1].id}/content`)).status, 404, 'another firm cannot open it');
  assert.equal((await maker.client.req('DELETE', `/firm/policies/documents/${docs[1].id}`)).status, 403);
  assert.equal((await officer.client.req('DELETE', `/firm/policies/documents/${docs[1].id}`)).status, 200);
  const after2 = (await maker.client.get('/firm/policies')).body.categories.find((c: any) => c.id === policyCat).documents;
  assert.deepEqual(after2.map((d: any) => d.title), ['Policy v2']);
  assert.equal((await maker.client.get(`/firm/policies/documents/${docs[1].id}/content`)).status, 404);
  assert.ok(all(app.db, "SELECT id FROM audit_events WHERE action = 'POLICY_DELETED'").length >= 1);
});

test('V10 360 Database: search by name, passport, national ID (with or without dashes), phone, e-mail and customer number; same visibility as CDD', async () => {
  const ben = await createCase(maker, 'Boris Searchable', { identity: { ...answersFor('x').identity, full_name: 'Boris Searchable', passport_number: 'P7654321', national_id_number: '784-1990-7654321-9', email: 'boris.s@example.test', phone: '+971 55 123 4567' } });
  const q = async (u: User, s: string) => (await u.client.get(`/firm/db360/search?q=${encodeURIComponent(s)}`)).body.items.map((i: any) => i.customerNumber);
  for (const s of ['boris search', 'searchable boris', 'P7654321', 'p7654321', '784-1990-7654321-9', '784199076543219', '+971 55 123 4567', '0551234567'.slice(1), 'boris.s@example.test', ben.number]) {
    assert.ok((await q(officer, s)).includes(ben.number), `found by "${s}"`);
  }
  assert.deepEqual(await q(officer, 'zzzzqq'), []);
  const hit = (await officer.client.get('/firm/db360/search?q=P7654321')).body.items[0];
  assert.ok(hit.matchedOn.includes('PASSPORT'));
  assert.equal(hit.nationalId, '784199076543219');
  assert.ok((await q(maker, 'boris')).includes(ben.number), 'the maker sees own cases');
  assert.deepEqual(await q(maker2, 'boris'), [], 'another maker does not');
  assert.deepEqual(await q(officerB, 'boris'), [], 'another firm does not');
  assert.equal((await officer.client.get('/firm/db360/search?q=b')).status, 400, 'at least two characters');
  const prof = await officer.client.get(`/firm/db360/customers/${ben.id}`);
  assert.equal(prof.status, 200);
  assert.equal(prof.body.identity.data.PASSPORT_NUMBER, 'P7654321');
  assert.equal(prof.body.documents.length, 1);
  assert.equal(prof.body.documents[0].docType, 'passport');
  // Documents come grouped by category, newest first; the archive is no longer part of the profile.
  assert.equal(prof.body.documentGroups.length, 1);
  assert.equal(prof.body.documentGroups[0].label, 'Identity Documents');
  assert.equal(prof.body.documentGroups[0].documents[0].typeLabel, 'Passport');
  assert.equal(prof.body.documentGroups[0].documents[0].available, true);
  assert.equal('archive' in prof.body, false);
  assert.equal((await maker2.client.get(`/firm/db360/customers/${ben.id}`)).status, 404);
  assert.equal((await officerB.client.get(`/firm/db360/customers/${ben.id}`)).status, 404);
  const log = JSON.stringify(all(app.db, "SELECT details FROM audit_events WHERE action = 'DB360_SEARCH'"));
  assert.doesNotMatch(log, /boris|P7654321|7654321/i, 'the search text is not written to the audit log');
});

test('V11 goAML SAR / STR: client search fills the form, human fields stay empty, Word export and a customer folder with documents', async () => {
  const c = await createCase(maker, 'Sara Subject');
  assert.equal((await maker.client.get('/firm/sar')).status, 403);
  const found = await officer.client.get('/firm/sar/customers?q=sara');
  assert.equal(found.body[0].customerNumber, c.number);
  const sar = await officer.client.post('/firm/sar', { type: 'STR', customerId: c.id });
  assert.equal(sar.status, 201, JSON.stringify(sar.body));
  assert.match(sar.body.reference, /^STR-\d{4}-0001$/);
  const d = sar.body.data;
  assert.equal(d.subject.name, 'Sara Subject');
  assert.equal(d.subject.passportNumber, 'X1234567');
  assert.equal(d.subject.nationalId, '784198512345671');
  assert.equal(d.subject.nationality, 'United Kingdom');
  assert.equal(d.subject.residence, 'United Arab Emirates');
  assert.equal(d.reason, '', 'the grounds for suspicion are left for the officer');
  assert.equal(d.transactions[0].amount, '', 'what actually happened is left for the officer');
  assert.equal(d.transactions[0].currency, 'AED');
  assert.equal(d.attachments.length, 1);
  const edited = await officer.client.req('PUT', `/firm/sar/${sar.body.id}`, { data: { ...d, reason: 'Structuring of payments below the reporting limit', reportingEntity: { ...d.reportingEntity, licence: 'LIC-1' } } });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.data.reason, 'Structuring of payments below the reporting limit');
  assert.equal(edited.body.data.subject.name, 'Sara Subject', 'the subject is kept');
  const docx = await officer.client.get(`/firm/sar/${sar.body.id}/export.docx`);
  assert.equal(docx.status, 200);
  const z = await JSZip.loadAsync(docx.body);
  const xml = await z.file('word/document.xml')!.async('string');
  assert.match(xml, /Sara Subject/);
  assert.match(xml, /Structuring of payments/);
  assert.match(xml, /Suspicious Transaction Report/);
  const pkg = await officer.client.get(`/firm/sar/${sar.body.id}/package.zip`);
  assert.equal(pkg.status, 200);
  const pz = await JSZip.loadAsync(pkg.body);
  const names = Object.keys(pz.files);
  const root = `${c.number} - Sara Subject/`;
  assert.ok(names.includes(`${root}${sar.body.reference}.docx`), names.join(', '));
  assert.ok(names.some((n) => n.startsWith(`${root}documents/Identity Documents/`) && n.endsWith('passport.pdf')), 'the customer documents are in the folder');
  assert.equal((await auditor.client.get(`/firm/sar/${sar.body.id}`)).status, 200);
  assert.equal((await auditor.client.req('PUT', `/firm/sar/${sar.body.id}`, { data: d })).status, 403);
  assert.equal((await officerB.client.get(`/firm/sar/${sar.body.id}`)).status, 404);
  const second = await officer.client.post('/firm/sar', { type: 'SAR' });
  assert.equal(second.body.data.subject.name, '', 'a blank report can be started without a client');
  const linked = await officer.client.post(`/firm/sar/${second.body.id}/customer`, { customerId: c.id });
  assert.equal(linked.body.data.subject.name, 'Sara Subject');
});

test('V12 Rejected onboarding records are archived like approved ones, and everything is kept indefinitely', async () => {
  const c = await createCase(maker, 'Rita Rejected');
  assert.equal((await officer.client.post(`/firm/cdd/${c.id}/reject`, { revisionId: c.revisionId, comment: 'Documents do not match' })).status, 200);
  const items = (await officer.client.get(`/firm/archive/items?q=${c.number}`)).body;
  assert.equal(items.total, 1, JSON.stringify(items));
  assert.equal(items.items[0].classId, 'PASSPORT', 'the document type decides the class');
  assert.equal(items.items[0].retentionYears, 100);
  const runs = (await officer.client.get('/firm/archive/runs')).body;
  assert.equal(runs[0].trigger, 'AUTO_ON_REJECTION');
  assert.equal(runs[0].startedBy, 'system (on rejection)');
  assert.equal((await maker.client.get(`/firm/archive/items?q=${c.number}`)).body.total, 1, 'the maker can see the archive of own cases');
  assert.equal(verifyAuditChain(app.db), null);
});

test('V13 Country-risk table: the Master uploads ratings, assessments use them, and the source is shown; no IBM data is built in', async () => {
  const st = (await master.get('/master/country-risk')).body;
  assert.match(JSON.stringify(st), /FATF|starter/i);
  assert.doesNotMatch(JSON.stringify(st), /IBM Financial Crimes/i, 'no claim that IBM data is loaded');
  const { COUNTRY_CODES } = await import('../src/modules/m01-cdd/template.ts');
  const csv = `# as_of: 2026-12-01\ncountry,rating\nGB,High\nIndia,Medium\nAE,Low\n${COUNTRY_CODES.filter((c: string) => !['GB', 'IN', 'AE'].includes(c)).slice(0, 80).map((c: string) => `${c},Low`).join('\n')}\n`;
  const form = new FormData();
  form.set('source', 'Test supplier file (synthetic)');
  form.set('file', new Blob([csv]), 'ratings.csv');
  assert.equal((await maker.client.req('POST', '/master/country-risk/upload', form)).status, 403, 'only the Master');
  const up = await master.req('POST', '/master/country-risk/upload', form);
  assert.equal(up.status, 200, JSON.stringify(up.body));
  assert.match(JSON.stringify((await master.get('/master/country-risk')).body), /Test supplier file/);
  const bad = new FormData();
  bad.set('file', new Blob(['country,rating\nZZ,Purple\n']), 'bad.csv');
  assert.equal((await master.req('POST', '/master/country-risk/upload', bad)).status >= 400, true, 'an unreadable file is refused');
  const c = await createCase(maker, 'Gina Britain');
  const a = (await officer.client.get(`/firm/risk/customers/${c.id}`)).body.latest;
  assert.equal(a.overall, 'HIGH', 'GB is High in the uploaded table');
  assert.equal((await master.get('/master/country-risk/policy')).body.currencyRules.some((r: any) => r.country === 'SD' && r.currency === 'USD'), true);
});

test('V14 Run Risk Assessment from the CDD page: a maker can preview a draft; the preview is not a rating in reports', async () => {
  const d = await maker.client.post('/firm/cdd', { customerType: 'INDIVIDUAL' });
  const id = d.body.customer.id;
  await maker.client.req('PATCH', `/firm/cdd/${id}/draft`, { answers: answersFor('Preview Pia', { identity: { ...answersFor('x').identity, nationality: 'IR', country_of_residence: 'AE' } }), expectedRowVersion: d.body.customer.rowVersion });
  const prev = await maker.client.post(`/firm/risk/customers/${id}/assess`);
  assert.equal(prev.status, 201);
  assert.equal(prev.body.overall, 'HIGH', 'Iranian national living in the UAE: Medium raised one level');
  const report = (await officer.client.get('/firm/reports/customers')).body.rows.find((r: any) => r.customerId === id);
  assert.equal(report?.risk ?? 'Not assessed', 'Not assessed');
  assert.equal((await maker2.client.post(`/firm/risk/customers/${id}/assess`)).status, 404);
  assert.equal((await auditor.client.post(`/firm/risk/customers/${id}/assess`)).status, 403);
});

test('V15 Modules and migration: the new modules are listed, the audit chain holds', async () => {
  const mods = (await officer.client.get('/modules')).body;
  assert.deepEqual(mods.filter((m: any) => m.enabled).map((m: any) => m.id), ['M01', 'M02', 'M03', 'M07', 'M09', 'M10', 'M13', 'M15', 'M16']);
  assert.equal(mods.find((m: any) => m.id === 'M01').name, 'Onboarding');
  assert.equal(mods.find((m: any) => m.id === 'M15').name, '360 Customer View');
  assert.equal(one(app.db, "SELECT COUNT(*) AS n FROM m02_list_versions WHERE source NOT IN ('UN','UAE','OFAC','EU','UK')").n, 0);
  assert.equal(verifyAuditChain(app.db), null);
});

test('V16 Name matching copes with words that are also built-in object property names', async () => {
  const { normalizeName } = await import('../src/modules/m02-sanctions/matching.ts');
  const tokens = normalizeName('Constructor Trading hasOwnProperty __proto__ toString valueOf');
  assert.ok(tokens.length >= 4);
  assert.ok(tokens.every((t) => typeof t === 'string'));
});
