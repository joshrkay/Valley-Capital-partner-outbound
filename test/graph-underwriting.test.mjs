// The underwriting half of the pipeline graph (src/graph/nodes-underwriting.mjs, src/graph/panel-steps.mjs): the data-room packet,
// the two reviewers as parallel nodes that never see each other, and the chair. Invented asset, fake model clients, a throwaway
// folder outside the repository. No network and no live model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { makeDir, textReply } from './kit.mjs';
import { readJson, readJsonl, listFiles } from '../src/store.mjs';
import { runPanel, loadPanel } from '../src/uw-panel.mjs';
import { ROLES, runReviewer } from '../src/uw-panel-reads.mjs';
import { getThread } from '../src/graph/pipeline.mjs';
import { preparePanel, finishPanel } from '../src/graph/panel-steps.mjs';
import { workNode } from '../src/graph/build.mjs';
import { icChair } from '../src/graph/nodes-underwriting.mjs';
import {
  DAY, NOW, DEAL, rules, playbooks, metros, methods, world, answer, registerDocuments, allCalls, sponsorRead, skepticRead, SPONSOR_MARK, SKEPTIC_MARK,
  toPacketGate, toDecisionGate,
} from './graph-kit.mjs';

const MODEL_STATED = '$5,000,000';   // a result a model must never be allowed to put on the page
const context = (view, label) => view.pending.context.filter((c) => c.label === label).map((c) => c.value);
const count = (view, node) => view.activity.filter((a) => a.node === node).length;
const tick = () => new Promise((resolve) => setImmediate(resolve));

