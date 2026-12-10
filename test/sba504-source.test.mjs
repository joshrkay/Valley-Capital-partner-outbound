// The SBA 504 fetch (src/sources/sba504.mjs) against a fake data.sba.gov: the catalogue, the as-of guard, force, the cache, an ad hoc search, the
// platform job. No network. Invented names only (test/sba504-fake.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { makeDir, put, loadJson } from './kit.mjs';
import { readJson, readJsonl } from '../src/store.mjs';
import { runSba504, runSba504Search, readCatalogue, asOfOf, sba504UserAgent, newestCached } from '../src/sources/sba504.mjs';
import { sba504Paths, readSba504State, readSba504Loans, readSearch, listSearches, COLUMNS } from '../src/sba504.mjs';
import { runJob, JOB_KINDS } from '../src/platform/worker.mjs';
import { LOADS, withUnitOfWork, snapshotFromDir } from '../src/uow.mjs';
import { fakeSba, Q1, Q2, ROBOTS, INSTITUTIONS, BASE, NAMES } from './sba504-fake.mjs';

const config = () => structuredClone(loadJson('config.json').sba504);
const buybox = loadJson('buybox.json');
const metros = loadJson('metros.json');
const NOW = new Date('2026-12-09T12:00:00Z');
const world = () => { const dir = makeDir(); put(dir, 'sources/fdic/institutions.json', INSTITUTIONS); return dir; };
const base = (over = {}) => ({ sba504: { ...config(), minIntervalMs: 0, ...(over.cfg ?? {}) }, buybox, metros, now: NOW, sleep: async () => {}, nowMs: () => 0 });
const run = (dir, site, over = {}) => runSba504({ dir, ...base(over), fetchImpl: site.fetchImpl, ...over });
const search = (dir, site, over = {}) => runSba504Search({ dir, ...base(over), fetchImpl: site.fetchImpl, ...over });
const BORROWERS = ['Zephyrine', 'Quillon'];

test('the registry and the rule file agree: the source is in sources.json with dated checks and the principal\'s decision, and its host is the one the pull may read', () => {
  const reg = loadJson('sources.json');
  const s = reg.sources.find((x) => x.id === 'us-sba-504-foia');
  assert.ok(s, 'recorded in sources.json');
  assert.deepEqual(s.hosts, config().hosts);
  assert.deepEqual([s.verdict, s.enabled, s.robots.allowsUs, s.robots.checkedOn, s.terms.checkedOn], ['allowed', true, true, '2026-12-09', '2026-12-09']);
  assert.deepEqual([s.principalDecision.decision, s.principalDecision.decidedOn, s.principalDecision.by], ['allowed', '2026-12-09', 'a principal']);
  assert.equal(s.principalDecision.inTheirWords.length, 2);
  assert.match(JSON.stringify(s.toConfirm), /www\.sba\.gov/, 'the pages that could not be read are listed for a principal');
  assert.doesNotMatch(JSON.stringify(s), /@|mailto|Zephyrine/);
  assert.ok(readFileSync(new URL('../docs/data-sources.md', import.meta.url), 'utf8').includes('data.sba.gov'), 'its host is in the hosts table (docs/data-sources.md section 7)');
  assert.ok(readFileSync(new URL('../docs/sba-504.md', import.meta.url), 'utf8').includes('Multifamily and retail are **not mapped**'));
});

