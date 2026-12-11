// Deal Desk console — Accounts: the lenders a principal chose to work (docs/console.md). List view and record page.
// READ-ONLY by design: this object has no action at all. Approving a draft, creating the Gmail draft, sending and recording a touch
// each stay at the command line under a principal's own name; the record shows the exact commands instead of a button.
import { contactStatus } from '../accounts.mjs';
import { loadRules } from '../rules.mjs';
import { STAGES, TERMINAL_STAGES, threadStatus } from '../conversation-stages.mjs';
import { listAccounts, loadAccount, readTouches, listDrafts, attempt, humanize, isSafeId } from './data.mjs';
import { esc, table, badge, answer, card, empty, highlights, pathBar, tabset, timeline, fieldList, commands, link } from './parts.mjs';
import { notFoundPage } from './layout.mjs';

const CLI = 'npm run outbound --';
const CLOSING = Object.freeze(['opt_out', 'bounce']);
const CHANNEL_WORDS = Object.freeze({ letter: 'Letter', email: 'Email', linkedin_note: 'LinkedIn note', call: 'Call' });
const EVENT_WORDS = Object.freeze({ reply: 'They replied', opt_out: 'They opted out', bounce: 'The email bounced', meeting: 'A meeting was recorded', handoff: 'Handed off to a principal' });
const DRAFT_WORDS = Object.freeze({
  draft: ['Written; waiting for your approval', 'hot'], blocked: ['Blocked: needs fixing before it can be approved', 'hot'], approved: ['Approved; not sent yet', 'good'],
  sending: ['Being sent', 'neutral'], send_unknown: ['Sent or not: unconfirmed, check your mailbox', 'hot'], sent: ['Sent', 'neutral'],
});
const EMAIL_WORDS = Object.freeze({ verified: 'Email verified', unverified: 'Email not verified', none: 'No email on file' });
const STAGE_WORDS = Object.freeze({ replied: 'Replied', nda_sent: 'NDA sent', nda_signed: 'NDA signed', data_room_open: 'Data room open', documents_received: 'Documents received', stalled: 'Gone quiet', declined: 'Declined' });
export const stageWords = (stage) => STAGE_WORDS[stage] ?? humanize(stage);
const PROGRESS = Object.freeze(STAGES.filter((s) => !TERMINAL_STAGES.includes(s)));

export const houseConfig = (ctx) => ctx.reference('rules', () => loadRules(ctx.root)).value?.config ?? {};

// ---- What the stored records say, in words -------------------------------------------------------------------------------------------

export function contactWords(account, ctx) {
  const r = attempt(() => contactStatus(account, { config: houseConfig(ctx), now: ctx.now() }));
  if (!r.ok) return 'Contact status could not be worked out';
  const email = EMAIL_WORDS[r.value.email.state] ?? `Email: ${humanize(r.value.email.state).toLowerCase()}`;
  return `${email}; role ${r.value.role.confirmed ? 'confirmed' : 'not confirmed'}`;
}

// Where the automated sequence stands. After any reply it is over: a follow-up is a principal's own message.
export function sequenceState(accountId, touches, config) {
  const mine = touches.filter((t) => t.accountId === accountId);
  const sent = mine.filter((t) => t.type === 'touch');
  const closed = mine.find((t) => CLOSING.includes(t.type));
  const stop = mine.find((t) => (config.stopEvents ?? []).includes(t.type));
  const steps = Array.isArray(config.sequence) ? config.sequence : [];
  const next = steps[sent.length] ?? null;
  const last = mine.map((t) => t.date).filter((d) => typeof d === 'string').sort().at(-1) ?? null;
  const reply = mine.filter((t) => t.type === 'reply').map((t) => t.date).sort().at(-1) ?? null;
  const words = closed ? `Closed: ${EVENT_WORDS[closed.type].toLowerCase()} on ${closed.date}`
    : stop ? `Over: ${EVENT_WORDS[stop.type].toLowerCase()} on ${stop.date}`
      : !sent.length ? 'Not started'
        : next ? `${sent.length} of ${steps.length} sent; next is the ${(CHANNEL_WORDS[next.channel] ?? humanize(next.channel)).toLowerCase()}`
          : 'Every step has been sent';
  return { words, sent: sent.length, closed: !!closed, over: !!stop || !!closed, next, last, reply, events: mine };
}

