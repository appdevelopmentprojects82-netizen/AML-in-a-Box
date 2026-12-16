import { Router } from 'express';
import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import { all, newId, now, one, run, tx } from '../../platform/db.ts';
import { audit } from '../../platform/audit.ts';
import { requireRole } from '../../platform/auth.ts';
import { HttpError, bad, conflict, currentUser, notFound, str, tenantOf } from '../../platform/http.ts';
import type { Deps } from '../../platform/http.ts';
import { MAX_UPLOAD_BYTES, detectFileType, isInlineViewable, safeFileName } from '../m01-cdd/documents.ts';

/**
 * M09 Policies and Procedures: the firm's central library. Policies are grouped in categories; inside a category the newest
 * upload is shown first and the older ones follow with their upload date. A person with the right role can remove a document
 * (trash can); the removal is recorded in the audit trail, which holds ids only.
 */
export function policyRoutes(deps: Deps): Router {
  const { db, store } = deps;
  const r = Router();
  const readers = requireRole('FIRM_ADMIN', 'CDD_MAKER', 'CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER', 'READ_ONLY_AUDITOR');
  const managers = requireRole('COMPLIANCE_OFFICER', 'FIRM_ADMIN');
  r.use(readers);
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 5 } });
  const single = (req: Request, res: Response, next: NextFunction) => upload.single('file')(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError) return next(err.code === 'LIMIT_FILE_SIZE' ? new HttpError(413, 'FILE_TOO_LARGE', `Files may be at most ${MAX_UPLOAD_BYTES / 1024 / 1024} MB`) : bad('Upload could not be processed'));
    next(err);
  });
  const names = (orgId: string) => new Map<string, string>(all(db, 'SELECT id, display_name FROM users WHERE org_id = ?', orgId).map((u) => [u.id, u.display_name]));

  r.get('/', (_req, res) => {
    const orgId = tenantOf(res);
    const nm = names(orgId);
    const canManage = currentUser(res).roles.some((x) => ['COMPLIANCE_OFFICER', 'FIRM_ADMIN'].includes(x));
    const cats = all(db, 'SELECT * FROM policy_categories WHERE org_id = ? ORDER BY name COLLATE NOCASE', orgId).map((c) => ({
      id: c.id as string, name: c.name as string,
      documents: all(db, 'SELECT * FROM policy_documents WHERE org_id = ? AND category_id = ? AND deleted_at IS NULL ORDER BY uploaded_at DESC, rowid DESC', orgId, c.id).map((d, i) => ({
        id: d.id as string, title: d.title as string, fileName: d.file_name as string, mimeType: d.mime_type as string, sizeBytes: d.size_bytes as number,
        uploadedAt: d.uploaded_at as string, uploadedBy: nm.get(d.uploaded_by) ?? 'user', isLatest: i === 0, inline: isInlineViewable(d.mime_type),
        available: store.isAvailable(d.storage_key, d.size_bytes),
      })),
    }));
    res.json({ categories: cats, canManage });
  });

  r.post('/categories', managers, (req, res) => {
    const orgId = tenantOf(res);
    const name = str(req.body?.name, 'name', { min: 2, max: 80 });
    if (one(db, 'SELECT 1 AS x FROM policy_categories WHERE org_id = ? AND name = ? COLLATE NOCASE', orgId, name)) throw conflict('CATEGORY_EXISTS', 'A category with this name already exists');
    const id = newId();
    tx(db, () => {
      run(db, 'INSERT INTO policy_categories (id, org_id, name, created_by, created_at) VALUES (?, ?, ?, ?, ?)', id, orgId, name, currentUser(res).id, now());
      audit(db, { orgId, actor: currentUser(res), category: 'CONFIG', action: 'POLICY_CATEGORY_CREATED', objectType: 'POLICY_CATEGORY', objectId: id, details: {} });
    });
    res.status(201).json({ id, name });
  });

  r.post('/documents', managers, single, (req, res) => {
    const user = currentUser(res);
    const orgId = tenantOf(res);
    const file = req.file;
    if (!file) throw bad('Choose a file to upload');
    const fileName = safeFileName(Buffer.from(file.originalname, 'latin1').toString('utf8'));
    const type = detectFileType(fileName, file.buffer);
    if (!type) throw new HttpError(415, 'FILE_TYPE_NOT_ALLOWED', 'Only PDF, JPG, PNG, DOCX and XLSX files are accepted, and the content must match the extension');
    const categoryId = str(req.body?.categoryId, 'categoryId', { max: 60 });
    if (!one(db, 'SELECT 1 AS x FROM policy_categories WHERE id = ? AND org_id = ?', categoryId, orgId)) throw notFound();
    const title = req.body?.title ? str(req.body.title, 'title', { min: 2, max: 160 }) : fileName.replace(/\.[^.]+$/, '');
    let key: string | null = null;
    const id = newId();
    try {
      tx(db, () => {
        key = store.put(orgId, file.buffer);
        run(db, `INSERT INTO policy_documents (id, org_id, category_id, title, file_name, mime_type, size_bytes, sha256, storage_key, uploaded_by, uploaded_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, orgId, categoryId, title, fileName, type.mime, file.size, crypto.createHash('sha256').update(file.buffer).digest('hex'), key, user.id, now());
        audit(db, { orgId, actor: user, category: 'CONFIG', action: 'POLICY_UPLOADED', objectType: 'POLICY_DOCUMENT', objectId: id, details: { categoryId, sizeBytes: file.size } });
      });
    } catch (e) { if (key) store.remove(key); throw e; }
    res.status(201).json({ id });
  });

  r.get('/documents/:id/content', (req, res) => {
    const d = one(db, 'SELECT * FROM policy_documents WHERE id = ? AND org_id = ? AND deleted_at IS NULL', String(req.params.id), tenantOf(res));
    if (!d) throw notFound();
    if (!store.isAvailable(d.storage_key, d.size_bytes)) throw new HttpError(410, 'DOCUMENT_UNAVAILABLE', 'The file is missing from storage');
    const inline = isInlineViewable(d.mime_type);
    res.setHeader('Content-Type', d.mime_type);
    res.setHeader('Content-Length', String(d.size_bytes));
    res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(d.file_name)}`);
    res.setHeader('Content-Security-Policy', `${d.mime_type === 'application/pdf' ? '' : 'sandbox; '}default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; object-src 'self'`);
    res.setHeader('Cache-Control', 'private, no-store');
    store.read(d.storage_key).pipe(res);
  });

  // The trash can: the file is erased and the entry disappears. Only the audit trail remembers that it existed (ids only).
  r.delete('/documents/:id', managers, (req, res) => {
    const user = currentUser(res);
    const d = one(db, 'SELECT * FROM policy_documents WHERE id = ? AND org_id = ? AND deleted_at IS NULL', String(req.params.id), tenantOf(res));
    if (!d) throw notFound();
    tx(db, () => {
      run(db, 'UPDATE policy_documents SET deleted_at = ?, deleted_by = ? WHERE id = ?', now(), user.id, d.id);
      audit(db, { orgId: d.org_id, actor: user, category: 'CONFIG', action: 'POLICY_DELETED', objectType: 'POLICY_DOCUMENT', objectId: d.id, details: { categoryId: d.category_id, sha256: d.sha256 } });
    });
    store.remove(d.storage_key);
    res.json({ ok: true });
  });
  return r;
}
