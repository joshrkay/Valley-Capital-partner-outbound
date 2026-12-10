// The grade of a deal (src/dealgrade.mjs). Invented deals; the two worked examples below are the coordinator's hand figures, and each component's points
// are written out here so the test does not take the module's word for them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadGradeInputs, validateDealGrade, gradeDeal, gradeFromRun, freezeGrade, combineParts, lin, bandOf, axisMaxima, WORDS, PARTS } from '../src/dealgrade.mjs';
import { underwrite, loadUnderwriting, validateUnderwriting, FIXED_RULES } from '../src/underwrite.mjs';
import { gradeHotel, gradeHotelComps, gradeHotelBank, gradeApartments, gradeApartmentsComps, retail, S, OV } from './deal-kit.mjs';

const NOW = '2026-12-10';
const G = loadGradeInputs();
const uw = loadUnderwriting();
const run = (deal, rules = uw) => underwrite({ deal, rules, now: NOW });
const grade = (deal, { comps = null, bank = null, rules = G.rules, underwriting = uw, scoring = G.scoring, over = {} } = {}) =>
  gradeDeal({ deal, result: run(deal, underwriting), comps, compsConfirmed: false, minCount: 5, bank, rules, buybox: G.buybox, scoring, now: NOW, ...over });
const near = (a, b, tol = 0.0005, msg = '') => assert.ok(Math.abs(a - b) <= tol, `${msg} ${a} is not within ${tol} of ${b}`);
const comp = (g, part, id) => g.parts[part].components.find((c) => c.id === id);
const clone = (x) => JSON.parse(JSON.stringify(x));

test('the rule file is valid, every number is a placeholder marked [CONFIRM], nothing is confirmed, and comparable depth is not a component', () => {
  assert.doesNotThrow(() => validateDealGrade(G.rules));
  assert.deepEqual(G.rules.confirmed, []);
  for (const k of ['bands', 'minShare', 'overall', 'place', 'position', 'holder']) assert.match(G.rules[k]._note, /\[CONFIRM\]/, k);
  assert.match(G.rules._note, /PLACEHOLDER \[CONFIRM\]/);
  assert.deepEqual(Object.fromEntries(Object.entries(G.rules.place.components).map(([k, v]) => [k, v.weight])), { occupancy: 25, marketOccupancy: 25, incomeSupport: 20, age: 10, metro: 5, size: 15 });
  assert.ok(!('comparableDepth' in G.rules.place.components));
  assert.ok(!('board' in G.rules), 'the board section waits for the board phase');
  for (const part of PARTS) assert.equal(Object.values(G.rules[part].components).reduce((a, c) => a + c.weight, 0), 100);
  for (const part of PARTS) for (const c of Object.values(G.rules[part].components)) assert.deepEqual(c.appliesTo, ['hospitality', 'multifamily', 'retail']);
  assert.match(G.rulesHash, /^[0-9a-f]{16}$/);
});

test('a bad rule file is refused in plain words: weights not 100, worst equal to best, an unknown confirmed path, a component with no reader, no appliesTo', () => {
  const bad = (mutate, re) => { const r = clone(G.rules); mutate(r); assert.throws(() => validateDealGrade(r), re); };
  bad((r) => { r.place.components.occupancy.weight = 30; }, /the place component weights add up to 105, not 100/);
  bad((r) => { r.position.components.ltv.best = r.position.components.ltv.worst; }, /position\.ltv: worst and best are the same number/);
  bad((r) => { r.place.components.size.best.retail = r.place.components.size.worst.retail; }, /place\.size: worst and best are the same number for retail/);
  bad((r) => { r.confirmed = ['place.nothing']; }, /"place\.nothing" in "confirmed" is not a value in the rule file/);
  bad((r) => { r.place.components.comparableDepth = { weight: 0, worst: 0, best: 20, appliesTo: ['retail'] }; }, /place\.comparableDepth has no reader/);
  bad((r) => { delete r.place.components.age.appliesTo; }, /place\.age must say which property types it applies to/);
  bad((r) => { r.place.components.age.appliesTo = ['office']; }, /place\.age must say which property types/);
  bad((r) => { r.bands.strongFrom = 40; }, /strongFrom must be above fairFrom/);
  bad((r) => { r.minShare.value = 0; }, /minShare/);
  bad((r) => { r.overall.place = 0.5; }, /add up to 1/);
  bad((r) => { r.overall.mustHave = ['board']; }, /mustHave/);
  bad((r) => { r.position.components.lien.points.first = 2; }, /between 0 and 1/);
  bad((r) => { r.holder.axisFullShare = 0; }, /axisFullShare/);
  assert.doesNotThrow(() => validateDealGrade({ ...clone(G.rules), confirmed: ['bands', 'minShare', 'overall', 'holder.axisFullShare', 'place.occupancy', 'position.ltv', 'holder.tier'] }));
});

