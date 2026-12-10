// Deals (docs/underwriting.md) are asset and loan detail for the firm's principals only. No model-facing step loads deals/: not the briefer, the
// drafter, approval, call prep, call notes, the call desk, the sweep, the triage, scoring, routes, the people directory or the contact book.
// Proved as test/people-handoff.test.mjs proves it for its folder:
//   - every entry of LOADS, and every narrowing function, is walked: deals/ is read by exactly `deals`, `dealShow`, the start-from-a-row lists
//     (dealStartLoads) and `forget`, and by no other;
//   - the test can fail: a deliberately widened copy of each model-facing list is caught by the same check;
//   - no source file outside the deal modules (and the two lists, uow.mjs and forget.mjs) names deals/ or imports the calculator, and no worker
//     job kind runs on it;
//   - end to end: the briefer, the drafter and call prep, in a unit of work with exactly their load lists, cannot read a deal, and what they
//     send holds nothing from it.
// The names, streets and numbers are invented and distinctive, so a leak is easy to spot.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join, relative } from 'node:path';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { models, put } from './kit.mjs';
import { rules, ID, setup } from './calls-kit.mjs';
import { readJson } from '../src/store.mjs';
import { LOADS, withUnitOfWork, snapshotFromDir, callDeskLoads, recordLoads, contactLoads, calibrationLoads, sendLoads, dealLoads, dealShowLoads, dealStartLoads, covers } from '../src/uow.mjs';
import { loadContext } from '../src/guard.mjs';
import { runDrafter } from '../src/draft.mjs';
import { runBriefer } from '../src/research.mjs';
import { runCallPrep, callLoads } from '../src/calls.mjs';
import { routesLoads } from '../src/routes.mjs';
import { triageLoads } from '../src/triage.mjs';
import { sweepLoads } from '../src/sweep.mjs';
import { peopleLoads } from '../src/people.mjs';
import { contactbookLoads } from '../src/contactbook.mjs';
import { createDeal, saveRun } from '../src/deals.mjs';

const NOW = new Date('2026-11-14T15:00:00Z');
const PATHS = ['deals/deal-0a1b2c3d4e.json', 'deals/deal-0a1b2c3d4e/run-0001.json', 'deals/'];
const LEAKS = ['Zephyr Test Hotel', '100 Example Street', 'Testville', 'deal-0a1b2c3d4e', 'deals/', '9000000', '8,000,000', 'Zephyr'];
const OWN = ['deals', 'dealShow', 'forget'];
const KEY = 'fdic:99999';
const ROWS = ['cmbs:1234567:7', 'sba504:0123456789abcdef0123', 'example-county:2026-777001'];

const MODEL_FACING = () => ({
  research: LOADS.research, draft: LOADS.draft, approve: LOADS.approve, pilot: LOADS.pilot, callDesk: LOADS.callDesk, callDeskNarrowed: callDeskLoads(ID),
  sweep: LOADS.sweep, sweepSelect: LOADS.sweepSelect, sweepLoads: sweepLoads(), triage: LOADS.triage, triageNarrowed: triageLoads('2026-11-14'),
  score: LOADS.score, candidates: LOADS.candidates, routes: LOADS.routes, routesNarrowed: routesLoads(ID, KEY), record: LOADS.record, recordNarrowed: recordLoads(ID),
  send: LOADS.send, sendNarrowed: sendLoads(ID), person: LOADS.person, personNarrowed: contactLoads('person', ID), domain: LOADS.domain, verify: LOADS.verify, outcomes: LOADS.outcomes,
  peopleBuild: LOADS.peopleBuild, peopleShow: LOADS.peopleShow, peopleBuildNarrowed: peopleLoads('build', KEY, [ID]), peopleShowNarrowed: peopleLoads('show', KEY),
  contactbook: LOADS.contactbook, contactbookWrite: contactbookLoads('write', ID), contactbookShow: contactbookLoads('show', ID), calibration: calibrationLoads('0123456789abcdef'),
  ...Object.fromEntries(['callPrep', 'callNotes', 'callExtract', 'callConfirm'].flatMap((k) => [[k, LOADS[k]], [`${k}Narrowed`, callLoads(k, ID)]])),
});

