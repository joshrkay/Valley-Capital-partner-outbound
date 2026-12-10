// The sweep run per lane (src/sweep.mjs): lane choice and refusal, the stored section per lane, an old-shape file read as general, the
// already-asked check, the per-lane cost cap, the worker job's lane parameters, and deletion across lanes. No network: a fake Agent API.
// Every bank, person and page is invented (.test hosts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeDir, put, models, loadJson, account } from './kit.mjs';
import { runSweep, sweepRun, sweepParams, sweepSummary, readSweep, storedLanes, renderSweep, TOPICS } from '../src/sweep.mjs';
import { loadLanes } from '../src/lanes.mjs';
import { forgetInFolder } from '../src/forget.mjs';
import { runJob } from '../src/platform/worker.mjs';
import { LOADS, withUnitOfWork, snapshotFromDir } from '../src/uow.mjs';

const NOW = new Date('2026-12-09T12:00:00Z');
const DAY = 86400000;
const buybox = loadJson('buybox.json');
const M = (over = {}) => ({ ...models(), sweep: { ...models().sweep, ...over } });
const KEY = { PERPLEXITY_API_KEY: 'test-key' };
const LANES = loadLanes(undefined, { topics: [...TOPICS] }).map((l) => ({ ...l, enabled: true }));
const SEC = 'https://www.sec.gov/Archives/edgar/data/1/zephyr-10k.htm';
const SITE = 'https://www.zephyr101.test/leadership';
const NEWS = 'https://news.example.test/story';
const SNIP = 'In the second quarter, the hotel loan of $6.0 million was placed on non-accrual status. The bank agreed to a consent order. Pat Sample was named chief credit officer.';
const loan = (over = {}) => ({ topic: 'problem_loan', scope: 'loan', statement: 'A hotel loan was placed on non-accrual.', sourceUrl: SEC, sourceDate: '2026-08-01', quote: 'the hotel loan of $6.0 million was placed on non-accrual status', amountUsd: 6000000, propertyType: 'hospitality', ...over });
const ev = (over = {}) => ({ topic: 'event', scope: 'category', statement: 'The bank agreed to a consent order.', sourceUrl: SEC, sourceDate: '2026-08-01', quote: 'The bank agreed to a consent order', amountUsd: null, propertyType: null, ...over });
const person = (over = {}) => ({ topic: 'person', scope: 'category', statement: 'Pat Sample is the chief credit officer.', sourceUrl: SITE, sourceDate: '2026-08-01', quote: 'Pat Sample, Chief Credit Officer', personName: 'Pat Sample', personTitle: 'Chief Credit Officer', ...over });
const results = [{ url: SEC, snippet: SNIP }, { url: SITE, snippet: 'Pat Sample, Chief Credit Officer' }, { url: NEWS, snippet: `Zephyr Test Bank reported: ${SNIP}` }];
const agentOut = ({ facts = [], identity = 'identified', cost = 0.01, notFound = [] } = {}) => ({ status: 'completed', model: 'vendor/model-x', error: null, usage: { cost: { total_cost: cost } },
  output: [{ type: 'search_results', results: results.map((r, i) => ({ id: i + 1, ...r, title: 't' })) }, { type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ identity, facts, notFound }) }] }] });
function fake(answer = () => agentOut({ facts: [loan()] })) {
  const calls = [];
  return { calls, fetchImpl: async (url, init) => { const body = JSON.parse(init.body); calls.push(body); return { status: 200, text: async () => JSON.stringify(answer(body, calls.length)) }; } };
}
const bank = (cert, over = {}) => ({ key: `fdic:${cert}`, cert: String(cert), name: `Zephyr Test Bank ${cert}`, city: 'Anytown', state: 'CO', tier: 'A', score: 100 - (Number(cert) % 100), latestRepdte: '20260930', signals: [], ...over });
function world({ items = [bank(101, { website: 'www.zephyr101.test' }), bank(102, { website: 'www.zephyr102.test' }), bank(103, { website: 'www.zephyr103.test' })], suppression = [] } = {}) {
  const dir = makeDir();
  put(dir, 'candidates/latest.json', { latestRepdte: '20260930', provisional: false, items });
  put(dir, 'candidates/decisions.json', {});
  put(dir, 'suppression.json', { entries: suppression });
  put(dir, 'sources/fdic/institutions.json', {});
  put(dir, 'sources/edgar/filers.json', Object.fromEntries([101, 102, 103].map((c) => [`fdic:${c}`, { bank: `fdic:${c}`, ciks: { '0000000001': { status: 'confirmed', filer: 'Zephyr Holdings' } } }])));
  return dir;
}
const run = (dir, params, f, over = {}) => runSweep({ dir, models: M(), buybox, lanes: LANES, params, env: KEY, fetchImpl: f.fetchImpl, now: NOW, sleep: async () => {}, ...over });
const rec = (dir, k = '101') => readSweep({ dir, key: `fdic:${k}` });

