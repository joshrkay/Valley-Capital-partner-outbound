// Comparables from the stored CMBS loans (src/comps.mjs). Invented loans; every figure in the expected values is worked by hand.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildComps, compsFor, quantile, summarize, occupancyShare } from '../src/comps.mjs';
import { loadUnderwriting } from '../src/underwrite.mjs';

const rules = loadUnderwriting().comps;
const NOW = '2026-12-10';
const AUSTIN = { cbsa: '12420', label: 'Austin' };
const prop = (o) => ({ name: 'Zephyr Test Hotel', city: 'Testville', state: 'TX', metro: AUSTIN, sector: 'hospitality', units: null, squareFeet: null, occupancy: null, dscr: null, noi: null, valuation: null, valuationDate: null, ...o });
const loan = (key, ...properties) => [key, { key, properties }];
const loans = (...entries) => Object.fromEntries(entries);

// Five good Austin hotels, worked by hand:
//   cap rate (NOI / valuation):  .10  .08  .10  .07  .10        sorted .07 .08 .10 .10 .10  median .10, Q1 .08, Q3 .10
//   value per key:               100,000  100,000  80,000  120,000  90,000     sorted 80k 90k 100k 100k 120k  median 100k, Q1 90k, Q3 100k
//   occupancy (one given as 85): .8 .7 .85 .9 .6             sorted .6 .7 .8 .85 .9  median .8, Q1 .7, Q3 .85
//   coverage:                    1.2 1.0 1.5 2.0 0.8          sorted .8 1.0 1.2 1.5 2.0  median 1.2, Q1 1.0, Q3 1.5
const GOOD = [
  loan('cmbs:1:1', prop({ valuation: 10000000, noi: 1000000, units: 100, valuationDate: '2026-03-01', occupancy: 0.8, dscr: 1.2 })),
  loan('cmbs:1:2', prop({ valuation: 8000000, noi: 640000, units: 80, valuationDate: '2025-09-30', occupancy: 0.7, dscr: 1.0 })),
  loan('cmbs:1:3', prop({ valuation: 12000000, noi: 1200000, units: 150, valuationDate: '2026-01-15', occupancy: 85, dscr: 1.5 })),
  loan('cmbs:1:4', prop({ valuation: 6000000, noi: 420000, units: 50, valuationDate: '2024-12-31', occupancy: 0.9, dscr: 2.0 })),
  loan('cmbs:1:5', prop({ valuation: 9000000, noi: 900000, units: 100, valuationDate: '2026-06-30', occupancy: 0.6, dscr: 0.8 })),
];

test('quartiles by linear interpolation, hand-checked; a group below the minimum shows its count only', () => {
  assert.equal(quantile([1, 2, 3, 4, 5], 0.5), 3);
  assert.equal(quantile([1, 2, 3, 4], 0.5), 2.5);
  assert.equal(quantile([1, 2, 3, 4], 0.25), 1.75);
  assert.equal(quantile([1, 2, 3, 4], 0.75), 3.25);
  assert.equal(quantile([], 0.5), null);
  assert.deepEqual(summarize([3, 1, 2], 5), { n: 3, suppressed: true, median: null, q1: null, q3: null });
  assert.deepEqual(summarize([5, 1, 3, 2, 4], 5), { n: 5, suppressed: false, median: 3, q1: 2, q3: 4 });
});

test('occupancy is a share: a fraction is kept, 1 to 100 is a percent, the rest is dropped', () => {
  assert.deepEqual([0.92, 1, 92, 100, 0, -1, 101, null, 'x'].map(occupancyShare), [0.92, 1, 0.92, 1, null, null, null, null, null]);
});

test('five good hotels: count, and the median and quartiles of cap rate, value per key, occupancy and coverage, with the valuation dates', () => {
  const c = buildComps({ loans: loans(...GOOD), rules, now: NOW });
  const g = compsFor(c, '12420', 'hospitality');
  assert.equal(g.properties, 5);
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);
  assert.equal(g.cap.n, 5);
  [g.cap.median, g.cap.q1, g.cap.q3].forEach((v, i) => near(v, [0.10, 0.08, 0.10][i]));
  assert.equal(g.valuePerSize.unit, 'key');
  [g.valuePerSize.median, g.valuePerSize.q1, g.valuePerSize.q3].forEach((v, i) => near(v, [100000, 90000, 100000][i]));
  [g.occupancy.median, g.occupancy.q1, g.occupancy.q3].forEach((v, i) => near(v, [0.8, 0.7, 0.85][i]));
  [g.coverage.median, g.coverage.q1, g.coverage.q3].forEach((v, i) => near(v, [1.2, 1.0, 1.5][i]));
  assert.deepEqual(g.valuationDates, { earliest: '2024-12-31', latest: '2026-06-30' });
  assert.ok(Object.values(g.excluded).every((n) => n === 0));
  assert.equal(c.propertiesSeen, 5);
});

