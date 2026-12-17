import { Router } from 'express';
import { all, newId, now, one, run, tx } from './db.ts';
import type { Db } from './db.ts';
import { audit, auditDto } from './audit.ts';
import { HttpError, bad, currentUser, int, notFound, oneOf, str } from './http.ts';
import type { AuthUser, Deps } from './http.ts';
import { modulesForOrg } from './modules.ts';
import { createOrgUser, listOrgUsers, resetOrgUserPassword, updateOrgUser, userAllowance } from './users.routes.ts';

// Recorded labels only. No sector- or jurisdiction-specific rule is attached to any of them (NOT VERIFIED legal content).
export const SECTORS = ['REAL_ESTATE', 'PRECIOUS_METALS_STONES', 'CORPORATE_SERVICE_PROVIDER', 'LEGAL', 'ACCOUNTING_AUDIT', 'OTHER'] as const;
export const JURISDICTIONS = ['UAE_MAINLAND', 'DIFC', 'ADGM', 'UAE_OTHER_FREE_ZONE'] as const;
export const APPROVER_ROLES = ['CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER'] as const;

export function activeRoute(db: Db, orgId: string) {
  const r = one(db, "SELECT * FROM approval_routes WHERE org_id = ? AND purpose = 'DEFAULT' ORDER BY version DESC LIMIT 1", orgId);
  return r ? { id: r.id as string, version: r.version as number, steps: JSON.parse(r.steps) as { roles: string[] }[], createdAt: r.created_at } : null;
}

export function saveRoute(db: Db, actor: AuthUser, orgId: string, stepsInput: unknown) {
  if (!Array.isArray(stepsInput) || stepsInput.length < 1 || stepsInput.length > 5) throw bad('A route needs 1-5 approval levels');
  const steps = stepsInput.map((s, i) => {
    if (!Array.isArray(s?.roles) || s.roles.length === 0) throw bad(`Level ${i + 1} needs at least one approver role`);
    return { roles: [...new Set(s.roles.map((x: unknown) => oneOf(x, APPROVER_ROLES, 'role')))] as string[] };
  });
  const prev = activeRoute(db, orgId);
  const id = newId();
  const version = (one(db, 'SELECT MAX(version) AS v FROM approval_routes WHERE org_id = ?', orgId).v ?? 0) + 1;
  run(db, 'INSERT INTO approval_routes (id, org_id, version, steps, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    id, orgId, version, JSON.stringify(steps), actor.id, now());
  audit(db, { orgId, actor, category: 'CONFIG', action: 'APPROVAL_ROUTE_CHANGED', objectType: 'APPROVAL_ROUTE', objectId: id,
    details: { version, previous: prev?.steps ?? null, steps } });
  return id;
}

export function setEntitlement(db: Db, actor: AuthUser, orgId: string, moduleId: string, enabled: boolean, expiresAt: string | null) {
  const mod = one(db, 'SELECT * FROM modules WHERE id = ?', moduleId);
  if (!mod) throw notFound();
  if (enabled && mod.status !== 'IMPLEMENTED') {
    throw new HttpError(409, 'MODULE_NOT_IMPLEMENTED', `${moduleId} is NOT_IMPLEMENTED and cannot be enabled`);
  }
  const prev = one(db, 'SELECT enabled, expires_at FROM entitlements WHERE org_id = ? AND module_id = ?', orgId, moduleId);
  const t = now();
  run(db,
    `INSERT INTO entitlements (org_id, module_id, enabled, effective_from, expires_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(org_id, module_id) DO UPDATE SET enabled = excluded.enabled, expires_at = excluded.expires_at, updated_at = excluded.updated_at`,
    orgId, moduleId, enabled ? 1 : 0, t, expiresAt, t);
  audit(db, { orgId, actor, category: 'CONFIG', action: 'ENTITLEMENT_CHANGED', objectType: 'MODULE', objectId: moduleId,
    details: { previousEnabled: prev ? !!prev.enabled : null, enabled, expiresAt } });
}

export function createOrganization(db: Db, actor: AuthUser, body: any): string {
  const name = str(body?.name, 'name', { max: 150 });
  const sector = oneOf(body?.sector, SECTORS, 'sector');
  const jurisdiction = oneOf(body?.jurisdiction, JURISDICTIONS, 'jurisdiction');
  const id = newId();
  const t = now();
  const maxUsers = parseMaxUsers(body?.maxUsers);
  run(db, 'INSERT INTO organizations (id, name, sector, jurisdiction, created_at, updated_at, max_users) VALUES (?, ?, ?, ?, ?, ?, ?)',
    id, name, sector, jurisdiction, t, t, maxUsers);
  audit(db, { orgId: id, actor, category: 'CONFIG', action: 'ORGANIZATION_CREATED', objectType: 'ORGANIZATION', objectId: id,
    details: { name, sector, jurisdiction, maxUsers } });
  return id;
}

/** The number of users a firm's admin may create. Empty or null = no limit. */
export function parseMaxUsers(v: unknown): number | null {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 10000) throw bad('The number of users must be a whole number from 1 to 10000');
  return n;
}

