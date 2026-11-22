import crypto from 'node:crypto';
import * as XLSX from 'xlsx';
import type { ParsedEntry, ParsedList } from './un-parser.ts';

/**
 * Parses the UAE Local Terrorist List workbook published by the Executive Office for Control and Non-Proliferation
 * (EOCN) as a legacy Excel file with Arabic sheet titles and headers. Layout as read from the real file on 22 Nov 2026:
 *   - listed individuals ("الأفراد المدرجين ..."), listed organizations ("التنظيمات المدرجة ...") and listed entities
 *     ("الكيانات المدرجة ...") are screened;
 *   - sheets of persons/entities REMOVED from the list ("... المرفوعة ...") are never screened;
 *   - columns are located by their header text, and the parser refuses the file if a required column is missing,
 *     so a changed layout produces a visible failure instead of silently wrong data.
 */
const norm = (v: unknown): string => String(v ?? '').replace(/\s+/g, ' ').trim();
const isBlank = (s: string) => s === '' || /^[-–—]+$/.test(s);
const MAX_COMMENT = 1500;

type Kind = 'INDIVIDUAL' | 'ENTITY';
const PREFIX: Record<string, string> = { INDIVIDUAL: 'IND', ORGANIZATION: 'ORG', ENTITY: 'ENT' };

/** Which kind of listed sheet is this, judging by its Arabic title? Null for removed or unrelated sheets. */
function sheetKind(title: string): { kind: Kind; prefix: string } | null {
  if (title.includes('المرفوع')) return null;                  // removed from the list
  if (title.includes('الأفراد') && title.includes('المدرج')) return { kind: 'INDIVIDUAL', prefix: PREFIX.INDIVIDUAL };
  if (title.includes('التنظيمات') && title.includes('المدرج')) return { kind: 'ENTITY', prefix: PREFIX.ORGANIZATION };
  if (title.includes('الكيانات') && title.includes('المدرج')) return { kind: 'ENTITY', prefix: PREFIX.ENTITY };
  return null;
}

/** Birth year from "1/1/65", "7/13/89", "1959" and similar. Two-digit years are expanded to the nearest past century. */
export function birthYearOf(text: string): number | null {
  const parts = text.split(/[\/.\- ]+/).filter(Boolean);
  const last = parts[parts.length - 1];
  if (!last || !/^\d+$/.test(last)) return null;
  if (last.length === 4) return Number(last);
  if (last.length === 2) {
    const yy = Number(last);
    return yy > new Date().getUTCFullYear() % 100 ? 1900 + yy : 2000 + yy;
  }
  return null;
}

export function parseUaeLocalList(buf: Buffer): ParsedList {
  const wb = XLSX.read(buf, { type: 'buffer', cellDates: false, sheetRows: 5000 });
  const entries: ParsedEntry[] = [];
  let listedSheets = 0;

  for (const sheetName of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[sheetName], { header: 1, defval: '', raw: false });
    const info = sheetKind(norm(rows[0]?.[0]));
    if (!info) continue;
    listedSheets++;
    const headerAt = rows.findIndex((r) => norm(r[0]) === '#');
    if (headerAt < 0) throw new Error(`UAE list sheet layout changed: no header row ("#") in a listed sheet`);
    const headers = rows[headerAt].map(norm);
    const find = (pred: (h: string) => boolean) => headers.findIndex(pred);
    const latin = find((h) => h.includes('الاسم الكامل') && h.includes('اللاتينية'));
    const arabic = find((h) => h.includes('الاسم الكامل') && h.includes('العربية'));
    const aka = find((h) => h === 'الاسم');
    const nationality = find((h) => h.includes('الجنسية'));
    const born = find((h) => h.includes('تاريخ الميلاد'));
    const other = find((h) => h.includes('معلومات أخرى'));
    if (latin < 0) throw new Error('UAE list sheet layout changed: the Latin full-name column was not found');

    for (const row of rows.slice(headerAt + 1)) {
      const num = norm(row[0]);
      if (!/^\d+$/.test(num)) continue;
      const cell = (i: number) => (i >= 0 ? norm(row[i]) : '');
      const latinName = cell(latin);
      const arabicName = cell(arabic);
      const akaName = cell(aka);
      const primary = !isBlank(latinName) ? latinName : !isBlank(arabicName) ? arabicName : '';
      if (!primary) continue;
      const names: ParsedEntry['names'] = [{ name: primary, kind: 'PRIMARY' }];
      const seen = new Set([primary]);
      for (const n of [arabicName, akaName]) {
        if (!isBlank(n) && !seen.has(n)) { seen.add(n); names.push({ name: n, kind: 'ORIGINAL_SCRIPT' }); }
      }
      const bornText = cell(born);
      const year = info.kind === 'INDIVIDUAL' && !isBlank(bornText) ? birthYearOf(bornText) : null;
      const note = cell(other);
      const nat = cell(nationality);
      const entry = {
        ref: `${info.prefix}-${num}`, entryType: info.kind, primaryName: primary, names,
        birthYears: year ? [year] : [], birthText: !isBlank(bornText) && info.kind === 'INDIVIDUAL' ? [bornText] : [],
        nationalities: !isBlank(nat) ? [nat] : [], committee: 'UAE Local Terrorist List',
        listedOn: /لسنة\s*(\d{4})/.exec(note)?.[1] ?? null, comments: !isBlank(note) ? note.slice(0, MAX_COMMENT) : null,
      };
      const contentHash = crypto.createHash('sha256').update(JSON.stringify([entry.entryType, entry.names, entry.birthYears])).digest('hex');
      entries.push({ ...entry, contentHash });
    }
  }
  if (listedSheets === 0) throw new Error('Not the UAE Local Terrorist List: no sheet of listed individuals, organizations or entities was found');
  return { generatedAt: null, entries };
}
