// The disclosure sweep, third pass (src/sweep.mjs, src/forget.mjs): a deletion made while a run is in flight, the name forms a page can
// use, the same bank under a slightly different name, verdicts that read the quote and not the model's labels, and the retry rule. No
// network. Every bank, person and page is invented (.test hosts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { makeDir, put, models, loadJson, account } from './kit.mjs';
import { sweepRun, runSweep, runSweepOn, computeVerdicts, sweepConfig, readSweep, mentionsSuppressed, nameForms, checkFacts, amountsIn, quoteReadsAsLoan } from '../src/sweep.mjs';
import { forgetInFolder, canonBank } from '../src/forget.mjs';
import { personHashes, nameHashes } from '../src/guard.mjs';
import { readJson } from '../src/store.mjs';
import { platformClient } from '../src/platform/client.mjs';
import { fakePostgrest } from './postgrest-fake.mjs';

const TIE = { cert: '101', names: ['Zephyr Test Bank'], ciks: ['1'] };   // the SEC filer in these fixtures (CIK 1) is confirmed for the bank
const NOW = new Date('2026-12-09T12:00:00Z');
const buybox = loadJson('buybox.json');
const M = () => models();
const cfg = sweepConfig(M());
const KEY = { PERPLEXITY_API_KEY: 'test-key' };
const SEC = 'https://www.sec.gov/Archives/edgar/data/1/z.htm';
const A = 'https://www.zephyr101.test/a';
const B = 'https://www.zephyr101.test/b';
const PATH_URL = 'https://www.zephyr101.test/leadership/pat-sample';
const NEWS = 'https://news.example.test/s';
const INST = ['Zephyr Test Bank 101', 'fdic:101'];
const urls = [SEC, A, B, PATH_URL, NEWS];
const out = (facts) => ({ status: 200, text: async () => JSON.stringify({ status: 'completed', model: 'm', error: null, usage: { cost: { total_cost: 0.01 } },
  output: [{ type: 'search_results', results: urls.map((url, i) => ({ id: i + 1, url, snippet: 'x', title: 't' })) }, { type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ identity: 'identified', facts, notFound: [] }) }] }] }) });
const F = (o) => ({ topic: 'event', scope: 'category', statement: 's', sourceUrl: SEC, sourceDate: '2026-08-01', quote: 'q', amountUsd: null, propertyType: null, ...o });
const P = (o) => F({ topic: 'person', statement: 'The chief credit officer.', personTitle: 'Chief Credit Officer', sourceUrl: A, ...o });
const bank = (c, o = {}) => ({ key: `fdic:${c}`, cert: String(c), name: `Zephyr Test Bank ${c}`, city: 'Anytown', state: 'CO', tier: 'A', score: 90, latestRepdte: '20260930', signals: [], ...o });
function world(items, suppression = []) {
  const d = makeDir();
  put(d, 'candidates/latest.json', { latestRepdte: '20260930', provisional: false, items }); put(d, 'candidates/decisions.json', {}); put(d, 'suppression.json', { entries: suppression });
  put(d, 'sources/fdic/institutions.json', { 101: { WEBADDR: 'www.zephyr101.test' } });
  put(d, 'sources/edgar/filers.json', Object.fromEntries([101, 102, 103, 104, 105].map((c) => [`fdic:${c}`, { bank: `fdic:${c}`, ciks: { '0000000001': { status: 'confirmed', filer: 'Zephyr Holdings' } } }])));
  return d;
}
const rules = () => ({ routes: loadJson('routes.json'), models: M(), buybox });
const acct = (o = {}) => account({ id: 'zb', name: 'Zephyr Test Bank 101', aliases: [], institutionKey: 'fdic:101', domains: [], person: { name: 'Pat Sample', title: 'CCO', email: 'pat@zephyr101.test' }, contact: { emailStatus: 'unverified', roleConfirmed: false, provenance: [] }, ...o });
const run = (dir, params, fetchImpl, over = {}) => runSweep({ dir, models: M(), buybox, params, env: KEY, fetchImpl, now: NOW, sleep: async () => {}, ...over });
const forget = (dir) => forgetInFolder({ dir, id: 'zb', by: 'Pat Example', reason: 'asked', confirm: 'Zephyr Test Bank 101', rules: rules() });
const names = (rec) => rec.facts.map((f) => f.personName ?? f.statement);

