import { Pdf, NAVY } from '../../platform/pdf-kit.ts';
import { NODE_H, NODE_W, layoutOrganogram } from './organogram.ts';
import type { Link } from './organogram.ts';
import { BOX_H, BOX_W, layoutTree } from './structure.ts';
import type { Structure, StructureOfficer } from './structure.ts';

export interface ReaderPdfInput {
  firmName: string; generatedBy: string; generatedAt: string;
  fields: { label: string; value: string; confidence: number | null; edited: boolean; warnings: string[] }[];
  owners: { name: string; percent: number | null; nationality: string }[];
  officers?: StructureOfficer[]; links: Link[]; structure?: Structure | null; sources: string[];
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

  if (input.officers?.length) {
    pdf.heading('Directors and other officers');
    pdf.table(['Name', 'Role', 'Nationality'], input.officers.map((o) => [o.name, o.role, o.nationality || '-']), [0.5, 0.25, 0.25]);
  }

  if (input.structure) drawStructure(pdf, input.structure);
  else if (input.links.length) {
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

/** The company structure chart: the company at the top, shareholders and officers below it; dashed amber boxes mark what is not available. */
function drawStructure(pdf: Pdf, st: Structure) {
  pdf.heading('Company structure');
  const d = pdf.doc;
  const { placed, width, height } = layoutTree(st.nodes);
  const scale = Math.min(1, pdf.width / Math.max(width, 1));
  const w = BOX_W * scale; const h = BOX_H * scale;
  const total = height * scale + 10;
  if (d.y + total > d.page.height - 70) d.addPage();
  const ox = 50 + (pdf.width - width * scale) / 2;
  const oy = d.y + 4;
  const by = new Map(placed.map((n) => [n.id, n]));
  for (const n of placed) {
    const a = n.parentId ? by.get(n.parentId) : null;
    if (!a) continue;
    const x1 = ox + (a.x + BOX_W / 2) * scale; const y1 = oy + a.y * scale + h;
    const x2 = ox + (n.x + BOX_W / 2) * scale; const y2 = oy + n.y * scale;
    d.lineWidth(0.9).strokeColor(n.edge === 'missing' ? '#b45309' : '#7c8aa5');
    if (n.edge !== 'ownership') d.dash(3, { space: 2 });
    d.moveTo(x1, y1).lineTo(x1, (y1 + y2) / 2).lineTo(x2, (y1 + y2) / 2).lineTo(x2, y2).stroke();
    d.undash();
  }
  for (const n of placed) {
    const x = ox + n.x * scale; const y = oy + n.y * scale;
    const root = n.parentId === null;
    if (n.kind === 'placeholder') d.dash(3, { space: 2 }).roundedRect(x, y, w, h, 4).fillAndStroke('#fffbeb', '#b45309').undash();
    else d.roundedRect(x, y, w, h, 4).fillAndStroke(root ? NAVY : n.kind === 'company' ? '#eef2f8' : '#ffffff', NAVY);
    const fg = root ? '#ffffff' : n.kind === 'placeholder' ? '#92400e' : NAVY;
    let ty = y + 4;
    if (n.percent && n.kind !== 'placeholder') {
      d.fillColor(root ? '#ffffff' : '#0b6b3a').font('Helvetica-Bold').fontSize(11 * Math.max(scale, 0.7)).text(pdf.t(`${n.percent}%`), x + 4, ty, { width: w - 8, align: 'center', lineBreak: false });
      ty += 13 * Math.max(scale, 0.7);
    }
    d.fillColor(fg).font('Helvetica-Bold').fontSize(7.5).text(pdf.t(n.name), x + 4, ty, { width: w - 8, height: h * 0.34, align: 'center', ellipsis: true });
    const rest = [n.role, n.nationality, n.detail].filter(Boolean).join('\n');
    d.font('Helvetica').fontSize(6.5).fillColor(root ? '#dbe6f7' : n.kind === 'placeholder' ? '#92400e' : '#334')
      .text(pdf.t(rest), x + 4, ty + h * 0.36, { width: w - 8, height: h - (ty - y) - h * 0.4, align: 'center', ellipsis: true });
  }
  d.fillColor('#000').strokeColor('#000');
  d.y = oy + total;
  d.x = 50;
  if (st.missing.length) {
    pdf.heading('Information not available');
    st.missing.forEach((m) => pdf.para(`- ${m}`, 9));
  }
}
