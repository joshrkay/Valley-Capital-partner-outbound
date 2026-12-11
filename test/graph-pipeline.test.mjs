// The pipeline graph, end to end (src/graph/pipeline.mjs, docs/agent-graph.md): one LangGraph thread per lead, the agents as nodes,
// a principal at every gate. Invented data, fake model clients, a throwaway folder outside the repository. No network, no live model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { REPO } from './kit.mjs';
import { readJson, readJsonl } from '../src/store.mjs';
import { describeGraph, startThread, listThreads, getThread, resumeThread, renderThread, renderThreadList, renderMermaid } from '../src/graph/pipeline.mjs';
import { buildPipelineGraph } from '../src/graph/build.mjs';
import { FileSaver } from '../src/graph/checkpoint.mjs';
import { STAGES } from '../src/graph/state.mjs';
import {
  DAY, BY, DEAL, LEAD, methods, world, start, answer, principalSends, registerDocuments, CHASE, REPLIED, ROOM, toDecisionGate, toOutreachGate,
} from './graph-kit.mjs';

const nodesRun = (view) => view.activity.map((a) => a.node);
const pathOf = (view) => Object.fromEntries(view.path.map((p) => [p.id, p.status]));
const VIEW_KEYS = ['threadId', 'leadId', 'label', 'status', 'stage', 'path', 'pending', 'record', 'activity', 'costUsd', 'updatedAt'];
const RECORD_KEYS = ['lead', 'ownership', 'market', 'screen', 'accountId', 'draft', 'reply', 'conversation', 'dealId', 'packet', 'panel', 'decision'];

