// Fixes after the independent check of the lanes work (src/sweep.mjs, src/lanes.mjs, lanes.json). No network: a fake Agent API.
// Every bank, person and page is invented (.test hosts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeDir, put, models, loadJson, REPO, account } from './kit.mjs';
import { runSweep, readSweep, renderSweep, buildSweepPrompt, buildSweepRequest, sweepConfig, checkFacts, TOPICS } from '../src/sweep.mjs';
import { loadLanes, validateLanes, laneDue } from '../src/lanes.mjs';
import { forgetInFolder } from '../src/forget.mjs';
import { runJob } from '../src/platform/worker.mjs';

const NOW = new Date('2026-12-09T12:00:00Z');
const DAY = 86400000;
const topics = [...TOPICS];
const buybox = loadJson('buybox.json');
const M = (over = {}) => ({ ...models(), sweep: { ...models().sweep, ...over } });
const KEY = { PERPLEXITY_API_KEY: 'test-key' };
const SHIPPED = loadLanes(undefined, { topics });
const LANES = SHIPPED.map((l) => ({ ...l, enabled: true }));
const SEC = 'https://www.sec.gov/Archives/edgar/data/1/zephyr-10k.htm';
const SNIP = 'In the second quarter, the hotel loan of $6.0 million was placed on non-accrual status. The bank agreed to a consent order.';
const loan = (over = {}) => ({ topic: 'problem_loan', scope: 'loan', statement: 'A hotel loan was placed on non-accrual.', sourceUrl: SEC, sourceDate: '2026-01-15', quote: 'the hotel loan of $6.0 million was placed on non-accrual status', amountUsd: 6000000, propertyType: 'hospitality', ...over });
const ev = (over = {}) => ({ topic: 'event', scope: 'category', statement: 'The bank agreed to a consent order.', sourceUrl: SEC, sourceDate: '2026-08-01', quote: 'The bank agreed to a consent order', ...over });
const agentOut = ({ facts = [], cost = 0.01, results } = {}) => ({ status: 'completed', model: 'm', error: null, usage: { cost: { total_cost: cost } },
  output: [{ type: 'search_results', results: results ?? [{ id: 1, url: SEC, title: 't', snippet: SNIP }] }, { type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ identity: 'identified', facts, notFound: [] }) }] }] });
function fake(answer = () => agentOut({ facts: [loan()] })) {
  const calls = [];
  return { calls, fetchImpl: async (url, init) => { const body = JSON.parse(init.body); calls.push(body); return { status: 200, text: async () => JSON.stringify(answer(body, calls.length)) }; } };
}
const bank = (cert, over = {}) => ({ key: `fdic:${cert}`, cert: String(cert), name: `Zephyr Test Bank ${cert}`, city: 'Anytown', state: 'CO', tier: 'A', score: 100 - (Number(cert) % 100), latestRepdte: '20260930', signals: [], website: `www.zephyr${cert}.test`, ...over });
function world(n = 3) {
  const items = Array.from({ length: n }, (_, i) => bank(101 + i));
  const dir = makeDir();
  put(dir, 'candidates/latest.json', { latestRepdte: '20260930', provisional: false, items });
  put(dir, 'candidates/decisions.json', {});
  put(dir, 'suppression.json', { entries: [] });
  put(dir, 'sources/fdic/institutions.json', {});
  put(dir, 'sources/edgar/filers.json', Object.fromEntries(items.map((i) => [i.key, { bank: i.key, ciks: { '0000000001': { status: 'confirmed', filer: 'Zephyr Holdings' } } }])));
  return dir;
}
const run = (dir, params, f, over = {}) => runSweep({ dir, models: M(), buybox, lanes: LANES, params, env: KEY, fetchImpl: f.fetchImpl, now: NOW, sleep: async () => {}, ...over });
const rec = (dir, k = '101') => readSweep({ dir, key: `fdic:${k}` });
const lane0 = (over = {}) => ({ id: 'example-lane', name: 'Example', purpose: 'One line.', topics: ['event'], question: 'Task: look between {from} and {to}.', sites: null, windowMonths: 12, cadenceDays: 30, effort: null, maxSteps: null, maxCostUsdPerRun: 0.5, enabled: false, ...over });
const errs = (...extra) => validateLanes({ lanes: [{ ...SHIPPED[0] }, ...extra] }, { topics, blocked: ['linkedin.com'] });

