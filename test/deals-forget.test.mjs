// A deletion request reaches deals (src/forget.mjs): a deal holds no person field, but its property name and street are typed text, so one that
// names the person (their full name, or their address or phone) is blanked. A saved run holds no deal text, so the deal record is all there is
// to rewrite. Counts only come back. Invented people and properties.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { makeDir, put, account } from './kit.mjs';
import { readJson } from '../src/store.mjs';
import * as StoreModule from '../src/store.mjs';
import { LOADS, covers } from '../src/uow.mjs';
import { forgetPerson, forgetInFolder } from '../src/forget.mjs';
import * as DealsModule from '../src/deals.mjs';
import { createDeal, saveRun, readDeal, readRuns, writeDeal, moveDeal } from '../src/deals.mjs';

const NOW = new Date('2026-12-10T12:00:00Z');
const CONFIRM = 'Acme Community Bank';
const BY = 'Pat Example';
const at = '2026-12-09T10:00:00.000Z';
const SIZE = { 'property.size': { value: 100, source: 'broker', asOf: '2026-12-01' }, 'loan.balance': { value: 9000000, source: 'bank_tape', asOf: '2026-12-01' }, 'loan.rate': { value: 0.065, source: 'bank_tape', asOf: '2026-12-01' }, 'income.noi': { value: 1200000, source: 'broker', asOf: '2026-12-01' } };

function seed() {
  const dir = makeDir();
  put(dir, 'accounts/acme-bank.json', account({ institutionKey: 'fdic:99999' }));
  put(dir, 'suppression.json', { entries: [] });
  const mk = (property) => createDeal({ dir, by: BY, now: at, patch: { property: { type: 'hospitality', metro: '12420', ...property }, sourced: SIZE } }).id;
  const ids = {
    byName: mk({ name: 'Jordan Sample Plaza', street: '1 Unrelated Way', city: 'Testville' }),
    byStreet: mk({ name: 'Zephyr Test Hotel', street: '10 Main St, Anytown', city: 'Testville' }),
    surname: mk({ name: 'Sample Court Hotel', street: '2 Elsewhere Road', city: 'Testville' }),
    clean: mk({ name: 'Marigold Test Plaza', street: '300 Invented Road', city: 'Testville' }),
    noText: mk({}),
  };
  for (const id of Object.values(ids)) saveRun({ dir, id, by: BY, now: '2026-12-09T11:00:00.000Z' });
  return { dir, ids };
}

test('LOADS.forget covers deals/, and a request blanks a property name or street that names the person, counting what it blanked', () => {
  assert.ok(LOADS.forget.some((p) => covers(p, 'deals/deal-0a1b2c3d4e.json')));
  const { dir, ids } = seed();
  const before = Object.fromEntries(Object.entries(ids).map(([k, id]) => [k, readDeal(dir, id)]));
  const runsBefore = Object.fromEntries(Object.values(ids).map((id) => [id, JSON.stringify(readRuns(dir, id))]));
  const r = forgetPerson({ dir, id: 'acme-bank', by: BY, reason: 'Jordan Sample asked by email to be removed.', confirm: CONFIRM, now: NOW });
  assert.equal(r.counts.deals, 2, 'the two deals that held their name and their street');
  const after = (k) => readDeal(dir, ids[k]);
  assert.equal(after('byName').property.name, null);
  assert.equal(after('byName').property.street, '1 Unrelated Way', 'only the field that names them is blanked');
  assert.equal(after('byStreet').property.street, null);
  assert.equal(after('byStreet').property.name, 'Zephyr Test Hotel');
  // Everything else about those deals is kept: the numbers, their sources, the assumptions, the run count.
  for (const k of ['byName', 'byStreet']) assert.deepEqual({ ...after(k), updatedAt: 0, updatedBy: 0, property: { ...after(k).property, name: 0, street: 0 } }, { ...before[k], updatedAt: 0, updatedBy: 0, property: { ...before[k].property, name: 0, street: 0 } });
  // A surname alone, a clean deal and a deal with no text are untouched (a deal belongs to no institution).
  for (const k of ['surname', 'clean', 'noText']) assert.deepEqual(after(k), before[k], k);
  // Saved runs hold no deal text, so none is rewritten.
  for (const id of Object.values(ids)) assert.equal(JSON.stringify(readRuns(dir, id)), runsBefore[id]);
  // The result and the audit line hold counts only: no deal id, name or street.
  const text = JSON.stringify(r) + JSON.stringify(readJson(join(dir, 'audit.jsonl'), null) ?? '');
  for (const leak of ['Jordan Sample Plaza', '1 Unrelated Way', '10 Main St', ...Object.values(ids)]) assert.ok(!text.includes(leak), `the result names "${leak}"`);
});