test('the happy path: every agent runs, the thread stops at every gate, and a principal\'s decision is recorded', async () => {
  const w = world();

  // Sourcing: Scout, then the Detective and the Market analyst, then the Screen. It stops for a principal before any outreach.
  let view = await start(w);
  for (const key of VIEW_KEYS) assert.ok(key in view, `ThreadView.${key}`);
  for (const key of RECORD_KEYS) assert.ok(key in view.record, `ThreadView.record.${key}`);
  assert.deepEqual([view.threadId, view.leadId, view.label, view.status, view.stage, view.pending.gate], ['thread-one', 'lead-001', LEAD.label, 'waiting', 'outreach', 'gate_chase']);
  assert.deepEqual(nodesRun(view).sort(), ['detective', 'market_analyst', 'scout', 'screen', 'start']);
  assert.deepEqual(view.path.map((p) => p.id), STAGES.map((s) => s.id));
  assert.deepEqual(view.path.map((p) => p.label), ['Sourced', 'Ownership', 'Market', 'Screen', 'Outreach', 'Conversation', 'Data room', 'Underwriting', 'Decision']);
  assert.deepEqual(pathOf(view), { sourced: 'done', ownership: 'done', market: 'done', screen: 'done', outreach: 'current', conversation: 'upcoming', data_room: 'upcoming', underwriting: 'upcoming', decision: 'upcoming' });
  assert.equal(view.record.ownership.holder, 'Canyon State Bank');
  assert.equal(view.record.screen.worthATouch, true);
  assert.equal(view.record.market.available, true);
  assert.deepEqual([view.record.accountId, view.record.draft, view.record.decision], [null, null, null]);
  // The pending gate is the contract's shape, and its fields are typed.
  assert.deepEqual(Object.keys(view.pending), ['gate', 'title', 'question', 'fields', 'context']);
  for (const f of view.pending.fields) {
    assert.ok(['choice', 'text', 'date', 'boolean', 'id'].includes(f.type) && typeof f.required === 'boolean' && f.name && f.label, f.name);
    if (f.type === 'choice') assert.ok(f.options.every((o) => o.value && o.label), f.name);
  }
  assert.ok(view.pending.context.every((c) => typeof c.label === 'string' && typeof c.value === 'string'));
  // The Detective's proposed change to the lead is shown and not applied.
  assert.match(view.activity.find((a) => a.node === 'detective').summary, /proposes a change to the lead; the change is not applied/);
  assert.equal(view.record.lead.id, 'lead-001');
  assert.ok(!existsSync(join(w.dir, 'drafts')), 'nothing is drafted before the principal approves the chase');

  // The chase is approved: a draft is written to the drafts folder and the thread waits for the principal to send it.
  view = await answer(w, 'gate_chase', CHASE);
  assert.deepEqual([view.status, view.pending.gate, view.record.accountId, view.record.draft.status, view.record.draft.channel, view.record.draft.step], ['waiting', 'gate_outreach', 'acme-bank', 'draft', 'email', 2]);
  assert.ok(existsSync(view.record.draft.path));
  assert.equal(readJsonl(join(w.dir, 'touches.jsonl')).length, 1, 'writing a draft logs no touch');

  // The principal sends it and reports a reply: the reply goes on the touch log and a coaching card is written.
  principalSends(w);
  view = await answer(w, 'gate_outreach', REPLIED);
  assert.deepEqual([view.pending.gate, view.record.reply.category, view.record.reply.logged, view.record.conversation.action], ['gate_documents', 'interested', 'logged', 'respond']);
  assert.ok(existsSync(view.record.conversation.path));
  assert.deepEqual(readJsonl(join(w.dir, 'touches.jsonl')).map((e) => e.type), ['touch', 'touch', 'reply']);

  // Stages are recorded one at a time, on the principal's word, until the data room is open.
  view = await answer(w, 'gate_documents', { stage: 'nda_sent' });
  assert.equal(view.pending.gate, 'gate_documents');
  view = await answer(w, 'gate_documents', { stage: 'nda_signed' });
  view = await answer(w, 'gate_documents', ROOM);
  assert.deepEqual([view.record.dealId, view.record.conversation.stage], [DEAL, 'data_room_open']);
  assert.deepEqual(readJsonl(join(w.dir, 'conversations', 'acme-bank', 'stages.jsonl')).filter((l) => l.type === 'stage').map((l) => l.stage), ['replied', 'nda_sent', 'nda_signed', 'data_room_open']);

  // An empty room is not underwritten: the thread waits at the packet gate, and builds again once documents are registered.
  assert.deepEqual([view.pending.gate, view.record.packet.usable, view.record.packet.documents], ['gate_packet', false, 0]);
  registerDocuments(w);
  view = await answer(w, 'gate_packet', { action: 'rebuild' });
  assert.deepEqual([view.pending.gate, view.record.packet.usable, view.record.packet.documents], ['gate_decision', true, 3]);
  assert.deepEqual(nodesRun(view).slice(-5).sort(), ['data_room', 'ic_chair', 'uw_brief', 'uw_skeptic', 'uw_sponsor']);
  const { panel } = view.record;
  assert.deepEqual([panel.status, panel.independent, panel.recommendation, panel.missing.length], ['both_reads', true, null, 0]);
  assert.match(panel.bidRange.low, /^\$[\d,]+$/);
  assert.ok(existsSync(panel.memoPath) && existsSync(panel.path));
  assert.equal(pathOf(view).decision, 'current');

  // The decision: recorded with who made it. Only what the principal's answers decided is recorded for the improvement loop.
  view = await answer(w, 'gate_decision', { decision: 'bid', ownershipVerdict: 'right' });
  assert.deepEqual([view.status, view.pending, view.stage], ['done', null, 'decision']);
  assert.deepEqual([view.record.decision.decision, view.record.decision.by, view.record.decision.panelRun], ['bid', BY, DAY]);
  assert.ok(view.path.every((p) => p.status === 'done'));
  assert.deepEqual(view.record.outcomes.recorded.map((r) => `${r.element}=${r.result}`), ['lead=in_box_real', 'screen=chased_conversation', 'conversation=nda_or_data_room', 'ownership=right']);
  assert.ok(view.record.outcomes.recorded.every((r) => r.by === BY));
  // The underwriting result is not known yet, so it is proposed with its command, not recorded.
  assert.deepEqual(view.record.outcomes.proposals.map((p) => [p.element, p.result]), [['underwriting', null], ['dataroom', null]]);
  assert.match(view.record.outcomes.proposals[0].command, /^outbound improve record --element underwriting --key saguaro-01 /);
  const verdicts = readJsonl(join(w.dir, 'improve', 'ledger.jsonl'));
  assert.deepEqual(verdicts.map((v) => v.element).sort(), ['conversation', 'lead', 'ownership', 'screen']);

  // Every step left a plain sentence, with who or what did it.
  for (const a of view.activity) assert.ok(a.at && a.agent && a.node && a.event && a.summary.length > 10 && !/[\n\r]/.test(a.summary), JSON.stringify(a));
  assert.deepEqual([...new Set(view.activity.filter((a) => a.event === 'answered').map((a) => a.agent))], ['principal']);
  assert.match(renderThread(view), /DONE[\s\S]*\[x\] Decision[\s\S]*Estimated model cost so far: \$0\.\d{4}/);
});

