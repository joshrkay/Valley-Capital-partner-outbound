// The stages of a deal and the rules for moving it between them (docs/underwriting.md section 8). Pure: it imports nothing and reads no file, network or
// clock. A deal is found, screened, researching, underwritten, bid, then won, lost or passed. The allowed moves are a table; the checks that guard some of
// them are `hard` (refused in a plain sentence), `warn` (refused until the principal ticks that they have read the warning, and the tick is recorded on the
// move) or `off`. Reasons are fixed codes, never free text. Nothing here recommends a bid.
export const STAGES = Object.freeze(['found', 'screened', 'researching', 'underwritten', 'bid', 'won', 'lost', 'passed']);
export const OPEN_STAGES = Object.freeze(['found', 'screened', 'researching', 'underwritten', 'bid']);
export const CLOSED_STAGES = Object.freeze(['won', 'lost', 'passed']);
export const STAGE_LABELS = Object.freeze({ found: 'Found', screened: 'Screened', researching: 'Researching', underwritten: 'Underwritten', bid: 'Bid', won: 'Won', lost: 'Lost', passed: 'Passed' });
export const REASONS = Object.freeze({
  passed: Object.freeze(['price_gap', 'data_too_thin', 'outside_buy_box', 'holder_not_selling', 'collateral_weak', 'capacity', 'other']),
  lost: Object.freeze(['outbid', 'seller_withdrew', 'other_route', 'diligence_issue', 'other']),
  back: Object.freeze(['correction', 'new_information']),
  reopened: Object.freeze(['reopened']),
});
export const REASON_LABELS = Object.freeze({
  price_gap: 'The price gap was too wide', data_too_thin: 'Too little data', outside_buy_box: 'Outside the buy box', holder_not_selling: 'The holder is not selling', collateral_weak: 'The collateral is weak', capacity: 'No capacity to pursue it', other: 'Another reason',
  outbid: 'Outbid', seller_withdrew: 'The seller withdrew', other_route: 'Sold by another route', diligence_issue: 'A problem found in diligence', correction: 'A correction', new_information: 'New information', reopened: 'Reopened',
});
export const ALL_REASONS = Object.freeze([...new Set(Object.values(REASONS).flat())]);
export const FLAGS = Object.freeze(['provisional_run', 'incomplete_grade', 'stale_run']);
export const FLAG_WORDS = Object.freeze({
  provisional_run: 'The latest saved run is provisional: it uses rule-file values no principal has confirmed.',
  incomplete_grade: 'The grade is incomplete: the overall figure is not enough data (or the grade could not be read).',
  stale_run: 'The deal was changed after its latest saved run (this includes a change of name or address, and a deletion request).',
});
export const MAX_MOVES = 200;
export const TRANSITIONS = Object.freeze({
  found: Object.freeze(['screened', 'passed']),
  screened: Object.freeze(['found', 'researching', 'passed']),
  researching: Object.freeze(['screened', 'underwritten', 'passed']),
  underwritten: Object.freeze(['researching', 'bid', 'passed']),
  bid: Object.freeze(['underwritten', 'won', 'lost', 'passed']),
  won: Object.freeze(['researching']),
  lost: Object.freeze(['researching']),
  passed: Object.freeze(['researching']),
});
// The settings used when the rule file's board section cannot be read: the same placeholders it ships with.
export const DEFAULT_CHECKS = Object.freeze({ underwrittenNeedsRun: 'hard', wonLostFromBidOnly: 'hard', bidOnProvisionalRun: 'warn', bidWithIncompleteGrade: 'warn', underwrittenStale: 'warn' });
export const CHECK_VALUES = Object.freeze({ underwrittenNeedsRun: ['hard', 'off'], wonLostFromBidOnly: ['hard', 'off'], bidOnProvisionalRun: ['hard', 'warn', 'off'], bidWithIncompleteGrade: ['hard', 'warn', 'off'], underwrittenStale: ['hard', 'warn', 'off'] });

