// The disclosure sweep, second pass (src/sweep.mjs, src/forget.mjs): deletion requests reach sweeps/, suppression is matched over the
// text of a fact, unknown costs count toward the cap, nothing paid for is lost, and verdicts rest only on dated, checked or primary
// facts. No network. Every bank, person and page is invented (.test hosts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { makeDir, put, models, loadJson, account } from './kit.mjs';
import { readJson } from '../src/store.mjs';
import { sweepRun, runSweep, runSweepOn, checkFacts, computeVerdicts, sweepConfig, buildSweepPrompt, readSweep, decisionTitle, hasPhone, dateStatus, selectBanks, mentionsSuppressed, priceRelation, sweepSummary } from '../src/sweep.mjs';
import { forgetInFolder } from '../src/forget.mjs';
import { LOADS } from '../src/uow.mjs';
import { platformClient } from '../src/platform/client.mjs';
import { fakePostgrest } from './postgrest-fake.mjs';

const TIE = { cert: '101', names: ['Zephyr Test Bank'], ciks: ['1'] };   // the SEC filer in these fixtures (CIK 1) is confirmed for the bank
const NOW = new Date('2026-12-09T12:00:00Z');
const buybox = loadJson('buybox.json');
const M = () => models();
const cfg = sweepConfig(M());
const KEY = { PERPLEXITY_API_KEY: 'test-key' };
const SEC = 'https://www.sec.gov/Archives/edgar/data/1/zephyr-10k.htm';
const SITE = 'https://www.zephyr101.test/leadership';
const NEWS = 'https://news.example.test/story';
const SNIP = 'In the second quarter, the hotel loan of $6.0 million was placed on non-accrual status. Pat Sample was named chief credit officer.';
const fact = (over = {}) => ({ topic: 'problem_loan', scope: 'loan', statement: 'A hotel loan was placed on non-accrual.', sourceUrl: SEC, sourceDate: '2026-08-01', quote: 'the hotel loan of $6.0 million was placed on non-accrual status', amountUsd: 6000000, propertyType: 'hospitality', ...over });
const person = (over = {}) => fact({ topic: 'person', scope: 'category', statement: 'Pat Sample is the chief credit officer.', sourceUrl: SITE, quote: 'Pat Sample, Chief Credit Officer', personName: 'Pat Sample', personTitle: 'Chief Credit Officer', amountUsd: null, propertyType: null, ...over });
const results = [{ url: SEC, snippet: SNIP }, { url: SITE, snippet: 'Pat Sample, Chief Credit Officer' }, { url: NEWS, snippet: `Zephyr Test Bank reported: ${SNIP}` }];
const check = (facts, extra = {}) => checkFacts({ tie: TIE, facts, results, cfg, now: NOW, bankSite: 'zephyr101.test', ...extra });
const verdicts = (facts) => computeVerdicts({ facts, buybox, cfg }).verdicts;
const kept = (facts) => check(facts).kept;

const agentOut = ({ facts = [], identity = 'identified', cost = 0.01, usage } = {}) => ({ status: 'completed', model: 'vendor/model-x', error: null, usage: usage ?? { cost: { total_cost: cost } },
  output: [{ type: 'search_results', results: results.map((r, i) => ({ id: i + 1, ...r, title: 't' })) }, { type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ identity, facts, notFound: [] }) }] }] });
