import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { openDb } from './platform/db.ts';
import { MASTER_ROLE, FIRM_ROLES, authenticate, publicAuthRoutes, requireRole, sessionAuthRoutes } from './platform/auth.ts';
import { HttpError, currentUser, forbidden } from './platform/http.ts';
import type { Deps } from './platform/http.ts';
import { APPROVER_ROLES, JURISDICTIONS, SECTORS, masterRoutes } from './platform/master.routes.ts';
import { firmPlatformRoutes } from './platform/firm.routes.ts';
import { modulesForOrg, requireModule, syncModuleRegistry } from './platform/modules.ts';
import { cddRoutes } from './modules/m01-cdd/cdd.routes.ts';
import { ALLOWED_EXTENSIONS, LocalFolderStore, MAX_UPLOAD_BYTES } from './modules/m01-cdd/documents.ts';
import { COUNTRY_CODES, FIELD_TYPES } from './modules/m01-cdd/template.ts';
import { masterTemplateRoutes } from './modules/m01-cdd/template.routes.ts';
import { EventBus } from './platform/events.ts';
import { ApprovalRouting } from './platform/routing.ts';
import { reportRoutes } from './modules/m13-reports/reports.routes.ts';
import { watchlistRoutes } from './modules/m04-watchlist/watchlist.routes.ts';
import { policyRoutes } from './modules/m09-policies/policies.routes.ts';
import { db360Routes } from './modules/m15-360/db360.routes.ts';
import { sarRoutes } from './modules/m07-sar/sar.routes.ts';
import { goamlRoutes } from './modules/m07-sar/goaml.routes.ts';
import { alertRoutes } from './modules/m06-alerts/alerts.routes.ts';
import { trainingRoutes } from './modules/m11-training/training.routes.ts';
import { docReaderRoutes } from './modules/m16-docreader/docreader.routes.ts';
import { DOC_CATEGORIES } from './modules/m01-cdd/documents.ts';
import { masterCountryRiskRoutes, masterRiskRouteRoutes, masterRiskRoutes, registerRiskSubscriptions, riskRoutes } from './modules/m03-risk/risk.routes.ts';
import { masterSanctionsRoutes, masterScreeningSettingsRoutes, sanctionsRoutes } from './modules/m02-sanctions/sanctions.routes.ts';
import { LocalEncryptedArchiveStore } from './modules/m10-archive/archive-store.ts';
import { archiveRoutes, masterRetentionRoutes, registerArchiveSubscriptions } from './modules/m10-archive/archive.routes.ts';
import type { ArchiveDeps } from './modules/m10-archive/archive.routes.ts';

export interface AppOptions {
  dataDir: string;
  webDist?: string;
  cookieSecure?: boolean;
  archiveKeyFile?: string;
}

