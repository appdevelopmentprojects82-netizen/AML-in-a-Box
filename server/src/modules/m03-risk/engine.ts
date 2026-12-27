/**
 * Customer risk rating rules (version 2, owner instruction of 16 Dec 2026). Pure functions: no database, no clock.
 * Every rating comes with the reasons that produced it. Nothing is estimated: a missing answer makes the assessment
 * INCOMPLETE and no overall rating is shown.
 *
 * Ratings: LOW, MEDIUM, HIGH and RESTRICTED. (PROHIBITED existed in version 1 and may appear in old records only.)
 *
 * Customer profile (section 1), each factor rated on its own, the highest counts:
 *   - nationality of the customer, or country of incorporation of a company
 *   - country of residence (a company: the country it operates from)
 *   - every owner / beneficial owner of a company: nationality together with where they live
 *   - salaried or self-employed
 *   - mode of payment
 *   Person from a SANCTIONED country: living in the UAE -> MEDIUM; living in another country that is not sanctioned -> HIGH;
 *   living in a sanctioned country -> RESTRICTED. Iran, Syria and North Korea are "highest risk": one level higher.
 *   Salaried -> LOW. Self-employed from a high-risk or sanctioned country -> HIGH, otherwise MEDIUM.
 *   Any other country: its country-risk rating (Low / Medium / High).
 *
 * Policy overrides (section 2), any one of them gives the rating shown:
 *   - income from, or money sent to, a sanctioned country; PEP; adverse news / adverse media TRUE match; true sanctions match
 *   - cash payment: RESTRICTED. Dealings in a restricted currency of a linked country (USD with Sudan or Cuba): RESTRICTED
 *   - money from a listed Russian or Belarusian bank: RESTRICTED. Link to the sanctioned areas of Ukraine: RESTRICTED
 *
 * Overall = RESTRICTED if either section is; otherwise the higher of the two.
 */
export const RATINGS = ['LOW', 'MEDIUM', 'HIGH', 'RESTRICTED'] as const;
export type Rating = (typeof RATINGS)[number] | 'PROHIBITED';
const RANK: Record<Rating, number> = { LOW: 0, MEDIUM: 1, HIGH: 2, RESTRICTED: 3, PROHIBITED: 4 };
export const worst = (...r: Rating[]): Rating => r.reduce((a, b) => (RANK[b] > RANK[a] ? b : a), 'LOW' as Rating);
const TEXT: Record<Rating, string> = { LOW: 'Low', MEDIUM: 'Medium', HIGH: 'High', RESTRICTED: 'Restricted', PROHIBITED: 'Prohibited' };
export const ratingText = (r: Rating) => TEXT[r];
const ABOVE: Record<Rating, Rating> = { LOW: 'MEDIUM', MEDIUM: 'HIGH', HIGH: 'RESTRICTED', RESTRICTED: 'RESTRICTED', PROHIBITED: 'PROHIBITED' };

export const UAE = 'AE';
/** Iran, Syria and North Korea: the owner called them the highest-risk sanctioned countries. */
export const HIGHEST_RISK_SANCTIONED = ['IR', 'SY', 'KP'];
export const SANCTIONED_UKRAINE_NOTE = 'Crimea, Donetsk, Luhansk, Kherson and Zaporizhzhia';

export interface CurrencyRule { country: string; currency: string; rating: 'HIGH' | 'RESTRICTED'; note: string }
export interface SanctionedBank { name: string; country: string }
export interface RiskRules {
  sanctioned: string[];
  highRisk: string[];
  /** Country-risk rating per country from the country-risk table (Basel AML Index: Low / Medium / High). Missing = no rating on file. */
  countryRatings: Record<string, 'LOW' | 'MEDIUM' | 'HIGH'>;
  /** Basel AML Index score (0 to 10, 10 = highest risk) behind the rating, when the table holds one. */
  countryScores?: Record<string, number>;
  /** What the score means (Basel 0-10 or complead 0-100). */
  countryScoreScale?: { label: string; max: number };
  currencyRules: CurrencyRule[];
  sanctionedBanks: SanctionedBank[];
  /** The firm's own appetite: nationalities it restricts or does not deal with at all, each with the firm's comment. */
  firmAppetite?: { country: string; level: 'RESTRICTED' | 'PROHIBITED'; comment: string }[];
}

