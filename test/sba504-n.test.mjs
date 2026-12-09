// Follow-ups N1 to N8 of the second-pass review of the SBA 504 source (docs/sba-504.md). Each case below was shown failing on the code before the
// fix. Invented names only (test/sba504-fake.mjs); no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { makeDir, put, loadJson } from './kit.mjs';
import { readJson, writeJson } from '../src/store.mjs';
import { runSba504, runSba504Search, runSba504Base, newestCached } from '../src/sources/sba504.mjs';
import { runJob } from '../src/platform/worker.mjs';
import * as S from '../src/sba504.mjs';
import { PERSON_WITHHELD } from '../src/lenders.mjs';
import { filtersInWords, valuesOfFilters } from '../web/lib/sba504-view.mjs';
import { fakeSba, Q1, Q2, INSTITUTIONS, row, csv, NAMES } from './sba504-fake.mjs';

const NOW = new Date('2026-12-09T12:00:00Z');
const cfg = (over = {}) => ({ ...structuredClone(loadJson('config.json').sba504), minIntervalMs: 0, ...over });
const buybox = loadJson('buybox.json'), metros = loadJson('metros.json');
const R = S.sba504Rules({ config: cfg(), buybox, metros });
const BANKS = { ...INSTITUTIONS, 301: { NAME: 'Zelda Marbury', CITY: 'Anytown', STALP: 'CO' } };
const common = (dir, site, extra = {}) => ({ dir, sba504: cfg(), buybox, metros, fetchImpl: site.fetchImpl, now: NOW, sleep: async () => {}, nowMs: () => 0, ...extra });
const bankRow = (over) => row({ BorrName: 'Zephyrine Probe LLC', BorrStreet: '9 Quillon Probe', ThirdPartyLender_Name: 'ZELDA MARBURY', ThirdPartyLender_City: 'Anytown', ThirdPartyLender_State: 'CO', ...over });
const withRows = (...rs) => { const q = Q1(); q.now = [...q.now, ...rs]; return q; };
const world = (banks = BANKS) => { const dir = makeDir(); put(dir, 'sources/fdic/institutions.json', banks); return dir; };

// ---- N1: the worker's pre-check has no bank list ---------------------------------------------------------------------------------------------
test('N1: a queued search for a bank named like a person runs in the worker (the web accepted it); a real person\'s name is still refused before anything is requested or stored', async () => {
  const dir = world(), site = fakeSba({ quarters: [withRows(bankRow())] });
  const client = { unitOfWork: async (loads, fn) => ({ result: await fn(dir) }) };
  const rules = { config: { ...loadJson('config.json'), sba504: cfg() }, buybox, metros };
  const deps = { fetchImpl: site.fetchImpl, sleep: async () => {}, nowMs: () => 0, now: () => NOW };
  const lenders = S.lenderMatcher({ institutions: BANKS }).policy;
  const p = { filters: { lender: 'Zelda Marbury', status: 'all', state: 'CO' }, name: 'zm' };
  assert.doesNotThrow(() => S.jobParams(p, R, { lenders }), 'the web checks with the bank list');
  const out = await runJob({ client, job: { kind: 'sources.sba504', params: p }, rules, deps });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.summary.stored, true);
  assert.equal(S.readSearch({ dir, name: 'zm' }).loans.length, 1);
  // A real person's name (no bank of that name in the list): refused by runSba504Search, with the list loaded, before a request, a run line or a stored search.
  const calls = site.state.calls.length;
  await assert.rejects(runJob({ client, job: { kind: 'sources.sba504', params: { filters: { lender: 'Pat Example', status: 'all', state: 'CO' }, name: 'pat' } }, rules, deps }), /reads as a person/);
  assert.equal(site.state.calls.length, calls, 'no request was made');
  assert.equal(S.readSearch({ dir, name: 'pat' }), null, 'nothing was stored');
  // The pre-check still refuses what needs no list: an unknown filter, a bad name.
  assert.throws(() => S.jobParams({ filters: { nope: 1 }, name: 'x' }, R, { deferLenderCheck: true }), /Unknown filter/);
});

