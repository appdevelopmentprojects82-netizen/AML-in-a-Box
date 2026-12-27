import { COUNTRY_CODES } from '../m01-cdd/template.ts';
import { askModel, parseJsonAnswer } from '../../platform/ai.ts';
import type { AiBlock } from '../../platform/ai.ts';

/**
 * Reads identity and company documents with the AI model and returns the details as SUGGESTIONS. Every value is then
 * checked by plain code (date formats, plausibility, passport check digits) and carries a confidence and warnings.
 * Nothing is saved from here: a person reviews and may change every value before it is used.
 */
export const READABLE: Record<string, 'application/pdf' | 'image/jpeg' | 'image/png'> = { '.pdf': 'application/pdf', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png' };

export const FIELD_KEYS = ['fullName', 'dateOfBirth', 'placeOfBirth', 'nationality', 'passportNumber', 'passportIssueDate', 'passportExpiryDate',
  'nationalIdNumber', 'nationalIdIssueDate', 'nationalIdExpiryDate', 'address', 'companyName', 'licenceNumber', 'incorporationDate', 'businessActivity', 'jurisdiction'] as const;
/** Fields that belong to a company rather than to a person. */
export const COMPANY_KEYS = new Set<string>(['companyName', 'licenceNumber', 'incorporationDate', 'businessActivity', 'jurisdiction']);
/** What the reader calls each kind of document it recognises. */
export const DOC_TYPES = ['passport', 'emirates_id', 'national_id', 'residence_visa', 'work_permit', 'green_card', 'trade_license', 'certificate_of_incorporation', 'certificate_of_incumbency', 'good_standing_certificate', 'moa_aoa', 'share_certificate', 'register_of_members', 'register_of_directors', 'registry_extract', 'bank_statement', 'financial_statement', 'other'] as const;
export const IDENTITY_DOC_TYPES = new Set<string>(['passport', 'emirates_id', 'national_id', 'residence_visa', 'work_permit', 'green_card']);
export const CORPORATE_DOC_TYPES = new Set<string>(['trade_license', 'certificate_of_incorporation', 'certificate_of_incumbency', 'good_standing_certificate', 'moa_aoa', 'share_certificate', 'register_of_members', 'register_of_directors', 'registry_extract']);
export const OFFICER_ROLES = ['Director', 'Secretary', 'Manager', 'Authorised signatory', 'Partner', 'Registered agent', 'Other'] as const;
export type FieldKey = (typeof FIELD_KEYS)[number];
const DATE_KEYS = new Set<FieldKey>(['dateOfBirth', 'passportIssueDate', 'passportExpiryDate', 'nationalIdIssueDate', 'nationalIdExpiryDate', 'incorporationDate']);

export interface ExtractedField { key: FieldKey; value: string; confidence: number; evidence: string; warnings: string[]; verifiedByMrz: boolean }
export interface ExtractedOwner { name: string; percent: number | null; percentText: string; shares: number | null; nationality: string | null; kind: 'person' | 'company' | null; roles: string[]; warnings: string[] }
export interface ExtractedOfficer { name: string; role: string; kind: 'person' | 'company' | null; nationality: string | null }
export interface OwnershipLink { owner: string; owned: string; percent: number | null }
export interface ExtractedDocument {
  fileName: string; readable: boolean; documentType: string | null; fields: ExtractedField[]; owners: ExtractedOwner[]; officers: ExtractedOfficer[]; links: OwnershipLink[]; notes: string; warnings: string[];
}

const SYSTEM = `You read identity, corporate and ownership documents for a compliance team. Extract ONLY what is printed on the document.
Never guess, never infer, never fill a field from general knowledge. If a value is not clearly visible, leave it out.
First recognise WHAT the document is, even when it is a photo, a scan or a screenshot of a website. Examples:
- passport, Emirates ID, national ID, residence visa, work permit, green card (identity documents);
- trade licence (UAE or other), certificate of incorporation, certificate of incumbency (BVI, Cayman, Seychelles and similar), certificate of good standing, memorandum and articles of association (MoA / AoA), share certificate, register of members / shareholders, register of directors;
- a company-registry page or extract, such as a UK Companies House page (with "People", "Persons with significant control", "Officers"), a UAE DED / free-zone or MOEC register page, or an offshore registry page: use "registry_extract";
- bank statement, financial statement, anything else: "other".
Answer with ONE JSON object and nothing else, with these keys (omit any you cannot read):
{
 "documentType": one of ${DOC_TYPES.map((t) => `"${t}"`).join(', ')},
 "fields": { "<key>": {"value": string, "confidence": number 0-1, "evidence": string (the exact text you read, max 120 chars)} },
 "owners": [{"name": string, "kind": "person"|"company", "percent": number|null, "percentText": string, "shares": number|null, "nationality": string|null, "roles": [string]}],
 "totalShares": number|null,
 "officers": [{"name": string, "kind": "person"|"company", "role": one of ${OFFICER_ROLES.map((t) => `"${t}"`).join(', ')}, "nationality": string|null}],
 "links": [{"owner": string, "owned": string, "percent": number|null}],
 "mrz": [string, string],
 "notes": string
}
Field keys: ${FIELD_KEYS.join(', ')}.
Read only the fields that belong to the document in front of you. A passport gives fullName, dateOfBirth, placeOfBirth, nationality, passportNumber, passportIssueDate and passportExpiryDate only: NEVER fill any nationalId* field from a passport, and never use a passport number as a national ID number. An Emirates ID or national ID card gives the nationalId* fields (and name, date of birth, nationality) only: never fill passport* fields from it. A residence visa, work permit or green card gives its number in nationalIdNumber and its issue and expiry dates in nationalIdIssueDate and nationalIdExpiryDate. A trade licence or incorporation document gives the company fields only.
Dates must be YYYY-MM-DD. "nationality" is the country name in English. "nationalIdNumber" is written WITHOUT dashes or spaces.
Names must always be in English letters (A-Z): when a document prints a name in Arabic, Cyrillic, Chinese or another script, use the English / Latin spelling printed beside it on the same document (passports and Emirates IDs print both); if none is printed, transliterate it. Never return non-Latin letters in any name.
"fullName" is the person's complete name as printed. When the document prints the surname and the given names separately (a passport does), write the given names first and then the surname, for example "BILAL AHMED KHAN". Copy the spelling exactly; do not translate or shorten it. "jurisdiction" is the country or territory of incorporation. "companyName" is the legal name of the company the document is about.
"owners" lists shareholders, partners and beneficial owners ("persons with significant control") of the company the document is about. "kind" says whether each is a natural person or a company. "percent" is the percentage as printed.
When a document gives a band instead of a number (for example Companies House "75% or more", "more than 25% but not more than 50%"), put the band text in "percentText" and leave "percent" null. When a share certificate, register or MoA gives a NUMBER OF SHARES, put it in "shares" and, if the total number of issued shares is printed, in "totalShares"; do not calculate percentages yourself. "roles" may include "Shareholder", "UBO", "Director", "Secretary".
"officers" lists directors, secretaries, managers, partners and authorised signatories (and a registered agent, if stated) of the company the document is about; do not repeat a shareholder there unless the document lists them as an officer too.
"links" describes the ownership structure as who-owns-whom with percentages (an owner may be a company). "mrz" holds the two machine-readable lines of a passport exactly as printed, if present.
"confidence" is your honest certainty that you read the value correctly (below 0.8 for blurred, partial or ambiguous text).`;

// ---- checks done in plain code ---------------------------------------------------------------

const regions = new Intl.DisplayNames(['en'], { type: 'region' });
const NAME_TO_CODE = new Map<string, string>();
for (const c of COUNTRY_CODES) { try { const n = regions.of(c); if (n) NAME_TO_CODE.set(n.toLowerCase(), c); } catch { /* ignore */ } }
const NAT_ALIASES: Record<string, string> = { emirati: 'AE', emirian: 'AE', uae: 'AE', 'united arab emirates': 'AE', indian: 'IN', pakistani: 'PK', british: 'GB', 'united kingdom': 'GB', american: 'US', 'united states of america': 'US',
  russian: 'RU', 'russian federation': 'RU', iranian: 'IR', 'iran, islamic republic of': 'IR', syrian: 'SY', 'syrian arab republic': 'SY', egyptian: 'EG', saudi: 'SA', 'saudi arabian': 'SA', jordanian: 'JO', lebanese: 'LB',
  chinese: 'CN', filipino: 'PH', french: 'FR', german: 'DE', canadian: 'CA', australian: 'AU', turkish: 'TR', 'korea, republic of': 'KR', 'south korea': 'KR', 'north korea': 'KP', 'korea, democratic people\'s republic of': 'KP', belarusian: 'BY', sudanese: 'SD', cuban: 'CU' };

/** Country name or nationality word -> ISO code, or null when it is not recognised. */
export function toCountryCode(v: string): string | null {
  const t = v.trim();
  if (/^[A-Za-z]{2}$/.test(t) && COUNTRY_CODES.includes(t.toUpperCase())) return t.toUpperCase();
  const k = t.toLowerCase();
  return NAT_ALIASES[k] ?? NAME_TO_CODE.get(k) ?? null;
}

const realDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;

/** ICAO 9303 check digit (weights 7, 3, 1). */
export function mrzCheckDigit(s: string): number {
  const w = [7, 3, 1];
  let sum = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    const v = c === '<' ? 0 : c >= '0' && c <= '9' ? Number(c) : c >= 'A' && c <= 'Z' ? c.charCodeAt(0) - 55 : NaN;
    if (Number.isNaN(v)) return -1;
    sum += v * w[i % 3];
  }
  return sum % 10;
}
const yymmdd = (s: string, pivot: 'past' | 'future'): string | null => {
  if (!/^\d{6}$/.test(s)) return null;
  const yy = Number(s.slice(0, 2));
  const thisYY = new Date().getUTCFullYear() % 100;
  const century = pivot === 'past' ? (yy > thisYY ? 1900 : 2000) : (yy > thisYY + 30 ? 1900 : 2000);
  return `${century + yy}-${s.slice(2, 4)}-${s.slice(4, 6)}`;
};

