// The agent team's roster (agents.json, docs/agent-team.md): who each agent is, what it may and must not read, the code it runs, its
// checks and who signs off its work. This module loads the roster, checks it against the repository as it really is, and prints it.
// It runs no agent. checkAgentTeam is what keeps the roster honest: a module, export, model job, method element, graph node or
// command the roster names and the repository does not have is a problem, in a sentence.
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { REPO } from './paths.mjs';
import { TEAM_COMMANDS, TEAM_HELP } from './team-help.mjs';
import { describeGraph } from './graph/pipeline.mjs';
import * as distressSignals from './distress-signals.mjs';
import * as distressSignalsMatch from './distress-signals-match.mjs';
import * as sourcerDesk from './sourcer-desk.mjs';
import * as detective from './detective.mjs';
import * as macro from './macro.mjs';
import * as marketIntel from './market-intel.mjs';
import * as engagement from './engagement.mjs';
import * as conversations from './conversations.mjs';
import * as conversationStages from './conversation-stages.mjs';
import * as dataroom from './dataroom.mjs';
import * as dataroomRegister from './dataroom-register.mjs';
import * as dataroomExtract from './dataroom-extract.mjs';
import * as uwPanel from './uw-panel.mjs';
import * as uwPanelReads from './uw-panel-reads.mjs';
import * as uwPanelChair from './uw-panel-chair.mjs';

// The modules an agent's action may name, imported here so the check reads their REAL exports. The repository allows no import with
// a computed path (test/deals-handoff.test.mjs), so a module is added to this table when the roster first names it.
const MODULES = Object.freeze({
  'src/distress-signals.mjs': distressSignals, 'src/distress-signals-match.mjs': distressSignalsMatch, 'src/sourcer-desk.mjs': sourcerDesk,
  'src/detective.mjs': detective, 'src/macro.mjs': macro, 'src/market-intel.mjs': marketIntel, 'src/engagement.mjs': engagement,
  'src/conversations.mjs': conversations, 'src/conversation-stages.mjs': conversationStages, 'src/dataroom.mjs': dataroom,
  'src/dataroom-register.mjs': dataroomRegister, 'src/dataroom-extract.mjs': dataroomExtract, 'src/uw-panel.mjs': uwPanel,
  'src/uw-panel-reads.mjs': uwPanelReads, 'src/uw-panel-chair.mjs': uwPanelChair,
});

export const ROSTER_FILE = 'agents.json';
export const AGENT_KINDS = Object.freeze(['code', 'model', 'code+model']);
const ID = /^[a-z][a-z0-9_]{0,39}$/;
const TEXT_FIELDS = Object.freeze(['id', 'name', 'role', 'node', 'kind', 'humanSignOff', 'status']);
const LIST_FIELDS = Object.freeze(['topics', 'instructions', 'guardrails', 'mayRead', 'mustNotRead', 'modelJobs']);
const ACTION_FIELDS = Object.freeze(['name', 'module', 'export', 'command']);
const COMMAND = /^outbound ([a-z][a-z-]*) ([a-z][a-z-]*)$/;
const WRAP = 110;

const isText = (v) => typeof v === 'string' && v.trim().length > 0;
const isTextList = (v) => Array.isArray(v) && v.every(isText);

// The shape of one entry; anything wrong is a sentence naming the agent and the field.
function shapeProblems(agent, index) {
  const who = isText(agent?.id) ? `Agent "${agent.id}"` : `Agent #${index + 1}`;
  if (!agent || typeof agent !== 'object' || Array.isArray(agent)) return [`${who} is not an object.`];
  const problems = [];
  for (const field of TEXT_FIELDS) if (!isText(agent[field])) problems.push(`${who} has no "${field}".`);
  if (isText(agent.id) && !ID.test(agent.id)) problems.push(`${who}: the id must be lowercase letters, digits and underscores.`);
  if (!Number.isInteger(agent.order) || agent.order < 1) problems.push(`${who}: "order" must be a whole number from 1.`);
  if (isText(agent.kind) && !AGENT_KINDS.includes(agent.kind)) problems.push(`${who}: "kind" must be one of ${AGENT_KINDS.join(', ')}.`);
  for (const field of LIST_FIELDS) if (!isTextList(agent[field])) problems.push(`${who}: "${field}" must be a list of text.`);
  if (agent.methodElement !== null && !isText(agent.methodElement)) problems.push(`${who}: "methodElement" must be an element of methods.json, or null.`);
  if (!Array.isArray(agent.actions) || !agent.actions.length) problems.push(`${who} has no actions.`);
  else agent.actions.forEach((action, i) => { for (const field of ACTION_FIELDS) if (!isText(action?.[field])) problems.push(`${who}: action #${i + 1} has no "${field}".`); });
  if (isText(agent.kind) && Array.isArray(agent.modelJobs) && (agent.kind === 'code') !== (agent.modelJobs.length === 0)) {
    problems.push(`${who}: a code-only agent names no model job, and an agent with a model names at least one.`);
  }
  // A list an agent must not read is the point of the roster; an empty one is an omission.
  if (Array.isArray(agent.mustNotRead) && !agent.mustNotRead.length) problems.push(`${who}: "mustNotRead" is empty.`);
  return problems;
}

