import { Router } from 'express';
import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import path from 'node:path';
import { audit } from '../../platform/audit.ts';
import { aiStatus } from '../../platform/ai.ts';
import { now, one } from '../../platform/db.ts';
import { requireRole } from '../../platform/auth.ts';
import { HttpError, bad, currentUser, tenantOf } from '../../platform/http.ts';
import type { Deps } from '../../platform/http.ts';
import { MAX_UPLOAD_BYTES, detectFileType, safeFileName } from '../m01-cdd/documents.ts';
import { READABLE, extractFile, mergeDocuments } from './extract.ts';
import type { ExtractedDocument } from './extract.ts';
import { buildReaderPdf } from './reader-pdf.ts';

/**
 * Document reader: upload several documents, get the details the AI could read as editable suggestions, and produce a PDF
 * from the (edited) values. Nothing is stored: the files and the extracted values live only in the browser and the response.
 */
export function docReaderRoutes(deps: Deps): Router {
  const { db } = deps;
  const r = Router();
  r.use(requireRole('CDD_MAKER', 'CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER', 'READ_ONLY_AUDITOR'));
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_UPLOAD_BYTES, files: 10, fields: 5 } });
  const many = (req: Request, res: Response, next: NextFunction) => upload.array('files', 10)(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError) return next(err.code === 'LIMIT_FILE_SIZE' ? new HttpError(413, 'FILE_TOO_LARGE', `Files may be at most ${MAX_UPLOAD_BYTES / 1024 / 1024} MB`) : bad('Upload could not be processed'));
    next(err);
  });

  r.get('/status', (_req, res) => res.json({ ai: aiStatus(), accepted: Object.keys(READABLE), maxFiles: 10, maxBytes: MAX_UPLOAD_BYTES }));

  r.post('/extract', many, async (req, res) => {
    const files = (req.files as Express.Multer.File[] | undefined) ?? [];
    if (files.length === 0) throw bad('Choose at least one document');
    const status = aiStatus();
    if (!status.configured) throw new HttpError(503, 'AI_NOT_CONFIGURED', status.note);
    const docs: ExtractedDocument[] = [];
    for (const f of files) {
      const fileName = safeFileName(Buffer.from(f.originalname, 'latin1').toString('utf8'));
      const type = detectFileType(fileName, f.buffer);
      const mime = READABLE[path.extname(fileName).toLowerCase()];
      if (!type || !mime) {
        docs.push({ fileName, readable: false, documentType: null, fields: [], owners: [], links: [], notes: '', warnings: ['Only PDF, JPG and PNG documents can be read. Type in the details by hand.'] });
        continue;
      }
      try {
        docs.push(await extractFile(fileName, mime, f.buffer));
      } catch (e: any) {
        docs.push({ fileName, readable: false, documentType: null, fields: [], owners: [], links: [], notes: '', warnings: [`Could not be read: ${String(e?.message ?? e).slice(0, 200)}`] });
      }
    }
    // Counts only: no names, numbers or file names in the audit log.
    audit(db, { orgId: tenantOf(res), actor: currentUser(res), category: 'CDD', action: 'DOCUMENT_READER_RUN', objectType: 'DOCUMENT_READER', objectId: 'session', details: { files: files.length, read: docs.filter((d) => d.readable).length } });
    res.json({ model: status.model, documents: docs, ...mergeDocuments(docs.filter((d) => d.readable)) });
  });

  r.post('/pdf', async (req, res) => {
    const user = currentUser(res);
    const b = req.body ?? {};
    const clean = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : '');
    const fields = (Array.isArray(b.fields) ? b.fields : []).slice(0, 40).map((f: any) => ({ label: clean(f?.label, 80), value: clean(f?.value, 600), confidence: typeof f?.confidence === 'number' ? f.confidence : null, edited: f?.edited === true, warnings: (Array.isArray(f?.warnings) ? f.warnings : []).slice(0, 5).map((w: unknown) => clean(w, 200)) }));
    const owners = (Array.isArray(b.owners) ? b.owners : []).slice(0, 40).map((o: any) => ({ name: clean(o?.name, 200), percent: typeof o?.percent === 'number' ? o.percent : null, nationality: clean(o?.nationality, 80) }));
    const links = (Array.isArray(b.links) ? b.links : []).slice(0, 80).map((l: any) => ({ owner: clean(l?.owner, 200), owned: clean(l?.owned, 200), percent: typeof l?.percent === 'number' ? l.percent : null }));
    const sources = (Array.isArray(b.sources) ? b.sources : []).slice(0, 10).map((s: unknown) => clean(s, 200));
    const pdf = await buildReaderPdf({ firmName: one(db, 'SELECT name FROM organizations WHERE id = ?', tenantOf(res)).name, generatedBy: user.displayName, generatedAt: now(), fields, owners, links, sources });
    audit(db, { orgId: tenantOf(res), actor: user, category: 'CDD', action: 'DOCUMENT_READER_PDF', objectType: 'DOCUMENT_READER', objectId: 'session', details: { fields: fields.length } });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Length', String(pdf.length));
    res.setHeader('Content-Disposition', 'attachment; filename="document-reader-report.pdf"');
    res.setHeader('Cache-Control', 'private, no-store');
    res.end(pdf);
  });
  return r;
}