const ok = (out) => ({ status: 200, text: async () => JSON.stringify(out) });
function fake(answer = () => agentOut({ facts: [fact()] })) {
  const calls = [];
  return { calls, fetchImpl: async (url, init) => { const body = JSON.parse(init.body); calls.push(body); const r = answer(body, calls.length); if (r instanceof Error) throw r; return typeof r.text === 'function' ? r : ok(r); } };
}
const bank = (cert, over = {}) => ({ key: `fdic:${cert}`, cert: String(cert), name: `Zephyr Test Bank ${cert}`, city: 'Anytown', state: 'CO', tier: 'A', score: 100 - (Number(cert) % 100), latestRepdte: '20260930', signals: [], ...over });
function world({ items = [bank(101), bank(102), bank(103)], decisions = {}, suppression = [] } = {}) {
  const dir = makeDir();
  put(dir, 'candidates/latest.json', { latestRepdte: '20260930', provisional: false, items });
  put(dir, 'candidates/decisions.json', decisions);
  put(dir, 'suppression.json', { entries: suppression });
  put(dir, 'sources/fdic/institutions.json', { 101: { NAME: 'x', WEBADDR: 'www.zephyr101.test' } });
  put(dir, 'sources/edgar/filers.json', Object.fromEntries([101, 102, 103, 104, 105].map((c) => [`fdic:${c}`, { bank: `fdic:${c}`, ciks: { '0000000001': { status: 'confirmed', filer: 'Zephyr Holdings' } } }])));
  return dir;
}
const run = (dir, params, f, over = {}) => runSweep({ dir, models: M(), buybox, params, env: KEY, fetchImpl: f.fetchImpl, now: NOW, sleep: async () => {}, ...over });

// ---- 1 to 3: people who asked to be deleted ----------------------------------------------------------------------------------------------
test('a deletion request scrubs the sweep of the bank, the next sweep drops the person as suppressed, and LOADS.forget covers sweeps/', async () => {
  assert.ok(LOADS.forget.includes('sweeps/'));
  const dir = world({ items: [bank(101)] });
  put(dir, 'accounts/zephyr-bank.json', account({ id: 'zephyr-bank', name: 'Zephyr Test Bank 101', aliases: [], institutionKey: 'fdic:101', domains: [], person: { name: 'Pat Sample', title: 'Chief Credit Officer', email: 'pat@zephyr101.test' },
    contact: { emailStatus: 'unverified', roleConfirmed: false, provenance: [] } }));
  const answer = () => agentOut({ facts: [person(), fact({ topic: 'event', scope: 'category', statement: 'Pat Sample was named chief credit officer in June.', sourceUrl: SEC, quote: 'Pat Sample was named chief credit officer', amountUsd: null, propertyType: null }), fact()] });
  await run(dir, { candidate: 'fdic:101', force: true }, fake(answer));
  const before = readSweep({ dir, key: 'fdic:101' });
  assert.deepEqual([before.facts.length, before.verdicts.decisionMaker, before.basis.decisionMaker.length], [3, true, 1]);
  const r = await forgetInFolder({ dir, id: 'zephyr-bank', by: 'Pat Example', reason: 'asked to be removed', confirm: 'Zephyr Test Bank 101', rules: { ...loadJsonRules(), models: M(), buybox } });
  assert.equal(r.counts.sweeps, 1);
  const after = readSweep({ dir, key: 'fdic:101' });
  assert.deepEqual(after.facts.map((f) => f.topic), ['problem_loan']);
  assert.deepEqual([after.verdicts.decisionMaker, after.basis.decisionMaker, after.checks.kept, after.verdicts.inBox, after.basis.inBox], [false, [], 1, 'yes', ['F3']]);
  assert.doesNotMatch(JSON.stringify(after), /Pat Sample|pat@zephyr/);
  // The same answer again: the person and the event are dropped as suppressed, the other fact stays.
  const f2 = fake(answer);
  await run(dir, { candidate: 'fdic:101', force: true }, f2);
  const again = readSweep({ dir, key: 'fdic:101' });
  assert.deepEqual([again.checks.dropped.suppressedPerson, again.facts.length, again.verdicts.decisionMaker], [2, 1, false]);
  assert.doesNotMatch(JSON.stringify(again), /Pat Sample/);
});
const loadJsonRules = () => ({ routes: loadJson('routes.json') });

