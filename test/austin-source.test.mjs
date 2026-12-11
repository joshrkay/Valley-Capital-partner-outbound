// The Austin pull (src/sources/austin.mjs) against a fake service (test/austin-fake.mjs): the decision gate (a throwing fetch is never touched without a recorded decision), the guards
// before any data request, keyset paging, the refusals, hostile responses, the spike, the file import, and that nothing about a deal can leave. Invented records only; no request to
// the City or to any real host.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync, writeFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { makeDir, put } from './kit.mjs';
import { fakeAustin, DECIDED } from './austin-fake.mjs';
import { rowAttrs, manyRows, groupRow, NOW, MULTI } from './austin-kit.mjs';
import { buildDocuments, loadAustinRules, austinDecision, STATE_PATH, NOT_DECIDED, ALLOWED_PARAM_KEYS, DOC_KEYS } from '../src/austin.mjs';
import { planAustin, fetchAustin, runAustin, spikeAustin, runAustinImport, readImportFiles, TERMS_CHANGED, MOVED } from '../src/sources/austin.mjs';
import { readJsonl } from '../src/store.mjs';

const real = loadAustinRules();
const rules = { ...real, rowCountWindow: { min: 10, max: 100000 } };   // the fake is small; the shipped window is tested on its own
const sleep = async () => {};
const walk = (d) => (existsSync(d) ? readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; }) : []);
const everything = (dir) => walk(dir).map((f) => readFileSync(f, 'utf8')).join('\n');
const run = (dir, fake, o = {}) => runAustin({ dir, rules, config: DECIDED, fetchImpl: fake.fetchImpl, now: NOW, sleep, pullId: 'pull-1', ...o });
const captureConsole = async (fn) => {
  const saved = { log: console.log, error: console.error, warn: console.warn, info: console.info, debug: console.debug }; const seen = [];
  for (const k of Object.keys(saved)) console[k] = (...a) => seen.push(a.map(String).join(' '));
  try { return { result: await fn(), seen }; } finally { Object.assign(console, saved); }
};
const CONFIGS = [undefined, {}, { place: {} }, { place: { austin: { enabled: false } } }, { place: { austin: { enabled: true } } }, { place: { austin: { enabled: true, decided: 'yes' } } }, { place: { austin: { enabled: false, decided: DECIDED.place.austin.decided } } },
  { place: { austin: { enabled: true, decided: "A principal's decision of 2027-99-99: yes" } } }, { place: { austin: { enabled: true, decided: "A principal's decision of 2026-12-10" } } }, { place: { austin: { enabled: true, decided: "A principal's decision of 2027-01-05:" } } },
  { place: { austin: { enabled: true, decided: "A principal's decision of 2027-01-05:    " } } }, { place: { denver: DECIDED.place.austin } }];

test('without a recorded decision a throwing fetch is never touched: not by the plan, the fetch, the run or the spike; absent, false, and enabled without the text (or with nothing after the colon) all refuse', async () => {
  const realFetch = globalThis.fetch;
  let touched = 0;
  globalThis.fetch = () => { touched += 1; throw new Error('the real network was used'); };
  const own = fakeAustin();
  const saved = process.env.AUSTIN_ENABLED; process.env.AUSTIN_ENABLED = 'true';   // no environment variable opens the gate
  try {
    for (const config of CONFIGS) {
      const tag = JSON.stringify(config);
      const r = await runAustin({ dir: makeDir(), rules, config, now: NOW, sleep });
      assert.deepEqual([r.outcome, r.action, r.reason, r.requests, r.errors], ['failed', 'refused', 'not_decided', 0, [NOT_DECIDED]], tag);
      await assert.rejects(planAustin({ rules, config, now: NOW, sleep }), (e) => e.message === NOT_DECIDED && e.reason === 'not_decided', tag);
      await assert.rejects(fetchAustin({ plan: { meta: {}, year: 2016 }, rules, config, sleep }), (e) => e.message === NOT_DECIDED, tag);
      await assert.rejects(spikeAustin({ rules, config, now: NOW, sleep }), (e) => e.message === NOT_DECIDED, tag);
      for (const f of [(c) => runAustin({ dir: makeDir(), rules, config, fetchImpl: c, now: NOW, sleep, force: true }), (c) => planAustin({ rules, config, fetchImpl: c, now: NOW, sleep }).catch(() => null), (c) => spikeAustin({ rules, config, fetchImpl: c, now: NOW, sleep }).catch(() => null)]) await f(own.fetchImpl);
    }
    assert.equal(touched, 0, 'the global fetch');
    assert.equal(own.calls.length, 0, 'an injected fetch');
    const shipped = JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
    assert.equal(austinDecision(shipped).allowed, false);
    const r = await runAustin({ dir: makeDir(), rules, config: shipped, now: NOW, sleep });
    assert.equal(r.reason, 'not_decided');
    assert.equal(touched, 0);
  } finally { globalThis.fetch = realFetch; if (saved === undefined) delete process.env.AUSTIN_ENABLED; else process.env.AUSTIN_ENABLED = saved; }
  assert.equal(NOT_DECIDED, "A principal has not recorded a decision on Austin's terms, so nothing was requested.");
  assert.equal(austinDecision(DECIDED).allowed, true);
});

