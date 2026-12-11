// Shared fixtures for the Deal Desk console tests (test/console-*.test.mjs). Invented data only, in a temp folder outside the
// repository; a FAKE pipeline and a FAKE roster shaped exactly like the contract the console codes against (src/graph/pipeline.mjs,
// src/agent-team.mjs). No network beyond 127.0.0.1 and no model.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { request } from 'node:http';
import { makeDir, put, account, SENDER, sent } from './kit.mjs';
import { openDataRoom, registerDocument } from '../src/dataroom.mjs';

export const DAY = '2026-12-10';
export const NOW = () => new Date(`${DAY}T15:00:00Z`);
// Markup that must never reach the page as markup, wherever a stored string is shown.
export const HOSTILE = '<img src=x onerror=alert(1)>"\'&';
export const EXACT_BALANCE = 9432100;

export const GRAPH = Object.freeze({
  nodes: [
    { id: 'intake', label: 'Intake', kind: 'code', agentId: null },
    { id: 'detective', label: `Ownership detective ${HOSTILE}`, kind: 'agent', agentId: 'detective' },
    { id: 'market', label: 'Market view', kind: 'agent', agentId: 'market' },
    { id: 'ownership_gate', label: 'Confirm the holder', kind: 'gate', agentId: null },
    { id: 'outreach', label: 'First touch', kind: 'agent', agentId: 'outreach' },
  ],
  edges: [
    { from: '__start__', to: 'intake', label: null }, { from: 'intake', to: 'detective', label: null }, { from: 'intake', to: 'market', label: null },
    { from: 'detective', to: 'ownership_gate', label: null }, { from: 'market', to: 'ownership_gate', label: null },
    { from: 'ownership_gate', to: 'outreach', label: 'confirmed' }, { from: 'ownership_gate', to: 'detective', label: 'look again' }, { from: 'outreach', to: '__end__', label: null },
  ],
});

export const GATE_FIELDS = Object.freeze([
  { name: 'decision', label: `Decision ${HOSTILE}`, type: 'choice', options: [{ value: 'confirm', label: `Yes, that is the holder ${HOSTILE}` }, { value: 'reject', label: 'No, look again' }], required: true },
  { name: 'seat', label: 'Seat to approach', type: 'choice', options: ['special_assets', 'servicer', 'advisor', 'counsel', 'broker'].map((value) => ({ value, label: value })), required: false },
  { name: 'note', label: 'Anything the agents should know', type: 'text', required: false },
  { name: 'checkedOn', label: 'Date you checked', type: 'date', required: false },
  { name: 'sawNote', label: 'I have seen the note endorsement', type: 'boolean', required: false },
  { name: 'accountId', label: 'Account to link', type: 'id', required: false },
]);

export const waitingThread = (over = {}) => ({
  threadId: 'th-1', leadId: 'cmbs-001', label: `Desert Inn ${HOSTILE}`, status: 'waiting', stage: 'ownership_gate',
  path: [
    { id: 'intake', label: 'Intake', status: 'done' }, { id: 'ownership', label: `Who owns it ${HOSTILE}`, status: 'current' }, { id: 'screen', label: 'Screen', status: 'upcoming' },
    { id: 'outreach', label: 'Outreach', status: 'held' }, { id: 'dataroom', label: 'Data room', status: 'skipped' },
  ],
  pending: { gate: 'ownership_gate', title: 'Confirm the holder', question: `Is this the holder of the debt? ${HOSTILE}`, fields: GATE_FIELDS, context: [{ label: `Holder found ${HOSTILE}`, value: `Acme Community Bank ${HOSTILE}` }] },
  record: {
    lead: { id: 'cmbs-001', label: 'Desert Inn', sector: 'hospitality', metro: 'Phoenix', balance: EXACT_BALANCE },
    ownership: { currentHolder: 'Acme Community Bank', verificationStatus: 'verified_current', seat: 'special_assets', openQuestions: [`Who services it? ${HOSTILE}`], evidence: [{ source: 'county record', quote: `Deed of trust ${HOSTILE}` }] },
    market: null, screen: { urgency: 'urgent' }, accountId: 'acme-bank', draft: null, reply: null, conversation: null, dealId: 'deal-1', packet: null, panel: null, decision: null,
  },
  activity: [
    { at: '2026-12-09T10:00:00.000Z', agent: 'intake', node: 'intake', event: 'done', summary: 'EARLIER: the lead was taken in.' },
    { at: '2026-12-09T11:00:00.000Z', agent: 'detective', node: 'detective', event: 'done', summary: `LATER: found the holder ${HOSTILE}`, costUsd: 0.0123 },
  ],
  costUsd: 0.4567, updatedAt: '2026-12-09T11:00:00.000Z', ...over,
});

