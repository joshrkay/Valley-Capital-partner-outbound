// The Denver pull (src/sources/denver.mjs) against a fake service (test/denver-fake.mjs): the decision gate (a throwing fetch is never touched without a recorded decision), the
// guards before any data request, keyset paging, the refusals, hostile responses, the spike, the file import, and that nothing about a deal can leave. Invented records only; no
// request to Denver or to any real host.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync, writeFileSync, mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { makeDir, put } from './kit.mjs';
import { fakeDenver, DECIDED } from './denver-fake.mjs';
import { parcelAttrs, permitAttrs, manyParcels, manyPermits, LICENCE, NOW } from './denver-kit.mjs';
import { loadDenverRules, denverDecision, STATE_PATH, NOT_DECIDED, ALLOWED_PARAM_KEYS, DOC_KEYS } from '../src/denver.mjs';
import { planDenver, fetchDenver, runDenver, spikeDenver, runImport, readImportFiles, TERMS_CHANGED, MOVED } from '../src/sources/denver.mjs';
import { readJsonl } from '../src/store.mjs';

const rules = loadDenverRules();
const sleep = async () => {};
const walk = (d) => (existsSync(d) ? readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; }) : []);
const everything = (dir) => walk(dir).map((f) => readFileSync(f, 'utf8')).join('\n');
const run = (dir, fake, o = {}) => runDenver({ dir, rules, config: DECIDED, fetchImpl: fake.fetchImpl, now: NOW, sleep, pullId: 'pull-1', ...o });
const captureConsole = async (fn) => {
  const saved = { log: console.log, error: console.error, warn: console.warn, info: console.info, debug: console.debug }; const seen = [];
  const out = process.stdout.write.bind(process.stdout);
  for (const k of Object.keys(saved)) console[k] = (...a) => seen.push(a.map(String).join(' '));
  try { return { result: await fn(), seen }; } finally { Object.assign(console, saved); void out; }
};

test('without a recorded decision a throwing fetch is never touched: not by the plan, the fetch, the run or the spike; absent, false, and enabled without the text all refuse', async () => {
  const real = globalThis.fetch;
  let touched = 0;
  globalThis.fetch = () => { touched += 1; throw new Error('the real network was used'); };
  const own = fakeDenver();
  try {
    for (const config of [undefined, {}, { place: { denver: { enabled: false } } }, { place: { denver: { enabled: true } } }, { place: { denver: { enabled: true, decided: 'yes' } } }, { place: { denver: { enabled: false, decided: DECIDED.place.denver.decided } } }]) {
      const tag = JSON.stringify(config);
      const r = await runDenver({ dir: makeDir(), rules, config, now: NOW, sleep });
      assert.deepEqual([r.outcome, r.action, r.reason, r.requests, r.errors], ['failed', 'refused', 'not_decided', 0, [NOT_DECIDED]], tag);
      await assert.rejects(planDenver({ rules, config, sleep }), (e) => e.message === NOT_DECIDED && e.reason === 'not_decided', tag);
      await assert.rejects(fetchDenver({ plan: { meta: {} }, rules, config, sleep }), (e) => e.message === NOT_DECIDED, tag);
      await assert.rejects(spikeDenver({ rules, config, sleep }), (e) => e.message === NOT_DECIDED, tag);
      for (const f of [(c) => runDenver({ dir: makeDir(), rules, config, fetchImpl: c, now: NOW, sleep }), (c) => planDenver({ rules, config, fetchImpl: c, sleep }).catch(() => null), (c) => spikeDenver({ rules, config, fetchImpl: c, sleep }).catch(() => null)]) await f(own.fetchImpl);
    }
    assert.equal(touched, 0, 'the global fetch');
    assert.equal(own.calls.length, 0, 'an injected fetch');
    // The shipped config.json records no decision.
    const shipped = JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
    const r = await runDenver({ dir: makeDir(), rules, config: shipped, now: NOW, sleep });
    assert.equal(r.reason, 'not_decided');
    assert.equal(touched, 0);
  } finally { globalThis.fetch = real; }
  assert.equal(NOT_DECIDED, "A principal has not recorded a decision on Denver's terms, so nothing was requested.");
});

