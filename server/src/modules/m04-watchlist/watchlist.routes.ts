import { Router } from 'express';
import { requireRole } from '../../platform/auth.ts';
import { currentUser, notFound, str, tenantOf } from '../../platform/http.ts';
import type { Deps } from '../../platform/http.ts';
import { addWatchEntry, listWatchlist, removeWatchEntry } from './watchlist.ts';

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
    });
  });
  r.post('/', writers, (req, res) => res.status(201).json(addWatchEntry(db, currentUser(res), req.body)));
  r.delete('/:id', removers, (req, res) => {
    const reason = str(req.body?.reason ?? 'Removed', 'reason', { min: 3, max: 500 });
    if (!removeWatchEntry(db, currentUser(res), String(req.params.id), reason)) throw notFound();
    res.json({ ok: true });
  });
  return r;
}
