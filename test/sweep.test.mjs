// The disclosure sweep (src/sweep.mjs): the checks and verdicts are code, the model's answer is only a list of facts. No network: a fake
// Perplexity Agent API. Every bank, person and page is invented (.test hosts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { makeDir, put, models, loadJson } from './kit.mjs';
import { readJson } from '../src/store.mjs';
import { runSweep, sweepSummary, checkFacts, computeVerdicts, sweepConfig, buildSweepPrompt, sweepRel, readSweep, bankHost, quoteCheck, selectBanks } from '../src/sweep.mjs';
import { runJob, JOB_KINDS } from '../src/platform/worker.mjs';
import { LOADS, withUnitOfWork, snapshotFromDir } from '../src/uow.mjs';

const TIE = { cert: '101', names: ['Zephyr Test Bank'], ciks: ['1'] };   // the SEC filer in these fixtures (CIK 1) is confirmed for the bank
const NOW = new Date('2026-12-09T12:00:00Z');
const buybox = loadJson('buybox.json');
const M = () => models();
const cfg = sweepConfig(M());
const KEY = { PERPLEXITY_API_KEY: 'test-key' };

const bank = (cert, over = {}) => ({ key: `fdic:${cert}`, cert: String(cert), name: `Zephyr Test Bank ${cert}`, city: 'Anytown', state: 'CO', tier: 'A', score: 100 - (Number(cert) % 100), latestRepdte: '20260930', ...over });
function world({ items = [bank(101), bank(102), bank(103)], provisional = false, suppression = [], institutions = {} } = {}) {
  const dir = makeDir();
  put(dir, 'candidates/latest.json', { latestRepdte: '20260930', provisional, items });
  put(dir, 'suppression.json', { entries: suppression });
  put(dir, 'sources/fdic/institutions.json', institutions);
  put(dir, 'sources/edgar/filers.json', Object.fromEntries(items.map((i) => [i.key, { bank: i.key, ciks: { '0000000001': { status: 'confirmed', filer: 'Zephyr Holdings' } } }])));
  return dir;
}
const PAGE = (cert, p) => `https://www.zephyr${cert}.test/${p}`;
const SEC = 'https://www.sec.gov/Archives/edgar/data/1/zephyr-10k.htm';
const fact = (over = {}) => ({ topic: 'problem_loan', scope: 'loan', statement: 'A hotel loan was placed on non-accrual.', sourceUrl: SEC, sourceDate: '2026-08-01', quote: 'the hotel loan of $6.0 million was placed on non-accrual status', amountUsd: 6000000, propertyType: 'hospitality', ...over });
const SNIP = 'In the second quarter, the hotel loan of $6.0 million was placed on non-accrual status. A chief credit officer joined.';
const agentOut = ({ facts = [], identity = 'identified', results, cost = 0.01, extra = {} } = {}) => ({ status: 'completed', model: 'vendor/model-x', error: null, usage: { cost: { total_cost: cost } },
  output: [{ type: 'search_results', results: results ?? [{ id: 1, url: SEC, title: 't', snippet: SNIP, last_updated: '2026-08-01' }] }, { type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ identity, facts, notFound: [], ...extra }) }] }] });
// A fake that answers by the certificate number in the prompt, recording every request.
function fake(byCert = {}, dflt = () => agentOut({ facts: [fact()] })) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body); calls.push(body);
    const cert = /certificate number (\d+)/.exec(body.input)?.[1];
    const out = (byCert[cert] ?? dflt)(body);
    return { status: 200, text: async () => JSON.stringify(out) };
  };
  return { fetchImpl, calls };
}
const run = (dir, params, f, over = {}) => runSweep({ dir, models: M(), buybox, params, env: KEY, fetchImpl: f.fetchImpl, now: NOW, sleep: async () => {}, ...over });

