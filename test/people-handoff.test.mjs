// The people directory (docs/people-directory.md) is for the firm's principals. Rule B.6.5 item 8: no personal data from a new source goes to a
// model-facing step. Proved as test/contactbook-handoff.test.mjs proves it for its folder:
//   - every entry of LOADS is walked: only the directory's own two actions and a deletion request can read people/, and no model-facing action
//     (research, the drafter, approval, call prep, call notes, the call extract and confirmation, the call desk, reply sorting and recording,
//     the disclosure sweep, the triage, scoring, routes, the pilot) does, narrowed or not;
//   - building the directory loads no loans/, sba504/, contactbook/, network/, routes/ or calls/ (nor drafts/, paper/, regulatory/ or the touch log);
//   - the test can fail: a deliberately widened copy of each model-facing list is caught by the same check;
//   - no source file that reaches a model, a search or a mailbox names the directory, and no worker job but people.build runs on it;
//   - end to end: the briefer, the drafter and call prep, inside a unit of work with exactly their load lists, cannot read the directory, and the
//     text they send holds nothing from it.
// The names are invented and distinctive, so a leak is easy to spot.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, readdirSync } from 'node:fs';
import { models, put } from './kit.mjs';
import { rules, ID, setup } from './calls-kit.mjs';
import { world, KEY, rules as peopleRules, NOW as PEOPLE_NOW } from './people-kit.mjs';
import { readJson } from '../src/store.mjs';
import { LOADS, withUnitOfWork, snapshotFromDir, callDeskLoads, recordLoads, contactLoads, calibrationLoads, covers } from '../src/uow.mjs';   // the engine's own covers: the test must not have a weaker one of its own
import { loadContext } from '../src/guard.mjs';
import { runDrafter } from '../src/draft.mjs';
import { runBriefer } from '../src/research.mjs';
import { runCallPrep, callLoads } from '../src/calls.mjs';
import { routesLoads } from '../src/routes.mjs';
import { triageLoads } from '../src/triage.mjs';
import { sweepLoads } from '../src/sweep.mjs';
import { peopleLoads, accountsAt, buildPeople } from '../src/people.mjs';
import { contactbookLoads } from '../src/contactbook.mjs';

const NOW = new Date('2026-11-14T15:00:00Z');
const PATHS = ['people/fdic-99999.json', 'people/fdic-11111.json', 'people/'];
const LEAKS = ['Quokka Wombat', 'Zebu Marmoset', 'quokka-wombat', 'people/fdic', 'Head of Special Assets at the Quokka'];
const OWN = ['peopleBuild', 'peopleShow', 'forget'];

const MODEL_FACING = () => ({
  research: LOADS.research, draft: LOADS.draft, approve: LOADS.approve, pilot: LOADS.pilot, callDesk: LOADS.callDesk, callDeskNarrowed: callDeskLoads(ID),
  sweep: LOADS.sweep, sweepSelect: LOADS.sweepSelect, sweepLoads: sweepLoads(), triage: LOADS.triage, triageNarrowed: triageLoads('2026-11-14'),
  score: LOADS.score, candidates: LOADS.candidates, routes: LOADS.routes, routesNarrowed: routesLoads(ID, KEY), record: LOADS.record, recordNarrowed: recordLoads(ID),
  person: LOADS.person, personNarrowed: contactLoads('person', ID), domain: LOADS.domain, verify: LOADS.verify, outcomes: LOADS.outcomes,
  ...Object.fromEntries(['callPrep', 'callNotes', 'callExtract', 'callConfirm'].flatMap((k) => [[k, LOADS[k]], [`${k}Narrowed`, callLoads(k, ID)]])),
});

test('LOADS: people/ is in no model-facing list, and in no list but the directory\'s own two and a deletion request', () => {
  for (const [kind, list] of Object.entries(MODEL_FACING())) for (const p of PATHS) assert.ok(!list.some((x) => covers(x, p)), `${kind} covers ${p}`);
  const seen = [];
  for (const [kind, list] of Object.entries(LOADS)) {
    assert.ok(!list.includes(''), `${kind} loads everything`);
    const reads = PATHS.some((p) => list.some((x) => covers(x, p)));
    assert.equal(reads, OWN.includes(kind), `${kind}: ${reads ? 'covers people/' : 'does not'}`);
    if (reads) seen.push(kind);
  }
  assert.deepEqual(seen.sort(), [...OWN].sort());
  for (const [name, list] of Object.entries({ calibration: calibrationLoads('0123456789abcdef'), contactbookWrite: contactbookLoads('write', ID), contactbookShow: contactbookLoads('show', ID) })) {
    for (const p of PATHS) assert.ok(!list.some((x) => covers(x, p)), `${name} covers ${p}`);
  }
  assert.ok(!LOADS.draft.some((p) => p === '' || 'people/'.startsWith(p) || p.startsWith('people')), `LOADS.draft: ${LOADS.draft.join(', ')}`);
  assert.deepEqual(LOADS.peopleShow, ['people/', 'suppression.json'], 'the directory and the suppression list, nothing else');
});

