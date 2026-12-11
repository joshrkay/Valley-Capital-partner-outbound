// Deals (docs/underwriting.md) are asset and loan detail for the firm's principals only. No model-facing step loads deals/: not the briefer, the
// drafter, approval, call prep, call notes, the call desk, the sweep, the triage, scoring, routes, the people directory or the contact book.
// Proved as test/people-handoff.test.mjs proves it for its folder:
//   - every entry of LOADS, and every narrowing function, is walked: deals/ is read by exactly `deals`, `dealShow`, the start-from-a-row lists
//     (dealStartLoads) and `forget`, and by no other;
//   - the test can fail: a deliberately widened copy of each model-facing list is caught by the same check;
//   - every exported *Loads function in the source (found by reading the source, called with a range of arguments, none skipped) is checked, not a
//     named list, so a new narrowing function that names deals/ is caught;
//   - no source file outside the deal modules (and the two lists, uow.mjs and forget.mjs) names the deals folder in quotes (deals, deals/), a deal
//     module (deals-*.mjs, deals.mjs, underwrite.mjs, comps.mjs, dealfields.mjs) or a deal load function, and no worker job kind runs on it;
//   - the scan and the walk are themselves checked: each of the forms they exist to catch is fed to them and must be caught.
//   What it does NOT prove: that no code builds the path at run time (a folder name assembled from pieces). The unit of work is what stops that: an
//   action reads only what its load list names, so such a read throws "was not loaded" (the end-to-end test below runs the model-facing actions
//   under exactly their lists).
//   - the deal modules and the deals pages import only an allow-list (static imports, dynamic imports written with a plain string, and the web's
//     engine('src/...') loader), use no createRequire, node:module, eval or new Function, and the modules they import, followed in turn, reach no module
//     that calls a model or sends (see the closure test);
//   - the scan strips comments with a reader that knows strings and regular expressions, so a string such as '/*' cannot hide a later import;
//   - in the deal-side modules and pages only the node: built-ins they use today are allowed (fs, path, crypto, url), and fetch(, new Worker, XMLHttpRequest,
//     WebSocket, sendBeacon and new URL( are flagged (none is used there today), as is any other node: module (child_process, worker_threads, http, https,
//     net, tls, dgram ...).
//   KNOWN LIMIT of every source scan here: a loader alias with a computed path (`const E = engine; E(['src', 'x.mjs'].join('/'))`) is not caught by
//   reading source. The load lists (a unit of work reads only what its list names) and the end-to-end test below are what protect the data then.
//   Also in the deal-side files: getBuiltinModule, process.binding, EventSource and any use of the bare identifier `fetch` (outside strings and comments:
//   `const f = fetch`, `fetch.call(...)`, `globalThis.fetch`) are flagged; none is used there today.
//   KNOWN LIMITS of the same scan: a computed property name (`globalThis['fet' + 'ch']`), a nested template string or a regular expression literal that
//   contains `/*` (the reader can lose its place after it), and the loader alias with a computed path above. Reading source cannot see these; the load
//   lists and the end-to-end test are what protect the data then.
//   - end to end: the briefer, the drafter and call prep, in a unit of work with exactly their load lists, cannot read a deal, and what they
//     send holds nothing from it.
// The names, streets and numbers are invented and distinctive, so a leak is easy to spot.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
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
import { createDeal, saveRun, moveDeal } from '../src/deals.mjs';

const walk = (dir) => readdirSync(dir).flatMap((f) => { const p = join(dir, f); if (f === 'node_modules' || f === '.next') return []; return statSync(p).isDirectory() ? walk(p) : [p]; });
const ROOT = new URL('..', import.meta.url).pathname;
const NOW = new Date('2026-11-14T15:00:00Z');
const PATHS = ['deals/deal-0a1b2c3d4e.json', 'deals/deal-0a1b2c3d4e/run-0001.json', 'deals/'];
// The grade's own words and keys are leaks too: a bank certificate no account holds, the grade rule file's hash and component ids, and the grade sentence.
const LEAKS = ['Zephyr Test Hotel', '100 Example Street', 'Testville', 'deal-0a1b2c3d4e', 'deals/', '9000000', '8,000,000', 'Zephyr', '77777', 'rulesHash', 'marketOccupancy', 'bidRoom', 'incomeSupport', 'holderKind', 'Grade under these assumptions', 'dealgrade', '"stage"', '"moves"', '"to":"researching"', 'incomplete_grade', 'provisional_run'];
const OWN = ['deals', 'dealShow', 'forget'];
const KEY = 'fdic:99999';
const ROWS = ['cmbs:1234567:7', 'sba504:0123456789abcdef0123', 'example-county:2026-777001'];

