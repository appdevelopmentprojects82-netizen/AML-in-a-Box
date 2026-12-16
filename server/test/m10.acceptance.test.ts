/**
 * M10 Document Retention / Archive acceptance tests, through the real HTTP API against a throw-away
 * database, document folder and archive folder. Synthetic data only.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { verifyAuditChain } from '../src/platform/audit.ts';
import { all } from '../src/platform/db.ts';
import { addYears, itemStatus } from '../src/modules/m10-archive/archive.ts';
import { Client, PDF, TEST_TEMPLATE, bootstrapMaster, onboardUser, startApp } from './helpers.ts';

type App = Awaited<ReturnType<typeof startApp>>;
type User = Awaited<ReturnType<typeof onboardUser>>;

let app: App;
let master: Client;
let orgA: string, orgB: string;
let maker: User, checker: User, officer: User, auditor: User, admin: User, makerB: User, officerB: User;
let firstCustomer: string, secondCustomer: string;
let itemId: string;

const answers = (name: string) => ({ identity: { full_name: name, date_of_birth: '1990-01-31', nationality: 'AE' }, parties: [] });

async function setupOrg(name: string) {
  const org = await master.post('/master/organizations', { name, sector: 'REAL_ESTATE', jurisdiction: 'UAE_MAINLAND', enableCdd: true });
  const t = await master.post(`/master/organizations/${org.body.id}/cdd-templates`, { customerType: 'INDIVIDUAL', name: 'Test template (synthetic)' });
  const saved = await master.req('PUT', `/master/organizations/${org.body.id}/cdd-templates/${t.body.id}/draft`, { definition: TEST_TEMPLATE, expectedDraftRev: t.body.draftRev });
  const pub = await master.post(`/master/organizations/${org.body.id}/cdd-templates/${t.body.id}/publish`, { expectedDraftRev: saved.body.draftRev });
  assert.equal(pub.status, 200);
  return org.body.id as string;
}

/** Maker creates and submits a CDD with the given document categories; approver approves it. Returns the customer number. */
async function approvedCdd(m: User, approver: User, name: string, categories: string[]) {
  const created = await m.client.post('/firm/cdd', { customerType: 'INDIVIDUAL' });
  const id = created.body.customer.id;
  let d = await m.client.req('PATCH', `/firm/cdd/${id}/draft`, { answers: answers(name), expectedRowVersion: created.body.customer.rowVersion });
  for (const categoryId of categories) {
    d = await m.client.upload(`/firm/cdd/${id}/documents`, { categoryId }, `synthetic-${categoryId}.pdf`, PDF);
    assert.equal(d.status, 201);
  }
  const sub = await m.client.post(`/firm/cdd/${id}/submit`, { expectedRowVersion: d.body.customer.rowVersion });
  assert.equal(sub.status, 200);
  const ok = await approver.client.post(`/firm/cdd/${id}/approve`, { revisionId: sub.body.revision.id });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.customer.status, 'APPROVED');
  return ok.body.customer.customerNumber as string;
}

const setM10 = (orgId: string, enabled: boolean) => master.req('PUT', `/master/organizations/${orgId}/entitlements/M10`, { enabled });

function archiveFiles(orgId: string): string[] {
  const root = path.join(app.dataDir, 'archive', orgId);
  return fs.existsSync(root) ? (fs.readdirSync(root, { recursive: true }) as string[]).map((f) => path.join(root, f)).filter((f) => fs.statSync(f).isFile()) : [];
}

