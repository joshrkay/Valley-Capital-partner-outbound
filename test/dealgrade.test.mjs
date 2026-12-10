// The grade of a deal (src/dealgrade.mjs). Invented deals; the two worked examples below are the coordinator's hand figures, and each component's points
// are written out here so the test does not take the module's word for them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadGradeInputs, validateDealGrade, gradeDeal, gradeFromRun, freezeGrade, combineParts, certKey, roundShares, lin, bandOf, axisMaxima, WORDS, PARTS } from '../src/dealgrade.mjs';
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
  assert.deepEqual(Object.fromEntries(Object.entries(G.rules.place.components).map(([k, v]) => [k, v.weight])), { occupancy: 17.5, marketOccupancy: 17.5, incomeSupport: 14, age: 7, metro: 3.5, size: 10.5, areaRentalTightness: 12, areaIncome: 8, areaJobBase: 10 });
  assert.ok(!('comparableDepth' in G.rules.place.components));
  assert.deepEqual(Object.keys(G.rules.board.checks), ['underwrittenNeedsRun', 'wonLostFromBidOnly', 'bidOnProvisionalRun', 'bidWithIncompleteGrade', 'underwrittenStale']); assert.match(G.rules.board._note, /\[CONFIRM\]/);
  for (const part of PARTS) assert.equal(Object.values(G.rules[part].components).reduce((a, c) => a + c.weight, 0), 100);
  const AREA_APPLIES = { areaRentalTightness: ['multifamily'], areaIncome: ['multifamily', 'retail'] };
  for (const part of PARTS) for (const [id, c] of Object.entries(G.rules[part].components)) assert.deepEqual(c.appliesTo, AREA_APPLIES[id] ?? ['hospitality', 'multifamily', 'retail'], id);
  assert.deepEqual(G.rules.areaMargins.wideFrom < G.rules.areaMargins.unusableFrom, true);
  assert.match(G.rulesHash, /^[0-9a-f]{16}$/);
});

test('a bad rule file is refused in plain words: weights not 100, worst equal to best, an unknown confirmed path, a component with no reader, no appliesTo', () => {
  const bad = (mutate, re) => { const r = clone(G.rules); mutate(r); assert.throws(() => validateDealGrade(r), re); };
  bad((r) => { r.place.components.occupancy.weight = 22.5; }, /the place component weights add up to 105, not 100/);
  bad((r) => { r.areaMargins.wideFrom = 2; }, /areaMargins/);
  bad((r) => { delete r.areaMargins; }, /areaMargins/);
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
  // Place, with no area facts loaded (the three area components do not apply): 4.375 + 3.5 + 14 + 4.48 + 3.5 + 8.167 = 38.022 of 70, which is 54.317 of 100.
  const place = { occupancy: 4.38, marketOccupancy: 3.5, incomeSupport: 14, age: 4.48, metro: 3.5, size: 8.17 };
  for (const [id, pts] of Object.entries(place)) near(comp(g, 'place', id).points, pts, 0.005, id);
  near(comp(g, 'place', 'size').value, 100, 0); near(comp(g, 'place', 'age').value, 28, 0); near(comp(g, 'place', 'marketOccupancy').value, 0.74, 0);
  assert.deepEqual([g.parts.place.earned, g.parts.place.available, g.parts.place.points, g.parts.place.band, g.parts.place.coveragePercent], [38.022, 70, 54.3, 'fair', 100]);
  assert.equal(g.parts.place.exact, 54.316667, 'the same figure as before the area components existed');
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
  assert.equal(mo.weight, 17.5);
  assert.ok(mo.inputs.some((i) => /Comparable properties in the group: 4/.test(i.note)), 'the comparables count is shown among the inputs');
  const place = { occupancy: 16.95, incomeSupport: 14, age: 5.32, metro: 3.5, size: 7.88 };
  for (const [id, pts] of Object.entries(place)) near(comp(g, 'place', id).points, pts, 0.005, id);
  assert.deepEqual([g.parts.place.earned, g.parts.place.available, g.parts.place.total, g.parts.place.coveragePercent, g.parts.place.points, g.parts.place.band], [47.648, 52.5, 70, 75, 90.8, 'strong']);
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
  assert.deepEqual([c.status, c.weight, c.missing], ['missing', 17.5, 'Occupancy is not on the deal.']);
  assert.equal(c.points, undefined);
  assert.deepEqual([g.parts.place.available, g.parts.place.total, g.parts.place.coveragePercent], [52.5, 70, 75]);
  // The part's points are over what has data: 33.647 of 52.5.
  near(g.parts.place.earned, 38.0217 - 4.375, 0.0005);
  near(g.parts.place.exact, (54.317 - 6.25) / 75 * 100, 0.001);
});