test('a run names no lane: it runs general, as before, and stores a section for it', async () => {
  const dir = world(); const f = fake();
  const r = await run(dir, { candidate: 'fdic:101' }, f);
  assert.deepEqual([r.ok, r.lane, r.swept, f.calls.length], [true, 'general', 1, 1]);
  const d = rec(dir);
  assert.deepEqual(Object.keys(d.lanes), ['general']);
  assert.equal(d.lanes.general.askedAt, '2026-12-09T12:00:00.000Z');
  assert.deepEqual(d.facts.map((x) => [x.id, x.lane]), [['F1', 'general']]);
  assert.deepEqual(d.lanes.general.facts, d.facts);
  assert.equal(d.lane, 'general');
  assert.ok(f.calls[0].tools[0].filters.search_domain_filter.every((x) => x.startsWith('-')));
});

test('an unknown lane, a disabled lane and an unusable lanes.json are refused before any paid call or any read', async () => {
  const dir = world(); const f = fake(); let selected = 0;
  const r1 = await run(dir, { lane: 'nope' }, f);
  assert.deepEqual([r1.ok, r1.reason], [false, 'unknown_lane']);
  const off = LANES.map((l) => (l.id === 'disclosures' ? { ...l, enabled: false } : l));
  const r2 = await run(dir, { lane: 'disclosures' }, f, { lanes: off });
  assert.deepEqual([r2.ok, r2.reason], [false, 'lane_disabled']);
  assert.match(r2.detail, /enabled/);
  const r3 = await sweepRun({ select: async () => { selected++; return []; }, write: async () => {}, models: M(), buybox, params: { lane: 'disclosures' }, env: KEY, fetchImpl: f.fetchImpl, now: NOW, lanes: off });
  assert.deepEqual([r3.reason, selected, f.calls.length], ['lane_disabled', 0, 0]);
  assert.throws(() => sweepParams({ lane: 'Bad Lane' }), /lane must be a lane id/);
  assert.deepEqual(sweepParams({ lane: 'disclosures', force: true }), { lane: 'disclosures', force: true });
  assert.deepEqual(sweepSummary(r1), { reason: 'unknown_lane' });
});

test('a lane run asks its own question, keeps only its topics and its hosts, and stores a section whose facts carry the lane', async () => {
  const dir = world();
  const f = fake(() => agentOut({ facts: [loan(), ev(), person(), loan({ sourceUrl: NEWS }), loan({ sourceUrl: SITE, quote: 'Pat Sample, Chief Credit Officer', statement: 'A loan.' })], notFound: ['sale', 'person'] }));
  const r = await run(dir, { lane: 'disclosures', candidate: 'fdic:101' }, f);
  assert.deepEqual([r.ok, r.lane, r.swept], [true, 'disclosures', 1]);
  const body = f.calls[0];
  assert.deepEqual(body.tools[0].filters.search_domain_filter, ['zephyr101.test', 'sec.gov']);
  assert.deepEqual(body.response_format.json_schema.schema.properties.facts.items.properties.topic.enum, ['problem_loan', 'sale', 'charge_off', 'owned_real_estate']);
  assert.match(body.input, /own website or in its SEC filings/);
  const s = rec(dir).lanes.disclosures;
  assert.deepEqual(s.facts.map((x) => [x.id, x.lane, x.topic, x.host]), [['disclosures.F1', 'disclosures', 'problem_loan', 'sec.gov'], ['disclosures.F2', 'disclosures', 'problem_loan', 'zephyr101.test']]);
  assert.equal(s.checks.dropped.notAllowedSite, 1, 'the news page is not on the lane\'s list');
  assert.equal(s.checks.dropped.malformed, 2, 'an event and a person fact are not this lane\'s topics');
  assert.deepEqual(s.notFound, ['sale'], 'a topic outside the lane is not recorded as not found');
  assert.deepEqual([s.status, s.window.months, s.window.from], ['ok', 12, '2025-12-09']);
});

