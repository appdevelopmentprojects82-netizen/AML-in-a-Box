/**
 * M01 acceptance tests (spec section 9.2, T01-T20) exercised through the real HTTP API against a
 * throw-away SQLite database and document folder. Synthetic data only. No M02-M14 code exists or is needed.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyAuditChain } from '../src/platform/audit.ts';
import { all } from '../src/platform/db.ts';
import { getCddProfileV1 } from '../src/modules/m01-cdd/contracts.ts';
import { Client, PDF, TEST_TEMPLATE, bootstrapMaster, onboardUser, startApp } from './helpers.ts';

type App = Awaited<ReturnType<typeof startApp>>;
type User = Awaited<ReturnType<typeof onboardUser>>;

let app: App;
let master: Client;
let masterCreds: { email: string; password: string };
let orgA: string, orgB: string, templateA: string;
let maker: User, checker: User, both: User, auditor: User, admin: User, makerB: User, checkerB: User;
let cddId: string, docId: string, rev1Id: string, rev2Id: string, customerNumber: string;

const goodAnswers = (name: string) => ({ identity: { full_name: name, date_of_birth: '1990-01-31', nationality: 'AE' }, parties: [] });

async function setupOrg(name: string) {
  const org = await master.post('/master/organizations', { name, sector: 'REAL_ESTATE', jurisdiction: 'UAE_MAINLAND', enableCdd: true });
  assert.equal(org.status, 201);
  const t = await master.post(`/master/organizations/${org.body.id}/cdd-templates`, { customerType: 'INDIVIDUAL', name: 'Test template (synthetic)' });
  assert.equal(t.status, 201);
  const saved = await master.req('PUT', `/master/organizations/${org.body.id}/cdd-templates/${t.body.id}/draft`, { definition: TEST_TEMPLATE, expectedDraftRev: t.body.draftRev });
  assert.equal(saved.status, 200);
  const pub = await master.post(`/master/organizations/${org.body.id}/cdd-templates/${t.body.id}/publish`, { expectedDraftRev: saved.body.draftRev });
  assert.equal(pub.status, 200);
  assert.equal(pub.body.activeVersion, 1);
  return { orgId: org.body.id as string, templateId: t.body.id as string };
}

/** Creates a complete draft with one required document and returns the detail body. */
async function completeDraft(u: User, name: string) {
  const created = await u.client.post('/firm/cdd', { customerType: 'INDIVIDUAL' });
  assert.equal(created.status, 201);
  const saved = await u.client.req('PATCH', `/firm/cdd/${created.body.customer.id}/draft`, { answers: goodAnswers(name), expectedRowVersion: created.body.customer.rowVersion });
  assert.equal(saved.status, 200);
  const up = await u.client.upload(`/firm/cdd/${created.body.customer.id}/documents`, { categoryId: 'identity_document' }, 'synthetic-id.pdf', PDF);
  assert.equal(up.status, 201);
  return up.body;
}

before(async () => {
  app = await startApp();
  masterCreds = bootstrapMaster(app.db);
  master = app.client();
  assert.equal((await master.login(masterCreds.email, masterCreds.password)).status, 200);
});
after(async () => { await app.stop(); });

test('T01 Master sign-in: only the Master Configurer can open tenant/template configuration', async () => {
  const anon = app.client();
  assert.equal((await anon.get('/master/organizations')).status, 401);
  assert.equal((await anon.login(masterCreds.email, 'wrong-password-123')).status, 401);
  assert.equal((await master.get('/master/organizations')).status, 200);
  const me = await master.get('/auth/me');
  assert.equal(me.body.user.isMaster, true);
});

test('T02 Create organization: persists with sector, jurisdiction and CDD entitlement', async () => {
  ({ orgId: orgA, templateId: templateA } = await setupOrg('Test Firm A (SYNTHETIC)'));
  ({ orgId: orgB } = await setupOrg('Test Firm B (SYNTHETIC)'));
  const d = await master.get(`/master/organizations/${orgA}`);
  assert.equal(d.body.organization.sector, 'REAL_ESTATE');
  assert.equal(d.body.organization.jurisdiction, 'UAE_MAINLAND');
  assert.equal(d.body.modules.find((m: any) => m.id === 'M01').enabled, true);
  assert.equal((await master.post('/master/organizations', { name: 'x', sector: 'NOPE', jurisdiction: 'UAE_MAINLAND' })).status, 400);

  maker = await onboardUser(app, master, orgA, 'maker@firm-a.test', ['CDD_MAKER']);
  checker = await onboardUser(app, master, orgA, 'checker@firm-a.test', ['CDD_CHECKER']);
  both = await onboardUser(app, master, orgA, 'both@firm-a.test', ['CDD_MAKER', 'CDD_CHECKER']);
  auditor = await onboardUser(app, master, orgA, 'auditor@firm-a.test', ['READ_ONLY_AUDITOR']);
  admin = await onboardUser(app, master, orgA, 'admin@firm-a.test', ['FIRM_ADMIN']);
  makerB = await onboardUser(app, master, orgB, 'maker@firm-b.test', ['CDD_MAKER']);
  checkerB = await onboardUser(app, master, orgB, 'checker@firm-b.test', ['CDD_CHECKER']);
  assert.equal((await maker.client.get('/master/organizations')).status, 403);
});