test('the test can fail: with "people" added to any model-facing list, the engine\'s covers reads it as the folder and the check above would fail', () => {
  assert.ok(covers('people', 'people/fdic-99999.json'), 'a prefix with no slash covers what is under it');
  assert.ok(covers('people/', 'people/fdic-99999.json'));
  assert.ok(!covers('peop', 'people/fdic-99999.json'), 'but not a longer name that merely starts with it');
  assert.ok(!covers('contactbook/', 'people/fdic-99999.json'));
  for (const [kind, list] of Object.entries(MODEL_FACING())) {
    const widened = [...list, 'people'];
    assert.ok(PATHS.every((p) => widened.some((x) => covers(x, p))), `${kind}: widened, every path is covered`);
    assert.ok(PATHS.some((p) => widened.some((x) => covers(x, p))) && !PATHS.some((p) => list.some((x) => covers(x, p))), `${kind}: the widened copy differs from the real list`);
  }
});

test('building the directory loads one bank\'s sweep and briefs and no loans, SBA 504, contact book, network, routes or calls; showing loads one document', () => {
  const FORBIDDEN = ['loans/events.json', 'loans/banks/fdic-99999.json', 'loans/docs/x.json', 'sba504/loans.json', 'sba504/banks/fdic-99999.json', 'contactbook/acme-bank.json', 'network/network.json', 'routes/acme-bank.json', 'routes/acme-bank.md',
    'calls/acme-bank/2026-11-17-notes.md', 'drafts/acme-bank/1-email.json', 'briefs/acme-bank.md', 'facts/acme-bank.json', 'paper/fdic-99999.json', 'regulatory/fdic-99999.json', 'touches.jsonl', 'outcomes.jsonl', 'senders.json', 'KILL', 'contacts/known.json', 'pilot/acme-bank.truth.json', 'candidates/latest.json'];
  const lists = { static: LOADS.peopleBuild, narrowed: peopleLoads('build', KEY, ['acme-bank']), whole: peopleLoads('build', KEY), show: peopleLoads('show', KEY), staticShow: LOADS.peopleShow };
  for (const [name, list] of Object.entries(lists)) for (const p of FORBIDDEN) assert.ok(!list.some((x) => covers(x, p)), `${name} covers ${p}`);
  assert.deepEqual(peopleLoads('build', KEY, ['acme-bank']), ['accounts/acme-bank.json', 'suppression.json', 'sources/fdic/institutions.json', 'sources/edgar/filers.json', 'candidates/aliases.json', 'research/acme-bank.json', 'sweeps/fdic-99999.json', 'people/fdic-99999.json']);
  assert.deepEqual(peopleLoads('show', KEY), ['people/fdic-99999.json', 'suppression.json']);
  const narrowed = peopleLoads('build', KEY, ['acme-bank']);
  for (const p of ['accounts/other-bank.json', 'research/other-bank.json', 'sweeps/fdic-11111.json', 'people/fdic-11111.json']) assert.ok(!narrowed.some((x) => covers(x, p)), `a build for one bank covers ${p}`);
  // What could not be narrowed, said in a test so a change shows: the bank list, the filers and the aliases are one document each for every bank; without
  // the account ids, accounts/ and research/ are whole.
  assert.deepEqual(LOADS.peopleBuild, ['accounts/', 'suppression.json', 'sources/fdic/institutions.json', 'sources/edgar/filers.json', 'candidates/aliases.json', 'people/']);
  assert.ok(peopleLoads('build', KEY).includes('research/') && peopleLoads('build', KEY).includes('accounts/'));
  // The static list names neither research/ nor sweeps/ (those lists belong to the briefer's and the sweep's own tests).
  for (const p of ['research/acme-bank.json', 'sweeps/fdic-99999.json']) assert.ok(!LOADS.peopleBuild.some((x) => covers(x, p)), `static peopleBuild covers ${p}`);
});

