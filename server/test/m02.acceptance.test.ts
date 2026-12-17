/**
 * M02 sanctions screening tests. The "official list" used here is a SYNTHETIC file in the UN layout with invented
 * names, served by an injected fetcher; the tests never touch the network and never use real listed persons.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { all, run } from '../src/platform/db.ts';
import { verifyAuditChain } from '../src/platform/audit.ts';
import * as XLSX from 'xlsx';
import { discoverUaeFileUrl, latestVersion, refreshUaeList, refreshUnList } from '../src/modules/m02-sanctions/lists.ts';
import type { Fetcher } from '../src/modules/m02-sanctions/lists.ts';
import { runDueJobs } from '../src/modules/m02-sanctions/jobs.ts';
import { jaroWinkler, normalizeName, scoreTokens } from '../src/modules/m02-sanctions/matching.ts';
import { parseUnConsolidatedList } from '../src/modules/m02-sanctions/un-parser.ts';
import { birthYearOf, parseUaeLocalList } from '../src/modules/m02-sanctions/uae-parser.ts';
import { Client, PDF, TEST_TEMPLATE, bootstrapMaster, onboardUser, startApp } from './helpers.ts';

type App = Awaited<ReturnType<typeof startApp>>;
type User = Awaited<ReturnType<typeof onboardUser>>;

// ---- synthetic list in the UN layout -----------------------------------------------------------
const SYL = ['ba', 'ko', 'ri', 'zu', 'men', 'tal', 'vor', 'qui', 'sha', 'lem', 'dor', 'pax', 'nyl', 'fer', 'gri', 'hos'];
const fillerName = (i: number) => `${SYL[i % 16]}${SYL[(i >> 4) % 16]}${SYL[(i * 7 + 3) % 16]} ${SYL[(i * 5 + 1) % 16]}${SYL[(i * 11 + 2) % 16]}${SYL[(i >> 2) % 16]}x`;

function listXml(opts: { extraAlias?: string; generated?: string; count?: number } = {}): string {
  const people: string[] = [];
  const n = opts.count ?? 330;
  for (let i = 0; i < n; i++) {
    const [first, second] = fillerName(i).split(' ');
    people.push(`<INDIVIDUAL><DATAID>${1000 + i}</DATAID><FIRST_NAME>${first.toUpperCase()}</FIRST_NAME><SECOND_NAME>${second.toUpperCase()}</SECOND_NAME><UN_LIST_TYPE>TEST</UN_LIST_TYPE><REFERENCE_NUMBER>TST.${i}</REFERENCE_NUMBER><LISTED_ON>2020-01-01</LISTED_ON><INDIVIDUAL_ALIAS><QUALITY/><ALIAS_NAME/></INDIVIDUAL_ALIAS><INDIVIDUAL_DATE_OF_BIRTH><TYPE_OF_DATE>EXACT</TYPE_OF_DATE><YEAR>${1950 + (i % 40)}</YEAR></INDIVIDUAL_DATE_OF_BIRTH></INDIVIDUAL>`);
  }
  // the two named test subjects (invented)
  people.push(`<INDIVIDUAL><DATAID>9001</DATAID><FIRST_NAME>ZALTORIN</FIRST_NAME><SECOND_NAME>VEXMARR</SECOND_NAME><THIRD_NAME>QUELLOS</THIRD_NAME><UN_LIST_TYPE>TEST</UN_LIST_TYPE><REFERENCE_NUMBER>TST.900</REFERENCE_NUMBER><LISTED_ON>2021-05-05</LISTED_ON><NATIONALITY><VALUE>Testland</VALUE></NATIONALITY><INDIVIDUAL_ALIAS><QUALITY>Good</QUALITY><ALIAS_NAME>Z. Vexmar Aldoun</ALIAS_NAME></INDIVIDUAL_ALIAS>${opts.extraAlias ? `<INDIVIDUAL_ALIAS><QUALITY>Good</QUALITY><ALIAS_NAME>${opts.extraAlias}</ALIAS_NAME></INDIVIDUAL_ALIAS>` : ''}<INDIVIDUAL_DATE_OF_BIRTH><TYPE_OF_DATE>EXACT</TYPE_OF_DATE><YEAR>1972</YEAR></INDIVIDUAL_DATE_OF_BIRTH></INDIVIDUAL>`);
  const entities = `<ENTITY><DATAID>9101</DATAID><FIRST_NAME>Orbital Crimson Holdings</FIRST_NAME><UN_LIST_TYPE>TEST</UN_LIST_TYPE><REFERENCE_NUMBER>TSE.100</REFERENCE_NUMBER><LISTED_ON>2019-03-03</LISTED_ON><ENTITY_ALIAS><QUALITY>Good</QUALITY><ALIAS_NAME>OCH Group</ALIAS_NAME></ENTITY_ALIAS></ENTITY>`;
  return `<?xml version="1.0" encoding="UTF-8"?><CONSOLIDATED_LIST dateGenerated="${opts.generated ?? '2026-11-20T00:00:00.000Z'}"><INDIVIDUALS>${people.join('')}</INDIVIDUALS><ENTITIES>${entities}</ENTITIES></CONSOLIDATED_LIST>`;
}

let served = { status: 200, body: Buffer.from(listXml()) };
// ---- synthetic UAE workbook in the real layout (Arabic titles and headers), invented names -------
const IND_HEADER = ['#', 'التصنيف', 'الجنسية', 'اسم العائلة (بالحروف العربية)', 'اسم العائلة (بالحروف اللاتينية)', 'الاسم الكامل (بالحروف العربية)', 'الاسم الكامل (بالحروف اللاتينية)', 'تاريخ الميلاد ', 'مكان الميلاد', 'الاسم', 'الشارع', 'المدينة', 'الدولة', 'النوع', 'رقم الوثيقة', 'جهة الإصدار', 'تاريخ الإصدار', 'تاريخ الانتهاء', 'معلومات أخرى'];
const ENT_HEADER = ['#', 'التصنيف', 'الاسم الكامل (باللغة العربية)', 'الاسم الكامل (بالحروف اللاتينية)', 'الاسم', 'رقم الرخصة', 'انتهاء الترخيص', 'المقر', 'ملاحظات', 'معلومات أخرى'];

function uaeWorkbook(opts: { individuals?: number; noLatinColumn?: boolean } = {}): Buffer {
  const n = opts.individuals ?? 110;
  const header = opts.noLatinColumn ? IND_HEADER.map((h) => (h.includes('اللاتينية') ? 'x' : h)) : IND_HEADER;
  const people: unknown[][] = [['الأفراد المدرجين في قائمة الإرهاب المحلية'], ['أولاً- المعلومات الرئيسية '], header];
  for (let i = 1; i <= n; i++) people.push([String(i), 'شخص إرهابي', 'اختبار', '', '', `شخص تجريبي ${i}`, fillerName(i + 400).toUpperCase(), '1/1/6' + (i % 10), '-', `شخص تجريبي ${i}`, '-', '-', '-', '-', '-', '-', '-', '-', 'مدرج بموجب قرار مجلس الوزراء رقم (18) لسنة 2017']);
  people.push([String(n + 1), 'شخص إرهابي', 'اختبار', '', '', 'خروان زلتق بحريم', 'KHARWAN ZELTOQ BAHRIM', '3/4/71', '-', 'خروان زلتق بحريم', '-', '-', '-', '-', '-', '-', '-', '-', 'مدرج بموجب قرار مجلس الوزراء رقم (99) لسنة 2022']);
  const entities: unknown[][] = [['الكيانات المدرجة في قائمة الإرهاب المحلية'], ['أولاً'], ENT_HEADER,
    ['1', 'كيان إرهابي', 'شركة الأفق الوهمية', 'PHANTOM HORIZON TRADING', 'شركة الأفق الوهمية', '-', '-', '-', '-', 'مدرج بموجب قرار مجلس الوزراء رقم (41) لسنة 2014']];
  const removed: unknown[][] = [['الأفراد المرفوعة أسمائهم من قائمة الإرهاب المحلية'], ['أولاً'], IND_HEADER,
    ['1', 'شخص إرهابي', 'اختبار', '', '', 'شخص مرفوع', 'REMOVED SYNTHETIC PERSON', '1/1/70', '-', 'شخص مرفوع', '-', '-', '-', '-', '-', '-', '-', '-', 'مدرج ثم رفع']];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(people), 'Individuals');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(entities), 'Entities');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(removed), 'Removed');
  return Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'biff8' }));
}

const UAE_PAGE = 'https://www.uaeiec.gov.ae/en-us/un-page?p=1';
const FILE_ID = '11111111-2222-3333-4444-555555555555';
let uaeFile = uaeWorkbook();
let uaePage = `<html><body><a href="../API/Upload/DownloadFile?FileID=b60dd6ac-8ac3-4d0b-806a-377a571130e7">&nbsp;</a> Download PDF File &nbsp; Download Excel File <a href="../API/Upload/DownloadFile?FileID=${FILE_ID}">&nbsp;</a></body></html>`;
const requested: string[] = [];
const fakeFetch: Fetcher = async (url) => {
  requested.push(url);
  if (url.includes('scsanctions.un.org')) return served;
  if (url === UAE_PAGE) return { status: 200, body: Buffer.from(uaePage) };
  if (url.startsWith('https://www.uaeiec.gov.ae/API/Upload/DownloadFile')) return { status: 200, body: uaeFile };
  return { status: 404, body: Buffer.from('') };
};
const serve = (xml: string, status = 200) => { served = { status, body: Buffer.from(xml) }; };

// ---- unit tests ----------------------------------------------------------------------------------
test('Matching: normalisation folds case, accents, punctuation, articles and common transliteration variants', () => {
  assert.deepEqual(normalizeName('  Al-Tikriti, SULAIMAN '), normalizeName('tikriti sulaiman'));
  assert.deepEqual(normalizeName('Mohammed'), normalizeName('Muhammad'));
  assert.deepEqual(normalizeName('Abdul Rahman'), normalizeName("'Abd al-Rahman"));
  assert.deepEqual(normalizeName('AbdulRahman'), normalizeName('Abd Rahman'));
  assert.deepEqual(normalizeName('José Muñoz'), normalizeName('jose munoz'));
  assert.deepEqual(normalizeName('AlFalasi'), normalizeName('Falasi'));
  assert.deepEqual(normalizeName('أحمد'), normalizeName('احمد'), 'Arabic alef variants');
  assert.deepEqual(normalizeName('   '), []);
});

test('Matching: scores are similarity percentages; order-insensitive; partial overlaps score lower; unrelated names score low', () => {
  const s = (a: string, b: string) => scoreTokens(normalizeName(a), normalizeName(b));
  assert.equal(s('Ahmad Khan', 'Ahmad Khan'), 100);
  assert.equal(s('Khan Ahmad', 'Ahmad Khan'), 100);
  assert.equal(s('Mohammed Hussein', 'Muhammad Husain'), 100, 'transliteration variants');
  assert.ok(s('Ahmad Khan', 'Ahmad Abdul Khan') >= 75 && s('Ahmad Khan', 'Ahmad Abdul Khan') < 100);
  assert.ok(s('Ahmad Khan', 'Ahmed Kahn') >= 70, 'misspelling still surfaces');
  assert.ok(s('Maria Garcia', 'Zaltorin Vexmarr') < 40);
  assert.equal(s('', 'x'), 0);
  assert.ok(jaroWinkler('martha', 'marhta') > 0.95);
});

test('UN parser: individuals, aliases, birth years and entities; refuses anything that is not the list', () => {
  const p = parseUnConsolidatedList(listXml({ count: 3 }));
  assert.equal(p.generatedAt, '2026-11-20T00:00:00.000Z');
  assert.equal(p.entries.length, 3 + 1 + 1);
  const z = p.entries.find((e) => e.ref === 'TST.900')!;
  assert.equal(z.primaryName, 'ZALTORIN VEXMARR QUELLOS');
  assert.deepEqual(z.names.map((n) => n.name), ['ZALTORIN VEXMARR QUELLOS', 'Z. Vexmar Aldoun']);
  assert.deepEqual(z.birthYears, [1972]);
  assert.deepEqual(z.nationalities, ['Testland']);
  assert.equal(p.entries.find((e) => e.ref === 'TSE.100')!.entryType, 'ENTITY');
  assert.throws(() => parseUnConsolidatedList('<html><body>maintenance</body></html>'), /CONSOLIDATED_LIST/);
});

// ---- integration ---------------------------------------------------------------------------------
let app: App;
let master: Client;
let orgA: string, orgB: string;
let maker: User, checker: User, officer: User, auditor: User, admin: User, makerB: User, officerB: User, otherMaker: User;
let hitId: string, screeningId: string;

async function setupOrg(name: string) {
  const org = await master.post('/master/organizations', { name, sector: 'REAL_ESTATE', jurisdiction: 'UAE_MAINLAND', enableCdd: true });
  const t = await master.post(`/master/organizations/${org.body.id}/cdd-templates`, { customerType: 'INDIVIDUAL', name: 'Template (synthetic)' });
  const saved = await master.req('PUT', `/master/organizations/${org.body.id}/cdd-templates/${t.body.id}/draft`, { definition: TEST_TEMPLATE, expectedDraftRev: t.body.draftRev });
  assert.equal((await master.post(`/master/organizations/${org.body.id}/cdd-templates/${t.body.id}/publish`, { expectedDraftRev: saved.body.draftRev })).status, 200);
  return org.body.id as string;
}

/** Creates an approved CDD case for the given name; returns its id and number. */
async function approvedCase(m: User, approver: User, name: string) {
  const created = await m.client.post('/firm/cdd', { customerType: 'INDIVIDUAL' });
  const id = created.body.customer.id;
  let d = await m.client.req('PATCH', `/firm/cdd/${id}/draft`, { answers: { identity: { full_name: name, date_of_birth: '1990-01-31', nationality: 'AE' }, parties: [] }, expectedRowVersion: created.body.customer.rowVersion });
  d = await m.client.upload(`/firm/cdd/${id}/documents`, { categoryId: 'identity_document' }, 'synthetic.pdf', PDF);
  const sub = await m.client.post(`/firm/cdd/${id}/submit`, { expectedRowVersion: d.body.customer.rowVersion });
  assert.equal((await approver.client.post(`/firm/cdd/${id}/approve`, { revisionId: sub.body.revision.id })).status, 200);
  return { id: id as string, number: created.body.customer.customerNumber as string };
}

