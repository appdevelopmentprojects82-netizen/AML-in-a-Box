import { Router } from 'express';
import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import { all, newId, now, one, run, tx } from '../../platform/db.ts';
import { audit } from '../../platform/audit.ts';
import { notify } from '../../platform/firm.routes.ts';
import { activeRoute } from '../../platform/master.routes.ts';
import { ensureRiskRoute } from '../../platform/routing.ts';
import { HttpError, bad, conflict, currentUser, forbidden, int, notFound, oneOf, str, tenantOf } from '../../platform/http.ts';
import type { AuthUser, Deps } from '../../platform/http.ts';
import { MAX_FILES_PER_UPLOAD, MAX_UPLOAD_BYTES, detectFileType, docTypesOf, isInlineViewable, safeFileName } from './documents.ts';
import { aiStatus } from '../../platform/ai.ts';
import { READABLE, extractFile, mergeDocuments } from '../m16-docreader/extract.ts';
import { suggestFromExtraction } from './autofill.ts';
import path from 'node:path';
import { changedFieldKeys, displayLabel, pruneAnswers, validateAnswers } from './template.ts';
import type { TemplateDefinition } from './template.ts';
import { CUSTOMER_TYPES } from './template.routes.ts';
import { caseTrail } from './case-trail.ts';
import { latestDedupe, runDedupe } from './dedupe.ts';
import { buildPrefillAnswers, readPrefill } from './prefill.ts';
import { buildCddPdf } from './export-pdf.ts';

const CDD_ROLES = ['CDD_MAKER', 'CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER', 'READ_ONLY_AUDITOR'];
const REVIEW_ROLES = ['CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER', 'READ_ONLY_AUDITOR'];
const DECIDER_ROLES = ['CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER'];
const STATUSES = ['DRAFT', 'PENDING_APPROVAL', 'RETURNED_FOR_AMENDMENT', 'REJECTED', 'APPROVED', 'AMENDMENT_DRAFT'] as const;

const has = (u: AuthUser, roles: string[]) => u.roles.some((r) => roles.includes(r));

/**
 * Firm side of M01. Every query is scoped by the organization id taken from the session (tenantOf),
 * never from the URL, query string or body.
 */
