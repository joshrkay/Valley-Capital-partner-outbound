// The grade of a deal (docs/underwriting.md section 7): three parts side by side, place (the property and its market), position (the loan against the
// property) and holder (the bank that holds it), each strong, fair or weak with its points, its coverage and its list of components. An overall figure is
// shown only beside the three parts. Pure: no file read except the rule files' loaders, no network, no clock, no model. It reads a deal, the calculator's
// result for it, the comparables group, and one stored bank-score row it is given. It imports only ./dealfields.mjs and node: modules.
//
//   - A component earns weight x lin(value) (lin clamps to 0..1 between worst and best, and worst may be above best) or weight x points[value].
//   - A part's points are 100 x earned / available, over the components that HAVE data. A component with no data is "missing": never zero, never an
//     average. Coverage is available / total weight; a part under minShare is "not enough data" with no points. A component that does not apply to the
//     deal's property type is "not applicable": out of the available weight and out of the coverage.
//   - Words only: strong, fair, weak. Never letters (bank tiers are A and B).
//   - Confidence: each scored component has one basis, the weakest of what it rests on: sourced, estimate (a principal's estimate or an override),
//     imprecise (an area figure with a wide margin of error: sourced, but about the whole ZIP area or county), or rule (a placeholder value no principal has
//     confirmed). A part's confidence is each basis's share of the weight that had data.
//   - Grade under these assumptions. Not advice.
//   - Rounding: components are unrounded until shown (points to 2 places); part points and the overall to 1 place, each rounded once from unrounded sums,
//     and the band is read from the rounded figure, so a figure and its word always agree; shares to 2 places.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TYPES, getPath, validYmd, holderKindOf } from './dealfields.mjs';
import { checksProblem } from './dealstages.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const PARTS = Object.freeze(['place', 'position', 'holder']);
export const BASES = Object.freeze(['sourced', 'estimate', 'imprecise', 'rule']);
export const WORDS = Object.freeze({
  grade: 'Grade under these assumptions. Not advice.',
  shares: 'Shares of the weight that had data, by weakest basis; they add up to 100 percent.',
  live: 'Live: read from the bank score as it is now, not frozen with the run.',
});
const BAND_WORDS = Object.freeze(['strong', 'fair', 'weak']);
const LABELS = Object.freeze({
  occupancy: 'Occupancy', marketOccupancy: 'Occupancy of comparable properties', incomeSupport: 'Income value against per-unit value', age: 'Age of the property', metro: 'In a target metro', size: 'Size',
  ltv: 'Loan to value', dscr: 'Debt service coverage', debtYield: 'Debt yield (income over unpaid balance)', bidRoom: 'Best highest bid, as a share of what is owed', lien: 'Lien position', buyBoxSize: 'Inside the buy box size range', status: 'Payment status', maturity: 'Time to maturity',
  distress: 'Bank distress points', timing: 'Bank timing points', tier: 'Bank priority',
  areaRentalTightness: 'Rental homes for rent in the ZIP area (share)', areaIncome: 'ZIP area household income against its county', areaJobBase: 'Jobs per resident in the county',
});