test('Temporary passwords must be changed before any other API can be used', async () => {
  const created = await master.post(`/master/organizations/${orgA}/users`, { email: 'temp@firm-a.test', displayName: 'Temp', roles: ['CDD_MAKER'] });
  const c = app.client();
  assert.equal((await c.login('temp@firm-a.test', created.body.temporaryPassword)).status, 200);
  const blocked = await c.get('/firm/cdd');
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.error.code, 'PASSWORD_CHANGE_REQUIRED');
  assert.equal((await c.post('/auth/change-password', { currentPassword: created.body.temporaryPassword, newPassword: 'short' })).status, 400);
});

test('T04 Create template: add a required field, validate test data, publish a version', async () => {
  const t = await master.get(`/master/organizations/${orgA}/cdd-templates/${templateA}`);
  assert.equal(t.body.activeVersion, 1);
  const preview = await master.post(`/master/organizations/${orgA}/cdd-templates/${templateA}/preview-validate`, { answers: { identity: {} } });
  assert.ok(preview.body.errors.some((e: any) => e.path === 'identity.full_name'));
  const badDef = { sections: [{ id: 'Bad Id', title: '', repeatable: false, fields: [{ id: 'x', label: 'X', type: 'script', required: true }] }], documentCategories: [] };
  const rejected = await master.req('PUT', `/master/organizations/${orgA}/cdd-templates/${templateA}/draft`, { definition: badDef, expectedDraftRev: t.body.draftRev });
  assert.equal(rejected.status, 422);
});

test('T06 Maker draft: create, save and reopen with typed values intact', async () => {
  const created = await maker.client.post('/firm/cdd', { customerType: 'INDIVIDUAL' });
  assert.equal(created.status, 201);
  cddId = created.body.customer.id;
  customerNumber = created.body.customer.customerNumber;
  assert.match(customerNumber, /^\d{2}10001$/, 'two-digit year then a serial that starts at 10001');
  assert.equal(created.body.customer.status, 'DRAFT');
  const answers = { identity: { full_name: 'Synthetic Person One', income: 1234.5 }, parties: [{ _id: 'p1', name: 'Synthetic UBO', role: 'ubo' }] };
  const saved = await maker.client.req('PATCH', `/firm/cdd/${cddId}/draft`, { answers, expectedRowVersion: created.body.customer.rowVersion });
  assert.equal(saved.status, 200);
  const reopened = await maker.client.get(`/firm/cdd/${cddId}`);
  assert.deepEqual(reopened.body.revision.answers.identity, { full_name: 'Synthetic Person One', income: 1234.5 });
  assert.deepEqual(reopened.body.revision.answers.parties, [{ _id: 'p1', name: 'Synthetic UBO', role: 'ubo' }]);
  assert.equal(reopened.body.customer.displayLabel, 'Synthetic Person One');
  // wrong data type, unknown field and stale row version are refused
  const rv = reopened.body.customer.rowVersion;
  assert.equal((await maker.client.req('PATCH', `/firm/cdd/${cddId}/draft`, { answers: { identity: { income: 'lots' } }, expectedRowVersion: rv })).status, 422);
  assert.equal((await maker.client.req('PATCH', `/firm/cdd/${cddId}/draft`, { answers: { identity: { hacked: 1 } }, expectedRowVersion: rv })).status, 422);
  assert.equal((await maker.client.req('PATCH', `/firm/cdd/${cddId}/draft`, { answers, expectedRowVersion: rv - 1 })).status, 409);
});

test('T07 Validation: missing required fields and documents block submission with clear errors', async () => {
  const d = await maker.client.get(`/firm/cdd/${cddId}`);
  const r = await maker.client.post(`/firm/cdd/${cddId}/submit`, { expectedRowVersion: d.body.customer.rowVersion });
  assert.equal(r.status, 422);
  const paths = r.body.error.details.map((e: any) => e.path);
  assert.ok(paths.includes('identity.date_of_birth'));
  assert.ok(paths.includes('documents.identity_document'));
  assert.equal((await maker.client.get(`/firm/cdd/${cddId}`)).body.customer.status, 'DRAFT');
});

test('T08 Attach documents: category, association and viewing work in storage mode C; unsafe files refused', async () => {
  const up = await maker.client.upload(`/firm/cdd/${cddId}/documents`, { categoryId: 'identity_document', partyRef: 'parties:p1' }, 'synthetic-id.pdf', PDF);
  assert.equal(up.status, 201);
  const doc = up.body.documents[0];
  docId = doc.id;
  assert.equal(doc.categoryId, 'identity_document');
  assert.equal(doc.partyRef, 'parties:p1');
  assert.equal(doc.storageMode, 'LOCAL_APP_FOLDER');
  assert.equal(doc.available, true);
  assert.match(up.body.storage.description, /Folder on the machine/);
  const content = await maker.client.get(`/firm/cdd/${cddId}/documents/${docId}/content`);
  assert.equal(content.status, 200);
  assert.ok(Buffer.compare(content.body, PDF) === 0);
  const exe = await maker.client.upload(`/firm/cdd/${cddId}/documents`, { categoryId: 'other' }, 'malware.pdf', Buffer.from('MZ\x90\x00 not a pdf'));
  assert.equal(exe.status, 415);
  const wrongExt = await maker.client.upload(`/firm/cdd/${cddId}/documents`, { categoryId: 'other' }, 'script.html', PDF);
  assert.equal(wrongExt.status, 415);
  const big = await maker.client.upload(`/firm/cdd/${cddId}/documents`, { categoryId: 'other' }, 'big.pdf', Buffer.concat([PDF, Buffer.alloc(10 * 1024 * 1024)]));
  assert.equal(big.status, 413);
  const badCat = await maker.client.upload(`/firm/cdd/${cddId}/documents`, { categoryId: 'nope' }, 'a.pdf', PDF);
  assert.equal(badCat.status, 400);
});

