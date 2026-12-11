// The rules every node of the pipeline graph is held to (src/graph/build.mjs, src/graph/gates.mjs), in code and here in test:
//   - nothing in the graph sends a message, approves a draft or touches a mailbox (by inspection of what it imports);
//   - a gate has no side effect before its interrupt, and what an answer causes happens only after the answer;
//   - an answer is checked against the gate's declared fields and needs a named principal; a wrong gate is refused;
//   - a failed step is a FAILED thread with a plain sentence, never silent, and it can be retried;
//   - a model-backed step reports its usage and cost, or it is a failed step.
// Invented data, fake clients, a throwaway folder outside the repository. No network and no live model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join, relative } from 'node:path';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { makeDir, REPO } from './kit.mjs';
import { listThreads, getThread, resumeThread } from '../src/graph/pipeline.mjs';
import { workNode, describeGraph } from '../src/graph/build.mjs';
import { GATES, validateAnswer, principalName } from '../src/graph/gates.mjs';
import { NODES } from '../src/graph/state.mjs';
import {
  DAY, NOW, BY, world, start, answer, principalSends, registerDocuments, detectiveClient, CHASE, REPLIED, ROOM, toOutreachGate, toDocumentsGate, toPacketGate, toDecisionGate,
} from './graph-kit.mjs';

// ---- By inspection --------------------------------------------------------------------------------------------------------------------
const GRAPH_DIR = join(REPO, 'src', 'graph');
const graphFiles = () => readdirSync(GRAPH_DIR).filter((f) => f.endsWith('.mjs')).map((f) => join(GRAPH_DIR, f));
// Every import of a file: [{ names: ['a', 'b'] | ['*'], from }], static and dynamic.
function importsOf(file) {
  const source = readFileSync(file, 'utf8');
  const out = [];
  for (const m of source.matchAll(/^\s*(?:import|export)\s+(?:([\s\S]*?)\s+from\s+)?['"]([^'"]+)['"]/gm)) {
    const braces = /\{([\s\S]*?)\}/.exec(m[1] ?? '');
    out.push({ from: m[2], names: braces ? braces[1].split(',').map((n) => n.trim().split(/\s+as\s+/)[0]).filter(Boolean) : ['*'] });
  }
  for (const m of source.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g)) out.push({ from: m[1], names: ['*'] });
  return out;
}

