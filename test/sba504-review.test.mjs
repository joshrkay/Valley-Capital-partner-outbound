// The SBA 504 review fixes (docs/sba-504.md): standing filters on stored loans, stable ids for duplicates, the files a complete read needs, the
// cache manifest, the as-of guard, the save name, the run-log source names, redirects, the catalogue cap, paced retries, malformed rows and the
// status groups. Invented names only (test/sba504-fake.mjs); no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { makeDir, put, loadJson } from './kit.mjs';
import { readJson, readJsonl } from '../src/store.mjs';
import { runSba504, runSba504Search, runSba504Base, readCatalogue, newestCached } from '../src/sources/sba504.mjs';
import {
  sba504Rules, sba504Paths, readSba504State, readSba504Loans, readSba504Bank, standingView, searchBase, readBaseDoc, loansFor, filtersFromFlags, readTable, validateSba504Config,
  resolveFilters, fileStem, missingFileStems, idAssigner, writeLoanDiff, diffLoans,
} from '../src/sba504.mjs';
import { getText } from '../src/sources/http.mjs';
import { fakeSba, Q1, Q2, INSTITUTIONS, NAMES, BASE, csv, row, catalogue } from './sba504-fake.mjs';

const config = () => structuredClone(loadJson('config.json').sba504);
const buybox = loadJson('buybox.json');
const metros = loadJson('metros.json');
const NOW = new Date('2026-12-09T12:00:00Z');
const world = () => { const dir = makeDir(); put(dir, 'sources/fdic/institutions.json', INSTITUTIONS); return dir; };
const base = (over = {}) => ({ sba504: { ...config(), minIntervalMs: 0, ...(over.cfg ?? {}) }, buybox: over.buybox ?? buybox, metros, now: NOW, sleep: async () => {}, nowMs: () => 0 });
const run = (dir, site, over = {}) => runSba504({ dir, ...base(over), fetchImpl: site.fetchImpl, ...over });
const search = (dir, site, over = {}) => runSba504Search({ dir, ...base(over), fetchImpl: site.fetchImpl, ...over });
const rulesFor = (bb = buybox) => sba504Rules({ config: config(), buybox: bb, metros });
const bank = (dir, k) => readSba504Bank({ dir, key: k });
const cacheRoot = () => join(mkdtempSync(join(tmpdir(), 'sba-rv-')), 'sba504');
const quarter = (q, rows, ymd = null) => ({ ...q, old: [], now: rows.map((r) => ({ ...r, AsOfDate: q.asOfLong.includes('December') ? '2026-12-31' : '2026-09-30' })) });

test('F1: a stored loan that no longer meets the standing filters is followed but not counted or listed; labels are the current row\'s', async () => {
  const dir = world(), site = fakeSba({ quarters: [Q1(), Q2()] });
  await run(dir, site);
  assert.equal(bank(dir, 'fdic:101').counts.projects, 3);
  site.state.q = 1;
  const q2 = Q2();
  q2.now = q2.now.map((r) => (r.BorrName.includes('Brand Inn') ? { ...r, NaicsCode: '531120', NaicsDescription: 'Lessors' } : r));   // a hotel corrected out of the sector
  const site2 = fakeSba({ quarters: [Q1(), q2] }); site2.state.q = 1;
  const r = await run(dir, site2, { buybox: { ...buybox, loanSize: { minUsd: 3000000, maxUsd: 25000000 } } });   // and the size bound raised
  assert.equal(r.outcome, 'ok');
  const b = bank(dir, 'fdic:101');
  assert.deepEqual([b.counts.projects, b.counts.firstMortgageDollars], [1, 6000000], 'only the new $6M hotel counts');
  assert.deepEqual(Object.keys(b.counts.bySector), ['hospitality']);
  const stored = readSba504Loans(dir);
  assert.ok(Object.values(stored).some((l) => l.naics.code === '531120' && l.lastSeenAsOf === '2026-12-31'), 'the corrected loan is still stored and followed');
  const R = rulesFor({ ...buybox, loanSize: { minUsd: 3000000, maxUsd: 25000000 } });
  const view = standingView({ loans: stored, state: readSba504State(dir), rules: R, institutions: INSTITUTIONS });
  assert.deepEqual(view.loans.map((l) => l.firstMortgageDollars).sort(), [5000000, 6000000], 'the standing view lists what the bank files count (the matched and the ambiguous one)');
  assert.ok(view.loans.every((l) => l.sector === 'hospitality' && l.metro.cbsa));
  assert.equal(loansFor({ dir, rules: R, key: 'fdic:101', institutions: INSTITUTIONS }).length, 1);
  assert.ok(readSba504State(dir).index.counts.activeOutsideFilters >= 2, 'the index says how many active listed loans are outside the filters');
});

