import { all, newId, now, one, run, tx } from '../../platform/db.ts';
import type { Db } from '../../platform/db.ts';
import { audit } from '../../platform/audit.ts';
import type { AuthUser } from '../../platform/http.ts';
import { listCddIdentitiesV1 } from './contracts.ts';
import type { CddIdentityV1 } from './contracts.ts';

export interface DedupeMatch { customerId: string; customerNumber: string; name: string; customerType: 'INDIVIDUAL' | 'COMPANY'; status: string; strength: 'STRONG' | 'POSSIBLE'; reasons: string[] }
export interface DedupeResult {
  runAt: string;
  /** The customer number (CIF) the case now sits under, when it was merged. */
  cif: string | null;
  merged: boolean;
  note: string;
  matches: DedupeMatch[];
  parties: { name: string; role: string; matches: DedupeMatch[] }[];
}

const alnum = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
/** A name compared regardless of word order, case and punctuation. */
const nameKey = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean).sort().join(' ');

interface Known { master: { id: string; number: string; name: string; type: 'INDIVIDUAL' | 'COMPANY'; status: string }; passports: Set<string>; nationalIds: Set<string>; licences: Set<string>; names: Set<string>; dobs: Set<string>; nationalities: Set<string> }

/** Every customer the firm holds (approved, being amended or awaiting approval), with the identifiers of all the cases merged under it. */
function knownCustomers(db: Db, orgId: string, exceptCustomerId: string): Known[] {
  const rows = new Map<string, any>(all(db, 'SELECT id, customer_number, cif_number, status FROM cdd_customers WHERE org_id = ?', orgId).map((r) => [r.id, r]));
  const byNumber = new Map<string, any>([...rows.values()].map((r) => [r.customer_number, r]));
  const out = new Map<string, Known>();
  for (const id of listCddIdentitiesV1(db, orgId)) {
    const row = rows.get(id.customerId);
    if (!row || id.customerId === exceptCustomerId) continue;
    if (!['APPROVED', 'AMENDMENT_DRAFT', 'PENDING_APPROVAL'].includes(row.status)) continue;
    const masterRow = row.cif_number ? byNumber.get(row.cif_number) ?? row : row;
    const masterIdent: CddIdentityV1 | undefined = masterRow.id === id.customerId ? id : undefined;
    const k = out.get(masterRow.id) ?? { master: { id: masterRow.id, number: masterRow.customer_number, name: masterIdent?.name ?? '', type: id.customerType, status: masterRow.status }, passports: new Set(), nationalIds: new Set(), licences: new Set(), names: new Set(), dobs: new Set(), nationalities: new Set() };
    if (masterIdent) k.master.name = masterIdent.name;
    else if (!k.master.name) k.master.name = id.name;
    for (const p of id.all.passports) if (alnum(p).length >= 4) k.passports.add(alnum(p));
    for (const n of id.all.nationalIds) if (alnum(n).length >= 4) k.nationalIds.add(alnum(n));
    if (id.data.LICENCE_NUMBER && alnum(id.data.LICENCE_NUMBER).length >= 4) k.licences.add(alnum(id.data.LICENCE_NUMBER));
    if (id.name) k.names.add(nameKey(id.name));
    if (id.data.DATE_OF_BIRTH) k.dobs.add(id.data.DATE_OF_BIRTH);
    for (const n of id.all.nationalities) k.nationalities.add(n);
    out.set(masterRow.id, k);
  }
  return [...out.values()];
}

const toMatch = (k: Known, strength: 'STRONG' | 'POSSIBLE', reasons: string[]): DedupeMatch => ({ customerId: k.master.id, customerNumber: k.master.number, name: k.master.name, customerType: k.master.type, status: k.master.status, strength, reasons });

function compare(known: Known[], who: { type: 'INDIVIDUAL' | 'COMPANY'; name: string; passports: string[]; nationalIds: string[]; licence: string | null; dob: string | null; nationalities: string[] }): DedupeMatch[] {
  const out: DedupeMatch[] = [];
  const nk = nameKey(who.name);
  for (const k of known) {
    if (k.master.type !== who.type) continue;
    const reasons: string[] = []; let strong = false;
    for (const p of who.passports) if (alnum(p).length >= 4 && k.passports.has(alnum(p))) { reasons.push(`Same passport number (${p})`); strong = true; }
    for (const n of who.nationalIds) if (alnum(n).length >= 4 && k.nationalIds.has(alnum(n))) { reasons.push(`Same national ID (${n})`); strong = true; }
    if (who.licence && alnum(who.licence).length >= 4 && k.licences.has(alnum(who.licence))) { reasons.push(`Same licence / registration number (${who.licence})`); strong = true; }
    const sameName = !!nk && k.names.has(nk);
    if (sameName && who.dob && k.dobs.has(who.dob)) { reasons.push('Same name and date of birth'); strong = true; }
    else if (sameName) reasons.push('Same name (nothing else to confirm it is the same person)');
    if (reasons.length) out.push(toMatch(k, strong ? 'STRONG' : 'POSSIBLE', reasons));
  }
  return out.sort((a, b) => (a.strength === b.strength ? 0 : a.strength === 'STRONG' ? -1 : 1));
}