test('every scored component lists the inputs it read, with path, value, source and date, or a note in the grade\'s own words', () => {
  const g = grade(gradeHotel(), { comps: gradeHotelComps(), bank: gradeHotelBank() });
  for (const part of PARTS) for (const c of g.parts[part].components) {
    if (c.status === 'not_applicable') { assert.match(c.reason, /^(Area facts are not loaded\.|Does not apply to )/); continue; }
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
  assert.deepEqual([g.parts.place.total, g.parts.place.available, g.parts.place.coveragePercent], [63, 63, 100], 'its 7 are out of the total and out of the coverage');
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
  assert.match(hold((d) => { d.loan.holderKind = 'other'; }).reason, /The bank score covers banks only, so a holder that is not a bank cannot be graded on it/);
  assert.equal(hold((d) => { delete d.loan.holderKind; d.startedFrom = { kind: 'cmbs', rowId: 'cmbs:1:1' }; }).status, 'not_applicable', 'derived from where the deal was started');
  assert.equal(hold((d) => { delete d.loan.holderKind; d.startedFrom = { kind: 'county', rowId: 'x:1' }; }).status, 'ok', 'a county start is not a trust');
  assert.equal(hold((d) => { d.loan.holderKind = 'bank'; d.startedFrom = { kind: 'cmbs', rowId: 'cmbs:1:1' }; }).status, 'ok', 'what the principal said wins');
  const none = hold((d) => { delete d.loan.fdicCert; });
  assert.deepEqual([none.status, none.points, none.coveragePercent], ['not_enough_data', null, 0]);
  assert.match(none.reason, /names no bank/);
  assert.match(hold(() => {}, { bank: null }).reason, /No stored bank score was found/);
  assert.match(hold(() => {}, { bank: null, over: { bankError: true } }).reason, /^The bank score could not be read\.$/);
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
  for (const m of text.matchAll(/^import .* from '([^']+)';/gm)) assert.ok(m[1].startsWith('node:') || ['./dealfields.mjs', './dealstages.mjs'].includes(m[1]), m[1]);
});

test('a saved run freezes the place and position parts with the rule file\'s hash and says the holder is live; the frozen grade holds no name, street or city', () => {
  const d = gradeHotel();
  const r = run(d);
  const fz = freezeGrade({ deal: d, result: r, comps: gradeHotelComps(), compsConfirmed: false, minCount: 5, rules: G.rules, buybox: G.buybox, scoring: G.scoring, now: NOW, rulesHash: G.rulesHash });
  assert.deepEqual(Object.keys(fz).sort(), ['area', 'asOf', 'holder', 'place', 'position', 'provisional', 'provisionalBecause', 'rulesHash', 'schema']);
  assert.equal(fz.area, 'not_included', 'a saved run says its place grade has no area facts');
  assert.deepEqual([fz.holder, fz.rulesHash, fz.provisional, fz.place.points, fz.position.points], ['live', G.rulesHash, true, 54.3, 90.5]);
  const text = JSON.stringify(fz);
  for (const leak of ['Zephyr', '100 Example Street', 'Testville', 'Example', 'fdic']) assert.ok(!text.includes(leak), `the frozen grade holds "${leak}"`);
  // The run page: frozen place and position, the holder read live now, the overall from the three.
  const live = gradeFromRun({ frozen: fz, deal: d, rules: G.rules, buybox: G.buybox, scoring: G.scoring, bank: gradeHotelBank(), now: NOW, rulesHash: G.rulesHash });
  assert.deepEqual([live.parts.place.points, live.parts.position.points, live.parts.holder.points, live.overall.points, live.fromRun], [54.3, 90.5, 68.9, 74.2, true]);
  const changed = gradeFromRun({ frozen: fz, deal: d, rules: G.rules, buybox: G.buybox, scoring: G.scoring, bank: { ...gradeHotelBank(), distress: 0, timing: 0, tier: null }, now: NOW, rulesHash: G.rulesHash });
  assert.deepEqual([changed.parts.place.points, changed.parts.holder.points], [54.3, 0], 'the holder moves with the bank score; the frozen parts do not');
  assert.equal(gradeFromRun({ frozen: fz, deal: d, rules: G.rules, buybox: G.buybox, scoring: G.scoring, bank: null, now: NOW, rulesHash: G.rulesHash }).parts.holder.status, 'not_enough_data');
  assert.equal(combineParts({ place: fz.place, position: fz.position, holder: { status: 'not_applicable' } }, G.rules).basis.length, 2);
});

// ---- Fix round 1 ---------------------------------------------------------------------------------------------------------------------------------------------
const walkNumbers = (x, path, out) => { if (typeof x === 'number') out.push([path, x]); else if (Array.isArray(x)) x.forEach((v, i) => walkNumbers(v, `${path}[${i}]`, out)); else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) walkNumbers(v, `${path}.${k}`, out); return out; };
const sparse = () => ({ ...clone(gradeHotel()), id: 'deal-3d4e5f6a7b', property: { type: 'retail', state: 'AZ', metro: '38060' }, loan: {}, income: {}, startedFrom: null });