test('cost: every model-backed step adds its usage and its cost to the thread, and a code step adds none', async () => {
  const w = world({ chair: ['The two reads disagree on the cap rate.'] });
  let view = await start(w);
  const afterDetective = view.costUsd;
  assert.ok(afterDetective > 0);
  assert.equal(view.activity.find((a) => a.node === 'detective').costUsd, afterDetective);
  assert.ok(view.usage.input_tokens >= 5000);
  for (const node of ['scout', 'market_analyst', 'screen']) assert.equal(view.activity.find((a) => a.node === node).costUsd, undefined, node);

  await toDecisionGateFrom(w);
  view = await getThread({ dir: w.dir, threadId: 'thread-one' });
  const cost = (node) => view.activity.find((a) => a.node === node).costUsd ?? 0;
  assert.ok(cost('uw_sponsor') > 0 && cost('uw_skeptic') > 0);
  const sum = Math.round((afterDetective + cost('uw_sponsor') + cost('uw_skeptic') + cost('ic_chair')) * 1e6) / 1e6;
  assert.equal(view.costUsd, sum);
  assert.ok(view.costUsd > afterDetective);
  // 4000 + 1000 (research) + 1000 + 500 (support check) for the Detective, then 1000 + 500 for each reviewer, and the chair's prose if it ran.
  assert.ok(view.usage.input_tokens >= 7000 && view.usage.output_tokens >= 2500, JSON.stringify(view.usage));
  assert.equal(view.record.sponsorRead.costUsd, cost('uw_sponsor'));
});
async function toDecisionGateFrom(w) {
  await answer(w, 'gate_chase', CHASE);
  principalSends(w);
  await answer(w, 'gate_outreach', REPLIED);
  for (const stage of ['nda_sent', 'nda_signed']) await answer(w, 'gate_documents', { stage });
  await answer(w, 'gate_documents', ROOM);
  registerDocuments(w);
  return answer(w, 'gate_packet', { action: 'rebuild' });
}

test('a lead the screen holds ends the thread as held, with the reason, and no principal is asked anything', async () => {
  const w = world();
  const view = await start(w, { lead: { ...LEAD, balance: 400_000 } });
  assert.deepEqual([view.status, view.pending, view.stage], ['held', null, 'screen']);
  assert.deepEqual(view.record.screen.holds.map((h) => h.code), ['OUT_OF_BOX']);
  assert.match(view.activity.at(-1).summary, /^Held: /);
  assert.equal(view.activity.at(-1).event, 'held');
  assert.deepEqual(pathOf(view), { sourced: 'done', ownership: 'done', market: 'done', screen: 'held', outreach: 'skipped', conversation: 'skipped', data_room: 'skipped', underwriting: 'skipped', decision: 'skipped' });
  assert.deepEqual((await listThreads({ dir: w.dir })).map((r) => [r.status, r.stage, r.waitingOn]), [['held', 'screen', null]]);
  await assert.rejects(answer(w, 'gate_chase', CHASE), /is held; it is not waiting on a principal/);
  assert.ok(!existsSync(join(w.dir, 'drafts')));
});

test('a dry run runs the code steps, calls no model, asks no principal and saves nothing', async () => {
  const w = world();
  const view = await start(w, { dryRun: true });
  assert.deepEqual([view.dryRun, view.status, view.pending, view.costUsd], [true, 'done', null, 0]);
  assert.deepEqual(nodesRun(view).sort(), ['detective', 'market_analyst', 'scout', 'screen', 'start']);
  assert.match(view.activity.find((a) => a.node === 'detective').summary, /^Dry run: the Detective would research 4 of 4 open question\(s\)\. No model was called\./);
  assert.equal(w.clients.detective.calls.length, 0);
  assert.ok(!existsSync(join(w.dir, 'graph')), 'a dry run writes no thread, no index and no work file');
  assert.ok(!existsSync(join(w.dir, 'detective')));
  assert.deepEqual(await listThreads({ dir: w.dir }), []);
  assert.equal(await getThread({ dir: w.dir, threadId: 'thread-one' }), null);
});

