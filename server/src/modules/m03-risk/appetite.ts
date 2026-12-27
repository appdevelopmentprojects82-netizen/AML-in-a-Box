import { all, newId, now, one, run } from '../../platform/db.ts';
import type { Db } from '../../platform/db.ts';
import { audit } from '../../platform/audit.ts';
import { bad, notFound } from '../../platform/http.ts';
import type { AuthUser } from '../../platform/http.ts';
import { COUNTRY_CODES } from '../m01-cdd/template.ts';
import { countryName } from './rules.ts';

export interface AppetiteEntry { id: string; country: string; countryName: string; level: 'RESTRICTED' | 'PROHIBITED'; comment: string; updatedAt: string }
export interface AppetiteHit { country: string; countryName: string; level: 'RESTRICTED' | 'PROHIBITED'; comment: string }

const KNOWN = new Set<string>(COUNTRY_CODES);
const dto = (r: any): AppetiteEntry => ({ id: r.id, country: r.country_code, countryName: countryName(r.country_code), level: r.level, comment: r.comment, updatedAt: r.updated_at });

export function listAppetite(db: Db, orgId: string): AppetiteEntry[] {
  return all(db, 'SELECT * FROM firm_risk_appetite WHERE org_id = ?', orgId).map(dto).sort((a, b) => a.countryName.localeCompare(b.countryName));
}

/** The firm's appetite entries that apply to any of these nationalities (country codes). */
export function appetiteHits(db: Db, orgId: string, codes: (string | null | undefined)[]): AppetiteHit[] {
  const set = new Set(codes.filter((c): c is string => !!c).map((c) => c.toUpperCase()));
  return listAppetite(db, orgId).filter((e) => set.has(e.country)).map((e) => ({ country: e.country, countryName: e.countryName, level: e.level, comment: e.comment }));
}

export function saveAppetite(db: Db, actor: AuthUser, body: any): AppetiteEntry {
  const country = typeof body?.country === 'string' ? body.country.trim().toUpperCase() : '';
  if (!KNOWN.has(country)) throw bad('Choose a nationality from the list');
  if (body?.level !== 'RESTRICTED' && body?.level !== 'PROHIBITED') throw bad('Choose Restricted or Prohibited');
  const comment = typeof body?.comment === 'string' ? body.comment.trim().slice(0, 1000) : '';
  if (comment.length < 3) throw bad('Give the comment (the reason in the firm\'s policy)');
  const existing = one(db, 'SELECT * FROM firm_risk_appetite WHERE org_id = ? AND country_code = ?', actor.orgId, country);
  if (existing) run(db, 'UPDATE firm_risk_appetite SET level = ?, comment = ?, updated_at = ? WHERE id = ?', body.level, comment, now(), existing.id);
  else run(db, 'INSERT INTO firm_risk_appetite (id, org_id, country_code, level, comment, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', newId(), actor.orgId, country, body.level, comment, actor.id, now(), now());
  audit(db, { orgId: actor.orgId, actor, category: 'CONFIG', action: existing ? 'RISK_APPETITE_CHANGED' : 'RISK_APPETITE_ADDED', objectType: 'RISK_APPETITE', objectId: country, details: { country, level: body.level } });
  return dto(one(db, 'SELECT * FROM firm_risk_appetite WHERE org_id = ? AND country_code = ?', actor.orgId, country));
}

export function removeAppetite(db: Db, actor: AuthUser, id: string): void {
  const e = one(db, 'SELECT * FROM firm_risk_appetite WHERE id = ? AND org_id = ?', id, actor.orgId);
  if (!e) throw notFound();
  run(db, 'DELETE FROM firm_risk_appetite WHERE id = ?', id);
  audit(db, { orgId: actor.orgId, actor, category: 'CONFIG', action: 'RISK_APPETITE_REMOVED', objectType: 'RISK_APPETITE', objectId: e.country_code, details: { country: e.country_code } });
}