test('LOADS: deals/ is read by exactly `deals`, `dealShow`, the start-from-a-row lists and `forget`, and by no model-facing list, narrowed or not', () => {
  for (const [kind, list] of Object.entries(MODEL_FACING())) for (const p of PATHS) assert.ok(!list.some((x) => covers(x, p)), `${kind} covers ${p}`);
  const seen = [];
  for (const [kind, list] of Object.entries(LOADS)) {
    assert.ok(!list.includes(''), `${kind} loads everything`);
    const reads = PATHS.some((p) => list.some((x) => covers(x, p)));
    assert.equal(reads, OWN.includes(kind), `${kind}: ${reads ? 'covers deals/' : 'does not'}`);
    if (reads) seen.push(kind);
  }
  assert.deepEqual(seen.sort(), [...OWN].sort());
  assert.deepEqual(LOADS.deals, ['deals/']);
  assert.deepEqual(LOADS.dealShow, ['deals/', 'sources/edgar/loans.json']);
  // The narrowing functions: one deal, with or without the stored CMBS loans, and each start from a row.
  assert.deepEqual(dealLoads('deal-0a1b2c3d4e'), ['deals/deal-0a1b2c3d4e.json', 'deals/deal-0a1b2c3d4e/']);
  assert.deepEqual(dealShowLoads('deal-0a1b2c3d4e'), [...dealLoads('deal-0a1b2c3d4e'), 'sources/edgar/loans.json']);
  for (const row of ROWS) assert.ok(dealStartLoads(row).every((p) => p === 'deals/' || !p.startsWith('deals')), row);
  // The lists deals reads from, besides its own folder, are single documents (a county's, the stored CMBS loans, the SBA 504 loans): never a folder of them.
  for (const row of ROWS) for (const p of dealStartLoads(row).slice(1)) assert.ok(p.endsWith('.json'), `${row}: ${p}`);
  // The model-facing lists read none of the stores deals read from by this route either: the briefer, the drafter and call prep cannot see the stored CMBS loans.
  for (const kind of ['research', 'draft', 'approve', 'callPrep', 'callDesk']) assert.ok(!LOADS[kind].some((x) => covers(x, 'sources/edgar/loans.json') || covers(x, 'sba504/loans.json') || covers(x, 'loans/docs/example-county.json')), `${kind} reads a source a deal copies from`);
});

test('the test can fail: with "deals" added to any model-facing list, the engine\'s covers reads it as the folder and the check above would fail', () => {
  assert.ok(covers('deals', 'deals/deal-0a1b2c3d4e.json'));
  assert.ok(covers('deals/', 'deals/deal-0a1b2c3d4e/run-0001.json'));
  assert.ok(!covers('deal', 'deals/deal-0a1b2c3d4e.json'), 'not a longer name that merely starts with it');
  assert.ok(!covers('people/', 'deals/deal-0a1b2c3d4e.json'));
  for (const [kind, list] of Object.entries(MODEL_FACING())) {
    const widened = [...list, 'deals'];
    assert.ok(PATHS.every((p) => widened.some((x) => covers(x, p))), `${kind}: widened, every path is covered`);
    assert.ok(!PATHS.some((p) => list.some((x) => covers(x, p))), `${kind}: the real list covers none`);
  }
});

const walk = (dir) => readdirSync(dir).flatMap((f) => { const p = join(dir, f); if (f === 'node_modules' || f === '.next') return []; return statSync(p).isDirectory() ? walk(p) : [p]; });
const ROOT = new URL('..', import.meta.url).pathname;

