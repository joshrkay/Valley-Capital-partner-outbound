// Deal Desk console: the agent builder (docs/agent-builder.md). One page per agent where a principal explains, in their own words,
// how that agent should work. They type it or press Speak. The page shows the words back sorted under five headings, names any
// sentence that asks for something no brief can change, and activates the brief under the principal's name.
// All the rules live in src/agent-brief.mjs; this file is the page and three thin actions.
import { InputError, MAX_PRINCIPAL_NAME_CHARS, validateFields, requireDataDir, asInputError } from '../workbench-input.mjs';
import { composeBrief, activateBrief, retireBrief, loadBriefs, briefEffect, groupLines, BRIEF_FIELDS, BRIEF_SOURCES, MAX_SAID_CHARS, MAX_LINES } from '../agent-brief.mjs';
import { loadTeam, isSafeId, humanize } from './data.mjs';
import { esc, card, answer, link, empty, notice, nameField, hidden, resultBox, when, badge } from './parts.mjs';
import { notFoundPage } from './layout.mjs';

const STATUS_TONE = Object.freeze({ active: 'good', replaced: 'neutral', retired: 'neutral' });
const ID = { type: 'string', required: true, max: 64 };
const SAID = { type: 'text', required: true, max: MAX_SAID_CHARS };
const SOURCE = { type: 'string', max: 10 };
const SPEC = Object.freeze({
  preview: { agentId: ID, said: SAID, source: SOURCE },
  activate: { agentId: ID, said: SAID, source: SOURCE, by: { type: 'string', required: true, max: MAX_PRINCIPAL_NAME_CHARS } },
  retire: { agentId: ID, by: { type: 'string', required: true, max: MAX_PRINCIPAL_NAME_CHARS } },
});

function agentOf(ctx, agentId) {
  if (!isSafeId(agentId)) throw new InputError('That is not a valid agent id.');
  const team = loadTeam(ctx);
  if (!team.available) throw new InputError(team.reason);
  const agent = team.agents.find((a) => a.id === agentId);
  if (!agent) throw new InputError('There is no agent by that name. Reload the Agents page and choose again.');
  return agent;
}
const sourceOf = (input) => (BRIEF_SOURCES.includes(input.source) ? input.source : 'typed');
const briefBlocks = (brief) => [
  ...groupLines(brief.lines).map((g) => ({ heading: g.label, items: g.lines.map((text) => ({ text })) })),
  ...(brief.conflicts.length ? [{ heading: 'Not allowed: reword or remove these', items: brief.conflicts.map((c) => ({ badge: 'Refused', tone: 'hot', text: `"${c.text}" ${c.reason}` })) }] : []),
  { heading: 'What activating it changes', items: [{ text: brief.effect.text }] },
];

export function builderActions(ctx) {
  return {
    // Read-only: sorts and checks the words and shows them back. Nothing is stored.
    agentBriefPreview: async (body) => {
      const input = validateFields(SPEC.preview, body);
      const brief = asInputError(() => composeBrief({ agent: agentOf(ctx, input.agentId), said: input.said, source: sourceOf(input) }));
      return brief.conflicts.length
        ? { headline: `${brief.conflicts.length} sentence(s) cannot be in a brief`, tone: 'hot', blocks: briefBlocks(brief) }
        : { headline: `Ready to activate: ${brief.lines.length} instruction(s), in your words`, tone: 'good', blocks: briefBlocks(brief) };
    },
    agentBriefActivate: async (body) => {
      const input = validateFields(SPEC.activate, body);
      const dir = requireDataDir(ctx.dir);
      const agent = agentOf(ctx, input.agentId);
      const saved = asInputError(() => activateBrief({ dir, agent, said: input.said, source: sourceOf(input), by: input.by, now: ctx.now() }));
      return { headline: 'Activated', text: `Brief version ${saved.version} for ${agent.name} is active, under ${saved.activatedBy}'s name.` };
    },
    agentBriefRetire: async (body) => {
      const input = validateFields(SPEC.retire, body);
      const dir = requireDataDir(ctx.dir);
      const agent = agentOf(ctx, input.agentId);
      const ended = asInputError(() => retireBrief({ dir, agentId: agent.id, by: input.by, now: ctx.now() }));
      return { headline: 'Retired', text: `Brief version ${ended.version} for ${agent.name} is switched off. It works from its fixed instructions alone.` };
    },
  };
}

// What the page shows of the stored briefs. A file that cannot be read is said so; the page still renders.
export function storedBriefs(ctx, agentId) {
  if (!ctx.dir) return { ok: false, reason: 'No private data folder is attached, so no brief can be read or stored.', versions: [], active: null };
  try {
    const versions = loadBriefs({ dir: ctx.dir, agentId }).versions;
    return { ok: true, reason: null, versions, active: versions.find((v) => v.status === 'active') ?? null };
  } catch (err) {
    return { ok: false, reason: `The stored briefs for this agent could not be read: ${err.message}`, versions: [], active: null };
  }
}

const briefBody = (version) => groupLines(version.lines).map((g) => `<h4>${esc(g.label)}</h4><ul class="plain">${g.lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`).join('');

