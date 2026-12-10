// The stages of a deal and the rules for moving between them (src/dealstages.mjs). Pure; invented deals only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { STAGES, OPEN_STAGES, CLOSED_STAGES, STAGE_LABELS, REASONS, ALL_REASONS, TRANSITIONS, FLAGS, DEFAULT_CHECKS, CHECK_VALUES, MAX_MOVES, stageOf, checksOf, allowedTo, reasonsFor, runIsStale, warningsFor, checkMove } from '../src/dealstages.mjs';
import { loadGradeInputs } from '../src/dealgrade.mjs';
import { validateDeal } from '../src/dealfields.mjs';
import { gradeHotel } from './deal-kit.mjs';

const deal = (over = {}) => ({ ...gradeHotel(), runCount: 2, latest: { n: 2, ranOn: '2026-12-01', at: '2026-12-01T10:00:00.000Z', provisional: false, exitsWorked: 3, bidLow: 1, bidHigh: 2 }, updatedAt: '2026-12-01T10:00:00.000Z', stage: 'found', moves: [], ...over });
const OFF = { underwrittenNeedsRun: 'off', wonLostFromBidOnly: 'hard', bidOnProvisionalRun: 'off', bidWithIncompleteGrade: 'off', underwrittenStale: 'off' };
const reasonFor = (from, to) => { const r = reasonsFor(from, to); return r.required ? r.list[0] : null; };

test('every transition in the table is allowed and every other pair is refused, with the plain sentence', () => {
  for (const from of STAGES) for (const to of STAGES) {
    if (from === to) continue;
    const r = checkMove({ deal: deal({ stage: from }), to, reason: reasonFor(from, to), checks: OFF });
    assert.equal(r.ok, TRANSITIONS[from].includes(to), `${from} -> ${to}: ${r.why ?? ''}`);
    if (!r.ok) assert.match(r.why, /^(A deal cannot move from [A-Za-z]+ to [A-Za-z]+\.|A deal that was never bid is passed, not (won|lost)\. Only a deal at Bid can be marked (won|lost)\.)$/);
  }
  assert.deepEqual(TRANSITIONS.found, ['screened', 'passed']);
  assert.deepEqual(TRANSITIONS.bid, ['underwritten', 'won', 'lost', 'passed']);
  assert.deepEqual(allowedTo('won'), ['researching']);
  assert.deepEqual(Object.keys(TRANSITIONS), [...STAGES]);
  assert.deepEqual([...OPEN_STAGES, ...CLOSED_STAGES], [...STAGES]);
  assert.deepEqual(Object.keys(STAGE_LABELS), [...STAGES]);
});

test('passed is reachable from every open stage and from no closed one; a closed deal can only be reopened to researching, with the reason "reopened"', () => {
  for (const from of OPEN_STAGES) assert.equal(checkMove({ deal: deal({ stage: from }), to: 'passed', checks: OFF }).ok, true, from);
  for (const from of CLOSED_STAGES) {
    assert.equal(checkMove({ deal: deal({ stage: from }), to: 'passed', checks: OFF }).ok, false, from);
    assert.equal(checkMove({ deal: deal({ stage: from }), to: 'researching', reason: 'reopened', checks: OFF }).ok, true, from);
    assert.match(checkMove({ deal: deal({ stage: from }), to: 'researching', checks: OFF }).why, /needs the reason "reopened"/);
    assert.equal(checkMove({ deal: deal({ stage: from }), to: 'researching', reason: 'correction', checks: OFF }).ok, false);
  }
});

test('underwritten needs a saved run (hard), and the rule file\'s setting changes the outcome', () => {
  const none = deal({ stage: 'researching', runCount: 0, latest: null });
  assert.equal(checkMove({ deal: none, to: 'underwritten', checks: DEFAULT_CHECKS }).why, 'A deal needs a saved run before it is marked underwritten.');
  assert.equal(checkMove({ deal: none, to: 'underwritten', checks: { ...DEFAULT_CHECKS, underwrittenNeedsRun: 'off' } }).ok, true);
  assert.equal(checkMove({ deal: deal({ stage: 'researching' }), to: 'underwritten', checks: { ...DEFAULT_CHECKS, underwrittenStale: 'off' } }).ok, true, 'with a saved run');
  // The rule file's own settings reach the board.
  const G = loadGradeInputs().rules;
  assert.deepEqual(checksOf(G), DEFAULT_CHECKS);
  const changed = { ...G, board: { checks: { ...G.board.checks, underwrittenNeedsRun: 'off' } } };
  assert.equal(checkMove({ deal: none, to: 'underwritten', checks: checksOf(changed) }).ok, true);
  assert.deepEqual(checksOf(null), DEFAULT_CHECKS, 'built-in defaults when the rule file cannot be read');
  assert.deepEqual(checksOf({ board: { checks: { bidOnProvisionalRun: 'off' } } }), DEFAULT_CHECKS, 'a partial or invalid section is not used: the defaults are');
  assert.deepEqual(checksOf({ board: { checks: { ...DEFAULT_CHECKS, underwrittenNeedsRun: 'warn' } } }), DEFAULT_CHECKS, 'warn is not a value that check takes');
});