// ---- A: a deletion made while a run is in flight ------------------------------------------------------------------------------------------
test('a person deleted during a run is not written for a later bank (CLI path)', async () => {
  const dir = world([bank(101, { score: 90 }), bank(102, { score: 95 })]);
  put(dir, 'accounts/zb.json', acct());
  let n = 0;
  const person = () => out([P({ statement: 'Pat Sample is the chief credit officer.', personName: 'Pat Sample' })]);
  await run(dir, {}, async () => { n++; if (n === 1) { await forget(dir); return out([]); } return person(); });
  const rec = readSweep({ dir, key: 'fdic:101' });
  assert.deepEqual([rec.facts.length, rec.checks.dropped.suppressedPerson, rec.verdicts.decisionMaker], [0, 1, false]);
});

test('a person deleted during a run is not written for a later bank (platform path: the write loads suppression.json fresh)', async () => {
  const fakePg = fakePostgrest();
  const seed = (path, body) => fakePg.docs.set(path, { path, kind: 'json', body, text: null, version: 1 });
  seed('candidates/latest.json', { latestRepdte: '20260930', provisional: false, items: [bank(101, { score: 90 }), bank(102, { score: 95 })] });
  seed('suppression.json', { entries: [] }); seed('sources/fdic/institutions.json', { 101: { WEBADDR: 'www.zephyr101.test' }, 102: { WEBADDR: 'www.zephyr101.test' } });
  const client = platformClient({ url: 'https://example-project.supabase.test', key: 'service', fetchImpl: fakePg.fetchImpl });
  let n = 0;
  const f = async () => {
    n++;
    if (n === 1) seed('suppression.json', { entries: [{ type: 'person', hashes: personHashes('Pat Sample', [...INST, 'Zephyr Test Bank 102', 'fdic:102']) }] });   // what a deletion request stores (the person at each bank)
    return out([P({ statement: 'Pat Sample is the chief credit officer.', personName: 'Pat Sample' }), F({ statement: 'A new chief credit officer was named.', sourceUrl: PATH_URL })]);
  };
  const r = await runSweepOn({ client, models: M(), buybox, env: KEY, fetchImpl: f, now: NOW, sleep: async () => {} });
  assert.equal(r.swept, 2);
  for (const k of ['101', '102']) {
    const rec = fakePg.docs.get(`sweeps/fdic-${k}.json`).body;
    assert.deepEqual([rec.facts.length, rec.checks.dropped.suppressedPerson, rec.verdicts.decisionMaker], [0, 2, false], k);
  }
});

