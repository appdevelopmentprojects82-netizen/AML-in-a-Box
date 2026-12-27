/**
 * M01 template engine: validates admin-configured form definitions and validates answers against them.
 * Definitions are pure data. No expressions, regexes, SQL or HTML from the configurer are ever executed.
 */

import { PHONE_HELP, normalizePhone } from '../../platform/phone.ts';

export const FIELD_TYPES = ['text', 'longtext', 'number', 'date', 'select', 'multiselect', 'yesno', 'email', 'country', 'document', 'currency'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

/**
 * Roles a form field can play for the risk assessment module (M03). The Master Configurer tags the fields of a
 * template; M03 reads the approved answers by role, so no field id is hard-coded and any firm form can be used.
 */
export const RISK_ROLES = ['NATIONALITY', 'SECOND_NATIONALITY', 'RESIDENCE_COUNTRY', 'INCOME_TYPE', 'SANCTIONED_FLOWS', 'PEP', 'ADVERSE_NEWS', 'CASH_USE',
  'PAYMENT_MODE', 'CURRENCY', 'ORIGIN_BANK', 'ORIGIN_COUNTRY', 'SANCTIONED_REGION', 'PARTY_NATIONALITY', 'PARTY_RESIDENCE', 'PARTY_PERCENT', 'HOLDER_NATIONALITY'] as const;
/** Roles that belong to the entries of a repeatable section (owners, directors...). All others belong to ordinary sections. */
export const PARTY_ROLES: readonly string[] = ['PARTY_NATIONALITY', 'PARTY_RESIDENCE', 'PARTY_PERCENT'];
/** Risk roles of a repeatable list of the customer's own nationalities (each with its passport and ID). */
export const HOLDER_ROLES: readonly string[] = ['HOLDER_NATIONALITY'];
export const PAYMENT_MODE_VALUES = ['cash', 'bank_transfer', 'cheque', 'card', 'virtual_asset', 'other'];
export type RiskRole = (typeof RISK_ROLES)[number];
/** The field type each role requires. INCOME_TYPE is a select whose option values are 'salaried' and/or 'self_employed'. */
export const RISK_ROLE_TYPE: Record<RiskRole, FieldType> = {
  NATIONALITY: 'country', SECOND_NATIONALITY: 'country', RESIDENCE_COUNTRY: 'country', INCOME_TYPE: 'select',
  SANCTIONED_FLOWS: 'yesno', PEP: 'yesno', ADVERSE_NEWS: 'yesno', CASH_USE: 'yesno',
  PAYMENT_MODE: 'select', CURRENCY: 'currency', ORIGIN_BANK: 'text', ORIGIN_COUNTRY: 'country', SANCTIONED_REGION: 'yesno',
  PARTY_NATIONALITY: 'country', PARTY_RESIDENCE: 'country', PARTY_PERCENT: 'number', HOLDER_NATIONALITY: 'country',
};

/**
 * What a field holds, for the parts of the system that read CDD data by meaning rather than by field id: auto-fill from
 * uploaded documents (document reader) and the 360 Database search. A role can be used once per form.
 */
export const DATA_ROLES = ['FULL_NAME', 'DATE_OF_BIRTH', 'PLACE_OF_BIRTH', 'PASSPORT_NUMBER', 'PASSPORT_ISSUE_DATE', 'PASSPORT_EXPIRY_DATE',
  'NATIONAL_ID_NUMBER', 'NATIONAL_ID_ISSUE_DATE', 'NATIONAL_ID_EXPIRY_DATE', 'COMPANY_NAME', 'LICENCE_NUMBER', 'INCORPORATION_DATE', 'BUSINESS_ACTIVITY', 'ADDRESS', 'OCCUPATION', 'PHONE', 'EMAIL', 'OWNERSHIP_STRUCTURE', 'PARTY_NAME', 'PHONE_CODE', 'PHONE_NUMBER', 'RESIDENT_ID_NUMBER'] as const;
/** Data roles that only belong in a repeatable list, and those that may be used in either kind of section. */
const REPEATABLE_ONLY_ROLES: readonly string[] = ['PARTY_NAME', 'PHONE_CODE', 'PHONE_NUMBER'];
export type DataRole = (typeof DATA_ROLES)[number];
const DATA_ROLE_TYPES: Record<DataRole, FieldType[]> = {
  FULL_NAME: ['text'], DATE_OF_BIRTH: ['date'], PLACE_OF_BIRTH: ['text'], PASSPORT_NUMBER: ['text'], PASSPORT_ISSUE_DATE: ['date'], PASSPORT_EXPIRY_DATE: ['date'],
  NATIONAL_ID_NUMBER: ['text'], NATIONAL_ID_ISSUE_DATE: ['date'], NATIONAL_ID_EXPIRY_DATE: ['date'], COMPANY_NAME: ['text'], LICENCE_NUMBER: ['text'], INCORPORATION_DATE: ['date'],
  BUSINESS_ACTIVITY: ['longtext', 'text'], ADDRESS: ['longtext', 'text'], OCCUPATION: ['text'], PHONE: ['text'], EMAIL: ['email'],
  OWNERSHIP_STRUCTURE: ['longtext'], PARTY_NAME: ['text'], PHONE_CODE: ['select'], PHONE_NUMBER: ['text'], RESIDENT_ID_NUMBER: ['text'],
};
/** Business sectors a firm can be in. The form shows the questions of the chosen sector only. */
export const SECTORS = [
  { value: 'real_estate', label: 'Real estate' }, { value: 'dpms', label: 'Dealers in precious metals and stones (DPMS)' },
  { value: 'lawyer', label: 'Lawyers and legal professionals' }, { value: 'accountant', label: 'Accountants and auditors' },
];

/** ISO 4217 codes offered for the currency of a dealing. */
export const CURRENCY_CODES = ('AED USD EUR GBP SAR QAR KWD BHD OMR INR PKR EGP JOD LBP TRY CHF JPY CNY HKD SGD AUD CAD NZD ZAR RUB BYN IRR SYP KPW CUP SDG ' +
  'AFN ALL AMD AOA ARS AZN BDT BGN BRL BWP CZK DKK ETB GEL GHS HUF IDR ILS IQD KES KGS KRW KZT LKR MAD MXN MYR NGN NOK NPR PEN PHP PLN RON RSD SEK THB TND TWD TZS UAH UGX UZS VND XAF XOF YER ZMW').split(' ');
const CURRENCIES = new Set(CURRENCY_CODES);
export const INCOME_TYPE_VALUES = ['salaried', 'self_employed'];

export interface FieldDef {
  id: string;
  label: string;
  type: FieldType;
  required: boolean;
  help?: string;
  options?: { value: string; label: string }[];
  min?: number;
  max?: number;
  maxLength?: number;
  showInList?: boolean;
  deprecated?: boolean;
  /** date fields: today or earlier only (e.g. date of birth, date of incorporation). */
  noFuture?: boolean;
  /** number fields: a money amount, shown with thousands separators and two decimals. */
  format?: 'amount';
  /** Marks the field as an input to the risk assessment (M03). At most one field per role per template. */
  riskRole?: RiskRole;
  /** What the field holds (see DATA_ROLES). */
  dataRole?: DataRole;
  /** number amount fields: id of a currency field of the same section, shown as a drop-down beside the amount. */
  currencyFieldId?: string;
  /** Show (and require) this field only when another field of the same section has this value. For a yes/no field use "true" or "false". */
  showIf?: { fieldId: string; equals: string };
  /** An amount field that is calculated, never typed: the total of one amount field over all entries of a repeatable section. The server recomputes it on every save. */
  sumOf?: { sectionId: string; fieldId: string; plus?: { sectionId: string; fieldId: string; times: number } };
  /** amount fields: shows the amount in US dollars under it (for the currencies with a fixed rate to the dollar). Display only. */
  usdEquivalent?: boolean;
  /** currency fields: starts as the currency of the country the firm is in. */
  currencyDefault?: 'FIRM';
  /** repeatable-section amount fields: shows the currency chosen in a currency field of another section, beside the label. Display only. */
  currencyFrom?: { sectionId: string; fieldId: string };
  /** yes/no fields: shown as a tick box. */
  checkbox?: boolean;
  /** A tick box that must be ticked before the case can be submitted (for example "FATCA form obtained"). */
  mustTick?: boolean;
  /** The field is required unless the tick box with this id (same section) is ticked (for example a tax number that "does not apply"). */
  requiredUnless?: string;
  /** Display only: the sub-heading the field sits under inside its section (for example "Residential address"). Fields with the same text in a row share one sub-heading. */
  subsection?: string;
  /** Display only, for a tick box: the id of a field (shown in small text beside that field's label) or the text of a sub-heading (shown beside it). */
  beside?: string;
  /** Tick box in a repeatable section: at most one entry can be ticked (for example the primary phone number). */
  onlyOne?: boolean;
}
export interface SectionDef {
  id: string;
  title: string;
  repeatable: boolean;
  minItems?: number;
  maxItems?: number;
  /** repeatable sections: text of the button that adds an entry (for example "Add nationality"). */
  addLabel?: string;
  /** Display only: the numbered heading the section sits under. Sections that follow each other with the same text share one numbered heading and appear as its sub-sections. */
  group?: string;
  fields: FieldDef[];
}
export interface DocCategoryDef {
  id: string;
  label: string;
  required: boolean;
  deprecated?: boolean;
}
export interface TemplateDefinition {
  sections: SectionDef[];
  documentCategories: DocCategoryDef[];
}

export const COUNTRY_CODES = (
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ ' +
  'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR ' +
  'GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP ' +
  'KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT ' +
  'MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW ' +
  'SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ ' +
  'UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'
).split(' ');
const COUNTRIES = new Set(COUNTRY_CODES);

const ID_RE = /^[a-z][a-z0-9_]{0,49}$/;
const OPTION_RE = /^[A-Za-z0-9_-]{1,60}$/;
const ITEM_ID_RE = /^[A-Za-z0-9-]{1,40}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim().length >= 1 && v.trim().length <= max ? v.trim() : null);
const optInt = (v: unknown, min: number, max: number) => (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : null);

