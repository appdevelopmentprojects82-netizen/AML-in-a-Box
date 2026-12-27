import { listAppetite, removeAppetite, saveAppetite } from '../modules/m03-risk/appetite.ts';
import { Router } from 'express';
import { all, newId, now, run } from './db.ts';
import type { Db } from './db.ts';
import { auditDto } from './audit.ts';
import { requireRole } from './auth.ts';
import { currentUser, int, tenantOf } from './http.ts';
import type { Deps } from './http.ts';
import { TAT_HOURS, evaluateTat, holidayDates } from './tat.ts';
import type { TatKind } from './tat.ts';
import { audit } from './audit.ts';
import { bad, notFound } from './http.ts';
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

  // -- public holidays of the head-office country (kept by the firm administrator; read by everyone in the firm)
  // The firm's risk appetite: nationalities it restricts or prohibits, with the firm's comment. Used by risk assessments and screening.
  r.get('/risk-appetite', requireRole('FIRM_ADMIN', 'CDD_MAKER', 'CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER', 'READ_ONLY_AUDITOR'), (_req, res) => res.json({ items: listAppetite(db, tenantOf(res)) }));
  r.post('/risk-appetite', admin, (req, res) => res.status(201).json(saveAppetite(db, currentUser(res), req.body)));
  r.delete('/risk-appetite/:id', admin, (req, res) => { removeAppetite(db, currentUser(res), String(req.params.id)); res.status(204).end(); });
  r.get('/holidays', (_req, res) => {
    res.json(all(db, 'SELECT id, holiday_date, name FROM firm_holidays WHERE org_id = ? ORDER BY holiday_date', tenantOf(res)).map((h) => ({ id: h.id, date: h.holiday_date, name: h.name })));
  });
  r.post('/holidays', admin, (req, res) => {
    const date = String(req.body?.date ?? ''); const name = String(req.body?.name ?? '').trim().slice(0, 100);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) throw bad('Enter a real date');
    if (!name) throw bad('Enter the name of the holiday');
    const orgId = tenantOf(res); const user = currentUser(res);
    if (all(db, 'SELECT 1 AS x FROM firm_holidays WHERE org_id = ? AND holiday_date = ?', orgId, date).length) throw bad('That date is already listed');
    const id = newId();
    run(db, 'INSERT INTO firm_holidays (id, org_id, holiday_date, name, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)', id, orgId, date, name, user.id, now());
    audit(db, { orgId, actor: user, category: 'CONFIG', action: 'HOLIDAY_ADDED', objectType: 'HOLIDAY', objectId: id, details: { date, name } });
    res.status(201).json({ id, date, name });
  });
  r.delete('/holidays/:id', admin, (req, res) => {
    const orgId = tenantOf(res); const user = currentUser(res);
    const h = all(db, 'SELECT * FROM firm_holidays WHERE id = ? AND org_id = ?', String(req.params.id), orgId)[0];
    if (!h) throw notFound();
    run(db, 'DELETE FROM firm_holidays WHERE id = ?', h.id);
    audit(db, { orgId, actor: user, category: 'CONFIG', action: 'HOLIDAY_REMOVED', objectType: 'HOLIDAY', objectId: h.id, details: { date: h.holiday_date, name: h.name } });
    res.status(204).end();
  });

  // -- turnaround time (aging) of queue items: 24 h = 1 working day; weekends and the listed holidays are not counted
  r.post('/tat', (req, res) => {
    const items = Array.isArray(req.body?.items) ? req.body.items.slice(0, 500) : [];
    const holidays = holidayDates(db, tenantOf(res));
    const out: Record<string, unknown> = {};
    for (const i of items) {
      if (typeof i?.key !== 'string' || typeof i?.at !== 'string' || !(i.kind in TAT_HOURS)) continue;
      out[i.key] = evaluateTat(i.kind as TatKind, i.at, holidays);
    }
    res.json({ tatHours: TAT_HOURS, holidaysListed: holidays.size, items: out });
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
