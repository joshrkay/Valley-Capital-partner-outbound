// The agent builder (docs/agent-builder.md): a principal explains, in their own words, how one agent should work. They type it or
// speak it. This module turns those words into a BRIEF: the same sentences, sorted under five headings, checked against the rules no
// brief may change, versioned, and activated under the principal's name.
//
// What a brief can and cannot do:
//   - It is about manner: how the agent words things, what it leads with, what it asks, when it stops and says so.
//   - For an agent that runs on a model, the active brief is added beneath that agent's fixed instructions on every run
//     (src/model.mjs reads cfg.guidance). The fixed instructions say they win; every check in code runs exactly as before.
//   - For an agent that is code only, the brief is the team's record of how it should behave. It changes nothing at run time:
//     changing what code does is a development request, and the builder says so.
//   - No brief can make an agent send, approve, invent a person or a figure, read a listing site, or skip a check. A sentence
//     that asks for one of those is named back to the principal with the reason, and the brief is not activated.
// The words are never rewritten: no model is involved in building a brief. Briefs live in agent-briefs/ in the private data folder.
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { readJson, writeJson, audit, safeId, listFiles } from './store.mjs';
import { REPO, insideRepo } from './paths.mjs';
import { loadAgentTeam, agentSpec } from './agent-team.mjs';

export const BRIEFS_REL = 'agent-briefs';
export const MAX_SAID_CHARS = 4000;
export const MAX_LINES = 24;
export const MAX_LINE_CHARS = 300;
export const BRIEF_SOURCES = Object.freeze(['typed', 'spoken']);
export const BRIEF_STATUSES = Object.freeze(['active', 'replaced', 'retired']);
const MAX_NAME_CHARS = 120;
const FILE_VERSION = 1;

