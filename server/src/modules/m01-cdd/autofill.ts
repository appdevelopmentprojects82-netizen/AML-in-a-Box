import type { TemplateDefinition } from './template.ts';
import { toCountryCode } from '../m16-docreader/extract.ts';
import type { ExtractedField, ExtractedOwner, OwnershipLink } from '../m16-docreader/extract.ts';

/**
 * Turns what the document reader found into suggestions for the fields of one CDD form, matching by what each field holds
 * (its data role or risk role), never by field id. A suggestion carries its confidence and warnings; the browser fills only
 * empty fields and leaves everything amendable.
 */
export interface Suggestion { sectionId: string; fieldId: string; label: string; value: string | number; confidence: number; warnings: string[]; verifiedByMrz: boolean; source: string }
export interface PartySuggestion { name: string; percent: number | null; nationality: string | null; warnings: string[] }

const BY_DATA_ROLE: Record<string, (typeof import('../m16-docreader/extract.ts').FIELD_KEYS)[number]> = {
  FULL_NAME: 'fullName', DATE_OF_BIRTH: 'dateOfBirth', PLACE_OF_BIRTH: 'placeOfBirth', PASSPORT_NUMBER: 'passportNumber', PASSPORT_ISSUE_DATE: 'passportIssueDate',
  PASSPORT_EXPIRY_DATE: 'passportExpiryDate', NATIONAL_ID_NUMBER: 'nationalIdNumber', NATIONAL_ID_ISSUE_DATE: 'nationalIdIssueDate', NATIONAL_ID_EXPIRY_DATE: 'nationalIdExpiryDate',
  COMPANY_NAME: 'companyName', LICENCE_NUMBER: 'licenceNumber', INCORPORATION_DATE: 'incorporationDate', BUSINESS_ACTIVITY: 'businessActivity', ADDRESS: 'address',
};

export function describeStructure(links: OwnershipLink[]): string {
  return links.map((l) => `${l.owner} owns ${l.percent === null ? 'a stake in' : `${l.percent}% of`} ${l.owned}.`).join(' ');
}

export function suggestFromExtraction(def: TemplateDefinition, merged: { fields: (ExtractedField & { source: string })[]; owners: ExtractedOwner[]; links: OwnershipLink[] }) {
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
  const parties: PartySuggestion[] = isCompany ? merged.owners.map((o) => ({ name: o.name, percent: o.percent, nationality: o.nationality ? toCodeSafe(o.nationality) : null, warnings: o.warnings })) : [];
  return { suggestions, parties, links: merged.links };
}

const toCodeSafe = (v: string) => toCountryCode(v);
