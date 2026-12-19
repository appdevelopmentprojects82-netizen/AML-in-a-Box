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
import { COMPANY_KEYS, CORPORATE_DOC_TYPES, IDENTITY_DOC_TYPES, READABLE, extractFile, mergeDocuments } from './extract.ts';
import type { ExtractedDocument } from './extract.ts';
import { buildReaderPdf } from './reader-pdf.ts';
import { buildStructure } from './structure.ts';
import type { StructureInput, TreeNode } from './structure.ts';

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
        docs.push({ fileName, readable: false, documentType: null, fields: [], owners: [], officers: [], links: [], notes: '', warnings: ['Only PDF, JPG and PNG documents can be read. Type in the details by hand.'] });
        continue;
      }
      try {
        docs.push(await extractFile(fileName, mime, f.buffer));
      } catch (e: any) {
        docs.push({ fileName, readable: false, documentType: null, fields: [], owners: [], officers: [], links: [], notes: '', warnings: [`Could not be read: ${String(e?.message ?? e).slice(0, 200)}`] });
      }
    }
    // Counts only: no names, numbers or file names in the audit log.
    audit(db, { orgId: tenantOf(res), actor: currentUser(res), category: 'CDD', action: 'DOCUMENT_READER_RUN', objectType: 'DOCUMENT_READER', objectId: 'session', details: { files: files.length, read: docs.filter((d) => d.readable).length } });
    const subjectType = req.body?.subjectType === 'COMPANY' ? 'COMPANY' : req.body?.subjectType === 'INDIVIDUAL' ? 'INDIVIDUAL' : null;
    const readable = docs.filter((d) => d.readable);
    const merged = mergeDocuments(readable);
    const hasCorporateDocs = readable.some((d) => d.documentType && CORPORATE_DOC_TYPES.has(d.documentType));
    const hasIdentityDocs = readable.some((d) => d.documentType && IDENTITY_DOC_TYPES.has(d.documentType));
    // An individual has no owners, officers or ownership structure: those parts are only returned for a company.
    const body = subjectType === 'INDIVIDUAL'
      ? { ...merged, fields: merged.fields.filter((f) => !COMPANY_KEYS.has(f.key)), owners: [], officers: [], links: [] }
      : merged;
    res.json({ model: status.model, subjectType, hasCorporateDocs, hasIdentityDocs, documents: docs, ...body });
  });

  const cleanStructure = (b: any): StructureInput => {
    const clean = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
    const kind = (v: unknown) => (v === 'person' || v === 'company' ? v : null);
    return {
      companyName: clean(b?.companyName, 200), jurisdiction: clean(b?.jurisdiction, 120),
      owners: (Array.isArray(b?.owners) ? b.owners : []).slice(0, 40).filter((o: any) => clean(o?.name, 200)).map((o: any) => ({ name: clean(o.name, 200), percent: typeof o.percent === 'number' && o.percent >= 0 && o.percent <= 100 ? o.percent : null, percentText: clean(o.percentText, 60), nationality: clean(o.nationality, 80) || null, kind: kind(o.kind), roles: (Array.isArray(o.roles) ? o.roles : []).slice(0, 5).map((x: unknown) => clean(x, 40)).filter(Boolean) })),
      officers: (Array.isArray(b?.officers) ? b.officers : []).slice(0, 40).filter((o: any) => clean(o?.name, 200)).map((o: any) => ({ name: clean(o.name, 200), role: clean(o.role, 40) || 'Other', kind: kind(o.kind), nationality: clean(o.nationality, 80) || null })),
      links: (Array.isArray(b?.links) ? b.links : []).slice(0, 80).filter((l: any) => clean(l?.owner, 200) && clean(l?.owned, 200)).map((l: any) => ({ owner: clean(l.owner, 200), owned: clean(l.owned, 200), percent: typeof l.percent === 'number' && l.percent >= 0 && l.percent <= 100 ? l.percent : null })),
    };
  };

  /** Boxes sent back by the chart editor: every text clipped, ids and parents checked so the result is always one tree with a single root. */
  const cleanTree = (v: unknown): TreeNode[] => {
    const clip = (x: unknown, n: number) => (typeof x === 'string' ? x.trim().slice(0, n) : '');
    const raw = (Array.isArray(v) ? v : []).slice(0, 120);
    const ids = new Set<string>();
    const out: TreeNode[] = [];
    for (const n of raw) {
      const id = clip(n?.id, 40);
      if (!id || ids.has(id)) continue;
      ids.add(id);
      out.push({
        id, parentId: typeof n?.parentId === 'string' && n.parentId ? clip(n.parentId, 40) : null, name: clip(n?.name, 200),
        kind: ['person', 'company', 'placeholder', 'blank'].includes(n?.kind) ? n.kind : 'blank', role: clip(n?.role, 80), percent: clip(n?.percent, 10).replace(/[^0-9.]/g, ''),
        nationality: clip(n?.nationality, 80), detail: clip(n?.detail, 300), edge: ['ownership', 'management', 'missing'].includes(n?.edge) ? n.edge : 'ownership',
      });
    }
    const roots = out.filter((n) => n.parentId === null);
    const keep = new Set<string>();
    const walk = (id: string) => { if (keep.has(id)) return; keep.add(id); out.filter((n) => n.parentId === id).forEach((n) => walk(n.id)); };
    if (roots[0]) walk(roots[0].id);
    return out.filter((n) => keep.has(n.id));
  };

  /** Builds the company structure chart from the (edited) owners, officers and links. Missing parts come back as marked empty boxes. */
  r.post('/structure', (req, res) => {
    const s = buildStructure(cleanStructure(req.body));
    audit(db, { orgId: tenantOf(res), actor: currentUser(res), category: 'CDD', action: 'DOCUMENT_READER_STRUCTURE', objectType: 'DOCUMENT_READER', objectId: 'session', details: { nodes: s.nodes.length, missing: s.missing.length } });
    res.json(s);
  });

  r.post('/pdf', async (req, res) => {
    const user = currentUser(res);
    const b = req.body ?? {};
    const clean = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : '');
    const fields = (Array.isArray(b.fields) ? b.fields : []).slice(0, 40).map((f: any) => ({ label: clean(f?.label, 80), value: clean(f?.value, 600), confidence: typeof f?.confidence === 'number' ? f.confidence : null, edited: f?.edited === true, warnings: (Array.isArray(f?.warnings) ? f.warnings : []).slice(0, 5).map((w: unknown) => clean(w, 200)) }));
    const owners = (Array.isArray(b.owners) ? b.owners : []).slice(0, 40).map((o: any) => ({ name: clean(o?.name, 200), percent: typeof o?.percent === 'number' ? o.percent : null, nationality: clean(o?.nationality, 80) }));
    const links = (Array.isArray(b.links) ? b.links : []).slice(0, 80).map((l: any) => ({ owner: clean(l?.owner, 200), owned: clean(l?.owned, 200), percent: typeof l?.percent === 'number' ? l.percent : null }));
    const sources = (Array.isArray(b.sources) ? b.sources : []).slice(0, 10).map((s: unknown) => clean(s, 200));
    // The chart is drawn from the boxes as the user left them (edited, added or deleted), not rebuilt from the tables.
    const structure = Array.isArray(b.structureNodes) ? { nodes: cleanTree(b.structureNodes), missing: (Array.isArray(b.structureMissing) ? b.structureMissing : []).slice(0, 20).map((m: unknown) => clean(m, 300)).filter(Boolean) } : null;
    const officers = structure ? cleanStructure(b).officers : [];
    const pdf = await buildReaderPdf({ firmName: one(db, 'SELECT name FROM organizations WHERE id = ?', tenantOf(res)).name, generatedBy: user.displayName, generatedAt: now(), fields, owners, officers, links, structure, sources });
    audit(db, { orgId: tenantOf(res), actor: user, category: 'CDD', action: 'DOCUMENT_READER_PDF', objectType: 'DOCUMENT_READER', objectId: 'session', details: { fields: fields.length } });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Length', String(pdf.length));
    res.setHeader('Content-Disposition', 'attachment; filename="document-reader-report.pdf"');
    res.setHeader('Cache-Control', 'private, no-store');
    res.end(pdf);
  });
  return r;
}
