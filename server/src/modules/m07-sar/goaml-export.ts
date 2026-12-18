import fs from 'node:fs';
import JSZip from 'jszip';
import { Pdf } from '../../platform/pdf-kit.ts';
import { dmy } from '../../platform/dates.ts';
import { FORMS, STATUS_TEXT } from './goaml.ts';
import type { Payload } from './goaml.ts';

/**
 * Word export: the ORIGINAL template for the report type is opened, each section table is copied once per record, and the
 * placeholders ({{field}} or {{group.field}}) are replaced. Fonts, colours, margins, headers, footers and section order are the
 * template's own; the master files are never modified. A dash stands for a value that is missing, never for zero.
 */
const TABLE = /<w:tbl>[\s\S]*?<\/w:tbl>/g;
const SPACER = '<w:p><w:pPr><w:spacing w:before="0" w:after="120"/></w:pPr></w:p>';
// eslint-disable-next-line no-control-regex
const xmlText = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const mismatch = () => new Error('Template version mismatch');

export function displayValue(v: unknown, type?: string): string {
  if (v === null || v === undefined || v === '') return '\u2014';
  const s = String(v);
  if (type === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(s)) return dmy(s);
  if (type === 'datetime') {
    const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(s);
    if (m) return `${dmy(m[1])} ${m[2]}${/([+-]\d{2}:\d{2}|Z)$/.test(s) ? ` (${s.slice(-6) === 'Z' || s.endsWith('Z') ? 'UTC' : s.slice(-6)})` : ''}`;
  }
  return s;
}

function fillRun(xml: string, placeholder: string, value: string): string {
  const re = new RegExp(`<w:t(?: [^>]*)?>${placeholder.replace(/[{}.]/g, '\\$&')}</w:t>`);
  if (!re.test(xml)) throw mismatch();
  const parts = value.split('\n').map(xmlText);
  return xml.replace(re, () => `<w:t xml:space="preserve">${parts.join('</w:t><w:br/><w:t xml:space="preserve">')}</w:t>`);
}

export async function renderDocx(templateDir: URL, code: string, payload: Payload, workflowText: string): Promise<Buffer> {
  const spec = FORMS[code];
  const zip = await JSZip.loadAsync(fs.readFileSync(new URL(`${code}.docx`, templateDir)));
  const file = zip.file('word/document.xml');
  if (!file) throw mismatch();
  const xml = await file.async('string');
  const tables = xml.match(TABLE) ?? [];
  if (tables.length !== spec.sections.length) throw mismatch();
  let index = 0;
  const out = xml.replace(TABLE, (tbl) => {
    const section = spec.sections[index++];
    if ((tbl.match(/<w:tbl>/g) ?? []).length !== 1 || (tbl.match(/<w:tr[ >]/g) ?? []).length !== section.fields.length) throw mismatch();
    const records: Record<string, any>[] = section.repeat ? (Array.isArray(payload[section.repeat]) ? payload[section.repeat] : []) : [payload];
    const clones = (records.length ? records : [{}]).map((rec, n, all) => {
      let t = tbl;
      for (const f of section.fields) {
        const ph = `{{${section.repeat ? `${section.repeat}.` : ''}${f.key}}}`;
        let v = rec[f.key];
        if (!section.repeat && f.key === 'workflow') v = workflowText;
        t = fillRun(t, ph, displayValue(v, f.type));
      }
      if (all.length > 1) {
        const first = /<w:t(?: [^>]*)?>([^<]*)<\/w:t>/.exec(t);
        if (!first) throw mismatch();
        t = t.replace(first[0], `<w:t xml:space="preserve">${n + 1} / ${all.length}   ${first[1]}</w:t>`);
      }
      return t;
    });
    return clones.join(SPACER);
  });
  zip.file('word/document.xml', out);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

export async function renderPdf(code: string, payload: Payload, meta: { reference: string; status: string; version: number; firmName: string; generatedBy: string; approvedBy?: string | null; approvedAt?: string | null }): Promise<Buffer> {
  const spec = FORMS[code];
  const pdf = new Pdf(`${spec.name} ${meta.reference}`, `${code} - internal record - separate goAML filing required`, { generatedBy: meta.generatedBy, generatedAt: new Date().toISOString() });
  pdf.banner(spec.name, `${meta.reference}  |  Version ${meta.version}  |  ${STATUS_TEXT[meta.status] ?? meta.status}${meta.approvedBy ? `  |  Approved by ${meta.approvedBy}${meta.approvedAt ? ` on ${dmy(meta.approvedAt)}` : ''}` : ''}`);
  for (const s of spec.sections) {
    const records: Record<string, any>[] = s.repeat ? (Array.isArray(payload[s.repeat]) ? payload[s.repeat] : []) : [payload];
    const title = s.title.split('/')[0].trim();
    (records.length ? records : [{}]).forEach((rec, n, all) => {
      pdf.heading(all.length > 1 ? `${title} ${n + 1} / ${all.length}` : title);
      for (const f of s.fields) pdf.row(f.label, displayValue(!s.repeat && f.key === 'workflow' ? `${STATUS_TEXT[meta.status] ?? meta.status}${rec[f.key] ? ` - ${rec[f.key]}` : ''}` : rec[f.key], f.type).replace('\u2014', '-'));
    });
  }
  return pdf.finish();
}
