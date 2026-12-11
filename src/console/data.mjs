// Deal Desk console — reading the data folder and the pipeline (docs/console.md).
// Everything in this file READS. The pipeline and the roster are injected (src/graph/pipeline.mjs and src/agent-team.mjs are built
// separately); when one is missing or throws, the page that needs it says so in plain words and every other page still renders.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO, insideRepo } from '../paths.mjs';
import { readJson, readJsonl, listFiles } from '../store.mjs';
import { buildMorningDesk, collectLeadsFromDir } from '../sourcer-desk.mjs';
import { readSignals } from '../distress-signals.mjs';
import { applyStacksToLeads, signalsToLeads } from '../distress-signals-match.mjs';
import { DATE_RE, NO_DATA_DIR } from '../workbench-input.mjs';

// A lead needs a principal when the agents have stopped for a sign-off, and also when a step failed: a failed thread waits at its
// own retry-or-stop question (src/graph), so it is answered the same way and counted with the rest.
export const needsPrincipal = (t) => !!t && (t.status === 'waiting' || (t.status === 'failed' && !!(t.waitingOn || t.pending)));

export const NO_PIPELINE = 'The agent pipeline is not available yet. Leads from your data folder are still listed; starting agent work and signing off its steps appear here once the pipeline is installed.';
export const NO_TEAM = 'The agent roster is not available yet.';
export const FIRST_LEAD_HELP = 'To get the first lead in: open Leads and use "New lead", or point OUTBOUND_DATA_DIR at your private data folder (outside this repository) and restart the console.';
const SAFE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;            // the shape src/store.mjs safeId accepts: these become file names
export const RECORD_ID = /^[A-Za-z0-9][A-Za-z0-9_.:~-]{0,127}$/;   // a thread or lead id in a page address
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
export const GATE_FIELD_TYPES = Object.freeze(['choice', 'text', 'date', 'boolean', 'id']);
const DESK_LIMIT = 500;                                    // the console lists every lead; the desk's own default shows 20 per bucket
const MAX_SEARCH_RESULTS = 25;

export const isSafeId = (id) => typeof id === 'string' && SAFE_ID.test(id);
export const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);

// ---- The context every page and action shares -------------------------------------------------------------------------------------

function resolveDataDir(dir, root) {
  if (!dir) return { dir: null, status: 'not_set' };
  if (insideRepo(dir, root)) throw new Error('OUTBOUND_DATA_DIR is inside the repository. Prospect data must live outside it.');
  if (!existsSync(dir)) return { dir: null, status: 'missing' };
  return { dir, status: 'readable' };
}

// { ok, value, error }: a read that failed is reported on the page, never thrown past it and never swallowed.
export function attempt(fn) {
  try { return { ok: true, value: fn(), error: null }; } catch (err) { return { ok: false, value: null, error: err.message }; }
}

// `reference(key, fn)` keeps a rule file read once for the life of the server (metros, the conversation playbook, the house rules).
export function createConsoleContext({ dir = null, asOfDate = '2026-12-10', root = REPO, pipeline = null, team = null, now = () => new Date(), deps = undefined } = {}) {
  if (!DATE_RE.test(String(asOfDate))) throw new Error(`asOfDate must be YYYY-MM-DD, got "${asOfDate}".`);
  const data = resolveDataDir(dir, root);
  const kept = new Map();
  const reference = (key, fn) => { if (!kept.has(key)) kept.set(key, attempt(fn)); return kept.get(key); };
  return Object.freeze({ dir: data.dir, dataStatus: data.status, asOfDate, root, pipeline, team, now, deps, reference });
}

export const metrosOf = (ctx) => ctx.reference('metros', () => JSON.parse(readFileSync(join(ctx.root, 'metros.json'), 'utf8')).metros ?? []).value ?? [];

// ---- Plain words for stored codes ----------------------------------------------------------------------------------------------------

