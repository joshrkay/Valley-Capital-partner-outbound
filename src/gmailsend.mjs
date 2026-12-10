// Sending ONE approved email through the Gmail API, as the signed-in principal who presses Send. Nothing here sends by itself: no batch, no
// schedule, no worker job, no retry that could deliver a message twice. This file is the only place in the engine that names Gmail's
// delivery endpoint (src/mailbox.mjs never does; test/mailbox.test.mjs checks that).
//
// SHIPS SWITCHED OFF. config.json `sending.enabled` is false; with it false every path here refuses first, before any token is asked for
// and before any network call. Only the owner turns it on, by a reviewed change. The kill switch overrides it. Approving a draft is a
// separate step that never sends.
//
// The order, each step refusing with a fixed plain reason (a code and a sentence; never a token, an address, or any of the message):
//   CLAIM  one unit of work, retries: 0. It loads everything the checks read, runs EVERY check, and only then writes the "sending" marker on
//          the draft. The documents it read and that it writes back unchanged (the account, senders.json, suppression.json) are rewritten in
//          the same plan, so a concurrent change to any of them makes the platform refuse the claim (a version check). A second press finds
//          the marker, or loses the version check, and refuses.
//   SEND   outside any unit of work: one POST, with a token from the injected getAccessToken(principal). Never repeated.
//   RECORD a second unit of work that may retry on a conflict (it cannot send anything), so a real send is always recorded: the touch
//          (through recordObservedSend, with Gmail's message and thread ids) and the draft marked sent.
//   A definite refusal (a 4xx) releases the claim with a failure code. An unknown outcome (a timeout, a dropped connection, a 5xx) KEEPS
//   the claim, marks it send_unknown, and tells the principal to look in their Sent folder. resolveSend settles a stuck draft by a person's word.
// KNOWN LIMIT: the daily cap counts recorded touches, so two DIFFERENT drafts pressed in the same instant could both pass it. The touches
// log is append-only and cannot be version-checked. The kill switch and every per-account rule still apply to each.
// This connection can only send (scope gmail.send); the tool never reads the mailbox with it.
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { readJson, writeJson, audit } from './store.mjs';
import { loadContext, recordObservedSend, touchFromAccount } from './guard.mjs';
import { recheckDraft, draftPath, textHash, SEND_STATES } from './draft.mjs';
import { sendLoads } from './uow.mjs';
import { emailSyntaxOk } from './accounts.mjs';

// The POST's own timeout (on a timeout the outcome is UNKNOWN), and the margin resolveSend adds before it will settle a draft left in "sending".
export const SEND_TIMEOUT_MS = 30000;
export const RESOLVE_MARGIN_MS = 30000;
// A caller's timeout is capped here. The claim stamps a DEADLINE (when the write is built, after the token is in hand, plus the timeout used)
// and the POST aborts at that deadline; if less than MIN_POST_WINDOW_MS is left once the claim has committed, nothing is posted.
export const MAX_SEND_TIMEOUT_MS = 60000;
export const MIN_POST_WINDOW_MS = 5000;
export const SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
const lower = (v) => String(v ?? '').trim().toLowerCase();
const refuse = (code, reason) => ({ ok: false, code, reason });

// THE SWITCH, read in one place. Anything but the boolean true is off.
export const sendingEnabled = (config) => config?.sending?.enabled === true;
// Whether sending is allowed, and why not, by the rules the send gate applies (gate() below): the sending switch (config.json sending.enabled, true only when it is the
// boolean true), then the kill switch (config.json killSwitch, a KILL file or document, or OUTBOUND_KILL=1). The pages that say whether sending is allowed (the status
// line, the approve message, the Send button) read THIS function, so they cannot say "allowed" when the engine would refuse. `killFile`: a KILL file in the data folder,
// or the KILL document on the platform. It does not change the engine's own refusal.
export function sendDecision({ config, killFile = false, env = process.env } = {}) {
  const kill = { config: !!config?.killSwitch, file: !!killFile, env: env?.OUTBOUND_KILL === '1' };
  const on = sendingEnabled(config);
  const killed = kill.config || kill.file || kill.env;
  return { on, killed, kill, allowed: on && !killed, code: !on ? 'SENDING_OFF' : killed ? 'KILL_SWITCH' : null };
}