test('a deal where every part reads "not enough data" counts the minimum-share rule as used, so it is provisional, and never claims confirmed values', () => {
  const g = grade(sparse());
  assert.deepEqual(PARTS.map((p) => g.parts[p].status), ['not_enough_data', 'not_enough_data', 'not_enough_data']);
  assert.equal(g.graded, false);
  assert.equal(g.provisional, true);
  assert.deepEqual(g.provisionalBecause, ['minShare']);
  assert.equal(g.overall.status, 'not_enough_data');
  // Even with the minimum share confirmed, nothing was graded: the page never claims confirmed values for it.
  const conf = grade(sparse(), { rules: validateDealGrade({ ...clone(G.rules), confirmed: ['minShare'] }) });
  assert.deepEqual([conf.graded, conf.provisional, conf.provisionalBecause], [false, false, []]);
  // One part with a grade and one without: minShare is used once, and bands are used because a part was graded.
  const half = gradeHotel(); for (const k of ['balance', 'owed', 'rate', 'maturity', 'paymentStatus', 'lien']) delete half.loan[k]; delete half.income.noi;
  const h = grade(half, { comps: gradeHotelComps(), bank: gradeHotelBank() });
  assert.equal(h.parts.position.status, 'not_enough_data');
  assert.ok(h.graded && h.provisionalBecause.includes('minShare') && h.provisionalBecause.includes('bands'));
  assert.equal(h.provisionalBecause.filter((x) => x === 'minShare').length, 1);
});

test('a saved run read under changed grade rules shows the frozen parts with their old bands and no overall; under the same rules the overall is worked out as before', () => {
  const d = gradeHotel();
  const fz = freezeGrade({ deal: d, result: run(d), comps: gradeHotelComps(), compsConfirmed: false, minCount: 5, rules: G.rules, buybox: G.buybox, scoring: G.scoring, now: NOW, rulesHash: G.rulesHash });
  const later = clone(G.rules); later.bands.fairFrom = 55; later.bands.strongFrom = 60; later.overall = { ...later.overall, place: 0.6, position: 0.2, holder: 0.2 };
  const args = { frozen: fz, deal: d, buybox: G.buybox, scoring: G.scoring, bank: gradeHotelBank(), now: '2027-01-10' };
  const g = gradeFromRun({ ...args, rules: later, rulesHash: 'ffffffffffffffff' });
  assert.equal(g.rulesChanged, true);
  assert.equal(g.overall, null, 'no overall is made from old part points under new rules');
  assert.deepEqual([g.parts.place.points, g.parts.place.band, g.parts.position.points, g.parts.position.band], [54.3, 'fair', 90.5, 'strong'], 'the bands they had then, not weak or recomputed');
  assert.equal(g.parts.holder.points, 68.9, 'the holder is read today');
  assert.equal(g.parts.holder.band, 'strong', 'banded under today\'s bands (strong from 60 in the changed rules), because it is read today');
  assert.equal(g.fromRun, true);
  const same = gradeFromRun({ ...args, rules: G.rules, rulesHash: G.rulesHash });
  assert.deepEqual([same.rulesChanged, same.overall.points, same.overall.band], [false, 74.2, 'strong']);
  // A run saved with no hash cannot be told from today's rules, so it is treated as changed.
  assert.equal(gradeFromRun({ ...args, frozen: { ...fz, rulesHash: null }, rules: G.rules, rulesHash: G.rulesHash }).overall, null);
});