before(async () => {
  app = await startApp();
  const creds = bootstrapMaster(app.db);
  master = app.client();
  await master.login(creds.email, creds.password);
  orgA = await setupOrg('Screening Firm A (SYNTHETIC)');
  orgB = await setupOrg('Screening Firm B (SYNTHETIC)');
  maker = await onboardUser(app, master, orgA, 'maker@scr-a.test', ['CDD_MAKER']);
  otherMaker = await onboardUser(app, master, orgA, 'maker2@scr-a.test', ['CDD_MAKER']);
  checker = await onboardUser(app, master, orgA, 'checker@scr-a.test', ['CDD_CHECKER']);
  officer = await onboardUser(app, master, orgA, 'officer@scr-a.test', ['COMPLIANCE_OFFICER']);
  auditor = await onboardUser(app, master, orgA, 'auditor@scr-a.test', ['READ_ONLY_AUDITOR']);
  admin = await onboardUser(app, master, orgA, 'admin@scr-a.test', ['FIRM_ADMIN']);
  makerB = await onboardUser(app, master, orgB, 'maker@scr-b.test', ['CDD_MAKER']);
  officerB = await onboardUser(app, master, orgB, 'officer@scr-b.test', ['COMPLIANCE_OFFICER']);
});
after(async () => { await app.stop(); });