test('a full pull: the guards first, keyset pages, the three grouped answers, shards then state, a quiet second run, and nothing about a deal in any request', async () => {
  const dir = makeDir();
  put(dir, 'deals/deal-0a1b2c3d4e.json', { id: 'deal-0a1b2c3d4e', property: { name: 'Zephyr Test Hotel', street: '4417 E Quillon Way', zip: { value: '78701' }, county: { value: '48453' } } });
  const fake = fakeAustin();
  const r = await run(dir, fake);
  assert.deepEqual([r.outcome, r.action, r.errors], ['ok', 'pulled', []]);
  // 5 guard requests, one page (the rows kept fit one), 3 grouped answers, the metadata again.
  assert.deepEqual([fake.calls.length, r.requests], [10, 10]);
  assert.deepEqual(fake.calls.map((c) => c.kind ?? 'meta'), ['meta', 'count:all', 'count:permits', 'latest', 'classes', 'page', 'supply', 'excluded', 'zipmix', 'meta'], 'the guards come before any data request');
  assert.ok(fake.calls.every((c) => c.method === 'GET' && c.host === 'data.austintexas.gov'));
  assert.ok(fake.calls.every((c) => Object.keys(c.params).every((k) => ALLOWED_PARAM_KEYS.includes(k))));
  assert.ok(fake.calls.every((c) => c.headers['user-agent'] === 'Public-data research client'));
  assert.ok(fake.calls.every((c) => !/\+/.test(c.raw) && !/ /.test(c.raw)), 'spaces are %20');
  // The fields asked for, over every request, are exactly the allow-list.
  const asked = new Set(fake.calls.flatMap((c) => (c.params.$select ?? '').split(',')).map((x) => x.replace(/^(?:count|sum|max)\(|\)?( as \w+)?$/g, '')).filter((x) => x && x !== '*'));
  assert.ok([...asked].every((f) => real.fields.includes(f) || ['n', 'u', 's', 'latest'].includes(f)), [...asked].join());
  assert.deepEqual(fake.calls.find((c) => c.kind === 'page').params.$select.split(','), real.pageFields);
  for (const c of fake.calls) for (const v of Object.values(c.params)) for (const f of real.neverFields) assert.ok(!new RegExp(`\\b${f}\\b`, 'i').test(v), `${c.kind} names ${f}`);
  // No request holds anything about the planted deal.
  assert.doesNotMatch(fake.calls.map((c) => c.url).join('\n'), /Zephyr|Quillon|QUILLON|78701|4417|deal-0a1b|48453/i.source ? /Zephyr|Quillon|QUILLON|4417|deal-0a1b|48453/i : /x/);
  // Stored: every shard, the state naming the pull, counts and bytes; only allow-listed keys.
  const files = walk(join(dir, 'place/austin'));
  assert.equal(files.length, 66);
  const state = JSON.parse(readFileSync(join(dir, STATE_PATH), 'utf8'));
  assert.deepEqual([state.pullId, state.complete, state.dataEdited, state.parts, state.documents, state.fromYear], ['pull-1', true, '2026-12-09T13:08:58Z', { permits: true, supply: true }, 66, 2016]);
  assert.equal(state.counts.permitsStored, 300);
  assert.ok(state.bytes > 20000 && state.bytes < rules.maxStoredBytes);
  for (const f of files) {
    const d = JSON.parse(readFileSync(f, 'utf8'));
    const kind = f.endsWith('state.json') ? 'state' : f.includes('/supply/') ? 'supply' : 'permits';
    assert.ok(Object.keys(d).every((k) => DOC_KEYS[kind].includes(k)), f);
    if (kind !== 'state') assert.equal(d.pullId, 'pull-1');
  }
  assert.deepEqual(readJsonl(join(dir, 'sources/runs.jsonl')).map((l) => [l.source, l.outcome]), [['austin', 'ok']]);
  // Again: only the five guard requests.
  const again = fakeAustin();
  const q = await run(dir, again);
  assert.deepEqual([q.outcome, q.action, q.requests, again.dataCalls().length], ['quiet', 'quiet', 5, 0]);
  // A moved update time pulls again; --force too; a new year pulls again.
  assert.equal((await run(dir, fakeAustin({ edit: 1796900000 }), { pullId: 'pull-2' })).action, 'pulled');
  assert.equal(JSON.parse(readFileSync(join(dir, STATE_PATH), 'utf8')).pullId, 'pull-2');
  assert.equal((await run(dir, fakeAustin({ edit: 1796900000 }), { force: true, pullId: 'pull-3' })).action, 'pulled');
  assert.equal((await run(dir, fakeAustin({ edit: 1796900000 }), { now: new Date('2027-01-03T10:00:00Z'), pullId: 'pull-4' })).action, 'pulled', 'a new calendar year changes the first year kept');
});

