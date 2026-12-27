/**
 * Platform 0.10 acceptance tests, through the real HTTP API: deleting an unfinished draft, the customer number format, profile
 * switching, watchlist approval, alerts and investigations raised by the overnight screening, the six GoAML report forms with
 * maker-checker approval and Word / PDF export, training records with an Excel template, and the customer history.
 * Synthetic data only; no network and no AI.
 */
import { modernise } from './cdd-answers.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { XMLValidator } from 'fast-xml-parser';
import { all, one } from '../src/platform/db.ts';
import { runDailyRescreen } from '../src/modules/m02-sanctions/screening.ts';
import { FORMS, mulDec, sumDec, validatePayload } from '../src/modules/m07-sar/goaml.ts';
import { parseTrainingDate } from '../src/modules/m11-training/training.routes.ts';
import { DEMO_INDIVIDUAL } from '../scripts/demo-templates.ts';
import { Client, PDF, bootstrapMaster, onboardUser, startApp } from './helpers.ts';

type App = Awaited<ReturnType<typeof startApp>>;
type User = Awaited<ReturnType<typeof onboardUser>>;
let app: App;
let master: Client;
let orgA: string;
let maker: User, checker: User, both: User, officer: User, auditor: User, admin: User;
const MODULES = ['M02', 'M04', 'M06', 'M07', 'M11', 'M13', 'M15', 'M16'];

before(async () => {
  app = await startApp();
  const creds = bootstrapMaster(app.db);
  master = app.client();
  await master.login(creds.email, creds.password);
  const org = await master.post('/master/organizations', { name: 'V4 Firm', sector: 'REAL_ESTATE', jurisdiction: 'UAE_MAINLAND', enableCdd: true });
  orgA = org.body.id;
  const t = await master.post(`/master/organizations/${orgA}/cdd-templates`, { customerType: 'INDIVIDUAL', name: 'Individual v4 (synthetic)' });
  const saved = await master.req('PUT', `/master/organizations/${orgA}/cdd-templates/${t.body.id}/draft`, { definition: DEMO_INDIVIDUAL, expectedDraftRev: t.body.draftRev });
  assert.equal((await master.post(`/master/organizations/${orgA}/cdd-templates/${t.body.id}/publish`, { expectedDraftRev: saved.body.draftRev })).status, 200);
  for (const m of MODULES) assert.equal((await master.req('PUT', `/master/organizations/${orgA}/entitlements/${m}`, { enabled: true })).status, 200);
  maker = await onboardUser(app, master, orgA, 'maker@v4.test', ['CDD_MAKER']);
  checker = await onboardUser(app, master, orgA, 'checker@v4.test', ['CDD_CHECKER']);
  both = await onboardUser(app, master, orgA, 'both@v4.test', ['CDD_MAKER', 'CDD_CHECKER']);
  officer = await onboardUser(app, master, orgA, 'officer@v4.test', ['COMPLIANCE_OFFICER']);
  auditor = await onboardUser(app, master, orgA, 'auditor@v4.test', ['READ_ONLY_AUDITOR']);
  admin = await onboardUser(app, master, orgA, 'admin@v4.test', ['FIRM_ADMIN']);
});
after(async () => { await app.stop(); });

const answersFor = (name: string) => modernise({
  business: { business_sector: 'real_estate', re_transaction: 'purchase', re_property_type: 'residential' },
  identity: { full_name: name, date_of_birth: '1985-03-12', nationality: 'GB', country_of_residence: 'AE', address_line1: 'Synthetic Street 1', city: 'Dubai', address_country: 'AE' },
  funds: { occupation: 'Engineer', income_type: 'salaried', annual_income_currency: 'AED', estimated_wealth: 1000000, source_of_wealth: 'Savings from salary' },
  income_sources: [{ _id: 'inc1', income_source: 'business', income_amount: 120000 }],
  relationship: { purpose: 'Buy a flat', payment_mode: 'bank_transfer', currency: 'AED', sanctioned_region: false },
  risk_questions: { sanctioned_flows: false, adverse_news: false, cash_use: false, pep_declared: false },
});
async function draft(m: User, name: string) {
  const created = await m.client.post('/firm/cdd', { customerType: 'INDIVIDUAL' });
  const id = created.body.customer.id as string;
  const d = await m.client.req('PATCH', `/firm/cdd/${id}/draft`, { answers: answersFor(name), expectedRowVersion: created.body.customer.rowVersion });
  assert.equal(d.status, 200, JSON.stringify(d.body));
  return { id, number: created.body.customer.customerNumber as string, rowVersion: d.body.customer.rowVersion as number };
}
async function approvedCustomer(name: string) {
  const c = await draft(maker, name);
  const files = await maker.client.upload(`/firm/cdd/${c.id}/documents`, { categoryId: 'customer' }, 'passport.pdf', PDF);
  assert.equal(files.status, 201, JSON.stringify(files.body));
  const sub = await maker.client.post(`/firm/cdd/${c.id}/submit`, { expectedRowVersion: files.body.customer.rowVersion });
  assert.equal(sub.status, 200, JSON.stringify(sub.body));
  // The checker must open the document before approving.
  const doc = files.body.documents[0];
  await checker.client.get(`/firm/cdd/${c.id}/documents/${doc.id}/content`);
  const ok = await checker.client.post(`/firm/cdd/${c.id}/approve`, { revisionId: sub.body.revision.id });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  return c;
}

