// The underwriting panel's arithmetic (docs/underwriting-panel.md). Pure code: no model, no network, no file read or write.
//   1. panelAssumptionTable: every value a reviewer may challenge, by key, for one Sourcing Handoff Packet. A reviewer names a key from this
//      table or the challenge is refused. Each row carries the DOCUMENT that would settle an argument about it.
//   2. makeRerun: a reviewer proposes a different value; THIS code re-runs the Track 2 engine (src/analysis.mjs evaluatePacket) with that one
//      value changed and reports the bid. It also answers "if we paid the table's bid and the challenger is right, what do we earn?" by
//      bisection on the target return. The reviewer never states either number.
//   3. buildPanelAllowed / checkFigures: the allowed-number set (src/ic-memo.mjs buildAllowedNumberSet, plus the table) and the check that
//      every dollar and percent figure in a model's text is in it.
// Nothing here mutates the packet or the playbooks: a re-run works on copies.
import { evaluatePacket } from './analysis.mjs';
import { buildAllowedNumberSet, extractDollarFigures, extractPercentFigures, IC_MEMO_VERDICTS } from './ic-memo.mjs';

// [CONFIRM] Sanity bounds on a proposed value. They catch slips (9.5 typed for 0.095, a negative month count), not judgement.
const MIN_RATE = 0.01;            // a rate or share flagged `positive` below 1 percent is almost always a decimal slip
const MAX_MONTHS = 120;
const MAX_YEARS = 40;
const MAX_DOLLARS = 1e9;
const MIN_COVERAGE = 1;
const MAX_COVERAGE = 3;
// The implied-return search: annual unlevered return between these bounds, halved this many times (finer than a basis point).
const RETURN_FLOOR = -0.5;
const RETURN_CEILING = 1;
const BISECTION_STEPS = 40;

const isNum = (n) => typeof n === 'number' && Number.isFinite(n);
const r6 = (n) => Math.round(n * 1e6) / 1e6;

// ---- The documents that settle an argument ---------------------------------------------------------------------------------------------
const DOC = Object.freeze({
  capRate: 'A current appraisal plus closed sales comps for the submarket (cap rates on trades, not asking prices).',
  perUnit: 'Closed sales comps per key, unit or square foot for the submarket, and the appraisal\'s sales-comparison approach.',
  reserve: 'A property condition assessment and the capex budget (for a hotel, the brand\'s PIP).',
  refi: 'Written lender quotes or term sheets for a loan on this asset today (rate, amortisation, coverage and leverage limits).',
  amort: 'The note and loan agreement (payment terms and any modification).',
  hurdle: 'No document settles this: the return hurdle is the principals\' own decision.',
  dpoPayoff: 'The borrower\'s and guarantor\'s financial statements and any refinance or sale term sheet the borrower holds.',
  dpoTiming: 'The borrower\'s refinance or sale timeline in writing (term sheet, purchase contract) and the lender\'s workout file.',
  legalCost: 'Counsel\'s written fee estimate for this resolution path.',
  modTerms: 'A modification term sheet tested against the T-12 (can the property carry the modified payment?).',
  servicing: 'The servicer\'s fee schedule or quote.',
  fcSale: 'A broker opinion of value for an as-is sale after taking title, with recent distressed trades.',
  fcMarketing: 'A broker listing proposal with marketing time for comparable distressed sales.',
  fcCarry: 'Property tax bills, an insurance quote and the property operating budget.',
  fcSell: 'A broker listing proposal (commission) and the closing cost estimate.',
  fcTimeline: 'Counsel\'s foreclosure memo for the state: judicial or trustee sale, redemption rights, and the delay a bankruptcy filing or receivership would add.',
  noi: 'The T-12 operating statement tied to the current rent roll (for a hotel: the P&L and the STR report).',
  balance: 'The lender\'s payoff statement and loan payment history.',
  owed: 'An itemised payoff letter: default interest, late charges, protective and servicer advances, legal fees.',
  title: 'A title commitment with a date-down, a tax certificate, and UCC and judgment searches.',
  holder: 'The original note with its endorsements or allonges, and the recorded assignments of the mortgage or deed of trust.',
});

// ---- The table ---------------------------------------------------------------------------------------------------------------------------
// path(ctx): where the value sits in analysis-playbooks.json "assumptions". fact: the packet fact it is. condition: read, never re-run.
// unit: percent (a decimal share), dollars, dollarsPerSize, months, years, ratio, text. positive: zero is not a usable value.
const sector = (k) => (ctx) => ['sectors', ctx.sector, k];
const state = (k) => (ctx) => (ctx.state ? ['states', ctx.state, k] : null);
const fixed = (...p) => () => p;

