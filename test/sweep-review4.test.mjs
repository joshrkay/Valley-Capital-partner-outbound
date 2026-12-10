// The disclosure sweep, fourth review (src/sweep.mjs, src/forget.mjs): every filer or certificate number in an address must be the bank's;
// an SEC page with no filer number is never primary; the bank's name must stand as the WHOLE name; titles kept for unconfirmed filers are
// scrubbed in every bank's record. No network. Every bank, filer and person is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeDir, put, models, loadJson, account } from './kit.mjs';
import { readSweep, checkFacts, computeVerdicts, sweepConfig, selectBanks, renderSweep, ciksInUrl, certsInUrl } from '../src/sweep.mjs';
import { forgetInFolder } from '../src/forget.mjs';

const NOW = new Date('2026-12-09T12:00:00Z');
const buybox = loadJson('buybox.json');
const cfg = sweepConfig(models());
const QUOTE = 'the hotel loan of $6.0 million was placed on non-accrual status';
const SNIP = `In the second quarter, ${QUOTE}.`;
const fact = (over = {}) => ({ topic: 'problem_loan', scope: 'loan', statement: 'A hotel loan was placed on non-accrual.', sourceDate: '2026-08-01', quote: QUOTE, amountUsd: 6000000, propertyType: 'hospitality', ...over });
const TIE = { cert: '101', names: ['Zephyr Test Bank, N.A.', 'Zephyr Test Bank'], city: 'Anytown', shared: false, ciks: ['1234567'], filerNames: [], longerNames: [] };
const run = (url, title = '', snippet = SNIP, tie = {}, extra = {}) => checkFacts({ facts: [fact({ sourceUrl: url, ...extra })], results: [{ url, title, snippet }], cfg, now: NOW, tie: { ...TIE, ...tie } });
const outcome = (r) => (r.kept[0] ? `${r.kept[0].sourceMatch}/${r.kept[0].primary}` : `dropped:${Object.entries(r.dropped).filter(([, n]) => n).map(([k]) => k).join()}`);
const SEC = 'https://www.sec.gov/Archives/edgar/data/1234567/000123456726000001/x.htm';

// ---- Fix 1: every filer number in an SEC address -----------------------------------------------------------------------------------------
test('ciksInUrl returns every filer number an address carries, in every form', () => {
  const c = ciksInUrl;
  assert.deepEqual(c('https://data.sec.gov/api/xbrl/companyfacts/CIK0009990001.json'), ['9990001']);
  assert.deepEqual(c('https://data.sec.gov/submissions/CIK0009990001.json'), ['9990001']);
  assert.deepEqual(c('https://data.sec.gov/api/xbrl/companyconcept/CIK0009990001/us-gaap/Assets.json'), ['9990001']);
  assert.deepEqual(c('https://efts.sec.gov/LATEST/search-index?q=hotel&ciks=0009990001'), ['9990001']);
  assert.deepEqual(c('https://efts.sec.gov/LATEST/search-index?q=hotel&ciks=0009990001,0001234567').sort(), ['1234567', '9990001']);
  assert.deepEqual(c('https://www.sec.gov/edgar/search/#/q=hotel&ciks=0009990001&forms=10-K'), ['9990001']);
  assert.deepEqual(c('https://www.sec.gov/edgar/search/#/cik=9990001'), ['9990001']);
  assert.deepEqual(c('https://www.sec.gov/cgi-bin/viewer?cik=9990001&doc=/Archives/edgar/data/1234567/x.htm').sort(), ['1234567', '9990001']);
  assert.deepEqual(c('https://www.sec.gov/ix?doc=/Archives/edgar/data/9990001/000999000126000001/x.htm'), ['9990001']);
  assert.deepEqual(c('https://www.sec.gov/Archives/edgar/data/1234567/../9990001/x.htm').sort(), ['1234567', '9990001'], 'the raw and the resolved address are both read');
  assert.deepEqual(c('https://www.sec.gov/Archives/edgar/data/1234567/%2e%2e/9990001/x.htm').sort(), ['1234567', '9990001']);
  assert.deepEqual(c('https://www.sec.gov/news/x'), []);
});

test('reviewer cases: another company\'s data at data.sec.gov, efts and the fragment are dropped and the filer is listed; no name rule rescues them', () => {
  for (const u of ['https://data.sec.gov/api/xbrl/companyfacts/CIK0009990001.json', 'https://data.sec.gov/submissions/CIK0009990001.json', 'https://data.sec.gov/api/xbrl/companyconcept/CIK0009990001/us-gaap/Assets.json',
    'https://efts.sec.gov/LATEST/search-index?q=hotel&ciks=0009990001', 'https://www.sec.gov/edgar/search/#/q=hotel&ciks=0009990001', 'https://www.sec.gov/edgar/browse/?CIK=9990001']) {
    const r = run(u, 'Zephyr Test Bank data');
    assert.equal(outcome(r), 'dropped:filerNotConfirmed', u);
    assert.deepEqual(r.unconfirmedFilers.map((x) => x.cik), ['0009990001'], u);
  }
});