test('two runs on different data folders, one holding deals, make exactly the same requests', async () => {
  const a = makeDir(), b = makeDir();
  put(b, 'deals/deal-0a1b2c3d4e.json', { id: 'deal-0a1b2c3d4e', property: { name: 'Zephyr Test Hotel', street: '88 Sample St', zip: { value: '78702' }, county: { value: '48491' } }, income: { note: 'MARKER-5551' } });
  const fa = fakeAustin(), fb = fakeAustin();
  await run(a, fa); await run(b, fb);
  assert.deepEqual(fa.calls.map((c) => c.url), fb.calls.map((c) => c.url));
  assert.doesNotMatch(fb.calls.map((c) => c.url).join('\n'), /MARKER|Zephyr|SAMPLE|Sample/);
  const text = readFileSync(new URL('../src/sources/austin.mjs', import.meta.url), 'utf8');
  const imports = [...text.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
  assert.ok(imports.every((i) => /^(node:(fs|path|crypto)|\.\/http\.mjs|\.\/runlog\.mjs|\.\.\/store\.mjs|\.\/place\.mjs|\.\.\/austin\.mjs)$/.test(i)), imports.join());
  assert.ok(imports.every((i) => !/deal|uow/i.test(i)));
});

test('keyset paging reads every page in order with the project id bound, and the rows read must match the count', async () => {
  const dir = makeDir();
  const small = { ...rules, pageSize: 40 };
  const fake = fakeAustin({ rules: small });
  const r = await run(dir, fake, { rules: small });
  assert.equal(r.outcome, 'ok');
  const pages = fake.calls.filter((c) => c.kind === 'page');
  const bounds = pages.map((c) => Number(/project_id > (\d+)/.exec(c.params.$where)[1]));
  assert.ok(bounds.length === 8 && bounds[0] === 0 && bounds.every((b, i) => i === 0 || b > bounds[i - 1]), bounds.join());
  assert.ok(pages.every((c) => c.params.$order === 'project_id ASC' && c.params.$limit === '40'));
  assert.equal(r.counts.permitsStored, 300);
  const bad = await run(makeDir(), fakeAustin({ countOff: 400 }));
  assert.match(bad.errors[0], /gave 300 rows but its count said 400/);
});

test('the guards stop the pull before any data request: a changed id, licence or description text, a count outside the window, a renamed class; and a dataset edited mid-pull is retried once, then refused', async () => {
  const real0 = (await import('./austin-kit.mjs')).LICENCE_DESCRIPTION;
  for (const o of [{ description: real0.replace('informational', 'official') }, { id: 'abcd-efgh' }, { description: `${real0} ` }, { description: '' }]) {
    const dir = makeDir(); const fake = fakeAustin(o);
    const r = await run(dir, fake);
    assert.deepEqual([r.outcome, r.reason, r.errors], ['failed', 'terms_changed', [TERMS_CHANGED]], JSON.stringify(Object.keys(o)));
    assert.deepEqual(fake.calls.map((c) => c.kind ?? 'meta'), ['meta'], 'nothing beyond the metadata');
    assert.deepEqual(walk(join(dir, 'place')), []);
  }
  // The shipped window of 20,000 to 120,000 refuses a small table.
  const dir = makeDir(); const fake = fakeAustin();
  const w = await runAustin({ dir, rules: real, config: DECIDED, fetchImpl: fake.fetchImpl, now: NOW, sleep, pullId: 'p' });
  assert.deepEqual([w.outcome, w.reason, w.errors], ['failed', 'count_window', ['The permit count (300) is outside the expected window of 20000 to 120000, so nothing was pulled.']]);
  assert.equal(fake.dataCalls().length, 0);
  // A class the supply figures count is gone.
  const f2 = fakeAustin({ dropClass: MULTI });
  const c = await run(makeDir(), f2);
  assert.deepEqual([c.outcome, c.reason], ['failed', 'unexpected_shape']);
  assert.match(c.errors[0], /^classes: 1 permit class\(es\) the supply figures count were not found/);
  assert.equal(f2.dataCalls().length, 0);
  // Edited once during the pull: the second attempt succeeds. Edited every time: refused, nothing stored.
  const once = fakeAustin({ editAfter: (reads) => (reads === 2 ? 1796900000 : 1796821738) });
  assert.equal((await run(makeDir(), once)).outcome, 'ok');
  const dirTwice = makeDir();
  const always = fakeAustin({ editAfter: (reads) => 1796821738 + reads * 100 });
  const r = await run(dirTwice, always);
  assert.deepEqual([r.outcome, r.errors], ['failed', [MOVED]]);
  assert.deepEqual(walk(join(dirTwice, 'place')), []);
});

test('an unexpected shape is refused and nothing is stored: an error in a 200, a repeated row, a retyped field, junk, a failing page, a redirect, a grouped answer as long as its limit; no text of the response appears anywhere', async () => {
  const cases = { 'an error object in a 200': { errorIn200: true }, 'a repeated project id': { dupRow: true }, 'a retyped requested field': { retype: { total_job_valuation: 'text' } }, 'junk instead of JSON': { bodyJunk: true }, 'a failing page': { failStatus: 400 },
    'a redirect to another host': { redirectTo: 'https://example.test/x' }, 'a grouped answer as long as its limit': { tooLong: true }, 'a service that ignores the bound': { stuck: true, pageCap: 40 } };
  for (const [name, o] of Object.entries(cases)) {
    const dir = makeDir(); const fake = fakeAustin(o);
    const { result: r, seen } = await captureConsole(() => run(dir, fake));
    assert.equal(r.outcome, 'failed', name);
    assert.deepEqual(walk(join(dir, 'place')), [], `${name}: nothing stored`);
    const all = [JSON.stringify(r), everything(dir), ...seen].join('\n');
    assert.ok(!all.includes('SECRET MARKER') && !all.includes('example.test') && !all.includes('maintenance'), name);
    assert.deepEqual(seen, [], `${name}: nothing printed`);
    assert.ok(fake.calls.every((c) => c.host === 'data.austintexas.gov'), name);
    assert.equal(r.requests, fake.calls.length, `${name}: every request sent is counted`);
  }
  // A shrink against the stored count.
  const dir = makeDir();
  await run(dir, fakeAustin());
  const r = await run(dir, fakeAustin({ rows: manyRows(300).slice(0, 200), edit: 1796900000 }));
  assert.match(r.errors[0], /the permit table shrank from 300 to 200/);
  assert.equal(JSON.parse(readFileSync(join(dir, STATE_PATH), 'utf8')).pullId, 'pull-1', 'the state was not advanced');
});

test('a hostile response: people, free-text and coordinate fields on every row, names planted in the metadata, an address that is a phone number and a permit number that is an email are never stored, logged or printed', async () => {
  const rows = manyRows(120).map((r, i) => ({ ...r, ...(i === 3 ? { original_address1: 'CALL 512-555-0100 NOW' } : {}), ...(i === 4 ? { permit_number: 'pat@example.test' } : {}) }));
  const fake = fakeAustin({ rows, extraAttrs: { contractor_full_name: 'JORDAN SAMPLE', contractor_company_name: 'SAMPLE BUILDERS LLC', applicant_full_name: 'PAT EXAMPLE', applicant_org: 'EXAMPLE HOLDINGS', description: 'tenant PAT EXAMPLE', legal_description: 'LOT 5 JORDAN', permit_location: 'PAT EXAMPLE CAFE',
    tcad_id: '9000012', latitude: '30.12', longitude: '-97.1', location: 'free text', link: 'https://example.test/x' } });
  const dir = makeDir();
  const { result: r, seen } = await captureConsole(() => run(dir, fake));
  assert.equal(r.outcome, 'ok');
  assert.deepEqual([r.counts.permitsDropped.address, r.counts.permitsDropped.number], [1, 1]);
  const all = everything(dir) + JSON.stringify(r) + seen.join('\n') + JSON.stringify(readJsonl(join(dir, 'sources/runs.jsonl')));
  assert.doesNotMatch(all, /JORDAN|SAMPLE BUILDERS|PAT EXAMPLE|EXAMPLE HOLDINGS|tenant|LOT 5|9000012|30\.12|-97\.1|free text|512-555|pat@example|PLANTED|CAFE/);
  assert.deepEqual(seen, []);
  assert.ok(fake.calls.every((c) => !/contractor|applicant|description|legal|permit_location|tcad|latitude|longitude|location|link\b/i.test(Object.values(c.params).join(' '))), 'a hostile response does not change what is requested');
  // The same names planted in the metadata alone, with a clean table.
  const meta = fakeAustin({ plantedNames: { top: [{ item: 'JORDAN PLANTED SECOND', count: '3' }] } });
  const d2 = makeDir();
  const m = await run(d2, meta);
  assert.equal(m.outcome, 'ok');
  assert.doesNotMatch(everything(d2) + JSON.stringify(m), /PLANTED|JORDAN|PAT EXAMPLE/);
});

test('a parse reason over its share refuses the pull with counts and nothing is stored', async () => {
  const dir = makeDir();
  const rows = manyRows(300).map((r, i) => (i < 10 ? { ...r, permit_number: 'garbled' } : r));
  const r = await run(dir, fakeAustin({ rows }));
  assert.equal(r.outcome, 'failed');
  assert.equal(r.errors[0], '10 of 300 permits (3.3 percent) were dropped for an unreadable permit number, over the limit of 2 percent');
  assert.deepEqual(walk(join(dir, 'place')), []);
  assert.equal(readJsonl(join(dir, 'sources/runs.jsonl'))[0].outcome, 'failed');
});

test('the cap: a pull that would store more than maxStoredBytes is refused with counts and stores nothing', async () => {
  const dir = makeDir();
  const r = await runAustin({ dir, rules: { ...rules, maxStoredBytes: 30000 }, config: DECIDED, fetchImpl: fakeAustin().fetchImpl, now: NOW, sleep, pullId: 'p' });
  assert.equal(r.outcome, 'failed');
  assert.match(r.errors[0], /would store \d+ bytes, over the cap of 30000; if this is a first pull, raise maxStoredBytes/);
  assert.deepEqual(walk(join(dir, 'place')), []);
});

test('nothing is printed in a run, a failed run or the spike, and the spike prints shapes only and writes nothing', async () => {
  const { seen: s1 } = await captureConsole(() => run(makeDir(), fakeAustin()));
  const { seen: s2 } = await captureConsole(() => run(makeDir(), fakeAustin({ failStatus: 400 })));
  const fake = fakeAustin({ extraAttrs: { contractor_full_name: 'JORDAN SAMPLE' } });
  const dir = makeDir();
  const { result: spike, seen: s3 } = await captureConsole(() => spikeAustin({ rules, config: DECIDED, now: NOW, fetchImpl: fake.fetchImpl, sleep }));
  assert.deepEqual([s1, s2, s3], [[], [], []]);
  assert.deepEqual([spike.outcome, spike.written, spike.requests, spike.metaOk], ['spike', 0, 5, true]);
  assert.deepEqual(fake.calls.map((c) => c.kind ?? 'meta'), ['meta', 'count:permits', 'latest', 'page', 'supply']);
  assert.ok(Number.isInteger(spike.count) && spike.sampled === 50 && spike.latest === 2026);
  assert.deepEqual(spike.fieldNames, real.pageFields);
  assert.equal(spike.otherFieldNames, 1, 'a field the service returned that was not asked for is counted, not named');
  assert.ok(Object.values(spike.conform).every(Number.isInteger) && spike.conform.permitNumber === 50 && spike.conform.zip5 === 50);
  assert.ok(spike.years.min >= 2016 && spike.years.max <= 2026);
  assert.deepEqual([typeof spike.supply.cut, Number.isInteger(spike.supply.groups)], ['boolean', true]);
  assert.doesNotMatch(JSON.stringify(spike), /JORDAN|contractor|QUILLON|SAMPLE|https?:|PLANTED/);
  assert.ok(fake.calls.filter((c) => c.kind === 'page').every((c) => c.params.$limit === '50'));
  assert.deepEqual(walk(dir), []);
});

test('the file import is not behind the gate: it reads only allow-listed columns from JSON or CSV, drops the rest unread, skips what it does not know, and keeps the caps', () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('the real network was used'); };
  try {
    const from = makeDir();
    put(from, 'permits.json', manyRows(60).map((r) => ({ ...r, contractor_full_name: 'JORDAN SAMPLE', applicant_org: 'SAMPLE HOLDINGS', description: 'tenant PAT EXAMPLE', tcad_id: '9000012', latitude: '30.1' })));
    const header = ['permit_number', 'permittype', 'permit_class_mapped', 'permit_class', 'work_class', 'issue_date', 'calendar_year_issued', 'original_address1', 'original_zip', 'contractor_full_name', 'total_new_add_sqft'];
    put(from, 'more.csv', [header.join(','), '9500-000001 BP,BP,Commercial,"C- 105 Five or More Family Bldgs",New,2025-03-04T00:00:00.000,2025,"20 SAMPLE ST",78701,"JORDAN, SAMPLE",40000', '9500-000002 BP,BP,Commercial,C-1000 Commercial Remodel,Remodel,2025-03-05T00:00:00.000,2025,"21 EXAMPLE ST",78702,PAT EXAMPLE,not a number'].join('\n'));
    put(from, 'supply.json', [groupRow('78701', 2025, MULTI, 3, 300, 280000)]);
    put(from, 'mix.json', [{ original_zip: '78701', jurisdiction: 'AUSTIN FULL PURPOSE', n: '20', contractor: 'x' }]);
    put(from, 'excluded.json', [{ original_zip: '78701', calendar_year_issued: '2025', n: '1' }]);
    put(from, 'readme.txt', 'not data');
    put(from, 'other.json', { hello: 'world' });
    const dir = makeDir();
    const r = runAustinImport({ dir, fromDir: from, rules, now: NOW, pullId: 'file-1' });
    assert.deepEqual([r.outcome, r.action, r.files, r.skipped, r.counts.permitsStored], ['ok', 'import', 5, 2, 62]);
    const all = everything(dir) + JSON.stringify(r);
    assert.doesNotMatch(all, /JORDAN|SAMPLE HOLDINGS|PAT EXAMPLE|tenant|9000012|30\.1|hello|not a number/);
    const state = JSON.parse(readFileSync(join(dir, STATE_PATH), 'utf8'));
    assert.deepEqual([state.pullId, state.parts], ['file-1', { permits: true, supply: true }]);
    assert.match(state.latestIssue, /^2026-\d{2}-\d{2}$/);
    // Permits alone leave the supply part unloaded, and the state says so.
    const alone = makeDir(); put(alone, 'permits.json', manyRows(40));
    const d2 = makeDir();
    const r2 = runAustinImport({ dir: d2, fromDir: alone, rules, now: NOW });
    assert.equal(r2.outcome, 'ok');
    assert.deepEqual(JSON.parse(readFileSync(join(d2, STATE_PATH), 'utf8')).parts, { permits: true, supply: false });
    // No permit file, or an empty folder: a plain failure, nothing stored.
    const empty = runAustinImport({ dir: makeDir(), fromDir: makeDir(), rules, now: NOW });
    assert.deepEqual([empty.outcome, empty.written], ['failed', 0]);
    assert.match(empty.errors[0], /No permit file was found/);
    assert.equal(runAustinImport({ dir: makeDir(), fromDir: '/nonexistent-folder-for-the-test', rules, now: NOW }).errors[0], 'The folder could not be read.');
    // The cap applies to an import too.
    const capped = runAustinImport({ dir: makeDir(), fromDir: alone, rules: { ...rules, maxStoredBytes: 20000 }, now: NOW });
    assert.equal(capped.outcome, 'failed');
    assert.match(capped.errors[0], /over the cap of 20000/);
  } finally { globalThis.fetch = realFetch; }
});

