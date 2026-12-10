// The underwriting calculator (src/underwrite.mjs). The three worked examples are checked against numbers derived a SECOND way, in this file:
// a plain month-by-month loop (the loan paid down one month at a time, the discounting done by repeated multiplication), written apart from
// the calculator, and against figures worked once by hand in a spreadsheet's closed form. Nothing here pastes the function's own output.
import test from 'node:test';
import assert from 'node:assert/strict';
import { underwrite, loadUnderwriting, validateUnderwriting, ruleValuePaths, compsConfirmed, FIXED_RULES, cents, r6, monthlyPayment, annualConstant, presentValue, discountFactor, monthsBetween, ASSUMPTIONS } from '../src/underwrite.mjs';
import { parseOverride } from '../src/dealfields.mjs';
import { S, OV, TODAY, hotel, apartments, retail, LEAKS } from './deal-kit.mjs';

const rules = loadUnderwriting();
const run = (deal, r = rules) => underwrite({ deal, rules: r, now: TODAY });
const close = (a, b, tol = 0.005) => assert.ok(Math.abs(a - b) <= tol, `${a} is not within ${tol} of ${b}`);

// ---- The second route ----------------------------------------------------------------------------------------------------------------
// The level payment that pays a loan to zero in `years`, found by trying payments and paying the loan down month by month (bisection).
function loopPayment(P, rate, years) {
  let lo = 0, hi = P;
  for (let k = 0; k < 200; k++) {
    const mid = (lo + hi) / 2;
    let bal = P;
    for (let m = 0; m < years * 12; m++) bal = bal * (1 + rate / 12) - mid;
    if (bal > 0) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}
// Present value by walking the months and dividing by the monthly growth factor each step.
function loopPV(R, byMonth) {
  const g = Math.exp(Math.log(1 + R) / 12);
  let df = 1, pv = 0;
  for (let m = 0; m <= byMonth.length - 1; m++) { pv += (byMonth[m] ?? 0) * df; df /= g; }
  return pv;
}
// The foreclose-and-sell flows laid out month by month, with the sale capped at what is owed.
function loopForeclose({ base, claim, legal, months, R = 0.15 }) {
  const cf = new Array(months + 1).fill(0);
  cf[0] -= legal;
  for (let m = 1; m <= months; m++) cf[m] -= 0.025 * base / 12;
  cf[months] += Math.min(0.9 * base * (1 - 0.04), claim);
  return loopPV(R, cf);
}

const CASES = [
  // [name, deal, ncf, cap, legal, months to exit, claim, amortYears, minDscr, pinned: debt service, coverage, max new loan, limited by, bid]
  ['hotel', hotel, 1000000, 0.095, 40000, 12, 9600000, 25, 1.45, { low: 9523809.52, base: 10526315.79, high: 11764705.88, ds: 729223.73, dscr: 1.371, maxLoan: 6842105.26, by: 'loan-to-value', gap: 2757894.74, bid: 7624298.47, capped: false }],
  ['apartments', apartments, 850000, 0.06, 60000, 12, 12000000, 30, 1.25, { low: 13076923.08, base: 14166666.67, high: 15454545.45, ds: 729626.85, dscr: 1.165, maxLoan: 8517428.85, by: 'coverage', gap: 3482571.15, bid: 10046172.71, capped: true }],
  ['retail', retail, 550000, 0.075, 50000, 14, 6000000, 30, 1.35, { low: 6666666.67, base: 7333333.33, high: 8148148.15, ds: 431676.38, dscr: 1.274, maxLoan: 4766666.67, by: 'loan-to-value', gap: 1233333.33, bid: 4851049.43, capped: true }],
];

for (const [name, make, ncf, cap, legal, months, claim, amort, minDscr, pin] of CASES) {
  test(`worked example, ${name}: values, coverage, refinancing and the foreclose bid, by the second route and by hand`, () => {
    const d = make();
    const r = run(d);
    const spread = rules.capRates[d.property.type].spread;
    // Values: the second route is the plain division.
    close(r.values.income.low, ncf / (cap + spread));
    close(r.values.income.base, ncf / cap);
    close(r.values.income.high, ncf / (cap - spread));
    for (const k of ['low', 'base', 'high']) assert.equal(r.values.income[k], pin[k], `${k} against the hand figure`);
    assert.equal(r.values.baseValue.method, 'income');
    // Loan-to-value on the unpaid balance (not on what is owed).
    close(r.position.ltv.ltv, d.loan.balance.value / pin.base, 1e-6);
    close(r.position.ltv.atLowValue, d.loan.balance.value / pin.low, 1e-6);
    close(r.position.ltv.atHighValue, d.loan.balance.value / pin.high, 1e-6);
    // Debt service: the loan paid down month by month.
    const bal = d.loan.balance.value, rate = d.loan.rate.value;
    close(r.position.dscr.debtService, 12 * loopPayment(bal, rate, amort), 0.01);
    assert.equal(r.position.dscr.debtService, pin.ds);
    close(r.position.dscr.dscr, pin.dscr, 0.0006);
    // The refinancing test: the new loan's yearly payment per dollar, by the loop.
    const K = 12 * loopPayment(1, 0.07, amort);
    const byDscr = ncf / (minDscr * K), byLtv = 0.65 * pin.base;
    close(r.position.refinance.maxNewLoan, Math.min(byDscr, byLtv), 0.02);
    assert.equal(r.position.refinance.maxNewLoan, pin.maxLoan);
    assert.equal(r.position.refinance.limitedBy, pin.by);
    assert.equal(r.position.refinance.shortfall, pin.gap);
    close(r.position.refinance.shortfall, claim - Math.min(byDscr, byLtv), 0.02);   // the whole claim must be cleared: the total owed for the hotel, the balance for the others
    assert.equal(r.position.refinance.passes, false);
    // The foreclose bid: the cash flows laid out month by month.
    const fc = r.exits.foreclose;
    assert.equal(fc.months, months);
    close(fc.highestBid, loopForeclose({ base: pin.base, claim, legal, months }), 0.01);
    assert.equal(fc.highestBid, pin.bid);
    assert.equal(fc.cappedAtOwed, pin.capped);
    close(fc.highestBidPctOfBalance, pin.bid / d.loan.balance.value, 1e-6);
    close(fc.highestBidPctOfBaseValue, pin.bid / pin.base, 1e-6);
    // Net proceeds is the plain sum of the flows.
    close(fc.netProceeds, fc.flows.reduce((s, f) => s + f.amount, 0), 0.1);   // the rows are each rounded to the cent, the total once
    // The middle cell of the grid is the foreclose bid itself.
    const mid = r.grid.cells[r.grid.capRates.indexOf(r6(cap))][r.grid.months.indexOf(months)];
    assert.equal(mid.bid, pin.bid);
  });
}

test('a sale is capped at the total owed when the deal has that figure, else at the balance, and the page says which', () => {
  const h = run(hotel());
  assert.equal(h.exits.foreclose.cappedAtOwed, false);
  assert.match(h.notes.join(' '), /capped at the total owed figure/);
  const withoutOwed = hotel(); delete withoutOwed.loan.owed;
  const r = run(withoutOwed);
  assert.equal(r.exits.foreclose.cappedAtOwed, true, 'the sale net of costs is above the balance of $9,000,000');
  assert.match(r.notes.join(' '), /unpaid balance\. That ignores accrued and default interest/);
  assert.ok(r.exits.foreclose.highestBid < h.exits.foreclose.highestBid);
  // The bid as a share of the unpaid balance, never of the owed figure.
  close(h.exits.foreclose.highestBidPctOfBalance, h.exits.foreclose.highestBid / 9000000, 1e-6);
  // A discounted payoff is the smaller of the owed figure and the payoff share of base value.
  assert.equal(h.exits.dpo.payoff, cents(0.85 * 10526315.789473684));
  const small = hotel(); small.loan.owed = S(8000000);
  assert.equal(run(small).exits.dpo.payoff, 8000000);
  assert.equal(run(small).exits.dpo.cappedAtOwed, true);
});

test('the discounted payoff and the modify-and-hold exits, month by month', () => {
  const d = hotel();
  const r = run(d);
  // DPO: -25,000 at 0; at month 6 the payoff less 0.5 percent of it. 0.85 * base value, below the owed figure.
  const base = 1000000 / 0.095, payoff = 0.85 * base;
  const cf = new Array(7).fill(0); cf[0] = -25000; cf[6] = payoff - 0.005 * payoff;
  close(r.exits.dpo.highestBid, loopPV(0.15, cf), 0.01);
  // Modify: interest of min(balance * 5 percent, NCF) a year, collected monthly, servicing 0.5 percent a year of the balance, a fixed cost at
  // the start, and at month 36 the smaller of what is owed and the new loan the property could carry (6,842,105.26: the loan-to-value limit).
  const m = new Array(37).fill(0);
  m[0] = -30000;
  for (let i = 1; i <= 36; i++) m[i] += Math.min(9000000 * 0.05, 1000000) / 12 - 0.005 * 9000000 / 12;
  m[36] += Math.min(9600000, 0.65 * base);
  close(r.exits.modify.highestBid, loopPV(0.15, m), 0.02);
  assert.equal(r.exits.modify.exitPayoff, cents(0.65 * base));
});

test('no bid meets the target when the costs outrun the sale, and the result says so', () => {
  const d = hotel();
  d.overrides.fcStateLegal = OV(50000000);
  const r = run(d);
  assert.ok(r.exits.foreclose.highestBid < 0);
  assert.equal(r.exits.foreclose.noBidMeetsTarget, true);
});

test('missing inputs: each part says what is missing in plain words, and nothing is guessed', () => {
  const d = hotel(); delete d.income.noi;
  const r = run(d);
  assert.equal(r.values.income.ok, false);
  assert.match(r.values.income.reason, /^cannot be worked out: net operating income is missing$/);
  assert.equal(r.values.perUnit.ok, true, 'the per-unit value needs only the size');
  assert.equal(r.values.baseValue.method, 'per-unit');
  assert.equal(r.position.dscr.ok, false);
  assert.match(r.grid.reason, /needs an income value/);
  const none = hotel(); delete none.income.noi; delete none.property.size;
  const r2 = run(none);
  assert.equal(r2.values.baseValue.ok, false);
  assert.match(r2.exits.foreclose.reason, /^cannot be worked out: there is no base value/);
  const noType = hotel(); noType.property.type = null;
  assert.match(run(noType).reason, /^cannot be worked out: the property type/);
  const noBalance = hotel(); delete noBalance.loan.balance;
  assert.match(run(noBalance).position.ltv.reason, /the unpaid balance is missing/);
  const noRate = hotel(); delete noRate.loan.rate;
  assert.match(run(noRate).position.dscr.reason, /the interest rate is missing/);
  // A part that cannot be worked out leaves no assumption listed as used.
  assert.ok(!run(d).assumptions.some((a) => a.key === 'capRate'));
});

test('a state not in the rules: foreclosure cannot be worked out until the months and legal cost are given for the deal', () => {
  const d = hotel(); d.property.state = 'FL'; d.property.metro = null;
  const r = run(d);
  assert.equal(r.exits.foreclose.ok, false);
  assert.match(r.exits.foreclose.reason, /cannot be worked out: the months and legal cost of foreclosure in FL are not in the rules; give the foreclosure months and the legal cost as assumptions for this deal/);
  assert.equal(r.exits.dpo.ok, true, 'the other exits do not need the state');
  assert.equal(r.grid.ok, false);
  d.overrides.fcStateMonths = OV(9); d.overrides.fcStateLegal = OV(70000);
  const r2 = run(d);
  assert.equal(r2.exits.foreclose.ok, true);
  assert.equal(r2.exits.foreclose.months, 9 + 8);
  const noState = hotel(); noState.property.state = null;
  assert.match(run(noState).exits.foreclose.reason, /has no state/);
});

test('an override is the principal\'s own value and is recorded beside the rule file\'s; only an unconfirmed rule value makes a run provisional', () => {
  const d = hotel();
  const r = run(d);
  const cap = r.assumptions.find((a) => a.key === 'capRate');
  assert.deepEqual([cap.value, cap.ruleValue, cap.override, cap.provisional], [0.095, 0.095, null, true]);
  assert.equal(r.provisional, true);
  assert.ok(r.provisionalBecause.includes('capRate'));
  const amort = r.assumptions.find((a) => a.key === 'currentAmortYears');
  assert.deepEqual([amort.value, amort.ruleValue, amort.override.by, amort.provisional], [25, 30, 'Pat Example', false]);
  // Confirming every rule value the run uses (a copy of the rules) makes the run final; overriding all of them does too.
  const refs = r.assumptions.filter((a) => !a.override).map((a) => a.ruleRef);
  // Every assumption confirmed is still provisional while the grid's steps, which shape the grid's numbers, are not.
  const partly = validateUnderwriting({ ...rules, confirmed: refs });
  assert.deepEqual(run(d, partly).provisionalBecause.sort(), ['grid.capSteps', 'grid.monthSteps']);
  const confirmedRules = validateUnderwriting({ ...rules, confirmed: [...refs, ...r.fixedRules.map((f) => f.ref)] });   // a copy of the rules goes through the same check as the file
  const r2 = run(d, confirmedRules);
  assert.equal(r2.provisional, false);
  assert.deepEqual(r2.provisionalBecause, []);
  const o = hotel();
  for (const a of r.assumptions) o.overrides[a.key] = OV(a.value);
  assert.deepEqual(run(o).provisionalBecause, ['grid.capSteps', 'grid.monthSteps'], 'every assumption overridden: only the grid\'s own steps are left awaiting confirmation');
  assert.equal(run(o).exits.foreclose.highestBid, r.exits.foreclose.highestBid, 'overriding with the same values changes nothing');
  // An override changes the result.
  const c = hotel(); c.overrides.capRate = OV(0.1);
  close(run(c).values.income.base, 1000000 / 0.1, 0.01);
});

test('cross-check: the newer of the assessor\'s value and the CMBS valuation, within the age limit; an old one is refused in words', () => {
  const d = hotel();
  d.income.assessorValue = S(10000000, { source: 'public_record', asOf: '2026-01-01' });
  d.income.cmbsValuation = S(11000000, { source: 'cmbs_filing', asOf: '2026-06-30' });
  const r = run(d);
  assert.equal(r.values.crossCheck.reference, 11000000);
  assert.equal(r.values.crossCheck.referenceIs, 'the CMBS valuation');
  assert.deepEqual([r.values.crossCheck.low, r.values.crossCheck.high], [9900000, 12100000]);
  assert.equal(r.values.crossCheck.ageMonths, 5);
  const old = hotel(); old.income.cmbsValuation = S(11000000, { source: 'cmbs_filing', asOf: '2020-06-30' });
  assert.match(run(old).values.crossCheck.reason, /cannot be worked out: the newest valuation on file is from 2020-06-30, older than 3 years/);
  assert.match(run(hotel()).values.crossCheck.reason, /no assessor's value or CMBS valuation on file/);
  // The cross-check never sets the base value; a large difference only warns.
  assert.equal(r.values.baseValue.base, 10526315.79);
  const far = hotel(); far.income.cmbsValuation = S(20000000, { source: 'cmbs_filing', asOf: '2026-06-30' });
  assert.match(run(far).warnings.join(' '), /cross-check value differ by/);
});

test('the income value and the per-unit value are compared, with a warning past the limit', () => {
  const d = hotel(); d.property.size = S(130);
  assert.match(run(d).warnings.join(' '), /income value and the per-unit value differ/);
  assert.deepEqual(run(hotel()).warnings.filter((w) => /per-unit/.test(w)), [], 'at 5 percent the two agree');
});

test('the refinancing test limits: coverage or loan-to-value, whichever is lower; a loan inside both passes', () => {
  const d = hotel(); d.loan.balance = S(5000000); d.loan.owed = S(5200000);
  const r = run(d);
  assert.equal(r.position.refinance.passes, true);
  assert.equal(r.position.refinance.shortfall, 0);
  // A negative net cash flow supports no loan.
  const neg = hotel(); neg.income.noi = S(100000);
  const rn = run(neg);
  assert.equal(rn.values.income.ok, false);
  assert.equal(rn.values.baseValue.method, 'per-unit');
  assert.equal(rn.position.refinance.byCoverage, 0);
});

test('interest-only debt service is the interest alone', () => {
  const d = hotel(); d.loan.interestOnly = true;
  assert.equal(run(d).position.dscr.debtService, 585000);
});

test('maturity: months to it, and a warning once it has passed', () => {
  const d = hotel(); d.loan.maturity = S('2027-03-09', { });
  assert.equal(run(d).position.maturity.monthsToMaturity, 2);
  d.loan.maturity = S('2026-06-15');
  assert.match(run(d).warnings.join(' '), /matured 6 months before/);
});

test('the grid: cap rates down, months across; a higher cap rate or fewer months moves the bid the way it should', () => {
  const r = run(hotel());
  assert.deepEqual(r.grid.capRates, [0.085, 0.09, 0.095, 0.1, 0.105]);
  assert.deepEqual(r.grid.months, [6, 12, 18, 24]);
  assert.equal(r.grid.cells.length, 5);
  assert.ok(r.grid.cells.every((row) => row.length === 4));
  // Where the sale is not capped at what is owed, a higher cap rate gives a lower value and a lower bid. Where it is capped, a higher value
  // only adds holding cost, so the bid is not monotone there (and the cell says it is capped).
  for (let c = 0; c < 4; c++) for (let k = 1; k < 5; k++) if (!r.grid.cells[k][c].capped && !r.grid.cells[k - 1][c].capped) assert.ok(r.grid.cells[k][c].bid <= r.grid.cells[k - 1][c].bid);
  assert.equal(r.grid.cells[0][0].capped, true);
  assert.equal(r.grid.cells[4][3].capped, false);
  // A corner, by the loop: cap 10.5 percent, 24 months.
  const base = 1000000 / 0.105;
  close(r.grid.cells[4][3].bid, loopForeclose({ base, claim: 9600000, legal: 40000, months: 24 }), 0.01);
});

test('every output lists the inputs and assumptions it used, and none of the deal\'s name, street or city', () => {
  const r = run(hotel());
  const text = JSON.stringify(r);
  for (const l of LEAKS) assert.ok(!text.includes(l), `the result holds "${l}"`);
  const paths = r.inputs.map((i) => i.path);
  for (const p of ['income.noi', 'property.size', 'loan.balance', 'loan.rate', 'loan.owed']) assert.ok(paths.includes(p), p);
  assert.ok(r.inputs.every((i) => i.source && i.asOf && 'rowId' in i));
  assert.ok(r.assumptions.every((a) => a.key in ASSUMPTIONS && 'ruleValue' in a && 'override' in a));
  assert.match(r.notes.join(' '), /Highest bid that still meets the target return under these assumptions/);
  assert.ok(!/recommend(ed)? bid/i.test(text.replace(/not a recommendation/g, '')));
  assert.match(r.notes.join(' '), /Unlevered/);
});

test('rounding: money to the cent half away from zero, once; ratios to six decimals', () => {
  assert.equal(cents(1.005), 1.01);
  assert.equal(cents(-1.005), -1.01);
  assert.equal(cents(2.675), 2.68);
  assert.equal(cents(0.004), 0);
  assert.equal(r6(0.1234565), 0.123457);
  assert.equal(r6(1 / 3), 0.333333);
});

test('the arithmetic: payment, constant, discounting and whole months, against hand figures', () => {
  // $100,000 at 6 percent over 30 years: the textbook payment, 599.55 a month.
  close(monthlyPayment(100000, 0.06, 30), 599.5505, 0.0001);
  close(monthlyPayment(100000, 0.06, 30), loopPayment(100000, 0.06, 30), 1e-6);
  assert.equal(monthlyPayment(120000, 0, 10), 1000, 'a zero rate pays the principal back evenly');
  close(annualConstant(0.06, 30), 12 * 599.5505 / 100000, 1e-6);
  // 15 percent a year, 12 months: 1/1.15; 24 months: 1/1.3225.
  close(discountFactor(0.15, 12), 1 / 1.15, 1e-12);
  close(discountFactor(0.15, 24), 1 / 1.3225, 1e-12);
  close(presentValue(0.15, [{ month: 12, amount: 115 }, { month: 0, amount: -10 }]), 90, 1e-9);
  assert.equal(monthsBetween('2026-12-10', '2027-03-09'), 2);
  assert.equal(monthsBetween('2026-12-10', '2027-03-10'), 3);
  assert.equal(monthsBetween('2026-12-31', '2027-01-30'), 0);
  assert.equal(monthsBetween('2027-03-10', '2026-12-10'), -3);
});

test('the rule file: every number present for each type, every state complete, confirmed list empty, and a bad file is refused', () => {
  assert.deepEqual(rules.confirmed, []);
  assert.doesNotThrow(() => validateUnderwriting(rules));
  assert.throws(() => validateUnderwriting({ ...rules, capRates: { ...rules.capRates, retail: { base: 'x', spread: 0.01 } } }), /capRate has no usable number for retail/);
  assert.throws(() => validateUnderwriting({ ...rules, confirmed: ['nonsense.path'] }), /"nonsense.path" in "confirmed" is not a value in the rule file\. Write the path as it is in the file, such as "capRates\.hospitality\.base"/);
  assert.throws(() => validateUnderwriting({ ...rules, states: { TX: { foreclosureMonths: 2.5, legalCost: 1 } } }), /whole foreclosure months/);
  const text = JSON.stringify(rules);
  assert.ok((text.match(/\[CONFIRM\]/g) ?? []).length >= 8, 'every section says it awaits a principal\'s confirmation');
});

// ---- Confirming values ---------------------------------------------------------------------------------------------------------------
test('confirming a value: any state\'s path, a comps path and a grid path are accepted; a path that is not in the file is refused in plain words', () => {
  for (const path of ['states.TX.legalCost', 'states.CO.foreclosureMonths', 'states.CA.legalCost', 'states.AZ.foreclosureMonths', 'states.NV.legalCost',
    'comps.minCount', 'comps.capBand', 'comps.maxValuationAgeYears', 'grid.capSteps', 'grid.monthSteps', 'refinance.minDscr.retail', 'exits.foreclose.sellPct', 'targetReturn.annual']) {
    assert.doesNotThrow(() => validateUnderwriting({ ...rules, confirmed: [path] }), path);
  }
  for (const path of ['states.CO', 'states.XX.legalCost', 'capRates.hospitality', 'capRates._note', 'confirmed', 'comps.nothing', 'grid', 'perUnit.hospitality.middle', '']) {
    assert.throws(() => validateUnderwriting({ ...rules, confirmed: [path] }), /is not a value in the rule file\. Write the path as it is in the file/, JSON.stringify(path));
  }
  assert.ok(ruleValuePaths(rules).has('states.NV.foreclosureMonths'));
  assert.ok([...ruleValuePaths(rules)].every((p) => !p.includes('_note') && !p.startsWith('confirmed')));
  // The file as loaded can carry a Colorado path: loading does not throw.
  assert.doesNotThrow(() => validateUnderwriting(JSON.parse(JSON.stringify({ ...rules, confirmed: ['states.CO.legalCost'] }))));
});

test('a Colorado deal with every value it uses confirmed is not provisional; one value left unconfirmed makes it provisional, naming it', () => {
  const d = apartments();
  const first = run(d);
  const refs = first.assumptions.filter((a) => !a.override).map((a) => a.ruleRef);
  assert.ok(refs.includes('states.CO.foreclosureMonths') && refs.includes('states.CO.legalCost'));
  const all = [...refs, ...Object.keys(FIXED_RULES)];
  const confirmed = validateUnderwriting({ ...rules, confirmed: all });
  const r = run(d, confirmed);
  assert.equal(r.provisional, false);
  assert.deepEqual(r.provisionalBecause, []);
  const missing = validateUnderwriting({ ...rules, confirmed: all.filter((x) => x !== 'states.CO.legalCost') });
  const r2 = run(d, missing);
  assert.equal(r2.provisional, true);
  assert.deepEqual(r2.provisionalBecause, ['fcStateLegal']);
  // Confirming Texas values does not confirm Colorado's.
  const tx = validateUnderwriting({ ...rules, confirmed: [...all.filter((x) => !x.startsWith('states.CO')), 'states.TX.legalCost'] });
  assert.deepEqual(run(d, tx).provisionalBecause.sort(), ['fcStateLegal', 'fcStateMonths']);
});

test('the grid\'s steps shape the grid\'s numbers, so they count: a run with a grid is provisional until they are confirmed; a run with no grid does not depend on them', () => {
  const r = run(hotel());
  assert.deepEqual(r.fixedRules.map((f) => [f.ref, f.confirmed]), [['grid.capSteps', false], ['grid.monthSteps', false]]);
  assert.ok(r.provisionalBecause.includes('grid.capSteps'));
  const noGrid = hotel(); delete noGrid.income.noi;
  const r2 = run(noGrid);
  assert.equal(r2.grid.ok, false);
  assert.deepEqual(r2.fixedRules, []);
  assert.ok(!r2.provisionalBecause.includes('grid.capSteps'));
});

test('the comparables\' filter values change only the comparables panel: they never make a run provisional, and the panel is marked until all are confirmed', () => {
  const refs = run(hotel()).assumptions.filter((a) => !a.override).map((a) => a.ruleRef);
  const withComps = validateUnderwriting({ ...rules, confirmed: [...refs, ...Object.keys(FIXED_RULES)] });
  assert.equal(run(hotel(), withComps).provisional, false, 'the comps values are not among what a run uses');
  assert.equal(compsConfirmed(rules), false);
  assert.equal(compsConfirmed({ ...rules, confirmed: ['comps.capBand', 'comps.maxValuationAgeYears'] }), false);
  assert.equal(compsConfirmed({ ...rules, confirmed: ['comps.capBand', 'comps.maxValuationAgeYears', 'comps.minCount'] }), true);
});

// ---- The fall-back, the refinancing figure, and the places a number could go wrong ------------------------------------------------------------
test('when income after reserves is zero or below, the base value is the per-unit figure and the run says so loudly', () => {
  const d = hotel(); d.income.noi = S(100000);
  const r = run(d);
  assert.equal(r.values.baseValue.method, 'per-unit');
  assert.ok(r.warnings.includes('Income after reserves is zero or below, so the value is the per-unit figure, not an income value.'));
  const c = hotel(); c.overrides.capSpread = OV(0.095);
  assert.ok(run(c).warnings.includes('The cap rate is not above its spread, so the value is the per-unit figure, not an income value.'));
  const m = hotel(); delete m.income.noi;
  assert.ok(run(m).warnings.includes('Net operating income is missing, so the value is the per-unit figure, not an income value.'));
  assert.deepEqual(run(hotel()).warnings.filter((w) => /per-unit figure/.test(w)), [], 'no warning when income works');
});

test('the refinancing test is against the total owed when there is one, else the unpaid balance, and the run says which', () => {
  const h = run(hotel());   // owed $9,600,000, balance $9,000,000, new loan $6,842,105.26
  assert.deepEqual([h.position.refinance.testedAgainst, h.position.refinance.testedAmount, h.position.refinance.shortfall, h.position.refinance.unpaidBalance], ['the total owed figure', 9600000, 2757894.74, 9000000]);
  const K = 12 * loopPayment(1, 0.07, 25);
  close(h.position.refinance.coverageAtMarketRate, 1000000 / (9600000 * K), 1e-6);
  const noOwed = hotel(); delete noOwed.loan.owed;
  const n = run(noOwed);
  assert.deepEqual([n.position.refinance.testedAgainst, n.position.refinance.testedAmount, n.position.refinance.shortfall], ['the unpaid balance', 9000000, 2157894.74]);
  // A loan that clears the balance but not what is owed fails the test.
  const edge = hotel(); edge.loan.balance = S(6800000); edge.loan.owed = S(6900000);
  assert.equal(run(edge).position.refinance.passes, false);
  edge.loan.owed = S(6800000);
  assert.equal(run(edge).position.refinance.passes, true);
});

test('a decimal typed into a percentage is refused with how to type it; a cost percentage under 1 is real and is accepted', () => {
  for (const [key, typed] of [['targetReturn', '0.15'], ['capRate', '0.095'], ['refiMaxLtv', '0.65'], ['dpoPayoffPct', '0.85'], ['fcSalePct', '0.9'], ['refiRate', '0.07'], ['crossCheckBand', '0.1'], ['disagreeWarn', '0.2']]) {
    const [label, unit, , opts] = ASSUMPTIONS[key];
    const r = parseOverride(unit, typed, label, opts);
    assert.equal(r.ok, false, key);
    assert.match(r.reason, /almost always a decimal typed by mistake\. Type \d+(\.\d+)? for \d+(\.\d+)? percent\.$/, key);
  }
  assert.match(parseOverride('percent', '0.15', 'Target annual return', ASSUMPTIONS.targetReturn[3]).reason, /^Target annual return: 0\.15 percent is below 1 percent, which is almost always a decimal typed by mistake\. Type 15 for 15 percent\.$/);
  assert.deepEqual(parseOverride('percent', '15', 'x', ASSUMPTIONS.targetReturn[3]), { ok: true, value: 0.15 });
  assert.equal(parseOverride('percent', '1', 'x', ASSUMPTIONS.targetReturn[3]).ok, true, '1 percent is the lowest accepted');
  // Left alone, because under 1 percent is real there: costs, spreads, a modified rate.
  for (const key of ['dpoCostPct', 'modServicingPct', 'fcCarryPct', 'fcSellPct', 'capSpread', 'modRate']) {
    const [label, unit, , opts] = ASSUMPTIONS[key];
    assert.equal(opts, undefined, key);
    assert.deepEqual(parseOverride(unit, '0.5', label, opts), { ok: true, value: 0.005 }, key);
  }
});

test('no override, at its lowest allowed value, gives a number that is not finite, in the result or in any sentence', () => {
  const lowest = (key) => {
    const [label, unit, , opts] = ASSUMPTIONS[key];
    for (const t of ['0', '0.001', '0.01', '0.1', '1', '2']) { const r = parseOverride(unit, t, label, opts); if (r.ok) return r.value; }
    throw new Error(`no lowest value for ${key}`);
  };
  const bad = (x, path = '') => {
    if (typeof x === 'number') assert.ok(Number.isFinite(x), `${path} is ${x}`);
    else if (typeof x === 'string') assert.ok(!/NaN|Infinity|undefined|null/.test(x), `${path}: "${x}"`);
    else if (Array.isArray(x)) x.forEach((v, i) => bad(v, `${path}[${i}]`));
    else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) bad(v, `${path}.${k}`);
  };
  for (const make of [hotel, apartments, retail]) {
    for (const key of Object.keys(ASSUMPTIONS)) {
      const d = make(); d.overrides[key] = OV(lowest(key));
      bad(run(d), `${make.name}.${key}`);
    }
    const all = make(); for (const key of Object.keys(ASSUMPTIONS)) all.overrides[key] = OV(lowest(key));
    bad(run(all), `${make.name}.all`);
  }
  // A per-unit value of zero is refused as an override and in the rule file, and the comparison is skipped when a denominator is not above zero.
  for (const key of ['perUnitLow', 'perUnitBase', 'perUnitHigh']) assert.equal(parseOverride('dollarsPerSize', '0', 'v', ASSUMPTIONS[key][3]).ok, false);
  assert.throws(() => validateUnderwriting({ ...rules, perUnit: { ...rules.perUnit, retail: { low: 120, base: 0, high: 180 } } }), /perUnitBase has no usable number for retail/);
  const zero = hotel(); zero.overrides.perUnitBase = OV(0);   // however it got there
  const r = run(zero);
  bad(r);
  assert.equal(r.values.perUnit.ok, false);
  assert.match(r.values.perUnit.reason, /a per-unit value is zero/);
  assert.equal(r.values.baseValue.method, 'income');
});

test('a bid at or below zero is not a bid: no share of the balance, and the exit says so', () => {
  const d = hotel(); d.overrides.fcStateLegal = OV(8500000);
  const e = run(d).exits.foreclose;
  assert.equal(e.noBidMeetsTarget, true);
  assert.ok(e.highestBid < 0 && e.netProceeds > 0, 'the net proceeds are positive, the discounted worth is not');
  assert.equal(e.highestBidPctOfBalance, null);
  assert.equal(e.highestBidPctOfBaseValue, null);
});

test('an input that is not a number is missing, not a value: nothing in the result is NaN', () => {
  const d = hotel(); d.income.noi = S(NaN);
  const r = run(d);
  assert.match(r.values.income.reason, /net operating income is missing/);
  assert.ok(!r.inputs.some((i) => !Number.isFinite(i.value)));
  assert.ok(!JSON.stringify(r).includes('NaN'));
});

test('a modified rate under 1 percent is accepted, and the run and the page warn that 0.05 may have meant 5 percent', () => {
  const [label, unit, , opts] = ASSUMPTIONS.modRate;
  assert.deepEqual(parseOverride(unit, '0.05', label, opts), { ok: true, value: 0.0005 }, 'kept: a forbearance rate can be near zero');
  const d = hotel(); d.overrides.modRate = OV(0.0005);
  const r = run(d);
  assert.ok(r.warnings.includes('The modified rate is 0.05 percent. If you meant 5 percent, type 5.'));
  assert.equal(r.exits.modify.ok, true);
  assert.deepEqual(run(hotel()).warnings.filter((w) => /modified rate/.test(w)), []);
  const zero = hotel(); zero.overrides.modRate = OV(0);
  assert.deepEqual(run(zero).warnings.filter((w) => /modified rate/.test(w)), [], 'zero is a real choice and is not second-guessed');
  const one = hotel(); one.overrides.modRate = OV(0.01);
  assert.deepEqual(run(one).warnings.filter((w) => /modified rate/.test(w)), []);
});