test('another bank\'s sweep keeps a same-name person (only contact details are looked for there); counts omit sweeps when nothing changed', async () => {
  const dir = world({ items: [bank(102)] });
  put(dir, 'accounts/zephyr-bank.json', account({ id: 'zephyr-bank', name: 'Zephyr Test Bank 101', aliases: [], institutionKey: 'fdic:101', domains: [], person: { name: 'Pat Sample', title: 'CCO', email: 'pat@zephyr101.test' }, contact: { emailStatus: 'unverified', roleConfirmed: false, provenance: [] } }));
  put(dir, 'sweeps/fdic-102.json', { key: 'fdic:102', name: 'Zephyr Test Bank 102', facts: [{ id: 'F1', topic: 'person', scope: 'category', statement: 'Pat Sample is a director.', quote: 'Pat Sample', personName: 'Pat Sample', personTitle: 'Director', sourceUrl: 'https://z.test/x' }], verdicts: {}, basis: {}, checks: {} });
  const r = await forgetInFolder({ dir, id: 'zephyr-bank', by: 'Pat Example', reason: 'x', confirm: 'Zephyr Test Bank 101', rules: { ...loadJsonRules(), models: M(), buybox } });
  assert.equal(r.counts.sweeps, undefined);
  assert.equal(readJson(join(dir, 'sweeps/fdic-102.json')).facts.length, 1);
});

test('suppression is matched over a fact\'s statement and quote, by plain or hashed entry', () => {
  const ev = fact({ topic: 'event', scope: 'category', statement: 'Pat Sample was named chief credit officer.', quote: 'a quote with no name at all in it' });
  const sup = [{ type: 'person', value: 'Pat Sample' }];
  const r = check([ev, fact()], { suppression: sup });
  assert.deepEqual([r.kept.length, r.dropped.suppressedPerson], [1, 1]);
  assert.equal(check([fact({ quote: 'the hotel loan of $6.0 million was placed on non-accrual status; Pat Q. Sample signed' })], { suppression: sup }).dropped.suppressedPerson, 1);
  assert.equal(mentionsSuppressed(sup, ['no one here'], []), false);
  assert.equal(mentionsSuppressed([{ type: 'institution', value: 'Pat Sample' }], ['Pat Sample'], []), false);
});

// ---- 4: cost ---------------------------------------------------------------------------------------------------------------------------
test('a call whose cost is unknown counts at the assumed ceiling toward the cap, and is recorded as assumed', async () => {
  const dir = world();
  const f = fake(() => agentOut({ facts: [fact()], usage: {} }));
  const r = await run(dir, {}, f, { models: { ...M(), sweep: { ...M().sweep, maxCostUsd: 0.2, assumedCallCostUsd: 0.15 } } });
  assert.deepEqual([f.calls.length, r.stoppedForCost, r.costAssumed, r.costUsd, r.notRun], [2, true, 2, 0.3, 1]);
  assert.equal(readSweep({ dir, key: 'fdic:101' }).costAssumed, true);
  assert.equal(sweepSummary(r).costAssumed, 2);
});

test('a timeout, a dropped connection and a 5xx are failures at the assumed cost and are not retried; a 429 is retried once; the run goes on', async () => {
  const drop = Object.assign(new Error('closed'), { cause: { code: 'UND_ERR_SOCKET' } });
  const timeout = Object.assign(new Error('t'), { name: 'TimeoutError' });
  const dir = world();
  const f = fake((b, n) => (n === 1 ? timeout : n === 2 ? drop : agentOut({ facts: [fact()] })));
  const r = await run(dir, {}, f);
  assert.deepEqual([f.calls.length, r.failed, r.failures, r.swept, r.costAssumed, r.costUsd], [3, 2, { timeout: 1, network: 1 }, 1, 2, 0.31]);
  assert.equal(readSweep({ dir, key: 'fdic:101' }), null);
  const d2 = world({ items: [bank(101), bank(102)] });
  const f2 = fake((b, n) => (n === 1 ? { status: 429, text: async () => '{}' } : n === 3 ? { status: 503, text: async () => 'x' } : agentOut({ facts: [fact()] })));
  const r2 = await run(d2, {}, f2);
  assert.deepEqual([f2.calls.length, r2.swept, r2.failed, r2.failures, r2.costUsd], [3, 1, 1, { server_error: 1 }, 0.16]);
});

