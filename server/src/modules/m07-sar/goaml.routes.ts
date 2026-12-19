import { Router } from 'express';
import type { Response } from 'express';
import JSZip from 'jszip';
import { all, one } from '../../platform/db.ts';
import { requireRole } from '../../platform/auth.ts';
import { audit } from '../../platform/audit.ts';
import { bad, conflict, currentUser, notFound, str, tenantOf } from '../../platform/http.ts';
import type { Deps } from '../../platform/http.ts';
import { getCddIdentityV1, listCustomerDocumentsV1, visibleCddCustomersV1 } from '../m01-cdd/contracts.ts';
import { DOC_CATEGORIES } from '../m01-cdd/documents.ts';
import { searchCustomers } from '../m15-360/db360.routes.ts';
import { APPROVER_ROLES, FORMS, REPORT_CODES, REPORT_DESCRIPTIONS, STATUS_TEXT, canSeeReport, createGoamlReport, decideReport, deleteGoamlDraft, latestRevision, reportDto, reportQueue, saveReport, submitReport, validatePayload } from './goaml.ts';
import { renderDocx, renderPdf } from './goaml-export.ts';

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const TEMPLATES = new URL('./forms/', import.meta.url);

/** M07 GoAML Reporting API. Server-side checks on every call; exports only for approved reports. */
export function goamlRoutes(deps: Deps): Router {
  const { db, store } = deps;
  const r = Router();
  r.use(requireRole('CDD_MAKER', 'CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER', 'READ_ONLY_AUDITOR'));
  const maker = requireRole('CDD_MAKER');
  const load = (res: Response, id: string) => {
    const rep = one(db, 'SELECT * FROM m07_reports WHERE id = ? AND org_id = ?', id, tenantOf(res));
    if (!rep || !canSeeReport(currentUser(res), rep)) throw notFound();
    return rep;
  };
  const view = (res: Response, rep: any, revisionNo?: number) => {
    const rev = latestRevision(db, rep.id, revisionNo);
    if (!rev) throw notFound();
    const payload = JSON.parse(rev.payload);
    const user = currentUser(res);
    return {
      ...reportDto(db, rep), revisionNo: rev.revision_no, savedAt: rev.saved_at, payload, validation: validatePayload(rep.report_code, payload),
      revisions: all(db, 'SELECT revision_no, saved_at, saved_by FROM m07_report_revisions WHERE report_id = ? ORDER BY revision_no DESC', rep.id)
        .map((x) => ({ no: x.revision_no, savedAt: x.saved_at })),
      permissions: {
        canEdit: user.roles.includes('CDD_MAKER') && rep.created_by === user.id && ['DRAFT', 'RETURNED'].includes(rep.status),
        canSubmit: user.roles.includes('CDD_MAKER') && rep.created_by === user.id && ['DRAFT', 'RETURNED'].includes(rep.status),
        canDecide: user.roles.some((x) => APPROVER_ROLES.includes(x)) && rep.status === 'PENDING_APPROVAL' && rep.created_by !== user.id,
        selfApprovalBlocked: user.roles.some((x) => APPROVER_ROLES.includes(x)) && rep.status === 'PENDING_APPROVAL' && rep.created_by === user.id,
        canExport: rep.status === 'APPROVED',
        canDelete: user.roles.includes('CDD_MAKER') && rep.created_by === user.id && rep.status === 'DRAFT' && !rep.submitted_at,
      },
    };
  };

  r.get('/forms', (_req, res) => res.json({ templateVersion: '1.0', forms: Object.fromEntries(Object.entries(FORMS).map(([k, f]) => [k, { ...f, description: REPORT_DESCRIPTIONS[k] ?? '' }])) }));
  r.get('/customers', (req, res) => res.json(searchCustomers(db, tenantOf(res), currentUser(res), str(req.query.q, 'q', { min: 2, max: 100 }), 20)));
  r.get('/queue', (_req, res) => res.json(reportQueue(db, tenantOf(res), currentUser(res))));

  r.get('/', (req, res) => {
    const user = currentUser(res);
    const where = ['org_id = ?']; const params: string[] = [tenantOf(res)];
    if (typeof req.query.status === 'string' && STATUS_TEXT[req.query.status]) { where.push('status = ?'); params.push(req.query.status); }
    if (typeof req.query.code === 'string' && REPORT_CODES.includes(req.query.code)) { where.push('report_code = ?'); params.push(req.query.code); }
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const items = all(db, `SELECT * FROM m07_reports WHERE ${where.join(' AND ')} ORDER BY updated_at DESC LIMIT 500`, ...params).filter((x) => canSeeReport(user, x)).map((x) => reportDto(db, x))
      .filter((x) => !q || x.reference.toLowerCase().includes(q) || (x.customerNumber ?? '').toLowerCase().includes(q));
    res.json({ items });
  });

  r.post('/', maker, (req, res) => {
    const user = currentUser(res);
    const code = typeof req.body?.code === 'string' ? req.body.code : '';
    if (!REPORT_CODES.includes(code)) throw bad('Choose a report type');
    const customerId = typeof req.body?.customerId === 'string' && req.body.customerId ? req.body.customerId : null;
    if (customerId) { const v = visibleCddCustomersV1(db, tenantOf(res), user); if ((v !== 'ALL' && !v.has(customerId)) || !getCddIdentityV1(db, tenantOf(res), customerId)) throw notFound(); }
    const id = createGoamlReport(db, user, { code, customerId });
    res.status(201).json(view(res, load(res, id)));
  });

  r.get('/:id', (req, res) => {
    const rep = load(res, String(req.params.id));
    const no = req.query.revision ? Number(req.query.revision) : undefined;
    res.json(view(res, rep, no && Number.isInteger(no) ? no : undefined));
  });

  r.put('/:id', maker, (req, res) => {
    const rep = load(res, String(req.params.id));
    saveReport(db, currentUser(res), rep.id, req.body?.payload);
    res.json(view(res, load(res, rep.id)));
  });

  r.delete('/:id', maker, (req, res) => {
    if (!deleteGoamlDraft(db, currentUser(res), String(req.params.id))) throw notFound();
    res.status(204).end();
  });

  r.post('/:id/submit', maker, (req, res) => {
    const rep = load(res, String(req.params.id));
    // Unsaved edits are saved first so the checker sees exactly what the maker sees.
    if (req.body?.payload) saveReport(db, currentUser(res), rep.id, req.body.payload);
    submitReport(db, currentUser(res), rep.id);
    res.json(view(res, load(res, rep.id)));
  });

  r.post('/:id/decide', requireRole(...APPROVER_ROLES), (req, res) => {
    const rep = load(res, String(req.params.id));
    const decision = req.body?.decision === 'APPROVE' ? 'APPROVE' : req.body?.decision === 'RETURN' ? 'RETURN' : null;
    if (!decision) throw bad('Choose approve or return');
    decideReport(db, currentUser(res), rep.id, decision, typeof req.body?.note === 'string' ? req.body.note.slice(0, 2000) : '');
    res.json(view(res, load(res, rep.id)));
  });

  // The documents held for the report's customer, newest first inside each category, so the maker can tick the ones to include in the download.
  r.get('/:id/documents', (req, res) => {
    const rep = load(res, String(req.params.id));
    if (!rep.customer_id) return res.json({ customerNumber: null, documents: [] });
    const vis = visibleCddCustomersV1(db, tenantOf(res), currentUser(res));
    if (vis !== 'ALL' && !vis.has(rep.customer_id)) throw notFound();
    const order = DOC_CATEGORIES.map((c) => c.id);
    const documents = listCustomerDocumentsV1(db, store, tenantOf(res), rep.customer_id)
      .map((d) => ({ id: d.id, categoryId: d.categoryId, category: DOC_CATEGORIES.find((c) => c.id === d.categoryId)?.label ?? d.categoryId, docType: d.docType, fileName: d.fileName, sizeBytes: d.sizeBytes, uploadedAt: d.uploadedAt, available: d.available }))
      .sort((a, b) => (order.indexOf(a.categoryId) < 0 ? 99 : order.indexOf(a.categoryId)) - (order.indexOf(b.categoryId) < 0 ? 99 : order.indexOf(b.categoryId)) || b.uploadedAt.localeCompare(a.uploadedAt));
    res.json({ customerNumber: rep.customer_number, documents });
  });

  // ---- exports: approved reports only; access is re-checked here, the selected saved version is used --------------------------
  const exportable = (res: Response, id: string, revisionNo?: number) => {
    const rep = load(res, id);
    if (rep.status !== 'APPROVED') throw conflict('NOT_APPROVED', 'A report can be downloaded after a checker has approved it');
    const rev = latestRevision(db, rep.id, revisionNo);
    if (!rev) throw notFound();
    const payload = JSON.parse(rev.payload);
    const dto = reportDto(db, rep);
    const workflow = `${STATUS_TEXT[rep.status]}${payload.workflow ? ` - ${payload.workflow}` : ''}`;
    const base = `${rep.report_code}-${rep.id.slice(0, 8)}-v${rev.revision_no}`;
    return { rep, rev, payload, dto, workflow, base };
  };
  const send = (res: Response, mime: string, name: string, buf: Buffer) => {
    res.setHeader('Content-Type', mime);
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.end(buf);
  };
  const revNo = (req: any) => (req.query.revision ? Number(req.query.revision) : undefined);
  const firm = (res: Response) => one(db, 'SELECT name FROM organizations WHERE id = ?', tenantOf(res)).name as string;

  r.get('/:id/export.docx', async (req, res) => {
    const x = exportable(res, String(req.params.id), revNo(req));
    const buf = await renderDocx(TEMPLATES, x.rep.report_code, x.payload, x.workflow);
    audit(db, { orgId: tenantOf(res), actor: currentUser(res), category: 'CDD', action: 'GOAML_EXPORTED_WORD', objectType: 'GOAML', objectId: x.rep.id, details: { version: x.rev.revision_no } });
    send(res, DOCX_MIME, `${x.base}.docx`, buf);
  });

  r.get('/:id/export.pdf', async (req, res) => {
    const x = exportable(res, String(req.params.id), revNo(req));
    const buf = await renderPdf(x.rep.report_code, x.payload, { reference: x.rep.reference, status: x.rep.status, version: x.rev.revision_no, firmName: firm(res), generatedBy: currentUser(res).displayName, approvedBy: x.dto.reviewer, approvedAt: x.rep.decided_at });
    audit(db, { orgId: tenantOf(res), actor: currentUser(res), category: 'CDD', action: 'GOAML_EXPORTED_PDF', objectType: 'GOAML', objectId: x.rep.id, details: { version: x.rev.revision_no } });
    send(res, 'application/pdf', `${x.base}.pdf`, buf);
  });

  // One ZIP that unpacks to a folder for the customer: the Word and PDF reports and every document held for the customer, by category.
  r.get('/:id/package.zip', async (req, res) => {
    const orgId = tenantOf(res);
    const x = exportable(res, String(req.params.id), revNo(req));
    const root = `${x.rep.customer_number ?? 'no-customer'} - ${x.rep.reference}`.replace(/[\\/:*?"<>|]/g, '_').slice(0, 80);
    const zip = new JSZip(); const folder = zip.folder(root)!;
    folder.file(`${x.base}.docx`, await renderDocx(TEMPLATES, x.rep.report_code, x.payload, x.workflow));
    folder.file(`${x.base}.pdf`, await renderPdf(x.rep.report_code, x.payload, { reference: x.rep.reference, status: x.rep.status, version: x.rev.revision_no, firmName: firm(res), generatedBy: currentUser(res).displayName, approvedBy: x.dto.reviewer, approvedAt: x.rep.decided_at }));
    const missing: string[] = [];
    if (x.rep.customer_id) {
      const used = new Set<string>();
      // `docs` is the comma-separated list of document ids the maker ticked; an empty value means none, and leaving it out means every document.
      const picked = typeof req.query.docs === 'string' ? new Set(req.query.docs.split(',').map((v) => v.trim()).filter(Boolean)) : null;
      for (const d of listCustomerDocumentsV1(db, store, orgId, x.rep.customer_id)) {
        if (picked && !picked.has(d.id)) continue;
        const bytes = d.read();
        const cat = (DOC_CATEGORIES.find((c) => c.id === d.categoryId)?.label ?? d.categoryId).replace(/[\\/:*?"<>|]/g, '_');
        let name = `${cat}/${d.fileName}`; let i = 2;
        while (used.has(name)) name = `${cat}/${i++}-${d.fileName}`;
        used.add(name);
        if (bytes) folder.file(`documents/${name}`, bytes); else missing.push(d.fileName);
      }
    }
    if (missing.length) folder.file('documents/NOT-AVAILABLE.txt', `These files could not be read from storage:\n${missing.join('\n')}\n`);
    audit(db, { orgId, actor: currentUser(res), category: 'CDD', action: 'GOAML_PACKAGE_EXPORTED', objectType: 'GOAML', objectId: x.rep.id, details: { version: x.rev.revision_no, documents: typeof req.query.docs === 'string' ? req.query.docs.split(',').filter(Boolean).length : 'all' } });
    send(res, 'application/zip', `${root}.zip`, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  });

  return r;
}
