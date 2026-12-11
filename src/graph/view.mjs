// What the console and the command line see of a pipeline thread (docs/agent-graph.md): the ThreadView, built from a LangGraph
// state snapshot, and the index of threads. Pure reads of the snapshot; the index is the only file written here.
import { join } from 'node:path';
import { readJson, writeJson } from '../store.mjs';
import { STAGES, NODE, RETRY_GATE, stageIndex } from './state.mjs';

export const INDEX_REL = 'graph/index.json';
export const STATUSES = Object.freeze(['running', 'waiting', 'held', 'done', 'failed']);
const LEAD_FIELDS = Object.freeze(['id', 'label', 'sector', 'metro', 'submarket', 'county', 'state', 'balance', 'size', 'holderKind', 'sourceKind', 'paymentStatus', 'maturityDate', 'foreclosureSaleDate', 'needs', 'method']);

// The gate a principal must answer now, exactly as the interrupt carried it, or null.
export function pendingOf(snapshot) {
  const value = (snapshot.tasks ?? []).flatMap((task) => task.interrupts ?? [])[0]?.value;
  return value?.gate ? { gate: value.gate, title: value.title, question: value.question, fields: value.fields, context: value.context } : null;
}

function statusOf({ values, pending, next }) {
  if (values.failures?.length) return 'failed';
  if (pending) return 'waiting';
  if (next.length) return 'running';
  return values.status === 'held' ? 'held' : 'done';
}

// The stage the thread is at now: the pending gate's (a failed step's own stage while it waits for a retry), else the furthest reached.
function currentStage({ values, pending }) {
  if (values.failures?.length) return NODE[values.failures[0].node]?.stage ?? values.stage;
  if (pending && pending.gate !== RETRY_GATE) return NODE[pending.gate].stage;
  return values.stage;
}

// The Salesforce-style Path. A finished thread shows what it reached as done and the rest as skipped; a held thread shows where.
function pathOf({ values, status, stage }) {
  const reached = new Set((values.activity ?? []).map((a) => NODE[a.node]?.stage).filter(Boolean));
  const live = status === 'waiting' || status === 'running' || status === 'failed';
  const at = stageIndex(stage);
  return STAGES.map((s, i) => {
    if (status === 'held' && s.id === 'screen') return { ...s, status: 'held' };
    if (live && i === at) return { ...s, status: 'current' };
    // A step of a later stage may already have run beside the current one (the market view beside the Detective).
    if (live && i > at) return { ...s, status: reached.has(s.id) ? 'done' : 'upcoming' };
    return { ...s, status: reached.has(s.id) ? 'done' : 'skipped' };
  });
}

const leadSummary = (lead) => (lead ? Object.fromEntries(LEAD_FIELDS.filter((k) => lead[k] !== undefined).map((k) => [k, lead[k]])) : null);

export function threadView({ threadId, snapshot }) {
  const values = snapshot.values ?? {};
  const pending = pendingOf(snapshot);
  const status = statusOf({ values, pending, next: snapshot.next ?? [] });
  const stage = currentStage({ values, pending });
  const activity = values.activity ?? [];
  return {
    threadId, leadId: values.lead?.id ?? null, label: values.lead?.label ?? values.lead?.id ?? threadId, status, stage,
    path: pathOf({ values, status, stage }),
    pending,
    // Each is null until its agent has run. Summaries and paths, never whole documents.
    record: {
      lead: leadSummary(values.lead), ownership: values.ownership ?? null, market: values.market ?? null, screen: values.screening ?? null,
      accountId: values.accountId ?? null, draft: values.draft ?? null, reply: values.reply ?? null, conversation: values.conversation ?? null,
      dealId: values.dealId ?? null, packet: values.packet ?? null, panel: values.panel ?? null, decision: values.decision ?? null,
      signalStack: values.signalStack ?? null, sponsorRead: values.sponsorRead ?? null, skepticRead: values.skepticRead ?? null, outcomes: values.outcomes ?? null,
    },
    activity,
    costUsd: values.costUsd ?? 0, usage: values.usage ?? {},
    failures: values.failures ?? [],
    startedBy: values.meta?.startedBy ?? null, dryRun: values.meta?.dryRun === true,
    updatedAt: activity.at(-1)?.at ?? values.meta?.startedAt ?? null,
  };
}

// ---- The index: one line per thread, so a list view does not open every thread file ---------------------------------------------------
const indexPath = (dir) => join(dir, INDEX_REL);
const row = (view) => ({
  threadId: view.threadId, leadId: view.leadId, label: view.label, sector: view.record.lead?.sector ?? null, metro: view.record.lead?.metro ?? null,
  stage: view.stage, status: view.status, waitingOn: view.pending?.gate ?? null, updatedAt: view.updatedAt,
});

export function indexThread(dir, view) {
  const index = readJson(indexPath(dir), { threads: {} });
  writeJson(indexPath(dir), { threads: { ...index.threads, [view.threadId]: row(view) } });
}

// Newest first.
export function readIndex(dir) {
  return Object.values(readJson(indexPath(dir), { threads: {} }).threads).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)) || a.threadId.localeCompare(b.threadId));
}

// ---- Plain text, for the command line ---------------------------------------------------------------------------------------------------
const PATH_MARK = Object.freeze({ done: 'x', current: '>', upcoming: ' ', skipped: '-', held: '!' });

export function renderThread(view) {
  const lines = [
    `Pipeline thread ${view.threadId} — ${view.label} — ${view.status.toUpperCase()}${view.dryRun ? ' (dry run, not saved)' : ''}`,
    view.path.map((p) => `[${PATH_MARK[p.status]}] ${p.label}`).join('  '),
    '',
    'Activity:',
    ...view.activity.map((a) => `  ${String(a.at).slice(0, 16).replace('T', ' ')}  ${String(a.agent).padEnd(16)} ${a.summary}${a.costUsd ? `  ($${a.costUsd.toFixed(4)})` : ''}`),
    '',
    `Estimated model cost so far: $${view.costUsd.toFixed(4)} (tokens only)`,
  ];
  if (view.pending) {
    const p = view.pending;
    lines.push('', `WAITING ON A PRINCIPAL: ${p.title} (${p.gate})`, p.question, ...p.context.map((c) => `  ${c.label}: ${c.value}`), 'Answer fields:',
      ...p.fields.map((f) => `  ${f.name}${f.required ? ' (required)' : ''}: ${f.label}${f.options ? ` [${f.options.map((o) => o.value).join(' | ')}]` : ` <${f.type}>`}`),
      `Answer with: outbound pipeline resume --thread ${view.threadId} --gate ${p.gate} --by NAME --answer '{...}'`);
  }
  return lines.join('\n');
}

export function renderThreadList(rows) {
  if (!rows.length) return 'No pipeline threads yet. Start one: outbound pipeline start --lead-file PATH --by NAME';
  return rows.map((r) => `${String(r.updatedAt).slice(0, 10)}  ${r.status.padEnd(8)} ${String(r.stage ?? '').padEnd(13)} ${String(r.waitingOn ?? '').padEnd(15)} ${r.threadId}  ${r.label}`).join('\n');
}
