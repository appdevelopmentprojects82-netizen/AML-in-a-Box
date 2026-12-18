import { Router } from 'express';
import type { NextFunction, Request, Response } from 'express';
import ExcelJS from 'exceljs';
import multer from 'multer';
import { all, newId, now, one, run, tx } from '../../platform/db.ts';
import { audit } from '../../platform/audit.ts';
import { requireRole } from '../../platform/auth.ts';
import { dmy } from '../../platform/dates.ts';
import { HttpError, bad, currentUser, tenantOf } from '../../platform/http.ts';
import type { Deps } from '../../platform/http.ts';
import { detectFileType } from '../m01-cdd/documents.ts';

/**
 * M11 Training Records. Staff AML training is recorded one row at a time or uploaded from the Excel template
 * (staff number, name, line manager, training name, training date). Records are append-only: they cannot be edited or deleted.
 */
const MAX_UPLOAD = 5 * 1024 * 1024;
const MAX_ROWS = 5000;
const HEADERS = ['Staff Number', 'Staff Name', 'Line Manager', 'Training Name', 'Training Date (dd-mmm-yyyy)'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const isoOf = (y: number, m: number, d: number) => {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : null;
};

/** Accepts a real Excel date, dd-mmm-yyyy, dd/mm/yyyy or yyyy-mm-dd. Anything else is rejected rather than guessed. */
export function parseTrainingDate(v: unknown): string | null {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return isoOf(v.getUTCFullYear(), v.getUTCMonth() + 1, v.getUTCDate());
  const s = String(v ?? '').trim();
  let m = /^(\d{1,2})[-\/ ]([A-Za-z]{3})[A-Za-z]*[-\/ ](\d{4})$/.exec(s);
  if (m) { const mi = MONTHS.indexOf(m[2].toLowerCase()); return mi < 0 ? null : isoOf(Number(m[3]), mi + 1, Number(m[1])); }
  m = /^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{4})$/.exec(s);
  if (m) return isoOf(Number(m[3]), Number(m[2]), Number(m[1]));
  m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return isoOf(Number(m[1]), Number(m[2]), Number(m[3]));
  return null;
}

const cellText = (v: ExcelJS.CellValue): string => {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return '';
  if (typeof v === 'object') {
    const o = v as any;
    if (o.richText) return o.richText.map((t: any) => t.text).join('').trim();
    if (o.text !== undefined) return String(o.text).trim();
    if (o.result !== undefined) return String(o.result).trim();
    return '';
  }
  return String(v).trim();
};
const norm = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '');
const COLS: { key: 'staffNo' | 'name' | 'manager' | 'training' | 'date'; any: string[] }[] = [
  { key: 'staffNo', any: ['staffnumber', 'staffno', 'staffid', 'employeenumber', 'employeeno'] },
  { key: 'name', any: ['staffname', 'name', 'employeename'] },
  { key: 'manager', any: ['linemanager', 'manager'] },
  { key: 'training', any: ['trainingname', 'training', 'course'] },
  { key: 'date', any: ['trainingdateddmmmyyyy', 'trainingdate', 'date'] },
];

