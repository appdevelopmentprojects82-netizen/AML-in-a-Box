import { Pdf } from '../../platform/pdf-kit.ts';
import { LIST_SOURCES } from './lists.ts';

const STATUS_TEXT: Record<string, [string, string]> = {
  NO_MATCH: ['No match', '#1a7f4b'], PENDING_REVIEW: ['Pending review', '#175cd3'], TRUE_MATCH: ['True match', '#b42318'], FALSE_MATCH: ['False match (cleared)', '#1a7f4b'],
};
const ADVERSE_TEXT: Record<string, string> = {
  NOT_CONFIGURED: 'NOT PERFORMED: AI connection not configured', CLEAR: 'No adverse media found', POTENTIAL_ADVERSE: 'Potential adverse media found (pending review)',
  FAILED: 'FAILED: the search could not be completed', NO_MATCH: 'No adverse media found', PENDING_REVIEW: 'Potential adverse media found (pending review)', TRUE_MATCH: 'Adverse media: TRUE match', FALSE_MATCH: 'Adverse media: false match (cleared)',
};

export interface ScreeningPdfInput { firmName: string; generatedBy: string; generatedAt: string; screening: any }

/** The screening report: who was screened, against which lists and versions, every result with its decision, and adverse media. */
export function buildScreeningPdf(input: ScreeningPdfInput): Promise<Buffer> {
  const s = input.screening;
  const pdf = new Pdf(`Screening report - ${s.subjectName}`, `Screening ${String(s.id).slice(0, 8)}`, input);
  pdf.banner('Screening report', `${input.firmName}  |  Sanctions lists and adverse media`);
  pdf.note('Prototype output for testing with synthetic data. A screening result is a lead for a Compliance Officer, not a legal determination.');

  pdf.heading('Subject');
  pdf.row('Name screened', s.subjectName);
  pdf.row('Type', s.subjectType === 'ENTITY' ? 'Company / organisation' : 'Individual');
  if (s.birthYear) pdf.row('Year of birth given', String(s.birthYear));
  if (s.customerNumber) pdf.row('Customer number', s.customerNumber);
  pdf.row('Run', `${String(s.runAt).slice(0, 16).replace('T', ' ')} UTC by ${s.runBy}`);

  pdf.heading('Sanctions screening result');
  const [label, color] = STATUS_TEXT[s.status] ?? [s.status, '#444'];
  pdf.badge(label, color);
  pdf.row('Match threshold', `${s.thresholdPct}% (results from ${s.floorPct}% are shown)`);
  pdf.row('Results needing a decision', String(s.potential));
  if (s.listsMissing?.length) pdf.note(`Lists NOT available for this screening: ${s.listsMissing.map((k: string) => (LIST_SOURCES as any)[k]?.name ?? k).join(', ')}. The result does not cover them.`);

  pdf.heading('Lists screened');
  pdf.table(['List', 'Version fetched', 'Published'], (s.listsUsed ?? []).map((l: any) => [(LIST_SOURCES as any)[l.source]?.name ?? l.source, String(l.fetchedAt).slice(0, 16).replace('T', ' ') + ' UTC', l.generatedAt ?? '-']), [0.5, 0.3, 0.2]);

  pdf.heading(`Results (${s.hits.length})`);
  if (s.hits.length === 0) pdf.para('No list entry reached the lowest score shown.');
  for (const h of s.hits) {
    pdf.row(`${(LIST_SOURCES as any)[h.source]?.name ?? h.source} - ${h.matchedName} (${h.score}%, ${h.band === 'POTENTIAL' ? 'potential match' : 'below threshold'})`,
      [`Listed as: ${h.entry.primaryName} (${h.entry.entryType === 'ENTITY' ? 'entity' : 'individual'}), reference ${h.ref}`,
        h.entry.nationalities?.length ? `Nationality: ${h.entry.nationalities.join(', ')}` : '', h.entry.birthText?.length ? `Born: ${h.entry.birthText.join(', ')}` : '',
        h.birthYearMatch !== 'UNKNOWN' ? `Year of birth: ${h.birthYearMatch === 'MATCH' ? 'matches' : 'does not match'}` : '',
        h.decision ? `Decision: ${h.decision.decision === 'TRUE_MATCH' ? 'TRUE match' : 'False match'} by ${h.decision.by ?? 'system'} on ${String(h.decision.at).slice(0, 10)}${h.decision.carriedForward ? ' (carried forward)' : ''}. Reason: ${h.decision.reason}` : h.band === 'POTENTIAL' ? 'Decision: pending' : ''].filter(Boolean).join('\n'));
  }

  pdf.heading('Adverse media (public sources, financial crime and sanctions)');
  const a = s.adverseMedia;
  if (!a) pdf.para('Not run for this screening.');
  else {
    pdf.row('Outcome', ADVERSE_TEXT[a.outcome] ?? a.outcome);
    pdf.row('Summary', a.summary);
    pdf.row('Method', `${a.provider}${a.model ? ` (${a.model})` : ''}, run ${String(a.runAt).slice(0, 16).replace('T', ' ')} UTC. AI-assisted web search: every finding must be read at its source.`);
    for (const f of a.findings) pdf.row(`${f.headline}${f.date ? ` (${f.date})` : ''}`, [`${f.source}${f.topic ? ` - ${f.topic}` : ''}`, f.url, f.excerpt].filter(Boolean).join('\n'));
    if (a.decision) pdf.row('Decision', `${a.decision.decision === 'TRUE_MATCH' ? 'TRUE match' : 'False match'} by ${a.decision.by} on ${String(a.decision.at).slice(0, 10)}. Reason: ${a.decision.reason}`);
  }
  return pdf.finish();
}