// Is the stored stage or the history of moves damaged? Only a hand edit can do that. Returns a plain sentence or null. A deal with no stage and no moves (one
// stored before the board) is fine and reads as found. Nothing is repaired: the board shows such a deal as one that could not be read, and refuses to move it.
export const HISTORY_UNREADABLE = 'The stage history of this deal could not be read.';
export function historyProblem(deal) {
  if (!deal || typeof deal !== 'object' || Array.isArray(deal)) return HISTORY_UNREADABLE;
  if (deal.stage !== undefined && !STAGES.includes(deal.stage)) return HISTORY_UNREADABLE;
  if (deal.moves === undefined) return null;
  if (!Array.isArray(deal.moves)) return HISTORY_UNREADABLE;
  const isObj = (m) => m && typeof m === 'object' && !Array.isArray(m);
  const keys = ['at', 'by', 'from', 'to', 'reason', 'run', 'flags'];
  for (const m of deal.moves) {
    if (!isObj(m) || Object.keys(m).length !== keys.length || !keys.every((k) => Object.hasOwn(m, k))) return HISTORY_UNREADABLE;
    if (typeof m.at !== 'string' || Number.isNaN(Date.parse(m.at)) || typeof m.by !== 'string' || !m.by.trim()) return HISTORY_UNREADABLE;
    if (!STAGES.includes(m.from) || !STAGES.includes(m.to) || (m.reason !== null && !ALL_REASONS.includes(m.reason))) return HISTORY_UNREADABLE;
    if (m.run !== null && !(Number.isInteger(m.run) && m.run >= 1)) return HISTORY_UNREADABLE;
    if (!Array.isArray(m.flags) || !m.flags.every((f) => FLAGS.includes(f))) return HISTORY_UNREADABLE;
  }
  return null;
}
export const stageOf = (deal) => (STAGES.includes(deal?.stage) ? deal.stage : 'found');
// What is wrong with a board.checks section, in a sentence, or null when it is fine. A bad section never switches anything else off: the board falls back to
// DEFAULT_CHECKS and says so (docs/underwriting.md section 8).
export function checksProblem(checks) {
  if (!checks || typeof checks !== 'object' || Array.isArray(checks)) return 'board.checks must be a list of checks.';
  for (const [k, v] of Object.entries(checks)) {
    if (!Object.hasOwn(CHECK_VALUES, k)) return `board.checks.${k} is not a check the board has.`;
    if (!CHECK_VALUES[k].includes(v)) return `board.checks.${k} must be ${CHECK_VALUES[k].join(' or ')}.`;
  }
  for (const k of Object.keys(CHECK_VALUES)) if (!Object.hasOwn(checks, k)) return `board.checks.${k} is missing.`;
  return null;
}
// The checks to use: the rule file's board section when it is valid, else the built-in defaults.
export const checksOf = (rules) => (rules?.board?.checks !== undefined && !checksProblem(rules.board.checks) ? { ...rules.board.checks } : { ...DEFAULT_CHECKS });
// True when the board section is there but unusable, or the rules could not be read at all: the page then says the defaults are in use.
export const boardDefaultsInUse = (rules) => !rules || (rules.board !== undefined && !!checksProblem(rules.board?.checks));
export const allowedTo = (from) => [...(TRANSITIONS[from] ?? [])];
const isBack = (from, to) => OPEN_STAGES.includes(from) && OPEN_STAGES.includes(to) && OPEN_STAGES.indexOf(to) < OPEN_STAGES.indexOf(from);
const isReopen = (from, to) => CLOSED_STAGES.includes(from) && to === 'researching';
// The reasons that may go with a move, and whether one is required. A forward move takes none.
export function reasonsFor(from, to) {
  if (to === 'passed') return { list: REASONS.passed, required: false };
  if (to === 'lost') return { list: REASONS.lost, required: false };
  if (isReopen(from, to)) return { list: REASONS.reopened, required: true };
  if (isBack(from, to)) return { list: REASONS.back, required: false };
  return { list: [], required: false };
}
// Is the deal's latest saved run out of date? The signal is the deal's own updatedAt: every save of inputs or assumptions moves it, and saving a run sets the
// run's `latest.at` to the same stamp, so the run is current only while the two are equal. A move never touches updatedAt, so it never makes a run stale.
export const runIsStale = (deal) => !!deal?.latest?.at && typeof deal.updatedAt === 'string' && deal.updatedAt > deal.latest.at;