test('the file import skips a file over its size cap and a symbolic link, and counts them', () => {
  const from = makeDir(), outside = makeDir();
  put(outside, 'permits.json', manyRows(5));
  put(from, 'real.json', manyRows(5));
  symlinkSync(join(outside, 'permits.json'), join(from, 'linked.json'));
  writeFileSync(join(from, 'huge.json'), JSON.stringify(manyRows(50)));   // larger than the cap set below
  const small = { ...rules, importMaxBytes: 5000 };
  const read = readImportFiles({ fromDir: from, rules: small });
  assert.deepEqual([read.files, read.symlinks, read.permits.length], [1, 1, 5], 'only the real file was read');
  assert.equal(read.skipped, 2, 'the link and the file over the cap');
  const r = runAustinImport({ dir: makeDir(), fromDir: from, rules: small, now: NOW });
  assert.equal(r.outcome, 'ok');
  assert.equal(r.counts.permitsRead, 5);
  assert.ok(rowAttrs().project_id);
});

test('the import reads a year sent as a number, and a file over the size cap gives the size reason, not "no permit file"', () => {
  const from = makeDir();
  put(from, 'permits.json', manyRows(30).map((r) => ({ ...r, calendar_year_issued: Number(r.calendar_year_issued) })));
  const ok = runAustinImport({ dir: makeDir(), fromDir: from, rules, now: NOW });
  assert.deepEqual([ok.outcome, ok.counts.permitsStored], ['ok', 30]);
  const big = makeDir();
  writeFileSync(join(big, 'all.json'), JSON.stringify(manyRows(40)));
  const r = runAustinImport({ dir: makeDir(), fromDir: big, rules: { ...rules, importMaxBytes: 1000 }, now: NOW });
  assert.equal(r.outcome, 'failed');
  assert.equal(r.errors[0], '1 file(s) in the folder are larger than the allowed 1000 bytes and were skipped without being opened; filter the download to the building permits you need first.');
});