test('a comma list of filer numbers: one unconfirmed drops the fact and is the one listed; all confirmed keeps it', () => {
  const u = 'https://efts.sec.gov/LATEST/search-index?q=hotel&ciks=0001234567,0009990001';
  const r = run(u, 'Zephyr Test Bank');
  assert.equal(outcome(r), 'dropped:filerNotConfirmed');
  assert.deepEqual(r.unconfirmedFilers.map((x) => x.cik), ['0009990001']);
  assert.equal(outcome(run(u, 'x', SNIP, { ciks: ['0001234567', '9990001'] })), 'filer/true');
});

test('two different filer numbers in one address, and a ".." path that resolves to another filer, are dropped unless every one is confirmed', () => {
  assert.equal(outcome(run('https://www.sec.gov/Archives/edgar/data/1234567/x.htm?cik=9990001')), 'dropped:filerNotConfirmed');
  assert.equal(outcome(run('https://www.sec.gov/cgi-bin/viewer?cik=9990001&doc=/Archives/edgar/data/1234567/x.htm')), 'dropped:filerNotConfirmed');
  const dots = run('https://www.sec.gov/Archives/edgar/data/1234567/../9990001/x.htm');
  assert.equal(outcome(dots), 'dropped:filerNotConfirmed');
  assert.deepEqual(dots.unconfirmedFilers.map((x) => x.cik), ['0009990001']);
  assert.equal(outcome(run('https://www.sec.gov/Archives/edgar/data/1234567/x.htm?cik=0001234567')), 'filer/true');
  assert.equal(outcome(run(SEC)), 'filer/true');
});

test('an SEC page with no filer number counts toward nothing, whatever its title says, and cannot name a person', () => {
  const u = 'https://www.sec.gov/newsroom/press-releases/2026-77';
  assert.equal(outcome(run(u, 'Zephyr Test Bank settles')), 'unconfirmed/false');
  assert.equal(outcome(run(u, 'Some other company')), 'unconfirmed/false');
  const person = { topic: 'person', scope: 'category', statement: 'Pat Invented is chief credit officer.', quote: 'Pat Invented, chief credit officer', personName: 'Pat Invented', personTitle: 'Chief Credit Officer', amountUsd: null, propertyType: null };
  const r = run(u, 'Zephyr Test Bank names officers', 'Pat Invented, chief credit officer', {}, person);
  assert.equal(r.kept.length, 0);
  assert.equal(r.dropped.personNotPrimary, 1);
  const v = computeVerdicts({ facts: run(u, 'Zephyr Test Bank settles').kept, buybox, cfg, now: NOW }).verdicts;
  assert.equal(v.publishesFilings, false, 'an SEC page that is not a confirmed filer\'s filing counts toward no verdict');
  assert.equal(v.inBox, 'unclear');
  assert.equal(outcome(run('https://www.sec.gov.evil.test/Archives/edgar/data/9990001/x.htm', 'Zephyr Test Bank')), 'named/false', 'not an SEC host at all');
});

// ---- Fix 2: every certificate number ---------------------------------------------------------------------------------------------------
test('certsInUrl returns every certificate number; the fact is cert only if all are this bank\'s', () => {
  assert.deepEqual(certsInUrl('https://banks.data.fdic.gov/api/financials?filters=CERT:101%20OR%20CERT:999').sort(), ['101', '999']);
  assert.deepEqual(certsInUrl('https://www.fdic.gov/x?cert=101&cert=999&old_cert=555').sort(), ['101', '555', '999']);
  assert.deepEqual(certsInUrl('https://banks.data.fdic.gov/bankfind-suite/bankfind/details/101?cert=101'), ['101']);
  assert.deepEqual(certsInUrl('https://www.fdic.gov/about'), []);
  const F = 'https://banks.data.fdic.gov/api/financials?';
  assert.equal(outcome(run(`${F}filters=CERT:101%20OR%20CERT:999`)), 'dropped:otherBank');
  assert.equal(outcome(run(`${F}filters=CERT:999%20OR%20CERT:101`)), 'dropped:otherBank');
  assert.equal(outcome(run(`${F}cert=101&cert=999`)), 'dropped:otherBank');
  assert.equal(outcome(run(`${F}cert=101&old_cert=999`)), 'dropped:otherBank');
  assert.equal(outcome(run('https://banks.data.fdic.gov/bankfind-suite/bankfind/details/999?cert=101')), 'dropped:otherBank');
  assert.equal(outcome(run(`${F}filters=CERT:101%20OR%20CERT:101`)), 'cert/true');
});

