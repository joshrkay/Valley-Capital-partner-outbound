// The three area components of the place part (src/dealgrade.mjs, area.json, docs/area.md): the two worked examples to the digits, applicability, the
// "not loaded" state that leaves every grade as it was, the imprecise share, a principal's estimate of the ZIP, provisional marks, and saved runs. Invented
// deals and invented Census figures only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadGradeInputs, gradeDeal, gradeFromRun, freezeGrade, validateDealGrade, gradeRulesHash } from '../src/dealgrade.mjs';
import { loadAreaRules, areaFor, STATE_PATH } from '../src/area.mjs';
import { underwrite, loadUnderwriting } from '../src/underwrite.mjs';
import { gradeHotel, gradeHotelComps, gradeHotelBank, gradeApartments, gradeApartmentsComps, S } from './deal-kit.mjs';

const NOW = '2026-12-10';
const G = loadGradeInputs();
const uw = loadUnderwriting();
const areaRules = loadAreaRules();
const metros = JSON.parse(readFileSync(new URL('../metros.json', import.meta.url), 'utf8')).metros;
const clone = (x) => JSON.parse(JSON.stringify(x));
const near = (a, b, tol = 0.0005, msg = '') => assert.ok(Math.abs(a - b) <= tol, `${msg} ${a} is not within ${tol} of ${b}`);
const comp = (g, id) => g.parts.place.components.find((c) => c.id === id);
const grade = (deal, { comps = null, bank = null, area = null, rules = G.rules } = {}) => gradeDeal({ deal, result: underwrite({ deal, rules: uw, now: NOW }), comps, compsConfirmed: false, minCount: 5, bank, area, rules, buybox: G.buybox, scoring: G.scoring, now: NOW });

// The stored world of the worked examples. The populations, incomes and job counts are round test figures, not Census figures.
const docs = new Map();
docs.set(STATE_PATH, { schema: 1, acs5: { vintage: 2024, period: '2020-2024', complete: true, pulledOn: '2026-12-12' }, cbp: { vintage: 2023, complete: true, pulledOn: '2026-12-12' } });
docs.set('area/acs/county/48.json', { vintage: 2024, geos: { '48453': { B01003_001: [1330000, 0], B19013_001: [85000, 1200] } } });
docs.set('area/cbp/county/48.json', { vintage: 2023, geos: { '48453': { '00': { estab: [41200, null], emp: [600000, null], pay: [1, null], empNoise: 'G' } } } });
docs.set('area/acs/county/08.json', { vintage: 2024, geos: { '08031': { B01003_001: [715000, 0], B19013_001: [85000, 1200] } } });
docs.set('area/cbp/county/08.json', { vintage: 2023, geos: { '08031': { '00': { estab: [1, null], emp: [360000, null], pay: [1, null], empNoise: 'G' } } } });
docs.set('area/acs/zcta/802.json', { vintage: 2024, geos: { '80202': { B25004_002: [310, 130], B25004_003: [60, 41], B25003_003: [6200, 410], B19013_001: [72000, 9000] } } });
const read = (p) => docs.get(p) ?? null;
const areaOf = (loc) => areaFor(loc, read, areaRules, metros, { now: NOW });
const hotel = (o = {}) => { const d = gradeHotel(); d.property.zip = S('78701', { source: 'broker' }); d.property.county = S('48453', { source: 'public_record' }); Object.assign(d.property, o); return d; };
const apartments = (o = {}) => { const d = gradeApartments(); d.property.zip = S('80202', { source: 'cmbs_filing', rowId: 'cmbs:1234567:7' }); d.property.county = S('08031', { source: 'cmbs_filing', rowId: 'cmbs:1234567:7' }); Object.assign(d.property, o); return d; };