export const PANEL_ASSUMPTIONS = Object.freeze({
  capRate: { label: 'Cap rate (base)', unit: 'percent', path: sector('capRateBase'), positive: true, settledBy: DOC.capRate },
  capSpread: { label: 'Cap rate spread (low and high values)', unit: 'percent', path: sector('capRateSpread'), settledBy: DOC.capRate },
  perUnitLow: { label: 'Value per key, unit or square foot: low', unit: 'dollarsPerSize', path: sector('perUnitLow'), positive: true, settledBy: DOC.perUnit },
  perUnitBase: { label: 'Value per key, unit or square foot: base', unit: 'dollarsPerSize', path: sector('perUnitBase'), positive: true, settledBy: DOC.perUnit },
  perUnitHigh: { label: 'Value per key, unit or square foot: high', unit: 'dollarsPerSize', path: sector('perUnitHigh'), positive: true, settledBy: DOC.perUnit },
  reservePerSize: { label: 'Yearly reserve per key, unit or square foot', unit: 'dollarsPerSize', path: sector('annualReservePerUnit'), settledBy: DOC.reserve },
  currentAmortYears: { label: 'Amortisation of the loan today, in years', unit: 'years', path: fixed('currentLoanAmortYears'), settledBy: DOC.amort },
  refiRate: { label: 'Refinancing: market interest rate', unit: 'percent', path: fixed('refiRate'), positive: true, settledBy: DOC.refi },
  refiAmortYears: { label: 'Refinancing: amortisation, in years', unit: 'years', path: fixed('refiAmortYears'), settledBy: DOC.refi },
  refiMinDscr: { label: 'Refinancing: lowest debt service coverage', unit: 'ratio', path: sector('refiMinDscr'), settledBy: DOC.refi },
  refiMaxLtv: { label: 'Refinancing: highest loan-to-value', unit: 'percent', path: fixed('refiMaxLtv'), positive: true, settledBy: DOC.refi },
  targetReturn: { label: 'Target annual return (unlevered)', unit: 'percent', path: fixed('targetUnleveredReturn'), positive: true, settledBy: DOC.hurdle },
  dpoPayoffPct: { label: 'Discounted payoff: payoff as a share of base value', unit: 'percent', path: fixed('exits', 'dpo', 'payoffPctOfBase'), positive: true, settledBy: DOC.dpoPayoff },
  dpoMonths: { label: 'Discounted payoff: months until paid', unit: 'months', path: fixed('exits', 'dpo', 'months'), positive: true, settledBy: DOC.dpoTiming },
  dpoFixedCost: { label: 'Discounted payoff: legal and admin cost at the start', unit: 'dollars', path: fixed('exits', 'dpo', 'fixedCost'), settledBy: DOC.legalCost },
  dpoCostPct: { label: 'Discounted payoff: cost as a share of the payoff', unit: 'percent', path: fixed('exits', 'dpo', 'costPct'), settledBy: DOC.legalCost },
  modHoldMonths: { label: 'Modify and hold: months held', unit: 'months', path: fixed('exits', 'modify', 'holdMonths'), positive: true, settledBy: DOC.modTerms },
  modRate: { label: 'Modify and hold: modified interest rate', unit: 'percent', path: fixed('exits', 'modify', 'rate'), settledBy: DOC.modTerms },
  modFixedCost: { label: 'Modify and hold: legal cost at the start', unit: 'dollars', path: fixed('exits', 'modify', 'fixedCost'), settledBy: DOC.legalCost },
  modServicingPct: { label: 'Modify and hold: servicing cost a year, share of balance', unit: 'percent', path: fixed('exits', 'modify', 'servicingPctPerYear'), settledBy: DOC.servicing },
  fcSalePct: { label: 'Foreclose and sell: sale price as a share of base value', unit: 'percent', path: fixed('exits', 'foreclose', 'salePctOfBase'), positive: true, settledBy: DOC.fcSale },
  fcMarketingMonths: { label: 'Foreclose and sell: months to sell after taking title', unit: 'months', path: fixed('exits', 'foreclose', 'marketingMonths'), positive: true, settledBy: DOC.fcMarketing },
  fcCarryPct: { label: 'Foreclose and sell: holding cost a year, share of base value', unit: 'percent', path: fixed('exits', 'foreclose', 'carryPctPerYear'), settledBy: DOC.fcCarry },
  fcSellPct: { label: 'Foreclose and sell: selling cost, share of the price', unit: 'percent', path: fixed('exits', 'foreclose', 'sellPct'), settledBy: DOC.fcSell },
  fcStateMonths: { label: 'Foreclose and sell: months from start to holding title (the state\'s)', unit: 'months', path: state('foreclosureMonths'), settledBy: DOC.fcTimeline },
  fcStateLegal: { label: 'Foreclose and sell: legal cost at the start (the state\'s)', unit: 'dollars', path: state('legalCost'), settledBy: DOC.legalCost },
  noi: { label: 'Net operating income (trailing twelve months)', unit: 'dollars', fact: 'noi_t12', settledBy: DOC.noi },
  loanBalance: { label: 'Unpaid loan balance', unit: 'dollars', fact: 'loan_balance', positive: true, settledBy: DOC.balance },
  totalOwed: { label: 'Total owed today (the payoff figure)', unit: 'dollars', fact: 'total_owed_payoff', positive: true, settledBy: DOC.owed },
  lienPosition: { label: 'Lien position and title', unit: 'text', condition: ({ packet }) => String(packet.facts?.lien_position?.value ?? 'not sourced'), settledBy: DOC.title },
  holderChain: { label: 'Who holds the note today (chain of title to the debt)', unit: 'text', condition: ({ evaluation }) => String(evaluation.ownershipContext?.verificationStatus ?? 'unknown'), settledBy: DOC.holder },
});