test('X01 A maker can delete an unfinished draft for good; a submitted case cannot be deleted; customer numbers are 2610001-style', async () => {
  const d = await draft(maker, 'Delete Me Draft');
  assert.match(d.number, /^\d{2}1\d{4}$/);
  assert.equal(d.number.slice(0, 2), String(new Date().getUTCFullYear()).slice(-2));
  const up = await maker.client.upload(`/firm/cdd/${d.id}/documents`, { categoryId: 'customer' }, 'passport.pdf', PDF);
  assert.equal(up.status, 201);
  const detail = (await maker.client.get(`/firm/cdd/${d.id}`)).body;
  assert.equal(detail.permissions.canDelete, true);
  assert.ok([403, 404].includes((await checker.client.req('DELETE', `/firm/cdd/${d.id}`)).status), 'not for a checker');
  assert.equal((await maker.client.req('DELETE', `/firm/cdd/${d.id}`)).status, 204);
  assert.equal((await maker.client.get(`/firm/cdd/${d.id}`)).status, 404);
  assert.equal(all(app.db, 'SELECT 1 FROM cdd_documents WHERE customer_id = ?', d.id).length, 0, 'its documents are gone too');
  assert.ok(all(app.db, "SELECT 1 FROM audit_events WHERE action = 'CDD_DRAFT_DELETED'").length >= 1);
  // A submitted case is protected.
  const s = await draft(maker, 'Submitted Case');
  const f = await maker.client.upload(`/firm/cdd/${s.id}/documents`, { categoryId: 'customer' }, 'passport.pdf', PDF);
  assert.equal((await maker.client.post(`/firm/cdd/${s.id}/submit`, { expectedRowVersion: f.body.customer.rowVersion })).status, 200);
  assert.equal((await maker.client.req('DELETE', `/firm/cdd/${s.id}`)).status, 409);
  const next = await draft(maker, 'Next Case');
  assert.equal(Number(next.number) - Number(d.number), 2, 'the serial keeps counting');
});

test('X02 Profile switching: only for a person who holds both roles; the other role is off while the profile is not selected', async () => {
  const me = (await both.client.get('/auth/me')).body.user;
  assert.deepEqual(me.profiles, ['CDD_MAKER', 'CDD_CHECKER']);
  assert.equal(me.activeProfile, 'CDD_MAKER');
  assert.ok(!me.roles.includes('CDD_CHECKER'));
  assert.equal((await maker.client.get('/auth/me')).body.user.profiles.length, 0, 'a maker alone has nothing to switch to');
  assert.equal((await maker.client.post('/auth/switch-profile', { role: 'CDD_CHECKER' })).status, 400);
  assert.equal((await both.client.post('/auth/switch-profile', { role: 'CDD_CHECKER' })).status, 200);
  assert.equal((await both.client.get('/auth/me')).body.user.activeProfile, 'CDD_CHECKER');
  assert.equal((await both.client.post('/firm/cdd', { customerType: 'INDIVIDUAL' })).status, 403, 'as checker, no maker rights');
  assert.equal((await both.client.post('/auth/switch-profile', { role: 'CDD_MAKER' })).status, 200);
  assert.equal((await both.client.post('/firm/cdd', { customerType: 'INDIVIDUAL' })).status, 201);
});

