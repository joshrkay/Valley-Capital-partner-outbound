// The pipeline: the agent team run as one LangGraph thread per lead (docs/agent-graph.md). This is the contract the console and the
// command line both code to:
//   describeGraph()                                        the nodes and edges (static)
//   startThread({ dir, lead, by, deps })                   a new thread, run until the first gate or the end
//   listThreads({ dir })                                   one row per thread, newest first
//   getThread({ dir, threadId })                           the ThreadView, or null
//   resumeThread({ dir, threadId, gate, answer, by, deps }) a principal's answer to the pending gate
// deps = { clients, rules, knowledge, playbooks, methods, ctx, now } (src/graph/deps.mjs); tests inject fakes. A thread lives in the
// private data folder (graph/threads/<threadId>.json) and nowhere else. Nothing in the graph sends a message, approves a draft or
// touches a mailbox; it researches, reads, drafts into the drafts folder and waits for a named principal.
import { randomBytes } from 'node:crypto';
import { openSync, closeSync, statSync, rmSync } from 'node:fs';
import { Command, MemorySaver } from '@langchain/langgraph';
import { exists, safeId } from '../store.mjs';
import { FileSaver, assertPrivateDir, threadPath } from './checkpoint.mjs';
import { buildPipelineGraph, gateContext, describeGraph, renderMermaid } from './build.mjs';
import { GATES, checkAnswer, principalName } from './gates.mjs';
import { threadView, pendingOf, indexThread, readIndex } from './view.mjs';
import { activityEntry } from './state.mjs';

export { describeGraph, renderMermaid };
export { renderThread, renderThreadList } from './view.mjs';

const MAX_LEAD_ID_IN_THREAD = 40;
const SUFFIX_BYTES = 3;
// A thread never loops forever: the longest honest path (every gate, a few rebuilds and retries) is far below this.
const RECURSION_LIMIT = 80;
const configOf = (threadId) => ({ configurable: { thread_id: threadId }, recursionLimit: RECURSION_LIMIT });

function newThreadId(leadId, now) {
  return `${String(leadId).slice(0, MAX_LEAD_ID_IN_THREAD)}-${now.toISOString().slice(0, 10).replaceAll('-', '')}-${randomBytes(SUFFIX_BYTES).toString('hex')}`;
}

async function viewOf({ graph, threadId }) {
  return threadView({ threadId, snapshot: await graph.getState(configOf(threadId)) });
}

// Runs the graph until it pauses or ends, then reports the thread as it stands. The index is brought up to date even when the run
// throws, so a list view never shows a thread as further along (or less far along) than its file says.
async function runAndView({ dir, graph, threadId, input, persist }) {
  try { await graph.invoke(input, configOf(threadId)); }
  finally { if (persist && exists(threadPath(dir, threadId))) indexThread(dir, await viewOf({ graph, threadId })); }
  return viewOf({ graph, threadId });
}

// `dryRun` (or deps.dryRun) runs the code steps and stops before any model call and before any question to a principal; nothing of a
// dry run is saved. `threadId` may be given (a safe id); otherwise one is made from the lead id and the date.
export async function startThread({ dir, lead, by, deps = {}, threadId = null, dryRun = false }) {
  assertPrivateDir(dir);
  const who = principalName(by);
  if (!lead || typeof lead !== 'object' || Array.isArray(lead)) throw new Error('A lead must be one JSON object (the shape `outbound sourcing desk --leads` reads).');
  safeId(lead.id);
  const dry = dryRun === true || deps?.dryRun === true;
  const { graph, deps: resolved } = buildPipelineGraph({ dir, deps: { ...deps, dryRun: dry }, checkpointer: dry ? new MemorySaver() : new FileSaver(dir) });
  const now = resolved.now();
  const id = safeId(threadId ?? newThreadId(lead.id, now));
  if (!dry && exists(threadPath(dir, id))) throw new Error(`A pipeline thread "${id}" already exists. Show it, or start another with a different id.`);
  const at = now.toISOString();
  const input = {
    meta: { threadId: id, startedBy: who, startedAt: at, dryRun: dry }, lead: structuredClone(lead), status: 'running',
    activity: [activityEntry({ at, agent: 'principal', node: 'start', event: 'started', summary: `${who} started a pipeline thread for lead ${lead.id}${dry ? ' (dry run: no model is called and nothing is saved)' : ''}.` })],
  };
  return runAndView({ dir, graph, threadId: id, input, persist: !dry });
}

export async function listThreads({ dir }) {
  return readIndex(assertPrivateDir(dir));
}

export async function getThread({ dir, threadId }) {
  assertPrivateDir(dir);
  if (!exists(threadPath(dir, threadId))) return null;
  const { graph } = buildPipelineGraph({ dir, deps: null, checkpointer: new FileSaver(dir) });
  return viewOf({ graph, threadId });
}

// Refuses, with the reason, when the thread does not exist, is not waiting on a principal, is waiting on a different gate, or the
// answer does not fit the gate's fields and checks. Nothing runs and nothing is written on a refusal.
export async function resumeThread({ dir, threadId, gate, answer, by, deps = {} }) {
  assertPrivateDir(dir);
  const who = principalName(by);
  if (!exists(threadPath(dir, threadId))) throw new Error(`There is no pipeline thread "${threadId}".`);
  const release = lockThread(dir, threadId);
  try {
    return await answerGate({ dir, threadId, gate, answer, who, deps });
  } finally {
    release();
  }
}

// One answer at a time per thread, across the command line and the console: a second answer while the first is still running would
// run the next agent twice (and pay for it twice). The lock is a file made with the exclusive flag; one left by a crashed run is
// taken over after LOCK_STALE_MS.
const LOCK_STALE_MS = 15 * 60 * 1000;
function lockThread(dir, threadId) {
  const path = `${threadPath(dir, threadId)}.lock`;
  const take = () => closeSync(openSync(path, 'wx', 0o600));
  try {
    take();
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    if (Date.now() - statSync(path).mtimeMs < LOCK_STALE_MS) throw new Error(`Thread "${threadId}" is already running an answer. Wait for it to finish, then reload.`);
    rmSync(path, { force: true });
    take();
  }
  return () => rmSync(path, { force: true });
}

async function answerGate({ dir, threadId, gate, answer, who, deps }) {
  const { graph, deps: resolved } = buildPipelineGraph({ dir, deps, checkpointer: new FileSaver(dir) });
  const snapshot = await graph.getState(configOf(threadId));
  const pending = pendingOf(snapshot);
  const view = threadView({ threadId, snapshot });
  if (!pending) throw new Error(`Thread "${threadId}" is ${view.status}; it is not waiting on a principal, so there is nothing to answer.`);
  if (gate !== pending.gate) throw new Error(`Thread "${threadId}" is waiting on "${pending.gate}" (${pending.title}), not "${gate}".`);
  const now = resolved.now();
  const checked = checkAnswer({ gate: GATES[gate], answer, state: snapshot.values, ctx: gateContext({ dir, deps: resolved, today: now.toISOString().slice(0, 10) }) });
  if (!checked.ok) throw new Error(`The answer to "${gate}" was refused:\n${checked.errors.map((e) => `- ${e}`).join('\n')}`);
  return runAndView({ dir, graph, threadId, input: new Command({ resume: { gate, answer: checked.value, by: who, at: now.toISOString() } }), persist: true });
}