const UPPER = Object.freeze({ nda: 'NDA', cmbs: 'CMBS', fdic: 'FDIC', oreo: 'OREO', t12: 'T-12', pca: 'PCA', str: 'STR', sba: 'SBA', noi: 'NOI', upb: 'UPB', id: 'ID', usd: 'USD', pip: 'PIP', adr: 'ADR', egi: 'EGI', uw: 'underwriting' });
// "nda_signed" -> "NDA signed"; "currentHolder" -> "Current holder". Used for any code with no entry in a label table.
export function humanize(code) {
  const words = String(code ?? '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase().split(/\s+/).filter(Boolean).map((w) => UPPER[w] ?? w);
  if (!words.length) return '';
  const text = words.join(' ');
  return text[0].toUpperCase() + text.slice(1);
}

export const THREAD_STATUS = Object.freeze({
  running: ['Agents working', 'good'], waiting: ['Waiting on you', 'hot'], held: ['On hold', 'neutral'], done: ['Finished', 'neutral'], failed: ['Stopped: needs a look', 'hot'],
});
export const PATH_STATUS = Object.freeze({ done: 'Done', current: 'Now', upcoming: 'To come', skipped: 'Skipped', held: 'On hold' });
export const URGENCY = Object.freeze({ urgent: ['Urgent', 'hot'], high: ['High', 'good'], medium: ['Medium', 'neutral'], normal: ['Normal', 'neutral'], low: ['Low', 'neutral'] });
export const statusWords = (table, code) => table[code] ?? [humanize(code) || 'Not known', 'neutral'];

// The balance is shown as a band in every list and header; the exact figure appears only in the body of the record.
export const BALANCE_BANDS = Object.freeze([[1_000_000, 'Under $1M'], [5_000_000, '$1M to $5M'], [10_000_000, '$5M to $10M'], [25_000_000, '$10M to $25M']]);
export function balanceBand(balance) {
  if (typeof balance !== 'number' || !Number.isFinite(balance) || balance <= 0) return 'Not known';
  return BALANCE_BANDS.find(([ceiling]) => balance < ceiling)?.[1] ?? 'Over $25M';
}

// ---- The pipeline and the roster (injected; each call is guarded) --------------------------------------------------------------------------

const pipelineBlocked = (ctx) => (!ctx.pipeline ? NO_PIPELINE : !ctx.dir ? NO_DATA_DIR : null);

export async function loadThreads(ctx) {
  const reason = pipelineBlocked(ctx);
  if (reason) return { available: false, reason, threads: [] };
  try {
    const list = await ctx.pipeline.listThreads({ dir: ctx.dir });
    return { available: true, reason: null, threads: (Array.isArray(list) ? list : []).filter((t) => isObj(t) && RECORD_ID.test(String(t.threadId ?? ''))) };
  } catch (err) {
    return { available: false, reason: `The pipeline's leads could not be read: ${err.message}`, threads: [] };
  }
}

export async function loadThread(ctx, threadId) {
  const reason = pipelineBlocked(ctx);
  if (reason) return { available: false, reason, thread: null };
  try {
    const thread = await ctx.pipeline.getThread({ dir: ctx.dir, threadId });
    return { available: true, reason: null, thread: isObj(thread) ? thread : null };
  } catch (err) {
    return { available: false, reason: `This lead's agent work could not be read: ${err.message}`, thread: null };
  }
}

export function loadGraph(ctx) {
  if (!ctx.pipeline) return { available: false, reason: NO_PIPELINE, graph: { nodes: [], edges: [] } };
  const r = attempt(() => ctx.pipeline.describeGraph());
  if (!r.ok || !isObj(r.value)) return { available: false, reason: `The pipeline's map could not be read: ${r.error ?? 'it is not in the expected shape'}.`, graph: { nodes: [], edges: [] } };
  const nodes = (Array.isArray(r.value.nodes) ? r.value.nodes : []).filter((n) => isObj(n) && typeof n.id === 'string' && n.id);
  const edges = (Array.isArray(r.value.edges) ? r.value.edges : []).filter((e) => isObj(e) && typeof e.from === 'string' && typeof e.to === 'string');
  return { available: true, reason: null, graph: { nodes, edges } };
}

export function loadTeam(ctx) {
  if (!ctx.team) return { available: false, reason: NO_TEAM, agents: [] };
  const r = attempt(() => ctx.team.loadAgentTeam(ctx.root));
  if (!r.ok || !Array.isArray(r.value?.agents)) return { available: false, reason: `The agent roster could not be read: ${r.error ?? 'it is not in the expected shape'}.`, agents: [] };
  return { available: true, reason: null, agents: r.value.agents.filter(isObj).slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0)) };
}

// A gate id or a stage id as the words on the pipeline's own map, when the map has that node.
export function nodeLabels(graph) {
  const labels = new Map(graph.nodes.map((n) => [n.id, String(n.label ?? '') || humanize(n.id)]));
  return (id) => (id ? labels.get(id) ?? humanize(id) : '');
}

