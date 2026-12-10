// Who may read Austin's documents (place/austin/): only the Austin pull's own two lists and the deals pages' exact-path loads. No model-facing action, scoring, the triage, routes, a
// deletion request or any deals list covers place/austin/, no source file outside the Austin modules, the unit of work, the command line and the worker names the folder, the lists or
// the modules, and a deal that is not an Austin deal loads nothing. The same kind of proof as test/denver-handoff.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { makeDir, put } from './kit.mjs';
import * as UOW from '../src/uow.mjs';
import { LOADS, covers, dealAustinLoads, snapshotFromDir } from '../src/uow.mjs';
import { shardOf } from '../src/streets.mjs';

const ROOT = new URL('..', import.meta.url).pathname;
const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
const PATHS = ['place/austin/state.json', 'place/austin/permits/31.json', 'place/austin/supply/787.json'];

test('place/austin/ is covered only by LOADS.austin (and austinState for state.json): no other list, model-facing or not, covers it', () => {
  for (const path of PATHS) {
    const covering = Object.entries(LOADS).filter(([, list]) => list.some((p) => covers(p, path))).map(([k]) => k).sort();
    assert.deepEqual(covering, path === 'place/austin/state.json' ? ['austin', 'austinState'] : ['austin'], path);
  }
  for (const [k, list] of Object.entries(LOADS)) {
    if (['austin', 'austinState'].includes(k)) continue;
    assert.ok([...list, 'place/austin/'].some((p) => covers(p, PATHS[1])), `a widened ${k} would be caught`);
    assert.ok(!list.some((p) => covers(p, PATHS[1]) || covers(p, 'place/austin/') || covers(p, 'place/')), `${k} covers place/`);
  }
  for (const k of ['austin', 'austinState']) assert.ok(!LOADS[k].some((p) => covers(p, 'deals/deal-0a1b2c3d4e.json') || covers(p, 'deals/')), k);
  assert.deepEqual(LOADS.austinState, ['place/austin/state.json', 'sources/runs.jsonl']);
  assert.deepEqual(LOADS.austin, ['place/austin/', 'sources/runs.jsonl']);
});

test('dealAustinLoads names exact .json paths under place/austin/, only for an Austin deal, and no deals/ path; every other *Loads function leaves place/ alone', () => {
  const street = '4417 E Quillon Way';
  const a = dealAustinLoads({ county: '48453', street, zip: '78701' });
  assert.deepEqual(a, ['place/austin/state.json', 'place/austin/permits/31.json', 'place/austin/supply/787.json']);
  assert.equal(shardOf('QUILLON'), '31');
  assert.deepEqual(dealAustinLoads({ county: '48491', street }), ['place/austin/state.json', 'place/austin/permits/31.json']);
  assert.deepEqual(dealAustinLoads({ county: '48209', zip: '78610-1234' }), ['place/austin/state.json', 'place/austin/supply/786.json']);
  assert.deepEqual(dealAustinLoads({ county: '48453' }), ['place/austin/state.json']);
  assert.deepEqual(dealAustinLoads({ county: '48453', street: '7 ', zip: '787' }), ['place/austin/state.json'], 'a street with no name and a ZIP that is not five digits add nothing');
  assert.deepEqual(dealAustinLoads({ county: null, metro: '12420', street }), ['place/austin/state.json', 'place/austin/permits/31.json'], 'no county: the Austin metro');
  // Not an Austin deal: nothing at all.
  for (const o of [{ county: '48021', metro: '12420' }, { county: '08031' }, { county: '48055', metro: '12420' }, { county: null, metro: '19740' }, { county: null, metro: null }, { county: 48453 }, {}, undefined]) assert.deepEqual(dealAustinLoads({ ...o, street, zip: '78701' }), [], JSON.stringify(o));
  assert.deepEqual(dealAustinLoads(), []);
  for (const p of a) { assert.ok(!covers(p, 'deals/deal-0a1b2c3d4e.json')); for (const [k, l] of Object.entries(LOADS)) if (!['austin', 'austinState'].includes(k)) assert.ok(!l.some((q) => covers(q, p)), `${k} ${p}`); }
  const fns = Object.entries(UOW).filter(([k, v]) => /Loads(For)?$/.test(k) && typeof v === 'function' && !/^deal(Denver|Austin)/.test(k));
  assert.ok(fns.length >= 3);
  for (const [name, fn] of fns) for (const arg of [undefined, 'deal-0a1b2c3d4e', { county: '48453', street, zip: '78701' }, [{ county: '48453', street }], 'austin:9000-000001']) {
    let list; try { list = fn(arg); } catch { continue; }
    const permitted=name==='recordedQualificationLoads'?LOADS.opportunities.filter(p=>p.startsWith('place/')):[];
    assert.ok(Array.isArray(list) && !list.some((p) => /^place\b/.test(p)&&!permitted.includes(p)), `${name}(${JSON.stringify(arg)})`);
  }
});

