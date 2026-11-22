import crypto from 'node:crypto';
import { XMLParser } from 'fast-xml-parser';

export interface ParsedEntry {
  ref: string;
  entryType: 'INDIVIDUAL' | 'ENTITY';
  primaryName: string;
  names: { name: string; kind: 'PRIMARY' | 'ALIAS' | 'LOW_QUALITY_ALIAS' | 'ORIGINAL_SCRIPT' }[];
  birthYears: number[];
  birthText: string[];
  nationalities: string[];
  committee: string | null;
  listedOn: string | null;
  comments: string | null;
  contentHash: string;
}
export interface ParsedList { generatedAt: string | null; entries: ParsedEntry[] }

const arr = <T>(v: T | T[] | undefined | null): T[] => (v === undefined || v === null || v === '' ? [] : Array.isArray(v) ? v : [v]);
const txt = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const MAX_COMMENT = 1500;

/**
 * Parses the UN Security Council Consolidated List XML ("legacy" layout: CONSOLIDATED_LIST > INDIVIDUALS / ENTITIES).
 * Throws on anything that does not look like that list, so a bad download never replaces a good version.
 */
export function parseUnConsolidatedList(xml: string): ParsedList {
  const doc = new XMLParser({ ignoreAttributes: false, parseTagValue: false, trimValues: true, processEntities: true }).parse(xml);
  const root = doc?.CONSOLIDATED_LIST;
  if (!root) throw new Error('Not a UN consolidated list: CONSOLIDATED_LIST element missing');
  const entries: ParsedEntry[] = [];

  for (const e of arr<any>(root.INDIVIDUALS?.INDIVIDUAL)) {
    const parts = [e.FIRST_NAME, e.SECOND_NAME, e.THIRD_NAME, e.FOURTH_NAME].map(txt).filter(Boolean);
    const years: number[] = [];
    const text: string[] = [];
    for (const d of arr<any>(e.INDIVIDUAL_DATE_OF_BIRTH)) {
      if (d.DATE) { text.push(txt(d.DATE)); years.push(Number(txt(d.DATE).slice(0, 4))); }
      else if (d.YEAR) { text.push(txt(d.YEAR)); years.push(Number(txt(d.YEAR))); }
      else if (d.FROM_YEAR && d.TO_YEAR) {
        const [a, b] = [Number(txt(d.FROM_YEAR)), Number(txt(d.TO_YEAR))];
        text.push(`${a}-${b}`);
        for (let y = a; y <= b && y - a <= 15; y++) years.push(y);
      }
    }
    const names: ParsedEntry['names'] = [{ name: parts.join(' '), kind: 'PRIMARY' }];
    for (const a of arr<any>(e.INDIVIDUAL_ALIAS)) {
      const n = txt(a.ALIAS_NAME);
      if (n) names.push({ name: n, kind: /low/i.test(txt(a.QUALITY)) ? 'LOW_QUALITY_ALIAS' : 'ALIAS' });
    }
    if (txt(e.NAME_ORIGINAL_SCRIPT)) names.push({ name: txt(e.NAME_ORIGINAL_SCRIPT), kind: 'ORIGINAL_SCRIPT' });
    entries.push(build('INDIVIDUAL', e, names, years.filter(Number.isFinite), text,
      arr<any>(e.NATIONALITY).flatMap((n) => arr(n.VALUE)).map(txt).filter(Boolean)));
  }

  for (const e of arr<any>(root.ENTITIES?.ENTITY)) {
    const names: ParsedEntry['names'] = [{ name: txt(e.FIRST_NAME), kind: 'PRIMARY' }];
    for (const a of arr<any>(e.ENTITY_ALIAS)) {
      const n = txt(a.ALIAS_NAME);
      if (n) names.push({ name: n, kind: /low/i.test(txt(a.QUALITY)) ? 'LOW_QUALITY_ALIAS' : 'ALIAS' });
    }
    if (txt(e.NAME_ORIGINAL_SCRIPT)) names.push({ name: txt(e.NAME_ORIGINAL_SCRIPT), kind: 'ORIGINAL_SCRIPT' });
    entries.push(build('ENTITY', e, names, [], [], []));
  }

  const generated = root['@_dateGenerated'];
  return { generatedAt: typeof generated === 'string' ? generated : null, entries };
}

function build(type: 'INDIVIDUAL' | 'ENTITY', e: any, names: ParsedEntry['names'], years: number[], birthText: string[], nationalities: string[]): ParsedEntry {
  const ref = txt(e.REFERENCE_NUMBER) || txt(e.DATAID);
  if (!ref || !names[0].name) throw new Error('A list entry has no reference number or name');
  const entry = {
    ref, entryType: type, primaryName: names[0].name, names, birthYears: years, birthText, nationalities,
    committee: txt(e.UN_LIST_TYPE) || null, listedOn: txt(e.LISTED_ON) || null,
    comments: txt(e.COMMENTS1) ? txt(e.COMMENTS1).slice(0, MAX_COMMENT) : null,
  };
  // The hash covers what matching depends on, so "unchanged entry" can be recognised across list versions.
  const contentHash = crypto.createHash('sha256').update(JSON.stringify([entry.entryType, entry.names, entry.birthYears])).digest('hex');
  return { ...entry, contentHash };
}