// ---- Loading and checking the rule file ----------------------------------------------------------------------------------------------------------
export function loadDealGrade(root = ROOT) {
  const text = readFileSync(join(root, 'dealgrade.json'), 'utf8');
  const rules = JSON.parse(text);
  validateDealGrade(rules);
  return rules;
}
// A hash of ONLY what decides a grade's points, bands and overall, taken from an explicit list (never by removing known extras, so a section added later
// cannot slip in): for every component its weight, its worst and best (or its points table) and the property types it applies to; the bands; the minimum share;
// the overall weights and must-haves; the holder's axis share. Notes, the `confirmed` list, key order, whitespace and any other top-level section (the board's,
// for example) are not in it. A saved run records it, and a run is read under the same rules when the hash is the same.
export function gradeRulesHash(rules) {
  const pick = {
    bands: { strongFrom: rules.bands?.strongFrom ?? null, fairFrom: rules.bands?.fairFrom ?? null },
    minShare: rules.minShare?.value ?? null,
    overall: { ...Object.fromEntries(PARTS.map((p) => [p, rules.overall?.[p] ?? null])), mustHave: [...(rules.overall?.mustHave ?? [])].sort() },
    holderAxisFullShare: rules.holder?.axisFullShare ?? null,
    areaMargins: { wideFrom: rules.areaMargins?.wideFrom ?? null, unusableFrom: rules.areaMargins?.unusableFrom ?? null },
    components: Object.fromEntries(PARTS.map((p) => [p, Object.fromEntries(Object.entries(rules[p]?.components ?? {}).map(([id, c]) => [id, {
      weight: c.weight ?? null, worst: c.worst ?? null, best: c.best ?? null, points: c.points ?? null, appliesTo: [...(c.appliesTo ?? [])].sort(),
    }]))])),
  };
  const canon = (v) => (Array.isArray(v) ? `[${v.map(canon).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}` : JSON.stringify(v ?? null));
  return createHash('sha256').update(canon(pick)).digest('hex').slice(0, 16);
}
// What a grade needs besides the deal: the grade rules, the buy box and the bank scoring rules (plain parsed JSON), and a hash of the grade rules'
// content, which a saved run records so a later reader knows which rules the frozen grade was made under.
// The board section is checked on its own, never inside validateDealGrade: a bad board setting must not switch the grade off.
export function validateBoard(rules) {
  if (rules?.board === undefined) return null;
  const why = checksProblem(rules.board?.checks);
  if (why) throw new Error(`dealgrade.json: ${why}`);
  return rules.board;
}
export function loadGradeInputs(root = ROOT) {
  const text = readFileSync(join(root, 'dealgrade.json'), 'utf8');
  const rules = JSON.parse(text);
  validateDealGrade(rules);
  return { rules, rulesHash: gradeRulesHash(rules), buybox: JSON.parse(readFileSync(join(root, 'buybox.json'), 'utf8')), scoring: JSON.parse(readFileSync(join(root, 'scoring.json'), 'utf8')) };
}
// The most points the bank score can give on each axis, from scoring.json's own component weights.
export function axisMaxima(scoring) {
  const out = { distress: 0, fit: 0, timing: 0 };
  for (const c of scoring?.components ?? []) if (c.axis in out && Number.isFinite(c.weight)) out[c.axis] += c.weight;
  return out;
}
export const confirmablePaths = (rules) => new Set(['bands', 'minShare', 'overall', 'holder.axisFullShare', 'areaMargins', ...PARTS.flatMap((p) => Object.keys(rules[p]?.components ?? {}).map((id) => `${p}.${id}`))]);
export function validateDealGrade(rules) {
  const bad = (m) => { throw new Error(`dealgrade.json is not valid: ${m}`); };
  if (!Array.isArray(rules.confirmed)) bad('"confirmed" must be a list.');
  if (!(rules.bands?.strongFrom > rules.bands?.fairFrom) || !(rules.bands.fairFrom > 0)) bad('bands: strongFrom must be above fairFrom, which must be above 0.');
  if (!(rules.minShare?.value > 0 && rules.minShare.value <= 1)) bad('minShare must be above 0 and at most 1.');
  const ov = rules.overall ?? {};
  const weights = PARTS.map((p) => ov[p]);
  if (!weights.every((w) => Number.isFinite(w) && w > 0) || Math.abs(weights.reduce((a, b) => a + b, 0) - 1) > 1e-9) bad('the overall weights of place, position and holder must each be above 0 and add up to 1.');
  if (!Array.isArray(ov.mustHave) || !ov.mustHave.every((p) => PARTS.includes(p))) bad('overall.mustHave must name parts: place, position or holder.');
  for (const part of PARTS) {
    const comps = rules[part]?.components;
    if (!comps || !Object.keys(comps).length) bad(`${part} has no components.`);
    const sum = Object.values(comps).reduce((a, c) => a + (Number.isFinite(c.weight) ? c.weight : NaN), 0);
    if (Math.abs(sum - 100) > 1e-9) bad(`the ${part} component weights add up to ${sum}, not 100.`);
    for (const [id, c] of Object.entries(comps)) {
      if (!READERS[part][id]) bad(`${part}.${id} has no reader: a component for an input that is not built is not accepted (list it under "pending" instead).`);
      if (!Array.isArray(c.appliesTo) || !c.appliesTo.length || !c.appliesTo.every((t) => Object.hasOwn(TYPES, t))) bad(`${part}.${id} must say which property types it applies to.`);
      for (const k of ['worst', 'best']) {
        if (c[k] === undefined) continue;
        const vals = typeof c[k] === 'object' ? Object.keys(TYPES).map((t) => c[k][t]) : [c[k]];
        if (!vals.every(Number.isFinite)) bad(`${part}.${id}.${k} must be a number, or a number for each property type.`);
      }
      if (c.worst !== undefined) {
        for (const t of Object.keys(TYPES)) { const w = typeof c.worst === 'object' ? c.worst[t] : c.worst, b = typeof c.best === 'object' ? c.best[t] : c.best; if (w === b) bad(`${part}.${id}: worst and best are the same number${typeof c.worst === 'object' ? ` for ${t}` : ''}.`); }
      }
      if (c.points && !Object.values(c.points).every((v) => Number.isFinite(v) && v >= 0 && v <= 1)) bad(`${part}.${id}: every points value must be between 0 and 1.`);
    }
  }
  if (!(rules.holder.axisFullShare > 0 && rules.holder.axisFullShare <= 1)) bad('holder.axisFullShare must be above 0 and at most 1.');
  const am = rules.areaMargins;
  if (!(am && am.wideFrom > 0 && am.unusableFrom > am.wideFrom)) bad('areaMargins: wideFrom must be above 0 and below unusableFrom.');
  const known = confirmablePaths(rules);
  for (const c of rules.confirmed) if (!known.has(c)) bad(`"${c}" in "confirmed" is not a value in the rule file. Use a path such as "place.occupancy", "bands" or "holder.axisFullShare".`);
  return rules;
}

