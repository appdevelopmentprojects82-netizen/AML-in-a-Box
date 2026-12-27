import type { TemplateDefinition } from './template.ts';
import { toCountryCode } from '../m16-docreader/extract.ts';
import { IDENTITY_DOC_TYPES } from '../m16-docreader/extract.ts';
import type { ExtractedDocument, ExtractedField, ExtractedOfficer, ExtractedOwner, OwnershipLink } from '../m16-docreader/extract.ts';

/**
 * Turns what the document reader found into suggestions for the fields of one CDD form, matching by what each field holds
 * (its data role or risk role), never by field id. A suggestion carries its confidence and warnings; the browser fills only
 * empty fields and leaves everything amendable.
 */
export interface Suggestion { sectionId: string; fieldId: string; label: string; value: string | number; confidence: number; warnings: string[]; verifiedByMrz: boolean; source: string }
/** A related party the documents name: an owner, an officer, or the holder of an identity document. `role` is left null when the documents do not say, so the maker chooses. */
export interface PartySuggestion { name: string; role: 'ubo' | 'shareholder' | 'director' | 'signatory' | null; percent: number | null; nationality: string | null; dateOfBirth: string | null; idNumber: string | null; source: string; warnings: string[] }
/** Names the documents give that the form has no role for (a company secretary, a registered agent): shown to the maker rather than dropped. */
export interface OtherName { name: string; role: string }

const BY_DATA_ROLE: Record<string, (typeof import('../m16-docreader/extract.ts').FIELD_KEYS)[number]> = {
  FULL_NAME: 'fullName', DATE_OF_BIRTH: 'dateOfBirth', PLACE_OF_BIRTH: 'placeOfBirth', PASSPORT_NUMBER: 'passportNumber', PASSPORT_ISSUE_DATE: 'passportIssueDate',
  PASSPORT_EXPIRY_DATE: 'passportExpiryDate', NATIONAL_ID_NUMBER: 'nationalIdNumber', NATIONAL_ID_ISSUE_DATE: 'nationalIdIssueDate', NATIONAL_ID_EXPIRY_DATE: 'nationalIdExpiryDate',
  COMPANY_NAME: 'companyName', LICENCE_NUMBER: 'licenceNumber', INCORPORATION_DATE: 'incorporationDate', BUSINESS_ACTIVITY: 'businessActivity', ADDRESS: 'address',
};

export function describeStructure(links: OwnershipLink[]): string {
  return links.map((l) => `${l.owner} owns ${l.percent === null ? 'a stake in' : `${l.percent}% of`} ${l.owned}.`).join(' ');
}

const nameKey = (n: string) => n.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean).sort().join(' ');
const OFFICER_TO_ROLE: Record<string, PartySuggestion['role']> = { Director: 'director', Manager: 'signatory', 'Authorised signatory': 'signatory', Partner: 'signatory' };

/** Every person or company the documents name for a company case, once each, with whatever the documents say about them. */
export function collectParties(docs: ExtractedDocument[], owners: ExtractedOwner[], officers: ExtractedOfficer[]): { parties: PartySuggestion[]; otherNames: OtherName[] } {
  const parties = new Map<string, PartySuggestion>();
  const otherNames: OtherName[] = [];
  const add = (p: PartySuggestion) => {
    const k = nameKey(p.name); if (!k) return;
    const cur = parties.get(k);
    if (!cur) { parties.set(k, p); return; }
    // The same name from another document adds what is missing and never overwrites what is already there.
    cur.role ??= p.role; cur.percent ??= p.percent; cur.nationality ??= p.nationality; cur.dateOfBirth ??= p.dateOfBirth; cur.idNumber ??= p.idNumber;
    for (const w of p.warnings) if (!cur.warnings.includes(w) && !(cur.role && w.includes('choose this person'))) cur.warnings.push(w);
  };
  for (const o of owners) {
    const person = o.kind !== 'company';
    add({ name: o.name, role: person && o.percent !== null && o.percent >= 25 ? 'ubo' : 'shareholder', percent: o.percent, nationality: o.nationality ? toCodeSafe(o.nationality) : null, dateOfBirth: null, idNumber: null, source: 'Ownership documents',
      warnings: [...o.warnings, ...(o.percent === null && o.percentText ? [`The document gives the holding as "${o.percentText}", not a percentage`] : [])] });
  }
  for (const o of officers) {
    const role = OFFICER_TO_ROLE[o.role];
    if (!role) { if (!owners.some((x) => nameKey(x.name) === nameKey(o.name))) otherNames.push({ name: o.name, role: o.role }); continue; }
    add({ name: o.name, role, percent: null, nationality: o.nationality ? toCodeSafe(o.nationality) : null, dateOfBirth: null, idNumber: null, source: 'Officers named in the documents', warnings: [] });
  }
  // A passport or national ID attached to a company case names a person (and gives their birth date and number): the maker says what role they hold.
  for (const d of docs) {
    if (!d.documentType || !IDENTITY_DOC_TYPES.has(d.documentType)) continue;
    const f = (k: string) => d.fields.find((x) => x.key === k);
    const name = f('fullName')?.value; if (!name) continue;
    const nat = f('nationality')?.value;
    add({ name, role: null, percent: null, nationality: nat ? toCodeSafe(nat) : null, dateOfBirth: f('dateOfBirth')?.value ?? null, idNumber: f('passportNumber')?.value ?? f('nationalIdNumber')?.value ?? null, source: d.fileName,
      warnings: ['Read from an identity document: choose this person\'s role'] });
  }
  return { parties: [...parties.values()], otherNames };
}

