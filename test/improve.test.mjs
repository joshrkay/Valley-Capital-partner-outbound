// The improvement loop (src/improve.mjs): method versions, verdicts, the first-touch scoreboard and the report. Invented data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { makeDir, put, account, ctxWith, SENDER, sent, loadJson, REPO } from './kit.mjs';
import { readJson, readJsonl } from '../src/store.mjs';
import { loadRules } from '../src/rules.mjs';
import { loadCreKnowledge } from '../src/cre-veteran.mjs';
import { writeEngagementDraft } from '../src/engagement.mjs';
import {
  LEDGER_REL, UNTAGGED, MODEL_WRITTEN, loadMethods, validateMethods, methodVersion, recordVerdict, latestVerdicts, firstTouchCases,
  compareVersions, buildImprovementReport, runImprovementReport, renderImprovementReport, renderMethods,
} from '../src/improve.mjs';

const DAY = '2026-12-10';
const NOW = new Date(`${DAY}T15:00:00Z`);
const methods = loadMethods();
const withChallenger = (element, over = {}) => ({
  ...methods,
  review: { ...methods.review, minCases: 3, ...over.review },
  elements: { ...methods.elements, [element]: { ...methods.elements[element], challenger: 'v2', challengerShare: 0.5, ...over.element } },
});
const event = (accountId, type, date) => ({ type, accountId, date });
const draftRec = (accountId, over = {}) => ({ account: accountId, step: 2, channel: 'email', model: null, method: { element: 'first_touch', version: 'v1', seat: 'special_assets', sector: 'hospitality' }, ...over });

test('the shipped methods file is valid, every element has a champion and no challenger runs until a principal adds one', () => {
  for (const [id, e] of Object.entries(methods.elements)) {
    assert.equal(e.challenger, null, id);
    assert.equal(methodVersion({ methods, element: id, key: 'any-case' }), e.champion);
  }
  assert.match(renderMethods(methods), /First touch \(first_touch\)\n {2}champion v1; no challenger/);
});

test('a methods file with a bad threshold, an unknown good result or a challenger equal to the champion is refused', () => {
  const broken = (change) => { const m = structuredClone(methods); change(m); return () => validateMethods(m); };
  assert.throws(broken((m) => { m.review.minCases = 0; }), /minCases/);
  assert.throws(broken((m) => { m.review.minLift = 1; }), /minLift/);
  assert.throws(broken((m) => { m.elements.ownership.good = ['correct']; }), /every good result/);
  assert.throws(broken((m) => { m.elements.ownership.challenger = 'v1'; }), /different version/);
  assert.throws(broken((m) => { m.elements.ownership.challengerShare = 0.9; }), /challengerShare/);
  assert.throws(broken((m) => { delete m.elements.first_touch; }), /first_touch element is required/);
  assert.throws(broken((m) => { delete m.elements.first_touch.derived; }), /must be marked derived/);
  assert.throws(broken((m) => { delete m.review.minZ; }), /minZ/);
  assert.throws(() => methodVersion({ methods, element: 'nope', key: 'x' }), /Unknown element/);
});

test('a case always lands on the same version, and the challenger gets about its share', () => {
  const m = withChallenger('first_touch', { element: { challengerShare: 0.25 } });
  const keys = Array.from({ length: 2000 }, (_, i) => `account-${i}`);
  const first = keys.map((key) => methodVersion({ methods: m, element: 'first_touch', key }));
  assert.deepEqual(keys.map((key) => methodVersion({ methods: m, element: 'first_touch', key })), first);
  const share = first.filter((v) => v === 'v2').length / keys.length;
  assert.ok(share > 0.2 && share < 0.3, `challenger share ${share}`);
});