// ---- Arithmetic ------------------------------------------------------------------------------------------------------------------------------
export const lin = (v, worst, best) => Math.min(1, Math.max(0, (v - worst) / (best - worst)));
export const bandOf = (points, rules) => (points >= rules.bands.strongFrom ? 'strong' : points >= rules.bands.fairFrom ? 'fair' : 'weak');
const r1 = (x) => Math.round(x * 10 + 1e-9) / 10;
const r2 = (x) => Math.round(x * 100 + 1e-9) / 100;
const r3 = (x) => Math.round(x * 1000 + 1e-9) / 1000;
const r4 = (x) => Math.round(x * 10000 + 1e-9) / 10000;
const r6 = (x) => Math.round(x * 1e6) / 1e6;
const monthsBetween = (from, to) => { const [ya, ma, da] = from.split('-').map(Number), [yb, mb, db] = to.split('-').map(Number); return (yb - ya) * 12 + (mb - ma) - (db < da ? 1 : 0); };
const perType = (v, type) => (typeof v === 'object' ? v[type] : v);

// ---- The readers: one per component. Each returns { missing } or { value, fraction, inputs, kind, paths } ----------------------------------------------------
// kind: direct (read straight from the deal), run (from the calculator's result), comps (from the CMBS comparables), bank (from the stored bank score).
const inp = (deal, path) => { const s = getPath(deal, path); return s ? { path, value: s.value, source: s.source, asOf: s.asOf, rowId: s.rowId ?? null } : null; };
const need = (deal, path, what) => { const s = getPath(deal, path); return s && s.value !== undefined && s.value !== null ? s : { missing: `${what} is not on the deal.` }; };
const lookup = (def, key) => (Object.hasOwn(def.points, key) ? def.points[key] : null);

