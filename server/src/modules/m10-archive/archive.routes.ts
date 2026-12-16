import { Router } from 'express';
import type { Request, Response } from 'express';
import { all, newId, now, one, run, tx } from '../../platform/db.ts';
import { audit } from '../../platform/audit.ts';
import { requireRole } from '../../platform/auth.ts';
import { HttpError, bad, conflict, currentUser, int, notFound, oneOf, str, tenantOf } from '../../platform/http.ts';
import type { Deps } from '../../platform/http.ts';
import { isEntitled } from '../../platform/modules.ts';
import { notify } from '../../platform/firm.routes.ts';
import { isInlineViewable } from '../m01-cdd/documents.ts';
import { listCddDocumentCategoriesV1, listCddEvidenceV1, visibleCddCustomersV1 } from '../m01-cdd/contracts.ts';
import type { ArchiveStore } from './archive-store.ts';
import { CLASS_IDS, RETENTION_CLASSES, START_EVENTS, categoryMap, itemStatus, policiesFor, readItem, runArchive } from './archive.ts';
import type { ArchiveCtx } from './archive.ts';

export interface ArchiveDeps extends Deps { archive: ArchiveStore }

/** Reacts to CDD approvals. Does nothing for a firm without the M10 entitlement. */
export function registerArchiveSubscriptions(deps: ArchiveDeps): void {
  const { db } = deps;
  // A rejected onboarding record is archived just like an approved one, and kept indefinitely.
  deps.events.on('cdd.rejected.v1', ({ orgId, revisionId }) => {
    if (!isEntitled(db, orgId, 'M10')) return;
    const result = runArchive(deps, orgId, { revisionId, trigger: 'AUTO_ON_REJECTION', actor: null });
    if (result.failed > 0) {
      for (const u of all(db, `SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id
                               WHERE u.org_id = ? AND u.status = 'ACTIVE' AND ur.role = 'COMPLIANCE_OFFICER'`, orgId)) {
        notify(db, orgId, u.id, `${result.failed} document(s) of a rejected record could not be archived. Open the archive to retry.`, '/archive');
      }
    }
  });
  deps.events.on('cdd.approved.v1', ({ orgId, revisionId }) => {
    if (!isEntitled(db, orgId, 'M10')) return;
    const result = runArchive(deps, orgId, { revisionId, trigger: 'AUTO_ON_APPROVAL', actor: null });
    if (result.failed > 0) {
      for (const u of all(db, `SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id
                               WHERE u.org_id = ? AND u.status = 'ACTIVE' AND ur.role = 'COMPLIANCE_OFFICER'`, orgId)) {
        notify(db, orgId, u.id, `${result.failed} approved document(s) could not be archived. Open the archive to retry.`, '/archive');
      }
    }
  });
}

const runDto = (r: any, names: Map<string, string>) => ({
  id: r.id, trigger: r.trigger_type, startedBy: r.started_by ? names.get(r.started_by) ?? 'user' : r.trigger_type === 'AUTO_ON_REJECTION' ? 'system (on rejection)' : 'system (on approval)',
  startedAt: r.started_at, finishedAt: r.finished_at, eligible: r.eligible, archived: r.archived,
  alreadyArchived: r.already_archived, failed: r.failed, failures: JSON.parse(r.failures),
});

const csvCell = (v: unknown) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // spreadsheet formula injection
  return `"${s.replaceAll('"', '""')}"`;
};

