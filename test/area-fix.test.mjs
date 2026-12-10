// Area facts, fix rounds: the real command line end to end with a preloaded fake fetch, a quiet run that cannot overwrite a newer state, the metros shape, the job's
// parameters and failure sentences, the spike's whitelist, and the figures' rules (P = 1, zero estimates in a sum, the smaller-share margin, state against county,
// no property type, negative values, the boundaries). Fake fetch only; no request to api.census.gov. Invented places; the Census-shaped numbers below are round test
// figures, not Census figures.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { REPO, makeDir } from './kit.mjs';
import { fakePostgrest } from './postgrest-fake.mjs';
import { fakeCensus, KEY } from './area-fake.mjs';
import { platformClient } from '../src/platform/client.mjs';
import { runJob } from '../src/platform/worker.mjs';
import { loadRules } from '../src/rules.mjs';
import { loadAreaRules, requestList, buildDocuments, areaFor, readCell, acsCell, sumOfCells, proportionMargin, rentalVacancy, incomeRatio, jobsPerResident, judge, figure, scrubKey, NO_METROS, STATE_PATH, REASONS } from '../src/area.mjs';
import { runArea, planArea } from '../src/sources/area.mjs';
import { loadGradeInputs, gradeDeal } from '../src/dealgrade.mjs';
import { underwrite, loadUnderwriting } from '../src/underwrite.mjs';
import { validateDeal, countyList } from '../src/dealfields.mjs';
import { applyPatch, createDeal } from '../src/deals.mjs';
import { ASSUMPTIONS } from '../src/underwrite.mjs';
import { measureShown, shown } from '../web/lib/deals-area.mjs';
import { gradeApartments, gradeApartmentsComps, S } from './deal-kit.mjs';

const rules = loadAreaRules();
const M = rules.margins;
const metros = JSON.parse(readFileSync(new URL('../metros.json', import.meta.url), 'utf8')).metros;
const NOW = new Date('2026-12-12T10:00:00Z');
const walk = (d) => (existsSync(d) ? readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; }) : []);
const everything = (dir) => walk(dir).map((f) => readFileSync(f, 'utf8')).join('\n');
const close = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) < tol, `${a} is not ${b}`);

// ---- The real command line, end to end, with a preloaded fake fetch ------------------------------------------------------------------------------------------
const PRELOAD = join(REPO, 'test', 'area-cli-preload.mjs');
function cli(dir, args, { fake = {}, key = KEY, log = null } = {}) {
  const env = { PATH: process.env.PATH, OUTBOUND_DATA_DIR: dir, FAKE_CENSUS: JSON.stringify(fake), ...(key ? { CENSUS_API_KEY: key } : {}), ...(log ? { FAKE_LOG: log } : {}) };
  try { return { out: execFileSync(process.execPath, ['--import', PRELOAD, join(REPO, 'cli.mjs'), ...args], { env, encoding: 'utf8', stdio: 'pipe' }), err: '', code: 0 }; } catch (e) { return { out: String(e.stdout), err: String(e.stderr), code: e.status }; }
}
const jsonOf = (t) => JSON.parse(t.slice(t.indexOf('{')));