// The one sender whose mailbox is the principal's sign-in address (case-insensitive), or null when there is none or more than one.
export function senderForPrincipal(senders, principal) {
  const mine = lower(principal?.email);
  if (!mine) return null;
  const hits = (senders ?? []).filter((s) => lower(s?.mailbox) === mine);
  return hits.length === 1 ? hits[0] : null;
}

// ---- The message -------------------------------------------------------------------------------------------------------------------
const CONTROL = /[\u0000-\u001f\u007f\u0080-\u009f\u2028\u2029]/;   // CR, LF and every other control character
const ADDRESS_BAD = /[\s<>(),;:"\\[\]]/;
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const b64url = (s) => Buffer.from(s, 'utf8').toString('base64url');

function headerAddress(addr, what) {
  const a = String(addr ?? '').trim();
  if (!a || CONTROL.test(a) || ADDRESS_BAD.test(a) || !emailSyntaxOk(a)) throw Object.assign(new Error(`The ${what} address cannot be used in a message header.`), { invalid: true });
  return a;
}
function encodeSubject(subject) {
  if (!String(subject ?? '').trim() || CONTROL.test(subject) || /\p{Cf}/u.test(subject)) throw Object.assign(new Error('The subject is blank or holds a control or invisible formatting character.'), { invalid: true, subject: true });
  if (/^[\x20-\x7e]+$/.test(subject)) return subject;
  const cps = [...subject];
  const words = [];
  for (let i = 0; i < cps.length; i += 10) words.push(`=?UTF-8?B?${b64(cps.slice(i, i + 10).join(''))}?=`);   // 10 characters a word stays under 75 bytes
  return words.join('\r\n ');
}

// text: the approved draft text, "Subject: ...\n\n<body>". The body sent is exactly what follows that first blank line.
export function splitDraftText(text) {
  const t = String(text ?? '');
  const m = t.match(/^Subject: ([^\n]*)\n\n([\s\S]+)$/);
  if (!m) throw Object.assign(new Error('The draft text has no "Subject:" line followed by a body.'), { invalid: true });
  return { subject: m[1], body: m[2] };
}

// One RFC 5322 message: UTF-8, plain text, From the sender's mailbox, To the one recipient. No Cc, no Bcc, no attachment, no tracking, no link
// rewriting. A control character in the subject, an address or the body (a line break is allowed in the body only) is refused.
export function buildRaw({ from, to, text }) {
  const { subject, body } = splitDraftText(text);
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u0080-\u009f\u2028\u2029]/.test(body) || /\r/.test(body)) throw Object.assign(new Error('The body holds a control character.'), { invalid: true });
  const wrapped = b64(body).replace(/(.{76})/g, '$1\r\n');
  const msg = [`From: ${headerAddress(from, 'sender')}`, `To: ${headerAddress(to, 'recipient')}`, `Subject: ${encodeSubject(subject)}`, 'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrapped].join('\r\n');
  return b64url(msg);
}

// ---- The checks --------------------------------------------------------------------------------------------------------------------
const TAIL_CODES = new Set(['OPTOUT_MISPLACED', 'OPTOUT_MISSING', 'OPTOUT_NOT_CONFIGURED', 'POSTAL_ADDRESS_MISSING']);
const stateReason = {
  sending: refuse('ALREADY_SENDING', 'This draft is being sent already. Wait, then look in your Sent folder. It will not be sent a second time.'),
  send_unknown: refuse('SEND_UNKNOWN', 'It is not known whether this draft went out. Look in your Sent folder, then say what happened. It will not be sent again until then.'),
  sent: refuse('ALREADY_SENT', 'This draft was already sent.'),
};

