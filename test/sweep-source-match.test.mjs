// The disclosure sweep: a source must be tied to THIS bank before its facts count (src/sweep.mjs checkFacts, computeVerdicts, selectBanks,
// renderSweep; src/forget.mjs). An SEC filing counts only for a filer a principal confirmed (sources/edgar/filers.json); an FDIC page only
// for the bank's own certificate; anything else only when the bank's name is in what the search returned for that URL. No network. Every
// bank, filer, person and page is invented (.test hosts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeDir, put, models, loadJson, account } from './kit.mjs';
import { runSweep, readSweep, checkFacts, computeVerdicts, sweepConfig, buildSweepPrompt, selectBanks, renderSweep, storeBank, sweepSummary, factCounts, ciksInUrl, certsInUrl } from '../src/sweep.mjs';
import { forgetInFolder } from '../src/forget.mjs';
import { LOADS } from '../src/uow.mjs';

const NOW = new Date('2026-12-09T12:00:00Z');
const buybox = loadJson('buybox.json');
const M = () => models();
const cfg = sweepConfig(M());
const KEY = { PERPLEXITY_API_KEY: 'test-key' };
const QUOTE = 'the hotel loan of $6.0 million was placed on non-accrual status';
const SNIP = `In the second quarter, ${QUOTE}.`;
const fact = (over = {}) => ({ topic: 'problem_loan', scope: 'loan', statement: 'A hotel loan was placed on non-accrual.', sourceUrl: 'https://www.sec.gov/Archives/edgar/data/9990001/000999000126000001/R35.htm', sourceDate: '2026-08-01', quote: QUOTE, amountUsd: 6000000, propertyType: 'hospitality', ...over });
const TIE = { cert: '101', names: ['Zephyr Test Bank, N.A.', 'Zephyr Test Bank'], city: 'Anytown', shared: false, ciks: [], filerNames: [] };
const check = (facts, results, tie = {}, extra = {}) => checkFacts({ facts, results, cfg, now: NOW, tie: { ...TIE, ...tie }, ...extra });
const res = (url, snippet = SNIP, title = '') => ({ url, snippet, title });
const verdicts = (facts) => computeVerdicts({ facts, buybox, cfg, now: NOW }).verdicts;
const secUrl = (cik, n = 1) => `https://www.sec.gov/Archives/edgar/data/${cik}/00099900012600000${n}/R3${n}.htm`;

// ---- The real failure: another company's SEC filing --------------------------------------------------------------------------------------
test('a bank with no confirmed filer: another company\'s SEC filing is dropped, its CIK is listed with the count and titles, and no verdict moves', () => {
  const urls = [1, 2, 3, 4].map((n) => secUrl('9990001', n));
  const results = urls.map((u, i) => res(u, SNIP, i === 3 ? 'sec-gov-archives-edgar-data-9990001-r31-htm' : `sec-gov-archives-edgar-data-9990001-r3${i + 1}-htm`));
  results.push(res(urls[0], SNIP, 'sec-gov-archives-edgar-data-9990001-r31-htm'));   // the same title again: listed once
  const r = check(urls.slice(0, 3).map((sourceUrl) => fact({ sourceUrl })), results);
  assert.deepEqual([r.kept.length, r.dropped.filerNotConfirmed], [0, 3]);
  assert.deepEqual(r.unconfirmedFilers.map((u) => [u.cik, u.facts]), [['0009990001', 3]]);
  assert.deepEqual(r.unconfirmedFilers[0].titles, ['sec-gov-archives-edgar-data-9990001-r31-htm', 'sec-gov-archives-edgar-data-9990001-r32-htm', 'sec-gov-archives-edgar-data-9990001-r33-htm'], 'at most three distinct titles');
  assert.deepEqual(verdicts(r.kept), { inBox: 'unclear', sellerBehavior: 'none_seen', decisionMaker: false, publishesFilings: false });
});