test('F1: a county corrected out of a metro takes the loan out, and default filters over the base equal the standing view, also after a rule change', async () => {
  const dir = world(), site = fakeSba({ quarters: [Q1(), Q2()] });
  await run(dir, site);
  const q2 = Q2();
  q2.now = q2.now.map((r) => (r.BorrName.includes('Brand Inn') ? { ...r, ProjectCounty: 'BOULDER' } : r));
  const site2 = fakeSba({ quarters: [Q1(), q2] }); site2.state.q = 1;
  await run(dir, site2);
  const same = (R) => {
    const stored = readSba504Loans(dir), st = readSba504State(dir);
    const v = standingView({ loans: stored, state: st, rules: R, institutions: INSTITUTIONS });
    const docs = Object.fromEntries(R.metroList.map((m) => [m.cbsa, readBaseDoc({ dir, cbsa: m.cbsa })]));
    const b = searchBase({ docs, input: {}, rules: R, institutions: INSTITUTIONS });
    assert.equal(b.status, 'ok');
    assert.deepEqual(b.loans.map((l) => l.id), v.loans.map((l) => l.id));
    assert.deepEqual([b.totals.projects, b.totals.firstMortgageDollars, b.perBank.size, b.review.length], [v.totals.projects, v.totals.firstMortgageDollars, v.perBank.size, v.review.length]);
    return v.loans.length;
  };
  const n0 = same(rulesFor());
  assert.ok(n0 >= 3);
  assert.ok(!Object.values(readSba504Loans(dir)).filter((l) => l.projectCounty === 'BOULDER').some((l) => rulesFor() && standingView({ loans: { x: l }, state: readSba504State(dir), rules: rulesFor() }).loans.length), 'the Boulder loan is not in the standing view');
  assert.ok(same(rulesFor({ ...buybox, loanSize: { minUsd: 2400000, maxUsd: 25000000 } })) < n0, 'a raised minimum takes loans out of both, the same ones');
  // A rule narrowed (a shorter list of NAICS prefixes) takes the same loans out of both. (A rule widened needs the next pull, which stores the loans it adds.)
  const narrow = sba504Rules({ config: { ...config(), sectors: { hospitality: ['72111'] } }, buybox, metros });
  assert.ok(same(narrow) < n0, 'the bed-and-breakfast code is out of both');
});

test('F2: rows that share every id field keep their ids and their history across quarters, whatever the filters keep', async () => {
  const A = row({ BorrName: 'Zephyrine Twin LLC', BorrStreet: '1 Twin Way', LoanStatus: 'PIF', PaidInFullDate: '2020-01-01' });   // paid off, first in the file
  const B = row({ BorrName: 'Zephyrine Twin LLC', BorrStreet: '1 Twin Way', LoanStatus: 'EXEMPT' });                               // active, second
  const q1 = quarter(Q1(), [A, B]), q2 = quarter(Q2(), [A, B]);
  const dir = world(), site = fakeSba({ quarters: [q1, q2] });
  const r1 = await run(dir, site);
  assert.equal(r1.added, 1);
  const ids1 = Object.keys(readSba504Loans(dir));
  assert.equal(ids1.length, 1);
  assert.match(ids1[0], /~2$/, 'the active row is the second of its group, though the first was outside the filters');
  site.state.q = 1;
  const r2 = await run(dir, site);
  assert.deepEqual([r2.added, r2.changed, r2.statusChanged], [0, 0, 0], 'an identical file changes nothing');
  assert.deepEqual(Object.keys(readSba504Loans(dir)), ids1);
  assert.deepEqual(readJsonl(sba504Paths(dir).changes).filter((l) => l.asOf === '2026-12-31'), [], 'no false status change, no false "new"');
  assert.equal(bank(dir, 'fdic:101').counts.projects, 1);
  // The ad hoc search and the base give the same row the same id.
  const s = await search(dir, site, { filters: { status: 'all', state: 'CO' } });
  assert.ok(s.result.loans.some((l) => l.id === ids1[0]));
  const dens = readBaseDoc({ dir, cbsa: '19740' });
  assert.ok(dens.loans.some((l) => l.id === ids1[0]), 'the base too');
  const a = idAssigner(); const first = a(A), second = a(B), third = a(B);
  assert.deepEqual([first.n, second.n, third.n], [1, 2, 3]);
});