// ---- 5: nothing paid for is lost -------------------------------------------------------------------------------------------------------
test('a bank is written as soon as it is paid for: a write that throws, a conflict and a corrupt prior document do not lose the others', async () => {
  const dir = world();
  const written = [];
  const f = fake();
  const r = await sweepRun({ select: async (a) => (await import('../src/sweep.mjs')).selectBanks({ dir, ...a }), models: M(), buybox, env: KEY, fetchImpl: f.fetchImpl, now: NOW,
    write: async (key, fn) => { if (key === 'fdic:102') throw new Error('disk full'); written.push(key); return fn(dir); } });
  assert.deepEqual([written, r.swept, r.writeFailed, r.failures, r.ok, f.calls.length], [['fdic:101', 'fdic:103'], 2, 1, { write_failed: 1 }, false, 3]);
  assert.ok(readSweep({ dir, key: 'fdic:101' }) && readSweep({ dir, key: 'fdic:103' }));
});

function platformWorld(items = [bank(101), bank(102), bank(103)]) {
  const fakePg = fakePostgrest();
  const seed = (path, body) => fakePg.docs.set(path, { path, kind: 'json', body, text: null, version: 1 });
  seed('candidates/latest.json', { latestRepdte: '20260930', provisional: false, items });
  seed('suppression.json', { entries: [] });
  seed('sources/fdic/institutions.json', {}); seed('sources/edgar/filers.json', { 'fdic:101': { ciks: { '0000000001': { status: 'confirmed', filer: 'Zephyr Holdings' } } } });
  const base = platformClient({ url: 'https://example-project.supabase.test', key: 'service', fetchImpl: fakePg.fetchImpl });
  return { fakePg, seed, base };
}

test('on the platform: banks are chosen read-only, every paid call is outside a unit of work, each bank is written in its own unit over its one path with one retry', async () => {
  const { fakePg, seed, base } = platformWorld();
  seed('sweeps/fdic-103.json', 'a corrupt prior document');
  let inside = 0;
  const units = [];
  const client = { unitOfWork: async (load, fn, o) => { units.push({ load, o }); inside++; try { return await base.unitOfWork(load, fn, o); } finally { inside--; } } };
  const f = fake(() => { assert.equal(inside, 0, 'a paid call inside a unit of work'); return agentOut({ facts: [fact()] }); });
  const r = await runSweepOn({ client, models: M(), buybox, env: KEY, fetchImpl: f.fetchImpl, now: NOW, sleep: async () => {} });
  assert.deepEqual([r.swept, r.writeFailed, f.calls.length, r.ok], [3, 0, 3, true]);
  // the select, then one read-only unit per bank for the already-asked check (that bank's document alone), then one write unit per bank
  assert.deepEqual(units.map((u) => u.load), [LOADS.sweepSelect, ['sweeps/fdic-101.json'], ['sweeps/fdic-102.json'], ['sweeps/fdic-103.json'], ['sweeps/fdic-101.json', 'suppression.json'], ['sweeps/fdic-102.json', 'suppression.json'], ['sweeps/fdic-103.json', 'suppression.json']]);
  assert.deepEqual(units.slice(1).map((u) => u.o), Array(6).fill({ retries: 1 }));
  for (const k of ['101', '102', '103']) assert.equal(fakePg.docs.get(`sweeps/fdic-${k}.json`).body.key, `fdic:${k}`);
  assert.deepEqual(fakePg.docs.get('sweeps/fdic-103.json').body.history, [], 'a corrupt prior document is replaced');
});

test('on the platform: a conflict is retried once; a bank whose write keeps failing is counted and the banks before and after it stay written', async () => {
  const { fakePg, base } = platformWorld();
  fakePg.hooks.beforeFlush = null;
  const f = fake();
  const hooked = { unitOfWork: async (load, fn, o) => {
    if (load[0] === 'sweeps/fdic-102.json') fakePg.hooks.beforeFlush = () => fakePg.docs.set('sweeps/fdic-102.json', { path: 'sweeps/fdic-102.json', kind: 'json', body: { key: 'fdic:102' }, text: null, version: 1 });
    if (load[0] === 'sweeps/fdic-103.json') throw new Error('conflict that will not clear');
    return base.unitOfWork(load, fn, o);
  } };
  const r = await runSweepOn({ client: hooked, models: M(), buybox, env: KEY, fetchImpl: f.fetchImpl, now: NOW, sleep: async () => {} });
  assert.deepEqual([r.swept, r.writeFailed, f.calls.length], [2, 1, 3]);
  assert.ok(fakePg.docs.get('sweeps/fdic-101.json').body.facts && fakePg.docs.get('sweeps/fdic-102.json').body.facts, 'the conflict was retried and written');
  assert.ok(!fakePg.docs.has('sweeps/fdic-103.json'));
});