test('a packet that is not usable loops through the packet gate until a principal fixes it, proceeds or stops', async () => {
  const w = world();
  let view = await toPacketGate(w);
  assert.deepEqual([view.pending.gate, view.status, view.stage, view.record.packet.usable], ['gate_packet', 'waiting', 'data_room', false]);
  assert.match(context(view, 'Not usable because').join(' '), /No document is registered[\s\S]*Required figures are missing: loan_balance/);
  assert.ok(context(view, 'Missing').length > 0);
  assert.deepEqual([w.clients.sponsor.calls.length, w.clients.skeptic.calls.length], [0, 0], 'no reviewer saw a packet that is not usable');

  // Building again with nothing changed comes straight back to the gate; going on with nothing to underwrite is refused.
  view = await answer(w, 'gate_packet', { action: 'rebuild' });
  assert.deepEqual([view.pending.gate, count(view, 'data_room')], ['gate_packet', 2]);
  await assert.rejects(answer(w, 'gate_packet', { action: 'proceed' }), /Required figures are missing \(loan_balance[\s\S]*choose "rebuild"/);
  assert.equal(count(await getThread({ dir: w.dir, threadId: 'thread-one' }), 'uw_brief'), 0);

  // With the seller's documents registered, the same answer builds a usable packet and the panel runs.
  registerDocuments(w);
  view = await answer(w, 'gate_packet', { action: 'rebuild' });
  assert.deepEqual([view.pending.gate, count(view, 'data_room'), view.record.packet.usable, view.record.packet.blockers], ['gate_decision', 3, true, []]);
  assert.ok(existsSync(view.record.packet.path));

  // Stopping at the packet gate closes the thread with who stopped it.
  const v = world();
  await toPacketGate(v);
  const stopped = await answer(v, 'gate_packet', { action: 'stop' });
  assert.deepEqual([stopped.status, stopped.record.decision.decision, stopped.record.decision.stage, stopped.record.panel], ['done', 'stopped', 'data_room', null]);
  assert.deepEqual(stopped.path.map((p) => p.status).slice(-2), ['skipped', 'skipped']);
});

test('one reviewer failing fails closed: no bid range, and the thread still reaches the decision gate and says so', async () => {
  const w = world({ sponsor: [new Error('model unavailable (invented)')] });
  const view = await toDecisionGate(w);
  assert.deepEqual([view.status, view.pending.gate], ['waiting', 'gate_decision']);
  const { panel, sponsorRead: s, skepticRead: k } = view.record;
  assert.deepEqual([s.status, k.status, panel.bidRange, panel.usable], ['failed', 'usable', null, ['skeptic']]);
  assert.deepEqual(panel.missing.map((m) => [m.role, m.status]), [['sponsor', 'failed']]);
  assert.ok(panel.bidRangeWithheld.length > 0);
  // It is said plainly: in the activity log, and in what the principal is shown at the gate.
  assert.match(view.activity.find((a) => a.node === 'uw_sponsor').summary, /NOT USABLE \(failed: MODEL_CALL\)\. Nothing it said is used\./);
  assert.equal(view.activity.find((a) => a.node === 'uw_sponsor').event, 'blocked');
  assert.match(view.activity.find((a) => a.node === 'ic_chair').summary, /^Chair: NO bid range\./);
  assert.match(context(view, 'Bid range')[0], /^none\./);
  assert.match(context(view, 'Missing read')[0], /Sponsor case \(failed\)\. There is no bid range from one read\./);
  // The stored record agrees, and the memo carries no range.
  const record = loadPanel({ dir: w.dir, dealId: DEAL });
  assert.deepEqual([record.synthesis.bidRange, record.reads.sponsor.read, record.independence.ok], [null, null, true]);
  // A principal can still pass, or ask for the panel again.
  const again = await answer(w, 'gate_decision', { decision: 'rerun_panel' });
  assert.deepEqual([again.pending.gate, count(again, 'uw_brief'), again.record.panel.run], ['gate_decision', 2, `${DAY}-02`]);
  const done = await answer(w, 'gate_decision', { decision: 'pass' });
  assert.deepEqual([done.status, done.record.decision.decision], ['done', 'pass']);
});

test('the two reviewers run in parallel, and neither is ever sent the other\'s output, not even in a repair', async () => {
  const seen = { sponsor: { started: false, sawOtherStarted: false }, skeptic: { started: false, sawOtherStarted: false } };
  // Each fake waits a few turns of the event loop before answering: if the nodes ran one after the other, neither would see the other start.
  const slow = (role, other, read) => async () => {
    seen[role].started = true;
    for (let i = 0; i < 5 && !seen[other].started; i++) await tick();
    seen[role].sawOtherStarted = seen[other].started;
    return textReply(read);
  };
  // The sponsor's first read states a figure of its own, so it is repaired: called again AFTER the skeptic's output exists.
  const w = world({
    sponsor: [slow('sponsor', 'skeptic', sponsorRead({ summary: `${SPONSOR_MARK} worth ${MODEL_STATED}` })), sponsorRead()],
    skeptic: [slow('skeptic', 'sponsor', skepticRead())],
  });
  const view = await toDecisionGate(w);
  assert.deepEqual([seen.sponsor.sawOtherStarted, seen.skeptic.sawOtherStarted], [true, true], 'the reviewers did not overlap');
  assert.deepEqual([w.clients.sponsor.calls.length, w.clients.skeptic.calls.length], [2, 1]);
  assert.ok(!allCalls(w.clients.sponsor).includes('SKEPTIC-ONLY-PHRASE'), 'the sponsor was sent the skeptic\'s read');
  assert.ok(!allCalls(w.clients.skeptic).includes('SPONSOR-ONLY-PHRASE'), 'the skeptic was sent the sponsor\'s read');
  // Same hashed input, different prompts, and the chair's independence check passed on what was really sent.
  const { sponsorRead: s, skepticRead: k, panel } = view.record;
  assert.equal(s.inputHash, k.inputHash);
  assert.notEqual(s.promptHash, k.promptHash);
  assert.deepEqual([s.repairs, k.repairs, panel.independent, panel.sameInput], [1, 0, true, true]);
  // One step of the graph: both reads are logged between the brief and the chair.
  const order = view.activity.map((a) => a.node).slice(-4);
  assert.deepEqual([order[0], order.slice(1, 3).sort(), order[3]], ['uw_brief', ['uw_skeptic', 'uw_sponsor'], 'ic_chair']);
  // Neither the borrower's entity nor the seller's name reaches a reviewer.
  for (const client of [w.clients.sponsor, w.clients.skeptic]) assert.ok(!allCalls(client).includes('First Desert Community Bank') && !allCalls(client).includes('Saguaro'));
});

test('a reviewer node is handed the brief and nothing else of the thread', async () => {
  const handed = {};
  const spy = (role) => async (state) => { handed[role] = state; return { update: {}, summary: 'A read was written.', costUsd: 0, usage: {} }; };
  const state = {
    failures: [], meta: { threadId: 'thread-one' }, uw: { dealId: DEAL, runKey: 'k' }, lead: { id: 'lead-001' }, ownership: { holder: 'x' },
    sponsorRead: { summary: SPONSOR_MARK }, skepticRead: { summary: SKEPTIC_MARK }, panel: { status: 'both_reads' }, answers: {}, activity: [],
  };
  for (const role of ROLES) {
    await workNode({ id: `uw_${role}`, body: spy(role), dir: makeDir(), deps: { now: () => NOW } })(state);
    assert.deepEqual(Object.keys(handed[role]), ['uw'], `the ${role} node was handed more than the brief`);
  }
  // Every other node sees the thread.
  await workNode({ id: 'ic_chair', body: spy('chair'), dir: makeDir(), deps: { now: () => NOW } })(state);
  assert.ok('sponsorRead' in handed.chair && 'skepticRead' in handed.chair);
});

test('the graph\'s panel is runPanel\'s panel: the same record, memo and audit line from the same packet', async () => {
  const w = world();
  const view = await toDecisionGate(w);
  const packet = readJson(view.record.packet.path);
  const graphRecord = loadPanel({ dir: w.dir, dealId: DEAL });

  const other = world();
  const direct = await runPanel({ dir: other.dir, dealId: DEAL, packet, clients: other.clients, models: rules.models, playbooks, metros, methods, now: NOW });
  assert.equal(direct.ok, true);
  assert.deepEqual(graphRecord, readJson(direct.path));
  assert.equal(readFileSync(view.record.panel.memoPath, 'utf8'), direct.memo);
  assert.deepEqual(listFiles(join(w.dir, 'panel', DEAL), '.json'), listFiles(join(other.dir, 'panel', DEAL), '.json'));
  const auditLine = (dir) => { const { ts, ...line } = readJsonl(join(dir, 'audit.jsonl')).filter((l) => l.type === 'uw_panel').at(-1); return line; };
  assert.deepEqual(auditLine(w.dir), auditLine(other.dir));
  // What runPanel guarantees is in the graph's record too: the method tag, hashes not prompts, and no recommendation.
  assert.deepEqual([graphRecord.method.element, typeof graphRecord.method.version, graphRecord.reads.sponsor.sent, graphRecord.reads.sponsor.outputs], ['underwriting', 'string', undefined, undefined]);
  assert.equal(view.record.panel.method.version, graphRecord.method.version);
  assert.ok(!/recommend(?:s|ed)? (?:a |the )?bid/i.test(direct.memo));
});

test('a leak between the reads fails closed in the chair: neither read is used and there is no bid range', async () => {
  const w = world();
  const view = await toDecisionGate(w);
  const packet = readJson(view.record.packet.path);
  const dir = makeDir();
  const prepared = preparePanel({ dir, dealId: DEAL, packet, models: rules.models, playbooks, metros, methods, asOfDate: DAY });
  const fresh = world();
  const raw = {};
  for (const role of ROLES) raw[role] = await runReviewer({ role, client: fresh.clients[role], cfg: prepared.jobs[role], prices: prepared.prices, maxRepairs: prepared.maxRepairs, prompt: prepared.prompts[role], table: prepared.table, allowed: prepared.allowed });
  assert.equal(raw.sponsor.status, 'usable');
  // As if the skeptic's output had been put in front of the sponsor.
  const leaked = { ...raw, sponsor: { ...raw.sponsor, sent: [...raw.sponsor.sent, `context: ${raw.skeptic.outputs[0]}`] } };
  const done = await finishPanel({ dir, dealId: DEAL, packet, prepared, raw: leaked, models: rules.models, playbooks, metros, asOfDate: DAY, now: NOW });
  assert.deepEqual([done.record.independence.ok, done.record.synthesis.bidRange, done.record.synthesis.usable], [false, null, []]);
  for (const role of ROLES) assert.deepEqual([done.record.reads[role].status, done.record.reads[role].read, done.record.reads[role].errors.at(-1).code], ['blocked', null, 'INDEPENDENCE']);
  assert.equal(readJsonl(join(dir, 'audit.jsonl')).at(-1).independent, false);

  // A packet the engine refuses reaches no reviewer at all.
  const refused = preparePanel({ dir, dealId: DEAL, packet: { ...packet, schemaVersion: '0.1' }, models: rules.models, playbooks, metros, methods, asOfDate: DAY });
  assert.deepEqual([refused.ok, typeof refused.reason], [false, 'string']);
});

test('the chair uses a read only when it can check its independence: without the texts of this run it refuses', async () => {
  const w = world();
  const view = await toDecisionGate(w);
  // The brief is in the thread's state, not in the view: rebuild it from the reads the view shows.
  const { runKey, inputHash } = view.record.sponsorRead;
  const prep = preparePanel({ dir: w.dir, dealId: DEAL, packet: readJson(view.record.packet.path), models: rules.models, playbooks, metros, methods, asOfDate: DAY });
  const state = { sponsorRead: view.record.sponsorRead, skepticRead: view.record.skepticRead, uw: { dealId: DEAL, packetPath: view.record.packet.path, asOfDate: DAY, runKey, inputHash, promptHashes: Object.fromEntries(ROLES.map((r) => [r, prep.prompts[r].promptHash])) } };
  const tools = { dir: w.dir, deps: { rules: () => rules, playbooks: () => playbooks, metros: () => metros, methods, clients: {} }, transient: new Map(), threadId: 'thread-one', now: NOW, at: NOW.toISOString(), day: DAY };
  await assert.rejects(icChair(state, tools), /read from this run is not at hand, so its independence cannot be checked\. The panel is run again from the brief\./);
  // And a packet or rule that changed after the brief stops every panel step.
  await assert.rejects(icChair({ ...state, uw: { ...state.uw, inputHash: 'x'.repeat(64) } }, tools), /changed after the panel brief was written/);
  assert.equal(listFiles(join(w.dir, 'panel', DEAL), '.json').length, 1, 'a refused chair writes no record');
});