// A gate whose fields the console cannot render safely is refused, not guessed at (fail closed).
export function gateProblems(pending) {
  if (!isObj(pending) || typeof pending.gate !== 'string' || !pending.gate) return ['the sign-off step has no name'];
  if (!Array.isArray(pending.fields)) return ['the sign-off step lists no questions'];
  return pending.fields.flatMap((f, i) => {
    if (!isObj(f) || !FIELD_NAME.test(String(f.name ?? ''))) return [`question ${i + 1} has no usable name`];
    if (!GATE_FIELD_TYPES.includes(f.type)) return [`question "${f.name}" is of a kind this console does not know (${String(f.type)})`];
    if (f.type === 'choice' && !(Array.isArray(f.options) && f.options.length && f.options.every((o) => isObj(o) && typeof o.value === 'string'))) return [`question "${f.name}" offers no choices`];
    return [];
  });
}

// ---- Leads from the data folder (the Morning Desk) ------------------------------------------------------------------------------------

const deskBuckets = (desk) => ['actToday', 'ownershipDetectiveQueue', 'watchlist', 'passedOutOfBox'].flatMap((b) => desk.buckets[b] ?? []);

export function loadDesk(ctx) {
  const r = attempt(() => buildMorningDesk({ dir: ctx.dir, asOfDate: ctx.asOfDate, root: ctx.root, limit: DESK_LIMIT }));
  if (!r.ok) return { available: false, reason: `The morning desk could not be built: ${r.error}`, desk: null, leads: [] };
  const seen = new Set();
  const leads = deskBuckets(r.value).filter((l) => (seen.has(l.id) ? false : (seen.add(l.id), true)));
  return { available: true, reason: null, desk: r.value, leads };
}

// The lead as the desk READ it (before screening), which is the shape the pipeline starts from.
export function rawDeskLeads(ctx) {
  if (!ctx.dir) return [];
  const metros = metrosOf(ctx);
  const collected = collectLeadsFromDir(ctx.dir);
  const signals = readSignals({ dir: ctx.dir, asOfDate: ctx.asOfDate, metros });
  if (!signals.length) return collected;
  return [...applyStacksToLeads({ leads: collected, signals, asOfDate: ctx.asOfDate, metros }).leads, ...signalsToLeads({ signals, leads: collected, asOfDate: ctx.asOfDate, metros }).leads];
}

const metroLabel = (m) => (isObj(m) ? m.label ?? m.cbsa ?? '' : m ?? '');
const firstText = (...values) => values.map((v) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '')).find(Boolean) ?? '';

// One row per lead: every pipeline thread, then every desk lead the agents have not been started on.
export function leadRows({ threads, deskLeads, labelOf }) {
  const desk = new Map(deskLeads.map((l) => [String(l.id), l]));
  const started = new Set(threads.map((t) => String(t.leadId ?? '')));
  const fromThreads = threads.map((t) => {
    const d = desk.get(String(t.leadId ?? ''));
    return {
      key: t.threadId, href: `/leads/${encodeURIComponent(t.threadId)}`, name: firstText(t.label, t.leadId, t.threadId), sector: firstText(t.sector, d?.sector),
      metro: firstText(metroLabel(t.metro), metroLabel(d?.metro)), holder: firstText(d?.ownership?.currentHolder), stage: labelOf(t.stage), status: String(t.status ?? ''),
      urgency: firstText(d?.timing?.urgency), waitingOn: needsPrincipal(t) ? labelOf(t.waitingOn) || 'Your sign-off' : '', updatedAt: firstText(t.updatedAt), started: true,
    };
  });
  const fromDesk = deskLeads.filter((l) => !started.has(String(l.id))).map((l) => ({
    key: String(l.id), href: null, name: firstText(l.label, l.id), sector: firstText(l.sector), metro: metroLabel(l.metro), holder: firstText(l.ownership?.currentHolder),
    stage: 'Not started', status: 'not_started', urgency: firstText(l.timing?.urgency), waitingOn: '', updatedAt: '', started: false,
  }));
  return [...fromThreads, ...fromDesk];
}