test('a page whose first id is not above the previous page\'s last id is refused, with nothing stored', async () => {
  const small = { ...rules, pageSize: 40 };
  const dir = makeDir();
  const fake = fakeAustin({ rules: small, overlap: true });
  const r = await runAustin({ dir, rules: small, config: DECIDED, fetchImpl: fake.fetchImpl, now: NOW, sleep, pullId: 'p' });
  assert.equal(r.outcome, 'failed');
  assert.match(r.errors[0], /^permits: a row has a project id that is not a whole number, or repeats, or is out of order, so nothing was stored\.$/);
  assert.deepEqual(walk(join(dir, 'place')), []);
});

test('a grouped answer that sends the same ZIP once as a number and once as text in the same year is a repeated group', () => {
  const g = (zip) => ({ original_zip: zip, calendar_year_issued: '2025', permit_class: MULTI, n: '3', u: '30' });
  const mixed = [{ original_zip: '78701', jurisdiction: 'AUSTIN FULL PURPOSE', n: '4' }];
  const b = buildDocuments({ permits: null, supply: [g('78701'), g(78701)], excluded: [], zipmix: mixed, rules, pullId: 'p', now: NOW });
  assert.equal(b.ok, false);
  assert.match(b.problems[0], /repeated a group/);
  const c = buildDocuments({ permits: null, supply: [g('78701')], excluded: [], zipmix: [...mixed, { original_zip: 78701, jurisdiction: 'austin full  purpose', n: '1' }], rules, pullId: 'p', now: NOW });
  assert.equal(c.ok, false);
});