test('T09 Submit: a frozen revision and an approval task are created', async () => {
  let d = await maker.client.get(`/firm/cdd/${cddId}`);
  const answers = { ...d.body.revision.answers, identity: { ...d.body.revision.answers.identity, date_of_birth: '1985-06-15' } };
  d = await maker.client.req('PATCH', `/firm/cdd/${cddId}/draft`, { answers, expectedRowVersion: d.body.customer.rowVersion });
  const r = await maker.client.post(`/firm/cdd/${cddId}/submit`, { expectedRowVersion: d.body.customer.rowVersion });
  assert.equal(r.status, 200);
  assert.equal(r.body.customer.status, 'PENDING_APPROVAL');
  assert.equal(r.body.revision.state, 'PENDING');
  rev1Id = r.body.revision.id;
  // frozen: neither API nor direct SQL can change the submitted snapshot
  assert.equal((await maker.client.req('PATCH', `/firm/cdd/${cddId}/draft`, { answers, expectedRowVersion: r.body.customer.rowVersion })).status, 409);
  assert.equal((await maker.client.upload(`/firm/cdd/${cddId}/documents`, { categoryId: 'other' }, 'late.pdf', PDF)).status, 409);
  assert.throws(() => app.db.prepare("UPDATE cdd_revisions SET answers = '{}' WHERE id = ?").run(rev1Id), /frozen/);
  const tasks = await checker.client.get('/firm/cdd/tasks');
  assert.deepEqual(tasks.body.map((t: any) => t.id), [cddId]);
  const notes = await checker.client.get('/firm/notifications');
  assert.ok(notes.body.some((n: any) => n.message.includes(customerNumber)));
});

test('T10 Checker access: sees the submitted values and can actually open the evidence', async () => {
  const d = await checker.client.get(`/firm/cdd/${cddId}`);
  assert.equal(d.status, 200);
  assert.equal(d.body.revision.answers.identity.full_name, 'Synthetic Person One');
  assert.equal(d.body.permissions.canDecide, true);
  assert.equal(d.body.documents[0].available, true);
  const content = await checker.client.get(`/firm/cdd/${cddId}/documents/${docId}/content`);
  assert.ok(Buffer.compare(content.body, PDF) === 0);
  assert.equal((await checker.client.post(`/firm/cdd/${cddId}/notes`, { text: 'Internal reviewer note (synthetic).' })).status, 200);
  assert.equal((await maker.client.get(`/firm/cdd/${cddId}`)).body.notes, null, 'internal notes are hidden from the maker');
});

test('T11 Segregation: a maker cannot decide on their own record, even when holding a checker role', async () => {
  assert.equal((await maker.client.post(`/firm/cdd/${cddId}/approve`, { revisionId: rev1Id })).status, 403);
  const own = await completeDraft(both, 'Synthetic Self Approver');
  const sub = await both.client.post(`/firm/cdd/${own.customer.id}/submit`, { expectedRowVersion: own.customer.rowVersion });
  assert.equal(sub.status, 200);
  // Working as a maker, the checker role is switched off for the session.
  assert.equal((await both.client.post(`/firm/cdd/${own.customer.id}/approve`, { revisionId: sub.body.revision.id })).status, 403);
  // Switching to the checker profile turns on checker rights, but the person still cannot approve their own record.
  const sw = await both.client.post('/auth/switch-profile', { role: 'CDD_CHECKER' });
  assert.equal(sw.status, 200);
  assert.equal(sw.body.user.activeProfile, 'CDD_CHECKER');
  assert.ok(!sw.body.user.roles.includes('CDD_MAKER'));
  assert.deepEqual(sw.body.user.profiles, ['CDD_MAKER', 'CDD_CHECKER']);
  const self = await both.client.post(`/firm/cdd/${own.customer.id}/approve`, { revisionId: sub.body.revision.id });
  assert.equal(self.status, 403);
  assert.equal(self.body.error.code, 'SELF_APPROVAL_BLOCKED');
  assert.equal((await both.client.post('/auth/switch-profile', { role: 'FIRM_ADMIN' })).status, 400, 'only profiles the person holds');
  assert.equal((await both.client.post('/auth/switch-profile', { role: 'CDD_MAKER' })).status, 200);
  assert.ok(!(await both.client.get('/firm/cdd/tasks')).body.some((t: any) => t.id === own.customer.id));
  assert.equal((await auditor.client.post(`/firm/cdd/${cddId}/approve`, { revisionId: rev1Id })).status, 403, 'auditor is read-only');
});

test('T12 Return/resubmit: reason required; maker revises as a new revision; earlier revision preserved', async () => {
  assert.equal((await checker.client.post(`/firm/cdd/${cddId}/return`, { revisionId: rev1Id })).status, 400);
  const ret = await checker.client.post(`/firm/cdd/${cddId}/return`, { revisionId: rev1Id, comment: 'Please correct the date of birth.' });
  assert.equal(ret.status, 200);
  assert.equal(ret.body.customer.status, 'RETURNED_FOR_AMENDMENT');
  assert.equal(ret.body.decisions[0].documentsOpened, 1);
  let d = await maker.client.get(`/firm/cdd/${cddId}`);
  const answers = { ...d.body.revision.answers, identity: { ...d.body.revision.answers.identity, date_of_birth: '1985-06-16' } };
  d = await maker.client.req('PATCH', `/firm/cdd/${cddId}/draft`, { answers, expectedRowVersion: d.body.customer.rowVersion });
  assert.equal(d.status, 200);
  assert.equal(d.body.revision.revisionNo, 2);
  rev2Id = d.body.revision.id;
  assert.equal(d.body.documents.length, 1, 'documents carried to the new revision');
  const old = await maker.client.get(`/firm/cdd/${cddId}?revisionId=${rev1Id}`);
  assert.equal(old.body.revision.answers.identity.date_of_birth, '1985-06-15');
  assert.equal(old.body.revision.state, 'RETURNED');
  const sub = await maker.client.post(`/firm/cdd/${cddId}/submit`, { expectedRowVersion: d.body.customer.rowVersion });
  assert.equal(sub.body.customer.status, 'PENDING_APPROVAL');
});