// An area figure (src/area.mjs): the value and margin come from the stored Census tables, and the two thresholds that judge the margin are this rule file's own
// copy (areaMargins), so this module stays pure. A figure with a margin as large as itself is missing; a wide one counts but is `imprecise`.
function areaReader(c, def, key, paths, what) {
  const m = c.area?.measures?.[key];
  if (!m) return { missing: 'Area tables not stored yet.' };
  const inputs = paths.map((p) => inp(c.deal, p)).filter(Boolean);
  if (!Number.isFinite(m.value) || !Number.isFinite(m.margin)) return { missing: `${(m.reason ?? 'area tables not stored yet').replace(/^./, (x) => x.toUpperCase())}.`, inputs };
  if (m.margin < 0) return { missing: 'The stored margin of error could not be read.', inputs };
  // The margin is judged by the SMALLER of two shares: the margin over the figure, and the margin over the width of this component's scale |best - worst|. A zero
  // figure (the tightest market) has no first share and is judged by the second; a zero figure with a zero margin is usable. The two thresholds are this rule file's own.
  const am = c.rules.areaMargins;
  const span = Math.abs(def.best - def.worst);
  const relFig = m.value === 0 ? (m.margin === 0 ? 0 : Infinity) : m.margin / Math.abs(m.value);
  const relScale = span > 0 ? m.margin / span : Infinity;
  const share = Math.min(relFig, relScale);
  const pc = (x) => (Number.isFinite(x) ? `${Math.round(x * 100)} percent` : 'unbounded');
  if (share >= am.unusableFrom) return { missing: `The margin of error is ${pc(relFig)} of the figure and ${pc(relScale)} of this component's scale; the smaller of the two, ${pc(share)}, is at or above the ${pc(am.unusableFrom)} limit.`, inputs };
  const wide = share > am.wideFrom;
  return { value: m.value, fraction: lin(m.value, def.worst, def.best), inputs: [...inputs, { note: `${what}: ${r4(m.value)}, margin of error ${r4(m.margin)}: ${pc(relFig)} of the figure and ${pc(relScale)} of this component's scale${wide ? ', so a wide margin' : ''}. Census survey estimate for the whole area, not this building.` }], kind: 'area', paths, wide };
}
const AREA_COMPONENTS = new Set(['areaRentalTightness', 'areaIncome', 'areaJobBase']);
const READERS = {
  place: {
    occupancy(c, def) {
      const s = need(c.deal, 'income.occupancy', 'Occupancy'); if (s.missing) return s;
      return { value: s.value, fraction: lin(s.value, def.worst, def.best), inputs: [inp(c.deal, 'income.occupancy')], kind: 'direct', paths: ['income.occupancy'] };
    },
    marketOccupancy(c, def) {
      if (!c.comps) return { missing: 'There is no comparable group for this metro and property type.' };
      const o = c.comps.occupancy;
      const count = { note: `Comparable properties in the group: ${c.comps.properties}; with a usable occupancy: ${o?.n ?? 0}.` };
      if (!o || o.suppressed || o.median === null) return { missing: `Fewer than ${c.minCount} comparable properties with a usable occupancy (${o?.n ?? 0}).`, inputs: [count] };
      return { value: o.median, fraction: lin(o.median, def.worst, def.best), inputs: [count], kind: 'comps', paths: [] };
    },
    incomeSupport(c, def) {
      const v = c.result?.values;
      if (!v?.income?.ok) return { missing: 'The income value could not be worked out.' };
      if (!v?.perUnit?.ok) return { missing: 'The per-unit value could not be worked out.' };
      const ratio = v.income.base / v.perUnit.base;
      return { value: ratio, fraction: lin(ratio, def.worst, def.best), inputs: [inp(c.deal, 'income.noi'), inp(c.deal, 'property.size'), { note: 'Income base value over per-unit base value, from the calculator.' }].filter(Boolean), kind: 'run', paths: ['income.noi', 'property.size'] };
    },
    age(c, def) {
      const s = need(c.deal, 'property.yearBuilt', 'The year built'); if (s.missing) return s;
      const age = Number(c.now.slice(0, 4)) - s.value;
      return { value: age, fraction: lin(age, def.worst, def.best), inputs: [inp(c.deal, 'property.yearBuilt')], kind: 'direct', paths: ['property.yearBuilt'] };
    },
    metro(c) {
      const p = c.deal.property ?? {};
      if (p.metro) return { value: 1, fraction: 1, inputs: [{ note: 'The property is in one of the six target metros.' }], kind: 'metro', paths: [] };
      if (p.state) return { value: 0, fraction: 0, inputs: [{ note: 'Only a state is given: not in one of the six target metros.' }], kind: 'metro', paths: [] };
      return { missing: 'Neither a metro nor a state is on the deal.' };
    },
    areaRentalTightness: (c, def) => areaReader(c, def, 'rentalVacancy', ['property.zip'], 'Rental vacancy in the ZIP area'),
    areaIncome: (c, def) => areaReader(c, def, 'incomeRatio', ['property.zip', 'property.county'], 'Median household income, ZIP area over county'),
    areaJobBase: (c, def) => areaReader(c, def, 'jobsPerResident', ['property.county'], 'Jobs per resident in the county'),
    size(c, def) {
      if (!c.type) return { missing: 'The kind of property is not on the deal.' };
      const s = need(c.deal, 'property.size', 'The size'); if (s.missing) return s;
      return { value: s.value, fraction: lin(s.value, perType(def.worst, c.type), perType(def.best, c.type)), inputs: [inp(c.deal, 'property.size')], kind: 'direct', paths: ['property.size'] };
    },
  },
  position: {
    ltv(c, def) {
      const l = c.result?.position?.ltv;
      if (!l?.ok) return { missing: 'Loan to value could not be worked out.' };
      return { value: l.ltv, fraction: lin(l.ltv, def.worst, def.best), inputs: [inp(c.deal, 'loan.balance'), inp(c.deal, 'income.noi'), inp(c.deal, 'property.size'), { note: 'Unpaid balance over the base value, from the calculator; the base value comes from the income and size above.' }].filter(Boolean), kind: 'run', paths: ['loan.balance', 'income.noi', 'property.size'] };
    },
    dscr(c, def) {
      const d = c.result?.position?.dscr;
      if (!d?.ok) return { missing: 'Debt service coverage could not be worked out.' };
      return { value: d.dscr, fraction: lin(d.dscr, def.worst, def.best), inputs: [inp(c.deal, 'loan.balance'), inp(c.deal, 'loan.rate'), inp(c.deal, 'income.noi'), inp(c.deal, 'property.size')].filter(Boolean), kind: 'run', paths: ['loan.balance', 'loan.rate', 'income.noi', 'property.size'] };
    },
    debtYield(c, def) {
      const noi = getPath(c.deal, 'income.noi'), bal = getPath(c.deal, 'loan.balance');
      if (!noi) return { missing: 'Net operating income is not on the deal.' };
      if (!bal || !(bal.value > 0)) return { missing: 'The unpaid balance is not on the deal.' };
      const y = noi.value / bal.value;
      return { value: y, fraction: lin(y, def.worst, def.best), inputs: [inp(c.deal, 'income.noi'), inp(c.deal, 'loan.balance')], kind: 'direct', paths: ['income.noi', 'loan.balance'] };
    },
    bidRoom(c, def) {
      const exits = Object.values(c.result?.exits ?? {}).filter((e) => e?.ok);
      if (!exits.length) return { missing: 'No way out could be worked out.' };
      const bal = getPath(c.deal, 'loan.balance'), owed = getPath(c.deal, 'loan.owed');
      const claim = owed?.value ?? bal?.value;
      if (!(claim > 0)) return { missing: 'The unpaid balance is not on the deal.' };
      const real = exits.filter((e) => !e.noBidMeetsTarget).map((e) => e.highestBid);
      const share = real.length ? Math.max(...real) / claim : 0;
      const notes = [owed ? { note: 'Share of the total owed figure.' } : { note: 'No total owed figure: the unpaid balance was used.' }];
      if (!real.length) notes.push({ note: 'No way out has a bid that meets the target return, so the share is 0.' });
      return { value: share, fraction: lin(share, def.worst, def.best), inputs: [inp(c.deal, 'loan.balance'), inp(c.deal, 'loan.owed'), inp(c.deal, 'loan.rate'), inp(c.deal, 'income.noi'), inp(c.deal, 'property.size'), ...notes].filter(Boolean), kind: 'run', paths: ['loan.balance', 'loan.owed', 'loan.rate', 'income.noi', 'property.size'] };
    },
    lien(c, def) {
      const s = need(c.deal, 'loan.lien', 'The lien position'); if (s.missing) return s;
      return { value: s.value, fraction: lookup(def, s.value) ?? 0, inputs: [inp(c.deal, 'loan.lien')], kind: 'direct', paths: ['loan.lien'] };
    },
    buyBoxSize(c) {
      const s = need(c.deal, 'loan.balance', 'The unpaid balance'); if (s.missing) return s;
      const { minUsd, maxUsd } = c.buybox?.loanSize ?? {};
      const inside = s.value >= minUsd && s.value <= maxUsd;
      return { value: inside ? 1 : 0, fraction: inside ? 1 : 0, inputs: [inp(c.deal, 'loan.balance'), { note: `Buy box: $${minUsd.toLocaleString('en-US')} to $${maxUsd.toLocaleString('en-US')}.` }], kind: 'direct', paths: ['loan.balance'] };
    },
    status(c, def) {
      const s = need(c.deal, 'loan.paymentStatus', 'The payment status'); if (s.missing) return s;
      return { value: s.value, fraction: lookup(def, s.value) ?? 0, inputs: [inp(c.deal, 'loan.paymentStatus')], kind: 'direct', paths: ['loan.paymentStatus'] };
    },
    maturity(c, def) {
      const s = need(c.deal, 'loan.maturity', 'The maturity date'); if (s.missing) return s;
      const months = monthsBetween(c.now, s.value);
      return { value: months, fraction: lin(months, def.worst, def.best), inputs: [inp(c.deal, 'loan.maturity'), { note: months < 0 ? `Matured ${-months} months ago.` : `${months} months to maturity.` }], kind: 'direct', paths: ['loan.maturity'] };
    },
  },
  holder: {
    distress(c, def) {
      if (!Number.isFinite(c.bank.distress)) return { missing: 'The stored bank score has no distress figure.' };
      const full = axisMaxima(c.scoring).distress * c.rules.holder.axisFullShare;
      return { value: c.bank.distress, fraction: lin(c.bank.distress, 0, full), inputs: [{ note: `Bank distress points ${c.bank.distress}, full marks at ${r2(full)}.` }], kind: 'bank', paths: [] };
    },
    timing(c, def) {
      if (!Number.isFinite(c.bank.timing)) return { missing: 'The stored bank score has no timing figure.' };
      const full = axisMaxima(c.scoring).timing * c.rules.holder.axisFullShare;
      return { value: c.bank.timing, fraction: lin(c.bank.timing, 0, full), inputs: [{ note: `Bank timing points ${c.bank.timing}, full marks at ${r2(full)}.` }], kind: 'bank', paths: [] };
    },
    tier(c, def) {
      const key = c.bank.filtered || !c.bank.tier ? 'none' : c.bank.tier;
      return { value: key, fraction: lookup(def, key) ?? 0, inputs: [{ note: c.bank.filtered ? 'The bank is outside the bank filters, so it has no priority.' : `The bank's stored priority.` }], kind: 'bank', paths: [] };
    },
  },
};