test('F3: a catalogue that lists only one of the two files is refused, and nothing is written; the rule names the files', async () => {
  assert.deepEqual(config().requiredFiles, ['FOIA_504_FY1991_FY2009', 'FOIA_504_FY2010_Present']);
  assert.equal(fileStem('FOIA_504_FY2010_Present_asof_260930.csv'), 'foia_504_fy2010_present');
  assert.deepEqual(missingFileStems([NAMES.now('260930')], config()), ['FOIA_504_FY1991_FY2009']);
  assert.ok(validateSba504Config({ ...config(), requiredFiles: [] }).some((e) => /requiredFiles/.test(e)));
  const dir = world(), site = fakeSba({ quarters: [Q1(), Q2()] });
  await run(dir, site);
  const before = JSON.stringify(readSba504State(dir)), loansBefore = JSON.stringify(readSba504Loans(dir));
  site.state.q = 1;
  const orig = site.fetchImpl;
  const only = async (url, init) => { const res = await orig(url, init); if (!String(url).endsWith('/data.json')) return res; const j = await res.json(); j.dataset[1].distribution = j.dataset[1].distribution.filter((d) => !/FY1991/.test(d.title)); return new Response(JSON.stringify(j)); };
  const r = await run(dir, { fetchImpl: only });
  assert.equal(r.outcome, 'failed');
  assert.match(r.errors[0], /lacks the SBA 504 file named "FOIA_504_FY1991_FY2009"/);
  assert.equal(JSON.stringify(readSba504State(dir)), before);
  assert.equal(JSON.stringify(readSba504Loans(dir)), loansBefore);
  assert.equal(readJsonl(sba504Paths(dir).changes).filter((l) => l.kind === 'unlisted').length, 0);
  const s = await search(dir, { fetchImpl: only }, { filters: { state: 'UT' } });
  assert.equal(s.outcome, 'failed');
});

test('F5: an offline search or base rebuild refuses a cache that lacks a file, with or without a manifest', async () => {
  const dir = world(), cacheDir = cacheRoot(), site = fakeSba({ quarters: [Q1()] });
  await run(dir, site, { cacheDir });
  const folder = join(cacheDir, '2026-09-30');
  assert.deepEqual(readJson(join(folder, 'manifest.json'), null).files, [NAMES.old('260930'), NAMES.now('260930')].sort());
  const ok = await search(dir, site, { cacheDir, offline: true, filters: { state: 'UT' } });
  assert.equal(ok.outcome, 'ok');
  rmSync(join(folder, NAMES.old('260930')));
  const off = await search(dir, site, { cacheDir, offline: true, filters: { state: 'UT' } });
  assert.equal(off.outcome, 'failed');
  assert.match(off.errors[0], /incomplete: its manifest lists "FOIA_504_FY1991_FY2009_asof_260930.csv"/);
  assert.throws(() => runSba504Base({ dir, ...base(), buybox, metros, cacheDir }), /incomplete/);
  // A folder written before manifests existed is checked against the rule file.
  rmSync(join(folder, 'manifest.json'));
  const old = await search(dir, site, { cacheDir, offline: true, filters: { state: 'UT' } });
  assert.equal(old.outcome, 'failed');
  assert.match(old.errors[0], /lacks the SBA 504 file named "FOIA_504_FY1991_FY2009"/);
  writeFileSync(join(folder, NAMES.old('260930')), csv(Q1().old));
  const fine = await search(dir, site, { cacheDir, offline: true, filters: { state: 'UT' } });
  assert.equal(fine.outcome, 'ok');
  assert.match(fine.notes.join(' '), /no manifest/);
  assert.equal(newestCached(cacheDir, config()).manifest, false);
});

