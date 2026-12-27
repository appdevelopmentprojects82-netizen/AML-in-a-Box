import { Router } from 'express';
import multer from 'multer';
import ExcelJS from 'exceljs';
import { requireRole } from '../../platform/auth.ts';
import { all } from '../../platform/db.ts';
import { dmy } from '../../platform/dates.ts';
import { bad, currentUser, notFound, tenantOf } from '../../platform/http.ts';
import type { Deps } from '../../platform/http.ts';
import { MAX_FILES_PER_UPLOAD, MAX_UPLOAD_BYTES, detectFileType, safeFileName } from '../m01-cdd/documents.ts';
import { LISTING_CATEGORIES, WATCH_APPROVER_ROLES, addWatchEntry, attachWatchFiles, decideRequest, decideWatchEntry, deleteWatchDraft, listWatchlist, requestAmendment, requestRemoval, watchApprovals, watchRequests } from './watchlist.ts';

/** M04 Internal Watchlist API. Tenant always comes from the session. */
export function watchlistRoutes(deps: Deps): Router {
  const { db, store } = deps;
  const r = Router();
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_UPLOAD_BYTES, files: MAX_FILES_PER_UPLOAD, fields: 30 } });
  r.use(requireRole('CDD_MAKER', 'CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER', 'READ_ONLY_AUDITOR'));
  const writers = requireRole('CDD_MAKER', 'CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER');

  /** Checks the files first, then stores them; returns what to record. Nothing is stored when one file is refused. */
  const readFiles = (files: Express.Multer.File[] | undefined) => {
    const out: { name: string; mime: string; size: number; content: Buffer }[] = [];
    for (const f of files ?? []) {
      const name = safeFileName(Buffer.from(f.originalname, 'latin1').toString('utf8'));
      const type = detectFileType(name, f.buffer);
      if (!type) throw bad(`"${name}" is not an accepted file. Use PDF, JPG, PNG, Word or Excel.`);
      out.push({ name, mime: type.mime, size: f.size, content: f.buffer });
    }
    return out;
  };
  const keep = (files: ReturnType<typeof readFiles>, orgId: string) => files.map((f) => ({ name: f.name, mime: f.mime, size: f.size, key: store.put(orgId, f.content) }));
  const uploadErr = (fn: (req: any, res: any) => void) => (req: any, res: any, next: any) => {
    upload.array('files', MAX_FILES_PER_UPLOAD)(req, res, (err: unknown) => {
      if (err instanceof multer.MulterError) return next(bad(err.code === 'LIMIT_FILE_SIZE' ? 'A file is larger than 10 MB' : 'You can attach up to 10 files'));
      if (err) return next(err);
      try { fn(req, res); } catch (e) { next(e); }
    });
  };

  r.get('/', (req, res) => {
    const roles = currentUser(res).roles;
    const can = roles.some((x) => ['CDD_MAKER', 'CDD_CHECKER', 'BUSINESS_HEAD', 'COMPLIANCE_OFFICER'].includes(x));
    res.json({
      items: listWatchlist(db, tenantOf(res), typeof req.query.q === 'string' ? req.query.q.slice(0, 100) : '',
        { status: typeof req.query.status === 'string' ? req.query.status : undefined, category: typeof req.query.category === 'string' ? req.query.category : undefined }),
      categories: LISTING_CATEGORIES,
      canAdd: can, canRemove: can, canAmend: can,
      canApprove: roles.some((x) => WATCH_APPROVER_ROLES.includes(x)),
    });
  });

  /** Entries and requests waiting for this person's decision (for My queue). */
  r.get('/queue', (_req, res) => res.json({ approvals: watchApprovals(db, tenantOf(res), currentUser(res)), requests: watchRequests(db, tenantOf(res), currentUser(res)) }));

  /** The whole database as an Excel file. */
  r.get('/export.xlsx', async (_req, res) => {
    const items = listWatchlist(db, tenantOf(res), '');
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Internal watchlist');
    ws.columns = [
      { header: 'WL No.', key: 'number', width: 11 }, { header: 'Name', key: 'name', width: 34 }, { header: 'Listing category', key: 'category', width: 26 }, { header: 'Restriction', key: 'restriction', width: 13 },
      { header: 'Status', key: 'status', width: 22 }, { header: 'Reason', key: 'reason', width: 50 }, { header: 'Passport / registration number', key: 'passportNo', width: 24 }, { header: 'National ID', key: 'nationalId', width: 20 },
      { header: 'Date of birth', key: 'dob', width: 14 }, { header: 'Nationality', key: 'nationality', width: 16 }, { header: 'Place of birth', key: 'pob', width: 18 }, { header: 'Address', key: 'address', width: 36 },
      { header: 'Added by', key: 'by', width: 20 }, { header: 'Added on', key: 'on', width: 14 }, { header: 'Removal reason', key: 'removal', width: 40 }, { header: 'Removed on', key: 'removedOn', width: 14 },
    ];
    const label = (s: string) => (s === 'PENDING_APPROVAL' ? 'Waiting for approval' : s === 'ACTIVE' ? 'Active' : s === 'REJECTED' ? 'Rejected' : 'Suspended (removed)');
    const names = new Intl.DisplayNames(['en'], { type: 'region' });
    for (const e of items) {
      ws.addRow({ number: e.number, name: e.name, category: e.category ?? '', restriction: e.restriction === 'PROHIBITED' ? 'Prohibited' : 'Restricted', status: label(e.status), reason: e.reason, passportNo: e.passportNo ?? '', nationalId: e.nationalId ?? '',
        dob: dmy(e.dateOfBirth), nationality: e.nationality ? names.of(e.nationality) ?? e.nationality : '', pob: e.placeOfBirth ?? '', address: e.address ?? '', by: e.createdBy ?? '', on: dmy(e.createdAt.slice(0, 10)),
        removal: e.suspensionReason ?? '', removedOn: e.suspendedAt ? dmy(e.suspendedAt.slice(0, 10)) : '' });
    }
    ws.getRow(1).font = { bold: true }; ws.views = [{ state: 'frozen', ySplit: 1 }];
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="internal-watchlist.xlsx"');
    res.send(buf);
  });

  r.get('/files/:fileId', (req, res) => {
    const f = all(db, 'SELECT * FROM m04_watchlist_files WHERE id = ? AND org_id = ?', String(req.params.fileId), tenantOf(res))[0];
    if (!f || !store.isAvailable(f.storage_key, f.size_bytes)) throw notFound();
    res.setHeader('Content-Type', f.mime_type);
    res.setHeader('Content-Disposition', `attachment; filename="${String(f.file_name).replace(/[^\w.\- ]/g, '_')}"`);
    store.read(f.storage_key).pipe(res);
  });

  // ---- additions ---------------------------------------------------------------------------------------------------
  r.post('/', writers, uploadErr((req, res) => {
    const files = readFiles(req.files);
    const user = currentUser(res);
    const e = addWatchEntry(db, user, req.body);
    if (files.length) attachWatchFiles(db, user, e.id, null, keep(files, user.orgId!));
    res.status(201).json(e);
  }));
  r.post('/:id/decide', requireRole(...WATCH_APPROVER_ROLES), (req, res) => {
    const decision = req.body?.decision === 'APPROVE' ? 'APPROVE' : req.body?.decision === 'REJECT' ? 'REJECT' : null;
    if (!decision) throw bad('Choose approve or reject');
    const e = decideWatchEntry(db, currentUser(res), String(req.params.id), decision, typeof req.body?.note === 'string' ? req.body.note.slice(0, 1000) : '');
    if (!e) throw notFound();
    res.json(e);
  });
  /** The person who added an entry deletes it while it is still waiting for a checker. */
  r.delete('/:id/draft', writers, (req, res) => {
    if (!deleteWatchDraft(db, currentUser(res), String(req.params.id))) throw notFound();
    res.status(204).end();
  });

  // ---- removals and amendments: both go to a checker ----------------------------------------------------------------
  /** A removal, raised from the basic details of the customer (or the WL number) and the reason. */
  r.post('/removals', writers, uploadErr((req, res) => {
    const files = readFiles(req.files);
    const user = currentUser(res);
    const { requestId, entryId } = requestRemoval(db, user, req.body);
    if (files.length) attachWatchFiles(db, user, entryId, requestId, keep(files, user.orgId!));
    res.status(201).json({ requestId, entryId });
  }));
  /** The same removal, raised from a row of the database. */
  r.delete('/:id', writers, (req, res) => {
    const { requestId, entryId } = requestRemoval(db, currentUser(res), { entryId: String(req.params.id), reason: req.body?.reason });
    res.status(202).json({ requestId, entryId });
  });
  r.post('/:id/amendment', writers, uploadErr((req, res) => {
    const files = readFiles(req.files);
    const user = currentUser(res);
    const { requestId, entryId } = requestAmendment(db, user, String(req.params.id), req.body);
    if (files.length) attachWatchFiles(db, user, entryId, requestId, keep(files, user.orgId!));
    res.status(201).json({ requestId, entryId });
  }));
  r.post('/requests/:rid/decide', requireRole(...WATCH_APPROVER_ROLES), (req, res) => {
    const decision = req.body?.decision === 'APPROVE' ? 'APPROVE' : req.body?.decision === 'REJECT' ? 'REJECT' : null;
    if (!decision) throw bad('Choose approve or reject');
    if (!decideRequest(db, currentUser(res), String(req.params.rid), decision, typeof req.body?.note === 'string' ? req.body.note.slice(0, 1000) : '')) throw notFound();
    res.json({ ok: true });
  });
  return r;
}