/** Returns a cleaned copy containing only known properties, plus a list of human-readable errors. */
export function normalizeDefinition(input: unknown): { definition: TemplateDefinition; errors: string[] } {
  const errors: string[] = [];
  const definition: TemplateDefinition = { sections: [], documentCategories: [] };
  if (!isObj(input) || !Array.isArray(input.sections)) return { definition, errors: ['Definition must contain a sections list'] };
  if (input.sections.length > 50) errors.push('At most 50 sections');

  const sectionIds = new Set<string>();
  const rolesSeen = new Set<string>();
  const dataRolesSeen = new Set<string>();
  for (const s of input.sections.slice(0, 50)) {
    if (!isObj(s)) { errors.push('Invalid section'); continue; }
    const where = `Section "${String(s.title ?? s.id ?? '?').slice(0, 60)}"`;
    const id = typeof s.id === 'string' && ID_RE.test(s.id) ? s.id : null;
    const title = text(s.title, 120);
    if (!id) errors.push(`${where}: id must be lowercase letters, digits or underscores`);
    else if (sectionIds.has(id)) errors.push(`${where}: duplicate section id "${id}"`);
    if (!title) errors.push(`${where}: title is required (max 120 characters)`);
    if (id) sectionIds.add(id);
    const section: SectionDef = { id: id ?? '', title: title ?? '', repeatable: s.repeatable === true, fields: [] };
    { const g = text(s.group, 120); if (g) section.group = g; }
    if (section.repeatable) {
      const al = text(s.addLabel, 60); if (al) section.addLabel = al;
      if (s.minItems !== undefined && s.minItems !== null) {
        const n = optInt(s.minItems, 0, 50);
        if (n === null) errors.push(`${where}: minimum entries must be 0-50`); else section.minItems = n;
      }
      if (s.maxItems !== undefined && s.maxItems !== null) {
        const n = optInt(s.maxItems, 1, 50);
        if (n === null) errors.push(`${where}: maximum entries must be 1-50`); else section.maxItems = n;
      }
      if ((section.minItems ?? 0) > (section.maxItems ?? 50)) errors.push(`${where}: minimum entries exceeds maximum`);
    }
    const fields = Array.isArray(s.fields) ? s.fields : [];
    if (fields.length === 0) errors.push(`${where}: add at least one field`);
    if (fields.length > 100) errors.push(`${where}: at most 100 fields`);
    const fieldIds = new Set<string>();
    const isListOfHolders = section.repeatable && (fields as any[]).some((x) => isObj(x) && x.riskRole === 'HOLDER_NATIONALITY');
    for (const f of fields.slice(0, 100)) {
      if (!isObj(f)) { errors.push(`${where}: invalid field`); continue; }
      const fw = `${where}, field "${String(f.label ?? f.id ?? '?').slice(0, 60)}"`;
      const fid = typeof f.id === 'string' && ID_RE.test(f.id) ? f.id : null;
      const label = text(f.label, 200);
      const type = FIELD_TYPES.includes(f.type as FieldType) ? (f.type as FieldType) : null;
      if (!fid) errors.push(`${fw}: id must be lowercase letters, digits or underscores`);
      else if (fieldIds.has(fid)) errors.push(`${fw}: duplicate field id "${fid}"`);
      if (!label) errors.push(`${fw}: label is required (max 200 characters)`);
      if (!type) errors.push(`${fw}: unknown field type`);
      if (fid) fieldIds.add(fid);
      if (!type) continue;
      const field: FieldDef = { id: fid ?? '', label: label ?? '', type, required: f.required === true };
      if (f.help !== undefined && f.help !== null && f.help !== '') {
        const help = text(f.help, 500);
        if (!help) errors.push(`${fw}: help text max 500 characters`); else field.help = help;
      }
      if (f.deprecated === true) field.deprecated = true;
      if (f.showInList === true) {
        if (type !== 'text' || section.repeatable) errors.push(`${fw}: only text fields in non-repeatable sections can be shown in the list`);
        else field.showInList = true;
      }
      if (type === 'select' || type === 'multiselect') {
        const opts = Array.isArray(f.options) ? f.options : [];
        if (opts.length < 1 || opts.length > 200) errors.push(`${fw}: needs 1-200 options`);
        const seen = new Set<string>();
        field.options = [];
        for (const o of opts.slice(0, 200)) {
          const value = isObj(o) && typeof o.value === 'string' && OPTION_RE.test(o.value) ? o.value : null;
          const olabel = isObj(o) ? text(o.label, 120) : null;
          if (!value || !olabel) { errors.push(`${fw}: each option needs a value (letters, digits, _ or -) and a label`); continue; }
          if (seen.has(value)) { errors.push(`${fw}: duplicate option "${value}"`); continue; }
          seen.add(value);
          field.options.push({ value, label: olabel });
        }
      }
      if (type === 'number') {
        for (const k of ['min', 'max'] as const) {
          if (f[k] === undefined || f[k] === null) continue;
          if (typeof f[k] !== 'number' || !Number.isFinite(f[k])) errors.push(`${fw}: ${k} must be a number`);
          else field[k] = f[k] as number;
        }
        if (field.min !== undefined && field.max !== undefined && field.min > field.max) errors.push(`${fw}: min exceeds max`);
        if (f.format !== undefined && f.format !== null) {
          if (f.format !== 'amount') errors.push(`${fw}: unknown number format`); else field.format = 'amount';
        }
      }
      if (type === 'date' && f.noFuture === true) field.noFuture = true;
      if (f.currencyFieldId !== undefined && f.currencyFieldId !== null && f.currencyFieldId !== '') {
        const cf = (fields as any[]).find((x) => isObj(x) && x.id === f.currencyFieldId);
        if (type !== 'number' || field.format !== 'amount') errors.push(`${fw}: only an amount field can have a currency beside it`);
        else if (!cf || cf.type !== 'currency') errors.push(`${fw}: the currency field must be a currency field of this section`);
        else field.currencyFieldId = String(f.currencyFieldId);
      }
      if (f.riskRole !== undefined && f.riskRole !== null && f.riskRole !== '') {
        const role = f.riskRole as RiskRole;
        if (!RISK_ROLES.includes(role)) errors.push(`${fw}: unknown risk role`);
        else if (section.repeatable !== (PARTY_ROLES.includes(role) || HOLDER_ROLES.includes(role))) errors.push(`${fw}: ${section.repeatable ? 'only owner or nationality-list roles can be set on a repeatable section' : 'an owner or nationality-list role can only be set on a repeatable section'}`);
        else if (RISK_ROLE_TYPE[role] !== type) errors.push(`${fw}: risk role ${role} needs a field of type ${RISK_ROLE_TYPE[role]}`);
        else if (role === 'INCOME_TYPE' && !(field.options ?? []).every((o) => INCOME_TYPE_VALUES.includes(o.value))) errors.push(`${fw}: the options of an income-type field must have the values salaried and/or self_employed`);
        else if (role === 'PAYMENT_MODE' && !(field.options ?? []).every((o) => PAYMENT_MODE_VALUES.includes(o.value))) errors.push(`${fw}: the options of a payment-mode field must be from: ${PAYMENT_MODE_VALUES.join(', ')}`);
        else if (rolesSeen.has(section.repeatable ? `${section.id}:${role}` : role)) errors.push(`${fw}: another field already has the risk role ${role}`);
        else { field.riskRole = role; rolesSeen.add(section.repeatable ? `${section.id}:${role}` : role); }
      }
      if (f.dataRole !== undefined && f.dataRole !== null && f.dataRole !== '') {
        const dr = f.dataRole as DataRole;
        if (!DATA_ROLES.includes(dr)) errors.push(`${fw}: unknown data role`);
        else if (!DATA_ROLE_TYPES[dr].includes(type)) errors.push(`${fw}: data role ${dr} needs a field of type ${DATA_ROLE_TYPES[dr].join(' or ')}`);
        else if (REPEATABLE_ONLY_ROLES.includes(dr) && !section.repeatable) errors.push(`${fw}: this data role belongs on a repeatable section`);
        else if (section.repeatable && !REPEATABLE_ONLY_ROLES.includes(dr) && !isListOfHolders) errors.push(`${fw}: this data role belongs on an ordinary section`);
        else if (dataRolesSeen.has((section.repeatable ? `${section.id}:` : '') + dr)) errors.push(`${fw}: another field already has the data role ${dr}`);
        else { field.dataRole = dr; dataRolesSeen.add((section.repeatable ? `${section.id}:` : '') + dr); }
      }
      for (const key of ['sumOf', 'currencyFrom'] as const) {
        const ref = (f as any)[key];
        if (ref === undefined || ref === null) continue;
        if (!isObj(ref) || typeof ref.sectionId !== 'string' || !ID_RE.test(ref.sectionId) || typeof ref.fieldId !== 'string' || !ID_RE.test(ref.fieldId)) errors.push(`${fw}: ${key} is not valid`);
        else if (type !== 'number' || field.format !== 'amount') errors.push(`${fw}: ${key} needs an amount field`);
        else {
          field[key] = { sectionId: ref.sectionId, fieldId: ref.fieldId };
          const pl = key === 'sumOf' ? ref.plus : undefined;
          if (pl !== undefined && pl !== null) {
            if (!isObj(pl) || typeof pl.sectionId !== 'string' || !ID_RE.test(pl.sectionId) || typeof pl.fieldId !== 'string' || !ID_RE.test(pl.fieldId) || typeof pl.times !== 'number' || !(pl.times > 0 && pl.times <= 1000)) errors.push(`${fw}: the amount added to the total is not valid`);
            else field.sumOf!.plus = { sectionId: pl.sectionId, fieldId: pl.fieldId, times: pl.times };
          }
        }
      }
      if (f.usdEquivalent === true) { if (type === 'number' && field.format === 'amount') field.usdEquivalent = true; else errors.push(`${fw}: only an amount field can show a US dollar equivalent`); }
      if (f.checkbox === true) { if (type === 'yesno') field.checkbox = true; else errors.push(`${fw}: only a yes/no field can be a tick box`); }
      { const sub = text(f.subsection, 60); if (sub) field.subsection = sub; }
      if (typeof f.beside === 'string' && f.beside.trim()) { if (f.checkbox === true) field.beside = f.beside.trim().slice(0, 60); else errors.push(`${fw}: only a tick box can sit beside a label`); }
      if (f.onlyOne === true) { if (f.checkbox === true) field.onlyOne = true; else errors.push(`${fw}: only a tick box can be limited to one entry`); }
      if (f.mustTick === true) { if (type === 'yesno') field.mustTick = true; else errors.push(`${fw}: only a yes/no field can be a must-tick box`); }
      if (typeof f.requiredUnless === 'string' && f.requiredUnless) {
        if (!ID_RE.test(f.requiredUnless) || !fields.some((x: any) => isObj(x) && x.id === f.requiredUnless && x.type === 'yesno')) errors.push(`${fw}: "required unless" must name a yes/no field of this section`);
        else field.requiredUnless = f.requiredUnless;
      }
      if (f.currencyDefault === 'FIRM') { if (type === 'currency') field.currencyDefault = 'FIRM'; else errors.push(`${fw}: only a currency field can start as the firm's currency`); }
      if (f.showIf !== undefined && f.showIf !== null) {
        const si = f.showIf as any;
        if (!isObj(si) || typeof si.fieldId !== 'string' || !ID_RE.test(si.fieldId) || typeof si.equals !== 'string' || si.equals.length > 60 || si.fieldId === fid) errors.push(`${fw}: the "show only when" condition is not valid`);
        else if (!fields.some((x: any) => isObj(x) && x.id === si.fieldId)) errors.push(`${fw}: the "show only when" condition refers to a field that is not in this section`);
        else field.showIf = { fieldId: si.fieldId, equals: si.equals };
      }
      if ((type === 'text' || type === 'longtext') && f.maxLength !== undefined && f.maxLength !== null) {
        const n = optInt(f.maxLength, 1, 5000);
        if (n === null) errors.push(`${fw}: max length must be 1-5000`); else field.maxLength = n;
      }
      section.fields.push(field);
    }
    definition.sections.push(section);
  }

  // Cross-section references (calculated totals, currency shown from another section) can only be checked once every section is known.
  for (const sec of definition.sections) {
    for (const f of sec.fields) {
      if (f.sumOf) {
        const t = definition.sections.find((x) => x.id === f.sumOf!.sectionId);
        const tf = t?.fields.find((x) => x.id === f.sumOf!.fieldId);
        if (!t || !t.repeatable || !tf || tf.type !== 'number' || tf.format !== 'amount' || sec.repeatable) errors.push(`Section "${sec.title}", field "${f.label}": a calculated total must add up an amount field of a repeatable section`);
        const pl = f.sumOf.plus;
        if (pl) {
          const pt = definition.sections.find((x) => x.id === pl.sectionId);
          const pf = pt?.fields.find((x) => x.id === pl.fieldId);
          if (!pt || pt.repeatable || !pf || pf.type !== 'number' || pf.format !== 'amount') errors.push(`Section "${sec.title}", field "${f.label}": the amount added to the total must be an amount field of an ordinary section`);
        }
      }
      if (f.currencyFrom) {
        const t = definition.sections.find((x) => x.id === f.currencyFrom!.sectionId);
        const tf = t?.fields.find((x) => x.id === f.currencyFrom!.fieldId);
        if (!t || t.repeatable || !tf || tf.type !== 'currency') errors.push(`Section "${sec.title}", field "${f.label}": the currency must come from a currency field of an ordinary section`);
      }
    }
  }

  const cats = Array.isArray(input.documentCategories) ? input.documentCategories : [];
  if (cats.length > 50) errors.push('At most 50 document categories');
  const catIds = new Set<string>();
  for (const c of cats.slice(0, 50)) {
    const id = isObj(c) && typeof c.id === 'string' && ID_RE.test(c.id) ? c.id : null;
    const label = isObj(c) ? text(c.label, 120) : null;
    if (!id || !label) { errors.push('Each document category needs a valid id and a label'); continue; }
    if (catIds.has(id)) { errors.push(`Duplicate document category "${id}"`); continue; }
    catIds.add(id);
    const cat: DocCategoryDef = { id, label, required: (c as any).required === true };
    if ((c as any).deprecated === true) cat.deprecated = true;
    definition.documentCategories.push(cat);
  }
  return { definition, errors };
}

