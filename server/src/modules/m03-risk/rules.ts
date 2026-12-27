import { all, now, one, run, tx } from '../../platform/db.ts';
import type { Db } from '../../platform/db.ts';
import { audit } from '../../platform/audit.ts';
import { bad } from '../../platform/http.ts';
import { APPROVER_ROLES } from '../../platform/master.routes.ts';
import type { AuthUser } from '../../platform/http.ts';
import { COUNTRY_CODES } from '../m01-cdd/template.ts';
import { countryRatingsMap, countryScoresMap, scoreScale } from './country-risk.ts';
import type { CurrencyRule, SanctionedBank } from './engine.ts';

/** Owner instruction, 16 Dec 2026: Iran, Syria, North Korea, Cuba, Sudan, Russia and Belarus (and the sanctioned areas of Ukraine, asked in the form). */
export const DEFAULT_SANCTIONED = ['IR', 'SY', 'KP', 'CU', 'SD', 'RU', 'BY'];
export const SANCTIONED_SOURCE = 'Owner instruction of 16 December 2026 (Iran, Syria, North Korea, Cuba, Sudan, Russia, Belarus)';

/**
 * Starting high-risk list, chosen by the owner: the FATF lists as published on 30 October 2026
 * (https://www.fatf-gafi.org/en/countries/black-and-grey-lists.html, read on 22 Nov 2026). FATF updates them about
 * three times a year; nothing here updates automatically, so the Master Configurer must refresh the list.
 */
export const FATF_SNAPSHOT = {
  asOf: '2026-10-30',
  blackList: ['KP', 'IR', 'MM'], // Democratic People's Republic of Korea, Iran, Myanmar
  greyList: ['AO', 'BO', 'BA', 'CM', 'HT', 'IQ', 'KE', 'KW', 'LA', 'LB', 'NP', 'PG', 'SS', 'SY', 'VE', 'VN', 'VG', 'YE'],
};
export const FATF_SOURCE = `FATF "High-Risk Jurisdictions subject to a Call for Action" and "Jurisdictions under Increased Monitoring", as published on 30 October 2026`;
const DEFAULT_HIGH_RISK = [...new Set([...FATF_SNAPSHOT.blackList, ...FATF_SNAPSHOT.greyList])];

const KNOWN = new Set(COUNTRY_CODES);
const regions = new Intl.DisplayNames(['en'], { type: 'region' });
export const countryName = (code: string): string => { try { return regions.of(code) ?? code; } catch { return code; } };

export interface RulesInForce {
  version: number; sanctioned: string[]; highRisk: string[]; sanctionedSource: string; highRiskSource: string; updatedAt: string;
  countryRatings: Record<string, 'LOW' | 'MEDIUM' | 'HIGH'>; countryScores: Record<string, number>; countryScoreScale: { label: string; max: number }; currencyRules: CurrencyRule[]; sanctionedBanks: SanctionedBank[];
  firmAppetite: { country: string; level: 'RESTRICTED' | 'PROHIBITED'; comment: string }[];
}

function seed(db: Db, orgId: string) {
  run(db, 'INSERT INTO m03_rules_meta (org_id, version, high_risk_source, sanctioned_source, updated_by, updated_at) VALUES (?, 1, ?, ?, NULL, ?)', orgId, FATF_SOURCE, SANCTIONED_SOURCE, now());
  for (const c of DEFAULT_SANCTIONED) run(db, "INSERT INTO m03_country_rules (org_id, country_code, category) VALUES (?, ?, 'SANCTIONED')", orgId, c);
  for (const c of DEFAULT_HIGH_RISK) run(db, "INSERT INTO m03_country_rules (org_id, country_code, category) VALUES (?, ?, 'HIGH_RISK')", orgId, c);
}

/** The firm's country lists. A firm that never configured them gets the owner's defaults on first use. */
export function rulesFor(db: Db, orgId: string): RulesInForce {
  let meta = one(db, 'SELECT * FROM m03_rules_meta WHERE org_id = ?', orgId);
  if (!meta) { tx(db, () => seed(db, orgId)); meta = one(db, 'SELECT * FROM m03_rules_meta WHERE org_id = ?', orgId); }
  const rows = all(db, 'SELECT country_code, category FROM m03_country_rules WHERE org_id = ? ORDER BY country_code', orgId);
  return {
    version: meta.version, sanctioned: rows.filter((r) => r.category === 'SANCTIONED').map((r) => r.country_code),
    highRisk: rows.filter((r) => r.category === 'HIGH_RISK').map((r) => r.country_code),
    sanctionedSource: meta.sanctioned_source, highRiskSource: meta.high_risk_source, updatedAt: meta.updated_at,
    countryRatings: countryRatingsMap(db), countryScores: countryScoresMap(db), countryScoreScale: scoreScale(db),
    currencyRules: all(db, 'SELECT * FROM m03_currency_rules ORDER BY country_code, currency').map((c) => ({ country: c.country_code, currency: c.currency, rating: c.rating, note: c.note })),
    sanctionedBanks: all(db, 'SELECT * FROM m03_sanctioned_banks WHERE active = 1 ORDER BY country_code, name').map((b) => ({ name: b.name, country: b.country_code })),
    firmAppetite: all(db, 'SELECT country_code, level, comment FROM firm_risk_appetite WHERE org_id = ? ORDER BY country_code', orgId).map((a) => ({ country: a.country_code, level: a.level, comment: a.comment })),
  };
}

const clean = (v: unknown, what: string): string[] => {
  if (!Array.isArray(v)) throw bad(`${what} must be a list of country codes`);
  const out = [...new Set(v.map((c) => String(c).toUpperCase()))];
  for (const c of out) if (!KNOWN.has(c)) throw bad(`${what}: "${c.slice(0, 10)}" is not a recognised country code`);
  return out.sort();
};

