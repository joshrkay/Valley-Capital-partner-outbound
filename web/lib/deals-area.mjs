// How the area facts are shown (web/app/deals/[id]/area-panel.jsx). Pure: no data of its own and no imports. Every figure shows its value, its margin of error, the
// period or vintage it is from and which Census table it came from; a figure the Census did not publish says why, never 0 and never a dash alone.
export const AREA_NOTICE = 'This product uses the Census Bureau Data API but is not endorsed or certified by the Census Bureau.';
export const AREA_CAVEAT = 'These are survey estimates for the whole ZIP area or county, not this building\'s rent, income or occupancy. A ZIP code tabulation area is the Census Bureau\'s approximation of a postal ZIP and can differ from it.';
export const NO_ZIP = 'This deal has no ZIP code recorded, so no ZIP-area figures are shown. Add the property\'s ZIP code under Inputs, with where it came from. Nothing is guessed from the city or street.';
export const NO_COUNTY = 'This deal has no county recorded, so no county figures are shown. Add the property\'s county under Inputs, with where it came from. Nothing is guessed from the city or street.';
export const NOT_ZCTA = 'The Census tables for 2024 hold no ZIP code tabulation area for this ZIP. Post-office-box and single-building ZIPs often have none. No nearby ZIP is substituted.';
export const OUTSIDE_STATES = 'ZIP areas are stored only for AZ, CA, CO, NV and TX, so no figures are shown for this ZIP. Nothing is guessed.';
export const OUTSIDE_COUNTIES = 'County figures are stored only for the counties of the six metros, so none are shown for this county.';
export const NOT_LOADED = 'Area facts are not loaded: the Census tables have not been pulled into this tool yet, so nothing about the area is shown and the three area components of the grade do not apply.';
export const RULES_UNREADABLE = 'The area rules (area.json) could not be read, so nothing about the area is shown and the three area components of the grade read as not loaded. The rest of the page is unaffected.';
export const FIGURES_UNREADABLE = 'The area figures could not be read.';
export const UNREADABLE = 'The area facts could not be read just now, so nothing about the area is shown and the three area components of the grade read as not loaded. The rest of the page is unaffected.';
export const MIXED_PERIODS = 'The job count is County Business Patterns 2023 and the population is the American Community Survey 2020-2024, so jobs per resident mixes two periods.';
export const SAVED_RUN_LINE = 'A saved run\'s place grade does not include area facts, so it can differ from the live grade.';
export const WIDE = 'Wide margin';
export const NOT_LISTED = 'Not listed';
export const MARGIN_WORDS = 'margin of error';
export const CBP_ROWS = Object.freeze([['00', 'All sectors'], ['721', 'Accommodation'], ['722', 'Food services and drinking places'], ['44-45', 'Retail trade'], ['71', 'Arts, entertainment and recreation']]);
export const MEASURE_TITLE = Object.freeze({ rentalVacancy: 'Rental vacancy in the ZIP area', incomeRatio: 'ZIP household income against its county', jobsPerResident: 'Jobs per resident in the county' });

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const num = (v, d = 0) => v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const money = (v) => `$${num(v)}`;
const pct = (v, d = 1) => `${num(v * 100, d)}%`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const dateOf = (s) => (/^\d{4}-\d{2}-\d{2}/.test(String(s ?? '')) ? `${MONTHS[Number(s.slice(5, 7)) - 1]} ${Number(s.slice(8, 10))}, ${s.slice(0, 4)}` : 'not known');

// A figure as a pair of texts: the value, and its margin. Unit is dollars, count or share (a share is shown as a percentage, its margin in percentage points).
export function shown(f) {
  if (!f || f.ok === false) return { value: null, margin: null, why: f?.reason ?? 'Not stored' };
  const fmt = f.unit === 'dollars' ? money : f.unit === 'share' ? (v) => pct(v) : (v) => num(v);
  const margin = f.margin === null || f.margin === undefined ? 'margin of error not published' : f.unit === 'share' ? `± ${num(f.margin * 100, 1)} points` : `± ${fmt(f.margin)}`;
  return { value: fmt(f.value), margin, why: null, wide: !!f.wide };
}
// The three measures the grade reads, as text.
export function measureShown(key, m) {
  if (!m || m.ok === false && !Number.isFinite(m.value)) return { value: null, margin: null, why: m?.reason ? m.reason.replace(/^./, (x) => x.toUpperCase()) + '.' : 'Not stored.', wide: false };
  const v = key === 'rentalVacancy' ? pct(m.value) : key === 'incomeRatio' ? `${num(m.value, 2)} times the county` : `${num(m.value, 2)} jobs per resident`;
  const mg = key === 'rentalVacancy' ? `± ${num(m.margin * 100, 1)} points` : `± ${num(m.margin, 2)}`;
  if (m.ok === false) return { value: v, margin: mg, why: `${m.reason.replace(/^./, (x) => x.toUpperCase())}.`, wide: false };
  // The verdict is the component's own: the smaller of the margin over the figure and the margin over the width of the component's scale.
  const pc = (x) => `${Math.round(x * 100)} percent`;
  const rel = m.share !== undefined ? `${m.rel === null || m.rel === undefined ? 'no share of the figure' : `${pc(m.rel)} of the figure`} and ${pc(m.relScale)} of the component's scale; the smaller, ${pc(m.share)}, decides` : `${pc(m.rel)} of the figure`;
  return { value: v, margin: mg, rel, why: null, wide: !!m.wide };
}
// One County Business Patterns cell: a number, or why there is none (a flag letter), never zero for a missing one.
export function cbpCell(c) {
  if (!Array.isArray(c)) return { text: NOT_LISTED, flag: null };
  if (c[0] === null || c[0] === undefined) return { text: `Withheld (flag ${c[2] ?? 'none'})`, flag: c[2] ?? null };
  return { text: num(c[0]), flag: null };   // payroll is shown as the Census publishes it, with no unit assumed
}
export function cbpRows(cbp) {
  return CBP_ROWS.map(([code, label]) => {
    const r = cbp?.[code];
    return { code, label, listed: !!r, estab: cbpCell(r?.estab), jobs: cbpCell(r?.emp), pay: cbpCell(r?.pay), noise: r?.empNoise ?? null };
  });
}
export const vintageWords = (v) => (v?.period ? `American Community Survey 5-year, ${v.period}` : v?.vintage ? `County Business Patterns ${v.vintage}` : '');
export const locationWords = (loc) => (loc.status === 'none' ? (loc.fips !== undefined ? NO_COUNTY : NO_ZIP) : loc.status === 'not_zcta' ? NOT_ZCTA : loc.status === 'outside' ? (loc.fips !== undefined ? OUTSIDE_COUNTIES : OUTSIDE_STATES) : loc.reason ? `${loc.reason.replace(/^./, (x) => x.toUpperCase())}.` : null);