test('nothing in the graph sends a message, approves a draft or touches a mailbox: no graph file imports a module or a function that can', () => {
  const files = [...graphFiles(), join(REPO, 'src', 'agent-team.mjs')];
  assert.ok(files.length >= 12);
  // Modules that send, approve or read mail; and the functions that record a send or approve a draft, wherever they are exported from.
  const FORBIDDEN_MODULES = /(?:^|\/)(?:mailbox|gmailsend|sendgate|draft|senders|calls|sweep)\.mjs$|^node:(?:http|https|net|tls|dgram|child_process)$|^(?:googleapis|nodemailer|@anthropic-ai\/sdk)/;
  const FORBIDDEN_NAMES = ['approveDraft', 'runDrafter', 'recordTouch', 'recordObservedSend', 'createGmailDraft', 'sendApproved', 'addSuppression', 'makeClient'];
  for (const file of files) {
    const rel = relative(REPO, file);
    const imports = importsOf(file);
    assert.ok(imports.length > 0, `${rel}: no import was parsed`);
    for (const i of imports) {
      assert.ok(!FORBIDDEN_MODULES.test(i.from), `${rel} imports ${i.from}`);
      for (const name of i.names) assert.ok(!FORBIDDEN_NAMES.includes(name), `${rel} imports ${name} from ${i.from}`);
    }
    const source = readFileSync(file, 'utf8');
    assert.ok(!/\bfetch\s*\(/.test(source), `${rel} calls fetch`);
    assert.ok(!/process\.env/.test(source), `${rel} reads the environment (a key must come in as an injected client)`);
  }
  // The graph imports the guard for two things only: its context, and the event a principal's own answer decided.
  const guardNames = files.flatMap((f) => importsOf(f).filter((i) => i.from.endsWith('/guard.mjs')).flatMap((i) => i.names)).sort();
  assert.deepEqual(guardNames, ['loadContext', 'recordEvent']);
  // No model client is ever built in the graph: clients are injected (the command line builds them, tests pass fakes).
  for (const file of files) assert.ok(!/new\s+Anthropic|messages\.create/.test(readFileSync(file, 'utf8')), relative(REPO, file));
});

test('the gates module can only read: it imports no function that writes, so a gate has nothing to do before its interrupt', () => {
  const imports = importsOf(join(GRAPH_DIR, 'gates.mjs'));
  const names = imports.flatMap((i) => i.names.map((n) => `${i.from}:${n}`)).sort();
  assert.deepEqual(names, ['../conversation-stages.mjs:STAGES', '../conversation-stages.mjs:allowedNextStages', '../conversation-stages.mjs:readStages', '../cre-veteran.mjs:VETERAN_SEATS', '../store.mjs:readJson', 'node:path:join']);
  // And the gate nodes in build.mjs are built from that module alone: between the top of the node and interrupt() there is no call.
  const build = readFileSync(join(GRAPH_DIR, 'build.mjs'), 'utf8');
  const gateNode = /function gateNode[\s\S]*?\n}\n/.exec(build)[0];
  const before = gateNode.slice(gateNode.indexOf('return async function ask'), gateNode.indexOf('interrupt('));
  assert.deepEqual([...before.matchAll(/\b([A-Za-z_]+)\(/g)].map((m) => m[1]).filter((n) => !['ask', 'gateContext', 'now', 'toISOString', 'slice', 'askOf'].includes(n)), []);
  // Every gate declares its fields, and every gate node of the graph has a gate.
  assert.deepEqual(Object.keys(GATES).sort(), NODES.filter((n) => n.kind === 'gate').map((n) => n.id).sort());
  for (const node of describeGraph().nodes.filter((n) => n.kind === 'gate')) assert.equal(GATES[node.id].title, node.label);
});

// Everything under the data folder, by content: two equal trees mean nothing was written, changed or removed.
function treeHash(dir) {
  const hash = createHash('sha256');
  const walk = (d) => { for (const name of readdirSync(d).sort()) { const p = join(d, name); if (statSync(p).isDirectory()) walk(p); else hash.update(`${relative(dir, p)}\0`).update(readFileSync(p)); } };
  walk(dir);
  return hash.digest('hex');
}

test('a refused answer changes nothing: wrong gate, unknown thread, unnamed principal, undeclared field, wrong type', async () => {
  const w = world();
  await start(w);
  const before = treeHash(w.dir);
  const refuse = (over, pattern) => assert.rejects(resumeThread({ dir: w.dir, threadId: 'thread-one', gate: 'gate_chase', answer: CHASE, by: BY, deps: w.deps, ...over }), pattern);

  await refuse({ gate: 'gate_decision', answer: { decision: 'bid' } }, /is waiting on "gate_chase" \(Approve the chase\), not "gate_decision"/);
  await refuse({ gate: 'gate_outreach', answer: { outcome: 'no_reply' } }, /not "gate_outreach"/);
  await refuse({ gate: undefined }, /not "undefined"/);
  await refuse({ threadId: 'no-such-thread' }, /There is no pipeline thread "no-such-thread"/);
  for (const by of ['', '   ', true, undefined, 'x'.repeat(81), 'Pat\nExample']) await refuse({ by }, /A named principal is required/);
  await refuse({ answer: null }, /must be one JSON object/);
  await refuse({ answer: [CHASE] }, /must be one JSON object/);
  await refuse({ answer: {} }, /"decision" is required/);
  await refuse({ answer: { decision: 'maybe' } }, /"decision" must be one of: chase, pass/);
  await refuse({ answer: { ...CHASE, approveDraft: true } }, /"approveDraft" is not a field of this gate/);
  await refuse({ answer: { ...CHASE, accountId: '../../etc/passwd' } }, /"accountId" must be an id/);
  await refuse({ answer: { ...CHASE, ackRisk: 'yes' } }, /"ackRisk" must be true or false/);
  await refuse({ answer: { ...CHASE, submarket: 'x'.repeat(201) } }, /"submarket" must be plain text, 200 characters or fewer/);
  await refuse({ answer: { decision: 'chase' } }, /"accountId" is required to chase/);
  await refuse({ answer: { ...CHASE, accountId: 'no-such-bank' } }, /There is no account file for "no-such-bank"[\s\S]*never invents a contact/);
  assert.equal(treeHash(w.dir), before, 'a refused answer wrote to the data folder');
  assert.equal((await getThread({ dir: w.dir, threadId: 'thread-one' })).pending.gate, 'gate_chase');

  // The same at the later gates: dates that are not dates or are in the future, a stage out of order, a verdict with a re-run.
  await answer(w, 'gate_chase', CHASE);
  principalSends(w);
  const atOutreach = treeHash(w.dir);
  await assert.rejects(answer(w, 'gate_outreach', { outcome: 'replied' }), /"category" is required when they replied[\s\S]*"replyDate" is required/);
  await assert.rejects(answer(w, 'gate_outreach', { ...REPLIED, replyDate: '2026-13-45' }), /"replyDate" must be a real date/);
  await assert.rejects(answer(w, 'gate_outreach', { ...REPLIED, replyDate: '2027-01-01' }), /"replyDate" is in the future/);
  await assert.rejects(answer(w, 'gate_outreach', { ...REPLIED, category: 'thrilled' }), /"category" must be one of/);
  await assert.rejects(answer(w, 'gate_outreach', { outcome: 'no_reply', category: 'interested' }), /belongs only to "replied"/);
  assert.equal(treeHash(w.dir), atOutreach);
  await answer(w, 'gate_outreach', REPLIED);
  const atDocuments = treeHash(w.dir);
  await assert.rejects(answer(w, 'gate_documents', ROOM), /"data_room_open" cannot follow a first reply\. Next can be: nda_sent, stalled, declined/);
  await assert.rejects(answer(w, 'gate_documents', { stage: 'replied' }), /"stage" must be one of/);
  await assert.rejects(answer(w, 'gate_documents', { stage: 'nda_sent', date: '2026-12-01' }), /A later stage cannot be dated earlier/);
  await assert.rejects(answer(w, 'gate_documents', { stage: 'nda_sent', dealId: 'deal-x' }), /A deal id belongs to/);
  assert.equal(treeHash(w.dir), atDocuments);
  await answer(w, 'gate_documents', { stage: 'nda_sent' });
  await answer(w, 'gate_documents', { stage: 'nda_signed' });
  await assert.rejects(answer(w, 'gate_documents', { stage: 'data_room_open' }), /"dealId" is required once documents are available/);
  await answer(w, 'gate_documents', ROOM);
  registerDocuments(w);
  await answer(w, 'gate_packet', { action: 'rebuild' });
  const atDecision = treeHash(w.dir);
  await assert.rejects(answer(w, 'gate_decision', { decision: 'rerun_panel', ownershipVerdict: 'right' }), /Record a verdict with the bid or pass decision, not with a re-run/);
  await assert.rejects(answer(w, 'gate_decision', { decision: 'bid', ownershipVerdict: 'probably' }), /"ownershipVerdict" must be one of: right, wrong_holder/);
  await assert.rejects(answer(w, 'gate_decision', { decision: 'bid', bid: 5000000 }), /"bid" is not a field of this gate/);
  assert.equal(treeHash(w.dir), atDecision);
});

test('what an answer causes happens only after the answer: reaching a gate writes nothing of what the gate decides', async () => {
  const w = world();
  const at = (rel) => existsSync(join(w.dir, rel));
  const touches = () => readFileSync(join(w.dir, 'touches.jsonl'), 'utf8').trim().split('\n').length;

  await start(w);                                             // waiting at gate_chase
  assert.deepEqual([at('drafts'), at('improve')], [false, false]);
  await answer(w, 'gate_chase', CHASE);                       // waiting at gate_outreach: the draft exists, nothing about a reply does
  assert.deepEqual([at('drafts/acme-bank'), touches(), at('conversations')], [true, 1, false]);
  principalSends(w);
  await answer(w, 'gate_outreach', REPLIED);                  // waiting at gate_documents: the reply is logged, no stage is
  assert.deepEqual([touches(), at('conversations/acme-bank/stages.jsonl'), at('dataroom')], [3, false, false]);
  await answer(w, 'gate_documents', { stage: 'nda_sent' });
  assert.deepEqual([at('conversations/acme-bank/stages.jsonl'), at('dataroom')], [true, false]);
  await answer(w, 'gate_documents', { stage: 'nda_signed' });
  await answer(w, 'gate_documents', ROOM);                    // waiting at gate_packet: the room is open, no panel has run
  assert.deepEqual([at('dataroom'), at('panel')], [true, false]);
  registerDocuments(w);
  await answer(w, 'gate_packet', { action: 'rebuild' });      // waiting at gate_decision: the panel ran, no verdict is recorded
  assert.deepEqual([at('panel'), at('improve')], [true, false]);
  await answer(w, 'gate_decision', { decision: 'pass' });
  assert.equal(at('improve/ledger.jsonl'), true);
  // The graph approved nothing and sent nothing: the draft is still a draft, and the only sends on the log are the principal's own.
  const draft = JSON.parse(readFileSync(join(w.dir, 'drafts', 'acme-bank', '2-email.json'), 'utf8'));
  assert.equal(draft.status, 'draft');
  assert.ok(!draft.approvedBy && !draft.approval);
  assert.ok(!at('mailbox') && !at('gmail'));
});

test('validateAnswer keeps declared fields only and trims text; a principal\'s name is required text', () => {
  const fields = GATES.gate_chase.fields({ methods: null });
  const ok = validateAnswer({ fields, answer: { decision: 'chase', accountId: 'acme-bank', submarket: '  North Phoenix  ', seat: '', ackRisk: false }, today: DAY });
  assert.deepEqual(ok, { ok: true, errors: [], value: { decision: 'chase', accountId: 'acme-bank', submarket: 'North Phoenix', ackRisk: false } });
  assert.equal(principalName('  Pat Example '), 'Pat Example');
  for (const gate of Object.values(GATES)) {
    for (const f of gate.fields({ methods: null, playbook: null })) assert.ok(['choice', 'text', 'date', 'boolean', 'id'].includes(f.type) && f.label && typeof f.required === 'boolean', `${gate.id}.${f.name}`);
    assert.ok(gate.fields({ methods: null, playbook: null }).some((f) => f.required), `${gate.id} has no required field`);
  }
});

// ---- Failure ----------------------------------------------------------------------------------------------------------------------------
test('a failed step is a FAILED thread with a plain sentence, the work beside it is kept, and a retry runs only what failed', async () => {
  const w = world({ detective: detectiveClient({ failFirst: true }) });
  let view = await start(w);
  assert.deepEqual([view.status, view.stage, view.pending.gate, view.failures.map((f) => f.node)], ['failed', 'ownership', 'gate_retry', ['detective']]);
  const failed = view.activity.find((a) => a.event === 'failed');
  assert.deepEqual([failed.node, failed.agent], ['detective', 'detective']);
  assert.match(failed.summary, /^Detective failed: The Detective did not finish \(.+\)\. Nothing was written about who holds the debt\.$/);
  assert.match(view.pending.context[0].value, /The Detective did not finish/);
  // The Market analyst ran beside it and its work is kept; the Screen did not run on a failed step.
  assert.equal(view.record.market.available, true);
  assert.deepEqual([view.record.ownership, view.record.screen], [null, null]);
  assert.ok(!view.activity.some((a) => a.node === 'screen'));
  assert.deepEqual((await listThreads({ dir: w.dir })).map((r) => [r.status, r.waitingOn]), [['failed', 'gate_retry']]);
  assert.deepEqual(view.path.find((p) => p.id === 'ownership').status, 'current');
  // Only the retry gate can be answered, by a named principal.
  await assert.rejects(answer(w, 'gate_chase', CHASE), /is waiting on "gate_retry"/);
  await assert.rejects(answer(w, 'gate_retry', { action: 'again' }), /"action" must be one of: retry, stop/);

  view = await answer(w, 'gate_retry', { action: 'retry' });
  assert.deepEqual([view.status, view.pending.gate, view.failures, view.record.ownership.holder], ['waiting', 'gate_chase', [], 'Canyon State Bank']);
  const ran = (node) => view.activity.filter((a) => a.node === node).length;
  assert.deepEqual([ran('detective'), ran('market_analyst'), ran('screen')], [2, 1, 1]);
  assert.match(view.activity.find((a) => a.event === 'retried').summary, /^Pat Example retried detective\.$/);
});

test('any throw in a step is caught the same way, and stopping a failed thread ends it failed, on the record', async () => {
  // The veteran knowledge base is missing, so the outreach step cannot write its draft.
  const w = world();
  const { knowledge, ...withoutKnowledge } = w.deps;
  await start(w);
  let view = await resumeThread({ dir: w.dir, threadId: 'thread-one', gate: 'gate_chase', answer: CHASE, by: BY, deps: withoutKnowledge });
  assert.deepEqual([view.status, view.pending.gate, view.stage], ['failed', 'gate_retry', 'outreach']);
  assert.match(view.activity.at(-1).summary, /^Outreach draft failed: The pipeline was started without the veteran knowledge base \(deps\.knowledge\), which this step needs\.$/);
  assert.equal(view.record.draft, null);
  assert.ok(!existsSync(join(w.dir, 'drafts')));
  // Retried with the knowledge base, the same step writes the draft.
  view = await answer(w, 'gate_retry', { action: 'retry' });
  assert.deepEqual([view.status, view.pending.gate, view.record.draft.status], ['waiting', 'gate_outreach', 'draft']);

  const v = world({ detective: detectiveClient({ failFirst: true }) });
  await start(v);
  const stopped = await answer(v, 'gate_retry', { action: 'stop' });
  assert.deepEqual([stopped.status, stopped.pending, stopped.failures.length], ['failed', null, 1]);
  assert.match(stopped.activity.at(-1).summary, /^Pat Example stopped the thread after detective failed\.$/);
  await assert.rejects(answer(v, 'gate_retry', { action: 'retry' }), /is failed; it is not waiting on a principal/);
});

test('a panel step that fails is retried from the brief, so both reads are always of one run', async () => {
  const w = world();
  await toPacketGate(w);
  registerDocuments(w);
  const { sponsor, ...noSponsor } = w.clients;
  let view = await resumeThread({ dir: w.dir, threadId: 'thread-one', gate: 'gate_packet', answer: { action: 'rebuild' }, by: BY, deps: { ...w.deps, clients: noSponsor } });
  assert.deepEqual([view.status, view.failures.map((f) => f.node)], ['failed', ['uw_brief']]);
  assert.match(view.activity.at(-1).summary, /No model client was given for the sponsor case \(deps\.clients\.sponsor\)/);
  assert.equal(w.clients.skeptic.calls.length, 0, 'the skeptic was called although the sponsor could not be');
  view = await answer(w, 'gate_retry', { action: 'retry' });
  assert.deepEqual([view.status, view.pending.gate, view.record.panel.status], ['waiting', 'gate_decision', 'both_reads']);
});

test('a model-backed step that does not report its usage and cost is a failed step; a failure keeps what was spent', async () => {
  const state = { failures: [], meta: { threadId: 'thread-one' }, activity: [] };
  const node = (id, body) => workNode({ id, body, dir: makeDir(), deps: { now: () => NOW } })(state);
  for (const out of [{ update: {}, summary: 'Done.' }, { update: {}, summary: 'Done.', costUsd: 0.01 }, { update: {}, summary: 'Done.', usage: {} }, { update: {}, summary: 'Done.', costUsd: NaN, usage: {} }]) {
    const r = await node('detective', async () => out);
    assert.deepEqual([r.failures.length, r.failures[0].node, r.activity[0].event], [1, 'detective', 'failed']);
    assert.match(r.failures[0].message, /Detective is a model-backed step and did not report its usage and cost\./);
  }
  const good = await node('detective', async () => ({ update: { ownership: { holder: 'x' } }, summary: 'Done.', costUsd: 0.0123, usage: { input_tokens: 10, output_tokens: 5 } }));
  assert.deepEqual([good.costUsd, good.usage, good.activity[0].costUsd, good.failures], [0.0123, { input_tokens: 10, output_tokens: 5 }, 0.0123, undefined]);
  // A code step needs none, and its cost is never counted even if it names one.
  const code = await node('screen', async () => ({ update: {}, summary: 'Done.', costUsd: 5 }));
  assert.deepEqual([code.costUsd, code.activity[0].costUsd], [undefined, undefined]);
  // A step that spent money before it failed still reports the money.
  const spent = await node('detective', async () => { throw Object.assign(new Error('It stopped half way'), { costUsd: 0.02, usage: { input_tokens: 7 } }); });
  assert.deepEqual([spent.costUsd, spent.usage, spent.activity[0].costUsd, spent.failures[0].message], [0.02, { input_tokens: 7 }, 0.02, 'It stopped half way']);
  // Every node that may call a model is marked, and those are exactly the model-backed agents.
  assert.deepEqual(NODES.filter((n) => n.model).map((n) => n.id), ['detective', 'uw_sponsor', 'uw_skeptic', 'ic_chair']);
  // A step skipped because another step of its round failed does nothing at all.
  let called = false;
  assert.deepEqual(await workNode({ id: 'screen', body: async () => { called = true; }, dir: makeDir(), deps: { now: () => NOW } })({ ...state, failures: [{ node: 'detective', message: 'x' }] }), {});
  assert.equal(called, false);
});

test('walking helpers reach the gates they name', async () => {
  assert.equal((await toOutreachGate(world())).pending.gate, 'gate_outreach');
  assert.equal((await toDocumentsGate(world())).pending.gate, 'gate_documents');
  assert.equal((await toDecisionGate(world())).pending.gate, 'gate_decision');
});