test('the prompt names the bank by name, city, state and certificate, asks for facts only with the standing rules, and sends the blocked list as the exclude filter', async () => {
  const p = buildSweepPrompt({ candidate: bank(101), now: NOW, buybox });
  assert.match(p, /Zephyr Test Bank 101, Anytown, CO\. FDIC certificate number 101\./);
  assert.match(p, /ambiguous/); assert.match(p, /FACTS ONLY/); assert.match(p, /No email addresses, phone numbers/); assert.match(p, /LinkedIn/); assert.match(p, /2025-12-09 and 2026-12-09/);
  assert.match(p, /no yes or no verdict/);
  const dir = world(); const f = fake();
  const r = await run(dir, { candidate: 'fdic:101' }, f);
  assert.equal(r.ok, true);
  const filter = f.calls[0].tools[0].filters.search_domain_filter;
  for (const d of ['linkedin.com', 'zoominfo.com', 'bankregreports.com', 'ibanknet.com']) assert.ok(filter.includes(`-${d}`), d);
  assert.equal(f.calls[0].effort, 'low');
});

test('a fact whose URL the response did not return is dropped and counted; a returned URL matches by canonical form', () => {
  const results = [{ url: 'https://WWW.Zephyr1.test/a/', snippet: 'x' }];
  const { kept, dropped } = checkFacts({ tie: TIE, now: NOW, cfg, results, facts: [fact({ sourceUrl: 'https://zephyr1.test/a' }), fact({ sourceUrl: 'https://zephyr1.test/invented' })] });
  assert.equal(kept.length, 1); assert.equal(dropped.notReturned, 1);
});

test('blocked and unparseable hosts are dropped and counted even when the response returned them; malformed facts are counted', () => {
  const urls = ['https://uk.linkedin.com/in/x', 'https://www.bankregreports.com/p', 'not a url', 'ftp://zephyr1.test/a'];
  const results = urls.map((url) => ({ url, snippet: 'x' }));
  const { kept, dropped } = checkFacts({ tie: TIE, now: NOW, cfg, results, facts: [...urls.map((sourceUrl) => fact({ sourceUrl })), { topic: 'nonsense' }, null] });
  assert.equal(kept.length, 0);
  assert.deepEqual([dropped.blocked, dropped.unparseable, dropped.malformed], [2, 2, 2]);
  assert.ok(sweepConfig({ ...M(), sweep: { ...M().sweep, excludeDomains: ['extra.test'] } }).blocked.includes('extra.test'));
});

test('quote check: verified when it is in a snippet returned for that URL, else unchecked and still kept', () => {
  const results = [{ url: SEC, snippet: SNIP }];
  const { kept } = checkFacts({ tie: TIE, now: NOW, cfg, results, facts: [fact(), fact({ quote: 'a sentence the page never said at all' }), fact({ quote: 'short' }), fact({ quote: 'the hotel loan of $6.0 million ... non-accrual status' })] });
  assert.deepEqual(kept.map((f) => f.quoteCheck), ['verified', 'unchecked', 'unchecked', 'verified']);
  assert.equal(quoteCheck('', [SNIP]), 'unchecked');
});

test('primary flag: sec.gov, any fdic.gov host and the bank\'s own site; not a look-alike or a news site', () => {
  const urls = ['https://www.sec.gov/a', 'https://efr.fdic.gov/b', 'https://www.zephyrbank.test/c', 'https://news.test/d?zephyrbank.test', 'https://notsec.gov.example.test/e', 'https://evil-sec.gov/f'];
  const { kept } = checkFacts({ tie: TIE, now: NOW, cfg, bankSite: bankHost('https://www.zephyrbank.test/home'), results: urls.map((url) => ({ url, snippet: 'Zephyr Test Bank' })), facts: urls.map((sourceUrl) => fact({ sourceUrl })) });
  assert.deepEqual(kept.map((f) => f.primary), [false, true, true, false, false, false]);   // review 4: sec.gov with no filer number (here /a) is never primary
  assert.equal(bankHost('www.Example.test'), 'example.test'); assert.equal(bankHost(''), null);
});

