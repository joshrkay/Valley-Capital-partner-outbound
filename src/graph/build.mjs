// The pipeline graph itself (docs/agent-graph.md): one LangGraph StateGraph per lead whose nodes ARE the agents, with an interrupt
// wherever a principal must decide. This file holds the wiring and the three rules every node is held to:
//   1. A gate node does nothing but ask and take the answer: it has no side effect before its interrupt (src/graph/gates.mjs only
//      reads), and what the answer causes is done by the node after it.
//   2. A node that throws becomes a FAILED step with a plain sentence in the activity log and a retry gate; nothing downstream runs
//      on a failed step, and nothing is passed over in silence.
//   3. A model-backed node must report its usage and its cost, or it is a failed step.
// The model clients and the rule files live in this closure (`deps`), never in the state.
import { StateGraph, START, END, interrupt, Command, isGraphBubbleUp } from '@langchain/langgraph';
import { PipelineState, NODES, NODE, RETRY_GATE, activityEntry, sentence } from './state.mjs';
import { GATES, ROOM_STAGES, ENDING_STAGES, CLOSING_CATEGORIES, askOf, checkAnswer, principalName } from './gates.mjs';
import { resolveDeps } from './deps.mjs';
import { scout, detective, marketAnalyst, screen } from './nodes-sourcing.mjs';
import { outreach, logReply, conversations, logStage } from './nodes-outreach.mjs';
import { dataRoom, uwBrief, uwSponsor, uwSkeptic, icChair } from './nodes-underwriting.mjs';
import { recordOutcomes } from './nodes-outcomes.mjs';

export { START, END };

const BODIES = Object.freeze({
  scout, detective, market_analyst: marketAnalyst, screen, outreach, log_reply: logReply, conversations, log_stage: logStage,
  data_room: dataRoom, uw_brief: uwBrief, uw_sponsor: uwSponsor, uw_skeptic: uwSkeptic, ic_chair: icChair, record_outcomes: recordOutcomes,
});
// What a node is shown of the state. A reviewer is shown the brief and NOTHING else: no read, no panel, no other agent's output.
const reviewerCut = (state) => ({ uw: state.uw });
const CUT = Object.freeze({ uw_sponsor: reviewerCut, uw_skeptic: reviewerCut });
// A failed panel step is retried from the brief, so both reads are always of one run and the independence check has both texts.
export const RETRY_FROM = Object.freeze({ uw_sponsor: 'uw_brief', uw_skeptic: 'uw_brief', ic_chair: 'uw_brief' });

const to = (node, label = null) => ({ to: node, label });
const answerTo = (state, gate) => state.answers?.[gate] ?? {};
// Every edge of the graph, as data: the builder and describeGraph() both read this one table.
export const FLOW = Object.freeze([
  { from: 'scout', targets: [to('detective'), to('market_analyst')], pick: () => ['detective', 'market_analyst'] },
  { from: 'detective', targets: [to('screen')], pick: () => 'screen' },
  { from: 'market_analyst', targets: [to('screen')], pick: () => 'screen' },
  { from: 'screen', targets: [to('gate_chase', 'worth a touch'), to(END, 'held')], pick: (s, deps) => (s.screening?.worthATouch && !deps.dryRun ? 'gate_chase' : END) },
  { from: 'gate_chase', targets: [to('outreach', 'chase'), to('record_outcomes', 'pass')], pick: (s) => (answerTo(s, 'gate_chase').decision === 'chase' ? 'outreach' : 'record_outcomes') },
  { from: 'outreach', targets: [to('gate_outreach')], pick: () => 'gate_outreach' },
  {
    from: 'gate_outreach', targets: [to('log_reply', 'they replied'), to('outreach', 'draft again'), to('record_outcomes', 'no reply, or not sent')],
    pick: (s) => ({ replied: 'log_reply', redraft: 'outreach' }[answerTo(s, 'gate_outreach').outcome] ?? 'record_outcomes'),
  },
  { from: 'log_reply', targets: [to('conversations', 'a reply to answer'), to('record_outcomes', 'opt-out or bounce')], pick: (s) => (CLOSING_CATEGORIES.includes(s.reply?.category) ? 'record_outcomes' : 'conversations') },
  { from: 'conversations', targets: [to('gate_documents')], pick: () => 'gate_documents' },
  { from: 'gate_documents', targets: [to('log_stage')], pick: () => 'log_stage' },
  {
    from: 'log_stage', targets: [to('data_room', 'documents available'), to('gate_documents', 'agreement in progress'), to('record_outcomes', 'stalled or declined')],
    pick: (s) => { const { stage } = answerTo(s, 'gate_documents'); return ROOM_STAGES.includes(stage) ? 'data_room' : ENDING_STAGES.includes(stage) ? 'record_outcomes' : 'gate_documents'; },
  },
  { from: 'data_room', targets: [to('uw_brief', 'packet usable'), to('gate_packet', 'packet not usable')], pick: (s) => (s.packet?.usable ? 'uw_brief' : 'gate_packet') },
  {
    from: 'gate_packet', targets: [to('data_room', 'build it again'), to('uw_brief', 'proceed with what is usable'), to('record_outcomes', 'stop')],
    pick: (s) => ({ rebuild: 'data_room', proceed: 'uw_brief' }[answerTo(s, 'gate_packet').action] ?? 'record_outcomes'),
  },
  { from: 'uw_brief', targets: [to('uw_sponsor'), to('uw_skeptic')], pick: () => ['uw_sponsor', 'uw_skeptic'] },
  { from: 'uw_sponsor', targets: [to('ic_chair')], pick: () => 'ic_chair' },
  { from: 'uw_skeptic', targets: [to('ic_chair')], pick: () => 'ic_chair' },
  { from: 'ic_chair', targets: [to('gate_decision')], pick: () => 'gate_decision' },
  { from: 'gate_decision', targets: [to('record_outcomes', 'bid or pass'), to('uw_brief', 'run the panel again')], pick: (s) => (answerTo(s, 'gate_decision').decision === 'rerun_panel' ? 'uw_brief' : 'record_outcomes') },
  { from: 'record_outcomes', targets: [to(END)], pick: () => END },
]);
const WORK_NODES = Object.freeze(NODES.filter((n) => n.kind !== 'gate').map((n) => n.id));