before(async () => {
  app = await startApp();
  const creds = bootstrapMaster(app.db);
  master = app.client();
  assert.equal((await master.login(creds.email, creds.password)).status, 200);
  orgA = await setupOrg('Archive Firm A (SYNTHETIC)');
  orgB = await setupOrg('Archive Firm B (SYNTHETIC)');
  maker = await onboardUser(app, master, orgA, 'maker@arch-a.test', ['CDD_MAKER']);
  checker = await onboardUser(app, master, orgA, 'checker@arch-a.test', ['CDD_CHECKER']);
  officer = await onboardUser(app, master, orgA, 'officer@arch-a.test', ['COMPLIANCE_OFFICER']);
  auditor = await onboardUser(app, master, orgA, 'auditor@arch-a.test', ['READ_ONLY_AUDITOR']);
  admin = await onboardUser(app, master, orgA, 'admin@arch-a.test', ['FIRM_ADMIN']);
  makerB = await onboardUser(app, master, orgB, 'maker@arch-b.test', ['CDD_MAKER']);
  officerB = await onboardUser(app, master, orgB, 'officer@arch-b.test', ['COMPLIANCE_OFFICER']);
});
after(async () => { await app.stop(); });

test('A01 M10 is off by default: API refused and an approval copies nothing', async () => {
  const r = await officer.client.get('/firm/archive/summary');
  assert.equal(r.status, 403);
  assert.equal(r.body.error.code, 'MODULE_NOT_ENABLED');
  firstCustomer = await approvedCdd(maker, checker, 'Synthetic Person One', ['identity_document']);
  assert.equal(archiveFiles(orgA).length, 0, 'no silent copy while the module is disabled');
  assert.equal(all(app.db, 'SELECT id FROM m10_archive_items').length, 0);
  const mods = await officer.client.get('/modules');
  assert.equal(mods.body.find((m: any) => m.id === 'M10').enabled, false);
});

test('A02 Master configures retention per class; defaults are indefinite (100 years) and marked not legally reviewed', async () => {
  const v = await master.get(`/master/organizations/${orgA}/retention`);
  assert.equal(v.status, 200);
  assert.equal(v.body.policies.length, 7);
  for (const p of v.body.policies) {
    assert.equal(p.retentionYears, 100, 'approved and rejected records are kept indefinitely (100 years is the longest period)');
    assert.equal(p.startEvent, 'CDD_APPROVAL');
    assert.equal(p.legallyReviewed, false);
  }
  assert.deepEqual(v.body.categories.map((c: any) => [c.id, c.classId]), [['identity_document', 'OTHER'], ['other', 'OTHER']]);
  assert.equal(v.body.storage.cloud, 'NOT IMPLEMENTED');
  assert.doesNotMatch(JSON.stringify(v.body), /Synthetic Person|synthetic-identity/, 'no firm content in vendor configuration view');

  const base = `/master/organizations/${orgA}/retention`;
  assert.equal((await master.req('PUT', `${base}/policies`, { policies: [{ classId: 'EMIRATES_ID', retentionYears: 0, startEvent: 'CDD_APPROVAL' }] })).status, 400);
  assert.equal((await master.req('PUT', `${base}/policies`, { policies: [{ classId: 'NOPE', retentionYears: 5, startEvent: 'CDD_APPROVAL' }] })).status, 400);
  assert.equal((await master.req('PUT', `${base}/policies`, { policies: [{ classId: 'EMIRATES_ID', retentionYears: 5, startEvent: 'WHENEVER' }] })).status, 400);
  const saved = await master.req('PUT', `${base}/policies`, { policies: [{ classId: 'EMIRATES_ID', retentionYears: 6, startEvent: 'DOCUMENT_UPLOAD', legallyReviewed: false }] });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.policies.find((p: any) => p.classId === 'EMIRATES_ID').retentionYears, 6);

  assert.equal((await master.req('PUT', `${base}/category-map`, { map: { made_up: 'PASSPORT' } })).status, 400);
  const mapped = await master.req('PUT', `${base}/category-map`, { map: { identity_document: 'EMIRATES_ID' } });
  assert.equal(mapped.body.categories.find((c: any) => c.id === 'identity_document').classId, 'EMIRATES_ID');

  const cfg = await master.get(`/master/audit?orgId=${orgA}`);
  const change = cfg.body.find((e: any) => e.action === 'RETENTION_POLICY_CHANGED');
  assert.deepEqual(change.details.previous, { retentionYears: 100, startEvent: 'CDD_APPROVAL', legallyReviewed: false });
  assert.equal(change.details.next.retentionYears, 6);
  assert.ok(cfg.body.some((e: any) => e.action === 'RETENTION_CLASS_MAPPING_CHANGED'));

  assert.equal((await officer.client.get(base)).status, 403, 'firm users cannot reach vendor configuration');
  assert.equal((await master.get(`/master/organizations/00000000-0000-0000-0000-000000000000/retention`)).status, 404);
});