test('a full pull: the guards first, keyset pages, shards then state, a quiet second run, and nothing about a deal in any request', async () => {
  const dir = makeDir();
  put(dir, 'deals/deal-0a1b2c3d4e.json', { id: 'deal-0a1b2c3d4e', property: { name: 'Zephyr Test Hotel', street: '4417 E Quillon Way', zip: { value: '80299' }, parcel: { value: '9000000000001' } } });
  const fake = fakeDenver();
  const r = await run(dir, fake);
  assert.deepEqual([r.outcome, r.action, r.errors], ['ok', 'pulled', []]);
  // 6 metadata and count requests, then pages (150 kept parcels, 900 permits: one page each at 2000), then the two layer re-reads.
  assert.deepEqual([fake.calls.length, r.requests], [6 + 2 + 2, 6 + 2 + 2]);
  const order = fake.calls.map((c) => (c.params.where && !c.params.returnCountOnly ? 'page' : c.params.returnCountOnly ? 'count' : /itemInfo/.test(c.path) ? 'item' : 'layer'));
  assert.deepEqual(order.slice(0, 6), ['item', 'layer', 'count', 'item', 'layer', 'count'], 'the guards come before any data request');
  assert.deepEqual(order.slice(6), ['page', 'page', 'layer', 'layer']);
  assert.ok(fake.calls.every((c) => c.method === 'GET' && c.host === 'services1.arcgis.com'));
  assert.ok(fake.calls.every((c) => Object.keys(c.params).every((k) => ALLOWED_PARAM_KEYS.includes(k))));
  assert.ok(fake.calls.every((c) => c.headers['user-agent'] === rules.userAgent));
  assert.ok(fake.dataCalls().every((c) => /^(1=1 AND OBJECTID > \d+|\(PROP_CLASS IN \('1220','1225','1250'\) OR PROP_CLASS LIKE '2%'\) AND OBJECTID > \d+)$/.test(c.params.where)));
  // No request holds anything about the planted deal.
  const urls = fake.calls.map((c) => c.url).join('\n');
  assert.doesNotMatch(urls, /Zephyr|Quillon|QUILLON|80299|4417|deal-0a1b|9000000000001/i);
  // Stored: every shard, the state naming the pull, counts and bytes; only allow-listed keys.
  const files = walk(join(dir, 'place/denver'));
  assert.equal(files.length, 129);
  const state = JSON.parse(readFileSync(join(dir, STATE_PATH), 'utf8'));
  assert.deepEqual([state.pullId, state.complete, state.layers.parcels.edited, state.counts.parcelsKept, state.documents], ['pull-1', true, '2026-12-09', 150, 129]);
  assert.ok(state.bytes > 100000 && state.bytes < rules.maxStoredBytes);
  for (const f of files) {
    const d = JSON.parse(readFileSync(f, 'utf8'));
    const kind = f.endsWith('state.json') ? 'state' : f.includes('/index/') ? 'index' : 'parcels';
    assert.ok(Object.keys(d).every((k) => DOC_KEYS[kind].includes(k)), f);
    if (kind !== 'state') assert.equal(d.pullId, 'pull-1');
  }
  assert.deepEqual(readJsonl(join(dir, 'sources/runs.jsonl')).map((l) => [l.source, l.outcome]), [['denver', 'ok']]);
  // Again: only the six guard requests.
  const again = fakeDenver();
  const q = await run(dir, again);
  assert.deepEqual([q.outcome, q.action, q.requests, again.dataCalls().length], ['quiet', 'quiet', 6, 0]);
  // A moved edit date pulls again; --force too.
  assert.equal((await run(dir, fakeDenver({ edit: Date.UTC(2026, 11, 10) }), { pullId: 'pull-2' })).action, 'pulled');
  assert.equal(JSON.parse(readFileSync(join(dir, STATE_PATH), 'utf8')).pullId, 'pull-2');
  assert.equal((await run(dir, fakeDenver({ edit: Date.UTC(2026, 11, 10) }), { force: true, pullId: 'pull-3' })).action, 'pulled');
});