test('lanes keep their own sections: a writer never drops another lane\'s; the verdicts cover every lane; history names the lane', async () => {
  const dir = world({ items: [bank(101, { website: 'www.zephyr101.test' })] });
  await run(dir, { candidate: 'fdic:101' }, fake(() => agentOut({ facts: [person(), ev()] })));
  const afterGeneral = rec(dir);
  assert.equal(afterGeneral.verdicts.decisionMaker, true);
  assert.equal(afterGeneral.verdicts.inBox, 'unclear');
  await run(dir, { candidate: 'fdic:101', lane: 'disclosures' }, fake(() => agentOut({ facts: [loan()] })), { now: new Date(NOW.getTime() + DAY) });
  const d = rec(dir);
  assert.deepEqual(Object.keys(d.lanes), ['general', 'disclosures']);
  assert.deepEqual(d.lanes.general.facts, afterGeneral.lanes.general.facts, 'the general section is untouched');
  assert.deepEqual(d.facts.map((x) => x.id), ['F1', 'F2', 'disclosures.F1']);
  assert.equal(new Set(d.facts.map((x) => x.id)).size, 3, 'ids are unique across lanes');
  assert.deepEqual([d.verdicts.decisionMaker, d.verdicts.inBox, d.verdicts.publishesFilings], [true, 'yes', true], 'a person from one lane and a loan from another both count');
  assert.deepEqual(d.basis.inBox, ['disclosures.F1']);
  assert.deepEqual([d.checks.kept, d.lane], [3, 'disclosures']);
  assert.deepEqual(d.history, [{ date: '2026-12-09', lane: 'general', effort: 'low', verdicts: afterGeneral.verdicts }]);
  // a new general run REPLACES the general section only
  await run(dir, { candidate: 'fdic:101', force: true }, fake(() => agentOut({ facts: [] })), { now: new Date(NOW.getTime() + 2 * DAY) });
  const e = rec(dir);
  assert.deepEqual(e.lanes.general.facts, []);
  assert.deepEqual(e.lanes.disclosures, d.lanes.disclosures);
  assert.deepEqual([e.verdicts.decisionMaker, e.verdicts.inBox], [false, 'yes']);
  assert.equal(e.history[0].lane, 'disclosures');
  assert.match(renderSweep(e), /Lanes asked: general 2026-12-11; disclosures 2026-12-10/);
});