test('A03 Enabling M10 copies nothing by itself; an explicit migration archives earlier approvals and reconciles', async () => {
  assert.equal((await setM10(orgA, true)).status, 200);
  assert.equal((await setM10(orgB, true)).status, 200);
  const s = await officer.client.get('/firm/archive/summary');
  assert.equal(s.status, 200);
  assert.equal(s.body.counts.total, 0);
  assert.equal(s.body.counts.awaitingArchive, 1);
  assert.equal(s.body.storage.mode, 'LOCAL_TEST_ARCHIVE');
  assert.equal(s.body.deletion, 'NOT IMPLEMENTED');

  assert.equal((await admin.client.get('/firm/archive/summary')).status, 403, 'Firm Admin has no CDD role, so no archive access');
  for (const u of [maker, checker]) {
    assert.equal((await u.client.post('/firm/archive/migrate')).status, 403, 'makers and checkers can view, not administer');
    assert.equal((await u.client.get('/firm/archive/runs')).status, 403);
    assert.equal((await u.client.get('/firm/archive/holds')).status, 403);
  }
  assert.equal((await auditor.client.post('/firm/archive/migrate')).status, 403, 'auditor is read-only');
  assert.equal((await master.get('/firm/archive/summary')).status, 403, 'vendor has no archive access');

  const run = await officer.client.post('/firm/archive/migrate');
  assert.equal(run.status, 200);
  assert.deepEqual([run.body.eligible, run.body.archived, run.body.alreadyArchived, run.body.failed], [1, 1, 0, 0]);
  const again = await officer.client.post('/firm/archive/migrate');
  assert.deepEqual([again.body.eligible, again.body.archived, again.body.alreadyArchived, again.body.failed], [1, 0, 1, 0]);

  const items = await auditor.client.get('/firm/archive/items');
  assert.equal(items.body.total, 1);
  itemId = items.body.items[0].id;
  assert.equal(items.body.items[0].customerNumber, firstCustomer);
  assert.equal(items.body.items[0].classId, 'EMIRATES_ID');
  const runs = await auditor.client.get('/firm/archive/runs');
  assert.equal(runs.body[0].trigger, 'MANUAL_MIGRATION');
});

test('A04 Approval archives documents automatically with class, retention start and retain-until date', async () => {
  secondCustomer = await approvedCdd(maker, checker, 'Synthetic Person Two', ['identity_document', 'other']);
  const list = await officer.client.get(`/firm/archive/items?q=${secondCustomer}`);
  assert.equal(list.body.total, 2);
  const id = list.body.items.find((i: any) => i.classId === 'EMIRATES_ID');
  const other = list.body.items.find((i: any) => i.classId === 'OTHER');
  assert.equal(id.retentionStartEvent, 'DOCUMENT_UPLOAD');
  assert.equal(id.retentionYears, 6);
  assert.equal(id.retainUntil, addYears(id.retentionStartAt, 6));
  assert.equal(other.retentionStartEvent, 'CDD_APPROVAL');
  assert.equal(other.retainUntil, addYears(other.retentionStartAt, 100));
  assert.equal(other.status, 'RETAINED');
  const runs = await officer.client.get('/firm/archive/runs');
  assert.equal(runs.body[0].trigger, 'AUTO_ON_APPROVAL');
  assert.equal(runs.body[0].startedBy, 'system (on approval)');
  assert.equal(runs.body[0].archived, 2);
  assert.equal((await officer.client.get('/firm/archive/summary')).body.counts.awaitingArchive, 0);
  // Originals stay with M01.
  const cdd = await checker.client.get('/firm/cdd?q=' + secondCustomer);
  assert.equal(cdd.body.items.length, 1);
});