export const runningThread = () => waitingThread({ threadId: 'th-2', leadId: 'lead-2', label: 'Mesa Apartments', status: 'running', stage: 'market', pending: null, record: { lead: { id: 'lead-2', sector: 'multifamily', metro: 'Phoenix' } }, activity: [], costUsd: 0 });

const summaryOf = (t) => ({ threadId: t.threadId, leadId: t.leadId, label: t.label, sector: t.record?.lead?.sector ?? null, metro: t.record?.lead?.metro ?? null, stage: t.stage, status: t.status, waitingOn: t.pending?.gate ?? null, updatedAt: t.updatedAt });

// The contract, in memory. It never touches the data folder, and it records every call so a test can see exactly what reached it.
export function fakePipeline(threads = [waitingThread(), runningThread()]) {
  const store = new Map(threads.map((t) => [t.threadId, t]));
  const calls = { start: [], resume: [] };
  return {
    calls,
    describeGraph: () => GRAPH,
    listThreads: async () => [...store.values()].map(summaryOf),
    getThread: async ({ threadId }) => store.get(threadId) ?? null,
    async startThread({ dir, lead, by, deps }) {
      calls.start.push({ dir, lead, by, deps });
      const t = waitingThread({ threadId: `th-${store.size + 1}`, leadId: lead.id, label: lead.label ?? lead.id, status: 'running', pending: null, activity: [] });
      store.set(t.threadId, t);
      return t;
    },
    async resumeThread({ dir, threadId, gate, answer, by, deps }) {
      calls.resume.push({ dir, threadId, gate, answer, by, deps });
      const t = store.get(threadId);
      if (!t || t.pending?.gate !== gate) throw new Error(`"${gate}" is not the step this lead is waiting on.`);
      const next = { ...t, status: 'running', pending: null };
      store.set(threadId, next);
      return next;
    },
  };
}

export const fakeTeam = () => ({
  loadAgentTeam: () => ({ agents: [
    { id: 'detective', name: `Ownership Detective ${HOSTILE}`, role: 'Finds who holds the debt.', order: 2, node: 'detective', kind: 'code+model', topics: ['Who holds the note'], instructions: [`Never contact a borrower ${HOSTILE}`], actions: [{ name: 'run_detective', module: 'src/detective.mjs', export: 'runDetective', command: 'outbound detective run --lead-file PATH' }], guardrails: ['Every claim is quoted from a fetched source'], mayRead: ['detective/'], mustNotRead: ['drafts/'], modelJobs: ['detective'], methodElement: 'ownership', humanSignOff: 'A principal confirms the holder', status: 'active' },
    { id: 'intake', name: 'Intake', role: 'Takes the lead in.', order: 1, node: 'intake', kind: 'code', topics: [], instructions: [], actions: [], guardrails: [], mayRead: [], mustNotRead: [], modelJobs: [], methodElement: 'lead', humanSignOff: null, status: 'active' },
  ] }),
});

