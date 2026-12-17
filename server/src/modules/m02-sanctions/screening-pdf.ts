import { Pdf } from '../../platform/pdf-kit.ts';
import { LIST_SOURCES } from './lists.ts';
import { dmy, dmyTime } from '../../platform/dates.ts';

const SRC = (k: string) => (k === 'INTERNAL' ? 'Internal watchlist' : (LIST_SOURCES as any)[k]?.name ?? k);
const STATUS_TEXT: Record<string, [string, string]> = {
  NO_MATCH: ['No match', '#1a7f4b'], PENDING_REVIEW: ['Pending review', '#175cd3'], TRUE_MATCH: ['True match', '#b42318'], FALSE_MATCH: ['False match (cleared)', '#1a7f4b'],
};
const ADVERSE_TEXT: Record<string, string> = {
  NOT_CONFIGURED: 'NOT PERFORMED: AI connection not configured', CLEAR: 'No adverse media found', POTENTIAL_ADVERSE: 'Adverse media found (articles the AI judged to be about the subject)', ADVERSE_FOUND: 'Adverse media found (articles the AI judged to be about the subject)',
  FAILED: 'FAILED: the search could not be completed', NO_MATCH: 'No adverse media found', PENDING_REVIEW: 'Potential adverse media found (pending review)', TRUE_MATCH: 'Adverse media: TRUE match', FALSE_MATCH: 'Adverse media: false match (cleared)',
};

export interface ScreeningPdfInput { firmName: string; generatedBy: string; generatedAt: string; screening: any }

/** The screening report: who was screened, against which lists and versions, every result with its decision, and adverse media. */
export function buildScreeningPdf(input: ScreeningPdfInput): Promise<Buffer> {
  const s = input.screening;
  const pdf = new Pdf(`Screening report - ${s.subjectName}`, `Screening ${String(s.id).slice(0, 8)}`, input);
  // A stand-alone screening is not tied to a firm's customer, so its heading carries no firm name.
  pdf.banner('Screening report', s.customerNumber ? `${input.firmName}  |  Sanctions lists and adverse media` : 'Sanctions lists and public-domain adverse media');
  pdf.note('Prototype output for testing with synthetic data. A screening result is a lead for a Compliance Officer, not a legal determination.');

  pdf.heading('Subject');
  pdf.row('Name screened', s.subjectName);
  pdf.row('Type', s.subjectType === 'ENTITY' ? 'Company / organisation' : 'Individual');
  if (s.birthYear) pdf.row('Year of birth given', String(s.birthYear));
  if (s.customerNumber) pdf.row('Customer number', s.customerNumber);
  if (s.contextNote) pdf.row('Additional information given', s.contextNote);
  pdf.row('Run', `${dmyTime(String(s.runAt))} by ${s.runBy}`);

  pdf.heading('Sanctions screening result');
  const [label, color] = STATUS_TEXT[s.status] ?? [s.status, '#444'];
  pdf.badge(label, color);
  pdf.row('Match threshold', 'Only matches of 80% or more are listed');
  if (s.listsMissing?.length) pdf.note(`Lists NOT available for this screening: ${s.listsMissing.map((k: string) => SRC(k)).join(', ')}. The result does not cover them.`);

  pdf.heading('Lists screened');
  pdf.table(['List', 'Version fetched', 'Published'], (s.listsUsed ?? []).map((l: any) => [SRC(l.source), l.source === 'INTERNAL' ? 'Current' : dmyTime(String(l.fetchedAt)), l.generatedAt ? dmy(l.generatedAt) : '-']), [0.5, 0.3, 0.2]);

  pdf.heading(`Lists screening (${s.hits.length})`);
  if (s.hits.length === 0) pdf.para('No Match Found');
  for (const h of s.hits) {
    pdf.row(`${SRC(h.source)} - ${h.matchedName} (${h.score}% similar)`,
      [`Listed as: ${h.entry.primaryName} (${h.entry.entryType === 'ENTITY' ? 'entity' : 'individual'}), reference ${h.ref}`,
        h.entry.nationalities?.length ? `Nationality: ${h.entry.nationalities.join(', ')}` : '', h.entry.birthText?.length ? `Born: ${h.entry.birthText.join(', ')}` : '',
        h.birthYearMatch !== 'UNKNOWN' ? `Year of birth: ${h.birthYearMatch === 'MATCH' ? 'matches' : 'does not match'}` : '',
        h.decision ? `Decision: ${h.decision.decision === 'TRUE_MATCH' ? 'TRUE match' : 'False match'} by ${h.decision.by ?? 'system'} on ${dmy(String(h.decision.at))}${h.decision.carriedForward ? ' (carried forward)' : ''}. Reason: ${h.decision.reason}`   : 'Decision: pending'].filter(Boolean).join('\n'));
  }

  pdf.heading('Adverse media (public sources, financial crime and sanctions)');
  const a = s.adverseMedia;
  if (!a) pdf.para('Not run for this screening.');
  else {
    pdf.row('Outcome', a.outcome === 'NO_MATCH' ? 'No Match Found' : (ADVERSE_TEXT[a.outcome] ?? a.outcome));
    if (a.outcome !== 'NO_MATCH') pdf.row('Summary', a.summary);
    pdf.row('Method', `${a.provider}${a.model ? ` (${a.model})` : ''}, run ${dmyTime(String(a.runAt))}. AI-assisted web search: every finding must be read at its source.`);
    if (a.findings.length) {
      pdf.table(['Matched name', 'Category', 'Date and summary'], a.findings.map((f: any) => [f.matchedName || s.subjectName, f.category || f.topic || 'Other',
        `${f.date ? dmy(f.date) : 'Date not stated'}\n${f.headline}${f.excerpt ? `\n${f.excerpt}` : ''}\n${f.source ? `Source: ${f.source}` : ''}`]), [0.22, 0.18, 0.6],
      a.findings.map((f: any) => /^https?:\/\//i.test(f.url) ? { url: f.url, text: 'Open the article (clickable link)' } : null));
    }
  }
  return pdf.finish();
}