// ---- 1: a fact ages out of the verdicts by its own lane's window --------------------------------------------------------------------------
test('1: a fact that has aged out of its lane\'s window no longer counts toward the verdicts, in the union and in the lane section', async () => {
  const dir = world(1);
  await run(dir, { candidate: 'fdic:101', lane: 'disclosures' }, fake());
  assert.equal(rec(dir).verdicts.inBox, 'yes');
  const later = new Date(NOW.getTime() + 500 * DAY);
  await run(dir, { candidate: 'fdic:101' }, fake(() => agentOut({ facts: [] })), { now: later });
  const d = rec(dir);
  assert.equal(d.facts[0].dateStatus, 'outOfWindow');
  assert.equal(d.lanes.disclosures.facts[0].dateStatus, 'outOfWindow');
  assert.equal(d.lanes.disclosures.checks.outOfWindow, 1);
  assert.notEqual(d.verdicts.inBox, 'yes');
  assert.deepEqual(d.basis.inBox, []);
  assert.equal(d.checks.outOfWindow, 1);
});

test('1b: each lane\'s own window decides: a 6-month lane ages out a fact a 12-month lane still counts', async () => {
  const six = LANES.map((l) => (l.id === 'disclosures' ? { ...l, windowMonths: 6 } : l));
  const dir = world(1);
  await run(dir, { candidate: 'fdic:101', lane: 'disclosures' }, fake(() => agentOut({ facts: [loan({ sourceDate: '2026-08-01' })] })), { lanes: six });
  const later = new Date('2027-03-09T12:00:00Z');
  await run(dir, { candidate: 'fdic:101' }, fake(() => agentOut({ facts: [ev({ sourceDate: '2026-08-01' })] })), { now: later, lanes: six });
  const d = rec(dir);
  assert.deepEqual(d.facts.map((f) => [f.id, f.dateStatus]), [['F1', 'ok'], ['disclosures.F1', 'outOfWindow']]);
});

// ---- 2: the shipped general lane is pinned ----------------------------------------------------------------------------------------------
const SNAP = JSON.parse(readFileSync(join(REPO, 'test/fixtures/sweep-general-snapshot.json'), 'utf8'));
const CANDS = { plain: { name: 'Zephyr Test Bank 101', city: 'Anytown', state: 'CO', cert: '101' }, ciks: { name: 'Zephyr Test Bank 102', city: 'Anytown', state: 'CO', cert: '102', ciks: ['0000000001', '2'] }, nocity: { name: 'Zephyr Test Bank 103', cert: '103' } };
test('2: the general lane SHIPPED in lanes.json produces the snapshot prompt and request body', () => {
  const general = SHIPPED.find((l) => l.id === 'general');
  const cfg = sweepConfig(models());
  for (const [k, c] of Object.entries(CANDS)) {
    assert.equal(buildSweepPrompt({ candidate: c, now: NOW, buybox, lane: general }), SNAP[k].prompt, k);
    assert.deepEqual(buildSweepRequest({ candidate: c, effort: 'low', cfg, buybox, now: NOW, lane: general }), SNAP[k].body, k);
  }
});
test('2b: the validator refuses a general lane that is off or has a site list', () => {
  const g = SHIPPED[0];
  assert.ok(validateLanes({ lanes: [{ ...g, enabled: false }] }, { topics }).some((e) => /general.*(on|enabled)/i.test(e)));
  assert.ok(validateLanes({ lanes: [{ ...g, sites: { bankSite: true, hosts: [] } }] }, { topics }).some((e) => /general.*site/i.test(e)));
});

// ---- 3: the limit applies to the banks that are due ---------------------------------------------------------------------------------------
test('3: a repeated default run with a limit moves on to the banks not yet asked', async () => {
  const dir = world(5); const f = fake();
  const r1 = await run(dir, { limit: 2 }, f);
  assert.deepEqual([r1.swept, r1.skippedNotDue, f.calls.length], [2, 0, 2]);
  const r2 = await run(dir, { limit: 2 }, f);
  assert.deepEqual([r2.swept, f.calls.length], [2, 4]);
  const r3 = await run(dir, { limit: 2 }, f);
  assert.deepEqual([r3.swept, f.calls.length], [1, 5]);
  assert.deepEqual([rec(dir, '101').lanes.general.askedAt === undefined, rec(dir, '105').lanes.general.askedAt === undefined], [false, false]);
  const r4 = await run(dir, { limit: 2 }, f);
  assert.deepEqual([r4.swept, r4.skippedNotDue, f.calls.length], [0, 5, 5]);
  const r5 = await run(dir, { limit: 2, force: true }, f);
  assert.deepEqual([r5.swept, f.calls.length], [2, 7], 'force takes the first banks, as before');
});