let alertId = '';
let alertCustomer = '';
test('X03 Alerts: the overnight screening raises one alert; maker investigates; checker approves; actions create a pending watchlist entry and a SAR draft', async () => {
  const w = await officer.client.post('/firm/watchlist', { category: 'Sanctions Concerns', name: 'Zaltorin Testwatch', restriction: 'PROHIBITED', reason: 'Synthetic test entry' });
  assert.equal(w.status, 201);
  assert.equal(w.body.status, 'PENDING_APPROVAL');
  assert.equal((await checker.client.post(`/firm/watchlist/${w.body.id}/decide`, { decision: 'APPROVE' })).status, 200);
  const c = await approvedCustomer('Zaltorin Testwatch');
  alertCustomer = c.id;

  const run1 = runDailyRescreen(app.db);
  assert.equal(run1.screened >= 1, true);
  const q = (await maker.client.get('/firm/alerts/queue')).body;
  assert.equal(q.maker.length, 1, 'the maker sees the new alert');
  assert.equal((await checker.client.get('/firm/alerts/queue')).body.maker.length, 0);
  alertId = q.maker[0].id;
  assert.match(q.maker[0].number, /^AL\d{5}$/);
  assert.equal(runDailyRescreen(app.db).screened >= 1, true);
  assert.equal(all(app.db, 'SELECT 1 FROM m06_alerts').length, 1, 'the same matches are not raised again the next night');

  let a = (await maker.client.get(`/firm/alerts/${alertId}`)).body;
  assert.equal(a.status, 'OPEN');
  assert.equal(a.hits.length, 1);
  assert.equal(a.permissions.canTake, true);
  assert.equal((await checker.client.post(`/firm/alerts/${alertId}/take`)).status, 403, 'only a maker takes an alert');
  assert.equal((await maker.client.post(`/firm/alerts/${alertId}/submit`, { disposition: 'TRUE_MATCH', findings: 'Not yet taken' })).status, 409, 'must be taken first');
  assert.equal((await maker.client.post(`/firm/alerts/${alertId}/take`)).status, 200);
  assert.equal((await maker.client.post(`/firm/alerts/${alertId}/notes`, { text: 'Called the client, requested a passport copy.' })).status, 200);
  const doc = await maker.client.upload(`/firm/alerts/${alertId}/documents`, {}, 'passport-copy.pdf', PDF);
  assert.equal(doc.status, 201, JSON.stringify(doc.body));
  assert.equal((await maker.client.get(`/firm/alerts/${alertId}/documents/${doc.body.documents[0].id}/content`)).status, 200);
  assert.equal((await maker.client.upload(`/firm/alerts/${alertId}/documents`, {}, 'x.exe', Buffer.from('MZ'))).status, 415);
  assert.equal((await maker.client.post(`/firm/alerts/${alertId}/submit`, { disposition: 'MAYBE', findings: 'long enough text here' })).status, 400);
  assert.equal((await maker.client.post(`/firm/alerts/${alertId}/submit`, { disposition: 'TRUE_MATCH', findings: 'short' })).status, 400, 'the findings are required');

  // Remove the existing entry so the closure can add a fresh one.
  const wl = (await officer.client.get('/firm/watchlist')).body.items[0];
  const rm = await officer.client.req('DELETE', `/firm/watchlist/${wl.id}`, { reason: 'Replaced by the alert outcome' });
  assert.equal(rm.status, 202, 'a removal goes to a checker');
  assert.equal((await checker.client.post(`/firm/watchlist/requests/${rm.body.requestId}/decide`, { decision: 'APPROVE' })).status, 200);
  assert.equal((await officer.client.get('/firm/watchlist')).body.items.find((i: any) => i.id === wl.id).status, 'SUSPENDED', 'the entry is suspended, not deleted');

  const sub = await maker.client.post(`/firm/alerts/${alertId}/submit`, { disposition: 'TRUE_MATCH', actions: ['ADD_TO_WATCHLIST', 'SAR_FILING'], findings: 'Passport number and date of birth are identical to the listed person.' });
  assert.equal(sub.status, 200, JSON.stringify(sub.body));
  assert.equal(sub.body.status, 'PENDING_APPROVAL');
  assert.equal((await checker.client.get('/firm/alerts/queue')).body.approvals.length, 1);
  assert.equal((await maker.client.get('/firm/alerts/queue')).body.maker.length, 0, 'a submitted alert leaves the maker queue');
  assert.equal((await maker.client.post(`/firm/alerts/${alertId}/decide`, { decision: 'APPROVE' })).status, 403, 'a maker cannot approve');
  assert.equal((await checker.client.post(`/firm/alerts/${alertId}/decide`, { decision: 'RETURN' })).status, 400, 'a return needs a reason');
  const closed = await checker.client.post(`/firm/alerts/${alertId}/decide`, { decision: 'APPROVE', note: 'Agreed.' });
  assert.equal(closed.status, 200, JSON.stringify(closed.body));
  assert.equal(closed.body.status, 'CLOSED');
  assert.equal(closed.body.hits[0].decision, 'TRUE_MATCH', 'the hit now carries the true-match decision');
  const events = closed.body.events.map((e: any) => e.action);
  for (const x of ['RAISED', 'TAKEN', 'NOTE', 'DOCUMENT', 'SUBMITTED', 'APPROVED', 'HIT_DECISIONS', 'WATCHLIST_REQUESTED', 'SAR_DRAFT_CREATED']) assert.ok(events.includes(x), `event ${x}`);
  const added = (await officer.client.get('/firm/watchlist')).body.items.find((i: any) => i.sourceAlertId === alertId);
  assert.ok(added, 'a watchlist entry was requested');
  assert.equal(added.status, 'PENDING_APPROVAL', 'and it still needs its own approval');
  assert.equal(added.restriction, 'PROHIBITED');
  const sar = one(app.db, "SELECT * FROM m07_reports WHERE source_alert_id = ?", alertId);
  assert.equal(sar.report_code, 'SAR');
  assert.equal(sar.status, 'DRAFT');
  assert.equal(sar.created_by, one(app.db, 'SELECT id FROM users WHERE email = ?', 'maker@v4.test').id);
  assert.ok(all(app.db, "SELECT 1 FROM audit_events WHERE action = 'ALERT_CLOSED'").length === 1);
  assert.throws(() => app.db.exec("UPDATE m06_alert_events SET note = 'x'"), /append-only/);
  assert.equal(JSON.stringify(all(app.db, 'SELECT details FROM audit_events')).includes('Zaltorin'), false, 'names are not written to the audit log');
});

