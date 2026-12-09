// SBA 504 first mortgages (docs/sba-504.md) are context for the firm's principals only. Proved as test/loans-handoff.test.mjs proves it for loans/:
//   - no model-facing action's load list can read sba504/ (the loans, each bank's file, the review list, the change log, a saved search);
//   - scoring cannot load it, no scoring or model-facing source file mentions it, and scoring.json names no signal for it, so the same data
//     scores the same with and without it;
//   - the drafter's and the briefer's input hold nothing from it, end to end in one data folder;
//   - the raw files the command line caches (cache/) are never part of a snapshot, so `platform push` leaves them out.
// The names, numbers and amounts are invented and distinctive, so a leak is easy to spot.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { account, models, SENDER, makeDir, put } from './kit.mjs';
import { loadRules } from '../src/rules.mjs';
import { readJson, writeJson } from '../src/store.mjs';
import { LOADS, withUnitOfWork, snapshotFromDir, callDeskLoads, LOCAL_ONLY, covers } from '../src/uow.mjs';   // the engine's own covers: the test must not have a weaker one of its own
import { loadContext } from '../src/guard.mjs';
import { runFdic } from '../src/sources/fdic.mjs';
import { runScoring } from '../src/score.mjs';
import { promote } from '../src/candidates.mjs';
import { runDrafter } from '../src/draft.mjs';
import { runBriefer } from '../src/research.mjs';
import { runTriage } from '../src/triage.mjs';
import { callLoads } from '../src/calls.mjs';
import { buildRoutes, routesLoads } from '../src/routes.mjs';
import { runSba504, runSba504Search } from '../src/sources/sba504.mjs';
import { sba504Paths, readSba504Bank } from '../src/sba504.mjs';
import { fakeFdic, METROS, TABLES } from './fdic-fake.mjs';
import { fakeSba, Q1 as Q1BASE } from './sba504-fake.mjs';
// The invented lender is the fake FDIC list's bank 101 (Austin, TX), so the match finds it.
const Q1 = () => { const q = Q1BASE(); const at = (r) => ({ ...r, ThirdPartyLender_City: 'Austin', ThirdPartyLender_State: 'TX' }); return { ...q, now: q.now.map(at), old: q.old.map(at) }; };

const rules = loadRules();
const NOW = new Date('2026-11-16T12:00:00Z');
const PATHS = ['sba504/loans.json', 'sba504/banks/fdic-101.json', 'sba504/review.json', 'sba504/state.json', 'sba504/changes.jsonl', 'sba504/searches/denver.json', 'sba504/searches/anything-at-all.json', 'sba504/base/19740.json', 'sba504/base/31080.json', 'cache/sba504/2026-09-30/f.csv'];
// What only the 504 data holds.
const LEAKS = ['Zephyrine', 'Quillon', 'Mesa Drive', '4417', '2500000', 'sba504/', 'SBA-OHA', 'Example Development Company', 'Example Inns', 'uploaded_resources'];

const MODEL_FACING = () => ({
  research: LOADS.research, draft: LOADS.draft, approve: LOADS.approve, callDesk: LOADS.callDesk, callDeskNarrowed: callDeskLoads('acme-bank'),
  ...Object.fromEntries(['callPrep', 'callNotes', 'callExtract', 'callConfirm'].flatMap((k) => [[k, LOADS[k]], [`${k}Narrowed`, callLoads(k, 'acme-bank')]])),
});

test('LOADS: sba504/ is in no model-facing list, not scoring\'s, not the triage\'s; only the source\'s own list holds it', () => {
  for (const [kind, list] of Object.entries(MODEL_FACING())) for (const p of PATHS) assert.ok(!list.some((x) => covers(x, p)), `${kind} covers ${p}`);
  for (const p of PATHS) assert.ok(!LOADS.score.some((x) => covers(x, p)), `scoring covers ${p}`);
  for (const p of PATHS) assert.ok(!LOADS.triage.some((x) => covers(x, p)), `the triage covers ${p}`);
  for (const [kind, list] of Object.entries(LOADS)) {
    const reads = PATHS.filter((p) => p.startsWith('sba504/')).some((p) => list.some((x) => covers(x, p)));
    assert.equal(reads, ['sba504', 'forget'].includes(kind) ? reads : false, `${kind}: ${reads ? 'covers sba504/' : ''}`);
  }
  assert.deepEqual(Object.entries(LOADS).filter(([, l]) => l.some((x) => covers(x, 'sba504/searches/denver.json'))).map(([k]) => k), ['sba504'], 'only the source\'s own action loads a saved search');
  assert.deepEqual(LOADS.sba504, ['sba504/', 'sources/fdic/institutions.json', 'candidates/aliases.json', 'sources/runs.jsonl']);
  assert.ok(!LOADS.draft.some((p) => p === '' || 'sba504/'.startsWith(p) || p.startsWith('sba504')), `LOADS.draft: ${LOADS.draft.join(', ')}`);
  assert.ok(!PATHS.some((p) => LOADS.sba504.some((x) => covers(x, p) && p.startsWith('cache/'))), 'the cache is in no load list');
});