test('no model-facing step can read an Austin document: under every other list a planted one is not in the snapshot', () => {
  const dir = makeDir();
  put(dir, 'place/austin/permits/31.json', { sites: [['MARKER-7654321']] });
  put(dir, 'place/austin/state.json', { schema: 1 });
  for (const [k, list] of Object.entries(LOADS)) {
    const snap = snapshotFromDir(dir, list);
    const seen = Object.keys(snap.docs ?? {}).filter((p) => p.startsWith('place/austin/'));
    assert.deepEqual(seen, ['austin', 'austinState'].includes(k) ? (k === 'austin' ? ['place/austin/permits/31.json', 'place/austin/state.json'] : ['place/austin/state.json']) : [], k);
    assert.ok(!JSON.stringify(snap).includes('MARKER-7654321') || k === 'austin', `${k}: the planted figure reached a list`);
  }
});

const NAMES = /['"`\x60]place\/austin|\bLOADS\.austin|\bdealAustinLoads\b|\baustinState\b|(?:\/|['"`])(?:sources\/)?austin\.mjs\b|\bloadAustinRules\b|\bplanAustin\b|\bfetchAustin\b|\bstoreAustin\b|\brunAustin\b|\bspikeAustin\b|\brunAustinImport\b/;
export const namesAustin = (text) => NAMES.test(text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, ''));