/** Reads a passport's two machine-readable lines (TD3). Returns only values whose own check digits are correct. */
export function readMrz(lines: string[]): { passportNumber?: string; dateOfBirth?: string; passportExpiryDate?: string } | null {
  if (lines.length !== 2) return null;
  const [, l2] = lines.map((l) => l.replace(/\s/g, '').toUpperCase());
  if (!l2 || l2.length !== 44) return null;
  const out: { passportNumber?: string; dateOfBirth?: string; passportExpiryDate?: string } = {};
  if (mrzCheckDigit(l2.slice(0, 9)) === Number(l2[9])) out.passportNumber = l2.slice(0, 9).replace(/</g, '');
  if (mrzCheckDigit(l2.slice(13, 19)) === Number(l2[19])) { const d = yymmdd(l2.slice(13, 19), 'past'); if (d && realDate(d)) out.dateOfBirth = d; }
  if (mrzCheckDigit(l2.slice(21, 27)) === Number(l2[27])) { const d = yymmdd(l2.slice(21, 27), 'future'); if (d && realDate(d)) out.passportExpiryDate = d; }
  return Object.keys(out).length ? out : null;
}

const PASSPORT_KEYS = new Set<string>(['passportNumber', 'passportIssueDate', 'passportExpiryDate']);
const NATIONAL_ID_KEYS = new Set<string>(['nationalIdNumber', 'nationalIdIssueDate', 'nationalIdExpiryDate']);
const NAME_KEYS = new Set<string>(['fullName', 'companyName']);

