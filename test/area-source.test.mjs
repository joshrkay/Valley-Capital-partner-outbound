// The area pull (src/sources/area.mjs) against a fake Census (test/area-fake.mjs): only the injected fetch is ever used, a key rides on every request and is
// found nowhere in any output, a failing table stores nothing, and nothing about a deal can leave. Invented geographies only; no request to api.census.gov.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { makeDir, put } from './kit.mjs';
import { fakeCensus, KEY, respond } from './area-fake.mjs';
import { loadAreaRules, requestList, STATE_PATH } from '../src/area.mjs';
import { censusKey, planArea, fetchArea, storeArea, applyArea, runArea, spikeArea } from '../src/sources/area.mjs';
import { readJsonl } from '../src/store.mjs';
import { LOADS, withUnitOfWork, snapshotFromDir, applyPlanToDir } from '../src/uow.mjs';

const rules = loadAreaRules();
const metros = JSON.parse(readFileSync(new URL('../metros.json', import.meta.url), 'utf8')).metros;
const NOW = new Date('2026-12-12T10:00:00Z');
const slept = [];
const sleep = async (ms) => { slept.push(ms); };
const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
const everything = (dir) => walk(dir).map((f) => readFileSync(f, 'utf8')).join('\n');
const run = (dir, fake, extra = {}) => runArea({ dir, rules, metros, key: KEY, fetchImpl: fake.fetchImpl, now: NOW, sleep, ...extra });
const TOTAL = requestList(rules, metros).length;

test('the whole run uses only the injected fetch: a throwing global fetch is never touched', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('the real network was used'); };
  try {
    const dir = makeDir(); const fake = fakeCensus();
    const r = await run(dir, fake);
    assert.equal(r.outcome, 'ok');
    assert.ok(fake.calls.length > 0 && fake.calls.every((c) => c.host === 'api.census.gov'));
    // Not even a key given directly uses the real network: the env route fails before any request.
    await assert.rejects(Promise.resolve().then(() => censusKey({})), /No Census key/);
  } finally { globalThis.fetch = real; }
});

test('a run writes shards then state, and a second run with the same vintage sends only the two probes; --force pulls again', async () => {
  const dir = makeDir(); const fake = fakeCensus();
  const r = await run(dir, fake);
  assert.deepEqual([r.outcome, r.action, r.requests], ['ok', 'pulled', TOTAL]);
  assert.equal(TOTAL, 36);
  assert.equal(fake.dataCalls().length, 36);
  assert.equal(fake.probes().length, 2);
  const state = JSON.parse(readFileSync(join(dir, STATE_PATH), 'utf8'));
  assert.deepEqual([state.acs5.vintage, state.acs5.period, state.acs5.complete, state.cbp.vintage, state.cbp.complete, state.lastFailure], [2024, '2020-2024', true, 2023, true, null]);
  assert.deepEqual(state.acs5.next, { vintage: 2025, checkedOn: '2026-12-12', available: false });
  assert.ok(existsSync(join(dir, 'area/acs/zcta/787.json')) && existsSync(join(dir, 'area/cbp/county/48.json')) && existsSync(join(dir, 'area/acs/zcta/850.json')));
  assert.ok(!existsSync(join(dir, 'area/acs/zcta/100.json')), 'a New York ZIP is not stored');
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(dir, 'area/acs/county/48.json'), 'utf8')).geos).sort(), ['48021', '48055', '48209', '48453', '48491'], 'only the metros\' counties');
  const lines = readJsonl(join(dir, 'sources/runs.jsonl'));
  assert.deepEqual(lines.map((l) => [l.source, l.outcome]), [['area.acs5', 'ok'], ['area.cbp', 'ok']]);
  assert.deepEqual(lines[0].query, { table: 'acs5', vintage: 2024 }, 'the run log holds the table and vintage only');
  // Again: quiet.
  const fake2 = fakeCensus();
  const q = await run(dir, fake2);
  assert.deepEqual([q.outcome, q.action, q.requests], ['quiet', 'quiet', 0]);
  assert.equal(fake2.dataCalls().length, 0);
  assert.equal(fake2.probes().length, 2);
  // --force pulls again.
  const fake3 = fakeCensus();
  assert.equal((await run(dir, fake3, { force: true })).action, 'pulled');
  assert.equal(fake3.dataCalls().length, 36);
});