test('T13 Approve: bound to the exact revision; approved record is read-only; repeat approval refused', async () => {
  const stale = await checker.client.post(`/firm/cdd/${cddId}/approve`, { revisionId: rev1Id });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error.code, 'STALE_REVISION');
  const ok = await checker.client.post(`/firm/cdd/${cddId}/approve`, { revisionId: rev2Id, comment: 'Reviewed.' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.customer.status, 'APPROVED');
  assert.equal(ok.body.customer.approvedRevisionId, rev2Id);
  assert.equal((await checker.client.post(`/firm/cdd/${cddId}/approve`, { revisionId: rev2Id })).status, 409);
  assert.equal((await maker.client.req('PATCH', `/firm/cdd/${cddId}/draft`, { answers: {}, expectedRowVersion: ok.body.customer.rowVersion })).status, 409);
  assert.throws(() => app.db.prepare("UPDATE cdd_revisions SET answers = '{}' WHERE id = ?").run(rev2Id), /frozen/);
});

test('T05 Template history: after publishing v2 the existing revision keeps the exact v1 definition and answers', async () => {
  const t = await master.get(`/master/organizations/${orgA}/cdd-templates/${templateA}`);
  const def = structuredClone(TEST_TEMPLATE) as any;
  def.sections[0].fields.push({ id: 'occupation', label: 'Occupation', type: 'text', required: true });
  def.sections[0].fields = def.sections[0].fields.filter((f: any) => f.id !== 'income'); // "delete" a field
  const saved = await master.req('PUT', `/master/organizations/${orgA}/cdd-templates/${templateA}/draft`, { definition: def, expectedDraftRev: t.body.draftRev });
  const pub = await master.post(`/master/organizations/${orgA}/cdd-templates/${templateA}/publish`, { expectedDraftRev: saved.body.draftRev });
  assert.equal(pub.body.activeVersion, 2);
  const existing = await checker.client.get(`/firm/cdd/${cddId}`);
  assert.equal(existing.body.revision.template.version, 1);
  assert.ok(existing.body.revision.template.definition.sections[0].fields.some((f: any) => f.id === 'income'));
  assert.equal(existing.body.revision.answers.identity.income, 1234.5, 'answer to the deleted field is retained');
  const fresh = await maker.client.post('/firm/cdd', { customerType: 'INDIVIDUAL' });
  assert.equal(fresh.body.revision.template.version, 2);
  // a published field id can never change its data type
  def.sections[0].fields.find((f: any) => f.id === 'full_name').type = 'number';
  delete def.sections[0].fields.find((f: any) => f.id === 'full_name').showInList;
  const s2 = await master.req('PUT', `/master/organizations/${orgA}/cdd-templates/${templateA}/draft`, { definition: def, expectedDraftRev: pub.body.draftRev });
  const p2 = await master.post(`/master/organizations/${orgA}/cdd-templates/${templateA}/publish`, { expectedDraftRev: s2.body.draftRev });
  assert.equal(p2.status, 422);
  assert.throws(() => app.db.prepare("UPDATE cdd_template_versions SET definition = '{}'").run(), /immutable/);
});

test('Amendment: an approved record changes only through a new revision that must be re-approved', async () => {
  const am = await maker.client.post(`/firm/cdd/${cddId}/amend`);
  assert.equal(am.status, 200);
  assert.equal(am.body.customer.status, 'AMENDMENT_DRAFT');
  assert.equal(am.body.revision.revisionNo, 3);
  assert.equal(am.body.revision.template.version, 2);
  assert.equal(am.body.customer.approvedRevisionId, rev2Id, 'approved snapshot retained');
  const answers = { ...am.body.revision.answers, identity: { ...am.body.revision.answers.identity, occupation: 'Synthetic occupation' } };
  const saved = await maker.client.req('PATCH', `/firm/cdd/${cddId}/draft`, { answers, expectedRowVersion: am.body.customer.rowVersion });
  const sub = await maker.client.post(`/firm/cdd/${cddId}/submit`, { expectedRowVersion: saved.body.customer.rowVersion });
  assert.equal(sub.status, 200);
  const rej = await checker.client.post(`/firm/cdd/${cddId}/reject`, { revisionId: sub.body.revision.id, comment: 'Amendment not justified.' });
  assert.equal(rej.body.customer.status, 'APPROVED', 'rejecting an amendment leaves the approved snapshot in force');
  assert.equal(rej.body.customer.currentRevisionId, rev2Id);
});