// The conversation's stage Path from the principal-recorded stages (src/conversation-stages.mjs).
export function conversationPath(status) {
  if (!status.stage) return [];
  const reached = new Set(status.history.map((h) => h.stage));
  const at = PROGRESS.indexOf(status.furthest);
  const ended = TERMINAL_STAGES.includes(status.stage);
  const steps = PROGRESS.map((id, i) => ({ id, label: stageWords(id), status: i < at ? (reached.has(id) ? 'done' : 'skipped') : i === at ? (ended ? 'held' : 'current') : 'upcoming' }));
  return ended ? [...steps, { id: status.stage, label: stageWords(status.stage), status: 'current' }] : steps;
}

export const conversationStatus = (ctx, accountId) => attempt(() => threadStatus({ dir: ctx.dir, accountId, asOfDate: ctx.asOfDate })).value;

// ---- List ---------------------------------------------------------------------------------------------------------------------------------

export async function pageAccounts(ctx) {
  const { accounts, problems } = listAccounts(ctx);
  const touches = attempt(() => readTouches(ctx)).value ?? [];
  const config = houseConfig(ctx);
  const rows = accounts.map((a) => {
    const seq = sequenceState(a.id, touches, config);
    return { a, seq, html: `<tr><th scope="row">${link(`/accounts/${a.id}`, a.name ?? a.id)}</th><td>${esc(humanize(a.audience ?? a.type ?? ''))}</td>
      <td>${esc(a.person?.name ?? 'No person named')}${a.person?.title ? `<div class="muted">${esc(a.person.title)}</div>` : ''}</td>
      <td>${esc(contactWords(a, ctx))}</td><td>${esc(seq.words)}</td><td>${esc(seq.last ?? 'Never')}</td>
      <td>${seq.reply ? link(`/conversations/${a.id}`, `Replied ${seq.reply}`) : '<span class="muted">No reply</span>'}</td></tr>` };
  });
  const replied = rows.filter((r) => r.seq.reply && !r.seq.closed).length;
  const lead = !accounts.length ? ['No accounts yet.', 'An account is created when a lead reaches outreach, or at the command line: npm run outbound -- init.']
    : replied ? [`${accounts.length} account(s); ${replied} have replied.`, 'Open Conversations to plan your reply to each.']
      : [`${accounts.length} account(s); none has a reply waiting.`, 'Open an account to see its next step.'];
  return {
    title: 'Accounts', tab: 'accounts', problems,
    html: `<h1>Accounts</h1>${answer(lead[0], lead[1])}
      ${card('All accounts', table(['Name', 'Kind', 'Person', 'Contact', 'Outreach sequence', 'Last touch', 'Conversation'], rows.map((r) => r.html), 'No accounts yet. They appear here once a lender is being worked.', 'The lenders being worked, with where each stands'), { count: accounts.length })}`,
  };
}

// ---- Record -------------------------------------------------------------------------------------------------------------------------------

function draftRows(drafts) {
  return drafts.map((d) => {
    const [words, tone] = DRAFT_WORDS[d.status] ?? [humanize(d.status), 'neutral'];
    return `<tr><th scope="row">${esc(CHANNEL_WORDS[d.channel] ?? humanize(d.channel))}, step ${esc(d.step)}</th><td>${badge(words, tone)}</td><td>${esc(d.date ?? '')}</td><td>${esc(d.approvedBy ?? 'Not approved')}</td></tr>`;
  });
}

function accountCommands(a, drafts) {
  const open = drafts.find((d) => d.status === 'draft') ?? drafts.find((d) => d.status === 'approved') ?? null;
  // Only a well-formed channel and step from the stored draft go into a command a principal will paste; otherwise the placeholder stays.
  const ch = Object.hasOwn(CHANNEL_WORDS, open?.channel ?? '') ? open.channel : 'CHANNEL';
  const step = Number.isInteger(open?.step) ? open.step : 'N';
  return commands([
    ['Read a draft', `${CLI} draft show --account ${a.id} --channel ${ch} --step ${step}`],
    ['Approve a draft under your name', `${CLI} draft approve --account ${a.id} --channel ${ch} --step ${step} --by NAME`],
    ['Put an approved email in your own mailbox as a draft', `${CLI} mailbox draft --account ${a.id} --step ${step} --by NAME`],
    ['Record a touch after you have sent it yourself', `${CLI} guard record --account ${a.id} --channel ${ch} --step ${step} --sender ID --by NAME`],
    ['See each contact field with its source', `${CLI} account contact --account ${a.id}`],
  ]);
}

