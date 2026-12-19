import { Router } from 'express';
import { requireRole } from '../../platform/auth.ts';
import { bad, currentUser, notFound, str, tenantOf } from '../../platform/http.ts';
import type { Deps } from '../../platform/http.ts';
import { WATCH_APPROVER_ROLES, addWatchEntry, decideWatchEntry, deleteWatchDraft, listWatchlist, removeWatchEntry, watchApprovals } from './watchlist.ts';

/** M04 Internal Watchlist API. Tenant always comes from the session. */
export function watchlistRoutes(deps: Deps): Router {
  const { db } = deps;
  const r = Router();
  r.use(requireRole('CDD_MAKER', 'CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER', 'READ_ONLY_AUDITOR'));
  const writers = requireRole('CDD_MAKER', 'CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER');
  const removers = requireRole('BUSINESS_HEAD', 'COMPLIANCE_OFFICER');

  r.get('/', (req, res) => {
    const roles = currentUser(res).roles;
    res.json({
      items: listWatchlist(db, tenantOf(res), typeof req.query.q === 'string' ? req.query.q.slice(0, 100) : ''),
      canAdd: roles.some((x) => ['CDD_MAKER', 'CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER'].includes(x)),
      canRemove: roles.some((x) => ['BUSINESS_HEAD', 'COMPLIANCE_OFFICER'].includes(x)),
      canApprove: roles.some((x) => WATCH_APPROVER_ROLES.includes(x)),
    });
  });
  /** Entries waiting for this person's decision (for My queue). */
  r.get('/queue', (_req, res) => res.json({ approvals: watchApprovals(db, tenantOf(res), currentUser(res)) }));
  r.post('/:id/decide', requireRole(...WATCH_APPROVER_ROLES), (req, res) => {
    const decision = req.body?.decision === 'APPROVE' ? 'APPROVE' : req.body?.decision === 'REJECT' ? 'REJECT' : null;
    if (!decision) throw bad('Choose approve or reject');
    const e = decideWatchEntry(db, currentUser(res), String(req.params.id), decision, typeof req.body?.note === 'string' ? req.body.note.slice(0, 1000) : '');
    if (!e) throw notFound();
    res.json(e);
  });
  r.post('/', writers, (req, res) => res.status(201).json(addWatchEntry(db, currentUser(res), req.body)));
  /** The person who added an entry deletes it while it is still waiting for a checker. */
  r.delete('/:id/draft', writers, (req, res) => {
    if (!deleteWatchDraft(db, currentUser(res), String(req.params.id))) throw notFound();
    res.status(204).end();
  });
  r.delete('/:id', removers, (req, res) => {
    const reason = str(req.body?.reason ?? 'Removed', 'reason', { min: 3, max: 500 });
    if (!removeWatchEntry(db, currentUser(res), String(req.params.id), reason)) throw notFound();
    res.json({ ok: true });
  });
  return r;
}
