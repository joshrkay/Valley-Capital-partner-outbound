// Who may read Denver's documents (place/denver/): only the Denver pull's own two lists and the deals pages' exact-path loads. No model-facing action, scoring, the
// triage, routes, a deletion request or any deals list covers place/, and no source file outside the Denver modules, the unit of work, the command line and the
// worker names them. The same kind of proof as test/area-handoff.test.mjs; test/deals-handoff.test.mjs holds the import allow-list and the closure.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { makeDir, put } from './kit.mjs';
import * as UOW from '../src/uow.mjs';
import { LOADS, covers, dealDenverLoads, snapshotFromDir } from '../src/uow.mjs';
import { shardOf } from '../src/streets.mjs';

const ROOT = new URL('..', import.meta.url).pathname;
const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
const PATHS = ['place/denver/state.json', 'place/denver/parcels/31.json', 'place/denver/index/07.json'];

test('place/ is covered only by LOADS.denver (and denverState for state.json): no other list, model-facing or not, covers it', () => {
  for (const path of PATHS) {
    const covering = Object.entries(LOADS).filter(([, list]) => list.some((p) => covers(p, path))).map(([k]) => k).sort();
    assert.deepEqual(covering, path === 'place/denver/state.json' ? ['denver', 'denverState'] : ['denver'], path);
  }
  for (const [k, list] of Object.entries(LOADS)) {
    if (['denver', 'denverState'].includes(k)) continue;
    assert.ok([...list, 'place/'].some((p) => covers(p, PATHS[1])), `a widened ${k} would be caught`);
    assert.ok(!list.some((p) => covers(p, PATHS[1]) || covers(p, 'place/')), `${k} covers place/`);
  }
  for (const k of ['denver', 'denverState']) assert.ok(!LOADS[k].some((p) => covers(p, 'deals/deal-0a1b2c3d4e.json') || covers(p, 'deals/')), k);
});

test('dealDenverLoads names exact .json paths under place/denver/, only for county 08031, and no deals/ path; every other *Loads function leaves place/ alone', () => {
  const street = '4417 E Quillon Way';
  const a = dealDenverLoads({ county: '08031', street, parcel: '9000000000001' });
  assert.deepEqual(a.length, 3);
  assert.equal(a[0], 'place/denver/state.json');
  assert.match(a[1], /^place\/denver\/parcels\/\d\d\.json$/);
  assert.match(a[2], /^place\/denver\/index\/\d\d\.json$/);
  assert.equal(a[1], 'place/denver/parcels/31.json', 'the shard of the street name, QUILLON');
  assert.deepEqual(dealDenverLoads({ county: '08031', street }), ['place/denver/state.json', 'place/denver/parcels/31.json']);
  assert.deepEqual(dealDenverLoads({ county: '08031' }), ['place/denver/state.json']);
  assert.deepEqual(dealDenverLoads({ county: '08031', street: '7 ' }), ['place/denver/state.json'], 'a street with no name adds nothing');
  assert.deepEqual(dealDenverLoads({ county: '08031', parcel: '90000-00000001' }).length, 2, 'dashes in a typed number are read');
  assert.deepEqual(dealDenverLoads({ county: '08031', parcel: '123' }), ['place/denver/state.json'], 'a number that is not 13 digits adds nothing');
  for (const county of [null, undefined, '', '48453', '8031', '080310', 8031]) assert.deepEqual(dealDenverLoads({ county, street, parcel: '9000000000001' }), [], String(county));
  assert.deepEqual(dealDenverLoads(), []);
  for (const p of a) { assert.ok(!covers(p, 'deals/deal-0a1b2c3d4e.json')); for (const [k, l] of Object.entries(LOADS)) if (!['denver', 'denverState'].includes(k)) assert.ok(!l.some((q) => covers(q, p)), `${k} ${p}`); }
  assert.equal(shardOf('QUILLON'), '31');
  const fns = Object.entries(UOW).filter(([k, v]) => /Loads(For)?$/.test(k) && typeof v === 'function' && !/^dealDenver/.test(k));
  assert.ok(fns.length >= 3);
  for (const [name, fn] of fns) for (const arg of [undefined, 'deal-0a1b2c3d4e', { county: '08031', street, parcel: '9000000000001' }, [{ county: '08031', street }], 'denver:9000000000001']) {
    let list; try { list = fn(arg); } catch { continue; }
    const permitted=name==='recordedQualificationLoads'?LOADS.opportunities.filter(p=>p.startsWith('place/')):[];
    assert.ok(Array.isArray(list) && !list.some((p) => /^place\b/.test(p)&&!permitted.includes(p)), `${name}(${JSON.stringify(arg)})`);
  }
});