/**
 * Looks for the customer among those the firm already holds. One strong match merges the case under that customer's number (CIF);
 * several different strong matches are reported and nothing is merged; a name-only match is shown for a person to judge.
 * The people and companies listed on a company case (owners, directors) are checked the same way and reported.
 */
export function runDedupe(db: Db, actor: AuthUser, customerId: string): DedupeResult {
  const orgId = actor.orgId!;
  const c = one(db, 'SELECT * FROM cdd_customers WHERE id = ? AND org_id = ?', customerId, orgId);
  if (!c) throw new Error('not found');
  const idents = listCddIdentitiesV1(db, orgId).filter((x) => x.customerId === customerId);
  const me = idents[0];
  const known = knownCustomers(db, orgId, customerId);
  // A case already merged under a CIF is compared with the other customers only; its own CIF is not a "duplicate" of itself.
  const mine = compare(known, { type: me.customerType, name: me.name, passports: me.all.passports, nationalIds: me.all.nationalIds, licence: me.data.LICENCE_NUMBER ?? null, dob: me.data.DATE_OF_BIRTH ?? null, nationalities: me.all.nationalities });
  const strong = mine.filter((m) => m.strength === 'STRONG');
  let cif: string | null = c.cif_number ?? null; let merged = false; let note: string;
  if (strong.length === 1) {
    cif = strong[0].customerNumber; merged = true;
    note = `This customer is already held as ${cif} (${strong[0].name}). The case is merged under that customer number, so its documents, history and alerts appear together in 360 Customer View.`;
  } else if (strong.length > 1) {
    cif = c.cif_number ?? null;
    note = `More than one existing customer matches strongly (${strong.map((m) => m.customerNumber).join(', ')}). Nothing was merged. Check which one is right and ask the Compliance Officer to resolve the duplicate.`;
  } else if (mine.length) note = 'Only a name matches. It is shown below for you to judge; nothing was merged.';
  else { note = 'No existing customer matches. This case keeps its own customer number.'; if (c.cif_number) { cif = null; } }

  // Owners, directors and other people on a company case: is each of them already a customer?
  const parties = me.customerType === 'COMPANY' ? me.parties.filter((p) => p.name.trim()).map((p) => ({
    name: p.name, role: p.role,
    matches: compare(known, { type: 'INDIVIDUAL', name: p.name, passports: [], nationalIds: [], licence: null, dob: null, nationalities: p.nationality ? [p.nationality] : [] }),
  })).filter((p) => p.matches.length) : [];

  const result: DedupeResult = { runAt: now(), cif, merged, note, matches: mine, parties };
  tx(db, () => {
    if (strong.length === 1) run(db, 'UPDATE cdd_customers SET cif_number = ? WHERE id = ?', cif, customerId);
    else if (strong.length === 0 && c.cif_number) run(db, 'UPDATE cdd_customers SET cif_number = NULL WHERE id = ?', customerId);
    run(db, 'INSERT INTO cdd_dedupe_runs (id, org_id, customer_id, run_by, run_at, result) VALUES (?, ?, ?, ?, ?, ?)', newId(), orgId, customerId, actor.id, result.runAt, JSON.stringify(result));
    audit(db, { orgId, actor, category: 'CDD', action: 'CDD_DEDUPE_RUN', objectType: 'CDD', objectId: customerId, details: { matches: mine.length, merged, cif, partyMatches: parties.length } });
  });
  return result;
}

export function latestDedupe(db: Db, orgId: string, customerId: string): DedupeResult | null {
  const r = one(db, 'SELECT result FROM cdd_dedupe_runs WHERE org_id = ? AND customer_id = ? ORDER BY run_at DESC, rowid DESC LIMIT 1', orgId, customerId);
  return r ? JSON.parse(r.result) : null;
}