// Runs inside the claim's unit of work. Returns a refusal, or { sender, token, rec, account, ctx }.
async function gate({ dir, rules, id, step, principal, getAccessToken, now, env }) {
  if (!sendingEnabled(rules.config)) return refuse('SENDING_OFF', 'Sending is switched off. Nothing sends until the owner turns it on.');
  const ctx = loadContext({ dir, config: rules.config, env });
  if (rules.config.killSwitch || ctx.kill) return refuse('KILL_SWITCH', 'The kill switch is on. Nothing sends until it is turned off.');
  const file = `${draftPath(dir, id, step, 'email')}.json`;
  const rec = readJson(file, null);
  if (!rec) return refuse('NO_DRAFT', 'There is no such email draft.');
  if (rec.channel !== 'email') return refuse('NOT_EMAIL', 'Only an email draft can be sent here.');
  if (stateReason[rec.status]) return stateReason[rec.status];
  if (rec.status !== 'approved' || !rec.approvedBy) return refuse('NOT_APPROVED', 'This draft is not approved. Approve it first.');
  if (rec.gmail?.draftId) return refuse('ALREADY_IN_GMAIL', 'This draft is already in Gmail as a draft; send it from Gmail. It is not sent from here, so it cannot go out twice.');
  const account = readJson(join(dir, 'accounts', `${id}.json`), null);
  if (!account) return refuse('NO_ACCOUNT', 'The account for this draft is gone.');
  const mine = senderForPrincipal(ctx.senders, principal);
  if (!mine) return refuse('NO_SENDER_FOR_YOU', 'No sender in senders.json has your sign-in address as its mailbox, so you cannot send as anyone.');
  if (mine.id !== rec.sender) return refuse('NOT_YOUR_DRAFT', 'This draft belongs to another sender. A principal sends only as themselves.');
  if (!rec.recipient || !rec.textHash) return refuse('NOT_SNAPSHOT', 'This draft was approved before the recipient and text were recorded at approval. Approve it again.');
  if (!rec.draftedFor) return refuse('DRAFTED_FOR_MISSING', 'This draft does not record who it was written for. Draft it again.');
  if (lower(rec.draftedFor) !== lower(rec.recipient)) return refuse('CONTACT_CHANGED', 'The contact changed after this was drafted. Draft it again.');
  if (lower(account.person?.email) !== lower(rec.recipient)) return refuse('ADDRESS_CHANGED', 'The contact\'s address changed after this draft was approved. Approve it again.');
  if (textHash(rec.text) !== rec.textHash) return refuse('TEXT_CHANGED', 'The text changed after this draft was approved. Approve it again.');
  const errors = recheckDraft({ dir, account, rec, ctx, rules, date: now.toISOString() });
  const hard = errors.filter((e) => !TAIL_CODES.has(e.code));
  if (hard.length) return { ...refuse('CHECKS_FAILED', `The draft no longer passes the checks: ${[...new Set(hard.map((e) => e.code))].join(', ')}.`), codes: hard.map((e) => e.code) };
  if (errors.length) return refuse('OPTOUT_OR_ADDRESS', 'The email lacks the fixed opt-out sentence or the sender\'s postal address. Draft it again and approve it again.');
  let token;
  try { token = await getAccessToken({ email: principal.email, name: principal.name }); } catch { token = null; }
  if (!token?.accessToken || !token?.mailbox) return refuse('NO_CONNECTION', 'Your Gmail connection is missing or no longer valid. Connect again on the Mail page.');
  if (lower(token.mailbox) !== lower(mine.mailbox)) return refuse('MAILBOX_MISMATCH', 'The connected Gmail is not the sender\'s mailbox. Connect the right account.');
  let raw;
  try { raw = buildRaw({ from: mine.mailbox, to: rec.recipient, text: rec.text }); } catch (e) { if (e?.subject) return refuse('SUBJECT_INVALID', 'The subject is blank or holds an invisible formatting character. Draft it again.'); return refuse('MESSAGE_INVALID', 'The message cannot be built safely (a control character in the subject, an address or the body).'); }
  return { file, rec, account, ctx, sender: mine, token: token.accessToken, raw };
}

