// Comparables from the CMBS loans the tool already holds (sources/edgar/loans.json, written by src/sources/edgar.mjs), per metro and property
// type: how many properties, and the median and quartiles of implied cap rate (net operating income over valuation), value per key, unit or
// square foot, occupancy and debt service coverage, with the range of valuation dates. Pure: it reads a loans object it is given.
//
// WHAT THE STORED FIELDS ARE, AND HOW DIRTY. The filing's figures are the trust's, as the servicer last reported them: a valuation is often
// the one made when the trust was formed (years old), the net operating income is "the most recent" with no period stored here (it may not
// be a full year), a special-servicing loan's figures can be stale, a portfolio loan can repeat one valuation on each property, and some
// are zero or missing. So each measure has its own filter, and the page says how many properties each filter left out and why. A group with
// fewer than `minCount` usable properties for a measure shows the count only, never quartiles (and no group ever names a property).
//
// Context for the firm's principals only, like every deal figure: no model-facing action loads sources/edgar/loans.json through this.
import { TYPES, validYmd } from './dealfields.mjs';
import { monthsBetween } from './underwrite.mjs';

const typeOf = (p) => (Object.hasOwn(TYPES, p?.sector ?? '') ? p.sector : null);   // 'mixed (may include retail)' is not a type this tool values
export const sizeOf = (p, type) => (type === 'retail' ? p.squareFeet : p.units);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// Linear interpolation between order statistics (the common spreadsheet QUARTILE.INC and Excel's PERCENTILE.INC).
export function quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}
export function summarize(values, minCount) {
  const s = [...values].sort((a, b) => a - b);
  if (s.length < minCount) return { n: s.length, suppressed: true, median: null, q1: null, q3: null };
  return { n: s.length, suppressed: false, median: quantile(s, 0.5), q1: quantile(s, 0.25), q3: quantile(s, 0.75) };
}
// Occupancy as a share: a fraction (0.92) is kept; a number above 1 and up to 100 is read as a percent; anything else is dropped.
export function occupancyShare(v) {
  const o = num(v);
  if (o === null || o <= 0) return null;
  return o <= 1 ? o : o <= 100 ? o / 100 : null;
}

export const EXCLUSIONS = Object.freeze({
  noIncome: 'net operating income missing, zero or negative',
  noValuation: 'valuation missing or zero',
  portfolioValuation: 'one valuation repeated across the loan\'s properties (a portfolio figure)',
  staleValuation: 'valuation older than the limit, or undated',
  capOutOfBand: 'implied cap rate outside the allowed band',
  noSize: 'size missing',
  badOccupancy: 'occupancy missing or not a share',
  badCoverage: 'coverage missing, zero or above 10',
});

// loans: the stored object, keyed by loan key. rules: underwriting.json's `comps`. now: YYYY-MM-DD.
export function buildComps({ loans = {}, rules, now }) {
  if (!validYmd(now)) throw new Error('Comparables need today\'s date as year-month-day.');
  const [capLo, capHi] = rules.capBand, maxAge = rules.maxValuationAgeYears * 12, minCount = rules.minCount;
  const groups = new Map();
  const group = (cbsa, label, type) => {
    const k = `${cbsa}|${type}`;
    if (!groups.has(k)) groups.set(k, { cbsa, label, type, properties: 0, cap: [], perSize: [], occupancy: [], dscr: [], dates: [], excluded: Object.fromEntries(Object.keys(EXCLUSIONS).map((e) => [e, 0])) });
    return groups.get(k);
  };
  let propertiesSeen = 0;
  for (const loan of Object.values(loans ?? {})) {
    if (!loan || !Array.isArray(loan.properties)) continue;
    // A valuation that appears on two or more properties of one loan is the portfolio's, not each property's.
    const counts = new Map();
    for (const p of loan.properties) { const v = num(p?.valuation); if (v) counts.set(v, (counts.get(v) ?? 0) + 1); }
    for (const p of loan.properties) {
      const type = typeOf(p);
      if (!type || !p.metro?.cbsa) continue;
      propertiesSeen++;
      const g = group(p.metro.cbsa, p.metro.label ?? p.metro.cbsa, type);
      g.properties++;
      const noi = num(p.noi), val = num(p.valuation), size = num(sizeOf(p, type));
      // Valuation-based measures: the valuation must exist, be this property's own, and be recent enough.
      let valuationOk = false;
      if (!(val > 0)) { g.excluded.noValuation++; }
      else if (counts.get(val) > 1) { g.excluded.portfolioValuation++; }
      else if (!validYmd(p.valuationDate) || monthsBetween(p.valuationDate, now) > maxAge || monthsBetween(p.valuationDate, now) < 0) { g.excluded.staleValuation++; }
      else valuationOk = true;
      if (valuationOk) {
        g.dates.push(p.valuationDate);
        if (size > 0) g.perSize.push(val / size); else g.excluded.noSize++;
        if (!(noi > 0)) g.excluded.noIncome++;
        else { const cap = noi / val; if (cap < capLo || cap > capHi) g.excluded.capOutOfBand++; else g.cap.push(cap); }
      }
      const occ = occupancyShare(p.occupancy);
      if (occ === null) g.excluded.badOccupancy++; else g.occupancy.push(occ);
      const d = num(p.dscr);
      if (!(d > 0 && d <= 10)) g.excluded.badCoverage++; else g.dscr.push(d);
    }
  }
  const out = [...groups.values()].sort((a, b) => (a.cbsa + a.type < b.cbsa + b.type ? -1 : 1)).map((g) => {
    const dates = [...g.dates].sort();
    return {
      cbsa: g.cbsa, label: g.label, type: g.type, properties: g.properties,
      cap: summarize(g.cap, minCount), valuePerSize: { ...summarize(g.perSize, minCount), unit: g.type === 'hospitality' ? 'key' : g.type === 'multifamily' ? 'unit' : 'square foot' },
      occupancy: summarize(g.occupancy, minCount), coverage: summarize(g.dscr, minCount),
      valuationDates: dates.length ? { earliest: dates[0], latest: dates.at(-1) } : null,
      excluded: g.excluded,
    };
  });
  return { builtOn: now, minCount, maxValuationAgeYears: rules.maxValuationAgeYears, capBand: [capLo, capHi], propertiesSeen, groups: out,
    notes: ['From CMBS trusts\' monthly filings, as the servicer last reported them. Valuations are often years old; net operating income may not be a full year.', 'A measure with fewer usable properties than the minimum shows its count only.'] };
}

export const compsFor = (comps, cbsa, type) => comps?.groups?.find((g) => g.cbsa === String(cbsa) && g.type === type) ?? null;
