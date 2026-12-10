// The underwriting calculator (docs/underwriting.md): pure functions over a deal record and the rule file underwriting.json. No model, no
// network, no file read except the rule file's loader. It states assumptions; it does not recommend a bid. Every output lists the inputs
// and assumptions it used, and a part that lacks an input says "cannot be worked out: <what is missing>" in plain words, never a guess.
//
// CONVENTIONS (the ones a principal may want to check against a spreadsheet):
//   - Return: an annual rate R, compounded once a year, UNLEVERED (no borrowing). A flow in month m is worth flow * (1+R)^(-m/12) at the
//     purchase. The highest bid is the sum of those present values: the price at which the flows earn exactly R.
//   - Time: whole months from the purchase. No day counts: interest is rate/12 a month (30/360), and a loan's real day count (often
//     actual/360, about 1.4% more interest) is not modelled.
//   - Debt service: a level monthly payment, P*i/(1-(1+i)^-N) with i = rate/12 and N = years*12 (P/N at a zero rate). Annual = 12 payments.
//   - Net cash flow (NCF) = net operating income less the yearly reserve (size * reserve per key, unit or square foot). Values and
//     coverage use NCF.
//   - What is owed: the bank's payoff figure when the deal has one, else the unpaid balance (then accrued and default interest are ignored).
//     It caps what a payoff or a sale can return to the lender, and the highest bids are still shown as a share of the unpaid balance.
//   - Rounding: everything is computed unrounded. Each dollar figure is rounded ONCE, to the cent, half away from zero; ratios to six
//     decimals. Nothing is rounded and then used again.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO } from './paths.mjs';
import { TYPES, getPath, fieldLabel, validYmd } from './dealfields.mjs';

export const loadUnderwriting = (root = REPO) => {
  const rules = JSON.parse(readFileSync(join(root, 'underwriting.json'), 'utf8'));
  validateUnderwriting(rules);
  return rules;
};

// ---- Plain arithmetic -------------------------------------------------------------------------------------------------------------
export const cents = (x) => { if (!Number.isFinite(x)) return null; const s = x < 0 ? -1 : 1; return s * Math.round(Math.abs(x) * 100 + 1e-7) / 100; };
export const r6 = (x) => (Number.isFinite(x) ? Math.round(x * 1e6) / 1e6 : null);
export function monthlyPayment(principal, annualRate, years) {
  const n = Math.round(years * 12), i = annualRate / 12;
  if (!(n > 0)) throw new Error('A loan needs at least one payment.');
  return i === 0 ? principal / n : (principal * i) / (1 - (1 + i) ** -n);
}
export const annualConstant = (annualRate, years) => 12 * monthlyPayment(1, annualRate, years);   // the year's payments per dollar borrowed
export const discountFactor = (R, months) => (1 + R) ** (-months / 12);
export const presentValue = (R, flows) => flows.reduce((s, f) => s + f.amount * discountFactor(R, f.month), 0);
export function monthsBetween(from, to) {
  const [ya, ma, da] = from.split('-').map(Number), [yb, mb, db] = to.split('-').map(Number);
  return (yb - ya) * 12 + (mb - ma) - (db < da ? 1 : 0);
}
class Cannot extends Error { constructor(what, short = null) { super(what); this.short = short ?? `${what[0].toUpperCase()}${what.slice(1)}`; } }
const cannot = (what, short = null) => { throw new Cannot(what, short); };
const fail = (e) => { if (!(e instanceof Cannot)) throw e; return { ok: false, reason: `cannot be worked out: ${e.message}`, short: e.short }; };