// ---- B: the forms of a name -----------------------------------------------------------------------------------------------------------------
test('suppressed-name matching reads last name first, a middle name and a link path; it errs toward dropping', () => {
  const hashed = [{ type: 'person', hashes: personHashes('Pat Sample', INST) }];
  for (const t of ['Sample, Pat is the CCO.', 'SAMPLE, PAT A. JR. signed', 'Pat Jordan Sample joined', 'Pat J. Sample', 'Sample Pat', 'Sample, Pat Jordan', 'Pat Jordan Q Sample Jr']) assert.equal(mentionsSuppressed(hashed, [t], INST), true, t);
  assert.equal(mentionsSuppressed(hashed, ['no name here'], INST, [PATH_URL]), true, 'a link path');
  assert.equal(mentionsSuppressed(hashed, [], INST, ['https://x.test/team/sample_pat.html']), true, 'a link path, last name first');
  assert.equal(mentionsSuppressed(hashed, ['Patrick Sample'], INST), true, 'a longer first name on the same last name (as forget\'s scrub reads it)');
  assert.equal(mentionsSuppressed(hashed, ['Pa Sample', 'Pam Sample'], INST), false, 'a different first name');
  assert.equal(mentionsSuppressed([{ type: 'person', hashes: personHashes('Patricia Sample', INST) }], ['Pat Sample'], INST), false, 'the reverse cannot be matched from a hash');
  assert.equal(mentionsSuppressed(hashed, ['Pat Sample'], ['Other Bank']), false, 'a hashed person at an institution is that bank\'s');
  assert.equal(mentionsSuppressed([{ type: 'person', hashes: nameHashes('Pat Sample') }], ['Pat Sample'], ['Other Bank']), true, 'a name-only entry matches anywhere');
  // A known cost, accepted: a suppressed "Grant Price" drops a fact that says "grant price concessions".
  assert.equal(mentionsSuppressed([{ type: 'person', hashes: personHashes('Grant Price', INST) }], ['The bank will grant price concessions.'], INST), true);
  assert.deepEqual(nameForms(['a', 'b', 'c']).map((w) => w.join(' ')), ['a b c', 'b c a', 'a c', 'c a', 'b a']);
});

test('forget scrubs every form from the sweep, decisionMaker falls with the removed person, and the next sweep drops the same forms', async () => {
  const dir = world([bank(101)]);
  put(dir, 'accounts/zb.json', acct());
  const facts = [P({ statement: 'Patrick Sample is CCO.', personName: 'Patrick Sample', sourceUrl: A }), P({ personName: 'Pat Jordan Sample', sourceUrl: B, quote: 'Chief Credit Officer' }),
    F({ statement: 'A new chief credit officer was appointed.', sourceUrl: PATH_URL, quote: 'appointed' }), F({ statement: 'SAMPLE, PAT A. JR. signed the 10-K.', quote: 'signed' }), F({ statement: 'Unrelated merger news.' })];
  await run(dir, { candidate: 'fdic:101', force: true }, async () => out(facts));
  assert.equal(readSweep({ dir, key: 'fdic:101' }).verdicts.decisionMaker, true);
  await forget(dir);
  const after = readSweep({ dir, key: 'fdic:101' });
  assert.deepEqual([names(after), after.verdicts.decisionMaker, after.basis.decisionMaker, after.checks.kept], [['Unrelated merger news.'], false, [], 1]);
  assert.doesNotMatch(JSON.stringify(after), /Sample/);
  await run(dir, { candidate: 'fdic:101', force: true }, async () => out([P({ statement: 'Sample, Pat is the CCO.', personName: 'Sample, Pat' }), P({ personName: 'Pat J. Sample', quote: 'q' }), P({ personName: 'Pat Jordan Sample' }),
    F({ statement: 'New CCO appointed.', sourceUrl: PATH_URL }), F({ statement: 'Pat Sample named CCO.' }), F({ statement: 'Unrelated merger news.' })]));
  const again = readSweep({ dir, key: 'fdic:101' });
  assert.deepEqual([names(again), again.checks.dropped.suppressedPerson, again.verdicts.decisionMaker], [['Unrelated merger news.'], 5, false]);
});

// ---- C: the same bank under a slightly different name --------------------------------------------------------------------------------------
test('canonBank strips legal suffixes and a leading "The", and keeps "Bank" and "Bank & Trust" apart', () => {
  assert.equal(canonBank('Zephyr Test Bank 101, N.A.'), canonBank('Zephyr Test Bank 101'));
  assert.equal(canonBank('The Zephyr Test Bank 101 Inc.'), 'zephyr test bank 101');
  assert.equal(canonBank('Zephyr Test Bank, National Association'), 'zephyr test bank');
  for (const sfx of ['Corp', 'Corporation', 'Co', 'Company']) assert.equal(canonBank(`Zephyr Test Bank ${sfx}`), 'zephyr test bank', sfx);
  assert.notEqual(canonBank('Zephyr Bank'), canonBank('Zephyr Bank & Trust'));
});