test('F6: a catalogue with an older as-of date than the stored one is refused unless forced', async () => {
  const dir = world(), site = fakeSba({ quarters: [Q2(), Q1()] });
  await run(dir, site);
  site.state.q = 1;
  const r = await run(dir, site);
  assert.equal(r.outcome, 'failed');
  assert.match(r.errors[0], /2026-09-30, which is older than the stored 2026-12-31/);
  assert.equal(readSba504State(dir).asOf, '2026-12-31');
  const f = await run(dir, site, { force: true });
  assert.equal(f.outcome, 'ok');
  assert.equal(readSba504State(dir).asOf, '2026-09-30');
});

test('F7: a bad save name is refused before any request and before a run is logged; --save with no value is an error', async () => {
  const dir = world(), site = fakeSba({ quarters: [Q1()] });
  await assert.rejects(() => search(dir, site, { filters: { state: 'UT' }, name: 'Bad Name' }), /Invalid id "Bad Name"/);
  assert.deepEqual([site.state.calls.length, existsSync(join(dir, 'sources', 'runs.jsonl'))], [0, false]);
  assert.throws(() => filtersFromFlags({ state: 'UT', save: true }), /--save needs a name/);
  assert.doesNotThrow(() => filtersFromFlags({ state: 'UT', save: 'utah' }));
});

test('F8: searches and the base rebuild are logged under their own source names, and the Status page ignores them for staleness and failure', async () => {
  const dir = world(), site = fakeSba({ quarters: [Q1()] }), cacheDir = cacheRoot();
  await run(dir, site, { cacheDir });
  await search(dir, site, { cacheDir, filters: { state: 'UT' } });
  runSba504Base({ dir, ...base(), buybox, metros, cacheDir });
  const lines = readJsonl(join(dir, 'sources', 'runs.jsonl'));
  assert.deepEqual(lines.map((l) => l.source), ['sba504', 'sba504-search', 'sba504-base']);
  const { healthSummary } = await import('../web/lib/status-view.mjs');
  const mk = (source, outcome, finishedAt) => ({ source, runId: `${source}-x`, outcome, finishedAt, errors: [] });
  const old = mk('sba504', 'ok', '2026-09-01T00:00:00Z'), fresh = mk('sba504-search', 'ok', '2026-12-08T00:00:00Z');
  const h = healthSummary({ recentRuns: [fresh, old], jobs: [] }, { now: NOW, staleDays: { sba504: 45 } });
  assert.match(h.problems.join(' '), /SBA 504 first mortgages was last pulled \d+ days ago/, 'a fresh search does not reset the standing pull\'s clock');
  const failed = healthSummary({ recentRuns: [mk('sba504-search', 'failed', '2026-12-08T00:00:00Z'), mk('sba504', 'ok', '2026-12-01T00:00:00Z')], jobs: [] }, { now: NOW, staleDays: { sba504: 45 } });
  assert.deepEqual(failed.problems, [], 'a failed search is not the standing pull failing');
  const job = healthSummary({ recentRuns: [mk('sba504', 'ok', '2026-12-01T00:00:00Z')], jobs: [{ kind: 'sources.sba504', status: 'failed', params: { filters: { state: ['UT'] }, name: 'x' } }] }, { now: NOW, staleDays: { sba504: 45 } });
  assert.match(job.problems.join(' '), /queued SBA 504 search failed/);
  assert.doesNotMatch(job.problems.join(' '), /SBA 504 first mortgages failed/);
});

test('F9: CLOSED is a group of its own, never active, and not kept in the base; COMMIT and NOT FUNDED are described as the files have them', () => {
  const c = config();
  assert.deepEqual(c.statusGroups.closed, ['CLOSED']);
  assert.ok(!Object.keys(c.activeStatuses).includes('CLOSED'));
  assert.ok(!c.base.keep.includes('closed'));
  assert.match(c._note, /no COMMIT row and 7,841 NOT FUNDED rows/);
  assert.match(c._note, /Loan that was closed for any reason other than Cancelled, Paid In Full, or Charged Off/);
  const R = rulesFor();
  assert.deepEqual([...resolveFilters({ status: 'closed' }, R).statuses], ['CLOSED']);
  assert.ok(!R.active.has('CLOSED'));
});

