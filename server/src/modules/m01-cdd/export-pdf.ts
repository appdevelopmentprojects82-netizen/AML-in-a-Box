import PDFDocument from 'pdfkit';
import type { FieldDef, TemplateDefinition } from './template.ts';
import type { TrailEntry } from './case-trail.ts';

export interface CddPdfInput {
  firmName: string;
  generatedBy: string;
  generatedAt: string;
  customer: { customerNumber: string; customerType: string; status: string; displayLabel: string | null; createdAt: string; createdBy: string };
  revision: {
    revisionNo: number; state: string; maker: string; submittedAt: string | null; closedAt: string | null;
    answers: Record<string, any>; template: { name: string; version: number; definition: TemplateDefinition };
  };
  documents: { id: string; categoryId: string; fileName: string; sizeBytes: number; sha256: string; uploadedBy: string; uploadedAt: string; documentDate: string | null }[];
  trail: TrailEntry[];
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const regions = new Intl.DisplayNames(['en'], { type: 'region' });
const words = (code: string) => code.toLowerCase().replaceAll('_', ' ').replace(/^./, (ch) => ch.toUpperCase());
const stamp = (iso: string | null) => (iso ? `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC` : '-');

export function show(f: FieldDef, v: any, docs: CddPdfInput['documents']): string {
  if (v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0)) return '-';
  switch (f.type) {
    case 'yesno': return v ? 'Yes' : 'No';
    case 'select': return f.options?.find((o) => o.value === v)?.label ?? String(v);
    case 'multiselect': return (v as string[]).map((x) => f.options?.find((o) => o.value === x)?.label ?? x).join(', ');
    case 'country': try { return regions.of(v) ?? String(v); } catch { return String(v); }
    case 'document': return docs.find((d) => d.id === v)?.fileName ?? 'Attached document';
    case 'date': { const [y, m, d] = String(v).split('-').map(Number); return y && m && d ? `${d} ${MONTHS[m - 1]} ${y}` : String(v); }
    case 'number': return f.format === 'amount' && typeof v === 'number'
      ? v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : String(v);
    default: return String(v);
  }
}

/**
 * Renders one CDD revision as a PDF: record details, every answer, the list of attached documents (not the
 * files themselves) and the case audit trail. The built-in PDF fonts cover Latin text only; other characters
 * are replaced by "?" and the document says so.
 */