test('won and lost are refused from anything but bid (hard); turning the check off widens it', () => {
  for (const from of ['found', 'screened', 'researching', 'underwritten']) for (const to of ['won', 'lost']) {
    assert.equal(checkMove({ deal: deal({ stage: from }), to, checks: DEFAULT_CHECKS }).why, `A deal that was never bid is passed, not ${to}. Only a deal at Bid can be marked ${to}.`, `${from} -> ${to}`);
    assert.equal(checkMove({ deal: deal({ stage: from }), to, checks: { ...DEFAULT_CHECKS, wonLostFromBidOnly: 'off' } }).ok, true, `${from} -> ${to} with the check off`);
  }
  assert.equal(checkMove({ deal: deal({ stage: 'bid' }), to: 'won', checks: DEFAULT_CHECKS }).ok, true);
  assert.equal(checkMove({ deal: deal({ stage: 'bid' }), to: 'won', reason: 'outbid', checks: DEFAULT_CHECKS }).ok, false, 'won takes no reason');
  assert.equal(checkMove({ deal: deal({ stage: 'bid' }), to: 'lost', reason: 'outbid', checks: DEFAULT_CHECKS }).ok, true);
});

test('a warning is refused without its tick and accepted with it, and the move records exactly the flags that applied', () => {
  const prov = deal({ stage: 'underwritten', latest: { ...deal().latest, provisional: true } });
  const noTick = checkMove({ deal: prov, to: 'bid', checks: { ...DEFAULT_CHECKS, bidWithIncompleteGrade: 'off' } });
  assert.equal(noTick.ok, false);
  assert.match(noTick.why, /^The latest saved run is provisional: it uses rule-file values no principal has confirmed\. Tick the box to say you have seen this\.$/);
  const ticked = checkMove({ deal: prov, to: 'bid', flags: ['provisional_run'], checks: { ...DEFAULT_CHECKS, bidWithIncompleteGrade: 'off' } });
  assert.deepEqual([ticked.ok, ticked.flags], [true, ['provisional_run']]);
  // Both warnings at once: each needs its own tick; a tick for a warning that does not apply is not recorded.
  const both = checkMove({ deal: prov, to: 'bid', flags: ['provisional_run'], gradeIncomplete: true });
  assert.equal(both.ok, false);
  assert.match(both.why, /grade is incomplete/);
  const all = checkMove({ deal: prov, to: 'bid', flags: ['provisional_run', 'incomplete_grade', 'stale_run'], gradeIncomplete: true });
  assert.deepEqual([all.ok, all.flags], [true, ['provisional_run', 'incomplete_grade']]);
  const clean = checkMove({ deal: deal({ stage: 'underwritten' }), to: 'bid', flags: ['provisional_run'], checks: DEFAULT_CHECKS });
  assert.deepEqual([clean.ok, clean.flags], [true, []], 'nothing applies, so nothing is recorded');
  // Hard: refused whatever is ticked. Off: skipped.
  assert.equal(checkMove({ deal: prov, to: 'bid', flags: ['provisional_run'], checks: { ...DEFAULT_CHECKS, bidOnProvisionalRun: 'hard', bidWithIncompleteGrade: 'off' } }).ok, false);
  assert.equal(checkMove({ deal: prov, to: 'bid', checks: { ...DEFAULT_CHECKS, bidOnProvisionalRun: 'off', bidWithIncompleteGrade: 'off' } }).ok, true);
  // An unknown flag is refused.
  assert.equal(checkMove({ deal: prov, to: 'bid', flags: ['rumour'], checks: OFF }).ok, false);
  assert.deepEqual(FLAGS, ['provisional_run', 'incomplete_grade', 'stale_run']);
});

test('the stale-run warning follows the deal\'s updatedAt against the latest run\'s save time, and a move never makes a run stale', () => {
  const current = deal({ stage: 'researching', updatedAt: '2026-12-01T10:00:00.000Z' });
  assert.equal(runIsStale(current), false);
  assert.equal(runIsStale(deal({ updatedAt: '2026-12-02T10:00:00.000Z' })), true);
  assert.equal(runIsStale(deal({ latest: null })), false, 'no run, nothing to be stale');
  const stale = deal({ stage: 'researching', updatedAt: '2026-12-02T10:00:00.000Z' });
  assert.equal(checkMove({ deal: stale, to: 'underwritten', checks: DEFAULT_CHECKS }).why, 'The deal was changed after its latest saved run (this includes a change of name or address, and a deletion request). Tick the box to say you have seen this.');
  const r = checkMove({ deal: stale, to: 'underwritten', flags: ['stale_run'], checks: DEFAULT_CHECKS });
  assert.deepEqual([r.ok, r.flags], [true, ['stale_run']]);
  assert.deepEqual(warningsFor({ deal: stale, to: 'bid', checks: DEFAULT_CHECKS }), [], 'the stale warning is for the move to underwritten');
  assert.deepEqual(warningsFor({ deal: stale, to: 'underwritten', checks: DEFAULT_CHECKS }).map((w) => w.flag), ['stale_run']);
});