test('A05 Archived files are encrypted at rest, keyed without personal data, and download byte-for-byte', async () => {
  const files = archiveFiles(orgA);
  assert.equal(files.length, 3);
  for (const f of files) {
    assert.equal(fs.readFileSync(f).includes(Buffer.from('synthetic test document')), false, 'plaintext must not be on disk');
    assert.match(path.relative(path.join(app.dataDir, 'archive'), f).replaceAll('\\', '/'),
      /^[0-9a-f-]{36}\/\d{4}\/\d{4}-\d{2}-\d{2}\/(emirates-id|other)\/[0-9a-f-]{36}\.bin$/);
  }
  const dl = await officer.client.get(`/firm/archive/items/${itemId}/content`);
  assert.equal(dl.status, 200);
  assert.ok(PDF.equals(dl.body));
  const viewed = all(app.db, "SELECT details FROM audit_events WHERE action = 'ARCHIVE_ITEM_VIEWED' AND object_id = ?", itemId);
  assert.equal(viewed.length, 1);
});

test('A05b View and download follow CDD access: maker sees own records only, checker and auditor the whole firm', async () => {
  const otherMaker = await onboardUser(app, master, orgA, 'maker2@arch-a.test', ['CDD_MAKER']);
  // maker created both customers so far
  const mine = await maker.client.get('/firm/archive/items');
  assert.equal(mine.body.total, 3);
  const sm = await maker.client.get('/firm/archive/summary');
  assert.equal(sm.body.scope, 'OWN_RECORDS');
  assert.equal(sm.body.canAct, false);
  assert.equal(sm.body.counts.awaitingArchive, null);
  const none = await otherMaker.client.get('/firm/archive/items');
  assert.equal(none.body.total, 0, 'another maker sees nothing of records they are not involved in');
  assert.equal((await otherMaker.client.get(`/firm/archive/items/${itemId}/content`)).status, 404);

  for (const u of [maker, checker, auditor]) {
    const view = await u.client.get(`/firm/archive/items/${itemId}/content`);
    assert.equal(view.status, 200);
    assert.ok(PDF.equals(view.body));
    assert.match(view.headers.get('content-disposition') ?? '', /^inline/);
    const dl = await u.client.get(`/firm/archive/items/${itemId}/content?download=1`);
    assert.equal(dl.status, 200);
    assert.match(dl.headers.get('content-disposition') ?? '', /^attachment/);
  }
  assert.equal((await checker.client.get('/firm/archive/summary')).body.scope, 'FIRM');
  assert.equal(all(app.db, "SELECT 1 FROM audit_events WHERE action = 'ARCHIVE_ITEM_DOWNLOADED' AND object_id = ?", itemId).length, 3);
  for (const u of [maker, checker, auditor]) assert.equal((await u.client.req('DELETE', `/firm/archive/items/${itemId}`)).status, 404, 'nobody can delete');
});

test('A06 Tenant isolation: another firm cannot list, open or hold this firm\'s archive', async () => {
  const b = await officerB.client.get('/firm/archive/items');
  assert.equal(b.body.total, 0);
  assert.equal((await officerB.client.get(`/firm/archive/items/${itemId}/content`)).status, 404);
  assert.equal((await officerB.client.post('/firm/archive/holds', { customerNumber: firstCustomer, reason: 'cross-tenant attempt' })).status, 404);
  const forged = await officerB.client.req('GET', `/firm/archive/items?orgId=${orgA}`, undefined, { 'x-org-id': orgA });
  assert.equal(forged.body.total, 0, 'tenant ids supplied by the browser are ignored');
  assert.equal(archiveFiles(orgB).length, 0);
});