test('T14 Reject: final; no silent edit, resubmission or approved status', async () => {
  const d = await completeDraft(maker, 'Synthetic Rejected Person');
  const d2 = await maker.client.req('PATCH', `/firm/cdd/${d.customer.id}/draft`,
    { answers: { identity: { ...goodAnswers('Synthetic Rejected Person').identity, occupation: 'x' }, parties: [] }, expectedRowVersion: d.customer.rowVersion });
  const sub = await maker.client.post(`/firm/cdd/${d.customer.id}/submit`, { expectedRowVersion: d2.body.customer.rowVersion });
  assert.equal(sub.status, 200);
  assert.equal((await checker.client.post(`/firm/cdd/${d.customer.id}/reject`, { revisionId: sub.body.revision.id, comment: '' })).status, 400);
  const rej = await checker.client.post(`/firm/cdd/${d.customer.id}/reject`, { revisionId: sub.body.revision.id, comment: 'Declined (synthetic reason).' });
  assert.equal(rej.body.customer.status, 'REJECTED');
  assert.equal(rej.body.customer.approvedRevisionId, null);
  const rv = rej.body.customer.rowVersion;
  assert.equal((await maker.client.req('PATCH', `/firm/cdd/${d.customer.id}/draft`, { answers: {}, expectedRowVersion: rv })).status, 409);
  assert.equal((await maker.client.post(`/firm/cdd/${d.customer.id}/submit`, { expectedRowVersion: rv })).status, 409);
  assert.equal((await maker.client.post(`/firm/cdd/${d.customer.id}/amend`)).status, 409);
  assert.equal((await checker.client.post(`/firm/cdd/${d.customer.id}/approve`, { revisionId: sub.body.revision.id })).status, 409);
});

test('T15 Audit: workflow and configuration events carry actor and server timestamp; log is append-only and chained', async () => {
  // System audit log (firm-wide technical log): every operational and workflow event of the record.
  const h = { body: all(app.db, "SELECT * FROM audit_events WHERE object_type = 'CDD' AND object_id = ? ORDER BY seq", cddId).map((e) => ({ action: e.action, actor: e.actor_label, at: e.at, details: e.details })) };
  const actions = h.body.map((e: any) => e.action);
  // Case audit trail shown to users: workflow steps only, in plain words, with the comments made.
  const trail = await auditor.client.get(`/firm/cdd/${cddId}/history`);
  assert.equal(trail.body[0].action, 'Case Created');
  assert.ok(trail.body.every((e: any) => !/^CDD_/.test(e.action) && e.actor && e.at));
  assert.ok(trail.body.some((e: any) => e.action === 'Returned by Approver' && e.comment.length > 0));
  for (const a of ['CDD_CREATED', 'CDD_DRAFT_SAVED', 'CDD_DOCUMENT_ATTACHED', 'CDD_SUBMITTED', 'CDD_DOCUMENT_VIEWED', 'CDD_RETURNED', 'CDD_REVISION_CREATED', 'CDD_APPROVED', 'CDD_REJECTED']) {
    assert.ok(actions.includes(a), `missing ${a}`);
  }
  for (const e of h.body) {
    assert.ok(e.actor && e.actor !== 'system');
    assert.ok(Math.abs(Date.now() - Date.parse(e.at)) < 5 * 60_000, 'timestamp is the server clock');
  }
  const raw = JSON.stringify(h.body);
  assert.ok(!raw.includes('Synthetic Person One') && !raw.includes('synthetic-id.pdf') && !raw.includes('Please correct'), 'no answers, file names or comments in audit');
  const cfg = await master.get(`/master/audit?orgId=${orgA}`);
  const cfgActions = cfg.body.map((e: any) => e.action);
  for (const a of ['ORGANIZATION_CREATED', 'ENTITLEMENT_CHANGED', 'TEMPLATE_PUBLISHED', 'USER_CREATED', 'APPROVAL_ROUTE_CHANGED']) assert.ok(cfgActions.includes(a), `missing ${a}`);
  assert.ok(cfg.body.every((e: any) => e.category === 'CONFIG'), 'vendor sees configuration events only');
  assert.equal(verifyAuditChain(app.db), null);
  assert.throws(() => app.db.prepare("UPDATE audit_events SET actor_label = 'x'").run(), /append-only/);
  assert.throws(() => app.db.prepare('DELETE FROM audit_events').run(), /append-only/);
  assert.equal((await maker.client.get('/firm/audit')).status, 403);
  // The firm's audit page leaves out routine operational events (they stay in the log, as checked above).
  const page = (await auditor.client.get('/firm/audit?limit=500')).body.map((e: any) => e.action);
  for (const a of ['CDD_CREATED', 'CDD_SUBMITTED', 'CDD_RETURNED', 'CDD_APPROVED', 'CDD_REJECTED']) assert.ok(page.includes(a), `missing ${a} on the audit page`);
  for (const a of ['CDD_DRAFT_SAVED', 'CDD_DOCUMENT_ATTACHED', 'CDD_DOCUMENT_VIEWED', 'CDD_REVISION_CREATED']) assert.ok(!page.includes(a), `${a} should be hidden`);
});

test('T03 Tenant isolation: Firm B cannot read, search, edit, approve or download Firm A records', async () => {
  for (const c of [makerB.client, checkerB.client]) {
    assert.equal((await c.get(`/firm/cdd/${cddId}`)).status, 404);
    assert.equal((await c.get(`/firm/cdd/${cddId}/history`)).status, 404);
    assert.equal((await c.get(`/firm/cdd/${cddId}/documents/${docId}/content`)).status, 404);
    assert.equal((await c.get(`/firm/cdd?q=${customerNumber}`)).body.total, 0);
    assert.equal((await c.get('/firm/cdd')).body.total, 0);
    assert.equal((await c.get('/firm/cdd/tasks')).body.length, 0);
  }
  assert.equal((await checkerB.client.post(`/firm/cdd/${cddId}/approve`, { revisionId: rev2Id })).status, 404);
  assert.equal((await makerB.client.req('PATCH', `/firm/cdd/${cddId}/draft`, { answers: {}, expectedRowVersion: 1 })).status, 404);
  assert.equal((await makerB.client.upload(`/firm/cdd/${cddId}/documents`, { categoryId: 'other' }, 'a.pdf', PDF)).status, 404);
  // Firm B's first number is its own sequence: uniqueness is per organization
  const b = await makerB.client.post('/firm/cdd', { customerType: 'INDIVIDUAL' });
  assert.equal(b.body.customer.customerNumber, customerNumber);
  // inside one firm, a maker cannot see another maker's records
  assert.equal((await both.client.get(`/firm/cdd/${b.body.customer.id}`)).status, 404);
  const otherMaker = await onboardUser(app, master, orgA, 'maker2@firm-a.test', ['CDD_MAKER']);
  assert.equal((await otherMaker.client.get(`/firm/cdd/${cddId}`)).status, 404);
});

