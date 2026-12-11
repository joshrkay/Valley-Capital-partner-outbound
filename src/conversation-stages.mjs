// Where a thread stands after a reply (docs/conversations.md): replied -> nda_sent -> nda_signed -> data_room_open ->
// documents_received, or stalled / declined. A principal records each stage; nothing here is inferred from mail.
// Split out of src/conversations.mjs, which re-exports it. Pure code: no model, no network. The log holds an account id, a stage,
// a date and who recorded it: no free text, so no name, price or property can land in it.
import { join } from 'node:path';
import { readJsonl, appendJsonl, audit, safeId } from './store.mjs';

export const STAGES = Object.freeze(['replied', 'nda_sent', 'nda_signed', 'data_room_open', 'documents_received', 'stalled', 'declined']);
const PROGRESS = Object.freeze(['replied', 'nda_sent', 'nda_signed', 'data_room_open', 'documents_received']);
export const TERMINAL_STAGES = Object.freeze(['stalled', 'declined']);
// What may follow each stage. Documents can arrive by secure transfer with no data room, so nda_signed may go straight to
// documents_received; nothing else skips. `null` is a thread with no stage yet.
const NEXT = Object.freeze({
  null: ['replied'],
  replied: ['nda_sent', 'stalled', 'declined'],
  nda_sent: ['nda_signed', 'stalled', 'declined'],
  nda_signed: ['data_room_open', 'documents_received', 'stalled', 'declined'],
  data_room_open: ['documents_received', 'stalled', 'declined'],
  documents_received: ['stalled', 'declined'],
  declined: [],
});
// The stages that count as having reached a confidentiality agreement or a data room (methods.json elements.conversation.truth).
const REACHED_NDA_OR_DATA_ROOM = Object.freeze(['nda_signed', 'data_room_open', 'documents_received']);
const CONVERSATION = 'conversation';
const YMD = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86400000;
const isDate = (x) => typeof x === 'string' && YMD.test(x) && !Number.isNaN(Date.parse(`${x}T00:00:00Z`));

export const stagesPath = (dir, accountId) => join(dir, 'conversations', safeId(accountId), 'stages.jsonl');
export const readStages = (dir, accountId) => readJsonl(stagesPath(dir, accountId)).filter((l) => l?.type === 'stage' && STAGES.includes(l.stage));

const lastProgress = (history) => history.map((h) => h.stage).filter((s) => PROGRESS.includes(s)).pop() ?? null;

// A stalled thread can wake up: it may move to whatever the stage it stalled at could move to (or be declined). Declined is final.
export function allowedNextStages(history) {
  const current = history.at(-1)?.stage ?? null;
  if (current !== 'stalled') return NEXT[current];
  return NEXT[lastProgress(history)].filter((s) => s !== 'stalled');
}

export function recordStage({ dir, accountId, stage, by, date = null, now = new Date() }) {
  safeId(accountId);
  if (!STAGES.includes(stage)) throw new Error(`Unknown stage "${stage}". Use one of: ${STAGES.join(', ')}.`);
  const who = String(by ?? '').trim();
  if (!who || who === 'true') throw new Error('--by NAME is required: the principal recording the stage.');
  const today = now.toISOString().slice(0, 10);
  const day = date ?? today;
  if (!isDate(day)) throw new Error('--date must be YYYY-MM-DD.');
  if (day > today) throw new Error(`${day} is in the future. A stage is recorded after it has happened.`);
  const history = readStages(dir, accountId);
  const current = history.at(-1) ?? null;
  const allowed = allowedNextStages(history);
  if (!allowed.includes(stage)) {
    const from = current ? `"${current.stage}"` : 'no stage yet';
    throw new Error(`${accountId} is at ${from}; "${stage}" cannot follow it. ${allowed.length ? `Next can be: ${allowed.join(', ')}.` : 'A declined thread is closed; a new approach is a new conversation and a principal\'s own decision.'}`);
  }
  if (current && day < current.date) throw new Error(`"${current.stage}" was recorded for ${current.date}. A later stage cannot be dated before it.`);
  const rec = { type: 'stage', account: accountId, stage, date: day, by: who, recordedAt: now.toISOString() };
  appendJsonl(stagesPath(dir, accountId), rec);
  audit(dir, { type: 'conversation_stage', accountId, stage, by: who });
  return rec;
}

// Where the thread stands today. `possiblyStalled` is a prompt for a principal, never a recorded stage.
export function threadStatus({ dir, accountId, asOfDate, stalledAfterDays = null }) {
  if (!isDate(asOfDate)) throw new Error('asOfDate must be YYYY-MM-DD.');
  const history = readStages(dir, accountId);
  const current = history.at(-1) ?? null;
  const reached = lastProgress(history);
  const daysAtStage = current ? Math.round((Date.parse(`${asOfDate}T00:00:00Z`) - Date.parse(`${current.date}T00:00:00Z`)) / DAY_MS) : null;
  const open = !!current && !TERMINAL_STAGES.includes(current.stage);
  return {
    accountId, stage: current?.stage ?? null, since: current?.date ?? null, furthest: reached, daysAtStage,
    allowedNext: allowedNextStages(history),
    possiblyStalled: open && Number.isInteger(stalledAfterDays) && stalledAfterDays > 0 && daysAtStage >= stalledAfterDays,
    history,
  };
}

// The improvement-loop result a thread has earned (methods.json elements.conversation.results), or null while it is undecided.
// A thread that reached a signed agreement or a data room counts as that even if it later went quiet or was declined: the element
// measures whether the conversation got the firm to the documents, and what happens after belongs to underwriting.
export function conversationResult({ history, methods, accountId = null }) {
  const element = methods?.elements?.[CONVERSATION];
  if (!element) throw new Error('methods.json has no "conversation" element, so a thread cannot be given a result.');
  const stages = history.map((h) => h.stage);
  const current = stages.at(-1) ?? null;
  const result = stages.some((s) => REACHED_NDA_OR_DATA_ROOM.includes(s)) ? 'nda_or_data_room' : TERMINAL_STAGES.includes(current) ? current : null;
  if (result !== null && !element.results.includes(result)) {
    throw new Error(`"${result}" is not a result of the conversation element in methods.json (${element.results.join(', ')}). The stage map and methods.json have drifted; fix one of them.`);
  }
  return {
    element: CONVERSATION, result, decided: result !== null, good: result !== null && element.good.includes(result),
    ...(result && accountId ? { command: `outbound improve record --element ${CONVERSATION} --key ${accountId} --result ${result} --by NAME` } : {}),
  };
}

export function renderThreadStatus(status) {
  const lines = [`Conversation with ${status.accountId}: ${status.stage ? `${status.stage.replaceAll('_', ' ')} since ${status.since} (${status.daysAtStage} days)` : 'no stage recorded yet'}`];
  for (const h of status.history) lines.push(`  ${h.date}  ${h.stage.replaceAll('_', ' ').padEnd(20)} recorded by ${h.by}`);
  if (status.possiblyStalled) lines.push('  No new stage for a while. If it has gone quiet, record it: --stage stalled.');
  lines.push(status.allowedNext.length ? `  Next can be: ${status.allowedNext.join(', ')}.` : '  The thread is closed.');
  return lines.join('\n');
}
