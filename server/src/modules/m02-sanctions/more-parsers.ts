import crypto from 'node:crypto';
import { XMLParser } from 'fast-xml-parser';
import type { ParsedEntry, ParsedList } from './un-parser.ts';

/**
 * Parsers for three further official lists: the US OFAC Specially Designated Nationals (SDN) list, the EU
 * consolidated financial sanctions list and the UK sanctions list. Each throws on anything that does not look like
 * the list, so a bad download never replaces a good stored version.
 */

const MAX_COMMENT = 1500;
const hashOf = (e: Pick<ParsedEntry, 'entryType' | 'names' | 'birthYears'>) =>
  crypto.createHash('sha256').update(JSON.stringify([e.entryType, e.names, e.birthYears])).digest('hex');

const finish = (e: Omit<ParsedEntry, 'contentHash'>): ParsedEntry => ({ ...e, contentHash: hashOf(e) });
const uniqueNames = (names: ParsedEntry['names']): ParsedEntry['names'] => {
  const seen = new Set<string>();
  return names.filter((n) => { const k = n.name.toLowerCase(); if (!n.name || seen.has(k)) return false; seen.add(k); return true; });
};
const decode = (s: string) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

// ---- OFAC SDN (CSV) --------------------------------------------------------------------------

/** Minimal CSV reader for the OFAC files: quoted fields, doubled quotes, CRLF. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false; } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

const nullish = (v: string | undefined) => !v || v.trim() === '-0-' || v.trim() === '';
const clean = (v: string | undefined) => (nullish(v) ? '' : v!.trim());

/** OFAC writes people as "SURNAME, Given names". Matching is order-insensitive but a natural order reads better. */
const naturalOrder = (name: string) => {
  const i = name.indexOf(',');
  return i > 0 ? `${name.slice(i + 1).trim()} ${name.slice(0, i).trim()}`.trim() : name;
};

export function parseOfacSdn(sdnCsv: string, altCsv: string): ParsedList {
  const rows = parseCsv(sdnCsv);
  if (rows.length < 100 || rows.some((r) => r.length !== 12 && r.length !== 1)) throw new Error('Not an OFAC SDN file: unexpected layout');
  const alts = new Map<string, { name: string; type: string }[]>();
  for (const r of parseCsv(altCsv)) {
    if (r.length < 4 || nullish(r[3])) continue;
    const list = alts.get(r[0].trim()) ?? [];
    list.push({ name: clean(r[3]), type: clean(r[2]).toLowerCase() });
    alts.set(r[0].trim(), list);
  }
  const entries: ParsedEntry[] = [];
  for (const r of rows) {
    if (r.length !== 12) continue;
    const ref = r[0].trim();
    const kind = clean(r[2]).toLowerCase();
    if (kind === 'vessel' || kind === 'aircraft') continue; // names of ships and aircraft are not screened here
    const entryType = kind === 'individual' ? 'INDIVIDUAL' : 'ENTITY';
    const primary = clean(r[1]);
    if (!ref || !primary) throw new Error('An OFAC entry has no number or name');
    const remarks = clean(r[11]);
    const years: number[] = [];
    const birthText: string[] = [];
    for (const m of remarks.matchAll(/\bDOB ([^;]+)/g)) {
      birthText.push(m[1].trim());
      for (const y of m[1].matchAll(/\b(1[89]\d\d|20[0-2]\d)\b/g)) years.push(Number(y[1]));
    }
    const nationalities = [...remarks.matchAll(/\bnationality ([^;]+)/gi)].map((m) => m[1].trim());
    const names: ParsedEntry['names'] = [{ name: entryType === 'INDIVIDUAL' ? naturalOrder(primary) : primary, kind: 'PRIMARY' }];
    for (const a of alts.get(ref) ?? []) names.push({ name: entryType === 'INDIVIDUAL' ? naturalOrder(a.name) : a.name, kind: a.type === 'aka' ? 'ALIAS' : 'LOW_QUALITY_ALIAS' });
    const unique = uniqueNames(names);
    entries.push(finish({
      ref, entryType, primaryName: unique[0].name, names: unique, birthYears: [...new Set(years)], birthText, nationalities,
      committee: clean(r[3]).slice(0, 200) || null, listedOn: null, comments: remarks ? remarks.slice(0, MAX_COMMENT) : null,
    }));
  }
  return { generatedAt: null, entries };
}

// ---- EU consolidated list (XML) -------------------------------------------------------------

const attr = (tag: string, name: string): string => {
  const m = new RegExp(`\\b${name}="([^"]*)"`).exec(tag);
  return m ? decode(m[1]).trim() : '';
};