// ---- The basis of a component's weight ---------------------------------------------------------------------------------------------------------------
function basisOf(r, c) {
  const estimateIn = (paths) => paths.some((p) => getPath(c.deal, p)?.source === 'principal_estimate');
  switch (r.kind) {
    case 'direct': return estimateIn(r.paths) ? 'estimate' : 'sourced';
    case 'metro': return c.deal.startedFrom ? 'sourced' : 'estimate';   // a metro copied from a row is sourced; one typed is the principal's
    case 'run': return c.result?.provisional ? 'rule' : (Object.keys(c.deal.overrides ?? {}).length || estimateIn(r.paths)) ? 'estimate' : 'sourced';
    case 'comps': return c.compsConfirmed ? 'sourced' : 'rule';
    case 'area': return estimateIn(r.paths) ? 'estimate' : r.wide ? 'imprecise' : 'sourced';   // the weaker of a principal's estimate of where the property is, and a wide margin
    case 'bank': return c.scoring?._calibration && c.bank && !c.bank.provisional ? 'sourced' : 'rule';
    default: return 'rule';
  }
}
// Did an area component earn points? Then the two margin thresholds decided something, and count as used.
const kindsUsedArea = (parts, only) => only.some((p) => parts[p]?.status === 'ok' && parts[p].components.some((x) => x.status === 'scored' && AREA_COMPONENTS.has(x.id)));
const emptyShares = () => ({ sourced: 0, estimate: 0, imprecise: 0, rule: 0 });
// Shares in percent, rounded to 2 places by the largest remainder so the displayed shares add up to exactly 100.00 (in hundredths: 10000).
export function roundShares(exact) {
  const total = BASES.reduce((s, b) => s + exact[b], 0);
  if (!(total > 0)) return Object.fromEntries(BASES.map((b) => [b, 0]));
  const scaled = BASES.map((b) => ({ b, v: exact[b] / total * 10000 }));   // in hundredths of a percent
  const floors = scaled.map((x) => ({ ...x, f: Math.floor(x.v + 1e-9) }));
  let left = 10000 - floors.reduce((s, x) => s + x.f, 0);
  const order = [...floors].sort((a, b) => (b.v - b.f) - (a.v - a.f) || BASES.indexOf(a.b) - BASES.indexOf(b.b));
  for (const x of order) { if (left <= 0) break; x.f += 1; left -= 1; }
  return Object.fromEntries(floors.map((x) => [x.b, x.f / 100]));
}