/** One entry per nationality, built from the identity documents (a passport and a national ID of the same country share one entry), plus the residency details read from a residence document. */
export interface RepeatSuggestion { sectionId: string; items: { values: Record<string, string>; confidence: number; source: string; warnings: string[] }[] }
export function holderSuggestions(def: TemplateDefinition, docs: ExtractedDocument[]): { repeats: RepeatSuggestion[]; residency: Suggestion[] } {
  const repeats: RepeatSuggestion[] = [];
  const residency: Suggestion[] = [];
  const sec = def.sections.find((x) => x.repeatable && x.fields.some((f) => f.riskRole === 'HOLDER_NATIONALITY'));
  if (!sec) return { repeats, residency };
  const idField = (role: string) => sec.fields.find((f) => f.dataRole === role || f.riskRole === role)?.id;
  const byNat = new Map<string, RepeatSuggestion['items'][number]>();
  const f = (d: ExtractedDocument, k: string) => d.fields.find((x) => x.key === k);
  const conf = (d: ExtractedDocument) => Math.min(...d.fields.filter((x) => ['passportNumber', 'nationalIdNumber', 'nationality'].includes(x.key)).map((x) => x.confidence), 1);
  for (const d of docs) {
    if (d.documentType !== 'passport' && d.documentType !== 'national_id') continue;
    const natRaw = f(d, 'nationality')?.value; const code = natRaw ? toCodeSafe(natRaw) : null;
    if (!code) continue;
    const cur = byNat.get(code) ?? { values: { [idField('HOLDER_NATIONALITY')!]: code }, confidence: 1, source: d.fileName, warnings: [] };
    const put = (role: string, key: string) => { const id = idField(role); const v = f(d, key)?.value; if (id && v && !cur.values[id]) cur.values[id] = v; };
    if (d.documentType === 'passport') { put('PASSPORT_NUMBER', 'passportNumber'); put('PASSPORT_ISSUE_DATE', 'passportIssueDate'); put('PASSPORT_EXPIRY_DATE', 'passportExpiryDate'); }
    else { put('NATIONAL_ID_NUMBER', 'nationalIdNumber'); put('NATIONAL_ID_ISSUE_DATE', 'nationalIdIssueDate'); put('NATIONAL_ID_EXPIRY_DATE', 'nationalIdExpiryDate'); }
    cur.confidence = Math.min(cur.confidence, conf(d));
    if (!cur.source.includes(d.fileName)) cur.source += `, ${d.fileName}`;
    byNat.set(code, cur);
  }
  // A date that cannot be right is flagged and its confidence is capped, as for every other suggestion.
  const today = new Date().toISOString().slice(0, 10);
  for (const item of byNat.values()) {
    for (const [issueRole, expiryRole, what] of [['PASSPORT_ISSUE_DATE', 'PASSPORT_EXPIRY_DATE', 'passport'], ['NATIONAL_ID_ISSUE_DATE', 'NATIONAL_ID_EXPIRY_DATE', 'national ID']] as const) {
      const iss = item.values[idField(issueRole) ?? ''], exp = item.values[idField(expiryRole) ?? ''];
      if (iss && exp && exp <= iss) { item.warnings.push(`The ${what} expiry date is not after the issue date. Check it.`); item.confidence = Math.min(item.confidence, 0.5); }
      else if (exp && exp < today) { item.warnings.push(`The ${what} expired on ${exp}. Check it.`); item.confidence = Math.min(item.confidence, 0.5); }
    }
  }
  if (byNat.size) repeats.push({ sectionId: sec.id, items: [...byNat.values()] });

  // Residency: an Emirates ID, residence visa or work permit means the customer lives in the UAE; a green card means the USA.
  const resDocs = docs.filter((d) => ['emirates_id', 'residence_visa', 'work_permit', 'green_card'].includes(d.documentType ?? ''));
  const rsec = def.sections.find((x) => !x.repeatable && x.fields.some((g) => g.riskRole === 'RESIDENCE_COUNTRY') && x.fields.some((g) => g.id === 'residence_type'));
  if (rsec && resDocs.length) {
    const add = (fieldId: string, label: string, value: string, d: ExtractedDocument, c = 0.8) => residency.push({ sectionId: rsec.id, fieldId, label, value, confidence: c, warnings: [], verifiedByMrz: false, source: d.fileName });
    const first = resDocs[0];
    const country = resDocs.some((d) => d.documentType === 'green_card') && !resDocs.some((d) => d.documentType !== 'green_card') ? 'US' : 'AE';
    const resCountryId = rsec.fields.find((g) => g.riskRole === 'RESIDENCE_COUNTRY')!.id;
    add(resCountryId, 'Country of residence', country, first);
    const home = [...byNat.keys()];
    add('residence_type', 'Residence type', home.length && home.every((c) => c !== country) ? 'expat' : home.includes(country) ? 'permanent_resident' : 'expat', first, 0.6);
    const eid = resDocs.find((d) => d.documentType === 'emirates_id' && f(d, 'nationalIdNumber'));
    const rid = rsec.fields.find((g) => g.dataRole === 'RESIDENT_ID_NUMBER');
    if (eid && rid) add(rid.id, rid.label, f(eid, 'nationalIdNumber')!.value, eid, f(eid, 'nationalIdNumber')!.confidence);
    const visa = resDocs.find((d) => d.documentType === 'residence_visa' || d.documentType === 'work_permit' || d.documentType === 'green_card');
    if (visa) {
      const a = f(visa, 'nationalIdIssueDate'); const b = f(visa, 'nationalIdExpiryDate');
      if (a) add('visa_issue_date', 'Visa issue date', a.value, visa, a.confidence);
      if (b) add('visa_expiry_date', 'Visa expiry date', b.value, visa, b.confidence);
    }
  }
  return { repeats, residency };
}