test('a principal records a verdict; it is validated, named, and the latest one on a case stands', () => {
  const dir = makeDir();
  const rec = recordVerdict({ dir, methods, element: 'ownership', key: 'lead-001', result: 'wrong_seat', by: 'Pat Example', now: NOW });
  assert.deepEqual({ version: rec.version, date: rec.date, by: rec.by }, { version: 'v1', date: DAY, by: 'Pat Example' });
  recordVerdict({ dir, methods, element: 'ownership', key: 'lead-001', result: 'right', by: 'Pat Example', now: NOW });
  const split = withChallenger('ownership');
  assert.throws(() => recordVerdict({ dir, methods: split, element: 'ownership', key: 'lead-002', result: 'right', by: 'Pat Example' }), /Say which version did this case/);
  assert.throws(() => recordVerdict({ dir, methods, element: 'ownership', key: 'lead-002', result: 'right', version: 'v2', by: 'Pat Example' }), /not a version of ownership/);
  recordVerdict({ dir, methods: split, element: 'ownership', key: 'lead-002', result: 'right', version: 'v2', by: 'Pat Example', now: NOW });
  const latest = latestVerdicts(readJsonl(join(dir, LEDGER_REL)));
  assert.deepEqual(latest.map((v) => [v.key, v.result, v.version]), [['lead-001', 'right', 'v1'], ['lead-002', 'right', 'v2']]);

  const bad = (over, pattern) => assert.throws(() => recordVerdict({ dir, methods, element: 'ownership', key: 'lead-003', result: 'right', by: 'Pat Example', ...over }), pattern);
  bad({ result: 'correct' }, /not a result for ownership/);
  bad({ by: undefined }, /--by NAME is required/);
  bad({ key: ' ' }, /--key is required/);
  bad({ element: 'first_touch', result: 'replied' }, /worked out from the touch log/);
  bad({ element: 'pricing' }, /Unknown element/);
  assert.equal(readJsonl(join(dir, LEDGER_REL)).length, 3);
});

test('a sent touch is credited with the best thing that followed it, before the next touch went out', () => {
  const touches = [
    sent('replied-bank', 2, 'email', '2026-10-01'), event('replied-bank', 'reply', '2026-10-04'), event('replied-bank', 'meeting', '2026-10-09'),
    sent('quiet-bank', 2, 'email', '2026-10-01'),
    sent('recent-bank', 2, 'email', '2026-12-05'), event('recent-bank', 'reply', '2026-12-06'),
    sent('slow-bank', 2, 'email', '2026-06-01'), event('slow-bank', 'reply', '2026-11-01'),
    sent('later-bank', 2, 'email', '2026-10-01'), sent('later-bank', 5, 'email', '2026-10-20'), event('later-bank', 'reply', '2026-10-22'),
    sent('optout-bank', 2, 'email', '2026-10-01'), event('optout-bank', 'opt_out', '2026-10-02'),
    sent('letter-bank', 1, 'letter', '2026-10-01'), event('letter-bank', 'bounce', '2026-10-03'),
  ];
  const drafts = [
    draftRec('replied-bank'), draftRec('quiet-bank'), draftRec('recent-bank'), draftRec('slow-bank'), draftRec('later-bank'), draftRec('optout-bank'),
    draftRec('letter-bank', { step: 1, channel: 'letter', method: undefined, seat: 'loan_officer' }),
    draftRec('never-sent-bank'),
  ];
  const cases = firstTouchCases({ drafts, touches, asOfDate: DAY, replyWindowDays: 21 });
  const by = Object.fromEntries(cases.map((c) => [c.key, c]));
  assert.equal(cases.length, 7, 'a draft that never went out is not a case');
  assert.equal(by['replied-bank:2'].result, 'meeting');
  assert.equal(by['quiet-bank:2'].result, 'sent_no_reply');
  assert.equal(by['recent-bank:2'].result, null, 'inside the reply window it is undecided even with a reply, so new sends do not flatter a new version');
  assert.equal(by['slow-bank:2'].result, 'sent_no_reply', 'a reply five months on is outside the window every case is judged on');
  assert.equal(by['later-bank:2'].result, 'sent_no_reply', 'the reply came after step 5, so step 5 earned it');
  assert.equal(by['optout-bank:2'].result, 'opt_out');
  assert.deepEqual({ result: by['letter-bank:1'].result, version: by['letter-bank:1'].version, seat: by['letter-bank:1'].seat }, { result: 'bounce', version: UNTAGGED, seat: 'loan_officer' });

  const modelCase = firstTouchCases({ drafts: [draftRec('model-bank', { method: undefined, model: 'some-model' })], touches: [sent('model-bank', 2, 'email', '2026-10-01')], asOfDate: DAY, replyWindowDays: 21 });
  assert.equal(modelCase[0].version, MODEL_WRITTEN);
});