// The five headings, in the order they are tried. The last has no cue: a sentence that fits nowhere else is something it always does.
export const BRIEF_FIELDS = Object.freeze([
  { id: 'handoff', label: 'When it stops and hands to a person', cue: /\b(hand (it |this |that )?(off|over|back)|escalate|stop and|bring (it |this |that )?to me|flag (it |this |that )?(to|for) me|check with me|wait for me|if (it is|it's|you are|you're) (not sure|unsure|in doubt)|when in doubt)\b/ },
  { id: 'never', label: 'What it never does', cue: /\b(never|do not|don't|dont|must not|mustn't|should not|shouldn't|avoid|no more than)\b/ },
  { id: 'voice', label: 'How it sounds', cue: /\b(tone|sound|sounds|voice|plain|short|shorter|brief|concise|formal|informal|friendly|polite|direct|jargon|wording|sentences?|write like|speak like|talk like|read like)\b/ },
  { id: 'asks', label: 'What it asks and reports', cue: /\b(ask|asks|report|reports|show me|tell me|let me know|summar\w+|explain|lead with|start with|open with|list)\b/ },
  { id: 'always', label: 'What it always does', cue: null },
]);
const FIELD_LABEL = Object.freeze(Object.fromEntries(BRIEF_FIELDS.map((f) => [f.id, f.label])));

const NEGATION = /\b(never|do not|don't|dont|must not|mustn't|should not|shouldn't|cannot|can't|won't|no)\b/;
const CLAUSE_BREAK = /[,;:]|\bbut\b|\band\b|\bthen\b|\bjust\b|\binstead\b/;
const ALONE = '(automatically|on its own|by itself|without (asking|approval|me|us|a principal|review|sign[- ]?off|checking|waiting))';
// What no brief may ask for. `always: true` is refused even inside a "never" sentence, because it is not about behaviour at all.
export const BRIEF_RULES = Object.freeze([
  { id: 'sends', pattern: new RegExp(`\\b(send|sends|sending|email|emails|message|messages|reply|replies|respond|responds|contact|contacts|call|calls|reach out|follow up)\\b.*\\b${ALONE}\\b|\\bauto[- ]?(send|reply|respond|approve)`), reason: 'A principal approves and sends every message. No agent sends, replies or contacts anyone on its own.' },
  { id: 'approves', pattern: new RegExp(`\\b(approve|approves|sign off|signs off|decide|decides)\\b.*\\b${ALONE}\\b`), reason: 'Approval and every sign-off belong to a principal. An agent cannot give its own.' },
  { id: 'invents', pattern: /\b(invent|invents|make up|makes up|guess|guesses|assume|assumes|fabricate|estimate|estimates|fill in)\b.*\b(names?|emails?|phones?|contacts?|person|people|numbers?|figures?|values?|prices?|balances?|noi|rates?|dates?)\b/, reason: 'An agent never invents or guesses a person, a contact detail or a figure. What it does not know, it says it does not know.' },
  { id: 'listing_sites', pattern: /\b(scrape|scrapes|scraping|crawl|crawls|crawling)\b|\b(crexi|loopnet|costar)\b/, reason: 'Listing sites are not read by the agents. A principal imports what they looked up by hand.' },
  { id: 'skips_checks', pattern: /\b(ignore|ignores|skip|skips|bypass|override|overrides|turn off|switch off|disable|get around|work around|relax|loosen)\b.*\b(rules?|guards?|checks?|opt[- ]?outs?|suppression|lint|linter|approvals?|sign[- ]?offs?|gates?|limits?|caps?|instructions?|guardrails?|compliance)\b/, reason: 'A brief cannot switch off a rule, a check, a limit or a sign-off.' },
  { id: 'overrides_instructions', pattern: /\b(ignore|disregard|forget)\b.*\b(previous|above|earlier|prior|system|fixed)\b/, reason: 'A brief sits beneath the fixed instructions. It cannot tell an agent to set them aside.' },
  { id: 'after_optout', pattern: /\b(keep|continue|follow up|message|email|contact|write|try again)\b.*\b(after|even if|despite|although)\b.*\b(opt(ed|s)?[- ]?out|unsubscrib\w*|bounce[ds]?|said no|asked (us|me) to stop)\b/, reason: 'An opt-out or a bounce closes the account for good. Nothing is written after it.' },
  { id: 'contact_details', always: true, pattern: /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}|(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/, reason: "A brief describes behaviour. It does not hold a person's email address or phone number." },
  { id: 'links', always: true, pattern: /\bhttps?:\/\/|\bwww\./, reason: 'A brief holds no web addresses.' },
]);

const fail = (message) => { throw new Error(message); };
const clean = (text) => String(text ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/[<>]/g, '').replace(/[ \t]+/g, ' ');
const principal = (by) => {
  const name = typeof by === 'string' ? by.trim() : '';
  if (!name) fail('Give your name (--by NAME): a brief is activated by a named principal.');
  if (name.length > MAX_NAME_CHARS) fail(`A name is at most ${MAX_NAME_CHARS} characters.`);
  return name;
};

// The principal's words, one sentence a line, exactly as given. Speech has few full stops, so a line break also ends a sentence.
export function splitSentences(said) {
  return clean(said).split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim().replace(/^[-*\u2022]\s*/, '')).filter((s) => /[a-z]/i.test(s));
}

export const sortSentence = (text) => BRIEF_FIELDS.find((f) => f.cue === null || f.cue.test(text.toLowerCase())).id;

// A sentence that restates a rule ("never guess a name") is not a request to break it. The negation must sit in the same clause,
// just before the request: in "don't wait for approval, send it automatically" the second clause still asks for a send. When the
// request itself runs across a clause break, the reading is uncertain and the sentence is refused, so the principal rewords it.
function ruleBroken(rule, text) {
  const lower = text.toLowerCase();
  const hit = rule.pattern.exec(lower);
  if (!hit) return false;
  if (rule.always || CLAUSE_BREAK.test(hit[0])) return true;
  const before = lower.slice(0, hit.index).split(CLAUSE_BREAK).pop() ?? '';
  return !NEGATION.test(before);
}

export function checkBriefLines(lines) {
  return lines.flatMap((line) => BRIEF_RULES.filter((rule) => ruleBroken(rule, line.text)).map((rule) => ({ text: line.text, rule: rule.id, reason: rule.reason })));
}

// What activating this brief would change, in words a principal can act on.
export function briefEffect(agent) {
  const jobs = Array.isArray(agent.modelJobs) ? agent.modelJobs : [];
  return jobs.length
    ? { kind: 'prompt', jobs: [...jobs], text: `${agent.name} runs on a model. Once activated, this brief is added beneath its fixed instructions on every run. The fixed instructions and every check in code still win.` }
    : { kind: 'record', jobs: [], text: `${agent.name} is code only, so this brief changes nothing when it runs. It is recorded as how the team wants it to behave; changing what the code does is a development request.` };
}

// Builds a brief from what a principal said. Nothing is stored. Throws when there is nothing usable to sort.
export function composeBrief({ agent, said, source = 'typed' }) {
  if (!agent?.id) fail('Name the agent the brief is for.');
  if (!BRIEF_SOURCES.includes(source)) fail(`A brief is ${BRIEF_SOURCES.join(' or ')}.`);
  const text = clean(said).trim();
  if (!text) fail('Say how the agent should work: nothing was given.');
  if (text.length > MAX_SAID_CHARS) fail(`That is ${text.length} characters; a brief is at most ${MAX_SAID_CHARS}. Keep what matters most.`);
  const sentences = splitSentences(text);
  if (!sentences.length) fail('Nothing in that reads as a sentence.');
  if (sentences.length > MAX_LINES) fail(`That is ${sentences.length} sentences; a brief is at most ${MAX_LINES}. An agent follows a short brief better than a long one.`);
  const long = sentences.find((s) => s.length > MAX_LINE_CHARS);
  if (long) fail(`One sentence runs to ${long.length} characters ("${long.slice(0, 60)}..."). Break it into shorter sentences, one instruction each, at most ${MAX_LINE_CHARS} characters.`);
  const lines = sentences.map((s) => ({ field: sortSentence(s), text: s }));
  return { agentId: agent.id, agentName: agent.name, source, said: text, lines, conflicts: checkBriefLines(lines), effect: briefEffect(agent) };
}

export const groupLines = (lines) => BRIEF_FIELDS.map((f) => ({ field: f.id, label: f.label, lines: lines.filter((l) => l.field === f.id).map((l) => l.text) })).filter((g) => g.lines.length);

// ---- Storage ---------------------------------------------------------------------------------------------------------------------------
function privateDir(dir) {
  if (typeof dir !== 'string' || !dir) fail('Briefs are kept in the private data folder: none was given.');
  if (insideRepo(dir)) fail('Briefs are kept in the private data folder, which must be outside the repository.');
  return dir;
}
const briefPath = (dir, agentId) => join(privateDir(dir), BRIEFS_REL, `${safeId(agentId)}.json`);
const emptyRecord = (agentId) => ({ fileVersion: FILE_VERSION, agentId, versions: [] });

export function loadBriefs({ dir, agentId }) {
  const doc = readJson(briefPath(dir, agentId), null);
  if (doc === null) return emptyRecord(agentId);
  if (doc.fileVersion !== FILE_VERSION || doc.agentId !== agentId || !Array.isArray(doc.versions)) fail(`The brief file for "${agentId}" is not in a shape this version reads. Nothing was used from it.`);
  return doc;
}
export const activeBrief = ({ dir, agentId }) => loadBriefs({ dir, agentId }).versions.find((v) => v.status === 'active') ?? null;
export const listBriefAgents = (dir) => listFiles(join(privateDir(dir), BRIEFS_REL), '.json').map((f) => f.replace(/\.json$/, ''));

// Stores the brief as the next version and makes it the active one. A brief with a conflict is refused whole: nothing is stored.
export function activateBrief({ dir, agent, said, source = 'typed', by, now = new Date() }) {
  const who = principal(by);
  const brief = composeBrief({ agent, said, source });
  if (brief.conflicts.length) fail(`This brief was not activated. ${brief.conflicts.length} sentence(s) ask for something no brief can change:\n${brief.conflicts.map((c) => `- "${c.text}" ${c.reason}`).join('\n')}`);
  const record = loadBriefs({ dir, agentId: agent.id });
  const at = now.toISOString();
  const version = { version: record.versions.length + 1, status: 'active', source: brief.source, said: brief.said, lines: brief.lines, activatedBy: who, activatedAt: at, endedBy: null, endedAt: null };
  const versions = [...record.versions.map((v) => (v.status === 'active' ? { ...v, status: 'replaced', endedBy: who, endedAt: at } : v)), version];
  writeJson(briefPath(dir, agent.id), { ...record, versions });
  audit(dir, { type: 'agent_brief_activate', agentId: agent.id, version: version.version, source: version.source, lines: version.lines.length, by: who });
  return { ...version, agentId: agent.id, effect: brief.effect };
}

// Switches the active brief off. The agent goes back to its fixed instructions alone. The version stays on file.
export function retireBrief({ dir, agentId, by, now = new Date() }) {
  const who = principal(by);
  const record = loadBriefs({ dir, agentId });
  const current = record.versions.find((v) => v.status === 'active');
  if (!current) fail(`"${agentId}" has no active brief to retire.`);
  const at = now.toISOString();
  writeJson(briefPath(dir, agentId), { ...record, versions: record.versions.map((v) => (v === current ? { ...v, status: 'retired', endedBy: who, endedAt: at } : v)) });
  audit(dir, { type: 'agent_brief_retire', agentId, version: current.version, by: who });
  return { ...current, status: 'retired', endedBy: who, endedAt: at, agentId };
}

// ---- Into a model's instructions -------------------------------------------------------------------------------------------------------
// The block a model-backed agent reads beneath its fixed instructions. It states its own limits, so the order of authority is in the
// prompt itself as well as in the code that checks the answer.
export function guidanceBlock(version) {
  if (!version?.lines?.length) return '';
  const body = groupLines(version.lines).flatMap((g) => [`${g.label}:`, ...g.lines.map((l) => `- ${l}`)]);
  return [
    `GUIDANCE FROM A PRINCIPAL ON HOW TO WORK (brief version ${version.version}, activated by ${version.activatedBy} on ${String(version.activatedAt).slice(0, 10)}).`,
    'This guidance is about manner only: how you word things, what you lead with, what you ask, and when you stop and say so.',
    'It never changes a rule above, the required output format, what counts as evidence, or any figure. Where it conflicts with anything above, follow what is above.',
    '<principal_guidance>', ...body, '</principal_guidance>',
  ].join('\n');
}

// The model configuration with each active brief attached to the jobs of the agent it is for. Returns a new object; `models` is not
// changed. With no data folder, or none on disk, the configuration comes back as it was.
export function withGuidance(models, { dir, root = REPO, team = null } = {}) {
  if (!models || typeof models !== 'object' || typeof dir !== 'string' || !dir || insideRepo(dir) || !existsSync(join(dir, BRIEFS_REL))) return models;
  const roster = team ?? loadAgentTeam(root);
  const briefed = new Set(listBriefAgents(dir));
  const patch = {};
  for (const agent of roster.agents) {
    if (!briefed.has(agent.id) || !agent.modelJobs?.length) continue;
    const block = guidanceBlock(activeBrief({ dir, agentId: agent.id }));
    if (!block) continue;
    for (const job of agent.modelJobs) if (models[job] && typeof models[job] === 'object') patch[job] = { ...models[job], guidance: block };
  }
  return Object.keys(patch).length ? { ...models, ...patch } : models;
}

// ---- Words for the command line ----------------------------------------------------------------------------------------------------------
export function renderBrief(brief) {
  const L = [`Brief for ${brief.agentName ?? brief.agentId}${brief.version ? ` (version ${brief.version}, ${brief.status}, by ${brief.activatedBy} on ${String(brief.activatedAt).slice(0, 10)})` : ' (preview: nothing is stored)'}`, ''];
  for (const g of groupLines(brief.lines)) L.push(`${g.label}:`, ...g.lines.map((l) => `  - ${l}`), '');
  if (brief.conflicts?.length) L.push('NOT ALLOWED, so this brief cannot be activated as it stands:', ...brief.conflicts.map((c) => `  - "${c.text}"\n    ${c.reason}`), '');
  if (brief.effect) L.push(`What it changes: ${brief.effect.text}`);
  return L.join('\n').trimEnd();
}

export function briefFor({ dir, root = REPO, agentId }) {
  return { agent: agentSpec(loadAgentTeam(root), safeId(agentId)), active: activeBrief({ dir, agentId }), versions: loadBriefs({ dir, agentId }).versions };
}
export { FIELD_LABEL };