test('dirty data is filtered per measure and counted by reason: zero income, stale, undated, portfolio, out-of-band cap, bad occupancy and coverage, no size', () => {
  const dirty = [
    ...GOOD,
    loan('cmbs:2:1', prop({ valuation: 10000000, noi: 0, units: 100, valuationDate: '2026-03-01', occupancy: 0, dscr: 0 })),                     // no income; occupancy 0; coverage 0
    loan('cmbs:2:2', prop({ valuation: 10000000, noi: 800000, units: 100, valuationDate: '2020-03-01', occupancy: 150, dscr: 12 })),            // stale valuation; occupancy 150; coverage 12
    loan('cmbs:2:3', prop({ valuation: 10000000, noi: 800000, units: 100, valuationDate: null })),                                              // undated
    loan('cmbs:2:4', prop({ valuation: 10000000, noi: 3000000, units: 100, valuationDate: '2026-03-01' })),                                     // cap 30 percent
    loan('cmbs:2:5', prop({ valuation: 10000000, noi: 800000, units: null, valuationDate: '2026-03-01' })),                                     // no size
    loan('cmbs:2:6', prop({ valuation: 20000000, noi: 1000000, units: 100, valuationDate: '2026-03-01' }), prop({ valuation: 20000000, noi: 900000, units: 90, valuationDate: '2026-03-01' })),   // one valuation on two properties
    loan('cmbs:2:7', prop({ valuation: null, noi: 800000, units: 100 })),                                                                       // no valuation
    loan('cmbs:2:8', prop({ valuation: 10000000, noi: 800000, units: 100, valuationDate: '2027-06-01' })),                                      // a valuation dated in the future
  ];
  const g = compsFor(buildComps({ loans: loans(...dirty), rules, now: NOW }), '12420', 'hospitality');
  assert.equal(g.properties, 5 + 9);
  assert.equal(g.cap.n, 5 + 1, 'the five good ones and the one with no size (its cap rate needs no size)');
  assert.equal(g.valuePerSize.n, 5 + 2, 'the zero-income one and the 30 percent cap one still give a value per key; the one with no size does not');
  assert.deepEqual(g.excluded, { noIncome: 1, noValuation: 1, portfolioValuation: 2, staleValuation: 3, capOutOfBand: 1, noSize: 1, badOccupancy: 9, badCoverage: 9 });
});

test('other metros, other types and mixed use are separate or left out; a small group shows counts only', () => {
  const mixed = loan('cmbs:3:1', prop({ sector: 'mixed (may include retail)', valuation: 1, noi: 1, units: 1, valuationDate: '2026-03-01' }));
  const elsewhere = loan('cmbs:3:2', prop({ metro: { cbsa: '19740', label: 'Denver' }, sector: 'multifamily', units: 200, valuation: 30000000, noi: 1800000, valuationDate: '2026-03-01', occupancy: 0.95, dscr: 1.3 }));
  const retail = loan('cmbs:3:3', prop({ sector: 'retail', squareFeet: 100000, valuation: 15000000, noi: 1125000, valuationDate: '2026-03-01' }));
  const noMetro = loan('cmbs:3:4', prop({ metro: null, valuation: 5, noi: 1, units: 1, valuationDate: '2026-03-01' }));
  const c = buildComps({ loans: loans(...GOOD, mixed, elsewhere, retail, noMetro), rules, now: NOW });
  assert.deepEqual(c.groups.map((g) => `${g.cbsa}/${g.type}`), ['12420/hospitality', '12420/retail', '19740/multifamily']);
  assert.equal(c.propertiesSeen, 7);
  const d = compsFor(c, '19740', 'multifamily');
  assert.deepEqual([d.properties, d.cap.n, d.cap.suppressed, d.cap.median], [1, 1, true, null]);
  assert.equal(d.valuePerSize.unit, 'unit');
  const r = compsFor(c, '12420', 'retail');
  assert.equal(r.valuePerSize.unit, 'square foot');
  assert.equal(r.valuePerSize.suppressed, true);
  assert.equal(compsFor(c, '12420', 'office'), null);
  assert.equal(compsFor(c, '99999', 'retail'), null);
});

test('nothing in the result names a property, a city or a trust; an empty store gives no groups; the date is required', () => {
  const c = buildComps({ loans: loans(...GOOD), rules, now: NOW });
  const text = JSON.stringify(c);
  for (const leak of ['Zephyr', 'Testville', 'cmbs:', 'Example 20']) assert.ok(!text.includes(leak), leak);
  assert.deepEqual(buildComps({ loans: {}, rules, now: NOW }).groups, []);
  assert.deepEqual(buildComps({ loans: null, rules, now: NOW }).groups, []);
  assert.throws(() => buildComps({ loans: {}, rules, now: 'today' }), /today's date/);
});
