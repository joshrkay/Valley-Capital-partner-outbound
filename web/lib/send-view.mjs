// Pure. What a principal reads about sending one approved email, from the codes the send engine returns. Plain words:
// no code names, no addresses, no subject or body. This is the one place a send or settle outcome becomes a sentence.

// The id of a draft's account and its step, validated the way the engine does (store.safeId) BEFORE anything runs, so a bad value is
// refused with a fixed sentence that does not repeat it.
export function draftRef(fd) {
  const id = String(fd.get('id') ?? '');
  const step = String(fd.get('step') ?? '');
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id) || !/^[1-9][0-9]?$/.test(step)) return null;
  return { id, step: Number(step) };
}

export const SWITCHED_OFF = 'Sending is switched off';

// What approving says. Approving never sends; the pointer to the Send button is given only when that button can be pressed.
// `state` is the engine's decision (web/lib/send-ops.mjs sendingState) or, as before, just true or false.
export const approvedWords = (state) => (state === true || state?.allowed === true
  ? 'Approved. Nothing was sent. The sender presses Send under Ready to send on this page.'
  : state?.on === true && state?.killed === true ? 'Approved. Nothing was sent. The kill switch is on.'
    : state?.on === true && state?.unreadable === true ? 'Approved. Nothing was sent. The kill switch could not be checked.'
      : 'Approved. Nothing was sent. Sending is switched off.');
// Why Send is disabled by the sending decision (web/lib/send-ops.mjs sendingState): "switched off" wins, then the kill switch, then a kill switch that could not be read.
// `short` goes on the button's line, `full` is the note above the drafts. With no state given the reason is "switched off".
export function sendingReason(state) {
  if (state?.on === true && state?.killed === true) return { short: 'The kill switch is on', full: 'The kill switch is on. Nothing can be sent until it is turned off.' };
  if (state?.on === true && state?.unreadable === true) return { short: 'The kill switch could not be checked', full: 'The kill switch could not be checked. Nothing can be sent until it can be.' };
  return { short: SWITCHED_OFF, full: `${SWITCHED_OFF}. Nothing can be sent until the owner turns it on.` };
}
export const NOT_CONNECTED_NOTE = 'Connect your Gmail on the Mail page first.';

// The Send button's state. Enabled only when sending is switched on AND the principal's Gmail is connected.
export function sendButtonState({ sendingOn, connection, state = null }) {
  if (sendingOn !== true) return { disabled: true, note: sendingReason(state).short };
  if (connection !== 'CONNECTED') return { disabled: true, note: NOT_CONNECTED_NOTE };
  return { disabled: false, note: '' };
}

export const CONFIRM_SENTENCE = 'This sends one real email now, from your Gmail, to the person named above. It cannot be taken back.';