export function suggestFromExtraction(def: TemplateDefinition, merged: { fields: (ExtractedField & { source: string })[]; owners: ExtractedOwner[]; officers?: ExtractedOfficer[]; links: OwnershipLink[] }, docs: ExtractedDocument[] = []) {
  const suggestions: Suggestion[] = [];
  const isCompany = def.sections.some((s) => s.fields.some((f) => f.dataRole === 'COMPANY_NAME'));
  for (const s of def.sections) {
    if (s.repeatable) continue;
    for (const f of s.fields) {
      if (f.dataRole && BY_DATA_ROLE[f.dataRole]) {
        const hit = merged.fields.find((x) => x.key === BY_DATA_ROLE[f.dataRole!]);
        // A company form takes the company's own details only, so an owner's passport never fills the company's fields.
        if (hit && !(isCompany && ['fullName', 'dateOfBirth', 'placeOfBirth', 'passportNumber', 'passportIssueDate', 'passportExpiryDate'].includes(hit.key))) {
          suggestions.push({ sectionId: s.id, fieldId: f.id, label: f.label, value: hit.value, confidence: hit.confidence, warnings: hit.warnings, verifiedByMrz: hit.verifiedByMrz, source: hit.source });
        }
      } else if (f.riskRole === 'NATIONALITY' && !isCompany) {
        const hit = merged.fields.find((x) => x.key === 'nationality');
        const code = hit ? toCodeSafe(hit.value) : null;
        if (hit && code) suggestions.push({ sectionId: s.id, fieldId: f.id, label: f.label, value: code, confidence: hit.confidence, warnings: hit.warnings, verifiedByMrz: false, source: hit.source });
      } else if (f.dataRole === undefined && f.id.endsWith('ownership_structure_notes') && merged.links.length) {
        suggestions.push({ sectionId: s.id, fieldId: f.id, label: f.label, value: describeStructure(merged.links), confidence: 0.7, warnings: ['Check the structure against the documents'], verifiedByMrz: false, source: 'Ownership documents' });
      }
      if (f.dataRole === 'OWNERSHIP_STRUCTURE' && merged.links.length) {
        suggestions.push({ sectionId: s.id, fieldId: f.id, label: f.label, value: describeStructure(merged.links), confidence: 0.7, warnings: ['Check the structure against the documents'], verifiedByMrz: false, source: 'Ownership documents' });
      }
    }
  }
  const holders = isCompany ? { repeats: [] as RepeatSuggestion[], residency: [] as Suggestion[] } : holderSuggestions(def, docs);
  suggestions.push(...holders.residency);
  const { parties, otherNames } = isCompany ? collectParties(docs, merged.owners, merged.officers ?? []) : { parties: [] as PartySuggestion[], otherNames: [] as OtherName[] };
  return { suggestions, parties, otherNames, links: merged.links, repeats: holders.repeats };
}

const toCodeSafe = (v: string) => toCountryCode(v);