test('area not loaded: every place grade is exactly what it was, and the three components say so', () => {
  const g = grade(hotel(), { comps: gradeHotelComps(), bank: gradeHotelBank() });
  assert.equal(g.parts.place.exact, 54.316667);
  assert.deepEqual([g.parts.place.points, g.parts.place.band, g.parts.place.coveragePercent], [54.3, 'fair', 100]);
  assert.deepEqual([g.parts.position.points, g.parts.holder.points, g.overall.points, g.overall.exact], [90.5, 68.9, 74.2, 74.226125]);
  for (const id of ['areaRentalTightness', 'areaIncome', 'areaJobBase']) assert.equal(comp(g, id).status, 'not_applicable');
  assert.equal(comp(g, 'areaJobBase').reason, 'Area facts are not loaded.');
  assert.deepEqual(g.parts.place.confidence, { sourced: 50, estimate: 5, imprecise: 0, rule: 45 });
  assert.deepEqual(g.overall.confidence, { sourced: 35.25, estimate: 1.5, imprecise: 0, rule: 63.25 });
  const a = grade(apartments(), { comps: gradeApartmentsComps() });
  assert.equal(a.parts.place.exact, 90.758333);
  assert.deepEqual([a.parts.place.points, a.parts.place.coveragePercent, a.overall.points, a.overall.coveragePercent], [90.8, 75, 87.5, 90]);
});

test('hotel with area loaded: the six components plus the job base, 55.9 fair on full coverage, overall 74.7 strong, the confidence shares over 80', () => {
  const g = grade(hotel(), { comps: gradeHotelComps(), bank: gradeHotelBank(), area: areaOf({ zip: '78701', county: '48453' }) });
  const jb = comp(g, 'areaJobBase');
  assert.equal(jb.status, 'scored');
  near(jb.value, 600000 / 1330000, 1e-9); near(jb.fraction, 0.670426, 1e-6); near(jb.points, 6.70, 0.005); assert.equal(jb.basis, 'sourced');
  assert.deepEqual(['areaRentalTightness', 'areaIncome'].map((id) => comp(g, id).status), ['not_applicable', 'not_applicable'], 'a hotel has neither');
  assert.equal(comp(g, 'areaIncome').reason, 'Does not apply to hotel properties.');
  const p = g.parts.place;
  near(p.earned, 44.726, 0.0005); assert.deepEqual([p.available, p.total, p.coveragePercent], [80, 80, 100]);
  near(p.exact, 55.907, 0.001); assert.deepEqual([p.points, p.band], [55.9, 'fair']);
  near(g.overall.exact, 74.703, 0.001); assert.deepEqual([g.overall.points, g.overall.band], [74.7, 'strong']);
  near(p.confidence.sourced, 56.25, 0.011); near(p.confidence.estimate, 4.375, 0.011); near(p.confidence.rule, 39.375, 0.011); assert.equal(p.confidence.imprecise, 0);
  assert.equal(p.confidence.sourced + p.confidence.estimate + p.confidence.rule, 100);
});

test('apartments with area loaded: tightness (a wide margin, so imprecise), income and jobs; 84.8 strong on 83 percent of inputs; overall 85.1 over two parts', () => {
  const a = areaOf({ zip: '80202', county: '08031' });
  const g = grade(apartments(), { comps: gradeApartmentsComps(), area: a });
  const rt = comp(g, 'areaRentalTightness'), inc = comp(g, 'areaIncome'), jb = comp(g, 'areaJobBase');
  near(rt.value, 0.047184, 1e-6); near(rt.points, 10.563168, 0.005); assert.equal(rt.basis, 'imprecise');
  near(inc.value, 0.847059, 1e-6); near(inc.points, 3.29412, 0.005); assert.equal(inc.basis, 'sourced');
  near(jb.value, 0.503497, 1e-6); near(jb.points, 8.44988, 0.005); assert.equal(jb.basis, 'sourced');
  assert.equal(comp(g, 'marketOccupancy').status, 'missing');
  assert.ok(rt.inputs.some((i) => /a wide margin/.test(i.note ?? '')) && rt.inputs.some((i) => i.path === 'property.zip'));
  const p = g.parts.place;
  near(p.earned, 69.955, 0.0005); assert.deepEqual([p.available, p.total, p.coverage], [82.5, 100, 0.825]);
  near(p.exact, 84.794, 0.001); assert.deepEqual([p.points, p.band, p.coveragePercent], [84.8, 'strong', 83]);
  near(g.overall.exact, 85.082, 0.001); assert.deepEqual([g.overall.points, g.overall.band, g.overall.coveragePercent], [85.1, 'strong', 93]);
  near(p.confidence.sourced, 68.48, 0.011); near(p.confidence.rule, 16.97, 0.011); near(p.confidence.imprecise, 14.55, 0.011); assert.equal(p.confidence.estimate, 0);
  assert.equal(p.confidence.sourced + p.confidence.rule + p.confidence.imprecise, 100);
  assert.deepEqual(g.overall.excluded.map((x) => x.part), ['holder']);
});

