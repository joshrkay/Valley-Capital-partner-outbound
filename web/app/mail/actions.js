'use server';
// Connecting and disconnecting a principal's own Gmail. Server actions: Next checks the request's origin, and each starts with
// requirePrincipal(). The principal is sent to Google only with the attempt already stored (lib/mailconn.mjs startConnect).
import { redirect } from 'next/navigation';
import { requirePrincipal, flash } from '../../lib/session.mjs';
import { startConnect, disconnect, mailWords } from '../../lib/mailconn.mjs';

export async function startConnectAction() {
  const ctx = await requirePrincipal();
  if (ctx.denied) redirect('/login');
  const r = await startConnect({ rpc: ctx.rest.rpc });
  if (!r.ok) { await flash('error', mailWords(r.code)); redirect('/mail'); }
  redirect(r.url);
}

export async function disconnectAction() {
  const ctx = await requirePrincipal();
  if (ctx.denied) redirect('/login');
  const r = await disconnect({ rpc: ctx.rest.rpc, principal: ctx.principal });
  if (r.ok) await flash('ok', 'Gmail is disconnected. The stored connection was deleted.');
  else await flash('error', mailWords(r.code));
  redirect('/mail');
}