// The header facts of a lead record, from whatever the agents have stored so far. Shapes vary by agent, so each is looked for in turn.
export function leadFacts(thread) {
  const rec = isObj(thread.record) ? thread.record : {};
  const lead = isObj(rec.lead) ? rec.lead : {};
  const own = isObj(rec.ownership) ? rec.ownership : {};
  const screen = isObj(rec.screen) ? rec.screen : {};
  return {
    sector: firstText(lead.sector, thread.sector), metro: firstText(metroLabel(lead.metro), metroLabel(thread.metro)),
    balance: typeof lead.balance === 'number' ? lead.balance : null,
    holder: firstText(own.currentHolder, own.holder, own.holderName, lead.currentHolder, lead.ownershipInput?.currentHolder, lead.ownershipInput?.recordedLender),
    seat: firstText(own.seat, screen.seat, lead.seat, own.recommendedSeat),
    urgency: firstText(screen.urgency, screen.timing?.urgency, lead.urgency, lead.timing?.urgency),
  };
}

// ---- Accounts, touches, drafts, conversations, data rooms -------------------------------------------------------------------------------

export function listAccounts(ctx) {
  if (!ctx.dir) return { accounts: [], problems: [] };
  const problems = [];
  const accounts = listFiles(join(ctx.dir, 'accounts'), '.json').flatMap((file) => {
    const id = file.replace(/\.json$/, '');
    if (!isSafeId(id)) return [];
    const r = attempt(() => readJson(join(ctx.dir, 'accounts', file), null));
    if (!r.ok || !isObj(r.value)) { problems.push(`accounts/${file} could not be read${r.error ? `: ${r.error}` : ''}.`); return []; }
    return [{ ...r.value, id }];
  });
  return { accounts, problems };
}

export function loadAccount(ctx, id) {
  if (!ctx.dir || !isSafeId(id)) return null;
  const rec = readJson(join(ctx.dir, 'accounts', `${id}.json`), null);
  return isObj(rec) ? { ...rec, id } : null;
}

export const readTouches = (ctx) => (ctx.dir ? readJsonl(join(ctx.dir, 'touches.jsonl')).filter(isObj) : []);

export function listDrafts(ctx, accountId) {
  if (!ctx.dir || !isSafeId(accountId)) return [];
  const folder = join(ctx.dir, 'drafts', accountId);
  return listFiles(folder, '.json').flatMap((f) => { const r = attempt(() => readJson(join(folder, f), null)); return r.ok && isObj(r.value) ? [r.value] : []; });
}

export function listSavedCards(ctx, accountId) {
  if (!ctx.dir || !isSafeId(accountId)) return [];
  const folder = join(ctx.dir, 'conversations', accountId);
  return listFiles(folder, '.json').flatMap((f) => { const r = attempt(() => readJson(join(folder, f), null)); return r.ok && isObj(r.value) ? [{ ...r.value, file: f.replace(/\.json$/, '') }] : []; });
}

// A data room is a folder dataroom/<id>/ holding register.json (src/dataroom-register.mjs).
export function listRooms(ctx) {
  if (!ctx.dir) return [];
  const base = join(ctx.dir, 'dataroom');
  if (!existsSync(base)) return [];
  return readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory() && isSafeId(e.name)).map((e) => e.name).sort().flatMap((dealId) => {
    const r = attempt(() => readJson(join(base, dealId, 'register.json'), null));
    return r.ok && isObj(r.value) ? [{ ...r.value, dealId }] : [];
  });
}

// ---- Search across objects (label or id; nothing leaves this machine) -----------------------------------------------------------------------

export function searchAll({ q, rows, accounts, rooms }) {
  const needle = String(q ?? '').trim().toLowerCase();
  if (!needle) return { q: '', groups: [] };
  const hit = (...texts) => texts.some((t) => String(t ?? '').toLowerCase().includes(needle));
  const cap = (list) => list.slice(0, MAX_SEARCH_RESULTS);
  return {
    q: needle,
    groups: [
      { object: 'Leads', items: cap(rows.filter((r) => hit(r.name, r.key)).map((r) => ({ label: r.name, detail: [r.sector, r.metro, r.stage].filter(Boolean).join(' · '), href: r.href ?? `/leads?q=${encodeURIComponent(r.name)}` }))) },
      { object: 'Accounts', items: cap(accounts.filter((a) => hit(a.name, a.id, ...(a.aliases ?? []))).map((a) => ({ label: a.name ?? a.id, detail: humanize(a.type ?? a.audience ?? ''), href: `/accounts/${a.id}` }))) },
      { object: 'Deals', items: cap(rooms.filter((r) => hit(r.dealId, r.assetId)).map((r) => ({ label: r.dealId, detail: [r.sector, `${r.documents?.length ?? 0} document(s)`].filter(Boolean).join(' · '), href: `/dealrooms/${r.dealId}` }))) },
    ],
  };
}