test('lin: both directions, clamped at both ends, exact at the anchors', () => {
  assert.equal(lin(0.92, 0.6, 0.92), 1);
  assert.equal(lin(0.6, 0.6, 0.92), 0);
  assert.equal(lin(1.5, 0.6, 0.92), 1);
  assert.equal(lin(0.1, 0.6, 0.92), 0);
  near(lin(0.68, 0.6, 0.92), 0.25, 1e-12);
  assert.equal(lin(28, 60, 10), 0.64);
  assert.equal(lin(70, 60, 10), 0, 'older than the worst clamps to 0');
  assert.equal(lin(-9, 60, 6), 1, 'a matured loan clamps to full');
  assert.equal(bandOf(70, G.rules), 'strong');
  assert.equal(bandOf(69.9, G.rules), 'fair');
  assert.equal(bandOf(45, G.rules), 'fair');
  assert.equal(bandOf(44.9, G.rules), 'weak');
});

test('hotel worked example: every component, the three parts, the overall and the confidence shares are the hand figures', () => {
  const g = grade(gradeHotel(), { comps: gradeHotelComps(), bank: gradeHotelBank() });
  // Place: 6.25 + 5.00 + 20 + 6.40 + 5 + 11.667 = 54.317 of 100.
  const place = { occupancy: 6.25, marketOccupancy: 5, incomeSupport: 20, age: 6.4, metro: 5, size: 11.67 };
  for (const [id, pts] of Object.entries(place)) near(comp(g, 'place', id).points, pts, 0.005, id);
  near(comp(g, 'place', 'size').value, 100, 0); near(comp(g, 'place', 'age').value, 28, 0); near(comp(g, 'place', 'marketOccupancy').value, 0.74, 0);
  assert.deepEqual([g.parts.place.earned, g.parts.place.available, g.parts.place.points, g.parts.place.band, g.parts.place.coveragePercent], [54.317, 100, 54.3, 'fair', 100]);
  // Position: 7.35 + 15 + 10 + 23.108 + 10 + 5 + 10 + 10 = 90.458.
  const pos = { ltv: 7.35, dscr: 15, debtYield: 10, bidRoom: 23.11, lien: 10, buyBoxSize: 5, status: 10, maturity: 10 };
  for (const [id, pts] of Object.entries(pos)) near(comp(g, 'position', id).points, pts, 0.005, id);
  assert.deepEqual([g.parts.position.earned, g.parts.position.points, g.parts.position.band], [90.458, 90.5, 'strong']);
  // Holder: distress 18/22.5 x 45 = 36, timing 8.5/12.5 x 30 = 20.4, tier B 0.5 x 25 = 12.5: 68.9.
  assert.deepEqual(['distress', 'timing', 'tier'].map((id) => comp(g, 'holder', id).points), [36, 20.4, 12.5]);
  assert.deepEqual([g.parts.holder.points, g.parts.holder.band], [68.9, 'fair']);
  assert.equal(g.parts.holder.notScored.fit, 12, 'fit is shown, not scored');
  // Overall: 0.30 x 54.317 + 0.45 x 90.458 + 0.25 x 68.9 = 74.226.
  assert.deepEqual([g.overall.points, g.overall.band, g.overall.exact], [74.2, 'strong', 74.226125]);
  assert.deepEqual(g.overall.basis, ['place', 'position', 'holder']);
  // Confidence: place sourced 50 (occupancy, age, size), estimate 5 (the metro was typed), rule 45 (market occupancy, income support); overall 35.25 / 1.5 / 63.25.
  assert.deepEqual(g.parts.place.confidence, { sourced: 50, estimate: 5, imprecise: 0, rule: 45 });
  assert.deepEqual(g.parts.position.confidence, { sourced: 45, estimate: 0, imprecise: 0, rule: 55 });
  assert.deepEqual(g.parts.holder.confidence, { sourced: 0, estimate: 0, imprecise: 0, rule: 100 });
  assert.deepEqual(g.overall.confidence, { sourced: 35.25, estimate: 1.5, imprecise: 0, rule: 63.25 });
  assert.equal(g.provisional, true);
});

