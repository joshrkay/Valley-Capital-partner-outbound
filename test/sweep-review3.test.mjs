// The disclosure sweep, fourth pass: a deletion at a bank whose name differs by a legal suffix, longer first names, and quotes that read as
// totals. No network. Every bank, person and page is invented (.test hosts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeDir, put, models, loadJson, account } from './kit.mjs';
import { runSweep, readSweep, computeVerdicts, sweepConfig, quoteReadsAsLoan, mentionsSuppressed } from '../src/sweep.mjs';
import { forgetInFolder } from '../src/forget.mjs';
import { personHashes } from '../src/guard.mjs';

const NOW = new Date('2026-12-09T12:00:00Z');
const buybox = loadJson('buybox.json');
const M = () => models();
const cfg = sweepConfig(M());
const A = 'https://www.zephyr101.test/a';
const B = 'https://www.zephyr101.test/leadership/sample-pat';
const out = (facts) => ({ status: 200, text: async () => JSON.stringify({ status: 'completed', model: 'm', error: null, usage: { cost: { total_cost: 0.01 } },
  output: [{ type: 'search_results', results: [{ id: 1, url: A, snippet: 'x', title: 't' }, { id: 2, url: B, snippet: 'x', title: 't' }] }, { type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ identity: 'identified', facts, notFound: [] }) }] }] }) });
const P = (name, url = A) => ({ topic: 'person', scope: 'category', statement: 'The chief credit officer.', sourceUrl: url, sourceDate: '2026-08-01', quote: 'q', personName: name, personTitle: 'Chief Credit Officer' });
const rules = () => ({ routes: loadJson('routes.json'), models: M(), buybox });
function setup(bankName, accountName, key) {
  const dir = makeDir();
  put(dir, 'candidates/latest.json', { latestRepdte: '20260930', provisional: false, items: [{ key: 'fdic:101', cert: '101', name: bankName, city: 'Anytown', state: 'CO', tier: 'A', score: 90, latestRepdte: '20260930', signals: [] }] });
  put(dir, 'candidates/decisions.json', {}); put(dir, 'suppression.json', { entries: [] }); put(dir, 'sources/fdic/institutions.json', { 101: { WEBADDR: 'www.zephyr101.test' } }); put(dir, 'sources/edgar/filers.json', Object.fromEntries([101, 102, 103, 104, 105].map((c) => [`fdic:${c}`, { bank: `fdic:${c}`, ciks: { '0000000001': { status: 'confirmed', filer: 'Zephyr Holdings' } } }])));
  put(dir, 'accounts/zb.json', account({ id: 'zb', name: accountName, aliases: [], institutionKey: key, domains: [], person: { name: 'Pat Sample', title: 'CCO', email: 'pat@zephyr101.test' }, contact: { emailStatus: 'unverified', roleConfirmed: false, provenance: [] } }));
  return dir;
}
const sweep = (dir, facts) => runSweep({ dir, models: M(), buybox, params: { candidate: 'fdic:101', force: true }, env: { PERPLEXITY_API_KEY: 'k' }, fetchImpl: async () => out(facts), now: NOW, sleep: async () => {} });
const forget = (dir, accountName) => forgetInFolder({ dir, id: 'zb', by: 'Pat Example', reason: 'asked', confirm: accountName, rules: rules() });
const people = (dir) => readSweep({ dir, key: 'fdic:101' }).facts.map((f) => f.personName);

for (const [label, bankName, accountName] of [['the sweep names the bank with a suffix, the account does not', 'Zephyr Test Bank 101, N.A.', 'Zephyr Test Bank 101'], ['the account names the bank with a suffix, the sweep does not', 'Zephyr Test Bank 101', 'Zephyr Test Bank 101, N.A.'],
  ['an alias of the bank in the candidate list', 'Zephyr Holding Group', 'Zephyr Test Bank 101']]) {
  test(`no institution key, ${label}: the deleted person is scrubbed and the next sweep drops them`, async () => {
    const dir = setup(bankName, accountName, undefined);
    if (label.startsWith('an alias')) put(dir, 'candidates/aliases.json', { 'fdic:101': ['Zephyr Test Bank 101'] });
    await sweep(dir, [P('Pat Sample')]);
    assert.deepEqual(people(dir), ['Pat Sample']);
    const r = await forget(dir, accountName);
    assert.deepEqual([r.counts.sweeps, people(dir)], [1, []]);
    const again = await sweep(dir, [P('Pat Sample'), P('Sample, Pat')]);
    assert.deepEqual([people(dir), readSweep({ dir, key: 'fdic:101' }).checks.dropped.suppressedPerson, again.ok], [[], 2, true]);
  });
}

