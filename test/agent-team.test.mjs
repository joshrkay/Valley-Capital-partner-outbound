// The agent roster (agents.json, src/agent-team.mjs): it loads, it is checked against the repository as it really is, and the check
// catches a roster that names something the repository does not have. No network, no model, nothing written but a throwaway roster.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeDir, put, loadJson, REPO } from './kit.mjs';
import { loadAgentTeam, agentSpec, checkAgentTeam, rosterProblems, renderAgentTeam, renderAgentSpec, AGENT_KINDS } from '../src/agent-team.mjs';
import { describeGraph } from '../src/graph/pipeline.mjs';
import { TEAM_COMMANDS, TEAM_HELP } from '../src/team-help.mjs';

const team = loadAgentTeam();
const withAgent = (id, change) => ({ ...team, agents: team.agents.map((a) => (a.id === id ? change(structuredClone(a)) : a)) });
const FIELDS = ['id', 'name', 'role', 'order', 'node', 'kind', 'topics', 'instructions', 'actions', 'guardrails', 'mayRead', 'mustNotRead', 'modelJobs', 'methodElement', 'humanSignOff', 'status'];

test('the roster checks out against the real repository: every module, export, model job, method element, graph node and command exists', () => {
  assert.deepEqual(checkAgentTeam({ team }), []);
  assert.deepEqual(checkAgentTeam({ team, root: REPO }), []);
});