const REFUSED = Object.freeze({
  SENDING_OFF: 'Sending is switched off. Nothing was sent.',
  KILL_SWITCH: 'The kill switch is on, so nothing was sent.',
  NO_DRAFT: 'There is no such email draft. Nothing was sent.',
  NOT_EMAIL: 'Only an email can be sent here. Nothing was sent.',
  ALREADY_SENDING: 'This email is being sent already. Wait, then look in your Gmail Sent folder. It will not be sent a second time.',
  SEND_UNKNOWN: 'It is not known whether this email went out. Look in your Gmail Sent folder, then say what happened below.',
  ALREADY_SENT: 'This email was already sent.',
  NOT_APPROVED: 'This draft is not approved. Approve it first. Nothing was sent.',
  ALREADY_IN_GMAIL: 'This draft is already in Gmail as a draft. Send it from Gmail. Nothing was sent from here.',
  NO_ACCOUNT: 'The account for this draft is gone. Nothing was sent.',
  NO_SENDER_FOR_YOU: 'Your sign-in address is not the mailbox of a sender, so you cannot send as anyone. Nothing was sent.',
  NOT_YOUR_DRAFT: 'This draft belongs to another sender. You can send only your own. Nothing was sent.',
  NOT_SNAPSHOT: 'This draft was approved before the recipient and text were recorded. Approve it again. Nothing was sent.',
  DRAFTED_FOR_MISSING: 'This draft does not record who it was written for. Draft it again. Nothing was sent.',
  CONTACT_CHANGED: 'The contact changed after this was drafted. Draft it again. Nothing was sent.',
  ADDRESS_CHANGED: 'The contact\'s email address changed after this draft was approved. Approve it again. Nothing was sent.',
  TEXT_CHANGED: 'The text changed after this draft was approved. Approve it again. Nothing was sent.',
  CHECKS_FAILED: 'The draft no longer passes the checks. Draft it again. Nothing was sent.',
  OPTOUT_OR_ADDRESS: 'The email is missing the opt-out sentence or the sender\'s postal address. Draft it again and approve it again. Nothing was sent.',
  NO_CONNECTION: 'Your Gmail connection is missing or no longer valid. Connect again on the Mail page.',
  MAILBOX_MISMATCH: 'The connected Gmail is not this sender\'s mailbox. Connect the right account on the Mail page. Nothing was sent.',
  SUBJECT_INVALID: 'The subject is blank or holds an invisible character. Draft it again. Nothing was sent.',
  MESSAGE_INVALID: 'The message could not be built safely. Draft it again. Nothing was sent.',
  CLAIM_LOST: 'Something changed while you pressed Send, or someone else pressed it. Nothing was sent. Look at the draft and try again.',
  CLAIM_FAILED: 'Nothing was sent: the send could not be started. Try again.',
  TOO_SLOW: 'Sending took too long to start, and nothing went out. Press Send again.',
  RELEASE_FAILED: 'Nothing was sent, but the draft could not be put back and still shows as being sent. Wait two minutes, then say "It was not sent" on this draft.',
});

// What a press of Send answered -> { kind: 'ok' | 'error', text }
export function sendWords(r) {
  if (r?.ok === true && r.sent === true) {
    if (r.recorded === true) return { kind: 'ok', text: 'Sent. One email went out from your Gmail, and it is recorded on the account.' };
    return { kind: 'error', text: 'The email WAS sent, but recording it failed. Do not press Send again. Record the send on the account by hand, then say "It was sent" on this draft.' };
  }
  if (r?.unknown === true) return { kind: 'error', text: 'It is not known whether the email went out. Look in your Gmail Sent folder, then say what happened below. It will not be sent again until you do.' };
  if (r?.released === true && r.code !== 'TOO_SLOW') return { kind: 'error', text: 'Gmail did not send it, and nothing went out. Check your Gmail connection on the Mail page, then press Send again.' };
  return { kind: 'error', text: REFUSED[r?.code] ?? 'Nothing was sent. Something unexpected stopped it.' };
}

const SETTLE = Object.freeze({
  IN_PROGRESS: 'This send may still be running. Wait a minute and try again.',
  NOT_STUCK: 'This draft is not waiting on a send.',
  NO_DRAFT: 'There is no such email draft.',
  NO_ACCOUNT: 'The account for this draft is gone.',
  NOT_YOUR_DRAFT: 'Only the sender of this draft can settle it.',
  BAD_OUTCOME: 'Say whether it was sent or not.',
  RESOLVE_FAILED: 'Nothing was changed: the draft could not be settled. Try again.',
});

export function settleWords(r, outcome) {
  if (r?.ok === true) return { kind: 'ok', text: outcome === 'sent' ? 'Marked as sent, and recorded on the account.' : 'Marked as not sent. The draft is approved again, and you can press Send.' };
  return { kind: 'error', text: SETTLE[r?.code] ?? 'Nothing was changed. Something unexpected stopped it.' };
}

// The words above a draft whose send is not settled.
export const STUCK = Object.freeze({
  send_unknown: 'It is not known whether this email went out. Open the Sent folder of your Gmail, look for it, then say what happened.',
  sending: 'This email is marked as being sent. If a few minutes have passed, open the Sent folder of your Gmail, look for it, then say what happened.',
});
