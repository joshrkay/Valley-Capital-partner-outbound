// Who may read the area tables (area/): only the area pull's own two lists and the deals pages' exact-path loads. No model-facing action, scoring, the triage,
// routes, a deletion request or any deals list covers area/, and no source file outside the area modules, the unit of work, the command line and the worker names
// it. The same kind of proof as test/deals-handoff.test.mjs, which also holds the import allow-list and the closure for the deal-side files.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { makeDir, put } from './kit.mjs';
import * as UOW from '../src/uow.mjs';
import { LOADS, covers, dealAreaLoads, areaLoadsFor, snapshotFromDir } from '../src/uow.mjs';

const ROOT = new URL('..', import.meta.url).pathname;
const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
const AREA_PATHS = ['area/state.json', 'area/acs/zcta/787.json', 'area/acs/county/48.json', 'area/cbp/zip/787.json', 'area/cbp/county/48.json'];

test('area/ is covered only by LOADS.area (and areaState for state.json): no other list, model-facing or not, covers it', () => {
  for (const path of AREA_PATHS) {
    const covering = Object.entries(LOADS).filter(([, list]) => list.some((p) => covers(p, path))).map(([k]) => k).sort();
    assert.deepEqual(covering, path === 'area/state.json' ? ['area', 'areaState'] : ['area'], path);
  }
  // A widened copy of any other list is caught by the same check, so the test can fail.
  for (const [k, list] of Object.entries(LOADS)) {
    if (['area', 'areaState'].includes(k)) continue;
    assert.ok([...list, 'area/'].some((p) => covers(p, 'area/acs/zcta/787.json')), `a widened ${k} would be caught`);
    assert.ok(!list.some((p) => covers(p, 'area/acs/zcta/787.json')), `${k} covers area/`);
  }
  // Their loads: the pull's lists cover no deals/ path.
  for (const k of ['area', 'areaState']) assert.ok(!LOADS[k].some((p) => covers(p, 'deals/deal-0a1b2c3d4e.json') || covers(p, 'deals/')), k);
});

test('dealAreaLoads and areaLoadsFor name exact .json paths under area/ and cover no deals/ path; every other *Loads function leaves area/ alone', () => {
  const sample = [dealAreaLoads({ zip: '78701', county: '48453' }), dealAreaLoads({ zip: '07030' }), dealAreaLoads({ county: '08031' }), dealAreaLoads({}), dealAreaLoads({ zip: '7870', county: 'x' }), dealAreaLoads({ zip: '787011' }), areaLoadsFor([{ zip: '78701' }, { zip: '78799', county: '48453' }, {}])];
  for (const list of sample) {
    assert.ok(list.includes('area/state.json'));
    for (const p of list) { assert.match(p, /^area\/(state|(acs|cbp)\/(zcta|zip|county)\/\d{2,3})\.json$/); assert.ok(!covers(p, 'deals/deal-0a1b2c3d4e.json')); }
    for (const l of Object.values(LOADS)) for (const p of list) if (!['area', 'areaState'].includes(Object.keys(LOADS).find((k) => LOADS[k] === l))) assert.ok(!l.some((q) => covers(q, p)), p);
  }
  assert.deepEqual(dealAreaLoads({ zip: '07030' }), ['area/state.json', 'area/acs/zcta/070.json', 'area/cbp/zip/070.json'], 'a leading zero stays');
  assert.deepEqual(dealAreaLoads({ zip: '7870', county: '4845' }), ['area/state.json'], 'nothing that is not five digits adds a path');
  assert.deepEqual(dealAreaLoads({}), ['area/state.json']);
  // Every exported *Loads function other than the area ones, called with a range of arguments, names no area/ path.
  const fns = Object.entries(UOW).filter(([k, v]) => /Loads$/.test(k) && typeof v === 'function' && !/^(dealArea|areaLoadsFor)/.test(k));
  assert.ok(fns.length >= 8);
  for (const [name, fn] of fns) for (const arg of ['deal-0a1b2c3d4e', 'acme-bank', 'example-county:2026-1', 'cmbs:1:2', '0123456789abcdef', 'fdic:1']) {
    let list; try { list = fn(arg); } catch { continue; }
    assert.ok(Array.isArray(list) && !list.some((p) => /^area\b/.test(p)), `${name}(${arg})`);
  }
});

test('no model-facing step can read an area document: under every other list a planted one is not in the snapshot', () => {
  const dir = makeDir();
  put(dir, 'area/acs/zcta/787.json', { geos: { '78701': { B25064_001: [1234567, 1] } } });
  put(dir, 'area/state.json', { schema: 1 });
  for (const [k, list] of Object.entries(LOADS)) {
    const snap = snapshotFromDir(dir, list);
    const seen = Object.keys(snap.docs ?? {}).filter((p) => p.startsWith('area/'));
    assert.deepEqual(seen, ['area', 'areaState'].includes(k) ? (k === 'area' ? ['area/acs/zcta/787.json', 'area/state.json'] : ['area/state.json']) : [], k);
    assert.ok(!JSON.stringify(snap).includes('1234567') || k === 'area', `${k}: the planted figure reached a list`);
  }
});

test('no source file outside the area modules, the unit of work, the command line and the worker names area/, the area lists or the area modules; the web names them only in the deals pages', () => {
  const ALLOWED = new Set(['src/area.mjs', 'src/sources/area.mjs', 'src/uow.mjs', 'cli.mjs', 'src/platform/worker.mjs']);
  const NAMES = /['"`]area\/|\bLOADS\.area|\bdealAreaLoads\b|\bareaLoadsFor\b|\bareaState\b|(?:\/|')(?:sources\/)?area\.mjs\b|\bloadAreaRules\b|\bplanArea\b|\bfetchArea\b|\bstoreArea\b|\brunArea\b/;
  const files = [...walk(join(ROOT, 'src')).filter((f) => f.endsWith('.mjs')), join(ROOT, 'cli.mjs'), ...walk(join(ROOT, 'web/lib')).filter((f) => f.endsWith('.mjs')), ...walk(join(ROOT, 'web/app')).filter((f) => /\.(m?js|jsx)$/.test(f))];
  const hits = [];
  for (const f of files) {
    const rel = relative(ROOT, f);
    const text = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    if (NAMES.test(text)) hits.push(rel);
  }
  const ok = (rel) => ALLOWED.has(rel) || /^web\/lib\/deals-[a-z]+\.mjs$/.test(rel) || /^web\/app\/deals\//.test(rel);
  assert.deepEqual(hits.filter((r) => !ok(r)), [], 'a file that names the area tables outside the allowed places');
  assert.ok(hits.includes('src/uow.mjs') && hits.includes('cli.mjs'), 'the scan sees what it looks for');
  // The area modules import no deal module and nothing that sends or calls a model.
  for (const f of ['src/area.mjs', 'src/sources/area.mjs']) {
    const imports = [...readFileSync(join(ROOT, f), 'utf8').matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
    assert.ok(imports.every((i) => /^(node:(fs|path)|\.\/paths\.mjs|\.\.\/store\.mjs|\.\/http\.mjs|\.\/runlog\.mjs|\.\.\/area\.mjs)$/.test(i)), `${f}: ${imports.join(', ')}`);
    assert.ok(imports.every((i) => !/deal/i.test(i)), `${f} imports a deal module`);
  }
});