test('T18 Direct API attack: client-supplied tenant ids and roles never override the session', async () => {
  const forged = await makerB.client.req('POST', '/firm/cdd', { customerType: 'INDIVIDUAL', orgId: orgA, org_id: orgA, roles: ['CDD_CHECKER'] }, { 'x-org-id': orgA, 'x-role': 'PLATFORM_MASTER_CONFIGURER' });
  assert.equal(forged.status, 201);
  const row = all(app.db, 'SELECT org_id FROM cdd_customers WHERE id = ?', forged.body.customer.id)[0];
  assert.equal(row.org_id, orgB);
  assert.equal((await makerB.client.get(`/firm/cdd?orgId=${orgA}`)).body.items.every((i: any) => /^\d{2}1\d{4}$/.test(i.customerNumber)), true);
  assert.equal((await makerB.client.get(`/firm/cdd?orgId=${orgA}`)).body.total, 2);
  // vendor master has no path to firm CDD content
  assert.equal((await master.get(`/firm/cdd/${cddId}`)).status, 403);
  assert.equal((await master.get('/firm/cdd')).status, 403);
  assert.equal((await master.get(`/firm/cdd/${cddId}/documents/${docId}/content`)).status, 403);
  assert.ok(!JSON.stringify((await master.get(`/master/organizations/${orgA}`)).body).includes(customerNumber));
  // privilege escalation attempts
  assert.equal((await maker.client.post('/firm/admin/users', { email: 'x@firm-a.test', displayName: 'x', roles: ['FIRM_ADMIN'] })).status, 403);
  assert.equal((await admin.client.req('PATCH', `/firm/admin/users/${admin.id}`, { roles: ['FIRM_ADMIN', 'CDD_CHECKER'] })).status, 403);
  assert.equal((await admin.client.post('/firm/admin/users', { email: 'y@firm-a.test', displayName: 'y', roles: ['PLATFORM_MASTER_CONFIGURER'] })).status, 400);
  assert.equal((await admin.client.req('PATCH', `/firm/admin/users/${makerB.id}`, { status: 'DISABLED' })).status, 404, 'firm admin cannot touch another firm\'s user');
  assert.equal((await admin.client.get('/firm/cdd')).status, 403, 'firm admin role alone gives no CDD access');
  // CSRF: a state-changing request without the session token is refused
  const noCsrf = new Client(app.base);
  noCsrf.cookie = maker.client.cookie;
  assert.equal((await noCsrf.post('/firm/cdd', { customerType: 'INDIVIDUAL' })).status, 403);
});

test('T16 Feature off: a firm without the M01 entitlement cannot use the CDD API, even by direct URL', async () => {
  const off = await master.req('PUT', `/master/organizations/${orgB}/entitlements/M01`, { enabled: false });
  assert.equal(off.status, 200);
  for (const [m, u] of [['GET', '/firm/cdd'], ['GET', '/firm/cdd/tasks'], ['GET', '/firm/cdd/templates/active'], ['POST', '/firm/cdd']] as const) {
    const r = await makerB.client.req(m, u, m === 'POST' ? { customerType: 'INDIVIDUAL' } : undefined);
    assert.equal(r.status, 403);
    assert.equal(r.body.error.code, 'MODULE_NOT_ENABLED');
  }
  assert.equal(all(app.db, 'SELECT COUNT(*) AS n FROM cdd_customers WHERE org_id = ?', orgB)[0].n, 2, 'historic data is not deleted when a module is switched off');
  assert.equal((await maker.client.get('/firm/cdd')).status, 200, 'other firms unaffected');
});

test('T17 Risk disabled: with M03 not enabled, no rating, score or SDD/EDD classification exists anywhere', async () => {
  const d = await checker.client.get(`/firm/cdd/${cddId}`);
  const keys = JSON.stringify(d.body, (k, v) => (k === 'definition' || k === 'answers' ? undefined : typeof v === 'string' && /^[0-9a-f-]{8,}$/i.test(v) ? '' : v)).toLowerCase();
  for (const word of ['risk', 'score', 'rating', 'sdd', 'edd', 'sanction', 'pep']) assert.ok(!keys.includes(word), `unexpected "${word}" in CDD response: ${keys.slice(Math.max(0, keys.indexOf(word) - 60), keys.indexOf(word) + 40)}`);
  const mods = await checker.client.get('/modules');
  const m03 = mods.body.find((m: any) => m.id === 'M03');
  // M03 now exists, but it is off for this firm: its API is refused and no rating appears anywhere in CDD.
  assert.deepEqual([m03.status, m03.enabled], ['IMPLEMENTED', false]);
  const risk = await checker.client.get('/firm/risk/summary');
  assert.equal(risk.status, 403);
  assert.equal(risk.body.error.code, 'MODULE_NOT_ENABLED');
  assert.equal(all(app.db, 'SELECT id FROM m03_assessments').length, 0, 'nothing is assessed while M03 is off');
});

