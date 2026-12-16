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
 * IBM sells country risk ratings as "IBM Financial Crimes Geographic Risk Insight" (about 280 jurisdictions, updated three
 * times a year). No public download or API for it could be confirmed, so this application does NOT contain IBM data. What it
 * does instead:
 *   1. a built-in starting table from the FATF lists (High), clearly labelled;
 *   2. a daily check of a feed address you set in COUNTRY_RISK_FEED_URL (a CSV: country, rating). Point it at the file you get
 *      from IBM (or any other provider) and the table updates itself whenever the file changes;
 *   3. a manual upload of the same CSV by the Master Configurer.
 */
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

export function parseCountryRiskCsv(text: string): { rows: { code: string; rating: 'LOW' | 'MEDIUM' | 'HIGH' }[]; asOf: string | null; skipped: string[] } {
  const rows = new Map<string, 'LOW' | 'MEDIUM' | 'HIGH'>();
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
    const rating = RATING_WORDS[b.toLowerCase()];
    if (!rating) { if (!/^(country|code|iso)/i.test(a)) skipped.push(line.slice(0, 40)); continue; } // header row or unreadable
    const code = a.length === 2 && KNOWN.has(a.toUpperCase()) ? a.toUpperCase() : ALIASES[a.toLowerCase()] ?? BY_NAME.get(a.toLowerCase());
    if (!code) { skipped.push(line.slice(0, 40)); continue; }
    rows.set(code, rating);
  }
  return { rows: [...rows].map(([code, rating]) => ({ code, rating })), asOf, skipped };
}

function writeTable(db: Db, rows: { code: string; rating: 'LOW' | 'MEDIUM' | 'HIGH' }[], source: string, asOf: string | null) {
  run(db, 'DELETE FROM m03_country_risk');
  const t = now();
  for (const r of rows) run(db, 'INSERT INTO m03_country_risk (country_code, rating, source, as_of, updated_at) VALUES (?, ?, ?, ?, ?)', r.code, r.rating, source, asOf, t);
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
  if (parsed.rows.length < 50) throw bad(`Only ${parsed.rows.length} countries could be read. A country-risk file should rate at least 50; nothing was changed.`);
  const checksum = crypto.createHash('sha256').update(JSON.stringify(parsed.rows.sort((a, b) => a.code.localeCompare(b.code)))).digest('hex');
  const prev = one(db, "SELECT message FROM m03_country_risk_log WHERE outcome <> 'FAILED' AND origin <> 'BUILT_IN' ORDER BY at DESC, rowid DESC LIMIT 1");
  const same = prev?.message?.includes(checksum.slice(0, 16));
  if (same) { tx(db, () => log(db, source, origin, 'UNCHANGED', parsed.rows.length, `No change (${checksum.slice(0, 16)})`, actor)); return { entries: parsed.rows.length, changed: false, skipped: parsed.skipped }; }
  tx(db, () => {
    ensureCountryRisk(db);
    writeTable(db, parsed.rows, source, parsed.asOf);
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

export function countryRatingsMap(db: Db): Record<string, 'LOW' | 'MEDIUM' | 'HIGH'> {
  ensureCountryRisk(db);
  return Object.fromEntries(all(db, 'SELECT country_code, rating FROM m03_country_risk').map((r) => [r.country_code, r.rating]));
}

/** Daily: read the configured feed. Without a feed address nothing is fetched and the log says so. */
export async function refreshCountryRiskFeed(db: Db, fetcher: Fetcher = defaultFetch): Promise<{ outcome: string; message: string }> {
  ensureCountryRisk(db);
  const url = process.env.COUNTRY_RISK_FEED_URL?.trim();
  const name = process.env.COUNTRY_RISK_FEED_NAME?.trim() || 'Configured country-risk feed';
  if (!url) { tx(db, () => log(db, name, 'FEED', 'FAILED', 0, 'NOT CONFIGURED: set COUNTRY_RISK_FEED_URL to a CSV of country risk ratings (for example the file supplied by IBM)', null)); return { outcome: 'FAILED', message: 'No feed address is configured' }; }
  try {
    if (!/^https:\/\//i.test(url)) throw new Error('The feed address must start with https://');
    const { status, body } = await fetcher(url);
    if (status !== 200) throw new Error(`The feed answered HTTP ${status}`);
    const r = importCountryRisk(db, body.toString('utf8'), name, 'FEED', null);
    return { outcome: r.changed ? 'CHANGED' : 'UNCHANGED', message: `${r.entries} countries` };
  } catch (e: any) {
    const message = String(e?.message ?? e).slice(0, 300);
    tx(db, () => log(db, name, 'FEED', 'FAILED', 0, message, null));
    return { outcome: 'FAILED', message };
  }
}