test('reasons are fixed codes: the right list for each move, optional except on reopening, none on a forward move', () => {
  assert.deepEqual(reasonsFor('found', 'passed'), { list: REASONS.passed, required: false });
  assert.deepEqual(reasonsFor('bid', 'lost'), { list: REASONS.lost, required: false });
  assert.deepEqual(reasonsFor('bid', 'underwritten').list, ['correction', 'new_information']);
  assert.deepEqual(reasonsFor('screened', 'found').list, ['correction', 'new_information']);
  assert.deepEqual(reasonsFor('lost', 'researching'), { list: ['reopened'], required: true });
  for (const [a, b] of [['found', 'screened'], ['screened', 'researching'], ['underwritten', 'bid'], ['bid', 'won']]) assert.deepEqual(reasonsFor(a, b).list, [], `${a} -> ${b}`);
  assert.equal(checkMove({ deal: deal({ stage: 'found' }), to: 'passed', checks: OFF }).ok, true, 'a reason is optional');
  assert.equal(checkMove({ deal: deal({ stage: 'found' }), to: 'passed', reason: 'price_gap', checks: OFF }).ok, true);
  assert.equal(checkMove({ deal: deal({ stage: 'found' }), to: 'passed', reason: 'outbid', checks: OFF }).why, 'That reason is not one of the reasons for this move.');
  assert.equal(checkMove({ deal: deal({ stage: 'found' }), to: 'screened', reason: 'price_gap', checks: OFF }).why, 'A move to Screened takes no reason.');
  assert.equal(checkMove({ deal: deal({ stage: 'found' }), to: 'passed', reason: 'a free sentence', checks: OFF }).ok, false, 'no free text');
  assert.ok(ALL_REASONS.every((r) => /^[a-z_]+$/.test(r)));
  assert.equal(new Set(ALL_REASONS).size, ALL_REASONS.length);
});

test('a deal with no stage reads as found, and a stage word that is not one is found too', () => {
  assert.equal(stageOf({}), 'found');
  assert.equal(stageOf({ stage: 'bid' }), 'bid');
  assert.equal(stageOf({ stage: 'hot' }), 'found');
  assert.equal(checkMove({ deal: { ...deal(), stage: undefined }, to: 'screened', checks: OFF }).from, 'found');
});

test('a move holds codes, numbers and the principal\'s name only; the record refuses anything else, and a 201st move', () => {
  const base = deal({ stage: 'screened', moves: [{ at: '2026-12-02T10:00:00.000Z', by: 'Pat Example', from: 'found', to: 'screened', reason: null, run: null, flags: [] }] });
  assert.doesNotThrow(() => validateDeal(base));
  const bad = (m, re) => assert.throws(() => validateDeal({ ...base, moves: [{ ...base.moves[0], ...m }] }), re);
  bad({ note: 'free text' }, /a move has a field "note"/);
  bad({ reason: 'because I said so' }, /not one of the fixed reasons/);
  bad({ from: 'hot' }, /stage that is not known/);
  bad({ at: 'noon' }, /no valid time/);
  bad({ by: '' }, /no who/);
  bad({ run: 1.5 }, /run number/);
  bad({ flags: ['x'] }, /warning that is not known/);
  assert.throws(() => validateDeal({ ...base, stage: 'hot' }), /the stage is not one of/);
  assert.throws(() => validateDeal({ ...base, moves: 'many' }), /not a list/);
  const full = deal({ stage: 'screened', moves: Array.from({ length: MAX_MOVES }, () => base.moves[0]) });
  assert.doesNotThrow(() => validateDeal(full));
  assert.throws(() => validateDeal({ ...full, moves: [...full.moves, base.moves[0]] }), /at most 200 moves/);
  const text = JSON.stringify(base.moves);
  assert.ok(!/Zephyr|Example Street|Testville/.test(text));
});

test('the module is pure: it imports nothing, and its words are plain and not advice', () => {
  const text = readFileSync(new URL('../src/dealstages.mjs', import.meta.url), 'utf8');
  assert.deepEqual([...text.matchAll(/^import .*$/gm)], []);
  assert.doesNotMatch(text.replace(/\/\/.*$/gm, ''), /recommend|should bid|good deal|\bbuy (it|this|now)\b/i);
  for (const [k, vals] of Object.entries(CHECK_VALUES)) assert.ok(vals.includes(DEFAULT_CHECKS[k]), k);
});