test('the command line: a full pull (exit 0, documents written, key nowhere), a second run (probes only), a failing table (non-zero, a plain sentence) and the spike (shapes only, nothing written)', () => {
  const dir = makeDir(), log = join(makeDir(), 'requests.log');
  const first = cli(dir, ['sources', 'run', 'area'], { log });
  assert.equal(first.code, 0, first.out + first.err);
  const r = jsonOf(first.out);
  assert.deepEqual([r.outcome, r.action, r.requests], ['ok', 'pulled', 36]);
  assert.ok(r.written > 5);
  for (const p of ['area/state.json', 'area/acs/zcta/787.json', 'area/acs/county/48.json', 'area/cbp/county/08.json']) assert.ok(existsSync(join(dir, p)), p);
  assert.ok(![first.out, first.err, everything(dir)].join('\n').includes(KEY), 'the key is in no stdout, stderr or file');
  assert.equal(readFileSync(log, 'utf8').trim().split('\n').filter((l) => !l.includes('geography.json')).length, 36);
  assert.ok(readFileSync(log, 'utf8').split('\n').filter(Boolean).every((l) => l.endsWith('key=true')), 'every request carried the key');
  // Again: the two probes only.
  const before = readFileSync(log, 'utf8').split('\n').filter(Boolean).length;
  const second = cli(dir, ['sources', 'run', 'area'], { log });
  assert.equal(second.code, 0);
  assert.deepEqual([jsonOf(second.out).outcome, jsonOf(second.out).requests], ['quiet', 0]);
  const added = readFileSync(log, 'utf8').split('\n').filter(Boolean).slice(before);
  assert.equal(added.length, 2);
  assert.ok(added.every((l) => l.includes('geography.json')));
  // A failing table: non-zero, a plain sentence, no key.
  const bad = makeDir();
  const failed = cli(bad, ['sources', 'run', 'area'], { fake: { failStatus: 400, echoUrl: true, failAt: 2, failPath: '/acs/acs5' } });
  assert.equal(failed.code, 1);
  assert.equal(jsonOf(failed.out).outcome, 'failed');
  assert.match(jsonOf(failed.out).errors.join(' '), /^acs5: .*HTTP 400 from https:\/\/api\.census\.gov\/data\/2024\/acs\/acs5$/);
  assert.ok(![failed.out, failed.err, everything(bad)].join('\n').includes(KEY));
  // The spike: shapes only, nothing written.
  const sp = makeDir();
  const spike = cli(sp, ['sources', 'run', 'area', '--spike']);
  assert.equal(spike.code, 0);
  const shapes = jsonOf(spike.out);
  assert.deepEqual([shapes.outcome, shapes.requests, shapes.written], ['spike', 4, 0]);
  assert.deepEqual(readdirSync(sp), [], 'nothing is written');
  // A flag with a value, and no key.
  const forced = cli(makeDir(), ['sources', 'run', 'area', '--force', 'no']);
  assert.equal(forced.code, 1);
  assert.match(forced.out, /--force takes no value/);
  const nokey = cli(makeDir(), ['sources', 'run', 'area'], { key: null });
  assert.match(nokey.out, /missing_census_key/);
});

// ---- The spike's output goes to a public log: only whitelisted names, counts and single flag letters ------------------------------------------------------------
test('the spike prints only whitelisted header names, counts and single capital flag letters, whatever the response holds', async () => {
  const { spikeArea } = await import('../src/sources/area.mjs');
  const { respond } = await import('./area-fake.mjs');
  const base = fakeCensus();
  const nasty = async (input, init) => {
    const r = await base.fetchImpl(input, init);
    if (!String(input).includes('/cbp?')) return r;
    const json = JSON.parse(await r.text());
    json[0].push('Some Name!', 'x'.repeat(60), `key=${KEY}`, 'NAME');
    json.slice(1).forEach((row, i) => { row.push('a', 'b', 'c', 'Place Name'); row[json[0].indexOf('EMP_F')] = i % 3 === 0 ? 'D' : i % 3 === 1 ? 'lowercase text' : 'ABC'; });
    return respond(200, json);
  };
  const out = await spikeArea({ rules, metros, key: KEY, fetchImpl: nasty, sleep: async () => {} });
  const text = JSON.stringify(out);
  assert.ok(!text.includes(KEY));
  const NAME = /^(?=.{1,40}$)[A-Za-z0-9_]+(?: [A-Za-z0-9_]+)*$/;
  const ANN = ['median-', 'median+', '*****', '***', '**', '(X)', '-', 'N'];
  for (const s of out.shapes) {
    assert.ok(Number.isInteger(s.rows) || s.rows === null);
    assert.ok(Object.keys(s).every((k) => ['request', 'header', 'rows', 'capped', 'flagLetters', 'otherFlagValues', 'annotations', 'otherAnnotationValues', 'jamCounts', 'error'].includes(k)));
    if (s.header) { assert.ok(s.header.names.every((n) => NAME.test(n))); assert.ok(Number.isInteger(s.header.otherNames)); }
    for (const letters of Object.values(s.flagLetters ?? {})) assert.ok(letters.every((l) => /^[A-Z]{1,2}$/.test(l)));
    for (const vals of Object.values(s.annotations ?? {})) assert.ok(vals.every((v) => ANN.includes(v)));
    for (const [k, v] of Object.entries(s.jamCounts ?? {})) assert.ok(/^-\d{9}$/.test(k) && Number.isInteger(v));
  }
  const cbpShape = out.shapes.find((s) => s.request.startsWith('cbp:zip'));
  assert.ok(cbpShape.header.otherNames >= 3, 'names that are not 1 to 40 letters, digits or underscores are only counted');
  assert.ok(!text.includes('Some Name') && !text.includes('lowercase') && !text.includes('Place Name'));
  assert.deepEqual(cbpShape.flagLetters.EMP_F, ['D']);
  assert.ok(cbpShape.otherFlagValues >= 1);
});