test('an old-shape file (no lanes) reads as the general lane, in memory, and is converted only by the next write', async () => {
  const dir = world({ items: [bank(101, { website: 'www.zephyr101.test' })] });
  const old = { _note: 'x', key: 'fdic:101', cert: '101', name: 'Zephyr Test Bank 101', city: 'Anytown', state: 'CO', date: '2026-12-01', runAt: '2026-12-01T09:00:00.000Z', window: { from: '2025-12-01', to: '2026-12-01', graceDays: 30 }, effort: 'low', model: 'm', status: 'ok',
    costUsd: 0.01, calls: [], costAssumed: false, verdicts: { inBox: 'unclear', sellerBehavior: 'none_seen', decisionMaker: true, publishesFilings: false }, basis: { inBox: [], inBoxRules: {}, sellerBehavior: [], decisionMaker: ['F1'], publishesFilings: [] },
    notFound: ['sale'], unconfirmedFilers: [], checks: { returned: 1, dropped: {}, kept: 1 }, facts: [{ id: 'F1', ...person(), amountUsd: null, propertyType: null, priceUsd: null, priceRelativeToBalance: 'not_stated', host: 'zephyr101.test', primary: true, sourceMatch: 'own_site', dateStatus: 'ok', quoteCheck: 'verified' }], history: [] };
  put(dir, 'sweeps/fdic-101.json', old);
  const secs = storedLanes(readSweep({ dir, key: 'fdic:101' }));
  assert.deepEqual(Object.keys(secs), ['general']);
  assert.equal(secs.general.askedAt, '2026-12-01T09:00:00.000Z');
  assert.equal(secs.general.facts[0].lane, 'general');
  assert.equal(readSweep({ dir, key: 'fdic:101' }).lanes, undefined, 'nothing was migrated by reading');
  // general was asked 8 days ago with a 30-day cadence: not due, so no call and a counted skip
  const f = fake();
  const r = await run(dir, { candidate: 'fdic:101' }, f);
  assert.deepEqual([r.skippedNotDue, r.swept, f.calls.length], [1, 0, 0]);
  assert.equal(readSweep({ dir, key: 'fdic:101' }).lanes, undefined);
  // another lane runs and the old facts survive as general's section
  await run(dir, { candidate: 'fdic:101', lane: 'disclosures' }, fake(() => agentOut({ facts: [loan()] })));
  const d = rec(dir);
  assert.deepEqual(Object.keys(d.lanes), ['general', 'disclosures']);
  assert.deepEqual(d.lanes.general.facts.map((x) => [x.id, x.lane]), [['F1', 'general']]);
  assert.deepEqual(d.lanes.general.notFound, ['sale']);
  assert.equal(d.history[0].lane, 'general');
  assert.equal(d.verdicts.decisionMaker, true);
  assert.deepEqual(Object.keys(storedLanes(null)), []);
  assert.deepEqual(Object.keys(storedLanes({ facts: 'bad' })), []);
});

test('the already-asked check: skipped pairs make no paid call and are counted; due after the cadence; force runs them', async () => {
  const dir = world(); const f = fake();
  const r1 = await run(dir, {}, f);
  assert.deepEqual([r1.swept, r1.skippedNotDue, f.calls.length], [3, 0, 3]);
  const r2 = await run(dir, {}, f, { now: new Date(NOW.getTime() + 29 * DAY) });
  assert.deepEqual([r2.swept, r2.skippedNotDue, r2.costUsd, f.calls.length], [0, 3, 0, 3]);
  assert.equal(r2.ok, true);
  const r3 = await run(dir, {}, f, { now: new Date(NOW.getTime() + 30 * DAY) });
  assert.deepEqual([r3.swept, r3.skippedNotDue, f.calls.length], [3, 0, 6]);
  const r4 = await run(dir, { force: true }, f, { now: new Date(NOW.getTime() + 31 * DAY) });
  assert.deepEqual([r4.swept, r4.skippedNotDue, f.calls.length], [3, 0, 9]);
  // a different lane has its own clock
  const r5 = await run(dir, { lane: 'disclosures' }, f, { now: new Date(NOW.getTime() + 31 * DAY) });
  assert.deepEqual([r5.swept, r5.skippedNotDue, f.calls.length], [3, 0, 12]);
  const r6 = await run(dir, { lane: 'disclosures' }, f, { now: new Date(NOW.getTime() + 32 * DAY) });
  assert.deepEqual([r6.swept, r6.skippedNotDue, f.calls.length], [0, 3, 12]);
  assert.equal(sweepSummary(r6).skippedNotDue, 3);
});

test('the check applies to a pair, not a lane: a bank not yet asked is swept while another is skipped; a failed call leaves it due', async () => {
  const dir = world(); const f = fake();
  await run(dir, { candidate: 'fdic:102' }, f);
  const r = await run(dir, {}, f);
  assert.deepEqual([r.skippedNotDue, r.swept, f.calls.length], [1, 2, 3]);
  const dir2 = world();
  const bad = { fetchImpl: async () => ({ status: 401, text: async () => '{}' }) };
  const failed = await run(dir2, { candidate: 'fdic:101' }, bad);
  assert.equal(failed.failed, 1);
  const again = await run(dir2, { candidate: 'fdic:101' }, fake());
  assert.deepEqual([again.swept, again.skippedNotDue], [1, 0]);
  // an ambiguous answer is an answer: the pair counts as asked
  const dir3 = world(); const g = fake(() => agentOut({ identity: 'ambiguous' }));
  await run(dir3, { candidate: 'fdic:101' }, g);
  const skipped = await run(dir3, { candidate: 'fdic:101' }, g);
  assert.deepEqual([skipped.skippedNotDue, g.calls.length], [1, 1]);
});