// Static: the nodes and edges as the console draws them. No data folder is read.
export function describeGraph() {
  return {
    nodes: NODES.map(({ id, label, kind, agentId, stage, model }) => ({ id, label, kind, agentId, stage, model })),
    edges: [{ from: START, to: 'scout', label: null }, ...FLOW.flatMap((f) => f.targets.map((t) => ({ from: f.from, to: t.to, label: t.label })))],
    // Not drawn edge by edge: any step that throws goes to the retry gate, which sends the thread back to that step or ends it.
    onFailure: { gate: RETRY_GATE, from: WORK_NODES, retryFrom: RETRY_FROM },
    start: START, end: END,
  };
}

// What a gate may read (never write): the data folder, the date, the method registry, the conversation playbook, the touch log.
export function gateContext({ dir, deps, today }) {
  return { dir, today, methods: deps.methods, get playbook() { return deps.conversationPlaybook(); }, touches: () => deps.ctx().touches };
}

// ---- The node wrappers -------------------------------------------------------------------------------------------------------------
// A working node. body(state, tools) -> { update, summary, event?, costUsd?, usage? }. `tools` carries the folder, the injected
// dependencies and the clock; `transient` is in-process only (the reviewers' sent and received text, for the chair's check).
export function workNode({ id, body, dir, deps, transient = new Map() }) {
  const meta = NODE[id];
  const cut = CUT[id] ?? ((state) => state);
  return async function run(state) {
    if (state.failures.length) return {};   // a step of the same round failed: nothing downstream runs until it is retried
    const now = deps.now();
    const at = now.toISOString();
    try {
      const out = await body(cut(state), { dir, deps, transient, threadId: state.meta.threadId, now, at, day: at.slice(0, 10) });
      if (meta.model && (typeof out.costUsd !== 'number' || !Number.isFinite(out.costUsd) || !out.usage || typeof out.usage !== 'object')) {
        throw new Error(`${meta.label} is a model-backed step and did not report its usage and cost.`);
      }
      return {
        ...out.update, stage: meta.stage,
        ...(meta.model ? { costUsd: out.costUsd, usage: out.usage } : {}),
        activity: [activityEntry({ at, node: id, event: out.event ?? 'ran', summary: out.summary, costUsd: meta.model ? out.costUsd : undefined })],
      };
    } catch (error) {
      if (isGraphBubbleUp(error)) throw error;
      const message = sentence(error?.message ?? String(error));
      const spent = typeof error?.costUsd === 'number' && Number.isFinite(error.costUsd) ? error.costUsd : 0;
      return {
        stage: meta.stage, failures: [{ node: id, message, at }],
        ...(spent ? { costUsd: spent, usage: error.usage ?? {} } : {}),
        activity: [activityEntry({ at, node: id, event: 'failed', summary: `${meta.label} failed: ${message}`, costUsd: spent })],
      };
    }
  };
}