test('no source file outside the Austin modules, the unit of work, the command line and the worker names place/austin, the Austin lists or the Austin modules; the web names them only in the deals pages', () => {
  const ALLOWED = new Set(['src/austin.mjs', 'src/sources/austin.mjs', 'src/uow.mjs', 'cli.mjs', 'src/platform/worker.mjs']);
  const files = [...walk(join(ROOT, 'src')).filter((f) => f.endsWith('.mjs')), join(ROOT, 'cli.mjs'), ...walk(join(ROOT, 'web/lib')).filter((f) => f.endsWith('.mjs')), ...walk(join(ROOT, 'web/app')).filter((f) => /\.(m?js|jsx)$/.test(f))];
  const hits = [];
  for (const f of files) { const rel = relative(ROOT, f); if (namesAustin(readFileSync(f, 'utf8'))) hits.push(rel); }
  const ok = (rel) => ALLOWED.has(rel) || /^web\/lib\/deals-[a-z]+\.mjs$/.test(rel) || /^web\/app\/deals\//.test(rel);
  assert.deepEqual(hits.filter((r) => !ok(r)), [], 'a file that names Austin\'s documents outside the allowed places');
  assert.ok(hits.includes('src/uow.mjs'), 'the scan sees what it looks for');
  for (const bad of ["import { runAustin } from './sources/austin.mjs';", "const m = await import(`./sources/austin.mjs`);", "await engine(\"src/austin.mjs\");", "const p = 'place/austin/state.json';", "LOADS.austin", "dealAustinLoads({})"]) assert.ok(namesAustin(bad), bad);
  assert.ok(!namesAustin("const austin = 1; // place/austin/state.json in a comment\nconst x = 'a place';"), 'a comment or the plain word is not a hit');
  // The Austin modules import no deal module and nothing that sends or calls a model; the pure one does not import the fetching one; Denver does not import Austin.
  for (const f of ['src/austin.mjs', 'src/sources/austin.mjs']) {
    const imports = [...readFileSync(join(ROOT, f), 'utf8').matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
    assert.ok(imports.every((i) => /^(node:(fs|path|crypto)|\.\/paths\.mjs|\.\.\/store\.mjs|\.\/http\.mjs|\.\/runlog\.mjs|\.\.\/austin\.mjs|\.\/streets\.mjs|\.\/place\.mjs)$/.test(i)), `${f}: ${imports.join(', ')}`);
    assert.ok(imports.every((i) => !/deal|uow|denver/i.test(i)), `${f} imports a deal or Denver module`);
  }
  assert.ok(![...readFileSync(join(ROOT, 'src/austin.mjs'), 'utf8').matchAll(/from\s+'([^']+)'/g)].some((m) => /sources/.test(m[1])), 'the pure module never imports the source module');
  for (const f of ['src/denver.mjs', 'src/sources/denver.mjs']) assert.doesNotMatch(readFileSync(join(ROOT, f), 'utf8'), /austin/i, `${f} knows nothing of Austin`);
});

// The two places stay apart: no Austin module names Denver's folder, lists, loaders or modules, and no Denver module names Austin's. (The Denver scan in test/denver-handoff.test.mjs matches
// place/denver only, so each place's pattern is checked against the other's files here.)
const DENVER_NAMES = /['"`\x60]place\/denver|\bLOADS\.denver|\bdealDenverLoads\b|\bdenverState\b|(?:\/|['"`])(?:sources\/)?denver\.mjs\b|\bloadDenverRules\b|\bplanDenver\b|\bfetchDenver\b|\bstoreDenver\b|\brunDenver\b|\bspikeDenver\b|\bdenverDecision\b/;
const naming = (re, text) => re.test(text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, ''));
test('an Austin module never names Denver\'s documents, lists or loaders, and a Denver module never names Austin\'s', () => {
  for (const f of ['src/austin.mjs', 'src/sources/austin.mjs', 'web/lib/deals-austin.mjs', 'web/app/deals/[id]/austin-panel.jsx']) assert.ok(!naming(DENVER_NAMES, readFileSync(join(ROOT, f), 'utf8')), `${f} names Denver`);
  for (const f of ['src/denver.mjs', 'src/sources/denver.mjs', 'web/lib/deals-denver.mjs', 'web/app/deals/[id]/denver-panel.jsx']) assert.ok(!naming(NAMES, readFileSync(join(ROOT, f), 'utf8')) && !/austin/i.test(readFileSync(join(ROOT, f), 'utf8')), `${f} names Austin`);
  for (const bad of ["const p = 'place/denver/state.json';", 'LOADS.denver', "import { loadDenverRules } from '../denver.mjs';", "await engine('src/denver.mjs');", 'dealDenverLoads({})']) assert.ok(naming(DENVER_NAMES, bad), bad);
  for (const bad of ["const p = 'place/austin/state.json';", 'LOADS.austin', 'loadAustinRules()', "await engine('src/austin.mjs');", 'dealAustinLoads({})']) assert.ok(naming(NAMES, bad), bad);
  assert.ok(!naming(DENVER_NAMES, "const note = 'a place'; // place/denver in a comment"));
});

// The mirror of the Denver guard: a quoted place/ text built anywhere outside the places that may hold one fails, whichever place it is built for.
const ANY_PLACE = /['"`\x60]place\//;
test('a place/ path built in a model-facing file fails, for Austin as for Denver; Austin\'s own names are allowed only in the Austin modules and the shared places', () => {
  const routes = readFileSync(join(ROOT, 'src/routes.mjs'), 'utf8');
  const plant = `${routes}\nconst p = ['place/', 'austin'].join('');`;
  assert.ok(naming(ANY_PLACE, plant) && !naming(ANY_PLACE, routes));
  assert.ok(naming(NAMES, `${routes}\nconst a = 'place/austin/state.json';`));
  for (const f of ['src/denver.mjs', 'src/sources/denver.mjs', 'src/place.mjs', 'src/sources/place.mjs', 'src/streets.mjs']) assert.ok(!naming(NAMES, readFileSync(join(ROOT, f), 'utf8')), `${f} names Austin`);
});
