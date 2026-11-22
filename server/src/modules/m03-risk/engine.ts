/**
 * Customer risk rating rules, exactly as instructed by the owner on 22 Nov 2026. Pure functions: no database, no clock.
 * Every rating comes with the reasons that produced it. Nothing is estimated: a missing answer makes the assessment
 * INCOMPLETE and no overall rating is shown.
 *
 *  Section 1  Customer information: nationality (dual: highest risk), residence, source of income -> highest factor.
 *  Section 2  Policy overrides: any triggered override gives RESTRICTED or PROHIBITED; otherwise LOW.
 *  Section 3  Overall: RESTRICTED / PROHIBITED from either section wins (the higher of the two);
 *             Section 1 HIGH with Section 2 LOW or MEDIUM -> MEDIUM (owner instruction, confirmed);
 *             both HIGH -> HIGH; otherwise the higher of the two.
 */
export const RATINGS = ['LOW', 'MEDIUM', 'HIGH', 'RESTRICTED', 'PROHIBITED'] as const;
export type Rating = (typeof RATINGS)[number];
const RANK: Record<Rating, number> = { LOW: 0, MEDIUM: 1, HIGH: 2, RESTRICTED: 3, PROHIBITED: 4 };
export const worst = (...r: Rating[]): Rating => r.reduce((a, b) => (RANK[b] > RANK[a] ? b : a), 'LOW' as Rating);
const TEXT: Record<Rating, string> = { LOW: 'Low', MEDIUM: 'Medium', HIGH: 'High', RESTRICTED: 'Restricted', PROHIBITED: 'Prohibited' };
export const ratingText = (r: Rating) => TEXT[r];

export const UAE = 'AE';

export interface RiskRules { sanctioned: string[]; highRisk: string[] }

export interface RiskInputs {
  customerType: 'INDIVIDUAL' | 'COMPANY';
  /** ISO country codes; null = not available. */
  nationality: string | null;
  secondNationality: string | null;
  residence: string | null;
  incomeType: 'salaried' | 'self_employed' | null;
  sanctionedFlows: boolean | null;
  pep: boolean | null;
  adverseNews: boolean | null;
  cashUse: boolean | null;
  /** M02 result: `available` false when the screening module is not enabled for the firm. */
  screening: { available: boolean; trueMatch: boolean };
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
  /** When INCOMPLETE: the highest RESTRICTED/PROHIBITED already triggered by the answers that exist (can only go up). */
  provisionalFloor: Rating | null;
  steps: string[];
}

type Category = 'SANCTIONED' | 'HIGH_RISK' | 'NORMAL';
const categoryOf = (c: string, r: RiskRules): Category => (r.sanctioned.includes(c) ? 'SANCTIONED' : r.highRisk.includes(c) ? 'HIGH_RISK' : 'NORMAL');
const CAT_RANK: Record<Category, number> = { NORMAL: 0, HIGH_RISK: 1, SANCTIONED: 2 };