// ---- 6: window, trust, units --------------------------------------------------------------------------------------------------------------
test('facts dated outside the window (with a grace), undated and future-dated are stored, marked, and count toward no verdict', () => {
  const k = kept([fact({ sourceDate: '2019-03-01' }), fact({ sourceDate: '' }), fact({ sourceDate: '2027-02-01' }), fact({ sourceDate: '2025-11-20' }), fact({ sourceDate: '2025-10-01' }), fact({ sourceDate: '2026' }), fact({ sourceDate: '2026-10' })]);
  assert.deepEqual(k.map((f) => f.dateStatus), ['outOfWindow', 'undated', 'outOfWindow', 'ok', 'outOfWindow', 'undated', 'ok']);
  for (const f of k.filter((x) => x.dateStatus !== 'ok')) assert.deepEqual(verdicts([f]), { inBox: 'unclear', sellerBehavior: 'none_seen', decisionMaker: false, publishesFilings: false });
  assert.equal(verdicts([k[3]]).inBox, 'yes');
  assert.equal(dateStatus('2026-02-30', NOW, cfg), 'undated');
  assert.equal(sweepConfig({ ...M(), sweep: { ...M().sweep, windowGraceDays: 0 } }).windowGraceDays, 0);
});

test('inBox yes and discount need a verified quote or a primary source', () => {
  const press = (over) => fact({ sourceUrl: NEWS, ...over });
  assert.equal(verdicts(kept([press({ quote: 'a quote the page never carried at all' })])).inBox, 'possible');
  assert.equal(verdicts(kept([press({})])).inBox, 'yes', 'verified quote from a press page');
  assert.equal(verdicts(kept([fact({ quote: 'never said anywhere in the page text' })])).inBox, 'possible', 'a primary source alone is no longer enough for yes');
  assert.equal(verdicts(kept([fact({ quote: 'never said anywhere in the page text', amountUsd: 600 })])).inBox, 'unclear', 'out of the size range');
  const sale = (over) => fact({ topic: 'sale', scope: 'category', propertyType: null, amountUsd: 10000000, priceUsd: 8000000, ...over });
  assert.equal(verdicts(kept([sale({ sourceUrl: NEWS, quote: 'not on the page whatsoever here' })])).sellerBehavior, 'none_seen');
  assert.equal(verdicts(kept([sale({ sourceUrl: NEWS, quote: 'not on the page whatsoever here' }), sale({ priceUsd: 10000000 })])).sellerBehavior, 'par');
  assert.equal(verdicts(kept([sale({ sourceUrl: NEWS, quote: 'not on the page whatsoever here' }), sale({ priceUsd: 8000000 })])).sellerBehavior, 'discount');
  assert.equal(verdicts(kept([sale({})])).sellerBehavior, 'discount');
  assert.equal(verdicts(kept([sale({ sourceUrl: NEWS, quote: 'not on the page whatsoever here', priceUsd: 10000000 })])).sellerBehavior, 'none_seen', 'par needs the same trust as discount');
  assert.equal(verdicts(kept([sale({ priceUsd: 10000000 })])).sellerBehavior, 'par');
});