function nextStep(a, seq, drafts) {
  if (seq.closed) return ['This account is closed to outreach.', 'Nothing. No message is drafted for it, now or later.'];
  if (seq.reply) return [`${a.name ?? a.id} replied on ${seq.reply}. The automated sequence is over.`, 'Open the conversation and plan your own reply.'];
  if (drafts.some((d) => d.status === 'draft')) return ['A draft is waiting for your approval.', 'Read it and approve it at the command line (the commands are on the right).'];
  if (drafts.some((d) => d.status === 'approved')) return ['A draft is approved and not sent.', 'Put it in your mailbox as a draft, send it yourself, then record the touch (commands on the right).'];
  if (!a.person?.name) return ['No person is named at this lender yet.', 'Name the person and confirm their role at the command line before any draft is written.'];
  return [`Outreach sequence: ${seq.words.toLowerCase()}.`, seq.next ? 'Have the next step drafted at the command line when it is due.' : 'Nothing is due.'];
}

export async function pageAccount(ctx, req) {
  const id = req.params[0];
  const a = isSafeId(id) ? attempt(() => loadAccount(ctx, id)).value : null;
  if (!a) return notFoundPage('accounts', 'No account by that name.', '/accounts', 'Back to all accounts');
  const touches = attempt(() => readTouches(ctx)).value ?? [];
  const seq = sequenceState(a.id, touches, houseConfig(ctx));
  const drafts = listDrafts(ctx, a.id);
  const status = conversationStatus(ctx, a.id);
  const [line, next] = nextStep(a, seq, drafts);
  const activity = seq.events.slice().reverse().map((t) => ({
    at: t.recordedAt ?? t.date, who: t.by ?? t.sender ?? 'Recorded',
    text: t.type === 'touch' ? `${CHANNEL_WORDS[t.channel] ?? humanize(t.channel)} sent (step ${t.step})` : EVENT_WORDS[t.type] ?? humanize(t.type), detail: t.date ? `Dated ${t.date}` : null,
  }));
  const person = fieldList([['Person', a.person?.name ?? 'No person named'], ['Title', a.person?.title], ['Email', a.person?.email], ['Contact status', contactWords(a, ctx)], ['Sectors', (a.sectors ?? []).map(humanize).join(', ')]], 'kv');
  const convo = status?.stage
    ? `${pathBar(conversationPath(status), 'Conversation stage')}<p>${esc(stageWords(status.stage))} since ${esc(status.since)}. ${link(`/conversations/${a.id}`, 'Open the conversation')}</p>`
    : seq.reply ? `<p>They replied on ${esc(seq.reply)} and no stage is recorded yet. ${link(`/conversations/${a.id}`, 'Open the conversation')}</p>` : empty('No reply yet, so there is no conversation.');
  return {
    title: String(a.name ?? a.id), tab: 'accounts', breadcrumb: [['Accounts', '/accounts'], [String(a.name ?? a.id), null]],
    html: `${highlights({ object: 'Account', name: a.name ?? a.id, pairs: [
      ['Kind', humanize(a.audience ?? a.type ?? '')], ['Seat', a.person?.title], ['Contact', contactWords(a, ctx)], ['Outreach sequence', seq.words], ['Last touch', seq.last ?? 'Never'],
    ] })}${answer(line, next)}
      <div class="record"><div>${tabset('account', [
    { id: 'details', label: 'Details', html: `${card('Person and contact', person, { level: 3 })}${card('Conversation', convo, { level: 3 })}` },
    { id: 'related', label: 'Related', html: card('Drafts', table(['Draft', 'Status', 'Dated', 'Approved by'], draftRows(drafts), 'No draft has been written for this account.', 'Drafts and where each stands'), { level: 3, count: drafts.length }) },
    { id: 'activity', label: 'Activity', html: timeline(activity, 'No touch or reply is on record for this account.') },
  ])}</div>
      <aside class="card agent-panel" aria-label="What you do at the command line"><h2>Done by you, at the command line</h2>
      <p class="muted">This console cannot approve a draft, create a mailbox draft, send, or record a touch. Each is a principal's own act:</p>${accountCommands(a, drafts)}</aside></div>`,
  };
}