test('apartment worked example: market occupancy is missing (4 comparables), place is on 75 percent, the holder does not apply, the overall is over two parts', () => {
  const g = grade(gradeApartments(), { comps: gradeApartmentsComps() });
  const mo = comp(g, 'place', 'marketOccupancy');
  assert.equal(mo.status, 'missing');
  assert.match(mo.missing, /Fewer than 5 comparable properties with a usable occupancy \(4\)/);
  assert.equal(mo.weight, 25);
  assert.ok(mo.inputs.some((i) => /Comparable properties in the group: 4/.test(i.note)), 'the comparables count is shown among the inputs');
  const place = { occupancy: 24.22, incomeSupport: 20, age: 7.6, metro: 5, size: 11.25 };
  for (const [id, pts] of Object.entries(place)) near(comp(g, 'place', id).points, pts, 0.005, id);
  assert.deepEqual([g.parts.place.earned, g.parts.place.available, g.parts.place.total, g.parts.place.coveragePercent, g.parts.place.points, g.parts.place.band], [68.069, 75, 100, 75, 90.8, 'strong']);
  assert.deepEqual(g.parts.place.confidence, { sourced: 73.33, estimate: 0, imprecise: 0, rule: 26.67 });
  assert.deepEqual([g.parts.position.earned, g.parts.position.points, g.parts.position.band], [85.274, 85.3, 'strong']);
  assert.deepEqual(g.parts.position.confidence, { sourced: 35, estimate: 10, imprecise: 0, rule: 55 });
  assert.deepEqual([g.parts.holder.status, g.parts.holder.points, g.parts.holder.coveragePercent], ['not_applicable', null, null]);
  assert.match(g.parts.holder.reason, /Held in a securitised trust\. A special servicer decides, and the bank score does not apply/);
  assert.deepEqual([g.overall.points, g.overall.band, g.overall.exact], [87.5, 'strong', 87.467695]);
  assert.deepEqual(g.overall.basis, ['place', 'position']);
  assert.deepEqual(g.overall.excluded.map((x) => [x.part, x.status]), [['holder', 'not_applicable']]);
  assert.deepEqual(g.overall.confidence, { sourced: 50.33, estimate: 6, imprecise: 0, rule: 43.67 });
  assert.equal(g.overall.coveragePercent, 90, 'the overall rests on 75 percent of place and all of position');
});

