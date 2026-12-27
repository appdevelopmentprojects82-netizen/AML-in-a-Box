import { newId } from '../../platform/db.ts';
import { toCountryCode } from '../m16-docreader/extract.ts';
import { validateAnswers } from './template.ts';
import { DIAL_CODES } from '../../platform/dial-codes.ts';
import type { Answers, FieldDef, SectionDef, TemplateDefinition } from './template.ts';

/**
 * Starting values for a new CDD record, handed over by the Screening, Document Reader and Risk Assessment screens
 * ("Create CDD"). Values are matched to the form by what each field holds (its data role or risk role), never by field id,
 * so they work with whatever template the firm has published. Everything stays amendable in the draft.
 */
export interface Prefill {
  /** Keyed by data role (FULL_NAME, DATE_OF_BIRTH, PASSPORT_NUMBER, COMPANY_NAME, ...) or risk role (NATIONALITY, RESIDENCE_COUNTRY, INCOME_TYPE, PAYMENT_MODE, CURRENCY, PEP ...). */
  fields: Record<string, string | boolean>;
  parties: { name: string; role: 'ubo' | 'shareholder' | 'director' | 'signatory'; percent: number | null; nationality: string | null; residence: string | null }[];
}

const asRecord = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const PARTY_ROLES = ['ubo', 'shareholder', 'director', 'signatory'];

/** Reads an untrusted body into a Prefill (unknown keys and odd values are dropped, never rejected). */
export function readPrefill(input: unknown): Prefill | null {
  const b = asRecord(input);
  if (Object.keys(b).length === 0) return null;
  const fields: Prefill['fields'] = {};
  for (const [k, v] of Object.entries(asRecord(b.fields)).slice(0, 60)) {
    if (!/^[A-Z_]{2,40}$/.test(k)) continue;
    if (typeof v === 'string' && v.trim()) fields[k] = v.trim().slice(0, 600);
    else if (typeof v === 'boolean') fields[k] = v;
  }
  const parties = (Array.isArray(b.parties) ? b.parties : []).slice(0, 20).map((p) => {
    const o = asRecord(p);
    const name = typeof o.name === 'string' ? o.name.trim().slice(0, 200) : '';
    const percent = typeof o.percent === 'number' && o.percent >= 0 && o.percent <= 100 ? o.percent : null;
    return {
      name, role: (PARTY_ROLES.includes(String(o.role)) ? String(o.role) : 'ubo') as Prefill['parties'][number]['role'], percent,
      nationality: typeof o.nationality === 'string' ? o.nationality : null, residence: typeof o.residence === 'string' ? o.residence : null,
    };
  }).filter((p) => p.name);
  return Object.keys(fields).length || parties.length ? { fields, parties } : null;
}

function valueFor(f: FieldDef, raw: string | boolean | undefined): unknown {
  if (raw === undefined) return undefined;
  switch (f.type) {
    case 'yesno': return typeof raw === 'boolean' ? raw : undefined;
    case 'country': return typeof raw === 'string' ? (toCountryCode(raw) ?? undefined) : undefined;
    case 'currency': return typeof raw === 'string' ? raw.toUpperCase() : undefined;
    case 'date': return typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : undefined;
    case 'select': return typeof raw === 'string' && f.options?.some((o) => o.value === raw) ? raw : undefined;
    case 'text': case 'longtext': return typeof raw === 'string' ? raw : undefined;
    default: return undefined;
  }
}

const roleOf = (f: FieldDef) => (f.riskRole === 'HOLDER_NATIONALITY' ? 'NATIONALITY' : f.dataRole ?? f.riskRole);

/** "+971551234567" -> code "971" and number "551234567" (the longest dialling code that fits). */
export function splitPhone(raw: string): { code: string; number: string } | null {
  const d = raw.replace(/[\s\-.()]/g, '').replace(/^\+/, '').replace(/^00/, '');
  const code = [...DIAL_CODES].sort((a, b) => b.length - a.length).find((c) => d.startsWith(c) && d.length - c.length >= 4);
  return code ? { code, number: d.slice(code.length) } : null;
}