// ---- The assumptions --------------------------------------------------------------------------------------------------------------
const at = (rules, path) => { const v = path.split('.').reduce((x, k) => (x === undefined || x === null ? undefined : x[k]), rules); return typeof v === 'number' ? { ref: path, value: v } : null; };
// key: [label, unit, where the rule file keeps it, how a person may type it]. unit: percent, dollars, dollarsPerSize, months, years, ratio.
// The fourth item is { minPct } (a percentage below it, as a decimal, is refused as a probable decimal typed by mistake: 0.15 for 15 percent) or
// { positive } (a value that must be above zero). Cost and spread percentages, where under 1 percent is real, carry neither.
export const ASSUMPTIONS = Object.freeze({
  capRate: ['Cap rate', 'percent', (r, c) => at(r, `capRates.${c.type}.base`), { minPct: 0.01 }],
  capSpread: ['Cap rate spread (low and high values)', 'percent', (r, c) => at(r, `capRates.${c.type}.spread`)],
  perUnitLow: ['Value per key, unit or square foot: low', 'dollarsPerSize', (r, c) => at(r, `perUnit.${c.type}.low`), { positive: true }],
  perUnitBase: ['Value per key, unit or square foot: base', 'dollarsPerSize', (r, c) => at(r, `perUnit.${c.type}.base`), { positive: true }],
  perUnitHigh: ['Value per key, unit or square foot: high', 'dollarsPerSize', (r, c) => at(r, `perUnit.${c.type}.high`), { positive: true }],
  reservePerSize: ['Yearly reserve per key, unit or square foot', 'dollarsPerSize', (r, c) => at(r, `reserves.${c.type}`)],
  crossCheckBand: ['Cross-check value: band either side', 'percent', (r) => at(r, 'crossCheck.band'), { minPct: 0.01 }],
  crossCheckMaxAgeYears: ['Cross-check value: oldest accepted, in years', 'years', (r) => at(r, 'crossCheck.maxAgeYears')],
  disagreeWarn: ['Warn when income and per-unit values differ by more than', 'percent', (r) => at(r, 'disagreement.warnAbove'), { minPct: 0.01 }],
  currentAmortYears: ['Amortisation of the loan today, in years', 'years', (r) => at(r, 'currentLoan.amortYears')],
  refiRate: ['Refinancing: market interest rate', 'percent', (r) => at(r, 'refinance.rate'), { minPct: 0.01 }],
  refiAmortYears: ['Refinancing: amortisation, in years', 'years', (r) => at(r, 'refinance.amortYears')],
  refiMinDscr: ['Refinancing: lowest debt service coverage', 'ratio', (r, c) => at(r, `refinance.minDscr.${c.type}`)],
  refiMaxLtv: ['Refinancing: highest loan-to-value', 'percent', (r) => at(r, 'refinance.maxLtv'), { minPct: 0.01 }],
  targetReturn: ['Target annual return (unlevered)', 'percent', (r) => at(r, 'targetReturn.annual'), { minPct: 0.01 }],
  dpoPayoffPct: ['Discounted payoff: payoff as a share of base value', 'percent', (r) => at(r, 'exits.dpo.payoffPctOfBase'), { minPct: 0.01 }],
  dpoMonths: ['Discounted payoff: months until paid', 'months', (r) => at(r, 'exits.dpo.months')],
  dpoFixedCost: ['Discounted payoff: legal and admin cost at the start', 'dollars', (r) => at(r, 'exits.dpo.fixedCost')],
  dpoCostPct: ['Discounted payoff: cost as a share of the payoff', 'percent', (r) => at(r, 'exits.dpo.costPct')],
  modHoldMonths: ['Modify and hold: months held', 'months', (r) => at(r, 'exits.modify.holdMonths')],
  modRate: ['Modify and hold: modified interest rate', 'percent', (r) => at(r, 'exits.modify.rate')],
  modFixedCost: ['Modify and hold: legal cost at the start', 'dollars', (r) => at(r, 'exits.modify.fixedCost')],
  modServicingPct: ['Modify and hold: servicing cost a year, share of balance', 'percent', (r) => at(r, 'exits.modify.servicingPctPerYear')],
  fcSalePct: ['Foreclose and sell: sale price as a share of base value', 'percent', (r) => at(r, 'exits.foreclose.salePctOfBase'), { minPct: 0.01 }],
  fcMarketingMonths: ['Foreclose and sell: months to sell after taking title', 'months', (r) => at(r, 'exits.foreclose.marketingMonths')],
  fcCarryPct: ['Foreclose and sell: holding cost a year, share of base value', 'percent', (r) => at(r, 'exits.foreclose.carryPctPerYear')],
  fcSellPct: ['Foreclose and sell: selling cost, share of the price', 'percent', (r) => at(r, 'exits.foreclose.sellPct')],
  fcStateMonths: ['Foreclose and sell: months from start to holding title (the state\'s)', 'months', (r, c) => (c.state ? at(r, `states.${c.state}.foreclosureMonths`) : null)],
  fcStateLegal: ['Foreclose and sell: legal cost at the start (the state\'s)', 'dollars', (r, c) => (c.state ? at(r, `states.${c.state}.legalCost`) : null)],
});