test('the figures the grade reads from the calculator: loan to value, coverage, months to maturity and the bids, for both worked examples', () => {
  const h = run(gradeHotel()), a = run(gradeApartments());
  assert.deepEqual([h.position.ltv.ltv, h.position.dscr.dscr, h.position.maturity.monthsToMaturity], [0.855, 1.464915, 6]);
  assert.deepEqual([h.exits.dpo.highestBid, h.exits.modify.highestBid, h.exits.foreclose.highestBid], [8276746.75, 5455471.26, 7624298.47]);
  assert.deepEqual([a.position.ltv.ltv, a.position.dscr.dscr, a.position.maturity.monthsToMaturity], [0.75, 1.207284, -9]);
  assert.deepEqual([a.exits.dpo.highestBid, a.exits.modify.highestBid, a.exits.foreclose.highestBid], [12964791.98, 8884111.02, 11334160.8]);
});

test('a part with coverage below the minimum is "not enough data" with no points, and the overall is too when place or position is', () => {
  const d = gradeHotel();
  delete d.income.occupancy; delete d.property.yearBuilt; delete d.property.size; delete d.property.metro; delete d.property.state; delete d.income.noi;
  const g = grade(d, { comps: null, bank: gradeHotelBank() });
  assert.equal(g.parts.place.status, 'not_enough_data');
  assert.deepEqual([g.parts.place.points, g.parts.place.band, g.parts.place.confidence], [null, null, null]);
  assert.match(g.parts.place.reason, /Only 0 percent of the inputs have data; at least 50 percent are needed/);
  assert.equal(g.overall.status, 'not_enough_data');
  assert.deepEqual([g.overall.points, g.overall.band], [null, null]);
  assert.match(g.overall.reason, /place and position have no grade/);
  // Exactly at the minimum is enough; just under is not.
  const e = gradeHotel(); delete e.income.occupancy; delete e.property.yearBuilt;   // occupancy 25 + age 10 gone, market 25 and metro 5 and size 15 left, income support left = 100 - 35 = 65
  assert.equal(grade(e, { comps: gradeHotelComps() }).parts.place.coveragePercent, 65);
  const f = clone(G.rules); f.minShare.value = 0.65;
  assert.equal(grade(e, { comps: gradeHotelComps(), rules: f }).parts.place.status, 'ok');
  f.minShare.value = 0.66;
  assert.equal(grade(e, { comps: gradeHotelComps(), rules: f }).parts.place.status, 'not_enough_data');
});

test('a missing input is listed with its reason and its weight, and is out of the part\'s available weight, never zero', () => {
  const d = gradeHotel(); delete d.income.occupancy;
  const g = grade(d, { comps: gradeHotelComps(), bank: gradeHotelBank() });
  const c = comp(g, 'place', 'occupancy');
  assert.deepEqual([c.status, c.weight, c.missing], ['missing', 25, 'Occupancy is not on the deal.']);
  assert.equal(c.points, undefined);
  assert.deepEqual([g.parts.place.available, g.parts.place.total, g.parts.place.coveragePercent], [75, 100, 75]);
  // The part's points are over what has data: 29.317 of 75.
  near(g.parts.place.earned, 54.317 - 6.25, 0.0005);
  near(g.parts.place.exact, (54.317 - 6.25) / 75 * 100, 0.001);
});

test('every scored component lists the inputs it read, with path, value, source and date, or a note in the grade\'s own words', () => {
  const g = grade(gradeHotel(), { comps: gradeHotelComps(), bank: gradeHotelBank() });
  for (const part of PARTS) for (const c of g.parts[part].components) {
    assert.equal(c.status, 'scored');
    assert.ok(c.inputs.length >= 1, `${part}.${c.id} lists inputs`);
    for (const i of c.inputs) assert.ok(i.note || (i.path && 'value' in i && i.source && i.asOf && 'rowId' in i), `${part}.${c.id}: ${JSON.stringify(i)}`);
    assert.ok(Number.isFinite(c.points) && Number.isFinite(c.weight) && Number.isFinite(c.fraction));
  }
  assert.deepEqual(comp(g, 'place', 'occupancy').inputs, [{ path: 'income.occupancy', value: 0.68, source: 'broker', asOf: '2026-12-01', rowId: null }]);
  assert.ok(comp(g, 'position', 'bidRoom').inputs.some((i) => /^Share of the total owed figure/.test(i.note ?? '')));
  const noOwed = gradeHotel(); delete noOwed.loan.owed;
  assert.ok(comp(grade(noOwed, { comps: gradeHotelComps() }), 'position', 'bidRoom').inputs.some((i) => /No total owed figure: the unpaid balance was used/.test(i.note ?? '')));
});