test('forget uses the strong check for the person\'s own bank when the sweep names it differently: a suffix, or a candidate alias; not for another bank', async () => {
  const dir = world([bank(101, { name: 'Zephyr Test Bank 101, N.A.' })]);
  put(dir, 'accounts/zb.json', acct({ institutionKey: undefined }));
  await run(dir, { candidate: 'fdic:101', force: true }, async () => out([P({ statement: 'Pat Sample is CCO.', personName: 'Pat Sample' }), F({ statement: 'Unrelated.' })]));
  assert.equal(readSweep({ dir, key: 'fdic:101' }).facts.length, 2);
  const r = await forget(dir);
  assert.deepEqual([r.counts.sweeps, names(readSweep({ dir, key: 'fdic:101' }))], [1, ['Unrelated.']]);
  // A candidate alias.
  const d2 = world([bank(101, { name: 'Zephyr Holding Group' })]);
  put(d2, 'candidates/aliases.json', { 'fdic:101': ['Zephyr Test Bank 101'] });
  put(d2, 'accounts/zb.json', acct({ institutionKey: undefined }));
  await run(d2, { candidate: 'fdic:101', force: true }, async () => out([P({ statement: 'Pat Sample is CCO.', personName: 'Pat Sample' })]));
  assert.equal((await forget(d2)).counts.sweeps, 1);
  // "& Trust" is another bank: its sweep is looked at for contact details only.
  const d3 = world([bank(101, { name: 'Zephyr Test Bank 101 & Trust' })]);
  put(d3, 'accounts/zb.json', acct({ institutionKey: undefined }));
  await run(d3, { candidate: 'fdic:101', force: true }, async () => out([P({ statement: 'Pat Sample is CCO.', personName: 'Pat Sample' })]));
  assert.equal((await forget(d3)).counts.sweeps, undefined);
  assert.equal(readSweep({ dir: d3, key: 'fdic:101' }).facts.length, 1);
});

// ---- D: verdicts read the quote ---------------------------------------------------------------------------------------------------------------
const verdicts = (facts, now = NOW) => computeVerdicts({ facts, buybox, cfg, now }).verdicts;
const loan = (over = {}) => ({ id: 'F1', topic: 'problem_loan', scope: 'loan', propertyType: 'hospitality', amountUsd: 6200000, quoteCheck: 'verified', primary: true, sourceMatch: 'filer', sourceDate: '2026-08-01', dateStatus: 'ok', quote: 'The hotel loan of $6.2 million was placed on nonaccrual', ...over });

test('a category total labelled as a loan is "possible", never "yes"; yes needs a verified quote with the amount and a single-loan cue', () => {
  const NEWSPAGE = 'Zephyr Test Bank said nonaccrual loans in the commercial real estate portfolio increased during the quarter.';
  const raw = [{ topic: 'problem_loan', scope: 'loan', statement: 'A hotel loan of $6.2m went nonaccrual.', sourceUrl: NEWS, sourceDate: '2026-08-01', quote: 'Nonaccrual loans in the commercial real estate portfolio increased', amountUsd: 6200000, propertyType: 'hospitality' }];
  const { kept } = checkFacts({ tie: TIE, facts: raw, results: [{ url: NEWS, snippet: NEWSPAGE }], cfg, now: NOW });
  assert.deepEqual([kept[0].quoteCheck, verdicts(kept).inBox], ['verified', 'possible']);
  const c = computeVerdicts({ facts: kept, buybox, cfg, now: NOW });
  assert.deepEqual(c.basis.inBoxRules.F1.sort(), ['amount_not_in_quote', 'no_single_loan_cue', 'reads_as_category_total']);
  assert.equal(verdicts([loan()]).inBox, 'yes');
  assert.deepEqual(computeVerdicts({ facts: [loan()], buybox, cfg, now: NOW }).basis.inBoxRules, { F1: 'verified_quote_amount_single_loan' });
  for (const [over, why] of [[{ primary: true, quoteCheck: 'unchecked' }, 'a primary source alone'], [{ quote: 'The hotel loan went nonaccrual' }, 'no amount'], [{ quote: 'A $6.2 million increase in nonaccrual loans' }, 'no cue'],
    [{ quote: 'The loan portfolio of $6.2 million rose' }, 'portfolio'], [{ quote: 'The aggregate of one loan of $6.2 million' }, 'aggregate'], [{ quote: 'The hotel loan of $9 million went nonaccrual' }, 'other amount']]) assert.equal(verdicts([loan(over)]).inBox, 'possible', why);
  assert.equal(verdicts([loan({ scope: 'category' })]).inBox, 'unclear');
  assert.equal(verdicts([loan({ amountUsd: 500000, quote: 'The hotel loan of $500,000 went nonaccrual' })]).inBox, 'unclear');
});

