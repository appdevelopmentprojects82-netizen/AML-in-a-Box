/**
 * M13 reports acceptance tests, through the real HTTP API against throw-away data. Synthetic data only.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { all } from '../src/platform/db.ts';
import { Client, PDF, TEST_TEMPLATE, bootstrapMaster, onboardUser, startApp } from './helpers.ts';

type App = Awaited<ReturnType<typeof startApp>>;
type User = Awaited<ReturnType<typeof onboardUser>>;

let app: App;
let master: Client;
let orgA: string, orgB: string;
let maker: User, maker2: User, checker: User, auditor: User, admin: User, makerB: User, checkerB: User;
const cases: Record<string, { id: string; number: string }> = {};

// The shared test template plus a phone field and a list name.
const TEMPLATE = {
  ...TEST_TEMPLATE,
  sections: TEST_TEMPLATE.sections.map((s) => (s.id !== 'identity' ? s : { ...s, fields: [...s.fields, { id: 'phone', label: 'Phone', type: 'text', required: false }] })),
};

async function setupOrg(name: string) {
  const org = await master.post('/master/organizations', { name, sector: 'REAL_ESTATE', jurisdiction: 'UAE_MAINLAND', enableCdd: true });
  const t = await master.post(`/master/organizations/${org.body.id}/cdd-templates`, { customerType: 'INDIVIDUAL', name: 'Template (synthetic)' });
  const saved = await master.req('PUT', `/master/organizations/${org.body.id}/cdd-templates/${t.body.id}/draft`, { definition: TEMPLATE, expectedDraftRev: t.body.draftRev });
  assert.equal((await master.post(`/master/organizations/${org.body.id}/cdd-templates/${t.body.id}/publish`, { expectedDraftRev: saved.body.draftRev })).status, 200);
  return org.body.id as string;
}

/** Creates a case with the given contact details; optionally submits and approves it. */
async function makeCase(key: string, m: User, name: string, opts: { phone?: string; email?: string; approve?: User; submit?: boolean } = {}) {
  const created = await m.client.post('/firm/cdd', { customerType: 'INDIVIDUAL' });
  assert.equal(created.status, 201);
  const id = created.body.customer.id;
  const answers = { identity: { full_name: name, date_of_birth: '1990-01-31', nationality: 'AE', ...(opts.email ? { email: opts.email } : {}), ...(opts.phone ? { phone: opts.phone } : {}) }, parties: [] };
  let d = await m.client.req('PATCH', `/firm/cdd/${id}/draft`, { answers, expectedRowVersion: created.body.customer.rowVersion });
  assert.equal(d.status, 200);
  cases[key] = { id, number: created.body.customer.customerNumber };
  if (opts.submit || opts.approve) {
    d = await m.client.upload(`/firm/cdd/${id}/documents`, { categoryId: 'identity_document' }, 'synthetic.pdf', PDF);
    const sub = await m.client.post(`/firm/cdd/${id}/submit`, { expectedRowVersion: d.body.customer.rowVersion, comment: 'Maker comment RPT-1' });
    assert.equal(sub.status, 200);
    if (opts.approve) assert.equal((await opts.approve.client.post(`/firm/cdd/${id}/approve`, { revisionId: sub.body.revision.id, comment: 'Approver comment RPT-2' })).status, 200);
  }
}

const xlsx = async (buf: Buffer) => { const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf as any); return wb; };

before(async () => {
  app = await startApp();
  const creds = bootstrapMaster(app.db);
  master = app.client();
  await master.login(creds.email, creds.password);
  orgA = await setupOrg('Report Firm A (SYNTHETIC)');
  orgB = await setupOrg('Report Firm B (SYNTHETIC)');
  maker = await onboardUser(app, master, orgA, 'maker@rpt-a.test', ['CDD_MAKER']);
  maker2 = await onboardUser(app, master, orgA, 'maker2@rpt-a.test', ['CDD_MAKER']);
  checker = await onboardUser(app, master, orgA, 'checker@rpt-a.test', ['CDD_CHECKER']);
  auditor = await onboardUser(app, master, orgA, 'auditor@rpt-a.test', ['READ_ONLY_AUDITOR']);
  admin = await onboardUser(app, master, orgA, 'admin@rpt-a.test', ['FIRM_ADMIN']);
  makerB = await onboardUser(app, master, orgB, 'maker@rpt-b.test', ['CDD_MAKER']);
  checkerB = await onboardUser(app, master, orgB, 'checker@rpt-b.test', ['CDD_CHECKER']);
  await makeCase('alice', maker, 'Alice Synthetic', { phone: '+971 50 123 4567', email: 'alice@example.test', approve: checker });
  await makeCase('bob', maker, 'Bob Synthetic', { phone: '0551112222', email: 'bob@example.test', submit: true });
  await makeCase('carol', maker2, 'Carol =Formula', { email: 'carol@example.test' });
  await makeCase('dave', makerB, 'Dave Other-Firm', { phone: '+971 50 123 4567', approve: checkerB });
});
after(async () => { await app.stop(); });