/** Names are kept in English letters. Accents are removed; anything still outside A-Z (Arabic, Cyrillic, Chinese...) is dropped and the caller is told. */
export function latinName(value: string): { value: string; changed: boolean } {
  const plain = value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  const cleaned = plain.replace(/[^A-Za-z0-9 .,'&()\/\-]/g, ' ').replace(/\s+/g, ' ').trim();
  return { value: cleaned, changed: /[^\x00-\x7F]/.test(plain) };
}

export function validateExtraction(fileName: string, raw: any): ExtractedDocument {
  const doc: ExtractedDocument = { fileName, readable: true, documentType: typeof raw?.documentType === 'string' ? raw.documentType.slice(0, 40) : null, fields: [], owners: [], officers: [], links: [], notes: typeof raw?.notes === 'string' ? raw.notes.slice(0, 500) : '', warnings: [] };
  const mrz = Array.isArray(raw?.mrz) ? readMrz(raw.mrz.filter((x: unknown) => typeof x === 'string')) : null;
  const today = new Date().toISOString().slice(0, 10);
  const docType = doc.documentType;
  for (const key of FIELD_KEYS) {
    // A passport never supplies national ID details, and an ID card never supplies passport details.
    if (docType === 'passport' && NATIONAL_ID_KEYS.has(key)) continue;
    if ((docType === 'emirates_id' || docType === 'national_id') && PASSPORT_KEYS.has(key)) continue;
    const f = raw?.fields?.[key];
    if (!f || typeof f.value !== 'string' || !f.value.trim()) continue;
    let value = f.value.trim().slice(0, key === 'address' || key === 'businessActivity' ? 500 : 200);
    const warnings: string[] = [];
    let confidence = typeof f.confidence === 'number' && f.confidence >= 0 && f.confidence <= 1 ? f.confidence : 0.5;
    if (DATE_KEYS.has(key) && !realDate(value)) { warnings.push('Not a valid date; check the document'); confidence = Math.min(confidence, 0.3); }
    if (key === 'nationalIdNumber') value = value.replace(/[\s-]/g, '');
    if (NAME_KEYS.has(key)) { const n = latinName(value); if (n.changed) { warnings.push('The name had letters outside English; check the spelling against the document'); confidence = Math.min(confidence, 0.6); } value = n.value || value; }
    if (key === 'nationality') {
      const code = toCountryCode(value);
      if (code) value = regions.of(code) ?? value; else { warnings.push('Country not recognised'); confidence = Math.min(confidence, 0.4); }
    }
    if (key === 'passportNumber' && !/^[A-Za-z0-9]{5,12}$/.test(value)) { warnings.push('A passport number is normally 5-12 letters and digits'); confidence = Math.min(confidence, 0.5); }
    let verifiedByMrz = false;
    if (mrz && key in mrz) {
      const fromMrz = (mrz as Record<string, string>)[key];
      if (fromMrz.toUpperCase() === value.toUpperCase()) { verifiedByMrz = true; confidence = Math.max(confidence, 0.99); }
      else { warnings.push(`The machine-readable lines say ${fromMrz}; the printed value differs. Check the document.`); confidence = Math.min(confidence, 0.4); }
    }
    if (confidence < 0.8 && !warnings.length) warnings.push('Low confidence: check this value against the document');
    doc.fields.push({ key, value, confidence: Math.round(confidence * 100) / 100, evidence: typeof f.evidence === 'string' ? f.evidence.slice(0, 160) : '', warnings, verifiedByMrz });
  }
  // Consistency between dates of the same document.
  const get = (k: FieldKey) => doc.fields.find((f) => f.key === k);
  const warn = (k: FieldKey, msg: string) => { const f = get(k); if (f) { f.warnings.push(msg); f.confidence = Math.min(f.confidence, 0.5); } };
  const [dob, pi, pe, ii, ie] = (['dateOfBirth', 'passportIssueDate', 'passportExpiryDate', 'nationalIdIssueDate', 'nationalIdExpiryDate'] as FieldKey[]).map((k) => get(k)?.value);
  if (dob && realDate(dob) && dob > today) warn('dateOfBirth', 'The date of birth is in the future');
  if (pi && pe && realDate(pi) && realDate(pe) && pe <= pi) warn('passportExpiryDate', 'The expiry date is not after the issue date');
  if (ii && ie && realDate(ii) && realDate(ie) && ie <= ii) warn('nationalIdExpiryDate', 'The expiry date is not after the issue date');
  if (pe && realDate(pe) && pe < today) warn('passportExpiryDate', 'This passport has expired');
  if (ie && realDate(ie) && ie < today) warn('nationalIdExpiryDate', 'This ID has expired');
  const inc = get('incorporationDate')?.value;
  if (inc && realDate(inc) && inc > today) warn('incorporationDate', 'The incorporation date is in the future');

  const totalShares = typeof raw?.totalShares === 'number' && Number.isFinite(raw.totalShares) && raw.totalShares > 0 ? raw.totalShares : null;
  const kindOf = (v: unknown): 'person' | 'company' | null => (v === 'person' || v === 'company' ? v : null);
  for (const o of Array.isArray(raw?.owners) ? raw.owners.slice(0, 40) : []) {
    if (typeof o?.name !== 'string' || !o.name.trim()) continue;
    const warnings: string[] = [];
    let percent: number | null = typeof o.percent === 'number' && Number.isFinite(o.percent) ? o.percent : null;
    if (percent !== null && (percent < 0 || percent > 100)) { warnings.push('The percentage is outside 0-100'); percent = null; }
    const shares = typeof o.shares === 'number' && Number.isFinite(o.shares) && o.shares > 0 ? o.shares : null;
    // The percentage is worked out by code from the share counts, never by the model.
    if (percent === null && shares !== null && totalShares !== null && shares <= totalShares) { percent = Math.round((shares / totalShares) * 10000) / 100; warnings.push(`Calculated from ${shares} of ${totalShares} shares`); }
    const natCode = typeof o.nationality === 'string' && o.nationality.trim() ? toCountryCode(o.nationality) : null;
    if (typeof o.nationality === 'string' && o.nationality.trim() && !natCode) warnings.push('Nationality not recognised');
    const roles = (Array.isArray(o.roles) ? o.roles : []).filter((r: unknown): r is string => typeof r === 'string' && !!r.trim()).map((r: string) => r.trim().slice(0, 40)).slice(0, 5);
    doc.owners.push({ name: latinName(o.name.trim()).value.slice(0, 200) || o.name.trim().slice(0, 200), percent, percentText: typeof o.percentText === 'string' ? o.percentText.trim().slice(0, 60) : '', shares, nationality: natCode ? regions.of(natCode) ?? null : null, kind: kindOf(o.kind), roles, warnings });
  }
  for (const o of Array.isArray(raw?.officers) ? raw.officers.slice(0, 40) : []) {
    if (typeof o?.name !== 'string' || !o.name.trim()) continue;
    const role = (OFFICER_ROLES as readonly string[]).find((r) => r.toLowerCase() === String(o.role ?? '').trim().toLowerCase()) ?? 'Other';
    const natCode = typeof o.nationality === 'string' && o.nationality.trim() ? toCountryCode(o.nationality) : null;
    doc.officers.push({ name: latinName(o.name.trim()).value.slice(0, 200) || o.name.trim().slice(0, 200), role, kind: kindOf(o.kind), nationality: natCode ? regions.of(natCode) ?? null : null });
  }
  const total = doc.owners.reduce((a, o) => a + (o.percent ?? 0), 0);
  if (total > 100.01) doc.warnings.push(`The owner percentages add up to ${Math.round(total * 100) / 100}%, which is more than 100%`);
  for (const l of Array.isArray(raw?.links) ? raw.links.slice(0, 80) : []) {
    if (typeof l?.owner === 'string' && typeof l?.owned === 'string' && l.owner.trim() && l.owned.trim()) {
      doc.links.push({ owner: l.owner.trim().slice(0, 200), owned: l.owned.trim().slice(0, 200), percent: typeof l.percent === 'number' && l.percent >= 0 && l.percent <= 100 ? l.percent : null });
    }
  }
  return doc;
}

export async function extractFile(fileName: string, mime: 'application/pdf' | 'image/jpeg' | 'image/png', content: Buffer): Promise<ExtractedDocument> {
  const block: AiBlock = mime === 'application/pdf'
    ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: content.toString('base64') } }
    : { type: 'image', source: { type: 'base64', media_type: mime, data: content.toString('base64') } };
  const answer = await askModel({ system: SYSTEM, maxTokens: 3500, content: [block, { type: 'text', text: 'Read this document and return the JSON object.' }] });
  return validateExtraction(fileName, parseJsonAnswer(answer.text));
}

