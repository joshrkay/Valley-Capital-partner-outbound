// "Ready to send": the principal's own approved email drafts, each with a two-step Send and, for one whose outcome is not known, Settle.
// It shows exactly what the Approvals list shows for a draft (account, step, the person's name, subject, text) and no address.
// The Send button is enabled ONLY when sending is switched on (config.json) and the principal's Gmail is connected; otherwise it is shown
// disabled with the reason ("Sending is switched off", "The kill switch is on" or "The kill switch could not be checked"). Step one only asks; step two states plainly that it sends one real email now.
// This is the one file where a Send button may exist (web/test/shell.test.mjs).
import { sendButtonState, sendingReason, CONFIRM_SENTENCE, STUCK } from '../../lib/send-view.mjs';
import { Note, Chip } from '../ui.jsx';
import { askSendAction, sendAction, settleAction } from './send-actions.js';

const LABEL = { approved: ['', 'Approved'], sending: ['warn', 'Marked as sending'], send_unknown: ['stop', 'Outcome not known'] };

export default function SendView({ data, sendingOn, sending, connection, confirm }) {
  const btn = sendButtonState({ sendingOn, connection, state: sending });
  return (
    <div className="page">
      <h2 id="ready">Ready to send</h2>
      <p className="muted">Your own approved emails. Sending is a separate press that sends one real email from your Gmail. Approving never sends.</p>
      {sendingOn !== true ? <Note tone="info"><div>{sendingReason(sending).full}</div></Note> : null}
      {sendingOn === true && connection !== 'CONNECTED' ? <Note tone="warn"><div>Your Gmail is not connected. <a href="/mail">Connect it on the Mail page.</a></div></Note> : null}
      {data.noSender ? <p className="muted">Your sign-in address is not the mailbox of a sender, so there is nothing here for you to send. <a href="/senders">Senders</a></p> : null}
      {!data.noSender && !data.items.length ? <p className="muted">Nothing approved is waiting for you to send.</p> : null}
      {data.items.map((d) => {
        const [cls, label] = LABEL[d.status] ?? ['', d.status];
        const asking = confirm && confirm.id === d.account && confirm.step === d.step;
        return (
          <article key={`${d.account}-${d.step}`} className="card draft">
            <div className="card-head">
              <h3><a href={`/accounts/${encodeURIComponent(d.account)}`}>{d.accountName}</a></h3>
              <span className="muted">step {d.step}, email{d.person ? ` to ${d.person}` : ''}</span>
              <span className="card-head-r"><Chip kind={cls}>{label}</Chip></span>
            </div>
            <div className="card-body">
              {d.subject ? <p><strong>Subject:</strong> {d.subject}</p> : null}
              <pre className="text">{d.text}</pre>
            </div>
            {d.status === 'approved' ? (
              <div className="card-foot left">
                {asking && !btn.disabled ? (
                  <form action={sendAction} className="inline">
                    <input type="hidden" name="id" value={d.account} /><input type="hidden" name="step" value={d.step} /><input type="hidden" name="confirm" value="yes" />
                    <p><strong>{CONFIRM_SENTENCE}</strong></p>
                    <button type="submit" className="btn primary" disabled={btn.disabled}>Yes, send it now</button>
                    {' '}<a className="btn" href="/drafts">Cancel</a>
                  </form>
                ) : (
                  <form action={askSendAction} className="inline">
                    <input type="hidden" name="id" value={d.account} /><input type="hidden" name="step" value={d.step} />
                    <button type="submit" className="btn primary" disabled={btn.disabled}>Send email</button>
                    {btn.note ? <span className="small muted"> {btn.note}.</span> : <span className="small muted"> Asks you to confirm first.</span>}
                  </form>
                )}
              </div>
            ) : (
              <div className="card-foot left">
                <form action={settleAction} className="inline">
                  <input type="hidden" name="id" value={d.account} /><input type="hidden" name="step" value={d.step} />
                  <p>{STUCK[d.status]}</p>
                  <button type="submit" name="outcome" value="sent" className="btn">It was sent</button>
                  {' '}<button type="submit" name="outcome" value="not_sent" className="btn">It was not sent</button>
                </form>
              </div>
            )}
          </article>
        );
      })}
    </div>
  );
}