const getIn = (obj, path) => path.reduce((x, k) => (x === undefined || x === null ? undefined : x[k]), obj);
const setIn = (obj, [k, ...rest], value) => ({ ...(obj ?? {}), [k]: rest.length ? setIn(obj?.[k], rest, value) : value });
const kindOf = (def) => (def.path ? 'assumption' : def.fact ? 'input' : 'condition');
const ctxOf = ({ packet, evaluation }) => ({ sector: packet.sector, state: evaluation.metro?.state ?? null });

// ---- Formatting (the display form a reviewer copies, and the memo prints) -----------------------------------------------------------------
export const fmtMoney = (n) => (isNum(n) ? `$${Math.round(n).toLocaleString('en-US')}` : 'n/a');
export const fmtPct = (n, digits = 2) => (isNum(n) ? `${Number((n * 100).toFixed(digits))}%` : 'n/a');
export function fmtUnit(unit, value) {
  if (unit === 'text') return String(value ?? 'n/a');
  if (!isNum(value)) return 'no value';
  if (unit === 'percent') return fmtPct(value);
  if (unit === 'dollars') return fmtMoney(value);
  if (unit === 'dollarsPerSize') return value < 100 ? `$${Number(value.toFixed(2))}` : fmtMoney(value);
  if (unit === 'months') return `${value} months`;
  if (unit === 'years') return `${value} years`;
  return `${value.toFixed(2)}x`;
}

export function panelAssumptionTable({ packet, playbooks, evaluation }) {
  if (!evaluation?.ok) throw new Error('The assumption table needs a valid evaluation: evaluate the Sourcing Handoff Packet first.');
  const ctx = ctxOf({ packet, evaluation });
  const confirmed = playbooks.assumptions?.confirmed ?? [];
  return Object.entries(PANEL_ASSUMPTIONS).map(([key, def]) => {
    const path = def.path ? def.path(ctx) : null;
    const raw = def.path ? (path ? getIn(playbooks.assumptions, path) : null) : def.fact ? packet.facts?.[def.fact]?.value : def.condition({ packet, evaluation });
    const value = def.unit === 'text' ? raw : (isNum(raw) ? raw : null);
    return {
      key, label: def.label, unit: def.unit, kind: kindOf(def), value, display: fmtUnit(def.unit, value),
      // A fact is "confirmed" by its evidence, not by the rule file; only an assumption can be an unconfirmed placeholder.
      confirmed: def.path ? (!!path && confirmed.includes(path.join('.'))) : null,
      evidenceRef: def.fact ? (packet.facts?.[def.fact]?.evidenceRef ?? null) : null,
      settledBy: def.settledBy,
    };
  });
}