// Every value the rule file holds that a principal can confirm: a number, or a list of numbers, by its path (such as "capRates.hospitality.base",
// "states.CO.legalCost", "grid.capSteps", "comps.minCount"). Notes (keys starting with an underscore) and `confirmed` itself are not values.
export function ruleValuePaths(rules) {
  const out = new Set();
  const walk = (o, prefix) => {
    for (const [k, v] of Object.entries(o ?? {})) {
      if (k.startsWith('_') || (!prefix && k === 'confirmed')) continue;
      const path = prefix ? `${prefix}.${k}` : k;
      if (typeof v === 'number' || (Array.isArray(v) && v.length && v.every((x) => typeof x === 'number'))) out.add(path);
      else if (v && typeof v === 'object' && !Array.isArray(v)) walk(v, path);
    }
  };
  walk(rules, '');
  return out;
}
export function validateUnderwriting(rules) {
  const bad = (m) => { throw new Error(`underwriting.json is not valid: ${m}`); };
  if (!Array.isArray(rules.confirmed)) bad('"confirmed" must be a list.');
  for (const type of Object.keys(TYPES)) {
    for (const key of Object.keys(ASSUMPTIONS)) {
      if (['fcStateMonths', 'fcStateLegal'].includes(key)) continue;
      const a = ASSUMPTIONS[key][2](rules, { type, state: null });
      const positive = !!ASSUMPTIONS[key][3]?.positive;
      if (!a || !Number.isFinite(a.value) || (positive ? !(a.value > 0) : a.value < 0)) bad(`${key} has no usable number for ${type}.`);
    }
  }
  for (const [state, s] of Object.entries(rules.states ?? {})) { if (state.startsWith('_')) continue; if (!Number.isInteger(s.foreclosureMonths) || s.foreclosureMonths < 0 || !(s.legalCost >= 0)) bad(`the state ${state} needs whole foreclosure months and a legal cost.`); }
  if (!Array.isArray(rules.grid?.capSteps) || !Array.isArray(rules.grid?.monthSteps)) bad('the grid needs capSteps and monthSteps.');
  const known = ruleValuePaths(rules);
  for (const c of rules.confirmed) if (!known.has(c)) bad(`"${c}" in "confirmed" is not a value in the rule file. Write the path as it is in the file, such as "capRates.hospitality.base" or "states.CO.legalCost".`);
  return rules;
}

// The rule-file values that are not assumptions a principal can override but still shape the numbers on the page: the sensitivity grid's steps.
export const FIXED_RULES = Object.freeze({
  'grid.capSteps': 'Sensitivity grid: cap rate steps',
  'grid.monthSteps': 'Sensitivity grid: months-to-exit steps',
});
// The comparables' filter values. They change only the comparables panel, never a number in a run, so they do not make a run provisional; the
// panel carries its own "placeholder filter" mark until all of them are confirmed.
export const COMPS_RULES = Object.freeze(['comps.capBand', 'comps.maxValuationAgeYears', 'comps.minCount']);
export const compsConfirmed = (rules) => COMPS_RULES.every((p) => rules.confirmed.includes(p));

