// The disclosure sweep (src/sweep.mjs) is internal, for the firm's principals only: its documents (sweeps/) never reach a model-facing
// action. Proved by the load lists, and end to end in one data folder holding a bank, its account and a sweep document: the briefer, the
// drafter and call prep run (dry) inside a unit of work loaded with exactly their own list, cannot read sweeps/, and their prompts carry
// nothing from it; scoring never loads it, so a sweep changes no score. Every name is invented and distinctive.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { models, put } from './kit.mjs';
import { rules, ID, NOW, world } from './routes-kit.mjs';
import { readJson } from '../src/store.mjs';
import { LOADS, withUnitOfWork, snapshotFromDir, callDeskLoads } from '../src/uow.mjs';
import { loadContext } from '../src/guard.mjs';
import { runDrafter } from '../src/draft.mjs';
import { runBriefer } from '../src/research.mjs';
import { runCallPrep, callLoads } from '../src/calls.mjs';
import { sweepRel, sweepLoads, INTERNAL_NOTE } from '../src/sweep.mjs';

const covers = (prefix, rel) => prefix === '' || rel === prefix || (prefix.endsWith('/') && rel.startsWith(prefix));
const PATHS = ['sweeps/fdic-99999.json', 'sweeps/'];
const MODEL_FACING = () => ({
  research: LOADS.research, draft: LOADS.draft, approve: LOADS.approve, callDesk: LOADS.callDesk, callDeskNarrowed: callDeskLoads(ID), score: LOADS.score, triage: LOADS.triage,
  ...Object.fromEntries(['callPrep', 'callNotes', 'callExtract', 'callConfirm'].flatMap((k) => [[k, LOADS[k]], [`${k}Narrowed`, callLoads(k, ID)]])),
});
const LEAKS = ['Quillgrove', 'Xanthe Fennimore', 'Marlowe Vantage Hotel', '8,123,456', '8123456', 'quillgrove-lead.test', 'sweeps/', 'priceRelativeToBalance', 'below_balance', 'non-accrual status in the third quarter'];

test('LOADS.sweep names sweeps/ and no other list covers it, the drafter\'s and the briefer\'s included', () => {
  assert.deepEqual(LOADS.sweep, ['candidates/', 'suppression.json', 'sources/fdic/institutions.json', 'sources/edgar/filers.json', 'sweeps/']);
  assert.deepEqual(sweepLoads(), LOADS.sweep);
  for (const [kind, list] of Object.entries(MODEL_FACING())) for (const p of PATHS) assert.ok(!list.some((x) => covers(x, p)), `${kind} covers ${p}`);
  // Only the sweep's own lists, and a deletion request (src/forget.mjs scrubs a person out of sweeps/), may cover it.
  for (const [kind, list] of Object.entries(LOADS)) if (!['sweep', 'forget'].includes(kind)) for (const p of PATHS) assert.ok(!list.some((x) => covers(x, p) && x !== ''), `${kind} covers ${p}`);
  assert.ok(LOADS.forget.includes('sweeps/'));
  assert.deepEqual(LOADS.sweepSelect, ['candidates/', 'suppression.json', 'sources/fdic/institutions.json', 'sources/edgar/filers.json']);
  assert.equal(sweepRel('fdic:99999'), 'sweeps/fdic-99999.json');
  assert.match(INTERNAL_NOTE, /principals only/);
  assert.doesNotMatch(JSON.stringify(rules.scoring.signals ?? []), /sweep|disclos/i, 'scoring\'s rules name no sweep signal');
});

const SWEEP = { _note: INTERNAL_NOTE, key: 'fdic:99999', name: 'Acme Community Bank', date: '2026-12-09', verdicts: { inBox: 'yes', sellerBehavior: 'discount', decisionMaker: true, publishesFilings: true },
  facts: [{ id: 'F1', topic: 'problem_loan', scope: 'loan', statement: 'The Marlowe Vantage Hotel loan of $8,123,456 owed by Quillgrove Holdings went on non-accrual status in the third quarter.', amountUsd: 8123456, sourceUrl: 'https://quillgrove-lead.test/10k', priceRelativeToBalance: 'below_balance' },
    { id: 'F2', topic: 'person', scope: 'category', statement: 'Xanthe Fennimore is chief credit officer.', personName: 'Xanthe Fennimore', personTitle: 'Chief Credit Officer' }] };

test('end to end with a sweep document in the data folder: the briefer, the drafter and call prep cannot load it, and their prompts carry nothing from it', async () => {
  const dir = world();
  put(dir, `facts/${ID}.json`, [{ id: `${ID}:F0`, kind: 'intent', claim: 'The bank says it intends to reduce its multifamily loans through sales.', quote: 'intends to reduce multifamily loans through sales', url: 'https://acmebank.test/q3', publisher: 'Acme Community Bank', published: '2026-10-28', tier: 'company', use: 'draft', asset_specific: false }]);
  put(dir, 'sweeps/fdic-99999.json', SWEEP);
  const snap = snapshotFromDir(dir);
  assert.ok(snap.docs['sweeps/fdic-99999.json'], 'the sweep is in the data folder');
  const account = readJson(join(dir, 'accounts', `${ID}.json`));
  const inUow = async (load, fn) => (await withUnitOfWork({ load: async () => snap, flush: async () => {} }, load, async (root) => {
    assert.throws(() => readJson(join(root, 'sweeps/fdic-99999.json')), /was not loaded/);
    return fn(root);
  })).result;
  const brief = await inUow(LOADS.research, (root) => runBriefer({ client: null, dir: root, account, models: models(), playbooks: rules.playbooks, now: NOW, dryRun: true }));
  assert.equal(brief.dryRun, true);
  const draft = await inUow(LOADS.draft, (root) => runDrafter({ client: null, dir: root, account, channel: 'letter', step: 1, senderId: 'pat', date: '2026-11-16', ctx: loadContext({ dir: root, config: rules.config, env: {} }), rules, dryRun: true }));
  assert.equal(draft.dryRun, true, JSON.stringify(draft));
  const prep = await inUow(callLoads('callPrep', ID), (root) => runCallPrep({ client: null, dir: root, account, date: '2026-11-16', rules, ctx: loadContext({ dir: root, config: rules.config, env: {} }), now: NOW, dryRun: true }));
  assert.equal(prep.dryRun, true);
  for (const [who, text] of [['briefer', `${brief.system}\n${brief.user}`], ['drafter', `${draft.system}\n${draft.user}`], ['call prep', `${prep.system}\n${prep.user}`]]) {
    assert.deepEqual(LEAKS.filter((x) => text.includes(x)), [], `the ${who}'s prompt`);
  }
});

test('scoring\'s unit of work cannot load a sweep, so a sweep cannot change a score', async () => {
  const dir = world();
  put(dir, 'candidates/latest.json', { latestRepdte: '20260930', provisional: false, items: [] });
  put(dir, 'sweeps/fdic-99999.json', SWEEP);
  const snap = snapshotFromDir(dir);
  const { plan } = await withUnitOfWork({ load: async () => snap, flush: async () => {} }, LOADS.score, async (root) => {
    assert.throws(() => readJson(join(root, 'sweeps/fdic-99999.json')), /was not loaded/);
  });
  assert.deepEqual(plan.docs, []);
});
