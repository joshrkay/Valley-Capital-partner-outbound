// The contact book (docs/contact-book.md) is knowledge for the firm's principals. Rule B.6.5 item 8: no personal data from a new source goes
// to a model-facing step. Proved as test/calls-handoff.test.mjs and test/sba504-handoff.test.mjs prove it for their folders:
//   - no action's load list can read contactbook/, except the book's own two and a deletion request, and no model-facing one (research, the
//     drafter, approval, call prep, call notes, the call extract and confirmation, the call desk, the disclosure sweep, the triage) does;
//   - no source file that reaches a model, a search or a mailbox names it (phase 3 will change this, with its own test);
//   - end to end: the briefer, the drafter and call prep, inside a unit of work with exactly their load lists, cannot read a book, and the
//     text they send holds nothing from it;
//   - each of the book's own actions loads only what it uses.
// The names and phrases are invented and distinctive, so a leak is easy to spot.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, readdirSync } from 'node:fs';
import { models, put, makeDir, account } from './kit.mjs';
import { rules, ID, setup } from './calls-kit.mjs';
import { readJson } from '../src/store.mjs';
import { LOADS, withUnitOfWork, snapshotFromDir, callDeskLoads, recordLoads, contactLoads, calibrationLoads, covers } from '../src/uow.mjs';   // the engine's own covers: the test must not have a weaker one of its own
import { loadContext } from '../src/guard.mjs';
import { runDrafter } from '../src/draft.mjs';
import { runBriefer } from '../src/research.mjs';
import { runCallPrep, callLoads } from '../src/calls.mjs';
import { routesLoads } from '../src/routes.mjs';
import { triageLoads } from '../src/triage.mjs';
import { sweepLoads } from '../src/sweep.mjs';
import { contactbookLoads, addItem, setSeat, knownFor, currentKeys } from '../src/contactbook.mjs';

const NOW = new Date('2026-11-14T15:00:00Z');
const PATHS = ['contactbook/acme-bank.json', 'contactbook/acme-bank-sa.json', 'contactbook/x.json', 'contactbook/'];
const LEAKS = ['Quokka committee', 'zebra-striped', 'special_assets', 'contactbook', 'decision_process', 'contact:i1', 'sign-off on Thursdays'];
const OWN = ['contactbook', 'contactbookShow', 'forget'];

const MODEL_FACING = () => ({
  research: LOADS.research, draft: LOADS.draft, approve: LOADS.approve, callDesk: LOADS.callDesk, callDeskNarrowed: callDeskLoads(ID),
  sweep: LOADS.sweep, sweepSelect: LOADS.sweepSelect, sweepLoads: sweepLoads(), triage: LOADS.triage, triageNarrowed: triageLoads('2026-11-14'),
  ...Object.fromEntries(['callPrep', 'callNotes', 'callExtract', 'callConfirm'].flatMap((k) => [[k, LOADS[k]], [`${k}Narrowed`, callLoads(k, ID)]])),
});

test('LOADS: contactbook/ is in no model-facing list, and in no list but the book\'s own two and a deletion request', () => {
  for (const [kind, list] of Object.entries(MODEL_FACING())) for (const p of PATHS) assert.ok(!list.some((x) => covers(x, p)), `${kind} covers ${p}`);
  for (const [kind, list] of Object.entries(LOADS)) {
    assert.ok(!list.includes(''), `${kind} loads everything`);
    const reads = PATHS.some((p) => list.some((x) => covers(x, p)));
    assert.equal(reads, OWN.includes(kind), `${kind}: ${reads ? 'covers contactbook/' : 'does not'}`);
  }
  for (const [name, list] of Object.entries({ record: recordLoads(ID), contact: contactLoads('person', ID), verify: contactLoads('verify', ID), domain: contactLoads('domain', ID), routes: routesLoads(ID), calibration: calibrationLoads('0123456789abcdef') })) {
    for (const p of PATHS) assert.ok(!list.some((x) => covers(x, p)), `${name} covers ${p}`);
  }
  assert.ok(!LOADS.draft.some((p) => p === '' || 'contactbook/'.startsWith(p) || p.startsWith('contactbook')), `LOADS.draft: ${LOADS.draft.join(', ')}`);
});