test('a run end to end with no filers.json: the facts are dropped, the record lists the unconfirmed filer, the summary has counts only, and a principal is told what to run', async () => {
  const dir = makeDir();
  put(dir, 'candidates/latest.json', { latestRepdte: '20260930', provisional: false, items: [{ key: 'fdic:101', cert: '101', name: 'Zephyr Test Bank', city: 'Anytown', state: 'CO', tier: 'A', score: 90, latestRepdte: '20260930', signals: [] }] });
  put(dir, 'suppression.json', { entries: [] }); put(dir, 'sources/fdic/institutions.json', {});
  const u = secUrl('9990001');
  const out = { status: 'completed', model: 'm', error: null, usage: { cost: { total_cost: 0.01 } },
    output: [{ type: 'search_results', results: [{ id: 1, url: u, title: 'Other Holdings annual report', snippet: SNIP }] }, { type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ identity: 'identified', facts: [fact({ sourceUrl: u })], notFound: [] }) }] }] };
  const seen = [];
  const r = await runSweep({ dir, models: M(), buybox, params: { candidate: 'fdic:101' }, env: KEY, now: NOW, sleep: async () => {}, fetchImpl: async (url, init) => { seen.push(JSON.parse(init.body).input); return { status: 200, text: async () => JSON.stringify(out) }; } });
  assert.match(seen[0], /No SEC filer is confirmed for this bank\. Do not use another company's SEC filings\./);
  const rec = readSweep({ dir, key: 'fdic:101' });
  assert.deepEqual([rec.facts.length, rec.checks.dropped.filerNotConfirmed, rec.verdicts.publishesFilings, rec.verdicts.inBox], [0, 1, false, 'unclear']);
  assert.deepEqual(rec.unconfirmedFilers, [{ cik: '0009990001', facts: 1, titles: ['Other Holdings annual report'] }]);
  const s = sweepSummary(r);
  assert.deepEqual([s.filerNotConfirmed, s.banksWithUnconfirmedFilers], [1, 1]);
  assert.doesNotMatch(JSON.stringify(s), /9990001|Other Holdings|Zephyr/);
  const text = renderSweep(rec);
  assert.match(text, /CIK 0009990001: 1 fact\(s\) dropped/);
  assert.match(text, /"Other Holdings annual report"/);
  assert.match(text, /outbound filers confirm --bank fdic:101 --cik 9990001 --by NAME/);
  assert.match(text, /re-run the sweep/i);
});

// ---- Confirmed filers --------------------------------------------------------------------------------------------------------------------
test('a confirmed CIK ties its filings with or without leading zeros, in the path, a query or an encoded viewer link; another CIK is dropped', () => {
  const ok = [secUrl('0001234567'), secUrl('1234567', 2), 'https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0001234567', 'https://www.sec.gov/ix?doc=%2FArchives%2Fedgar%2Fdata%2F1234567%2Fx.htm', 'https://www.sec.gov/cgi-bin/viewer?action=view&cik=1234567&accession_number=1'];
  const bad = [secUrl('7654321'), 'https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0000999999', secUrl('12345678')];
  const results = [...ok, ...bad].map((u) => res(u));
  const r = check([...ok, ...bad].map((sourceUrl) => fact({ sourceUrl })), results, { ciks: ['0001234567'] });
  assert.deepEqual(r.kept.map((f) => [f.sourceMatch, f.primary]), ok.map(() => ['filer', true]));
  assert.equal(r.dropped.filerNotConfirmed, 3);
  assert.deepEqual(r.unconfirmedFilers.map((u) => u.cik).sort(), ['0000999999', '0007654321', '0012345678']);
  assert.deepEqual(ciksInUrl('https://www.sec.gov/news/x'), []);   // (the helper now returns every filer number: none is [])
  const v = verdicts(r.kept);
  assert.equal(v.publishesFilings, true);
});

test('selection gives each bank its confirmed CIKs and filer names only: a rejected CIK is not confirmed; a missing filers.json means none; a shared name is flagged', () => {
  const dir = makeDir();
  const items = [101, 102, 103].map((c) => ({ key: `fdic:${c}`, cert: String(c), name: c === 103 ? 'Quillfield Test Bank' : 'Zephyr Test Bank, N.A.', city: 'Anytown', state: 'CO', tier: 'A', score: 90 - c, latestRepdte: '20260930', signals: [] }));
  put(dir, 'candidates/latest.json', { latestRepdte: '20260930', provisional: false, items });
  put(dir, 'suppression.json', { entries: [] });
  put(dir, 'sources/fdic/institutions.json', { 101: { CERT: 101, NAME: 'Zephyr Test Bank, N.A.', status: 'active' }, 102: { CERT: 102, NAME: 'Zephyr Test Bank', status: 'active' }, 103: { CERT: 103, NAME: 'Quillfield Test Bank', status: 'active' }, 104: { CERT: 104, NAME: 'Quillfield Test Bank', status: 'inactive' } });
  const pick = () => selectBanks({ dir, params: {}, cfg, now: NOW });
  assert.deepEqual(pick().map((b) => [b.ciks, b.filerNames, b.sharedName]), [[[], [], true], [[], [], true], [[], [], false]], 'no filers.json: none confirmed (an inactive bank does not share a name)');
  put(dir, 'sources/edgar/filers.json', { 'fdic:101': { bank: 'fdic:101', ciks: { '0001234567': { status: 'confirmed', filer: 'Zephyr Holdings Inc' }, '0000555555': { status: 'rejected', filer: 'Other Holdings' } } }, 'fdic:102': { bank: 'fdic:102', ciks: { '0000555555': { status: 'rejected', filer: null } } } });
  const [a, b] = pick();
  assert.deepEqual([a.ciks, a.filerNames], [['0001234567'], ['Zephyr Holdings Inc']]);
  assert.deepEqual([b.ciks, b.filerNames], [[], []]);
  assert.ok(a.names.includes('zephyr test bank'), 'the canonBank form is among the names');
  assert.ok(LOADS.sweep.includes('sources/edgar/filers.json') && LOADS.sweepSelect.includes('sources/edgar/filers.json'));
});

