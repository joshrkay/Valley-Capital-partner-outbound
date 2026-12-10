import { requirePrincipal } from '../../lib/session.mjs';
import { listDrafts } from '../../lib/ops.mjs';
import { listSendable, sendingState } from '../../lib/send-ops.mjs';
import { connectionState } from '../../lib/mailconn.mjs';
import { NotAuthorized, Problem } from '../ui.jsx';
import ApprovalsView from './approvals-view.jsx';
import SendView from './send-view.jsx';

export const metadata = { title: 'Approvals · Valley Capital outbound' };
// A server action used on this page runs under the page's limit (Next's documentation for maxDuration). 60 seconds is valid on every Vercel
// plan. The send fits: each call to Google aborts at 8 s, the claim and the record are database writes, and the post itself is capped at 30 s.
// If the platform ends the function mid-send, the draft is left marked "sending" and the Settle button resolves it (docs/gmail-setup.md).
export const maxDuration = 60;

export default async function Drafts({ searchParams }) {
  const ctx = await requirePrincipal();
  if (ctx.denied) return <NotAuthorized email={ctx.email} />;
  let rows;
  try { rows = await listDrafts(ctx.client); } catch (e) { return <Problem text={`Drafts could not be loaded: ${e.message}`} />; }
  const sp = (await searchParams) ?? {};
  const confirm = typeof sp.confirm === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(sp.confirm) && /^[1-9][0-9]?$/.test(String(sp.step ?? '')) ? { id: sp.confirm, step: Number(sp.step) } : null;
  let send = null;
  try {
    const [data, sending, conn] = await Promise.all([listSendable(ctx.client, ctx.principal), sendingState(ctx.rest), connectionState({ rpc: ctx.rest.rpc })]);
    send = <SendView data={data} sendingOn={sending.allowed} sending={sending} connection={conn.state} confirm={confirm} />;
  } catch { send = <Problem text="The approved drafts could not be loaded. Nothing was sent." />; }
  return (<><ApprovalsView rows={rows} />{send}</>);
}