const enable = (orgId: string, on: boolean) => master.req('PUT', `/master/organizations/${orgId}/entitlements/M02`, { enabled: on });

test('S01 Off by default; lists are loaded by the refresh job, stored once per change, and a bad download keeps the old list', async () => {
  assert.equal((await officer.client.get('/firm/sanctions/status')).body.error.code, 'MODULE_NOT_ENABLED');
  assert.equal((await enable(orgA, true)).status, 200);
  assert.equal((await enable(orgB, true)).status, 200);
  let st = await officer.client.get('/firm/sanctions/status');
  assert.equal(st.body.lists.find((l: any) => l.source === 'UN').loaded, false, 'nothing loaded before the first refresh');
  assert.equal((await officer.client.post('/firm/sanctions/screen', { name: 'Anyone Atall' })).body.error.code, 'NO_LISTS_LOADED');

  assert.equal((await refreshUnList(app.db, fakeFetch)).outcome, 'CHANGED');
  const v1 = latestVersion(app.db, 'UN');
  assert.equal(v1.entry_count, 332);
  assert.equal(v1.origin, 'AUTO_DOWNLOAD');
  assert.equal((await refreshUnList(app.db, fakeFetch)).outcome, 'UNCHANGED');
  assert.equal(all(app.db, 'SELECT id FROM m02_list_versions').length, 1, 'identical content is not stored again');

  serve('<html>maintenance</html>');
  assert.equal((await refreshUnList(app.db, fakeFetch)).outcome, 'FAILED');
  serve(listXml({ count: 10 }));
  const tiny = await refreshUnList(app.db, fakeFetch);
  assert.equal(tiny.outcome, 'FAILED');
  assert.match(tiny.message, /refusing to replace/);
  serve('x', 503);
  assert.equal((await refreshUnList(app.db, fakeFetch)).outcome, 'FAILED');
  assert.equal(latestVersion(app.db, 'UN').id, v1.id, 'previous version stays in force after failures');

  st = await officer.client.get('/firm/sanctions/status');
  const un = st.body.lists.find((l: any) => l.source === 'UN');
  assert.equal(un.loaded, true);
  assert.equal(un.lastCheckOutcome, 'FAILED');
  assert.ok(un.lastSuccessfulCheckAt);
  const uae = st.body.lists.find((l: any) => l.source === 'UAE');
  assert.deepEqual([uae.loaded, uae.automaticRefresh], [false, true], 'UAE list is checked automatically but nothing is loaded until its first refresh (S10)');
  serve(listXml());
});