test('the engine\'s own covers reads a bare "contactbook" (no slash) as the folder, so a model-facing list that gained it is caught', () => {
  assert.ok(covers('contactbook', 'contactbook/acme-bank.json'));
  assert.ok(covers('contactbook/', 'contactbook/acme-bank.json'));
  assert.ok(!covers('contact', 'contactbook/acme-bank.json'), 'but not a longer name that merely starts with it');
  assert.ok(!covers('contacts/', 'contactbook/acme-bank.json'), 'the vendor folder is a different folder');
  for (const [kind, list] of Object.entries(MODEL_FACING())) {
    assert.ok(PATHS.every((p) => [...list, 'contactbook'].some((x) => covers(x, p))), `${kind}: with 'contactbook' added, every path is covered, so the checks above would fail`);
  }
});

test('each of the book\'s own actions loads only what it uses: one account\'s book (and the accounts) for a change, every account and book to show the bank', () => {
  assert.deepEqual(contactbookLoads('write', ID), ['accounts/', 'suppression.json', `contactbook/${ID}.json`]);   // all the accounts: a job title may not be a name at this bank
  assert.deepEqual(LOADS.contactbookShow, ['accounts/', 'suppression.json', 'contactbook/']);
  assert.deepEqual(LOADS.contactbook, ['accounts/', 'suppression.json', 'contactbook/']);
  for (const list of [contactbookLoads('write', ID), contactbookLoads('show', ID), LOADS.contactbook, LOADS.contactbookShow]) {
    for (const p of ['research/acme-bank.json', 'facts/acme-bank.json', 'briefs/acme-bank.md', 'drafts/acme-bank/1-email.json', 'calls/acme-bank/2026-11-17-notes.md', 'paper/fdic-99999.json', 'regulatory/fdic-99999.json', 'routes/acme-bank.json', 'touches.jsonl', 'outcomes.jsonl', 'senders.json', 'sweeps/fdic-99999.json'])
      assert.ok(!list.some((x) => covers(x, p)), `a contact book action covers ${p}`);
  }
  assert.ok(!contactbookLoads('write', ID).some((x) => covers(x, 'contactbook/acme-bank-sa.json')), 'a change reads no other account\'s book');
});