// The warnings that apply to this move, each as { flag, check, words }. `gradeIncomplete`: the overall grade is not graded (or could not be read).
export function warningsFor({ deal, to, checks = DEFAULT_CHECKS, gradeIncomplete = false }) {
  const out = [];
  if (to === 'bid') {
    if (checks.bidOnProvisionalRun !== 'off' && deal?.latest?.provisional === true) out.push({ flag: 'provisional_run', check: checks.bidOnProvisionalRun, words: FLAG_WORDS.provisional_run });
    if (checks.bidWithIncompleteGrade !== 'off' && gradeIncomplete) out.push({ flag: 'incomplete_grade', check: checks.bidWithIncompleteGrade, words: FLAG_WORDS.incomplete_grade });
  }
  if (to === 'underwritten' && checks.underwrittenStale !== 'off' && runIsStale(deal)) out.push({ flag: 'stale_run', check: checks.underwrittenStale, words: FLAG_WORDS.stale_run });
  return out;
}

// One move, checked. Returns { ok: true, from, flags } (flags: the warnings the principal ticked that applied) or { ok: false, why } in a plain sentence.
export function checkMove({ deal, to, reason = null, flags = [], checks = DEFAULT_CHECKS, gradeIncomplete = false }) {
  const from = stageOf(deal);
  const word = STAGE_LABELS;
  if (!STAGES.includes(to)) return { ok: false, why: 'That is not a stage.' };
  if (!Array.isArray(flags) || !flags.every((f) => FLAGS.includes(f))) return { ok: false, why: 'That is not a warning this board knows.' };
  const widened = checks.wonLostFromBidOnly === 'off' && OPEN_STAGES.includes(from) && (to === 'won' || to === 'lost');
  if (!TRANSITIONS[from]?.includes(to) && !widened) {
    if ((to === 'won' || to === 'lost') && OPEN_STAGES.includes(from) && checks.wonLostFromBidOnly === 'hard') return { ok: false, why: `A deal that was never bid is passed, not ${to}. Only a deal at Bid can be marked ${word[to].toLowerCase()}.` };
    return { ok: false, why: `A deal cannot move from ${word[from]} to ${word[to]}.` };
  }
  if (to === 'underwritten' && checks.underwrittenNeedsRun === 'hard' && !((deal?.runCount ?? 0) >= 1)) return { ok: false, why: 'A deal needs a saved run before it is marked underwritten.' };
  const r = reasonsFor(from, to);
  if (reason !== null && reason !== undefined && reason !== '') {
    if (!r.list.includes(reason)) return { ok: false, why: r.list.length ? 'That reason is not one of the reasons for this move.' : `A move to ${word[to]} takes no reason.` };
  } else if (r.required) return { ok: false, why: 'Reopening a closed deal needs the reason "reopened".' };
  const warns = warningsFor({ deal, to, checks, gradeIncomplete });
  for (const w of warns) {
    if (w.check === 'hard') return { ok: false, why: w.words };
    if (w.check === 'warn' && !flags.includes(w.flag)) return { ok: false, why: `${w.words} Tick the box to say you have seen this.` };
  }
  return { ok: true, from, flags: warns.filter((w) => w.check === 'warn' || w.check === 'hard').map((w) => w.flag).filter((f) => flags.includes(f)) };
}