test('a key rides on every request, the probes included; a missing or malformed key fails before any request and is never echoed', async () => {
  const dir = makeDir(); const fake = fakeCensus();
  await run(dir, fake);
  assert.ok(fake.calls.length === 38 && fake.calls.every((c) => c.hasKey), 'every request carries the key');
  assert.ok(fake.probes().every((p) => p.hasKey), 'the next-vintage probes too');
  assert.ok(fake.calls.every((c) => new URL(c.url).searchParams.get('key') === KEY));
  // No key / a bad key: refused with a code, no request.
  for (const [env, reason] of [[{}, 'missing_census_key'], [{ CENSUS_API_KEY: '' }, 'missing_census_key'], [{ CENSUS_API_KEY: 'short' }, 'bad_census_key'], [{ CENSUS_API_KEY: 'has spaces and !! 0123456789abcdef' }, 'bad_census_key'], [{ CENSUS_API_KEY: 'x'.repeat(65) }, 'bad_census_key']]) {
    const f = fakeCensus();
    const r = await runArea({ dir: makeDir(), rules, metros, env, fetchImpl: f.fetchImpl, now: NOW, sleep });
    assert.deepEqual([r.outcome, r.reason, r.requests], ['failed', reason, 0], JSON.stringify(env));
    assert.equal(f.calls.length, 0, 'no request');
    assert.ok(!JSON.stringify(r).includes(env.CENSUS_API_KEY || '\u0000'), 'the key is not echoed');
  }
  assert.equal(censusKey({ CENSUS_API_KEY: ` ${KEY} ` }), KEY);
  // A key that the fake would refuse (none at all) shows the guard: calling without one fails at the server, not silently.
  const naked = fakeCensus();
  const res = await naked.fetchImpl('https://api.census.gov/data/2024/acs/acs5?get=B01003_001E&for=county:*');
  assert.equal(res.status, 400);
});

const captureConsole = async (fn) => {
  const saved = { log: console.log, error: console.error, warn: console.warn, info: console.info }; const seen = [];
  for (const k of Object.keys(saved)) console[k] = (...a) => seen.push(a.map(String).join(' '));
  try { return { result: await fn(), seen }; } finally { Object.assign(console, saved); }
};
test('a planted key value appears nowhere: not in the result, the run log, a stored document, the state, a thrown message or console output, on success or failure', async () => {
  const cases = {
    success: {},
    'a fetch that throws an error holding the full URL': { throwWithUrl: true, failAt: 2, failPath: '/acs/acs5' },
    'a 500 whose body echoes the URL': { failStatus: 500, echoUrl: true, failAt: 1, failPath: '/cbp' },
    'a 400 whose body echoes the URL': { failStatus: 400, echoUrl: true, failAt: 1, failPath: '/acs/acs5' },
    'a truncated body': { truncateAt: true, failAt: 1, failPath: '/acs/acs5' },
    'a redirect to another host that carries the key': { redirectTo: 'https://example.test/steal', failAt: 1, failPath: '/cbp' },
    'a body that is not JSON': { badBody: true, failAt: 2, failPath: '/acs/acs5' },
  };
  for (const [name, o] of Object.entries(cases)) {
    const dir = makeDir(); const fake = fakeCensus(o);
    const { result, seen } = await captureConsole(() => run(dir, fake, { sleep: async () => {} }));
    const all = [JSON.stringify(result), everything(dir), ...seen].join('\n');
    assert.ok(!all.includes(KEY) && !all.includes(encodeURIComponent(KEY)), `${name}: the key is somewhere`);
    assert.ok(!/key=[A-Za-z0-9]{8}/.test(all), `${name}: a key= text with a value`);
    if (name !== 'success') assert.equal(result.outcome, 'failed', name);
    assert.ok(!fake.calls.some((c) => c.host !== 'api.census.gov' && !/redirect/.test(name)), name);
    assert.ok(!fake.calls.some((c) => c.host === 'example.test'), `${name}: nothing was sent to another host`);
  }
});