test('S02 Manual screening: exact, alias, partial and below-threshold results; list versions and missing lists recorded', async () => {
  assert.equal((await auditor.client.post('/firm/sanctions/screen', { name: 'Zaltorin Vexmarr Quellos' })).status, 403, 'auditor is read-only');
  assert.equal((await admin.client.get('/firm/sanctions/status')).status, 403);
  assert.equal((await master.get('/firm/sanctions/status')).status, 403);
  assert.equal((await maker.client.post('/firm/sanctions/screen', { name: '' })).status, 400);

  const r = await maker.client.post('/firm/sanctions/screen', { name: 'Zaltorin Vexmarr Quellos', birthYear: 1972 });
  assert.equal(r.status, 201);
  screeningId = r.body.id;
  assert.equal(r.body.status, 'PENDING_REVIEW');
  assert.equal(r.body.hits[0].score, 100);
  assert.equal(r.body.hits[0].band, 'POTENTIAL');
  assert.equal(r.body.hits[0].birthYearMatch, 'MATCH');
  assert.equal(r.body.hits[0].entry.primaryName, 'ZALTORIN VEXMARR QUELLOS');
  hitId = r.body.hits[0].id;
  assert.deepEqual(r.body.listsUsed.map((l: any) => l.source), ['UN', 'INTERNAL'], 'the firm\'s own watchlist is always searched as well');
  assert.deepEqual(r.body.listsMissing, ['UAE', 'OFAC', 'EU', 'UK'], 'a result never silently covers a list that was not loaded');
  assert.ok(r.body.listsUsed[0].fetchedAt && r.body.listsUsed[0].versionId);

  const alias = await maker.client.post('/firm/sanctions/screen', { name: 'z vexmar aldoun' });
  assert.equal(alias.body.hits[0].matchedKind, 'ALIAS');
  assert.ok(alias.body.hits[0].score >= 85);
  const wrongYear = await maker.client.post('/firm/sanctions/screen', { name: 'Zaltorin Vexmarr', birthYear: 1999 });
  assert.equal(wrongYear.body.hits[0].birthYearMatch, 'NO_MATCH');
  const entity = await maker.client.post('/firm/sanctions/screen', { name: 'orbital crimson holdings ltd', subjectType: 'ENTITY' });
  assert.equal(entity.body.hits[0].source, 'UN');
  assert.ok(entity.body.hits[0].score >= 85);

  const part = await maker.client.post('/firm/sanctions/screen', { name: 'Zaltorin Quellos' });
  assert.ok(part.body.hits.length >= 1 && part.body.hits[0].score < 100, 'partial name still found, with a lower score');
  const none = await maker.client.post('/firm/sanctions/screen', { name: 'Maria Garcia Lopez' });
  assert.equal(none.body.status, 'NO_MATCH');
  assert.equal(none.body.hits.filter((h: any) => h.band === 'POTENTIAL').length, 0);
  assert.doesNotMatch(JSON.stringify(all(app.db, 'SELECT details FROM audit_events')), /Zaltorin|Vexmar|Maria Garcia/, 'no searched names in the audit log');
});