test('Multi-level route: configured levels are enforced in sequence', async () => {
  const officer = await onboardUser(app, master, orgA, 'officer@firm-a.test', ['COMPLIANCE_OFFICER']);
  const route = await master.req('PUT', `/master/organizations/${orgA}/approval-route`, { steps: [{ roles: ['CDD_CHECKER'] }, { roles: ['COMPLIANCE_OFFICER'] }] });
  assert.equal(route.body.version, 2);
  const d = await completeDraft(maker, 'Synthetic Two Level');
  const d2 = await maker.client.req('PATCH', `/firm/cdd/${d.customer.id}/draft`,
    { answers: { identity: { ...goodAnswers('Synthetic Two Level').identity, occupation: 'x' }, parties: [] }, expectedRowVersion: d.customer.rowVersion });
  const sub = await maker.client.post(`/firm/cdd/${d.customer.id}/submit`, { expectedRowVersion: d2.body.customer.rowVersion });
  const rid = sub.body.revision.id;
  assert.equal((await officer.client.post(`/firm/cdd/${d.customer.id}/approve`, { revisionId: rid })).status, 403, 'level 2 cannot act at level 1');
  const l1 = await checker.client.post(`/firm/cdd/${d.customer.id}/approve`, { revisionId: rid });
  assert.equal(l1.body.customer.status, 'PENDING_APPROVAL');
  assert.equal(l1.body.approval.currentLevel, 2);
  assert.equal((await checker.client.post(`/firm/cdd/${d.customer.id}/approve`, { revisionId: rid })).status, 403);
  const l2 = await officer.client.post(`/firm/cdd/${d.customer.id}/approve`, { revisionId: rid });
  assert.equal(l2.body.customer.status, 'APPROVED');
});

test('Contract CddProfile.v1: exposes only the approved snapshot, tenant-scoped', () => {
  const p = getCddProfileV1(app.db, orgA, customerNumber)!;
  assert.equal(p.contract, 'CddProfile.v1');
  assert.equal(p.approvedRevision!.revisionNo, 2);
  assert.equal((p.approvedRevision!.answers as any).identity.date_of_birth, '1985-06-16');
  assert.equal(p.approvedRevision!.documents.length, 1);
  assert.equal(getCddProfileV1(app.db, orgB, customerNumber), null, 'entitlement off / other tenant');
});

test('Workflow comments, case audit trail, document locking and PDF export', async () => {
  const d = await completeDraft(maker, 'Synthetic Trail Person');
  const id = d.customer.id;
  const firstDoc = d.documents[0].id;
  assert.equal(d.documents[0].locked, false);
  assert.equal(d.permissions.canExportPdf, false);
  assert.equal((await maker.client.get(`/firm/cdd/${id}/export.pdf`)).status, 409, 'no PDF before the first submission');

  // The template gained a required field (occupation) in T05.
  const a = goodAnswers('Synthetic Trail Person');
  const filled = await maker.client.req('PATCH', `/firm/cdd/${id}/draft`, { answers: { ...a, identity: { ...a.identity, occupation: 'Synthetic occupation' } }, expectedRowVersion: d.customer.rowVersion });
  assert.equal(filled.status, 200, JSON.stringify(filled.body));
  const sub = await maker.client.post(`/firm/cdd/${id}/submit`, { expectedRowVersion: filled.body.customer.rowVersion, comment: 'Maker note QX-SUBMIT' });
  assert.equal(sub.status, 200, JSON.stringify(sub.body));
  assert.equal(sub.body.permissions.canExportPdf, true);
  assert.equal(sub.body.documents[0].locked, true);

  const ret = await checker.client.post(`/firm/cdd/${id}/return`, { revisionId: sub.body.revision.id, comment: 'Please add proof QX-RETURN' });
  assert.equal(ret.status, 200);

  // After a return the earlier document is locked; a newly added one can still be removed until it is submitted.
  assert.equal((await maker.client.req('DELETE', `/firm/cdd/${id}/documents/${firstDoc}`)).status, 409);
  const added = await maker.client.upload(`/firm/cdd/${id}/documents`, { categoryId: 'other' }, 'synthetic-extra.pdf', PDF);
  assert.equal(added.status, 201);
  assert.equal(added.body.documents.length, 2);
  const extra = added.body.documents.find((x: any) => x.id !== firstDoc);
  assert.equal(extra.locked, false);
  assert.equal(added.body.documents.find((x: any) => x.id === firstDoc).locked, true);
  const removed = await maker.client.req('DELETE', `/firm/cdd/${id}/documents/${extra.id}`);
  assert.equal(removed.status, 200);
  const again = await maker.client.upload(`/firm/cdd/${id}/documents`, { categoryId: 'other' }, 'synthetic-extra-2.pdf', PDF);

  const sub2 = await maker.client.post(`/firm/cdd/${id}/submit`, { expectedRowVersion: again.body.customer.rowVersion, comment: 'Added the proof QX-RESUBMIT' });
  assert.equal(sub2.status, 200);
  const ok = await checker.client.post(`/firm/cdd/${id}/approve`, { revisionId: sub2.body.revision.id, comment: 'Looks complete QX-APPROVE' });
  assert.equal(ok.status, 200);

  const trail = await maker.client.get(`/firm/cdd/${id}/history`);
  // An earlier test left this firm on a two-level route, so the first approval is labelled with its level.
  assert.deepEqual(trail.body.map((e: any) => e.action), [
    'Case Created', 'Submitted for Approval by Maker', 'Returned by Approver', 'Resubmitted for Approval by Maker', 'Approved by Checker (level 1 of 2)',
  ]);
  assert.deepEqual(trail.body.map((e: any) => e.comment), ['', 'Maker note QX-SUBMIT', 'Please add proof QX-RETURN', 'Added the proof QX-RESUBMIT', 'Looks complete QX-APPROVE']);
  assert.equal(trail.body[1].actor, 'maker (test)');
  assert.equal(JSON.stringify(trail.body).includes('DRAFT_SAVED') || JSON.stringify(trail.body).includes('DOCUMENT'), false, 'no operational events in the case trail');
  // Free text stays out of the hash-chained system log.
  assert.doesNotMatch(JSON.stringify(all(app.db, 'SELECT details FROM audit_events')), /QX-/);
  assert.throws(() => app.db.exec("UPDATE cdd_submissions SET comment = 'x'"), /immutable/);

  const pdf = await checker.client.get(`/firm/cdd/${id}/export.pdf`);
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  assert.equal(pdf.body.subarray(0, 5).toString(), '%PDF-');
  assert.ok(pdf.body.length > 1500);
  assert.match(pdf.headers.get('content-disposition') ?? '', /\d{2}1\d{4}-revision-2\.pdf/);
  const rev1 = await maker.client.get(`/firm/cdd/${id}/export.pdf?revisionId=${sub.body.revision.id}`);
  assert.match(rev1.headers.get('content-disposition') ?? '', /revision-1\.pdf/);
  assert.ok([403, 404].includes((await makerB.client.get(`/firm/cdd/${id}/export.pdf`)).status), 'other firm cannot export (its M01 was switched off in T16)');
  await both.client.post('/auth/switch-profile', { role: 'CDD_CHECKER' });
  assert.equal((await both.client.get(`/firm/cdd/${id}/export.pdf`)).status, 200, 'a reviewer in the same firm can');
  assert.equal(all(app.db, "SELECT 1 FROM audit_events WHERE action = 'CDD_EXPORTED_PDF' AND object_id = ?", id).length, 3);
});