test('the catalogue: the 504 files are found by their titles, never by name; as-of dates read from the title or the file name; decoys and 7(a) files are skipped', () => {
  const site = fakeSba({ quarters: [Q1()] });
  const cat = JSON.parse(JSON.stringify({ dataset: [{ identifier: 'SBA-OHA-2016-08-001', title: '7(a) & 504 FOIA', license: 'L', distribution: [
    { title: 'FOIA - 504 (FY2010-Present) as of September 30, 2026', format: 'csv', downloadURL: `${BASE}/sites/default/files/uploaded_resources/FOIA_504_X_asof_260930.csv` },
    { title: 'FOIA - 504 (FY1991-FY2009) as of September 30, 2026', format: 'csv', downloadURL: `${BASE}/sites/default/files/uploaded_resources/other-name.csv` },
    { title: 'FOIA - 7(a) (FY2020-Present) as of September 30, 2026', format: 'csv', downloadURL: `${BASE}/x/7a.csv` },
    { title: 'FOIA - 504 (decoy)', format: 'xlsx', downloadURL: `${BASE}/x/decoy.xlsx` }] }] }));
  const c = readCatalogue(cat, { ...config(), requiredFiles: ['FOIA_504_X', 'other-name'] });   // the fixture's names are not the real ones: the rule names these stems
  assert.deepEqual(c.files.map((f) => f.name), ['FOIA_504_X_asof_260930.csv', 'other-name.csv']);
  assert.deepEqual([c.asOf, c.license, c.problems], ['2026-09-30', 'L', []]);
  assert.equal(asOfOf({ title: 'no date here', url: 'https://data.sba.gov/x/FOIA_504_asof_261231.csv' }), '2026-12-31');
  assert.equal(asOfOf({ title: 'as of December 31, 2026', url: '' }), '2026-12-31');
  // A catalogue that lacks the dataset, lists no 504 file, disagrees on the date, or points off the allowed host is a problem, not a guess.
  assert.match(readCatalogue({ dataset: [] }, config()).problems[0], /no dataset SBA-OHA/);
  assert.match(readCatalogue({ dataset: [{ identifier: 'SBA-OHA-2016-08-001', distribution: [] }] }, config()).problems.join(' '), /lists no 504 file/);
  const split = structuredClone(cat); split.dataset[0].distribution[1].title = 'FOIA - 504 (FY1991-FY2009) as of June 30, 2026';
  assert.match(readCatalogue(split, config()).problems.join(' '), /do not show one as-of date/);
  const off = structuredClone(cat); off.dataset[0].distribution[0].downloadURL = 'https://elsewhere.example/a.csv';
  assert.match(readCatalogue(off, config()).problems.join(' '), /not a host config.sba504.hosts allows/);
  assert.ok(site);
});

test('the User-Agent names the firm and its site, never a person or an email address', () => {
  assert.doesNotThrow(() => sba504UserAgent(config()));
  assert.throws(() => sba504UserAgent({ ...config(), userAgent: 'Firm someone@example.test' }), /email address/);
  assert.throws(() => sba504UserAgent({ ...config(), userAgent: '[CONFIRM] name' }), /placeholder/);
  assert.doesNotMatch(config().userAgent, /@/);
});

test('the first pull downloads both files, stores the buy box\'s loans as a baseline, and writes each bank\'s file and the review list', async () => {
  const dir = world(), site = fakeSba({ quarters: [Q1(), Q2()] });
  const r = await run(dir, site);
  assert.deepEqual([r.outcome, r.action, r.pulled, r.forced, r.asOf, r.baseline], ['ok', 'pulled', true, false, '2026-09-30', true]);
  assert.deepEqual([r.rows, r.added, r.stages.status, r.stages.size], [14, 5, 7, 5]);
  assert.equal(site.downloads(), 2);
  assert.ok(site.state.agents.every((a) => a === config().userAgent), 'every request carries the configured User-Agent');
  assert.ok(site.state.calls.includes('/robots.txt') && site.state.calls.includes('/data.json'));
  const st = readSba504State(dir);
  assert.deepEqual([st.asOf, st.baselineAsOf, st.catalogue.license, st.catalogue.files.length, st.lastPull.added], ['2026-09-30', '2026-09-30', 'https://www.usa.gov/publicdomain/label/1.0/', 2, 5]);
  assert.equal(Object.keys(readSba504Loans(dir)).length, 5);
  assert.equal(r.index.matched, 4);
  assert.deepEqual(readJson(sba504Paths(dir).bank('fdic:101')).counts.projects, 3);
  const run1 = readJsonl(join(dir, 'sources', 'runs.jsonl')).at(-1);
  assert.deepEqual([run1.source, run1.outcome, run1.rowsRead], ['sba504', 'ok', 14]);
  // The run log and the state name no borrower and no address.
  for (const f of ['sources/runs.jsonl', 'sba504/state.json']) for (const leak of [...BORROWERS, 'Way', '80000']) assert.ok(!readFileSync(join(dir, f), 'utf8').includes(leak), `${f} holds "${leak}"`);
  // The stored loans carry a source block.
  assert.deepEqual(Object.values(readSba504Loans(dir))[0]._source.source, 'sba504');
});

