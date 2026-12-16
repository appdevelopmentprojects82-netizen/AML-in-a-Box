import { Pdf, NAVY } from '../../platform/pdf-kit.ts';
import { NODE_H, NODE_W, layoutOrganogram } from './organogram.ts';
import type { Link } from './organogram.ts';

export interface ReaderPdfInput {
  firmName: string; generatedBy: string; generatedAt: string;
  fields: { label: string; value: string; confidence: number | null; edited: boolean; warnings: string[] }[];
  owners: { name: string; percent: number | null; nationality: string }[];
  links: Link[]; sources: string[];
}

export function buildReaderPdf(input: ReaderPdfInput): Promise<Buffer> {
  const pdf = new Pdf('Document reader report', 'Document reader', input);
  pdf.banner('Document reader report', `${input.firmName}  |  Details read from uploaded documents`);
  pdf.note('Details were read by AI and may have been edited by the user. They are suggestions until checked against the original documents.');
  pdf.heading('Source documents');
  if (input.sources.length === 0) pdf.para('None listed.');
  input.sources.forEach((s, i) => pdf.para(`${i + 1}. ${s}`));

  pdf.heading('Details');
  pdf.table(['Detail', 'Value', 'Status'], input.fields.map((f) => [f.label, f.value || '-',
    [f.edited ? 'Edited by user' : f.confidence !== null ? `Read by AI (${Math.round(f.confidence * 100)}% sure)` : '', ...f.warnings].filter(Boolean).join('; ')]), [0.3, 0.4, 0.3]);

  if (input.owners.length) {
    pdf.heading('Owners and beneficial owners');
    pdf.table(['Name', 'Ownership', 'Nationality'], input.owners.map((o) => [o.name, o.percent === null ? '-' : `${o.percent}%`, o.nationality || '-']), [0.5, 0.2, 0.3]);
  }

  if (input.links.length) {
    pdf.heading('Ownership structure');
    const lay = layoutOrganogram(input.links);
    const d = pdf.doc;
    const scale = Math.min(1, pdf.width / Math.max(lay.width, 1));
    const h = lay.height * scale + 10;
    if (d.y + h > d.page.height - 70) d.addPage();
    const ox = 50 + (pdf.width - lay.width * scale) / 2;
    const oy = d.y + 4;
    const w = NODE_W * scale;
    const nh = NODE_H * scale;
    const byId = new Map(lay.nodes.map((n) => [n.id, n]));
    d.lineWidth(0.8).strokeColor('#7c8aa5');
    for (const e of lay.edges) {
      const a = byId.get(e.from); const b = byId.get(e.to);
      if (!a || !b) continue;
      const x1 = ox + (a.x + NODE_W / 2) * scale; const y1 = oy + a.y * scale + nh;
      const x2 = ox + (b.x + NODE_W / 2) * scale; const y2 = oy + b.y * scale;
      d.moveTo(x1, y1).lineTo(x1, (y1 + y2) / 2).lineTo(x2, (y1 + y2) / 2).lineTo(x2, y2).stroke();
      if (e.percent !== null) d.font('Helvetica').fontSize(7).fillColor('#334').text(`${e.percent}%`, x2 + 3, (y1 + y2) / 2 + 1, { lineBreak: false });
    }
    for (const n of lay.nodes) {
      const x = ox + n.x * scale; const y = oy + n.y * scale;
      d.roundedRect(x, y, w, nh, 4).fillAndStroke('#eef2f8', NAVY);
      d.fillColor(NAVY).font('Helvetica-Bold').fontSize(7.5).text(pdf.t(n.label), x + 3, y + nh / 2 - 8, { width: w - 6, height: nh - 4, align: 'center', ellipsis: true });
    }
    d.fillColor('#000').strokeColor('#000');
    d.y = oy + h;
    d.x = 50;
  }
  return pdf.finish();
}