/** Reads the EU "full sanctions list" XML entity by entity, so the whole 30 MB file is never held as an object tree. */
export function parseEuList(xml: string): ParsedList {
  if (!xml.includes('<export') || !xml.includes('<sanctionEntity')) throw new Error('Not an EU sanctions list: export/sanctionEntity elements missing');
  const generated = /generationDate="([^"]+)"/.exec(xml)?.[1] ?? null;
  const entries: ParsedEntry[] = [];
  const chunkRe = /<sanctionEntity\b([^>]*)>([\s\S]*?)<\/sanctionEntity>/g;
  for (const m of xml.matchAll(chunkRe)) {
    const head = m[1];
    const body = m[2];
    const ref = attr(head, 'euReferenceNumber') || attr(head, 'logicalId');
    const subject = /<subjectType\b[^>]*\bcode="([^"]*)"/.exec(body)?.[1] ?? '';
    const entryType = subject === 'person' ? 'INDIVIDUAL' : 'ENTITY';
    const names: ParsedEntry['names'] = [];
    for (const n of body.matchAll(/<nameAlias\b([^>]*?)\/?>/g)) {
      const whole = attr(n[1], 'wholeName') || [attr(n[1], 'firstName'), attr(n[1], 'middleName'), attr(n[1], 'lastName')].filter(Boolean).join(' ');
      if (whole) names.push({ name: whole, kind: names.length === 0 ? 'PRIMARY' : attr(n[1], 'strong') === 'false' ? 'LOW_QUALITY_ALIAS' : 'ALIAS' });
    }
    const unique = uniqueNames(names);
    if (!ref || unique.length === 0) continue; // an entry without a name cannot be screened
    const years: number[] = [];
    const birthText: string[] = [];
    for (const b of body.matchAll(/<birthdate\b([^>]*?)\/?>/g)) {
      const y = Number(attr(b[1], 'year'));
      const text = attr(b[1], 'birthdate') || (Number.isFinite(y) && y ? String(y) : '');
      if (text) birthText.push(text);
      if (Number.isFinite(y) && y > 1800) years.push(y);
    }
    const nationalities = [...body.matchAll(/<citizenship\b([^>]*?)\/?>/g)].map((c) => attr(c[1], 'countryDescription')).filter(Boolean);
    const programme = /<regulation\b[^>]*\bprogramme="([^"]*)"/.exec(body)?.[1] ?? null;
    const remark = /<remark>([\s\S]*?)<\/remark>/.exec(body)?.[1];
    entries.push(finish({
      ref, entryType, primaryName: unique[0].name, names: unique, birthYears: [...new Set(years)], birthText, nationalities,
      committee: programme, listedOn: /<regulation\b[^>]*\bentryIntoForceDate="([^"]*)"/.exec(body)?.[1] ?? null,
      comments: remark ? decode(remark).trim().slice(0, MAX_COMMENT) || null : null,
    }));
  }
  return { generatedAt: generated, entries };
}

// ---- UK sanctions list (XML) ----------------------------------------------------------------

const ukParser = new XMLParser({ ignoreAttributes: true, parseTagValue: false, trimValues: true, processEntities: true });
const asArray = <T>(v: T | T[] | undefined | null): T[] => (v === undefined || v === null || v === '' ? [] : Array.isArray(v) ? v : [v]);

export function parseUkList(xml: string): ParsedList {
  if (!xml.includes('<Designations') || !xml.includes('<Designation>')) throw new Error('Not a UK sanctions list: Designations element missing');
  const generated = /<DateGenerated>([^<]+)<\/DateGenerated>/.exec(xml)?.[1] ?? null;
  const entries: ParsedEntry[] = [];
  for (const m of xml.matchAll(/<Designation>([\s\S]*?)<\/Designation>/g)) {
    const d = ukParser.parse(`<D>${m[1]}</D>`).D;
    const ref = String(d.UniqueID ?? '').trim();
    const type = String(d.IndividualEntityShip ?? '').trim().toLowerCase();
    if (!ref || type === 'ship') continue;
    const entryType = type === 'individual' ? 'INDIVIDUAL' : 'ENTITY';
    const names: ParsedEntry['names'] = [];
    for (const n of asArray<any>(d.Names?.Name)) {
      const full = [n.Name1, n.Name2, n.Name3, n.Name4, n.Name5, n.Name6].map((x: unknown) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean).join(' ');
      if (!full) continue;
      const nameType = String(n.NameType ?? '').toLowerCase();
      names.push({ name: full, kind: nameType.includes('primary') && !nameType.includes('variation') ? 'PRIMARY' : /low|weak/i.test(String(n.AliasStrength ?? '')) ? 'LOW_QUALITY_ALIAS' : 'ALIAS' });
    }
    for (const n of asArray<any>(d.NonLatinNames?.NonLatinName)) {
      if (typeof n.NameNonLatinScript === 'string' && n.NameNonLatinScript.trim()) names.push({ name: n.NameNonLatinScript.trim(), kind: 'ORIGINAL_SCRIPT' });
    }
    const unique = uniqueNames(names);
    if (unique.length === 0) continue;
    const years: number[] = [];
    const birthText: string[] = [];
    for (const dob of asArray<any>(d.IndividualDetails?.Individual?.DOBs?.DOB)) {
      const text = String(dob);
      birthText.push(text);
      const y = /(\d{4})\s*$/.exec(text);
      if (y) years.push(Number(y[1]));
    }
    const nationalities = asArray<any>(d.IndividualDetails?.Individual?.Nationalities?.Nationality).map((x) => String(x).trim()).filter(Boolean);
    entries.push(finish({
      ref, entryType, primaryName: unique[0].name, names: unique, birthYears: [...new Set(years)], birthText, nationalities,
      committee: typeof d.RegimeName === 'string' ? d.RegimeName.slice(0, 200) : null, listedOn: typeof d.DateDesignated === 'string' ? d.DateDesignated : null,
      comments: typeof d.UKStatementofReasons === 'string' ? d.UKStatementofReasons.slice(0, MAX_COMMENT) : null,
    }));
  }
  return { generatedAt: generated, entries };
}
