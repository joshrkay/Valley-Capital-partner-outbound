// The human gates of the pipeline graph (docs/agent-graph.md): every point where a principal must decide.
// A gate is a question, the declared `fields` of its answer, the context a principal needs to answer it, and the checks an answer
// must pass. This module only READS: it imports no function that writes to the data folder, so a gate node can have no side effect
// before (or at) its interrupt. What an answer causes is done by the node that follows the gate (src/graph/nodes-*.mjs).
// An answer holds choices, dates and ids, never free prose about a lender: it is stored in the thread's checkpoint.
import { join } from 'node:path';
import { readJson } from '../store.mjs';
import { VETERAN_SEATS } from '../cre-veteran.mjs';
import { STAGES as CONVERSATION_STAGES, readStages, allowedNextStages } from '../conversation-stages.mjs';

export const MAX_TEXT = 200;
export const MAX_BY = 80;
// The reply categories a principal may report (the same list src/mailbox.mjs sorts replies into; test/graph-gates.test.mjs holds them equal).
export const REPLY_CATEGORIES = Object.freeze(['interested', 'not_now', 'wrong_person', 'opt_out', 'bounce', 'out_of_office', 'reply']);
export const CLOSING_CATEGORIES = Object.freeze(['opt_out', 'bounce']);
export const ROOM_STAGES = Object.freeze(['data_room_open', 'documents_received']);
export const ENDING_STAGES = Object.freeze(['stalled', 'declined']);
const FIRST_STAGE = 'replied';
const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const YMD = /^\d{4}-\d{2}-\d{2}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const words = (s) => String(s ?? '').replaceAll('_', ' ');
const option = (value, label = words(value)) => ({ value, label });
const isDate = (x) => typeof x === 'string' && YMD.test(x) && !Number.isNaN(Date.parse(`${x}T00:00:00Z`)) && new Date(`${x}T00:00:00Z`).toISOString().slice(0, 10) === x;
const given = (v) => v !== undefined && v !== null && v !== '';

// A named principal: plain text, not the bare flag value `true`, bounded.
export function principalName(by) {
  const name = typeof by === 'string' ? by.trim() : '';
  if (!name || name === 'true' || CONTROL.test(name) || name.length > MAX_BY) throw new Error(`A named principal is required (by): plain text, ${MAX_BY} characters or fewer.`);
  return name;
}

// ---- Fields -------------------------------------------------------------------------------------------------------------------------
const choice = (name, label, options, required = false) => ({ name, label, type: 'choice', options, required });
const text = (name, label, required = false) => ({ name, label, type: 'text', required });
const date = (name, label, { required = false, mayBeFuture = false } = {}) => ({ name, label, type: 'date', required, ...(mayBeFuture ? { mayBeFuture: true } : {}) });
const bool = (name, label) => ({ name, label, type: 'boolean', required: false });
const id = (name, label, required = false) => ({ name, label, type: 'id', required });
const resultsOf = (ctx, element) => (ctx.methods?.elements?.[element]?.results ?? []).map((r) => option(r));
const objectionsOf = (ctx) => (ctx.playbook?.entries ?? []).filter((e) => e.kind === 'objection').map((e) => option(e.id, e.label));

function checkValue(field, value, today) {
  const what = `"${field.name}"`;
  if (field.type === 'choice') return field.options.some((o) => o.value === value) ? null : `${what} must be one of: ${field.options.map((o) => o.value).join(', ')}.`;
  if (field.type === 'boolean') return typeof value === 'boolean' ? null : `${what} must be true or false.`;
  if (field.type === 'id') return typeof value === 'string' && ID.test(value) ? null : `${what} must be an id: lowercase letters, digits, hyphens and underscores (up to 64 characters).`;
  if (field.type === 'date') {
    if (!isDate(value)) return `${what} must be a real date (YYYY-MM-DD).`;
    return !field.mayBeFuture && value > today ? `${what} is in the future. Record a thing after it has happened.` : null;
  }
  if (typeof value !== 'string' || CONTROL.test(value) || value.trim().length > MAX_TEXT) return `${what} must be plain text, ${MAX_TEXT} characters or fewer.`;
  return null;
}