/** A stable field id must keep its data type for ever, so historical answers stay interpretable. */
export function compatibilityErrors(prev: TemplateDefinition, next: TemplateDefinition): string[] {
  const errors: string[] = [];
  for (const ps of prev.sections) {
    const ns = next.sections.find((s) => s.id === ps.id);
    if (!ns) continue;
    if (ns.repeatable !== ps.repeatable) errors.push(`Section "${ps.id}": the repeatable setting cannot change once published; create a new section`);
    for (const pf of ps.fields) {
      const nf = ns.fields.find((f) => f.id === pf.id);
      if (nf && nf.type !== pf.type) errors.push(`Field "${ps.id}.${pf.id}": the type cannot change once published; create a new field`);
    }
  }
  return errors;
}

/** Compact structural diff for the configuration audit trail (definitions hold no personal data). */
export function diffDefinitions(prev: TemplateDefinition | null, next: TemplateDefinition) {
  const flat = (d: TemplateDefinition | null) => {
    const m = new Map<string, string>();
    for (const s of d?.sections ?? []) {
      const { fields, ...meta } = s;
      m.set(`section:${s.id}`, JSON.stringify(meta));
      fields.forEach((f, i) => m.set(`field:${s.id}.${f.id}`, JSON.stringify({ ...f, order: i })));
    }
    for (const c of d?.documentCategories ?? []) m.set(`documentCategory:${c.id}`, JSON.stringify(c));
    return m;
  };
  const a = flat(prev);
  const b = flat(next);
  const added = [...b.keys()].filter((k) => !a.has(k));
  const removed = [...a.keys()].filter((k) => !b.has(k));
  const changed = [...b.keys()].filter((k) => a.has(k) && a.get(k) !== b.get(k))
    .map((k) => ({ item: k, previous: JSON.parse(a.get(k)!), next: JSON.parse(b.get(k)!) }));
  return { added, removed, changed };
}