test('a component that does not apply to the property type is "not applicable": out of the available weight and out of the coverage sum', () => {
  const rules = clone(G.rules);
  rules.place.components.age.appliesTo = ['hospitality', 'multifamily'];
  const d = retail(); // the U1 retail kit: no year built, so compare with a hotel too
  const hotel = grade(gradeHotel(), { comps: gradeHotelComps(), bank: gradeHotelBank(), rules });
  assert.equal(comp(hotel, 'place', 'age').status, 'scored');
  const shop = gradeHotel(); shop.property.type = 'retail'; shop.property.size = S(40000, { source: 'broker' });
  const g = grade(shop, { comps: gradeHotelComps(), bank: gradeHotelBank(), rules });
  const age = comp(g, 'place', 'age');
  assert.deepEqual([age.status, age.reason], ['not_applicable', 'Does not apply to retail properties.']);
  assert.deepEqual([g.parts.place.total, g.parts.place.available, g.parts.place.coveragePercent], [90, 90, 100], 'its 10 are out of the total and out of the coverage');
  assert.equal(g.parts.place.confidence.sourced + g.parts.place.confidence.estimate + g.parts.place.confidence.rule + g.parts.place.confidence.imprecise, 100);
  assert.ok(d);
});

test('confidence has four shares from the start: sourced, estimate, imprecise (always 0 for now), rule; they add up to 100 in every part and the overall', () => {
  for (const [deal, comps, bank] of [[gradeHotel(), gradeHotelComps(), gradeHotelBank()], [gradeApartments(), gradeApartmentsComps(), null]]) {
    const g = grade(deal, { comps, bank });
    for (const c of [...PARTS.map((p) => g.parts[p].confidence), g.overall.confidence]) {
      if (!c) continue;
      assert.deepEqual(Object.keys(c).sort(), ['estimate', 'imprecise', 'rule', 'sourced']);
      assert.equal(c.imprecise, 0);
      near(c.sourced + c.estimate + c.imprecise + c.rule, 100, 0.011);
    }
  }
});

test('the grade is provisional while any used value is unconfirmed, and not provisional only when every used path, the run, the comparables, the scoring and the bank row are confirmed', () => {
  const d = gradeHotel();
  const g0 = grade(d, { comps: gradeHotelComps(), bank: gradeHotelBank() });
  assert.equal(g0.provisional, true);
  for (const p of ['place.occupancy', 'position.ltv', 'holder.tier', 'bands', 'minShare', 'overall', 'holder.axisFullShare']) assert.ok(g0.provisionalBecause.includes(p), p);
  assert.ok(g0.provisionalBecause.some((x) => /^underwriting: capRate$/.test(x)));
  assert.ok(g0.provisionalBecause.includes('comps: the comparables values are placeholders'));
  assert.ok(g0.provisionalBecause.includes('scoring.json has no calibration note'));
  assert.ok(g0.provisionalBecause.includes('the bank score row is provisional'));
  // Confirm everything it used.
  const r0 = run(d);
  const uwOk = validateUnderwriting({ ...uw, confirmed: [...r0.assumptions.map((a) => a.ruleRef), ...Object.keys(FIXED_RULES)] });
  const used = g0.provisionalBecause.filter((x) => /^(place|position|holder)\.|^(bands|minShare|overall)$/.test(x));
  const rulesOk = validateDealGrade({ ...clone(G.rules), confirmed: used });
  const scoringOk = { ...G.scoring, _calibration: { note: 'confirmed by a backtest' } };
  const g1 = grade(d, { comps: gradeHotelComps(), bank: { ...gradeHotelBank(), provisional: false }, rules: rulesOk, underwriting: uwOk, scoring: scoringOk, over: { compsConfirmed: true } });
  assert.deepEqual(g1.provisionalBecause, []);
  assert.equal(g1.provisional, false);
  assert.deepEqual(g1.parts.place.confidence, { sourced: 95, estimate: 5, imprecise: 0, rule: 0 }, 'only the typed metro is left as an estimate');
  assert.deepEqual(g1.parts.holder.confidence, { sourced: 100, estimate: 0, imprecise: 0, rule: 0 });
});