test('A07 Legal holds: reason required, one active hold per customer, release recorded, no free text in audit', async () => {
  assert.equal((await officer.client.post('/firm/archive/holds', { customerNumber: firstCustomer, reason: '' })).status, 400);
  assert.equal((await auditor.client.post('/firm/archive/holds', { customerNumber: firstCustomer, reason: 'Synthetic hold reason' })).status, 403);
  const h = await officer.client.post('/firm/archive/holds', { customerNumber: firstCustomer, reason: 'Synthetic hold reason ZX81' });
  assert.equal(h.status, 201);
  assert.equal((await officer.client.post('/firm/archive/holds', { customerNumber: firstCustomer, reason: 'Second hold' })).status, 409);
  let items = await officer.client.get('/firm/archive/items');
  assert.equal(items.body.items.find((i: any) => i.id === itemId).status, 'ON_LEGAL_HOLD');
  assert.equal(items.body.items.filter((i: any) => i.customerNumber === secondCustomer).every((i: any) => i.status === 'RETAINED'), true);
  assert.equal((await officer.client.get('/firm/archive/summary')).body.counts.onLegalHold, 1);

  assert.equal((await officer.client.post(`/firm/archive/holds/${h.body.id}/release`, {})).status, 400);
  assert.equal((await officerB.client.post(`/firm/archive/holds/${h.body.id}/release`, { reason: 'not mine' })).status, 404);
  const rel = await officer.client.post(`/firm/archive/holds/${h.body.id}/release`, { reason: 'Synthetic release reason' });
  assert.equal(rel.body.active, false);
  assert.equal((await officer.client.post(`/firm/archive/holds/${h.body.id}/release`, { reason: 'again' })).status, 409);
  items = await officer.client.get('/firm/archive/items');
  assert.equal(items.body.items.find((i: any) => i.id === itemId).status, 'RETAINED');

  const events = all(app.db, "SELECT action, details FROM audit_events WHERE object_id = ?", h.body.id);
  assert.deepEqual(events.map((e) => e.action), ['LEGAL_HOLD_PLACED', 'LEGAL_HOLD_RELEASED']);
  assert.doesNotMatch(JSON.stringify(all(app.db, 'SELECT details FROM audit_events')), /ZX81|Synthetic release reason|synthetic-identity/);
  assert.throws(() => app.db.exec(`DELETE FROM m10_legal_holds WHERE id = '${h.body.id}'`), /cannot be deleted/);
});

test('A08 Integrity check detects an altered archive file and refuses to serve it', async () => {
  const clean = await officer.client.post('/firm/archive/integrity-check');
  assert.deepEqual([clean.body.checked, clean.body.ok, clean.body.failed], [3, 3, 0]);
  const key = all(app.db, 'SELECT storage_key FROM m10_archive_items WHERE id = ?', itemId)[0].storage_key;
  const file = path.join(app.dataDir, 'archive', ...key.split('/'));
  const original = fs.readFileSync(file);
  const tampered = Buffer.from(original);
  tampered[0] ^= 0xff;
  fs.writeFileSync(file, tampered);
  const bad = await officer.client.post('/firm/archive/integrity-check');
  assert.equal(bad.body.failed, 1);
  assert.deepEqual(bad.body.failedItemIds, [itemId]);
  assert.equal((await officer.client.get(`/firm/archive/items/${itemId}/content`)).status, 410);
  fs.writeFileSync(file, original);
  assert.equal((await officer.client.post('/firm/archive/integrity-check')).body.failed, 0);
  assert.equal((await auditor.client.get('/firm/archive/integrity-checks')).body.length, 3);
});