export interface AnswerError { path: string; message: string }
export type Answers = Record<string, unknown>;

/** Is a conditional field visible for this entry? A yes/no condition is written "true" or "false". */
export const shown = (f: FieldDef, item: Record<string, unknown> | undefined): boolean =>
  !f.showIf || String(item?.[f.showIf.fieldId] ?? (f.showIf.equals === 'false' ? 'false' : '')) === f.showIf.equals;

const isEmpty = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

function checkField(f: FieldDef, v: unknown, submit: boolean, docIds: Set<string>, required = f.required): { value?: unknown; error?: string } {
  if (isEmpty(v)) return submit && required && !f.deprecated ? { error: f.mustTick ? 'This box must be ticked' : 'This field is required' } : {};
  switch (f.type) {
    case 'text':
    case 'longtext': {
      if (typeof v !== 'string') return { error: 'Must be text' };
      const max = f.maxLength ?? (f.type === 'text' ? 500 : 5000);
      // National ID numbers are stored without dashes or spaces, so they can be searched and compared exactly.
      let stored = f.dataRole === 'NATIONAL_ID_NUMBER' || f.dataRole === 'RESIDENT_ID_NUMBER' ? v.replace(/[\s-]/g, '') : v;
      if (f.dataRole === 'PHONE_NUMBER') {
        stored = v.replace(/[\s\-.()]/g, '');
        if (!/^\d{4,14}$/.test(stored)) return { error: 'Enter the number without the country code, digits only' };
      }
      if (f.dataRole === 'PHONE') {
        const ph = normalizePhone(v);
        if (!ph.ok) return { error: `Not a valid phone number. ${PHONE_HELP}` };
        stored = ph.value;
      }
      return stored.length > max ? { error: `Maximum ${max} characters` } : { value: stored };
    }
    case 'email':
      if (typeof v !== 'string' || v.length > 254) return { error: 'Must be an e-mail address' };
      return submit && !EMAIL_RE.test(v) ? { error: 'Not a valid e-mail address' } : { value: v };
    case 'date':
      if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) return { error: 'Must be a date (YYYY-MM-DD)' };
      if (new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) !== v) return { error: 'Not a real calendar date' };
      // One day of tolerance: "today" for a user ahead of the server's UTC clock is still accepted.
      if (f.noFuture && v > new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)) return { error: 'This date cannot be in the future' };
      return { value: v };
    case 'number':
      if (typeof v !== 'number' || !Number.isFinite(v)) return { error: 'Must be a number' };
      if (f.format === 'amount' && Math.abs(v * 100 - Math.round(v * 100)) > 1e-6) return { error: 'An amount can have at most two decimal places' };
      if (submit && f.min !== undefined && v < f.min) return { error: `Minimum is ${f.min}` };
      if (submit && f.max !== undefined && v > f.max) return { error: `Maximum is ${f.max}` };
      return { value: v };
    case 'yesno':
      if (typeof v !== 'boolean') return { error: 'Must be yes or no' };
      return submit && f.mustTick && v !== true ? { error: 'This box must be ticked' } : { value: v };
    case 'select':
      return typeof v === 'string' && f.options!.some((o) => o.value === v) ? { value: v } : { error: 'Not an allowed option' };
    case 'multiselect':
      if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !f.options!.some((o) => o.value === x))) return { error: 'Contains an option that is not allowed' };
      return { value: [...new Set(v as string[])] };
    case 'country':
      return typeof v === 'string' && COUNTRIES.has(v) ? { value: v } : { error: 'Not a recognised country' };
    case 'currency':
      return typeof v === 'string' && CURRENCIES.has(v) ? { value: v } : { error: 'Not a recognised currency' };
    case 'document':
      return typeof v === 'string' && docIds.has(v) ? { value: v } : { error: 'Must reference a document attached to this record' };
  }
}

