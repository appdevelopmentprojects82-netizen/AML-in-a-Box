/**
 * Unit tests of the risk rules (server/src/modules/m03-risk/engine.ts), version 2: one test per owner instruction of 16 Dec 2026.
 * Pure functions; country lists here are test inputs, not claims about any real country.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assess } from '../src/modules/m03-risk/engine.ts';
import type { RiskInputs, RiskRules } from '../src/modules/m03-risk/engine.ts';

const RULES: RiskRules = {
  sanctioned: ['IR', 'SY', 'KP', 'CU', 'SD', 'RU', 'BY'],
  highRisk: ['IR', 'KP', 'MM', 'IQ', 'KW', 'LB', 'YE'],
  countryRatings: { GB: 'LOW', IN: 'MEDIUM', PK: 'HIGH', AE: 'LOW' },
  currencyRules: [{ country: 'SD', currency: 'USD', rating: 'RESTRICTED', note: 'policy' }, { country: 'CU', currency: 'USD', rating: 'RESTRICTED', note: 'policy' }],
  sanctionedBanks: [{ name: 'Sberbank', country: 'RU' }, { name: 'VTB Bank', country: 'RU' }, { name: 'Belarusbank', country: 'BY' }],
};
const base = (over: Partial<RiskInputs> = {}): RiskInputs => ({
  customerType: 'INDIVIDUAL', nationality: 'GB', secondNationality: null, residence: 'AE', incomeType: 'salaried',
  paymentMode: 'bank_transfer', currency: 'AED', originBank: null, originCountry: null, sanctionedRegion: false,
  sanctionedFlows: false, pep: false, adverseNews: false, cashUse: false, parties: [], screening: { available: true, trueMatch: false }, adverseMediaTrue: false, ...over,
});
const run = (over: Partial<RiskInputs> = {}) => assess(base(over), RULES);
const factor = (a: ReturnType<typeof run>, key: string) => a.section1!.factors.find((f) => f.key === key)!;
const override = (a: ReturnType<typeof run>, key: string) => a.section2!.overrides.find((o) => o.key === key)!;

test('Person from a sanctioned country: UAE resident = Medium, elsewhere (not sanctioned) = High, living in a sanctioned country = Restricted', () => {
  assert.equal(factor(run({ nationality: 'RU', residence: 'AE' }), 'NATIONALITY').rating, 'MEDIUM');
  assert.equal(run({ nationality: 'RU', residence: 'AE' }).overall, 'MEDIUM');
  assert.equal(factor(run({ nationality: 'RU', residence: 'GB' }), 'NATIONALITY').rating, 'HIGH');
  assert.equal(factor(run({ nationality: 'BY', residence: 'GB' }), 'NATIONALITY').rating, 'HIGH');
  assert.equal(run({ nationality: 'RU', residence: 'RU' }).overall, 'RESTRICTED');
  assert.equal(run({ nationality: 'GB', residence: 'RU' }).overall, 'RESTRICTED', 'a customer living in a sanctioned country');
  assert.match(factor(run({ nationality: 'RU', residence: 'AE' }), 'NATIONALITY').reason, /lives in the UAE/);
});

test('Iran, Syria and North Korea are the highest risk: one level above the other sanctioned countries', () => {
  assert.equal(factor(run({ nationality: 'IR', residence: 'AE' }), 'NATIONALITY').rating, 'HIGH', 'UAE resident: Medium raised to High');
  assert.equal(factor(run({ nationality: 'SY', residence: 'GB' }), 'NATIONALITY').rating, 'RESTRICTED', 'elsewhere: High raised to Restricted');
  assert.equal(run({ nationality: 'KP', residence: 'GB' }).overall, 'RESTRICTED');
  assert.match(factor(run({ nationality: 'IR', residence: 'AE' }), 'NATIONALITY').reason, /highest-risk/);
  assert.equal(factor(run({ nationality: 'SD', residence: 'AE' }), 'NATIONALITY').rating, 'MEDIUM', 'Sudan is not in the highest-risk group');
});

test('Other countries use their country-risk rating; a country with no rating is Low and says so', () => {
  assert.equal(factor(run({ nationality: 'IN' }), 'NATIONALITY').rating, 'MEDIUM');
  assert.equal(factor(run({ nationality: 'PK' }), 'NATIONALITY').rating, 'HIGH');
  assert.equal(factor(run({ nationality: 'IQ' }), 'NATIONALITY').rating, 'HIGH', 'the FATF high-risk list counts');
  const none = run({ nationality: 'FR' });
  assert.equal(factor(none, 'NATIONALITY').rating, 'LOW');
  assert.match(factor(none, 'NATIONALITY').reason, /no country-risk rating on file/);
});

test('Dual nationality: the highest-risk nationality counts, in either order', () => {
  for (const [a, b] of [['GB', 'RU'], ['RU', 'GB']] as const) assert.equal(factor(run({ nationality: a, secondNationality: b, residence: 'GB' }), 'NATIONALITY').rating, 'HIGH');
});

test('Source of income: salaried Low; self-employed Medium; self-employed from or living in a high-risk or sanctioned country High', () => {
  assert.equal(factor(run({ incomeType: 'salaried' }), 'INCOME_TYPE').rating, 'LOW');
  assert.equal(factor(run({ incomeType: 'self_employed' }), 'INCOME_TYPE').rating, 'MEDIUM');
  assert.equal(factor(run({ incomeType: 'self_employed', nationality: 'PK' }), 'INCOME_TYPE').rating, 'HIGH');
  assert.equal(factor(run({ incomeType: 'self_employed', nationality: 'RU' }), 'INCOME_TYPE').rating, 'HIGH');
  assert.equal(run({ incomeType: 'self_employed', nationality: 'KW' }).overall, 'HIGH');
});

test('Mode of payment: cash is Restricted, virtual assets High, other modes Low', () => {
  assert.equal(run({ paymentMode: 'cash' }).overall, 'RESTRICTED');
  assert.equal(override(run({ paymentMode: 'cash' }), 'CASH').triggered, true);
  assert.equal(factor(run({ paymentMode: 'virtual_asset' }), 'PAYMENT_MODE').rating, 'HIGH');
  assert.equal(run({ paymentMode: 'virtual_asset' }).overall, 'HIGH');
  for (const m of ['bank_transfer', 'cheque', 'card']) assert.equal(run({ paymentMode: m }).overall, 'LOW', m);
  assert.equal(run({ paymentMode: 'bank_transfer', cashUse: true }).overall, 'RESTRICTED', 'part payment in cash');
});

test('Currency: USD dealings linked to Sudan or Cuba are Restricted (owner policy); other currencies are not', () => {
  assert.equal(run({ nationality: 'SD', residence: 'AE', currency: 'USD' }).overall, 'RESTRICTED');
  assert.equal(run({ nationality: 'SD', residence: 'AE', currency: 'AED' }).overall, 'MEDIUM');
  assert.equal(run({ originCountry: 'CU', currency: 'USD' }).overall, 'RESTRICTED', 'money from Cuba paid in USD');
  assert.equal(run({ originCountry: 'CU', currency: 'EUR' }).overall, 'LOW');
  assert.equal(run({ currency: 'USD' }).overall, 'LOW', 'USD alone is fine');
  assert.match(override(run({ nationality: 'SD', residence: 'AE', currency: 'USD' }), 'CURRENCY').note, /USD dealings linked to/);
});

test('Russia and Belarus: money from a listed bank is Restricted; a link without a stated bank is reported, not assumed clean', () => {
  assert.equal(run({ originBank: 'Sberbank of Russia', originCountry: 'RU' }).overall, 'RESTRICTED');
  assert.equal(run({ originBank: 'JSC Belarusbank Minsk', originCountry: 'BY' }).overall, 'RESTRICTED');
  assert.equal(run({ originBank: 'Emirates NBD', originCountry: 'AE' }).overall, 'LOW');
  const noBank = run({ nationality: 'RU', residence: 'AE' });
  assert.equal(override(noBank, 'SANCTIONED_BANK').triggered, null);
  assert.match(override(noBank, 'SANCTIONED_BANK').note, /could not be checked/);
});

test('Sanctioned areas of Ukraine, PEP, adverse news, adverse media and money to or from a sanctioned country are Restricted', () => {
  for (const over of [{ sanctionedRegion: true }, { pep: true }, { adverseNews: true }, { sanctionedFlows: true }, { adverseMediaTrue: true }, { screening: { available: true, trueMatch: true } }] as Partial<RiskInputs>[]) {
    assert.equal(run(over).overall, 'RESTRICTED', JSON.stringify(over));
  }
});

test('Company owned by a person from a sanctioned country: UAE resident Medium, living elsewhere High, living in a sanctioned country Restricted', () => {
  const co = (party: { nationality: string; residence: string }) => run({ customerType: 'COMPANY', nationality: 'AE', incomeType: null, parties: [{ name: 'Owner', percent: 100, ...party }] });
  assert.equal(co({ nationality: 'RU', residence: 'AE' }).overall, 'MEDIUM');
  assert.equal(co({ nationality: 'RU', residence: 'GB' }).overall, 'HIGH');
  assert.equal(co({ nationality: 'RU', residence: 'BY' }).overall, 'RESTRICTED');
  assert.equal(co({ nationality: 'GB', residence: 'GB' }).overall, 'LOW');
  assert.equal(factor(co({ nationality: 'RU', residence: 'AE' }), 'OWNER').rating, 'MEDIUM');
  const two = run({ customerType: 'COMPANY', nationality: 'AE', incomeType: null, parties: [{ name: 'A', percent: 60, nationality: 'GB', residence: 'GB' }, { name: 'B', percent: 40, nationality: 'SY', residence: 'GB' }] });
  assert.equal(two.overall, 'RESTRICTED', 'the riskiest owner counts');
});

test('A company without owners, or an owner without nationality or residence, cannot be rated', () => {
  const none = run({ customerType: 'COMPANY', incomeType: null, parties: [] });
  assert.equal(none.status, 'INCOMPLETE');
  assert.ok(none.missing.some((m) => m.key === 'PARTIES'));
  const part = run({ customerType: 'COMPANY', incomeType: null, parties: [{ name: 'X', percent: 50, nationality: null, residence: 'GB' }] });
  assert.equal(part.status, 'INCOMPLETE');
  assert.match(part.missing[0].label, /Nationality and country of residence of X/);
});

test('Overall: Restricted from either section wins, otherwise the higher of the two', () => {
  assert.equal(run({ nationality: 'PK', pep: true }).overall, 'RESTRICTED');
  assert.equal(run({ nationality: 'PK' }).overall, 'HIGH');
  assert.equal(run({ nationality: 'IN' }).overall, 'MEDIUM');
  assert.equal(run({}).overall, 'LOW');
  assert.deepEqual(['LOW', 'MEDIUM', 'HIGH', 'RESTRICTED'].includes(run({ nationality: 'IR', residence: 'SY' }).overall as string), true);
});

test('Incomplete assessments give no overall rating, name what is missing, and show an already-triggered Restricted floor', () => {
  const a = run({ nationality: null, paymentMode: null, currency: null, residence: 'SY', pep: null });
  assert.equal(a.status, 'INCOMPLETE');
  assert.equal(a.overall, null);
  assert.equal(a.provisionalFloor, 'RESTRICTED');
  assert.deepEqual(a.missing.map((m) => m.label).sort(), ['Currency of the dealing', 'Mode of payment', 'Nationality', 'Politically exposed person']);
  assert.equal(run({ currency: null }).status, 'INCOMPLETE', 'currency is required');
});

test('Screening module off does not block a rating but is stated; the rating is never PROHIBITED', () => {
  const a = run({ screening: { available: false, trueMatch: false } });
  assert.equal(a.status, 'COMPLETE');
  assert.equal(override(a, 'SCREENING_TRUE_MATCH').triggered, null);
  assert.match(override(a, 'SCREENING_TRUE_MATCH').note, /not enabled/);
  for (const over of [{ nationality: 'KP', residence: 'KP' }, { pep: true }, { originBank: 'Sberbank' }] as Partial<RiskInputs>[]) assert.notEqual(run(over).overall, 'PROHIBITED');
});