/** Combines several documents: a field read from more than one document keeps the best-supported value and flags disagreements. */
export function mergeDocuments(docs: ExtractedDocument[]) {
  const merged = new Map<FieldKey, ExtractedField & { source: string; alternatives: { value: string; source: string }[] }>();
  for (const d of docs) {
    for (const f of d.fields) {
      const cur = merged.get(f.key);
      if (!cur) { merged.set(f.key, { ...f, source: d.fileName, alternatives: [] }); continue; }
      if (cur.value.toLowerCase() === f.value.toLowerCase()) { cur.confidence = Math.max(cur.confidence, f.confidence); cur.verifiedByMrz = cur.verifiedByMrz || f.verifiedByMrz; continue; }
      const better = (f.verifiedByMrz && !cur.verifiedByMrz) || (f.verifiedByMrz === cur.verifiedByMrz && f.confidence > cur.confidence);
      const alt = { value: better ? cur.value : f.value, source: better ? cur.source : d.fileName };
      if (better) { Object.assign(cur, f, { source: d.fileName, alternatives: cur.alternatives }); }
      cur.alternatives.push(alt);
      cur.warnings = [...cur.warnings, `Different documents disagree (${cur.alternatives.map((a) => `"${a.value}" in ${a.source}`).join('; ')})`];
      cur.confidence = Math.min(cur.confidence, 0.5);
    }
  }
  const owners = new Map<string, ExtractedOwner>();
  for (const d of docs) for (const o of d.owners) {
    const k = o.name.toLowerCase();
    const cur = owners.get(k);
    if (!cur) { owners.set(k, { ...o, roles: [...o.roles], warnings: [...o.warnings] }); continue; }
    if (cur.percent === null && o.percent !== null) { cur.percent = o.percent; cur.warnings.push(...o.warnings); }
    else if (cur.percent !== null && o.percent !== null && Math.abs(cur.percent - o.percent) > 0.01) cur.warnings.push(`${d.fileName} says ${o.percent}%, another document says ${cur.percent}%. Check the documents.`);
    if (!cur.percentText && o.percentText) cur.percentText = o.percentText;
    if (cur.shares === null) cur.shares = o.shares;
    if (!cur.nationality) cur.nationality = o.nationality;
    if (!cur.kind) cur.kind = o.kind;
    for (const r of o.roles) if (!cur.roles.includes(r)) cur.roles.push(r);
  }
  const officers = new Map<string, ExtractedOfficer>();
  for (const d of docs) for (const o of d.officers) { const k = `${o.name.toLowerCase()}|${o.role}`; if (!officers.has(k)) officers.set(k, o); }
  const links = new Map<string, OwnershipLink>();
  for (const d of docs) for (const l of d.links) links.set(`${l.owner.toLowerCase()}>${l.owned.toLowerCase()}`, l);
  return { fields: [...merged.values()], owners: [...owners.values()], officers: [...officers.values()], links: [...links.values()], warnings: docs.flatMap((d) => d.warnings.map((w) => `${d.fileName}: ${w}`)) };
}