// ---- 4: no named individuals in a lane without the person topic ----------------------------------------------------------------------------
const FDIC = 'https://www.fdic.gov/orders/zephyr-test-bank';
const regResults = (snippet) => [{ id: 1, url: FDIC, title: 'Zephyr Test Bank 101 order', snippet }];
test('4: regulator-actions asks only about the institution, and drops a fact that reads as an action against a person', async () => {
  const reg = SHIPPED.find((l) => l.id === 'regulator-actions');
  assert.match(reg.question, /only actions against the institution itself/i);
  assert.match(reg.question, /leave out any action against an individual/i);
  assert.match(reg.question, /name no individual/i);
  assert.deepEqual(reg.skipPhrases.filter((p) => !p.startsWith('former ') && !p.startsWith('against m')), [], 'person-specific phrases only');
  assert.ok(reg.skipPhrases.includes('former officer') && reg.skipPhrases.includes('against mr.'));
  const personQ = 'the FDIC issued a prohibition order against Jordan Sample, a former loan officer';
  const bankQ = 'Zephyr Test Bank 101 entered into a consent order with the FDIC';
  const dir = world(1);
  const f = fake(() => agentOut({ results: regResults(`${personQ}. ${bankQ}.`), facts: [
    ev({ sourceUrl: FDIC, statement: 'The FDIC issued a prohibition order against Jordan Sample.', quote: personQ }),
    ev({ sourceUrl: FDIC, statement: 'The bank entered into a consent order.', quote: bankQ })] }));
  await run(dir, { candidate: 'fdic:101', lane: 'regulator-actions' }, f);
  const s = rec(dir).lanes['regulator-actions'];
  assert.deepEqual(s.facts.map((x) => x.statement), ['The bank entered into a consent order.']);
  assert.equal(s.checks.dropped.excludedPhrase, 1);
  assert.doesNotMatch(JSON.stringify(rec(dir)), /Jordan Sample/);
  assert.doesNotMatch(JSON.stringify(rec(dir).lanes['regulator-actions'].checks), /prohibition/);
});
test('4b: the skipPhrases field is optional and its shape is checked', () => {
  assert.deepEqual(errs(lane0({ skipPhrases: ['consent', 'a b'] })), []);
  assert.deepEqual(errs(lane0()), []);
  for (const bad of ['x', [''], ['Upper'], [7], ['a\nb'], Array.from({ length: 51 }, (_, i) => `p${i}`), ['x'.repeat(61)], ['a', 'a']]) assert.ok(errs(lane0({ skipPhrases: bad })).some((e) => /skipPhrases/.test(e)), JSON.stringify(bad).slice(0, 30));
});

// ---- 5, 6 -----------------------------------------------------------------------------------------------------------------------------
test('5: general follows models.json sweep.maxCostUsd (its own cap is null); the new lanes keep numbers', async () => {
  assert.equal(SHIPPED.find((l) => l.id === 'general').maxCostUsdPerRun, null);
  for (const l of SHIPPED.filter((x) => x.id !== 'general')) assert.equal(typeof l.maxCostUsdPerRun, 'number');
  const dir = world(3); const f = fake(() => agentOut({ facts: [loan()], cost: 0.6 }));
  const r = await run(dir, {}, f, { models: M({ maxCostUsd: 5 }) });
  assert.deepEqual([r.swept, f.calls.length, r.stoppedForLaneCap], [3, 3, false]);
  const dir2 = world(3); const g = fake(() => agentOut({ facts: [loan()], cost: 0.6 }));
  const r2 = await run(dir2, {}, g);
  assert.deepEqual([r2.swept, r2.stoppedForCost], [2, true]);
  assert.equal(validateLanes({ lanes: [{ ...SHIPPED[0], maxCostUsdPerRun: null }] }, { topics }).length, 0);
});
test('6: a future askedAt is due; --escalate with another lane is refused with a reason before any call', async () => {
  assert.equal(laneDue({ askedAt: new Date(NOW.getTime() + DAY).toISOString() }, { cadenceDays: 30 }, NOW), true);
  const dir = world(1); const f = fake();
  const r = await run(dir, { candidate: 'fdic:101', lane: 'disclosures', escalate: true }, f);
  assert.deepEqual([r.ok, r.reason, f.calls.length], [false, 'escalate_general_only', 0]);
  assert.match(r.detail, /general/);
  const client = { unitOfWork: async () => { throw new Error('nothing should load'); } };
  const w = await runJob({ client, job: { kind: 'sweep.run', params: { lane: 'general', escalate: true } }, rules: { models: M(), buybox }, deps: { env: KEY, fetchImpl: f.fetchImpl, now: () => NOW } }).catch((e) => ({ threw: e.message }));
  assert.equal(w.threw, 'nothing should load', 'general with escalate is not refused');
  const bad = await runJob({ client, job: { kind: 'sweep.run', params: { lane: 'mergers-capital', escalate: true } }, rules: { models: M(), buybox }, deps: { env: KEY, fetchImpl: f.fetchImpl, now: () => NOW } });
  assert.deepEqual([bad.ok, bad.summary], [false, { reason: 'bad_parameters' }]);
});