// ---- Fix 3: the whole name ---------------------------------------------------------------------------------------------------------------
test('the name rule needs the bank\'s whole name: a longer name that contains it does not count', () => {
  const u = 'https://news.test/a';
  const t = (title, tie = {}) => outcome(run(u, title, 'Nothing here.', tie));
  assert.equal(t('Zephyr Test Bank reports'), 'named/false');
  assert.equal(t('Zephyr Test Bank, N.A. reports'), 'named/false');
  for (const longer of ['Zephyr Test Bank and Trust', 'Zephyr Test Bank & Trust', 'Zephyr Test Bank Trust Company', 'Zephyr Test Bank of Othertown', 'Zephyr Test Bank Holdings Inc', 'Zephyr Test Bank Holding Co', 'Zephyr Test Bank Bancorp', 'Zephyr Test Bank Bancorporation', 'Zephyr Test Bank Bancshares', 'Zephyr Test Bank Financial Corp', 'Zephyr Test Bank Group'])
    assert.equal(t(`${longer} reports`), 'unconfirmed/false', longer);
  assert.equal(t('Zephyr Test Bank of Anytown reports'), 'named/false', 'of <this bank\'s own city> is the same bank');
  assert.equal(t('Zephyr Test Bank of Anytown, Colorado'), 'named/false');
  assert.equal(t('Zephyr Test Bank of Othertown reports'), 'unconfirmed/false');
  assert.equal(t('Zephyr Test Bank of Othertown, then Zephyr Test Bank reports'), 'named/false', 'one clean occurrence is enough');
  assert.equal(t('Zephyr Test Bank and Trust', { names: ['Zephyr Test Bank and Trust', 'Zephyr Test Bank'] }), 'named/false', 'the longer string is one of this bank\'s own names');
  assert.equal(t('Zephyr Test Bank Holdings Inc', { filerNames: ['Zephyr Test Bank Holdings Inc'] }), 'named/false', 'a confirmed filer\'s name matches as before');
  assert.equal(outcome(run(u, 'Market news', 'Zephyr Test Bank of Othertown. Later, Zephyr Test Bank said the loan was sold.')), 'named/false', 'a clean occurrence in a snippet');
  assert.equal(t('First Bank of Elsewhere sells a hotel loan', { names: ['First Bank'] }), 'unconfirmed/false');
  assert.equal(t('First Bank sells a hotel loan', { names: ['First Bank'] }), 'named/false');
});

test('a mention inside the longer name of another active institution is not this bank; the shared-name city rule stays', () => {
  const u = 'https://news.test/a';
  const tie = { longerNames: ['Anytown Zephyr Test Bank', 'Zephyr Test Bank Ltd Partners'] };
  assert.equal(outcome(run(u, 'Anytown Zephyr Test Bank reports', SNIP, tie)), 'unconfirmed/false');
  assert.equal(outcome(run(u, 'Zephyr Test Bank Ltd Partners reports', SNIP, tie)), 'unconfirmed/false');
  assert.equal(outcome(run(u, 'Anytown Zephyr Test Bank and then Zephyr Test Bank said', SNIP, tie)), 'named/false', 'a separate clean occurrence');
  assert.equal(outcome(run(u, 'Zephyr Test Bank reports', SNIP, { ...tie, shared: true })), 'unconfirmed/false', 'shared name, no city');
  assert.equal(outcome(run(u, 'Zephyr Test Bank, Anytown, reports', SNIP, { ...tie, shared: true })), 'named/false');
  assert.equal(outcome(run(u, 'Anytown Zephyr Test Bank reports', SNIP, { longerNames: ['Anytown Zephyr Test Bank'], names: ['Anytown Zephyr Test Bank', 'Zephyr Test Bank'] })), 'named/false', 'the longer name is the bank\'s own');
});