const orgDto = (o: any) => ({
  id: o.id, name: o.name, sector: o.sector, jurisdiction: o.jurisdiction, status: o.status,
  isSynthetic: !!o.is_synthetic, createdAt: o.created_at, maxUsers: (o.max_users ?? null) as number | null,
});

export function masterRoutes(deps: Deps): Router {
  const { db } = deps;
  const r = Router();

  const org = (id: string) => {
    const o = one(db, 'SELECT * FROM organizations WHERE id = ?', id);
    if (!o) throw notFound();
    return o;
  };

  r.get('/organizations', (_req, res) => {
    res.json(all(db, 'SELECT * FROM organizations ORDER BY name').map(orgDto));
  });

  r.post('/organizations', (req, res) => {
    const actor = currentUser(res);
    const id = tx(db, () => {
      const orgId = createOrganization(db, actor, req.body);
      if (req.body?.enableCdd === true) setEntitlement(db, actor, orgId, 'M01', true, null);
      saveRoute(db, actor, orgId, [{ roles: [...APPROVER_ROLES] }]);
      return orgId;
    });
    // Optionally create the organization's admin in the same step; the temporary password is returned once.
    let admin: { id: string; email: string; temporaryPassword: string } | null = null;
    if (typeof req.body?.adminEmail === 'string' && req.body.adminEmail.trim()) {
      const email = req.body.adminEmail.trim().toLowerCase();
      const created = createOrgUser(db, actor, id, { email, displayName: req.body.adminName || email, roles: ['FIRM_ADMIN'] });
      admin = { id: created.id, email, temporaryPassword: created.temporaryPassword };
    }
    res.status(201).json({ ...orgDto(org(id)), admin });
  });

  // Configuration only: this response never contains CDD records, answers or documents.
  r.get('/organizations/:orgId', (req, res) => {
    const o = org(req.params.orgId);
    res.json({
      organization: orgDto(o),
      modules: modulesForOrg(db, o.id),
      approvalRoute: activeRoute(db, o.id),
      users: listOrgUsers(db, o.id),
      userAllowance: userAllowance(db, o.id),
    });
  });

  r.patch('/organizations/:orgId', (req, res) => {
    const o = org(req.params.orgId);
    const actor = currentUser(res);
    const next = {
      name: req.body?.name !== undefined ? str(req.body.name, 'name', { max: 150 }) : o.name,
      sector: req.body?.sector !== undefined ? oneOf(req.body.sector, SECTORS, 'sector') : o.sector,
      jurisdiction: req.body?.jurisdiction !== undefined ? oneOf(req.body.jurisdiction, JURISDICTIONS, 'jurisdiction') : o.jurisdiction,
      status: req.body?.status !== undefined ? oneOf(req.body.status, ['ACTIVE', 'DISABLED'] as const, 'status') : o.status,
    };
    const maxUsers = req.body?.maxUsers !== undefined ? parseMaxUsers(req.body.maxUsers) : (o.max_users ?? null);
    if (maxUsers !== null && maxUsers < userAllowance(db, o.id).used) throw bad(`The firm already has ${userAllowance(db, o.id).used} active users. Disable some users first, or set the limit to at least that number.`);
    tx(db, () => {
      run(db, 'UPDATE organizations SET name = ?, sector = ?, jurisdiction = ?, status = ?, max_users = ?, updated_at = ? WHERE id = ?',
        next.name, next.sector, next.jurisdiction, next.status, maxUsers, now(), o.id);
      audit(db, { orgId: o.id, actor, category: 'CONFIG', action: 'ORGANIZATION_UPDATED', objectType: 'ORGANIZATION', objectId: o.id,
        details: { previous: { name: o.name, sector: o.sector, jurisdiction: o.jurisdiction, status: o.status, maxUsers: o.max_users ?? null }, next: { ...next, maxUsers } } });
    });
    res.json(orgDto(org(o.id)));
  });

  r.put('/organizations/:orgId/entitlements/:moduleId', (req, res) => {
    const o = org(req.params.orgId);
    if (typeof req.body?.enabled !== 'boolean') throw bad('enabled must be true or false');
    let expiresAt: string | null = null;
    if (req.body.expiresAt) {
      const d = new Date(str(req.body.expiresAt, 'expiresAt', { max: 40 }));
      if (Number.isNaN(d.getTime())) throw bad('expiresAt is not a valid date');
      expiresAt = d.toISOString();
    }
    tx(db, () => setEntitlement(db, currentUser(res), o.id, req.params.moduleId, req.body.enabled, expiresAt));
    res.json(modulesForOrg(db, o.id));
  });

  r.put('/organizations/:orgId/approval-route', (req, res) => {
    const o = org(req.params.orgId);
    tx(db, () => saveRoute(db, currentUser(res), o.id, req.body?.steps));
    res.json(activeRoute(db, o.id));
  });

  r.get('/organizations/:orgId/users', (req, res) => res.json(listOrgUsers(db, org(req.params.orgId).id)));
  r.post('/organizations/:orgId/users', (req, res) => {
    const o = org(req.params.orgId);
    res.status(201).json(createOrgUser(db, currentUser(res), o.id, req.body));
  });
  r.patch('/organizations/:orgId/users/:userId', (req, res) => {
    const o = org(req.params.orgId);
    updateOrgUser(db, currentUser(res), o.id, req.params.userId, req.body);
    res.json(listOrgUsers(db, o.id));
  });
  r.post('/organizations/:orgId/users/:userId/reset-password', (req, res) => {
    const o = org(req.params.orgId);
    res.json(resetOrgUserPassword(db, currentUser(res), o.id, req.params.userId));
  });

  // Configuration history only. CDD-category events are never returned to the vendor.
  r.get('/audit', (req, res) => {
    const limit = req.query.limit ? int(req.query.limit, 'limit', 1, 500) : 200;
    const orgId = typeof req.query.orgId === 'string' ? req.query.orgId : null;
    const rows = orgId
      ? all(db, "SELECT * FROM audit_events WHERE category = 'CONFIG' AND org_id = ? ORDER BY seq DESC LIMIT ?", orgId, limit)
      : all(db, "SELECT * FROM audit_events WHERE category = 'CONFIG' ORDER BY seq DESC LIMIT ?", limit);
    const names = new Map(all(db, 'SELECT id, name FROM organizations').map((o) => [o.id, o.name]));
    res.json(rows.map((e) => ({ ...auditDto(e), organization: names.get(e.org_id) ?? null })));
  });

  return r;
}
