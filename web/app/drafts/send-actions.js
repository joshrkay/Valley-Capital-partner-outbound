'use server';
// Sending ONE approved email, and settling one whose outcome is not known. Each action is a server action (Next checks the request's origin),
// starts with requirePrincipal() and takes ids only: the account id and the step. A flash or redirect carries plain words made from a code
// (lib/send-view.mjs), never an address, a subject or a body.
// Nothing here is reachable by a page load, a job, a schedule or the command line: only a signed-in principal's press of a button.
import { redirect } from 'next/navigation';
import { requirePrincipal, flash } from '../../lib/session.mjs';
import { draftRef, sendWords, settleWords } from '../../lib/send-view.mjs';
import { makeGetAccessToken } from '../../lib/mailconn.mjs';
import * as so from '../../lib/send-ops.mjs';

const BAD_REF = 'That draft could not be found. Nothing was sent.';

async function guarded(fd) {
  const ctx = await requirePrincipal();
  if (ctx.denied) redirect('/login');
  return { ctx, ref: draftRef(fd) };
}

// Step one: nothing is sent. It only asks the page to show the question "this sends one real email now, are you sure?".
export async function askSendAction(fd) {
  const { ref } = await guarded(fd);
  if (!ref) { await flash('error', BAD_REF); redirect('/drafts'); }
  redirect(`/drafts?confirm=${ref.id}&step=${ref.step}`);
}

// Step two: the one press that sends. It needs the confirmation field, which only the second form carries.
export async function sendAction(fd) {
  const { ctx, ref } = await guarded(fd);
  if (!ref || fd.get('confirm') !== 'yes') { await flash('error', BAD_REF); redirect('/drafts'); }
  let w;
  try {
    const r = await so.sendNow({ client: ctx.client, principal: ctx.principal, id: ref.id, step: ref.step, getAccessToken: makeGetAccessToken({ rpc: ctx.rest.rpc }) });
    w = sendWords(r);
  } catch {
    w = { kind: 'error', text: 'Something went wrong. It is not known whether the email went out. Look in your Gmail Sent folder, then say what happened on the draft below.' };
  }
  await flash(w.kind, w.text);
  redirect('/drafts');
}

// "It was sent" or "It was not sent", after looking in Gmail's Sent folder. The engine decides whether the draft may be settled yet.
export async function settleAction(fd) {
  const { ctx, ref } = await guarded(fd);
  const outcome = String(fd.get('outcome') ?? '');
  if (!ref || !['sent', 'not_sent'].includes(outcome)) { await flash('error', BAD_REF); redirect('/drafts'); }
  let w;
  try { w = settleWords(await so.settleNow({ client: ctx.client, principal: ctx.principal, id: ref.id, step: ref.step, outcome }), outcome); }
  catch { w = { kind: 'error', text: 'Nothing was changed. Try again.' }; }
  await flash(w.kind, w.text);
  redirect('/drafts');
}
