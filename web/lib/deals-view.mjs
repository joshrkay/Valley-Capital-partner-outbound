// How a deal is shown (web/app/deals/). Pure: no data of its own. Every rate is shown as a percentage with its unit, every dollar figure with its
// cents, and every number that came from somewhere with where from and as of when.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const NA = '–';
const finite = (v) => typeof v === 'number' && Number.isFinite(v);

export const dateWords = (s) => (/^\d{4}-\d{2}-\d{2}/.test(String(s ?? '')) ? `${MONTHS[Number(s.slice(5, 7)) - 1]} ${Number(s.slice(8, 10))}, ${s.slice(0, 4)}` : NA);
export function dollars(v, { cents = true } = {}) {
  if (!finite(v)) return NA;
  const a = Math.abs(v);
  const body = a.toLocaleString('en-US', { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 });
  return `${v < 0 ? '−' : ''}$${body}`;
}
export const dollarsWhole = (v) => dollars(v, { cents: false });
// A decimal as a percentage: 0.065 -> "6.50%". `digits` is the decimals shown.
export const percent = (v, digits = 2) => (finite(v) ? `${(v * 100).toFixed(digits)}%` : NA);
export const ratio = (v, digits = 2) => (finite(v) ? `${v.toFixed(digits)}x` : NA);
export const count = (v) => (finite(v) ? v.toLocaleString('en-US') : NA);
export const monthsWords = (n) => (finite(n) ? `${n} month${n === 1 ? '' : 's'}` : NA);

// What goes in an input box for a stored value, in the form a person types it (6.5 for 6.5 percent, 9,000,000 for dollars). The same as the engine's
// typed() in src/dealfields.mjs (a test compares them): a save counts a box as changed only when its text differs from this.
export function typed(kind, v) {
  if (v === undefined || v === null) return '';
  switch (kind) {
    case 'money': return Number(v).toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 });
    case 'percent': return String(Number((v * 100).toFixed(4)));
    case 'count': return Number(v).toLocaleString('en-US');
    case 'year': return String(v);
    default: return String(v);
  }
}
// The same for an assumption, by its unit.
export function typedAssumption(unit, v) {
  if (v === undefined || v === null) return '';
  if (unit === 'percent') return String(Number((v * 100).toFixed(4)));
  if (unit === 'dollars' || unit === 'dollarsPerSize') return typed('money', v);
  return String(v);
}
export function shownAssumption(unit, v) {
  if (!finite(v)) return NA;
  if (unit === 'percent') return percent(v);
  if (unit === 'dollars') return dollarsWhole(v);
  if (unit === 'dollarsPerSize') return dollars(v, { cents: !Number.isInteger(v) });
  if (unit === 'months') return monthsWords(v);
  if (unit === 'years') return `${v} year${v === 1 ? '' : 's'}`;
  if (unit === 'ratio') return ratio(v);
  return String(v);
}
// The unit a person types an assumption in, for the hint beside its box.
export const UNIT_HINT = Object.freeze({ percent: 'percent, such as 6.5', dollars: 'dollars', dollarsPerSize: 'dollars', months: 'whole months', years: 'whole years', ratio: 'a number such as 1.25' });

// "Bank's tape, as of Nov 30, 2026" and, for a copied number, where it was copied from.
export function sourceWords(s, sources) {
  if (!s) return '';
  const label = sources[s.source] ?? s.source;
  return `${label}, as of ${dateWords(s.asOf)}`;
}

// What a run where no way out could be worked out says, on the list and on the page: it is a true record of what was known, never a finished calculation.
export const NOT_WORKED_OUT = 'Not worked out: inputs are missing';

// One output's status line for a part that could not be worked out: the reason as the calculator wrote it.
export const cannot = (x) => (x && x.ok === false ? x.reason : null);

// The deals list: the newest first, each with what the list shows.
export function listRow(deal, summary, titleOf) {
  const l = summary.latest;
  return {
    id: deal.id, title: titleOf(deal), type: summary.type, metro: summary.metro ?? summary.state ?? NA,
    balance: summary.balance, baseValue: summary.baseValue, ltv: summary.ltv,
    bidLow: l?.bidLow ?? null, bidHigh: l?.bidHigh ?? null, notWorked: !!l && l.exitsWorked === 0, noBid: !!l && l.exitsWorked > 0 && (l.bidLow ?? null) === null, ranOn: l?.ranOn ?? null, provisional: l ? !!l.provisional : null, runs: deal.runCount ?? 0,
  };
}