test('A09 No deletion in this version: no API to delete, database refuses change or removal', async () => {
  assert.equal((await officer.client.req('DELETE', `/firm/archive/items/${itemId}`)).status, 404);
  assert.throws(() => app.db.exec(`DELETE FROM m10_archive_items WHERE id = '${itemId}'`), /cannot be deleted/);
  assert.throws(() => app.db.exec(`UPDATE m10_archive_items SET retain_until = '2000-01-01' WHERE id = '${itemId}'`), /immutable/);
  // An item past its date is only flagged.
  assert.equal(itemStatus(app.db, { org_id: orgA, customer_id: 'x', retain_until: '2000-01-01T00:00:00.000Z' }), 'RETENTION_PERIOD_ENDED');
  assert.equal(addYears('2024-02-29T10:00:00.000Z', 10), '2034-03-01T10:00:00.000Z');
});

test('A10 Manifest export lists every archived item and is audited', async () => {
  const m = await officer.client.get('/firm/archive/manifest.csv');
  assert.equal(m.status, 200);
  const lines = m.body.toString('utf8').trim().split('\r\n');
  assert.equal(lines.length, 4);
  assert.match(lines[0], /archive_item_id/);
  assert.ok(lines.some((l: string) => l.includes(firstCustomer)));
  assert.equal((await auditor.client.get('/firm/archive/manifest.csv')).status, 403);
  assert.equal(all(app.db, "SELECT 1 FROM audit_events WHERE action = 'ARCHIVE_MANIFEST_EXPORTED'").length, 1);
});

test('A11 An archive failure never blocks a CDD approval; the officer is told and can retry', async () => {
  const realPut = app.archive.put.bind(app.archive);
  app.archive.put = () => { throw new Error('simulated storage outage'); };
  let third: string;
  try {
    third = await approvedCdd(maker, checker, 'Synthetic Person Three', ['identity_document']);
  } finally {
    app.archive.put = realPut;
  }
  const runs = await officer.client.get('/firm/archive/runs');
  assert.equal(runs.body[0].failed, 1);
  assert.equal(runs.body[0].failures[0].reason, 'STORE_ERROR');
  const n = await officer.client.get('/firm/notifications');
  assert.ok(JSON.stringify(n.body).includes('could not be archived'));
  assert.equal((await officer.client.get('/firm/archive/summary')).body.counts.awaitingArchive, 1);
  const retry = await officer.client.post('/firm/archive/migrate');
  assert.deepEqual([retry.body.archived, retry.body.failed], [1, 0]);
  assert.equal((await officer.client.get(`/firm/archive/items?q=${third}`)).body.total, 1);
});

test('A12 Turning M10 off stops the API and auto-archiving; archived data is kept and returns when re-enabled', async () => {
  assert.equal((await setM10(orgA, false)).status, 200);
  assert.equal((await officer.client.get('/firm/archive/items')).status, 403);
  const before = archiveFiles(orgA).length;
  await approvedCdd(maker, checker, 'Synthetic Person Four', ['identity_document']);
  assert.equal(archiveFiles(orgA).length, before, 'nothing archived while disabled');
  assert.equal(all(app.db, 'SELECT id FROM m10_archive_items WHERE org_id = ?', orgA).length, 4, 'history is not deleted');
  assert.equal((await setM10(orgA, true)).status, 200);
  const s = await officer.client.get('/firm/archive/summary');
  assert.equal(s.body.counts.total, 4);
  assert.equal(s.body.counts.awaitingArchive, 1);
});

test('A13 Firm B approvals archive into firm B only; audit chain intact', async () => {
  const numberB = await approvedCdd(makerB, officerB, 'Synthetic Person B', ['identity_document']);
  assert.equal((await officerB.client.get('/firm/archive/items')).body.total, 1);
  // Customer numbers are per firm, so firm B's first number equals firm A's first number; the records stay separate.
  assert.equal(numberB, firstCustomer);
  assert.equal((await officer.client.get('/firm/archive/summary')).body.counts.total, 4);
  assert.equal(all(app.db, 'SELECT id FROM m10_archive_items WHERE org_id = ?', orgA).length, 4);
  assert.equal(archiveFiles(orgB).length, 1);
  assert.equal(verifyAuditChain(app.db), null);
});
