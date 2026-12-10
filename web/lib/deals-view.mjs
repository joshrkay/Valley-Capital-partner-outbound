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

// ---- The grade (src/dealgrade.mjs) -------------------------------------------------------------------------------------------------------------------
// Words only: strong, fair, weak. Never letters (a bank's priority is A or B, shown here in its own words). Nothing reads as advice.
export const GRADE_WORDS = 'Grade under these assumptions. Not advice.';
export const BAND_WORD = Object.freeze({ strong: 'Strong', fair: 'Fair', weak: 'Weak' });
export const BAND_CHIP = Object.freeze({ strong: 'done', fair: 'new', weak: 'stop' });
export const PART_TITLE = Object.freeze({ place: 'Place', position: 'Position', holder: 'Holder' });
export const PART_ABOUT = Object.freeze({ place: 'the property and its market', position: 'the loan against the property', holder: 'the bank that holds it' });
export const TIER_WORDS = Object.freeze({ A: 'Call first', B: 'Worth a look', none: 'Not ranked' });
export const BASIS_WORDS = Object.freeze({ sourced: 'Sourced', estimate: 'Principal\'s estimate', imprecise: 'Imprecise', rule: 'Rule-file value awaiting confirmation' });
export const NOT_ENOUGH = 'Not enough data';
export const NOT_APPLICABLE = 'Not applicable';

// "on 75% of inputs": always beside a band when the part had data on less than all of its inputs.
export const coverageWords = (part) => (part && part.coveragePercent !== null && part.coveragePercent !== undefined && part.coveragePercent < 100 ? `on ${part.coveragePercent}% of inputs` : '');
// A part in one line: "Strong 90.8, on 75% of inputs" / "Not enough data" / "Not applicable".
export const GRADE_UNAVAILABLE = 'Grade unavailable: the grade rules could not be read';
export function partLine(part) {
  if (!part) return NA;
  if (part.status === 'not_applicable') return NOT_APPLICABLE;
  if (part.status === 'not_enough_data') return part.readFailed ? `${NOT_ENOUGH} (the bank score could not be read)` : NOT_ENOUGH;
  return [`${BAND_WORD[part.band]} ${part.points.toFixed(1)}`, coverageWords(part)].filter(Boolean).join(', ');
}
// What a component's value looks like, in words and units.
export function componentValue(c, d = {}) {
  const v = c.value;
  switch (c.id) {
    case 'occupancy': case 'marketOccupancy': case 'ltv': case 'debtYield': case 'bidRoom': return percent(v, 1);
    case 'dscr': case 'incomeSupport': return ratio(v);
    case 'age': return `${v} years`;
    case 'metro': return v === 1 ? 'In a target metro' : 'Not in a target metro';
    case 'size': return `${count(v)} ${d.sizeUnit ?? ''}`.trim();
    case 'lien': return d.liens?.[v] ?? String(v);
    case 'status': return d.statuses?.[v] ?? String(v);
    case 'buyBoxSize': return v === 1 ? 'Inside the buy box range' : 'Outside the buy box range';
    case 'maturity': return v < 0 ? `Matured ${-v} months ago` : `${v} months to maturity`;
    case 'distress': case 'timing': return `${v} points`;
    case 'tier': return TIER_WORDS[v] ?? String(v);
    default: return String(v);
  }
}
// The list's three parts and the overall beside them, as text a cell shows.
export function gradeCells(grade) {
  if (!grade || grade.unavailable) return null;
  const o = grade.overall;
  return {
    parts: ['place', 'position', 'holder'].map((p) => ({ key: p, title: PART_TITLE[p], text: partLine(grade.parts[p]), status: grade.parts[p].status, band: grade.parts[p].band ?? null })),
    overall: o?.status === 'ok' ? `Overall ${BAND_WORD[o.band].toLowerCase()} ${o.points.toFixed(1)}${o.coveragePercent < 100 ? `, on ${o.coveragePercent}% of inputs` : ''}, beside the three parts` : 'Overall: not enough data',
    provisional: !!grade.provisional,
  };
}

// What the grade says about how firm it is, in plain words. The "rests only on confirmed values" sentence appears only when at least one part has a grade
// and every rule value it used is confirmed; a grade where nothing could be graded never claims it.
export function gradeStanding(grade) {
  if (!grade || grade.unavailable) return { kind: 'unavailable', text: GRADE_UNAVAILABLE };
  const showReasons = !!grade.provisional;
  if (!grade.graded) {
    const mark = (grade.provisionalBecause ?? []).includes('minShare') ? ' The minimum share of inputs a part needs is itself a placeholder value until a principal confirms it.' : '';
    return { kind: 'none', showReasons, title: `Why this is provisional (${(grade.provisionalBecause ?? []).length})`, text: `Nothing could be graded yet.${mark}` };
  }
  if (grade.provisional) return { kind: 'provisional', showReasons, title: `Why this grade is provisional (${grade.provisionalBecause.length})`, text: `Why this grade is provisional (${grade.provisionalBecause.length})` };
  return { kind: 'confirmed', showReasons, text: 'This grade rests only on confirmed values.' };
}

// A moment as words, in UTC: "Dec 10, 2026, 12:00 UTC".
export const timeWords = (s) => (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(String(s ?? '')) ? `${dateWords(s)}, ${s.slice(11, 16)} UTC` : dateWords(s));

// A part's confidence in words: "Sourced 35.25% · Principal's estimate 1.5% · ..." (the four shares of the weight that had data).
export const confidenceWords = (c) => (c ? ['sourced', 'estimate', 'imprecise', 'rule'].map((b) => `${BASIS_WORDS[b]} ${c[b]}%`).join(' · ') : null);
// How long a deal has been in its stage, and who moved it last.
export const daysWords = (n) => (typeof n === 'number' ? `${n} day${n === 1 ? '' : 's'} in this stage` : 'Days in stage not known');
export const lastMoveWords = (m) => (m ? `Last moved by ${m.by}, ${dateWords(m.at)}` : 'Not moved yet');