test('the holder\'s reasons: a trust keeps the trust reason, "other" says the bank score covers banks only, and a typed certificate that is not used is said not to be', () => {
  const trust = gradeHotel(); trust.loan.holderKind = 'trust';
  const other = gradeHotel(); other.loan.holderKind = 'other';
  const t = grade(trust, { comps: gradeHotelComps(), bank: gradeHotelBank() }).parts.holder;
  const o = grade(other, { comps: gradeHotelComps(), bank: gradeHotelBank() }).parts.holder;
  assert.equal(t.status, 'not_applicable'); assert.equal(o.status, 'not_applicable');
  assert.match(t.reason, /^Held in a securitised trust\./);
  assert.equal(o.reason, 'The bank score covers banks only, so a holder that is not a bank cannot be graded on it.');
  for (const p of [t, o]) assert.equal(p.note, 'The FDIC certificate on the deal is not used, because the holder is not a bank.');
  const noCert = gradeHotel(); noCert.loan.holderKind = 'other'; delete noCert.loan.fdicCert;
  assert.equal(grade(noCert, { comps: gradeHotelComps() }).parts.holder.note, undefined);
  assert.equal(grade(gradeHotel(), { comps: gradeHotelComps(), bank: gradeHotelBank() }).parts.holder.note, undefined, 'a bank uses it');
  assert.doesNotMatch(JSON.stringify(G.rules) + readFileSync(new URL('../docs/underwriting.md', import.meta.url), 'utf8'), /neither a bank nor a securitised trust/);
});

test('a bank figure that is absent, null, a string or NaN is a missing component, never 0 and never NaN, anywhere in the result', () => {
  for (const field of ['distress', 'timing']) for (const bad of ['absent', null, 'high', NaN, Infinity]) {
    const bank = gradeHotelBank();
    if (bad === 'absent') delete bank[field]; else bank[field] = bad;
    const g = grade(gradeHotel(), { comps: gradeHotelComps(), bank });
    const c = comp(g, 'holder', field);
    assert.equal(c.status, 'missing', `${field} = ${String(bad)}`);
    assert.match(c.missing, new RegExp(`no ${field} figure`));
    assert.equal(c.points, undefined);
    assert.ok(g.parts.holder.available < 100);
    for (const [path, n] of walkNumbers(g, 'grade', [])) assert.ok(Number.isFinite(n), `${field} = ${String(bad)}: ${path} is ${n}`);
  }
  // Both missing: only the tier is left (25 of 100), so the part has too little data.
  const both = { ...gradeHotelBank(), distress: null, timing: undefined };
  const g = grade(gradeHotel(), { comps: gradeHotelComps(), bank: both });
  assert.equal(g.parts.holder.status, 'not_enough_data');
  assert.equal(g.parts.holder.points, null);
  // The fit and the score are shown only when they are numbers.
  const odd = grade(gradeHotel(), { comps: gradeHotelComps(), bank: { ...gradeHotelBank(), fit: 'x', score: NaN } }).parts.holder;
  assert.deepEqual([odd.notScored.fit, odd.bank.score], [null, null]);
  // The same for a deal's own figures: a number that is not a number is missing.
  const bad = gradeHotel(); bad.income.occupancy = S(NaN);
  assert.equal(comp(grade(bad, { comps: gradeHotelComps() }), 'place', 'occupancy').status, 'missing');
  for (const [path, n] of walkNumbers(grade(bad, { comps: gradeHotelComps() }), 'grade', [])) assert.ok(Number.isFinite(n), path);
});