// ---- F1: a quiet run cannot overwrite a newer state with an older copy ------------------------------------------------------------------------------------------
const URL_ = 'https://example-project.supabase.test';
const platform = (fake) => platformClient({ url: URL_, key: 'service', fetchImpl: fake.fetchImpl });
const rulesAll = loadRules();
const job = (fake, fetchImpl, params = {}, o = {}) => runJob({ client: platform(fake), job: { kind: 'sources.area', params }, rules: o.rules ?? rulesAll, deps: { now: () => NOW, fetchImpl, sleep: async () => {}, env: { CENSUS_API_KEY: KEY }, ...(o.deps ?? {}) } });

test('a quiet run reads the state again where it writes: a newer state written during its probes, and its marker, survive, with the probe note added to THAT', async () => {
  const fake = fakePostgrest();
  assert.equal((await job(fake, fakeCensus().fetchImpl)).summary.outcome, 'ok');   // the first job pulls
  const census = fakeCensus({ nextAvailable: true });
  let changed = false;
  const fetchImpl = async (input, init) => {
    if (!changed && String(input).includes('geography.json')) {   // during the probes, something else writes a newer state
      changed = true;
      const d = fake.docs.get(STATE_PATH);
      fake.docs.set(STATE_PATH, { ...d, version: d.version + 1, body: { ...d.body, marker: 'NEWER WRITE', acs5: { ...d.body.acs5, pulledOn: '2026-12-20' } } });
    }
    return census.fetchImpl(input, init);
  };
  const r = await job(fake, fetchImpl);
  assert.equal(r.summary.outcome, 'quiet');
  const after = fake.docs.get(STATE_PATH).body;
  assert.equal(after.marker, 'NEWER WRITE', 'the newer state survives');
  assert.equal(after.acs5.pulledOn, '2026-12-20');
  assert.deepEqual(after.acs5.next, { vintage: 2025, checkedOn: '2026-12-12', available: true }, 'and the probe note is on it');
  // The quiet run's two run-log lines, and its note in the state.
  const lines = fake.lines.filter((l) => l.line.notes?.some((n) => /Nothing new/.test(n)));
  assert.deepEqual(lines.map((l) => [l.line.source, l.line.outcome, l.line.quiet ?? null]), [['area.acs5', 'ok', null], ['area.cbp', 'ok', null]]);
  assert.ok(lines.every((l) => l.line.rowsRead === 0 && l.line.errors.length === 0));
});

// ---- F2: a bad metros shape is refused before any request, in one plain sentence ------------------------------------------------------------------------------------
test('anything that is not a non-empty list of metros with a county code is refused in one plain sentence, before any request, in every entry point', async () => {
  const BAD = [{}, { metros: null }, { metros: [] }, [], null, undefined, 'metros', 42, { metros: { a: 1 } }, [{ label: 'x' }], [{ counties: {} }], [{ counties: { abc: 'x' } }], [null], [{ counties: [1] }], { metros: [{ counties: { '48453': 'Travis' } }, 5] }];
  for (const bad of BAD) {
    const tag = JSON.stringify(bad);
    assert.throws(() => requestList(rules, bad), (e) => e.message === NO_METROS, `requestList ${tag}`);
    assert.throws(() => buildDocuments({ table: 'acs5', parts: [], rules, metros: bad, now: '2026-12-12' }), (e) => e.message === NO_METROS, `buildDocuments ${tag}`);
    assert.throws(() => areaFor({ zip: '78701' }, () => ({ schema: 1 }), rules, bad), (e) => e.message === NO_METROS, `areaFor ${tag}`);
    const f = fakeCensus();
    const r = await runArea({ dir: makeDir(), rules, metros: bad, key: KEY, fetchImpl: f.fetchImpl, now: NOW, sleep: async () => {} });
    assert.deepEqual([r.outcome, r.reason, r.errors, f.calls.length], ['failed', 'no_metro_counties', [NO_METROS], 0], `runArea ${tag}`);
    await assert.rejects(planArea({ dir: makeDir(), rules, metros: bad, key: KEY, fetchImpl: f.fetchImpl, now: NOW, sleep: async () => {} }), (e) => e.message === NO_METROS);
    assert.equal(f.calls.length, 0, `no request for ${tag}`);
  }
  // The job with a bad metros rule file: no request, a plain failure.
  const f = fakeCensus();
  const r = await job(fakePostgrest(), f.fetchImpl, {}, { rules: { ...rulesAll, metros: {} } });
  assert.deepEqual([r.ok, r.summary.reason, r.summary.error, f.calls.length], [false, 'no_metro_counties', NO_METROS, 0]);
  // The real list passes, as the list or as the loader's object.
  assert.doesNotThrow(() => requestList(rules, metros));
  assert.doesNotThrow(() => requestList(rules, { metros }));
});