test('a missing ZIP or county is missing with its reason and weight, a ZIP outside the stored states says so, and a ZIP the Census has no area for too; none is read as zero', () => {
  const noZip = hotel(); delete noZip.property.zip;
  const apt = (loc, mutate) => { const d = apartments(); mutate?.(d); return grade(d, { comps: gradeApartmentsComps(), area: areaOf(loc) }); };
  const g1 = apt({ zip: null, county: '08031' }, (d) => delete d.property.zip);
  assert.deepEqual([comp(g1, 'areaRentalTightness').status, comp(g1, 'areaRentalTightness').missing, comp(g1, 'areaRentalTightness').weight], ['missing', 'No ZIP code recorded for this deal.', 12]);
  assert.equal(comp(g1, 'areaIncome').status, 'missing');
  assert.equal(comp(g1, 'areaJobBase').status, 'scored', 'the county figure does not need the ZIP');
  const g2 = apt({ zip: '80202', county: null }, (d) => delete d.property.county);
  assert.equal(comp(g2, 'areaJobBase').missing, 'No county recorded for this deal.');
  assert.equal(comp(g2, 'areaRentalTightness').status, 'scored');
  const g3 = apt({ zip: '10001', county: '08031' }, (d) => { d.property.zip = S('10001'); });
  assert.equal(comp(g3, 'areaRentalTightness').missing, 'ZIP areas are stored only for AZ, CA, CO, NV and TX.');
  const g4 = apt({ zip: '80299', county: '08031' }, (d) => { d.property.zip = S('80299'); });
  assert.match(comp(g4, 'areaRentalTightness').missing, /not a Census ZIP area/);
  for (const g of [g1, g2, g3, g4]) { assert.ok(g.parts.place.points > 0); assert.ok(g.parts.place.coverage < 0.825 + 1e-9 || comp(g, 'areaRentalTightness').status === 'scored'); assert.ok(g.parts.place.components.every((c) => c.status !== 'scored' || c.points >= 0)); }
  // A margin as large as the figure: missing; a wide one: counts as imprecise. Judged by this rule file's own copy.
  const wide = clone(G.rules); wide.areaMargins.wideFrom = 0.5;
  assert.equal(comp(grade(apartments(), { comps: gradeApartmentsComps(), area: areaOf({ zip: '80202', county: '08031' }), rules: wide }), 'areaRentalTightness').basis, 'sourced', 'under the other threshold it is no longer wide');
  const strict = clone(G.rules); strict.areaMargins.unusableFrom = 0.3; strict.areaMargins.wideFrom = 0.2;
  const sg = grade(apartments(), { comps: gradeApartmentsComps(), area: areaOf({ zip: '80202', county: '08031' }), rules: strict });
  assert.equal(comp(sg, 'areaRentalTightness').status, 'missing');
  assert.match(comp(sg, 'areaRentalTightness').missing, /the smaller of the two, 33 percent, is at or above the 30 percent limit/);
  void noZip;
});