// ---- 7: one copy in the union ---------------------------------------------------------------------------------------------------------------
test('7: the same fact from two lanes is one fact in the union (the earlier lane\'s copy); each section keeps its own', async () => {
  const dir = world(1);
  await run(dir, { candidate: 'fdic:101', lane: 'mergers-capital' }, fake(() => agentOut({ facts: [ev()] })));
  await run(dir, { candidate: 'fdic:101' }, fake(() => agentOut({ facts: [ev(), loan({ sourceDate: '2026-08-01' })] })));
  const d = rec(dir);
  assert.deepEqual(d.facts.map((x) => x.id), ['F1', 'F2']);
  assert.deepEqual([d.lanes.general.facts.length, d.lanes['mergers-capital'].facts.length, d.checks.kept], [2, 1, 2]);
  assert.deepEqual(d.lanes['mergers-capital'].facts.map((x) => x.id), ['mergers-capital.F1']);
});
test('7b: a deletion also removes the copy that is only in a lane section', async () => {
  const dir = world(1);
  put(dir, 'accounts/zephyr-bank.json', account({ id: 'zephyr-bank', name: 'Zephyr Test Bank 101', aliases: [], institutionKey: 'fdic:101', domains: [], person: { name: 'Pat Sample', title: 'CCO', email: 'pat@zephyr101.test' }, contact: { emailStatus: 'unverified', roleConfirmed: false, provenance: [] } }));
  const named = ev({ statement: 'Pat Sample was named chief credit officer.', quote: 'Pat Sample was named chief credit officer' });
  const out = () => agentOut({ facts: [named], results: [{ id: 1, url: SEC, title: 't', snippet: 'Pat Sample was named chief credit officer' }] });
  await run(dir, { candidate: 'fdic:101', lane: 'mergers-capital' }, fake(out));
  await run(dir, { candidate: 'fdic:101' }, fake(out));
  assert.equal(rec(dir).facts.length, 1);
  await forgetInFolder({ dir, id: 'zephyr-bank', by: 'Jordan Example', reason: 'x', confirm: 'Zephyr Test Bank 101', rules: { routes: loadJson('routes.json'), models: M(), buybox } });
  assert.doesNotMatch(JSON.stringify(rec(dir)), /Pat Sample/);
});

// ---- 8: validator ---------------------------------------------------------------------------------------------------------------------------
test('8: a question with a line break or a forbidden word is refused; an IP or a blocked host is refused; reserved ids work', async () => {
  assert.ok(errs(lane0({ question: 'Task:\nlook {from} {to}' })).some((e) => /line break/.test(e)));
  for (const w of ['email', 'E-Mail', 'phone', 'LinkedIn', 'borrower', 'Home Address']) assert.ok(errs(lane0({ question: `Task: find the ${w} between {from} and {to}` })).some((e) => /must not mention/.test(e)), w);
  assert.ok(errs(lane0({ sites: { bankSite: false, hosts: ['10.0.0.1'] } })).some((e) => /bare lower-case host/.test(e)));
  assert.ok(errs(lane0({ sites: { bankSite: false, hosts: ['www.linkedin.com'] } })).some((e) => /blocked/.test(e)));
  assert.ok(errs(lane0({ sites: { bankSite: false, hosts: ['linkedin.com'] } })).some((e) => /blocked/.test(e)));
  assert.deepEqual(errs(lane0({ sites: { bankSite: false, hosts: ['notlinkedin.com'] } })), []);
  const dir = world(1);
  const lanes = [...LANES, lane0({ id: 'constructor', enabled: true })];
  const f = fake(() => agentOut({ facts: [ev()] }));
  const r = await run(dir, { candidate: 'fdic:101', lane: 'constructor' }, f, { lanes });
  assert.deepEqual([r.ok, r.swept, f.calls.length], [true, 1, 1]);
  assert.deepEqual(Object.keys(rec(dir).lanes), ['constructor']);
  const again = await run(dir, { candidate: 'fdic:101', lane: 'constructor' }, f, { lanes });
  assert.deepEqual([again.skippedNotDue, f.calls.length], [1, 1]);
  const other = await run(dir, { candidate: 'fdic:101', lane: 'prototype' }, f, { lanes: [...lanes, lane0({ id: 'prototype', enabled: true })] });
  assert.deepEqual([other.swept, f.calls.length], [1, 2], 'a lane named like an object member is not "already asked"');
});

