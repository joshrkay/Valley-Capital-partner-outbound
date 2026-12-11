// The pipeline thread's state and its static map (docs/agent-graph.md): one LangGraph thread per lead, one channel per agent output.
// What is kept here is small and serialisable: summaries, and the paths or ids of what an agent wrote to the private data folder.
// A model client, a rule file or a secret is NEVER a channel value: they reach a node through the closure the graph is built with
// (src/graph/build.mjs), so nothing of them can land in a checkpoint file.
import { Annotation } from '@langchain/langgraph';
import { addUsage } from '../model.mjs';

// Every scalar channel takes a reducer, so two nodes of one parallel step can both write without a concurrent-update error.
// `undefined` leaves the value; `null` clears it.
const last = () => Annotation({ reducer: (current, next) => (next === undefined ? current : next), default: () => null });
const COST_DECIMALS = 1e6;
const roundCost = (n) => Math.round(n * COST_DECIMALS) / COST_DECIMALS;

// The Salesforce-style Path, in order.
export const STAGES = Object.freeze([
  { id: 'sourced', label: 'Sourced' }, { id: 'ownership', label: 'Ownership' }, { id: 'market', label: 'Market' }, { id: 'screen', label: 'Screen' },
  { id: 'outreach', label: 'Outreach' }, { id: 'conversation', label: 'Conversation' }, { id: 'data_room', label: 'Data room' },
  { id: 'underwriting', label: 'Underwriting' }, { id: 'decision', label: 'Decision' },
]);
const STAGE_INDEX = Object.freeze(Object.fromEntries(STAGES.map((s, i) => [s.id, i])));
export const stageIndex = (id) => STAGE_INDEX[id] ?? -1;

// Every node of the graph. kind: 'agent' (a member of the roster, agents.json), 'gate' (a principal decides; the node interrupts),
// 'code' (a step with no judgement of its own). `agentId` is the roster entry that owns the node; `model` marks a node that may call a
// model and must therefore report usage and cost. A node id can never equal a channel name (LangGraph refuses it), which is why the
// screen's output lives in `screening`.
export const NODES = Object.freeze([
  { id: 'scout', label: 'Scout', kind: 'agent', agentId: 'scout', stage: 'sourced', model: false },
  { id: 'detective', label: 'Detective', kind: 'agent', agentId: 'detective', stage: 'ownership', model: true },
  { id: 'market_analyst', label: 'Market analyst', kind: 'agent', agentId: 'market_analyst', stage: 'market', model: false },
  { id: 'screen', label: 'Screen', kind: 'code', agentId: 'screen', stage: 'screen', model: false },
  { id: 'gate_chase', label: 'Approve the chase', kind: 'gate', agentId: null, stage: 'outreach', model: false },
  { id: 'outreach', label: 'Outreach draft', kind: 'code', agentId: 'outreach', stage: 'outreach', model: false },
  { id: 'gate_outreach', label: 'Send it yourself, then record what happened', kind: 'gate', agentId: null, stage: 'outreach', model: false },
  { id: 'log_reply', label: 'Log the reply', kind: 'code', agentId: null, stage: 'outreach', model: false },
  { id: 'conversations', label: 'Conversations', kind: 'agent', agentId: 'conversations', stage: 'conversation', model: false },
  { id: 'gate_documents', label: 'Record the stage', kind: 'gate', agentId: null, stage: 'conversation', model: false },
  { id: 'log_stage', label: 'Log the stage', kind: 'code', agentId: null, stage: 'conversation', model: false },
  { id: 'data_room', label: 'Data-room reader', kind: 'agent', agentId: 'data_room_reader', stage: 'data_room', model: false },
  { id: 'gate_packet', label: 'Fix the packet', kind: 'gate', agentId: null, stage: 'data_room', model: false },
  { id: 'uw_brief', label: 'Panel brief', kind: 'code', agentId: null, stage: 'underwriting', model: false },
  { id: 'uw_sponsor', label: 'Underwriting sponsor', kind: 'agent', agentId: 'uw_sponsor', stage: 'underwriting', model: true },
  { id: 'uw_skeptic', label: 'Credit skeptic', kind: 'agent', agentId: 'credit_skeptic', stage: 'underwriting', model: true },
  { id: 'ic_chair', label: 'IC chair', kind: 'agent', agentId: 'ic_chair', stage: 'underwriting', model: true },
  { id: 'gate_decision', label: 'Bid or pass', kind: 'gate', agentId: null, stage: 'decision', model: false },
  // No stage of its own: it closes a thread wherever the thread ended, and must not mark Decision as reached.
  { id: 'record_outcomes', label: 'Record outcomes', kind: 'code', agentId: null, stage: null, model: false },
  { id: 'gate_retry', label: 'A step failed: retry or stop', kind: 'gate', agentId: null, stage: null, model: false },
]);
export const NODE = Object.freeze(Object.fromEntries(NODES.map((n) => [n.id, n])));
export const RETRY_GATE = 'gate_retry';

export const PipelineState = Annotation.Root({
  meta: last(),            // { threadId, startedBy, startedAt, dryRun }
  lead: last(),            // the lead as handed in, with its signal stack attached by the Scout
  signalStack: last(),
  ownership: last(),
  market: last(),
  screening: last(),       // the screen's output (the node is called `screen`)
  accountId: last(),
  draft: last(),
  reply: last(),
  conversation: last(),
  dealId: last(),
  packet: last(),
  uw: last(),              // the panel brief: hashes and paths both reviewers are held to
  sponsorRead: last(),
  skepticRead: last(),
  panel: last(),
  decision: last(),
  outcomes: last(),
  status: last(),          // 'running' | 'held' | 'done'; 'waiting' and 'failed' are read off the thread (src/graph/view.mjs)
  // The furthest stage reached. Two nodes of one step may both write it; the later stage stands.
  stage: Annotation({ reducer: (current, next) => (next == null || stageIndex(next) < stageIndex(current) ? current : next), default: () => null }),
  // The principal's answers, by gate. The last answer to a gate stands.
  answers: Annotation({ reducer: (current, next) => ({ ...current, ...(next ?? {}) }), default: () => ({}) }),
  // Append-only: plain sentences, oldest first.
  activity: Annotation({ reducer: (current, next) => [...current, ...(next ?? [])], default: () => [] }),
  costUsd: Annotation({ reducer: (current, next) => roundCost(current + (next ?? 0)), default: () => 0 }),
  usage: Annotation({ reducer: (current, next) => (next ? addUsage(current, next) : current), default: () => ({}) }),
  // Nodes that failed and have not been retried. `null` clears the list (the retry gate does that).
  failures: Annotation({ reducer: (current, next) => (next === null ? [] : [...current, ...(next ?? [])]), default: () => [] }),
});

const MAX_SENTENCE = 600;
// One line, no control characters, bounded: what a principal reads in the activity timeline.
export const sentence = (text) => String(text ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_SENTENCE);

export function activityEntry({ at, node, event, summary, agent = undefined, costUsd = undefined }) {
  const meta = NODE[node];
  return {
    at, agent: agent ?? meta?.agentId ?? (meta?.kind === 'gate' ? 'principal' : 'pipeline'), node, event, summary: sentence(summary),
    ...(typeof costUsd === 'number' && costUsd > 0 ? { costUsd: roundCost(costUsd) } : {}),
  };
}