test('the guard: when the catalogue shows the stored as-of date nothing is downloaded and the output says so; force downloads and rebuilds anyway, idempotently', async () => {
  const dir = world(), site = fakeSba({ quarters: [Q1(), Q2()] });
  await run(dir, site);
  const loansBefore = readFileSync(sba504Paths(dir).loans, 'utf8');
  const before = site.downloads();
  const again = await run(dir, site);
  assert.deepEqual([again.outcome, again.action, again.pulled, again.forced, again.asOf, again.stored], ['ok', 'unchanged', false, false, '2026-09-30', '2026-09-30']);
  assert.match(again.notes[0], /nothing was downloaded/);
  assert.equal(site.downloads(), before, 'no file request');
  assert.equal(readJsonl(join(dir, 'sources', 'runs.jsonl')).at(-1).outcome, 'ok', 'a quiet run is not suspect');
  // Forced: downloads again, the same loans, nothing new, nothing rewritten.
  const forced = await run(dir, site, { force: true });
  assert.deepEqual([forced.action, forced.pulled, forced.forced, forced.added, forced.changed, forced.baseline], ['pulled', true, true, 0, 0, false]);
  assert.equal(site.downloads(), before + 2);
  assert.equal(readFileSync(sba504Paths(dir).loans, 'utf8'), loansBefore, 'the loans file is byte for byte the same');
  assert.equal(readJsonl(sba504Paths(dir).changes).length, 1, 'only the baseline line: a re-read is idempotent');
});

test('a new quarter: new loans, a status change, a loan the file no longer lists; the change log names fields and status values, never a borrower or an address', async () => {
  const dir = world(), site = fakeSba({ quarters: [Q1(), Q2()] });
  await run(dir, site);
  site.state.q = 1;
  const r = await run(dir, site);
  assert.deepEqual([r.action, r.asOf, r.baseline, r.added, r.changed, r.statusChanged, r.unlisted], ['pulled', '2026-12-31', false, 1, 1, 1, 1]);
  const log = readJsonl(sba504Paths(dir).changes).filter((l) => l.asOf === '2026-12-31');
  assert.deepEqual(log.map((l) => l.kind).sort(), ['changed', 'changed', 'new', 'unlisted']);
  assert.deepEqual(log.filter((l) => l.field === 'status').map((l) => [l.old, l.new]), [['EXEMPT', 'PIF']]);
  const text = JSON.stringify(log);
  for (const leak of [...BORROWERS, 'Way', '80000', '2500000', 'DENVER']) assert.ok(!text.includes(leak), `the change log holds "${leak}"`);
  const b = readJson(sba504Paths(dir).bank('fdic:101'));
  assert.deepEqual([b.counts.projects, b.closed, b.lastQuarter.new, b.lastQuarter.statusChanges], [2, { PIF: 1 }, 1, { 'EXEMPT > PIF': 1 }]);
  assert.equal(readSba504State(dir).baselineAsOf, '2026-09-30');
});

test('failures are plain and write nothing: a catalogue that is down, a robots.txt that disallows the files, a file with a column missing', async () => {
  let dir = world(), site = fakeSba({ quarters: [Q1()] });
  site.state.failCatalogue = true;
  let r = await run(dir, site, { cfg: { } });
  assert.equal(r.outcome, 'failed');
  assert.match(r.errors[0], /503|data\.json/);
  assert.equal(existsSyncState(dir), false);
  dir = world(); site = fakeSba({ quarters: [Q1()], robots: 'User-agent: *\nDisallow: /sites/default/files/uploaded_resources/\n' });
  r = await run(dir, site);
  assert.deepEqual([r.outcome, site.downloads()], ['failed', 0]);
  assert.match(r.errors[0], /robots.txt disallows/);
  dir = world(); site = fakeSba({ quarters: [Q1()] });
  r = await run(dir, site, { cfg: { filePattern: '^FOIA - 504 \\(FY2010' } });
  assert.equal(r.outcome, 'failed', 'a catalogue that lists only one of the two files is refused (config.json sba504.requiredFiles)');
  assert.match(r.errors[0], /FOIA_504_FY1991_FY2009/);
  dir = world();
  const broken = Q1(); broken.columns = COLUMNS.filter((c) => c !== 'ThirdPartyDollars');
  r = await run(dir, fakeSba({ quarters: [broken] }));
  assert.equal(r.outcome, 'failed');
  assert.match(r.errors[0], /no column "ThirdPartyDollars"/);
  assert.equal(existsSyncState(dir), false, 'nothing was written');
  assert.equal(readJsonl(join(dir, 'sources', 'runs.jsonl')).at(-1).outcome, 'failed');
});
const existsSyncState = (dir) => existsSync(sba504Paths(dir).state);