// ---- The two checks, as functions, so they can be checked themselves ----------------------------------------------------------------------------------
// Text that names the deals folder in quotes ('deals', "deals/", `deals/${id}`), a deal module, or a deal load function.
export const NAMED = /['"`]deals['"`/]|deals-[a-z]+\.mjs|dealgrade|dealstages|\/(?:deals|underwrite|comps|dealfields)\.mjs|dealLoads|dealShowLoads|dealStartLoads|LOADS\.deal/;
const DEALS_PATHS = ['deals/deal-0a1b2c3d4e.json', 'deals/deal-0a1b2c3d4e/run-0001.json', 'deals/'];
// Argument lists to try on every *Loads function: ids, dates, hashes, kinds, banks. A function that none of them satisfies fails the test, so it is looked at.
const TRIES = [[], ['acme-bank'], ['2026-11-14'], ['0123456789abcdef'], ['deal-0a1b2c3d4e'], ['cmbs:1234567:7'], ['sba504:0123456789abcdef0123'], ['example-county:2026-777001'],
  ['callPrep', 'acme-bank'], ['callNotes', 'acme-bank'], ['callExtract', 'acme-bank'], ['callConfirm', 'acme-bank'], ['person', 'acme-bank'], ['write', 'acme-bank'], ['show', 'acme-bank'], ['acme-bank', 'fdic:99999'],
  ['build', 'fdic:99999', ['acme-bank']], ['build', 'fdic:99999'], ['show', 'fdic:99999'], [['19740'], 'my-search'], [[], 'my-search'], ['fdic:99999'],
  [{ county: '08031', street: '4417 E Quillon Way', parcel: '9000000000001' }], [{ county: '48453', metro: '12420', street: '4417 E Quillon Way', zip: '78701' }], [{ parcel: '9000000000001', read: () => ({ map: { '9000000000001': '31' } }) }]];
// Every *Loads function in `table` ({ name: fn }), with the union of the lists it returned for the arguments that worked, or null when none worked.
export function runLoads(table) {
  const out = {};
  for (const [name, fn] of Object.entries(table)) {
    let got = null;
    for (const args of TRIES) { try { const r = fn(...args); if (Array.isArray(r)) got = [...(got ?? []), ...r]; } catch { /* wrong arguments for this function */ } }
    out[name] = got;
  }
  return out;
}
// The functions of `table` whose lists cover a deals path, other than the allowed ones.
export const readersOfDeals = (table, allowed) => Object.entries(runLoads(table)).filter(([name, list]) => !allowed.includes(name) && (list ?? []).some((x) => DEALS_PATHS.some((p) => covers(x, p)))).map(([name]) => name);
// Every exported *Loads function in the source: the names are read from the files, the functions imported.
export async function allLoadsFunctions() {
  const table = {};
  for (const f of walk(join(ROOT, 'src')).filter((x) => x.endsWith('.mjs'))) {
    const names = [...readFileSync(f, 'utf8').matchAll(/export (?:async )?(?:function|const) ([A-Za-z]+Loads)\b/g)].map((m) => m[1]);
    if (!names.length) continue;
    const mod = await import(pathToFileURL(f).href);
    for (const n of names) { assert.equal(typeof mod[n], 'function', `${relative(ROOT, f)}: ${n}`); table[`${relative(ROOT, f)}:${n}`] = mod[n]; }
  }
  return table;
}

const MODEL_FACING = () => ({
  research: LOADS.research, draft: LOADS.draft, approve: LOADS.approve, pilot: LOADS.pilot, callDesk: LOADS.callDesk, callDeskNarrowed: callDeskLoads(ID),
  sweep: LOADS.sweep, sweepSelect: LOADS.sweepSelect, sweepLoads: sweepLoads(), triage: LOADS.triage, triageNarrowed: triageLoads('2026-11-14'),
  score: LOADS.score, candidates: LOADS.candidates, routes: LOADS.routes, routesNarrowed: routesLoads(ID, KEY), record: LOADS.record, recordNarrowed: recordLoads(ID),
  send: LOADS.send, sendNarrowed: sendLoads(ID), person: LOADS.person, personNarrowed: contactLoads('person', ID), domain: LOADS.domain, verify: LOADS.verify, outcomes: LOADS.outcomes,
  peopleBuild: LOADS.peopleBuild, peopleShow: LOADS.peopleShow, peopleBuildNarrowed: peopleLoads('build', KEY, [ID]), peopleShowNarrowed: peopleLoads('show', KEY),
  contactbook: LOADS.contactbook, contactbookWrite: contactbookLoads('write', ID), contactbookShow: contactbookLoads('show', ID), calibration: calibrationLoads('0123456789abcdef'),
  ...Object.fromEntries(['callPrep', 'callNotes', 'callExtract', 'callConfirm'].flatMap((k) => [[k, LOADS[k]], [`${k}Narrowed`, callLoads(k, ID)]])),
});

test('LOADS: deals/ is read by exactly `deals`, `dealShow`, the start-from-a-row lists and `forget`, and by no model-facing list, narrowed or not', async () => {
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
  // Every exported *Loads function in the source, not a named list: only the three deal functions and exact qualification review may cover deals/.
  const table = await allLoadsFunctions();
  const ran = runLoads(table);
  for (const [name, list] of Object.entries(ran)) assert.ok(list && list.length, `${name}: none of the argument lists in TRIES worked; add one so the function is checked`);
  assert.ok(Object.keys(table).length >= 14, `found ${Object.keys(table).length} functions`);
  assert.deepEqual(readersOfDeals(table, ['src/uow.mjs:dealLoads', 'src/uow.mjs:dealShowLoads', 'src/uow.mjs:dealStartLoads', 'src/uow.mjs:opportunityQualificationLoads']), []);
  for (const name of ['src/uow.mjs:dealLoads', 'src/uow.mjs:dealShowLoads', 'src/uow.mjs:dealStartLoads', 'src/uow.mjs:callDeskLoads', 'src/people.mjs:peopleLoads', 'src/sba504.mjs:searchLoads']) assert.ok(name in table, `${name} was found`);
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


test('no source file outside the deal modules names deals/ or imports the calculator, no web file outside the deals pages and their helpers does, and no worker job runs on deals', () => {
  const SRC_OK = new Set(['src/investment-analysis.mjs','src/investment-batch.mjs','src/origination-identity.mjs', 'src/opportunities-recorded-qualification.mjs', 'src/opportunities-qualification.mjs', 'src/opportunities-collateral.mjs', 'src/deals.mjs', 'src/underwrite.mjs', 'src/comps.mjs', 'src/dealfields.mjs', 'src/dealgrade.mjs', 'src/dealstages.mjs', 'src/uow.mjs', 'src/forget.mjs']);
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
    sourced: { 'property.size': { value: 100, source: 'broker', asOf: '2026-11-01' }, 'loan.balance': { value: 9000000, source: 'bank_tape', asOf: '2026-11-01' }, 'loan.rate': { value: 0.065, source: 'bank_tape', asOf: '2026-11-01' }, 'income.noi': { value: 1200000, source: 'broker', asOf: '2026-11-01' }, 'loan.fdicCert': { value: '77777', source: 'principal_estimate', asOf: '2026-11-01' }, 'loan.lien': { value: 'first', source: 'bank_tape', asOf: '2026-11-01' } }, holderKind: 'bank' } });
  saveRun({ dir, id, by: 'Pat Example', now: '2026-11-10T13:00:00.000Z' });   // the run now holds the frozen place and position grade
  // Two stage moves: the deal now has a stage and a history, and the model-facing steps below must show none of it.
  moveDeal({ dir, id, to: 'screened', expectFrom: 'found', seen: readJson(join(dir, 'deals', `${id}.json`)).updatedAt, by: 'Pat Example', now: '2026-11-11T09:00:00.000Z' });
  moveDeal({ dir, id, to: 'researching', expectFrom: 'screened', seen: readJson(join(dir, 'deals', `${id}.json`)).updatedAt, by: 'Pat Example', now: '2026-11-12T09:00:00.000Z' });
  assert.deepEqual(readJson(join(dir, 'deals', `${id}.json`)).moves.map((m) => m.to), ['screened', 'researching']);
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

test('the scan and the walk can fail: each way into deals that they exist to catch is caught, and ordinary code is not', () => {
  const MISSED_BEFORE = [
    "const f = join(dir, 'deals', `${id}.json`);",                     // a path joined from pieces, deals as its own quoted piece
    "import { dealsList } from '../deals-ops.mjs';",                   // an import of the web helper
    'const folder = "deals";',                                         // the folder name in double quotes
    'readJson(`deals/${id}.json`)',                                    // a template literal path
    "readdirSync('deals/')",
    "import { saveRun } from './deals.mjs';",
    "import { underwrite } from '../src/underwrite.mjs';",
    "const l = LOADS.dealShow;",
  ];
  for (const t of MISSED_BEFORE) assert.match(t, NAMED, t);
  // The pattern this test used before missed the first three of these (and a new narrowing function in uow.mjs was not walked at all).
  const OLD_NAMED = /['"`]deals\/|dealLoads|dealShowLoads|dealStartLoads|LOADS\.deal|\/(?:deals|underwrite|comps|dealfields)\.mjs/;
  for (const t of MISSED_BEFORE.slice(0, 3)) assert.doesNotMatch(t, OLD_NAMED, `the old pattern missed: ${t}`);
  for (const t of ["const x = 'dealing with it';", 'a deal is a loan', "join(dir, 'accounts', 'a.json')", 'the deals page', "import { x } from './dealer.mjs';", "const title = 'Deals';"]) assert.doesNotMatch(t, NAMED, t);
  // A new narrowing function that names deals/ is caught by the walk, whatever it is called, and one that does not is not.
  const evil = { 'src/new.mjs:newLoads': (id) => [`accounts/${id}.json`, 'deals/'], 'src/new.mjs:dealLoads': () => ['deals/'], 'src/new.mjs:quietLoads': (id) => [`accounts/${id}.json`] };
  assert.deepEqual(readersOfDeals(evil, ['src/new.mjs:dealLoads']), ['src/new.mjs:newLoads']);
  assert.deepEqual(readersOfDeals({ 'x:oddLoads': (a, b, c, d) => { if (d) return []; throw new Error('wrong arguments'); } }, []), []);
  assert.deepEqual(Object.values(runLoads({ 'x:oddLoads': () => { throw new Error('never works'); } })), [null], 'a function no argument list satisfies is reported, not skipped');
});

test('the grade rules are not in loadRules, and no rule file a model-facing step reads names the grade or deals', () => {
  assert.ok(!Object.keys(rules).some((k) => /grade|deal|underwrit/i.test(k)), `loadRules keys: ${Object.keys(rules).join(', ')}`);
  for (const [name, v] of [['scoring', rules.scoring], ['triage', rules.triage], ['playbooks', rules.playbooks], ['config', rules.config], ['models', rules.models]]) assert.doesNotMatch(JSON.stringify(v), /dealgrade|deals\/|holderKind/, name);
});

test('the grade module is a pure module: it imports only the deal field rules and node: modules', () => {
  const text = readFileSync(join(ROOT, 'src/dealgrade.mjs'), 'utf8');
  const imports = [...text.matchAll(/^import .* from '([^']+)';/gm)].map((m) => m[1]);
  assert.ok(imports.length >= 4);
  for (const i of imports) assert.ok(i.startsWith('node:') || ['./dealfields.mjs', './dealstages.mjs'].includes(i), `dealgrade.mjs imports ${i}`);
  assert.doesNotMatch(text.replace(/\/\/.*$/gm, ''), /fetch\(|process\.env|Date\.now|new Date\(|Math\.random|from '\.\/(score|uow|store|guard|draft|research)/);
});

// ---- What the deal-side modules may import --------------------------------------------------------------------------------------------------------------------
// The deal modules and the deals pages import only each other, node: modules, and the few non-model, non-sending modules they use today. A new import of a
// model-facing or sending module (src/gmailsend.mjs, src/model.mjs, src/draft.mjs ...) must fail here. The web's `engine('src/...')` loader is checked the same
// way: every src path it names must be on the list.
const DEAL_SRC = ['src/investment-analysis.mjs','src/investment-batch.mjs','src/maricopa-sales-layout.mjs','src/maricopa-raw-layout.mjs','src/rollout-proof.mjs', 'src/opportunities-rollout.mjs', 'src/opportunities-pilot.mjs', 'src/origination-identity.mjs', 'src/opportunities-recorded-qualification.mjs', 'src/opportunities-qualification.mjs', 'src/origination-recorded-debt.mjs', 'src/opportunities-market.mjs', 'src/origination-assessor.mjs', 'src/opportunities.mjs', 'src/opportunities-collateral.mjs', 'src/deals.mjs', 'src/dealgrade.mjs', 'src/dealfields.mjs', 'src/dealstages.mjs', 'src/comps.mjs', 'src/underwrite.mjs', 'src/area.mjs', 'src/denver.mjs', 'src/austin.mjs', 'src/place.mjs', 'src/streets.mjs'];   // src/place.mjs: the pure helpers Denver and Austin share (never src/sources/place.mjs). src/area.mjs: the pure area module (never src/sources/area.mjs, which fetches)
const IMPORT_OK = new Set([
  'web/lib/deals-investment.mjs','web/app/deals/investment/page.jsx','web/app/deals/investment/compute/route.js','web/app/deals/investment/investment-form.jsx',
  ...DEAL_SRC, 'src/guard.mjs', 'src/candidates.mjs', 'src/lenders.mjs', 'src/edgar-codes.mjs', 'src/sources/parcels/colorado.mjs', 'src/rules.mjs', 'src/store.mjs', 'src/paths.mjs', 'src/loans.mjs', 'src/uow.mjs',                                   // what the engine side imports today
  'web/lib/opportunities-pages.mjs', 'web/lib/opportunity-recorded-qualification.mjs', 'web/app/opportunities/recorded-qualification/page.jsx', 'web/app/opportunities/recorded-qualification/actions.js', 'web/lib/opportunity-qualification.mjs', 'web/lib/opportunity-pilot.mjs', 'web/lib/opportunity-rollout.mjs','web/app/opportunities/rollout/page.jsx', 'web/app/opportunities/pilot-report/page.jsx', 'web/app/opportunities/qualify/[id]/page.jsx', 'web/app/opportunities/qualify/[id]/actions.js', 'web/app/opportunities/page.jsx', 'web/app/opportunities/collateral-review.jsx', 'web/app/opportunities/market-benchmarks.jsx', 'web/app/opportunities/sec-evidence.jsx', 'web/app/opportunities/maricopa-sales-section.jsx','web/app/opportunities/maricopa-section.jsx', 'web/app/opportunities/recorded-debt-section.jsx', 'web/lib/engine.mjs', 'web/lib/session.mjs', 'web/app/ui.jsx', 'web/lib/deals-ops.mjs', 'web/lib/deals-pages.mjs', 'web/lib/deals-actions.mjs', 'web/lib/deals-view.mjs', 'web/lib/deals-board.mjs', 'web/lib/deals-area.mjs', 'web/lib/deals-denver.mjs', 'web/lib/deals-austin.mjs',   // the web side
  'web/app/deals/actions.js', 'web/app/deals/page.jsx', 'web/app/deals/[id]/page.jsx', 'web/app/deals/[id]/inputs-form.jsx', 'web/app/deals/[id]/comps-panel.jsx', 'web/app/deals/[id]/outputs.jsx', 'web/app/deals/[id]/grade.jsx',
  'web/app/deals/board.jsx', 'web/app/deals/move-forms.jsx', 'web/app/deals/[id]/stage-panel.jsx', 'web/app/deals/[id]/area-panel.jsx', 'web/app/deals/[id]/denver-panel.jsx', 'web/app/deals/[id]/austin-panel.jsx',
]);
const EXTERNAL_OK = new Set(['react', 'next/navigation', 'next/headers']);
const NODE_OK = new Set(['node:fs', 'node:path', 'node:crypto', 'node:url']);   // the built-ins the deal-side files use today
const FORBIDDEN_CALLS = /\bfetch\s*\(|\bnew\s+Worker\b|\bXMLHttpRequest\b|\bWebSocket\b|\bsendBeacon\b|\bnew\s+URL\s*\(/;

// Source text without its comments, read the way JavaScript reads it: a quote opens a string (to the same quote, or the end of the line), a backtick a
// template, and a slash where a value is expected a regular expression, so '/*' in a string or in a pattern does not open a comment.
// With `blank`, the inside of every string, template and regular expression is also replaced by spaces, so a word in a string is not read as code.
export function stripComments(text, blank = false) {
  const keep = (t) => (blank ? t[0] + ' '.repeat(Math.max(0, t.length - 2)) + t.slice(-1) : t);
  let out = '', i = 0, prev = '';
  const n = text.length;
  const REGEX_AFTER = new Set(['', '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^']);
  while (i < n) {
    const c = text[i], d = text[i + 1];
    if (c === '/' && d === '/') { while (i < n && text[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') { const e = text.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; out += ' '; continue; }
    if (c === '"' || c === "'") { let j = i + 1; while (j < n && text[j] !== c && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1; out += keep(text.slice(i, j + 1)); i = j + 1; prev = c; continue; }
    if (c === '`') { let j = i + 1; while (j < n && text[j] !== '`') j += text[j] === '\\' ? 2 : 1; out += keep(text.slice(i, j + 1)); i = j + 1; prev = c; continue; }
    if (c === '/' && REGEX_AFTER.has(prev)) { let j = i + 1, cls = false; while (j < n && text[j] !== '\n' && (cls || text[j] !== '/')) { if (text[j] === '\\') j++; else if (text[j] === '[') cls = true; else if (text[j] === ']') cls = false; j++; } out += keep(text.slice(i, j + 1)); i = j + 1; prev = '/'; continue; }
    out += c; if (!/\s/.test(c)) prev = c; i++;
  }
  return out;
}
const ENGINE_OK = new Set(['src/investment-batch.mjs','src/maricopa-sales-layout.mjs','src/opportunities-rollout.mjs', 'src/origination-identity.mjs', 'src/opportunities-recorded-qualification.mjs', 'src/opportunities-qualification.mjs', 'src/opportunities.mjs', 'src/opportunities-collateral.mjs', 'src/area.mjs', 'src/denver.mjs', 'src/austin.mjs', 'src/place.mjs', 'src/streets.mjs', 'src/uow.mjs', 'src/store.mjs', 'src/deals.mjs', 'src/dealfields.mjs', 'src/dealstages.mjs', 'src/underwrite.mjs', 'src/comps.mjs', 'src/dealgrade.mjs']);

// The problems in one file's source text: an import (static, or dynamic with a plain string) that is not on the list, a dynamic import or require with
// an argument that is not a plain string, createRequire or node:module, eval or new Function, an `engine('src/...')` path that is not on the engine list,
// a `src/...mjs` path named anywhere that is not.
export function importProblems(rel, text) {
  const code = stripComments(text);
  const bare = stripComments(text, true);   // no comments and no text inside strings: only what is run
  const out = [];
  const resolveRel = (spec) => { const parts = [...rel.split('/').slice(0, -1)]; for (const s of spec.split('/')) { if (s === '..') parts.pop(); else if (s !== '.') parts.push(s); } return parts.join('/'); };
  const checkSpec = (spec, how) => {
    if (spec === 'node:module' || spec === 'module') { out.push(`${rel} imports node:module`); return; }
    if (spec.startsWith('node:')) { if (!NODE_OK.has(spec)) out.push(`${rel} ${how} ${spec}, which no deal-side file uses today`); return; }
    if (EXTERNAL_OK.has(spec)) return;
    if (!spec.startsWith('.')) { out.push(`${rel} ${how} the package ${spec}`); return; }
    const target = resolveRel(spec);
    if (!IMPORT_OK.has(target)) out.push(`${rel} ${how} ${target}`);
  };
  for (const m of code.matchAll(/(?:^|[;\s])(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|(?:^|[;\s])import\s*['"]([^'"]+)['"]/gm)) checkSpec(m[1] ?? m[2], 'imports');
  for (const m of code.matchAll(/\bimport\s*\(\s*(['"])([^'"]*)\1\s*\)/g)) checkSpec(m[2], 'dynamically imports');   // a plain string is held to the same list
  for (const m of code.matchAll(/\bimport\s*\(\s*([^)]*)\)/g)) if (!/^(['"])[^'"]*\1\s*$/.test(m[1].trim())) out.push(`${rel} has a dynamic import with an argument that is not a plain string: ${m[1].trim().slice(0, 30)}`);
  for (const m of code.matchAll(/\brequire\s*\(/g)) out.push(`${rel} uses require`);
  for (const m of code.matchAll(/\bcreateRequire\b/g)) out.push(`${rel} uses createRequire`);
  for (const m of code.matchAll(/\beval\s*\(/g)) out.push(`${rel} uses eval`);
  for (const m of code.matchAll(new RegExp(FORBIDDEN_CALLS.source, 'g'))) out.push(`${rel} uses ${m[0].trim()}`);
  // The bare words that reach the network or the platform without an import: any use of the identifier fetch (fetch.call, const f = fetch, globalThis.fetch).
  for (const m of bare.matchAll(/\b(getBuiltinModule|process\s*\.\s*binding|EventSource|fetch)\b/g)) out.push(`${rel} uses ${m[1].replace(/\s+/g, '')}`);
  for (const m of code.matchAll(/\bnew\s+Function\s*\(/g)) out.push(`${rel} uses new Function`);
  // The `engine` identifier may appear in a deal-side file only as the import of the loader and as an immediate call with a string literal that starts 'src/': never
  // an alias, `.call`, `.map(engine)`, `Reflect.apply`, a `globalThis[...]` lookup, or `import.meta.resolve`. (A computed property name is still out of reach of reading source.)
  for (const m of bare.matchAll(/\bengine\b/g)) {
    const before = bare.slice(Math.max(0, m.index - 40), m.index), after = bare.slice(m.index + 6);
    const importLine = /import\s*\{[^}]*$/.test(before) && /^\s*[,}]/.test(after);
    const call = /^\s*\(\s*(['"`])src\//.test(code.slice(m.index + 6));   // `code` and `bare` have the same offsets: only the inside of strings differs
    if (!importLine && !call) out.push(`${rel} uses the engine loader other than as a call with a string literal starting 'src/'`);
  }
  for (const m of bare.matchAll(/\bReflect\s*\.\s*apply\b|\bglobalThis\s*\[|\bimport\.meta\.resolve\b/g)) out.push(`${rel} uses ${m[0].replace(/\s+/g, '')}`);
  for (const m of code.matchAll(/\bengine\s*\(\s*([^)]*)\)/g)) { const a = m[1].trim(); if (!/^(['"])src\/[A-Za-z0-9_./-]+\1$/.test(a)) out.push(`${rel} calls engine() with ${a.slice(0, 30)}, not a plain src path`); }
  for (const m of code.matchAll(/['"`](src\/[A-Za-z0-9_./-]+\.mjs)['"`]/g)) if (!ENGINE_OK.has(m[1]) && !IMPORT_OK.has(m[1])) out.push(`${rel} names ${m[1]}`);
  return out;
}

// The published market benchmarks panel on the deal page (display only): its panel component and its wording module are deal-side web files, like the area panel and deals-area.mjs.
// Added as separate statements so the long lists above stay untouched. The engine module it loads, src/opportunities-market.mjs, is already on DEAL_SRC.
// Shared arithmetic and the private pilot stay under the same non-model, non-sending import checks.
for (const path of ['src/sample-stats.mjs', 'src/property-comp-pilot.mjs']) { DEAL_SRC.push(path); IMPORT_OK.add(path); }
IMPORT_OK.add('web/lib/deals-market.mjs');
IMPORT_OK.add('web/app/deals/[id]/market-panel.jsx');
IMPORT_OK.add('web/lib/deals-submarket.mjs');   // the recorded sub-markets' pure functions and words: imports nothing
IMPORT_OK.add('web/app/deals/[id]/opportunity-links.jsx');   // the two links to the opportunity review and the sentence beside them: imports only deals-market.mjs

test('the deal-side modules and the deals pages import only the allow-list; a model-facing or sending import fails, and the checker is itself checked', () => {
  const files = [...DEAL_SRC, 'web/lib/opportunities-pages.mjs', 'web/lib/opportunity-recorded-qualification.mjs', 'web/app/opportunities/recorded-qualification/page.jsx', 'web/app/opportunities/recorded-qualification/actions.js', 'web/lib/opportunity-qualification.mjs', 'web/lib/opportunity-pilot.mjs', 'web/lib/opportunity-rollout.mjs','web/app/opportunities/rollout/page.jsx', 'web/app/opportunities/pilot-report/page.jsx', 'web/app/opportunities/qualify/[id]/page.jsx', 'web/app/opportunities/qualify/[id]/actions.js', 'web/app/opportunities/page.jsx', 'web/app/opportunities/collateral-review.jsx', 'web/app/opportunities/market-benchmarks.jsx', 'web/app/opportunities/sec-evidence.jsx', 'web/app/opportunities/maricopa-sales-section.jsx','web/app/opportunities/maricopa-section.jsx', 'web/app/opportunities/recorded-debt-section.jsx', ...walk(join(ROOT, 'web/lib')).map((f) => relative(ROOT, f)).filter((f) => /^web\/lib\/deals-[a-z]+\.mjs$/.test(f)), ...walk(join(ROOT, 'web/app/deals')).map((f) => relative(ROOT, f)).filter((f) => /\.(jsx|js)$/.test(f))];
  assert.ok(files.length >= 16, `checked ${files.length} files`);
  for (const f of files) assert.deepEqual(importProblems(f, readFileSync(join(ROOT, f), 'utf8')), [], f);
  // Every file the allow-list names exists, so the list cannot go stale and silently allow a path.
  for (const f of IMPORT_OK) assert.ok(statSync(join(ROOT, f)).isFile(), f);
  // The checker catches what it exists to catch.
  const BAD = [
    ['src/deals.mjs', "import { sendOne } from './gmailsend.mjs';"],
    ['src/dealgrade.mjs', "import { callModel } from './model.mjs';"],
    ['src/comps.mjs', "import { runDrafter } from './draft.mjs';"],
    ['src/underwrite.mjs', "import { runBriefer } from './research.mjs';"],
    ['src/deals.mjs', "export * from './mailbox.mjs';"],
    ['src/deals.mjs', "import './gmailsend.mjs';"],
    ['src/dealfields.mjs', "import Anthropic from '@anthropic-ai/sdk';"],
    ['web/lib/deals-ops.mjs', "const m = await engine('src/gmailsend.mjs');"],
    ['web/lib/deals-ops.mjs', "const [a, b] = await Promise.all(['src/uow.mjs', 'src/model.mjs'].map(engine));"],
    ['web/lib/deals-ops.mjs', 'const x = await engine(name);'],
    ['web/lib/deals-ops.mjs', "import { sendDraft } from '../../src/gmailsend.mjs';"],
    ['web/app/deals/page.jsx', "import { approve } from '../../lib/ops.mjs';"],
    ['web/app/deals/[id]/grade.jsx', "import { send } from '../../drafts/actions.js';"],
    ['src/deals.mjs', 'const m = await import(name);'],
    ['src/deals.mjs', "const m = await import('./' + name);"],
    ['src/deals.mjs', "const r = require('./gmailsend.mjs');"],
    ['web/lib/deals-ops.mjs', "const _x = () => import('../../src/model.mjs');"],                                   // a dynamic import written with a plain string
    ['web/app/deals/[id]/grade.jsx', "const later = import('../../../lib/ops.mjs');"],
    ['src/deals.mjs', "const m = await import('./gmailsend.mjs');"],
    ['src/dealgrade.mjs', "const m = await import('@anthropic-ai/sdk');"],
    ['src/deals.mjs', "import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);"],
    ['web/lib/deals-ops.mjs', "import module from 'module';"],
    ['src/comps.mjs', "const r = createRequire(import.meta.url)('./model.mjs');"],
    ['src/underwrite.mjs', "const f = eval('1 + 1');"],
    ['web/lib/deals-view.mjs', "const f = new Function('a', 'return a');"],
    ['web/app/deals/page.jsx', "const g = new   Function('return 1')();"],
    ['src/deals.mjs', "const a = '/*';\nimport { send } from './gmailsend.mjs';\nconst b = '*/';"],                  // a string that holds /* cannot hide an import
    ['src/deals.mjs', "const re = /\\/\\*/;\nimport { send } from './gmailsend.mjs';\nconst x = 1; // */"],
    ['web/lib/deals-ops.mjs', "const a = `/*`;\nconst m = await import('../../src/model.mjs');\nconst b = `*/`;"],
    ['src/deals.mjs', "import { exec } from 'node:child_process';"],
    ['src/deals.mjs', "import { Worker } from 'node:worker_threads';"],
    ['src/dealgrade.mjs', "import http from 'node:http';"],
    ['src/dealgrade.mjs', "import https from 'node:https';"],
    ['src/comps.mjs', "import net from 'node:net';"],
    ['src/comps.mjs', "import tls from 'node:tls';"],
    ['src/underwrite.mjs', "import dgram from 'node:dgram';"],
    ['src/underwrite.mjs', "import os from 'node:os';"],
    ['web/lib/deals-ops.mjs', "const r = await fetch('https://example.test/x');"],
    ['web/lib/deals-view.mjs', "const w = new Worker('./x.js');"],
    ['web/app/deals/page.jsx', "const x = new XMLHttpRequest();"],
    ['web/app/deals/page.jsx', "const s = new WebSocket('wss://example.test');"],
    ['web/app/deals/[id]/grade.jsx', "navigator.sendBeacon('/x', 'y');"],
    ['src/dealfields.mjs', "const u = new URL('https://example.test');"],
    ['web/lib/deals-ops.mjs', "import { runArea } from '../../src/sources/area.mjs';"],
    ['web/lib/deals-ops.mjs', "const m = await import(`../../src/sources/area.mjs`);"],
    ['web/lib/deals-ops.mjs', "const E = engine;\nconst m = await E('src/uow.mjs');"],
    ['web/lib/deals-ops.mjs', "const m = await engine.call(null, 'src/uow.mjs');"],
    ['web/lib/deals-ops.mjs', "const all = await Promise.all(['src/uow.mjs'].map(engine));"],
    ['web/lib/deals-ops.mjs', "const m = await Reflect.apply(engine, null, ['src/uow.mjs']);"],
    ['web/lib/deals-ops.mjs', "const m = await globalThis['eng' + 'ine']('src/uow.mjs');"],
    ['web/lib/deals-view.mjs', "const u = import.meta.resolve('../../src/model.mjs');"],
    ['web/lib/deals-ops.mjs', "const m = await engine('web/x.mjs');"],
    ['web/lib/deals-ops.mjs', "const m = await import('../../src/sources/area.mjs?v=1');"],
    ['web/lib/deals-area.mjs', "const m = await engine(['src', 'sources/area.mjs'].join('/'));"],
    ['web/app/deals/[id]/area-panel.jsx', "import { createRequire } from 'node:module';"],
    ['web/lib/deals-area.mjs', "import { planArea } from '../../src/sources/area.mjs';"],
    ['web/app/deals/[id]/area-panel.jsx', "const m = await engine('src/sources/area.mjs');"],
    ['src/deals.mjs', "const m = process.getBuiltinModule('node:child_process');"],
    ['src/deals.mjs', "const b = process.binding('tcp_wrap');"],
    ['web/lib/deals-view.mjs', "const s = new EventSource('/x');"],
    ['web/lib/deals-ops.mjs', "const f = fetch;"],
    ['web/lib/deals-ops.mjs', "await fetch.call(null, 'https://example.test');"],
    ['web/lib/deals-ops.mjs', "await globalThis.fetch('https://example.test');"],
    ['web/lib/deals-ops.mjs', "const g = globalThis;\nconst h = g.fetch;"],
  ];
  // The ways the loader is used today are fine: the import, and a call with a literal starting 'src/'.
  for (const [rel, text] of [['web/lib/deals-ops.mjs', "import { engine } from './engine.mjs';\nconst a = await engine('src/uow.mjs');\nconst b = await engine('src/area.mjs');"]]) assert.deepEqual(importProblems(rel, text), [], text);
  // Words in strings and comments are not code: they are not flagged.
  for (const [rel, text] of [['src/deals.mjs', "const w = 'we do not fetch anything or use EventSource';"], ['src/deals.mjs', '// fetch it later\nconst x = 1;'], ['src/deals.mjs', 'const t = `fetch ${1}`;']]) assert.deepEqual(importProblems(rel, text), [], text);
  for (const [rel, text] of BAD) assert.notDeepEqual(importProblems(rel, text), [], `${rel}: ${text}`);
  // And ordinary imports are not flagged.
  for (const [rel, text] of [['src/deals.mjs', "const later = () => import('./store.mjs');"], ['web/lib/deals-ops.mjs', "const x = await import('node:fs');"], ['src/deals.mjs', "import { join } from 'node:path';\nimport { readJson } from './store.mjs';\nimport { underwrite } from './underwrite.mjs';"], ['web/app/deals/page.jsx', "import { requirePrincipal } from '../../lib/session.mjs';\nimport { listData } from '../../lib/deals-pages.mjs';\nimport { Chip } from '../ui.jsx';"]]) assert.deepEqual(importProblems(rel, text), [], text);
});

test('no file under src/ uses a dynamic import or require with an argument that is not a plain string, and it stays that way', () => {
  const found = [];
  for (const f of walk(join(ROOT, 'src')).filter((x) => x.endsWith('.mjs'))) {
    const code = stripComments(readFileSync(f, 'utf8'));
    for (const m of code.matchAll(/\bimport\s*\(\s*([^)]*)\)/g)) found.push({ file: relative(ROOT, f), literal: /^(['"])[^'"]*\1\s*$/.test(m[1].trim()) });
    for (const m of code.matchAll(/\brequire\s*\(/g)) found.push({ file: relative(ROOT, f), literal: false });
  }
  assert.deepEqual(found.filter((x) => !x.literal), [], 'a dynamic import or require with a computed argument');
  assert.deepEqual(found.map((x) => x.file), ['src/model.mjs'], 'the one dynamic import today is a literal package name in src/model.mjs');
  // The check itself sees a computed one.
  assert.equal(/\bimport\s*\(\s*([^)]*)\)/.exec('await import(path)')[1].trim().match(/^(['"])[^'"]*\1\s*$/), null);
});

// ---- What the deal-side modules pull in, followed in turn ---------------------------------------------------------------------------------------------------
// The closure of static imports, plain-string dynamic imports and engine('src/...') paths, starting from the deal-side modules and pages. None of the modules
// that call a model, send, draft, research, or run a model-facing action may be in it.
const DENY = ['src/gmailsend.mjs', 'src/model.mjs', 'src/draft.mjs', 'src/research.mjs', 'src/mailbox.mjs', 'src/calls.mjs', 'src/sweep.mjs', 'src/triage.mjs', 'src/score.mjs', 'src/routes.mjs', 'src/people.mjs', 'src/contactbook.mjs', 'src/senders.mjs', 'src/sources/area.mjs', 'src/sources/denver.mjs'];   // the area and Denver fetchers: the deal-side pages may import src/area.mjs (pure) and never this one
export function closureOf(seeds, read = (f) => (existsSync(join(ROOT, f)) ? readFileSync(join(ROOT, f), 'utf8') : null)) {
  const seen = new Map();   // file -> the file that first imported it
  const queue = seeds.map((f) => [f, null]);
  while (queue.length) {
    const [f, from] = queue.shift();
    if (seen.has(f)) continue;
    seen.set(f, from);
    const text = read(f);
    if (text === null) continue;
    const code = stripComments(text);
    const specs = [...code.matchAll(/(?:^|[;\s])(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|(?:^|[;\s])import\s*['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/gm)].map((m) => m[1] ?? m[2] ?? m[3]);
    for (const spec of specs.filter((x) => x.startsWith('.'))) {
      const parts = f.split('/').slice(0, -1); for (const s of spec.split('/')) { if (s === '..') parts.pop(); else if (s !== '.') parts.push(s); }
      queue.push([parts.join('/'), f]);
    }
    for (const m of code.matchAll(/['"`](src\/[A-Za-z0-9_./-]+\.mjs)['"`]/g)) queue.push([m[1], f]);
  }
  return seen;
}

test('followed in turn, what the deal-side modules and pages import reaches no module that calls a model, sends, or runs a model-facing action', () => {
  const seeds = [...DEAL_SRC, 'web/lib/opportunities-pages.mjs', 'web/lib/opportunity-recorded-qualification.mjs', 'web/app/opportunities/recorded-qualification/page.jsx', 'web/app/opportunities/recorded-qualification/actions.js', 'web/lib/opportunity-qualification.mjs', 'web/lib/opportunity-pilot.mjs', 'web/lib/opportunity-rollout.mjs','web/app/opportunities/rollout/page.jsx', 'web/app/opportunities/pilot-report/page.jsx', 'web/app/opportunities/qualify/[id]/page.jsx', 'web/app/opportunities/qualify/[id]/actions.js', 'web/app/opportunities/page.jsx', 'web/app/opportunities/collateral-review.jsx', 'web/app/opportunities/market-benchmarks.jsx', 'web/app/opportunities/sec-evidence.jsx', 'web/app/opportunities/maricopa-sales-section.jsx','web/app/opportunities/maricopa-section.jsx', 'web/app/opportunities/recorded-debt-section.jsx', ...walk(join(ROOT, 'web/lib')).map((f) => relative(ROOT, f)).filter((f) => /^web\/lib\/deals-[a-z]+\.mjs$/.test(f)), ...walk(join(ROOT, 'web/app/deals')).map((f) => relative(ROOT, f)).filter((f) => /\.(jsx|js)$/.test(f))];
  const closure = closureOf(seeds);
  assert.ok(closure.size > 25, `the closure has ${closure.size} files`);
  for (const bad of DENY) assert.ok(!closure.has(bad), `${bad} is pulled in by ${closure.get(bad)}`);
  // The checker can fail: a fake tree where a deal module reaches the sender two steps away is caught, with the path that pulled it in.
  const tree = { 'src/deals.mjs': "import { x } from './store.mjs';", 'src/store.mjs': "import { y } from './helper.mjs';", 'src/helper.mjs': "import { send } from './gmailsend.mjs';", 'src/gmailsend.mjs': 'export const send = 1;' };
  const fake = closureOf(['src/deals.mjs'], (f) => tree[f] ?? null);
  assert.ok(fake.has('src/gmailsend.mjs'));
  assert.equal(fake.get('src/gmailsend.mjs'), 'src/helper.mjs');
  // The area fetcher is denied too: a deal-side file that reached src/sources/area.mjs (it makes outbound requests) is caught, with the path that pulled it in.
  const viaArea = closureOf(['web/lib/deals-ops.mjs'], (f) => ({ 'web/lib/deals-ops.mjs': "import { x } from '../../src/area.mjs'; await engine('src/sources/area.mjs');" }[f] ?? null));
  assert.ok(viaArea.has('src/sources/area.mjs') && DENY.includes('src/sources/area.mjs'));
  assert.ok(!closure.has('src/sources/area.mjs'), 'the real closure never reaches the area fetcher');
  assert.ok(closure.has('src/area.mjs'), 'the pure area module is in the closure, and allowed');
  const viaEngine = closureOf(['web/lib/deals-ops.mjs'], (f) => ({ 'web/lib/deals-ops.mjs': "await engine('src/model.mjs');" }[f] ?? null));
  assert.ok(viaEngine.has('src/model.mjs'));
  // Known and not asserted either way here: src/loans.mjs (for loadDocuments, documentDate and loanParcelsRel) pulls in src/candidates.mjs (loadAliases),
  // which pulls in src/guard.mjs. Neither calls a model or sends; they are on the list of modules whose load lists the existing hand-off tests treat as
  // model-facing, so this is reported to the owner of the test rather than allowed or denied by it.
});

test('the board and the county bank match widened no model-facing load list: nothing model-facing covers loans/events.json or the deals the board reads', () => {
  // Starting a deal from a county row now also loads loans/events.json: that is the deal side's own start list, not a LOADS entry.
  assert.ok(dealStartLoads('example-county:2026-1').includes('loans/events.json'));
  const lists = Object.entries(LOADS).filter(([, list]) => list.some((x) => covers(x, 'loans/events.json') || covers(x, 'loans/docs/example-county.json')));
  // Only the county watcher itself, the triage's Watch lines, and the CMBS link read those documents, as before. The weekly triage is excluded from the
  // loop below on purpose: it is code only and calls no model (src/triage.mjs header), and it reads loans/events.json and loans/cmbs.json for its Watch lines, as
  // before these changes. No model-facing action (research, draft, approve, call prep, call notes, the call desk) loads loans/.
  assert.deepEqual(lists.map(([k]) => k).sort(), ['cmbs', 'loans', 'triage']);
  for (const [name, list] of Object.entries(MODEL_FACING())) if (!['triage', 'triageNarrowed'].includes(name)) assert.ok(!list.some((x) => covers(x, 'loans/events.json') || covers(x, 'loans/') || x === 'loans/'), `${name} covers loans/`);
  for (const k of ['research', 'draft', 'approve', 'callPrep', 'callNotes', 'callDesk', 'callExtract', 'callConfirm']) assert.ok(!LOADS[k].some((x) => covers(x, 'loans/events.json')), k);
});