test('confirming one component\'s path removes exactly that path from provisionalBecause', () => {
  const d = gradeHotel(), args = { comps: gradeHotelComps(), bank: gradeHotelBank() };
  const before = grade(d, args).provisionalBecause;
  const rules = validateDealGrade({ ...clone(G.rules), confirmed: ['position.dscr'] });
  const after = grade(d, { ...args, rules }).provisionalBecause;
  assert.deepEqual(before.filter((x) => !after.includes(x)), ['position.dscr']);
  assert.deepEqual(after.filter((x) => !before.includes(x)), []);
});

test('an override of an assumption moves a run-derived component from the rule file to the principal\'s estimate', () => {
  const d = gradeHotel(); d.overrides = { capRate: OV(0.1) };
  const r = run(d);
  const uwOk = validateUnderwriting({ ...uw, confirmed: [...r.assumptions.filter((a) => !a.override).map((a) => a.ruleRef), ...Object.keys(FIXED_RULES)] });
  assert.equal(run(d, uwOk).provisional, false);
  const g = grade(d, { comps: gradeHotelComps(), bank: gradeHotelBank(), underwriting: uwOk });
  for (const id of ['ltv', 'dscr', 'bidRoom']) assert.equal(comp(g, 'position', id).basis, 'estimate', id);
  assert.equal(comp(g, 'place', 'incomeSupport').basis, 'estimate');
  assert.equal(comp(g, 'position', 'lien').basis, 'sourced', 'a direct input is not made an estimate by an override');
  const plain = gradeHotel();
  const g2 = grade(plain, { comps: gradeHotelComps(), bank: gradeHotelBank(), underwriting: validateUnderwriting({ ...uw, confirmed: [...run(plain).assumptions.map((a) => a.ruleRef), ...Object.keys(FIXED_RULES)] }) });
  assert.equal(comp(g2, 'position', 'ltv').basis, 'sourced');
  // A principal's estimate among a component's own inputs does too.
  const e = gradeHotel(); e.income.occupancy = S(0.68, { source: 'principal_estimate' });
  assert.equal(comp(grade(e, { comps: gradeHotelComps() }), 'place', 'occupancy').basis, 'estimate');
});

test('comparables-based components are rule until the three comparables values are confirmed; bank components until the scoring has a calibration note and the row is final', () => {
  const d = gradeHotel(), bank = { ...gradeHotelBank(), provisional: false };
  assert.equal(comp(grade(d, { comps: gradeHotelComps(), bank }), 'place', 'marketOccupancy').basis, 'rule');
  assert.equal(comp(grade(d, { comps: gradeHotelComps(), bank, over: { compsConfirmed: true } }), 'place', 'marketOccupancy').basis, 'sourced');
  assert.equal(comp(grade(d, { comps: gradeHotelComps(), bank }), 'holder', 'tier').basis, 'rule', 'no calibration note');
  const cal = { ...G.scoring, _calibration: { note: 'x' } };
  assert.equal(comp(grade(d, { comps: gradeHotelComps(), bank, scoring: cal }), 'holder', 'tier').basis, 'sourced');
  assert.equal(comp(grade(d, { comps: gradeHotelComps(), bank: gradeHotelBank(), scoring: cal }), 'holder', 'tier').basis, 'rule', 'a provisional bank row');
});

