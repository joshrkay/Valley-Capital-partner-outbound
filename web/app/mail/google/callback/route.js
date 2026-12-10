// Where Google returns the principal. The one GET that changes state, so it is protected by `state` (lib/mailconn.mjs finishConnect: the
// stored attempt must be the signed-in principal's own, unspent and under ten minutes old, and is spent here). It redirects only to the fixed
// in-app path /mail, with a relative Location, so no Host header, query string or address decides where it goes. The code, the state and
// every token stay out of the flash: the principal reads plain words made from a code.
import { requirePrincipal, flash } from '../../../../lib/session.mjs';
import { sendersOverview } from '../../../../lib/senders-ops.mjs';
import { engine } from '../../../../lib/engine.mjs';
import { finishConnect, mailResultWords } from '../../../../lib/mailconn.mjs';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

const back = () => new Response(null, { status: 303, headers: { Location: '/mail', 'Cache-Control': 'no-store' } });

export async function GET(request) {
  const ctx = await requirePrincipal();   // not signed in: to /login (the proxy already does); not a principal: denied
  if (ctx.denied) return new Response(null, { status: 303, headers: { Location: '/login', 'Cache-Control': 'no-store' } });
  const u = new URL(request.url);
  const query = { state: u.searchParams.get('state') ?? '', code: u.searchParams.get('code') ?? '', error: u.searchParams.get('error') ?? '' };
  let r;
  try {
    const { senderForPrincipal } = await engine('src/gmailsend.mjs');
    // The same rule as senderForPrincipal: the Google address is the mailbox of exactly one sender.
    const findSender = async (email) => senderForPrincipal((await sendersOverview(ctx.client)).senders, { email }) !== null;
    r = await finishConnect({ principal: ctx.principal, query, rpc: ctx.rest.rpc, findSender });
  } catch { r = { ok: false, code: 'UNREACHABLE' }; }
  await flash(r.ok ? 'ok' : 'error', r.ok ? 'Gmail is connected. Nothing was sent.' : mailResultWords(r));
  return back();
}