test('F10: a redirect to a host off the allowlist is refused, a catalogue over its cap is refused, and a retry is spaced by the pacer', async () => {
  const hosts = ['data.sba.gov'];
  const seen = [];
  const redirecting = async (url, init) => { seen.push([url, init?.redirect]); return url.includes('/start') ? new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/x' } }) : new Response('ok'); };
  await assert.rejects(() => getText('https://data.sba.gov/start', {}, { fetchImpl: redirecting, allowedHosts: hosts }), /redirected to elsewhere\.example, which is not a host/);
  assert.equal(seen.length, 1, 'not followed');
  const okHop = async (url) => (url.includes('/start') ? new Response(null, { status: 301, headers: { location: '/next' } }) : new Response('fine'));
  assert.equal((await getText('https://data.sba.gov/start', {}, { fetchImpl: okHop, allowedHosts: hosts })).text, 'fine');
  // The other sources' behaviour: without allowedHosts the request is made as before (no redirect option).
  const plain = []; await getText('https://data.sba.gov/start', {}, { fetchImpl: async (u, i) => { plain.push(i.redirect); return new Response('x'); } });
  assert.deepEqual(plain, [undefined]);
  // Through the source: a download that redirects off-site fails the run.
  const dir = world(), site = fakeSba({ quarters: [Q1()] });
  const orig = site.fetchImpl;
  const off = async (url, init) => (String(url).endsWith('.csv') ? new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/f.csv' } }) : orig(url, init));
  const r = await run(dir, { fetchImpl: off });
  assert.equal(r.outcome, 'failed');
  assert.match(r.errors[0], /not a host this source may read/);
  // The catalogue cap.
  const small = await run(world(), site, { cfg: { catalogueMaxBytes: 1000 } });
  assert.equal(small.outcome, 'failed');
  assert.match(small.errors[0], /catalogueMaxBytes/);
  // A retry after a 5xx is paced as well as backed off.
  let tries = 0, paced = 0;
  const flaky = async () => (++tries < 3 ? new Response('down', { status: 503 }) : new Response('up'));
  const got = await getText('https://data.sba.gov/f', {}, { fetchImpl: flaky, allowedHosts: hosts, retries: 2, sleep: async () => {}, pace: async () => { paced++; } });
  assert.deepEqual([got.text, tries, paced], ['up', 3, 2]);
});

test('F11: rows whose cell count differs from the header are not read, are counted in the run\'s notes, and fail the read above the rule file\'s threshold', async () => {
  const good = csv([row()]);
  const short = `${good}"2026-09-30","504"\r\n`;
  const t = readTable(short);
  assert.deepEqual([t.rows.length, t.malformed], [1, 1]);
  const q = Q1(); const dir = world();
  const site = fakeSba({ quarters: [q] });
  const orig = site.fetchImpl;
  const withShort = async (url, init) => { const r = await orig(url, init); return String(url).endsWith(NAMES.now('260930')) ? new Response(`${await r.text()}"2026-09-30","504"\r\n`) : r; };
  const ok = await run(dir, { fetchImpl: withShort }, { cfg: { maxMalformedRows: 10 } });   // the shipped rule is now 0 (N2a): a principal who raises it reads the file
  assert.equal(ok.outcome, 'ok');
  assert.match(ok.notes.join(' '), /1 row has a number of cells that differs/);
  const strict = await run(world(), { fetchImpl: withShort }, { cfg: { maxMalformedRows: 0 } });
  assert.equal(strict.outcome, 'failed');
  assert.match(strict.errors[0], /maxMalformedRows/);
});

test('the change log is written before the loans and a line is never written twice for one as-of date', () => {
  const dir = makeDir();
  const rec = (id) => ({ id, status: 'EXEMPT', sector: 'hospitality', metro: { cbsa: '1', label: 'X' } });
  const diff = diffLoans({}, [rec('sba504:a')], { asOf: '2026-09-30', runId: 'r1', now: NOW });
  writeLoanDiff(dir, diff, { runId: 'r1', asOf: '2026-09-30' });
  // A run that stopped after the log and before the loans: the next one repeats the same diff.
  rmSync(sba504Paths(dir).loans);
  writeLoanDiff(dir, diffLoans({}, [rec('sba504:a')], { asOf: '2026-09-30', runId: 'r2', now: NOW }), { runId: 'r2', asOf: '2026-09-30' });
  assert.equal(readJsonl(sba504Paths(dir).changes).length, 1);
  assert.ok(existsSync(sba504Paths(dir).loans));
});