test('the request run as a unit of work loads deals/ with the rest of LOADS.forget and writes the blanked deals', async () => {
  const { dir, ids } = seed();
  const r = await forgetInFolder({ dir, id: 'acme-bank', by: BY, reason: 'Jordan Sample asked by email to be removed.', confirm: CONFIRM, now: NOW });
  assert.equal(r.counts.deals, 2);
  assert.equal(readDeal(dir, ids.byName).property.name, null);
  assert.equal(readDeal(dir, ids.byStreet).property.street, null);
  assert.equal(readDeal(dir, ids.clean).property.name, 'Marigold Test Plaza');
});

test('with no deals the request is unchanged: no deals count, and an unreadable deal never stops it', () => {
  const dir = makeDir();
  put(dir, 'accounts/acme-bank.json', account({ institutionKey: 'fdic:99999' }));
  put(dir, 'suppression.json', { entries: [] });
  const r = forgetPerson({ dir, id: 'acme-bank', by: BY, reason: 'asked', confirm: CONFIRM, now: NOW });
  assert.equal('deals' in r.counts, false);
  put(dir, 'deals/deal-ffffffffff.json', '{ not json');
  put(dir, 'deals/deal-eeeeeeeeee.json', { id: 'deal-eeeeeeeeee' });
  const r2 = forgetPerson({ dir, id: 'acme-bank', by: BY, reason: 'asked again', confirm: CONFIRM, name: 'Jordan Sample', now: NOW });
  assert.equal('deals' in r2.counts, false);
});

import { formDefaults, parseForm, saveInputs, STALE_WORDS } from '../src/deals.mjs';

test('a page drawn before a deletion request cannot save and give the name back: the deletion moves updatedAt, and the stale save is refused', () => {
  const { dir, ids } = seed();
  const id = ids.byName;
  const before = readDeal(dir, id);
  const drawn = formDefaults(before);   // the form as a principal's browser holds it
  const cleanBefore = readDeal(dir, ids.clean).updatedAt;
  assert.equal(drawn.name, 'Jordan Sample Plaza');
  forgetPerson({ dir, id: 'acme-bank', by: BY, reason: 'Jordan Sample asked by email to be removed.', confirm: CONFIRM, now: NOW });
  const after = readDeal(dir, id);
  assert.equal(after.property.name, null);
  assert.ok(after.updatedAt > before.updatedAt, 'updatedAt moved');
  assert.equal(after.updatedBy, BY, 'the actor is the principal who made the request, not the person forgotten');
  // The stale form, with only income edited, is refused with the stale sentence; the name and street stay blank.
  const f = { ...drawn, 'v:income.noi': '1,400,000' };
  const { patch, errors } = parseForm((k) => (Object.hasOwn(f, k) ? f[k] : null), after, { now: '2026-12-11T00:00:00.000Z' });
  assert.deepEqual(errors, []);
  assert.throws(() => saveInputs({ dir, id, patch, by: BY, now: '2026-12-11T00:00:00.000Z' }), (e) => e.message === STALE_WORDS);
  const end = readDeal(dir, id);
  assert.deepEqual([end.property.name, end.property.street], [null, '1 Unrelated Way']);
  assert.equal(end.income?.noi?.value, 1200000, 'and nothing else was written');
  // A deal the request did not touch keeps its updatedAt, so its open pages still save.
  assert.equal(readDeal(dir, ids.clean).updatedAt, cleanBefore);
});

const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });

test('every writer of deals/<id>.json goes through one helper with an explicit stamp, and only moveDeal passes "no stamp"; each other writer moves updatedAt', () => {
  const ROOT = new URL('..', import.meta.url).pathname;
  const calls = {}, direct = {}, noStamp = [];
  for (const f of [...walk(join(ROOT, 'src')), join(ROOT, 'cli.mjs'), ...walk(join(ROOT, 'scripts')), ...walk(join(ROOT, 'web/lib')), ...walk(join(ROOT, 'web/app'))].filter((x) => /\.(m?js|jsx)$/.test(x))) {
    const text = readFileSync(f, 'utf8');
    const rel = f.slice(ROOT.length);
    const c = (text.match(/\bwriteDeal\(/g) ?? []).length;
    if (c) calls[rel] = c;
    const d = (text.match(/writeJson\([^;\n]*dealPath\(/g) ?? []).length;
    if (d) direct[rel] = d;
    for (const m of text.matchAll(/stamp:\s*null/g)) noStamp.push([rel, m.index]);
    // No other file writes under deals/ by any route this scan can see: a path joined to 'deals', or a write of a deals path.
    if (!/src\/(deals|forget)\.mjs$/.test(rel)) assert.doesNotMatch(text, /(writeJson|writeText|writeFileSync|appendFileSync|renameSync|copyFileSync)\([^)]*(dealPath|\/deals\/|['"`]deals['"`])/, `${rel} writes deals`);
  }
  // The record is written by exactly one direct write, inside writeDeal; the writers call the helper: deals.mjs 5 times (create, start from a row, save
  // inputs, save a run, move) plus its definition, forget.mjs once, and the verified recorded-loan start once.
  assert.deepEqual(direct, { 'src/deals.mjs': 1 });
  assert.deepEqual(calls, { 'src/deals.mjs': 6, 'src/forget.mjs': 1, 'src/investment-batch.mjs': 1 });
  // "No stamp" appears once, and it is inside moveDeal.
  assert.equal(noStamp.length, 1);
  assert.equal(noStamp[0][0], 'src/deals.mjs');
  const deals = readFileSync(join(ROOT, 'src/deals.mjs'), 'utf8');
  const start = deals.indexOf('export function moveDeal(');
  const next = deals.indexOf('\nexport ', start + 10);
  assert.ok(start > 0 && noStamp[0][1] > start && (next === -1 || noStamp[0][1] < next), 'in moveDeal');
  assert.throws(() => writeDeal(makeDir(), { id: 'deal-0a1b2c3d4e' }, {}), /pass a stamp, or null for a stage move/);
  // A null that reaches the helper any other way (a variable, a spread, a wrong token) is refused by the helper itself: only moveDeal holds the token.
  const none = null;
  for (const opts of [{ stamp: none }, { ...{ stamp: none } }, { stamp: none, move: 'a stage move' }, { stamp: none, move: Symbol('a stage move') }]) assert.throws(() => writeDeal(makeDir(), { id: 'deal-0a1b2c3d4e' }, opts), /Only a stage move writes a deal without moving updatedAt/);
  // The token that allows a "no stamp" write is not exported, by name or by value: nothing outside deals.mjs can hold it.
  assert.ok(!Object.keys(DealsModule).some((k) => /STAGE_MOVE|TOKEN/i.test(k)), 'no export is the token, by name');
  assert.ok(!Object.values(DealsModule).some((v) => typeof v === 'symbol'), 'no export holds a symbol, so none holds the token');
  // Every export, searched to a depth (objects, arrays, maps, sets, a function's own properties), holds no symbol anywhere: a token hidden inside an exported
  // object is caught. A function that RETURNS the token is not callable here, so the source is checked as well: STAGE_MOVE is written exactly three times in
  // deals.mjs (its definition, the helper's comparison, moveDeal's one use) and named in no other file.
  const holdsSymbol = (v, seen = new Set(), depth = 0) => {
    if (typeof v === 'symbol') return true;
    if (!v || (typeof v !== 'object' && typeof v !== 'function') || seen.has(v) || depth > 6) return false;
    seen.add(v);
    const kids = v instanceof Map ? [...v.keys(), ...v.values()] : v instanceof Set ? [...v] : [...Object.getOwnPropertyNames(v).filter((k) => !['length', 'name', 'prototype', 'caller', 'arguments'].includes(k)).map((k) => { try { return v[k]; } catch { return null; } }), ...Object.getOwnPropertySymbols(v)];
    return kids.some((k) => holdsSymbol(k, seen, depth + 1));
  };
  for (const [k, v] of Object.entries(DealsModule)) assert.ok(!holdsSymbol(v), `the export ${k} holds a symbol`);
  assert.ok(holdsSymbol({ a: [{ t: Symbol('x') }] }) && holdsSymbol(new Map([[1, Symbol('x')]])) && !holdsSymbol({ a: [1, 'x'] }), 'the search can see what it looks for');
  const dsrc = readFileSync(join(ROOT, 'src/deals.mjs'), 'utf8').replace(/\/\/.*$/gm, '');
  assert.equal((dsrc.match(/STAGE_MOVE/g) ?? []).length, 3, 'the token is named exactly three times in deals.mjs');
  for (const f of [...walk(join(ROOT, 'src')), ...walk(join(ROOT, 'web/lib')), ...walk(join(ROOT, 'web/app')), ...walk(join(ROOT, 'scripts')), join(ROOT, 'cli.mjs')].filter((x) => /\.(m?js|jsx)$/.test(x) && !x.endsWith('src/deals.mjs'))) assert.doesNotMatch(readFileSync(f, 'utf8'), /STAGE_MOVE/, `${f} names the token`);
  // A file outside deals.mjs and forget.mjs that has both a write call and a text naming the deals folder as a path piece ('/deals/', 'deals', "deals/") is
  // flagged, even when the path is built in a variable first. (A path assembled from pieces at run time is not caught: the unit of work refuses it.)
  const WRITE = /\b(writeJson|writeText|writeFileSync|appendFileSync|renameSync|copyFileSync|writeFile)\(/;
  const DEALSPATH = /['"`]\/?deals\/?[^'"`]*['"`]/;
  for (const f of [...walk(join(ROOT, 'src')), ...walk(join(ROOT, 'web/lib')), ...walk(join(ROOT, 'scripts')), join(ROOT, 'cli.mjs')].filter((x) => /\.m?js$/.test(x))) {
    const rel = f.slice(ROOT.length);
    if (/^src\/(deals|forget|uow)\.mjs$/.test(rel)) continue;   // uow.mjs holds the load lists and writes a plan to a folder, whatever it names
    const text = readFileSync(f, 'utf8').replace(/\/\/.*$/gm, '');
    assert.ok(!(WRITE.test(text) && DEALSPATH.test(text)), `${rel} writes and names the deals folder`);
  }
  assert.ok(WRITE.test("writeJson(p, x)") && DEALSPATH.test("const p = join(dir, '/deals/', id);") && DEALSPATH.test("const p = 'deals/x.json';"), 'the check can see what it looks for');
  // The deals file has exactly two writes, and no other: the helper's own, and the saved run's file. Anything else that writes in it must go through the helper.
  const writes = [...deals.matchAll(/\b(writeJson|writeText|writeFileSync|appendFileSync|renameSync|copyFileSync)\(([^;\n]*)/g)].map((m) => m[0]);
  assert.equal(writes.length, 2, writes.join(' | '));
  assert.match(writes[0], /^writeJson\(file \? join\(dir, 'deals', file\) : dealPath\(dir, out\.id\), out\)/);
  assert.match(writes[1], /^writeJson\(file, run\)/);
  // In the deletion request's loop over the deals, nothing is written but through the helper.
  const fg = readFileSync(join(ROOT, 'src/forget.mjs'), 'utf8');
  const loop = fg.slice(fg.indexOf('let dealsChanged = 0'), fg.indexOf('if (dealsChanged) counts.deals'));
  assert.ok(loop.includes('writeDeal(') && !/\b(writeJson|writeText|writeFileSync)\(/.test(loop), 'the deletion loop writes only through writeDeal');
  assert.match(loop, /file: f\b/, 'back to the file it was read from');
  // And each of the writers of an existing deal moves updatedAt.
  const { dir, ids } = seed();
  const id = ids.clean;
  const stamp = () => readDeal(dir, id).updatedAt;
  const seen = [stamp()];
  saveInputs({ dir, id, by: BY, now: at, patch: { property: { city: 'Elsewhere' } } });
  seen.push(stamp());
  saveInputs({ dir, id, by: BY, now: at, patch: { holderKind: 'bank' } });   // the new field is written by the same writer
  seen.push(stamp());
  assert.equal(readDeal(dir, id).loan.holderKind, 'bank');
  saveRun({ dir, id, by: BY, now: at });
  seen.push(stamp());   // a saved run writes the run file and moves the deal's updatedAt
  const named = createDeal({ dir, by: BY, now: at, patch: { property: { type: 'retail', name: 'Jordan Sample Annex' } } }).id;
  seen.push(readDeal(dir, named).updatedAt);
  forgetPerson({ dir, id: 'acme-bank', by: BY, reason: 'Jordan Sample asked by email to be removed.', confirm: CONFIRM, now: NOW });
  assert.equal(readDeal(dir, named).property.name, null);
  assert.ok(readDeal(dir, named).updatedAt > seen.at(-1), 'forget moved it');
  for (let i = 1; i < 4; i++) assert.ok(seen[i] > seen[i - 1], `writer ${i} moved updatedAt`);
});

test('a deletion request leaves stage and moves exactly as they were, still blanks a name that names the person, and still stamps updatedAt', () => {
  const { dir, ids } = seed();
  const id = ids.byName;
  moveDeal({ dir, id, to: 'screened', expectFrom: 'found', seen: readDeal(dir, id).updatedAt, by: 'Sam Example', now: '2026-12-09T12:00:00.000Z' });
  moveDeal({ dir, id, to: 'passed', reason: 'price_gap', expectFrom: 'screened', seen: readDeal(dir, id).updatedAt, by: 'Pat Example', now: '2026-12-09T13:00:00.000Z' });
  const before = readDeal(dir, id);
  assert.deepEqual([before.stage, before.moves.length], ['passed', 2]);
  const r = forgetPerson({ dir, id: 'acme-bank', by: BY, reason: 'Jordan Sample asked by email to be removed.', confirm: CONFIRM, now: NOW });
  assert.equal(r.counts.deals, 2);
  const after = readDeal(dir, id);
  assert.equal(after.property.name, null);
  assert.equal(after.stage, 'passed');
  assert.deepEqual(after.moves, before.moves, 'the history is exactly as it was');
  assert.ok(after.updatedAt > before.updatedAt, 'the deletion stamped updatedAt');
  assert.equal(after.updatedBy, BY);
  // A page drawn before the deletion cannot move the deal either: its updatedAt is out of date.
  assert.throws(() => moveDeal({ dir, id, to: 'researching', reason: 'reopened', expectFrom: 'passed', seen: before.updatedAt, by: BY, now: '2026-12-11T00:00:00.000Z' }), (e) => e.message === STALE_WORDS);
  assert.equal(readDeal(dir, id).stage, 'passed');
  // A move after the deletion with a fresh page works and leaves the stamp the deletion made.
  moveDeal({ dir, id, to: 'researching', reason: 'reopened', expectFrom: 'passed', seen: after.updatedAt, by: BY, now: '2026-12-11T00:00:00.000Z' });
  assert.equal(readDeal(dir, id).updatedAt, after.updatedAt);
});

test('a deletion request writes back to the file it read, whatever the body\'s id says: the right file is blanked and counted, the other deal is byte for byte unchanged', () => {
  for (const variant of ['another deal\'s id', 'no id', 'a malformed id', 'a number']) {
    const { dir, ids } = seed();
    const pa = join(dir, 'deals', `${ids.byName}.json`);
    const pb = join(dir, 'deals', `${ids.clean}.json`);
    const doc = JSON.parse(readFileSync(pa, 'utf8'));
    if (variant === 'no id') delete doc.id; else doc.id = variant === 'another deal\'s id' ? ids.clean : variant === 'a number' ? 7 : 'deal-XYZ';
    writeFileSync(pa, JSON.stringify(doc));
    const otherBytes = readFileSync(pb, 'utf8');
    const r = forgetPerson({ dir, id: 'acme-bank', by: BY, reason: 'Jordan Sample asked by email to be removed.', confirm: CONFIRM, now: NOW });
    const A = JSON.parse(readFileSync(pa, 'utf8'));
    assert.equal(A.property.name, null, `${variant}: the name is blanked in the file it was read from`);
    assert.equal(A.updatedBy, BY, variant);
    assert.ok(A.updatedAt > doc.updatedAt, `${variant}: updatedAt moves`);
    assert.equal(r.counts.deals, 2, `${variant}: and it is counted (the name one and the street one)`);
    assert.equal(readFileSync(pb, 'utf8'), otherBytes, `${variant}: the other deal is byte for byte unchanged`);
    assert.deepEqual(readdirSync(join(dir, 'deals')).filter((f) => f.endsWith('.json')).sort(), Object.values(ids).map((i) => `${i}.json`).sort(), `${variant}: no file was added`);
  }
  // The id-based form of the helper refuses loudly rather than write a record to a file that its id does not name.
  assert.throws(() => writeDeal(makeDir(), { id: 'deal-XYZ' }, { stamp: { at, by: BY } }), /no valid id/);
  assert.throws(() => writeDeal(makeDir(), { stamp: 1 }, { stamp: { at, by: BY } }), /no valid id/);
  assert.throws(() => writeDeal(makeDir(), { id: 'deal-0a1b2c3d4e' }, { stamp: { at, by: BY }, file: '../escape.json' }), /not a deal file/);
});

// ---- The stray-writer scan ----------------------------------------------------------------------------------------------------------------------------
// Any file that gets a WRITE function of src/store.mjs and also names the deals folder is flagged, unless it is on the allow-list below. "Gets" means: a named,
// aliased, namespace, default or re-exported import; a dynamic import or require, with any quote or a template literal, and with a query string on the specifier
// (`./store.mjs?v=1`); `engine('src/store.mjs')` (how the web's deals code loads the store) in a file that also names a write function; or createRequire at all.
// What this does NOT catch, and the docs say so: a re-export through a helper module (the helper imports the store, and this file imports the helper), a write
// function handed in as an argument from another module, a specifier or path assembled from pieces at run time, and a write that goes through a module this scan
// does not list. The unit of work is what refuses those at run time, because an action can write only under what its load list names. The older check in the
// writers test above (a write call and a deals path in one file) catches a file that writes straight to a deals path without importing the store by name.
const STORE_WRITES = Object.entries(StoreModule).filter(([k, v]) => typeof v === 'function' && /^(write|append|redact)/i.test(k)).map(([k]) => k);
const TOUCHES_DEALS = /['"`]deals['"`/]|\/deals\/|\bdealPath\b/;
export function strayWriterProblems(rel, text) {
  const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  if (!TOUCHES_DEALS.test(code)) return [];
  const spec = String.raw`[^'"\x60]*store\.mjs(?:[?#][^'"\x60]*)?`;   // the specifier: anything ending store.mjs, with an optional query or fragment
  const q = String.raw`['"\x60]`;
  const from = `${q}${spec}${q}`;
  const out = [];
  for (const m of code.matchAll(new RegExp(String.raw`(?:import|export)\s*(?:[A-Za-z_$][\w$]*\s*,\s*)?\{([^}]*)\}\s*from\s*${from}`, 'g'))) {
    for (const part of m[1].split(',')) { const name = part.trim().split(/\s+as\s+/)[0].trim(); if (STORE_WRITES.includes(name)) out.push(`${rel} imports ${name} from store.mjs`); }
  }
  if (new RegExp(String.raw`(?:import|export)\s*\*\s*(?:as\s+[\w$]+\s*)?from\s*${from}`).test(code)) out.push(`${rel} imports the whole of store.mjs (a namespace)`);
  if (new RegExp(String.raw`import\s+[A-Za-z_$][\w$]*\s*(?:,\s*\{[^}]*\}\s*)?from\s*${from}`).test(code)) out.push(`${rel} imports store.mjs as a default`);
  if (new RegExp(String.raw`import\s*\(\s*${from}\s*\)`).test(code)) out.push(`${rel} imports store.mjs dynamically`);
  if (new RegExp(String.raw`require\s*\(\s*${from}\s*\)`).test(code)) out.push(`${rel} requires store.mjs`);
  if (/\bcreateRequire\b/.test(code)) out.push(`${rel} uses createRequire`);
  if (/\bimport\.meta\.resolve\b/.test(code)) out.push(`${rel} uses import.meta.resolve`);
  if (/\bnew\s+Function\b/.test(code)) out.push(`${rel} uses new Function`);
  if (new RegExp(String.raw`\bengine\s*\(\s*${from}\s*\)`).test(code) && STORE_WRITES.some((w) => new RegExp(String.raw`\b${w}\b`).test(code))) out.push(`${rel} loads store.mjs through engine() and names a write function`);
  return out;
}
// The files that may import a store write function and name the deals folder, one line each on why.
const STRAY_ALLOWED = new Map([
  ['src/deals.mjs', 'the one writer of a deal: its writes all go through writeDeal (the tests above) and the run file'],
  ['src/forget.mjs', 'the deletion request; its deals loop writes only through writeDeal (asserted above)'],
  ['src/uow.mjs', 'the unit of work: it names deals/ in load lists and writes a plan to a folder, never a deal on its own'],
]);

test('the stray-writer scan: named, aliased, namespace, default, re-exported and dynamic imports of a store write function are flagged; reads and unrelated files are not; no other real file is flagged', () => {
  const ROOT = new URL('..', import.meta.url).pathname;
  const files = [...walk(join(ROOT, 'src')), join(ROOT, 'cli.mjs'), ...walk(join(ROOT, 'scripts')), ...walk(join(ROOT, 'web/lib')), ...walk(join(ROOT, 'web/app'))].filter((f) => /\.(m?js|jsx)$/.test(f) && !f.includes('node_modules'));
  const flagged = files.map((f) => [f.slice(ROOT.length), strayWriterProblems(f.slice(ROOT.length), readFileSync(f, 'utf8'))]).filter(([, p]) => p.length);
  assert.deepEqual(flagged.filter(([rel]) => !STRAY_ALLOWED.has(rel)), [], 'a file outside the allow-list imports a store write function and names the deals folder');
  assert.deepEqual([...STRAY_ALLOWED.keys()].filter((k) => !flagged.some(([rel]) => rel === k)), [], 'an allow-list entry the scan no longer needs: remove it');
  assert.deepEqual(STORE_WRITES.sort(), ['appendJsonl', 'redactJsonl', 'writeJson', 'writeText']);
  const D = "const p = join(dir, 'deals', `${id}.json`);\n";
  const BAD = [
    ["import { writeJson } from './store.mjs';\n" + D, /imports writeJson/],
    ["import { readJson, writeJson as wj } from '../store.mjs';\n" + D, /imports writeJson/],
    ["import { appendJsonl } from './store.mjs';\n" + D, /imports appendJsonl/],
    ["import { writeText as put, readJson } from './store.mjs';\n" + D, /imports writeText/],
    ["import { redactJsonl } from './store.mjs';\n" + D, /imports redactJsonl/],
    ["import * as s from './store.mjs';\n" + D, /namespace/],
    ["export * from './store.mjs';\n" + D, /namespace/],
    ["export { writeJson } from './store.mjs';\n" + D, /imports writeJson/],
    ["import store from './store.mjs';\n" + D, /default/],
    ["const s = await import('./store.mjs');\n" + D, /dynamically/],
    ["const s = require('./store.mjs');\n" + D, /requires/],
    ["import {\n  readJson,\n  writeJson as wj,\n} from './store.mjs';\n" + D, /imports writeJson/],
    ["import { writeJson } from `./store.mjs`;\n" + D, /imports writeJson/],
    ["import { writeJson } from './store.mjs?v=1';\n" + D, /imports writeJson/],
    ["import * as s from '../src/store.mjs#x';\n" + D, /namespace/],
    ["const s = await import(`./store.mjs`);\n" + D, /dynamically/],
    ["const s = await import('./store.mjs?v=2');\n" + D, /dynamically/],
    ["const s = require(`./store.mjs`);\n" + D, /requires/],
    ["const store = await engine('src/store.mjs');\nstore.writeJson(p, x);\n" + D, /through engine\(\) and names a write function/],
    ["const store = await engine(`src/store.mjs`);\nconst { appendJsonl } = store;\n" + D, /through engine\(\)/],
    ["import { createRequire } from 'node:module';\nconst r = createRequire(import.meta.url)('./store.mjs');\n" + D, /createRequire/],
    ["const u = import.meta.resolve('./store.mjs');\n" + D, /import\.meta\.resolve/],
    ["const f = new Function('p', 'return p');\n" + D, /new Function/],
  ];
  for (const [text, re] of BAD) assert.match(strayWriterProblems('src/x.mjs', text).join('|'), re, text);
  // Reads, a file that names no deals folder, and a commented-out import are fine.
  assert.deepEqual(strayWriterProblems('src/x.mjs', "import { readJson, readJsonl, listFiles } from './store.mjs';\n" + D), []);
  assert.deepEqual(strayWriterProblems('src/x.mjs', "import { writeJson } from './store.mjs';\nconst p = join(dir, 'accounts', 'a.json');\n"), []);
  assert.deepEqual(strayWriterProblems('src/x.mjs', "// import { writeJson } from './store.mjs';\n" + D), []);
  assert.deepEqual(strayWriterProblems('web/lib/x.mjs', "const store = await engine('src/store.mjs');\nconst x = store.readJson(p, null);\n" + D), [], 'the web loads the store to read');
});