// The answer against the declared fields: nothing undeclared, everything required, every value of its type. Returns the cleaned
// answer (declared fields only, text trimmed) and the problems, in the words a principal can act on.
export function validateAnswer({ fields, answer, today }) {
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) return { ok: false, errors: ['The answer must be one JSON object.'], value: null };
  const errors = [];
  const names = new Set(fields.map((f) => f.name));
  for (const key of Object.keys(answer)) if (!names.has(key)) errors.push(`"${key}" is not a field of this gate. Fields: ${[...names].join(', ')}.`);
  const value = {};
  for (const field of fields) {
    const raw = answer[field.name];
    if (!given(raw)) { if (field.required) errors.push(`"${field.name}" is required: ${field.label}.`); continue; }
    const problem = checkValue(field, raw, today);
    if (problem) errors.push(problem);
    else value[field.name] = field.type === 'text' ? raw.trim() : raw;
  }
  return { ok: errors.length === 0, errors, value: errors.length ? null : value };
}

// ---- The gates ----------------------------------------------------------------------------------------------------------------------
// ctx (read-only): { dir, today, methods, playbook, touches() }. state: the thread's values.
const row = (label, value) => ({ label, value: String(value) });
const sentTo = (ctx, state) => ctx.touches().some((t) => t.type === 'touch' && t.accountId === state.accountId && (state.draft?.step == null || t.step === state.draft.step));
const stageHistory = (ctx, state) => (state.accountId ? readStages(ctx.dir, state.accountId) : []);
// `replied` is logged for the principal with the first stage they record, so what may follow it is what they may choose first.
const nextStages = (history) => (history.length ? allowedNextStages(history) : allowedNextStages([{ stage: FIRST_STAGE }]));

