// Deal Desk console — Conversations: what happens after a lender replies (src/conversations.mjs, docs/conversations.md).
// The record previews the coaching card (planResponse: a pure read), offers "Save this card" as an explicit action
// (writeResponseDraft), and records the stage a principal says the thread has reached (recordStage). The suggested reply is a
// suggestion for the principal's own message: nothing here sends it, approves it or puts it in a mailbox.
import { join } from 'node:path';
import { readJson } from '../store.mjs';
import { CATEGORIES } from '../mailbox.mjs';
import { loadConversationPlaybook } from '../conversations.mjs';
import { MAX_TEXT_CHARS } from '../workbench-input.mjs';
import { listAccounts, loadAccount, readTouches, listSavedCards, attempt, humanize, isSafeId, isObj } from './data.mjs';
import { esc, table, field, date, answer, card, empty, highlights, pathBar, timeline, nameField, hidden, actionForm, link, resultBox, notice } from './parts.mjs';
import { notFoundPage } from './layout.mjs';
import { houseConfig, sequenceState, conversationPath, conversationStatus, stageWords } from './accounts.mjs';

export const CATEGORY_WORDS = Object.freeze({
  interested: 'Interested', not_now: 'Not now', wrong_person: 'Wrong person', opt_out: 'Asked not to be contacted', bounce: 'The email bounced', out_of_office: 'Out of office', reply: 'A reply, not sorted yet',
});
const ACTION_WORDS = Object.freeze({ closed: 'Closed: no message', wait: 'Wait', revisit: 'Come back on a date', respond: 'Reply', read: 'Read it yourself' });
export const MAX_SNIPPET_CHARS = MAX_TEXT_CHARS;

export const conversationPlaybook = (ctx) => ctx.reference('playbook', () => loadConversationPlaybook(ctx.root));
export const sendersOf = (ctx) => attempt(() => (ctx.dir ? readJson(join(ctx.dir, 'senders.json'), { senders: [] }).senders ?? [] : [])).value ?? [];

// Every account with a reply on record or a stage recorded, newest reply first.
export function conversationRows(ctx) {
  const { accounts } = listAccounts(ctx);
  const touches = attempt(() => readTouches(ctx)).value ?? [];
  const config = houseConfig(ctx);
  return accounts.map((account) => ({ account, seq: sequenceState(account.id, touches, config), status: conversationStatus(ctx, account.id) }))
    .filter((r) => r.seq.reply || r.status?.stage)
    .sort((a, b) => String(b.seq.reply ?? '').localeCompare(String(a.seq.reply ?? '')));
}

// A reply with no stage recorded past "replied": the principal has not yet said where it went.
export const awaitingResponse = (rows) => rows.filter((r) => !r.seq.closed && (!r.status?.stage || r.status.stage === 'replied'));

function rowNext(r) {
  if (r.seq.closed) return 'Closed: nothing to do';
  if (!r.status?.stage) return 'Plan your reply, then record the stage';
  if (!r.status.allowedNext.length) return 'Closed';
  return `Next can be: ${r.status.allowedNext.map(stageWords).join(', ').toLowerCase()}`;
}

export async function pageConversations(ctx) {
  const rows = conversationRows(ctx);
  const waiting = awaitingResponse(rows).length;
  const lead = !rows.length ? ['No lender has replied yet.', 'Nothing here until a reply is recorded: run the mailbox sync at the command line, or record a reply you received.']
    : waiting ? [`${rows.length} conversation(s); ${waiting} still need your reply or a stage.`, 'Open the newest one and preview the coaching card.']
      : [`${rows.length} conversation(s); each has a stage recorded.`, 'Open one to record the next stage when it moves.'];
  const body = rows.map((r) => `<tr><th scope="row">${link(`/conversations/${r.account.id}`, r.account.name ?? r.account.id)}</th><td>${esc(r.seq.reply ?? 'Not recorded')}</td>
    <td>${esc(r.status?.stage ? stageWords(r.status.stage) : 'No stage yet')}</td><td>${esc(r.status?.daysAtStage ?? '')}</td><td>${esc(rowNext(r))}</td></tr>`);
  return {
    title: 'Conversations', tab: 'conversations',
    html: `<h1>Conversations</h1>${answer(lead[0], lead[1])}
      ${card('Accounts with a reply', table(['Account', 'Replied on', 'Stage', 'Days at this stage', 'What next'], body, 'No replies yet. After any reply the automated sequence for that account is over; the conversation appears here.', 'Conversations, newest reply first'), { count: rows.length })}`,
  };
}