export function trainingRoutes(deps: Deps): Router {
  const { db } = deps;
  const r = Router();
  r.use(requireRole('FIRM_ADMIN', 'COMPLIANCE_OFFICER', 'BUSINESS_HEAD', 'CDD_MAKER', 'CDD_CHECKER', 'READ_ONLY_AUDITOR'));
  const writers = requireRole('FIRM_ADMIN', 'COMPLIANCE_OFFICER', 'BUSINESS_HEAD');
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_UPLOAD, files: 1, fields: 3 } });
  const single = (req: Request, res: Response, next: NextFunction) => upload.single('file')(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError) return next(err.code === 'LIMIT_FILE_SIZE' ? new HttpError(413, 'FILE_TOO_LARGE', 'The file may be at most 5 MB') : bad('Upload could not be processed'));
    next(err);
  });
  const dto = (t: any) => ({ id: t.id, staffNo: t.staff_no, staffName: t.staff_name, lineManager: t.line_manager, trainingName: t.training_name, trainingDate: t.training_date, source: t.source, createdAt: t.created_at });

  const list = (orgId: string, q: string, from: string, to: string) => {
    const where = ['org_id = ?']; const params: string[] = [orgId];
    if (/^\d{4}-\d{2}-\d{2}$/.test(from)) { where.push('training_date >= ?'); params.push(from); }
    if (/^\d{4}-\d{2}-\d{2}$/.test(to)) { where.push('training_date <= ?'); params.push(to); }
    const text = q.trim().toLowerCase();
    return all(db, `SELECT * FROM m11_training WHERE ${where.join(' AND ')} ORDER BY training_date DESC, rowid DESC`, ...params).map(dto)
      .filter((t) => !text || [t.staffNo, t.staffName, t.lineManager, t.trainingName].some((x) => x.toLowerCase().includes(text)));
  };
  const insert = (orgId: string, userId: string, row: { staffNo: string; name: string; manager: string; training: string; iso: string }, source: 'MANUAL' | 'UPLOAD', batch: string | null) => {
    run(db, `INSERT INTO m11_training (id, org_id, staff_no, staff_name, line_manager, training_name, training_date, source, batch_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      newId(), orgId, row.staffNo, row.name, row.manager, row.training, row.iso, source, batch, userId, now());
  };
  const exists = (orgId: string, staffNo: string, training: string, iso: string) =>
    !!one(db, 'SELECT 1 AS x FROM m11_training WHERE org_id = ? AND lower(staff_no) = lower(?) AND lower(training_name) = lower(?) AND training_date = ?', orgId, staffNo, training, iso);

  r.get('/', (req, res) => {
    const items = list(tenantOf(res), String(req.query.q ?? '').slice(0, 100), String(req.query.from ?? ''), String(req.query.to ?? ''));
    res.json({ total: items.length, items: items.slice(0, 1000), canWrite: currentUser(res).roles.some((x) => ['FIRM_ADMIN', 'COMPLIANCE_OFFICER', 'BUSINESS_HEAD'].includes(x)) });
  });

  r.post('/', writers, (req, res) => {
    const user = currentUser(res); const orgId = tenantOf(res);
    const clip = (v: unknown, n: number) => String(v ?? '').trim().slice(0, n);
    const row = { staffNo: clip(req.body?.staffNo, 40), name: clip(req.body?.staffName, 120), manager: clip(req.body?.lineManager, 120), training: clip(req.body?.trainingName, 200), iso: parseTrainingDate(req.body?.trainingDate) ?? '' };
    if (!row.staffNo || !row.name || !row.manager || !row.training) throw bad('Staff number, name, line manager and training name are all required');
    if (!row.iso) throw bad('Enter the training date as dd-mmm-yyyy, for example 18-Dec-2026');
    if (exists(orgId, row.staffNo, row.training, row.iso)) throw new HttpError(409, 'DUPLICATE', 'This training record already exists');
    tx(db, () => {
      insert(orgId, user.id, row, 'MANUAL', null);
      audit(db, { orgId, actor: user, category: 'CDD', action: 'TRAINING_RECORD_ADDED', objectType: 'TRAINING', objectId: 'record', details: { source: 'MANUAL' } });
    });
    res.status(201).json({ ok: true });
  });

  r.get('/template.xlsx', async (_req, res) => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Training records');
    ws.columns = HEADERS.map((h, i) => ({ header: h, key: String(i), width: [16, 26, 26, 36, 28][i] }));
    ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF14233B' } };
    ws.getColumn(5).numFmt = 'dd-mmm-yyyy';
    ws.getColumn(1).numFmt = '@';
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    const help = wb.addWorksheet('How to fill in');
    help.columns = [{ width: 110 }];
    ['Fill in one row per person per training, on the "Training records" sheet, starting at row 2.',
      'Staff Number, Staff Name, Line Manager, Training Name and Training Date are all required.',
      'Training Date: type a date such as 18-Dec-2026, or use an Excel date cell. Dates are shown as dd-mmm-yyyy.',
      'Do not rename or reorder the columns. Rows that repeat a record already held (same staff number, training and date) are skipped.',
      'Save the file as .xlsx and upload it on the Training Records page.'].forEach((t) => help.addRow([t]));
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="Training_Records_Template.xlsx"');
    res.setHeader('Cache-Control', 'private, no-store');
    res.end(buf);
  });

  r.get('/export.xlsx', async (req, res) => {
    const items = list(tenantOf(res), String(req.query.q ?? '').slice(0, 100), String(req.query.from ?? ''), String(req.query.to ?? ''));
    const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Training records');
    ws.columns = HEADERS.map((h, i) => ({ header: h, key: String(i), width: [16, 26, 26, 36, 28][i] }));
    ws.getRow(1).font = { bold: true };
    for (const t of items) ws.addRow([t.staffNo, t.staffName, t.lineManager, t.trainingName, dmy(t.trainingDate)]);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="Training_Records.xlsx"');
    res.setHeader('Cache-Control', 'private, no-store');
    res.end(Buffer.from(await wb.xlsx.writeBuffer()));
  });

  r.post('/upload', writers, single, async (req, res) => {
    const user = currentUser(res); const orgId = tenantOf(res);
    if (!req.file) throw bad('Choose the filled Excel file');
    if (!detectFileType('x.xlsx', req.file.buffer) || !/\.xlsx$/i.test(req.file.originalname)) throw new HttpError(415, 'FILE_TYPE_NOT_ALLOWED', 'Upload an Excel (.xlsx) file made from the template');
    const wb = new ExcelJS.Workbook();
    try { await wb.xlsx.load(req.file.buffer as any); } catch { throw bad('The file could not be read as an Excel workbook'); }
    const ws = wb.worksheets[0];
    if (!ws) throw bad('The workbook has no sheets');
    const head = ws.getRow(1);
    const col: Partial<Record<(typeof COLS)[number]['key'], number>> = {};
    head.eachCell((cell, n) => { const h = norm(cellText(cell.value)); const c = COLS.find((x) => x.any.includes(h) && col[x.key] === undefined); if (c) col[c.key] = n; });
    const missing = COLS.filter((c) => col[c.key] === undefined).map((c) => HEADERS[COLS.indexOf(c)]);
    if (missing.length) throw bad(`The first row must have these columns (use the template): ${missing.join(', ')}`);
    if (ws.rowCount - 1 > MAX_ROWS) throw bad(`At most ${MAX_ROWS} rows per upload`);
    const batch = newId();
    const result = { imported: 0, duplicates: 0, errors: [] as { row: number; message: string }[] };
    tx(db, () => {
      for (let i = 2; i <= ws.rowCount; i++) {
        const row = ws.getRow(i);
        const get = (k: keyof typeof col) => row.getCell(col[k]!).value;
        const staffNo = cellText(get('staffNo')); const name = cellText(get('name')); const manager = cellText(get('manager')); const training = cellText(get('training'));
        const rawDate = get('date'); const dateCell = rawDate && typeof rawDate === 'object' && !(rawDate instanceof Date) ? (rawDate as any).result ?? (rawDate as any).text : rawDate;
        if (!staffNo && !name && !manager && !training && !dateCell) continue;               // blank row
        const iso = parseTrainingDate(dateCell);
        const problems = [!staffNo && 'staff number', !name && 'staff name', !manager && 'line manager', !training && 'training name'].filter(Boolean) as string[];
        if (problems.length) { result.errors.push({ row: i, message: `Missing ${problems.join(', ')}` }); continue; }
        if (!iso) { result.errors.push({ row: i, message: 'The training date is missing or not a valid date (use dd-mmm-yyyy)' }); continue; }
        const rec = { staffNo: staffNo.slice(0, 40), name: name.slice(0, 120), manager: manager.slice(0, 120), training: training.slice(0, 200), iso };
        if (exists(orgId, rec.staffNo, rec.training, iso)) { result.duplicates++; continue; }
        insert(orgId, user.id, rec, 'UPLOAD', batch);
        result.imported++;
      }
      audit(db, { orgId, actor: user, category: 'CDD', action: 'TRAINING_UPLOAD', objectType: 'TRAINING', objectId: batch, details: { imported: result.imported, duplicates: result.duplicates, errors: result.errors.length } });
    });
    res.json(result);
  });
  return r;
}