test('every source file that reaches a model, a search or a mailbox names no people directory, and no worker job but people.build runs on it', () => {
  const files = ['score.mjs', 'triage.mjs', 'draft.mjs', 'research.mjs', 'guard.mjs', 'calls.mjs', 'candidates.mjs', 'paper.mjs', 'events.mjs', 'accounts.mjs', 'routes.mjs', 'sweep.mjs', 'model.mjs', 'mailbox.mjs', 'pilot.mjs', 'network.mjs', 'outcomes.mjs', 'contactbook.mjs',
    ...readdirSync(new URL('../src/retrieval/', import.meta.url)).map((f) => `retrieval/${f}`)];
  const NAMED = /src\/people|people\.mjs|people\.json|people-directory|peopleBuild|peopleShow|peopleLoads|buildPeople|seatTable|linkedInSearch|['"`]people\//i;
  for (const f of files) assert.doesNotMatch(readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8'), NAMED, `src/${f} must not read the people directory`);
  const worker = readFileSync(new URL('../src/platform/worker.mjs', import.meta.url), 'utf8');
  // Exactly one job runs on the directory: people.build, which builds it from what the tool holds and returns counts only (test/people-worker.test.mjs). Without
  // its import, its function and its case, the worker names the directory nowhere: no model-facing job kind can reach it.
  const rest = worker.replace(/^import \{[^}]*\} from '\.\.\/people\.mjs';\n/m, '').replace(/\n\/\/ The people directory \(docs\/people-directory\.md\)[\s\S]*?\nexport async function runPeopleBuild[\s\S]*?\n\}\n/, '\n').replace(/^ *case 'people\.build':.*\n/m, '');
  assert.ok(rest.length < worker.length - 1000, 'the people.build job was found and removed');
  assert.doesNotMatch(rest, NAMED, 'no other worker job kind runs on the directory');
  assert.doesNotMatch(JSON.stringify({ ...rules.scoring, ...rules.triage, health: undefined }), /people-directory|peopleBuild|people\//i);
  assert.doesNotMatch(JSON.stringify(rules.playbooks), /people-directory|peopleBuild|people\/fdic/i);
});

test('end to end: the briefer, the drafter and call prep, with exactly their load lists, cannot read the directory, and what they send holds nothing from it', async () => {
  const dir = setup({ paper: false });
  const dirOf = (name) => ({
    institutionKey: KEY, bankName: 'Acme Community Bank', builtAt: '2026-11-10T00:00:00.000Z', rejected: [],
    people: [{ key: 'sha256:'.padEnd(71, 'a'), name, title: 'Head of Special Assets at the Quokka Branch', seat: 'special_assets', firstSeen: '2026-11-01', lastSeen: '2026-11-10', accountId: null,
      sources: [{ url: 'https://acmebank.test/quokka-wombat', host: 'acmebank.test', kind: 'own_site', name, title: 'Head of Special Assets at the Quokka Branch', quote: `${name}, Head of Special Assets at the Quokka Branch`, pageDate: '2026-11', retrievedAt: '2026-11-10', quoteChecked: true, from: 'brief', ref: 'acme-bank:F9' }] }],
  });
  put(dir, 'people/fdic-99999.json', dirOf('Quokka Wombat'));
  put(dir, 'people/fdic-11111.json', dirOf('Zebu Marmoset'));
  const a = readJson(join(dir, 'accounts', `${ID}.json`));
  const snap = snapshotFromDir(dir);
  assert.ok(snap.docs['people/fdic-99999.json'], 'the directory is in the data folder');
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

test('building the directory inside a unit of work that holds only its own list reads no other store: the proof is that it runs, and writes one document', async () => {
  const dir = world();
  put(dir, 'loans/banks/fdic-99999.json', { counts: 1, marker: 'Quokka loan' });
  put(dir, 'sba504/banks/fdic-99999.json', { counts: 1, marker: 'Quokka 504' });
  put(dir, 'contactbook/acme-bank.json', { accountId: 'acme-bank', seat: null, items: [], marker: 'Quokka book' });
  put(dir, 'network/network.json', { people: {}, marker: 'Quokka net' });
  put(dir, 'routes/acme-bank.json', { marker: 'Quokka route' });
  put(dir, 'calls/acme-bank/notes.md', 'Quokka call');
  const snap = snapshotFromDir(dir);
  const ids = accountsAt(dir, KEY).map((x) => x.id);
  const loads = peopleLoads('build', KEY, ids);
  const { result, plan } = await withUnitOfWork({ load: async () => snap, flush: async () => {} }, loads, async (root) => {
    for (const p of ['loans/banks/fdic-99999.json', 'sba504/banks/fdic-99999.json', 'contactbook/acme-bank.json', 'network/network.json', 'routes/acme-bank.json']) assert.throws(() => readJson(join(root, p), null), /was not loaded/, p);
    return buildPeople({ dir: root, institutionKey: KEY, rules: peopleRules(), now: PEOPLE_NOW, accountIds: ids });
  });
  assert.equal(result.summary.people, 4);
  assert.deepEqual(plan.docs.map((x) => x.path), ['people/fdic-99999.json']);
  assert.doesNotMatch(JSON.stringify(plan), /Quokka/);
});