test('selection lists the longer names of other active institutions that contain this bank\'s name, and only those', () => {
  const dir = makeDir();
  put(dir, 'candidates/latest.json', { latestRepdte: '20260930', provisional: false, items: [{ key: 'fdic:101', cert: '101', name: 'Zephyr Test Bank, N.A.', city: 'Anytown', state: 'CO', tier: 'A', score: 90, latestRepdte: '20260930', signals: [] }] });
  put(dir, 'suppression.json', { entries: [] });
  put(dir, 'sources/fdic/institutions.json', {
    101: { CERT: 101, NAME: 'Zephyr Test Bank, N.A.', status: 'active' }, 102: { CERT: 102, NAME: 'Zephyr Test Bank and Trust Company', status: 'active' },
    103: { CERT: 103, NAME: 'Zephyr Test Bank of Othertown', status: 'inactive' }, 104: { CERT: 104, NAME: 'Quillfield Test Bank', status: 'active' }, 105: { CERT: 105, NAME: 'The Zephyr Test Bank', status: 'active' } });
  const [b] = selectBanks({ dir, params: {}, cfg, now: NOW });
  assert.deepEqual([...b.longerNames].sort(), ['zephyr test bank and trust', 'zephyr test bank and trust company', 'zephyr test bank of othertown'], 'inactive ones too (failed banks\' names appear on FDIC pages); another bank of the same name is the shared-name rule\'s, not a longer name');
  assert.equal(b.sharedName, true);
});

// ---- Fix 4: titles kept for unconfirmed filers -------------------------------------------------------------------------------------------
test('a title with an email address or a phone number is not kept for an unconfirmed filer', () => {
  const u = 'https://www.sec.gov/Archives/edgar/data/9990001/000999000126000001/R35.htm';
  const results = [u, `${u}?a=1`, `${u}?a=2`, `${u}?a=3`].map((url, i) => ({ url, snippet: SNIP, title: ['Contact pat@quill.test - Quillfield Holdings', 'Quillfield Holdings call 303-555-0100', 'Quillfield Holdings 10-Q', 'Quillfield Holdings 8-K'][i] }));
  const r = checkFacts({ facts: [fact({ sourceUrl: u })], results, cfg, now: NOW, tie: TIE });
  assert.deepEqual(r.unconfirmedFilers.map((x) => x.titles), [['Quillfield Holdings 10-Q', 'Quillfield Holdings 8-K']]);
});

test('forget scrubs an unconfirmed filer\'s titles in EVERY bank\'s sweep record, not only the forgotten person\'s own bank', async () => {
  const d = makeDir();
  put(d, 'candidates/aliases.json', {});
  put(d, 'accounts/qb.json', account({ id: 'qb', name: 'Quillfield Test Bank', aliases: [], institutionKey: 'fdic:202', domains: [], person: { name: 'Pat Invented', title: 'CCO', email: 'pat@quill.test' }, contact: { emailStatus: 'unverified', roleConfirmed: false, provenance: [] } }));
  const sweep = (key, cert, name) => put(d, `sweeps/fdic-${cert}.json`, { key, name, cert, status: 'ok', facts: [], verdicts: {}, basis: {}, checks: { dropped: {} }, notFound: [], history: [],
    unconfirmedFilers: [{ cik: '0009990001', facts: 2, titles: ['Form 4 - Pat Invented - Quillfield Holdings', 'Quillfield Holdings 10-Q'] }] });
  sweep('fdic:101', '101', 'Zephyr Test Bank'); sweep('fdic:202', '202', 'Quillfield Test Bank');
  await forgetInFolder({ dir: d, id: 'qb', by: 'Pat Example', reason: 'asked', confirm: 'Quillfield Test Bank', rules: { routes: loadJson('routes.json'), models: models(), buybox } });
  for (const key of ['fdic:101', 'fdic:202']) assert.deepEqual(readSweep({ dir: d, key }).unconfirmedFilers[0].titles, ['Quillfield Holdings 10-Q'], key);
});

// ---- Fix 5: a record from before the check -------------------------------------------------------------------------------------------------
test('renderSweep says plainly that a record stored before sources were checked may rest on facts that no longer count', () => {
  const u = SEC;
  const r = run(u, 'x');
  const rec = (facts) => ({ name: 'Zephyr Test Bank', key: 'fdic:101', date: '2026-12-01', effort: 'low', model: 'm', costUsd: 0.01, _note: 'n', status: 'ok', verdicts: { inBox: 'yes', sellerBehavior: 'none_seen', decisionMaker: false, publishesFilings: true }, basis: {},
    checks: { kept: facts.length, returned: facts.length, verified: 0, unchecked: 0, primary: 0, outOfWindow: 0, undated: 0, unconfirmedSource: 0, dropped: {} }, facts, notFound: [], unconfirmedFilers: [] });
  const old = renderSweep(rec([{ ...r.kept[0], sourceMatch: undefined }])).split('\n');
  const at = old.findIndex((l) => /stored before sources were checked against the bank/.test(l));
  assert.ok(at > 0 && old[at].includes('may rest on facts that no longer count') && old[at].includes('Sweep this bank again'));
  assert.ok(at < old.findIndex((l) => l.startsWith('In the buy box')), 'above the verdicts');
  assert.doesNotMatch(renderSweep(rec(r.kept)), /stored before sources were checked/);
});