test('the holder: a trust, "other", no certificate, no stored row and a failed read each say so; holderKind is read, and a CMBS start without one is a trust', () => {
  const hold = (mutate, o = {}) => { const d = gradeHotel(); mutate(d); return grade(d, { comps: gradeHotelComps(), bank: gradeHotelBank(), ...o }).parts.holder; };
  assert.equal(hold((d) => { d.loan.holderKind = 'trust'; }).status, 'not_applicable');
  assert.match(hold((d) => { d.loan.holderKind = 'other'; }).reason, /neither a bank nor a securitised trust/);
  assert.equal(hold((d) => { delete d.loan.holderKind; d.startedFrom = { kind: 'cmbs', rowId: 'cmbs:1:1' }; }).status, 'not_applicable', 'derived from where the deal was started');
  assert.equal(hold((d) => { delete d.loan.holderKind; d.startedFrom = { kind: 'county', rowId: 'x:1' }; }).status, 'ok', 'a county start is not a trust');
  assert.equal(hold((d) => { d.loan.holderKind = 'bank'; d.startedFrom = { kind: 'cmbs', rowId: 'cmbs:1:1' }; }).status, 'ok', 'what the principal said wins');
  const none = hold((d) => { delete d.loan.fdicCert; });
  assert.deepEqual([none.status, none.points, none.coveragePercent], ['not_enough_data', null, 0]);
  assert.match(none.reason, /names no bank/);
  assert.match(hold(() => {}, { bank: null }).reason, /No stored bank score was found/);
  assert.match(hold(() => {}, { bank: null, over: { bankError: true } }).reason, /could not be read just now/);
  // Not enough data in the holder leaves the overall on place and position, and says why.
  const g = grade(gradeHotel(), { comps: gradeHotelComps(), bank: null });
  assert.equal(g.overall.status, 'ok');
  assert.deepEqual(g.overall.basis, ['place', 'position']);
  assert.equal(g.overall.excluded[0].part, 'holder');
  assert.equal(g.overall.coveragePercent, 75, 'a holder with no data takes a quarter off the overall\'s coverage');
});

test('the holder ignores the fit axis; a bank outside the filters has no priority and a flag', () => {
  const a = grade(gradeHotel(), { comps: gradeHotelComps(), bank: gradeHotelBank() }).parts.holder;
  const b = grade(gradeHotel(), { comps: gradeHotelComps(), bank: { ...gradeHotelBank(), fit: 29 } }).parts.holder;
  assert.deepEqual([b.points, b.notScored.fit], [a.points, 29]);
  const f = grade(gradeHotel(), { comps: gradeHotelComps(), bank: { ...gradeHotelBank(), tier: 'A', filtered: true } }).parts.holder;
  assert.equal(comp({ parts: { holder: f } }, 'holder', 'tier').value, 'none');
  assert.equal(comp({ parts: { holder: f } }, 'holder', 'tier').points, 0);
  assert.equal(f.flag, 'Outside the bank filters.');
  assert.deepEqual(axisMaxima(G.scoring), { distress: 45, fit: 30, timing: 25 });
});

test('words only: bands are strong, fair or weak and never a letter; nothing reads as advice', () => {
  const grades = [grade(gradeHotel(), { comps: gradeHotelComps(), bank: gradeHotelBank() }), grade(gradeApartments(), { comps: gradeApartmentsComps() })];
  for (const g of grades) {
    for (const p of PARTS) assert.ok([null, 'strong', 'fair', 'weak'].includes(g.parts[p].band), `${p}: ${g.parts[p].band}`);
    assert.ok(['strong', 'fair', 'weak'].includes(g.overall.band));
    const text = JSON.stringify(g).replace(/"tier":"[AB]"/g, '"tier":"x"').replace(/"value":"[AB]"/g, '"value":"x"');
    assert.doesNotMatch(text, /recommend|should bid|good deal|bid on this|\bbuy (it|this|now)\b/i);
    assert.doesNotMatch(text, /"band":"[A-F]"/);
  }
  assert.equal(WORDS.grade, 'Grade under these assumptions. Not advice.');
  assert.doesNotMatch(JSON.stringify(WORDS), /recommend|should bid|good deal|bid on this|\bbuy (it|this|now)\b/i);
  assert.match(readFileSync(new URL('../dealgrade.json', import.meta.url), 'utf8'), /Not advice/);
});