// The short form shown on each agent's card on the Agents page.
export function briefSummary(ctx, agent) {
  if (!isSafeId(agent?.id)) return '';
  const stored = storedBriefs(ctx, agent.id);
  const open = link(`/agents/${encodeURIComponent(agent.id)}/brief`, stored.active ? 'Change how it should work' : 'Explain how it should work');
  if (!stored.ok) return `<h4>How you told it to work</h4>${notice(stored.reason)}`;
  if (!stored.active) return `<h4>How you told it to work</h4><p class="muted">Nothing yet: it works from its fixed instructions alone.</p><p>${open}</p>`;
  return `<h4>How you told it to work ${badge(`version ${stored.active.version}`, 'good')}</h4>${briefBody(stored.active)}<p class="muted">By ${esc(stored.active.activatedBy)}, ${esc(when(stored.active.activatedAt))}.</p><p>${open}</p>`;
}

function builderForm(agent, active) {
  const example = 'Keep it short and plain. Lead with who holds the note today. If you are not sure, stop and say what record I should pull.';
  return `<p class="muted">Say it the way you would brief a new analyst: how it should sound, what it leads with, what it asks you, what it never does, and when it stops and hands the work to you. One instruction a sentence, at most ${MAX_LINES} sentences. Your words are kept exactly as you give them.</p>
    <form class="grid" id="brief-form" data-api="/api/agent-brief-preview" data-out="brief-out">${hidden('agentId', agent.id)}<input type="hidden" name="source" value="typed">
      <label class="wide"><span>How should the ${esc(agent.name)} work?</span><textarea name="said" id="brief-said" rows="9" maxlength="${MAX_SAID_CHARS}" required placeholder="${esc(example)}">${esc(active?.said ?? '')}</textarea></label>
      <div class="wide" id="speak-row" hidden><button type="button" class="secondary" id="speak" aria-pressed="false">Speak</button> <span class="muted" id="speak-status" aria-live="polite">Press Speak and talk; press it again to stop. Each pause ends a sentence.</span>
        <p class="muted">Speech is turned into text by your browser, not by this console. Some browsers send the audio to their maker to do that. Say how the agent should behave; leave names and deal details out. On a Mac, the system's own dictation works in the box too.</p></div>
      ${nameField('Your name (needed to activate)', { required: false })}
      <div class="actions"><button type="submit">Show me how you read that</button><button type="submit" class="secondary" data-api="/api/agent-brief-activate" data-reload>Activate this brief</button></div></form>${resultBox('brief-out')}`;
}

const HISTORY_HEADERS = Object.freeze(['Version', 'Status', 'How it was given', 'By', 'When', 'Size']);
function historyTable(versions) {
  const rows = versions.slice().reverse().map((v) => [esc(`Version ${v.version}`), badge(humanize(v.status), STATUS_TONE[v.status] ?? 'neutral'), esc(v.source === 'spoken' ? 'Spoken' : 'Typed'), esc(v.activatedBy), esc(when(v.activatedAt)), esc(`${v.lines.length} instruction(s)`)]);
  return `<div class="scroll"><table aria-label="Brief versions, newest first"><thead><tr>${HISTORY_HEADERS.map((h) => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}

export async function pageAgentBuilder(ctx, req) {
  const team = loadTeam(ctx);
  const agentId = req.params?.[0];
  const agent = team.available && isSafeId(agentId) ? team.agents.find((a) => a.id === agentId) : null;
  if (!agent) return notFoundPage('agents', team.available ? 'No agent by that name.' : team.reason, '/agents', 'Back to the team');
  const stored = storedBriefs(ctx, agent.id);
  const list = (items) => `<ul class="plain">${(Array.isArray(items) ? items : []).map((i) => `<li>${esc(i)}</li>`).join('')}</ul>`;
  const retire = stored.active ? `<form class="grid" data-api="/api/agent-brief-retire" data-out="retire-out" data-reload>${hidden('agentId', agent.id)}${nameField('Your name')}<div class="actions"><button type="submit" class="secondary">Switch this brief off</button></div></form>${resultBox('retire-out')}` : '';
  return {
    title: `Build: ${agent.name}`, tab: 'agents',
    html: `<p class="crumb">${link('/agents', 'Agents')}</p><h1>How the ${esc(agent.name)} should work</h1>
      ${answer(stored.active ? `Brief version ${stored.active.version} is active, in ${stored.active.activatedBy}'s words.` : 'No brief yet: it works from its fixed instructions alone.', 'Type or speak how it should work, read it back, then activate it.')}
      ${card('What this agent is', `<p>${esc(agent.role ?? '')}</p><p class="muted">${esc(briefEffect(agent).text)}</p>
        <details><summary>Its fixed instructions and guardrails (a brief cannot change these)</summary><h4>Instructions</h4>${list(agent.instructions)}<h4>Guardrails</h4>${list(agent.guardrails)}</details>`)}
      ${card('Explain it in your own words', stored.ok ? builderForm(agent, stored.active) : notice(stored.reason))}
      ${card('The brief it works from now', stored.active ? `${briefBody(stored.active)}${retire}` : empty('None. Activate one above.'))}
      ${card('Every version', stored.versions.length ? historyTable(stored.versions) : empty('No brief has been activated for this agent.'), { count: stored.versions.length })}
      ${card('The five headings', `${list(BRIEF_FIELDS.map((f) => f.label))}<p class="muted">Each sentence is filed under one heading by the words in it. Nothing is rewritten and no model is involved.</p>`)}`,
  };
}