export function rosterProblems(doc) {
  if (!doc || !Array.isArray(doc.agents) || !doc.agents.length) return [`${ROSTER_FILE} must hold a non-empty "agents" list.`];
  const problems = doc.agents.flatMap(shapeProblems);
  for (const field of ['id', 'order', 'node']) {
    const seen = new Set();
    for (const agent of doc.agents) {
      if (seen.has(agent?.[field])) problems.push(`Two agents share the ${field} "${agent[field]}".`);
      seen.add(agent?.[field]);
    }
  }
  return problems;
}

// Reads agents.json. A roster whose shape is wrong is refused whole: a half-read roster would describe a team that does not exist.
export function loadAgentTeam(root = REPO) {
  const file = join(root, ROSTER_FILE);
  let doc;
  try { doc = JSON.parse(readFileSync(file, 'utf8')); }
  catch (error) { throw new Error(`The agent roster (${ROSTER_FILE}) could not be read: ${error.message}`); }
  const problems = rosterProblems(doc);
  if (problems.length) throw new Error(`The agent roster (${ROSTER_FILE}) is not usable:\n${problems.map((p) => `- ${p}`).join('\n')}`);
  return { version: doc.version ?? null, agents: [...doc.agents].sort((a, b) => a.order - b.order) };
}

export function agentSpec(team, id) {
  const spec = team.agents.find((agent) => agent.id === id);
  if (!spec) throw new Error(`No agent "${id}". The team is: ${team.agents.map((agent) => agent.id).join(', ')}.`);
  return spec;
}

// ---- The check against the repository -------------------------------------------------------------------------------------------------
// A rule file that is missing or is not JSON reads as empty here, so each job or element the roster names is reported as missing.
const readJsonFile = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
const readTextFile = (file) => { try { return readFileSync(file, 'utf8'); } catch { return ''; } };

// The module's real exports. The file must exist under `root`, and the module must be one this check has imported.
function exportsOf(root, modulePath, modules) {
  const file = resolve(root, modulePath);
  if (isAbsolute(modulePath) || relative(root, file).startsWith('..')) return { error: 'is outside the repository' };
  if (!existsSync(file)) return { error: 'does not exist' };
  const loaded = modules[modulePath.replaceAll('\\', '/')];
  if (!loaded) return { error: 'is not a module the roster check imports; add it to MODULES in src/agent-team.mjs' };
  return { names: Object.keys(loaded) };
}

// `outbound CMD SUB` is known when a help line for CMD lists SUB as a word (help lines join sub-commands with "|").
function commandKnown(command, helpText) {
  const m = COMMAND.exec(command);
  if (!m) return false;
  const [, cmd, sub] = m;
  const word = new RegExp(`(^|[\\s|])${sub}($|[\\s|])`);
  return helpText.split('\n').some((line) => line.split(`outbound ${cmd} `).slice(1).some((rest) => word.test(rest)));
}

// What the check compares the roster with: the code as imported above, and the rule files at `root`. A test may hand in any part.
function repositoryFacts(root, given) {
  return {
    modules: given.modules ?? MODULES,
    models: given.models ?? readJsonFile(join(root, 'models.json')) ?? {},
    methods: given.methods ?? readJsonFile(join(root, 'methods.json')) ?? { elements: {} },
    nodes: given.nodes ?? describeGraph().nodes,
    teamCommands: given.teamCommands ?? TEAM_COMMANDS,
    teamHelp: given.teamHelp ?? TEAM_HELP,
    // Commands that are not the team's own (engage, sourcing) are documented in the main help, in cli.mjs.
    mainHelp: given.mainHelp ?? readTextFile(join(root, 'cli.mjs')),
  };
}