/**
 * mode 'draft': structure and data types only, so partial work can be saved.
 * mode 'submit': additionally enforces required fields, ranges, formats, repeat counts and required documents.
 */
export function validateAnswers(
  def: TemplateDefinition,
  input: unknown,
  mode: 'draft' | 'submit',
  docs: { id: string; categoryId: string }[] = [],
): { clean: Answers; errors: AnswerError[] } {
  const errors: AnswerError[] = [];
  const clean: Answers = {};
  const submit = mode === 'submit';
  const docIds = new Set(docs.map((d) => d.id));
  if (!isObj(input)) return { clean, errors: [{ path: '', message: 'Answers must be an object' }] };
  for (const key of Object.keys(input)) {
    if (!def.sections.some((s) => s.id === key)) errors.push({ path: key, message: 'Unknown section' });
  }

  const checkItem = (s: SectionDef, raw: unknown, path: string): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    const obj = isObj(raw) ? raw : {};
    if (raw !== undefined && !isObj(raw)) errors.push({ path, message: 'Invalid section data' });
    for (const key of Object.keys(obj)) {
      if (key !== '_id' && !s.fields.some((f) => f.id === key)) errors.push({ path: `${path}.${key}`, message: 'Unknown field' });
    }
    for (const f of s.fields) {
      if (f.showIf && !shown(f, obj)) continue; // a question of another sector or case is neither required nor kept
      const required = f.required && !(f.requiredUnless && obj[f.requiredUnless] === true);
      const r = checkField(f, obj[f.id], submit, docIds, required);
      if (r.error) errors.push({ path: `${path}.${f.id}`, message: r.error });
      else if (r.value !== undefined) out[f.id] = r.value;
    }
    return out;
  };

  for (const s of def.sections) {
    const raw = input[s.id];
    if (!s.repeatable) {
      clean[s.id] = checkItem(s, raw, s.id);
      continue;
    }
    const items = raw === undefined ? [] : raw;
    if (!Array.isArray(items)) { errors.push({ path: s.id, message: 'Must be a list' }); continue; }
    const max = s.maxItems ?? 50;
    if (items.length > max) errors.push({ path: s.id, message: `At most ${max} entries` });
    if (submit && items.length < (s.minItems ?? 0)) errors.push({ path: s.id, message: `At least ${s.minItems} ${s.minItems === 1 ? 'entry is' : 'entries are'} required` });
    for (const f of s.fields) if (f.onlyOne && items.filter((it: any) => isObj(it) && it[f.id] === true).length > 1) errors.push({ path: s.id, message: `Only one entry can be ticked as "${f.label}"` });
    const seen = new Set<string>();
    clean[s.id] = items.slice(0, max).map((item, i) => {
      const out = checkItem(s, item, `${s.id}[${i}]`);
      const itemId = isObj(item) && typeof item._id === 'string' && ITEM_ID_RE.test(item._id) && !seen.has(item._id) ? item._id : null;
      if (!itemId) errors.push({ path: `${s.id}[${i}]`, message: 'Entry is missing a unique id' });
      else seen.add(itemId);
      return { _id: itemId, ...out };
    });
  }

  // Calculated totals: whatever was sent is ignored and the total is worked out here from the entries.
  for (const s of def.sections) {
    for (const f of s.fields) {
      if (!f.sumOf || s.repeatable) continue;
      const rows = Array.isArray(clean[f.sumOf.sectionId]) ? (clean[f.sumOf.sectionId] as Record<string, unknown>[]) : [];
      const nums = rows.map((r) => r[f.sumOf!.fieldId]).filter((v): v is number => typeof v === 'number');
      const pl = f.sumOf.plus;
      const plusRaw = pl ? (clean[pl.sectionId] as Record<string, unknown> | undefined)?.[pl.fieldId] : undefined;
      if (pl && typeof plusRaw === 'number') nums.push(Math.round(plusRaw * pl.times * 100) / 100);
      const sec = clean[s.id] as Record<string, unknown>;
      if (nums.length) sec[f.id] = Math.round(nums.reduce((a, b) => a + b * 100, 0)) / 100; else delete sec[f.id];
    }
  }

  if (submit) {
    for (const c of def.documentCategories) {
      if (c.required && !c.deprecated && !docs.some((d) => d.categoryId === c.id)) {
        errors.push({ path: `documents.${c.id}`, message: `At least one "${c.label}" document is required` });
      }
    }
  }
  return { clean, errors };
}