test('no source file outside the deal modules names deals/ or imports the calculator, no web file outside the deals pages and their helpers does, and no worker job runs on deals', () => {
  const NAMED = /['"`]deals\/|dealLoads|dealShowLoads|dealStartLoads|LOADS\.deal|\/(?:deals|underwrite|comps|dealfields)\.mjs/;
  const SRC_OK = new Set(['src/deals.mjs', 'src/underwrite.mjs', 'src/comps.mjs', 'src/dealfields.mjs', 'src/uow.mjs', 'src/forget.mjs']);
  const files = [...walk(join(ROOT, 'src')), join(ROOT, 'cli.mjs'), ...walk(join(ROOT, 'scripts'))].filter((f) => /\.m?js$/.test(f));
  let checked = 0;
  for (const f of files) {
    const rel = relative(ROOT, f);
    if (SRC_OK.has(rel)) continue;
    checked++;
    assert.doesNotMatch(readFileSync(f, 'utf8'), NAMED, `${rel} must not read deals`);
  }
  assert.ok(checked > 40, `checked ${checked} files`);
  // The web app: the deals page and its own helpers, and nothing else, reads them. (The navigation names the page address /deals, not the folder.)
  const WEB_OK = (rel) => rel.startsWith('web/app/deals/') || /^web\/lib\/deals-[a-z]+\.mjs$/.test(rel) || /^web\/test\/deals[a-z-]*\.test\.mjs$/.test(rel);
  for (const f of [...walk(join(ROOT, 'web/app')), ...walk(join(ROOT, 'web/lib'))].filter((x) => /\.(m?js|jsx)$/.test(x))) {
    const rel = relative(ROOT, f);
    if (WEB_OK(rel)) continue;
    assert.doesNotMatch(readFileSync(f, 'utf8'), NAMED, `${rel} must not read deals`);
  }
  // The platform's worker runs no job on deals: its job kinds name none, and the database's list of kinds names none.
  const worker = readFileSync(join(ROOT, 'src/platform/worker.mjs'), 'utf8');
  assert.doesNotMatch(worker, /deal/i);
  assert.doesNotMatch(JSON.stringify(rules.scoring), /deals\/|underwrit/i);
  assert.doesNotMatch(JSON.stringify(rules.triage), /deals\/|underwrit/i);
  assert.doesNotMatch(JSON.stringify(rules.playbooks), /deals\/|underwrit/i);
  const migrations = walk(join(ROOT, 'supabase/migrations')).map((f) => readFileSync(f, 'utf8')).join('\n');
  assert.doesNotMatch(migrations, /deals\.|'deals\.|deal\./i);
});

test('end to end: the briefer, the drafter and call prep, with exactly their load lists, cannot read a deal, and what they send holds nothing from it', async () => {
  const dir = setup({ paper: false });
  const { id } = createDeal({ dir, by: 'Pat Example', now: '2026-11-10T12:00:00.000Z', patch: { property: { type: 'hospitality', name: 'Zephyr Test Hotel', street: '100 Example Street', city: 'Testville', metro: '12420' },
    sourced: { 'property.size': { value: 100, source: 'broker', asOf: '2026-11-01' }, 'loan.balance': { value: 9000000, source: 'bank_tape', asOf: '2026-11-01' }, 'loan.rate': { value: 0.065, source: 'bank_tape', asOf: '2026-11-01' }, 'income.noi': { value: 1200000, source: 'broker', asOf: '2026-11-01' } } } });
  saveRun({ dir, id, by: 'Pat Example', now: '2026-11-10T13:00:00.000Z' });
  put(dir, 'deals/deal-0a1b2c3d4e.json', readJson(join(dir, 'deals', `${id}.json`)));   // a deal at the id the leak list names
  const a = readJson(join(dir, 'accounts', `${ID}.json`));
  const snap = snapshotFromDir(dir);
  assert.ok(Object.keys(snap.docs).some((p) => p.startsWith('deals/')), 'the deals are in the data folder');
  const blind = (root) => { for (const p of [`deals/${id}.json`, `deals/${id}/run-0001.json`, 'deals/deal-0a1b2c3d4e.json']) assert.throws(() => readJson(join(root, p)), /was not loaded/, p); };
  const sees = (r) => `${JSON.stringify(r)}`;
  const { result: d } = await withUnitOfWork({ load: async () => snap, flush: async () => {} }, LOADS.draft, async (root) => {
    blind(root);
    return runDrafter({ client: null, dir: root, account: a, channel: 'linkedin_note', step: 3, senderId: 'pat', date: '2026-11-15', ctx: loadContext({ dir: root, config: { ...rules.config, stopEvents: ['opt_out', 'meeting', 'handoff'] }, env: {} }), rules, dryRun: true });
  });
  assert.equal(d.dryRun, true, JSON.stringify(d));
  for (const leak of LEAKS) assert.ok(!`${d.system}\n${d.user}`.includes(leak), `drafter input leaked "${leak}"`);
  const { result: b } = await withUnitOfWork({ load: async () => snap, flush: async () => {} }, LOADS.research, async (root) => {
    blind(root);
    return runBriefer({ client: null, dir: root, account: a, models: models(), playbooks: rules.playbooks, now: NOW, dryRun: true });
  });
  assert.equal(b.dryRun, true);
  for (const leak of LEAKS) assert.ok(!`${b.system}\n${b.user}`.includes(leak), `briefer prompt leaked "${leak}"`);
  const { result: c } = await withUnitOfWork({ load: async () => snap, flush: async () => {} }, callLoads('callPrep', ID), async (root) => {
    blind(root);
    return runCallPrep({ client: null, dir: root, account: a, date: '2026-11-17', rules, now: NOW, dryRun: true });
  });
  assert.equal(c.dryRun, true);
  for (const leak of LEAKS) assert.ok(!sees(c).includes(leak), `call prep input leaked "${leak}"`);
  // The same prep on the plain data folder (no unit of work), where only the code decides what it reads: still nothing.
  const plain = await runCallPrep({ client: null, dir, account: a, date: '2026-11-17', rules, now: NOW, dryRun: true });
  for (const leak of LEAKS) assert.ok(!sees(plain).includes(leak), `call prep input leaked "${leak}" on the data folder`);
});