test('the bank row must be exactly the deal\'s bank: another bank\'s row is no row, and a certificate typed with a leading zero is the same bank', () => {
  const d = gradeHotel();
  const other = { ...gradeHotelBank(), key: 'fdic:11111', distress: 1 };
  const g = grade(d, { comps: gradeHotelComps(), bank: other });
  assert.equal(g.parts.holder.status, 'not_enough_data');
  assert.match(g.parts.holder.reason, /No stored bank score was found/);
  assert.equal(grade(d, { comps: gradeHotelComps(), bank: { ...gradeHotelBank(), key: 'fdic:999990' } }).parts.holder.status, 'not_enough_data', 'a longer number is not the same bank');
  assert.equal(certKey('012345'), 'fdic:12345');
  assert.equal(certKey('12345'), 'fdic:12345');
  assert.equal(certKey(12345), 'fdic:12345');
  for (const bad of ['0', '', 'x', '1234567', null, undefined, '12.5']) assert.equal(certKey(bad), null, String(bad));
  const zero = gradeHotel(); zero.loan.fdicCert = S('099999');   // as an older record might hold it
  assert.equal(grade(zero, { comps: gradeHotelComps(), bank: gradeHotelBank() }).parts.holder.status, 'ok');
  const none = gradeHotel(); none.loan.fdicCert = S('abc');
  assert.equal(grade(none, { comps: gradeHotelComps(), bank: gradeHotelBank() }).parts.holder.status, 'not_enough_data');
});

test('a failed bank read says it failed, distinct from a bank with no row, and the overall still shows its coverage', () => {
  const failed = grade(gradeHotel(), { comps: gradeHotelComps(), bank: null, over: { bankError: true } });
  const missing = grade(gradeHotel(), { comps: gradeHotelComps(), bank: null });
  assert.equal(failed.parts.holder.readFailed, true);
  assert.equal(missing.parts.holder.readFailed, undefined);
  assert.equal(failed.parts.holder.reason, 'The bank score could not be read.');
  assert.notEqual(failed.parts.holder.reason, missing.parts.holder.reason);
  assert.equal(failed.overall.coveragePercent, 75);
  assert.equal(failed.overall.status, 'ok');
});

test('the displayed confidence shares add up to exactly 100.00 in every part and the overall: largest remainder, built from exact shares, over a few hundred random cases', () => {
  const sum = (c) => Math.round(Object.values(c).reduce((a, b) => a + b, 0) * 100);
  assert.deepEqual(roundShares({ sourced: 1, estimate: 1, imprecise: 0, rule: 1 }), { sourced: 33.34, estimate: 33.33, imprecise: 0, rule: 33.33 });
  assert.equal(sum(roundShares({ sourced: 0, estimate: 0, imprecise: 0, rule: 0 })), 0);
  let seed = 7; const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let i = 0; i < 400; i++) {
    const exact = { sourced: rnd() * 100, estimate: rnd() * 40, imprecise: 0, rule: rnd() * 100 };
    const r = roundShares(exact);
    assert.equal(sum(r), 10000, JSON.stringify(exact));
    for (const b of Object.keys(r)) assert.ok(Math.abs(r[b] - exact[b] / (exact.sourced + exact.estimate + exact.rule) * 100) < 0.0101);
  }
  // Random deals: every part's and the overall's shares add to 100.00.
  for (let i = 0; i < 300; i++) {
    const d = gradeHotel();
    d.income.occupancy = S(0.5 + rnd() * 0.5, { source: rnd() < 0.4 ? 'principal_estimate' : 'broker' });
    d.property.yearBuilt = S(1950 + Math.floor(rnd() * 70), { source: rnd() < 0.4 ? 'principal_estimate' : 'public_record' });
    d.property.size = S(20 + Math.floor(rnd() * 200), { source: rnd() < 0.4 ? 'principal_estimate' : 'broker' });
    if (rnd() < 0.3) delete d.property.metro;
    if (rnd() < 0.3) d.overrides = { capRate: OV(0.08 + rnd() * 0.04) };
    const g = grade(d, { comps: rnd() < 0.5 ? gradeHotelComps() : null, bank: rnd() < 0.7 ? gradeHotelBank() : null });
    for (const c of [...PARTS.map((p) => g.parts[p].confidence), g.overall.confidence]) if (c) assert.equal(sum(c), 10000, JSON.stringify(c));
  }
  // The worked examples did not move.
  const h = grade(gradeHotel(), { comps: gradeHotelComps(), bank: gradeHotelBank() });
  assert.deepEqual(h.overall.confidence, { sourced: 35.25, estimate: 1.5, imprecise: 0, rule: 63.25 });
});