/** `present[key] === false` marks inputs for which the form template has no field at all (reported differently from "not answered"). */
export function assess(inp: RiskInputs, rules: RiskRules, name: (code: string) => string = (c) => c, present: Record<string, boolean> = {}): Assessment {
  const missing: Missing[] = [];
  const need = (key: string, label: string, value: unknown) => {
    if (value === null || value === undefined) missing.push({ key, label, reason: present[key] === false ? 'NO_FIELD_IN_FORM' : 'NOT_ANSWERED' });
  };
  need('NATIONALITY', 'Nationality', inp.nationality);
  need('RESIDENCE_COUNTRY', 'Country of residence', inp.residence);
  if (inp.customerType === 'INDIVIDUAL') need('INCOME_TYPE', 'Source of income (salaried or self-employed)', inp.incomeType);
  need('SANCTIONED_FLOWS', 'Earns or remits money to/from a sanctioned country', inp.sanctionedFlows);
  need('PEP', 'Politically exposed person', inp.pep);
  need('ADVERSE_NEWS', 'Adverse news about the customer', inp.adverseNews);
  need('CASH_USE', 'Use of cash', inp.cashUse);

  // ---- Section 1 -----------------------------------------------------------------------------
  const factors: Factor[] = [];
  const nationalities = [inp.nationality, inp.secondNationality].filter((c): c is string => !!c);
  const residentInUae = inp.residence === UAE;
  if (nationalities.length > 0) {
    const worstNat = nationalities.reduce((a, b) => (CAT_RANK[categoryOf(b, rules)] > CAT_RANK[categoryOf(a, rules)] ? b : a));
    const cat = categoryOf(worstNat, rules);
    const dualNote = nationalities.length > 1 ? ' (dual nationality: the highest-risk nationality is used)' : '';
    let rating: Rating, reason: string;
    if (cat === 'SANCTIONED') {
      rating = residentInUae ? 'HIGH' : 'RESTRICTED';
      reason = residentInUae ? `${name(worstNat)} is a sanctioned country, but the customer lives in the UAE, so the rating is High instead of Restricted` : `${name(worstNat)} is a sanctioned country and the customer does not live in the UAE, so the rating is Restricted`;
    } else if (cat === 'HIGH_RISK') {
      rating = 'HIGH'; reason = `${name(worstNat)} is on the high-risk country list`;
    } else {
      rating = 'LOW'; reason = 'No nationality is on the sanctioned or high-risk country lists';
    }
    factors.push({ key: 'NATIONALITY', label: 'Nationality', value: nationalities.map(name).join(' and '), rating, reason: reason + dualNote });
  }
  if (inp.residence) {
    const cat = categoryOf(inp.residence, rules);
    const rating: Rating = cat === 'SANCTIONED' ? 'PROHIBITED' : cat === 'HIGH_RISK' ? 'HIGH' : 'LOW';
    factors.push({
      key: 'RESIDENCE', label: 'Country of residence', value: name(inp.residence), rating,
      reason: cat === 'SANCTIONED' ? `${name(inp.residence)} is a sanctioned country: a customer living there is Prohibited`
        : cat === 'HIGH_RISK' ? `The customer lives in ${name(inp.residence)}, a high-risk country, so the overall Section 1 rating is at least High`
        : `${name(inp.residence)} is not on the sanctioned or high-risk country lists`,
    });
  }
  if (inp.customerType === 'INDIVIDUAL' && inp.incomeType) {
    const linked = [...nationalities, ...(inp.residence ? [inp.residence] : [])].filter((c) => categoryOf(c, rules) !== 'NORMAL');
    if (inp.incomeType === 'salaried') {
      factors.push({ key: 'INCOME_TYPE', label: 'Source of income', value: 'Salaried', rating: 'LOW', reason: 'Salaried income is Low risk' });
    } else if (linked.length > 0) {
      factors.push({ key: 'INCOME_TYPE', label: 'Source of income', value: 'Self-employed', rating: 'HIGH', reason: `Self-employed and linked to a high-risk or sanctioned country (${[...new Set(linked)].map(name).join(', ')}), so High` });
    } else {
      factors.push({ key: 'INCOME_TYPE', label: 'Source of income', value: 'Self-employed', rating: 'MEDIUM', reason: 'Self-employed with no link to a high-risk country is Medium' });
    }
  } else if (inp.customerType === 'COMPANY') {
    factors.push({ key: 'INCOME_TYPE', label: 'Source of income', value: 'Not applicable to a company', rating: 'LOW', reason: 'The salaried / self-employed question applies to individuals only' });
  }
  const s1: Rating = factors.length ? worst(...factors.map((f) => f.rating)) : 'LOW';

  // ---- Section 2 -----------------------------------------------------------------------------
  const flag = (v: boolean | null): boolean | null => v;
  const overrides: Override[] = [
    { key: 'SANCTIONED_FLOWS', label: 'Earns or remits money to/from a sanctioned country', triggered: flag(inp.sanctionedFlows), rating: inp.sanctionedFlows ? 'RESTRICTED' : null, note: inp.sanctionedFlows ? 'Answered Yes in the CDD form' : '' },
    { key: 'LIVES_IN_SANCTIONED', label: 'Lives in a sanctioned country', triggered: inp.residence ? categoryOf(inp.residence, rules) === 'SANCTIONED' : null,
      rating: inp.residence && categoryOf(inp.residence, rules) === 'SANCTIONED' ? 'PROHIBITED' : null, note: inp.residence ? `Country of residence: ${name(inp.residence)}` : '' },
    { key: 'PEP', label: 'Customer is a politically exposed person (PEP)', triggered: flag(inp.pep), rating: inp.pep ? 'RESTRICTED' : null, note: inp.pep ? 'Answered Yes in the CDD form' : '' },
    { key: 'ADVERSE_NEWS', label: 'There is adverse news about the customer', triggered: flag(inp.adverseNews), rating: inp.adverseNews ? 'RESTRICTED' : null, note: inp.adverseNews ? 'Answered Yes in the CDD form' : '' },
    { key: 'CASH_USE', label: 'Customer will use cash for part or all of the amount', triggered: flag(inp.cashUse), rating: inp.cashUse ? 'RESTRICTED' : null, note: inp.cashUse ? 'Answered Yes in the CDD form' : '' },
    { key: 'SCREENING_TRUE_MATCH', label: 'True match in sanctions screening (M02)', triggered: inp.screening.available ? inp.screening.trueMatch : null,
      rating: inp.screening.available && inp.screening.trueMatch ? 'PROHIBITED' : null,
      note: inp.screening.available ? (inp.screening.trueMatch ? 'A Compliance Officer recorded a true match' : 'No true match recorded') : 'Sanctions screening (M02) is not enabled for this firm, so this override could not be evaluated' },
  ];
  const triggered = overrides.filter((o) => o.rating).map((o) => o.rating as Rating);
  const s2: Rating = triggered.length ? worst(...triggered) : 'LOW';
  const floor: Rating | null = worst(...triggered, ...factors.map((f) => f.rating).filter((r) => r === 'RESTRICTED' || r === 'PROHIBITED')) as Rating;
  const provisionalFloor = RANK[floor] >= RANK.RESTRICTED ? floor : null;

  if (missing.length > 0) {
    return { status: 'INCOMPLETE', missing, section1: { rating: s1, factors }, section2: { rating: s2, overrides }, overall: null, provisionalFloor,
      steps: [`The assessment cannot be completed: ${missing.length} required answer(s) are missing. No overall rating is given.`] };
  }

  // ---- Section 3 -----------------------------------------------------------------------------
  const steps: string[] = [`Section 1 (customer information): ${ratingText(s1)}`, `Section 2 (policy overrides): ${ratingText(s2)}`];
  let overall: Rating;
  if (RANK[s1] >= RANK.RESTRICTED || RANK[s2] >= RANK.RESTRICTED) {
    overall = worst(s1, s2);
    steps.push(`${RANK[s1] >= RANK.RESTRICTED && RANK[s2] >= RANK.RESTRICTED ? 'Both sections are Restricted or Prohibited' : RANK[s1] >= RANK.RESTRICTED ? 'Section 1 is Restricted or Prohibited' : 'Section 2 is Restricted or Prohibited'}, so the overall rating is ${ratingText(overall)} (the higher one applies).`);
  } else if (s1 === 'HIGH' && s2 === 'HIGH') {
    overall = 'HIGH';
    steps.push('Section 1 and Section 2 are both High, so the overall rating is High.');
  } else if (s1 === 'HIGH') {
    overall = 'MEDIUM';
    steps.push(`Section 1 is High and Section 2 is ${ratingText(s2)}, so the overall rating becomes Medium (policy rule as instructed).`);
  } else {
    overall = worst(s1, s2);
    steps.push(`The overall rating is the higher of the two sections: ${ratingText(overall)}.`);
  }
  return { status: 'COMPLETE', missing, section1: { rating: s1, factors }, section2: { rating: s2, overrides }, overall, provisionalFloor: null, steps };
}