test('--escalate reruns at medium within the same invocation (not blocked by the check); another lane refuses it', async () => {
  const dir = world({ items: [bank(101, { website: 'www.zephyr101.test' })] });
  const f = fake();
  const r = await run(dir, { candidate: 'fdic:101', escalate: true }, f);
  assert.deepEqual([r.escalated, f.calls.map((c) => c.effort)], [1, ['low', 'medium']]);
  const g = fake();
  const r2 = await run(dir, { candidate: 'fdic:101', lane: 'disclosures', escalate: true }, g);
  assert.deepEqual([r2.ok, r2.reason, g.calls.length], [false, 'escalate_general_only', 0], 'refused with a reason, not ignored');
});

test('a lane that reads only the bank\'s own site skips a bank with no site on file, with no call, and counts it', async () => {
  const dir = world({ items: [bank(101, { website: 'www.zephyr101.test' }), bank(102)] });
  const f = fake();
  const own = LANES.map((l) => (l.id === 'mergers-capital' ? { ...l, sites: { bankSite: true, hosts: [] } } : l));   // the bank's own site alone
  const r = await run(dir, { lane: 'mergers-capital' }, f, { lanes: own });
  assert.deepEqual([r.swept, r.skippedNoSite, f.calls.length], [1, 1, 1]);
  assert.equal(sweepSummary(r).skippedNoSite, 1);
  // a lane that names hosts and not the bank's site runs for the bank with no site
  const r2 = await run(dir, { lane: 'regulator-actions' }, fake());
  assert.deepEqual([r2.swept, r2.skippedNoSite], [2, 0]);
});

test('the cost cap: the lane\'s own spend caps the run alongside models.json maxCostUsd, the smaller wins', async () => {
  const lanes = LANES.map((l) => (l.id === 'disclosures' ? { ...l, maxCostUsdPerRun: 0.015 } : l));
  const dir = world(); const f = fake(() => agentOut({ facts: [loan()], cost: 0.01 }));
  const r = await run(dir, { lane: 'disclosures' }, f, { lanes });
  assert.deepEqual([r.swept, r.notRun, r.stoppedForCost, r.stoppedForLaneCap, r.costUsd, f.calls.length], [2, 1, true, true, 0.02, 2]);
  assert.equal(r.laneMaxCostUsd, 0.015);
  const dir2 = world(); const g = fake(() => agentOut({ facts: [loan()], cost: 0.01 }));
  const r2 = await run(dir2, { lane: 'disclosures' }, g, { lanes, models: M({ maxCostUsd: 0.005 }) });
  assert.deepEqual([r2.swept, r2.notRun, r2.stoppedForCost, r2.stoppedForLaneCap, g.calls.length], [1, 2, true, false, 1]);
  const dir3 = world(); const h = fake(() => agentOut({ facts: [loan()], cost: 0.4 }));
  const r3 = await run(dir3, {}, h, { models: M({ maxCostUsd: 5 }) });
  assert.deepEqual([r3.swept, h.calls.length, r3.stoppedForLaneCap], [3, 3, false], 'general has no cap of its own: models.json sweep.maxCostUsd (1.0 by default) is the limit');
});

test('the dry run shows the lane\'s request, sends nothing and ignores the check', async () => {
  const dir = world(); const f = fake();
  await run(dir, {}, f);
  const n = f.calls.length;
  const d = await run(dir, { lane: 'disclosures' }, f, { dryRun: true, env: {} });
  assert.deepEqual([d.dryRun, d.lane, f.calls.length], [true, 'disclosures', n]);
  assert.deepEqual(d.request.tools[0].filters.search_domain_filter, ['zephyr101.test', 'sec.gov']);
  const same = await run(dir, {}, f, { dryRun: true, env: {} });
  assert.equal(same.selected, 3);
});

test('the summary and the stored job result hold counts and costs only, never a name', async () => {
  const dir = world({ items: [bank(101, { name: 'Zephyr Distinctive Bank', website: 'www.zephyr101.test' })] });
  const r = await run(dir, { candidate: 'fdic:101', lane: 'disclosures' }, fake());
  assert.doesNotMatch(JSON.stringify(sweepSummary(r)), /Zephyr|fdic|101|sec\.gov|http|zephyr/);
  assert.equal(sweepSummary(r).lane, 'disclosures');
});

