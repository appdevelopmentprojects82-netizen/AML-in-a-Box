import crypto from 'node:crypto';
import { all, newId, now, one, run, tx } from '../../platform/db.ts';
import type { Db } from '../../platform/db.ts';
import { audit } from '../../platform/audit.ts';
import { bad } from '../../platform/http.ts';
import type { AuthUser } from '../../platform/http.ts';
import { COUNTRY_CODES } from '../m01-cdd/template.ts';
import { FATF_SNAPSHOT, FATF_SOURCE } from './rules.ts';
import { defaultFetch } from '../m02-sanctions/lists.ts';
import type { Fetcher } from '../m02-sanctions/lists.ts';

/**
 * Country-risk ratings (Low / Medium / High per country), used by the risk assessment.
 *
 * The owner chose the Basel AML Index, Basic (Public) Edition, as the source (the earlier request for IBM ratings was
 * replaced). The Basic ranking gives one overall score from 0 to 10 per jurisdiction (10 = highest risk). Basel groups the
 * scores into Lower < 4.53, Medium 4.53 to 5.90 and Higher > 5.90 (levels valid from December 2026 until the next annual
 * update), and those are the levels used here. The Basel AML Index has no public download or API without registration
 * (API access is a paid or on-request service), so the file is loaded by the Master Configurer (upload) or read daily from a
 * feed address in COUNTRY_RISK_FEED_URL. The CSV may hold a rating word (Low / Medium / High) or a Basel score (a number).
 * Until a file is loaded the table is the FATF-based starting table, clearly labelled. Jurisdictions the Basic ranking does
 * not cover (for example Russia and Cuba) have no rating from it.
 */
export const BASEL_LOWER_BELOW = 4.53;
export const BASEL_HIGHER_ABOVE = 5.9;
export const BASEL_SOURCE = 'Basel AML Index 2026, Basic (Public) Edition';
export const ratingFromBaselScore = (score: number): 'LOW' | 'MEDIUM' | 'HIGH' => (score < BASEL_LOWER_BELOW ? 'LOW' : score > BASEL_HIGHER_ABOVE ? 'HIGH' : 'MEDIUM');
const KNOWN = new Set(COUNTRY_CODES);
const regions = new Intl.DisplayNames(['en'], { type: 'region' });
const BY_NAME = new Map<string, string>();
for (const c of COUNTRY_CODES) { try { const n = regions.of(c); if (n) BY_NAME.set(n.toLowerCase(), c); } catch { /* ignore */ } }
const ALIASES: Record<string, string> = { 'russian federation': 'RU', 'korea, north': 'KP', 'north korea': 'KP', "democratic people's republic of korea": 'KP', 'south korea': 'KR', 'korea, south': 'KR',
  'iran, islamic republic of': 'IR', 'syrian arab republic': 'SY', 'viet nam': 'VN', 'czechia': 'CZ', 'turkey': 'TR', 'turkiye': 'TR', 'uae': 'AE', 'united states of america': 'US', 'uk': 'GB',
  'burma': 'MM', 'myanmar (burma)': 'MM', 'ivory coast': 'CI', "côte d'ivoire": 'CI', 'congo, democratic republic of the': 'CD', 'laos': 'LA', 'brunei': 'BN', 'cape verde': 'CV' };

const RATING_WORDS: Record<string, 'LOW' | 'MEDIUM' | 'HIGH'> = {
  low: 'LOW', 'very low': 'LOW', medium: 'MEDIUM', moderate: 'MEDIUM', med: 'MEDIUM', high: 'HIGH', 'very high': 'HIGH', extreme: 'HIGH', severe: 'HIGH', critical: 'HIGH',
};

export interface CountryRiskStatus {
  entries: number; source: string | null; asOf: string | null; updatedAt: string | null; feedConfigured: boolean; feedUrl: string | null;
  lastCheck: { at: string; outcome: string; message: string; origin: string } | null; counts: { LOW: number; MEDIUM: number; HIGH: number };
}