// ---- 9 ------------------------------------------------------------------------------------------------------------------------------------
test('9: sweep show prints the total cost across the lane sections', async () => {
  const dir = world(1);
  await run(dir, { candidate: 'fdic:101' }, fake(() => agentOut({ cost: 0.02 })));
  await run(dir, { candidate: 'fdic:101', lane: 'disclosures' }, fake(() => agentOut({ cost: 0.03 })));
  const text = renderSweep(rec(dir));
  assert.match(text, /cost \$0\.0500 across 2 lanes \(last run \$0\.0300\)/);
});

// ---- hold, and the trimmed phrase list ---------------------------------------------------------------------------------------------------
test('hold: the shipped file loads with regulator-actions held and off; enabling it is refused; with the hold removed it loads; a hold must be one plain line', () => {
  const raw = JSON.parse(readFileSync(join(REPO, 'lanes.json'), 'utf8'));
  const reg = raw.lanes.find((l) => l.id === 'regulator-actions');
  assert.equal(reg.enabled, false);
  assert.match(reg.hold, /names/);
  assert.deepEqual(validateLanes(raw, { topics }), []);
  const withLane = (over) => ({ ...raw, lanes: raw.lanes.map((l) => (l.id === 'regulator-actions' ? { ...l, ...over } : l)) });
  const refused = validateLanes(withLane({ enabled: true }), { topics });
  assert.equal(refused.length, 1);
  assert.match(refused[0], /regulator-actions.*on hold.*cannot be enabled/);
  const { hold, ...noHold } = reg;
  assert.deepEqual(validateLanes({ ...raw, lanes: raw.lanes.map((l) => (l.id === 'regulator-actions' ? { ...noHold, enabled: true } : l)) }, { topics }), []);
  for (const bad of ['', '   ', 'two\nlines', 7, null, 'x'.repeat(201)]) assert.ok(validateLanes(withLane({ hold: bad }), { topics }).some((e) => /hold must be a one-line/.test(e)), String(bad).slice(0, 20));
});

test('the trimmed phrase list keeps ordinary wording of orders against a bank, and still drops a person', () => {
  const reg = SHIPPED.find((l) => l.id === 'regulator-actions');
  const sentences = ['the Bank, its institution-affiliated parties, and its successors, agreed to the order', 'a prohibition on the payment of dividends without prior approval', 'the order stays in force until the removal of the order by the regulator', 'a review of an individual loan was required'];
  const results = [{ url: FDIC, snippet: 'Zephyr Test Bank 101 consent order', title: 't' }];
  const f = (s) => ({ topic: 'event', scope: 'category', statement: s, sourceUrl: FDIC, sourceDate: '2026-08-01', quote: s });
  const cfg = sweepConfig(models());
  const tie = { cert: '101', names: ['Zephyr Test Bank 101'], ciks: [] };
  const kept = checkFacts({ facts: sentences.map(f), results, cfg, now: NOW, tie, topics: ['event'], allow: ['fdic.gov'], skipPhrases: reg.skipPhrases });
  assert.equal(kept.kept.length, 4);
  assert.equal(kept.dropped.excludedPhrase, 0);
  const person = checkFacts({ facts: ['an order against Jordan Sample, a former officer of the bank', 'a notice against Mr. Sample'].map(f), results, cfg, now: NOW, tie, topics: ['event'], allow: ['fdic.gov'], skipPhrases: reg.skipPhrases });
  assert.deepEqual([person.kept.length, person.dropped.excludedPhrase], [0, 2]);
});