export function createApp(opts: AppOptions) {
  const db = openDb(opts.dataDir);
  syncModuleRegistry(db);
  const store = new LocalFolderStore(path.join(opts.dataDir, 'documents'));
  const events = new EventBus();
  const routing = new ApprovalRouting();
  const deps: Deps = { db, store, events, routing, cookieSecure: !!opts.cookieSecure };
  // M10: a local, encrypted TEST archive. The key lives outside the archive folder (ARCHIVE_KEY_FILE can move it to another disk).
  const archive = new LocalEncryptedArchiveStore(path.join(opts.dataDir, 'archive'), opts.archiveKeyFile ?? path.join(opts.dataDir, 'archive-key.bin'));
  const archiveDeps: ArchiveDeps = { ...deps, archive };
  registerArchiveSubscriptions(archiveDeps);
  registerRiskSubscriptions(deps);

  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'");
    next();
  });
  app.use('/api', (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  app.use(express.json({ limit: '1mb' }));

  const api = express.Router();
  api.use(publicAuthRoutes(deps));
  api.use(authenticate(deps));
  api.use(sessionAuthRoutes(deps));

  api.get('/meta', (_req, res) => {
    res.json({
      countries: COUNTRY_CODES, fieldTypes: FIELD_TYPES, sectors: SECTORS, jurisdictions: JURISDICTIONS,
      firmRoles: FIRM_ROLES, approverRoles: APPROVER_ROLES,
      docCategories: DOC_CATEGORIES, upload: { maxBytes: MAX_UPLOAD_BYTES, extensions: ALLOWED_EXTENSIONS },
    });
  });
  api.get('/modules', (_req, res) => res.json(modulesForOrg(db, currentUser(res).orgId)));

  // Vendor side. The Master Configurer has no route that returns CDD records or documents.
  const master = requireRole(MASTER_ROLE);
  api.use('/master/organizations/:orgId/cdd-templates', master, masterTemplateRoutes(deps));
  api.use('/master/organizations/:orgId/risk-routes', master, masterRiskRouteRoutes(deps));
  api.use('/master/organizations/:orgId/risk-rules', master, masterRiskRoutes(deps));
  api.use('/master/organizations/:orgId/screening-settings', master, masterScreeningSettingsRoutes(deps));
  api.use('/master/country-risk', master, masterCountryRiskRoutes(deps));
  api.use('/master/screening', master, masterSanctionsRoutes(deps));
  api.use('/master/organizations/:orgId/retention', master, masterRetentionRoutes(archiveDeps));
  api.use('/master', master, masterRoutes(deps));

  // Firm side. Vendor users (no organization) are refused before any firm handler runs.
  const firmOnly = (_req: Request, res: Response, next: NextFunction) => {
    if (!currentUser(res).orgId) throw forbidden('Firm users only');
    next();
  };
  api.use('/firm/cdd', firmOnly, requireModule(db, 'M01'), cddRoutes(deps));
  api.use('/firm/risk', firmOnly, requireModule(db, 'M03'), riskRoutes(deps));
  api.use('/firm/sanctions', firmOnly, requireModule(db, 'M02'), sanctionsRoutes(deps));
  api.use('/firm/watchlist', firmOnly, requireModule(db, 'M04'), watchlistRoutes(deps));
  api.use('/firm/policies', firmOnly, requireModule(db, 'M09'), policyRoutes(deps));
  api.use('/firm/db360', firmOnly, requireModule(db, 'M15'), db360Routes(deps));
  api.use('/firm/sar', firmOnly, requireModule(db, 'M07'), sarRoutes(deps));
  api.use('/firm/goaml', firmOnly, requireModule(db, 'M07'), goamlRoutes(deps));
  api.use('/firm/alerts', firmOnly, requireModule(db, 'M06'), alertRoutes(deps));
  api.use('/firm/training', firmOnly, requireModule(db, 'M11'), trainingRoutes(deps));
  api.use('/firm/doc-reader', firmOnly, requireModule(db, 'M16'), docReaderRoutes(deps));
  api.use('/firm/reports', firmOnly, requireModule(db, 'M13'), reportRoutes(deps));
  api.use('/firm/archive', firmOnly, requireModule(db, 'M10'), archiveRoutes(archiveDeps));
  api.use('/firm', firmOnly, firmPlatformRoutes(deps));

  app.use('/api/v1', api);
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'NOT_FOUND', 'Not found')));

  const webDist = opts.webDist;
  if (webDist && fs.existsSync(path.join(webDist, 'index.html'))) {
    app.use(express.static(webDist, { index: false }));
    app.use((req, res, next) => {
      if (req.method !== 'GET') return next();
      res.setHeader('Cache-Control', 'no-store');
      res.sendFile(path.join(webDist, 'index.html'));
    });
  }

  // Errors: structured JSON, no stack traces to the client, and no request bodies in the server log.
  app.use((err: any, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
      return;
    }
    if (err?.type === 'entity.parse.failed' || err?.type === 'entity.too.large') {
      res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'Request body could not be read' } });
      return;
    }
    console.error(`[error] ${req.method} ${req.baseUrl}${req.route?.path ?? ''}: ${err?.message ?? err}`);
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Unexpected server error' } });
  });

  return { app, db, store, archive, close: () => db.close() };
}