type CountryRow = { code: string; rating: 'LOW' | 'MEDIUM' | 'HIGH'; score?: number };
export function parseCountryRiskCsv(text: string): { rows: CountryRow[]; asOf: string | null; skipped: string[] } {
  const rows = new Map<string, CountryRow>();
  const skipped: string[] = [];
  let asOf: string | null = null;
  for (const raw of text.replace(/^﻿/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^#\s*as[_ ]?of\s*[:=]?\s*(\d{4}-\d{2}-\d{2})/i.exec(line);
    if (m) { asOf = m[1]; continue; }
    if (line.startsWith('#')) continue;
    const cells = (line.match(/("([^"]|"")*"|[^,]*)(,|$)/g) ?? []).map((c) => c.replace(/,$/, '').replace(/^"|"$/g, '').replace(/""/g, '"').trim());
    if (cells.length < 2) { skipped.push(line.slice(0, 40)); continue; }
    const [a, b] = cells;
    const num = /^\d+(\.\d+)?$/.test(b) ? Number(b) : NaN;
    const score = Number.isFinite(num) && num >= 0 && num <= 10 ? num : undefined;
    const rating = score !== undefined ? ratingFromBaselScore(score) : RATING_WORDS[b.toLowerCase()];
    if (!rating) { if (!/^(country|code|iso)/i.test(a)) skipped.push(line.slice(0, 40)); continue; } // header row or unreadable
    const code = a.length === 2 && KNOWN.has(a.toUpperCase()) ? a.toUpperCase() : ALIASES[a.toLowerCase()] ?? BY_NAME.get(a.toLowerCase());
    if (!code) { skipped.push(line.slice(0, 40)); continue; }
    rows.set(code, { code, rating, score });
  }
  return { rows: [...rows.values()], asOf, skipped };
}

/**
 * complead.ai publishes a free "AML Country Risk Index": every country with a score of 0 to 100 (a blend of the Basel AML Index, sanctions
 * intensity and FATF status) in bands Low 0-34, Medium 35-54, High 55-74, Critical 75-100. The page lists the countries in its HTML, so the
 * list is read from there. This application has three levels, so Critical is treated as High. The scores are complead's, not Basel's.
 */
export const COMPLEAD_URL = 'https://complead.ai/free-tools/aml-country-risk-index';
export const COMPLEAD_SOURCE = 'complead AML Country Risk Index (complead.ai), score 0 to 100; Critical counts as High';
export const ratingFromCompleadScore = (score: number): 'LOW' | 'MEDIUM' | 'HIGH' => (score <= 34 ? 'LOW' : score <= 54 ? 'MEDIUM' : 'HIGH');
const COMPLEAD_ALIASES: Record<string, string> = { 'congo (drc)': 'CD', 'dr congo': 'CD', 'democratic republic of the congo': 'CD', 'republic of the congo': 'CG', 'congo': 'CG', palestine: 'PS', 'timor-leste': 'TL', 'east timor': 'TL',
  eswatini: 'SZ', swaziland: 'SZ', 'cabo verde': 'CV', kosovo: 'XK', 'north macedonia': 'MK', 'the gambia': 'GM', gambia: 'GM', 'the bahamas': 'BS', bahamas: 'BS', micronesia: 'FM', myanmar: 'MM', 'bosnia and herzegovina': 'BA', "côte d'ivoire": 'CI', türkiye: 'TR', 'hong kong': 'HK', 'trinidad and tobago': 'TT', 'czech republic': 'CZ', 'saint kitts and nevis': 'KN', 'antigua and barbuda': 'AG',
  'são tomé and príncipe': 'ST', 'são tome and príncipe': 'ST', 'saint lucia': 'LC', 'saint vincent and the grenadines': 'VC', 'united states minor outlying islands': 'UM', 'united states': 'US', 'united kingdom': 'GB' };
const decodeEntities = (t: string) => t.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d))).replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
export function parseCompleadHtml(html: string): { rows: CountryRow[]; skipped: string[] } {
  const rows = new Map<string, CountryRow>();
  const skipped: string[] = [];
  const re = /<button[^>]*data-name="([^"]+)"[^>]*>[\s\S]*?<span class="s">(\d{1,3})<\/span>/g;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    const name = decodeEntities(m[1]).trim();
    const score = Number(m[2]);
    const k = name.toLowerCase();
    const code = COMPLEAD_ALIASES[k] ?? ALIASES[k] ?? BY_NAME.get(k);
    if (!code || !KNOWN.has(code)) { skipped.push(name); continue; }
    if (score > 100) { skipped.push(name); continue; }
    rows.set(code, { code, rating: ratingFromCompleadScore(score), score });
  }
  return { rows: [...rows.values()], skipped };
}

