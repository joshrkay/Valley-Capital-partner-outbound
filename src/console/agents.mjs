// Deal Desk console — Agents: who is on the team and how the work flows between them (docs/console.md).
// The roster comes from team.loadAgentTeam() and the map from pipeline.describeGraph(), both injected; this page only reads them.
// One card per agent: what it is for, what it is told, what it may do, what it must never do, and who signs off its work.
import { briefSummary } from './agent-builder.mjs';
import { loadGraph, loadTeam, humanize, isObj, needsPrincipal } from './data.mjs';
import { esc, table, badge, answer, card, empty, fieldList, notice } from './parts.mjs';
import { renderGraphSvg, KIND_WORDS } from './graph-svg.mjs';

const RUNS_AS = Object.freeze({ code: 'Code only: no model', model: 'A model', 'code+model': 'Code, with a model for the reading' });
const STATUS_TONE = Object.freeze({ active: 'good', live: 'good', ready: 'good', planned: 'neutral', disabled: 'bad', paused: 'neutral' });
const listOf = (items, none) => (Array.isArray(items) && items.length ? `<ul class="plain">${items.map((x) => `<li>${esc(typeof x === 'string' ? x : JSON.stringify(x))}</li>`).join('')}</ul>` : `<p class="muted">${esc(none)}</p>`);

function agentCard(a, ctx) {
  const actions = Array.isArray(a.actions) && a.actions.length
    ? `<ul class="plain">${a.actions.filter(isObj).map((x) => `<li>${esc(humanize(x.name ?? x.export ?? 'action'))}${x.command ? ` <code>${esc(x.command)}</code>` : ''}</li>`).join('')}</ul>`
    : '<p class="muted">None listed.</p>';
  return `<section class="card" aria-label="${esc(a.name ?? a.id)}"><h3>${esc(a.name ?? humanize(a.id))} ${a.status ? badge(humanize(a.status), STATUS_TONE[a.status] ?? 'neutral') : ''}</h3>
    <p>${esc(a.role ?? '')}</p>
    ${fieldList([['Runs as', RUNS_AS[a.kind] ?? humanize(a.kind)], ['Who signs off its work', a.humanSignOff === true ? 'A principal' : a.humanSignOff === false || a.humanSignOff == null ? 'No sign-off step' : String(a.humanSignOff)]], 'kv')}
    <h4>Topics</h4>${listOf(a.topics, 'None listed.')}
    ${briefSummary(ctx, a)}
    <h4>Instructions</h4>${listOf(a.instructions, 'None listed.')}
    <h4>Actions it may take</h4>${actions}
    <h4>Guardrails</h4>${listOf(a.guardrails, 'None listed.')}
    <details><summary>What it may and may not read</summary><h4>May read</h4>${listOf(a.mayRead, 'Nothing listed.')}<h4>Must not read</h4>${listOf(a.mustNotRead, 'Nothing listed.')}</details></section>`;
}

// How many leads sit at each step now: a lead waiting on a principal is counted at that sign-off, any other at its stage.
// A thread's `stage` is a Path stage (sourced, ownership, ...), not a step id, so it is mapped to the first step of that stage.
export function countsByNode(threads, nodes = []) {
  const counts = new Map();
  const ids = new Set(nodes.map((n) => n.id));
  const firstOfStage = (stage) => (ids.has(stage) ? stage : nodes.find((n) => n.stage === stage)?.id ?? stage);
  for (const t of threads) {
    if (t.status === 'done') continue;
    const at = needsPrincipal(t) && t.waitingOn ? t.waitingOn : firstOfStage(t.stage);
    if (typeof at === 'string' && at) counts.set(at, (counts.get(at) ?? 0) + 1);
  }
  return counts;
}

function graphCard(g, counts) {
  if (!g.available) return card('How the work flows', empty(g.reason));
  if (!g.graph.nodes.length) return card('How the work flows', empty('The pipeline has no steps to draw.'));
  const rows = g.graph.nodes.map((n) => `<tr><th scope="row">${esc(n.label ?? humanize(n.id))}</th><td>${esc(KIND_WORDS[n.kind] ?? 'Code step')}</td>
    <td>${esc(g.graph.edges.filter((e) => e.from === n.id).map((e) => g.graph.nodes.find((x) => x.id === e.to)?.label ?? humanize(e.to)).join(', ') || 'The end')}</td><td>${esc(counts.get(n.id) ?? 0)}</td></tr>`);
  return card('How the work flows', `<div class="graph" role="region" aria-label="Drawing of the pipeline; scroll sideways to see all of it" tabindex="0">${renderGraphSvg(g.graph, counts)}</div>
    <ul class="legend" aria-label="Key to the drawing"><li><span class="key agent"></span>Agent: a box with a solid outline</li><li><span class="key gate"></span>Your sign-off: pointed ends and a dashed outline; the work stops here until a principal answers</li>
    <li><span class="key code"></span>Code step: a rounded pill</li><li>A number on a step is how many leads are there now</li></ul>
    <details><summary>The same steps as a table</summary>${table(['Step', 'Kind', 'Leads to', 'Leads here now'], rows, '', 'Pipeline steps in order')}</details>`);
}

export async function pageAgents(ctx, req) {
  const team = loadTeam(ctx);
  const g = loadGraph(ctx);
  const counts = countsByNode(req.threadsState.threads, g.available ? g.graph.nodes : []);
  const gates = g.graph.nodes.filter((n) => n.kind === 'gate').length;
  const lead = !team.available && !g.available ? ['The agent team is not available yet.', 'Nothing to do here until the pipeline is installed; every other page works without it.']
    : [`${team.agents.length} agent(s) on the team; ${gates} step(s) stop for your sign-off.`, req.threadsState.threads.some((t) => needsPrincipal(t)) ? 'Go to Home: a lead is waiting on you.' : 'Nothing: no lead is waiting on a sign-off.'];
  return {
    title: 'Agents', tab: 'agents',
    html: `<h1>Agents</h1>${answer(lead[0], lead[1])}
      ${graphCard(g, counts)}
      ${card('The team', team.available ? (team.agents.length ? `<div class="agents">${team.agents.map((a) => agentCard(a, ctx)).join('')}</div>` : empty('The roster lists no agents.')) : notice(team.reason), { count: team.agents.length })}`,
  };
}