test('the price relation is computed only when price / amount is between 0.2 and 1.5; outside it, the relation is not stated', () => {
  const r = (priceUsd, amountUsd, stated = 'at_balance') => priceRelation({ priceUsd, amountUsd, priceRelativeToBalance: stated }, cfg);
  assert.deepEqual([r(8000000, 10000000), r(10000000, 10000000), r(15000000, 10000000), r(2000000, 10000000)], ['below_balance', 'at_balance', 'at_balance', 'below_balance']);
  assert.deepEqual([r(8000, 10000000, 'below_balance'), r(10000000, 6000, 'below_balance'), r(1900000, 10000000), r(15000001, 10000000)], ['not_stated', 'not_stated', 'not_stated', 'not_stated']);
  assert.equal(priceRelation({ priceUsd: null, amountUsd: 5, priceRelativeToBalance: 'below_balance' }, cfg), 'below_balance');
  assert.equal(verdicts(kept([fact({ topic: 'sale', scope: 'category', propertyType: null, amountUsd: 10000000, priceUsd: 8000 })])).sellerBehavior, 'none_seen');
  assert.match(buildSweepPrompt({ candidate: bank(101), now: NOW, buybox }), /whole US dollars[^.]*never in thousands or millions/);
});

// ---- 7, 8: who counts as a decision maker ----------------------------------------------------------------------------------------------------
test('titles: former, retired, ended-interim, assistant-to and credit-card titles do not count; CCO and CLO only when unambiguous', () => {
  const yes = ['Chief Credit Officer', 'chief lending officer', 'Senior Credit Officer', 'Head of Special Assets', 'Director of Workout', 'Manager, Managed Assets', 'Chief Credit Officer and Chief Risk Officer', 'CCO (Chief Credit Officer)', 'Credit CCO', 'CLO, Commercial Lending', 'Special Assets Manager', 'Interim Chief Credit Officer'];
  const no = ['Former Chief Credit Officer', 'Retired Chief Lending Officer', 'Chief Credit Card Officer', 'Assistant to the Chief Credit Officer', 'Interim Chief Credit Officer until March 2026', 'Chief Executive Officer', 'CCO', 'CCO, Compliance', 'Chief Compliance Officer (CCO)', 'CLO', 'Chief Legal Officer (CLO)', 'Special Assets Analyst', 'President', '', null];
  for (const t of yes) assert.equal(decisionTitle(t), true, t);
  for (const t of no) assert.equal(decisionTitle(t), false, String(t));
  assert.equal(verdicts(kept([person({ personTitle: 'Former Chief Credit Officer' })])).decisionMaker, false);
  assert.equal(verdicts(kept([person({ personTitle: 'Chief Credit Card Officer' })])).decisionMaker, false);
  assert.equal(verdicts(kept([person({ sourceDate: '2019-01-01' })])).decisionMaker, false, 'the window applies to a person fact');
  assert.equal(verdicts(kept([person({})])).decisionMaker, true);
});

test('a person fact from a press site is dropped and counted; an event may cite the press but never counts toward decisionMaker', () => {
  const r = check([person({ sourceUrl: NEWS }), fact({ topic: 'event', scope: 'category', statement: 'The bank named a new chief credit officer.', sourceUrl: NEWS, personName: 'Pat Sample', personTitle: 'Chief Credit Officer' })]);
  assert.deepEqual([r.dropped.personNotPrimary, r.kept.map((f) => f.topic)], [1, ['event']]);
  assert.equal(computeVerdicts({ facts: r.kept, buybox, cfg }).verdicts.decisionMaker, false);
  const sec = check([person({ sourceUrl: SEC }), person({ sourceUrl: 'https://efr.fdic.gov/x' })], { results: [...results, { url: 'https://efr.fdic.gov/x', snippet: 'Zephyr Test Bank' }] });
  assert.deepEqual(sec.kept.map((f) => f.primary), [true, true]);
});