test('a part is banded by the figure shown: 69.95 shows 70.0 and is strong, 69.94 shows 69.9 and is fair; 44.95 shows 45.0 and is fair, 44.94 shows 44.9 and is weak', () => {
  const rules = clone(G.rules);
  for (const [id, c] of Object.entries(rules.place.components)) c.weight = id === 'occupancy' ? 100 : 0;
  const at = (points) => { const d = gradeHotel(); d.income.occupancy = S(0.6 + (points / 100) * 0.32); const p = grade(d, { rules }).parts.place; return [p.points, p.band]; };
  assert.deepEqual(at(69.95), [70, 'strong']);
  assert.deepEqual(at(69.94), [69.9, 'fair']);
  assert.deepEqual(at(44.95), [45, 'fair']);
  assert.deepEqual(at(44.94), [44.9, 'weak']);
  assert.deepEqual(at(70), [70, 'strong']);
  for (const [points, band] of [[69.95, 'strong'], [69.94, 'fair'], [44.95, 'fair'], [44.94, 'weak']]) assert.equal(bandOf(Math.round(points * 10 + 1e-9) / 10, G.rules), band);
});

test('every component lists the inputs it read: loan to value lists the balance and the value it was measured against', () => {
  const g = grade(gradeHotel(), { comps: gradeHotelComps(), bank: gradeHotelBank() });
  const ltv = comp(g, 'position', 'ltv');
  assert.ok(ltv.inputs.some((i) => i.path === 'loan.balance'));
  assert.ok(ltv.inputs.some((i) => i.path === 'income.noi'), 'the income the base value came from');
  assert.ok(ltv.inputs.some((i) => i.path === 'property.size'), 'the size the base value came from');
  for (const id of ['ltv', 'dscr', 'bidRoom', 'incomeSupport']) {
    const part = id === 'incomeSupport' ? 'place' : 'position';
    const c = comp(g, part, id);
    for (const p of ['income.noi', 'property.size']) assert.ok(c.inputs.some((i) => i.path === p), `${id} lists ${p}`);
  }
});

// ---- The rule hash covers only what decides a grade ----------------------------------------------------------------------------------------------------------
import { gradeRulesHash } from '../src/dealgrade.mjs';

test('the rule hash is the same after editing a note, reordering keys, confirming a path or adding an unrelated top-level section', () => {
  const h = gradeRulesHash(G.rules);
  assert.match(h, /^[0-9a-f]{16}$/);
  assert.equal(G.rulesHash, h, 'the loader uses the same function');
  const edit = (f) => { const r = clone(G.rules); f(r); return gradeRulesHash(r); };
  assert.equal(edit((r) => { r._note = 'a different note'; r.bands._note = 'x'; r.place._note = 'y'; r.holder._note = 'z'; }), h, 'notes');
  assert.equal(edit((r) => { r.confirmed = ['place.occupancy', 'bands']; }), h, 'confirming a path');
  assert.equal(edit((r) => { r.board = { checks: { underwrittenNeedsRun: 'hard' } }; r.future = { anything: 1 }; }), h, 'another top-level section, present or future');
  assert.equal(edit((r) => { r.place.pending = ['something else']; }), h, 'the pending list');
  const reordered = Object.fromEntries(Object.entries(G.rules).reverse().map(([k, v]) => [k, v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).reverse()) : v]));
  assert.notDeepEqual(Object.keys(reordered), Object.keys(G.rules));
  assert.equal(gradeRulesHash(reordered), h, 'key order');
  assert.equal(edit((r) => { r.place.components.age.appliesTo = ['retail', 'multifamily', 'hospitality']; }), h, 'the order of appliesTo');
  assert.equal(edit((r) => { r.place.components.occupancy.extra = 'x'; }), h, 'a field that decides nothing');
  assert.equal(gradeRulesHash(JSON.parse(JSON.stringify(G.rules, null, 8))), h, 'whitespace');
});