// ---- F3 and F5: the job's parameters and its failure sentences ----------------------------------------------------------------------------------------------------------
test('the job takes force only as true; anything else is bad parameters with no request; a failure stores a plain sentence and its code, never the key', async () => {
  for (const params of [{ force: 'no' }, { force: 'true' }, { force: 0 }, { force: 1 }, { force: null }, { force: false }, { force: {} }, { zip: '78701' }, ['x']]) {
    const f = fakeCensus();
    const r = await job(fakePostgrest(), f.fetchImpl, params);
    assert.deepEqual([r.ok, r.summary.reason, r.summary.error, f.calls.length], [false, 'bad_parameters', 'Unknown parameters.', 0], JSON.stringify(params));
  }
  const fake = fakePostgrest();
  assert.equal((await job(fake, fakeCensus().fetchImpl, { force: true })).summary.forced, true);
  assert.equal((await job(fake, fakeCensus().fetchImpl, { force: undefined })).summary.outcome, 'quiet');
  for (const [env, reason, error] of [[{}, 'missing_census_key', 'No Census key is set.'], [{ CENSUS_API_KEY: 'x'.repeat(65) }, 'bad_census_key', 'The Census key is not in the expected form.']]) {
    const f = fakeCensus();
    const r = await job(fakePostgrest(), f.fetchImpl, {}, { deps: { env } });
    assert.deepEqual([r.ok, r.summary.reason, r.summary.error, f.calls.length], [false, reason, error, 0]);
    assert.ok(!JSON.stringify(r).includes('xxxxxxxx'));
  }
});

// ---- The figures: P = 1, zero estimates in a sum, the smaller-share margin ------------------------------------------------------------------------------------------------
test('a proportion of 1 has the margin of its numerator over the denominator; in a sum with more than one zero estimate only the largest zero margin counts, once', () => {
  close(proportionMargin(150, 30, 150, 36), 30 / 150);
  const v = rentalVacancy({ B25004_002: [150, 30], B25004_003: [0, 10], B25003_003: [0, 20] }, M);
  assert.equal(v.value, 1);
  close(v.margin, 0.2);
  close(sumOfCells([[0, 10], [0, 20], [5, 3]]), Math.sqrt(9 + 400));
  close(sumOfCells([[0, 10], [7, 3]]), Math.sqrt(100 + 9));
  close(sumOfCells([[4, 3], [9, 4]]), 5);
  close(sumOfCells([[0, 5], [0, 5], [0, 5]]), 5);
});

