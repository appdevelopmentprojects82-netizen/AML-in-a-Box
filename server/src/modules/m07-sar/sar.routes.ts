import { Router } from 'express';
import JSZip from 'jszip';
import { all, newId, now, one, run, tx } from '../../platform/db.ts';
import { audit } from '../../platform/audit.ts';
import { requireRole } from '../../platform/auth.ts';
import { bad, conflict, currentUser, notFound, str, tenantOf } from '../../platform/http.ts';
import type { Deps } from '../../platform/http.ts';
import { getCddIdentityV1, listCustomerDocumentsV1, visibleCddCustomersV1 } from '../m01-cdd/contracts.ts';
import { DOC_CATEGORIES } from '../m01-cdd/documents.ts';
import { searchCustomers } from '../m15-360/db360.routes.ts';
import { blankSar, buildSarDocx, firmNameOf, populateFromCustomer, sanitizeSar } from './sar.ts';
import type { SarData } from './sar.ts';

/** M07 goAML SAR / STR: a draft report the Compliance Officer fills in, exports to Word, and packages with the customer's documents. */
export function sarRoutes(deps: Deps): Router {
  const { db, store } = deps;
  const r = Router();
  const officer = requireRole('COMPLIANCE_OFFICER');
  r.use(requireRole('COMPLIANCE_OFFICER', 'READ_ONLY_AUDITOR'));
  const today = () => new Date().toISOString().slice(0, 10);
  const load = (orgId: string, id: string) => { const s = one(db, 'SELECT * FROM sar_reports WHERE id = ? AND org_id = ?', id, orgId); if (!s) throw notFound(); return s; };
  const dto = (s: any, full = false) => ({ id: s.id, reference: s.reference, type: s.report_type, status: s.status, customerId: s.customer_id, customerNumber: s.customer_number,
    subjectName: JSON.parse(s.data).subject?.name ?? '', createdAt: s.created_at, updatedAt: s.updated_at, exportedAt: s.exported_at, ...(full ? { data: JSON.parse(s.data) as SarData } : {}) });
  const canSee = (res: any, customerId: string | null) => { if (!customerId) return true; const v = visibleCddCustomersV1(db, tenantOf(res), currentUser(res)); return v === 'ALL' || v.has(customerId); };
  const withAttachments = (orgId: string, customerId: string | null, data: SarData): SarData => {
    if (!customerId) return { ...data, attachments: [] };
    const label = (id: string) => DOC_CATEGORIES.find((c) => c.id === id)?.label ?? id;
    return { ...data, attachments: listCustomerDocumentsV1(db, store, orgId, customerId).map((d) => ({ fileName: d.fileName, category: label(d.categoryId) })) };
  };

  r.get('/', (_req, res) => res.json(all(db, 'SELECT * FROM sar_reports WHERE org_id = ? ORDER BY updated_at DESC', tenantOf(res)).map((s) => dto(s))));
  r.get('/customers', (req, res) => {
    const q = str(req.query.q, 'q', { min: 2, max: 100 });
    res.json(searchCustomers(db, tenantOf(res), currentUser(res), q, 20));
  });

  r.post('/', officer, (req, res) => {
    const user = currentUser(res); const orgId = tenantOf(res);
    const type = req.body?.type === 'SAR' ? 'SAR' : 'STR';
    const customerId = typeof req.body?.customerId === 'string' && req.body.customerId ? req.body.customerId : null;
    if (customerId && (!canSee(res, customerId) || !getCddIdentityV1(db, orgId, customerId))) throw notFound();
    const year = new Date().getFullYear();
    const n = one(db, 'SELECT COUNT(*) AS n FROM sar_reports WHERE org_id = ? AND reference LIKE ?', orgId, `${type}-${year}-%`).n + 1;
    const reference = `${type}-${year}-${String(n).padStart(4, '0')}`;
    let data = blankSar(type, reference, firmNameOf(db, orgId), user.displayName, today());
    if (customerId) data = populateFromCustomer(db, orgId, customerId, data);
    data = withAttachments(orgId, customerId, data);
    const id = newId();
    const cust = customerId ? getCddIdentityV1(db, orgId, customerId) : null;
    tx(db, () => {
      run(db, `INSERT INTO sar_reports (id, org_id, reference, report_type, customer_id, customer_number, status, data, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'DRAFT', ?, ?, ?, ?)`,
        id, orgId, reference, type, customerId, cust?.customerNumber ?? null, JSON.stringify(data), user.id, now(), now());
      audit(db, { orgId, actor: user, category: 'CDD', action: 'SAR_CREATED', objectType: 'SAR', objectId: id, details: { type, customerId } });
    });
    res.status(201).json(dto(load(orgId, id), true));
  });

  r.get('/:id', (req, res) => { const s = load(tenantOf(res), String(req.params.id)); if (!canSee(res, s.customer_id)) throw notFound(); res.json(dto(s, true)); });

  r.put('/:id', officer, (req, res) => {
    const orgId = tenantOf(res); const s = load(orgId, String(req.params.id));
    const data = withAttachments(orgId, s.customer_id, sanitizeSar(req.body?.data, JSON.parse(s.data)));
    tx(db, () => {
      run(db, `UPDATE sar_reports SET data = ?, status = 'DRAFT', updated_at = ? WHERE id = ?`, JSON.stringify(data), now(), s.id);
      audit(db, { orgId, actor: currentUser(res), category: 'CDD', action: 'SAR_EDITED', objectType: 'SAR', objectId: s.id, details: {} });
    });
    res.json(dto(load(orgId, s.id), true));
  });

  // Choosing a client fills the subject, parties and payment details from the CDD record; what the officer typed in the narrative stays.
  r.post('/:id/customer', officer, (req, res) => {
    const orgId = tenantOf(res); const s = load(orgId, String(req.params.id));
    const customerId = str(req.body?.customerId, 'customerId', { max: 60 });
    if (!canSee(res, customerId) || !getCddIdentityV1(db, orgId, customerId)) throw notFound();
    const cur: SarData = JSON.parse(s.data);
    let data = populateFromCustomer(db, orgId, customerId, cur);
    data = { ...data, reason: cur.reason, indicators: cur.indicators, actionTaken: cur.actionTaken, transactions: cur.transactions.some((t) => t.date || t.amount || t.counterparty) ? cur.transactions : data.transactions };
    data = withAttachments(orgId, customerId, data);
    const cust = getCddIdentityV1(db, orgId, customerId)!;
    tx(db, () => {
      run(db, `UPDATE sar_reports SET customer_id = ?, customer_number = ?, data = ?, updated_at = ? WHERE id = ?`, customerId, cust.customerNumber, JSON.stringify(data), now(), s.id);
      audit(db, { orgId, actor: currentUser(res), category: 'CDD', action: 'SAR_CLIENT_LINKED', objectType: 'SAR', objectId: s.id, details: { customerId } });
    });
    res.json(dto(load(orgId, s.id), true));
  });

  const fileBase = (s: any, d: SarData) => `${s.reference}`.replace(/[^A-Za-z0-9_-]/g, '_');
  const folderName = (s: any, d: SarData) => `${s.customer_number ?? 'no-customer'} - ${d.subject.name || 'subject'}`.replace(/[\\/:*?"<>|]/g, '_').slice(0, 80);
  const markExported = (orgId: string, s: any, user: any, what: string) => tx(db, () => {
    run(db, `UPDATE sar_reports SET status = 'EXPORTED', exported_at = ? WHERE id = ?`, now(), s.id);
    audit(db, { orgId, actor: user, category: 'CDD', action: what, objectType: 'SAR', objectId: s.id, details: {} });
  });

  r.get('/:id/export.docx', async (req, res) => {
    const orgId = tenantOf(res); const s = load(orgId, String(req.params.id));
    if (!canSee(res, s.customer_id)) throw notFound();
    const data: SarData = JSON.parse(s.data);
    const buf = await buildSarDocx(data, firmNameOf(db, orgId));
    markExported(orgId, s, currentUser(res), 'SAR_EXPORTED_WORD');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    res.setHeader('Content-Disposition', `attachment; filename="${fileBase(s, data)}.docx"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.end(buf);
  });

  // A browser cannot create a folder on the user's disk, so the package is one ZIP that unpacks to a folder named after the customer:
  // the Word report plus every document held for that customer, sorted by category.
  r.get('/:id/package.zip', async (req, res) => {
    const orgId = tenantOf(res); const s = load(orgId, String(req.params.id));
    if (!canSee(res, s.customer_id)) throw notFound();
    const data: SarData = JSON.parse(s.data);
    const root = folderName(s, data);
    const zip = new JSZip();
    const folder = zip.folder(root)!;
    folder.file(`${fileBase(s, data)}.docx`, await buildSarDocx(data, firmNameOf(db, orgId)));
    const missing: string[] = [];
    if (s.customer_id) {
      const used = new Set<string>();
      for (const d of listCustomerDocumentsV1(db, store, orgId, s.customer_id)) {
        const bytes = d.read();
        const cat = (DOC_CATEGORIES.find((c) => c.id === d.categoryId)?.label ?? d.categoryId).replace(/[\\/:*?"<>|]/g, '_');
        let name = `${cat}/${d.fileName}`; let i = 2;
        while (used.has(name)) name = `${cat}/${i++}-${d.fileName}`;
        used.add(name);
        if (bytes) folder.file(`documents/${name}`, bytes); else missing.push(d.fileName);
      }
    }
    if (missing.length) folder.file('documents/NOT-AVAILABLE.txt', `These files could not be read from storage:\n${missing.join('\n')}\n`);
    const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    markExported(orgId, s, currentUser(res), 'SAR_PACKAGE_EXPORTED');
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${root}.zip"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.end(buf);
  });
  return r;
}
