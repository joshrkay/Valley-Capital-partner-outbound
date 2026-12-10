// The disclosure sweep, fifth review (src/sweep.mjs): on an SEC host only a confirmed filer counts; an FDIC filter the code cannot fully read
// does not tie a page by name; the name rule's continuations are narrower. No network. Every bank, filer and person is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeDir, put, models, loadJson } from './kit.mjs';
import { checkFacts, computeVerdicts, sweepConfig, selectBanks, ciksInUrl } from '../src/sweep.mjs';

const NOW = new Date('2026-12-09T12:00:00Z');
const buybox = loadJson('buybox.json');
const cfg = sweepConfig(models());
const QUOTE = 'the hotel loan of $6.0 million was placed on non-accrual status';
const SNIP = `In the second quarter, ${QUOTE}.`;
const fact = (over = {}) => ({ topic: 'problem_loan', scope: 'loan', statement: 'A hotel loan was placed on non-accrual.', sourceDate: '2026-08-01', quote: QUOTE, amountUsd: 6000000, propertyType: 'hospitality', ...over });
const TIE = { cert: '101', names: ['Zephyr Test Bank, N.A.', 'Zephyr Test Bank'], city: 'Anytown', shared: false, ciks: ['1234567'], filerNames: [], longerNames: [] };
const run = (url, title = '', snippet = SNIP, tie = {}) => checkFacts({ facts: [fact({ sourceUrl: url })], results: [{ url, title, snippet }], cfg, now: NOW, tie: { ...TIE, ...tie } });
const outcome = (r) => (r.kept[0] ? `${r.kept[0].sourceMatch}/${r.kept[0].primary}` : `dropped:${Object.entries(r.dropped).filter(([, n]) => n).map(([k]) => k).join()}`);

// ---- Fix A: SEC hosts ----------------------------------------------------------------------------------------------------------------
test('ciksInUrl reads a JSON-ish ciks list and a (CIK n) pattern inside a parameter', () => {
  assert.deepEqual(ciksInUrl('https://efts.sec.gov/LATEST/search-index?ciks=%5B%220009990001%22%5D'), ['9990001']);
  assert.deepEqual(ciksInUrl('https://efts.sec.gov/LATEST/search-index?ciks=[0009990001,0001234567]').sort(), ['1234567', '9990001']);
  assert.deepEqual(ciksInUrl('https://efts.sec.gov/LATEST/search-index?ciks=["0009990001"]'), ['9990001']);
  assert.deepEqual(ciksInUrl('https://efts.sec.gov/LATEST/search-index?q=hotel&entityName=Quillfield%20Test%20Bank%20(CIK%200009990001)'), ['9990001']);
  assert.deepEqual(ciksInUrl('https://www.sec.gov/newsroom/press-releases/2026-77'), []);
});

test('on an SEC host only a confirmed filer counts: no filer number means unconfirmed, whatever the title says', () => {
  for (const u of ['https://www.sec.gov/newsroom/press-releases/2026-77', 'https://data.sec.gov/api/xbrl/frames/us-gaap/LoansReceivable/USD/CY2026Q2I.json', 'https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&company=zephyr']) {
    const r = run(u, 'Zephyr Test Bank loans');
    assert.equal(outcome(r), 'unconfirmed/false', u);
    const v = computeVerdicts({ facts: r.kept, buybox, cfg, now: NOW }).verdicts;
    assert.equal(v.inBox, 'unclear', u);
    assert.equal(v.publishesFilings, false, u);
  }
  assert.equal(outcome(run('https://www.sec.gov/Archives/edgar/data/1234567/000123456726000001/x.htm')), 'filer/true', 'a confirmed filer still counts');
});

test('a foreign filer in a JSON-ish ciks list or a (CIK n) pattern is dropped and listed', () => {
  for (const u of ['https://efts.sec.gov/LATEST/search-index?q=hotel&ciks=%5B%220009990001%22%5D', 'https://efts.sec.gov/LATEST/search-index?q=hotel&ciks=["0009990001"]',
    'https://efts.sec.gov/LATEST/search-index?q=hotel&entityName=Zephyr%20Test%20Bank%20(CIK%200009990001)']) {
    const r = run(u, 'Zephyr Test Bank results');
    assert.equal(outcome(r), 'dropped:filerNotConfirmed', u);
    assert.deepEqual(r.unconfirmedFilers.map((x) => x.cik), ['0009990001'], u);
  }
});