// ---- N2: an unclosed quote, and a file that shrinks ------------------------------------------------------------------------------------------
test('N2a: the shipped rule reads no malformed row, and a read with one fails naming the file and the count, writing nothing and marking nothing unlisted', async () => {
  assert.equal(loadJson('config.json').sba504.maxMalformedRows, 0);
  const dir = world(INSTITUTIONS), site = fakeSba({ quarters: [Q1(), Q2()] });
  await runSba504(common(dir, site));
  const before = JSON.stringify(S.readSba504Loans(dir));
  site.state.q = 1;
  const corrupt = async (url, init) => {
    const res = await site.fetchImpl(url, init);
    if (!String(url).endsWith(NAMES.now('261231'))) return res;
    const lines = (await res.text()).split('\r\n');
    lines[2] = lines[2].replace(/,"([^"]*)"/, ',"$1');   // one field opens a quote and never closes it: everything after it is one record
    return new Response(lines.join('\r\n'), { status: 200 });
  };
  const r = await runSba504(common(dir, { fetchImpl: corrupt }));
  assert.equal(r.outcome, 'failed');
  assert.match(r.errors[0], /FOIA_504_FY2010_Present_asof_261231\.csv: 1 row \(1 in all\) has a number of cells that differs/);
  assert.match(r.errors[0], /unclosed quote can swallow every row after it/);
  assert.match(r.errors[0], /raise sba504\.maxMalformedRows in config\.json/);
  assert.equal(JSON.stringify(S.readSba504Loans(dir)), before, 'nothing was written, so no stored loan is marked no longer listed');
  assert.equal(S.readSba504State(dir).asOf, '2026-09-30');
});

test('N2b: a file whose row count falls against the last read by more than the rule file\'s percentage fails the pull unless it is forced', async () => {
  assert.equal(loadJson('config.json').sba504.maxRowDropPercent, 1);
  const dir = world(INSTITUTIONS), site = fakeSba({ quarters: [Q1(), Q2()] });
  site.state.q = 1;
  const bigger = await runSba504(common(dir, site));   // an honest second quarter, with more rows, is fine
  site.state.q = 1;
  assert.equal(bigger.outcome, 'ok', JSON.stringify(bigger.errors));
  const dir2 = world(INSTITUTIONS), site2 = fakeSba({ quarters: [Q2(), Q2()] });
  await runSba504(common(dir2, site2));
  const before = JSON.stringify(S.readSba504Loans(dir2));
  site2.state.q = 1;
  const q = Q2(); q.asOfLong = 'March 31, 2027'; q.ymd = '270331'; q.old = q.old.slice(0, -1);
  const shrunk = fakeSba({ quarters: [Q2(), q] }); shrunk.state.q = 1;
  const r = await runSba504(common(dir2, shrunk));
  assert.equal(r.outcome, 'failed');
  assert.match(r.errors[0], /FOIA_504_FY1991_FY2009_asof_270331\.csv has \d+ rows, down from \d+ at the last read \(more than 1%\)/);
  assert.match(r.errors[0], /force the pull|raise sba504\.maxRowDropPercent/);
  assert.equal(JSON.stringify(S.readSba504Loans(dir2)), before, 'nothing was written');
  assert.equal(S.readSba504State(dir2).asOf, '2026-12-31', 'the stored date does not move');
  const forced = await runSba504(common(dir2, shrunk, { force: true }));
  assert.equal(forced.outcome, 'ok', JSON.stringify(forced.errors));
  assert.deepEqual(S.rowDrops([{ name: 'FOIA_504_FY2010_Present_asof_260930.csv', rows: 1000 }], [{ name: 'FOIA_504_FY2010_Present_asof_261231.csv', rows: 990 }], { maxRowDropPercent: 1 }), [], 'exactly 1% is allowed');
  assert.equal(S.rowDrops([{ name: 'FOIA_504_FY2010_Present_asof_260930.csv', rows: 1000 }], [{ name: 'FOIA_504_FY2010_Present_asof_261231.csv', rows: 989 }], { maxRowDropPercent: 1 }).length, 1);
  assert.deepEqual(S.rowDrops(undefined, [{ name: 'a_asof_261231.csv', rows: 5 }], { maxRowDropPercent: 1 }), [], 'the first read has nothing to fall against');
});