test('a comparison is flagged only when both versions have enough decided cases, and the lift clears the bar', () => {
  const m = withChallenger('ownership');
  const element = m.elements.ownership;
  const t = (cases, good) => ({ cases, good, rate: cases ? good / cases : null });
  const compare = (byVersion) => compareVersions({ element, byVersion, review: m.review }).status;
  assert.equal(compareVersions({ element: methods.elements.ownership, byVersion: {}, review: m.review }).status, 'NO_CHALLENGER');
  assert.equal(compare({ v1: t(10, 5) }), 'TOO_FEW');
  assert.equal(compare({ v1: t(10, 5), v2: t(2, 2) }), 'TOO_FEW');
  assert.equal(compare({ v1: t(10, 5), v2: t(10, 7) }), 'NO_CLEAR_DIFFERENCE', 'twenty points on ten cases each could be chance');
  assert.equal(compare({ v1: t(40, 10), v2: t(40, 24) }), 'CHALLENGER_AHEAD');
  assert.equal(compare({ v1: t(40, 24), v2: t(40, 10) }), 'CHAMPION_HOLDS');
  assert.equal(compare({ v1: t(100, 50), v2: t(100, 52) }), 'NO_CLEAR_DIFFERENCE');
});

test('the report scores every element, names what is unmeasured, and lists a leading challenger for a principal to decide', () => {
  const m = withChallenger('ownership');
  const verdict = (key, version, result, date = '2026-11-15') => ({ type: 'verdict', element: 'ownership', key, version, result, date });
  const verdicts = [
    ...['a', 'b', 'c', 'd'].map((k, i) => verdict(`v1-${k}`, 'v1', i < 1 ? 'right' : 'wrong_seat')),
    ...['a', 'b', 'c'].map((k) => verdict(`v2-${k}`, 'v2', 'right')),
    verdict('old', 'v1', 'right', '2026-01-05'),
  ];
  const firstTouches = [
    { key: 'x:2', date: '2026-11-01', version: 'v1', seat: 'special_assets', sector: 'hospitality', result: 'replied' },
    { key: 'y:2', date: '2026-11-02', version: 'v1', seat: 'servicer', sector: 'retail', result: 'sent_no_reply' },
    { key: 'z:2', date: '2026-12-08', version: 'v1', seat: 'servicer', sector: 'retail', result: null },
  ];
  const report = buildImprovementReport({ methods: m, verdicts, firstTouches, since: '2026-06-01', asOfDate: DAY });
  const el = Object.fromEntries(report.elements.map((e) => [e.id, e]));
  assert.deepEqual(report.toDecide, ['ownership']);
  assert.deepEqual({ cases: el.ownership.byVersion.v1.cases, good: el.ownership.byVersion.v1.good }, { cases: 4, good: 1 }, 'the verdict before --since is left out');
  assert.equal(el.ownership.byVersion.v2.rate, 1);
  assert.deepEqual({ cases: el.first_touch.overall.cases, pending: el.first_touch.overall.pending, rate: el.first_touch.overall.rate }, { cases: 2, pending: 1, rate: 0.5 });
  assert.equal(el.first_touch.bySeat.servicer.pending, 1);
  assert.ok(report.unmeasured.includes('underwriting') && !report.unmeasured.includes('ownership'));
  const text = renderImprovementReport(report);
  assert.match(text, /CHALLENGER_AHEAD: v2 is ahead of v1 by 75\.0 points\. A principal decides/);
  assert.match(text, /For a principal to decide: ownership\./);
  assert.match(text, /Underwriting \(underwriting\).*\n {2}No cases yet\. Truth comes from:/);
  assert.throws(() => buildImprovementReport({ methods: m, verdicts, firstTouches, since: 'last month', asOfDate: DAY }), /--since must be/);
});