export interface PartyInput { name: string; nationality: string | null; residence: string | null; percent: number | null }
export const PAYMENT_MODES: Record<string, string> = {
  cash: 'Cash', bank_transfer: 'Bank transfer', cheque: 'Cheque', card: 'Card', virtual_asset: 'Virtual asset (crypto)', other: 'Other',
};

export interface RiskInputs {
  customerType: 'INDIVIDUAL' | 'COMPANY';
  /** ISO country codes; null = not available. For a company: country of incorporation / operation. */
  nationality: string | null;
  secondNationality: string | null;
  /** Any further nationalities (third and later). */
  extraNationalities?: string[];
  residence: string | null;
  incomeType: 'salaried' | 'self_employed' | null;
  paymentMode: string | null;
  currency: string | null;
  originBank: string | null;
  originCountry: string | null;
  sanctionedRegion: boolean | null;
  sanctionedFlows: boolean | null;
  pep: boolean | null;
  adverseNews: boolean | null;
  cashUse: boolean | null;
  parties: PartyInput[];
  /** M02 result: `available` false when the screening module is not enabled for the firm. */
  screening: { available: boolean; trueMatch: boolean };
  /** Adverse-media screening: a Compliance Officer recorded a TRUE match. */
  adverseMediaTrue: boolean;
  /** An adverse-media search has been run for this customer. */
  adverseMediaRan?: boolean;
}

/** Where a missing input comes from: the form has no field for it, or the field is unanswered. */
export type MissingReason = 'NO_FIELD_IN_FORM' | 'NOT_ANSWERED';
export interface Missing { key: string; label: string; reason: MissingReason }

export interface Factor { key: string; label: string; value: string; rating: Rating; reason: string }
export interface Override { key: string; label: string; triggered: boolean | null; rating: Rating | null; note: string }

export interface Assessment {
  status: 'COMPLETE' | 'INCOMPLETE';
  missing: Missing[];
  section1: { rating: Rating; factors: Factor[] } | null;
  section2: { rating: Rating; overrides: Override[] } | null;
  overall: Rating | null;
  /** When INCOMPLETE: the highest RESTRICTED already triggered by the answers that exist (can only go up). */
  provisionalFloor: Rating | null;
  steps: string[];
}

const isSanctioned = (c: string | null, r: RiskRules) => !!c && r.sanctioned.includes(c);
const scoreNote = (c: string, r: RiskRules) => (r.countryScores?.[c] !== undefined ? ` (${r.countryScoreScale?.label ?? 'Basel AML Index score'} ${r.countryScores[c].toFixed(r.countryScoreScale?.max === 100 ? 0 : 2)} of ${r.countryScoreScale?.max ?? 10})` : '');
export function countryRating(c: string, r: RiskRules): { rating: Rating; known: boolean } {
  if (r.highRisk.includes(c)) return { rating: 'HIGH', known: true };
  const x = r.countryRatings[c];
  return x ? { rating: x, known: true } : { rating: 'LOW', known: false };
}