test('a longer first name is dropped by the sweep as forget\'s scrub removes it; the reverse cannot be matched from a hash', async () => {
  const dir = setup('Zephyr Test Bank 101', 'Zephyr Test Bank 101', 'fdic:101');
  await sweep(dir, [P('Pat Jordan Sample'), P('Sample, Pat'), P('Patricia Sample'), P('Patrick Sample'), { ...P('x'), topic: 'event', statement: 'New CCO named.', personName: null, sourceUrl: B }]);
  assert.equal(readSweep({ dir, key: 'fdic:101' }).facts.length, 5);
  await forget(dir, 'Zephyr Test Bank 101');
  assert.deepEqual(readSweep({ dir, key: 'fdic:101' }).facts, []);
  await sweep(dir, [P('Pat Jordan Sample'), P('Sample, Pat Jordan'), P('Patricia Sample'), P('Patrick Sample'), P('Lee Other'), { ...P('x'), topic: 'event', statement: 'New CCO named.', personName: null, sourceUrl: B }]);
  assert.deepEqual(people(dir), ['Lee Other']);
  const inst = ['Zephyr Test Bank 101'];
  assert.equal(mentionsSuppressed([{ type: 'person', hashes: personHashes('Patricia Sample', inst) }], ['Pat Sample'], inst), false);
});

// ---- inBox: a total is never a single loan ------------------------------------------------------------------------------------------------------
const loan = (quote, amountUsd = 6200000) => ({ id: 'F1', topic: 'problem_loan', scope: 'loan', propertyType: 'hospitality', amountUsd, quoteCheck: 'verified', primary: true, sourceMatch: 'filer', dateStatus: 'ok', sourceDate: '2026-08-01', quote });
const inBox = (quote, amountUsd) => computeVerdicts({ facts: [loan(quote, amountUsd)], buybox, cfg, now: NOW }).verdicts.inBox;

test('verified category-total quotes are "possible", never "yes", whatever else the quote carries', () => {
  for (const q of ['Nonaccrual hotel loans totaled $6.2 million, and the allowance for credit losses rose.', 'Nonaccrual loans were $6.2 million ... (see the accompanying note).',
    '...$6.2 million...; the credit quality of the book weakened.', 'Nonaccrual loans increased to $6.2 million, the largest note on the list.', 'The hotel loan portfolio was $6.2 million.',
    'Hotel loans on nonaccrual: $6.2 million, up from a year ago; the credit quality of the book weakened.']) assert.equal(inBox(q), 'possible', q);
});

test('four single-loan phrasings are "yes"', () => {
  for (const [q, amount] of [['a $6.2 million hotel loan', 6200000], ['one multifamily loan of $7.9 million', 7900000], ['a loan relationship totaling $6.2 million', 6200000], ['the $6.2 million note secured by a hotel', 6200000],
    ['the hotel loan of $6,200,000 was placed on nonaccrual', 6200000]]) assert.equal(inBox(q, amount), 'yes', q);
});

test('a mixed quote is judged by the clause the fact\'s own amount is in: the total is "possible", the single loan stays "yes"', () => {
  const q = 'Nonaccrual loans totaled $9.0 million, including one hotel loan of $6.2 million.';
  assert.equal(inBox(q, 9000000), 'possible');
  assert.equal(inBox(q, 6200000), 'yes');
  assert.ok(quoteReadsAsLoan(loan(q, 9000000)).includes('reads_as_category_total'));
  assert.equal(inBox('Nonaccrual loans totaled $6.2 million; a hotel loan of $6.2 million is the largest.', 6200000), 'possible', 'the same amount also attaches to a total: the totals check wins');
});