// A researched bank account whose letter went on 1 November, so the next step is the email.
function world(acct) {
  const dir = makeDir();
  put(dir, `facts/${acct.id}.json`, []);
  put(dir, 'senders.json', { senders: [SENDER] });
  put(dir, `accounts/${acct.id}.json`, acct);
  put(dir, 'touches.jsonl', `${JSON.stringify({ ...sent(acct.id, 1, 'letter', '2026-11-01'), institution: acct.name })}\n`);
  put(dir, `research/${acct.id}.json`, { riskScreen: { approach: 'ok', reasons: [] } });
  return dir;
}

test('an engagement draft carries its method tag, a challenger writes with its own template, and the report reads it back from disk', () => {
  const rules = loadRules();
  const { knowledge } = loadCreKnowledge();
  const acct = account();
  const dir = world(acct);
  const draft = (over) => writeEngagementDraft({ dir, account: acct, sector: 'hospitality', metro: 'Phoenix', senderId: 'pat', date: '2026-11-10', ctx: { ...ctxWith(), touches: readJsonl(join(dir, 'touches.jsonl')) }, rules, knowledge, now: NOW, ...over });
  const stored = () => readJson(join(dir, 'drafts', acct.id, '2-email.json'));

  assert.equal(draft({}).methodVersion, null);
  assert.equal(stored().method, undefined, 'with no methods passed the draft is untagged, as before');

  const r = draft({ methods });
  assert.equal(r.status, 'draft', JSON.stringify(r.errors));
  assert.deepEqual(stored().method, { element: 'first_touch', version: 'v1', seat: 'special_assets', sector: 'hospitality' });

  // With a challenger running, the account's own hash decides the arm; the subject must follow whichever arm it landed on.
  const split = { ...methods, elements: { ...methods.elements, first_touch: { ...methods.elements.first_touch, challenger: 'v2', challengerShare: 0.5 } } };
  const onChallenger = methodVersion({ methods: split, element: 'first_touch', key: acct.id }) === 'v2';
  const champion = knowledge.seats.special_assets.emailPlaybook;
  const variantKnowledge = { ...knowledge, seats: { ...knowledge.seats, special_assets: { ...knowledge.seats.special_assets, emailPlaybookVersions: { v2: { ...champion, subject: 'A direct note buyer' } } } } };
  const tagged = draft({ methods: split, knowledge: variantKnowledge });
  assert.equal(tagged.methodVersion, onChallenger ? 'v2' : 'v1');
  assert.equal(stored().subject === 'A direct note buyer', onChallenger, 'the subject follows the version the account landed on');
  assert.equal(draft({ methods: split }).methodVersion, 'v1', 'with no variant for the seat, the champion writes it and is the one tagged');

  put(dir, 'touches.jsonl', `${[sent(acct.id, 1, 'letter', '2026-11-01'), sent(acct.id, 2, 'email', '2026-11-10'), event(acct.id, 'reply', '2026-11-12')].map((t) => JSON.stringify(t)).join('\n')}\n`);
  recordVerdict({ dir, methods, element: 'ownership', key: acct.id, result: 'right', by: 'Pat Example', now: NOW });
  const before = readFileSync(join(REPO, 'methods.json'), 'utf8');
  const { report, path } = runImprovementReport({ dir, methods, now: NOW });
  const el = Object.fromEntries(report.elements.map((e) => [e.id, e]));
  assert.deepEqual(el.first_touch.byVersion.v1.results, { replied: 1 });
  assert.equal(el.first_touch.bySector.hospitality.rate, 1);
  assert.equal(el.ownership.overall.good, 1);
  assert.equal(path, join(dir, 'reports', `improvement-${DAY}.json`));
  assert.deepEqual(readJson(path).toDecide, []);
  assert.equal(readFileSync(join(REPO, 'methods.json'), 'utf8'), before, 'the report never edits the methods file');
});

test('the module calls no model and no network', () => {
  const source = readFileSync(join(REPO, 'src', 'improve.mjs'), 'utf8');
  assert.doesNotMatch(source, /fetch\(|anthropic|node:https?|child_process/i);
  assert.ok(loadJson('methods.json').elements.first_touch.derived);
});