const enable = (orgId: string, on: boolean) => master.req('PUT', `/master/organizations/${orgId}/entitlements/M13`, { enabled: on });

test('R01 Off by default: reports API refused until the Master enables M13', async () => {
  const r = await checker.client.get('/firm/reports/customers');
  assert.equal(r.status, 403);
  assert.equal(r.body.error.code, 'MODULE_NOT_ENABLED');
  assert.equal((await enable(orgA, true)).status, 200);
  assert.equal((await enable(orgB, true)).status, 200);
  assert.equal((await checker.client.get('/firm/reports/customers')).status, 200);
});

test('R02 Customer report: number, name, creation time, submission, approval date and approver; screening is not faked', async () => {
  const r = await checker.client.get('/firm/reports/customers');
  assert.equal(r.body.total, 3, 'whole firm A, not firm B');
  const alice = r.body.rows.find((x: any) => x.customerNumber === cases.alice.number);
  assert.equal(alice.name, 'Alice Synthetic');
  assert.equal(alice.status, 'APPROVED');
  assert.ok(alice.createdAt && alice.firstSubmittedAt && alice.approvedAt);
  assert.equal(alice.approvedBy, 'checker (test)');
  assert.equal(alice.createdBy, 'maker (test)');
  assert.equal(alice.phone, '+971 50 123 4567');
  assert.equal(alice.email, 'alice@example.test');
  const carol = r.body.rows.find((x: any) => x.name.startsWith('Carol'));
  assert.equal(carol.approvedAt, null);
  assert.equal(carol.firstSubmittedAt, null);
  assert.equal(r.body.screening.enabled, false);
  for (const row of r.body.rows) assert.match(row.screening, /not available.*M02 is not enabled/i);
  assert.ok(r.body.rows.every((x: any) => !/true match|false match/i.test(x.screening)), 'no invented screening results');
});

test('R03 Date range, date basis and filters', async () => {
  const today = new Date().toISOString().slice(0, 10);
  assert.equal((await checker.client.get(`/firm/reports/customers?from=${today}&to=${today}`)).body.total, 3);
  assert.equal((await checker.client.get('/firm/reports/customers?from=2000-01-01&to=2000-12-31')).body.total, 0);
  assert.equal((await checker.client.get(`/firm/reports/customers?from=${today}`)).body.total, 3);
  const approved = await checker.client.get(`/firm/reports/customers?basis=approved&from=${today}&to=${today}`);
  assert.deepEqual(approved.body.rows.map((x: any) => x.customerNumber), [cases.alice.number], 'only approved cases on the approved-date basis');
  assert.equal((await checker.client.get('/firm/reports/customers?status=DRAFT')).body.total, 1);
  assert.equal((await checker.client.get('/firm/reports/customers?status=PENDING_APPROVAL')).body.rows[0].name, 'Bob Synthetic');
  assert.equal((await checker.client.get('/firm/reports/customers?type=COMPANY')).body.total, 0);
  for (const bad of ['from=2026-13-40', 'from=yesterday', 'basis=other', 'status=NOPE', `from=${today}&to=2000-01-01`]) {
    assert.equal((await checker.client.get(`/firm/reports/customers?${bad}`)).status, 400, bad);
  }
});