// Null when the value may be re-run; otherwise the sentence a reviewer is sent back.
export function validateProposedValue(row, value) {
  const def = PANEL_ASSUMPTIONS[row.key];
  if (row.kind === 'condition') return `"${row.key}" is a condition, not a number. Challenge it with proposedValue null.`;
  if (!isNum(row.value)) return `"${row.key}" has no value in this packet, so there is nothing to re-run. Challenge it with proposedValue null.`;
  if (!isNum(value)) return `proposedValue for "${row.key}" must be a finite number or null.`;
  const floor = def.positive ? 'above zero' : 'zero or more';
  if (value < 0 || (def.positive && value === 0)) return `proposedValue for "${row.key}" must be ${floor}.`;
  if (row.unit === 'percent') {
    if (value >= 1) return `proposedValue for "${row.key}" is a share written as a decimal: 0.095 means 9.5 percent. ${value} is 100 percent or more.`;
    if (def.positive && value < MIN_RATE) return `proposedValue for "${row.key}" is below 1 percent, which is almost always a slip. Write 0.095 for 9.5 percent.`;
  }
  if (row.unit === 'months' && (!Number.isInteger(value) || value > MAX_MONTHS)) return `proposedValue for "${row.key}" must be a whole number of months, at most ${MAX_MONTHS}.`;
  if (row.unit === 'years' && (!Number.isInteger(value) || value < 1 || value > MAX_YEARS)) return `proposedValue for "${row.key}" must be a whole number of years from 1 to ${MAX_YEARS}.`;
  if ((row.unit === 'dollars' || row.unit === 'dollarsPerSize') && value > MAX_DOLLARS) return `proposedValue for "${row.key}" is larger than any figure this panel handles.`;
  if (row.unit === 'ratio' && (value < MIN_COVERAGE || value > MAX_COVERAGE)) return `proposedValue for "${row.key}" must be a coverage ratio from ${MIN_COVERAGE} to ${MAX_COVERAGE}.`;
  if (value === row.value) return `proposedValue for "${row.key}" equals the table's value, so it is not a challenge.`;
  return null;
}

// ---- Re-runs --------------------------------------------------------------------------------------------------------------------------------
function applyChanges({ packet, playbooks, ctx, changes }) {
  let nextPacket = packet;
  let nextPlaybooks = playbooks;
  for (const { key, value } of changes) {
    const def = PANEL_ASSUMPTIONS[key];
    if (def.path) nextPlaybooks = { ...nextPlaybooks, assumptions: setIn(nextPlaybooks.assumptions, def.path(ctx), value) };
    else nextPacket = { ...nextPacket, facts: { ...nextPacket.facts, [def.fact]: { ...nextPacket.facts[def.fact], value } } };
  }
  return { packet: nextPacket, playbooks: nextPlaybooks };
}

const exitBid = (x) => ({ status: x?.status ?? 'missing_inputs', months: x?.months ?? null, maxBid: isNum(x?.maxBid) ? x.maxBid : null });

export function summarizeRun(evaluation) {
  const b = evaluation.baseRun;
  const names = b.exits.oreoDirect ? ['oreoDirect'] : ['dpo', 'modify', 'foreclose'];
  return {
    baseValue: b.baseValue ?? null, baseValueMethod: b.baseValueMethod ?? null,
    exits: Object.fromEntries(names.map((n) => [n, exitBid(b.exits[n])])),
    bidRange: b.bidRange ?? null,
  };
}