// A data folder with one of everything the console shows. Returns the folder and the ids a test needs.
export function seedDir() {
  const dir = makeDir();
  const files = makeDir();   // where "the seller's documents" were saved: outside the repository, and outside the data folder
  put(dir, 'accounts/acme-bank.json', account({ name: `Acme Community Bank ${HOSTILE}` }));
  put(dir, 'senders.json', { senders: [SENDER] });
  put(dir, 'touches.jsonl', [sent('acme-bank', 1, 'letter', '2026-12-01'), sent('acme-bank', 2, 'email', '2026-12-05'), { type: 'reply', accountId: 'acme-bank', institution: 'Acme Community Bank', date: '2026-12-08' }].map((l) => JSON.stringify(l)).join('\n') + '\n');
  put(dir, 'drafts/acme-bank/2-email.json', { account: 'acme-bank', channel: 'email', step: 2, status: 'draft', date: '2026-12-05', subject: 'Direct buyer', approvedBy: null });
  put(dir, 'sources/edgar/loans.json', { loans: [{ key: 'cmbs-001', propertyName: `Desert Inn ${HOSTILE}`, metros: ['Phoenix'], sectors: ['hospitality'], balance: EXACT_BALANCE, maturity: '2027-02-01', cik: '123' }, { key: 'cmbs-002', propertyName: 'Canyon Suites', metros: ['Phoenix'], sectors: ['hospitality'], balance: 6000000, maturity: '2027-01-15', cik: '124' }] });
  put(files, 'appraisal.pdf', '%PDF-1.4 invented appraisal bytes');
  put(files, 'note.pdf', '%PDF-1.4 invented note bytes');
  const at = NOW();
  openDataRoom({ dir, dealId: 'deal-1', sector: 'hospitality', metro: 'Phoenix', by: 'Pat Example', now: at });
  const a = registerDocument({ dir, dealId: 'deal-1', file: join(files, 'appraisal.pdf'), kind: 'appraisal', by: 'Pat Example', asOf: '2026-11-01', now: at });
  const b = registerDocument({ dir, dealId: 'deal-1', file: join(files, 'note.pdf'), kind: 'note', by: 'Pat Example', asOf: '2026-11-01', now: at });
  const fig = (id, doc, field, value, confirmed, extra = {}) => ({ id, docId: doc.id, kind: doc.kind, field, fact: field, sector: null, value, unit: 'usd', page: 3, period: null, quote: `Line showing ${value} ${HOSTILE}`, asOf: '2026-11-01', quoteCheck: 'value_in_quote', confirmed, ...extra });
  put(dir, 'dataroom/deal-1/figures.json', { dealId: 'deal-1', runs: [], figures: [
    fig('fig-balance-a', a, 'loan_balance', 9000000, true), fig('fig-balance-b', b, 'loan_balance', 9500000, true),
    fig('fig-noi', a, 'noi_t12', 720000, false), fig('fig-bad', a, 'deferred_capex', 150000, false, { quoteCheck: 'value_not_in_quote' }),
  ] });
  put(dir, 'panel/deal-1/2026-12-09.json', {
    track: 'underwriting_panel', dealId: 'deal-1', run: '2026-12-09', date: '2026-12-09', method: null, evaluation: { sector: 'hospitality' },
    reads: { sponsor: { model: 'fake-a' }, skeptic: { model: 'fake-b' } },
    synthesis: { disagreements: [{ id: 'd-exit_cap', assumption: 'exit_cap', label: `Exit cap rate ${HOSTILE}`, kind: 'opposed', raisedBy: ['sponsor', 'skeptic'], tableValue: '7.50%', settledBy: 'A current appraisal', positions: {} }] },
  });
  return { dir, files, docA: a.id, docB: b.id };
}

// Every file under the folder with its bytes: equal before and after means nothing was written.
export function snapshot(dir) {
  const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [[relative(dir, p), readFileSync(p, 'utf8')]]; });
  return Object.fromEntries(walk(dir).sort(([x], [y]) => x.localeCompare(y)));
}

// One request to a console listening on 127.0.0.1. `body` is sent as given (a string), so a test can send bad JSON or an oversized body.
// A header given as null is left out (how a test sends a POST with no Origin). A body the server cut off mid-upload reads as 'reset'.
export function call(port, { method = 'GET', path = '/', headers = {}, body = null } = {}) {
  const sent = Object.fromEntries(Object.entries(headers).filter(([, v]) => v !== null && v !== undefined));
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers: sent }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); let json = null; try { json = JSON.parse(text); } catch { /* an HTML page */ } resolve({ status: res.statusCode, headers: res.headers, text, json }); });
    });
    req.on('error', (err) => (['ECONNRESET', 'EPIPE'].includes(err.code) ? resolve({ status: 'reset', headers: {}, text: '', json: null }) : reject(err)));
    if (body !== null) req.write(body);
    req.end();
  });
}

export const post = (port, path, payload, headers = {}) => call(port, { method: 'POST', path, body: JSON.stringify(payload), headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}`, ...headers } });