test('R04 Excel export: valid workbook with all columns, real dates, filters recorded; PDF export is a PDF', async () => {
  const x = await checker.client.get('/firm/reports/customers.xlsx');
  assert.equal(x.status, 200);
  assert.match(x.headers.get('content-type') ?? '', /spreadsheetml/);
  assert.match(x.headers.get('content-disposition') ?? '', /cdd-customer-report-\d{4}-\d{2}-\d{2}\.xlsx/);
  const wb = await xlsx(x.body);
  assert.deepEqual(wb.worksheets.map((w) => w.name), ['Report info', 'Customers']);
  const ws = wb.getWorksheet('Customers')!;
  assert.equal(ws.rowCount, 4);
  const headers = (ws.getRow(1).values as any[]).slice(1);
  for (const h of ['Customer number', 'Customer name', 'Case created (date and time, UTC)', 'CDD approved (date and time, UTC)', 'Phone', 'E-mail', 'Screening final result (true match / false match)']) {
    assert.ok(headers.includes(h), `missing column ${h}`);
  }
  const row = (ws.getRows(2, 3) ?? []).find((rw) => rw.getCell(1).value === cases.alice.number)!;
  assert.equal(row.getCell(2).value, 'Alice Synthetic');
  assert.ok(row.getCell(5).value instanceof Date, 'created is a real date');
  assert.ok(row.getCell(8).value instanceof Date, 'approved is a real date');
  assert.match(String(row.getCell(13).value), /not available/i);
  const formula = (ws.getRows(2, 3) ?? []).find((rw) => String(rw.getCell(2).value).startsWith('Carol'))!;
  assert.equal(typeof formula.getCell(2).value, 'string', 'a name starting with = is stored as text, never as a formula');
  const info = wb.getWorksheet('Report info')!;
  assert.match(JSON.stringify(info.getSheetValues()), /checker \(test\)/);

  const p = await checker.client.get('/firm/reports/customers.pdf?status=APPROVED');
  assert.equal(p.status, 200);
  assert.equal(p.body.subarray(0, 5).toString(), '%PDF-');
  assert.match(p.headers.get('content-type') ?? '', /application\/pdf/);
  const exports = all(app.db, "SELECT details FROM audit_events WHERE action = 'REPORT_EXPORTED'").map((e) => JSON.parse(e.details));
  assert.deepEqual(exports.map((e) => [e.report, e.format]), [['CUSTOMER_LIST', 'xlsx'], ['CUSTOMER_LIST', 'pdf']]);
  assert.doesNotMatch(JSON.stringify(exports), /Alice|alice@|971/, 'no names or contact details in the audit log');
});

test('R05 Search by customer name, number, e-mail and phone number', async () => {
  const q = async (s: string) => (await checker.client.get(`/firm/reports/search?q=${encodeURIComponent(s)}`)).body.rows.map((r: any) => r.name);
  assert.deepEqual(await q('alice'), ['Alice Synthetic']);
  assert.deepEqual(await q('BOB SYN'), ['Bob Synthetic']);
  assert.deepEqual(await q(cases.bob.number), ['Bob Synthetic']);
  assert.deepEqual(await q('carol@example'), ['Carol =Formula']);
  assert.deepEqual(await q('+971 50 123 4567'), ['Alice Synthetic']);
  assert.deepEqual(await q('0501234567'), ['Alice Synthetic'], 'phone digits match ignoring spaces and prefixes of the stored text');
  assert.deepEqual(await q('1112222'), ['Bob Synthetic']);
  assert.deepEqual(await q('nobody-here'), []);
  assert.deepEqual(await q('a'), [], 'too short to search');
});

test('R06 Customer detail report: all information, case trail with comments, documents, no invented screening', async () => {
  const d = await checker.client.get(`/firm/reports/customers/${cases.alice.id}`);
  assert.equal(d.status, 200);
  assert.equal(d.body.row.customerNumber, cases.alice.number);
  const flat = d.body.sections.flatMap((s: any) => s.entries.flatMap((e: any) => e.fields));
  assert.equal(flat.find((f: any) => f.label === 'Full name').value, 'Alice Synthetic');
  assert.equal(flat.find((f: any) => f.label === 'Nationality').value, 'United Arab Emirates');
  assert.equal(flat.find((f: any) => f.label === 'Date of birth').value, '31-Jan-1990');
  assert.equal(d.body.documents.length, 1);
  assert.equal(d.body.documents[0].category, 'Identity document');
  assert.deepEqual(d.body.trail.map((e: any) => e.action), ['Case Created', 'Submitted for Approval by Maker', 'Approved by Checker']);
  assert.deepEqual(d.body.trail.map((e: any) => e.comment), ['', 'Maker comment RPT-1', 'Approver comment RPT-2']);
  assert.equal(d.body.archive, null, 'archive section only when M10 is enabled');
  assert.equal(d.body.screening.enabled, false);
  assert.match(d.body.screening.text, /not available/i);

  const x = await auditor.client.get(`/firm/reports/customers/${cases.alice.id}/detail.xlsx`);
  assert.equal(x.status, 200);
  assert.match(x.headers.get('content-disposition') ?? '', new RegExp(`${cases.alice.number}-detail-report\\.xlsx`));
  const wb = await xlsx(x.body);
  assert.deepEqual(wb.worksheets.map((w) => w.name), ['Report info', 'Customer', 'CDD answers', 'Documents', 'Revisions and decisions', 'Customer history']);
  assert.match(JSON.stringify(wb.getWorksheet('CDD answers')!.getSheetValues()), /Alice Synthetic/);
  assert.match(JSON.stringify(wb.getWorksheet('Revisions and decisions')!.getSheetValues()), /Approver comment RPT-2/);
  const p = await auditor.client.get(`/firm/reports/customers/${cases.alice.id}/detail.pdf`);
  assert.equal(p.status, 200);
  assert.equal(p.body.subarray(0, 5).toString(), '%PDF-');
  assert.ok(p.body.length > 2000);
});