export function saveRules(db: Db, actor: AuthUser, orgId: string, body: { sanctioned?: unknown; highRisk?: unknown }, sourceNote: string | null = null): RulesInForce {
  const prev = rulesFor(db, orgId);
  const sanctioned = clean(body.sanctioned ?? prev.sanctioned, 'sanctioned countries');
  const highRisk = clean(body.highRisk ?? prev.highRisk, 'high-risk countries');
  tx(db, () => {
    run(db, 'DELETE FROM m03_country_rules WHERE org_id = ?', orgId);
    for (const c of sanctioned) run(db, "INSERT INTO m03_country_rules (org_id, country_code, category) VALUES (?, ?, 'SANCTIONED')", orgId, c);
    for (const c of highRisk) run(db, "INSERT INTO m03_country_rules (org_id, country_code, category) VALUES (?, ?, 'HIGH_RISK')", orgId, c);
    const edited = sourceNote ?? 'Edited by the Master Configurer';
    run(db, 'UPDATE m03_rules_meta SET version = version + 1, high_risk_source = ?, sanctioned_source = ?, updated_by = ?, updated_at = ? WHERE org_id = ?',
      sourceNote ? FATF_SOURCE : JSON.stringify(prev.highRisk) === JSON.stringify(highRisk) ? prev.highRiskSource : edited,
      sourceNote ? SANCTIONED_SOURCE : JSON.stringify(prev.sanctioned) === JSON.stringify(sanctioned) ? prev.sanctionedSource : edited, actor.id, now(), orgId);
    audit(db, { orgId, actor, category: 'CONFIG', action: 'RISK_COUNTRY_LISTS_CHANGED', objectType: 'RISK_RULES', objectId: orgId,
      details: { previous: { sanctioned: prev.sanctioned, highRisk: prev.highRisk }, next: { sanctioned, highRisk }, reset: !!sourceNote, version: prev.version + 1 } });
  });
  return rulesFor(db, orgId);
}

/** Back to the owner's sanctioned list and the FATF snapshot. */
export const resetRules = (db: Db, actor: AuthUser, orgId: string): RulesInForce =>
  saveRules(db, actor, orgId, { sanctioned: DEFAULT_SANCTIONED, highRisk: DEFAULT_HIGH_RISK }, 'reset');

// ---- approval routes per risk rating ------------------------------------------------------------------------

export const ROUTE_KEYS = ['LOW', 'MEDIUM', 'HIGH', 'RESTRICTED', 'INCOMPLETE'] as const;
export type RouteKey = (typeof ROUTE_KEYS)[number];
export type RouteSteps = { roles: string[] }[];

/**
 * Starting mapping chosen by the owner (22 Nov 2026): everything flows to the Compliance Officer; Restricted and
 * Prohibited first need the Business Head. A case that cannot be rated yet (INCOMPLETE) takes the strictest route.
 */
export const DEFAULT_ROUTES: Record<RouteKey, RouteSteps> = {
  LOW: [{ roles: ['COMPLIANCE_OFFICER'] }], MEDIUM: [{ roles: ['COMPLIANCE_OFFICER'] }], HIGH: [{ roles: ['COMPLIANCE_OFFICER'] }],
  RESTRICTED: [{ roles: ['BUSINESS_HEAD'] }, { roles: ['COMPLIANCE_OFFICER'] }],
  INCOMPLETE: [{ roles: ['BUSINESS_HEAD'] }, { roles: ['COMPLIANCE_OFFICER'] }],
};

export function routeRulesFor(db: Db, orgId: string): Record<RouteKey, RouteSteps> {
  const rows = all(db, 'SELECT rating, steps FROM m03_route_rules WHERE org_id = ?', orgId);
  const out = { ...DEFAULT_ROUTES } as Record<RouteKey, RouteSteps>;
  for (const r of rows) if ((ROUTE_KEYS as readonly string[]).includes(r.rating)) out[r.rating as RouteKey] = JSON.parse(r.steps);
  return out;
}

const cleanSteps = (v: unknown, key: string): RouteSteps => {
  if (!Array.isArray(v) || v.length < 1 || v.length > 5) throw bad(`${key}: needs 1-5 approval levels`);
  return v.map((s: any, i: number) => {
    if (!Array.isArray(s?.roles) || s.roles.length === 0) throw bad(`${key}, level ${i + 1}: choose at least one approver role`);
    const roles = [...new Set(s.roles.map((x: unknown) => String(x)))] as string[];
    for (const role of roles) if (!(APPROVER_ROLES as readonly string[]).includes(role)) throw bad(`${key}, level ${i + 1}: "${role.slice(0, 40)}" is not an approver role`);
    return { roles };
  });
};

export function saveRouteRules(db: Db, actor: AuthUser, orgId: string, body: Record<string, unknown>): Record<RouteKey, RouteSteps> {
  const prev = routeRulesFor(db, orgId);
  const next = { ...prev };
  for (const key of ROUTE_KEYS) if (body?.[key] !== undefined) next[key] = cleanSteps(body[key], key);
  tx(db, () => {
    for (const key of ROUTE_KEYS) {
      if (JSON.stringify(prev[key]) === JSON.stringify(next[key])) continue;
      run(db, `INSERT INTO m03_route_rules (org_id, rating, steps, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)
               ON CONFLICT(org_id, rating) DO UPDATE SET steps = excluded.steps, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
        orgId, key, JSON.stringify(next[key]), actor.id, now());
      audit(db, { orgId, actor, category: 'CONFIG', action: 'RISK_ROUTE_CHANGED', objectType: 'RISK_ROUTE', objectId: key, details: { rating: key, previous: prev[key], next: next[key] } });
    }
  });
  return routeRulesFor(db, orgId);
}