test('the spike counts, without any text of a row, the sample rows the address reader would drop and why', async () => {
  const rows = manyRows(60).map((r, i) => (i < 6 ? { ...r, original_address1: i < 3 ? 'ACME PLUMBING LLC' : '100 RANCH ROAD' } : r));
  const fake = fakeAustin({ rows });
  const spike = await spikeAustin({ rules, config: DECIDED, now: NOW, fetchImpl: fake.fetchImpl, sleep, sample: 60 });
  assert.deepEqual(spike.wouldDrop, { filter: 0, number: 0, date: 0, address: 6, window: 0 });
  assert.ok(spike.conform.addressParsed <= 54);
  assert.doesNotMatch(JSON.stringify(spike), /ACME|PLUMBING|RANCH/);
});

test('the supply group key is normalised: a year sent once as a number and once as text is a repeated group, and so is a ZIP; the build is refused and stores nothing', () => {
  const g = (zip, year) => ({ original_zip: zip, calendar_year_issued: year, permit_class: MULTI, n: '3', u: '30', uc: '3' });
  const mixed = [{ original_zip: '78701', jurisdiction: 'AUSTIN FULL PURPOSE', n: '4' }];
  for (const [a, b] of [[g('78701', '2025'), g('78701', 2025)], [g('78701', '2025'), g(78701, '2025')], [g('78701', 2025), g(78701, '2025')]]) {
    const r = buildDocuments({ permits: null, supply: [a, b], excluded: [], zipmix: mixed, rules, pullId: 'p', now: NOW });
    assert.equal(r.ok, false);
    assert.match(r.problems[0], /^a grouped answer from the City repeated a group, so nothing was stored$/);
    assert.equal(r.docs, undefined);
  }
  assert.equal(buildDocuments({ permits: null, supply: [g('78701', '2025'), g('78701', '2024')], excluded: [], zipmix: mixed, rules, pullId: 'p', now: NOW }).ok, true, 'two years are two groups');
});

test('the spike uses the rules it is passed, not the repository\'s file: rules that differ give different counts', async () => {
  const rows = manyRows(60).map((r, i) => (i < 8 ? { ...r, original_address1: `${100 + i} QUILLON WAY` } : r));
  const strict = { ...rules, streetName: { ...rules.streetName, businessWords: [...rules.streetName.businessWords, 'QUILLON'] } };
  const run1 = await spikeAustin({ rules, config: DECIDED, now: NOW, fetchImpl: fakeAustin({ rows }).fetchImpl, sleep, sample: 60 });
  const run2 = await spikeAustin({ rules: strict, config: DECIDED, now: NOW, fetchImpl: fakeAustin({ rows, rules: strict }).fetchImpl, sleep, sample: 60 });
  assert.equal(run1.wouldDrop.address, 0);
  const quillon = rows.filter((r) => /\bQUILLON\b/.test(r.original_address1)).length;
  assert.ok(quillon >= 8);
  assert.ok(run2.wouldDrop.address >= 8 && run2.wouldDrop.address <= quillon);
  assert.equal(run1.conform.addressParsed - run2.conform.addressParsed, quillon);
});

test('through the fake service: a group with one permit that carries a figure and one that does not stores "1 with no figure"; an all-missing group stores every permit as no figure; an all-present group stores 0', async () => {
  const at = (i, o) => rowAttrs({ project_id: String(9100001 + i), permit_number: `9126-${String(100001 + i)} BP`, original_address1: `${901 + i} E QUILLON WAY`, ...o });
  const RETAIL = 'C- 327 Stores & Customer Services';
  const extra = [
    at(0, { original_zip: '78791', housing_units: '118' }), at(1, { original_zip: '78791', housing_units: undefined }),   // units: one of two
    at(2, { original_zip: '78792', permit_class: RETAIL, housing_units: undefined, total_new_add_sqft: '5000' }), at(3, { original_zip: '78792', permit_class: RETAIL, housing_units: undefined, total_new_add_sqft: undefined }),   // floor area: one of two
    at(4, { original_zip: '78793', housing_units: undefined }), at(5, { original_zip: '78793', housing_units: undefined }),   // none
    at(6, { original_zip: '78794', housing_units: '10' }), at(7, { original_zip: '78794', housing_units: '20' })];   // all
  const dir = makeDir();
  const fake = fakeAustin({ rows: [...manyRows(40), ...extra] });
  const r = await run(dir, fake);
  assert.equal(r.outcome, 'ok', JSON.stringify(r.errors));
  const zips = JSON.parse(readFileSync(join(dir, 'place/austin/supply/787.json'), 'utf8')).zips;
  const cellOf = (zip, bucket) => zips[zip].c.find((c) => c[0] === 2026 && c[1] === bucket);
  assert.deepEqual(cellOf('78791', 'housing3'), [2026, 'housing3', 2, 118, 1]);
  assert.deepEqual(cellOf('78792', 'retail'), [2026, 'retail', 2, 5000, 1]);
  assert.deepEqual(cellOf('78793', 'housing3'), [2026, 'housing3', 2, 0, 2]);
  assert.deepEqual(cellOf('78794', 'housing3'), [2026, 'housing3', 2, 30, 0]);
  const asked = fake.calls.find((c) => c.kind === 'supply');
  assert.match(asked.params.$select, /count\(housing_units\) as uc,sum\(total_new_add_sqft\) as s,count\(total_new_add_sqft\) as sc$/);
});

