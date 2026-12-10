// How the published market benchmarks are shown on the deal page (web/app/deals/[id]/market-panel.jsx). Pure: no data of its own and no imports. The matching, the
// validation and the stale test are the engine's (marketEvidenceFor, src/opportunities-market.mjs); this file only words what that returns. Display only: nothing here
// reaches the grade, the calculator, a saved run or an assumption. A figure that is not known is never shown as a dash alone or a zero.
export const CHOOSE = 'Choose a kind of property and one of the six metros to see published market benchmarks for this deal.';
export const NONE_STORED = 'No approved market benchmarks have been imported yet, so no published market figures are shown. A principal imports them by hand.';
export const UNREADABLE = 'The stored market benchmarks could not be read, so market figures are unknown. The rest of the page is unaffected.';
export const LOAD_FAILED = 'The market benchmarks could not be loaded just now, so market figures are unknown. The rest of the page is unaffected.';
export const NO_MATCH = 'Market benchmarks are stored, but none matches this deal\'s metro and kind of property.';
export const NOT_USED = 'Nothing here changes the grade, the calculator, any saved run or any assumption.';
export const STALE_WORDS = 'Stale: older than the review window, check before using';
export const CURRENT_WORDS = 'Current: within the review window';

export const wordOf = (v) => String(v).replace(/[_-]/g, ' ');
const num = (v) => v.toLocaleString('en-US', { maximumFractionDigits: 4 });
// The reported value in its own unit: a share as a percentage, dollars with a dollar sign, a count as a number.
export function valueOf(b) {
  if (b.unit === 'share') return `${(b.value * 100).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
  if (String(b.unit).startsWith('usd')) return `$${num(b.value)}`;
  return num(b.value);
}
export const unitOf = (b) => (b.unit === 'share' ? 'share of the total' : wordOf(b.unit));
export function scopeOf(s) {
  if (s?.kind === 'metro') return `Whole metro (${s.code})`;
  if (s?.kind === 'county') return `County ${s.code}`;
  if (s?.kind === 'zip') return `ZIP ${s.code}`;
  return 'Scope not stated';
}
export const unmatchedWords = (n) => `${n} stored ${n === 1 ? 'value was' : 'values were'} not geographically matched to this deal and ${n === 1 ? 'is' : 'are'} not shown. No named submarket is assigned to this deal.`;
export const missingWords = (list) => `No current figure for: ${list.map(wordOf).join(', ')}.`;