test('keyset paging reads every page in order with the object id bound, and the rows read must match the count', async () => {
  const dir = makeDir();
  const fake = fakeDenver({ pageCap: 40 });
  const r = await run(dir, fake);
  assert.equal(r.outcome, 'ok');
  const bounds = fake.dataCalls().filter((c) => /PROP_CLASS/.test(c.params.where)).map((c) => Number(/OBJECTID > (\d+)/.exec(c.params.where)[1]));
  assert.ok(bounds.length > 3 && bounds[0] === 0 && bounds.every((b, i) => i === 0 || b > bounds[i - 1]), bounds.join());
  assert.ok(fake.dataCalls().every((c) => c.params.orderByFields === 'OBJECTID ASC' && c.params.returnGeometry === 'false'));
  assert.equal(r.counts.parcelsKept, 150);
  // A count that disagrees with the rows read is refused.
  const bad = await run(makeDir(), fakeDenver({ countOff: { parcels: 300 } }));
  assert.match(bad.errors[0], /gave 150 rows but its count said 300/);
});

test('the guards stop the pull before any data request: a changed item id or licence text; and a layer edited mid-pull is retried once, then refused', async () => {
  for (const o of [{ licence: LICENCE.replace('AS IS', 'AS-IS') }, { itemId: 'f'.repeat(32) }, { licence: `${LICENCE} ` }, { licence: '' }]) {
    const dir = makeDir(); const fake = fakeDenver(o);
    const r = await run(dir, fake);
    assert.deepEqual([r.outcome, r.reason, r.errors.length], ['failed', 'terms_changed', 1], JSON.stringify(Object.keys(o)));
    assert.equal(r.errors[0], TERMS_CHANGED);
    assert.equal(fake.dataCalls().length, 0, 'no data request');
    assert.deepEqual(walk(join(dir, 'place')), []);
  }
  // Edited once during the pull: the second attempt succeeds.
  let n = 0;
  const once = fakeDenver({ editAfter: (reads, key) => { n += 1; return n === 4 ? Date.UTC(2026, 11, 11) : Date.UTC(2026, 11, 9); } });
  const dirOnce = makeDir();
  assert.equal((await run(dirOnce, once)).outcome, 'ok');
  // Edited every time: refused, nothing stored.
  const dirTwice = makeDir();
  const always = fakeDenver({ editAfter: (reads) => Date.UTC(2026, 11, 9) + reads * 1000 });
  const r = await run(dirTwice, always);
  assert.deepEqual([r.outcome, r.errors], ['failed', [MOVED]]);
  assert.deepEqual(walk(join(dirTwice, 'place')), []);
});

test('an unexpected shape is refused and nothing is stored: an error in a 200, a repeated row, a retyped field, junk, a failing page, a redirect; no text of the response appears anywhere', async () => {
  const cases = { 'an error object in a 200': { errorIn200: true }, 'a repeated row id': { dupRow: true }, 'a retyped requested field': { retype: { APPRAISED_TOTAL_VALUE: 'esriFieldTypeString' } }, 'junk instead of JSON': { bodyJunk: true }, 'a failing page': { failStatus: 400 }, 'a redirect to another host': { redirectTo: 'https://example.test/steal' } };
  for (const [name, o] of Object.entries(cases)) {
    const dir = makeDir(); const fake = fakeDenver(o);
    const { result: r, seen } = await captureConsole(() => run(dir, fake));
    assert.equal(r.outcome, 'failed', name);
    assert.deepEqual(walk(join(dir, 'place')), [], `${name}: nothing stored`);
    const all = [JSON.stringify(r), everything(dir), ...seen].join('\n');
    assert.ok(!all.includes('SECRET MARKER') && !all.includes('example.test'), name);
    assert.deepEqual(seen, [], `${name}: nothing printed`);
    assert.ok(fake.calls.every((c) => c.host === 'services1.arcgis.com'), name);
  }
  // A shrink against the stored count.
  const dir = makeDir();
  await run(dir, fakeDenver());
  const smaller = fakeDenver({ parcels: manyParcels(300, { mixed: true }).slice(0, 120), permits: [] });
  const r = await run(dir, smaller, { force: true });
  assert.match(r.errors[0], /the parcel table shrank from 150 to 60/);
  assert.equal(JSON.parse(readFileSync(join(dir, STATE_PATH), 'utf8')).pullId, 'pull-1', 'the state was not advanced');
});