// Rewrites, unchanged, the documents the checks read, so the platform's version check covers them too. (A missing document, the touch
// log and the KILL document cannot be version-checked this way.)
function pin(dir, id) {
  for (const rel of [`accounts/${id}.json`, 'senders.json', 'suppression.json']) {
    const body = readJson(join(dir, rel), null);
    if (body !== null) writeJson(join(dir, rel), body);
    else if (rel === 'suppression.json') writeJson(join(dir, rel), { entries: [] });   // absent: creating it is an insert, so a first entry made meanwhile is a unique violation, a conflict
  }
}

// ---- Send --------------------------------------------------------------------------------------------------------------------------
// client: the platform client (unitOfWork). principal: { email, name }, the signed-in principal. getAccessToken(principal) resolves
// { accessToken, mailbox } and is the only way a token reaches this file (phase B2 builds the real one; tests inject a fake).
export async function sendDraft({ client, id, step, principal, rules, getAccessToken, fetchImpl = fetch, now = new Date(), env = process.env, timeoutMs = SEND_TIMEOUT_MS, clock = () => new Date() }) {
  if (!sendingEnabled(rules?.config)) return refuse('SENDING_OFF', 'Sending is switched off. Nothing sends until the owner turns it on.');   // before anything else
  const timeout = Math.min(Math.max(Number(timeoutMs) || SEND_TIMEOUT_MS, 1), MAX_SEND_TIMEOUT_MS);
  let claim;
  try {
    const loads = sendLoads(id);
    const stepNo = Number(step);
    const { result } = await client.unitOfWork(loads, async (dir) => {
      const g = await gate({ dir, rules, id, step: stepNo, principal, getAccessToken, now, env });
      if (g.ok === false) { audit(dir, { type: 'send_refused', accountId: id, step: stepNo, code: g.code }); return g; }
      const claimId = randomBytes(12).toString('hex');
      g.rec.status = 'sending';
      // The deadline is stamped NOW, after the checks and the token: the POST aborts at it, and nobody settles the draft before it has passed.
      const stamp = clock();
      const deadline = new Date(stamp.getTime() + timeout).toISOString();
      g.rec.send = { state: 'sending', by: String(principal.name ?? ''), at: now.toISOString(), deadline, claimId };
      writeJson(g.file, g.rec);
      pin(dir, id);
      audit(dir, { type: 'send_claimed', accountId: id, channel: 'email', step: stepNo, sender: g.rec.sender });
      return { claimId, token: g.token, raw: g.raw, step: stepNo, deadline };
    }, { retries: 0 });
    claim = result;
  } catch (e) {
    if (e?.name === 'ConflictError') return refuse('CLAIM_LOST', 'Something changed while you pressed Send (or someone else pressed it). Nothing was sent. Look at the draft and try again.');
    return refuse('CLAIM_FAILED', 'Nothing was sent: the send could not be claimed. Try again.');
  }
  if (claim.ok === false) return claim;

  // The only network call. Never repeated, whatever it answers.
  const file = (dir) => `${draftPath(dir, id, claim.step, 'email')}.json`;
  const left = Date.parse(claim.deadline) - clock().getTime();
  let out;
  if (!(left >= MIN_POST_WINDOW_MS)) out = { kind: 'toolate' };   // too little time left to post safely: nothing is posted
  else out = await post({ fetchImpl, token: claim.token, raw: claim.raw, timeoutMs: left });   // aborts at the stored deadline
  claim.token = null; claim.raw = null;

  if (out.kind === 'sent') {
    let wrote = false;
    try {
      const { result } = await client.unitOfWork(sendLoads(id), (dir) => {
        const rec = readJson(file(dir), null);
        // Only a draft still in "sending" under THIS claim is recorded. Anything else (settled by hand, deleted) leaves nothing written.
        if (!rec || rec.status !== 'sending' || rec.send?.claimId !== claim.claimId) return { wrote: false };
        const account = readJson(join(dir, 'accounts', `${id}.json`), null);
        if (!account) return { wrote: false };
        const ctx = loadContext({ dir, config: rules.config, env });
        recordObservedSend(dir, touchFromAccount(account, { channel: 'email', step: rec.step, date: now.toISOString(), sender: rec.sender, text: rec.text }), ctx, { by: principal.name, gmail: { messageId: out.messageId, threadId: out.threadId } });
        rec.status = 'sent';
        rec.send = { ...rec.send, state: 'sent', sentAt: now.toISOString(), messageId: out.messageId, threadId: out.threadId };
        writeJson(file(dir), rec);
        audit(dir, { type: 'sent', accountId: id, channel: 'email', step: rec.step, sender: rec.sender, by: principal.name });
        return { wrote: true };
      }, { retries: 5 });   // may retry: it sends nothing, and a real send must be recorded
      wrote = result?.wrote === true;
    } catch {
      return { ok: true, sent: true, recorded: false, code: 'RECORD_FAILED', messageId: out.messageId, reason: 'The message WAS sent, but recording it failed. Do not press Send again: the draft stays marked "sending". Record the send by hand and settle the draft as sent.' };
    }
    if (!wrote) return { ok: true, sent: true, recorded: false, code: 'NOT_RECORDED', messageId: out.messageId, reason: 'The message went out, but it was not recorded: the draft changed while it was sending (it was settled by hand or removed). Do not press Send again. Check the touch log and record the send by hand if it is missing.' };
    return { ok: true, sent: true, recorded: true, messageId: out.messageId, threadId: out.threadId };
  }

  // Returns true only when the write that settles the claim went through. A failed write leaves the draft marked "sending".
  const settle = async (mutate) => {
    try {
      await client.unitOfWork(sendLoads(id), (dir) => {
        const rec = readJson(file(dir), null);
        if (!rec || rec.status !== 'sending' || rec.send?.claimId !== claim.claimId) return;
        mutate(rec);
        writeJson(file(dir), rec);
        audit(dir, { type: out.kind === 'refused' || out.kind === 'toolate' ? 'send_released' : 'send_unknown', accountId: id, channel: 'email', step: rec.step, code: out.code });
      }, { retries: 5 });
      return true;
    } catch { return false; /* the claim stays: the draft cannot be sent again */ }
  };
  // The release write failed: nothing was sent, but the draft still shows "sending" and nobody can press Send on it. Say so, with its own
  // code, and never claim it was released. It can be settled by hand once its deadline and the margin have passed.
  const notReleased = (cause) => ({ ...refuse('RELEASE_FAILED', 'Nothing was sent, but the draft could not be put back and still shows "sending". Wait a couple of minutes, then settle it as not sent.'), released: false, cause });
  if (out.kind === 'toolate') {
    const released = await settle((rec) => { rec.status = 'approved'; delete rec.send; rec.sendFailure = { code: 'TOO_SLOW', at: now.toISOString() }; });
    if (!released) return notReleased('TOO_SLOW');
    return { ...refuse('TOO_SLOW', 'Sending took too long to start. Press Send again.'), released: true };
  }
  if (out.kind === 'refused') {
    const released = await settle((rec) => { rec.status = 'approved'; delete rec.send; rec.sendFailure = { code: out.code, at: now.toISOString() }; });
    if (!released) return notReleased(out.code);
    return { ...refuse(out.code, 'Gmail refused the message, so it was not sent. The draft is approved again; check your Gmail connection, then press Send once more.'), released: true };
  }
  await settle((rec) => { rec.status = 'send_unknown'; rec.send = { ...rec.send, state: 'unknown', code: out.code }; });
  return { ...refuse(out.code, 'It is not known whether the message went out. Look in your Gmail Sent folder before doing anything else. The draft is held and will not be sent again.'), unknown: true };
}