test('the engine\'s own covers reads a bare "sba504" (no slash) as the folder, so a model-facing list that gained it is caught', () => {
  assert.ok(covers('sba504', 'sba504/loans.json'), 'a prefix with no slash covers what is under it');
  assert.ok(covers('sba504/', 'sba504/loans.json'));
  assert.ok(!covers('sba5', 'sba504/loans.json'), 'but not a longer name that merely starts with it');
  for (const [kind, list] of Object.entries(MODEL_FACING())) {
    const gained = [...list, 'sba504'];
    assert.ok(PATHS.filter((p) => p.startsWith('sba504/')).every((p) => gained.some((x) => covers(x, p))), `${kind}: with 'sba504' added, every sba504/ path is covered, so the checks above would fail`);
  }
});

test('scoring and every model-facing source file name no SBA 504 data, and scoring.json has no signal for it', () => {
  assert.doesNotMatch(JSON.stringify(rules.scoring), /sba|504|first mortgage|holdings census/i);
  assert.doesNotMatch(JSON.stringify({ ...rules.triage, health: undefined }), /sba504/i, 'the triage\'s rules name no SBA signal (only its status-page staleness limit does)');
  for (const f of ['score.mjs', 'triage.mjs', 'draft.mjs', 'research.mjs', 'guard.mjs', 'calls.mjs', 'candidates.mjs', 'paper.mjs', 'events.mjs', 'accounts.mjs', 'routes.mjs', 'sweep.mjs']) {
    assert.doesNotMatch(readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8'), /sba504|sba-504/i, `src/${f} must not read the SBA 504 data`);
  }
});

async function world() {
  const dir = makeDir();
  await runFdic({ dir, metros: METROS, fetchImpl: fakeFdic(TABLES()).fetchImpl, quarters: 2, sleep: async () => {}, minIntervalMs: 0, now: NOW });
  runScoring({ dir, buybox: rules.buybox, scoring: rules.scoring, metros: rules.metros, now: NOW, allowPlaceholders: true });
  return dir;
}
const pull = (dir, site, extra = {}) => runSba504({ dir, sba504: { ...rules.config.sba504, minIntervalMs: 0 }, buybox: rules.buybox, metros: rules.metros, fetchImpl: site.fetchImpl, now: NOW, sleep: async () => {}, nowMs: () => 0, ...extra });
const scored = (dir) => { const l = readJson(join(dir, 'candidates', 'latest.json')); return JSON.stringify({ ...l, runId: null, scoredAt: null }); };

test('SBA 504 data changes no score, weight or tier: the same data scores the same with and without it, and scoring cannot load it', async () => {
  const dir = await world();
  const before = scored(dir);
  const paperBefore = readJson(join(dir, 'paper', 'fdic-101.json'));
  const r = await pull(dir, fakeSba({ quarters: [Q1()] }));
  assert.equal(r.outcome, 'ok', JSON.stringify(r));
  const s = await runSba504Search({ dir, sba504: { ...rules.config.sba504, minIntervalMs: 0 }, buybox: rules.buybox, metros: rules.metros, filters: { state: 'UT' }, name: 'utah', fetchImpl: fakeSba({ quarters: [Q1()] }).fetchImpl, now: NOW, sleep: async () => {}, nowMs: () => 0 });
  assert.equal(s.saved.stored, true);
  assert.ok(readSba504Bank({ dir, key: 'fdic:101' }), 'the bank (the fake FDIC list\'s bank 101) has a summary');
  runScoring({ dir, buybox: rules.buybox, scoring: rules.scoring, metros: rules.metros, now: NOW, allowPlaceholders: true });
  assert.equal(scored(dir), before, 'every item, score, axis, tier, signal and card the same');
  assert.deepEqual(readJson(join(dir, 'paper', 'fdic-101.json')), paperBefore, 'the paper record is not even rewritten');
  for (const leak of LEAKS) assert.ok(!scored(dir).includes(leak), `the candidate list holds "${leak}"`);
  const snap = snapshotFromDir(dir);
  for (const p of ['sba504/loans.json', 'sba504/banks/fdic-101.json', 'sba504/searches/utah.json', 'sba504/state.json', 'sba504/base/19740.json', 'sba504/base/31080.json']) assert.ok(snap.docs[p], `${p} is in the data folder`);
  await withUnitOfWork({ load: async () => snap, flush: async () => {} }, LOADS.score, async (root) => {
    for (const p of PATHS) assert.throws(() => readJson(join(root, p)), /was not loaded/, p);
  });
  // The weekly triage never lists it, and the saved search is not read by it.
  const t = runTriage({ dir, rules: rules.triage, now: NOW, metros: rules.metros, scoring: rules.scoring });
  for (const leak of LEAKS) assert.ok(!JSON.stringify(t).includes(leak), `the triage holds "${leak}"`);
});

test('end to end: the drafter and the briefer, inside a unit of work with exactly their load lists, cannot read sba504/, and their input holds nothing from it', async () => {
  const dir = await world();
  await pull(dir, fakeSba({ quarters: [Q1()] }));
  await runSba504Search({ dir, sba504: { ...rules.config.sba504, minIntervalMs: 0 }, buybox: rules.buybox, metros: rules.metros, filters: { status: 'all', state: 'CO' }, name: 'all-colorado', fetchImpl: fakeSba({ quarters: [Q1()] }).fetchImpl, now: NOW, sleep: async () => {}, nowMs: () => 0 });
  const promoted = promote({ dir, key: 'fdic:101', by: 'Pat Example', now: NOW });
  const a = { ...readJson(join(dir, 'accounts', `${promoted.id}.json`)), person: account().person, contact: account().contact };
  writeJson(join(dir, 'accounts', `${a.id}.json`), a);
  for (const leak of LEAKS) assert.ok(!JSON.stringify(a).includes(leak), `the account holds "${leak}"`);
  put(dir, 'senders.json', { senders: [SENDER] });
  put(dir, `facts/${a.id}.json`, [{ id: `${a.id}:F1`, kind: 'intent', claim: 'The bank says it intends to reduce its loan concentrations.', quote: 'intends to reduce', url: 'https://example.test/q3', publisher: 'Example', published: '2026-10-28', tier: 'company', use: 'draft', asset_specific: false }]);
  put(dir, `research/${a.id}.json`, { account: a.id, riskScreen: { approach: 'ok', reasons: [], finding_ids: [] }, personCheck: { status: 'confirmed' } });
  put(dir, 'touches.jsonl', `${JSON.stringify({ type: 'touch', accountId: a.id, step: 1, channel: 'letter', sender: 'pat', date: '2026-11-10' })}\n`);
  const snap = snapshotFromDir(dir);
  for (const p of PATHS.filter((x) => ['sba504/loans.json', 'sba504/banks/fdic-101.json', 'sba504/review.json', 'sba504/state.json', 'sba504/changes.jsonl'].includes(x))) assert.ok(snap.docs[p] || snap.logs[p], `${p} is in the data folder`);
  assert.ok(snap.docs['sba504/searches/all-colorado.json']);
  const blind = (root) => { for (const p of [...PATHS, 'sba504/searches/all-colorado.json']) assert.throws(() => readJson(join(root, p)), /was not loaded/, p); };
  const { result: d } = await withUnitOfWork({ load: async () => snap, flush: async () => {} }, LOADS.draft, async (root) => {
    blind(root);
    return runDrafter({ client: null, dir: root, account: a, channel: 'email', step: 2, senderId: 'pat', date: '2026-11-16', ctx: loadContext({ dir: root, config: rules.config, env: {} }), rules, dryRun: true });
  });
  assert.equal(d.dryRun, true, JSON.stringify(d));
  for (const leak of LEAKS) assert.ok(!`${d.system}\n${d.user}`.includes(leak), `drafter input leaked "${leak}"`);
  const { result: b } = await withUnitOfWork({ load: async () => snap, flush: async () => {} }, LOADS.research, async (root) => {
    blind(root);
    return runBriefer({ client: null, dir: root, account: a, models: models(), playbooks: rules.playbooks, now: NOW, dryRun: true });
  });
  assert.equal(b.dryRun, true);
  for (const leak of LEAKS) assert.ok(!`${b.system}\n${b.user}`.includes(leak), `briefer prompt leaked "${leak}"`);
});

test('the raw files kept on the command line (cache/) are never in a snapshot, so a push to the platform leaves them out', () => {
  const dir = makeDir();
  put(dir, 'sba504/state.json', { asOf: '2026-09-30' });
  mkdirSync(join(dir, LOCAL_ONLY, 'sba504', '2026-09-30'), { recursive: true });
  writeFileSync(join(dir, LOCAL_ONLY, 'sba504', '2026-09-30', 'f.csv'), '"a","b"\r\n"Zephyrine","Quillon"\r\n');
  const snap = snapshotFromDir(dir);
  assert.deepEqual(Object.keys(snap.docs), ['sba504/state.json']);
  assert.deepEqual([Object.keys(snap.texts), Object.keys(snap.logs)], [[], []], 'not as a text document either');
  assert.equal(LOCAL_ONLY, 'cache');
  assert.equal(sba504Paths(dir).base, join(dir, 'sba504'), 'the area is sba504/, not inside loans/');
});

test('the base (sba504/base/<cbsa>.json) is loaded by the source\'s own list alone, is in a snapshot with the rest of sba504/, and the raw files it was built from still are not', async () => {
  const dir = await world();
  await pull(dir, fakeSba({ quarters: [Q1()] }));
  mkdirSync(join(dir, LOCAL_ONLY, 'sba504', '2026-09-30'), { recursive: true });
  writeFileSync(join(dir, LOCAL_ONLY, 'sba504', '2026-09-30', 'f.csv'), '"a","b"\r\n"Zephyrine","Quillon"\r\n');
  const snap = snapshotFromDir(dir, LOADS.sba504);
  const base = Object.keys(snap.docs).filter((p) => p.startsWith('sba504/base/')).sort();
  assert.deepEqual(base, ['sba504/base/12420.json', 'sba504/base/19740.json', 'sba504/base/29820.json', 'sba504/base/31080.json', 'sba504/base/38060.json', 'sba504/base/41740.json']);
  assert.ok(!Object.keys({ ...snap.docs, ...snap.texts }).some((p) => p.startsWith('cache/')), 'the raw files never reach a snapshot, so never the database');
  assert.deepEqual(Object.entries(LOADS).filter(([, l]) => l.some((x) => covers(x, 'sba504/base/31080.json'))).map(([k]) => k), ['sba504'], 'only the source\'s own action loads the base');
  assert.ok(JSON.stringify(snap.docs['sba504/base/19740.json']).includes('4417 Quillon Way'), 'the base holds the site fields (principals only)');
  assert.ok(!JSON.stringify(snap.docs['sba504/base/19740.json']).includes('Zephyrine'), 'and never a borrower\'s name');
  const full = snapshotFromDir(dir);
  assert.ok(!Object.keys(full.docs).some((p) => p.startsWith('cache/')));
});

// The brand route is the one deliberate, narrow widening of "only the SBA 504 action reads SBA 504 data": the routes action reads ONE document, its
// own bank's file (counts and dollars by franchise name). Proved on a real pull: it cannot read the loans, the base, a saved search, the review
// list, the state or another bank's file, and what it reads holds no address, borrower or loan id.
test('the routes action reads only its own bank\'s SBA 504 file, built from a real pull; the loans, the base, the review list and other banks stay unloaded', async () => {
  const dir = await world();
  await pull(dir, fakeSba({ quarters: [Q1()] }));
  await runSba504Search({ dir, sba504: { ...rules.config.sba504, minIntervalMs: 0 }, buybox: rules.buybox, metros: rules.metros, filters: { state: 'UT' }, name: 'utah', fetchImpl: fakeSba({ quarters: [Q1()] }).fetchImpl, now: NOW, sleep: async () => {}, nowMs: () => 0 });
  const a = { ...account(), id: 'brand-bank', institutionKey: 'fdic:101' };
  put(dir, 'accounts/brand-bank.json', a);
  put(dir, 'senders.json', { senders: [SENDER] });
  put(dir, 'suppression.json', { entries: [] });
  const prefixes = routesLoads('brand-bank', 'fdic:101');
  assert.deepEqual(prefixes.filter((p) => p.startsWith('sba504')), ['sba504/banks/fdic-101.json']);
  const snap = snapshotFromDir(dir);
  const other = Object.keys(snap.docs).find((p) => /^sba504\/banks\/fdic-\d+\.json$/.test(p) && p !== 'sba504/banks/fdic-101.json');
  const { result } = await withUnitOfWork({ load: async () => snap, flush: async () => {} }, prefixes, async (root) => {
    for (const p of ['sba504/loans.json', 'sba504/review.json', 'sba504/state.json', 'sba504/changes.jsonl', 'sba504/searches/utah.json', 'sba504/base/19740.json', ...(other ? [other] : [])]) assert.throws(() => readJson(join(root, p)), /was not loaded/, p);
    return buildRoutes({ dir: root, id: 'brand-bank', rules, now: NOW, env: {} });
  });
  const brands = result.routes.filter((r) => r.type === 'brand');
  assert.ok(brands.some((r) => r.target.name === 'Example Inns'), 'the invented brand is a route');
  const text = JSON.stringify(result);
  for (const leak of ['Zephyrine', 'Quillon', 'Mesa Drive', '4417', 'Example Development Company', 'sba504:']) assert.ok(!text.includes(leak), `the routes record holds "${leak}"`);
  // Scoring and the triage still read neither the bank file nor the routes.
  for (const p of ['sba504/banks/fdic-101.json', 'routes/brand-bank.json']) { assert.ok(!LOADS.score.some((x) => covers(x, p)), `score covers ${p}`); assert.ok(!LOADS.triage.some((x) => covers(x, p)), `triage covers ${p}`); }
});