test('contact details and suppressed people are dropped; a person is stored by name and title only', () => {
  const results = [{ url: SEC, snippet: '' }];
  const person = (over) => fact({ topic: 'person', scope: 'category', statement: 'Pat Sample is the chief credit officer.', personName: 'Pat Sample', personTitle: 'Chief Credit Officer', amountUsd: null, propertyType: null, ...over });
  const { kept, dropped } = checkFacts({ tie: TIE, now: NOW, cfg, results, suppression: [{ type: 'person', value: 'Sam Optout' }], facts: [person(), person({ statement: 'Reach Pat at pat@zephyr.test' }), person({ quote: 'call 303-555-0100' }), person({ personName: 'Sam Optout' })] });
  assert.equal(kept.length, 1); assert.deepEqual([dropped.contactDetails, dropped.suppressedPerson], [2, 1]);
  assert.equal(kept[0].personName, 'Pat Sample');
});

// A fact whose quote is on the page and carries its own amount, as a real single-loan disclosure does.
const K = (over = {}) => { const q = over.quote ?? (Number.isFinite(over.amountUsd) ? `the hotel loan of $${over.amountUsd.toLocaleString('en-US')} was placed on non-accrual status` : fact().quote); return checkFacts({ tie: TIE, now: NOW, cfg, results: [{ url: SEC, snippet: q }], facts: [fact({ ...over, quote: q })] }).kept; };
const verdicts = (facts) => computeVerdicts({ facts, buybox, cfg }).verdicts;

test('inBox: yes only for a loan or relationship of a buy-box type inside the size range; a category total never counts', () => {
  assert.equal(verdicts(K({})).inBox, 'yes');
  assert.equal(verdicts(K({ scope: 'relationship' })).inBox, 'yes');
  assert.equal(verdicts(K({ scope: 'category', amountUsd: 6000000 })).inBox, 'unclear');
  assert.equal(verdicts(K({ propertyType: 'office' })).inBox, 'unclear');
  assert.equal(verdicts(K({ propertyType: null })).inBox, 'unclear');
  assert.equal(verdicts(K({ amountUsd: 500000 })).inBox, 'unclear');
  assert.equal(verdicts(K({ amountUsd: 30000000 })).inBox, 'unclear');
  assert.equal(verdicts(K({ amountUsd: null })).inBox, 'unclear');
  assert.equal(verdicts(K({ topic: 'charge_off' })).inBox, 'unclear');
  assert.equal(verdicts(K({ amountUsd: 1000000 })).inBox, 'yes', 'the bounds are inside');
  assert.equal(verdicts(K({ quote: 'the hotel loan was placed on non-accrual status' })).inBox, 'possible', 'the amount is not in the quote');
  assert.equal(verdicts([]).inBox, 'unclear');
});

test('sellerBehavior: discount, par or none seen, from kept sale facts; a stated price wins over a stated relation', () => {
  const sale = (over) => K({ topic: 'sale', scope: 'category', propertyType: null, ...over });
  assert.equal(verdicts(sale({ priceRelativeToBalance: 'below_balance' })).sellerBehavior, 'discount');
  assert.equal(verdicts(sale({ priceRelativeToBalance: 'at_balance' })).sellerBehavior, 'par');
  assert.equal(verdicts(sale({ priceRelativeToBalance: 'not_stated' })).sellerBehavior, 'none_seen');
  assert.equal(verdicts(sale({ amountUsd: 10000000, priceUsd: 8000000, priceRelativeToBalance: 'at_balance' })).sellerBehavior, 'discount');
  assert.equal(verdicts(sale({ amountUsd: 10000000, priceUsd: 10000000, priceRelativeToBalance: 'below_balance' })).sellerBehavior, 'par');
  assert.equal(verdicts([...sale({ priceRelativeToBalance: 'at_balance' }), ...sale({ priceRelativeToBalance: 'below_balance' })].map((f, i) => ({ ...f, id: `F${i}` }))).sellerBehavior, 'discount');
  assert.equal(verdicts(K({})).sellerBehavior, 'none_seen');
});