async function post({ fetchImpl, token, raw, timeoutMs }) {
  try {
    const res = await fetchImpl(SEND_URL, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ raw }), signal: AbortSignal.timeout(timeoutMs) });
    if (res.status >= 200 && res.status < 300) {
      let j = {};
      try { j = await res.json(); } catch { /* sent all the same */ }
      return { kind: 'sent', messageId: String(j?.id ?? ''), threadId: String(j?.threadId ?? '') };
    }
    if (res.status >= 400 && res.status < 500 && res.status !== 408) return { kind: 'refused', code: `GMAIL_${res.status}` };
    return { kind: 'unknown', code: `GMAIL_${res.status}` };
  } catch { return { kind: 'unknown', code: 'NO_ANSWER' }; }
}

// ---- Recovery ----------------------------------------------------------------------------------------------------------------------
// A draft stuck in "sending" or "send_unknown". Only its own sender may settle it, by their word: "sent" records the touch (no Gmail ids)
// and marks it sent; "not_sent" releases the claim back to approved. Sends nothing, needs no switch, and may retry on a conflict.
export async function resolveSend({ client, draft, outcome, principal, rules, now = new Date(), env = process.env }) {
  if (!['sent', 'not_sent'].includes(outcome)) return refuse('BAD_OUTCOME', 'Say "sent" or "not_sent".');
  const { account: id, step } = draft ?? {};
  try {
    const { result } = await client.unitOfWork(sendLoads(id), (dir) => {
      const file = `${draftPath(dir, id, Number(step), 'email')}.json`;
      const rec = readJson(file, null);
      if (!rec || rec.channel !== 'email') return refuse('NO_DRAFT', 'There is no such email draft.');
      if (rec.status !== 'sending' && rec.status !== 'send_unknown') return refuse('NOT_STUCK', 'This draft is not waiting on a send.');
      const ctx = loadContext({ dir, config: rules.config, env });
      const mine = senderForPrincipal(ctx.senders, principal);
      if (!mine || mine.id !== rec.sender) return refuse('NOT_YOUR_DRAFT', 'Only the draft\'s own sender can settle it.');
      // A send that may still be running is not settled by hand: that could release it for a second press. Its POST cannot outlive the
      // deadline the claim stamped. A deadline that is missing, not a date, or further off than the longest timeout plus the margin cannot be
      // trusted to end, so such a draft is never stuck: it can be settled at once.
      const deadline = Date.parse(rec.send?.deadline ?? '');
      const trusted = Number.isFinite(deadline) && deadline <= now.getTime() + MAX_SEND_TIMEOUT_MS + RESOLVE_MARGIN_MS;
      if (rec.status === 'sending' && trusted && now.getTime() < deadline + RESOLVE_MARGIN_MS) return refuse('IN_PROGRESS', 'This send is still in progress. Try again in a minute.');
      if (outcome === 'sent') {
        const account = readJson(join(dir, 'accounts', `${id}.json`), null);
        if (!account) return refuse('NO_ACCOUNT', 'The account for this draft is gone.');
        recordObservedSend(dir, touchFromAccount(account, { channel: 'email', step: rec.step, date: now.toISOString(), sender: rec.sender, text: rec.text }), ctx, { by: principal.name });
        rec.status = 'sent';
        rec.send = { ...rec.send, state: 'sent', resolvedBy: String(principal.name ?? ''), resolvedAt: now.toISOString(), sentAt: rec.send?.sentAt ?? now.toISOString() };
      } else {
        rec.status = 'approved';
        delete rec.send;
        rec.sendFailure = { code: 'RELEASED_BY_PRINCIPAL', at: now.toISOString() };
      }
      writeJson(file, rec);
      audit(dir, { type: 'send_resolved', accountId: id, channel: 'email', step: rec.step, outcome, by: principal.name });
      return { ok: true, status: rec.status };
    }, { retries: 5 });
    return result;
  } catch { return refuse('RESOLVE_FAILED', 'Nothing was changed: the draft could not be settled. Try again.'); }
}

export { SEND_STATES };