export function buildCddPdf(input: CddPdfInput): Promise<Buffer> {
  let replaced = false;
  const t = (s: unknown) => String(s ?? '').replace(/\r/g, '').replace(/[^\n\x20-\x7e\xa0-\xff]/g, (ch) => {
    const plain: Record<string, string> = { '‘': "'", '’': "'", '“': '"', '”': '"', '–': '-', '—': '-', '…': '...', '\t': ' ' };
    if (plain[ch] !== undefined) return plain[ch];
    replaced = true;
    return '?';
  });

  const doc = new PDFDocument({ size: 'A4', margins: { top: 56, bottom: 56, left: 50, right: 50 }, bufferPages: true,
    info: { Title: `CDD record ${input.customer.customerNumber}`, Creator: 'AML-in-a-Box prototype' } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => { doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject); });

  const width = doc.page.width - 100;
  const heading = (text: string) => {
    if (doc.y > doc.page.height - 120) doc.addPage();
    doc.moveDown(0.8).font('Helvetica-Bold').fontSize(12).fillColor('#1a3a6b').text(t(text), { width });
    doc.moveTo(50, doc.y + 2).lineTo(50 + width, doc.y + 2).strokeColor('#c4ccd8').lineWidth(0.5).stroke();
    doc.moveDown(0.4).fillColor('#000');
  };
  const row = (label: string, value: string) => {
    doc.font('Helvetica-Bold').fontSize(9).fillColor('#444').text(t(label), { width });
    doc.font('Helvetica').fontSize(10).fillColor('#000').text(t(value), { width, indent: 8 });
    doc.moveDown(0.25);
  };

  const { customer: c, revision: r } = input;
  doc.font('Helvetica-Bold').fontSize(16).text('Customer Due Diligence record', { width });
  doc.font('Helvetica').fontSize(10).fillColor('#444').text(t(input.firmName), { width });
  doc.moveDown(0.3).fontSize(8).fillColor('#a04000')
    .text('Prototype output for testing with synthetic data. Not legally reviewed. This is not a regulatory filing.', { width });
  doc.fillColor('#000');

  heading('Record');
  row('Customer number', c.customerNumber);
  if (c.displayLabel) row('Customer', c.displayLabel);
  row('Customer type', words(c.customerType));
  row('Current status of the case', words(c.status));
  row('Revision shown', `Revision ${r.revisionNo} (${words(r.state)}), prepared by ${r.maker}`);
  row('Form used', `${r.template.name}, version ${r.template.version}`);
  row('Submitted', stamp(r.submittedAt));
  row('Case created', `${stamp(c.createdAt)} by ${c.createdBy}`);

  const def = r.template.definition;
  for (const s of def.sections) {
    heading(s.title);
    const fieldsOf = (item: any) => s.fields.filter((f) => !f.deprecated || (item?.[f.id] !== undefined && item?.[f.id] !== null && item?.[f.id] !== ''));
    if (!s.repeatable) {
      const item = r.answers[s.id] ?? {};
      for (const f of fieldsOf(item)) row(f.label, show(f, item[f.id], input.documents));
      continue;
    }
    const items: any[] = Array.isArray(r.answers[s.id]) ? r.answers[s.id] : [];
    if (items.length === 0) doc.font('Helvetica').fontSize(10).text('None recorded.', { width });
    items.forEach((item, i) => {
      doc.font('Helvetica-Bold').fontSize(10).text(`Entry ${i + 1}`, { width });
      doc.moveDown(0.2);
      for (const f of fieldsOf(item)) row(f.label, show(f, item[f.id], input.documents));
    });
  }

  heading(`Documents attached to this revision (${input.documents.length})`);
  if (input.documents.length === 0) doc.font('Helvetica').fontSize(10).text('No documents attached.', { width });
  input.documents.forEach((d, i) => {
    const category = def.documentCategories.find((x) => x.id === d.categoryId)?.label ?? d.categoryId;
    row(`${i + 1}. ${d.fileName}`,
      `${category} - ${Math.max(1, Math.round(d.sizeBytes / 1024))} KB${d.documentDate ? ` - dated ${d.documentDate}` : ''}\n` +
      `Uploaded ${stamp(d.uploadedAt)} by ${d.uploadedBy}\nSHA-256 ${d.sha256}`);
  });
  doc.font('Helvetica-Oblique').fontSize(8).fillColor('#444').text('The files themselves are not included in this PDF.', { width }).fillColor('#000');

  heading('Case audit trail');
  for (const e of input.trail) {
    row(`${stamp(e.at)} - ${e.action}`, `${e.actor}${e.revisionNo ? ` - revision ${e.revisionNo}` : ''}${e.comment ? `\nComment: ${e.comment}` : ''}`);
  }

  if (replaced) {
    doc.moveDown(0.8).font('Helvetica-Oblique').fontSize(8).fillColor('#a04000')
      .text('Note: some characters (for example Arabic script) cannot be shown in this PDF and appear as "?". The record in the system holds the original text.', { width });
  }

  const pages = doc.bufferedPageRange();
  for (let i = 0; i < pages.count; i++) {
    doc.switchToPage(pages.start + i);
    doc.page.margins.bottom = 0; // writing inside the bottom margin must not start a new page
    doc.font('Helvetica').fontSize(8).fillColor('#666').text(
      t(`${c.customerNumber} - revision ${r.revisionNo} - generated ${stamp(input.generatedAt)} by ${input.generatedBy} - page ${i + 1} of ${pages.count}`),
      50, doc.page.height - 40, { width, align: 'center', lineBreak: false });
  }
  doc.end();
  return done;
}