test('persistence: a thread started under one saver is listed, read and resumed from a new one on the same folder', async () => {
  const w = world();
  const first = await start(w);
  const file = join(w.dir, 'graph', 'threads', 'thread-one.json');
  assert.ok(existsSync(file));

  // A fresh FileSaver and a freshly compiled graph, as a new process would have: the pending gate and the values are all there.
  const { graph } = buildPipelineGraph({ dir: w.dir, deps: null, checkpointer: new FileSaver(w.dir) });
  const snapshot = await graph.getState({ configurable: { thread_id: 'thread-one' } });
  assert.deepEqual(snapshot.next, ['gate_chase']);
  assert.equal(snapshot.tasks[0].interrupts[0].value.gate, 'gate_chase');
  assert.equal(snapshot.values.ownership.holder, 'Canyon State Bank');

  // The contract functions build a new saver on every call; with different dependency objects they still continue the same thread.
  const read = await getThread({ dir: w.dir, threadId: 'thread-one' });
  assert.deepEqual(read, first);
  const other = world();
  const resumed = await resumeThread({ dir: w.dir, threadId: 'thread-one', gate: 'gate_chase', answer: { decision: 'pass', passReason: 'not_real' }, by: 'Sam Example', deps: { ...other.deps, clients: {} } });
  assert.deepEqual([resumed.status, resumed.record.decision.decision, resumed.record.decision.by], ['done', 'pass', 'Sam Example']);
  assert.deepEqual(resumed.activity.slice(0, first.activity.length), first.activity);
  assert.deepEqual(resumed.record.outcomes.recorded.map((r) => `${r.element}=${r.result}`), ['lead=not_real']);
  assert.deepEqual(pathOf(resumed).outreach, 'done');
  assert.deepEqual([pathOf(resumed).conversation, pathOf(resumed).decision], ['skipped', 'skipped']);

  // The list is the index, newest first, in the contract's shape.
  await startThread({ dir: w.dir, lead: { ...LEAD, id: 'lead-002', label: 'Second Invented Hotel' }, by: BY, deps: { ...w.deps, clients: { detective: world().clients.detective }, now: () => new Date(`${DAY}T16:00:00Z`) }, threadId: 'thread-two' });
  const rows = await listThreads({ dir: w.dir });
  assert.deepEqual(rows.map((r) => [r.threadId, r.leadId, r.label, r.sector, r.metro, r.stage, r.status, r.waitingOn]), [
    ['thread-two', 'lead-002', 'Second Invented Hotel', 'hospitality', 'Phoenix', 'outreach', 'waiting', 'gate_chase'],
    ['thread-one', 'lead-001', LEAD.label, 'hospitality', 'Phoenix', 'outreach', 'done', null],
  ]);
  assert.deepEqual(Object.keys(rows[0]), ['threadId', 'leadId', 'label', 'sector', 'metro', 'stage', 'status', 'waitingOn', 'updatedAt']);
  assert.match(renderThreadList(rows), /waiting\s+outreach\s+gate_chase\s+thread-two/);
  await assert.rejects(start(w), /already exists/);
});

test('the thread file holds summaries and paths: no model client, no key, no prompt and no raw model reply', async () => {
  const w = world();
  w.deps.clients.detective.apiKey = 'sk-test-not-a-real-key';
  process.env.GRAPH_TEST_SECRET = 'env-secret-that-must-not-be-stored';
  await toDecisionGate(w);
  delete process.env.GRAPH_TEST_SECRET;
  const stored = [join(w.dir, 'graph', 'threads', 'thread-one.json'), join(w.dir, 'graph', 'index.json'), ...readdirSync(join(w.dir, 'graph', 'work', 'thread-one')).map((f) => join(w.dir, 'graph', 'work', 'thread-one', f))]
    .map((f) => readFileSync(f, 'utf8')).join('\n');
  // Checkpoints are base64, so look inside them too.
  const thread = readJson(join(w.dir, 'graph', 'threads', 'thread-one.json'));
  const decoded = JSON.stringify(thread, (k, v) => (typeof v === 'string' && v.length > 40 && /^[A-Za-z0-9+/=]+$/.test(v) ? Buffer.from(v, 'base64').toString('utf8') : v));
  for (const text of [stored, decoded]) {
    for (const secret of ['sk-test-not-a-real-key', 'env-secret-that-must-not-be-stored', '<packet_and_evaluation>', '"messages"', '"system"']) {
      assert.ok(!text.includes(secret), `what the graph stored contains ${secret}`);
    }
  }
  // The thread itself carries a summary of each read (stance, counts, hashes, a path), never the read's words.
  for (const words of ['SPONSOR-ONLY-PHRASE', 'SKEPTIC-ONLY-PHRASE']) assert.ok(!decoded.includes(words), `the thread file contains the read's text (${words})`);
  assert.ok(decoded.includes('Canyon State Bank') && decoded.includes('gate_decision'), 'the decoded checkpoint is readable, so the checks above looked at real content');
  // The work folder holds the market view, the packet and the two reads (hashes, not prompts).
  assert.deepEqual(readdirSync(join(w.dir, 'graph', 'work', 'thread-one')).sort(), ['market-view.json', 'packet.json', 'read-skeptic.json', 'read-sponsor.json']);
  const read = readJson(join(w.dir, 'graph', 'work', 'thread-one', 'read-sponsor.json'));
  assert.deepEqual([read.sent, read.outputs, typeof read.promptHash], [undefined, undefined, 'string']);
});