test('a hostile response: owner and contractor fields carried by every row, a street that is a phone number, markup in a label and a date in no known shape are never stored', async () => {
  const parcels = [parcelAttrs({ OBJECTID: 1, SITUS_STR_NAME: 'CALL 303-555-0100 NOW', D_CLASS_CN: '<b>Apartments</b>' }), parcelAttrs({ OBJECTID: 2, SCHEDNUM: '9000000000002', SITUS_ADDR_NBR: '10', SITUS_STR_NAME: 'SAMPLE' })];
  const permits = [permitAttrs({ OBJECTID: 1, SCHEDNUM: '9000000000002', DATE_CO_ISSUED: 'the thirty first of never', CLASS: 'Call me@example.test' })];
  const fake = fakeDenver({ parcels, permits, extraAttrs: { OWNER_NAME: 'JORDAN SAMPLE', OWNER_ADDRESS_LINE1: '1 OWNER WAY', CONTRACTOR_NAME: 'SAMPLE BUILDERS LLC', LEGAL_DESC: 'LOT 5 JORDAN', LOCATION: 'free text' } });
  const dir = makeDir();
  const r = await run(dir, fake);
  assert.equal(r.outcome, 'ok');
  const all = everything(dir) + JSON.stringify(r);
  assert.doesNotMatch(all, /JORDAN|OWNER|BUILDERS|LEGAL|free text|303-555|<b>|me@example|thirty first/);
  assert.match(all, /unreadable/);
  assert.ok(fake.dataCalls().every((c) => !/OWNER|CONTRACTOR|LEGAL|LOCATION|BID_AUTH/.test(c.params.outFields)), 'a hostile response does not change what is requested');
});

test('the cap: a pull that would store more than maxStoredBytes is refused with counts and stores nothing', async () => {
  const dir = makeDir();
  const r = await runDenver({ dir, rules: { ...rules, maxStoredBytes: 50000 }, config: DECIDED, fetchImpl: fakeDenver().fetchImpl, now: NOW, sleep, pullId: 'p' });
  assert.equal(r.outcome, 'failed');
  assert.match(r.errors[0], /would store \d+ bytes, over the cap of 50000/);
  assert.deepEqual(walk(join(dir, 'place')), []);
  assert.equal(readJsonl(join(dir, 'sources/runs.jsonl'))[0].outcome, 'failed');
});

test('nothing is printed in a run, a failed run or the spike, and the spike prints shapes only and writes nothing', async () => {
  const { seen: s1 } = await captureConsole(() => run(makeDir(), fakeDenver()));
  const { seen: s2 } = await captureConsole(() => run(makeDir(), fakeDenver({ failStatus: 400 })));
  const fake = fakeDenver();
  const { result: spike, seen: s3 } = await captureConsole(() => spikeDenver({ rules, config: DECIDED, fetchImpl: fake.fetchImpl, sleep }));
  assert.deepEqual([s1, s2, s3], [[], [], []]);
  assert.deepEqual([spike.outcome, spike.written, spike.requests], ['spike', 0, 6]);
  for (const key of ['parcels', 'permits']) {
    const s = spike.layers[key];
    assert.ok(s.fieldNames.every((n) => /^[A-Z][A-Z0-9_]{1,40}$/.test(n)) && s.fieldNames.includes('SCHEDNUM'));
    assert.ok(Number.isInteger(s.count) && s.sampled > 0 && s.sampled <= 50);
    assert.ok(Object.values(s.conform).every(Number.isInteger));
    assert.ok(Number.isInteger(s.years.min) && s.years.min >= 2000 && s.years.max <= 2100);
  }
  assert.equal(spike.layers.parcels.otherFieldNames, 7, 'the never-list fields are counted, not named');
  const text = JSON.stringify(spike);
  assert.doesNotMatch(text, /OWNER|CONTRACTOR|QUILLON|SAMPLE|Apartment|https?:/);
  assert.ok(fake.dataCalls().every((c) => c.params.resultRecordCount === '50'));
  assert.equal(spike.written, 0);
});

