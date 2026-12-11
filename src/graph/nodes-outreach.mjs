// The outreach half of the pipeline graph (docs/agent-graph.md): the first-touch draft, the reply a principal reports, the
// coaching card, and the stage a principal records. Nothing here sends a message, approves a draft or reads a mailbox: a draft goes
// to the drafts folder through the linter and the guard, a blocked draft is reported as blocked, and a principal does the rest with
// the existing commands. The only log lines written here are the ones a principal's own answer decided (a reply, an opt-out, a stage).
import { join } from 'node:path';
import { readJson } from '../store.mjs';
import { recordEvent } from '../guard.mjs';
import { writeEngagementDraft } from '../engagement.mjs';
import { writeResponseDraft } from '../conversations.mjs';
import { readStages, recordStage } from '../conversation-stages.mjs';
import { openDataRoom, registerPath } from '../dataroom-register.mjs';
import { CLOSING_CATEGORIES, ROOM_STAGES } from './gates.mjs';

const FIRST_STAGE = 'replied';
const words = (s) => String(s ?? '').replaceAll('_', ' ');
const codeAndMessage = (e) => ({ code: e.code, message: e.message });

function accountOf(dir, accountId) {
  const account = readJson(join(dir, 'accounts', `${accountId}.json`), null);
  if (!account) throw new Error(`There is no account file for "${accountId}". Create the account first; the graph never invents a contact.`);
  return account;
}

// ---- Outreach: the veteran-voice first touch, through the linter and the guard (code, no model) -------------------------------------
export async function outreach(state, t) {
  const chase = state.answers.gate_chase;
  const account = accountOf(t.dir, state.accountId);
  const ctx = t.deps.ctx();
  const r = writeEngagementDraft({
    dir: t.dir, account, lead: state.lead, submarket: chase.submarket ?? state.lead.submarket ?? null, seat: chase.seat ?? null,
    senderId: chase.senderId ?? ctx.senders[0]?.id ?? null, date: t.day, ctx, rules: t.deps.rules(), knowledge: t.deps.knowledge(),
    methods: t.deps.methods, ackRisk: chase.ackRisk === true, now: t.now,
  });
  if (!r.ok) {
    // Refused before a draft existed (no research, the risk screen, the guard, the sequence). Reported as it is.
    return {
      update: { draft: { written: false, status: 'blocked', blockedBy: r.blocked, reasons: [r.message], errors: (r.errors ?? []).map(codeAndMessage), path: null, next: [] } },
      event: 'blocked', summary: `No draft: ${r.message}`,
    };
  }
  const blocked = r.status !== 'draft';
  return {
    update: {
      draft: {
        written: true, status: r.status, blockedBy: blocked ? 'lint' : null, channel: r.channel, step: r.step, seat: r.seat, methodVersion: r.methodVersion,
        reasons: r.errors.map((e) => `${e.code}: ${e.message}`), errors: r.errors.map(codeAndMessage), warnings: r.warnings.length,
        marketLineUsed: r.marketLineUsed, path: r.path, next: r.next,
      },
    },
    event: blocked ? 'blocked' : 'ran',
    summary: blocked
      ? `The ${r.channel} draft for ${account.id} is BLOCKED and was not worked around: ${r.errors.map((e) => e.code).join(', ')}.`
      : `The ${r.channel} draft (step ${r.step}, ${words(r.seat)} seat) is in the drafts folder for ${account.id}. A principal approves and sends it; nothing here does.`,
  };
}

// ---- The reply a principal reported, put on the touch log so the guard and the sequence know (code) ---------------------------------
// An opt-out suppresses the person at once (src/guard.mjs). A reply the mailbox sync already logged is not logged twice.
export async function logReply(state, t) {
  const { reply } = state;
  const account = accountOf(t.dir, state.accountId);
  const ctx = t.deps.ctx();
  const type = CLOSING_CATEGORIES.includes(reply.category) ? reply.category : 'reply';
  const ref = `pipeline:${t.threadId}`;
  const onLog = ctx.touches.some((e) => e.accountId === account.id && e.type === type && (e.ref === ref || String(e.date).slice(0, 10) === reply.date));
  if (!onLog) recordEvent(t.dir, { accountId: account.id, institution: account.name, type, date: reply.date, person: account.person, ref, by: reply.by }, ctx);
  const closing = type !== 'reply';
  return {
    update: { reply: { ...reply, eventType: type, logged: onLog ? 'already_on_log' : 'logged' } },
    summary: closing
      ? `${reply.by} reported ${type === 'opt_out' ? 'an opt-out' : 'a bounce'} from ${account.id}${onLog ? ' (already on the touch log)' : '; it is on the touch log'}. The account is closed to outreach and no response is drafted.`
      : `${reply.by} reported a reply from ${account.id} on ${reply.date}, sorted as ${words(reply.category)}${onLog ? ' (already on the touch log)' : '; it is on the touch log'}. The automated sequence for the account is over.`,
  };
}