function writeTable(db: Db, rows: CountryRow[], source: string, asOf: string | null) {
  run(db, 'DELETE FROM m03_country_risk');
  const t = now();
  // Rank 1 = highest Basel score.
  const ranked = rows.filter((r) => r.score !== undefined).sort((a, b) => b.score! - a.score!);
  const rank = new Map(ranked.map((r, i) => [r.code, i + 1]));
  for (const r of rows) run(db, 'INSERT INTO m03_country_risk (country_code, rating, source, as_of, updated_at, score, rank) VALUES (?, ?, ?, ?, ?, ?, ?)', r.code, r.rating, source, asOf, t, r.score ?? null, rank.get(r.code) ?? null);
}
const log = (db: Db, source: string, origin: string, outcome: string, entries: number, message: string, actor: AuthUser | null) =>
  run(db, 'INSERT INTO m03_country_risk_log (id, at, source, origin, outcome, entries, message, actor_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', newId(), now(), source, origin, outcome, entries, message.slice(0, 400), actor?.id ?? null);

/** First start: fill the table from the FATF snapshot so the assessment has something real and labelled to use. */
export function ensureCountryRisk(db: Db): void {
  if (one(db, 'SELECT 1 AS x FROM m03_country_risk LIMIT 1')) return;
  tx(db, () => {
    const codes = [...FATF_SNAPSHOT.blackList, ...FATF_SNAPSHOT.greyList].filter((c) => KNOWN.has(c));
    writeTable(db, codes.map((code) => ({ code, rating: 'HIGH' as const })), `Built-in starting table: ${FATF_SOURCE}`, FATF_SNAPSHOT.asOf);
    log(db, 'Built-in FATF snapshot', 'BUILT_IN', 'CHANGED', codes.length, 'Starting table created (FATF lists only; no other country is rated)', null);
  });
}

export function importCountryRisk(db: Db, csv: string, source: string, origin: 'FEED' | 'UPLOAD', actor: AuthUser | null): { entries: number; changed: boolean; skipped: string[] } {
  const parsed = parseCountryRiskCsv(csv);
  if (parsed.rows.some((r) => r.score !== undefined) && /^(uploaded|configured)/i.test(source)) source = BASEL_SOURCE;
  return applyCountryRows(db, parsed, source, origin, actor);
}

function applyCountryRows(db: Db, parsed: { rows: CountryRow[]; asOf?: string | null; skipped: string[] }, source: string, origin: 'FEED' | 'UPLOAD', actor: AuthUser | null): { entries: number; changed: boolean; skipped: string[] } {
  if (parsed.rows.length < 50) throw bad(`Only ${parsed.rows.length} countries could be read. A country-risk file should rate at least 50; nothing was changed.`);
  const checksum = crypto.createHash('sha256').update(JSON.stringify(parsed.rows.sort((a, b) => a.code.localeCompare(b.code)))).digest('hex');
  const prev = one(db, "SELECT message FROM m03_country_risk_log WHERE outcome <> 'FAILED' AND origin <> 'BUILT_IN' ORDER BY at DESC, rowid DESC LIMIT 1");
  const same = prev?.message?.includes(checksum.slice(0, 16));
  if (same) { tx(db, () => log(db, source, origin, 'UNCHANGED', parsed.rows.length, `No change (${checksum.slice(0, 16)})`, actor)); return { entries: parsed.rows.length, changed: false, skipped: parsed.skipped }; }
  tx(db, () => {
    ensureCountryRisk(db);
    writeTable(db, parsed.rows, source, parsed.asOf ?? null);
    log(db, source, origin, 'CHANGED', parsed.rows.length, `${parsed.rows.length} countries rated (${checksum.slice(0, 16)})${parsed.skipped.length ? `; ${parsed.skipped.length} line(s) not understood` : ''}`, actor);
    audit(db, { orgId: null, actor, category: 'CONFIG', action: 'COUNTRY_RISK_UPDATED', objectType: 'COUNTRY_RISK', objectId: 'GLOBAL', details: { source, origin, entries: parsed.rows.length } });
  });
  return { entries: parsed.rows.length, changed: true, skipped: parsed.skipped };
}

