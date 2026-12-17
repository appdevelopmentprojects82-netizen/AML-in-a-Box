import PDFDocument from 'pdfkit';

/**
 * Shared look for generated PDF reports: a navy title band, section headings, label/value rows, tables of two or
 * three columns, and a footer on every page. The built-in PDF fonts cover Latin text only; other characters
 * (for example Arabic script) are replaced by "?" and the document says so.
 */
export const NAVY = '#14233b';
export const ACCENT = '#1f6feb';

export class Pdf {
  readonly doc: InstanceType<typeof PDFDocument>;
  private chunks: Buffer[] = [];
  private done: Promise<Buffer>;
  private replaced = false;
  readonly width: number;

  private title: string;
  private footerLeft: string;
  constructor(title: string, footerLeft: string, info: { generatedBy: string; generatedAt: string }) {
    this.title = title; this.footerLeft = footerLeft;
    this.doc = new PDFDocument({ size: 'A4', margins: { top: 60, bottom: 56, left: 50, right: 50 }, bufferPages: true, info: { Title: title, Creator: 'AML-in-a-Box prototype' } });
    this.doc.on('data', (c: Buffer) => this.chunks.push(c));
    this.done = new Promise((resolve, reject) => { this.doc.on('end', () => resolve(Buffer.concat(this.chunks))); this.doc.on('error', reject); });
    this.width = this.doc.page.width - 100;
    this.info = info;
  }
  private info: { generatedBy: string; generatedAt: string };

  /** Latin-only text: anything else becomes "?" and is reported in a note at the end. */
  t = (s: unknown): string => String(s ?? '').replace(/\r/g, '').replace(/[^\n\x20-\x7e\xa0-\xff]/g, (ch) => {
    const plain: Record<string, string> = { '‘': "'", '’': "'", '“': '"', '”': '"', '–': '-', '—': '-', '…': '...', '\t': ' ' };
    if (plain[ch] !== undefined) return plain[ch];
    this.replaced = true;
    return '?';
  });

  banner(title: string, subtitle: string) {
    const d = this.doc;
    d.rect(0, 0, d.page.width, 78).fill(NAVY);
    d.font('Helvetica-Bold').fontSize(18).fillColor('#fff').text(this.t(title), 50, 22, { width: this.width });
    d.font('Helvetica').fontSize(9).fillColor('#b9c9e2').text(this.t(subtitle), 50, 48, { width: this.width });
    d.fillColor('#000');
    d.y = 96;
  }
  note(text: string, color = '#a04000') {
    this.doc.font('Helvetica-Oblique').fontSize(8).fillColor(color).text(this.t(text), { width: this.width }).fillColor('#000');
    this.doc.moveDown(0.3);
  }
  heading(text: string) {
    const d = this.doc;
    if (d.y > d.page.height - 130) d.addPage();
    d.moveDown(0.8).font('Helvetica-Bold').fontSize(12).fillColor(NAVY).text(this.t(text), { width: this.width });
    d.moveTo(50, d.y + 2).lineTo(50 + this.width, d.y + 2).strokeColor(ACCENT).lineWidth(1).stroke();
    d.moveDown(0.5).fillColor('#000');
  }
  row(label: string, value: string) {
    const d = this.doc;
    if (d.y > d.page.height - 90) d.addPage();
    d.font('Helvetica-Bold').fontSize(8.5).fillColor('#566').text(this.t(label), { width: this.width });
    d.font('Helvetica').fontSize(10).fillColor('#000').text(this.t(value || '-'), { width: this.width, indent: 8 });
    d.moveDown(0.25);
  }
  para(text: string, size = 10) {
    this.doc.font('Helvetica').fontSize(size).fillColor('#000').text(this.t(text), { width: this.width });
    this.doc.moveDown(0.3);
  }
  badge(text: string, color: string) {
    const d = this.doc;
    d.font('Helvetica-Bold').fontSize(10);
    const w = d.widthOfString(this.t(text)) + 16;
    const y = d.y;
    d.roundedRect(50, y, w, 18, 9).fill(color);
    d.fillColor('#fff').text(this.t(text), 58, y + 4, { lineBreak: false });
    d.fillColor('#000');
    d.y = y + 26;
    d.x = 50;
  }
  /** Simple table: widths are fractions of the page width. A row may carry a link, shown as a clickable line under its last cell. */
  table(head: string[], rows: string[][], widths: number[], links: ({ url: string; text: string } | null | undefined)[] = []) {
    const d = this.doc;
    const cols = widths.map((w) => w * this.width);
    const draw = (cells: string[], bold: boolean, link?: { url: string; text: string } | null) => {
      d.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 8.5 : 9);
      const lastW = cols[cols.length - 1] - 8;
      const linkH = link ? d.heightOfString(this.t(link.text), { width: lastW }) + 2 : 0;
      const h = Math.max(...cells.map((c, i) => d.heightOfString(this.t(c), { width: cols[i] - 8 }) + (i === cells.length - 1 ? linkH : 0))) + 8;
      if (d.y + h > d.page.height - 70) d.addPage();
      const y = d.y;
      if (bold) d.rect(50, y, this.width, h).fill('#eef2f8').fillColor('#000');
      let x = 50;
      cells.forEach((c, i) => { d.fillColor(bold ? '#334' : '#000').text(this.t(c), x + 4, y + 4, { width: cols[i] - 8 }); x += cols[i]; });
      if (link) {
        const ly = y + 4 + d.heightOfString(this.t(cells[cells.length - 1]), { width: lastW }) + 2;
        d.font('Helvetica').fontSize(9).fillColor('#1f6feb').text(this.t(link.text), 50 + this.width - cols[cols.length - 1] + 4, ly, { width: lastW, link: link.url, underline: true });
        d.fillColor('#000');
      }
      d.moveTo(50, y + h).lineTo(50 + this.width, y + h).strokeColor('#dfe4ec').lineWidth(0.5).stroke();
      d.y = y + h;
      d.x = 50;
    };
    draw(head, true);
    rows.forEach((r, i) => draw(r, false, links[i]));
    d.moveDown(0.5);
  }

  finish(): Promise<Buffer> {
    const d = this.doc;
    if (this.replaced) {
      d.moveDown(0.8).font('Helvetica-Oblique').fontSize(8).fillColor('#a04000')
        .text('Note: some characters (for example Arabic script) cannot be shown in this PDF and appear as "?". The record in the system holds the original text.', { width: this.width });
    }
    const pages = d.bufferedPageRange();
    for (let i = 0; i < pages.count; i++) {
      d.switchToPage(pages.start + i);
      d.page.margins.bottom = 0;
      d.font('Helvetica').fontSize(8).fillColor('#667').text(
        this.t(`${this.footerLeft} - generated ${this.info.generatedAt.slice(0, 16).replace('T', ' ')} UTC by ${this.info.generatedBy} - page ${i + 1} of ${pages.count}`),
        50, d.page.height - 40, { width: this.width, align: 'center', lineBreak: false });
    }
    d.end();
    return this.done;
  }
}