test('R07 Archive section appears in the detail report when M10 is enabled', async () => {
  assert.equal((await master.req('PUT', `/master/organizations/${orgA}/entitlements/M10`, { enabled: true })).status, 200);
  const officer = await onboardUser(app, master, orgA, 'officer@rpt-a.test', ['COMPLIANCE_OFFICER']);
  assert.equal((await officer.client.post('/firm/archive/migrate')).status, 200);
  const d = await checker.client.get(`/firm/reports/customers/${cases.alice.id}`);
  assert.equal(d.body.archive.length, 1);
  assert.equal(d.body.archive[0].status, 'RETAINED');
  assert.ok(!('storageKey' in d.body.archive[0]) && !JSON.stringify(d.body.archive).includes('.bin'), 'no storage details leak');
  const wb = await xlsx((await checker.client.get(`/firm/reports/customers/${cases.alice.id}/detail.xlsx`)).body);
  assert.ok(wb.getWorksheet('Archive (M10)'));
});

test('R08 Access follows CDD visibility: maker sees own cases only; other firm and vendor see nothing', async () => {
  const mine = await maker.client.get('/firm/reports/customers');
  assert.deepEqual(mine.body.rows.map((r: any) => r.name).sort(), ['Alice Synthetic', 'Bob Synthetic']);
  assert.deepEqual((await maker2.client.get('/firm/reports/customers')).body.rows.map((r: any) => r.name), ['Carol =Formula']);
  assert.equal((await maker.client.get(`/firm/reports/search?q=carol`)).body.rows.length, 0, 'search is scoped too');
  assert.equal((await maker.client.get(`/firm/reports/customers/${cases.carol.id}`)).status, 404);
  assert.equal((await maker.client.get(`/firm/reports/customers/${cases.carol.id}/detail.pdf`)).status, 404);
  assert.equal((await maker.client.get(`/firm/reports/customers/${cases.alice.id}`)).status, 200);

  assert.equal((await makerB.client.get(`/firm/reports/customers/${cases.alice.id}`)).status, 404);
  assert.equal((await makerB.client.get(`/firm/reports/customers/${cases.alice.id}/detail.xlsx`)).status, 404);
  const b = await checkerB.client.get('/firm/reports/customers');
  assert.deepEqual(b.body.rows.map((r: any) => r.name), ['Dave Other-Firm']);
  assert.deepEqual((await checkerB.client.get('/firm/reports/search?q=971')).body.rows.map((r: any) => r.name), ['Dave Other-Firm'], 'same phone number in another firm is not mixed in');
  const forged = await checkerB.client.req('GET', `/firm/reports/customers?orgId=${orgA}`, undefined, { 'x-org-id': orgA });
  assert.equal(forged.body.total, 1);

  assert.equal((await admin.client.get('/firm/reports/customers')).status, 403, 'Firm Admin has no CDD role');
  assert.equal((await master.get('/firm/reports/customers')).status, 403, 'vendor has no access to firm reports');
  assert.equal((await app.client().get('/firm/reports/customers')).status, 401);
});

test('R09 Reports stop when M13 is switched off; the CDD module is unaffected', async () => {
  assert.equal((await enable(orgA, false)).status, 200);
  assert.equal((await checker.client.get('/firm/reports/customers.xlsx')).status, 403);
  assert.equal((await checker.client.get('/firm/cdd')).status, 200);
  assert.equal((await enable(orgA, true)).status, 200);
  assert.equal((await checker.client.get('/firm/reports/customers')).body.total, 3);
});