test('T19 Restart and persistence: records and files survive an application restart', async () => {
  const dataDir = app.dataDir;
  await app.stop();
  app = await startApp(dataDir);
  const c = app.client();
  assert.equal((await c.login(checker.email, checker.password)).status, 200);
  const d = await c.get(`/firm/cdd/${cddId}`);
  assert.equal(d.body.customer.status, 'APPROVED');
  assert.equal(d.body.revision.answers.identity.full_name, 'Synthetic Person One');
  const content = await c.get(`/firm/cdd/${cddId}/documents/${docId}/content`);
  assert.ok(Buffer.compare(content.body, PDF) === 0);
  assert.equal(verifyAuditChain(app.db), null);
});

test('T20 Independent launch: everything above ran with only M01 enabled (the other modules exist but are switched off)', async () => {
  const c = app.client();
  await c.login(checker.email, checker.password);
  const mods = (await c.get('/modules')).body;
  assert.equal(mods.length, 12);
  assert.deepEqual(mods.filter((m: any) => m.status === 'IMPLEMENTED').map((m: any) => m.id), ['M01', 'M02', 'M03', 'M04', 'M06', 'M07', 'M09', 'M10', 'M11', 'M13', 'M15', 'M16']);
  assert.deepEqual(mods.filter((m: any) => m.enabled).map((m: any) => m.id), ['M01']);
});

test('Field options: past-only dates and money amounts are validated by the server', async () => {
  const { normalizeDefinition, validateAnswers } = await import('../src/modules/m01-cdd/template.ts');
  const { definition, errors } = normalizeDefinition({
    sections: [{ id: 's', title: 'S', repeatable: false, fields: [
      { id: 'born', label: 'Born', type: 'date', required: false, noFuture: true },
      { id: 'expiry', label: 'Expiry', type: 'date', required: false },
      { id: 'amount', label: 'Amount', type: 'number', required: false, format: 'amount' },
      { id: 'name', label: 'Name', type: 'text', required: false, noFuture: true, format: 'amount' },
    ] }],
    documentCategories: [],
  });
  assert.deepEqual(errors, []);
  assert.equal(definition.sections[0].fields[0].noFuture, true);
  assert.equal(definition.sections[0].fields[2].format, 'amount');
  assert.equal('noFuture' in definition.sections[0].fields[3] || 'format' in definition.sections[0].fields[3], false, 'options are dropped on other field types');
  assert.equal(normalizeDefinition({ sections: [{ id: 's', title: 'S', repeatable: false, fields: [{ id: 'n', label: 'N', type: 'number', required: false, format: 'pounds' }] }] }).errors.length, 1);

  const nextYear = `${new Date().getUTCFullYear() + 1}-01-01`;
  const today = new Date().toISOString().slice(0, 10);
  const errs = (a: any) => validateAnswers(definition, { s: a }, 'submit').errors.map((e) => e.path);
  assert.deepEqual(errs({ born: nextYear }), ['s.born']);
  assert.deepEqual(errs({ born: today, expiry: nextYear }), []);
  assert.deepEqual(errs({ born: '1975-06-30' }), []);
  assert.deepEqual(errs({ expiry: '2026-02-31' }), ['s.expiry'], 'impossible calendar dates are refused');
  assert.deepEqual(errs({ amount: 1234567.89 }), []);
  assert.deepEqual(errs({ amount: 0.1 + 0.2 }), [], 'floating-point noise on a two-decimal amount is tolerated');
  assert.deepEqual(errs({ amount: 12.345 }), ['s.amount'], 'more than two decimals refused');
  assert.deepEqual(errs({ amount: 1.005 }), ['s.amount']);
});