// ---- Conversations: a coaching card and a suggested reply for the principal's own mailbox (code in the graph) -----------------------
// The lender's words are never handed to the graph, so the playbook entry is the category's, or the objection the principal named.
export async function conversations(state, t) {
  const { reply } = state;
  const chase = state.answers.gate_chase;
  const account = accountOf(t.dir, state.accountId);
  const ctx = t.deps.ctx();
  const r = writeResponseDraft({
    dir: t.dir, account, now: t.now,
    reply: { category: reply.category, date: reply.date, subject: '', snippet: '', ...(reply.objection ? { objection: reply.objection, objectionSource: 'principal' } : {}), ...(reply.returnDate ? { returnDate: reply.returnDate } : {}) },
    seat: chase.seat ?? null, sector: state.lead.sector ?? null, senderId: chase.senderId ?? ctx.senders[0]?.id ?? null,
    playbook: t.deps.conversationPlaybook(), rules: t.deps.rules(), knowledge: t.deps.knowledge(), ctx, methods: t.deps.methods, lead: state.lead,
  });
  const { card } = r;
  const suggestion = r.status === 'suggestion';
  return {
    update: {
      conversation: {
        action: card.action, entry: card.entry, category: card.category, status: r.status, closed: card.closed === true,
        theySaid: card.theySaid, recommendedAction: card.recommendedAction, nextStep: card.nextStep?.label ?? null, revisitOn: card.revisitOn,
        objection: card.objection, candidates: card.candidates, errors: r.errors.map(codeAndMessage), methodVersion: r.methodVersion,
        proposedVerdict: card.proposedVerdict ? { element: card.proposedVerdict.element, result: card.proposedVerdict.result } : null,
        path: r.path, recordPath: r.recordPath, stage: null,
      },
    },
    event: r.status === 'blocked' ? 'blocked' : 'ran',
    summary: suggestion
      ? `Coaching card written (${words(card.entry)}): a suggested reply for the principal's own mailbox. It is not sent and not put in a mailbox.`
      : r.status === 'blocked'
        ? `Coaching card written (${words(card.entry)}), but the suggested reply is BLOCKED: ${r.errors.map((e) => e.code).join(', ')}.`
        : `Coaching card written (${words(card.entry)}): ${words(card.action)}, no message now${card.revisitOn ? `; revisit on ${card.revisitOn}` : ''}.`,
  };
}

// ---- The stage a principal recorded (code): the stage log, and the data room opened under the deal id they gave ---------------------
export async function logStage(state, t) {
  const answer = state.answers.gate_documents;
  const accountId = state.accountId;
  const history = readStages(t.dir, accountId);
  const date = answer.date ?? t.day;
  // The reply itself is the first stage; it is logged here, on the principal's word, before the stage they chose.
  if (!history.length) recordStage({ dir: t.dir, accountId, stage: FIRST_STAGE, by: answer.by, date: state.reply?.date ?? date, now: t.now });
  const current = readStages(t.dir, accountId).at(-1);
  // A retried step finds its own line already there and does not write it twice.
  if (!(current.stage === answer.stage && current.date === date)) recordStage({ dir: t.dir, accountId, stage: answer.stage, by: answer.by, date, now: t.now });

  const dealId = ROOM_STAGES.includes(answer.stage) ? answer.dealId ?? state.dealId : state.dealId;
  let opened = false;
  if (ROOM_STAGES.includes(answer.stage) && !readJson(registerPath(t.dir, dealId), null)) {
    openDataRoom({ dir: t.dir, dealId, sector: state.lead.sector, metro: state.lead.metro, holderKind: state.lead.holderKind ?? 'bank', assetId: answer.assetId ?? null, by: answer.by, now: t.now });
    opened = true;
  }
  return {
    update: { conversation: { ...(state.conversation ?? {}), stage: answer.stage, stageDate: date }, dealId: dealId ?? null },
    summary: `${answer.by} recorded the stage: ${words(answer.stage)} (${date}).${opened ? ` Data room ${dealId} opened; register the seller's documents with outbound dataroom add.` : dealId && ROOM_STAGES.includes(answer.stage) ? ` Data room ${dealId} was already open.` : ''}`,
  };
}