export function cddRoutes(deps: Deps): Router {
  const { db, store } = deps;
  const r = Router();
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_UPLOAD_BYTES, files: MAX_FILES_PER_UPLOAD, fields: 10 } });

  r.use((_req, res, next) => {
    if (!has(currentUser(res), CDD_ROLES)) throw forbidden('Your account has no CDD role');
    next();
  });

  // ---- helpers ------------------------------------------------------------------------------

  /** Loads a customer in the caller's tenant that the caller may see; otherwise 404 (no existence leak). */
  const loadCustomer = (res: Response, id: string) => {
    const user = currentUser(res);
    const c = one(db, 'SELECT * FROM cdd_customers WHERE id = ? AND org_id = ?', id, tenantOf(res));
    if (!c) throw notFound();
    if (!has(user, REVIEW_ROLES)) {
      const involved = c.created_by === user.id ||
        !!one(db, 'SELECT 1 AS x FROM cdd_revisions WHERE customer_id = ? AND maker_id = ?', c.id, user.id);
      if (!involved) throw notFound();
    }
    return c;
  };
  const revisionById = (id: string) => one(db, 'SELECT * FROM cdd_revisions WHERE id = ?', id);
  const definitionOf = (templateVersionId: string): TemplateDefinition =>
    JSON.parse(one(db, 'SELECT definition FROM cdd_template_versions WHERE id = ?', templateVersionId).definition);
  const activeTemplateVersion = (orgId: string, customerType: string) =>
    one(db, `SELECT v.* FROM cdd_template_versions v JOIN cdd_templates t ON t.id = v.template_id
             WHERE t.org_id = ? AND t.customer_type = ? ORDER BY v.version DESC LIMIT 1`, orgId, customerType);
  const revisionDocs = (revisionId: string) =>
    all(db, `SELECT d.*, u.display_name AS uploader FROM cdd_documents d
             JOIN cdd_revision_documents rd ON rd.document_id = d.id JOIN users u ON u.id = d.uploaded_by
             WHERE rd.revision_id = ? ORDER BY d.uploaded_at`, revisionId);
  const routeSteps = (routeId: string | null): { roles: string[] }[] =>
    routeId ? JSON.parse(one(db, 'SELECT steps FROM approval_routes WHERE id = ?', routeId).steps) : [];
  const draftStatus = (c: any) => (c.approved_revision_id ? 'AMENDMENT_DRAFT' : 'DRAFT');
  const cddAudit = (user: AuthUser, action: string, customerId: string, details: Record<string, unknown>) =>
    audit(db, { orgId: user.orgId, actor: user, category: 'CDD', action, objectType: 'CDD', objectId: customerId, details });

  /** Creates revision n+1 from an earlier one: copies answers and document links; the old revision is untouched. */
  const newRevisionFrom = (c: any, from: any, user: AuthUser, templateVersionId: string) => {
    const id = newId();
    const answers = templateVersionId === from.template_version_id
      ? from.answers
      : JSON.stringify(pruneAnswers(definitionOf(templateVersionId), JSON.parse(from.answers)));
    const no = one(db, 'SELECT MAX(revision_no) AS n FROM cdd_revisions WHERE customer_id = ?', c.id).n + 1;
    run(db, `INSERT INTO cdd_revisions (id, customer_id, org_id, revision_no, template_version_id, answers, state, maker_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 'DRAFT', ?, ?)`, id, c.id, c.org_id, no, templateVersionId, answers, user.id, now());
    run(db, 'INSERT INTO cdd_revision_documents (revision_id, document_id) SELECT ?, document_id FROM cdd_revision_documents WHERE revision_id = ?', id, from.id);
    run(db, 'UPDATE cdd_customers SET current_revision_id = ?, status = ?, row_version = row_version + 1, updated_at = ? WHERE id = ?',
      id, draftStatus(c), now(), c.id);
    cddAudit(user, 'CDD_REVISION_CREATED', c.id, { revisionNo: no, fromRevisionNo: from.revision_no });
    return revisionById(id);
  };

  /** Returns the revision the caller may edit, opening a new revision if the record was returned. Call inside tx. */
  const editableRevision = (c: any, user: AuthUser) => {
    if (!user.roles.includes('CDD_MAKER')) throw forbidden('Only a CDD maker can edit a record');
    const rev = revisionById(c.current_revision_id);
    if (rev.maker_id !== user.id) throw forbidden('Only the maker of this revision can edit it');
    if (c.status === 'DRAFT' || c.status === 'AMENDMENT_DRAFT') return rev;
    if (c.status === 'RETURNED_FOR_AMENDMENT') return newRevisionFrom(c, rev, user, rev.template_version_id);
    throw conflict('NOT_EDITABLE', `A record in status ${c.status} cannot be edited`);
  };

  const checkRowVersion = (c: any, body: any) => {
    if (body?.expectedRowVersion !== c.row_version) {
      throw conflict('STALE_RECORD', 'This record was changed by someone else. Reload it and try again.');
    }
  };

  /** "Upload 1", "Upload 2" ...: the order the files were attached to the case, the same in every revision. */
  const uploadNo = (d: any) => all(db, 'SELECT id FROM cdd_documents WHERE customer_id = ? ORDER BY uploaded_at, rowid', d.customer_id).findIndex((x) => x.id === d.id) + 1;
  const docDto = (d: any) => ({
    id: d.id, refNo: uploadNo(d), refLabel: `Upload ${uploadNo(d)}`, categoryId: d.category_id, docType: d.doc_type ?? null, partyRef: d.party_ref, documentDate: d.document_date,
    fileName: d.original_name, mimeType: d.mime_type, sizeBytes: d.size_bytes, sha256: d.sha256,
    storageMode: d.storage_mode, uploadedBy: d.uploader, uploadedAt: d.uploaded_at,
    available: store.isAvailable(d.storage_key, d.size_bytes), inline: isInlineViewable(d.mime_type),
    locked: isLockedDocument(d.id),
  });
  /** A document that was part of any submitted revision can never be removed again. */
  const isLockedDocument = (documentId: string) =>
    !!one(db, `SELECT 1 AS x FROM cdd_revision_documents rd JOIN cdd_revisions r ON r.id = rd.revision_id
               WHERE rd.document_id = ? AND r.submitted_at IS NOT NULL LIMIT 1`, documentId);

  const listRow = (c: any) => ({
    id: c.id, customerNumber: c.customer_number, customerType: c.customer_type, displayLabel: c.display_label,
    status: c.status, updatedAt: c.updated_at, createdAt: c.created_at, maker: c.maker_name ?? null,
  });

  const detail = (res: Response, customerId: string, revisionId?: string) => {
    const user = currentUser(res);
    const c = loadCustomer(res, customerId);
    const current = revisionById(c.current_revision_id);
    const rev = revisionId ? one(db, 'SELECT * FROM cdd_revisions WHERE id = ? AND customer_id = ?', revisionId, c.id) : current;
    if (!rev) throw notFound();
    const tv = one(db, `SELECT v.*, t.name FROM cdd_template_versions v JOIN cdd_templates t ON t.id = v.template_id WHERE v.id = ?`, rev.template_version_id);
    const steps = routeSteps(current.route_id);
    const pendingStep = c.status === 'PENDING_APPROVAL' ? steps[current.current_level - 1] : null;
    const isCurrentMaker = current.maker_id === user.id && user.roles.includes('CDD_MAKER');
    const roleMatch = !!pendingStep && user.roles.some((x) => pendingStep.roles.includes(x));
    const userName = (id: string) => one(db, 'SELECT display_name FROM users WHERE id = ?', id)?.display_name ?? 'unknown';
    return {
      customer: {
        id: c.id, customerNumber: c.customer_number, cifNumber: c.cif_number ?? null, customerType: c.customer_type, displayLabel: c.display_label, status: c.status,
        rowVersion: c.row_version, createdAt: c.created_at, updatedAt: c.updated_at, createdBy: userName(c.created_by),
        currentRevisionId: c.current_revision_id, approvedRevisionId: c.approved_revision_id,
      },
      revision: {
        id: rev.id, revisionNo: rev.revision_no, state: rev.state, isCurrent: rev.id === current.id, answers: JSON.parse(rev.answers),
        maker: userName(rev.maker_id), createdAt: rev.created_at, submittedAt: rev.submitted_at, closedAt: rev.closed_at,
        template: { name: tv.name, version: tv.version, definition: JSON.parse(tv.definition) },
      },
      revisions: all(db, `SELECT r.id, r.revision_no, r.state, r.created_at, r.submitted_at, v.version AS tv, u.display_name
                          FROM cdd_revisions r JOIN cdd_template_versions v ON v.id = r.template_version_id JOIN users u ON u.id = r.maker_id
                          WHERE r.customer_id = ? ORDER BY r.revision_no DESC`, c.id)
        .map((x) => ({ id: x.id, revisionNo: x.revision_no, state: x.state, createdAt: x.created_at, submittedAt: x.submitted_at, templateVersion: x.tv, maker: x.display_name })),
      documents: revisionDocs(rev.id).map(docDto),
      fieldSources: (() => { const r0 = one(db, 'SELECT data FROM cdd_field_sources WHERE customer_id = ?', c.id); return r0 ? JSON.parse(r0.data) : {}; })(),
      decisions: all(db, `SELECT d.*, u.display_name, r.revision_no FROM cdd_decisions d JOIN users u ON u.id = d.actor_id
                          JOIN cdd_revisions r ON r.id = d.revision_id WHERE d.customer_id = ? ORDER BY d.decided_at DESC`, c.id)
        .map((d) => ({ id: d.id, revisionNo: d.revision_no, level: d.level, decision: d.decision, comment: d.comment,
          actor: d.display_name, decidedAt: d.decided_at, documentsTotal: d.documents_total, documentsOpened: d.documents_opened })),
      // Internal reviewer notes are not shown to makers.
      notes: has(user, REVIEW_ROLES)
        ? all(db, `SELECT n.*, u.display_name, r.revision_no FROM cdd_notes n JOIN users u ON u.id = n.actor_id
                   JOIN cdd_revisions r ON r.id = n.revision_id WHERE n.customer_id = ? ORDER BY n.created_at DESC`, c.id)
            .map((n) => ({ id: n.id, revisionNo: n.revision_no, text: n.text, actor: n.display_name, createdAt: n.created_at }))
        : null,
      approval: {
        steps, currentLevel: c.status === 'PENDING_APPROVAL' ? current.current_level : null,
        pendingRoles: pendingStep?.roles ?? [], routeReason: current.route_reason ?? null,
      },
      storage: { mode: store.mode, description: store.describe() },
      permissions: {
        canEdit: isCurrentMaker && ['DRAFT', 'AMENDMENT_DRAFT', 'RETURNED_FOR_AMENDMENT'].includes(c.status),
        canSubmit: isCurrentMaker && ['DRAFT', 'AMENDMENT_DRAFT', 'RETURNED_FOR_AMENDMENT'].includes(c.status),
        canDecide: roleMatch && current.maker_id !== user.id,
        selfApprovalBlocked: roleMatch && current.maker_id === user.id,
        canAmend: c.status === 'APPROVED' && user.roles.includes('CDD_MAKER'),
        canDelete: c.status === 'DRAFT' && c.created_by === user.id && user.roles.includes('CDD_MAKER') && current.revision_no === 1 && !current.submitted_at,
        canAddNote: has(user, DECIDER_ROLES) && c.status === 'PENDING_APPROVAL',
        canExportPdf: !!one(db, 'SELECT 1 AS x FROM cdd_revisions WHERE customer_id = ? AND submitted_at IS NOT NULL LIMIT 1', c.id),
      },
    };
  };

  // ---- templates available to makers --------------------------------------------------------

  r.get('/templates/active', (_req, res) => {
    const orgId = tenantOf(res);
    res.json(CUSTOMER_TYPES.map((t) => activeTemplateVersion(orgId, t)).filter(Boolean).map((v) => {
      const t = one(db, 'SELECT name, customer_type FROM cdd_templates WHERE id = ?', v.template_id);
      return { customerType: t.customer_type, name: t.name, version: v.version };
    }));
  });

  // ---- dashboard, list, tasks ---------------------------------------------------------------

  const scope = (res: Response): { sql: string; params: string[] } => {
    const user = currentUser(res);
    if (has(user, REVIEW_ROLES)) return { sql: 'c.org_id = ?', params: [tenantOf(res)] };
    return {
      sql: 'c.org_id = ? AND (c.created_by = ? OR EXISTS (SELECT 1 FROM cdd_revisions r WHERE r.customer_id = c.id AND r.maker_id = ?))',
      params: [tenantOf(res), user.id, user.id],
    };
  };

  r.get('/summary', (_req, res) => {
    const s = scope(res);
    const counts: Record<string, number> = Object.fromEntries(STATUSES.map((x) => [x, 0]));
    for (const row of all(db, `SELECT c.status, COUNT(*) AS n FROM cdd_customers c WHERE ${s.sql} GROUP BY c.status`, ...s.params)) {
      counts[row.status] = row.n;
    }
    res.json({ counts });
  });

  r.get('/', (req, res) => {
    const s = scope(res);
    const where = [s.sql];
    const params: (string | number)[] = [...s.params];
    if (req.query.status) { where.push('c.status = ?'); params.push(oneOf(req.query.status, STATUSES, 'status')); }
    if (req.query.q) {
      const q = str(req.query.q, 'q', { max: 100 }).replace(/[\\%_]/g, (m) => `\\${m}`);
      where.push("(c.customer_number LIKE ? ESCAPE '\\' OR c.display_label LIKE ? ESCAPE '\\')");
      params.push(`%${q}%`, `%${q}%`);
    }
    const pageSize = req.query.pageSize ? int(req.query.pageSize, 'pageSize', 1, 100) : 25;
    const page = req.query.page ? int(req.query.page, 'page', 1, 100000) : 1;
    const total = one(db, `SELECT COUNT(*) AS n FROM cdd_customers c WHERE ${where.join(' AND ')}`, ...params).n;
    const rows = all(db, `SELECT c.*, u.display_name AS maker_name FROM cdd_customers c JOIN users u ON u.id = c.created_by
                          WHERE ${where.join(' AND ')} ORDER BY c.updated_at DESC LIMIT ? OFFSET ?`, ...params, pageSize, (page - 1) * pageSize);
    res.json({ total, page, pageSize, items: rows.map(listRow) });
  });

  /** Cases waiting for this person to approve, return or reject (never ones they submitted themselves). */
  const approvalTasks = (user: AuthUser, orgId: string) => {
    const rows = all(db, `SELECT c.*, u.display_name AS maker_name, r.route_id, r.current_level, r.maker_id, r.submitted_at
                          FROM cdd_customers c JOIN cdd_revisions r ON r.id = c.current_revision_id JOIN users u ON u.id = r.maker_id
                          WHERE c.org_id = ? AND c.status = 'PENDING_APPROVAL' ORDER BY r.submitted_at`, orgId);
    return rows
      .filter((x) => x.maker_id !== user.id && user.roles.some((role) => routeSteps(x.route_id)[x.current_level - 1]?.roles.includes(role)))
      .map((x) => ({ ...listRow(x), submittedAt: x.submitted_at, level: x.current_level }));
  };

  r.get('/tasks', (_req, res) => res.json(approvalTasks(currentUser(res), tenantOf(res))));

  /**
   * The working queue. A maker sees only the cases that are in their hands now (a draft, an amendment draft, or a case a
   * checker returned); a checker or other approver sees only the cases waiting for their decision. Anything already
   * submitted, approved or rejected is not in the queue: it is in the dashboard.
   */
  r.get('/queue', (_req, res) => {
    const user = currentUser(res);
    const orgId = tenantOf(res);
    const isMaker = user.roles.includes('CDD_MAKER');
    const isApprover = user.roles.some((x) => ['CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER'].includes(x));
    const mine = isMaker
      ? all(db, `SELECT c.*, u.display_name AS maker_name, r.submitted_at FROM cdd_customers c JOIN cdd_revisions r ON r.id = c.current_revision_id JOIN users u ON u.id = r.maker_id
                  WHERE c.org_id = ? AND r.maker_id = ? AND c.status IN ('DRAFT', 'AMENDMENT_DRAFT', 'RETURNED_FOR_AMENDMENT') ORDER BY c.updated_at DESC`, orgId, user.id)
          .map((x) => ({ ...listRow(x), submittedAt: x.submitted_at }))
      : [];
    res.json({ isMaker, isApprover, maker: mine, approvals: isApprover ? approvalTasks(user, orgId) : [] });
  });

  // ---- create / read ------------------------------------------------------------------------

  r.post('/', (req, res) => {
    const user = currentUser(res);
    const orgId = tenantOf(res);
    if (!user.roles.includes('CDD_MAKER')) throw forbidden('Only a CDD maker can create a record');
    const customerType = oneOf(req.body?.customerType, CUSTOMER_TYPES, 'customerType');
    const id = tx(db, () => {
      const tv = activeTemplateVersion(orgId, customerType);
      if (!tv) throw conflict('NO_ACTIVE_TEMPLATE', `No published ${customerType} template is configured for this organization`);
      // Customer number: two-digit year followed by a serial that starts at 10001 (2610001, 2610002, ...), unique within the firm.
      const year = new Date().getUTCFullYear();
      // The counter key is offset so it never shares a sequence with the older CUS-YYYY-NNNNNN numbers some firms already hold.
      const counterKey = 100000 + year;
      run(db, 'INSERT INTO org_counters (org_id, year, next_value) VALUES (?, ?, 1) ON CONFLICT(org_id, year) DO UPDATE SET next_value = next_value + 1', orgId, counterKey);
      const n = one(db, 'SELECT next_value FROM org_counters WHERE org_id = ? AND year = ?', orgId, counterKey).next_value;
      const customerNumber = `${String(year).slice(-2)}${10000 + n}`;
      const customerId = newId();
      const revId = newId();
      const t = now();
      run(db, `INSERT INTO cdd_customers (id, org_id, customer_number, customer_type, status, created_by, created_at, updated_at)
               VALUES (?, ?, ?, ?, 'DRAFT', ?, ?, ?)`, customerId, orgId, customerNumber, customerType, user.id, t, t);
      run(db, `INSERT INTO cdd_revisions (id, customer_id, org_id, revision_no, template_version_id, answers, state, maker_id, created_at)
               VALUES (?, ?, ?, 1, ?, '{}', 'DRAFT', ?, ?)`, revId, customerId, orgId, tv.id, user.id, t);
      run(db, 'UPDATE cdd_customers SET current_revision_id = ? WHERE id = ?', revId, customerId);
      // "Create CDD" from Screening, Document Reader or Risk Assessment: start the draft with what is already known.
      const prefill = readPrefill(req.body?.prefill);
      let prefilled: string[] = [];
      if (prefill) {
        const def = definitionOf(tv.id);
        const answers = buildPrefillAnswers(def, prefill);
        run(db, 'UPDATE cdd_revisions SET answers = ? WHERE id = ?', JSON.stringify(answers), revId);
        run(db, 'UPDATE cdd_customers SET display_label = ? WHERE id = ?', displayLabel(def, answers), customerId);
        prefilled = changedFieldKeys(def, {}, answers);
      }
      cddAudit(user, 'CDD_CREATED', customerId, { customerNumber, customerType, templateVersion: tv.version, ...(prefilled.length ? { prefilledFields: prefilled, source: ['SCREENING', 'DOCUMENT_READER', 'RISK_CHECK'].includes(req.body?.source) ? req.body.source : null } : {}) });
      return customerId;
    });
    res.status(201).json(detail(res, id));
  });

  // A draft that was never submitted can be deleted for good by the maker who started it. Screening and risk-assessment logs
  // already written for it are immutable records and stay; the case, its answers and its files are removed.
  r.delete('/:id', (req, res) => {
    const user = currentUser(res);
    const c = loadCustomer(res, String(req.params.id));
    if (!user.roles.includes('CDD_MAKER')) throw forbidden('Only a CDD maker can delete a draft');
    const revs = all(db, 'SELECT * FROM cdd_revisions WHERE customer_id = ?', c.id);
    const everSubmitted = !!one(db, 'SELECT 1 AS x FROM cdd_submissions WHERE customer_id = ?', c.id) || !!one(db, 'SELECT 1 AS x FROM cdd_decisions WHERE customer_id = ?', c.id);
    if (c.status !== 'DRAFT' || revs.length !== 1 || revs[0].state !== 'DRAFT' || everSubmitted) {
      throw conflict('NOT_A_DRAFT', 'Only a draft that has never been submitted can be deleted');
    }
    if (c.created_by !== user.id || revs[0].maker_id !== user.id) throw forbidden('Only the maker who started this draft can delete it');
    const files = all(db, 'SELECT storage_key FROM cdd_documents WHERE customer_id = ?', c.id).map((d) => d.storage_key as string);
    tx(db, () => {
      run(db, 'UPDATE cdd_customers SET current_revision_id = NULL, approved_revision_id = NULL WHERE id = ?', c.id);
      run(db, 'DELETE FROM cdd_revision_documents WHERE revision_id = ?', revs[0].id);
      run(db, 'DELETE FROM cdd_documents WHERE customer_id = ?', c.id);
      run(db, 'DELETE FROM cdd_notes WHERE customer_id = ?', c.id);
      run(db, 'DELETE FROM cdd_dedupe_runs WHERE customer_id = ?', c.id);
      run(db, 'DELETE FROM cdd_field_sources WHERE customer_id = ?', c.id);
      run(db, 'DELETE FROM cdd_revisions WHERE customer_id = ?', c.id);
      run(db, 'DELETE FROM cdd_customers WHERE id = ?', c.id);
      cddAudit(user, 'CDD_DRAFT_DELETED', c.id, { customerNumber: c.customer_number, documents: files.length });
    });
    for (const key of files) { try { store.remove(key); } catch { /* the record is gone; a stray file is harmless */ } }
    res.status(204).end();
  });

  /** Remembers which uploaded files each value was read from, so the reference under a field is still there after a reload. */
  r.put('/:id/field-sources', (req, res) => {
    const user = currentUser(res);
    const c = loadCustomer(res, String(req.params.id));
    if (!user.roles.includes('CDD_MAKER')) throw forbidden('Only a CDD maker can fill in a record');
    const src = req.body?.sources;
    if (src === null || typeof src !== 'object' || Array.isArray(src)) throw bad('sources must be an object');
    const out: Record<string, { docIds: string[]; source: string; confidence: number; warnings: string[]; verified: boolean }> = {};
    for (const [path, v] of Object.entries(src as Record<string, any>).slice(0, 400)) {
      if (typeof path !== 'string' || path.length > 160 || !v || typeof v !== 'object') continue;
      out[path] = {
        docIds: (Array.isArray(v.docIds) ? v.docIds : []).filter((x: unknown): x is string => typeof x === 'string' && x.length < 80).slice(0, 10),
        source: typeof v.source === 'string' ? v.source.slice(0, 300) : '',
        confidence: typeof v.confidence === 'number' ? Math.max(0, Math.min(1, v.confidence)) : 1,
        warnings: (Array.isArray(v.warnings) ? v.warnings : []).filter((x: unknown): x is string => typeof x === 'string').map((x: string) => x.slice(0, 300)).slice(0, 5),
        verified: v.verified === true,
      };
    }
    run(db, 'INSERT INTO cdd_field_sources (customer_id, org_id, data, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(customer_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at', c.id, c.org_id, JSON.stringify(out), now());
    res.json({ ok: true });
  });

  /** Run Dedupe: is this customer already held? A strong match merges the case under the existing customer number (CIF). */
  r.post('/:id/dedupe', (req, res) => {
    const user = currentUser(res);
    const c = loadCustomer(res, String(req.params.id));
    if (!user.roles.includes('CDD_MAKER')) throw forbidden('Only a CDD maker can run the duplicate check');
    if (!['DRAFT', 'RETURNED_FOR_AMENDMENT', 'AMENDMENT_DRAFT'].includes(c.status)) throw conflict('NOT_EDITABLE', 'The duplicate check is run while the case is still being prepared');
    res.json(runDedupe(db, user, c.id));
  });
  r.get('/:id/dedupe', (req, res) => {
    const c = loadCustomer(res, String(req.params.id));
    res.json({ result: latestDedupe(db, tenantOf(res), c.id) });
  });

  r.get('/:id', (req, res) => {
    res.json(detail(res, req.params.id, typeof req.query.revisionId === 'string' ? req.query.revisionId : undefined));
  });

  // Case audit trail: workflow actions only, with the comments made at each step. Operational events
  // (draft saved, document attached or opened) stay in the firm's system audit log and are not listed here.
  r.get('/:id/history', (req, res) => {
    const c = loadCustomer(res, req.params.id);
    res.json(caseTrail(db, c));
  });

  // The whole record as a PDF, available once the maker has submitted it for the first time.
  r.get('/:id/export.pdf', async (req, res) => {
    const user = currentUser(res);
    const d = detail(res, String(req.params.id), typeof req.query.revisionId === 'string' ? req.query.revisionId : undefined);
    if (!d.permissions.canExportPdf) throw conflict('NOT_SUBMITTED', 'The record can be downloaded as a PDF after it has been submitted for approval');
    const c = one(db, 'SELECT * FROM cdd_customers WHERE id = ?', d.customer.id);
    const pdf = await buildCddPdf({
      firmName: one(db, 'SELECT name FROM organizations WHERE id = ?', c.org_id).name,
      generatedBy: user.displayName, generatedAt: now(),
      customer: d.customer, revision: d.revision, documents: d.documents, trail: caseTrail(db, c),
    });
    cddAudit(user, 'CDD_EXPORTED_PDF', c.id, { revisionNo: d.revision.revisionNo, revisionId: d.revision.id });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Length', String(pdf.length));
    res.setHeader('Content-Disposition', `attachment; filename="${c.customer_number}-revision-${d.revision.revisionNo}.pdf"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.end(pdf);
  });

  // ---- draft editing ------------------------------------------------------------------------

  r.patch('/:id/draft', (req, res) => {
    const user = currentUser(res);
    tx(db, () => {
      const c = loadCustomer(res, req.params.id);
      checkRowVersion(c, req.body);
      const rev = editableRevision(c, user);
      const def = definitionOf(rev.template_version_id);
      const docs = revisionDocs(rev.id).map((d) => ({ id: d.id, categoryId: d.category_id }));
      const { clean, errors } = validateAnswers(def, req.body?.answers, 'draft', docs);
      if (errors.length) throw new HttpError(422, 'ANSWERS_INVALID', 'Some values could not be saved', errors);
      const changed = changedFieldKeys(def, JSON.parse(rev.answers), clean);
      run(db, 'UPDATE cdd_revisions SET answers = ? WHERE id = ?', JSON.stringify(clean), rev.id);
      run(db, 'UPDATE cdd_customers SET display_label = ?, row_version = row_version + 1, updated_at = ? WHERE id = ?', displayLabel(def, clean), now(), c.id);
      // Field keys only: answer values never enter the audit log.
      cddAudit(user, 'CDD_DRAFT_SAVED', c.id, { revisionNo: rev.revision_no, changedFields: changed });
    });
    res.json(detail(res, req.params.id));
  });

  // ---- documents ----------------------------------------------------------------------------

  const many = (req: Request, res: Response, next: NextFunction) =>
    upload.fields([{ name: 'files', maxCount: MAX_FILES_PER_UPLOAD }, { name: 'file', maxCount: 1 }])(req, res, (err: unknown) => {
      if (err instanceof multer.MulterError) {
        return next(err.code === 'LIMIT_FILE_SIZE'
          ? new HttpError(413, 'FILE_TOO_LARGE', `Each file may be at most ${MAX_UPLOAD_BYTES / 1024 / 1024} MB`)
          : err.code === 'LIMIT_UNEXPECTED_FILE' || err.code === 'LIMIT_FILE_COUNT'
            ? bad(`At most ${MAX_FILES_PER_UPLOAD} files can be uploaded at a time`)
            : bad('Upload could not be processed'));
      }
      next(err);
    });

  // One or more files (at most 10 at a time, 10 MB each) go in together under the same category; all are attached or none is.
  r.post('/:id/documents', many, (req, res) => {
    const user = currentUser(res);
    const sent = req.files as Record<string, Express.Multer.File[]> | undefined;
    const files = [...(sent?.files ?? []), ...(sent?.file ?? [])];
    if (files.length === 0) throw bad('Choose at least one file to attach');
    if (files.length > MAX_FILES_PER_UPLOAD) throw bad(`At most ${MAX_FILES_PER_UPLOAD} files can be uploaded at a time`);
    const categoryId = str(req.body?.categoryId, 'categoryId', { max: 50 });
    const types = docTypesOf(categoryId);
    let docType: string | null = null;
    if (types) {
      docType = str(req.body?.docType, 'docType', { max: 50 });
      if (!types.some((t) => t.id === docType)) throw bad('Choose the type of document that is being uploaded');
    }
    const partyRef = req.body?.partyRef ? str(req.body.partyRef, 'partyRef', { max: 100 }) : null;
    let documentDate: string | null = null;
    if (req.body?.documentDate) {
      documentDate = str(req.body.documentDate, 'documentDate', { max: 10 });
      if (!/^\d{4}-\d{2}-\d{2}$/.test(documentDate) || Number.isNaN(Date.parse(documentDate))) throw bad('documentDate must be YYYY-MM-DD');
    }
    // Every file is checked before anything is saved.
    const checked = files.map((file) => {
      // Browsers send non-ASCII multipart names as latin1 bytes.
      const fileName = safeFileName(Buffer.from(file.originalname, 'latin1').toString('utf8'));
      const type = detectFileType(fileName, file.buffer);
      if (!type) throw new HttpError(415, 'FILE_TYPE_NOT_ALLOWED', `"${fileName}" cannot be accepted. Only PDF, JPG, PNG, Word (DOC, DOCX) and Excel (XLS, XLSX) files are allowed, and the content must match the extension`);
      return { file, fileName, type };
    });
    const keys: string[] = [];
    try {
      tx(db, () => {
        const c = loadCustomer(res, String(req.params.id));
        const rev = editableRevision(c, user);
        const def = definitionOf(rev.template_version_id);
        if (!def.documentCategories.some((x) => x.id === categoryId && !x.deprecated)) throw bad('Unknown document category');
        if (partyRef) {
          const [sectionId, itemId] = partyRef.split(':');
          const items = JSON.parse(rev.answers)[sectionId];
          if (!Array.isArray(items) || !items.some((i: any) => i._id === itemId)) throw bad('The selected related party does not exist; save the form first');
        }
        for (const { file, fileName, type } of checked) {
          const key = store.put(c.org_id, file.buffer);
          keys.push(key);
          const id = newId();
          const sha = crypto.createHash('sha256').update(file.buffer).digest('hex');
          run(db, `INSERT INTO cdd_documents (id, org_id, customer_id, category_id, doc_type, party_ref, document_date, original_name, mime_type, size_bytes, sha256, storage_mode, storage_key, uploaded_by, uploaded_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            id, c.org_id, c.id, categoryId, docType, partyRef, documentDate, fileName, type.mime, file.size, sha, store.mode, key, user.id, now());
          run(db, 'INSERT INTO cdd_revision_documents (revision_id, document_id) VALUES (?, ?)', rev.id, id);
          // No file name in the audit event (it may contain personal data).
          cddAudit(user, 'CDD_DOCUMENT_ATTACHED', c.id, { documentId: id, revisionNo: rev.revision_no, categoryId, docType, sizeBytes: file.size, sha256: sha, storageMode: store.mode });
        }
        run(db, 'UPDATE cdd_customers SET row_version = row_version + 1, updated_at = ? WHERE id = ?', now(), c.id);
      });
    } catch (e) {
      for (const k of keys) store.remove(k);
      throw e;
    }
    res.status(201).json(detail(res, String(req.params.id)));
  });

  // Reads the identity and incorporation documents attached to the draft and suggests values for the form. Nothing is saved:
  // the maker sees every suggestion with its confidence and keeps full control of the form.
  r.post('/:id/autofill', async (req, res) => {
    const user = currentUser(res);
    const c = loadCustomer(res, String(req.params.id));
    if (!user.roles.includes('CDD_MAKER')) throw forbidden('Only a CDD maker can fill in a record');
    const status = aiStatus();
    if (!status.configured) throw new HttpError(503, 'AI_NOT_CONFIGURED', status.note);
    const rev = revisionById(c.current_revision_id);
    if (rev.maker_id !== user.id || !['DRAFT', 'AMENDMENT_DRAFT', 'RETURNED_FOR_AMENDMENT'].includes(c.status)) throw conflict('NOT_EDITABLE', 'The record cannot be edited, so it cannot be filled in');
    const wanted = Array.isArray(req.body?.documentIds) ? new Set(req.body.documentIds.map(String)) : null;
    const def0 = definitionOf(rev.template_version_id);
    const companyForm = def0.sections.some((x) => x.fields.some((f) => f.dataRole === 'COMPANY_NAME'));
    // On an individual's form only the customer's own documents fill the form; a related party's papers are for the record only.
    const docs = revisionDocs(rev.id).filter((d) => (companyForm || d.category_id !== 'related_party') && ['customer', 'related_party', 'identity', 'incorporation', 'identity_document', 'trade_licence', 'constitutional_documents', 'related_party_id', 'ownership_evidence'].includes(d.category_id)
      && (!wanted || wanted.has(d.id)) && READABLE[path.extname(d.original_name).toLowerCase()] && store.isAvailable(d.storage_key, d.size_bytes));
    if (docs.length === 0) throw bad('Attach an identity or company document (PDF, JPG or PNG) first');
    const extracted = [];
    for (const d of docs.slice(0, 10)) {
      try { extracted.push(await extractFile(d.original_name, READABLE[path.extname(d.original_name).toLowerCase()], store.readAll(d.storage_key))); }
      catch (e: any) { extracted.push({ fileName: d.original_name, readable: false, documentType: null, fields: [], owners: [], officers: [], links: [], notes: '', warnings: [`Could not be read: ${String(e?.message ?? e).slice(0, 160)}`] }); }
    }
    const merged = mergeDocuments(extracted.filter((x) => x.readable));
    cddAudit(user, 'CDD_AUTOFILL_RUN', c.id, { documents: docs.length, suggestions: merged.fields.length });
    res.json({ model: status.model, documents: extracted.map((x) => ({ fileName: x.fileName, readable: x.readable, documentType: x.documentType, warnings: x.warnings })),
      ...suggestFromExtraction(definitionOf(rev.template_version_id), merged, extracted.filter((x) => x.readable)), warnings: merged.warnings });
  });

  // Removes the link from the current draft only. The file and any earlier frozen revision keep it.
  r.delete('/:id/documents/:docId', (req, res) => {
    const user = currentUser(res);
    tx(db, () => {
      const c = loadCustomer(res, req.params.id);
      const rev = editableRevision(c, user);
      if (!one(db, 'SELECT 1 AS x FROM cdd_revision_documents WHERE revision_id = ? AND document_id = ?', rev.id, req.params.docId)) throw notFound();
      if (isLockedDocument(req.params.docId)) throw conflict('DOCUMENT_LOCKED', 'This document was part of a submitted revision and can no longer be removed. You can attach additional documents.');
      run(db, 'DELETE FROM cdd_revision_documents WHERE revision_id = ? AND document_id = ?', rev.id, req.params.docId);
      run(db, 'UPDATE cdd_customers SET row_version = row_version + 1, updated_at = ? WHERE id = ?', now(), c.id);
      cddAudit(user, 'CDD_DOCUMENT_UNLINKED', c.id, { documentId: req.params.docId, revisionNo: rev.revision_no });
    });
    res.json(detail(res, req.params.id));
  });

  r.get('/:id/documents/:docId/content', (req, res) => {
    const user = currentUser(res);
    const c = loadCustomer(res, req.params.id);
    const d = one(db, 'SELECT * FROM cdd_documents WHERE id = ? AND customer_id = ? AND org_id = ?', req.params.docId, c.id, c.org_id);
    if (!d) throw notFound();
    if (!store.isAvailable(d.storage_key, d.size_bytes)) throw new HttpError(410, 'DOCUMENT_UNAVAILABLE', 'The file is missing from storage');
    // An access event is recorded only when the file is actually served.
    cddAudit(user, 'CDD_DOCUMENT_VIEWED', c.id, { documentId: d.id });
    const inline = isInlineViewable(d.mime_type);
    res.setHeader('Content-Type', d.mime_type);
    res.setHeader('Content-Length', String(d.size_bytes));
    res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(d.original_name)}`);
    // Browsers' built-in PDF viewers do not run inside a sandboxed document, so PDFs get the strict policy without `sandbox`.
    res.setHeader('Content-Security-Policy',
      `${d.mime_type === 'application/pdf' ? '' : 'sandbox; '}default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; object-src 'self'`);
    res.setHeader('Cache-Control', 'private, no-store');
    store.read(d.storage_key).pipe(res);
  });

  // ---- workflow -----------------------------------------------------------------------------

  r.post('/:id/submit', (req, res) => {
    const user = currentUser(res);
    tx(db, () => {
      const c = loadCustomer(res, req.params.id);
      checkRowVersion(c, req.body);
      const rev = editableRevision(c, user);
      const def = definitionOf(rev.template_version_id);
      const docs = revisionDocs(rev.id);
      const { errors } = validateAnswers(def, JSON.parse(rev.answers), 'submit', docs.map((d) => ({ id: d.id, categoryId: d.category_id })));
      // The checker must really be able to open every attachment under the approved storage mode.
      for (const d of docs) {
        if (!store.isAvailable(d.storage_key, d.size_bytes)) errors.push({ path: `documents.${d.category_id}`, message: 'An attached file is missing from storage; remove it and attach it again' });
      }
      if (errors.length) throw new HttpError(422, 'SUBMISSION_INVALID', 'The record is incomplete and cannot be submitted', errors);
      // The route is the firm's standard one unless a routing provider (the risk module, when enabled) decides otherwise
      // from the submitted answers. The reason is stored with the revision and shown to approvers.
      let route: { id: string; version: number; steps: { roles: string[] }[] } | null = activeRoute(db, c.org_id);
      let routeReason = 'Standard approval route of the firm';
      const routed = deps.routing.resolve({ db, orgId: c.org_id, customerId: c.id, revisionId: rev.id, actor: user });
      if (routed) { route = ensureRiskRoute(db, c.org_id, routed.steps, user.id); routeReason = routed.reason; }
      if (!route) throw conflict('NO_APPROVAL_ROUTE', 'No approval route is configured for this organization');
      const approvers = all(db, `SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id
                                 WHERE u.org_id = ? AND u.status = 'ACTIVE' AND u.id <> ? AND ur.role IN (${route.steps[0].roles.map(() => '?').join(',')})`,
        c.org_id, user.id, ...route.steps[0].roles);
      if (approvers.length === 0) throw conflict('NO_ELIGIBLE_APPROVER', `No active user other than you holds the role needed for the first approval level (${route.steps[0].roles.map((x) => x.replace(/_/g, ' ').toLowerCase()).join(' or ')}). ${routeReason}`);
      const comment = req.body?.comment === undefined || req.body.comment === null || req.body.comment === '' ? '' : str(req.body.comment, 'comment', { min: 1, max: 2000 });
      const t = now();
      run(db, 'INSERT INTO cdd_submissions (id, org_id, customer_id, revision_id, comment, actor_id, submitted_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        newId(), c.org_id, c.id, rev.id, comment, user.id, t);
      run(db, "UPDATE cdd_revisions SET state = 'PENDING', submitted_at = ?, route_id = ?, route_reason = ?, current_level = 1 WHERE id = ?", t, route.id, routeReason, rev.id);
      run(db, "UPDATE cdd_customers SET status = 'PENDING_APPROVAL', row_version = row_version + 1, updated_at = ? WHERE id = ?", t, c.id);
      for (const a of approvers) notify(db, c.org_id, a.id, `${c.customer_number} was submitted for your review`, `/cdd/${c.id}`);
      cddAudit(user, 'CDD_SUBMITTED', c.id, { revisionNo: rev.revision_no, revisionId: rev.id, templateVersionId: rev.template_version_id,
        routeVersion: route.version, routedByRisk: !!routed, documentCount: docs.length, allDocumentsAvailableToChecker: true });
    });
    res.json(detail(res, req.params.id));
  });

  const decide = (decision: 'APPROVE' | 'RETURN' | 'REJECT') => (req: Request, res: Response) => {
    const user = currentUser(res);
    const id = String(req.params.id);
    let finalApproval: { orgId: string; customerId: string; revisionId: string } | null = null;
    let finalRejection: { orgId: string; customerId: string; revisionId: string } | null = null;
    tx(db, () => {
      const c = loadCustomer(res, id);
      if (c.status !== 'PENDING_APPROVAL') throw conflict('NOT_PENDING', 'This record is not awaiting approval');
      const rev = revisionById(c.current_revision_id);
      // The decision is bound to the exact revision the reviewer had on screen.
      if (req.body?.revisionId !== rev.id) throw conflict('STALE_REVISION', 'The record changed since you opened it. Reload and review the current revision.');
      const steps = routeSteps(rev.route_id);
      const step = steps[rev.current_level - 1];
      if (!user.roles.some((x) => step.roles.includes(x))) throw forbidden('Your role is not an approver for this approval level');
      if (rev.maker_id === user.id) throw forbidden('Maker-checker segregation: you cannot decide on a record you submitted', 'SELF_APPROVAL_BLOCKED');
      // An approval is refused if the case was routed on facts that have since changed (for example a new risk rating).
      // Returning to the maker, or rejecting, is always possible.
      if (decision === 'APPROVE') {
        const stale = deps.routing.verify({ db, orgId: c.org_id, customerId: c.id, revisionId: rev.id, routeId: rev.route_id, actor: user });
        if (stale) throw conflict('ROUTE_OUTDATED', stale);
      }
      const comment = req.body?.comment === undefined || req.body.comment === '' ? '' : str(req.body.comment, 'comment', { min: 1, max: 2000 });
      if (decision !== 'APPROVE' && comment.length < 3) throw bad('A reason is required when returning or rejecting');
      const docs = revisionDocs(rev.id);
      const opened = all(db, `SELECT DISTINCT json_extract(details, '$.documentId') AS doc FROM audit_events
                              WHERE action = 'CDD_DOCUMENT_VIEWED' AND object_id = ? AND actor_id = ?`, c.id, user.id)
        .filter((x) => docs.some((d) => d.id === x.doc)).length;
      const t = now();
      run(db, `INSERT INTO cdd_decisions (id, org_id, customer_id, revision_id, level, decision, comment, documents_total, documents_opened, actor_id, decided_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, newId(), c.org_id, c.id, rev.id, rev.current_level, decision, comment, docs.length, opened, user.id, t);
      const setCustomer = (status: string, extra = '') =>
        run(db, `UPDATE cdd_customers SET status = ?, row_version = row_version + 1, updated_at = ?${extra} WHERE id = ?`, status, t, c.id);
      let outcome: string;
      if (decision === 'APPROVE' && rev.current_level < steps.length) {
        run(db, 'UPDATE cdd_revisions SET current_level = current_level + 1 WHERE id = ?', rev.id);
        run(db, 'UPDATE cdd_customers SET row_version = row_version + 1, updated_at = ? WHERE id = ?', t, c.id);
        const next = steps[rev.current_level].roles;
        for (const a of all(db, `SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id
                                 WHERE u.org_id = ? AND u.status = 'ACTIVE' AND u.id <> ? AND ur.role IN (${next.map(() => '?').join(',')})`, c.org_id, rev.maker_id, ...next)) {
          notify(db, c.org_id, a.id, `${c.customer_number} is awaiting your approval (level ${rev.current_level + 1})`, `/cdd/${c.id}`);
        }
        outcome = `approved at level ${rev.current_level}`;
      } else if (decision === 'APPROVE') {
        run(db, "UPDATE cdd_revisions SET state = 'APPROVED', closed_at = ? WHERE id = ?", t, rev.id);
        run(db, 'UPDATE cdd_customers SET approved_revision_id = ? WHERE id = ?', rev.id, c.id);
        setCustomer('APPROVED');
        outcome = 'approved';
        finalApproval = { orgId: c.org_id, customerId: c.id, revisionId: rev.id };
      } else if (decision === 'RETURN') {
        run(db, "UPDATE cdd_revisions SET state = 'RETURNED', closed_at = ? WHERE id = ?", t, rev.id);
        setCustomer('RETURNED_FOR_AMENDMENT');
        outcome = 'returned for amendment';
      } else {
        run(db, "UPDATE cdd_revisions SET state = 'REJECTED', closed_at = ? WHERE id = ?", t, rev.id);
        // Rejecting an amendment leaves the previously approved snapshot in force; otherwise rejection is final.
        if (c.approved_revision_id) {
          run(db, 'UPDATE cdd_customers SET current_revision_id = ? WHERE id = ?', c.approved_revision_id, c.id);
          setCustomer('APPROVED');
        } else {
          setCustomer('REJECTED');
        }
        finalRejection = { orgId: c.org_id, customerId: c.id, revisionId: rev.id };
        outcome = 'rejected';
      }
      notify(db, c.org_id, rev.maker_id, `${c.customer_number} was ${outcome}`, `/cdd/${c.id}`);
      // The reviewer's comment stays in cdd_decisions; the audit event carries no free text.
      cddAudit(user, `CDD_${decision === 'APPROVE' ? 'APPROVED' : decision === 'RETURN' ? 'RETURNED' : 'REJECTED'}`, c.id,
        { revisionNo: rev.revision_no, revisionId: rev.id, templateVersionId: rev.template_version_id, level: rev.current_level,
          documentsTotal: docs.length, documentsOpenedByReviewer: opened });
    });
    // Announced only after the approval is committed; M01 does not know who (if anyone) listens.
    if (finalApproval) deps.events.emit('cdd.approved.v1', finalApproval);
    if (finalRejection) deps.events.emit('cdd.rejected.v1', finalRejection);
    res.json(detail(res, id));
  };
  r.post('/:id/approve', decide('APPROVE'));
  r.post('/:id/return', decide('RETURN'));
  r.post('/:id/reject', decide('REJECT'));

  // An approved record is read-only; changes go through a new revision that must be re-approved.
  r.post('/:id/amend', (req, res) => {
    const user = currentUser(res);
    tx(db, () => {
      const c = loadCustomer(res, req.params.id);
      if (!user.roles.includes('CDD_MAKER')) throw forbidden('Only a CDD maker can start an amendment');
      if (c.status !== 'APPROVED') throw conflict('NOT_APPROVED', 'Only an approved record can be amended');
      const tv = activeTemplateVersion(c.org_id, c.customer_type);
      newRevisionFrom(c, revisionById(c.approved_revision_id), user, tv.id);
    });
    res.json(detail(res, req.params.id));
  });

  r.post('/:id/notes', (req, res) => {
    const user = currentUser(res);
    if (!has(user, DECIDER_ROLES)) throw forbidden('Only reviewers can add internal notes');
    const text = str(req.body?.text, 'text', { max: 2000 });
    tx(db, () => {
      const c = loadCustomer(res, req.params.id);
      if (c.status !== 'PENDING_APPROVAL') throw conflict('NOT_PENDING', 'Notes can be added while a record is under review');
      run(db, 'INSERT INTO cdd_notes (id, org_id, customer_id, revision_id, actor_id, text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        newId(), c.org_id, c.id, c.current_revision_id, user.id, text, now());
      cddAudit(user, 'CDD_NOTE_ADDED', c.id, {});
    });
    res.json(detail(res, req.params.id));
  });

  return r;
}