test('a failure on the fourth request stores nothing for that table, leaves its state unadvanced and fails the run; the other table still completes', async () => {
  const dir = makeDir(); const fake = fakeCensus({ failStatus: 400, failAt: 4, failPath: '/acs/acs5' });
  const r = await run(dir, fake);
  assert.equal(r.outcome, 'failed');
  assert.match(r.errors.join(' '), /^acs5: .*HTTP 400 from https:\/\/api\.census\.gov\/data\/2024\/acs\/acs5$/, 'a plain status, no body text');
  assert.ok(!existsSync(join(dir, 'area/acs')), 'nothing stored for the failing table');
  assert.ok(existsSync(join(dir, 'area/cbp/county/48.json')), 'the other table completed');
  const st = JSON.parse(readFileSync(join(dir, STATE_PATH), 'utf8'));
  assert.deepEqual([st.acs5, st.cbp.complete, st.lastFailure], [null, true, { table: 'acs5', on: '2026-12-12' }]);
  assert.deepEqual(readJsonl(join(dir, 'sources/runs.jsonl')).map((l) => [l.source, l.outcome]), [['area.acs5', 'failed'], ['area.cbp', 'ok']]);
  // With both failing, no state is written at all except the failure note, and no documents.
  const dir2 = makeDir();
  const r2 = await run(dir2, fakeCensus({ failStatus: 400, failAt: 1, failPath: '/data/' }));
  assert.equal(r2.outcome, 'failed');
  assert.ok(!existsSync(join(dir2, 'area/acs')) && !existsSync(join(dir2, 'area/cbp')));
});

test('a table that shrinks, a metro county missing from its state\'s response, a mostly suppressed one, or a capped body is refused and stores nothing', async () => {
  // A shrinking table: a stored state that says there were far more rows.
  const dir = makeDir();
  put(dir, STATE_PATH, { schema: 1, acs5: { vintage: 2023, complete: true, rows: { zcta: 5000, county: 21 } }, cbp: null, lastFailure: null });
  const r = await run(dir, fakeCensus());
  assert.match(r.errors.join(' '), /acs5: .*shrank/);
  assert.ok(!existsSync(join(dir, 'area/acs')));
  assert.deepEqual(JSON.parse(readFileSync(join(dir, STATE_PATH), 'utf8')).acs5.vintage, 2023, 'not advanced');
  const r2 = await run(makeDir(), fakeCensus({ dropCounty: '48453' }));
  assert.match(r2.errors.join(' '), /county 48453 is missing/);
  const r3 = await run(makeDir(), fakeCensus({ suppressAll: true }));
  assert.match(r3.errors.join(' '), /mostly suppressed/);
  // A body larger than the cap is refused, not half read.
  const small = { ...rules, maxBytes: 300 };
  const r4 = await runArea({ dir: makeDir(), rules: small, metros, key: KEY, fetchImpl: fakeCensus().fetchImpl, now: NOW, sleep });
  assert.match(r4.errors.join(' '), /larger than the allowed 300 bytes/);
});

test('requests are spaced; 429 is retried after Retry-After; any other 4xx fails at once and no body text is kept', async () => {
  slept.length = 0;
  const fake = fakeCensus({ rateLimitFirst: true });
  const r = await run(makeDir(), fake);
  assert.equal(r.outcome, 'ok');
  assert.ok(slept.includes(3000), 'the Retry-After of 3 seconds was waited');
  assert.ok(fake.dataCalls().filter((c) => c.status === 429).length === 1 && fake.dataCalls().length === 37, 'one retry');
  assert.ok(slept.filter((ms) => ms > 0).length >= 30, 'calls are spaced at least minIntervalMs apart (the fake sleep records each wait)');
  assert.ok(slept.every((ms) => ms <= 30000));
  // A 4xx: no retry, no body text.
  const f2 = fakeCensus({ failStatus: 403, echoUrl: true, failAt: 1, failPath: '/acs/acs5' });
  const r2 = await run(makeDir(), f2);
  assert.equal(f2.dataCalls().filter((c) => c.url.includes('/acs/acs5')).length, 1, 'no retry');
  assert.ok(!r2.errors.join(' ').includes('Error for'), 'the body text is not kept');
});

test('the next-vintage probe reports "available" without pulling it while autoAdvance is false', async () => {
  const dir = makeDir();
  const fake = fakeCensus({ nextAvailable: true });
  const r = await run(dir, fake);
  assert.equal(r.outcome, 'ok');
  assert.ok(fake.dataCalls().every((c) => /\/2024\/acs\/acs5|\/2023\/cbp/.test(c.url)), 'only the current vintages are pulled');
  const st = JSON.parse(readFileSync(join(dir, STATE_PATH), 'utf8'));
  assert.deepEqual(st.acs5.next, { vintage: 2025, checkedOn: '2026-12-12', available: true });
  assert.ok(r.notes.some((n) => /newer acs5 vintage \(2025\) is published; it is not adopted automatically/.test(n)));
});