function planForm(ctx, account, seq) {
  const playbook = conversationPlaybook(ctx);
  if (!playbook.ok) return notice(`The conversation playbook could not be read: ${playbook.error}`);
  const objections = playbook.value.entries.filter((e) => e.kind === 'objection');
  const senders = sendersOf(ctx).filter((s) => isObj(s) && isSafeId(s.id));
  const categories = CATEGORIES.map((c) => `<option value="${c}"${c === 'interested' ? ' selected' : ''}>${esc(CATEGORY_WORDS[c] ?? humanize(c))}</option>`).join('');
  return `<p class="muted">Say what kind of reply it was. The card tells you what it likely means, what to do, and suggests wording for your own reply. A preview stores nothing. What you paste from their message is read to sort it and is never stored.</p>
    <form class="grid" data-api="/api/conversation-preview" data-out="card-out">${hidden('accountId', account.id)}
      ${field('What kind of reply was it', `<select name="category" required>${categories}</select>`)}
      ${field('Date of their reply', `<input name="replyDate" type="date" required value="${esc(seq.reply ?? ctx.asOfDate)}">`)}
      ${field('What they said, if you already know (optional)', `<select name="objection"><option value="">(let the playbook sort it)</option>${objections.map((e) => `<option value="${esc(e.id)}">${esc(e.label ?? humanize(e.id))}</option>`).join('')}</select>`)}
      ${field('Who will reply', senders.length ? `<select name="senderId">${senders.map((s) => `<option value="${esc(s.id)}">${esc(s.name ?? s.id)}</option>`).join('')}</select>` : '<select name="senderId" disabled><option value="">No sender is set up</option></select>')}
      ${field('Return date, for an out-of-office reply (optional)', date('returnDate'))}
      <label class="wide"><span>Their words, to sort the reply (optional; never stored)</span><textarea name="snippet" rows="3" maxlength="${MAX_SNIPPET_CHARS}"></textarea></label>
      ${nameField('Your name (needed only to save the card)', { required: false })}
      <div class="actions"><button type="submit">Preview the coaching card</button><button type="submit" class="secondary" data-api="/api/conversation-card-save">Save this card to the data folder</button></div></form>${resultBox('card-out')}`;
}

function stageForm(account, status) {
  if (!status) return empty('The stage log could not be read.');
  if (!status.allowedNext.length) return empty('This conversation is closed. A new approach is a new conversation and your own decision.');
  return actionForm({ api: '/api/conversation-stage', out: 'stage-out', submit: 'Record the stage', cls: 'stack', body: `${hidden('accountId', account.id)}
    ${field('The stage it has reached', `<select name="stage" required><option value="">(choose)</option>${status.allowedNext.map((s) => `<option value="${esc(s)}">${esc(stageWords(s))}</option>`).join('')}</select>`)}
    ${field('The date it happened (default: today)', date('date'))}${nameField('Your name (the principal recording it)')}` });
}

export async function pageConversation(ctx, req) {
  const id = req.params[0];
  const account = isSafeId(id) ? attempt(() => loadAccount(ctx, id)).value : null;
  if (!account) return notFoundPage('conversations', 'No account by that name.', '/conversations', 'Back to all conversations');
  const touches = attempt(() => readTouches(ctx)).value ?? [];
  const seq = sequenceState(account.id, touches, houseConfig(ctx));
  const status = conversationStatus(ctx, account.id);
  const name = account.name ?? account.id;
  const cards = listSavedCards(ctx, account.id);
  const lead = seq.closed ? ['This account is closed to outreach.', 'Nothing. No reply is drafted for it.']
    : !seq.reply && !status?.stage ? ['No reply from this lender is on record.', 'Record the reply at the command line first; then the coaching card can be planned.']
      : !status?.stage ? [`${name} replied on ${seq.reply}; no stage is recorded yet.`, 'Preview the coaching card, send your own reply, then record the stage.']
        : [`${stageWords(status.stage)} since ${status.since} (${status.daysAtStage} day(s)).`, status.allowedNext.length ? 'Record the next stage when it happens.' : 'Nothing: the conversation is closed.'];
  const history = (status?.history ?? []).slice().reverse().map((h) => ({ at: h.recordedAt ?? h.date, who: h.by, text: `Stage recorded: ${stageWords(h.stage)}`, detail: `Dated ${h.date}` }));
  const saved = cards.slice().reverse().map((c) => `<tr><th scope="row">${esc(c.file)}</th><td>${esc(CATEGORY_WORDS[c.category] ?? humanize(c.category))}</td><td>${esc(ACTION_WORDS[c.action] ?? humanize(c.action))}</td><td>${esc(c.revisitOn ?? '')}</td></tr>`);
  return {
    title: `Conversation with ${name}`, tab: 'conversations', breadcrumb: [['Conversations', '/conversations'], [String(name), null]],
    html: `${highlights({ object: 'Conversation', name: `Conversation with ${name}`, pairs: [
      ['Replied on', seq.reply ?? 'Not recorded'], ['Stage', status?.stage ? stageWords(status.stage) : 'No stage yet'], ['Days at this stage', status?.daysAtStage ?? ''],
      ['Account', { html: link(`/accounts/${account.id}`, name) }],
    ] })}${pathBar(conversationPath(status ?? { stage: null }), 'Conversation stage')}${answer(lead[0], lead[1])}
      <div class="record"><div>
        ${card('Coaching card', planForm(ctx, account, seq))}
        ${card('Saved cards', table(['Saved as', 'Reply sorted as', 'What the card said to do', 'Come back on'], saved, 'No card has been saved for this conversation.', 'Cards saved to the data folder'), { count: cards.length })}
        ${card('Stage history', timeline(history, 'No stage has been recorded yet.'))}
      </div><aside class="card agent-panel" aria-label="Record the stage"><h2>Record where it stands</h2>
        <p class="muted">You record each stage after it has happened. Nothing is worked out from your mail.</p>${stageForm(account, status)}</aside></div>`,
  };
}