test('X04 Alert return: a returned alert goes back to the same maker; a self-approval is refused', async () => {
  // A second alert, raised for another customer with the same kind of match.
  const w = await officer.client.post('/firm/watchlist', { category: 'Sanctions Concerns', name: 'Quorvian Secondwatch', restriction: 'RESTRICTED', reason: 'Synthetic test entry two' });
  await checker.client.post(`/firm/watchlist/${w.body.id}/decide`, { decision: 'APPROVE' });
  await approvedCustomer('Quorvian Secondwatch');
  runDailyRescreen(app.db);
  const open = (await maker.client.get('/firm/alerts/queue')).body.maker;
  assert.equal(open.length, 1);
  const id = open[0].id;
  await maker.client.post(`/firm/alerts/${id}/take`);
  assert.equal((await maker.client.post(`/firm/alerts/${id}/submit`, { disposition: 'FALSE_MATCH', findings: 'Different date of birth and nationality.' })).status, 200);
  const ret = await checker.client.post(`/firm/alerts/${id}/decide`, { decision: 'RETURN', note: 'Please attach the proof of birth date.' });
  assert.equal(ret.status, 200);
  assert.equal(ret.body.status, 'OPEN');
  assert.equal((await maker.client.get('/firm/alerts/queue')).body.maker.length, 1, 'back in the same maker queue');
  await maker.client.post(`/firm/alerts/${id}/submit`, { disposition: 'FALSE_MATCH', findings: 'Different date of birth and nationality; proof attached.' });
  const ok = await checker.client.post(`/firm/alerts/${id}/decide`, { decision: 'APPROVE' });
  assert.equal(ok.body.hits[0].decision, 'FALSE_MATCH');
  assert.equal(all(app.db, 'SELECT 1 FROM m06_alerts WHERE status = ?', 'CLOSED').length, 2);
  const list = (await officer.client.get('/firm/alerts')).body;
  assert.equal(list.counts.CLOSED, 2);
  assert.equal((await auditor.client.get('/firm/alerts')).status, 200, 'the auditor can read');
  assert.equal((await auditor.client.post(`/firm/alerts/${id}/take`)).status, 403);
});

let reportId = '';
test('X05 GoAML forms: all six report types load from the kit; a maker prepares; a checker approves; Word and PDF export only after approval', async () => {
  const forms = (await maker.client.get('/firm/goaml/forms')).body;
  assert.deepEqual(Object.keys(forms.forms), ['SAR', 'STR', 'CNMR', 'PNMR', 'DPMSR', 'REAR']);
  assert.equal(forms.forms.REAR.sections[0].title, 'Reporting entity and case');
  assert.equal((await auditor.client.post('/firm/goaml', { code: 'STR' })).status, 403, 'the auditor cannot prepare');
  assert.equal((await maker.client.post('/firm/goaml', { code: 'XXX' })).status, 400);
  const created = await maker.client.post('/firm/goaml', { code: 'STR', customerId: alertCustomer });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  reportId = created.body.id;
  assert.match(created.body.reference, /^STR-\d{4}-0001$/);
  assert.equal(created.body.payload.entity, 'V4 Firm', 'the entity is filled in');
  assert.ok(created.body.payload.parties[0].name.includes('Zaltorin'), 'the party comes from the customer record');
  assert.equal(created.body.payload.parties[0].birth_date, '1985-03-12');
  assert.equal(created.body.templateVersion, '1.0');
  assert.equal(created.body.status, 'DRAFT');

  // Incomplete drafts can be saved; they cannot be submitted.
  const p = created.body.payload;
  p.transactions = [{ ref: 'TX-1', event_at: '2026-12-01T10:30:00+04:00', method: 'Cash, Dubai', origin: 'Client\nAccount 1', destination: 'Developer', currency: 'USD', amount: '100', rate: '', aed: '', purpose: 'Deposit' }];
  p.case_id = '';
  const v1 = await maker.client.req('PUT', `/firm/goaml/${reportId}`, { payload: p });
  assert.equal(v1.status, 200);
  assert.equal(v1.body.version, 2, 'each save is a new version');
  assert.ok(v1.body.validation.errors.some((e: string) => /case reference/i.test(e)));
  assert.ok(v1.body.validation.warnings.some((w: string) => /AED equivalent/i.test(w)), 'a missing AED value is a warning, never zero');
  const refused = await maker.client.post(`/firm/goaml/${reportId}/submit`, {});
  assert.equal(refused.status, 400);
  assert.ok(refused.body.error.details.length >= 1);

  // Fill it in properly, with two parties, multilingual text, a zero and long text.
  const p2 = v1.body.payload;
  p2.case_id = 'CASE-2026-001';
  p2.parties.push({ _id: '', id: 'P2', kind: 'Individual', name: 'محمد الأحمد (Mohammed Al Ahmad)', birth_date: '', country: 'Syria', document: '', issuer: '', expiry_date: '', address: '', business: '', ownership: '', links: '' });
  p2.transactions[0].aed = '367.25';
  p2.transactions.push({ _id: '', ref: 'TX-2', event_at: '', method: 'Wire', origin: '', destination: '', currency: 'AED', amount: '0', rate: '', aed: '0', purpose: 'Zero value test' });
  p2.intro = `Line one\nLine two <b>&</b>\n${'Long narrative. '.repeat(400)}`;
  const v2 = await maker.client.req('PUT', `/firm/goaml/${reportId}`, { payload: p2 });
  assert.equal(v2.status, 200);
  assert.equal(v2.body.payload.parties.length, 2);
  assert.match(v2.body.payload.parties[1]._id, /^[0-9a-f-]{36}$/, 'each row keeps a stable id');
  assert.equal(v2.body.payload.transactions[1].aed, '0', 'a zero stays a zero');
  assert.equal(v2.body.validation.warnings.some((w: string) => /AED equivalent/.test(w)), false, 'the AED value is now entered');
  assert.equal(v2.body.validation.errors.length, 0, JSON.stringify(v2.body.validation));
  assert.equal(all(app.db, 'SELECT 1 FROM m07_report_revisions WHERE report_id = ?', reportId).length, 3);
  assert.throws(() => app.db.exec("UPDATE m07_report_revisions SET payload = '{}'"), /immutable/);

  assert.equal((await maker.client.get(`/firm/goaml/${reportId}/export.docx`)).status, 409, 'not before approval');
  assert.equal((await both.client.get(`/firm/goaml/${reportId}`)).status, 404, 'another maker cannot even open it');
  const sub = await maker.client.post(`/firm/goaml/${reportId}/submit`, {});
  assert.equal(sub.status, 200, JSON.stringify(sub.body));
  assert.equal(sub.body.status, 'PENDING_APPROVAL');
  assert.equal((await maker.client.req('PUT', `/firm/goaml/${reportId}`, { payload: p2 })).status, 409, 'locked while waiting');
  assert.equal((await maker.client.get('/firm/goaml/queue')).body.maker.length, 1 /* the SAR draft from the alert */);
  assert.equal((await checker.client.get('/firm/goaml/queue')).body.approvals.length, 1);
  assert.equal((await maker.client.post(`/firm/goaml/${reportId}/decide`, { decision: 'APPROVE' })).status, 403);
  assert.equal((await checker.client.post(`/firm/goaml/${reportId}/decide`, { decision: 'RETURN' })).status, 400);
  const back = await checker.client.post(`/firm/goaml/${reportId}/decide`, { decision: 'RETURN', note: 'Add the payer account number.' });
  assert.equal(back.body.status, 'RETURNED');
  assert.equal((await maker.client.post(`/firm/goaml/${reportId}/submit`, {})).status, 200, 'the maker resubmits');
  const ok = await checker.client.post(`/firm/goaml/${reportId}/decide`, { decision: 'APPROVE' });
  assert.equal(ok.body.status, 'APPROVED');
  assert.equal(ok.body.permissions.canExport, true);
  assert.equal((await maker.client.req('PUT', `/firm/goaml/${reportId}`, { payload: p2 })).status, 409, 'approved reports are final');
});