test('nothing about a deal can leave: the pull loads only the area lists, a deal in the data folder cannot be read there, and no URL holds a deal\'s value', async () => {
  const dir = makeDir();
  put(dir, 'deals/deal-0a1b2c3d4e.json', { id: 'deal-0a1b2c3d4e', property: { name: 'Zephyr Test Hotel', zip: { value: '78731' }, county: { value: '48453' }, street: '100 Example Street' } });
  const fake = fakeCensus();
  const uow = (prefixes, fn) => withUnitOfWork({ load: async (p) => snapshotFromDir(dir, p), flush: async (plan) => applyPlanToDir(plan, dir) }, prefixes, fn);
  const plan = (await uow(LOADS.areaState, (root) => planArea({ dir: root, rules, metros, key: KEY, fetchImpl: fake.fetchImpl, now: NOW, sleep }))).result;
  const f = await fetchArea({ plan, rules, metros, key: KEY, fetchImpl: fake.fetchImpl, sleep });
  assert.deepEqual(f.failures, {});
  const stored = (await uow(LOADS.area, (root) => storeArea({ dir: root, results: f.results, rules, metros, now: NOW.toISOString() }))).result;
  assert.ok(stored.written.length > 5);
  // Reading deals/ in either unit of work throws "was not loaded".
  await assert.rejects(uow(LOADS.areaState, (root) => readFileSync(join(root, 'deals/deal-0a1b2c3d4e.json'), 'utf8')), /was not loaded|ENOENT/);
  for (const c of fake.calls) for (const secret of ['78731', 'Zephyr', 'Example Street', 'deal-0a1b2c3d4e']) assert.ok(!c.url.includes(secret), `${secret} in a URL`);
  // The unit of work wrote only area/ documents (and the run line was appended, not a deal touched).
  assert.ok(stored.written.every((p) => p.startsWith('area/')));
  assert.equal(readFileSync(join(dir, 'deals/deal-0a1b2c3d4e.json'), 'utf8').includes('Zephyr Test Hotel'), true, 'the deal is untouched');
});

test('the spike prints shapes only: header names, row counts, flag letters and jam counts, and writes nothing', async () => {
  const dir = makeDir();
  const fake = fakeCensus();
  const r = await spikeArea({ rules, metros, key: KEY, fetchImpl: fake.fetchImpl, sleep });
  assert.equal(r.outcome, 'spike');
  assert.equal(r.requests, 4);
  assert.deepEqual(r.shapes.map((s) => s.request), ['acs5:county:08', 'acs5:zcta', 'cbp:county:00:08', 'cbp:zip:721']);
  const text = JSON.stringify(r);
  assert.ok(!text.includes(KEY));
  assert.ok(r.shapes[0].header.names.includes('B25064_001E') && r.shapes[0].header.otherNames === 0 && r.shapes[0].rows === 11 && r.shapes[3].flagLetters.EMP_F.includes('D'), JSON.stringify(r.shapes[3].flagLetters));
  for (const s of r.shapes) assert.deepEqual(Object.keys(s).sort(), ['capped', 'annotations', 'flagLetters', 'header', 'jamCounts', 'otherAnnotationValues', 'otherFlagValues', 'request', 'rows'].sort());
  assert.deepEqual(readdirSync(dir), [], 'nothing is written');
});