test('S03 Threshold and lowest score are per firm; below-threshold results stay visible; Master configures, firms cannot', async () => {
  const base = `/master/organizations/${orgA}/screening-settings`;
  assert.deepEqual([(await master.get(base)).body.thresholdPct, (await master.get(base)).body.floorPct], [80, 80], 'the default is 80%: only matches of 80% or more are kept');
  assert.equal((await master.req('PUT', base, { thresholdPct: 70, floorPct: 80 })).status, 400);
  assert.equal((await master.req('PUT', base, { thresholdPct: 120, floorPct: 60 })).status, 400);
  assert.equal((await officer.client.req('PUT', base, { thresholdPct: 90, floorPct: 60 })).status, 403);
  assert.equal((await master.req('PUT', base, { thresholdPct: 100, floorPct: 60 })).status, 200);
  const strict = await maker.client.post('/firm/sanctions/screen', { name: 'z vexmar aldoun x' });
  const h = strict.body.hits.find((x: any) => x.source === 'UN');
  assert.ok(h.score < 100);
  assert.equal(h.band, 'BELOW_THRESHOLD', 'below the firm threshold, but still listed');
  assert.equal(strict.body.status, 'NO_MATCH');
  assert.equal(strict.body.thresholdPct, 100);
  assert.equal((await master.req('PUT', base, { thresholdPct: 80, floorPct: 80 })).status, 200);
  assert.equal(all(app.db, "SELECT 1 FROM audit_events WHERE action = 'SCREENING_SETTINGS_CHANGED'").length, 2);
  const b = await officerB.client.post('/firm/sanctions/screen', { name: 'z vexmar aldoun x' });
  assert.equal(b.body.thresholdPct, 80, "firm B keeps its own default");
});

