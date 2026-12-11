// How the published market benchmarks are shown on the deal page (web/app/deals/[id]/market-panel.jsx). Pure: no data of its own and no imports. The matching, the
// validation and the stale test are the engine's (marketEvidenceFor, src/opportunities-market.mjs); this file only words what that returns. Display only: nothing here
// reaches the grade, the calculator, a saved run or an assumption. A figure that is not known is never shown as a dash alone or a zero.
export const CHOOSE = 'Choose a kind of property and one of the six metros to see published market benchmarks for this deal.';
export const NONE_STORED = 'No approved market benchmarks have been imported yet, so no published market figures are shown. A principal imports them by hand.';
export const EMPTY_FILE = 'A market benchmarks file is stored, but it holds no figures, so no published market figures are shown. A principal imports them by hand.';
export const UNREADABLE = 'The stored market benchmarks could not be read, so market figures are unknown. The rest of the page is unaffected.';
export const RULES_UNREADABLE = 'The rules the stored market benchmarks are checked against could not be read, so market figures are unknown. The rest of the page is unaffected.';
export const LOAD_FAILED = 'The market benchmarks could not be loaded just now, so market figures are unknown. The rest of the page is unaffected.';
export const NONE_FOR_KIND = 'Market benchmarks are stored, but none is for this deal\'s metro and kind of property.';
export const NO_SCOPE_MATCH = 'Market benchmarks are stored for this deal\'s metro and kind of property, but none is metro-wide or for this deal\'s county or ZIP code.';
export const NOT_USED = 'Nothing here changes the grade, the calculator, any saved run or any assumption.';
export const STALE_WORDS = 'Stale: older than the review window, check before using';
export const CURRENT_WORDS = 'Current: within the review window';
export const NEW_TAB = ' (opens in a new tab)';
export const CAPTION = 'Published market benchmarks for this deal\'s metro and kind of property';

export const wordOf = (v) => String(v).replace(/[_-]/g, ' ');
const num = (v, d) => v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
// The published value in its own unit: a share as a percentage (never 0.0% for a figure that is not zero), dollars with a dollar sign (cents when not whole), a count as a number.
export function valueOf(b) {
  if (b.unit === 'share') {
    const p = b.value * 100;
    if (p !== 0 && Math.abs(p) < 0.05) return `${Number(p.toPrecision(2)).toLocaleString('en-US', { maximumFractionDigits: 20 })}%`;
    return `${num(p, 1)}%`;
  }
  if (String(b.unit).startsWith('usd')) return `$${Number.isInteger(b.value) ? num(b.value, 0) : num(b.value, 2)}`;
  return num(b.value, Number.isInteger(b.value) ? 0 : 2);
}
// A share is occupancy, vacancy or a cap rate: it is "of" something different for each, so the unit says only that the figure is a percentage.
export const UNIT_WORDS = Object.freeze({
  'usd-per-key': 'dollars per hotel room', 'usd-per-unit': 'dollars per unit', 'usd-per-sf': 'dollars per square foot',
  share: 'percent', 'usd-per-unit-month': 'dollars per unit per month', 'usd-per-sf-year': 'dollars per square foot per year',
  'usd-per-occupied-room-night': 'dollars per occupied room night', 'usd-per-available-room-night': 'dollars per available room night',
  rooms: 'rooms', units: 'units', 'square-feet': 'square feet', transactions: 'transactions',
});
export const unitOf = (b) => UNIT_WORDS[b.unit] ?? wordOf(b.unit);
// Where a figure applies: the metro's label or the county's name with the code in brackets; a code with no known name shows the code alone.
export function scopeOf(s, { metros = [], counties = [] } = {}) {
  if (s?.kind === 'metro') { const n = metros.find((m) => m.cbsa === s.code)?.label; return n ? `Whole metro: ${n} (${s.code})` : `Whole metro ${s.code}`; }
  if (s?.kind === 'county') { const n = counties.find((c) => c.fips === s.code)?.name; return n ? `County: ${n} (${s.code})` : `County ${s.code}`; }
  if (s?.kind === 'zip') return `ZIP ${s.code}`;
  return 'Scope not stated';
}
// The sentence about stored values left out for not being geographically matched. What the page knows is the count and whether a sub-market is recorded on the deal and used, so there
// are four cases: nothing recorded (the page assigns no named sub-market), a recorded sub-market whose figures are shown, sub-markets recorded but none used, and a recorded list that cannot be read.
export const LEFT_OUT_MODES = ['none', 'shown', 'unused', 'unreadable'];
export function leftOutMode(sub) {
  if (sub?.listUnreadable) return 'unreadable';
  if (sub?.rowsShown > 0) return 'shown';
  if ((sub?.recorded ?? []).length > 0) return 'unused';
  return 'none';
}
export function unmatchedWords(n, mode = 'none') {
  const one = n === 1, head = `${n} stored ${one ? 'value was' : 'values were'} not geographically matched to this deal`;
  if (mode === 'shown') return `${head} and ${one ? 'is' : 'are'} not for a sub-market recorded on this deal, so ${one ? 'is' : 'are'} not shown.`;
  if (mode === 'unused') return `${head} and ${one ? 'is' : 'are'} not shown. A sub-market is recorded on this deal, but it is not used, so none of these is shown for it.`;
  if (mode === 'unreadable') return `${head} and ${one ? 'is' : 'are'} not shown. The sub-markets recorded on this deal could not be read, so none is used.`;
  return `${head} and ${one ? 'is' : 'are'} not shown. No named sub-market is assigned to this deal.`;
}
export const missingWords = (list) => `No current figure for: ${list.map(wordOf).join(', ')}.`;

// The sentence beside the links to the opportunity review (web/app/deals/[id]/opportunity-links.jsx). `link.several`: the loan has several properties; `link.differs`: which of
// metro, kind, ZIP and county of the deal differ from the loan's single property. Nothing when neither.
const PART = { metro: 'metro', kind: 'kind of property', ZIP: 'ZIP code', county: 'county' };
export function collateralNote(link) {
  if (!link) return null;
  if (link.several) return 'This loan has several properties. The collateral review works out their locations and kinds of property from the loan\'s filing, not from this deal, so the two pages can show different figures.';
  const names = (link.differs ?? []).map((k) => PART[k]);
  if (!names.length) return null;
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  return `The collateral review works out the location and kind of property for its benchmarks its own way, from the loan's filing together with this deal's recorded values. The loan and this deal differ in: ${list}. So the two pages can show different figures.`;
}
// A row's key: the stored id alone can repeat (two stored records may carry the same id), so the position is part of it.
export const rowKey = (b, i) => `${b?.id ?? 'row'}-${i}`;

// Beside the links, when this page shows figures for a recorded sub-market: the collateral review does not use that record. (Only the page's own data decides; see deals-ops.mjs.)
export const submarketNote = (link) => (link?.submarketRows ? 'This page also shows benchmarks for a sub-market a principal recorded for this deal. The collateral review does not use a recorded sub-market, so it does not show those figures.' : null);
