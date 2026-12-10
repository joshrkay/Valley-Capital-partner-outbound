import { requirePrincipal } from '../../lib/session.mjs';
import { connectionState } from '../../lib/mailconn.mjs';
import { NotAuthorized, PageHead, Note } from '../ui.jsx';
import { startConnectAction, disconnectAction } from './actions.js';

export const metadata = { title: 'Gmail · Valley Capital outbound' };
export const maxDuration = 60;

export default async function Mail() {
  const ctx = await requirePrincipal();
  if (ctx.denied) return <NotAuthorized email={ctx.email} />;
  const { state } = await connectionState({ rpc: ctx.rest.rpc });
  return (
    <div className="page">
      <PageHead icon="setup" tone="t-set" eyebrow="Setup and checks" title="Your Gmail" lede="Connect the Gmail account that has your sign-in address, so you can press Send on one approved email. The connection can only send email. It cannot read your mail. Connecting sends nothing." />
      {state === 'NOT_SET_UP' ? <Note tone="info"><div>Gmail connection is not set up yet.</div></Note> : null}
      {state === 'UNREACHABLE' ? <Note tone="warn" role="alert"><div>The connection could not be checked just now. Try again in a minute.</div></Note> : null}
      {state === 'CONNECTED' ? <p>Gmail is connected. You can press Send on your approved emails on the <a href="/drafts">Approvals page</a>, once the owner has switched sending on.</p> : null}
      {state === 'REVOKED' ? <Note tone="warn" role="alert"><div>Your Gmail connection is no longer valid. Connect again.</div></Note> : null}
      {state === 'NOT_CONNECTED' ? <p>Gmail is not connected.</p> : null}
      {['NOT_CONNECTED', 'REVOKED', 'CONNECTED'].includes(state) ? (
        <div className="row">
          <form action={startConnectAction} className="inline"><button type="submit" className="btn primary">{state === 'CONNECTED' ? 'Connect again' : 'Connect Gmail'}</button></form>
          {state !== 'NOT_CONNECTED' ? <form action={disconnectAction} className="inline"><button type="submit" className="btn">Disconnect</button></form> : null}
        </div>
      ) : null}
    </div>
  );
}