test('amounts are read from a quote in any common form, within one percent; cues are single-loan words', () => {
  const has = (q, v) => amountsIn(q).some((x) => Math.abs(x - v) <= v * 0.01);
  for (const q of ['a $6.2 million loan', 'a loan of $6,200,000', 'a loan of 6.2 million', 'a $6.2m loan', 'a $6,150 thousand loan', 'a loan of $6.2MM']) assert.equal(has(q, 6200000), true, q);
  assert.equal(has('a loan of $6.5 million', 6200000), false);
  const base = { quoteCheck: 'verified', amountUsd: 6200000 };
  for (const q of ['one loan of $6.2 million', 'the loan was $6.2 million', 'a loan relationship of $6.2 million', 'a credit facility of $6.2 million', 'the note for $6.2 million']) assert.deepEqual(quoteReadsAsLoan({ ...base, quote: q }), [], q);
  assert.ok(quoteReadsAsLoan({ ...base, quote: 'Loans of $6.2 million were nonaccrual' }).includes('reads_as_category_total'));
});

test('a stored fact with no dateStatus is dated from its sourceDate wherever verdicts are computed, never assumed in the window', () => {
  const old = { ...loan({ sourceDate: '2019-01-01' }) }; delete old.dateStatus;
  assert.equal(verdicts([old]).inBox, 'unclear');
  const fresh = { ...loan() }; delete fresh.dateStatus;
  assert.equal(verdicts([fresh]).inBox, 'yes');
  const undated = { ...loan({ sourceDate: '' }) }; delete undated.dateStatus;
  assert.equal(verdicts([undated]).inBox, 'unclear');
  assert.equal(verdicts([fresh], new Date('2030-01-01T00:00:00Z')).inBox, 'unclear', 'the date is read against the time of the computation');
});

// ---- E: retries and the cap -------------------------------------------------------------------------------------------------------------------
test('the cap is checked before each call, so a run exceeds it by at most one call; every 5xx is counted at the assumed cost', async () => {
  const dir = world([bank(101), bank(102, { score: 80 }), bank(103, { score: 70 })]);
  const calls = [];
  const f = async () => { calls.push(1); return { status: 200, text: async () => JSON.stringify({ status: 'completed', model: 'm', error: null, usage: { cost: { total_cost: 0.04 } }, output: [{ type: 'search_results', results: [] }, { type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ identity: 'identified', facts: [], notFound: [] }) }] }] }) }; };
  const r = await run(dir, {}, f, { models: { ...M(), sweep: { ...M().sweep, maxCostUsd: 0.05 } } });
  assert.deepEqual([calls.length, r.costUsd, r.stoppedForCost, r.notRun], [2, 0.08, true, 1]);
  const d2 = world([bank(101)]);
  const calls2 = [];
  const r2 = await run(d2, {}, async () => { calls2.push(1); return { status: 504, text: async () => 'gateway timeout' }; });
  assert.deepEqual([calls2.length, r2.failures, r2.costAssumed, r2.costUsd], [1, { server_error: 1 }, 1, 0.15]);
});