// rerun(changes) -> the bids with those table values changed, and what paying the TABLE's bid would earn if the changes are right.
// `changes` is [{ key, value }]; an empty list is the table itself. Throws on a key or value the table does not allow: a caller that
// passes an unchecked model value has a bug, and a silent skip would print a bid for the wrong assumption.
export function makeRerun({ packet, playbooks, metros = [], asOfDate, evaluation, table }) {
  const ctx = ctxOf({ packet, evaluation });
  const base = summarizeRun(evaluation);
  const rows = new Map(table.map((r) => [r.key, r]));
  const evaluate = (changed) => {
    const ev = evaluatePacket({ ...changed, metros, asOfDate });
    if (!ev.ok) throw new Error(`A re-run failed validation: ${ev.validation?.errors?.join('; ') ?? ev.reason}`);
    return ev;
  };
  const impliedReturn = (changed, exit, bid) => {
    const bidAt = (R) => evaluate({ ...changed, playbooks: { ...changed.playbooks, assumptions: { ...changed.playbooks.assumptions, targetUnleveredReturn: R } } }).baseRun.exits[exit]?.maxBid ?? 0;
    if (bidAt(RETURN_FLOOR) < bid) return { status: 'below_floor', value: null };
    if (bidAt(RETURN_CEILING) > bid) return { status: 'above_ceiling', value: null };
    let lo = RETURN_FLOOR;
    let hi = RETURN_CEILING;
    for (let i = 0; i < BISECTION_STEPS; i++) {
      const mid = (lo + hi) / 2;
      if (bidAt(mid) >= bid) lo = mid; else hi = mid;
    }
    return { status: 'computed', value: r6((lo + hi) / 2) };
  };
  return function rerun(changes = []) {
    for (const c of changes) {
      const row = rows.get(c.key);
      if (!row) throw new Error(`"${c.key}" is not in the assumption table.`);
      const why = validateProposedValue(row, c.value);
      if (why) throw new Error(why);
    }
    if (!changes.length) return { changes: [], ...base, returnAtTableBid: null };
    const changed = applyChanges({ packet, playbooks, ctx, changes });
    const run = summarizeRun(evaluate(changed));
    // A change to the hurdle itself has no "return at the table's bid": the return is the thing being argued.
    const movesHurdle = changes.some((c) => c.key === 'targetReturn');
    const returnAtTableBid = movesHurdle ? null : Object.fromEntries(Object.entries(base.exits)
      .filter(([, x]) => isNum(x.maxBid))
      .map(([name, x]) => [name, impliedReturn(changed, name, x.maxBid)]));
    return { changes: changes.map((c) => ({ key: c.key, value: c.value })), ...run, returnAtTableBid };
  };
}

// ---- The allowed numbers, and the check ------------------------------------------------------------------------------------------------------
function addScenario(acc, s) {
  if (!s) return;
  for (const n of [s.baseValue, s.bidRange?.low, s.bidRange?.high, ...Object.values(s.exits ?? {}).map((x) => x.maxBid)]) if (isNum(n)) acc.dollars.push(n);
  for (const r of Object.values(s.returnAtTableBid ?? {})) if (isNum(r?.value)) acc.percents.push(Math.abs(r.value * 100));
}

// Reviewers get: the evaluation and the packet's facts (as the IC memo's verifier allows) plus the table's own values. The chair's prose
// pass also gets `scenarios` (code re-runs) and `proposed` (the values under argument), because by then code has put them on the page.
export function buildPanelAllowed({ evaluation, packet, table, scenarios = [], proposed = [] }) {
  const base = buildAllowedNumberSet({ evaluation, packet });
  const acc = { dollars: [...base.dollars], percents: [...base.percents] };
  const addByUnit = (unit, value) => {
    if (!isNum(value)) return;
    if (unit === 'percent') acc.percents.push(value * 100);
    else if (unit === 'dollars' || unit === 'dollarsPerSize') acc.dollars.push(value);
  };
  for (const row of table) addByUnit(row.unit, row.value);
  for (const p of proposed) addByUnit(p.unit, p.value);
  for (const s of scenarios) addScenario(acc, s);
  return acc;
}

const NUMBER_WORD = '(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|half)';
const MAGNITUDE = '(?:million|billion|thousand|percent|per cent|basis points?|bps|dollars|mm|cap(?: rate)?)';
const UNCHECKABLE_FIGURE = new RegExp(`(?<![$\\d.,])\\b(?:\\d[\\d,]*(?:\\.\\d+)?|${NUMBER_WORD})[ -]${MAGNITUDE}\\b`, 'gi');

export function checkFigures({ text, allowed }) {
  const near = (list, fig) => list.some((n) => Math.abs(n - fig.value) <= fig.tolerance);
  const dollars = extractDollarFigures(text);
  const percents = extractPercentFigures(text);
  // A figure written without $ or % ("4.2 million", "9 percent", "a 7.5 cap", "eleven million") cannot be checked, so it is refused.
  const unverifiedNumbers = [
    ...dollars.filter((d) => !near(allowed.dollars, d)).map((d) => d.raw),
    ...percents.filter((p) => !near(allowed.percents, p)).map((p) => p.raw),
    ...[...String(text ?? '').matchAll(UNCHECKABLE_FIGURE)].map((m) => m[0].trim()),
  ];
  const usable = unverifiedNumbers.length === 0;
  return { usable, unverifiedNumbers, checkedCount: dollars.length + percents.length, verdict: usable ? IC_MEMO_VERDICTS.USABLE : IC_MEMO_VERDICTS.NOT_USABLE };
}