test('the file import is not behind the gate: it reads only allow-listed columns from a JSON response or a CSV, drops owner columns unread, skips what it does not know, and keeps the cap', () => {
  const real = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('the real network was used'); };
  try {
    const from = makeDir();
    const parcels = [parcelAttrs({ OBJECTID: 1 }), parcelAttrs({ OBJECTID: 2, SCHEDNUM: '9000000000002', SITUS_ADDR_NBR: '10', SITUS_STR_NAME: 'SAMPLE', PROP_CLASS: '1230' })];
    put(from, 'parcels.json', { features: parcels.map((a) => ({ attributes: { ...a, OWNER_NAME: 'JORDAN SAMPLE', OWNER_ADDRESS_LINE1: '1 OWNER WAY' } })) });
    const header = ['SCHEDNUM', 'PROP_CLASS', 'OWNER_NAME', 'SITUS_ADDR_NBR', 'SITUS_STR_NAME', 'COM_GROSS_AREA', 'SALE_DATE', 'OWNER_CITY'];
    const csv = [header.join(','), '9000000000003,1225,"SAMPLE, JORDAN",20,EXAMPLE,"12000",2019-05-04T00:00:00,ANYTOWN', '9000000000004,2212,"PAT EXAMPLE",30,ZEPHYR,not a number,5/4/2019,ANYTOWN'].join('\n');
    put(from, 'parcels2.csv', csv);
    put(from, 'permits.json', { features: [{ attributes: { PERMIT_NUM: 'A-1', DATE_ISSUED: Date.UTC(2026, 5, 1), CLASS: 'New Building', SCHEDNUM: '9000000000001', CONTRACTOR_NAME: 'SAMPLE BUILDERS LLC' } }] });
    put(from, 'readme.txt', 'not data');
    put(from, 'other.json', { hello: 'world' });
    const dir = makeDir();
    const r = runImport({ dir, fromDir: from, rules, now: NOW, pullId: 'file-1' });
    assert.deepEqual([r.outcome, r.action, r.files, r.skipped, r.counts.parcelsKept, r.counts.permitsStored], ['ok', 'import', 3, 2, 3, 1]);
    const all = everything(dir) + JSON.stringify(r);
    assert.doesNotMatch(all, /JORDAN|OWNER|BUILDERS|PAT EXAMPLE|ANYTOWN|hello/);
    assert.doesNotMatch(all, /not a number/, 'text that is not a number is never stored');
    assert.equal(JSON.parse(readFileSync(join(dir, STATE_PATH), 'utf8')).pullId, 'file-1');
    // No parcel file, or an empty folder: a plain failure, nothing stored.
    const empty = runImport({ dir: makeDir(), fromDir: makeDir(), rules, now: NOW });
    assert.deepEqual([empty.outcome, empty.written], ['failed', 0]);
    assert.match(empty.errors[0], /No parcel file was found/);
    assert.equal(runImport({ dir: makeDir(), fromDir: '/nonexistent-folder-for-the-test', rules, now: NOW }).errors[0], 'The folder could not be read.');
    // The cap applies to an import too.
    const big = makeDir();
    put(big, 'parcels.json', { features: manyParcels(400).map((attributes) => ({ attributes })) });
    const capped = runImport({ dir: makeDir(), fromDir: big, rules: { ...rules, maxStoredBytes: 60000 }, now: NOW });
    assert.equal(capped.outcome, 'failed');
    assert.match(capped.errors[0], /over the cap of 60000/);
    assert.equal(readImportFiles({ fromDir: from, rules }).parcels.length, 4);
  } finally { globalThis.fetch = real; }
});