function agentProblems(agent, facts, root) {
  const who = `${agent.name} (${agent.id})`;
  const problems = [];
  const node = facts.nodes.find((n) => n.id === agent.node);
  if (!node) problems.push(`${who}: the pipeline graph has no node "${agent.node}".`);
  else if (node.agentId !== agent.id) problems.push(`${who}: the graph's node "${agent.node}" belongs to "${node.agentId}", not to this agent.`);
  for (const action of agent.actions) {
    const found = exportsOf(root, action.module, facts.modules);
    if (found.error) problems.push(`${who}: ${action.module} ${found.error}.`);
    else if (!found.names.includes(action.export)) problems.push(`${who}: ${action.module} does not export "${action.export}".`);
    const own = facts.teamCommands.includes(COMMAND.exec(action.command)?.[1]);
    if (!commandKnown(action.command, own ? facts.teamHelp : facts.mainHelp)) problems.push(`${who}: the command "${action.command}" is not in ${own ? 'the agent team\'s help (TEAM_HELP)' : 'the command line\'s help'}.`);
  }
  for (const job of agent.modelJobs) if (!facts.models[job]?.model) problems.push(`${who}: models.json has no "${job}" job.`);
  if (agent.methodElement !== null && !facts.methods.elements?.[agent.methodElement]) problems.push(`${who}: methods.json has no "${agent.methodElement}" element.`);
  return problems;
}

// Every problem with the roster, measured against the repository: an empty list means every module file and export, every model job,
// every method element, every graph node and every command the roster names really exists. `given` lets a test stand in for any of
// them: { models, methods, nodes, teamCommands, teamHelp, mainHelp, modules }.
export function checkAgentTeam({ team, root = REPO, ...given }) {
  const shape = rosterProblems(team);
  if (shape.length) return shape;
  const facts = repositoryFacts(root, given);
  const problems = team.agents.flatMap((agent) => agentProblems(agent, facts, root));
  // An agent node of the graph that no roster entry owns is an agent nobody described.
  for (const node of facts.nodes) {
    if (node.kind !== 'gate' && node.agentId && !team.agents.some((agent) => agent.id === node.agentId)) problems.push(`The graph's node "${node.id}" names the agent "${node.agentId}", which is not on the roster.`);
  }
  return problems;
}

// ---- Plain text, for the command line --------------------------------------------------------------------------------------------------
const KIND_WORDS = Object.freeze({ code: 'code only', model: 'a model', 'code+model': 'code, with a model' });

function wrap(text, indent) {
  const lines = [];
  let line = '';
  for (const word of String(text).split(/\s+/).filter(Boolean)) {
    if (line && indent.length + line.length + 1 + word.length > WRAP) { lines.push(indent + line); line = word; } else line = line ? `${line} ${word}` : word;
  }
  return [...lines, ...(line ? [indent + line] : [])];
}
const SIGN_OFF_INDENT = ' '.repeat('Signed off by:  '.length);
const bullets = (title, items) => [title, ...(items.length ? items.flatMap((item) => wrap(`- ${item}`, '  ')) : ['  (none)'])];

export function renderAgentTeam(team) {
  const width = Math.max(...team.agents.map((agent) => agent.name.length));
  return [
    `The agent team: ${team.agents.length} agents, in the order a lead meets them. None sends a message; a principal decides and sends.`,
    '',
    ...team.agents.flatMap((agent) => [
      `${String(agent.order).padStart(2)}. ${agent.name.padEnd(width)}  ${agent.id}  [${KIND_WORDS[agent.kind]}; ${agent.status}]`,
      ...wrap(agent.role, '    '),
    ]),
    '',
    'One agent in full: outbound agents spec --agent ID.   The roster against the repository: outbound agents check.',
  ].join('\n');
}

export function renderAgentSpec(spec) {
  return [
    `${spec.name} (${spec.id})`,
    ...wrap(spec.role, '  '),
    '',
    `Runs as:        ${KIND_WORDS[spec.kind]}${spec.modelJobs.length ? ` (models.json: ${spec.modelJobs.join(', ')})` : ''}`,
    `Graph node:     ${spec.node}`,
    `Method element: ${spec.methodElement ?? 'none'}`,
    `Status:         ${spec.status}`,
    ...wrap(spec.humanSignOff, SIGN_OFF_INDENT).map((line, i) => (i === 0 ? `Signed off by:  ${line.trim()}` : line)),
    '',
    ...bullets('Topics:', spec.topics),
    ...bullets('Instructions:', spec.instructions),
    'Actions:',
    ...spec.actions.map((action) => `  - ${action.name}: ${action.command}   (${action.module} ${action.export})`),
    ...bullets('Guardrails:', spec.guardrails),
    ...bullets('May read:', spec.mayRead),
    ...bullets('Must not read:', spec.mustNotRead),
  ].join('\n');
}