/** One person (a customer or an owner): nationality together with where they live. */
function personRating(nat: string, residence: string, rules: RiskRules, name: (c: string) => string): { rating: Rating; reason: string } {
  if (isSanctioned(nat, rules)) {
    let rating: Rating;
    let reason: string;
    if (isSanctioned(residence, rules)) { rating = 'RESTRICTED'; reason = `${name(nat)} is a sanctioned country and the person lives in ${name(residence)}, also sanctioned`; }
    else if (residence === UAE) { rating = 'MEDIUM'; reason = `${name(nat)} is a sanctioned country, but the person lives in the UAE`; }
    else { rating = 'HIGH'; reason = `${name(nat)} is a sanctioned country and the person lives in ${name(residence)}, not in the UAE`; }
    if (HIGHEST_RISK_SANCTIONED.includes(nat) && rating !== 'RESTRICTED') {
      rating = ABOVE[rating];
      reason += `; ${name(nat)} is one of the highest-risk sanctioned countries, so the rating is raised one level`;
    }
    return { rating, reason };
  }
  const c = countryRating(nat, rules);
  return { rating: c.rating, reason: c.known ? `${name(nat)} has a ${ratingText(c.rating)} country-risk rating${scoreNote(nat, rules)}` : `${name(nat)} has no country-risk rating on file, so it is treated as Low` };
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** `present[key] === false` marks inputs for which the form template has no field at all (reported differently from "not answered"). */
export function assess(inp: RiskInputs, rules: RiskRules, name: (code: string) => string = (c) => c, present: Record<string, boolean> = {}): Assessment {
  const missing: Missing[] = [];
  const need = (key: string, label: string, value: unknown) => {
    if (value === null || value === undefined) missing.push({ key, label, reason: present[key] === false ? 'NO_FIELD_IN_FORM' : 'NOT_ANSWERED' });
  };
  const company = inp.customerType === 'COMPANY';
  need('NATIONALITY', company ? 'Country of incorporation' : 'Nationality', inp.nationality);
  need('RESIDENCE_COUNTRY', company ? 'Country the company operates from' : 'Country of residence', inp.residence);
  if (!company) need('INCOME_TYPE', 'Source of income (salaried or self-employed)', inp.incomeType);
  need('PAYMENT_MODE', 'Mode of payment', inp.paymentMode);
  need('CURRENCY', 'Currency of the dealing', inp.currency);
  need('SANCTIONED_FLOWS', 'Earns or remits money to/from a sanctioned country', inp.sanctionedFlows);
  need('PEP', 'Politically exposed person', inp.pep);
  // Adverse news is read from the screening result, so a form without the question does not hold the assessment up.
  if (present.ADVERSE_NEWS !== false) need('ADVERSE_NEWS', 'Adverse news about the customer', inp.adverseNews);
  if (company && inp.parties.length === 0) missing.push({ key: 'PARTIES', label: 'Owners and beneficial owners of the company', reason: present.PARTIES === false ? 'NO_FIELD_IN_FORM' : 'NOT_ANSWERED' });
  if (company) inp.parties.forEach((p, i) => { if (!p.nationality || !p.residence) missing.push({ key: `PARTY_${i}`, label: `Nationality and country of residence of ${p.name || `owner ${i + 1}`}`, reason: present.PARTY_NATIONALITY === false || present.PARTY_RESIDENCE === false ? 'NO_FIELD_IN_FORM' : 'NOT_ANSWERED' }); });

  const nationalities = [inp.nationality, inp.secondNationality, ...(inp.extraNationalities ?? [])].filter((c): c is string => !!c);
  const linked = new Set<string>([...nationalities, ...(inp.residence ? [inp.residence] : []), ...(inp.originCountry ? [inp.originCountry] : []),
    ...inp.parties.flatMap((p) => [p.nationality, p.residence].filter((c): c is string => !!c))]);

  // ---- Section 1: customer profile -----------------------------------------------------------
  const factors: Factor[] = [];
  if (nationalities.length > 0 && inp.residence) {
    const results = nationalities.map((n) => ({ n, ...personRating(n, inp.residence!, rules, name) }));
    const top = results.reduce((a, b) => (RANK[b.rating] > RANK[a.rating] ? b : a));
    factors.push({
      key: 'NATIONALITY', label: company ? 'Country of incorporation' : 'Nationality', value: nationalities.map(name).join(' and '), rating: top.rating,
      reason: `${top.reason}${nationalities.length > 1 ? ' (dual nationality: the highest-risk nationality is used)' : ''}`,
    });
  }
  if (inp.residence) {
    if (isSanctioned(inp.residence, rules)) {
      factors.push({ key: 'RESIDENCE', label: company ? 'Country of operation' : 'Country of residence', value: name(inp.residence), rating: 'RESTRICTED',
        reason: `${name(inp.residence)} is a sanctioned country: ${company ? 'a company operating from there' : 'a customer living there'} is Restricted` });
    } else {
      const c = countryRating(inp.residence, rules);
      factors.push({ key: 'RESIDENCE', label: company ? 'Country of operation' : 'Country of residence', value: name(inp.residence), rating: c.rating,
        reason: c.known ? `${name(inp.residence)} has a ${ratingText(c.rating)} country-risk rating${scoreNote(inp.residence, rules)}` : `${name(inp.residence)} has no country-risk rating on file, so it is treated as Low` });
    }
  }
  if (company) {
    for (const p of inp.parties) {
      if (!p.nationality || !p.residence) continue;
      const r = personRating(p.nationality, p.residence, rules, name);
      factors.push({ key: 'OWNER', label: `Owner: ${p.name || 'unnamed'}${p.percent !== null ? ` (${p.percent}%)` : ''}`, value: `${name(p.nationality)}, living in ${name(p.residence)}`, rating: r.rating, reason: r.reason });
    }
  }
  if (!company && inp.incomeType) {
    const highLinked = [...nationalities, ...(inp.residence ? [inp.residence] : [])].filter((c) => isSanctioned(c, rules) || countryRating(c, rules).rating === 'HIGH');
    if (inp.incomeType === 'salaried') factors.push({ key: 'INCOME_TYPE', label: 'Source of income', value: 'Salaried', rating: 'LOW', reason: 'Salaried income is Low risk' });
    else if (highLinked.length > 0) factors.push({ key: 'INCOME_TYPE', label: 'Source of income', value: 'Self-employed', rating: 'HIGH', reason: `Self-employed and from or living in a high-risk or sanctioned country (${[...new Set(highLinked)].map(name).join(', ')}), so High` });
    else factors.push({ key: 'INCOME_TYPE', label: 'Source of income', value: 'Self-employed', rating: 'MEDIUM', reason: 'Self-employed with no link to a high-risk country is Medium' });
  }
  if (inp.paymentMode && inp.paymentMode !== 'cash') {
    const rating: Rating = inp.paymentMode === 'virtual_asset' ? 'HIGH' : 'LOW';
    factors.push({ key: 'PAYMENT_MODE', label: 'Mode of payment', value: PAYMENT_MODES[inp.paymentMode] ?? inp.paymentMode, rating,
      reason: rating === 'HIGH' ? 'Payment in virtual assets is rated High' : `${PAYMENT_MODES[inp.paymentMode] ?? inp.paymentMode} is Low risk` });
  }
  const s1: Rating = factors.length ? worst(...factors.map((f) => f.rating)) : 'LOW';

  // ---- Section 2: policy overrides -----------------------------------------------------------
  const overrides: Override[] = [];
  const add = (key: string, label: string, triggered: boolean | null, rating: Rating, note: string) =>
    overrides.push({ key, label, triggered, rating: triggered ? rating : null, note: triggered ? note : '' });
  const appetite = (rules.firmAppetite ?? []).filter((a) => nationalities.includes(a.country));
  add('FIRM_APPETITE', "The customer's nationality is outside the firm's risk appetite", appetite.length > 0, appetite.some((a) => a.level === 'PROHIBITED') ? 'PROHIBITED' : 'RESTRICTED',
    appetite.map((a) => `${name(a.country)}: ${a.level === 'PROHIBITED' ? 'prohibited' : 'restricted'} by the firm. ${a.comment}`).join(' | '));
  add('SANCTIONED_FLOWS', 'Earns or remits money to/from a sanctioned country', inp.sanctionedFlows, 'RESTRICTED', 'Answered Yes in the CDD form');
  add('PEP', 'Customer is a politically exposed person (PEP)', inp.pep, 'RESTRICTED', 'Answered Yes in the CDD form');
  add('ADVERSE_NEWS', 'Adverse news or adverse media about the customer', inp.adverseNews === null ? (inp.adverseMediaTrue ? true : inp.adverseMediaRan ? false : null) : inp.adverseNews || inp.adverseMediaTrue, 'RESTRICTED',
    inp.adverseMediaTrue ? 'The adverse-media search found articles the AI judged to be about the customer' : 'Answered Yes in the CDD form');
  const adverseUnknown = overrides.find((o) => o.key === 'ADVERSE_NEWS' && o.triggered === null);
  if (adverseUnknown) adverseUnknown.note = 'Screening has not been run for this customer, so adverse media was not checked. Run Screening first.';
  add('CASH', 'Payment in cash', inp.paymentMode === null && inp.cashUse === null ? null : inp.paymentMode === 'cash' || inp.cashUse === true, 'RESTRICTED', 'Cash is used for part or all of the amount');
  const currencyHit = inp.currency ? rules.currencyRules.filter((c) => c.currency === inp.currency && linked.has(c.country)) : [];
  add('CURRENCY', 'Dealing in a restricted currency of a linked country', inp.currency ? currencyHit.length > 0 : null,
    currencyHit.length ? worst(...currencyHit.map((c) => c.rating as Rating)) : 'LOW',
    currencyHit.map((c) => `${inp.currency} dealings linked to ${name(c.country)}${c.note ? ` (${c.note})` : ''}`).join('; '));
  const bank = inp.originBank ? rules.sanctionedBanks.find((b) => norm(inp.originBank!).includes(norm(b.name)) || (norm(b.name).length >= 5 && norm(b.name).includes(norm(inp.originBank!)) && norm(inp.originBank!).length >= 5)) : null;
  const ruByLinked = ['RU', 'BY'].some((c) => linked.has(c));
  add('SANCTIONED_BANK', 'Money from a listed Russian or Belarusian bank', inp.originBank ? !!bank : ruByLinked ? null : false, 'RESTRICTED',
    bank ? `The originating bank (${inp.originBank}) matches ${bank.name} (${name(bank.country)})` : '');
  add('SANCTIONED_REGION', 'Link to the sanctioned areas of Ukraine', inp.sanctionedRegion, 'RESTRICTED', `Answered Yes in the CDD form (${SANCTIONED_UKRAINE_NOTE})`);
  add('SCREENING_TRUE_MATCH', 'True match in sanctions screening', inp.screening.available ? inp.screening.trueMatch : null, 'RESTRICTED', 'A Compliance Officer recorded a true match');
  // A bank that cannot be checked is reported, never assumed clean.
  const bankUnknown = overrides.find((o) => o.key === 'SANCTIONED_BANK' && o.triggered === null);
  if (bankUnknown) bankUnknown.note = 'A Russian or Belarusian link exists but the originating bank was not given, so this could not be checked';
  const screeningUnavailable = overrides.find((o) => o.key === 'SCREENING_TRUE_MATCH' && o.triggered === null);
  if (screeningUnavailable) screeningUnavailable.note = 'Sanctions screening is not enabled for this firm, so this could not be evaluated';
  const triggered = overrides.filter((o) => o.rating).map((o) => o.rating as Rating);
  const s2: Rating = triggered.length ? worst(...triggered) : 'LOW';
  const floor = worst(...triggered, ...factors.map((f) => f.rating).filter((r) => r === 'RESTRICTED'));
  const provisionalFloor = RANK[floor] >= RANK.RESTRICTED ? floor : null;

  if (missing.length > 0) {
    return { status: 'INCOMPLETE', missing, section1: { rating: s1, factors }, section2: { rating: s2, overrides }, overall: null, provisionalFloor,
      steps: [`The assessment cannot be completed: ${missing.length} required answer(s) are missing. No overall rating is given.`] };
  }

  const steps: string[] = [`Customer profile: ${ratingText(s1)}`, `Policy overrides: ${ratingText(s2)}`];
  let overall: Rating;
  if (RANK[s1] >= RANK.RESTRICTED || RANK[s2] >= RANK.RESTRICTED) {
    overall = worst(s1, s2);
    steps.push(`${RANK[s1] >= RANK.RESTRICTED && RANK[s2] >= RANK.RESTRICTED ? 'Both sections are Restricted' : RANK[s1] >= RANK.RESTRICTED ? 'The customer profile is Restricted' : 'A policy override applies'}, so the overall rating is ${ratingText(overall)}.`);
  } else {
    overall = worst(s1, s2);
    steps.push(`The overall rating is the higher of the two: ${ratingText(overall)}.`);
  }
  return { status: 'COMPLETE', missing, section1: { rating: s1, factors }, section2: { rating: s2, overrides }, overall, provisionalFloor: null, steps };
}