// ---- N3: the saved search keeps its description, and a newer one is never rewritten --------------------------------------------------------
test('N3: a person\'s lender filter is replaced by the withheld marker, not deleted, and only a search saved before the rule is rewritten at a pull', async () => {
  const dir = world(), site = fakeSba({ quarters: [withRows(bankRow())] });
  await runSba504(common(dir, site));
  const s = await runSba504Search(common(dir, site, { filters: { lender: 'Zelda Marbury', status: 'all', state: 'CO' }, name: 'zm' }));
  assert.equal(s.saved.stored, true);
  assert.equal(S.readSearch({ dir, name: 'zm' }).ruleVersion, S.SEARCH_RULE_VERSION, 'a saved search is stamped with the rule version');
  // The bank list changes (a second bank of that name): the name now reads as a person, and the search is withheld on read, not rewritten for good.
  put(dir, 'sources/fdic/institutions.json', { ...BANKS, 302: { NAME: 'Zelda Marbury', CITY: 'Anytown', STALP: 'CO' } });
  const stored = JSON.stringify(S.readSearch({ dir, name: 'zm' }));
  const r = await runSba504(common(dir, site));
  assert.equal(JSON.stringify(S.readSearch({ dir, name: 'zm' })), stored, 'a stamped search is left alone');
  assert.doesNotMatch(r.notes.join(' '), /saved search\(es\) held a person/);
  put(dir, 'sources/fdic/institutions.json', BANKS);   // the list is back: the search reads as it did
  await runSba504(common(dir, site));
  assert.ok(S.readSearch({ dir, name: 'zm' }).loans.every((l) => l.lender.name === 'ZELDA MARBURY'), 'nothing was lost for good');
  // A search saved before the rule (no stamp) is rewritten once, with the marker in place of the filter value, and then stamped.
  const old = { ...S.readSearch({ dir, name: 'zm' }), name: 'old', filters: { ...S.readSearch({ dir, name: 'zm' }).filters, lender: 'Pat Example', given: { state: ['CO'], status: ['all'], lender: 'Pat Example' } }, loans: [{ id: 'sba504:x', lender: { name: 'Pat Example', city: 'Anytown', state: 'CO' }, site: { street: '1 Quillon Way' } }] };
  delete old.ruleVersion;
  writeJson(S.searchPath(dir, 'old'), old);
  const again = await runSba504(common(dir, site));
  assert.match(again.notes.join(' '), /1 saved search\(es\) held a person's name/);
  const fixed = S.readSearch({ dir, name: 'old' });
  assert.deepEqual([fixed.filters.lender, fixed.filters.given.lender, fixed.loans[0].lender.name, fixed.ruleVersion], [PERSON_WITHHELD, PERSON_WITHHELD, PERSON_WITHHELD, S.SEARCH_RULE_VERSION]);
  assert.ok(!JSON.stringify(fixed).includes('Pat Example'));
  assert.match(filtersInWords(fixed.filters), /lender: \(a person named as lender: name withheld\)/, 'the page still says a lender filter was given');
  assert.equal(valuesOfFilters(fixed.filters.given).lender, '', 'the marker does not fill the form');
});

// ---- N4: only the files the manifest lists ------------------------------------------------------------------------------------------------
test('N4: a stray .csv beside the manifest\'s files is not read, by an offline search or by the base rebuild', async () => {
  const dir = world(INSTITUTIONS), cacheDir = join(dir, 'cache', 'sba504'), site = fakeSba({ quarters: [Q1()] });
  const first = await runSba504(common(dir, site, { cacheDir }));
  const folder = join(cacheDir, '2026-09-30');
  copyFileSync(join(folder, NAMES.now('260930')), join(folder, 'FOIA_504_FY2010_Present_asof_260930 (1).csv'));
  const c = newestCached(cacheDir, cfg());
  assert.deepEqual(c.files, [NAMES.old('260930'), NAMES.now('260930')]);
  const off = await runSba504Search(common(dir, site, { filters: { state: 'CO', status: 'all' }, offline: true, cacheDir }));
  const on = await runSba504Search(common(dir, site, { filters: { state: 'CO', status: 'all' }, cacheDir }));
  assert.equal(off.result.loans.length, on.result.loans.length);
  assert.equal(off.result.loans.filter((l) => l.id.includes('~')).length, 0, 'no duplicate ids from a second copy');
  const b = runSba504Base({ dir, sba504: cfg(), buybox, metros, cacheDir, now: NOW });
  assert.equal(b.rows, first.rows, 'the base rebuild reads the same rows as the pull');
});

// ---- N5: skipped rows are said in the run's notes ----------------------------------------------------------------------------------------
test('N5: when a principal raises maxMalformedRows, the run says rows were skipped and that ids of rows sharing a key can move', async () => {
  const dir = world(INSTITUTIONS), site = fakeSba({ quarters: [Q1()] });
  const short = async (url, init) => { const r = await site.fetchImpl(url, init); return String(url).endsWith(NAMES.now('260930')) ? new Response(`${await r.text()}"2026-09-30","504"\r\n`) : r; };
  const r = await runSba504(common(dir, { fetchImpl: short }, { sba504: cfg({ maxMalformedRows: 5 }) }));
  assert.equal(r.outcome, 'ok');
  assert.match(r.notes.join(' '), /1 row has a number of cells that differs.*not read.*ids of rows that share a key can have moved/);
  assert.match(S.malformedNote('f.csv', 2), /2 rows have .* were not read/);
});

// ---- N6: a failed base keeps the run failed ---------------------------------------------------------------------------------------------
test('N6: while the base has failed for the current file, a refresh downloads nothing and the run stays failed, with the base\'s sentence', async () => {
  const dir = world(INSTITUTIONS), site = fakeSba({ quarters: [Q1()] });
  const small = cfg({ base: { ...cfg().base, maxLoansPerDocument: 5 } });
  const first = await runSba504(common(dir, site, { sba504: small }));
  assert.equal(first.outcome, 'failed');
  const downloads = site.downloads();
  const next = await runSba504(common(dir, site, { sba504: small }));
  assert.equal(next.action, 'unchanged');
  assert.equal(next.outcome, 'failed', 'the Status page\'s failure line stays');
  assert.equal(site.downloads(), downloads, 'nothing was downloaded again');
  assert.match(next.errors[0], /stored data for searching has failed for this same file.*Denver \(6\)/);
  const out = await runJob({ client: { unitOfWork: async (l, fn) => ({ result: await fn(dir) }) }, job: { kind: 'sources.sba504', params: {} }, rules: { config: { ...loadJson('config.json'), sba504: small }, buybox, metros }, deps: { fetchImpl: site.fetchImpl, sleep: async () => {}, nowMs: () => 0, now: () => NOW } });
  assert.equal(out.ok, false);
  assert.match(out.summary.error, /Denver \(6\)/, 'the job summary carries the base error');
  const forced = await runSba504(common(dir, site, { sba504: cfg(), force: true }));
  assert.equal(forced.outcome, 'ok', 'fixed and forced, the failure line clears');
});

// ---- N8: a person with a trust word or a trailing number ---------------------------------------------------------------------------------
test('N8: "Pat Example, Trustee", "Pat Example Living Trust" and "Pat Example 2" are persons (withheld, refused as a filter), unless an alias or exactly one bank recovers them; a trust company is not touched', () => {
  const p = S.lenderPolicy({ institutions: BANKS });
  for (const n of ['Pat Example, Trustee', 'PAT EXAMPLE, AS TRUSTEE OF THE EXAMPLE FAMILY TRUST', 'Pat Example Living Trust', 'Pat Example Revocable Trust dated 2019', 'Pat Example 2', 'Pat Example, Estate', 'Pat Example Family Trust 3']) {
    assert.equal(p.isPerson(n, 'Anytown', 'CO'), true, n);
    assert.equal(p.shown(n), PERSON_WITHHELD, n);
    assert.equal(p.filterIsPerson(n), true, `filter: ${n}`);
    assert.throws(() => S.resolveFilters({ lender: n }, R, { lenders: p }), /reads as a person/, `refused: ${n}`);
  }
  for (const n of ['Example Trust Company', 'Pat Example Trust Company', 'Example Community Bank', 'First Example Bank 2', 'Sample Mesa Bank']) assert.equal(p.isPerson(n, 'Anytown', 'CO'), false, n);
  // An alias recovers it as before, and so does exactly one bank of that name.
  const alias = S.lenderPolicy({ institutions: BANKS, aliases: { 'fdic:101': ['Pat Example Living Trust'] } });
  assert.equal(alias.isPerson('Pat Example Living Trust', 'Anytown', 'CO'), false);
  const bank = S.lenderPolicy({ institutions: { ...BANKS, 400: { NAME: 'Pat Example Living Trust', CITY: 'Anytown', STALP: 'CO' } } });
  assert.equal(bank.isPerson('Pat Example Living Trust', 'Anytown', 'CO'), false, 'exactly one bank of that exact name');
  assert.ok(S.withoutTail("Pat Example Living Trust 2").includes("Pat Example"), "the name with each tail removed in turn");
  // Stored: the loan holds the marker, not the name.
  const t = S.readTable(csv([bankRow({ ThirdPartyLender_Name: 'Pat Example, Trustee' })]));
  const res = S.searchTables([t], { status: 'all', state: 'CO' }, { rules: R, institutions: BANKS });
  assert.equal(res.loans[0].lender.name, PERSON_WITHHELD);
  assert.ok(!JSON.stringify(res.setAside).includes('Pat Example'));
});