test('the sweep.run job: lane and force parameters; an unknown or disabled lane or a bad value is the bad-parameters shape before anything is loaded', async () => {
  const dir = world({ items: [bank(101, { website: 'www.zephyr101.test' })] });
  const snap = snapshotFromDir(dir, LOADS.sweep);
  const f = fake();
  const client = { unitOfWork: async (load, fn) => { client.loads.push(load); return withUnitOfWork({ load: async () => snap, flush: async () => {} }, load, fn).then(({ result }) => ({ result })); }, loads: [] };
  const rules = { models: M(), buybox };
  const deps = { env: KEY, fetchImpl: f.fetchImpl, now: () => NOW, sleep: async () => {} };
  for (const params of [{ lane: 'nope' }, { lane: 'disclosures' }, { lane: 'Bad Lane' }, { lane: 7 }, { force: 'yes' }]) {
    const out = await runJob({ client, job: { kind: 'sweep.run', params }, rules, deps });
    assert.deepEqual([out.ok, out.summary], [false, { reason: 'bad_parameters' }], JSON.stringify(params));
  }
  assert.deepEqual([client.loads.length, f.calls.length], [0, 0]);
  const none = await runJob({ client, job: { kind: 'sweep.run', params: { lane: 'general' } }, rules, deps: { ...deps, env: {} } });
  assert.deepEqual(none.summary, { reason: 'missing_perplexity_key' });
  const ok = await runJob({ client, job: { kind: 'sweep.run', params: { candidate: 'fdic:101', lane: 'general', force: true } }, rules, deps });
  assert.deepEqual([ok.ok, ok.summary.lane, ok.summary.swept], [true, 'general', 1]);
});

// ---- deletion across lanes ---------------------------------------------------------------------------------------------------------------
const loadJsonRules = () => ({ routes: loadJson('routes.json') });
const acct = () => account({ id: 'zephyr-bank', name: 'Zephyr Test Bank 101', aliases: [], institutionKey: 'fdic:101', domains: [], person: { name: 'Pat Sample', title: 'Chief Credit Officer', email: 'pat@zephyr101.test' }, contact: { emailStatus: 'unverified', roleConfirmed: false, provenance: [] } });
const forgetPat = (dir) => forgetInFolder({ dir, id: 'zephyr-bank', by: 'Jordan Example', reason: 'asked to be removed', confirm: 'Zephyr Test Bank 101', rules: { ...loadJsonRules(), models: M(), buybox } });
const named = (over = {}) => ev({ statement: 'Pat Sample was named chief credit officer in June.', quote: 'Pat Sample was named chief credit officer', ...over });

test('a deletion leaves no copy of the person in a two-lane file: sections, union, basis, history, checks and filer titles', async () => {
  const dir = world({ items: [bank(101, { website: 'www.zephyr101.test' })] });
  put(dir, 'accounts/zephyr-bank.json', acct());
  await run(dir, { candidate: 'fdic:101' }, fake(() => agentOut({ facts: [person(), named(), loan()] })));
  await run(dir, { candidate: 'fdic:101', lane: 'mergers-capital' }, fake(() => agentOut({ facts: [named({ statement: 'Pat Sample signed the merger agreement.', quote: 'Pat Sample was named chief credit officer' }), ev()] })), { now: new Date(NOW.getTime() + DAY) });
  const before = rec(dir);
  assert.match(JSON.stringify(before.lanes.general), /Pat Sample/);
  assert.match(JSON.stringify(before.lanes['mergers-capital']), /Pat Sample/);
  assert.equal(before.verdicts.decisionMaker, true);
  const r = await forgetPat(dir);
  assert.equal(r.counts.sweeps, 1);
  const after = rec(dir);
  assert.doesNotMatch(JSON.stringify(after), /Pat Sample|pat@zephyr|Sample/);
  assert.deepEqual(after.lanes.general.facts.map((x) => x.topic), ['problem_loan']);
  assert.deepEqual(after.lanes['mergers-capital'].facts.map((x) => x.id), ['mergers-capital.F2']);
  assert.deepEqual(after.facts.map((x) => x.id), ['F3', 'mergers-capital.F2']);
  assert.deepEqual([after.verdicts.decisionMaker, after.basis.decisionMaker], [false, []]);
  assert.deepEqual([after.checks.kept, after.lanes.general.checks.kept, after.lanes['mergers-capital'].checks.kept], [2, 1, 1]);
  // the next sweep of either lane drops the person as suppressed
  await run(dir, { candidate: 'fdic:101', force: true }, fake(() => agentOut({ facts: [person(), loan()] })), { now: new Date(NOW.getTime() + 2 * DAY) });
  assert.doesNotMatch(JSON.stringify(rec(dir)), /Pat Sample/);
  assert.ok(rec(dir).lanes.general.checks.dropped.suppressedPerson >= 1);
  await run(dir, { candidate: 'fdic:101', lane: 'mergers-capital', force: true }, fake(() => agentOut({ facts: [named()] })), { now: new Date(NOW.getTime() + 3 * DAY) });
  assert.doesNotMatch(JSON.stringify(rec(dir)), /Pat Sample/);
});