test('the tightest market can score: a zero figure with a margin is judged by the margin over the width of the scale; every judgement states both shares', () => {
  const zero = { B25004_002: [0, 40], B25004_003: [50, 20], B25003_003: [6000, 300] };
  assert.equal(rentalVacancy(zero, M).ok, false, 'without a scale a zero figure with a margin is not usable');
  const v = rentalVacancy(zero, M, 0.06);
  assert.equal(v.ok, true);
  assert.equal(v.value, 0);
  assert.equal(v.rel, null);
  close(v.share, v.margin / 0.06);
  assert.equal(v.wide, v.share > 0.3);
  assert.equal(judge(0, 0, M, 0.06).ok, true, 'a zero figure with a zero margin is usable');
  assert.equal(judge(0, 0, M).wide, false);
  // The worked example: min(0.4142, 0.019542 / 0.06 = 0.3257) is above 0.3, so it is wide.
  const w = rentalVacancy({ B25004_002: [310, 130], B25004_003: [60, 41], B25003_003: [6200, 410] }, M, 0.06);
  close(w.rel, 0.4142, 1e-4); close(w.share, 0.3257, 1e-4); assert.equal(w.wide, true);
  const out = judge(1, 2, M, 1.5);
  assert.equal(out.ok, false);
  assert.match(out.reason, /the margin of error is 200 percent of the figure and 133 percent of the component's scale, and the smaller of the two, 133 percent, is at or above the 100 percent limit/);
  // The grade, with the tight market's figure: full points, never missing.
  const G = loadGradeInputs();
  const world = new Map([[STATE_PATH, { schema: 1, acs5: { vintage: 2024, complete: true }, cbp: { vintage: 2023 } }], ['area/acs/zcta/802.json', { geos: { '80202': zero } }]]);
  const a = areaFor({ zip: '80202', county: null }, (p) => world.get(p) ?? null, rules, metros, { now: '2026-12-10', scales: { rentalVacancy: 0.06 } });
  const d = gradeApartments(); d.property.zip = S('80202', { source: 'cmbs_filing' });
  const g = gradeDeal({ deal: d, result: underwrite({ deal: d, rules: loadUnderwriting(), now: '2026-12-10' }), comps: gradeApartmentsComps(), area: a, rules: G.rules, buybox: G.buybox, scoring: G.scoring, now: '2026-12-10' });
  const rt = g.parts.place.components.find((c) => c.id === 'areaRentalTightness');
  assert.deepEqual([rt.status, rt.fraction, rt.points], ['scored', 1, 12]);
  // Display: a zero figure with a margin has no verdict word.
  assert.deepEqual([figure([0, 5], M).rel, figure([0, 5], M).wide], [null, false]);
  assert.equal(shown({ ...figure([0, 5], M), unit: 'count' }).margin, '± 5');
  const ms = measureShown('rentalVacancy', v);
  assert.match(ms.rel, /no share of the figure and \d+ percent of the component's scale; the smaller, \d+ percent, decides/);
});

// ---- ZIP, county and state ----------------------------------------------------------------------------------------------------------------------------------------------------
const sourced = (value, source = 'broker') => ({ value, source, asOf: '2026-12-01' });
test('the county must be in the deal\'s state (a hard refusal that names both); a ZIP in another state than the county is a soft stop on the income comparison with one warning', () => {
  const { deal } = createDeal({ dir: makeDir(), by: 'Pat Example', now: '2026-12-10T15:00:00.000Z', patch: { property: { type: 'multifamily', state: 'CO' }, sourced: {} } });
  const bad = { ...deal, property: { ...deal.property, county: sourced('06037') } };
  assert.throws(() => validateDeal(bad, { catalogue: ASSUMPTIONS }), /the county is in CA but the deal's state is CO/);
  assert.throws(() => applyPatch(deal, { sourced: { 'property.county': sourced('06037') } }, { by: 'Pat Example', now: '2026-12-11T00:00:00.000Z' }), (e) => e.message === "County: the county is in CA, but the deal's state is CO. Change one of them.");
  assert.doesNotThrow(() => applyPatch(deal, { sourced: { 'property.county': sourced('08031') } }, { by: 'Pat Example', now: '2026-12-11T00:00:00.000Z' }));
  assert.ok(countyList().some((c) => c.fips === '06037' && c.state === 'CA'));
  // The soft case: ZIP 85001 (AZ) with county 48453 (TX).
  const docs = new Map([[STATE_PATH, { schema: 1, acs5: { vintage: 2024, complete: true }, cbp: { vintage: 2023 } }],
    ['area/acs/zcta/850.json', { geos: { '85001': { B25004_002: [310, 130], B25004_003: [60, 41], B25003_003: [6200, 410], B19013_001: [72000, 9000] } } }],
    ['area/acs/county/48.json', { geos: { '48453': { B19013_001: [85000, 1200], B01003_001: [1330000, 0] } } }],
    ['area/cbp/county/48.json', { geos: { '48453': { '00': { estab: [1, null], emp: [600000, null], pay: [1, null], empNoise: 'G' } } } }]]);
  const a = areaFor({ zip: '85001', county: '48453' }, (p) => docs.get(p) ?? null, rules, metros, { now: '2026-12-10' });
  assert.equal(a.measures.incomeRatio.ok, false);
  assert.equal(a.measures.incomeRatio.reason, 'the ZIP code and the county are in different states (AZ and TX)');
  assert.equal(a.measures.rentalVacancy.ok, true, 'rental tightness is ZIP only');
  assert.equal(a.measures.jobsPerResident.ok, true, 'the job base is county only');
  assert.equal(a.warnings.length, 1);
  assert.match(a.warnings[0], /ZIP code 85001 is in AZ but the county is in TX/);
  const same = areaFor({ zip: '75001', county: '48453' }, (p) => (p === 'area/acs/zcta/750.json' ? { geos: { '75001': { B19013_001: [72000, 9000] } } } : docs.get(p) ?? null), rules, metros, { now: '2026-12-10' });
  assert.deepEqual([same.warnings.length, same.measures.incomeRatio.ok], [0, true]);
});

test('a deal with no property type does not score the area components: they are missing with the sentence size uses; negative values are unreadable', () => {
  const G = loadGradeInputs();
  const docs = new Map([[STATE_PATH, { schema: 1, acs5: { vintage: 2024, complete: true }, cbp: { vintage: 2023 } }],
    ['area/acs/county/08.json', { geos: { '08031': { B19013_001: [85000, 1200], B01003_001: [715000, 0] } } }], ['area/cbp/county/08.json', { geos: { '08031': { '00': { estab: [1, null], emp: [360000, null], pay: [1, null], empNoise: 'G' } } } }]]);
  const a = areaFor({ zip: null, county: '08031' }, (p) => docs.get(p) ?? null, rules, metros, { now: '2026-12-10' });
  const d = gradeApartments(); delete d.property.type; d.property.county = S('08031', { source: 'cmbs_filing' });
  const g = gradeDeal({ deal: d, result: null, area: a, rules: G.rules, buybox: G.buybox, scoring: G.scoring, now: '2026-12-10' });
  const c = (id) => g.parts.place.components.find((x) => x.id === id);
  assert.deepEqual([c('areaJobBase').status, c('areaJobBase').missing, c('size').missing], ['missing', 'The kind of property is not on the deal.', 'The kind of property is not on the deal.']);
  // Negative estimates and margins that are not jam codes are unreadable.
  for (const raw of [-1, -5, '-12', -100000, -222222221, -1000000000]) assert.deepEqual(readCell(raw, 'estimate'), { v: null, why: 'unreadable' }, String(raw));
  for (const raw of [-1, -100, -222222221]) assert.deepEqual(readCell(raw, 'moe'), { v: null, why: 'unreadable' }, String(raw));
  assert.deepEqual(acsCell(-3, 10), [null, null, 'unreadable']);
  assert.equal(readCell(-666666666, 'estimate').why, 'sample');
  // The grade's reader: a stored negative margin is unreadable.
  const neg = { measures: { rentalVacancy: { ok: true, value: 0.05, margin: -1 }, incomeRatio: { ok: false, reason: 'x' }, jobsPerResident: { ok: false, reason: 'x' } } };
  const d2 = gradeApartments(); d2.property.zip = S('80202');
  const g2 = gradeDeal({ deal: d2, result: null, area: neg, rules: G.rules, buybox: G.buybox, scoring: G.scoring, now: '2026-12-10' });
  assert.equal(g2.parts.place.components.find((x) => x.id === 'areaRentalTightness').missing, 'The stored margin of error could not be read.');
});

test('the boundaries: exactly 100 rental homes is enough and 99 is not; jobs per resident carries a non-zero population margin; a principal\'s estimate of either place makes the income basis "estimate"', () => {
  assert.equal(rentalVacancy({ B25004_002: [60, 10], B25004_003: [10, 5], B25003_003: [30, 5] }, M).ok, true, '100');
  assert.equal(rentalVacancy({ B25004_002: [60, 10], B25004_003: [10, 5], B25003_003: [29, 5] }, M).reason, REASONS.fewRentals, '99');
  const j = jobsPerResident({ B01003_001: [1330000, 100000] }, { '00': { emp: [600000, null], empNoise: 'G' } }, M);
  close(j.value, 600000 / 1330000);
  close(j.rel, Math.sqrt(0.02 ** 2 + (100000 / 1330000) ** 2), 1e-9);
  close(j.margin, j.rel * j.value, 1e-9);
  const G = loadGradeInputs();
  const docs = new Map([[STATE_PATH, { schema: 1, acs5: { vintage: 2024, complete: true }, cbp: { vintage: 2023 } }],
    ['area/acs/zcta/802.json', { geos: { '80202': { B19013_001: [72000, 9000] } } }], ['area/acs/county/08.json', { geos: { '08031': { B19013_001: [85000, 1200], B01003_001: [715000, 0] } } }], ['area/cbp/county/08.json', { geos: { '08031': { '00': { estab: [1, null], emp: [360000, null], pay: [1, null], empNoise: 'G' } } } }]]);
  const a = areaFor({ zip: '80202', county: '08031' }, (p) => docs.get(p) ?? null, rules, metros, { now: '2026-12-10', scales: {} });
  for (const [zipSrc, cSrc] of [['principal_estimate', 'public_record'], ['public_record', 'principal_estimate'], ['public_record', 'public_record']]) {
    const d = gradeApartments(); d.property.zip = S('80202', { source: zipSrc }); d.property.county = S('08031', { source: cSrc });
    const g = gradeDeal({ deal: d, result: null, area: a, rules: G.rules, buybox: G.buybox, scoring: G.scoring, now: '2026-12-10' });
    assert.equal(g.parts.place.components.find((x) => x.id === 'areaIncome').basis, zipSrc === 'public_record' && cSrc === 'public_record' ? 'sourced' : 'estimate', `${zipSrc} / ${cSrc}`);
  }
});

test('a saved run says its area components are not part of it; the key scrub is idempotent; state.json holds the real request counts', async () => {
  const { freezeGrade } = await import('../src/dealgrade.mjs');
  const G = loadGradeInputs();
  const d = gradeApartments(); d.property.zip = S('80202');
  const fz = freezeGrade({ deal: d, result: null, comps: gradeApartmentsComps(), rules: G.rules, buybox: G.buybox, scoring: G.scoring, now: '2026-12-10', rulesHash: G.rulesHash });
  assert.equal(fz.place.components.find((c) => c.id === 'areaJobBase').reason, 'Area facts are not part of a saved run.');
  const once = scrubKey(`GET ?x=1&key=${KEY} then key=${KEY} ${KEY}`, KEY);
  assert.equal(scrubKey(once, KEY), once);
  assert.ok(!once.includes(KEY) && !/removed\] removed/.test(once));
  const dir = makeDir();
  await runArea({ dir, rules, metros, key: KEY, fetchImpl: fakeCensus().fetchImpl, now: NOW, sleep: async () => {} });
  const st = JSON.parse(readFileSync(join(dir, STATE_PATH), 'utf8'));
  assert.deepEqual([st.acs5.requests, st.cbp.requests], [6, 30]);
  assert.equal(requestList(rules, metros).length, 36);
});

test('the spike shows what it exists to show: geography column names with their spaces, and annotation values from a fixed list; anything else is only counted', async () => {
  const { spikeArea } = await import('../src/sources/area.mjs');
  const { respond } = await import('./area-fake.mjs');
  const base = fakeCensus();
  const fetchImpl = async (input, init) => {
    const r = await base.fetchImpl(input, init);
    if (!String(input).includes('/acs/acs5?') || !String(input).includes('zip')) return r;
    const json = JSON.parse(await r.text());
    const i = json[0].indexOf('B25064_001EA'), j = json[0].indexOf('B25064_001MA');
    json.slice(1).forEach((row, n) => { row[i] = ['median+', '***', `key=${KEY}`, 'free text'][n % 4]; row[j] = n % 2 ? '**' : 'zzz'; });
    return respond(200, json);
  };
  const out = await spikeArea({ rules, metros, key: KEY, fetchImpl, sleep: async () => {} });
  const z = out.shapes.find((s) => s.request === 'acs5:zcta');
  assert.ok(z.header.names.includes('zip code tabulation area'), 'a geography column name with spaces is shown');
  assert.deepEqual(z.annotations.B25064_001EA, ['***', 'median+']);
  assert.deepEqual(z.annotations.B25064_001MA, ['**']);
  assert.ok(z.otherAnnotationValues >= 3);
  const text = JSON.stringify(out);
  assert.ok(!text.includes(KEY) && !text.includes('free text') && !text.includes('zzz'));
  const cbp = out.shapes.find((s) => s.request === 'cbp:zip:721');
  assert.ok(cbp.header.names.includes('zip code'));
});

test('the spike prints a header name only when the request asked for it: a key split into two names, a long name with a space, and a name with many spaces are counted, never printed', async () => {
  const { spikeArea } = await import('../src/sources/area.mjs');
  const { respond } = await import('./area-fake.mjs');
  const half1 = KEY.slice(0, 20), half2 = KEY.slice(20, 40);
  assert.equal(half1.length + half2.length, 40, 'the test key is long enough to split into two 20-character names');
  const spaced = `${'a'.repeat(19)} ${'b'.repeat(19)}`;
  assert.equal(spaced.length, 39);
  const base = fakeCensus();
  const fetchImpl = async (input, init) => {
    const r = await base.fetchImpl(input, init);
    if (!String(input).includes('/cbp?') || !String(input).includes('zip')) return r;
    const json = JSON.parse(await r.text());
    json[0].push(half1, half2, spaced, 'x      y');
    json.slice(1).forEach((row) => row.push('1', '2', '3', '4'));
    return respond(200, json);
  };
  const asked = (await import('../src/area.mjs')).requestList(rules, metros).find((q) => q.id === 'cbp:zip:721');
  const out = await spikeArea({ rules, metros, key: KEY, fetchImpl, sleep: async () => {} });
  const cbp = out.shapes.find((s) => s.request === 'cbp:zip:721');
  const text = JSON.stringify(out);
  assert.ok(!text.includes(half1) && !text.includes(half2) && !text.includes(spaced) && !text.includes('x      y'));
  assert.equal(cbp.header.otherNames, 4, 'all four unrequested names are counted');
  const allowed = new Set([...asked.get, ...asked.geoCols, ...Object.keys(asked.predicates)]);
  assert.ok(cbp.header.names.every((n) => allowed.has(n)), 'only asked-for names are printed');
  for (const n of ['EMP', 'EMP_F', 'zip code']) assert.ok(cbp.header.names.includes(n), `${n} is requested, so it prints`);
  assert.ok(cbp.header.names.includes('NAICS2017'), 'a predicate name prints');
  // Not even a pattern-shaped name is printed unless asked for: a plain made-up column is counted.
  assert.ok(!cbp.header.names.includes('x      y'));
});

test('the page-side boundaries of the judgement with a scale: a share of exactly 0.30 is normal, just above is wide, 1.00 is not used; and a thrown error\'s message is never repeated', async () => {
  // Both shares 0.30 exactly: normal; just over on both: wide. (The smaller share decides: with a figure of 10 and a scale of 10, margin 3 is 0.30 of each.)
  assert.deepEqual([judge(10, 3, M, 10).ok, judge(10, 3, M, 10).wide], [true, false]);
  assert.deepEqual([judge(10, 3.001, M, 10).ok, judge(10, 3.001, M, 10).wide], [true, true]);
  // A zero figure is judged by the scale alone: 1.5 over a scale of 5 is exactly 0.30.
  assert.equal(judge(0, 1.5, M, 5).wide, false);
  assert.equal(judge(0, 1.501, M, 5).wide, true);
  // Not used from 1.00 on the smaller share.
  assert.equal(judge(0, 5, M, 5).ok, false);
  assert.equal(judge(0, 4.999, M, 5).ok, true);
  assert.equal(judge(10, 10, M, 10).ok, false);
  assert.equal(judge(10, 9.999, M, 10).ok, true);
  // The smaller of the two decides: a margin that is large against a small figure is judged by the (wide) scale, and one that is small against the figure by the figure.
  assert.equal(judge(1, 0.9, M, 1000).wide, false);
  assert.equal(judge(1, 0.9, M, 1).wide, true);
  assert.equal(judge(1000, 0.9, M, 0.5).wide, false, 'the figure share (0.0009) is the smaller');
  // The same through areaFor with scales (the page's path): rental vacancy 0.047184 +/- 0.019542 is wide against 0.06, normal against a scale of 0.2.
  const docs = new Map([[STATE_PATH, { schema: 1, acs5: { vintage: 2024, complete: true }, cbp: { vintage: 2023 } }], ['area/acs/zcta/802.json', { geos: { '80202': { B25004_002: [310, 130], B25004_003: [60, 41], B25003_003: [6200, 410] } } }]]);
  const at = (scales) => areaFor({ zip: '80202' }, (p) => docs.get(p) ?? null, rules, metros, { now: '2026-12-10', scales }).measures.rentalVacancy;
  assert.equal(at({ rentalVacancy: 0.06 }).wide, true);
  assert.equal(at({ rentalVacancy: 0.2 }).wide, false);
  // A network failure's sentence never repeats the error's own message.
  const dir = makeDir();
  const boom = async () => { throw new Error(`socket closed MARKER-${KEY.slice(0, 8)}-XYZ`); };
  const r = await runArea({ dir, rules, metros, key: KEY, fetchImpl: boom, now: NOW, sleep: async () => {} });
  const all = [JSON.stringify(r), everything(dir)].join('\n');
  assert.ok(!all.includes('MARKER-') && !all.includes('socket closed'), 'the thrown message is nowhere');
  assert.equal(r.outcome, 'failed');
  assert.ok(r.errors.every((e) => /The request failed \(a network error\)/.test(e)));
});