/** Keeps only answers that still exist in the given definition (used when a revision moves to a newer template version). */
export function pruneAnswers(def: TemplateDefinition, answers: Answers): Answers {
  const out: Answers = {};
  for (const s of def.sections) {
    const keep = (item: any) => {
      const o: Record<string, unknown> = {};
      if (item?._id) o._id = item._id;
      for (const f of s.fields) if (item?.[f.id] !== undefined) o[f.id] = item[f.id];
      return o;
    };
    const v = answers[s.id];
    if (s.repeatable) out[s.id] = Array.isArray(v) ? v.map(keep) : [];
    else out[s.id] = keep(isObj(v) ? v : {});
  }
  return out;
}

export function displayLabel(def: TemplateDefinition, answers: Answers): string {
  const parts: string[] = [];
  for (const s of def.sections) {
    if (s.repeatable) continue;
    for (const f of s.fields) {
      const v = (answers[s.id] as any)?.[f.id];
      if (f.showInList && typeof v === 'string' && v.trim()) parts.push(v.trim());
    }
  }
  return parts.join(' ').slice(0, 200);
}

/** Field keys (never values) whose answers differ, for the audit trail. */
export function changedFieldKeys(def: TemplateDefinition, before: Answers, after: Answers): string[] {
  const keys: string[] = [];
  for (const s of def.sections) {
    if (s.repeatable) {
      if (JSON.stringify(before[s.id] ?? []) !== JSON.stringify(after[s.id] ?? [])) keys.push(`${s.id}[]`);
      continue;
    }
    for (const f of s.fields) {
      const a = (before[s.id] as any)?.[f.id];
      const b = (after[s.id] as any)?.[f.id];
      if (JSON.stringify(a ?? null) !== JSON.stringify(b ?? null)) keys.push(`${s.id}.${f.id}`);
    }
  }
  return keys;
}