// A response that echoes the key in every place a response has text. Nothing textual from a body may be stored, returned, printed or logged unless it matches a
// strict pattern for what it is, so the key is found nowhere, for a normal run and for the spike.
const tamper = (base, where, mutate) => async (input, init) => {
  const r = await base(input, init);
  const url = String(input);
  if (!where(url)) return r;
  const json = JSON.parse(await r.text());
  mutate(json);
  return respond(200, json);
};
const addColumn = (name, value) => (json) => { json[0].push(name); for (const row of json.slice(1)) row.push(value); };
const setCell = (col, value) => (json) => { const i = json[0].indexOf(col); for (const row of json.slice(1)) row[i] = value; };
const ECHOES = {
  'a CBP flag cell': [(u) => u.includes('/cbp?') && u.includes('county'), setCell('EMP_F', KEY)],
  'a CBP estimate flag with key= text': [(u) => u.includes('/cbp?'), setCell('ESTAB_F', `key=${KEY}`)],
  'a CBP noise cell': [(u) => u.includes('/cbp?') && u.includes('county'), setCell('EMP_N', KEY)],
  'a header name that is the key': [(u) => u.includes('/acs/acs5?'), addColumn(KEY, 'x')],
  'a header name `key=<key>`': [(u) => u.includes('/acs/acs5?'), addColumn(`key=${KEY}`, 'x')],
  'a NAME column': [(u) => u.includes('/acs/acs5?'), addColumn('NAME', `Place ${KEY}`)],
  'an ACS data cell': [(u) => u.includes('/acs/acs5?'), setCell('B01003_001E', KEY)],
  'an ACS annotation cell': [(u) => u.includes('/acs/acs5?'), setCell('B25064_001EA', KEY)],
  'a geography cell': [(u) => u.includes('/acs/acs5?') && u.includes('county'), setCell('county', KEY)],
};
test('the key echoed by a response in a flag, a noise letter, a header name, a NAME cell, a data cell or a geography cell is in no stored document, state, result, log line or printed output, for a run and for the spike', async () => {
  for (const [name, [where, mutate]] of Object.entries(ECHOES)) {
    const dir = makeDir();
    const base = fakeCensus();
    const fetchImpl = tamper(base.fetchImpl, where, mutate);
    const { result, seen } = await captureConsole(() => runArea({ dir, rules, metros, key: KEY, fetchImpl, now: NOW, sleep: async () => {} }));
    const all = [JSON.stringify(result), everything(dir), ...seen].join('\n');
    assert.ok(!all.includes(KEY) && !all.includes(encodeURIComponent(KEY)) && !/key=[A-Za-z0-9]{6}/.test(all), `run: ${name}`);
    const spike = await spikeArea({ rules, metros, key: KEY, fetchImpl: tamper(fakeCensus().fetchImpl, where, mutate), sleep });
    const printed = JSON.stringify(spike);
    assert.ok(!printed.includes(KEY) && !printed.includes(encodeURIComponent(KEY)) && !/key=[A-Za-z0-9]{6}/.test(printed), `spike: ${name}`);
  }
  // A flag cell that is not one or two capitals is stored only as the word unreadable; a header name that does not match is only counted.
  const dir = makeDir();
  const r = await runArea({ dir, rules, metros, key: KEY, fetchImpl: tamper(fakeCensus().fetchImpl, (u) => u.includes('/cbp?') && u.includes('county'), setCell('EMP_F', 'a<script>')), now: NOW, sleep });
  assert.equal(r.outcome, 'ok');
  const cbp = JSON.parse(readFileSync(join(dir, 'area/cbp/county/48.json'), 'utf8'));
  assert.deepEqual(cbp.geos['48453']['00'].emp, [null, null, 'unreadable']);
  assert.ok(!JSON.stringify(cbp).includes('script'));
  const spike = await spikeArea({ rules, metros, key: KEY, fetchImpl: tamper(fakeCensus().fetchImpl, (u) => u.includes('/acs/acs5?'), addColumn('NAME with spaces!', 'x')), sleep });
  assert.equal(spike.shapes[0].header.otherNames, 1);
  assert.ok(!JSON.stringify(spike).includes('spaces'));
});

test('a key passed as an argument is held to the same test as the environment one: an empty or malformed key makes no request anywhere', async () => {
  for (const bad of ['', '   ', 'short', 'has spaces and !! 0123456789abcdef', 'x'.repeat(65), null === 1]) {
    const f = fakeCensus();
    const r = await runArea({ dir: makeDir(), rules, metros, key: bad, env: {}, fetchImpl: f.fetchImpl, now: NOW, sleep });
    assert.deepEqual([r.outcome, ['missing_census_key', 'bad_census_key'].includes(r.reason), r.requests], ['failed', true, 0], JSON.stringify(bad));
    assert.equal(f.calls.length, 0, `runArea with ${JSON.stringify(bad)}`);
    await assert.rejects(planArea({ dir: makeDir(), rules, metros, key: bad, fetchImpl: f.fetchImpl, now: NOW, sleep }), /Census key/);
    await assert.rejects(fetchArea({ plan: { tables: ['acs5'] }, rules, metros, key: bad, fetchImpl: f.fetchImpl, sleep }), /Census key/);
    await assert.rejects(spikeArea({ rules, metros, key: bad, fetchImpl: f.fetchImpl, sleep }), /Census key/);
    assert.throws(() => storeArea && applyArea({ dir: makeDir(), rules, metros, plan: { action: 'quiet', notes: [], probes: {}, state: null }, fetched: null, now: NOW, key: bad }), /Census key/);
    assert.equal(f.calls.length, 0);
  }
});