test('decisionMaker needs a credit or special assets title from a primary source; publishesFilings needs a sec.gov or filing-site fact', () => {
  const person = (over) => K({ topic: 'person', scope: 'category', personName: 'Pat Sample', personTitle: 'Chief Credit Officer', amountUsd: null, propertyType: null, ...over });
  assert.equal(verdicts(person({})).decisionMaker, true);
  assert.equal(verdicts(person({ personTitle: 'Head of Special Assets' })).decisionMaker, true);
  assert.equal(verdicts(person({ personTitle: 'Chief Lending Officer' })).decisionMaker, true);
  assert.equal(verdicts(person({ personTitle: 'Chief Executive Officer' })).decisionMaker, false);
  assert.equal(verdicts(person({ sourceUrl: 'https://news.test/a' })).decisionMaker, false, 'not primary (and not returned)');
  const secondary = checkFacts({ tie: TIE, now: NOW, cfg, results: [{ url: 'https://news.test/a', snippet: '' }], facts: [fact({ topic: 'person', personName: 'Pat Sample', personTitle: 'Chief Credit Officer', sourceUrl: 'https://news.test/a' })] }).kept;
  assert.equal(verdicts(secondary).decisionMaker, false);
  assert.equal(verdicts(K({})).publishesFilings, true);
  assert.equal(verdicts(K({ sourceUrl: SEC })).publishesFilings, true);
  const other = checkFacts({ tie: TIE, now: NOW, cfg, results: [{ url: 'https://news.test/a', snippet: '' }], facts: [fact({ sourceUrl: 'https://news.test/a' })] }).kept;
  assert.equal(verdicts(other).publishesFilings, false);
});

test('a verdict the model supplies, on the answer or on a fact, is ignored: the stored verdicts come from code', async () => {
  const dir = world(); const cheat = fact({ scope: 'category', inBox: 'yes', verdict: 'yes', sellerBehavior: 'discount' });
  const f = fake({}, () => agentOut({ facts: [cheat], extra: { inBox: 'yes', verdicts: { inBox: 'yes', decisionMaker: true }, decisionMaker: true } }));
  await run(dir, { candidate: 'fdic:101' }, f);
  const rec = readSweep({ dir, key: 'fdic:101' });
  assert.deepEqual(rec.verdicts, { inBox: 'unclear', sellerBehavior: 'none_seen', decisionMaker: false, publishesFilings: true });
  assert.deepEqual(Object.keys(rec.facts[0]).filter((k) => /verdict|inBox|seller/i.test(k)), []);
});

test('a same-name refusal is stored as ambiguous with no facts and no verdicts, and is not a failure', async () => {
  const dir = world(); const f = fake({}, () => agentOut({ identity: 'ambiguous', facts: [fact()], cost: 0.02 }));
  const r = await run(dir, { candidate: 'fdic:101' }, f);
  const rec = readSweep({ dir, key: 'fdic:101' });
  assert.deepEqual([r.ok, r.ambiguous, r.swept, r.failed], [true, 1, 0, 0]);
  assert.deepEqual([rec.status, rec.facts.length, rec.verdicts.inBox, rec.costUsd], ['ambiguous', 0, 'unclear', 0.02]);
});

test('the cost cap stops the run cleanly before the next call and says so', async () => {
  const dir = world(); const f = fake({}, () => agentOut({ cost: 0.4 }));
  const r = await run(dir, {}, f, { models: { ...M(), sweep: { ...M().sweep, maxCostUsd: 0.5 } } });
  assert.equal(f.calls.length, 2);
  assert.deepEqual([r.stoppedForCost, r.swept, r.notRun, r.costUsd, r.ok], [true, 2, 1, 0.8, true]);
  assert.ok(!readJson(join(dir, 'sweeps', 'fdic-103.json'), null));
});