export function countryRiskStatus(db: Db): CountryRiskStatus {
  ensureCountryRisk(db);
  const rows = all(db, 'SELECT * FROM m03_country_risk');
  const last = one(db, 'SELECT * FROM m03_country_risk_log ORDER BY at DESC, rowid DESC LIMIT 1');
  const counts = { LOW: 0, MEDIUM: 0, HIGH: 0 };
  for (const r of rows) counts[r.rating as 'LOW' | 'MEDIUM' | 'HIGH']++;
  return {
    entries: rows.length, source: rows[0]?.source ?? null, asOf: rows[0]?.as_of ?? null, updatedAt: rows[0]?.updated_at ?? null,
    feedConfigured: !!process.env.COUNTRY_RISK_FEED_URL?.trim(), feedUrl: process.env.COUNTRY_RISK_FEED_URL?.trim() ? process.env.COUNTRY_RISK_FEED_URL.trim().replace(/\?.*$/, '?…') : null,
    lastCheck: last ? { at: last.at, outcome: last.outcome, message: last.message, origin: last.origin } : null, counts,
  };
}

export function countryScoresMap(db: Db): Record<string, number> {
  ensureCountryRisk(db);
  return Object.fromEntries(all(db, 'SELECT country_code, score FROM m03_country_risk WHERE score IS NOT NULL').map((r) => [r.country_code, r.score]));
}

export function countryRatingsMap(db: Db): Record<string, 'LOW' | 'MEDIUM' | 'HIGH'> {
  ensureCountryRisk(db);
  return Object.fromEntries(all(db, 'SELECT country_code, rating FROM m03_country_risk').map((r) => [r.country_code, r.rating]));
}

/** What the score in the table means, so an assessment never calls a complead score a Basel score. */
export function scoreScale(db: Db): { label: string; max: number } {
  const src = one(db, 'SELECT source FROM m03_country_risk LIMIT 1')?.source ?? '';
  return /complead/i.test(src) ? { label: 'complead AML Country Risk Index score', max: 100 } : { label: 'Basel AML Index score', max: 10 };
}

/**
 * Every 24 hours: read the country ratings. COUNTRY_RISK_FEED_URL, when set, is a CSV feed of the firm's own; otherwise the complead.ai
 * free AML Country Risk Index page is read. A failed read keeps the ratings already held and is written to the log.
 */
export async function refreshCountryRiskFeed(db: Db, fetcher: Fetcher = defaultFetch): Promise<{ outcome: string; message: string }> {
  ensureCountryRisk(db);
  const custom = process.env.COUNTRY_RISK_FEED_URL?.trim();
  const url = custom || COMPLEAD_URL;
  const name = custom ? (process.env.COUNTRY_RISK_FEED_NAME?.trim() || 'Configured country-risk feed') : COMPLEAD_SOURCE;
  try {
    if (!/^https:\/\//i.test(url)) throw new Error('The feed address must start with https://');
    const { status, body } = await fetcher(url);
    if (status !== 200) throw new Error(`The feed answered HTTP ${status}`);
    const text = body.toString('utf8');
    let r;
    if (!custom || text.includes('data-name="')) {
      const parsed = parseCompleadHtml(text);
      if (parsed.rows.length < 100) throw new Error(`Only ${parsed.rows.length} countries could be read from the page, so nothing was changed (the page layout may have changed)`);
      r = applyCountryRows(db, { ...parsed, asOf: now().slice(0, 10) }, name === COMPLEAD_SOURCE || !custom ? COMPLEAD_SOURCE : name, 'FEED', null);
    } else r = importCountryRisk(db, text, name, 'FEED', null);
    return { outcome: r.changed ? 'CHANGED' : 'UNCHANGED', message: `${r.entries} countries${r.skipped.length ? `; ${r.skipped.length} not recognised` : ''}` };
  } catch (e: any) {
    const message = String(e?.message ?? e).slice(0, 300);
    tx(db, () => log(db, name, 'FEED', 'FAILED', 0, message, null));
    return { outcome: 'FAILED', message };
  }
}