// What a resume must carry, checked again inside the node: a gate never takes an answer on trust from its caller.
function accept(gate, resume, state, ctx) {
  if (!resume || typeof resume !== 'object' || resume.gate !== gate.id) throw new Error(`The thread is waiting on "${gate.id}". Answer that gate.`);
  const by = principalName(resume.by);
  const checked = checkAnswer({ gate, answer: resume.answer, state, ctx });
  if (!checked.ok) throw new Error(`The answer to "${gate.id}" was refused: ${checked.errors.join(' ')}`);
  return { answer: checked.value, by, at: String(resume.at) };
}

// A gate node: ask, wait, take the answer. Everything before the interrupt is a read.
function gateNode({ gate, dir, deps }) {
  return async function ask(state) {
    if (state.failures.length) return {};
    const ctx = gateContext({ dir, deps, today: deps.now().toISOString().slice(0, 10) });
    const resume = interrupt(askOf(gate, state, ctx));
    const { answer, by, at } = accept(gate, resume, state, ctx);
    return {
      ...gate.apply({ answer, by, at, state }), stage: NODE[gate.id].stage,
      answers: { [gate.id]: { ...answer, by, at } },
      activity: [activityEntry({ at, node: gate.id, event: 'answered', summary: `${by} answered "${gate.title}": ${gate.say(answer)}.` })],
    };
  };
}

// The retry gate: reached only from a failed step. Retry clears the failure and sends the thread back to the step; stop ends it failed.
function retryNode({ dir, deps }) {
  const gate = GATES[RETRY_GATE];
  return async function retry(state) {
    const ctx = gateContext({ dir, deps, today: deps.now().toISOString().slice(0, 10) });
    const resume = interrupt(askOf(gate, state, ctx));
    const { answer, by, at } = accept(gate, resume, state, ctx);
    const failed = state.failures.map((f) => f.node);
    const targets = [...new Set(failed.map((node) => RETRY_FROM[node] ?? node))];
    const answers = { [RETRY_GATE]: { ...answer, by, at } };
    if (answer.action === 'retry') {
      return new Command({ goto: targets, update: { failures: null, answers, activity: [activityEntry({ at, node: RETRY_GATE, event: 'retried', summary: `${by} retried ${failed.join(', ')}${targets.join() === failed.join() ? '' : ` (from ${targets.join(', ')})`}.` })] } });
    }
    return new Command({ goto: END, update: { answers, activity: [activityEntry({ at, node: RETRY_GATE, event: 'stopped', summary: `${by} stopped the thread after ${failed.join(', ')} failed.` })] } });
  };
}

// A step that failed goes to the retry gate; a step that was skipped because a sibling failed ends its branch; otherwise the flow decides.
const router = (id, pick, deps) => (state) => {
  if (state.failures.some((f) => f.node === id)) return RETRY_GATE;
  if (state.failures.length) return END;
  return pick(state, deps);
};

// deps: see src/graph/deps.mjs (null is enough to read a thread). checkpointer: a FileSaver for a real thread, a MemorySaver for a dry run.
export function buildPipelineGraph({ dir, deps = null, checkpointer }) {
  const resolved = resolveDeps(deps, dir);
  const transient = new Map();
  const graph = new StateGraph(PipelineState);
  for (const id of WORK_NODES) graph.addNode(id, workNode({ id, body: BODIES[id], dir, deps: resolved, transient }));
  for (const gate of Object.values(GATES)) {
    if (gate.id === RETRY_GATE) graph.addNode(gate.id, retryNode({ dir, deps: resolved }), { ends: [...WORK_NODES, END] });
    else graph.addNode(gate.id, gateNode({ gate, dir, deps: resolved }));
  }
  graph.addEdge(START, 'scout');
  for (const f of FLOW) graph.addConditionalEdges(f.from, router(f.from, f.pick, resolved), [...new Set([...f.targets.map((t) => t.to), RETRY_GATE, END])]);
  return { graph: graph.compile({ checkpointer }), deps: resolved };
}

// The graph as a mermaid flowchart, from the same table (docs/agent-graph.md prints it).
export function renderMermaid(desc = describeGraph()) {
  const shape = (n) => (n.kind === 'gate' ? `${n.id}{{"${n.label}"}}` : n.kind === 'agent' ? `${n.id}(["${n.label}"])` : `${n.id}["${n.label}"]`);
  const name = (id) => (id === START ? 'start_((start))' : id === END ? 'end_((end))' : id);
  return [
    'flowchart TD',
    ...desc.nodes.map((n) => `  ${shape(n)}`),
    ...desc.edges.map((e) => `  ${name(e.from)} ${e.label ? `-- "${e.label}" -->` : '-->'} ${name(e.to)}`),
    '  any_step["any step that throws"] -. "failed" .-> ' + desc.onFailure.gate,
    `  ${desc.onFailure.gate} -. "retry" .-> any_step`,
    `  ${desc.onFailure.gate} -. "stop" .-> end_((end))`,
  ].join('\n');
}