// ---- A part --------------------------------------------------------------------------------------------------------------------------------------------------
function buildPart(part, c) {
  const defs = c.rules[part].components;
  const components = [];
  for (const [id, def] of Object.entries(defs)) {
    const base = { id, label: LABELS[id] ?? id, weight: def.weight, appliesTo: def.appliesTo };
    if (c.type && !def.appliesTo.includes(c.type)) { components.push({ ...base, status: 'not_applicable', reason: `Does not apply to ${TYPES[c.type].label.toLowerCase()} properties.` }); continue; }
    if (AREA_COMPONENTS.has(id) && !c.area) { components.push({ ...base, status: 'not_applicable', reason: c.areaOmitted ? 'Area facts are not part of a saved run.' : 'Area facts are not loaded.' }); continue; }
    if (AREA_COMPONENTS.has(id) && !c.type) { components.push({ ...base, status: 'missing', missing: 'The kind of property is not on the deal.', inputs: [] }); continue; }
    let r = READERS[part][id](c, def);
    // A value or a fraction that is not a finite number (a bank figure that is null, absent, a string or NaN) is missing, never 0 and never NaN.
    if (!r.missing && ((typeof r.value === 'number' && !Number.isFinite(r.value)) || !Number.isFinite(r.fraction))) r = { missing: 'The figure is missing or is not a number.', inputs: [] };
    if (r.missing) { components.push({ ...base, status: 'missing', missing: r.missing, inputs: (r.inputs ?? []).filter(Boolean) }); continue; }
    const basis = basisOf(r, c);
    const worst = def.worst === undefined ? null : perType(def.worst, c.type), best = def.best === undefined ? null : perType(def.best, c.type);
    components.push({ ...base, status: 'scored', value: r.value, worst, best, fraction: r.fraction, points: r.fraction * def.weight, basis, inputs: r.inputs.filter(Boolean), _kind: r.kind });
  }
  const applicable = components.filter((x) => x.status !== 'not_applicable');
  const total = applicable.reduce((s, x) => s + x.weight, 0);
  const scored = applicable.filter((x) => x.status === 'scored');
  const available = scored.reduce((s, x) => s + x.weight, 0);
  const earned = scored.reduce((s, x) => s + x.points, 0);
  const coverage = total > 0 ? available / total : 0;
  const shown = components.map(({ points, _kind, ...x }) => (x.status === 'scored' ? { ...x, points: r2(points) } : x));
  const out = { status: 'ok', total, available, earned: r3(earned), coverage: r4(coverage), coveragePercent: Math.round(coverage * 100), components: shown, kinds: scored.map((x) => ({ id: x.id, kind: x._kind })) };
  if (part === 'place') out.pending = c.rules.place.pending ?? [];
  if (coverage + 1e-12 < c.rules.minShare.value) return { ...out, status: 'not_enough_data', points: null, band: null, reason: `Only ${out.coveragePercent} percent of the inputs have data; at least ${Math.round(c.rules.minShare.value * 100)} percent are needed.`, confidence: null };
  const points = r1(100 * earned / available);
  const shares = emptyShares();
  for (const x of scored) shares[x.basis] += x.weight / available * 100;
  out.points = points; out.exact = r6(100 * earned / available); out.band = bandOf(points, c.rules);
  out.confidence = roundShares(shares);
  out.exactShares = Object.fromEntries(BASES.map((b) => [b, r6(shares[b])]));
  return out;
}

