import { Router } from 'express';
import type { Response } from 'express';
import { one, now } from '../../platform/db.ts';
import { audit } from '../../platform/audit.ts';
import { requireRole } from '../../platform/auth.ts';
import { currentUser, notFound, str, tenantOf } from '../../platform/http.ts';
import type { Deps } from '../../platform/http.ts';
import { isEntitled } from '../../platform/modules.ts';
import { getCddCaseDetailV1, visibleCddCustomersV1 } from '../m01-cdd/contracts.ts';
import { archivedItemsForCustomerV1 } from '../m10-archive/archive.ts';
import { customerHistory } from '../m15-360/history.ts';
import { RISK, SCREENING, customerReport, filterOptions, parseFilter, riskTexts, screeningTexts, searchCustomers } from './report-data.ts';
import { customerDetailPdf, customerDetailXlsx, customerListPdf, customerListXlsx } from './report-files.ts';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/**
 * Firm-side M13 reports. Everything is built from M01's contracts, limited to the cases the caller may see in CDD
 * (a maker: own cases; checker, compliance officer, auditor: the whole firm). Tenant always comes from the session.
 */
export function reportRoutes(deps: Deps): Router {
  const { db } = deps;
  const r = Router();
  r.use(requireRole('CDD_MAKER', 'CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER', 'READ_ONLY_AUDITOR'));

  const meta = (res: Response) => {
    const u = currentUser(res);
    return { firmName: one(db, 'SELECT name FROM organizations WHERE id = ?', tenantOf(res)).name as string, generatedBy: u.displayName, generatedAt: now() };
  };
  const sendFile = (res: Response, type: string, name: string, body: Buffer) => {
    res.setHeader('Content-Type', type);
    res.setHeader('Content-Length', String(body.length));
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.end(body);
  };
  const logExport = (res: Response, report: string, format: string, details: Record<string, unknown>) =>
    audit(db, { orgId: tenantOf(res), actor: currentUser(res), category: 'CDD', action: 'REPORT_EXPORTED', objectType: 'REPORT', objectId: null, details: { report, format, ...details } });
  const stamp = () => new Date().toISOString().slice(0, 10);

  // ---- customer report for a date range --------------------------------------------------------

  r.get('/filter-options', (_req, res) => res.json(filterOptions(db, tenantOf(res), currentUser(res))));

  r.get('/customers', (req, res) => {
    const f = parseFilter(req.query);
    const rows = customerReport(db, tenantOf(res), currentUser(res), f);
    res.json({ filter: f, total: rows.length, rows, screening: { enabled: screeningTexts(db, tenantOf(res)).enabled, note: SCREENING.note }, risk: { enabled: riskTexts(db, tenantOf(res)).enabled, note: RISK.note }, generatedAt: now() });
  });

  r.get('/customers.xlsx', async (req, res) => {
    const f = parseFilter(req.query);
    const rows = customerReport(db, tenantOf(res), currentUser(res), f);
    const body = await customerListXlsx(rows, f, meta(res));
    logExport(res, 'CUSTOMER_LIST', 'xlsx', { from: f.from, to: f.to, basis: f.basis, customers: rows.length });
    sendFile(res, XLSX, `cdd-customer-report-${stamp()}.xlsx`, body);
  });

  r.get('/customers.pdf', async (req, res) => {
    const f = parseFilter(req.query);
    const rows = customerReport(db, tenantOf(res), currentUser(res), f);
    const body = await customerListPdf(rows, f, meta(res));
    logExport(res, 'CUSTOMER_LIST', 'pdf', { from: f.from, to: f.to, basis: f.basis, customers: rows.length });
    sendFile(res, 'application/pdf', `cdd-customer-report-${stamp()}.pdf`, body);
  });

  // ---- search and per-customer detail report ---------------------------------------------------

  r.get('/search', (req, res) => {
    const q = str(req.query.q ?? '', 'q', { min: 0, max: 100 });
    res.json({ rows: searchCustomers(db, tenantOf(res), currentUser(res), q) });
  });

  /** Detail for one customer, or 404 when it does not exist or the caller may not see it. */
  const loadDetail = (req: { params: Record<string, string> }, res: Response) => {
    const orgId = tenantOf(res);
    const id = String(req.params.id);
    const vis = visibleCddCustomersV1(db, orgId, currentUser(res));
    if (vis !== 'ALL' && !vis.has(id)) throw notFound();
    const d = getCddCaseDetailV1(db, orgId, id);
    if (!d) throw notFound();
    const archive = isEntitled(db, orgId, 'M10') ? archivedItemsForCustomerV1(db, orgId, id) : null;
    return { d, archive, history: customerHistory(db, orgId, id) };
  };

  r.get('/customers/:id', (req, res) => {
    const { d, archive, history } = loadDetail(req, res);
    const scr = screeningTexts(db, tenantOf(res));
    const rsk = riskTexts(db, tenantOf(res));
    res.json({ ...d, archive, history, screening: { enabled: scr.enabled, text: scr.textFor(d.row.customerId), note: SCREENING.note }, risk: { enabled: rsk.enabled, text: rsk.longFor(d.row.customerId), note: RISK.note } });
  });

  r.get('/customers/:id/detail.xlsx', async (req, res) => {
    const { d, archive, history } = loadDetail(req, res);
    const body = await customerDetailXlsx(d, archive, meta(res), screeningTexts(db, tenantOf(res)).textFor(d.row.customerId), riskTexts(db, tenantOf(res)).longFor(d.row.customerId), history);
    logExport(res, 'CUSTOMER_DETAIL', 'xlsx', { customerId: d.row.customerId });
    sendFile(res, XLSX, `${d.row.customerNumber}-detail-report.xlsx`, body);
  });

  r.get('/customers/:id/detail.pdf', async (req, res) => {
    const { d, archive, history } = loadDetail(req, res);
    const body = await customerDetailPdf(d, archive, meta(res), screeningTexts(db, tenantOf(res)).textFor(d.row.customerId), riskTexts(db, tenantOf(res)).longFor(d.row.customerId), history);
    logExport(res, 'CUSTOMER_DETAIL', 'pdf', { customerId: d.row.customerId });
    sendFile(res, 'application/pdf', `${d.row.customerNumber}-detail-report.pdf`, body);
  });

  return r;
}