// A TRIPWIRE, not the wall. The wall is LOADS (src/uow.mjs): no model-facing action's load list can read contactbook/, which the first test
// above proves. This test walks every file under src/ and fails when one of them starts to name the book's module: a static import, a dynamic
// import or a re-export all name 'contactbook.mjs' in a path (a comment that says so is fine). Only contactbook.mjs itself, forget.mjs (the deletion request) and cli.mjs (a principal's
// command) may. Everything else imports the checks from contactcheck.mjs. A file that reaches the module another way (a computed path) is not
// caught by this; LOADS still stops it reading the data. The first model-facing reader must also wait for a further check of free text
// (docs/contact-book.md, Known limits).
test('tripwire: no file under src/ other than contactbook.mjs and forget.mjs names the contact book\'s module, and none that reaches a model names the book at all', () => {
  const walk = (d) => readdirSync(new URL(`../src/${d}`, import.meta.url), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${d}${e.name}/`) : [`${d}${e.name}`]));
  const files = walk('').filter((f) => f.endsWith('.mjs'));
  assert.ok(files.length > 40);
  const MAY_NAME_THE_MODULE = new Set(['contactbook.mjs', 'forget.mjs']);
  const MAY_NAME_THE_BOOK = new Set(['contactbook.mjs', 'contactcheck.mjs', 'forget.mjs', 'uow.mjs', 'people.mjs']);   // uow.mjs holds the load lists; people.mjs has one comment that says its title check is the book's
  for (const f of files) {
    const text = readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
    if (!MAY_NAME_THE_MODULE.has(f)) assert.doesNotMatch(text, /(?:from|import)\s*\(?\s*['"`][^'"`]*contactbook\.mjs/, `src/${f} must not import the contact book's module`);
    if (!MAY_NAME_THE_BOOK.has(f)) assert.doesNotMatch(text, /contactbook|contact-book|contact book/i, `src/${f} must not name the contact book`);
  }
  assert.match(readFileSync(new URL('../src/people.mjs', import.meta.url), 'utf8'), /from '\.\/contactcheck\.mjs'/, 'the people directory takes the checks from contactcheck.mjs');
  assert.doesNotMatch(JSON.stringify({ ...rules.scoring, ...rules.triage, health: undefined }), /contactbook/i);
});

test('end to end: the briefer, the drafter and call prep, with exactly their load lists, cannot read a book, and what they send holds nothing from it', async () => {
  const dir = setup({ paper: false });
  const BOOK = { accountId: ID, seat: { id: 'special_assets', setBy: 'Pat Example', setAt: '2026-11-10T00:00:00.000Z' }, items: [
    { id: 'i1', kind: 'decision_process', text: 'Quokka committee has a sign-off on Thursdays and will not take zebra-striped buyers.', seat: 'special_assets', source: { type: 'interaction', on: '2026-11-10', channel: 'call' }, observedOn: '2026-11-10', expiresOn: '2027-11-10', status: 'confirmed', confirmedBy: 'Pat Example', confirmedAt: '2026-11-10T00:00:00.000Z' }] };
  put(dir, `contactbook/${ID}.json`, BOOK);
  put(dir, 'contactbook/acme-bank-sa.json', { ...BOOK, accountId: 'acme-bank-sa' });
  const a = readJson(join(dir, 'accounts', `${ID}.json`));
  const snap = snapshotFromDir(dir);
  assert.ok(snap.docs[`contactbook/${ID}.json`], 'the book is in the data folder');
  const blind = (root) => { for (const p of PATHS.filter((x) => x.endsWith('.json'))) assert.throws(() => readJson(join(root, p)), /was not loaded/, p); };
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

test('the one reader later phases use (knownFor) hands over a projection: never the source, the quote, a principal\'s name, the person key or a person', () => {
  const dir = makeDir();
  put(dir, 'accounts/acme-bank.json', account({ institutionKey: 'fdic:99999' }));
  put(dir, 'suppression.json', { entries: [] });
  const day = new Date('2026-12-09T12:00:00Z');
  const base = { dir, id: ID, by: 'Quokka Principal', rules, now: day };
  setSeat({ ...base, seat: 'special_assets' });
  addItem({ ...base, kind: 'constraint', text: 'Zebra funds are off the table.', source: { type: 'interaction', on: '2026-12-01', channel: 'meeting', quote: 'we will never sell to zebra funds, said in the Thursday meeting' } });
  addItem({ ...base, kind: 'commitment', who: 'them', byDate: '2026-12-20', text: 'They send the zebra policy.', source: { type: 'interaction', on: '2026-12-01', channel: 'email', quote: 'we will send the zebra policy' } });
  addItem({ ...base, kind: 'role', text: 'Runs special assets.', source: { type: 'public', url: 'https://acmebank.test/zebra-team', quote: 'Zebra Head of Special Assets', retrievedAt: '2026-12-01' } });
  addItem({ ...base, kind: 'other_decider_seat', title: 'Head of loan review', text: 'Loan review reads each file.', source: { type: 'interaction', on: '2026-12-01', channel: 'call', quote: 'loan review reads it' } });
  const known = knownFor({ dir, id: ID, today: '2026-12-09', rules });
  assert.equal(known.length, 4);
  const FIELDS = new Set(['id', 'kind', 'text', 'seatRef', 'title', 'who', 'byDate', 'observedOn', 'expiresOn']);
  for (const i of known) for (const k of Object.keys(i)) assert.ok(FIELDS.has(k), `the projection holds the field ${k}`);
  const out = JSON.stringify(known);
  for (const leak of ['Quokka Principal', 'Thursday meeting', 'never sell', 'acmebank.test', 'zebra-team', 'Zebra Head', 'retrievedAt', 'channel', 'confirmedBy', 'sha256', currentKeys(JSON.parse(readFileSync(join(dir, 'accounts', 'acme-bank.json'), 'utf8'))).person, 'Jordan', 'Sample', 'jordan@']) assert.ok(!out.includes(leak), `knownFor handed over "${leak}"`);
});