// A certificate is a number: "012345" and "12345" are the same bank. The key a stored bank row must have is exactly fdic:<that number>.
export const certKey = (cert) => (/^\d{1,6}$/.test(String(cert ?? '')) && Number(cert) > 0 ? `fdic:${Number(cert)}` : null);

function holderPart(c) {
  const kind = holderKindOf(c.deal);
  const cert = getPath(c.deal, 'loan.fdicCert')?.value;
  const none = (status, reason, extra = {}) => ({ status, points: null, band: null, coverage: status === 'not_applicable' ? null : 0, coveragePercent: status === 'not_applicable' ? null : 0, reason, components: [], confidence: null, ...extra });
  // A certificate typed on a deal whose holder is not a bank is not used, and the page says so (no silent ignoring).
  const unused = cert ? { note: 'The FDIC certificate on the deal is not used, because the holder is not a bank.' } : {};
  if (kind === 'trust') return none('not_applicable', 'Held in a securitised trust. A special servicer decides, and the bank score does not apply. No servicer scoring exists yet.', unused);
  if (kind === 'other') return none('not_applicable', 'The bank score covers banks only, so a holder that is not a bank cannot be graded on it.', unused);
  if (!cert) return none('not_enough_data', 'The deal names no bank (FDIC certificate), so there is no bank score to read.');
  if (c.bankError) return none('not_enough_data', 'The bank score could not be read.', { readFailed: true });
  // The row must be the right bank: its key is exactly fdic:<the deal's certificate>. Any other row is no row.
  const want = certKey(cert);
  const row = c.bank && want && c.bank.key === want ? c.bank : null;
  if (!row) return none('not_enough_data', 'No stored bank score was found for this certificate.');
  const part = buildPart('holder', { ...c, bank: row });
  part.bank = { key: row.key, tier: row.tier ?? null, score: Number.isFinite(row.score) ? row.score : null, period: row.period ?? null, provisional: !!row.provisional, filtered: !!row.filtered, ...(typeof row.name === 'string' && row.name ? { name: row.name } : {}) };
  part.notScored = { fit: Number.isFinite(row.fit) ? row.fit : null };
  if (row.filtered) part.flag = 'Outside the bank filters.';
  part.live = true;
  return part;
}

// ---- The overall and the provisional mark ------------------------------------------------------------------------------------------------------------------------
export function combineParts(parts, rules) {
  const ok = PARTS.filter((p) => parts[p]?.status === 'ok');
  const excluded = PARTS.filter((p) => parts[p] && parts[p].status !== 'ok').map((p) => ({ part: p, status: parts[p].status, reason: parts[p].reason ?? null }));
  const basis = ok;
  if (!rules.overall.mustHave.every((p) => ok.includes(p))) {
    const miss = rules.overall.mustHave.filter((p) => !ok.includes(p));
    return { status: 'not_enough_data', points: null, band: null, basis, excluded, coverage: null, reason: `${miss.join(' and ')} ${miss.length > 1 ? 'have' : 'has'} no grade.`, confidence: null };
  }
  const wsum = basis.reduce((s, p) => s + rules.overall[p], 0);
  const exact = basis.reduce((s, p) => s + rules.overall[p] * parts[p].exact, 0) / wsum;   // parts' exact points (3 places) so the figure is rounded once
  const points = r1(exact);
  // Coverage of the overall: the weight of each part that has a grade, times that part's own coverage, over the weight of every part that can apply.
  const applicable = PARTS.filter((p) => parts[p] && parts[p].status !== 'not_applicable');
  const cov = applicable.reduce((s, p) => s + rules.overall[p] * (parts[p].status === 'ok' ? parts[p].coverage : 0), 0) / applicable.reduce((s, p) => s + rules.overall[p], 0);
  const conf = emptyShares();   // from the parts' exact shares, rounded once at the end
  for (const p of basis) for (const b of BASES) conf[b] += rules.overall[p] / wsum * ((parts[p].exactShares ?? parts[p].confidence)?.[b] ?? 0);
  return { status: 'ok', points, exact: r6(exact), band: bandOf(points, rules), basis, excluded, coverage: r4(cov), coveragePercent: Math.round(cov * 100), confidence: roundShares(conf) };
}