/** Firm-side M10 API. Mounted behind the M10 entitlement gate; the tenant always comes from the session. */
export function archiveRoutes(deps: ArchiveDeps): Router {
  const { db, archive } = deps;
  const ctx: ArchiveCtx = deps;
  const r = Router();
  // Viewing and downloading follow CDD access (owner decision): whoever may open a CDD record may open its archived
  // documents. Administration (runs, holds, integrity, index) stays with the Compliance Officer; the auditor can read it.
  const view = requireRole('COMPLIANCE_OFFICER', 'READ_ONLY_AUDITOR', 'CDD_MAKER', 'CDD_CHECKER');
  const read = requireRole('COMPLIANCE_OFFICER', 'READ_ONLY_AUDITOR');
  const ADMIN_VIEW = ['COMPLIANCE_OFFICER', 'READ_ONLY_AUDITOR'];
  /** Archive items of the caller's firm that the caller may see under M01's visibility rule. */
  const visibleItems = (res: Response, rows: any[]) => {
    const vis = visibleCddCustomersV1(db, tenantOf(res), currentUser(res));
    return vis === 'ALL' ? rows : rows.filter((i) => vis.has(i.customer_id));
  };
  const officer = requireRole('COMPLIANCE_OFFICER');

  const userNames = (orgId: string) => new Map<string, string>(all(db, 'SELECT id, display_name FROM users WHERE org_id = ?', orgId).map((u) => [u.id, u.display_name]));
  const itemDto = (i: any) => ({
    id: i.id, customerNumber: i.customer_number, classId: i.class_id, categoryId: i.category_id, fileName: i.file_name,
    mimeType: i.mime_type, sizeBytes: i.size_bytes, sha256: i.sha256, archivedAt: i.archived_at, storageMode: i.storage_mode,
    retentionStartEvent: i.retention_start_event, retentionStartAt: i.retention_start_at, retentionYears: i.retention_years,
    retainUntil: i.retain_until, status: itemStatus(db, i),
  });
  const holdDto = (h: any, names: Map<string, string>) => ({
    id: h.id, customerNumber: h.customer_number, reason: h.reason, placedBy: names.get(h.placed_by) ?? 'user', placedAt: h.placed_at,
    active: !h.released_at, releasedBy: h.released_by ? names.get(h.released_by) ?? 'user' : null, releasedAt: h.released_at, releaseReason: h.release_reason,
  });
  const loadItem = (req: Request, orgId: string) => {
    const i = one(db, 'SELECT * FROM m10_archive_items WHERE id = ? AND org_id = ?', String(req.params.id), orgId);
    if (!i) throw notFound();
    return i;
  };

  r.get('/summary', view, (_req, res) => {
    const orgId = tenantOf(res);
    const admin = currentUser(res).roles.some((x) => ADMIN_VIEW.includes(x));
    const items = visibleItems(res, all(db, 'SELECT * FROM m10_archive_items WHERE org_id = ?', orgId));
    const statuses = items.map((i) => itemStatus(db, i));
    const archivedIds = new Set(items.map((i) => i.source_document_id));
    res.json({
      storage: { mode: archive.mode, description: archive.describe(), cloud: 'NOT IMPLEMENTED' },
      deletion: 'NOT IMPLEMENTED',
      counts: {
        total: items.length,
        retained: statuses.filter((s) => s === 'RETAINED').length,
        onLegalHold: statuses.filter((s) => s === 'ON_LEGAL_HOLD').length,
        retentionPeriodEnded: statuses.filter((s) => s === 'RETENTION_PERIOD_ENDED').length,
        awaitingArchive: admin ? listCddEvidenceV1(db, orgId).filter((e) => !archivedIds.has(e.documentId)).length : null,
        activeHolds: admin ? one(db, 'SELECT COUNT(*) AS n FROM m10_legal_holds WHERE org_id = ? AND released_at IS NULL', orgId).n : null,
      },
      policies: policiesFor(db, orgId),
      canAct: currentUser(res).roles.includes('COMPLIANCE_OFFICER'),
      canSeeAdmin: admin,
      scope: visibleCddCustomersV1(db, orgId, currentUser(res)) === 'ALL' ? 'FIRM' : 'OWN_RECORDS',
    });
  });

  r.get('/items', view, (req, res) => {
    const orgId = tenantOf(res);
    const page = req.query.page ? int(req.query.page, 'page', 1, 100000) : 1;
    const pageSize = req.query.pageSize ? int(req.query.pageSize, 'pageSize', 1, 100) : 25;
    const where = ['org_id = ?'];
    const params: (string | number)[] = [orgId];
    if (typeof req.query.classId === 'string' && req.query.classId) { where.push('class_id = ?'); params.push(oneOf(req.query.classId, CLASS_IDS, 'classId')); }
    if (typeof req.query.q === 'string' && req.query.q.trim()) { where.push('customer_number LIKE ?'); params.push(`%${req.query.q.trim().slice(0, 40).replace(/[%_]/g, '')}%`); }
    const rows = visibleItems(res, all(db, `SELECT * FROM m10_archive_items WHERE ${where.join(' AND ')} ORDER BY archived_at DESC, id`, ...params));
    res.json({ total: rows.length, page, pageSize, items: rows.slice((page - 1) * pageSize, page * pageSize).map(itemDto) });
  });

  r.get('/items/:id/content', view, (req, res) => {
    const user = currentUser(res);
    const i = loadItem(req, tenantOf(res));
    if (visibleItems(res, [i]).length === 0) throw notFound(); // not visible to this user: same answer as "does not exist"
    const download = req.query.download === '1';
    const content = readItem(archive, i);
    if (!content) throw new HttpError(410, 'ARCHIVE_ITEM_UNAVAILABLE', 'The archived file is missing or failed its integrity check');
    audit(db, { orgId: i.org_id, actor: user, category: 'CDD', action: download ? 'ARCHIVE_ITEM_DOWNLOADED' : 'ARCHIVE_ITEM_VIEWED', objectType: 'ARCHIVE_ITEM', objectId: i.id });
    const inline = !download && isInlineViewable(i.mime_type);
    res.setHeader('Content-Type', i.mime_type);
    res.setHeader('Content-Length', String(content.length));
    res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(i.file_name)}`);
    res.setHeader('Content-Security-Policy',
      `${i.mime_type === 'application/pdf' ? '' : 'sandbox; '}default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; object-src 'self'`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.end(content);
  });

  // Explicit migration of approved documents that are not in the archive yet (e.g. approved before M10 was enabled).
  r.post('/migrate', officer, (_req, res) => {
    const orgId = tenantOf(res);
    const result = runArchive(ctx, orgId, { trigger: 'MANUAL_MIGRATION', actor: currentUser(res) });
    res.json(result);
  });

  r.get('/runs', read, (_req, res) => {
    const orgId = tenantOf(res);
    const names = userNames(orgId);
    res.json(all(db, 'SELECT * FROM m10_archive_runs WHERE org_id = ? ORDER BY started_at DESC LIMIT 50', orgId).map((x) => runDto(x, names)));
  });

  r.get('/holds', read, (_req, res) => {
    const orgId = tenantOf(res);
    const names = userNames(orgId);
    res.json(all(db, 'SELECT * FROM m10_legal_holds WHERE org_id = ? ORDER BY placed_at DESC', orgId).map((h) => holdDto(h, names)));
  });

  r.post('/holds', officer, (req, res) => {
    const orgId = tenantOf(res);
    const user = currentUser(res);
    const customerNumber = str(req.body?.customerNumber, 'customerNumber', { max: 40 });
    const reason = str(req.body?.reason, 'reason', { min: 3, max: 2000 });
    const item = one(db, 'SELECT customer_id, customer_number FROM m10_archive_items WHERE org_id = ? AND customer_number = ? LIMIT 1', orgId, customerNumber);
    if (!item) throw new HttpError(404, 'NOT_FOUND', 'No archived documents exist for that customer number');
    const id = newId();
    tx(db, () => {
      if (one(db, 'SELECT 1 AS x FROM m10_legal_holds WHERE org_id = ? AND customer_id = ? AND released_at IS NULL', orgId, item.customer_id)) {
        throw conflict('HOLD_EXISTS', 'This customer already has an active legal hold');
      }
      run(db, 'INSERT INTO m10_legal_holds (id, org_id, customer_id, customer_number, reason, placed_by, placed_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        id, orgId, item.customer_id, item.customer_number, reason, user.id, now());
      // The reason is free text and stays in the hold record only.
      audit(db, { orgId, actor: user, category: 'CDD', action: 'LEGAL_HOLD_PLACED', objectType: 'LEGAL_HOLD', objectId: id, details: { customerId: item.customer_id } });
    });
    res.status(201).json(holdDto(one(db, 'SELECT * FROM m10_legal_holds WHERE id = ?', id), userNames(orgId)));
  });

  r.post('/holds/:id/release', officer, (req, res) => {
    const orgId = tenantOf(res);
    const user = currentUser(res);
    const reason = str(req.body?.reason, 'reason', { min: 3, max: 2000 });
    tx(db, () => {
      const h = one(db, 'SELECT * FROM m10_legal_holds WHERE id = ? AND org_id = ?', String(req.params.id), orgId);
      if (!h) throw notFound();
      if (h.released_at) throw conflict('HOLD_RELEASED', 'This legal hold was already released');
      run(db, 'UPDATE m10_legal_holds SET released_by = ?, released_at = ?, release_reason = ? WHERE id = ?', user.id, now(), reason, h.id);
      audit(db, { orgId, actor: user, category: 'CDD', action: 'LEGAL_HOLD_RELEASED', objectType: 'LEGAL_HOLD', objectId: h.id, details: { customerId: h.customer_id } });
    });
    res.json(holdDto(one(db, 'SELECT * FROM m10_legal_holds WHERE id = ?', String(req.params.id)), userNames(orgId)));
  });

  r.post('/integrity-check', officer, (_req, res) => {
    const orgId = tenantOf(res);
    const user = currentUser(res);
    const items = all(db, 'SELECT * FROM m10_archive_items WHERE org_id = ?', orgId);
    const failedIds = items.filter((i) => !readItem(archive, i)).map((i) => i.id);
    const id = newId();
    tx(db, () => {
      run(db, 'INSERT INTO m10_integrity_checks (id, org_id, run_by, run_at, checked, ok, failed, failed_item_ids) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        id, orgId, user.id, now(), items.length, items.length - failedIds.length, failedIds.length, JSON.stringify(failedIds));
      audit(db, { orgId, actor: user, category: 'CDD', action: 'ARCHIVE_INTEGRITY_CHECKED', objectType: 'ARCHIVE', objectId: id,
        details: { checked: items.length, failed: failedIds.length } });
    });
    res.json({ id, checked: items.length, ok: items.length - failedIds.length, failed: failedIds.length, failedItemIds: failedIds });
  });

  r.get('/integrity-checks', read, (_req, res) => {
    const orgId = tenantOf(res);
    const names = userNames(orgId);
    res.json(all(db, 'SELECT * FROM m10_integrity_checks WHERE org_id = ? ORDER BY run_at DESC LIMIT 20', orgId).map((c) => ({
      id: c.id, runBy: names.get(c.run_by) ?? 'user', runAt: c.run_at, checked: c.checked, ok: c.ok, failed: c.failed, failedItemIds: JSON.parse(c.failed_item_ids),
    })));
  });

  // Index of everything archived for the firm. Exporting the files themselves as a bundle is NOT IMPLEMENTED.
  r.get('/manifest.csv', officer, (_req, res) => {
    const orgId = tenantOf(res);
    const user = currentUser(res);
    const rows = all(db, 'SELECT * FROM m10_archive_items WHERE org_id = ? ORDER BY archived_at, id', orgId);
    const head = ['archive_item_id', 'customer_number', 'retention_class', 'document_category', 'file_name', 'size_bytes', 'sha256', 'archived_at', 'retention_start', 'retain_until', 'status'];
    const lines = [head.map(csvCell).join(',')].concat(rows.map((i) =>
      [i.id, i.customer_number, i.class_id, i.category_id, i.file_name, i.size_bytes, i.sha256, i.archived_at, i.retention_start_at, i.retain_until, itemStatus(db, i)].map(csvCell).join(',')));
    audit(db, { orgId, actor: user, category: 'CDD', action: 'ARCHIVE_MANIFEST_EXPORTED', objectType: 'ARCHIVE', details: { items: rows.length } });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="archive-manifest.csv"');
    res.end('﻿' + lines.join('\r\n') + '\r\n');
  });

  return r;
}

/**
 * Vendor-side M10 configuration: retention rules and the category-to-class mapping. Configuration only;
 * no route here returns an archived item, a file name, a customer number or a document.
 */
export function masterRetentionRoutes(deps: ArchiveDeps): Router {
  const { db, archive } = deps;
  const r = Router({ mergeParams: true });
  const orgIdOf = (req: Request) => {
    const id = String((req.params as any).orgId);
    if (!one(db, 'SELECT 1 AS x FROM organizations WHERE id = ?', id)) throw notFound();
    return id;
  };
  const view = (orgId: string) => {
    const map = categoryMap(db, orgId);
    return {
      classes: RETENTION_CLASSES, startEvents: START_EVENTS,
      policies: policiesFor(db, orgId),
      categories: listCddDocumentCategoriesV1(db, orgId).map((c) => ({ ...c, classId: map[c.id] ?? 'OTHER', mapped: c.id in map })),
      storage: { mode: archive.mode, cloud: 'NOT IMPLEMENTED' },
    };
  };

  r.get('/', (req, res) => res.json(view(orgIdOf(req))));

  r.put('/policies', (req, res) => {
    const orgId = orgIdOf(req);
    const actor = currentUser(res);
    if (!Array.isArray(req.body?.policies) || req.body.policies.length === 0) throw bad('policies must be a list');
    const next = req.body.policies.map((p: any) => ({
      classId: oneOf(p?.classId, CLASS_IDS, 'classId'),
      retentionYears: int(p?.retentionYears, 'retentionYears', 1, 100),
      startEvent: oneOf(p?.startEvent, START_EVENTS, 'startEvent'),
      legallyReviewed: p?.legallyReviewed === true,
    }));
    tx(db, () => {
      const prev = new Map(policiesFor(db, orgId).map((p) => [p.classId as string, p]));
      for (const p of next) {
        const before = prev.get(p.classId)!;
        if (before.retentionYears === p.retentionYears && before.startEvent === p.startEvent && before.legallyReviewed === p.legallyReviewed) continue;
        run(db, 'UPDATE m10_retention_policies SET retention_years = ?, start_event = ?, legally_reviewed = ?, updated_by = ?, updated_at = ? WHERE org_id = ? AND class_id = ?',
          p.retentionYears, p.startEvent, p.legallyReviewed ? 1 : 0, actor.id, now(), orgId, p.classId);
        audit(db, { orgId, actor, category: 'CONFIG', action: 'RETENTION_POLICY_CHANGED', objectType: 'RETENTION_CLASS', objectId: p.classId,
          details: { previous: { retentionYears: before.retentionYears, startEvent: before.startEvent, legallyReviewed: before.legallyReviewed },
            next: { retentionYears: p.retentionYears, startEvent: p.startEvent, legallyReviewed: p.legallyReviewed } } });
      }
    });
    res.json(view(orgId));
  });

  r.put('/category-map', (req, res) => {
    const orgId = orgIdOf(req);
    const actor = currentUser(res);
    const input = req.body?.map;
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad('map must be an object of categoryId: classId');
    const known = new Set(listCddDocumentCategoriesV1(db, orgId).map((c) => c.id));
    const entries = Object.entries(input).map(([categoryId, classId]) => {
      if (!known.has(categoryId)) throw bad(`Unknown document category: ${categoryId.slice(0, 60)}`);
      return [categoryId, oneOf(classId, CLASS_IDS, 'classId')] as const;
    });
    tx(db, () => {
      const prev = categoryMap(db, orgId);
      for (const [categoryId, classId] of entries) {
        if (prev[categoryId] === classId) continue;
        run(db, `INSERT INTO m10_category_map (org_id, category_id, class_id) VALUES (?, ?, ?)
                 ON CONFLICT(org_id, category_id) DO UPDATE SET class_id = excluded.class_id`, orgId, categoryId, classId);
        audit(db, { orgId, actor, category: 'CONFIG', action: 'RETENTION_CLASS_MAPPING_CHANGED', objectType: 'DOCUMENT_CATEGORY', objectId: categoryId,
          details: { previous: prev[categoryId] ?? null, classId } });
      }
    });
    res.json(view(orgId));
  });

  return r;
}