test('the prompt says which CIKs are this bank\'s, or that none is confirmed, and keeps its standing rules', () => {
  const withCik = buildSweepPrompt({ candidate: { key: 'fdic:101', cert: '101', name: 'Zephyr Test Bank', city: 'Anytown', state: 'CO', ciks: ['0001234567', '0007654321'] }, now: NOW, buybox });
  assert.match(withCik, /This bank's SEC filings are filed under CIK 1234567, 7654321\. A filing by any other company is not a source for this bank, even if its figures look relevant\./);
  const none = buildSweepPrompt({ candidate: { key: 'fdic:101', cert: '101', name: 'Zephyr Test Bank' }, now: NOW, buybox });
  assert.match(none, /No SEC filer is confirmed for this bank\. Do not use another company's SEC filings\./);
  for (const p of [withCik, none]) { assert.match(p, /FACTS ONLY/); assert.match(p, /LinkedIn/); assert.match(p, /ambiguous/); }
});

// ---- FDIC pages ----------------------------------------------------------------------------------------------------------------------------
test('an FDIC page that carries this bank\'s certificate is tied; another certificate is dropped', () => {
  const mine = ['https://banks.data.fdic.gov/bankfind-suite/bankfind?filters=CERT%3A101', 'https://banks.data.fdic.gov/bankfind-suite/bankfind?filters=CERT:101&x=1', 'https://banks.data.fdic.gov/bankfind-suite/bankfind/details/0101?a=1', 'https://efr.fdic.gov/x?cert=101'];
  const theirs = ['https://banks.data.fdic.gov/bankfind-suite/bankfind?filters=CERT%3A202', 'https://banks.data.fdic.gov/bankfind-suite/bankfind/details/202', 'https://efr.fdic.gov/x?cert=1010'];
  const r = check([...mine, ...theirs].map((sourceUrl) => fact({ sourceUrl })), [...mine, ...theirs].map((u) => res(u)));
  assert.deepEqual(r.kept.map((f) => [f.sourceMatch, f.primary]), mine.map(() => ['cert', true]));
  assert.equal(r.dropped.otherBank, 3);
  assert.deepEqual([certsInUrl(theirs[0]), certsInUrl(theirs[1]), certsInUrl('https://www.fdic.gov/about')], [['202'], ['202'], []]);   // (every certificate number, as an array)
});

// ---- Everything else: the name in what was returned ----------------------------------------------------------------------------------------
test('a name form in the returned title, or in a second snippet for the same URL, ties the source; case does not matter', () => {
  const u1 = 'https://news.example.test/a', u2 = 'https://news.example.test/b', u3 = 'https://news.example.test/c';
  const r = check([u1, u2, u3].map((sourceUrl) => fact({ sourceUrl })), [res(u1, SNIP, 'ZEPHYR TEST BANK posts results'), res(u2, SNIP, 'quarterly results'), res(u2, 'A note from zephyr test bank, n.a. on the quarter', 'x'), res(u3, SNIP, 'quarterly results')]);
  assert.deepEqual(r.kept.map((f) => f.sourceMatch), ['named', 'named', 'unconfirmed']);
  assert.deepEqual(r.kept.map((f) => f.primary), [false, false, false], 'a news host is never primary');
});

test('names match on whole words of normalized text: "R Bank" is not in "other bank", "Open Bank" is not in "open banking"', () => {
  const u = 'https://news.example.test/a';
  const m = (name, text) => check([fact({ sourceUrl: u })], [res(u, text, '')], { names: [name] }).kept[0].sourceMatch;
  assert.equal(m('R Bank', 'The other bank reported a loss.'), 'unconfirmed');
  assert.equal(m('Open Bank', 'Open banking rules changed.'), 'unconfirmed');
  assert.equal(m('Zephyr Test Bank', 'Zephyr Test Bankshares reported.'), 'unconfirmed');
  assert.equal(m('R Bank', 'The R. Bank reported a loss.'), 'named', 'punctuation is normalized');
  assert.equal(m('Open Bank', 'Open Bank, based in Anytown, said.'), 'named');
});

test('an alias ties the source; so does the name of a confirmed filer, and the filer name needs no city', () => {
  const u = 'https://news.example.test/a';
  assert.equal(check([fact({ sourceUrl: u })], [res(u, 'Zephyr Trust reported.')], { names: ['Zephyr Test Bank', 'Zephyr Trust'] }).kept[0].sourceMatch, 'named');
  assert.equal(check([fact({ sourceUrl: u })], [res(u, 'Zephyr Holdings reported.')]).kept[0].sourceMatch, 'unconfirmed');
  assert.equal(check([fact({ sourceUrl: u })], [res(u, 'Zephyr Holdings, Inc. reported.')], { filerNames: ['Zephyr Holdings Inc'], shared: true }).kept[0].sourceMatch, 'named');
});

test('a bank whose name another active institution shares is tied by name only when its city is in the same returned text', () => {
  const u = 'https://news.example.test/a';
  const tie = { shared: true };
  const one = (title, snippet) => check([fact({ sourceUrl: u })], [res(u, snippet, title)], tie).kept[0].sourceMatch;
  assert.equal(one('Zephyr Test Bank posts results', 'Quarterly results.'), 'unconfirmed');
  assert.equal(one('Zephyr Test Bank of Anytown posts results', 'Quarterly results.'), 'named');
  assert.equal(one('Zephyr Test Bank posts results', 'The Anytown lender said.'), 'unconfirmed', 'the city is in another text than the name');
  assert.equal(one('Anytown news', 'Zephyr Test Bank, Anytown, said.'), 'named');
});

test('a bare sec.gov page with no CIK is tied by name but never primary; without the name it is unconfirmed', () => {
  const u = 'https://www.sec.gov/news/press-release/x';
  const named = check([fact({ sourceUrl: u })], [res(u, 'Zephyr Test Bank filed.')]).kept[0];
  const bare = check([fact({ sourceUrl: u })], [res(u, 'A company filed.')]).kept[0];
  assert.deepEqual([named.sourceMatch, named.primary, bare.sourceMatch, bare.primary], ['named', false, 'unconfirmed', false]);   // review 4: an SEC page with no filer number is never primary
});

// ---- Effects ---------------------------------------------------------------------------------------------------------------------------------
test('an unconfirmed fact counts toward no verdict: not inBox yes, not a discount sale, not publishesFilings', () => {
  const news = 'https://news.example.test/a', filing = 'https://securitiesfilings.fdicconnect.fdic.gov/doc/1';
  const sale = (over) => fact({ topic: 'sale', scope: 'category', propertyType: null, amountUsd: 10000000, priceUsd: 8000000, quote: 'sold loans of $10.0 million for $8.0 million', ...over });
  const text = `${SNIP} sold loans of $10.0 million for $8.0 million`;
  const facts = [fact({ sourceUrl: news }), sale({ sourceUrl: news }), fact({ sourceUrl: filing })];
  const unconf = check(facts, [res(news, text, 'x'), res(filing, text, 'x')]);
  assert.deepEqual(unconf.kept.map((f) => f.sourceMatch), ['unconfirmed', 'unconfirmed', 'unconfirmed']);
  assert.deepEqual(verdicts(unconf.kept), { inBox: 'unclear', sellerBehavior: 'none_seen', decisionMaker: false, publishesFilings: false });
  assert.equal(factCounts(unconf.kept).unconfirmedSource, 3);
  assert.equal(factCounts(unconf.kept).primary, 0);
  const tied = check(facts, [res(news, `Zephyr Test Bank. ${text}`, 'x'), res(filing, `Zephyr Test Bank. ${text}`, 'x')]);
  assert.deepEqual(verdicts(tied.kept), { inBox: 'yes', sellerBehavior: 'discount', decisionMaker: false, publishesFilings: true });
});

test('a person fact from an unconfirmed source is dropped as not primary', () => {
  const person = (sourceUrl) => fact({ topic: 'person', scope: 'category', sourceUrl, personName: 'Pat Sample', personTitle: 'Chief Credit Officer', amountUsd: null, propertyType: null, quote: 'Pat Sample, Chief Credit Officer' });
  const sec = 'https://www.sec.gov/news/x', fd = 'https://efr.fdic.gov/x', other = secUrl('9990001');
  const r = check([person(sec), person(fd), person(other)], [res(sec, 'A company.'), res(fd, 'A page.'), res(other, 'A page.')]);
  assert.deepEqual([r.kept.length, r.dropped.personNotPrimary, r.dropped.filerNotConfirmed], [0, 2, 1]);
});

test('an older stored fact with no sourceMatch is unconfirmed wherever verdicts are recomputed: storeBank and a deletion request', () => {
  const old = { id: 'F1', topic: 'problem_loan', scope: 'loan', propertyType: 'hospitality', amountUsd: 6000000, quoteCheck: 'verified', primary: true, host: 'sec.gov', sourceDate: '2026-08-01', dateStatus: 'ok', quote: QUOTE, statement: 'A hotel loan.', sourceUrl: secUrl('1') };
  assert.deepEqual(verdicts([old]), { inBox: 'unclear', sellerBehavior: 'none_seen', decisionMaker: false, publishesFilings: false });
  const dir = makeDir();
  put(dir, 'suppression.json', { entries: [] });
  const candidate = { key: 'fdic:101', cert: '101', name: 'Zephyr Test Bank', city: 'Anytown', state: 'CO' };
  const rec = storeBank({ dir, candidate, run: { ok: true, status: 'ok', effort: 'low', model: 'm', facts: [old], dropped: {}, returned: 1, notFound: [], searchResults: 1 }, calls: [{ effort: 'low', costUsd: 0.01 }], buybox, cfg, now: NOW });
  assert.deepEqual([rec.verdicts.inBox, rec.verdicts.publishesFilings, rec.checks.unconfirmedSource, rec.checks.primary], ['unclear', false, 1, 0]);

  const d2 = makeDir();
  put(d2, 'candidates/aliases.json', {});
  put(d2, 'accounts/zb.json', account({ id: 'zb', name: 'Zephyr Test Bank', aliases: [], institutionKey: 'fdic:101', domains: [], person: { name: 'Pat Sample', title: 'CCO', email: 'pat@zephyr101.test' }, contact: { emailStatus: 'unverified', roleConfirmed: false, provenance: [] } }));
  const person = { ...old, id: 'F2', topic: 'person', scope: 'category', personName: 'Pat Sample', personTitle: 'Chief Credit Officer', statement: 'Pat Sample is the chief credit officer.', quote: 'Pat Sample, Chief Credit Officer', amountUsd: null, propertyType: null, sourceMatch: 'filer' };
  put(d2, 'sweeps/fdic-101.json', { ...rec, facts: [{ ...old, sourceMatch: 'filer' }, { ...old, id: 'F3' }, person], verdicts: { inBox: 'yes', sellerBehavior: 'none_seen', decisionMaker: true, publishesFilings: true }, unconfirmedFilers: [{ cik: '0009990001', facts: 1, titles: ['Pat Sample joins the board', 'Annual report'] }] });
  return forgetInFolder({ dir: d2, id: 'zb', by: 'Pat Example', reason: 'asked', confirm: 'Zephyr Test Bank', rules: { routes: loadJson('routes.json'), models: M(), buybox } }).then((r) => {
    assert.equal(r.counts.sweeps, 1);
    const after = JSON.parse(JSON.stringify(readSweep({ dir: d2, key: 'fdic:101' })));
    assert.deepEqual(after.facts.map((f) => f.id), ['F1', 'F3']);
    assert.deepEqual([after.verdicts.inBox, after.verdicts.decisionMaker, after.verdicts.publishesFilings], ['yes', false, true], 'the fact with a sourceMatch still counts');
    assert.deepEqual(after.basis.inBox, ['F1'], 'the one with no sourceMatch does not');
    assert.equal(after.checks.unconfirmedSource, 1);
    assert.deepEqual(after.unconfirmedFilers[0].titles, ['Annual report'], 'a title naming them is scrubbed too');
  });
});

test('renderSweep marks a fact whose source is not confirmed', () => {
  const news = 'https://news.example.test/a';
  const r = check([fact({ sourceUrl: news })], [res(news, SNIP, 'x')]);
  const rec = { _note: 'n', key: 'fdic:101', name: 'Zephyr Test Bank', date: '2026-12-09', effort: 'low', model: 'm', costUsd: 0.01, status: 'ok', verdicts: verdicts(r.kept), checks: { kept: 1, returned: 1, dropped: {}, ...factCounts(r.kept) }, facts: r.kept, notFound: [], unconfirmedFilers: [] };
  const text = renderSweep(rec);
  assert.match(text, /SOURCE NOT CONFIRMED AS THIS BANK'S/);
  assert.doesNotMatch(renderSweep({ ...rec, facts: [{ ...r.kept[0], sourceMatch: 'named' }] }), /NOT CONFIRMED/);
});