// ---- The grade ---------------------------------------------------------------------------------------------------------------------------------------------------------
// deal: the stored record. result: underwrite() for today (or null). comps: the comparables group for the deal's metro and type (or null), with
// compsConfirmed (are the three comparables values confirmed) and minCount. bank: one stored bank-score row, or null; bankError: the read failed.
// only: which parts to compute (the saved run freezes place and position). Returns the grade; nothing is stored.
export function gradeDeal({ deal, result = null, comps = null, compsConfirmed = false, minCount = 5, bank = null, bankError = false, area = null, areaOmitted = false, rules, buybox, scoring, now, only = PARTS }) {
  if (!validYmd(now)) throw new Error('A grade needs today\'s date as year-month-day.');
  const c = { deal, result, comps, compsConfirmed, minCount, bank, bankError, area, areaOmitted, rules, buybox, scoring, now, type: deal.property?.type ?? null };
  const parts = {};
  for (const p of only) parts[p] = p === 'holder' ? holderPart(c) : buildPart(p, c);
  const scored = (p) => (parts[p]?.status === 'ok' ? (parts[p].kinds ?? parts[p].components.filter((x) => x.status === 'scored').map((x) => ({ id: x.id, kind: p === 'holder' ? 'bank' : null }))) : []);
  // What the grade used, for the provisional mark.
  const confirmed = new Set(rules.confirmed);
  const usedPaths = new Set();
  const because = [];
  for (const p of only) if (parts[p].status === 'ok') for (const x of parts[p].components) if (x.status === 'scored') usedPaths.add(`${p}.${x.id}`);
  if (only.includes('holder') && parts.holder?.status === 'ok') usedPaths.add('holder.axisFullShare');
  const anyGraded = only.some((p) => parts[p].status === 'ok');
  if (anyGraded) { usedPaths.add('bands'); usedPaths.add('minShare'); }
  if (kindsUsedArea(parts, only)) usedPaths.add('areaMargins');
  // A part that reads "not enough data" was decided by the minimum share, so that value counts as used, even when nothing at all was graded.
  if (only.some((p) => parts[p].status === 'not_enough_data')) usedPaths.add('minShare');
  const overall = combineParts(parts, rules);
  if (only.length === PARTS.length && overall.status === 'ok') usedPaths.add('overall');
  for (const p of usedPaths) if (!confirmed.has(p)) because.push(p);
  const kindsUsed = new Set(only.flatMap((p) => scored(p).map((k) => k.kind)));
  if (kindsUsed.has('run') && result?.provisional) for (const k of result.provisionalBecause ?? []) because.push(`underwriting: ${k}`);
  if (kindsUsed.has('comps') && !compsConfirmed) because.push('comps: the comparables values are placeholders');
  if (kindsUsed.has('bank')) { if (!scoring?._calibration) because.push('scoring.json has no calibration note'); if (parts.holder?.bank?.provisional) because.push('the bank score row is provisional'); }
  const grade = { schema: 1, asOf: now, words: WORDS.grade, graded: anyGraded, parts, ...(only.length === PARTS.length ? { overall } : {}), provisional: because.length > 0, provisionalBecause: because };
  for (const p of only) delete grade.parts[p].kinds;
  return grade;
}

// What a saved run keeps: the place and position parts only, with the hash of the rules they were made under. It holds no text from the deal: the
// components list inputs by path, value, source, date and row id, and notes in the grade's own words. The holder part is not frozen: it reads a live
// bank score outside the deal.
export function freezeGrade(args) {
  const g = gradeDeal({ ...args, only: ['place', 'position'], bank: null, area: null, areaOmitted: true });   // area facts are not frozen into a saved run (docs/area.md)
  return { schema: g.schema, asOf: g.asOf, rulesHash: args.rulesHash ?? null, area: 'not_included', provisional: g.provisional, provisionalBecause: g.provisionalBecause, place: g.parts.place, position: g.parts.position, holder: 'live' };
}

// The grade as a saved run shows it. The place and position parts are the frozen ones, with the bands they had when the run was saved. The holder part is
// read today, with today's rules and bank score, and is labelled so. If the grade rules are the same as when the run was saved (same hash), the overall is
// worked out from the three parts as before. If they have changed, the frozen parts are never put under today's bands or weights: there is NO overall
// for the saved run (the current grade is the place to look), and the page says the rules have changed.
export function gradeFromRun({ frozen, deal, rules, buybox, scoring, bank = null, bankError = false, now, rulesHash = null }) {
  const h = gradeDeal({ deal, result: null, comps: null, bank, bankError, rules, buybox, scoring, now, only: ['holder'] });
  const parts = { place: frozen.place, position: frozen.position, holder: h.parts.holder };
  const same = !!frozen.rulesHash && frozen.rulesHash === rulesHash;
  const base = { schema: 1, asOf: frozen.asOf, words: WORDS.grade, parts, rulesHash: frozen.rulesHash ?? null, fromRun: true, rulesChanged: !same };
  if (!same) {
    const because = [...new Set([...(frozen.provisionalBecause ?? []), ...h.provisionalBecause])];
    return { ...base, graded: PARTS.some((p) => parts[p]?.status === 'ok'), overall: null, provisional: because.length > 0, provisionalBecause: because };
  }
  const overall = combineParts(parts, rules);
  const because = [...new Set([...(frozen.provisionalBecause ?? []), ...h.provisionalBecause, ...(overall.status === 'ok' && !rules.confirmed.includes('overall') ? ['overall'] : [])])];
  return { ...base, graded: PARTS.some((p) => parts[p]?.status === 'ok'), overall, provisional: because.length > 0, provisionalBecause: because };
}