test('a missing key fails up front and spends nothing; so does a provisional list; a dry run prints one request and spends nothing', async () => {
  const dir = world(); const f = fake();
  const r = await run(dir, {}, f, { env: {} });
  assert.deepEqual([r.ok, r.reason, f.calls.length], [false, 'missing_perplexity_key', 0]);
  assert.equal(readJson(join(dir, 'sweeps', 'fdic-101.json'), null), null);
  await assert.rejects(run(world({ provisional: true }), {}, f), /provisional/);
  const d = await run(dir, { effort: 'medium' }, f, { env: {}, dryRun: true });
  assert.deepEqual([d.dryRun, d.request.effort, d.selected, f.calls.length], [true, 'medium', 3, 0]);
  assert.doesNotMatch(JSON.stringify(d), /test-key/);
  const ex = await run(world({ provisional: true }), { candidate: 'fdic:101' }, fake());
  assert.equal(ex.ok, true, 'a named bank is allowed on a provisional list');
});

test('selection: Tier A, latest period, not suppressed, highest score first, limited; effort and tier can be asked for', () => {
  const items = [bank(110, { score: 50 }), bank(111, { score: 90 }), bank(112, { score: 70, tier: 'B' }), bank(113, { score: 95, latestRepdte: '20260630' }), bank(114, { score: 80 }), bank(115, { score: 99, name: 'Hidden Suppressed Bank' })];
  const dir = world({ items, suppression: [{ type: 'institution', value: 'Hidden Suppressed Bank' }] });
  assert.deepEqual(selectBanks({ dir, params: {}, cfg }).map((b) => b.cert), ['111', '114', '110']);
  assert.deepEqual(selectBanks({ dir, params: { limit: 2 }, cfg }).map((b) => b.cert), ['111', '114']);
  assert.deepEqual(selectBanks({ dir, params: { tier: 'B' }, cfg }).map((b) => b.cert), ['112']);
  assert.throws(() => selectBanks({ dir, params: { candidate: 'fdic:115' }, cfg }), /suppressed/);
  assert.throws(() => selectBanks({ dir, params: { candidate: 'fdic:999' }, cfg }), /No candidate/);
});

test('escalation reruns at medium only the banks whose low result cites securities filings', async () => {
  const dir = world();
  const f = fake({ 102: () => agentOut({ facts: [fact({ sourceUrl: 'https://www.zephyr102.test/q', quote: 'a quote that is long enough' })], results: [{ url: 'https://www.zephyr102.test/q', snippet: '' }] }) });
  const r = await run(dir, { escalate: true }, f);
  const efforts = f.calls.map((c) => [/certificate number (\d+)/.exec(c.input)[1], c.effort]);
  assert.deepEqual(efforts, [['101', 'low'], ['101', 'medium'], ['102', 'low'], ['103', 'low'], ['103', 'medium']].filter((x) => x[0] !== '102' || x[1] === 'low'));
  assert.equal(r.escalated, 2);
  assert.deepEqual([readSweep({ dir, key: 'fdic:101' }).effort, readSweep({ dir, key: 'fdic:102' }).effort], ['medium', 'low']);
  assert.equal(readSweep({ dir, key: 'fdic:101' }).calls.length, 2);
  assert.equal(readSweep({ dir, key: 'fdic:101' }).costUsd, 0.02);
});

test('latest run wins and the previous run\'s date and verdicts are kept in a short history; a failed rerun leaves the stored document alone', async () => {
  const dir = world();
  await run(dir, { candidate: 'fdic:101' }, fake());
  const later = new Date('2026-12-16T12:00:00Z');
  await run(dir, { candidate: 'fdic:101', force: true }, fake({}, () => agentOut({ facts: [] })), { now: later });
  const rec = readSweep({ dir, key: 'fdic:101' });
  assert.equal(rec.date, '2026-12-16');
  assert.deepEqual(rec.history, [{ date: '2026-12-09', lane: 'general', effort: 'low', verdicts: { inBox: 'yes', sellerBehavior: 'none_seen', decisionMaker: false, publishesFilings: true } }]);
  for (let i = 0; i < 7; i++) await run(dir, { candidate: 'fdic:101', force: true }, fake(), { now: new Date(later.getTime() + (i + 1) * 86400000) });
  assert.equal(readSweep({ dir, key: 'fdic:101' }).history.length, 5);
  const bad = { fetchImpl: async () => ({ status: 401, text: async () => '{}' }) };
  const r = await run(dir, { candidate: 'fdic:101', force: true }, bad);
  assert.deepEqual([r.ok, r.failed, r.failures], [false, 1, { auth: 1 }]);
  assert.equal(readSweep({ dir, key: 'fdic:101' }).date, '2026-12-23', 'the last good run is still stored');
  assert.equal(sweepRel('fdic:101'), 'sweeps/fdic-101.json');
  assert.throws(() => sweepRel('fdic:../x'));
});

