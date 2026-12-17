import { Router } from 'express';
import { all, newId, now, run } from './db.ts';
import type { Db } from './db.ts';
import { auditDto } from './audit.ts';
import { requireRole } from './auth.ts';
import { currentUser, int, tenantOf } from './http.ts';
import type { Deps } from './http.ts';
import { createOrgUser, listOrgUsers, resetOrgUserPassword, updateOrgUser, userAllowance } from './users.routes.ts';

/** Recorded in the system log but hidden from the firm's audit page. */
export const OPERATIONAL_ACTIONS = [
  'CDD_DRAFT_SAVED', 'CDD_REVISION_CREATED', 'CDD_DOCUMENT_ATTACHED', 'CDD_DOCUMENT_UNLINKED', 'CDD_DOCUMENT_VIEWED', 'CDD_NOTE_ADDED',
  'CDD_EXPORTED_PDF', 'ARCHIVE_ITEM_STORED', 'ARCHIVE_ITEM_VIEWED', 'ARCHIVE_ITEM_DOWNLOADED',
];

export function notify(db: Db, orgId: string, userId: string, message: string, link: string | null): void {
  run(db, 'INSERT INTO notifications (id, org_id, user_id, message, link, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    newId(), orgId, userId, message, link, now());
}

/** Firm-side platform services (not a billable module): delegated user admin, notifications, firm audit view. */
export function firmPlatformRoutes(deps: Deps): Router {
  const { db } = deps;
  const r = Router();

  // -- delegated user administration (FIRM_ADMIN). Tenant is always the admin's own organization.
  const admin = requireRole('FIRM_ADMIN');
  r.get('/admin/users', admin, (_req, res) => res.json(listOrgUsers(db, tenantOf(res))));
  r.get('/admin/user-allowance', admin, (_req, res) => res.json(userAllowance(db, tenantOf(res))));
  r.post('/admin/users', admin, (req, res) => {
    res.status(201).json(createOrgUser(db, currentUser(res), tenantOf(res), req.body));
  });
  r.patch('/admin/users/:userId', admin, (req, res) => {
    updateOrgUser(db, currentUser(res), tenantOf(res), String(req.params.userId), req.body);
    res.json(listOrgUsers(db, tenantOf(res)));
  });
  r.post('/admin/users/:userId/reset-password', admin, (req, res) => {
    res.json(resetOrgUserPassword(db, currentUser(res), tenantOf(res), String(req.params.userId)));
  });

  // -- in-app notifications
  r.get('/notifications', (_req, res) => {
    const rows = all(db, 'SELECT * FROM notifications WHERE user_id = ? AND org_id = ? ORDER BY created_at DESC LIMIT 50',
      currentUser(res).id, tenantOf(res));
    res.json(rows.map((n) => ({ id: n.id, message: n.message, link: n.link, createdAt: n.created_at, read: !!n.read_at })));
  });
  r.post('/notifications/read-all', (_req, res) => {
    run(db, 'UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', now(), currentUser(res).id);
    res.status(204).end();
  });

  // -- firm audit trail (own organization only)
  // Owner decision: day-to-day operational events (draft saved, document attached / opened / archived, PDF exported)
  // are not shown. They are still written to the append-only log; only this view leaves them out.
  r.get('/audit', requireRole('READ_ONLY_AUDITOR', 'COMPLIANCE_OFFICER'), (req, res) => {
    const limit = req.query.limit ? int(req.query.limit, 'limit', 1, 500) : 200;
    res.json(all(db, `SELECT * FROM audit_events WHERE org_id = ? AND action NOT IN (${OPERATIONAL_ACTIONS.map(() => '?').join(',')})
                      ORDER BY seq DESC LIMIT ?`, tenantOf(res), ...OPERATIONAL_ACTIONS, limit).map(auditDto));
  });

  return r;
}