// Every assumption for one deal, as the page's override table shows it: the rule file's value (null where the rules have none for this deal's
// type or state), whether a principal has confirmed it, and the deal's own override if any.
export function assumptionTable({ deal, rules }) {
  const ctx = { type: deal.property?.type ?? null, state: deal.property?.state ?? null };
  return Object.entries(ASSUMPTIONS).map(([key, [label, unit, where]]) => {
    const rule = ctx.type ? where(rules, ctx) : null;
    const ov = deal.overrides?.[key] ?? null;
    return { key, label, unit, ruleValue: rule?.value ?? null, ruleRef: rule?.ref ?? null, confirmed: !!rule && rules.confirmed.includes(rule.ref), override: ov ? { value: ov.value, by: ov.by, at: ov.at } : null };
  });
}

// ---- The run ----------------------------------------------------------------------------------------------------------------------
// underwrite({ deal, rules, now }) -> the result. `now` is a YYYY-MM-DD date (the run's date; ages are measured to it).
export function underwrite({ deal, rules, now }) {
  if (!validYmd(now)) throw new Error('A run needs today\'s date as year-month-day.');
  const type = deal.property?.type ?? null;
  const state = deal.property?.state ?? null;
  const ctx = { type, state };
  const used = new Map();     // assumption key -> record
  const inputs = new Map();   // input path -> record
  const fixed = new Map();    // rule-file values that are not assumptions to override but shape the numbers shown (the grid's steps)
  const warnings = [];
  const notes = [];

  const input = (path) => {
    const s = getPath(deal, path);
    if (s === undefined || s === null) return null;
    if (typeof s.value === 'number' && !Number.isFinite(s.value)) return null;   // a number that is not a number is missing, not a value
    inputs.set(path, { path, label: fieldLabel(path), value: s.value, source: s.source, asOf: s.asOf, rowId: s.rowId ?? null });
    return s;
  };
  const need = (path, what) => { const s = input(path); if (!s) cannot(`${what} is missing`); return s.value; };
  const A = (key) => {
    if (used.has(key)) return used.get(key).value;
    const [label, unit, where] = ASSUMPTIONS[key];
    const ov = deal.overrides?.[key] ?? null;
    const rule = type ? where(rules, ctx) : null;
    if (!ov && !rule) {
      if (key === 'fcStateMonths' || key === 'fcStateLegal') cannot(`${state ? `the months and legal cost of foreclosure in ${state} are not in the rules` : 'the property has no state, so the foreclosure months and legal cost are unknown'}; give the foreclosure months and the legal cost as assumptions for this deal`);
      cannot(`the assumption "${label}" has no value; give it as an assumption for this deal`);
    }
    const confirmed = !!rule && rules.confirmed.includes(rule.ref);
    const value = ov ? ov.value : rule.value;
    used.set(key, { key, label, unit, value, ruleValue: rule?.value ?? null, ruleRef: rule?.ref ?? null, override: ov ? { value: ov.value, source: ov.source, by: ov.by, at: ov.at } : null, confirmed, provisional: !ov && !confirmed });
    return value;
  };
  // A part that cannot be worked out leaves no trace: the assumptions and inputs it looked at are not listed as used.
  const section = (fn) => {
    const before = [new Set(used.keys()), new Set(inputs.keys())];
    try { return { ok: true, ...fn() }; } catch (e) {
      for (const k of [...used.keys()]) if (!before[0].has(k)) used.delete(k);
      for (const k of [...inputs.keys()]) if (!before[1].has(k)) inputs.delete(k);
      return fail(e);
    }
  };

  if (!type) {
    return finish({ ok: false, reason: 'cannot be worked out: the property type (hotel, apartments or retail) is missing' });
  }
  const sizeUnit = TYPES[type].sizeUnit;

  // ---- Income, per-unit and cross-check values ----
  const ncf = () => {
    const noi = need('income.noi', 'net operating income');
    const size = need('property.size', `the size (${sizeUnit})`);
    const reserves = size * A('reservePerSize');
    return { noi, size, reserves, ncf: noi - reserves };
  };
  const incomeV = section(() => {
    const c = ncf();
    if (!(c.ncf > 0)) cannot('net operating income after reserves is zero or negative, so a cap rate gives no value', 'Income after reserves is zero or below');
    const cap = A('capRate'), spread = A('capSpread');
    if (!(cap - spread > 0)) cannot('the cap rate is not above its spread', 'The cap rate is not above its spread');
    return { netCashFlow: cents(c.ncf), reserves: cents(c.reserves), capRate: cap, capSpread: spread, low: cents(c.ncf / (cap + spread)), base: cents(c.ncf / cap), high: cents(c.ncf / (cap - spread)), _raw: { low: c.ncf / (cap + spread), base: c.ncf / cap, high: c.ncf / (cap - spread) } };
  });
  const perUnitV = section(() => {
    const size = need('property.size', `the size (${sizeUnit})`);
    const raw = { low: size * A('perUnitLow'), base: size * A('perUnitBase'), high: size * A('perUnitHigh') };
    if (!(raw.low > 0 && raw.base > 0 && raw.high > 0)) cannot('a per-unit value is zero');
    return { size, sizeUnit, low: cents(raw.low), base: cents(raw.base), high: cents(raw.high), _raw: raw };
  });
  const crossV = section(() => {
    const cands = [['income.assessorValue', 'the assessor\'s value'], ['income.cmbsValuation', 'the CMBS valuation']].map(([p, label]) => ({ s: input(p), label })).filter((x) => x.s);
    if (!cands.length) cannot('there is no assessor\'s value or CMBS valuation on file');
    const maxAge = A('crossCheckMaxAgeYears');
    const aged = cands.map((x) => ({ ...x, months: monthsBetween(x.s.asOf, now) }));
    const fresh = aged.filter((x) => x.months <= maxAge * 12).sort((a, b) => (a.s.asOf < b.s.asOf ? 1 : a.s.asOf > b.s.asOf ? -1 : 0));
    if (!fresh.length) cannot(`the newest valuation on file is from ${aged.map((x) => x.s.asOf).sort().at(-1)}, older than ${maxAge} years`);
    const pick = fresh[0], band = A('crossCheckBand');
    return { reference: pick.s.value, referenceIs: pick.label, asOf: pick.s.asOf, ageMonths: pick.months, band, low: cents(pick.s.value * (1 - band)), base: cents(pick.s.value), high: cents(pick.s.value * (1 + band)), _raw: { low: pick.s.value * (1 - band), base: pick.s.value, high: pick.s.value * (1 + band) } };
  });
  const chosen = incomeV.ok ? { method: 'income', v: incomeV } : perUnitV.ok ? { method: 'per-unit', v: perUnitV } : null;
  const baseValue = chosen
    ? { ok: true, method: chosen.method, low: chosen.v.low, base: chosen.v.base, high: chosen.v.high, _raw: chosen.v._raw }
    : { ok: false, reason: `cannot be worked out: ${incomeV.reason.replace('cannot be worked out: ', '')}; and for the per-unit value, ${perUnitV.reason.replace('cannot be worked out: ', '')}` };
  // The fall-back is loud: a principal must not take a per-unit figure for an income value.
  if (!incomeV.ok && perUnitV.ok) warnings.push(`${incomeV.short}, so the value is the per-unit figure, not an income value.`);
  if (incomeV.ok && perUnitV.ok && perUnitV._raw.base > 0) {
    const d = Math.abs(incomeV._raw.base - perUnitV._raw.base) / perUnitV._raw.base;
    if (d > A('disagreeWarn')) warnings.push(`The income value and the per-unit value differ by ${(d * 100).toFixed(1)} percent, more than the ${(A('disagreeWarn') * 100).toFixed(0)} percent the rules allow before a warning.`);
  }
  if (baseValue.ok && crossV.ok && crossV._raw.base > 0) {
    const d = Math.abs(baseValue._raw.base - crossV._raw.base) / crossV._raw.base;
    if (d > A('disagreeWarn')) warnings.push(`The base value (${baseValue.method}) and the cross-check value differ by ${(d * 100).toFixed(1)} percent.`);
  }
  const strip = ({ _raw, ...rest }) => rest;
  const BV = baseValue.ok ? baseValue._raw.base : null;

  // ---- Position ----
  const balanceOf = () => need('loan.balance', 'the unpaid balance');
  const owedInfo = () => {
    const balance = balanceOf();
    const owed = input('loan.owed');
    return { balance, claim: owed ? owed.value : balance, claimIsOwed: !!owed };
  };
  const ltv = section(() => {
    if (!baseValue.ok) cannot(`there is no base value (${baseValue.reason.replace('cannot be worked out: ', '')})`);
    const b = balanceOf();
    return { ltv: r6(b / BV), atLowValue: r6(b / baseValue._raw.low), atHighValue: r6(b / baseValue._raw.high), valueUsed: baseValue.method };   // the loan over the low value, and over the high value
  });
  const dscr = section(() => {
    const b = balanceOf(), rate = need('loan.rate', 'the interest rate');
    const c = ncf();
    const io = !!deal.loan?.interestOnly;
    const ds = io ? b * rate : 12 * monthlyPayment(b, rate, A('currentAmortYears'));
    return { netCashFlow: cents(c.ncf), debtService: cents(ds), interestOnly: io, dscr: r6(c.ncf / ds), rate };
  });
  const refi = section(() => {
    const { balance: b, claim, claimIsOwed } = owedInfo();   // a refinance has to clear the whole claim: the total owed figure when the deal has one
    const c = ncf();
    if (!baseValue.ok) cannot(`there is no base value (${baseValue.reason.replace('cannot be worked out: ', '')})`);
    const K = annualConstant(A('refiRate'), A('refiAmortYears')), minD = A('refiMinDscr'), maxLtv = A('refiMaxLtv');
    const byDscr = c.ncf > 0 ? c.ncf / (minD * K) : 0, byLtv = maxLtv * BV;
    const max = Math.min(byDscr, byLtv);
    return { maxNewLoan: cents(max), limitedBy: byDscr <= byLtv ? 'coverage' : 'loan-to-value', byCoverage: cents(byDscr), byLoanToValue: cents(byLtv),
      testedAgainst: claimIsOwed ? 'the total owed figure' : 'the unpaid balance', testedAmount: cents(claim), unpaidBalance: cents(b),
      shortfall: cents(Math.max(0, claim - max)), passes: claim <= max, coverageAtMarketRate: r6(c.ncf / (claim * K)), _max: max };
  });
  let maturity = null;
  { const m = input('loan.maturity'); if (m) { const months = monthsBetween(now, m.value); maturity = { date: m.value, monthsToMaturity: months }; if (months < 0) warnings.push(`The loan matured ${-months} months before this run.`); } }

  // ---- Exits ----
  const R_ = () => A('targetReturn');
  const exitResult = (name, flows, extra, balance, claimInfo) => {
    const R = R_();
    const net = flows.reduce((s, f) => s + f.amount, 0);
    const bid = presentValue(R, flows);
    const rows = flows.filter((f) => f.amount !== 0).map((f) => ({ month: f.month, amount: cents(f.amount), what: f.what }));
    return { name, netProceeds: cents(net), highestBid: cents(bid), highestBidPctOfBalance: bid > 0 ? r6(bid / balance) : null, highestBidPctOfBaseValue: bid > 0 ? r6(bid / BV) : null, noBidMeetsTarget: !(bid > 0), months: Math.max(...flows.map((f) => f.month)), flows: rows, ...extra };
  };
  const needBase = () => { if (!baseValue.ok) cannot(`there is no base value (${baseValue.reason.replace('cannot be worked out: ', '')})`); };
  const dpo = section(() => {
    needBase();
    const { balance, claim, claimIsOwed } = owedInfo();
    const pct = A('dpoPayoffPct'), months = A('dpoMonths'), fixed = A('dpoFixedCost'), costPct = A('dpoCostPct');
    R_();
    const target = pct * BV, payoff = Math.min(claim, target);
    const flows = [{ month: 0, amount: -fixed, what: 'Legal and admin cost at the start' }, { month: months, amount: payoff, what: 'Borrower pays off' }, { month: months, amount: -costPct * payoff, what: 'Cost of the payoff' }];
    return exitResult('Borrower pays off at a discount', flows, { payoff: cents(payoff), cappedAtOwed: target > claim, owedIs: claimIsOwed ? 'the total owed figure' : 'the unpaid balance' }, balance);
  });
  const modify = section(() => {
    needBase();
    if (!refi.ok) cannot(refi.reason.replace('cannot be worked out: ', ''));
    const { balance, claim, claimIsOwed } = owedInfo();
    const H = A('modHoldMonths'), rate = A('modRate'), fixed = A('modFixedCost'), serv = A('modServicingPct');
    if (H < 1) cannot('the months held must be at least 1');
    // The modified rate has no floor (a forbearance can be near zero), but 0.05 meaning 5 percent is the same slip as elsewhere: say so, and keep the value.
    if (rate > 0 && rate < 0.01) warnings.push(`The modified rate is ${Number((rate * 100).toFixed(4))} percent. If you meant ${Number((rate * 100 * 100).toFixed(4))} percent, type ${Number((rate * 100 * 100).toFixed(4))}.`);
    R_();
    const c = ncf();
    const coupon = Math.min(balance * rate, Math.max(c.ncf, 0)) / 12;
    const exitAt = Math.min(claim, refi._max);
    const flows = [{ month: 0, amount: -fixed, what: 'Legal cost of the modification at the start' }];
    for (let m = 1; m <= H; m++) { flows.push({ month: m, amount: coupon, what: 'Interest collected (no more than the property earns)' }); flows.push({ month: m, amount: -serv * balance / 12, what: 'Servicing cost' }); }
    flows.push({ month: H, amount: exitAt, what: 'Loan refinanced or paid off (no more than a new lender would lend, and no more than is owed)' });
    return exitResult('Modify the loan and hold it', flows, { monthlyInterest: cents(coupon), exitPayoff: cents(exitAt), cappedAtOwed: refi._max > claim, owedIs: claimIsOwed ? 'the total owed figure' : 'the unpaid balance' }, balance);
  });
  const fcBid = (base, months, claim, p) => {
    const price = p.salePct * base, sellCost = p.sellPct * price, netSale = price - sellCost, got = Math.min(netSale, claim);
    const flows = [{ month: 0, amount: -p.legal, what: 'Legal cost of the foreclosure at the start' }];
    for (let m = 1; m <= months; m++) flows.push({ month: m, amount: -p.carryPct * base / 12, what: 'Holding cost (taxes, insurance, upkeep)' });
    flows.push({ month: months, amount: got, what: 'Sale of the property, after selling cost' });
    return { flows, price, sellCost, netSale, got, capped: netSale > claim };
  };
  const fcParams = () => ({ salePct: A('fcSalePct'), sellPct: A('fcSellPct'), carryPct: A('fcCarryPct'), legal: A('fcStateLegal') });
  const foreclose = section(() => {
    needBase();
    const { balance, claim, claimIsOwed } = owedInfo();
    const p = fcParams(), stateMonths = A('fcStateMonths'), market = A('fcMarketingMonths');
    R_();
    const months = stateMonths + market;
    if (!(months >= 1)) cannot('the months to sell must be at least 1');
    const f = fcBid(BV, months, claim, p);
    return { ...exitResult('Foreclose, take title and sell', f.flows, { salePrice: cents(f.price), sellingCost: cents(f.sellCost), cappedAtOwed: f.capped, owedIs: claimIsOwed ? 'the total owed figure' : 'the unpaid balance', stateMonths, marketingMonths: market }, balance), _months: months, _p: p };
  });
  const exits = { dpo, modify, foreclose: foreclose.ok ? (({ _months, _p, ...rest }) => rest)(foreclose) : foreclose };

  // ---- The sensitivity grid: cap rate against months to exit, for the foreclose exit ----
  const grid = section(() => {
    if (!foreclose.ok) cannot(foreclose.reason.replace('cannot be worked out: ', ''));
    if (!incomeV.ok) cannot('the grid moves the cap rate, which needs an income value: ' + incomeV.reason.replace('cannot be worked out: ', ''));
    const { claim } = owedInfo();
    const cap0 = A('capRate'), R = R_(), c = ncf();
    const caps = rules.grid.capSteps.map((s) => r6(cap0 + s)), months = rules.grid.monthSteps.map((s) => foreclose._months + s);
    const cells = caps.map((cap) => months.map((m) => {
      if (!(cap > 0) || !(m >= 1)) return null;
      const f = fcBid(c.ncf / cap, m, claim, foreclose._p);
      return { bid: cents(presentValue(R, f.flows)), capped: f.capped };
    }));
    for (const [ref, label] of Object.entries(FIXED_RULES)) fixed.set(ref, { ref, label, confirmed: rules.confirmed.includes(ref) });
    return { what: 'Highest bid for foreclosing and selling', capRates: caps, months, cells };
  });

  return finish(null);

  function finish(early) {
    const assumptions = [...used.values()];
    const fixedRules = [...fixed.values()];
    const provisionalBecause = [...assumptions.filter((a) => a.provisional).map((a) => a.key), ...fixedRules.filter((f) => !f.confirmed).map((f) => f.ref)];
    const base = {
      ranOn: now, deal: { id: deal.id, type, state, metro: deal.property?.metro ?? null },
      notes: ['Unlevered: returns are before any borrowing.', 'Highest bid that still meets the target return under these assumptions. This is arithmetic on stated assumptions, not a recommendation.'],
      exitsWorked: early ? 0 : [dpo, modify, foreclose].filter((e) => e.ok).length,
      inputs: [...inputs.values()], assumptions, fixedRules, provisional: provisionalBecause.length > 0, provisionalBecause, warnings,
    };
    if (early) return { ...base, ...early, values: null, position: null, exits: null, grid: null };
    const claim = (() => { try { return owedInfo(); } catch { return null; } })();
    if (claim) base.notes.push(claim.claimIsOwed ? 'Payoffs and sales are capped at the total owed figure the deal gives.' : 'Payoffs and sales are capped at the unpaid balance. That ignores accrued and default interest, advances and fees, which the deal has no figure for.');
    const clean = (v) => (v.ok ? strip(v) : v);
    const asValue = (v) => (v.ok ? { ok: true, ...Object.fromEntries(Object.entries(v).filter(([k]) => !k.startsWith('_') && k !== 'ok')) } : v);
    return {
      ...base,
      values: { income: asValue(incomeV), perUnit: asValue(perUnitV), crossCheck: asValue(crossV), baseValue: baseValue.ok ? { ok: true, method: baseValue.method, low: baseValue.low, base: baseValue.base, high: baseValue.high } : baseValue },
      position: { ltv: clean(ltv), dscr: clean(dscr), refinance: refi.ok ? clean(Object.fromEntries(Object.entries(refi).filter(([k]) => k !== '_max'))) : refi, maturity },
      exits: { dpo: clean(dpo), modify: clean(modify), foreclose: exits.foreclose },
      grid: clean(grid),
    };
  }
}
