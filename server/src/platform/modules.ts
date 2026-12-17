import type { NextFunction, Request, Response } from 'express';
import { all, now, one, run } from './db.ts';
import type { Db } from './db.ts';
import { HttpError, tenantOf } from './http.ts';

/** Stable module identifiers. M01 and M10 are implemented; everything else is a labelled placeholder. */
export const MODULE_CATALOG: { id: string; name: string; description: string; status: 'IMPLEMENTED' | 'NOT_IMPLEMENTED'; version: string | null }[] = [
  { id: 'M01', name: 'Onboarding', description: 'Customer onboarding: CDD forms, document upload with reading, screening and risk assessment buttons, and maker-checker approval.', status: 'IMPLEMENTED', version: '0.1.0' },
  { id: 'M02', name: 'Screening', description: 'Name screening against the UN, UAE, OFAC, EU and UK lists (refreshed hourly) plus public-domain adverse media, with reviewer decisions, PDF reports and daily re-screening.', status: 'IMPLEMENTED', version: '0.1.0' },
    { id: 'M03', name: 'Customer Risk Assessment', description: 'Rule-based customer risk rating from approved CDD answers, country lists and sanctions-screening results, with the reasons for every rating.', status: 'IMPLEMENTED', version: '0.1.0' },
  { id: 'M04', name: 'Internal Watchlist', description: 'The firm\'s own list of restricted and prohibited names, with the reason; every screening also searches it.', status: 'IMPLEMENTED', version: '0.1.0' },
  { id: 'M05', name: 'Periodic Review & Monitoring', description: 'Review dates, overdue records and re-assessments.', status: 'NOT_IMPLEMENTED', version: null },
  { id: 'M06', name: 'Alerts & Investigations', description: 'Case creation, triage, escalation and resolution.', status: 'NOT_IMPLEMENTED', version: null },
  { id: 'M07', name: 'goAML SAR / STR', description: 'Fillable SAR / STR in the goAML layout, filled from the customer record, exported to Word with a customer folder of documents.', status: 'IMPLEMENTED', version: '0.1.0' },
  { id: 'M08', name: 'Regulatory Reporting', description: 'Sector-specific regulatory report preparation.', status: 'NOT_IMPLEMENTED', version: null },
  { id: 'M09', name: 'Policies & Procedures', description: 'Central library of policies and procedures by category, newest first.', status: 'IMPLEMENTED', version: '0.1.0' },
  { id: 'M10', name: 'Document Retention / Cloud Archive', description: 'Encrypted archive of approved CDD evidence, retention rules and legal holds. Cloud storage: NOT IMPLEMENTED.', status: 'IMPLEMENTED', version: '0.1.0' },
  { id: 'M11', name: 'AML Training Register', description: 'Training records, certificates and reminders.', status: 'NOT_IMPLEMENTED', version: null },
  { id: 'M12', name: 'Enterprise-Wide Risk Assessment', description: 'Organization-level ML/TF/PF risk assessment.', status: 'NOT_IMPLEMENTED', version: null },
  { id: 'M13', name: 'Compliance Dashboard / Reports', description: 'Date-range customer reports and per-customer detail reports with Excel and PDF export. Dashboard KPIs and screening results: NOT IMPLEMENTED.', status: 'IMPLEMENTED', version: '0.1.0' },
  { id: 'M15', name: '360 Database', description: 'Search a customer by name, passport, national ID, phone or e-mail and see everything held about them.', status: 'IMPLEMENTED', version: '0.1.0' },
  { id: 'M16', name: 'Document Reader', description: 'Upload several documents, read the details with AI into editable fields, and produce a PDF.', status: 'IMPLEMENTED', version: '0.1.0' },
  { id: 'M14', name: 'Compliance Governance', description: 'Appointments, approvals and governance evidence.', status: 'NOT_IMPLEMENTED', version: null },
];

export function syncModuleRegistry(db: Db): void {
  for (const m of MODULE_CATALOG) {
    run(
      db,
      `INSERT INTO modules (id, name, description, status, version) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, description = excluded.description, status = excluded.status, version = excluded.version`,
      m.id, m.name, m.description, m.status, m.version,
    );
  }
}

export function isEntitled(db: Db, orgId: string, moduleId: string): boolean {
  const mod = one(db, 'SELECT status FROM modules WHERE id = ?', moduleId);
  if (!mod || mod.status !== 'IMPLEMENTED') return false;
  const e = one(db, 'SELECT * FROM entitlements WHERE org_id = ? AND module_id = ?', orgId, moduleId);
  if (!e || !e.enabled) return false;
  const t = now();
  return e.effective_from <= t && (!e.expires_at || e.expires_at > t);
}

/** API-level entitlement gate: a module that is not enabled for the caller's firm cannot be called at all. */
export function requireModule(db: Db, moduleId: string) {
  return (_req: Request, res: Response, next: NextFunction) => {
    if (!isEntitled(db, tenantOf(res), moduleId)) {
      throw new HttpError(403, 'MODULE_NOT_ENABLED', `Module ${moduleId} is not enabled for this organization`);
    }
    next();
  };
}

export function modulesForOrg(db: Db, orgId: string | null) {
  return all(db, 'SELECT * FROM modules ORDER BY id').map((m) => ({
    id: m.id, name: m.name, description: m.description, status: m.status, version: m.version,
    enabled: orgId ? isEntitled(db, orgId, m.id) : false,
  }));
}