// ---- 9: contact filter ---------------------------------------------------------------------------------------------------------------------
test('phone numbers are caught by form and context; dollar amounts, file numbers and plain number runs are not', () => {
  for (const t of ['Call (303)555-0100 today', 'phone: 555-0100', 'tel 555-0100', 'at (303) 555-0100', 'reach 303-555-0100', '303.555.0100', 'call 303 555 0100', 'ext. 4417 phone 555 0100', '+44 20 7946 0958', '+1 303 555 0100', 'Tel: +61 2 9876 5432']) assert.equal(hasPhone(t), true, t);
  for (const t of ['$123.456.7890', 'file no. 001-123-4567', '100 200 3000 thousand', 'balance of 303 555 0100 dollars', '$1,250,000 and 1,000,000', 'loan number 987-654-3210', '2026-08-01', 'about 100 200 3000', '1234567', 'case # 303-555-0100', 'a +5% rise', 'filed under 12-3456789']) assert.equal(hasPhone(t), false, t);
  const r = check([fact({ statement: 'Call (303)555-0100' }), fact({ quote: 'tel 555-0100' }), fact({ statement: 'A $123.456.7890 loan, file no. 001-123-4567, 100 200 3000 thousand' }), fact({ statement: 'mail jo@zephyr.test' })]);
  assert.deepEqual([r.kept.length, r.dropped.contactDetails], [1, 3]);
});

test('a mailto: or tel: source link is dropped as unparseable', () => {
  const urls = ['mailto:pat@zephyr101.test', 'tel:+13035550100'];
  const r = checkFacts({ tie: TIE, facts: urls.map((sourceUrl) => fact({ sourceUrl })), results: urls.map((url) => ({ url, snippet: '' })), cfg, now: NOW });
  assert.deepEqual([r.kept.length, r.dropped.unparseable], [0, 2]);
});

// ---- 10: dismissed and snoozed banks -------------------------------------------------------------------------------------------------------------
test('default selection skips dismissed (unless a new signal) and snoozed banks, keeps promoted ones, and an explicit candidate is still allowed', () => {
  const items = [bank(201, { score: 90 }), bank(202, { score: 80 }), bank(203, { score: 70 }), bank(204, { score: 60 }), bank(205, { score: 50, signals: [{ id: 's-new' }] }), bank(206, { score: 40 })];
  const decisions = { 'fdic:201': { status: 'dismissed', signalIds: [] }, 'fdic:202': { status: 'snoozed', until: '2026-12-31' }, 'fdic:203': { status: 'promoted' },
    'fdic:205': { status: 'dismissed', signalIds: ['s-old'] }, 'fdic:206': { status: 'snoozed', until: '2026-12-01' } };
  const dir = world({ items, decisions });
  assert.deepEqual(selectBanks({ dir, params: {}, cfg, now: NOW }).map((b) => b.cert), ['203', '204', '205', '206']);
  assert.deepEqual(selectBanks({ dir, params: { candidate: 'fdic:201' }, cfg, now: NOW }).map((b) => b.cert), ['201']);
});

// ---- 11: identity -------------------------------------------------------------------------------------------------------------------------
test('only identity "identified" yields facts; "unsure", an unknown value and a missing one are stored as ambiguous with no facts', async () => {
  for (const identity of ['unsure', 'maybe', null, '']) {
    const dir = world();
    const f = fake(() => agentOut({ facts: [fact()], identity }));
    const r = await run(dir, { candidate: 'fdic:101', force: true }, f);
    const rec = readSweep({ dir, key: 'fdic:101' });
    assert.deepEqual([r.ambiguous, rec.status, rec.facts.length, rec.verdicts.inBox], [1, 'ambiguous', 0, 'unclear'], String(identity));
  }
});

// ---- 12: filing hosts ----------------------------------------------------------------------------------------------------------------------
test('filing hosts: sec.gov and the FDIC securities filings site; efr.fdic.gov is primary but not a filing host', () => {
  assert.deepEqual(cfg.filingHosts, ['sec.gov', 'securitiesfilings.fdicconnect.fdic.gov']);
  const u = 'https://securitiesfilings.fdicconnect.fdic.gov/doc/1', e = 'https://efr.fdic.gov/doc/2';
  const r = (url) => checkFacts({ tie: TIE, facts: [fact({ sourceUrl: url })], results: [{ url, snippet: 'Zephyr Test Bank' }], cfg, now: NOW }).kept;
  assert.equal(verdicts(r(u)).publishesFilings, true);
  assert.equal(verdicts(r(e)).publishesFilings, false);
  assert.equal(r(e)[0].primary, true);
});