test('a deletion scrubs an old-shape file as before and a lane written later keeps the scrub; history holds no name', async () => {
  const dir = world({ items: [bank(101, { website: 'www.zephyr101.test' })] });
  put(dir, 'accounts/zephyr-bank.json', acct());
  const full = (f) => ({ ...f, host: 'zephyr101.test', primary: true, sourceMatch: 'own_site', dateStatus: 'ok', quoteCheck: 'verified', priceUsd: null, priceRelativeToBalance: 'not_stated' });
  put(dir, 'sweeps/fdic-101.json', { _note: 'x', key: 'fdic:101', cert: '101', name: 'Zephyr Test Bank 101', city: 'Anytown', state: 'CO', date: '2026-12-01', runAt: '2026-12-01T09:00:00.000Z', effort: 'low', model: 'm', status: 'ok', costUsd: 0.01, calls: [], costAssumed: false,
    verdicts: { inBox: 'unclear', sellerBehavior: 'none_seen', decisionMaker: true, publishesFilings: false }, basis: { inBox: [], inBoxRules: {}, sellerBehavior: [], decisionMaker: ['F1'], publishesFilings: [] }, notFound: [], unconfirmedFilers: [],
    checks: { returned: 2, dropped: {}, kept: 2 }, facts: [full({ id: 'F1', ...person(), amountUsd: null, propertyType: null }), full({ id: 'F2', ...named(), amountUsd: null, propertyType: null, personName: null, personTitle: null })], history: [] });
  const r = await forgetPat(dir);
  assert.equal(r.counts.sweeps, 1);
  const after = rec(dir);
  assert.doesNotMatch(JSON.stringify(after), /Pat Sample|Sample/);
  assert.deepEqual([after.facts.length, after.verdicts.decisionMaker, after.lanes], [0, false, undefined]);
  await run(dir, { candidate: 'fdic:101', lane: 'disclosures' }, fake(() => agentOut({ facts: [loan()] })));
  const d = rec(dir);
  assert.doesNotMatch(JSON.stringify(d), /Pat Sample/);
  assert.deepEqual(Object.keys(d.lanes), ['general', 'disclosures']);
  assert.deepEqual(d.lanes.general.facts, []);
});

test('a person suppressed after another lane was stored is dropped from that lane too when any lane writes the file', async () => {
  const dir = world({ items: [bank(101, { website: 'www.zephyr101.test' })] });
  await run(dir, { candidate: 'fdic:101' }, fake(() => agentOut({ facts: [person(), loan()] })));
  assert.match(JSON.stringify(rec(dir).lanes.general), /Pat Sample/);
  put(dir, 'suppression.json', { entries: [{ type: 'person', value: 'Pat Sample' }] });
  await run(dir, { candidate: 'fdic:101', lane: 'disclosures' }, fake(() => agentOut({ facts: [loan()] })));
  const d = rec(dir);
  assert.doesNotMatch(JSON.stringify(d), /Pat Sample/);
  assert.deepEqual([d.lanes.general.facts.map((x) => x.topic), d.verdicts.decisionMaker, d.lanes.general.checks.kept], [['problem_loan'], false, 1]);
});
