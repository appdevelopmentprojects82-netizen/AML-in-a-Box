import crypto from 'node:crypto';
import { Router } from 'express';
import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { all, newId, now, one, run, tx } from '../../platform/db.ts';
import { audit } from '../../platform/audit.ts';
import { requireRole } from '../../platform/auth.ts';
import { HttpError, bad, currentUser, notFound, tenantOf } from '../../platform/http.ts';
import type { Deps } from '../../platform/http.ts';
import { MAX_UPLOAD_BYTES, detectFileType, safeFileName } from '../m01-cdd/documents.ts';
import { runDailyRescreen } from '../m02-sanctions/screening.ts';
import { ALERT_APPROVER_ROLES, addAlertEvent, addAlertNote, alertDetail, alertDto, alertQueue, decideAlert, submitAlert, takeAlert } from './alerts.ts';

/** M06 Alerts & Investigations API. The tenant always comes from the session. */
export function alertRoutes(deps: Deps): Router {
  const { db, store } = deps;
  const r = Router();
  r.use(requireRole('CDD_MAKER', 'CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER', 'READ_ONLY_AUDITOR'));
  const maker = requireRole('CDD_MAKER');
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 5 } });
  const single = (req: Request, res: Response, next: NextFunction) => upload.single('file')(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError) return next(err.code === 'LIMIT_FILE_SIZE' ? new HttpError(413, 'FILE_TOO_LARGE', `Files may be at most ${MAX_UPLOAD_BYTES / 1024 / 1024} MB`) : bad('Upload could not be processed'));
    next(err);
  });
  const load = (res: Response, id: string) => { const a = one(db, 'SELECT * FROM m06_alerts WHERE id = ? AND org_id = ?', id, tenantOf(res)); if (!a) throw notFound(); return a; };

  // Runs the same screening the scheduler runs every night, for this firm only, so the alerts can be seen straight away.
  r.post('/run-overnight', requireRole('COMPLIANCE_OFFICER'), (_req, res) => {
    const user = currentUser(res); const orgId = tenantOf(res);
    const r = runDailyRescreen(db, orgId);
    audit(db, { orgId, actor: user, category: 'CDD', action: 'OVERNIGHT_SCREENING_RUN_MANUALLY', objectType: 'ALERT', objectId: 'run', details: { screened: r.screened, newPending: r.newPending, failed: r.failed } });
    res.json({ screened: r.screened, newPotentialMatches: r.newPending, failed: r.failed });
  });
  r.get('/queue', (_req, res) => res.json(alertQueue(db, tenantOf(res), currentUser(res))));

  r.get('/', (req, res) => {
    const orgId = tenantOf(res);
    const where = ['org_id = ?']; const params: string[] = [orgId];
    if (typeof req.query.status === 'string' && ['OPEN', 'PENDING_APPROVAL', 'CLOSED'].includes(req.query.status)) { where.push('status = ?'); params.push(req.query.status); }
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase().slice(0, 100) : '';
    const items = all(db, `SELECT * FROM m06_alerts WHERE ${where.join(' AND ')} ORDER BY created_at DESC, rowid DESC LIMIT 500`, ...params).map((a) => alertDto(db, a))
      .filter((a) => !q || a.number.toLowerCase().includes(q) || a.subjectName.toLowerCase().includes(q) || (a.customerNumber ?? '').toLowerCase().includes(q));
    const counts = Object.fromEntries(['OPEN', 'PENDING_APPROVAL', 'CLOSED'].map((s) => [s, one(db, 'SELECT COUNT(*) AS n FROM m06_alerts WHERE org_id = ? AND status = ?', orgId, s).n]));
    res.json({ items, counts });
  });

  r.get('/:id', (req, res) => { const d = alertDetail(db, tenantOf(res), String(req.params.id), currentUser(res)); if (!d) throw notFound(); res.json(d); });

  r.post('/:id/take', maker, (req, res) => { load(res, String(req.params.id)); takeAlert(db, currentUser(res), String(req.params.id)); res.json(alertDetail(db, tenantOf(res), String(req.params.id), currentUser(res))); });
  r.post('/:id/notes', maker, (req, res) => { load(res, String(req.params.id)); addAlertNote(db, currentUser(res), String(req.params.id), String(req.body?.text ?? '')); res.json(alertDetail(db, tenantOf(res), String(req.params.id), currentUser(res))); });
  r.post('/:id/submit', maker, (req, res) => { load(res, String(req.params.id)); submitAlert(db, currentUser(res), String(req.params.id), req.body); res.json(alertDetail(db, tenantOf(res), String(req.params.id), currentUser(res))); });
  r.post('/:id/decide', requireRole(...ALERT_APPROVER_ROLES), (req, res) => {
    load(res, String(req.params.id));
    const decision = req.body?.decision === 'APPROVE' ? 'APPROVE' : req.body?.decision === 'RETURN' ? 'RETURN' : null;
    if (!decision) throw bad('Choose approve or return');
    decideAlert(db, currentUser(res), String(req.params.id), decision, typeof req.body?.note === 'string' ? req.body.note.slice(0, 2000) : '');
    res.json(alertDetail(db, tenantOf(res), String(req.params.id), currentUser(res)));
  });

  // Documents obtained during the investigation (for example a passport copy or a source-of-funds letter).
  r.post('/:id/documents', maker, single, (req, res) => {
    const user = currentUser(res); const orgId = tenantOf(res);
    const a = load(res, String(req.params.id));
    if (a.status !== 'OPEN' || a.assigned_to !== user.id) throw bad('Only the maker who took an open alert can attach documents');
    const file = req.file; if (!file) throw bad('Choose a file to attach');
    const fileName = safeFileName(Buffer.from(file.originalname, 'latin1').toString('utf8'));
    const type = detectFileType(fileName, file.buffer);
    if (!type) throw new HttpError(415, 'FILE_TYPE_NOT_ALLOWED', 'Only PDF, JPG, PNG, DOCX and XLSX files are accepted, and the content must match the extension');
    const key = store.put(orgId, file.buffer);
    try {
      tx(db, () => {
        const id = newId();
        run(db, `INSERT INTO m06_alert_documents (id, alert_id, org_id, original_name, mime_type, size_bytes, sha256, storage_key, uploaded_by, uploaded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          id, a.id, orgId, fileName, type.mime, file.size, crypto.createHash('sha256').update(file.buffer).digest('hex'), key, user.id, now());
        addAlertEvent(db, a.id, orgId, user.id, 'DOCUMENT', `Document added: ${fileName}`);
        audit(db, { orgId, actor: user, category: 'CDD', action: 'ALERT_DOCUMENT_ATTACHED', objectType: 'ALERT', objectId: a.id, details: { documentId: id, sizeBytes: file.size } });
      });
    } catch (e) { store.remove(key); throw e; }
    res.status(201).json(alertDetail(db, orgId, a.id, user));
  });

  r.get('/:id/documents/:docId/content', (req, res) => {
    const a = load(res, String(req.params.id));
    const d = one(db, 'SELECT * FROM m06_alert_documents WHERE id = ? AND alert_id = ?', String(req.params.docId), a.id);
    if (!d || !store.isAvailable(d.storage_key, d.size_bytes)) throw notFound();
    res.setHeader('Content-Type', d.mime_type);
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(d.original_name)}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.end(store.readAll(d.storage_key));
  });
  return r;
}