export const GATES = Object.freeze({
  gate_chase: {
    id: 'gate_chase', title: 'Approve the chase',
    question: 'Is this lead worth a first touch, and which account do we write to? The Detective names an institution and a seat, never a person: link an account whose contact a principal has confirmed.',
    fields: (ctx) => [
      choice('decision', 'Chase or pass', [option('chase', 'Chase it'), option('pass', 'Pass')], true),
      id('accountId', 'The account to write to (required to chase; an account file a principal created)'),
      choice('seat', 'The seat to write to (default: the one that fits the account)', VETERAN_SEATS.map((s) => option(s))),
      id('senderId', 'The sending principal (default: the first sender on file)'),
      text('submarket', 'The submarket, for the market line'),
      bool('ackRisk', 'I read the brief and proceed although the risk screen says WAIT'),
      choice('passReason', 'If passing: what the lead turned out to be (recorded for the improvement loop)', [...resultsOf(ctx, 'lead').filter((o) => o.value !== 'in_box_real'), option('other', 'Other, record nothing')]),
    ],
    context: (state) => [
      row('Screen', `${state.screening?.verdict ?? 'n/a'} (score ${state.screening?.screenScore ?? 'n/a'})`),
      row('Write to', `${words(state.screening?.seat ?? 'no seat')} at ${state.screening?.currentHolder ?? 'holder not identified'}`),
      row('Holder (Detective)', state.ownership?.dryRun ? 'not researched (dry run)' : `${state.ownership?.holder ?? 'not identified'}: ${words(state.ownership?.verification ?? 'unverified')}, confidence ${state.ownership?.confidence ?? 'n/a'}`),
      ...(state.ownership?.contacts ? [row('Published contacts', `${state.ownership.contacts} found, all UNCONFIRMED: a principal confirms each before any use`)] : []),
      ...(state.signalStack ? [row('Distress signals', `${state.signalStack.tier} (${state.signalStack.score})`)] : []),
      row('Market', state.market?.available ? `${state.market.talkingPoints} talking point(s) for ${state.market.place}, ${state.market.outreachSafe} usable in a message` : (state.market?.reason ?? 'no market view')),
      ...(state.screening?.notes ?? []).map((n) => row('Note', n)),
    ],
    check: ({ answer, ctx }) => {
      if (answer.decision !== 'chase') return [];
      if (!answer.accountId) return ['"accountId" is required to chase: the account a principal created for the institution that holds the debt.'];
      return readJson(join(ctx.dir, 'accounts', `${answer.accountId}.json`), null) ? [] : [`There is no account file for "${answer.accountId}". Create the account first; the graph never invents a contact.`];
    },
    say: (a) => (a.decision === 'chase' ? `chase, writing to ${a.accountId}` : `pass${a.passReason ? ` (${words(a.passReason)})` : ''}`),
    apply: ({ answer, by, at }) => (answer.decision === 'chase' ? { accountId: answer.accountId } : { decision: { decision: 'pass', stage: 'chase', by, at } }),
  },

  gate_outreach: {
    id: 'gate_outreach', title: 'Send it yourself, then record what happened',
    question: 'The draft is in the drafts folder. Approve and send it yourself with the usual commands; nothing here sends. When there is an answer (or none), record it.',
    fields: (ctx) => [
      choice('outcome', 'What happened', [option('replied', 'They replied'), option('no_reply', 'No reply; close the thread'), option('not_sent', 'I did not send it; close the thread'), option('redraft', 'Draft again (I fixed what blocked it)')], true),
      choice('category', 'How the reply sorts (required when they replied)', REPLY_CATEGORIES.map((c) => option(c))),
      date('replyDate', 'The date of the reply (required when they replied)'),
      choice('objection', 'The objection it raises, if it is one of the known ones', objectionsOf(ctx)),
      date('returnDate', 'For an out-of-office reply: the return date it gave', { mayBeFuture: true }),
    ],
    context: (state) => {
      const d = state.draft ?? {};
      return [
        row('Draft', d.written ? `${d.status} (${d.channel}, step ${d.step}, seat ${words(d.seat)})` : 'not written'),
        ...(d.path ? [row('File', d.path)] : []),
        ...(d.reasons ?? []).map((r) => row('Blocked by', r)),
        ...(d.status === 'blocked' ? [row('Blocked', 'The draft is reported as blocked and is not worked around. Fix the cause and choose "Draft again", or close the thread.')] : []),
        ...(d.next ?? []).map((n) => row('Next', n)),
      ];
    },
    check: ({ answer, state, ctx }) => {
      const errors = [];
      const went = ['replied', 'no_reply'].includes(answer.outcome);
      if (answer.outcome === 'replied') {
        if (!answer.category) errors.push('"category" is required when they replied.');
        if (!answer.replyDate) errors.push('"replyDate" is required when they replied.');
        const entry = answer.objection ? ctx.playbook?.entries.find((e) => e.id === answer.objection) : null;
        if (entry && answer.category && !entry.categories.includes(answer.category)) errors.push(`"${entry.id}" does not apply to a reply sorted as ${answer.category} (it applies to: ${entry.categories.join(', ')}).`);
      } else if (answer.category || answer.replyDate || answer.objection || answer.returnDate) errors.push('A category, date or objection belongs only to "replied".');
      if (went && state.draft?.status !== 'draft' && state.draft?.blockedBy !== 'already_sent') errors.push('The draft is blocked, so nothing went out from this thread. Fix the cause and choose "redraft", or choose "not_sent".');
      // The touch log must match reality: an outcome is recorded against a send that is on the log.
      else if (went && !sentTo(ctx, state)) errors.push(`The touch log shows no send to ${state.accountId}${state.draft?.step != null ? ` for step ${state.draft.step}` : ''}. Record the send first (outbound mailbox sync, or outbound guard record), then record what followed.`);
      return errors;
    },
    say: (a) => (a.outcome === 'replied' ? `a reply on ${a.replyDate}, sorted as ${words(a.category)}${a.objection ? ` (${words(a.objection)})` : ''}` : words(a.outcome)),
    apply: ({ answer, by, at }) => (answer.outcome === 'redraft' ? {} : {
      reply: { outcome: answer.outcome, category: answer.category ?? null, date: answer.replyDate ?? null, objection: answer.objection ?? null, returnDate: answer.returnDate ?? null, by, at },
    }),
  },

  gate_documents: {
    id: 'gate_documents', title: 'Record the stage',
    question: 'Reply in your own words from your own mailbox, then record where the thread stands: a confidentiality agreement sent or signed, a data room open (with a deal id), or stalled or declined.',
    fields: () => [
      choice('stage', 'Where the thread stands now', CONVERSATION_STAGES.filter((s) => s !== FIRST_STAGE).map((s) => option(s)), true),
      date('date', 'The date it happened (default: today)'),
      id('dealId', 'The deal id for the data room (required once documents are available)'),
      text('assetId', 'The loan id on the seller\'s tape, if the room is opened here'),
    ],
    context: (state, ctx) => {
      const history = stageHistory(ctx, state);
      const c = state.conversation ?? {};
      return [
        row('Coaching card', `${words(c.action ?? 'n/a')}: ${c.theySaid ?? 'n/a'}`),
        ...(c.recommendedAction ? [row('Do this', c.recommendedAction)] : []),
        ...(c.nextStep ? [row('Ask for next', c.nextStep)] : []),
        ...(c.revisitOn ? [row('Revisit on', c.revisitOn)] : []),
        ...(c.path ? [row('Card and suggested reply', c.path)] : []),
        ...(c.errors ?? []).map((e) => row('Suggested reply blocked', `${e.code}: ${e.message}`)),
        row('Stage on record', history.length ? `${words(history.at(-1).stage)} since ${history.at(-1).date}` : 'none yet (the reply is logged with the first stage you record)'),
        row('Next can be', nextStages(history).join(', ') || 'nothing: the thread is closed'),
      ];
    },
    check: ({ answer, state, ctx }) => {
      const history = stageHistory(ctx, state);
      const allowed = nextStages(history);
      const errors = [];
      if (!allowed.includes(answer.stage)) errors.push(`"${answer.stage}" cannot follow ${history.length ? `"${history.at(-1).stage}"` : 'a first reply'}. Next can be: ${allowed.join(', ') || 'nothing; the thread is closed'}.`);
      const lastDate = history.at(-1)?.date ?? state.reply?.date ?? null;
      if (answer.date && lastDate && answer.date < lastDate) errors.push(`The stage before it is dated ${lastDate}. A later stage cannot be dated earlier.`);
      if (ROOM_STAGES.includes(answer.stage) && !answer.dealId && !state.dealId) errors.push('"dealId" is required once documents are available: the id the data room is (or will be) opened under.');
      if (!ROOM_STAGES.includes(answer.stage) && (answer.dealId || answer.assetId)) errors.push('A deal id belongs to "data_room_open" or "documents_received".');
      return errors;
    },
    say: (a) => `${words(a.stage)}${a.dealId ? `, deal ${a.dealId}` : ''}`,
    apply: () => ({}),
  },

  gate_packet: {
    id: 'gate_packet', title: 'Fix the packet',
    question: 'The underwriting packet is not usable yet. Confirm extracted figures, settle conflicts or register more documents with the dataroom commands, then build it again.',
    fields: () => [choice('action', 'What next', [option('rebuild', 'Build the packet again'), option('proceed', 'Go to underwriting with what is usable'), option('stop', 'Stop here')], true)],
    context: (state) => {
      const p = state.packet ?? {};
      return [
        row('Packet', `${p.documents ?? 0} document(s), ${p.facts ?? 0} usable figure(s), ${p.conflicts?.unresolved ?? 0} unresolved conflict(s), ${p.excluded ?? 0} figure(s) not usable yet`),
        ...(p.blockers ?? []).map((b) => row('Not usable because', b)),
        ...(p.nextSteps ?? []).map((s) => row('Next step', s)),
        ...(p.gaps ?? []).map((g) => row('Missing', g)),
        ...(p.path ? [row('File', p.path)] : []),
        row('Commands', `outbound dataroom add|extract|confirm|resolve --deal ${state.dealId} ...   outbound dataroom requests --deal ${state.dealId}`),
      ];
    },
    check: ({ answer, state }) => {
      if (answer.action !== 'proceed') return [];
      const p = state.packet ?? {};
      if (!p.evaluationOk) return ['The analysis engine refuses this packet, so no reviewer may see it. Fix it and choose "rebuild".'];
      if (p.missingRequired?.length) return [`Required figures are missing (${p.missingRequired.join(', ')}), so there is nothing to underwrite. Add the documents and choose "rebuild".`];
      if (p.flags?.block) return ['A document has a blocking flag. Fix or replace it and choose "rebuild".'];
      return [];
    },
    say: (a) => words(a.action),
    apply: ({ answer, by, at }) => (answer.action === 'stop' ? { decision: { decision: 'stopped', stage: 'data_room', by, at } } : {}),
  },

  gate_decision: {
    id: 'gate_decision', title: 'Bid or pass',
    question: 'The panel reports arithmetic on two independent reads; it recommends nothing. Read the memo and decide.',
    fields: (ctx) => [
      choice('decision', 'The decision', [option('bid', 'Bid'), option('pass', 'Pass'), option('rerun_panel', 'Run the panel again')], true),
      choice('ownershipVerdict', 'What the seller\'s documents showed about the holder (recorded for the improvement loop)', resultsOf(ctx, 'ownership')),
      choice('dataroomVerdict', 'How the data-room figures held up (recorded for the improvement loop)', resultsOf(ctx, 'dataroom')),
    ],
    context: (state) => {
      const p = state.panel ?? {};
      return [
        row('Panel', `${words(p.status ?? 'not run')}; independence check ${p.independent ? 'clean' : 'FAILED'}`),
        row('Bid range', p.bidRange ? `${p.bidRange.low} to ${p.bidRange.high} (a range from code re-runs, not a recommendation)` : `none. ${p.bidRangeWithheld ?? ''}`.trim()),
        ...(p.missing ?? []).map((m) => row('Missing read', `${m.label} (${m.status}). There is no bid range from one read.`)),
        row('For you to decide', `${p.forPrincipal ?? 0} item(s), ${p.disagreements ?? 0} disagreement(s) between the reads`),
        ...(p.memoPath ? [row('Memo', p.memoPath)] : []),
      ];
    },
    check: ({ answer }) => (answer.decision === 'rerun_panel' && (answer.ownershipVerdict || answer.dataroomVerdict) ? ['Record a verdict with the bid or pass decision, not with a re-run.'] : []),
    say: (a) => words(a.decision),
    apply: ({ answer, by, at, state }) => (answer.decision === 'rerun_panel' ? {} : { decision: { decision: answer.decision, stage: 'decision', panelRun: state.panel?.run ?? null, by, at } }),
  },

  gate_retry: {
    id: 'gate_retry', title: 'A step failed: retry or stop',
    question: 'A step did not finish. Nothing was passed over. Fix the cause if it needs fixing, then retry the step, or stop the thread.',
    fields: () => [choice('action', 'What next', [option('retry', 'Retry the failed step'), option('stop', 'Stop the thread')], true)],
    context: (state) => (state.failures ?? []).map((f) => row(`Failed: ${f.node}`, f.message)),
    check: () => [],
    say: (a) => a.action,
    apply: () => ({}),
  },
});

// What the interrupt carries, and what the console shows: exactly the contract's `pending` shape.
export function askOf(gate, state, ctx) {
  return { gate: gate.id, title: gate.title, question: gate.question, fields: gate.fields(ctx), context: gate.context(state, ctx) };
}

// Every problem with an answer to the gate that is pending: the declared fields first, then the gate's own checks against the thread.
export function checkAnswer({ gate, answer, state, ctx }) {
  const shape = validateAnswer({ fields: gate.fields(ctx), answer, today: ctx.today });
  if (!shape.ok) return shape;
  const errors = gate.check({ answer: shape.value, state, ctx });
  return { ok: errors.length === 0, errors, value: errors.length ? null : shape.value };
}