// ---- Fix B: FDIC filters -------------------------------------------------------------------------------------------------------------
test('an FDIC filter the code cannot fully read is not tied by name; a readable one follows the certificate rule', () => {
  const F = 'https://banks.data.fdic.gov/api/financials?';
  for (const q of ['filters=CERT:%5B100%20TO%20999%5D', 'filters=CERT%20IN%20(999)', 'filters=FED_RSSD:5555', 'filter=NAME:%22Zephyr%22', 'filters=CERT:101%20AND%20ACTIVE:1', 'filters=CERT:101&filters=FED_RSSD:5555'])
    assert.equal(outcome(run(`${F}${q}`, 'Zephyr Test Bank')), 'unconfirmed/false', q);
  assert.equal(outcome(run(`${F}filters=CERT:(101%20OR%20999)`, 'Zephyr Test Bank')), 'dropped:otherBank');
  assert.equal(outcome(run(`${F}filters=CERT:(999)`, 'Zephyr Test Bank')), 'dropped:otherBank');
  assert.equal(outcome(run(`${F}filters=CERT:(101%20OR%20101)`)), 'cert/true');
  assert.equal(outcome(run(`${F}filters=CERT:101`)), 'cert/true');
  assert.equal(outcome(run(`${F}filters=CERT:%22101%22,CERT:%22999%22`)), 'dropped:otherBank');
  assert.equal(outcome(run(`${F}cert=999&filters=FED_RSSD:5555`, 'Zephyr Test Bank')), 'dropped:otherBank', 'a foreign certificate still drops it');
  assert.equal(outcome(run('https://www.fdic.gov/news/x', 'Zephyr Test Bank reports')), 'named/true', 'no filter at all: the name rule as before');
});

// ---- Fix C: the name rule ------------------------------------------------------------------------------------------------------------
test('a suffix canonBank strips is not a continuation; financial, trust and "group of" are narrower', () => {
  const u = 'https://news.test/a';
  const t = (title, tie = {}) => outcome(run(u, title, 'Nothing here.', tie));
  for (const clean of ['Zephyr Test Bank Corporation reports', 'Zephyr Test Bank Corp loans', 'Zephyr Test Bank Inc sells', 'Zephyr Test Bank Co sells', 'Zephyr Test Bank financial results Q3', 'Zephyr Test Bank trust department',
    'Zephyr Test Bank. Group of lenders sues'])
    assert.equal(t(clean), 'named/false', clean);
  for (const longer of ['Zephyr Test Bank Financial Corp', 'Zephyr Test Bank financial services', 'Zephyr Test Bank Financial Group', 'Zephyr Test Bank Trust Company', 'Zephyr Test Bank trust co', 'Zephyr Test Bank trust corporation', 'Zephyr Test Bank and trust', 'Zephyr Test Bank & Trust', 'Zephyr Test Bank Group reports', 'Zephyr Test Bank Financial', 'Zephyr Test Bank Trust'])   // the last word of the text counts as a continuation
    assert.equal(t(longer), 'unconfirmed/false', longer);
});

test('selection also lists the names of inactive institutions that contain this bank\'s name', () => {
  const dir = makeDir();
  put(dir, 'candidates/latest.json', { latestRepdte: '20260930', provisional: false, items: [{ key: 'fdic:101', cert: '101', name: 'Zephyr Test Bank', city: 'Anytown', state: 'CO', tier: 'A', score: 90, latestRepdte: '20260930', signals: [] }] });
  put(dir, 'suppression.json', { entries: [] });
  put(dir, 'sources/fdic/institutions.json', { 101: { CERT: 101, NAME: 'Zephyr Test Bank', status: 'active' }, 202: { CERT: 202, NAME: 'Old Zephyr Test Bank', status: 'inactive' }, 203: { CERT: 203, NAME: 'Quillfield Test Bank', status: 'inactive' } });
  const [b] = selectBanks({ dir, params: {}, cfg, now: NOW });
  assert.deepEqual([...b.longerNames], ['old zephyr test bank']);
  assert.equal(outcome(run('https://www.fdic.gov/bank-failures/x', 'Old Zephyr Test Bank failure', 'x', { longerNames: b.longerNames })), 'unconfirmed/false');
});