test('the rule hash changes with any value that decides points, bands or the overall', () => {
  const h = gradeRulesHash(G.rules);
  const edit = (f) => { const r = clone(G.rules); f(r); return gradeRulesHash(r); };
  const changes = {
    'a component weight': (r) => { r.place.components.occupancy.weight = 30; r.place.components.age.weight = 5; },
    'a worst value': (r) => { r.place.components.occupancy.worst = 0.55; },
    'a best value': (r) => { r.position.components.dscr.best = 1.5; },
    'a per-type size value': (r) => { r.place.components.size.best.retail = 90000; },
    'an appliesTo': (r) => { r.place.components.age.appliesTo = ['hospitality', 'multifamily']; },
    'the strong band': (r) => { r.bands.strongFrom = 71; },
    'the fair band': (r) => { r.bands.fairFrom = 44; },
    'the minimum share': (r) => { r.minShare.value = 0.6; },
    'an overall weight': (r) => { r.overall.place = 0.35; r.overall.position = 0.4; },
    'the must-haves': (r) => { r.overall.mustHave = ['place']; },
    'a tier point': (r) => { r.holder.components.tier.points.B = 0.6; },
    'a lookup point': (r) => { r.position.components.status.points.late_30 = 0.75; },
    'the holder axis share': (r) => { r.holder.axisFullShare = 0.6; },
  };
  const seen = new Set([h]);
  for (const [what, f] of Object.entries(changes)) { const x = edit(f); assert.notEqual(x, h, what); seen.add(x); }
  assert.equal(seen.size, Object.keys(changes).length + 1, 'each change gives its own hash');
});

test('end to end: freeze the hotel, then confirm a path and add a top-level section: the saved run is still read under the same rules and its overall is shown', () => {
  const d = gradeHotel();
  const fz = freezeGrade({ deal: d, result: run(d), comps: gradeHotelComps(), compsConfirmed: false, minCount: 5, rules: G.rules, buybox: G.buybox, scoring: G.scoring, now: NOW, rulesHash: G.rulesHash });
  const later = clone(G.rules); later.confirmed = ['place.occupancy', 'bands']; later._note = 'edited'; later.board = { checks: { underwrittenNeedsRun: 'hard' } };
  const g = gradeFromRun({ frozen: fz, deal: d, rules: later, buybox: G.buybox, scoring: G.scoring, bank: gradeHotelBank(), now: '2027-01-10', rulesHash: gradeRulesHash(later) });
  assert.equal(g.rulesChanged, false);
  assert.deepEqual([g.overall.status, g.overall.points, g.overall.band], ['ok', 74.2, 'strong']);
  // A changed weight is a changed rule: no overall.
  const heavier = clone(later); heavier.place.components.occupancy.weight = 30; heavier.place.components.size.weight = 10;
  assert.equal(gradeFromRun({ frozen: fz, deal: d, rules: heavier, buybox: G.buybox, scoring: G.scoring, bank: gradeHotelBank(), now: '2027-01-10', rulesHash: gradeRulesHash(heavier) }).overall, null);
});