test('the file import follows the same rule: a supply file with the counts is read; one in the old shape (a sum and no count) is refused with a plain sentence and stores nothing; a null sum needs no count', () => {
  const mk = (supply) => {
    const from = makeDir();
    put(from, 'permits.json', manyRows(60));
    put(from, 'supply.json', supply);
    put(from, 'mix.json', [{ original_zip: '78701', jurisdiction: 'AUSTIN FULL PURPOSE', n: '20' }]);
    put(from, 'excluded.json', [{ original_zip: '78701', calendar_year_issued: '2025', n: '1' }]);
    const dir = makeDir();
    return { dir, r: runAustinImport({ dir, fromDir: from, rules, now: NOW, pullId: 'file-1' }) };
  };
  const ok = mk([groupRow('78701', 2025, MULTI, 3, 300, 280000, 2, 3)]);
  assert.equal(ok.r.outcome, 'ok');
  assert.deepEqual(JSON.parse(readFileSync(join(ok.dir, 'place/austin/supply/787.json'), 'utf8')).zips['78701'].c, [[2025, 'housing3', 3, 300, 1]]);
  const old = mk([groupRow('78701', 2025, MULTI, 3, 300, 280000, null, null)]);
  assert.deepEqual([old.r.outcome, old.r.errors], ['failed', ['the City\'s answer did not say how many permits carried a figure, so nothing was stored']]);
  assert.deepEqual(walk(join(old.dir, 'place')), []);
  const none = mk([groupRow('78701', 2025, MULTI, 3, null, null, null, null)]);
  assert.equal(none.r.outcome, 'ok');
  assert.deepEqual(JSON.parse(readFileSync(join(none.dir, 'place/austin/supply/787.json'), 'utf8')).zips['78701'].c, [[2025, 'housing3', 3, 0, 3]]);
});

test('the spike stops after the metadata when the City\'s terms text changed (a description, a licence name or a dataset id): one request, no rows sampled, the same sentence as the plan', async () => {
  const real0 = (await import('./austin-kit.mjs')).LICENCE_DESCRIPTION;
  for (const [name, o] of [['description', { description: real0.replace('informational', 'official') }], ['dataset id', { id: 'abcd-efgh' }]]) {
    const fake = fakeAustin(o);
    const s = await spikeAustin({ rules, config: DECIDED, now: NOW, fetchImpl: fake.fetchImpl, sleep });
    assert.deepEqual([name, s.outcome, s.action, s.reason, s.metaOk, s.requests, s.sampled, s.error, s.errors], [name, 'failed', 'refused', 'terms_changed', false, 1, 0, TERMS_CHANGED, [TERMS_CHANGED]]);
    assert.deepEqual(fake.calls.map((c) => c.kind ?? 'meta'), ['meta']);
  }
  // A changed licence name: a rule file that expects another name than the City's.
  const other = { ...rules, licence: { ...rules.licence, name: 'Another licence' } };
  const fake = fakeAustin();
  const s = await spikeAustin({ rules: other, config: DECIDED, now: NOW, fetchImpl: fake.fetchImpl, sleep });
  assert.deepEqual([s.outcome, s.reason, s.metaOk, s.requests, s.sampled, s.error], ['failed', 'terms_changed', false, 1, 0, TERMS_CHANGED]);
  assert.equal(fake.calls.length, 1);
});

test('the spike with a metadata problem that is not about the terms goes on to show shapes and names the fixed problem sentence; with good metadata it makes five requests and has no problem', async () => {
  const fake = fakeAustin({ retype: { housing_units: 'text' } });
  const s = await spikeAustin({ rules, config: DECIDED, now: NOW, fetchImpl: fake.fetchImpl, sleep });
  assert.deepEqual([s.outcome, s.metaOk, s.requests, s.metaProblem], ['spike', false, 5, '1 requested field(s) are missing or have a type that was not expected']);
  assert.ok(s.sampled > 0);
  const good = await spikeAustin({ rules, config: DECIDED, now: NOW, fetchImpl: fakeAustin().fetchImpl, sleep });
  assert.deepEqual([good.outcome, good.metaOk, good.requests, good.metaProblem], ['spike', true, 5, undefined]);
  assert.ok(good.supply.groups > 0 && good.supply.conform.figureCounts === good.supply.groups);
});

const figureRows = () => {
  const at = (i, o) => rowAttrs({ project_id: String(9100001 + i), permit_number: `9126-${String(100001 + i)} BP`, original_address1: `${901 + i} E QUILLON WAY`, ...o });
  const RETAIL = 'C- 327 Stores & Customer Services';
  return [at(0, { original_zip: '78791', housing_units: '118' }), at(1, { original_zip: '78791', housing_units: undefined }),   // a mixed units group
    at(2, { original_zip: '78792', permit_class: RETAIL, housing_units: undefined, total_new_add_sqft: '5000' }), at(3, { original_zip: '78792', permit_class: RETAIL, housing_units: undefined, total_new_add_sqft: undefined }),   // a mixed floor-area group
    at(4, { original_zip: '78793', housing_units: undefined }), at(5, { original_zip: '78793', housing_units: undefined }),   // no unit figure at all
    at(6, { original_zip: '78794', housing_units: '10' }), at(7, { original_zip: '78794', housing_units: '20' })];   // all present
};