test('S04 Screening roles decide (the auditor cannot); reason required; one decision per result; decisions are permanent', async () => {
  assert.equal((await auditor.client.post(`/firm/sanctions/hits/${hitId}/decision`, { decision: 'FALSE_MATCH', reason: 'try' })).status, 403);
  assert.equal((await maker.client.post(`/firm/sanctions/hits/${hitId}/decision`, { decision: 'FALSE_MATCH', reason: '' })).status, 400, 'a maker needs a reason too');
  assert.equal((await officer.client.post(`/firm/sanctions/hits/${hitId}/decision`, { decision: 'FALSE_MATCH', reason: '' })).status, 400);
  assert.equal((await officer.client.post(`/firm/sanctions/hits/${hitId}/decision`, { decision: 'MAYBE', reason: 'unclear' })).status, 400);
  assert.equal((await officerB.client.post(`/firm/sanctions/hits/${hitId}/decision`, { decision: 'FALSE_MATCH', reason: 'other firm' })).status, 404);
  const ok = await officer.client.post(`/firm/sanctions/hits/${hitId}/decision`, { decision: 'TRUE_MATCH', reason: 'Date of birth and nationality agree. REASON-XY' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.status, 'TRUE_MATCH');
  assert.equal(ok.body.hits[0].decision.by, 'officer (test)');
  assert.equal((await officer.client.post(`/firm/sanctions/hits/${hitId}/decision`, { decision: 'FALSE_MATCH', reason: 'changed my mind' })).status, 409);
  assert.throws(() => app.db.exec(`UPDATE m02_decisions SET decision = 'FALSE_MATCH'`), /immutable/);
  assert.throws(() => app.db.exec('DELETE FROM m02_decisions'), /cannot be deleted/);
  assert.throws(() => app.db.exec('DELETE FROM m02_screenings'), /cannot be deleted/);
  assert.doesNotMatch(JSON.stringify(all(app.db, 'SELECT details FROM audit_events')), /REASON-XY/, 'reason text stays out of the audit log');
  assert.ok(all(app.db, "SELECT 1 FROM audit_events WHERE action = 'SANCTIONS_DECISION'").length >= 1);
});

test('S05 Visibility and tenant isolation of screenings', async () => {
  assert.equal((await officer.client.get(`/firm/sanctions/screenings/${screeningId}`)).status, 200);
  assert.equal((await auditor.client.get(`/firm/sanctions/screenings/${screeningId}`)).status, 200);
  assert.equal((await maker.client.get(`/firm/sanctions/screenings/${screeningId}`)).status, 200, 'the maker who ran it');
  assert.equal((await otherMaker.client.get(`/firm/sanctions/screenings/${screeningId}`)).status, 404, 'another maker cannot see it');
  assert.equal((await officerB.client.get(`/firm/sanctions/screenings/${screeningId}`)).status, 404);
  assert.equal((await officerB.client.get('/firm/sanctions/screenings')).body.total, 1, 'firm B sees only its own');
  const list = await officer.client.get('/firm/sanctions/screenings?status=TRUE_MATCH');
  assert.equal(list.body.total, 1);
  assert.equal((await officer.client.get('/firm/sanctions/screenings?q=orbital')).body.total, 1);
  const forged = await officerB.client.req('GET', `/firm/sanctions/screenings?orgId=${orgA}`, undefined, { 'x-org-id': orgA });
  assert.equal(forged.body.total, 1);
});

let caseA: { id: string; number: string };
test('S06 Screening a CDD case uses the name stored in the case, never one supplied by the browser; history and status per customer', async () => {
  caseA = await approvedCase(maker, checker, 'Zaltorin Vexmarr Quellos');
  const r = await maker.client.post('/firm/sanctions/screen-customer', { customerId: caseA.id, name: 'Totally Different Name' });
  assert.equal(r.status, 201);
  assert.equal(r.body.subjectName, 'Zaltorin Vexmarr Quellos', 'name comes from the case');
  assert.equal(r.body.customerNumber, caseA.number);
  assert.equal(r.body.status, 'PENDING_REVIEW');
  assert.equal(r.body.trigger, 'CDD_CASE');
  assert.equal((await otherMaker.client.post('/firm/sanctions/screen-customer', { customerId: caseA.id })).status, 404);
  assert.equal((await makerB.client.post('/firm/sanctions/screen-customer', { customerId: caseA.id })).status, 404);
  assert.equal((await auditor.client.post('/firm/sanctions/screen-customer', { customerId: caseA.id })).status, 403);
  const hist = await checker.client.get(`/firm/sanctions/customers/${caseA.id}`);
  assert.equal(hist.body.history.length, 1);
  assert.equal(hist.body.latest.status, 'PENDING_REVIEW');
  assert.equal((await otherMaker.client.get(`/firm/sanctions/customers/${caseA.id}`)).status, 404);
  const draft = await maker.client.post('/firm/cdd', { customerType: 'INDIVIDUAL' });
  assert.equal((await maker.client.post('/firm/sanctions/screen-customer', { customerId: draft.body.customer.id })).status, 400, 'a case without a name cannot be screened');
});

test('S07 Daily re-screening: name only, after-list-update; false match carried forward (labelled); true match never carried; officers alerted once', async () => {
  const hist0 = await officer.client.get(`/firm/sanctions/customers/${caseA.id}`);
  const hit = (await officer.client.get(`/firm/sanctions/screenings/${hist0.body.latest.id}`)).body.hits[0];
  assert.equal((await officer.client.post(`/firm/sanctions/hits/${hit.id}/decision`, { decision: 'FALSE_MATCH', reason: 'Different person, DOB differs. FALSE-RSN' })).body.status, 'FALSE_MATCH');

  const { runDailyRescreen } = await import('../src/modules/m02-sanctions/screening.ts');
  const day1 = runDailyRescreen(app.db);
  assert.equal(day1.screened, 1, 'one approved customer in firm A with M02 on; firm B has none');
  assert.equal(day1.newPending, 0, 'decided false match is carried forward: no new alert');
  let hist = await officer.client.get(`/firm/sanctions/customers/${caseA.id}`);
  assert.equal(hist.body.history.length, 2);
  assert.equal(hist.body.latest.status, 'FALSE_MATCH');
  assert.equal(hist.body.latest.trigger, 'DAILY_RESCREEN');
  assert.equal(hist.body.latest.runBy, 'system (daily re-screening)');
  const carried = (await officer.client.get(`/firm/sanctions/screenings/${hist.body.latest.id}`)).body.hits[0].decision;
  assert.equal(carried.carriedForward, true);
  assert.match(carried.reason, /Carried forward/);

  // The list entry changes (new alias): the old decision no longer applies and the officer is alerted.
  serve(listXml({ extraAlias: 'Zaltorin Quellos Vexmarr Jr', generated: '2026-11-21T00:00:00.000Z' }));
  assert.equal((await refreshUnList(app.db, fakeFetch)).outcome, 'CHANGED');
  assert.equal(all(app.db, 'SELECT id FROM m02_list_versions').length, 2);
  const day2 = runDailyRescreen(app.db);
  assert.equal(day2.newPending, 1);
  hist = await officer.client.get(`/firm/sanctions/customers/${caseA.id}`);
  assert.equal(hist.body.latest.status, 'PENDING_REVIEW', 'changed list entry needs a fresh decision');
  const notes = (await officer.client.get('/firm/notifications')).body.filter((n: any) => /potential match/.test(n.message));
  assert.equal(notes.length, 1);
  assert.ok(notes[0].link.startsWith('/sanctions/'));
  assert.equal((await checker.client.get('/firm/notifications')).body.filter((n: any) => /potential match/.test(n.message)).length, 0, 'only Compliance Officers are alerted');
  assert.equal(runDailyRescreen(app.db).newPending, 0, 'no repeat alert while it stays pending');

  const latest = (await officer.client.get(`/firm/sanctions/screenings/${hist.body.latest.id}`)).body.hits[0];
  assert.equal((await officer.client.post(`/firm/sanctions/hits/${latest.id}/decision`, { decision: 'TRUE_MATCH', reason: 'Confirmed after enquiries' })).body.status, 'TRUE_MATCH');
  runDailyRescreen(app.db);
  hist = await officer.client.get(`/firm/sanctions/customers/${caseA.id}`);
  assert.equal(hist.body.latest.status, 'PENDING_REVIEW', 'a true match is never carried forward automatically');
});

test('S08 Scheduler: lists refresh hourly, names re-screened daily; due-ness is stored, so a sleeping laptop catches up', async () => {
  run(app.db, 'DELETE FROM m02_job_state');
  serve(listXml({ extraAlias: 'Zaltorin Quellos Vexmarr Jr', generated: '2026-11-21T00:00:00.000Z' }));
  assert.deepEqual(await runDueJobs(app.db, fakeFetch), { refreshed: true, rescreened: true }, 'first pass runs both');
  assert.deepEqual(await runDueJobs(app.db, fakeFetch), { refreshed: false, rescreened: false }, 'nothing due right after');
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  run(app.db, "UPDATE m02_job_state SET last_started_at = ? WHERE job = 'LIST_REFRESH'", ago(61 * 60_000));
  assert.deepEqual(await runDueJobs(app.db, fakeFetch), { refreshed: true, rescreened: false }, 'hourly refresh only');
  run(app.db, "UPDATE m02_job_state SET last_started_at = ? WHERE job = 'DAILY_RESCREEN'", ago(25 * 3600_000));
  assert.deepEqual(await runDueJobs(app.db, fakeFetch), { refreshed: false, rescreened: true }, 'daily re-screening only');
  run(app.db, "UPDATE m02_job_state SET last_started_at = ? WHERE job = 'LIST_REFRESH'", ago(59 * 60_000));
  assert.equal((await runDueJobs(app.db, fakeFetch)).refreshed, false, 'not yet an hour');
  const st = await officer.client.get('/firm/sanctions/status');
  assert.deepEqual(st.body.jobs.map((j: any) => [j.job, j.everyHours]), [['LIST_REFRESH', 1], ['DAILY_RESCREEN', 24]]);
  assert.match(st.body.jobs.find((j: any) => j.job === 'DAILY_RESCREEN').message, /customer name\(s\) screened/);
  const failing: Fetcher = async () => { throw new Error('network down'); };
  run(app.db, "UPDATE m02_job_state SET last_started_at = ? WHERE job = 'LIST_REFRESH'", ago(61 * 60_000));
  await runDueJobs(app.db, failing);
  const after = await officer.client.get('/firm/sanctions/status');
  assert.equal(after.body.lists.find((l: any) => l.source === 'UN').lastCheckOutcome, 'FAILED');
  assert.equal(after.body.lists.find((l: any) => l.source === 'UN').loaded, true, 'last good list stays usable');
});

test('S09 Reports show the real screening result; CDD reports without M02 still say not available', async () => {
  const mk = (orgId: string, on: boolean) => master.req('PUT', `/master/organizations/${orgId}/entitlements/M13`, { enabled: on });
  await mk(orgA, true);
  await mk(orgB, true);
  const rep = await officer.client.get('/firm/reports/customers');
  const row = rep.body.rows.find((x: any) => x.customerNumber === caseA.number);
  assert.match(row.screening, /^Pending review \(screened \d{2}-[A-Z][a-z]{2}-\d{4}; lists not available: OFAC, EU, UK\)$/, 'UN and UAE were loaded by the scheduler test before this; the other three were not');
  assert.equal(rep.body.screening.enabled, true);
  const draftRow = rep.body.rows.find((x: any) => x.status === 'DRAFT');
  assert.equal(draftRow.screening, 'Not screened');
  const xl = await officer.client.get('/firm/reports/customers.pdf');
  assert.equal(xl.status, 200);
  assert.equal((await enable(orgA, false)).status, 200);
  assert.match((await officer.client.get('/firm/reports/customers')).body.rows[0].screening, /not available.*not enabled/i);
  assert.equal((await officer.client.get('/firm/sanctions/status')).status, 403);
  assert.equal((await officer.client.get('/firm/cdd')).status, 200, 'CDD unaffected');
  assert.equal(all(app.db, 'SELECT id FROM m02_screenings WHERE org_id = ?', orgA).length > 5, true, 'history is kept while switched off');
  assert.equal(verifyAuditChain(app.db), null);
});

test('UAE parser: reads listed individuals, organizations and entities; never the removed-from-list sheets; refuses a changed layout', () => {
  const p = parseUaeLocalList(uaeWorkbook());
  assert.equal(p.entries.length, 110 + 1 + 1);
  const k = p.entries.find((e) => e.ref === 'IND-111')!;
  assert.deepEqual(k.names.map((n) => [n.name, n.kind]), [['KHARWAN ZELTOQ BAHRIM', 'PRIMARY'], ['خروان زلتق بحريم', 'ORIGINAL_SCRIPT']]);
  assert.deepEqual(k.birthYears, [1971]);
  assert.equal(k.listedOn, '2022');
  assert.equal(k.entryType, 'INDIVIDUAL');
  assert.equal(p.entries.find((e) => e.ref === 'ENT-1')!.entryType, 'ENTITY');
  assert.equal(p.entries.some((e) => e.names.some((n) => /REMOVED SYNTHETIC/.test(n.name))), false, 'delisted persons are never screened');
  assert.throws(() => parseUaeLocalList(uaeWorkbook({ noLatinColumn: true })), /layout changed/);
  const other = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(other, XLSX.utils.aoa_to_sheet([['something else']]), 'x');
  assert.throws(() => parseUaeLocalList(Buffer.from(XLSX.write(other, { type: 'buffer', bookType: 'biff8' }))), /Not the UAE Local Terrorist List/);
  assert.deepEqual(['1/1/65', '7/13/89', '1959', '-', ''].map(birthYearOf), [1965, 1989, 1959, null, null]);
});

test('S10 UAE Local Terrorist List: found through the official page, stored once per change, screened (Latin and Arabic), failures keep the old list', async () => {
  assert.equal(await discoverUaeFileUrl(fakeFetch), `https://www.uaeiec.gov.ae/API/Upload/DownloadFile?FileID=${FILE_ID}`, 'the Excel link, not the PDF link');
  const saved = uaePage;
  uaePage = '<a href="https://evil.example/API/Upload/DownloadFile?FileID=' + FILE_ID + '">x</a>';
  assert.match(await discoverUaeFileUrl(fakeFetch), /FileID=0433bfdb/, 'a link to another host is never followed; the last known official link is used');
  uaePage = saved;

  const first = await refreshUaeList(app.db, fakeFetch);
  assert.ok(['CHANGED', 'UNCHANGED'].includes(first.outcome), first.message);
  const v = latestVersion(app.db, 'UAE');
  assert.equal(v.entry_count, 112);
  assert.equal((await refreshUaeList(app.db, fakeFetch)).outcome, 'UNCHANGED');
  const versions = all(app.db, "SELECT id FROM m02_list_versions WHERE source = 'UAE'").length;

  assert.equal((await enable(orgA, true)).status, 200);
  const latin = await officer.client.post('/firm/sanctions/screen', { name: 'Kharwan Zeltoq Bahrim', birthYear: 1971 });
  assert.equal(latin.status, 201);
  const uae = latin.body.hits.find((h: any) => h.source === 'UAE');
  assert.equal(uae.score, 100);
  assert.equal(uae.birthYearMatch, 'MATCH');
  assert.deepEqual(latin.body.listsMissing, ['OFAC', 'EU', 'UK'], 'UN and UAE were covered; the other lists were not loaded in this test and the result says so');
  assert.deepEqual(latin.body.listsUsed.map((l: any) => l.source).sort(), ['INTERNAL', 'UAE', 'UN']);
  const arabic = await officer.client.post('/firm/sanctions/screen', { name: 'خروان زلتق بحريم' });
  assert.equal(arabic.body.hits[0].source, 'UAE');
  assert.equal(arabic.body.hits[0].score, 100);
  assert.equal(arabic.body.hits[0].matchedKind, 'ORIGINAL_SCRIPT');
  const entity = await officer.client.post('/firm/sanctions/screen', { name: 'Phantom Horizon Trading', subjectType: 'ENTITY' });
  assert.equal(entity.body.hits[0].entry.entryType, 'ENTITY');
  const removed = await officer.client.post('/firm/sanctions/screen', { name: 'Removed Synthetic Person' });
  assert.equal(removed.body.hits.filter((h: any) => h.source === 'UAE').length, 0, 'a person removed from the list is not found');

  const good = uaeFile;
  uaeFile = Buffer.from('<html>error page</html>');
  assert.equal((await refreshUaeList(app.db, fakeFetch)).outcome, 'FAILED');
  uaeFile = uaeWorkbook({ individuals: 20 });
  const tiny = await refreshUaeList(app.db, fakeFetch);
  assert.equal(tiny.outcome, 'FAILED');
  assert.match(tiny.message, /refusing to replace/);
  assert.equal(all(app.db, "SELECT id FROM m02_list_versions WHERE source = 'UAE'").length, versions, 'bad downloads store nothing');
  assert.equal(latestVersion(app.db, 'UAE').id, v.id);
  uaeFile = good;
  const st = await officer.client.get('/firm/sanctions/status');
  const uaeStatus = st.body.lists.find((l: any) => l.source === 'UAE');
  assert.deepEqual([uaeStatus.loaded, uaeStatus.automaticRefresh, uaeStatus.entryCount], [true, true, 112]);
  assert.equal(uaeStatus.lastCheckOutcome, 'FAILED');
  assert.ok(requested.some((u) => u.startsWith('https://www.uaeiec.gov.ae/API/Upload/DownloadFile')));
  assert.equal(verifyAuditChain(app.db), null);
});