test('a file that yields nothing in the buy box while loans are stored is suspect and changes nothing', async () => {
  const dir = world(), site = fakeSba({ quarters: [Q1(), Q2()] });
  await run(dir, site);
  const q = Q2(); q.old = q.old.slice(0, 1); q.now = [];
  const bad = fakeSba({ quarters: [Q1(), q] });
  bad.state.q = 1;
  const before = readFileSync(sba504Paths(dir).loans, 'utf8');
  const r = await run(dir, bad, { force: true });   // forced: the fixture also shrinks the file by more than the row-count guard allows (N2b, tested on its own)
  assert.equal(r.outcome, 'suspect');
  assert.equal(readFileSync(sba504Paths(dir).loans, 'utf8'), before);
  assert.equal(readSba504State(dir).asOf, '2026-09-30', 'the stored date does not move, so the next run reads again');
});

// ---- The cache and an ad hoc search -----------------------------------------------------------------------------------------------------------
test('with a cache folder the files are kept by as-of date and reused: a search downloads nothing again; force refreshes; offline makes no request; old dates are pruned', async () => {
  const dir = world(), cacheDir = join(mkdtempSync(join(tmpdir(), 'sba-cache-')), 'sba504'), site = fakeSba({ quarters: [Q1(), Q2()] });
  await run(dir, site, { cacheDir });
  assert.deepEqual(readdirSync(join(cacheDir, '2026-09-30')).sort(), [NAMES.now('260930'), NAMES.old('260930'), 'manifest.json'].sort());
  assert.equal(site.downloads(), 2);
  const s = await search(dir, site, { cacheDir, filters: { state: 'UT' } });
  assert.deepEqual([s.outcome, s.action, s.totals.projects, s.files.map((f) => f.from)], ['ok', 'searched', 1, ['cache', 'cache']]);
  assert.equal(site.downloads(), 2, 'the search read the cache');
  const forced = await search(dir, site, { cacheDir, filters: { state: 'UT' }, force: true });
  assert.deepEqual(forced.files.map((f) => f.from), ['download', 'download']);
  assert.equal(site.downloads(), 4);
  const calls = site.state.calls.length;
  const off = await search(dir, site, { cacheDir, filters: { state: 'UT' }, offline: true });
  assert.deepEqual([off.outcome, off.totals.projects, off.asOf, site.state.calls.length], ['ok', 1, '2026-09-30', calls]);
  assert.deepEqual(newestCached(cacheDir).asOf, '2026-09-30');
  // A new quarter's files replace the old in the cache.
  site.state.q = 1;
  await run(dir, site, { cacheDir });
  assert.deepEqual(readdirSync(cacheDir), ['2026-12-31']);
  const nothing = await search(world(), site, { cacheDir: join(mkdtempSync(join(tmpdir(), 'sba-cache-')), 'x'), filters: {}, offline: true });
  assert.equal(nothing.outcome, 'failed');
  assert.match(nothing.errors[0], /No cached file/);
});

test('without a cache folder (the platform) nothing is written but JSON: a search downloads, searches and stores only the result', async () => {
  const dir = world(), site = fakeSba({ quarters: [Q1()] });
  const r = await search(dir, site, { filters: { state: 'CO', status: 'all' }, name: 'colorado' });
  assert.deepEqual([r.outcome, r.saved.stored, r.saved.found], ['ok', true, r.totals.projects]);
  assert.equal(site.downloads(), 2);
  assert.deepEqual(listSearches(dir), ['colorado']);
  const s = readSearch({ dir, name: 'colorado' });
  assert.equal(s.asOf, '2026-09-30');
  assert.ok(s.loans.length >= 5);
  assert.ok(s.loans.every((l) => l.projectState === 'CO'));
  assert.deepEqual(readdirSync(dir).sort(), ['sba504', 'sources'], 'no cache folder, no raw file');
  assert.equal(existsSync(sba504Paths(dir).changes), false, 'no change log for a search');
  assert.equal(existsSync(sba504Paths(dir).loans), false, 'and the standing view is untouched');
});