test('the overall\'s confidence shares are built from the parts\' exact shares, not from their rounded ones: a constructed case where the two differ', () => {
  const part = (rounded, exactShares) => ({ status: 'ok', exact: 80, points: 80, band: 'strong', coverage: 1, coveragePercent: 100, confidence: rounded, exactShares });
  // Displayed 33.33 / 66.67, but the exact shares are 33.336 / 66.664. Two such parts: from the exact shares the overall is 33.34 / 66.66 (largest remainder
  // of 3333.6 and 6666.4); built from the rounded ones it would be 33.33 / 66.67.
  const rounded = { sourced: 33.33, estimate: 0, imprecise: 0, rule: 66.67 };
  const exact = { sourced: 33.336, estimate: 0, imprecise: 0, rule: 66.664 };
  const o = combineParts({ place: part(rounded, exact), position: part(rounded, exact), holder: { status: 'not_applicable' } }, G.rules);
  assert.deepEqual(o.confidence, { sourced: 33.34, estimate: 0, imprecise: 0, rule: 66.66 });
  const fromRounded = combineParts({ place: part(rounded, undefined), position: part(rounded, undefined), holder: { status: 'not_applicable' } }, G.rules);
  assert.deepEqual(fromRounded.confidence, { sourced: 33.33, estimate: 0, imprecise: 0, rule: 66.67 }, 'a part with no exact shares (an old record) falls back to its rounded ones');
  assert.notDeepEqual(o.confidence, fromRounded.confidence);
  // And a real grade carries the exact shares beside the rounded ones.
  const g = grade(gradeHotel(), { comps: gradeHotelComps(), bank: gradeHotelBank() });
  assert.ok(PARTS.every((p) => Object.keys(g.parts[p].exactShares).sort().join() === 'estimate,imprecise,rule,sourced'));
});

test('a bad board section does not switch the grade off: the grade loads and hashes as before, the board uses the defaults and says so; a bad grade section does not touch the board', async () => {
  const { mkdtempSync, writeFileSync, copyFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { validateBoard } = await import('../src/dealgrade.mjs');
  const { checksOf, boardDefaultsInUse, DEFAULT_CHECKS } = await import('../src/dealstages.mjs');
  const rootWith = (mutate) => {
    const root = mkdtempSync(join(tmpdir(), 'grade-board-'));
    for (const f of ['buybox.json', 'scoring.json']) copyFileSync(new URL(`../${f}`, import.meta.url), join(root, f));
    const rules = clone(G.rules); mutate(rules);
    writeFileSync(join(root, 'dealgrade.json'), JSON.stringify(rules));
    return root;
  };
  // Each way a board section can be bad: the grade still loads, with the same rule hash, and the board falls back to the defaults.
  for (const mutate of [(r) => { r.board.checks.underwrittenNeedsRun = 'warn'; }, (r) => { r.board.checks.bidOnProvisionalRun = 'sometimes'; }, (r) => { delete r.board.checks.underwrittenStale; }, (r) => { r.board.checks.invented = 'hard'; }, (r) => { r.board = { checks: 'hard' }; }, (r) => { r.board = {}; }]) {
    const got = loadGradeInputs(rootWith(mutate));
    assert.equal(got.rulesHash, G.rulesHash, 'the grade rule hash does not move');
    assert.doesNotThrow(() => validateDealGrade(got.rules));
    assert.throws(() => validateBoard(got.rules), /dealgrade\.json: board\./);
    assert.deepEqual(checksOf(got.rules), DEFAULT_CHECKS);
    assert.equal(boardDefaultsInUse(got.rules), true);
  }
  // Not there at all: nothing wrong, the defaults are the ones in use and nothing is said.
  const none = loadGradeInputs(rootWith((r) => { delete r.board; }));
  assert.deepEqual([validateBoard(none.rules), boardDefaultsInUse(none.rules), checksOf(none.rules)], [null, false, DEFAULT_CHECKS]);
  assert.equal(boardDefaultsInUse(G.rules), false);
  assert.equal(boardDefaultsInUse(null), true, 'the rules could not be read at all');
  // A good change in the board section is used, and still does not move the hash.
  const off = loadGradeInputs(rootWith((r) => { r.board.checks.underwrittenNeedsRun = 'off'; }));
  assert.equal(checksOf(off.rules).underwrittenNeedsRun, 'off');
  assert.equal(off.rulesHash, G.rulesHash);
  // The other direction: a bad grade section still stops the grade (as before), and the board's section is unaffected.
  assert.throws(() => loadGradeInputs(rootWith((r) => { r.minShare.value = 5; })), /dealgrade\.json is not valid/);
  const badGrade = clone(G.rules); badGrade.minShare.value = 5;
  assert.deepEqual(checksOf(badGrade), DEFAULT_CHECKS);
  assert.equal(boardDefaultsInUse(badGrade), false, 'the board section itself is fine');
});