test('the spike counts, without any value, what shows whether the City\'s count leaves out permits with no value, for units and for floor area; a service that counts every permit shows in the tally and the pull then refuses', async () => {
  const good = await spikeAustin({ rules, config: DECIDED, now: NOW, fetchImpl: fakeAustin({ rows: figureRows() }).fetchImpl, sleep });
  assert.deepEqual(good.supply.figureCountEvidence, {
    units: { countBelowPermits: 3, noSumAndCountZero: 2, noSumAndCountAboveZero: 0, countAbovePermits: 0 },
    floorArea: { countBelowPermits: 1, noSumAndCountZero: 0, noSumAndCountAboveZero: 0, countAbovePermits: 0 } });
  // A service whose count is count(*): no count is below its permits, and the groups with no sum carry a count above 0.
  const every = fakeAustin({ rows: [...manyRows(40), ...figureRows()], countEvery: true });
  const spike = await spikeAustin({ rules, config: DECIDED, now: NOW, fetchImpl: every.fetchImpl, sleep });
  const u = spike.supply.figureCountEvidence.units;
  assert.deepEqual([u.countBelowPermits, u.noSumAndCountZero, u.countAbovePermits], [0, 0, 0]);
  assert.ok(u.noSumAndCountAboveZero >= 2);
  const dir = makeDir();
  const r = await run(dir, fakeAustin({ rows: [...manyRows(40), ...figureRows()], countEvery: true }));
  assert.deepEqual([r.outcome, r.errors], ['failed', ['a count of permits with a figure from the City did not fit its group, so nothing was stored']]);
  assert.deepEqual(walk(join(dir, 'place')), []);
  assert.doesNotMatch(JSON.stringify(spike), /https?:|QUILLON|78791/);
});

test('the spike never puts an address in its output: a failed metadata request is a failed run with a fixed sentence and a status, and a failed page or grouped request names only the status', async () => {
  const down = fakeAustin({ failMeta: 500 });
  const s = await spikeAustin({ rules, config: DECIDED, now: NOW, fetchImpl: down.fetchImpl, sleep });
  assert.deepEqual([s.outcome, s.action, s.reason, s.metaOk, s.error, s.errors], ['failed', 'refused', 'metadata_failed', null, 'The City\'s metadata could not be read (HTTP 500), so nothing more was requested.', ['The City\'s metadata could not be read (HTTP 500), so nothing more was requested.']]);
  assert.doesNotMatch(JSON.stringify(s), /https?:|austintexas|api\/views/);
  const page = await spikeAustin({ rules, config: DECIDED, now: NOW, fetchImpl: fakeAustin({ failStatus: 400 }).fetchImpl, sleep });
  assert.equal(page.outcome, 'spike');
  assert.equal(page.error, 'page:0: HTTP 400');
  assert.doesNotMatch(JSON.stringify(page), /https?:|austintexas|resource\//);
});

test('a hand-download CSV of the supply answer: the counts are read from their columns (a mixed group stores "1 with no figure"), and an old-shape CSV with sums and no counts is refused', () => {
  const mk = (csv) => {
    const from = makeDir();
    put(from, 'permits.json', manyRows(60));
    put(from, 'supply.csv', csv);
    put(from, 'mix.json', [{ original_zip: '78701', jurisdiction: 'AUSTIN FULL PURPOSE', n: '20' }]);
    put(from, 'excluded.json', [{ original_zip: '78701', calendar_year_issued: '2025', n: '1' }]);
    const dir = makeDir();
    return { dir, r: runAustinImport({ dir, fromDir: from, rules, now: NOW, pullId: 'file-1' }) };
  };
  const head = 'original_zip,calendar_year_issued,permit_class,n,u,uc,s,sc';
  const ok = mk([head, `78701,2025,"${MULTI}",3,300,2,280000,3`].join('\n'));
  assert.equal(ok.r.outcome, 'ok', JSON.stringify(ok.r.errors));
  assert.deepEqual(JSON.parse(readFileSync(join(ok.dir, 'place/austin/supply/787.json'), 'utf8')).zips['78701'].c, [[2025, 'housing3', 3, 300, 1]]);
  const old = mk(['original_zip,calendar_year_issued,permit_class,n,u,s', `78701,2025,"${MULTI}",3,300,280000`].join('\n'));
  assert.deepEqual([old.r.outcome, old.r.errors], ['failed', ['the City\'s answer did not say how many permits carried a figure, so nothing was stored']]);
  assert.deepEqual(walk(join(old.dir, 'place')), []);
});

test('a ZIP that differs from another only by spaces around it is the same group: the second is a repeated group and the build is refused', () => {
  const g = (zip) => ({ original_zip: zip, calendar_year_issued: '2025', permit_class: MULTI, n: '3', u: '30', uc: '3' });
  const mixed = [{ original_zip: '78701', jurisdiction: 'AUSTIN FULL PURPOSE', n: '4' }];
  for (const [a, b] of [['78701', ' 78701'], ['78701', '78701 '], [' 78701 ', '78701']]) {
    const r = buildDocuments({ permits: null, supply: [g(a), g(b)], excluded: [], zipmix: mixed, rules, pullId: 'p', now: NOW });
    assert.deepEqual([r.ok, r.problems, r.docs], [false, ['a grouped answer from the City repeated a group, so nothing was stored'], undefined]);
  }
});