test('a search refused for its filters requests nothing; one over the cap stores nothing and says so', async () => {
  const dir = world(), site = fakeSba({ quarters: [Q1()] });
  await assert.rejects(search(dir, site, { filters: { colour: 'red' } }), /Unknown filter "colour"/);
  await assert.rejects(search(dir, site, { filters: { metro: 'Atlantis' } }), /not a metro/);
  assert.equal(site.state.calls.length, 0, 'nothing was requested');
  const r = await search(dir, site, { filters: { status: 'all', state: 'CO,AZ,CA,TX,NV,UT' }, name: 'wide', cfg: { maxSearchLoans: 3 } });
  assert.deepEqual([r.outcome, r.saved.stored, r.saved.cap], ['ok', false, 3]);
  assert.ok(r.saved.found > 3);
  assert.match(r.saved.reason, /Narrow the filters/);
  assert.equal(readSearch({ dir, name: 'wide' }), null);
  assert.ok(r.result.perBank.size > 0, 'the per-bank summary is still given');
});

// ---- The platform job -------------------------------------------------------------------------------------------------------------------------
const rulesFor = () => ({ config: { ...loadJson('config.json'), sba504: { ...config(), minIntervalMs: 0 } }, buybox, metros });
function jobClient(dir) {
  const snap = snapshotFromDir(dir, LOADS.sba504);
  const client = { plans: [], unitOfWork: async (load, fn) => withUnitOfWork({ load: async () => snap, flush: async () => {} }, load, fn).then(({ plan, result }) => { client.plans.push(plan); return { result }; }) };
  return client;
}
test('the sources.sba504 job: no parameters refreshes the standing view in a unit of work with exactly LOADS.sba504; the result is counts and statuses only', async () => {
  assert.ok(JOB_KINDS.includes('sources.sba504'));
  const dir = world(), site = fakeSba({ quarters: [Q1()] });
  const client = jobClient(dir);
  const deps = { fetchImpl: site.fetchImpl, now: () => NOW, sleep: async () => {}, nowMs: () => 0 };
  const out = await runJob({ client, job: { kind: 'sources.sba504', params: {} }, rules: rulesFor(), deps });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.deepEqual([out.summary.action, out.summary.asOf, out.summary.added, out.summary.matched, out.summary.banks, out.summary.forced], ['pulled', '2026-09-30', 5, 4, 2, false]);
  const paths = client.plans[0].docs.map((d) => d.path);
  assert.ok(paths.every((p) => p.startsWith('sba504/')), paths.join(', '));
  assert.ok(paths.includes('sba504/loans.json') && paths.includes('sba504/banks/fdic-101.json') && paths.includes('sba504/state.json'));
  assert.ok(!client.plans[0].docs.some((d) => d.path.includes('cache')), 'no raw file in the plan');
  assert.ok(client.plans[0].lines.every((l) => /^(sba504\/changes|sources\/runs)\.jsonl$/.test(l.path)));
  const text = JSON.stringify(out.summary);
  for (const leak of [...BORROWERS, 'Way', 'Hill Country', 'fdic:', 'http']) assert.ok(!text.includes(leak), `the result holds "${leak}"`);
});

test('the job with filters and a name stores a search and nothing else; the parameters are checked strictly before any request', async () => {
  const dir = world(), site = fakeSba({ quarters: [Q1()] });
  const client = jobClient(dir);
  const deps = { fetchImpl: site.fetchImpl, now: () => NOW, sleep: async () => {}, nowMs: () => 0 };
  const job = (params) => ({ kind: 'sources.sba504', params });
  const out = await runJob({ client, job: job({ filters: { state: 'ut' }, name: 'utah' }), rules: rulesFor(), deps });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.deepEqual(client.plans[0].docs.map((d) => d.path), ['sba504/searches/utah.json']);
  assert.deepEqual([out.summary.search, out.summary.filterKeys, out.summary.stored, out.summary.projects], [true, ['state'], true, 1]);
  assert.doesNotMatch(JSON.stringify(out.summary), /UT|Salt|Quillon/, 'the filter values are not in the result');
  const calls = site.state.calls.length;
  for (const params of [{ filters: { state: 'UT' } }, { name: 'x' }, { force: 'yes' }, { extra: 1 }, { filters: { nope: 1 }, name: 'x' }, { filters: { min: 'abc' }, name: 'x' }, { filters: { state: 'UT' }, name: 'Bad Name' }, { filters: [], name: 'x' }])
    await assert.rejects(runJob({ client, job: job(params), rules: rulesFor(), deps }), /./, JSON.stringify(params));
  assert.equal(site.state.calls.length, calls, 'a refused job requested nothing');
});