test('X06 GoAML export: the Word file is the original template filled in (repeats cloned, text escaped); the PDF builds; both maker and checker can download', async () => {
  for (const who of [maker, checker]) {
    const w = await who.client.get(`/firm/goaml/${reportId}/export.docx`);
    assert.equal(w.status, 200);
    assert.equal(w.headers.get('content-type'), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    assert.match(w.headers.get('content-disposition') ?? '', /filename="STR-[0-9a-f]{8}-v\d+\.docx"/);
    const zip = await JSZip.loadAsync(w.body);
    assert.ok(zip.file('word/header1.xml') && zip.file('word/footer1.xml') && zip.file('word/styles.xml'), 'the template parts are kept');
    const xml = await zip.file('word/document.xml')!.async('string');
    assert.equal(XMLValidator.validate(xml), true, 'well-formed XML');
    assert.ok(!xml.includes('{{'), 'no placeholder is left');
    assert.ok(xml.includes('محمد الأحمد'), 'Arabic text is kept');
    assert.ok(xml.includes('Line two &lt;b&gt;&amp;&lt;/b&gt;'), 'special characters are escaped');
    assert.ok(xml.includes('<w:br/>'), 'line breaks become Word breaks');
    assert.ok(xml.includes('1 / 2   ') && xml.includes('2 / 2   '), 'each repeated record gets its own table, numbered');
    assert.ok(xml.includes('Long narrative. Long narrative.'));
    assert.ok(xml.includes('>0<'), 'a zero is shown as 0, not as a dash');
    assert.ok(xml.includes('01-Dec-2026 10:30 (+04:00)'), 'UAE time with its offset, dd-mmm-yyyy');
    assert.ok(xml.includes('12-Mar-1985'));
    assert.ok(xml.includes('Approved (internal record, not filed)'), 'the workflow shows approved, never submitted');
    const pdf = await who.client.get(`/firm/goaml/${reportId}/export.pdf`);
    assert.equal(pdf.status, 200);
    assert.equal(pdf.body.subarray(0, 5).toString(), '%PDF-');
  }
  // The master template files are not changed by exporting.
  const again = await maker.client.get(`/firm/goaml/${reportId}/export.docx`);
  assert.equal(again.status, 200);
  assert.equal((await auditor.client.get(`/firm/goaml/${reportId}/export.docx`)).status, 200, 'the auditor can read approved reports');
  const zipRes = await maker.client.get(`/firm/goaml/${reportId}/package.zip`);
  assert.equal(zipRes.status, 200);
  const names = Object.keys((await JSZip.loadAsync(zipRes.body)).files);
  assert.ok(names.some((n) => n.endsWith('.docx')) && names.some((n) => n.endsWith('.pdf')) && names.some((n) => n.includes('documents/Customer/')), names.join('\n'));
  assert.ok(all(app.db, "SELECT 1 FROM audit_events WHERE action = 'GOAML_EXPORTED_WORD'").length >= 3);
  assert.equal(all(app.db, "SELECT 1 FROM audit_events WHERE details LIKE '%Mohammed%'").length, 0, 'no names in the audit log');
});

test('X06b GoAML package: the maker ticks which customer documents go into the folder (some, none, or all when nothing is chosen)', async () => {
  const list = await maker.client.get(`/firm/goaml/${reportId}/documents`);
  assert.equal(list.status, 200);
  assert.ok(list.body.customerNumber);
  assert.ok(list.body.documents.length >= 1 && list.body.documents[0].category === 'Customer' && list.body.documents[0].available);
  const names = async (q: string) => Object.keys((await JSZip.loadAsync((await maker.client.get(`/firm/goaml/${reportId}/package.zip${q}`)).body)).files).filter((n) => n.includes('/documents/') && !n.endsWith('/'));
  const id = list.body.documents[0].id as string;
  assert.equal((await names(`?docs=${id}`)).length, 1, 'only the ticked document');
  assert.equal((await names('?docs=')).length, 0, 'nothing ticked: no documents');
  assert.equal((await names('?docs=not-a-document')).length, 0, 'an unknown id adds nothing');
  assert.ok((await names('')).length >= 1, 'no choice given: every document (older behaviour)');
  assert.equal((await auditor.client.get(`/firm/goaml/${reportId}/documents`)).status, 200);
  assert.equal((await admin.client.get(`/firm/goaml/${reportId}/documents`)).status, 403, 'the firm admin is not part of the reporting workflow');
});

test('X07 GoAML templates: every type renders with sample data for every field, including empty repeats and a mismatched template is refused', async () => {
  const { renderDocx } = await import('../src/modules/m07-sar/goaml-export.ts');
  const dir = new URL('../src/modules/m07-sar/forms/', import.meta.url);
  for (const [code, spec] of Object.entries(FORMS)) {
    const data: Record<string, any> = {};
    for (const s of spec.sections) {
      if (s.repeat) data[s.repeat] = [1, 2, 3].map((i) => Object.fromEntries(s.fields.map((f) => [f.key, `${s.repeat} ${i} ${f.key}`])));
      else for (const f of s.fields) data[f.key] = `Test & <sample> ${f.key}`;
    }
    const xml = await (await JSZip.loadAsync(await renderDocx(dir, code, data, 'Approved'))).file('word/document.xml')!.async('string');
    assert.equal(XMLValidator.validate(xml), true, code);
    assert.ok(!xml.includes('{{'), code);
    assert.ok(xml.includes('3 / 3   '), `${code} repeats`);
    const empty = await (await JSZip.loadAsync(await renderDocx(dir, code, {}, 'Draft'))).file('word/document.xml')!.async('string');
    assert.ok(!empty.includes('{{') && XMLValidator.validate(empty) === true, `${code} empty`);
  }
  const broken = JSON.parse(JSON.stringify(FORMS.SAR)); broken.sections.pop();
  (FORMS as any).SAR = broken;
  await assert.rejects(renderDocx(dir, 'SAR', {}, 'Draft'), /Template version mismatch/);
});

test('X08 GoAML arithmetic is exact and the REAR cash and total figures are reconciled without double counting', () => {
  assert.equal(mulDec('100', '3.6725'), '367.25');
  assert.equal(mulDec('0.1', '0.2'), '0.02', 'no binary rounding');
  assert.equal(mulDec('1234567.89', '3.6725'), '4533950.58');
  assert.equal(sumDec(['0.1', '0.2']), '0.30');
  const p: any = { case_id: 'C', report_date: '2026-12-01', entity: 'E', parties: [{ name: 'A' }], cash_aed: '60000', total_aed: '90000',
    payments: [{ _id: 'a', method: 'Cash', currency: 'AED', amount: '30000', rate: '1', aed: '30000' }, { _id: 'b', method: 'Cash at office', currency: 'AED', amount: '30000', rate: '1', aed: '30000' },
      { _id: 'c', method: 'Bank transfer', currency: 'AED', amount: '30000', rate: '1', aed: '30000' }] };
  const v = validatePayload('REAR', p);
  assert.equal(v.calculated.cashAed, '60000.00');
  assert.equal(v.calculated.totalAed, '90000.00');
  assert.equal(v.warnings.some((w) => /differs/.test(w)), false);
  assert.ok(v.info.some((i) => /55,000/.test(i)));
  p.cash_aed = '50000';
  assert.ok(validatePayload('REAR', p).warnings.some((w) => /Aggregate cash entered/.test(w)));
});

test('X09 Training records: template, upload, validation, search, no editing or deleting', async () => {
  assert.equal(parseTrainingDate('05-Dec-2026'), '2026-12-05');
  assert.equal(parseTrainingDate('5/12/2026'), '2026-12-05');
  assert.equal(parseTrainingDate('2026-12-05'), '2026-12-05');
  assert.equal(parseTrainingDate('31-Feb-2026'), null);
  assert.equal(parseTrainingDate('garbage'), null);
  const tpl = await officer.client.get('/firm/training/template.xlsx');
  assert.equal(tpl.status, 200);
  const wb0 = new ExcelJS.Workbook(); await wb0.xlsx.load(tpl.body);
  assert.deepEqual((wb0.worksheets[0].getRow(1).values as any[]).slice(1), ['Staff Number', 'Staff Name', 'Training Name', 'Delivery Channel (Face to face / Online)', 'Due Date (dd-mmm-yyyy)', 'Date Completed (dd-mmm-yyyy)']);

  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Training records');
  ws.addRow(['Staff Number', 'Staff Name', 'Training Name', 'Delivery Channel (Face to face / Online)', 'Due Date (dd-mmm-yyyy)', 'Date Completed (dd-mmm-yyyy)']);
  ws.addRow(['S001', 'Amira Test', 'AML basics', 'Face to face', new Date(Date.UTC(2026, 10, 1)), new Date(Date.UTC(2026, 10, 3))]);
  ws.addRow(['S002', 'Omar Test', 'Sanctions awareness', 'online', '', '05-Dec-2026']);
  ws.addRow(['S003', 'Layla Test', 'AML basics', 'Online', '', 'not a date']);
  ws.addRow(['', 'No Number', 'AML basics', 'Online', '', '01-Dec-2026']);
  ws.addRow(['S004', 'Bad Channel', 'AML basics', 'by post', '', '01-Dec-2026']);
  ws.addRow([]);
  const file = Buffer.from(await wb.xlsx.writeBuffer());
  assert.equal((await auditor.client.upload('/firm/training/upload', {}, 'training.xlsx', file)).status, 403, 'a read-only auditor cannot add records');
  assert.equal((await maker.client.get('/firm/training')).body.canWrite, true, 'a maker can add training records');
  assert.equal((await officer.client.upload('/firm/training/upload', {}, 'training.csv', Buffer.from('a,b'))).status, 415);
  const up = await officer.client.upload('/firm/training/upload', {}, 'training.xlsx', file);
  assert.equal(up.status, 200, JSON.stringify(up.body));
  assert.equal(up.body.imported, 2);
  assert.equal(up.body.errors.length, 3);
  assert.deepEqual(up.body.errors.map((e: any) => e.row), [4, 5, 6]);
  const again = await officer.client.upload('/firm/training/upload', {}, 'training.xlsx', file);
  assert.equal(again.body.imported, 0);
  assert.equal(again.body.duplicates, 2, 'records already held are skipped');
  const list = (await auditor.client.get('/firm/training')).body;
  assert.equal(list.total, 2);
  assert.equal(list.items[0].completedDate, '2026-12-05', 'newest first');
  assert.equal(list.items[1].dueDate, '2026-11-01');
  assert.equal(list.items[1].deliveryChannel, 'FACE_TO_FACE');
  assert.equal(list.items[0].deliveryChannel, 'ONLINE');
  assert.equal('lineManager' in list.items[0], false, 'the line manager is no longer kept or shown');
  assert.equal('source' in list.items[0], false);
  assert.equal((await auditor.client.get('/firm/training?q=amira')).body.total, 1);
  assert.equal((await admin.client.post('/firm/training', { staffNo: 'S009', staffName: 'Manual Person', trainingName: 'PEP awareness', deliveryChannel: 'ONLINE', dueDate: '31-Dec-2026', completedDate: '18-Dec-2026' })).status, 201);
  assert.equal((await admin.client.post('/firm/training', { staffNo: 'S009', staffName: 'Manual Person', trainingName: 'PEP awareness', deliveryChannel: 'ONLINE', dueDate: '31-Dec-2026', completedDate: '18-Dec-2026' })).status, 409);
  assert.equal((await admin.client.post('/firm/training', { staffNo: 'S010', staffName: 'X', trainingName: 'Z', deliveryChannel: 'ONLINE', completedDate: '2026-02-31' })).status, 400);
  assert.equal((await admin.client.post('/firm/training', { staffNo: 'S010', staffName: 'X', trainingName: 'Z', deliveryChannel: 'post', completedDate: '18-Dec-2026' })).status, 400, 'the channel must be face to face or online');
  assert.equal((await officer.client.get('/firm/training/export.xlsx')).status, 200);
  assert.throws(() => app.db.exec("DELETE FROM m11_training"), /cannot be deleted/);
  assert.throws(() => app.db.exec("UPDATE m11_training SET staff_name = 'x'"), /cannot be edited/);
});

test('X10 History: the 360 database and the customer report list onboarding, documents, screenings, alerts and GoAML reports', async () => {
  const p = (await officer.client.get(`/firm/db360/customers/${alertCustomer}`)).body;
  const kinds = new Set(p.history.map((h: any) => h.kind));
  for (const k of ['ONBOARDING', 'DOCUMENT', 'SCREENING', 'ALERT', 'GOAML']) assert.ok(kinds.has(k), `history has ${k}: ${[...kinds].join(',')}`);
  assert.ok(p.history.some((h: any) => /Overnight screening/.test(h.title)));
  assert.ok(p.history.some((h: any) => /closed/.test(h.title) && h.kind === 'ALERT'));
  assert.deepEqual([...p.history].map((h: any) => h.at), [...p.history].map((h: any) => h.at).sort().reverse(), 'newest first');
  assert.equal(p.alerts.length, 1);
  assert.equal(p.alerts[0].status, 'CLOSED');
  assert.ok(p.goamlReports.length >= 1);
  assert.equal('archive' in p, false);
  const rep = (await officer.client.get(`/firm/reports/customers/${alertCustomer}`)).body;
  assert.ok(rep.history.length >= p.history.length - 1);
  const x = await officer.client.get(`/firm/reports/customers/${alertCustomer}/detail.xlsx`);
  assert.equal(x.status, 200);
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(x.body);
  assert.match(JSON.stringify(wb.getWorksheet('Customer history')!.getSheetValues()), /Alert AL00001 closed/);
  const pdf = await officer.client.get(`/firm/reports/customers/${alertCustomer}/detail.pdf`);
  assert.equal(pdf.status, 200);
});

test('X11 My queue sources: each module lists only the items in the person\'s hands', async () => {
  const wl = await officer.client.post('/firm/watchlist', { category: 'Sanctions Concerns', name: 'Queue Probe Person', restriction: 'RESTRICTED', reason: 'Queue test' });
  assert.equal(wl.status, 201);
  assert.ok(!(await officer.client.get('/firm/watchlist/queue')).body.approvals.some((e: any) => e.id === wl.body.id), 'not in the author\'s own queue');
  assert.ok((await checker.client.get('/firm/watchlist/queue')).body.approvals.some((e: any) => e.id === wl.body.id));
  assert.equal((await maker.client.get('/firm/watchlist/queue')).body.approvals.length, 0);
  assert.equal((await auditor.client.get('/firm/watchlist/queue')).body.approvals.length, 0);
});

test('X12 The overnight screening runs once after 02:00 UAE time, catches up when missed, and can be run now by the Compliance Officer only for its own firm', async () => {
  const { dueOvernight } = await import('../src/modules/m02-sanctions/jobs.ts');
  const { run } = await import('../src/platform/db.ts');
  const set = (iso: string | null) => run(app.db, "INSERT INTO m02_job_state (job, last_started_at) VALUES ('NIGHT_TEST', ?) ON CONFLICT(job) DO UPDATE SET last_started_at = excluded.last_started_at", iso);
  set(null);
  assert.equal(dueOvernight(app.db, 'NIGHT_TEST', new Date('2026-12-18T10:00:00Z')), true, 'never run');
  set('2026-12-18T22:30:00Z');                          // 02:30 UAE on 19 Dec
  assert.equal(dueOvernight(app.db, 'NIGHT_TEST', new Date('2026-12-19T09:00:00Z')), false, 'already ran after the last 02:00');
  assert.equal(dueOvernight(app.db, 'NIGHT_TEST', new Date('2026-12-19T21:59:00Z')), false, 'still the same night window');
  assert.equal(dueOvernight(app.db, 'NIGHT_TEST', new Date('2026-12-19T22:01:00Z')), true, 'the next 02:00 UAE has passed');
  set('2026-12-18T12:00:00Z');
  assert.equal(dueOvernight(app.db, 'NIGHT_TEST', new Date('2026-12-18T21:59:00Z')), false, 'before 02:00 UAE');
  assert.equal(dueOvernight(app.db, 'NIGHT_TEST', new Date('2026-12-18T22:00:01Z')), true, 'just after 02:00 UAE');
  set('2026-12-10T12:00:00Z');
  assert.equal(dueOvernight(app.db, 'NIGHT_TEST', new Date('2026-12-18T01:00:00Z')), true, 'a missed night is made up');

  assert.equal((await maker.client.post('/firm/alerts/run-overnight')).status, 403);
  assert.equal((await checker.client.post('/firm/alerts/run-overnight')).status, 403);
  const r = await officer.client.post('/firm/alerts/run-overnight');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.screened >= 2);
  assert.ok(all(app.db, "SELECT 1 FROM audit_events WHERE action = 'OVERNIGHT_SCREENING_RUN_MANUALLY'").length >= 1);
});

test('X13 360 Customer View: lists every onboarded customer in alphabetical order, and only onboarded ones', async () => {
  const r = await officer.client.get('/firm/db360/customers');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.total >= 1 && r.body.total === r.body.items.length);
  assert.ok(r.body.items.some((c: any) => c.customerId === alertCustomer), 'the approved customer is listed');
  assert.ok(r.body.items.every((c: any) => ['APPROVED', 'AMENDMENT_DRAFT'].includes(c.status)), 'drafts and pending cases are not onboarded customers');
  const names = r.body.items.map((c: any) => c.name);
  assert.deepEqual(names, [...names].sort((a: string, b: string) => a.localeCompare(b, 'en', { sensitivity: 'base' })), 'A to Z');
  assert.equal((await maker.client.post('/firm/cdd', { customerType: 'INDIVIDUAL' })).status, 201);
  const after = (await officer.client.get('/firm/db360/customers')).body;
  assert.equal(after.total, r.body.total, 'a new draft does not appear in the list');
  assert.equal((await admin.client.get('/firm/db360/customers')).status, 403, 'a firm admin has no customer access');
});