test('describeGraph is the compiled graph: the same nodes, and every edge runs between two of them', async () => {
  const w = world();
  const desc = describeGraph();
  const { graph } = buildPipelineGraph({ dir: w.dir, deps: null, checkpointer: new FileSaver(w.dir) });
  const compiled = Object.keys(graph.nodes).filter((id) => !id.startsWith('__'));
  assert.deepEqual(desc.nodes.map((n) => n.id).sort(), compiled.sort());
  for (const n of desc.nodes) {
    assert.ok(['agent', 'gate', 'code'].includes(n.kind) && n.label && 'agentId' in n, n.id);
    assert.equal(n.kind === 'agent', n.kind === 'agent' && typeof n.agentId === 'string', n.id);
    if (n.kind === 'gate') assert.equal(n.agentId, null);
  }
  const ids = new Set([...desc.nodes.map((n) => n.id), desc.start, desc.end]);
  for (const e of desc.edges) assert.ok(ids.has(e.from) && ids.has(e.to) && (e.label === null || typeof e.label === 'string'), JSON.stringify(e));
  // The drawn edges are the ones the compiled graph can take (it also has the failure edges, described once in onFailure).
  const drawable = await graph.getGraphAsync();
  const real = new Set(drawable.edges.map((e) => `${e.source}>${e.target}`));
  for (const e of desc.edges) assert.ok(real.has(`${e.from}>${e.to}`), `${e.from} -> ${e.to} is drawn but the graph cannot take it`);
  // The spec's shape: the two parallel pairs, and the gates in order.
  const out = (from) => desc.edges.filter((e) => e.from === from).map((e) => e.to).sort();
  assert.deepEqual([out('scout'), out('uw_brief'), out('detective'), out('uw_skeptic')], [['detective', 'market_analyst'], ['uw_skeptic', 'uw_sponsor'], ['screen'], ['ic_chair']]);
  assert.deepEqual(desc.nodes.filter((n) => n.kind === 'gate').map((n) => n.id), ['gate_chase', 'gate_outreach', 'gate_documents', 'gate_packet', 'gate_decision', 'gate_retry']);
  assert.deepEqual(desc.onFailure.gate, 'gate_retry');
  const mermaid = renderMermaid(desc);
  assert.match(mermaid, /^flowchart TD\n/);
  for (const n of desc.nodes) assert.ok(mermaid.includes(n.id), n.id);
  // The diagram in the documentation is this one, not a drawing that can drift.
  assert.ok(readFileSync(join(REPO, 'docs', 'agent-graph.md'), 'utf8').includes(`\`\`\`mermaid\n${mermaid}\n\`\`\``), 'docs/agent-graph.md does not show the graph as built');
});

test('a data folder inside the repository is refused by every entry point', async () => {
  const inside = join(REPO, 'tmp-data');
  const w = world();
  await assert.rejects(startThread({ dir: inside, lead: LEAD, by: BY, deps: w.deps }), /inside the repository/);
  await assert.rejects(listThreads({ dir: inside }), /inside the repository/);
  await assert.rejects(getThread({ dir: inside, threadId: 'thread-one' }), /inside the repository/);
  await assert.rejects(resumeThread({ dir: inside, threadId: 'thread-one', gate: 'gate_chase', answer: CHASE, by: BY, deps: w.deps }), /inside the repository/);
  assert.throws(() => new FileSaver(inside), /inside the repository/);
  assert.ok(!existsSync(inside));
  // A thread id is a safe file name or it is refused.
  await assert.rejects(start(w, { threadId: '../escape' }), /id/i);
  await assert.rejects(startThread({ dir: w.dir, lead: { ...LEAD, id: '../x' }, by: BY, deps: w.deps }), /id/i);
  await assert.rejects(startThread({ dir: w.dir, lead: LEAD, by: '', deps: w.deps }), /named principal is required/);
  assert.equal(methods.elements.lead.results.includes('in_box_real'), true);
});

test('a thread can be walked to the outreach gate and read back identically', async () => {
  const w = world();
  const view = await toOutreachGate(w);
  assert.deepEqual(await getThread({ dir: w.dir, threadId: 'thread-one' }), view);
});