test('the job reports a failed read as failed, with the reason and no data', async () => {
  const dir = world(), site = fakeSba({ quarters: [Q1()] });
  site.state.failCatalogue = true;
  const out = await runJob({ client: jobClient(dir), job: { kind: 'sources.sba504', params: {} }, rules: rulesFor(), deps: { fetchImpl: site.fetchImpl, now: () => NOW, sleep: async () => {}, nowMs: () => 0 } });
  assert.equal(out.ok, false);
  assert.equal(out.summary.outcome, 'failed');
  assert.match(out.summary.error, /503/);
});

// ---- Third review: the row-drop guard is not sidestepped by a rename, and a missing baseline is said --------------------------------------------
test('the suspect fixture run UNFORCED stops at the row-count guard (it shrinks the file by more than the rule file allows) and writes nothing', async () => {
  const dir = world(), site = fakeSba({ quarters: [Q1(), Q2()] });
  await run(dir, site);
  const q = Q2(); q.old = q.old.slice(0, 1); q.now = [];
  const bad = fakeSba({ quarters: [Q1(), q] });
  bad.state.q = 1;
  const before = readFileSync(sba504Paths(dir).loans, 'utf8');
  const r = await run(dir, bad);
  assert.equal(r.outcome, 'failed');
  assert.match(r.errors[0], /rows, down from \d+ at the last read \(more than 1%\)/);
  assert.equal(readFileSync(sba504Paths(dir).loans, 'utf8'), before);
  assert.equal(readSba504State(dir).asOf, '2026-09-30');
});

test('the row-count guard also compares the total of all files, so a renamed or split file cannot get past it; a required stem with no previous count is "no baseline": allowed and said', async () => {
  const S = await import('../src/sba504.mjs');
  const last = [{ name: 'FOIA_504_FY1991_FY2009_asof_260930.csv', rows: 600 }, { name: 'FOIA_504_FY2010_Present_asof_260930.csv', rows: 400 }];
  // Every file renamed (no stem in common): nothing per file, but the total fell.
  const renamed = [{ name: 'part_one_asof_261231.csv', rows: 300 }, { name: 'part_two_asof_261231.csv', rows: 300 }];
  const d = S.rowDrops(last, renamed, { maxRowDropPercent: 1 });
  assert.deepEqual(d.map((x) => [x.name, x.before, x.now, !!x.total]), [['The files together', 1000, 600, true]]);
  assert.match(S.rowDropFailure(d), /The files together have 600 rows, down from 1000 at the last read \(more than 1%\)/);
  assert.deepEqual(S.rowDrops(last, [{ name: 'a_asof_261231.csv', rows: 1000 }], { maxRowDropPercent: 1 }), [], 'the same total in one file is fine');
  assert.deepEqual(S.rowDrops(last, [{ name: 'a_asof_261231.csv', rows: 990 }], { maxRowDropPercent: 1 }), [], 'exactly 1% is allowed');
  assert.equal(S.rowDrops(last, [{ name: 'a_asof_261231.csv', rows: 989 }], { maxRowDropPercent: 1 }).length, 1);
  assert.deepEqual(S.rowDrops([], renamed, { maxRowDropPercent: 1 }), [], 'the first read has no total to fall against');
  const required = { requiredFiles: ['foia_504_fy1991_fy2009', 'foia_504_fy2010_present'] };
  assert.deepEqual(S.rowNoBaseline(last, last, required), []);
  assert.deepEqual(S.rowNoBaseline([last[0]], last, required), ['foia_504_fy2010_present']);
  assert.deepEqual(S.rowNoBaseline([], last, required), required.requiredFiles);
  // In a run: the stored catalogue lacks the count for one required stem, so the guard has no baseline for it: the pull goes through and says so.
  const dir = world(), site = fakeSba({ quarters: [Q1(), Q2()] });
  await run(dir, site);
  const st = readSba504State(dir);
  st.catalogue.files = st.catalogue.files.filter((f) => !/FY2010/.test(f.name));
  put(dir, 'sba504/state.json', st);
  site.state.q = 1;
  const r = await run(dir, site);
  assert.equal(r.outcome, 'ok', JSON.stringify(r.errors));
  assert.match((r.notes ?? []).join(' | '), /No row count from the last read for "foia_504_fy2010_present".*no baseline/);
});