test('each of the pull, the plan and the fetch is refused by the gate on its own, with the sentence and no request, whatever else is passed', async () => {
  const fake = fakeDenver();
  const planned = { meta: { parcels: { count: 1, edited: 1 }, permits: { count: 1, edited: 1 } } };
  for (const config of [undefined, { place: { denver: { enabled: true } } }, { place: { denver: { enabled: true, decided: "A principal's decision of 2027-99-99: yes" } } }, { place: { denver: { enabled: true, decided: "A principal's decision of 2026-12-10" } } },
    { place: { denver: { enabled: true, decided: "A principal's decision of 2027-01-05:" } } }, { place: { denver: { enabled: true, decided: "A principal's decision of 2027-01-05:    " } } }, { place: { denver: { enabled: true, decided: "A principal's decision of 2027-01-05: \n \t" } } }]) {
    const r = await runDenver({ dir: makeDir(), rules, config, fetchImpl: fake.fetchImpl, now: NOW, sleep, force: true });
    assert.deepEqual([r.outcome, r.requests, r.errors], ['failed', 0, [NOT_DECIDED]]);
    await assert.rejects(planDenver({ rules, config, fetchImpl: fake.fetchImpl, sleep, force: true }), (e) => e.message === NOT_DECIDED);
    await assert.rejects(fetchDenver({ plan: planned, rules, config, fetchImpl: fake.fetchImpl, sleep }), (e) => e.message === NOT_DECIDED);
    await assert.rejects(spikeDenver({ rules, config, fetchImpl: fake.fetchImpl, sleep }), (e) => e.message === NOT_DECIDED);
  }
  assert.equal(fake.calls.length, 0, 'no request from any of them');
  // A real calendar date and some text after it are required; a decision of that form opens the gate.
  const good = { place: { denver: { enabled: true, decided: "A principal's decision of 2026-12-10: the terms allow a polite weekly pull." } } };
  assert.equal(denverDecision(good).allowed, true);
  for (const bad of ["A principal's decision of 2027-99-99: yes", "A principal's decision of 2026-02-30: yes", "A principal's decision of 2026-12-10", "A principal's decision of 2026-12-10:  ", "A principal's decision of 2027-01-05:", "A principal's decision of 2027-01-05:   ", "A principal's decision of 26-12-10: yes", "a principal's decision of 2026-12-10: yes"]) assert.equal(denverDecision({ place: { denver: { enabled: true, decided: bad } } }).allowed, false, bad);
});

test('a page that does not advance refuses the pull with nothing stored; and a failed pull counts every request that was sent', async () => {
  const dir = makeDir();
  const fake = fakeDenver({ stuck: true, pageCap: 40 });
  const r = await run(dir, fake);
  assert.equal(r.outcome, 'failed');
  assert.match(r.errors[0], /the pages did not advance, so nothing was stored/);
  assert.deepEqual(walk(join(dir, 'place')), []);
  assert.ok(fake.dataCalls().length <= 3, `stopped at the second page, not at maxPages (${fake.dataCalls().length})`);
  assert.equal(r.requests, fake.calls.length, 'every request sent is counted, the page requests included');
  const f2 = fakeDenver({ failStatus: 400 });
  const r2 = await run(makeDir(), f2);
  assert.equal(r2.outcome, 'failed');
  assert.equal(r2.requests, f2.calls.length);
  assert.ok(r2.requests > 6);
});

test('the file import does not follow a symbolic link: it is skipped and counted', () => {
  const from = makeDir(), outside = makeDir();
  put(outside, 'parcels.json', { features: [{ attributes: parcelAttrs() }] });
  put(from, 'real.json', { features: [{ attributes: parcelAttrs({ OBJECTID: 5, SCHEDNUM: '9000000000005' }) }] });
  symlinkSync(join(outside, 'parcels.json'), join(from, 'linked.json'));
  const read = readImportFiles({ fromDir: from, rules });
  assert.deepEqual([read.files, read.symlinks, read.parcels.length], [1, 1, 1]);
  assert.equal(read.parcels[0].SCHEDNUM, '9000000000005', 'only the real file was read');
  const r = runImport({ dir: makeDir(), fromDir: from, rules, now: NOW });
  assert.equal(r.outcome, 'ok');
  assert.equal(r.counts.parcelsRead, 1);
});
