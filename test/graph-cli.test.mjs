// The `outbound pipeline` command group (cli-team.mjs): start, list, show, resume, graph. The handlers are called as cli.mjs
// calls them, with no API key, so no model client exists and nothing can reach a network. Invented data, a throwaway folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { makeDir, put } from './kit.mjs';
import { runTeamCommand, TEAM_COMMANDS, TEAM_HELP } from '../cli-team.mjs';
import { describeGraph } from '../src/graph/pipeline.mjs';
import { LEAD, rules, world } from './graph-kit.mjs';

delete process.env.ANTHROPIC_API_KEY;

// One command, as the command line runs it; returns what it printed.
async function run(w, sub, flags = {}) {
  const printed = [];
  await runTeamCommand({ cmd: 'pipeline', sub, flags, dir: w.dir, rules, ctx: w.deps.ctx, loadAccount: () => { throw new Error('not used'); }, out: (x) => printed.push(x) });
  return printed.length === 1 ? printed[0] : printed;
}
const leadFile = () => { const inbox = makeDir(); put(inbox, 'lead.json', LEAD); return join(inbox, 'lead.json'); };

test('pipeline graph prints the nodes and edges, or a mermaid flowchart', async () => {
  const w = world();
  assert.deepEqual(await run(w, 'graph'), describeGraph());
  assert.match(await run(w, 'graph', { mermaid: true }), /^flowchart TD\n[\s\S]*gate_decision[\s\S]*record_outcomes --> end_/);
  assert.ok(TEAM_COMMANDS.includes('pipeline'));
  assert.match(TEAM_HELP, /outbound pipeline start --lead-file PATH --by NAME \[--dry-run\]/);
  assert.match(TEAM_HELP, /outbound pipeline resume --thread ID --gate G --by NAME --answer/);
});

test('pipeline start --dry-run runs the code steps, calls no model and saves nothing', async () => {
  const w = world();
  const text = await run(w, 'start', { 'lead-file': leadFile(), by: 'Pat Example', 'dry-run': true });
  assert.match(text, /DONE \(dry run, not saved\)[\s\S]*Dry run: the Detective would research[\s\S]*Worth a touch/);
  assert.match(await run(w, 'list'), /^No pipeline threads yet\./);
  const json = await run(w, 'start', { 'lead-file': leadFile(), by: 'Pat Example', 'dry-run': true, json: true });
  assert.deepEqual([json.dryRun, json.status, json.costUsd], [true, 'done', 0]);
});

test('pipeline start, list, show and resume: with no key the model step fails plainly, and a principal stops or retries it', async () => {
  const w = world();
  const before = process.exitCode;
  const started = await run(w, 'start', { 'lead-file': leadFile(), by: 'Pat Example', thread: 'cli-one' });
  assert.equal(process.exitCode, 1, 'a failed thread sets a failing exit code');
  process.exitCode = before;
  assert.match(started, /cli-one — Saguaro Suites Hotel — FAILED[\s\S]*Detective failed: No model client was given for the Detective[\s\S]*Set ANTHROPIC_API_KEY and retry/);
  assert.match(started, /WAITING ON A PRINCIPAL: A step failed: retry or stop \(gate_retry\)[\s\S]*outbound pipeline resume --thread cli-one --gate gate_retry --by NAME --answer/);
  assert.match(await run(w, 'list'), /failed\s+ownership\s+gate_retry\s+cli-one\s+Saguaro Suites Hotel/);
  assert.deepEqual((await run(w, 'list', { json: true })).map((r) => [r.threadId, r.status, r.waitingOn]), [['cli-one', 'failed', 'gate_retry']]);
  assert.equal((await run(w, 'show', { thread: 'cli-one', json: true })).pending.gate, 'gate_retry');
  assert.match(await run(w, 'show', { thread: 'cli-one' }), /Answer fields:\n {2}action \(required\): What next \[retry \| stop\]/);

  // Refusals a principal can act on.
  await assert.rejects(run(w, 'show', { thread: 'nope' }), /No pipeline thread with that id/);
  await assert.rejects(run(w, 'show', {}), /--thread is required/);
  await assert.rejects(run(w, 'start', { 'lead-file': leadFile() }), /--by is required/);
  await assert.rejects(run(w, 'resume', { thread: 'cli-one', gate: 'gate_retry', by: 'Pat Example', answer: '{not json' }), /--answer must be one JSON object/);
  await assert.rejects(run(w, 'resume', { thread: 'cli-one', gate: 'gate_chase', by: 'Pat Example', answer: '{"decision":"pass"}' }), /is waiting on "gate_retry"/);
  await assert.rejects(run(w, 'resume', { thread: 'cli-one', gate: 'gate_retry', answer: '{"action":"stop"}' }), /--by is required/);
  await assert.rejects(run(w, 'frobnicate'), /^Error: Usage: outbound pipeline start/);

  // The answer may come from a file outside the repository.
  const inbox = makeDir();
  put(inbox, 'answer.json', { action: 'stop' });
  const stopped = await run(w, 'resume', { thread: 'cli-one', gate: 'gate_retry', by: 'Pat Example', 'answer-file': join(inbox, 'answer.json') });
  process.exitCode = before;
  assert.match(stopped, /Pat Example stopped the thread after detective failed\./);
});