/** Builds the answers object for a new draft. Anything the form would not accept is left out, so the draft always saves. */
export function buildPrefillAnswers(def: TemplateDefinition, prefill: Prefill): Answers {
  const answers: Record<string, unknown> = {};
  const isParties = (s: SectionDef) => s.repeatable && s.fields.some((f) => f.dataRole === 'PARTY_NAME');
  for (const s of def.sections) {
    if (isParties(s)) {
      answers[s.id] = prefill.parties.slice(0, s.maxItems ?? 20).map((p) => {
        const item: Record<string, unknown> = { _id: newId() };
        for (const f of s.fields) {
          if (f.dataRole === 'PARTY_NAME') item[f.id] = p.name;
          else if (f.type === 'select' && f.options?.some((o) => o.value === 'ubo')) item[f.id] = p.role;
          else if (f.riskRole === 'PARTY_PERCENT' && p.percent !== null) item[f.id] = p.percent;
          else if (f.riskRole === 'PARTY_NATIONALITY' && p.nationality) { const c = toCountryCode(p.nationality); if (c) item[f.id] = c; }
          else if (f.riskRole === 'PARTY_RESIDENCE' && p.residence) { const c = toCountryCode(p.residence); if (c) item[f.id] = c; }
        }
        return item;
      });
      continue;
    }
    if (s.repeatable && s.fields.some((f) => f.riskRole === 'HOLDER_NATIONALITY')) {
      // The first nationality entry starts with what the caller knows: nationality, passport and national ID.
      const item: Record<string, unknown> = { _id: newId() };
      for (const f of s.fields) { const role = roleOf(f); const v = role ? valueFor(f, prefill.fields[role]) : undefined; if (v !== undefined) item[f.id] = f.dataRole === 'NATIONAL_ID_NUMBER' && typeof v === 'string' ? v.replace(/[\s-]/g, '') : v; }
      answers[s.id] = Object.keys(item).length > 1 ? [item] : [];
      continue;
    }
    if (s.repeatable && s.fields.some((f) => f.dataRole === 'PHONE_NUMBER')) {
      const ph = typeof prefill.fields.PHONE === 'string' ? splitPhone(prefill.fields.PHONE) : null;
      answers[s.id] = ph ? [{ _id: newId(), ...Object.fromEntries(s.fields.map((f) => [f.id, f.dataRole === 'PHONE_CODE' ? ph.code : ph.number])) }] : [];
      continue;
    }
    if (s.repeatable) continue;
    const item: Record<string, unknown> = {};
    for (const f of s.fields) {
      const role = roleOf(f);
      const v = role ? valueFor(f, prefill.fields[role]) : undefined;
      if (v !== undefined) item[f.id] = f.dataRole === 'NATIONAL_ID_NUMBER' && typeof v === 'string' ? v.replace(/[\s-]/g, '') : v;
    }
    answers[s.id] = item;
  }
  // The business sector decides which questions show, so a sector given by the caller is applied first.
  const sector = prefill.fields.BUSINESS_SECTOR;
  if (typeof sector === 'string') {
    for (const s of def.sections) for (const f of s.fields) if (f.id === 'business_sector' && f.options?.some((o) => o.value === sector)) (answers[s.id] as Record<string, unknown>)[f.id] = sector;
  }
  // Drop whatever the draft validation would refuse (too long, a date in the future ...), a few passes at most.
  for (let pass = 0; pass < 4; pass++) {
    const { clean, errors } = validateAnswers(def, answers, 'draft', []);
    if (errors.length === 0) return clean;
    for (const e of errors) {
      const m = /^([a-z0-9_]+)(?:\[(\d+)\])?\.([a-z0-9_]+)$/.exec(e.path);
      if (!m) continue;
      const sec = answers[m[1]];
      const target = Array.isArray(sec) ? sec[Number(m[2] ?? 0)] : sec;
      if (target && typeof target === 'object') delete (target as Record<string, unknown>)[m[3]];
    }
  }
  return validateAnswers(def, {}, 'draft', []).clean;
}