test('invalid output from the model is a failure that still counts its cost, and stores nothing', async () => {
  const dir = world();
  const f = { fetchImpl: async () => ({ status: 200, text: async () => JSON.stringify({ ...agentOut(), output: [{ type: 'message', content: [{ type: 'output_text', text: 'sorry, here is prose' }] }] }) }) };
  const r = await run(dir, { candidate: 'fdic:101' }, f);
  assert.deepEqual([r.ok, r.failures, r.costUsd], [false, { invalid_output: 1 }, 0.01]);
  assert.equal(readSweep({ dir, key: 'fdic:101' }), null);
});

test('the bank\'s own site comes from the FDIC institution list, so its pages are primary', async () => {
  const dir = world({ institutions: { 101: { NAME: 'x', WEBADDR: 'www.zephyr101.test' } } });
  const u = PAGE(101, 'leadership');
  const f = fake({ 101: () => agentOut({ facts: [fact({ topic: 'person', scope: 'category', sourceUrl: u, personName: 'Pat Sample', personTitle: 'Chief Credit Officer', amountUsd: null, propertyType: null, quote: 'Pat Sample, Chief Credit Officer' })], results: [{ url: u, snippet: 'Pat Sample, Chief Credit Officer' }] }) });
  await run(dir, { candidate: 'fdic:101' }, f);
  const rec = readSweep({ dir, key: 'fdic:101' });
  assert.deepEqual([rec.facts[0].primary, rec.facts[0].quoteCheck, rec.verdicts.decisionMaker, rec.verdicts.publishesFilings], [true, 'verified', true, false]);
});

test('the sweep.run job: a unit of work with exactly LOADS.sweep, writes only sweeps/, summary has counts and no names; a missing key fails up front', async () => {
  assert.ok(JOB_KINDS.includes('sweep.run'));
  const dir = world({ items: [bank(101, { name: 'Zephyr Distinctive Bank' })] });
  const snap = snapshotFromDir(dir, LOADS.sweep);
  const f = fake();
  const client = { unitOfWork: async (load, fn) => withUnitOfWork({ load: async () => snap, flush: async () => {} }, load, fn).then(({ plan, result }) => { client.plan = plan; return { result }; }) };
  const rules = { models: M(), buybox };
  const job = { kind: 'sweep.run', params: { candidate: 'fdic:101' } };
  const out = await runJob({ client, job, rules, deps: { env: KEY, fetchImpl: f.fetchImpl, now: () => NOW, sleep: async () => {} } });
  assert.equal(out.ok, true);
  assert.deepEqual(client.plan.docs.map((d) => d.path), ['sweeps/fdic-101.json']);
  assert.doesNotMatch(JSON.stringify(out.summary), /Zephyr|fdic|101|sec\.gov|http/);
  assert.deepEqual([out.summary.swept, out.summary.verdicts.inBox, out.summary.costUsd], [1, { yes: 1 }, 0.01]);
  const calls = f.calls.length;
  const none = await runJob({ client, job, rules, deps: { env: {}, fetchImpl: f.fetchImpl } });
  assert.deepEqual([none.ok, none.summary, f.calls.length], [false, { reason: 'missing_perplexity_key' }, calls]);
  assert.deepEqual(sweepSummary({ reason: 'x' }), { reason: 'x' });
});
