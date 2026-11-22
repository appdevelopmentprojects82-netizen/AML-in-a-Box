/**
 * Unit tests of the risk rules (server/src/modules/m03-risk/engine.ts), one per owner instruction of 22 Nov 2026.
 * Pure functions; country lists here are test inputs, not claims about any real country.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assess } from '../src/modules/m03-risk/engine.ts';
import type { RiskInputs, RiskRules } from '../src/modules/m03-risk/engine.ts';

const RULES: RiskRules = { sanctioned: ['IR', 'SY', 'SS', 'KP', 'CU', 'RU', 'BY'], highRisk: ['IR', 'KP', 'MM', 'IQ', 'KW', 'LB', 'YE'] };
const base = (over: Partial<RiskInputs> = {}): RiskInputs => ({
  customerType: 'INDIVIDUAL', nationality: 'GB', secondNationality: null, residence: 'AE', incomeType: 'salaried',
  sanctionedFlows: false, pep: false, adverseNews: false, cashUse: false, screening: { available: true, trueMatch: false }, ...over,
});
const run = (over: Partial<RiskInputs> = {}) => assess(base(over), RULES);
const factor = (a: ReturnType<typeof run>, key: string) => a.section1!.factors.find((f) => f.key === key)!;

test('Section 1 nationality: sanctioned = Restricted, but High when the customer lives in the UAE; high-risk = High; otherwise Low', () => {
  assert.equal(run({ nationality: 'RU', residence: 'GB' }).overall, 'RESTRICTED');
  assert.equal(factor(run({ nationality: 'RU', residence: 'GB' }), 'NATIONALITY').rating, 'RESTRICTED');
  assert.equal(factor(run({ nationality: 'RU', residence: 'AE' }), 'NATIONALITY').rating, 'HIGH');
  assert.match(factor(run({ nationality: 'RU', residence: 'AE' }), 'NATIONALITY').reason, /lives in the UAE/);
  assert.equal(factor(run({ nationality: 'IQ' }), 'NATIONALITY').rating, 'HIGH');
  assert.equal(factor(run({ nationality: 'GB' }), 'NATIONALITY').rating, 'LOW');
});

test('Dual nationality: the highest-risk nationality counts, in either order', () => {
  for (const [a, b] of [['GB', 'RU'], ['RU', 'GB']] as const) {
    const r = run({ nationality: a, secondNationality: b, residence: 'GB' });
    assert.equal(factor(r, 'NATIONALITY').rating, 'RESTRICTED');
    assert.match(factor(r, 'NATIONALITY').reason, /dual nationality/);
  }
  assert.equal(factor(run({ nationality: 'GB', secondNationality: 'IQ' }), 'NATIONALITY').rating, 'HIGH');
  assert.equal(factor(run({ nationality: 'GB', secondNationality: 'FR' }), 'NATIONALITY').rating, 'LOW');
  assert.equal(factor(run({ nationality: 'IQ', secondNationality: 'RU', residence: 'AE' }), 'NATIONALITY').rating, 'HIGH', 'sanctioned + UAE resident = High');
});

test('Residence: sanctioned = Prohibited; high-risk country = High; UAE and others Low', () => {
  const sanctioned = run({ residence: 'SY' });
  assert.equal(factor(sanctioned, 'RESIDENCE').rating, 'PROHIBITED');
  assert.equal(sanctioned.overall, 'PROHIBITED');
  assert.equal(factor(run({ residence: 'KW' }), 'RESIDENCE').rating, 'HIGH');
  assert.equal(factor(run({ residence: 'AE' }), 'RESIDENCE').rating, 'LOW');
  for (const c of ['IR', 'SY', 'SS', 'KP', 'CU', 'RU', 'BY']) assert.equal(run({ residence: c }).overall, 'PROHIBITED', `lives in ${c}`);
});

test('Source of income: salaried Low; self-employed Medium; self-employed from a high-risk country High', () => {
  assert.equal(factor(run({ incomeType: 'salaried' }), 'INCOME_TYPE').rating, 'LOW');
  assert.equal(factor(run({ incomeType: 'self_employed' }), 'INCOME_TYPE').rating, 'MEDIUM');
  assert.equal(run({ incomeType: 'self_employed' }).section1!.rating, 'MEDIUM');
  assert.equal(factor(run({ incomeType: 'self_employed', residence: 'KW' }), 'INCOME_TYPE').rating, 'HIGH', 'lives in a high-risk country');
  assert.equal(factor(run({ incomeType: 'self_employed', nationality: 'LB' }), 'INCOME_TYPE').rating, 'HIGH', 'high-risk nationality');
  assert.equal(factor(run({ incomeType: 'salaried', residence: 'KW' }), 'INCOME_TYPE').rating, 'LOW');
});

test('Section 2 overrides: cash, PEP, adverse news and money to/from a sanctioned country = Restricted; true screening match and living in a sanctioned country = Prohibited', () => {
  for (const key of ['sanctionedFlows', 'pep', 'adverseNews', 'cashUse'] as const) {
    const r = run({ [key]: true });
    assert.equal(r.section2!.rating, 'RESTRICTED', key);
    assert.equal(r.overall, 'RESTRICTED', key);
  }
  const hit = run({ screening: { available: true, trueMatch: true } });
  assert.equal(hit.section2!.rating, 'PROHIBITED');
  assert.equal(hit.overall, 'PROHIBITED');
  assert.equal(run({ pep: true, screening: { available: true, trueMatch: true } }).overall, 'PROHIBITED', 'the higher override wins');
  assert.equal(run({ residence: 'KP' }).section2!.overrides.find((o) => o.key === 'LIVES_IN_SANCTIONED')!.rating, 'PROHIBITED');
  assert.equal(run().section2!.rating, 'LOW');
  assert.equal(run().overall, 'LOW');
});

test('Section 3: Restricted or Prohibited from either section wins; Section 1 High with Section 2 Low or Medium becomes Medium', () => {
  assert.equal(run({ nationality: 'RU', residence: 'GB', pep: true }).overall, 'RESTRICTED');
  assert.equal(run({ nationality: 'RU', residence: 'GB', screening: { available: true, trueMatch: true } }).overall, 'PROHIBITED', 'S1 Restricted + S2 Prohibited = Prohibited');
  const highOnly = run({ residence: 'KW' });
  assert.equal(highOnly.section1!.rating, 'HIGH');
  assert.equal(highOnly.section2!.rating, 'LOW');
  assert.equal(highOnly.overall, 'MEDIUM');
  assert.match(highOnly.steps.join(' '), /becomes Medium/);
  assert.equal(run({ residence: 'KW', pep: true }).overall, 'RESTRICTED', 'an override beats the Section 1 High rule');
  assert.equal(run({ nationality: 'RU', residence: 'AE' }).overall, 'MEDIUM', 'sanctioned nationality living in the UAE: High -> Medium by the same rule');
  assert.equal(run({ incomeType: 'self_employed' }).overall, 'MEDIUM', 'Section 1 Medium, Section 2 Low');
});

test('Incomplete assessments give no overall rating, name what is missing, and show an already-triggered Restricted/Prohibited floor', () => {
  const a = run({ nationality: null, sanctionedFlows: null });
  assert.equal(a.status, 'INCOMPLETE');
  assert.equal(a.overall, null);
  assert.deepEqual(a.missing.map((m) => m.key), ['NATIONALITY', 'SANCTIONED_FLOWS']);
  const floor = assess(base({ residence: 'SY', incomeType: null }), RULES);
  assert.equal(floor.status, 'INCOMPLETE');
  assert.equal(floor.overall, null);
  assert.equal(floor.provisionalFloor, 'PROHIBITED');
  assert.equal(run({ pep: null }).provisionalFloor, null);
});

test('Companies: the salaried / self-employed question does not apply; screening module off does not block a rating but is stated', () => {
  const c = assess(base({ customerType: 'COMPANY', incomeType: null, nationality: 'GB', residence: 'AE' }), RULES);
  assert.equal(c.status, 'COMPLETE');
  assert.equal(c.overall, 'LOW');
  assert.match(c.section1!.factors.find((f) => f.key === 'INCOME_TYPE')!.value, /Not applicable/);
  const off = run({ screening: { available: false, trueMatch: false } });
  assert.equal(off.status, 'COMPLETE');
  const o = off.section2!.overrides.find((x) => x.key === 'SCREENING_TRUE_MATCH')!;
  assert.equal(o.triggered, null);
  assert.match(o.note, /not enabled/);
});