test('a principal\'s estimate of where the property is makes the area basis "estimate", and a wide margin on top is still "estimate" (the weaker)', () => {
  const d = apartments(); d.property.zip = S('80202'); d.property.county = S('08031');
  const g = grade(d, { comps: gradeApartmentsComps(), area: areaOf({ zip: '80202', county: '08031' }) });
  assert.equal(comp(g, 'areaRentalTightness').basis, 'estimate');
  assert.equal(comp(g, 'areaIncome').basis, 'estimate');
  assert.equal(comp(g, 'areaJobBase').basis, 'estimate');
  assert.equal(g.parts.place.confidence.imprecise, 0);
});

test('area components in the grade are provisional until confirmed, and areaMargins is a confirmable value that counts as used', () => {
  const g = grade(hotel(), { comps: gradeHotelComps(), bank: gradeHotelBank(), area: areaOf({ zip: '78701', county: '48453' }) });
  assert.ok(g.provisionalBecause.includes('place.areaJobBase') && g.provisionalBecause.includes('areaMargins'));
  const none = grade(hotel(), { comps: gradeHotelComps(), bank: gradeHotelBank() });
  assert.ok(!none.provisionalBecause.includes('areaMargins') && !none.provisionalBecause.some((x) => /area/.test(x)), 'nothing area was used');
  const confirmed = { ...clone(G.rules), confirmed: ['place.areaJobBase', 'areaMargins'] };
  assert.doesNotThrow(() => validateDealGrade(confirmed));
  const g2 = grade(hotel(), { comps: gradeHotelComps(), bank: gradeHotelBank(), area: areaOf({ zip: '78701', county: '48453' }), rules: confirmed });
  assert.ok(!g2.provisionalBecause.includes('place.areaJobBase') && !g2.provisionalBecause.includes('areaMargins'));
  assert.throws(() => validateDealGrade({ ...clone(G.rules), confirmed: ['place.areaNothing'] }), /not a value in the rule file/);
});

test('the rule hash changed with the components and weights, covers the area thresholds, and a run saved under the old rules reads "rules changed"', () => {
  assert.notEqual(G.rulesHash, 'ec9a85038b3bbbe0', 'the weights and components changed, so the hash did');
  assert.match(G.rulesHash, /^[0-9a-f]{16}$/);
  const other = clone(G.rules); other.areaMargins.wideFrom = 0.25;
  assert.notEqual(gradeRulesHash(other), G.rulesHash, 'the thresholds decide a grade');
  const noted = clone(G.rules); noted.areaMargins._note = 'x'; noted.place.components.areaIncome._note = 'y';
  assert.equal(gradeRulesHash(noted), G.rulesHash, 'notes are not in it');
  // A saved run: frozen without area facts, and saying so; under the old hash it is "rules changed" and has no overall.
  const d = hotel();
  const fz = freezeGrade({ deal: d, result: underwrite({ deal: d, rules: uw, now: NOW }), comps: gradeHotelComps(), rules: G.rules, buybox: G.buybox, scoring: G.scoring, now: NOW, rulesHash: G.rulesHash, area: areaOf({ zip: '78701', county: '48453' }) });
  assert.equal(fz.area, 'not_included');
  assert.equal(fz.place.components.find((c) => c.id === 'areaJobBase').status, 'not_applicable', 'area facts are not frozen into a run, even when handed in');
  near(fz.place.exact, 54.316667, 1e-6);
  const same = gradeFromRun({ frozen: fz, deal: d, rules: G.rules, buybox: G.buybox, scoring: G.scoring, bank: gradeHotelBank(), now: NOW, rulesHash: G.rulesHash });
  assert.equal(same.rulesChanged, false);
  const old = gradeFromRun({ frozen: { ...fz, rulesHash: 'ec9a85038b3bbbe0' }, deal: d, rules: G.rules, buybox: G.buybox, scoring: G.scoring, bank: gradeHotelBank(), now: NOW, rulesHash: G.rulesHash });
  assert.deepEqual([old.rulesChanged, old.overall], [true, null]);
});