test('purity: the same inputs give the same grade, nothing is changed in what it is given, and the module imports only the deal field rules and node: modules', () => {
  const args = { deal: gradeHotel(), comps: gradeHotelComps(), bank: gradeHotelBank() };
  const frozen = (o) => { Object.values(o).forEach((v) => { if (v && typeof v === 'object') frozen(v); }); return Object.freeze(o); };
  const deal = frozen(args.deal), comps = frozen(args.comps), bank = frozen(args.bank), result = frozen(run(args.deal)), rules = frozen(clone(G.rules)), buybox = frozen(clone(G.buybox)), scoring = frozen(clone(G.scoring));
  const a = gradeDeal({ deal, result, comps, bank, rules, buybox, scoring, now: NOW });
  const b = gradeDeal({ deal, result, comps, bank, rules, buybox, scoring, now: NOW });
  assert.deepEqual(a, b);
  assert.throws(() => gradeDeal({ deal, result, rules, buybox, scoring, now: 'today' }), /today's date/);
  const text = readFileSync(new URL('../src/dealgrade.mjs', import.meta.url), 'utf8');
  for (const m of text.matchAll(/^import .* from '([^']+)';/gm)) assert.ok(m[1].startsWith('node:') || m[1] === './dealfields.mjs', m[1]);
});

test('a saved run freezes the place and position parts with the rule file\'s hash and says the holder is live; the frozen grade holds no name, street or city', () => {
  const d = gradeHotel();
  const r = run(d);
  const fz = freezeGrade({ deal: d, result: r, comps: gradeHotelComps(), compsConfirmed: false, minCount: 5, rules: G.rules, buybox: G.buybox, scoring: G.scoring, now: NOW, rulesHash: G.rulesHash });
  assert.deepEqual(Object.keys(fz).sort(), ['asOf', 'holder', 'place', 'position', 'provisional', 'provisionalBecause', 'rulesHash', 'schema']);
  assert.deepEqual([fz.holder, fz.rulesHash, fz.provisional, fz.place.points, fz.position.points], ['live', G.rulesHash, true, 54.3, 90.5]);
  const text = JSON.stringify(fz);
  for (const leak of ['Zephyr', '100 Example Street', 'Testville', 'Example', 'fdic']) assert.ok(!text.includes(leak), `the frozen grade holds "${leak}"`);
  // The run page: frozen place and position, the holder read live now, the overall from the three.
  const live = gradeFromRun({ frozen: fz, deal: d, rules: G.rules, buybox: G.buybox, scoring: G.scoring, bank: gradeHotelBank(), now: NOW });
  assert.deepEqual([live.parts.place.points, live.parts.position.points, live.parts.holder.points, live.overall.points, live.fromRun], [54.3, 90.5, 68.9, 74.2, true]);
  const changed = gradeFromRun({ frozen: fz, deal: d, rules: G.rules, buybox: G.buybox, scoring: G.scoring, bank: { ...gradeHotelBank(), distress: 0, timing: 0, tier: null }, now: NOW });
  assert.deepEqual([changed.parts.place.points, changed.parts.holder.points], [54.3, 0], 'the holder moves with the bank score; the frozen parts do not');
  assert.equal(gradeFromRun({ frozen: fz, deal: d, rules: G.rules, buybox: G.buybox, scoring: G.scoring, bank: null, now: NOW }).parts.holder.status, 'not_enough_data');
  assert.equal(combineParts({ place: fz.place, position: fz.position, holder: { status: 'not_applicable' } }, G.rules).basis.length, 2);
});