test('no model-facing step can read a Denver document: under every other list a planted one is not in the snapshot', () => {
  const dir = makeDir();
  put(dir, 'place/denver/parcels/31.json', { parcels: [['MARKER-7654321']] });
  put(dir, 'place/denver/state.json', { schema: 1 });
  for (const [k, list] of Object.entries(LOADS)) {
    const snap = snapshotFromDir(dir, list);
    const seen = Object.keys(snap.docs ?? {}).filter((p) => p.startsWith('place/'));
    assert.deepEqual(seen, ['denver', 'denverState'].includes(k) ? (k === 'denver' ? ['place/denver/parcels/31.json', 'place/denver/state.json'] : ['place/denver/state.json']) : [], k);
    assert.ok(!JSON.stringify(snap).includes('MARKER-7654321') || k === 'denver', `${k}: the planted figure reached a list`);
  }
});

// Does a file's text name Denver's folder, lists or modules, in any quote form?
const NAMES = /['"`\x60]place\/denver|\bLOADS\.denver|\bdealDenverLoads\b|\bdenverState\b|(?:\/|['"`])(?:sources\/)?denver\.mjs\b|\bloadDenverRules\b|\bplanDenver\b|\bfetchDenver\b|\bstoreDenver\b|\brunDenver\b|\bspikeDenver\b|\brunImport\b/;
export const namesDenver = (text) => NAMES.test(text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, ''));
// (1) ANY quoted text that begins "place/" (however the rest is built): allowed only in the Denver modules, the Austin modules, the unit of work, the command line, the worker and the web deals pages.
// (2) Denver's own names (above): allowed in the same places as before Austin existed, and NOT in the Austin modules. Each pattern guards what the other cannot.
const ANY_PLACE = /['"`\x60]place\//;
export const namesAnyPlace = (text) => ANY_PLACE.test(text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, ''));
const THROUGH = /\bcreateRequire\b|\bengine\s*\(\s*[^'"`)\s]|\bimport\s*\(\s*[^'"`)\s]|\bimport\s*\(\s*`[^`]*\$\{/;
const loaderProblems = (text) => THROUGH.test(text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, ''));

test('no source file outside the Denver modules, the unit of work, the command line and the worker names place/, the Denver lists or the Denver modules, in any quote form; the web names them only in the deals pages', () => {
  const ALLOWED = new Set(['src/denver.mjs', 'src/sources/denver.mjs', 'src/uow.mjs', 'cli.mjs', 'src/platform/worker.mjs']);
  const files = [...walk(join(ROOT, 'src')).filter((f) => f.endsWith('.mjs')), join(ROOT, 'cli.mjs'), ...walk(join(ROOT, 'web/lib')).filter((f) => f.endsWith('.mjs')), ...walk(join(ROOT, 'web/app')).filter((f) => /\.(m?js|jsx)$/.test(f))];
  const hits = [];
  for (const f of files) { const rel = relative(ROOT, f); if (namesDenver(readFileSync(f, 'utf8'))) hits.push(rel); }
  const ok = (rel) => ALLOWED.has(rel) || /^web\/lib\/deals-[a-z]+\.mjs$/.test(rel) || /^web\/app\/deals\//.test(rel);
  assert.deepEqual(hits.filter((r) => !ok(r)), [], 'a file that names Denver\'s documents outside the allowed places');
  assert.ok(hits.includes('src/uow.mjs'), 'the scan sees what it looks for');
  // Any quoted place/ text, anywhere but the places that may hold one.
  const PLACE_OK = (rel) => ok(rel) || rel === 'src/austin.mjs' || rel === 'src/sources/austin.mjs' || rel === 'src/origination-assessor.mjs' || rel === 'src/origination-recorded-debt.mjs';
  // The Maricopa module names only its own exact snapshot, never the Denver or Austin trees.
  const maricopa = readFileSync(join(ROOT, 'src/origination-assessor.mjs'), 'utf8');
  assert.deepEqual([...maricopa.matchAll(/['"`](place\/[^'"`]+)['"`]/g)].map((m) => m[1]), ['place/maricopa-origination/snapshot.json','place/pinal-origination/snapshot.json']);
  const recorder=readFileSync(join(ROOT, 'src/origination-recorded-debt.mjs'), 'utf8');
  assert.deepEqual([...recorder.matchAll(/['"`](place\/[^'"`]+)['"`]/g)].map(m=>m[1]), ['place/maricopa-origination/recorded-debt.json','place/pinal-origination/recorded-debt.json']);
  const anyHits = files.map((f) => relative(ROOT, f)).filter((rel) => namesAnyPlace(readFileSync(join(ROOT, rel), 'utf8')));
  assert.deepEqual(anyHits.filter((r) => !PLACE_OK(r)), [], 'a file that builds a place/ path outside the allowed places');
  assert.ok(anyHits.includes('src/austin.mjs'));
  const planted = `${readFileSync(join(ROOT, 'src/routes.mjs'), 'utf8')}\nconst p = ['place/', 'denver'].join('');`;
  assert.ok(namesAnyPlace(planted) && !PLACE_OK('src/routes.mjs'), 'a place/ path built in a model-facing file fails');
  assert.ok(!namesAnyPlace(readFileSync(join(ROOT, 'src/routes.mjs'), 'utf8')));
  assert.ok(!namesAnyPlace("const a = 'a place'; // 'place/' in a comment"));
  for (const bad of ["import { runDenver } from './sources/denver.mjs';", "const m = await import(`./sources/denver.mjs`);", "const m = await import('./sources/denver.mjs?v=1');", "await engine(\"src/sources/denver.mjs\");",
    "const p = 'place/denver/state.json';", "const p = `place/denver/parcels/31.json`;", "LOADS.denver", "dealDenverLoads({})", "const a = await import(\"../src/denver.mjs\");", "runImport({})"]) assert.ok(namesDenver(bad), bad);
  assert.ok(!namesDenver("const denver = 1; // place/denver/state.json in a comment\nconst x = 'a place';"), 'a comment or the plain word is not a hit');
  for (const f of files) { const rel = relative(ROOT, f); if (ok(rel) && !ALLOWED.has(rel) || /^web\//.test(rel) && /deals/.test(rel)) assert.ok(!loaderProblems(readFileSync(f, 'utf8')), `${rel} loads a module in a way the scan cannot read`); }
  // The Denver modules import no deal module and nothing that sends or calls a model; the pure one does not import the fetching one.
  for (const f of ['src/denver.mjs', 'src/streets.mjs', 'src/sources/denver.mjs']) {
    const imports = [...readFileSync(join(ROOT, f), 'utf8').matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
    assert.ok(imports.every((i) => /^(node:(fs|path|crypto)|\.\/paths\.mjs|\.\.\/store\.mjs|\.\/http\.mjs|\.\/runlog\.mjs|\.\.\/denver\.mjs|\.\/streets\.mjs|\.\.\/streets\.mjs|\.\/denver\.mjs|\.\/place\.mjs|\.\.\/place\.mjs|\.\/sources\/place\.mjs)$/.test(i)), `${f}: ${imports.join(', ')}`);
    assert.ok(imports.every((i) => !/deal|uow/i.test(i)), `${f} imports a deal module`);
  }
  assert.ok(![...readFileSync(join(ROOT, 'src/denver.mjs'), 'utf8').matchAll(/from\s+'([^']+)'/g)].some((m) => /sources/.test(m[1])), 'the pure module never imports the source module');
});