test('the team: ten agents in hiring order, each with the contract\'s fields, none of them run live yet', () => {
  assert.deepEqual(team.agents.map((a) => a.id), ['scout', 'detective', 'market_analyst', 'screen', 'outreach', 'conversations', 'data_room_reader', 'uw_sponsor', 'credit_skeptic', 'ic_chair']);
  assert.deepEqual(team.agents.map((a) => a.name), ['Scout', 'Detective', 'Market analyst', 'Screen', 'Outreach', 'Conversations', 'Data-room reader', 'Underwriting sponsor', 'Credit skeptic', 'IC chair']);
  assert.deepEqual(team.agents.map((a) => a.order), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  for (const a of team.agents) {
    for (const f of FIELDS) assert.ok(f in a, `${a.id}.${f}`);
    assert.ok(AGENT_KINDS.includes(a.kind), a.id);
    assert.equal(a.status, 'built, not run live', a.id);
    for (const action of a.actions) assert.deepEqual(Object.keys(action), ['name', 'module', 'export', 'command'], a.id);
    assert.ok(a.guardrails.length >= 2 && a.instructions.length >= 2 && a.mayRead.length && a.mustNotRead.length && a.humanSignOff.length > 20, a.id);
  }
  // The two code-only steps call no model; every agent that names a model job is not code-only.
  assert.deepEqual(team.agents.filter((a) => a.kind === 'code').map((a) => a.id), ['scout', 'market_analyst', 'screen', 'outreach']);
  assert.deepEqual(team.agents.flatMap((a) => a.modelJobs), ['detective', 'objectionSort', 'dataroomExtract', 'uwSponsor', 'uwSkeptic', 'uwChair']);
});

test('what an agent must not read is written down: Conversations stays out of the data room, the panel and the private network; the reviewers never read each other', () => {
  const not = (id) => agentSpec(team, id).mustNotRead.join(' | ');
  assert.match(not('conversations'), /data room/);
  assert.match(not('conversations'), /underwriting panel/);
  assert.match(not('conversations'), /private relationship network/);
  assert.match(not('uw_sponsor'), /credit skeptic's read/);
  assert.match(not('credit_skeptic'), /underwriting sponsor's read/);
  for (const id of ['uw_sponsor', 'credit_skeptic']) {
    assert.ok(!agentSpec(team, id).mayRead.join(' ').match(/skeptic's|sponsor's/), id);
    assert.match(agentSpec(team, id).guardrails.join(' '), /Never sees the/);
    assert.match(agentSpec(team, id).guardrails.join(' '), /Never does arithmetic that reaches a decision/);
  }
  assert.match(agentSpec(team, 'detective').guardrails.join(' '), /Never invents a name, an email or a phone number/);
  assert.match(agentSpec(team, 'outreach').guardrails.join(' '), /Never sends, never approves a draft, never touches a mailbox/);
  assert.match(agentSpec(team, 'ic_chair').instructions.join(' '), /Never average/);
  for (const a of team.agents) assert.match(a.humanSignOff, /principal/i, a.id);
});

test('the roster and the graph agree: every agent owns exactly one node, and every agent node has an owner', () => {
  const nodes = describeGraph().nodes;
  for (const a of team.agents) assert.equal(nodes.find((n) => n.id === a.node)?.agentId, a.id, a.id);
  assert.deepEqual(nodes.filter((n) => n.agentId).map((n) => n.agentId).sort(), team.agents.map((a) => a.id).sort());
  // The reviewers are the graph's two parallel model nodes; the gates belong to no agent.
  assert.deepEqual(nodes.filter((n) => n.kind === 'gate').map((n) => n.agentId), nodes.filter((n) => n.kind === 'gate').map(() => null));
  assert.ok(TEAM_COMMANDS.includes('pipeline') && TEAM_COMMANDS.includes('agents'));
  for (const sub of ['start', 'list', 'show', 'resume', 'graph']) assert.match(TEAM_HELP, new RegExp(`outbound pipeline [^\\n]*\\b${sub}\\b`), sub);
});

test('the check catches a roster that names something the repository does not have, in a sentence', () => {
  const problems = (t, given = {}) => checkAgentTeam({ team: t, ...given });
  assert.match(problems(withAgent('detective', (a) => { a.actions[0].export = 'solveTheCase'; return a; })).join('\n'), /^Detective \(detective\): src\/detective\.mjs does not export "solveTheCase"\.$/);
  assert.match(problems(withAgent('scout', (a) => { a.actions[0].module = 'src/no-such-module.mjs'; return a; })).join('\n'), /Scout \(scout\): src\/no-such-module\.mjs does not exist\./);
  assert.match(problems(withAgent('scout', (a) => { a.actions[0].module = '../outside.mjs'; return a; })).join('\n'), /is outside the repository/);
  assert.match(problems(withAgent('scout', (a) => { a.actions[0].module = 'src/store.mjs'; return a; })).join('\n'), /src\/store\.mjs is not a module the roster check imports; add it to MODULES/);
  assert.match(problems(withAgent('credit_skeptic', (a) => { a.modelJobs = ['uwContrarian']; return a; })).join('\n'), /Credit skeptic \(credit_skeptic\): models\.json has no "uwContrarian" job\./);
  assert.match(problems(withAgent('market_analyst', (a) => { a.methodElement = 'vibes'; return a; })).join('\n'), /methods\.json has no "vibes" element\./);
  assert.match(problems(withAgent('screen', (a) => { a.node = 'triage'; return a; })).join('\n'), /Screen \(screen\): the pipeline graph has no node "triage"\./);
  assert.match(problems(withAgent('screen', (a) => { a.node = 'gate_chase'; return a; })).join('\n'), /the graph's node "gate_chase" belongs to "null", not to this agent/);
  assert.match(problems(withAgent('conversations', (a) => { a.actions[0].command = 'outbound conversation send'; return a; })).join('\n'), /the command "outbound conversation send" is not in the agent team's help \(TEAM_HELP\)\./);
  assert.match(problems(withAgent('outreach', (a) => { a.actions[0].command = 'outbound engage send'; return a; })).join('\n'), /the command "outbound engage send" is not in the command line's help\./);
  assert.match(problems(withAgent('outreach', (a) => { a.actions[0].command = 'engage draft'; return a; })).join('\n'), /is not in/);
  // Measured against what it is given: a models.json without the job, a graph without the node, a help text without the command.
  assert.match(problems(team, { models: {} }).join('\n'), /models\.json has no "detective" job[\s\S]*models\.json has no "uwChair" job/);
  assert.match(problems(team, { methods: { elements: {} } }).join('\n'), /methods\.json has no "lead" element/);
  assert.equal(problems(team, { nodes: [] }).filter((p) => /the pipeline graph has no node/.test(p)).length, team.agents.length);
  assert.equal(problems(team, { teamHelp: '' }).filter((p) => /TEAM_HELP/.test(p)).length, team.agents.flatMap((a) => a.actions).filter((x) => TEAM_COMMANDS.includes(x.command.split(' ')[1])).length);
  assert.match(problems(team, { nodes: [...describeGraph().nodes, { id: 'appraiser', kind: 'agent', agentId: 'appraiser' }] }).join('\n'), /The graph's node "appraiser" names the agent "appraiser", which is not on the roster\./);
  // The shipped models.json and methods.json really are what it reads by default.
  assert.ok(loadJson('models.json').uwSkeptic.model && loadJson('methods.json').elements.dataroom);
});

test('a roster whose shape is wrong is refused whole, with every problem named', () => {
  const broken = { agents: [{ ...team.agents[0], kind: 'robot', topics: 'everything', mustNotRead: [], actions: [{ name: 'x' }] }, { ...team.agents[1], id: 'scout', order: 1, modelJobs: [] }] };
  const problems = rosterProblems(broken).join('\n');
  for (const p of [/"kind" must be one of code, model, code\+model/, /"topics" must be a list of text/, /"mustNotRead" is empty/, /action #1 has no "module"/, /Two agents share the id "scout"/, /Two agents share the order "1"/, /an agent with a model names at least one/]) assert.match(problems, p);
  assert.deepEqual(checkAgentTeam({ team: broken }), rosterProblems(broken));
  assert.deepEqual(rosterProblems({ agents: [] }), ['agents.json must hold a non-empty "agents" list.']);

  const root = makeDir();
  assert.throws(() => loadAgentTeam(root), /The agent roster \(agents\.json\) could not be read/);
  put(root, 'agents.json', broken);
  assert.throws(() => loadAgentTeam(root), /The agent roster \(agents\.json\) is not usable:\n- /);
  put(root, 'agents.json', { version: 1, agents: [...team.agents].reverse() });
  assert.deepEqual(loadAgentTeam(root).agents.map((a) => a.order), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.throws(() => agentSpec(team, 'closer'), /No agent "closer"\. The team is: scout, detective/);
});

test('the renderers are plain text: the list names every agent, the spec says what one may and may not read', () => {
  const list = renderAgentTeam(team);
  for (const a of team.agents) assert.ok(list.includes(a.name) && list.includes(a.id), a.id);
  assert.match(list, /^The agent team: 10 agents/);
  const spec = renderAgentSpec(agentSpec(team, 'credit_skeptic'));
  assert.match(spec, /^Credit skeptic \(credit_skeptic\)\n/);
  assert.match(spec, /Runs as: {8}a model \(models\.json: uwSkeptic\)/);
  assert.match(spec, /Graph node: {5}uw_skeptic/);
  assert.match(spec, /Must not read:\n {2}- the underwriting sponsor's read/);
  assert.match(spec, /Signed off by: {2}A principal decides to bid or pass/);
  for (const text of [list, spec, ...team.agents.map((a) => renderAgentSpec(a))]) {
    assert.ok(!/<\/?(?:div|span|p|b|i|br|ul|li|h\d)\b|\u001b\[|[\u{1F300}-\u{1FAFF}]/u.test(text), 'markup, colour codes or emoji in plain text');
    assert.ok(text.split('\n').every((line) => line.length <= 200));
  }
});
