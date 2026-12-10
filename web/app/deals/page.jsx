// The Deals list: one loan and the property behind it, for principals only. Each row shows the deal's own numbers, a base value and loan-to-value
// worked out now, and the lowest and highest of the exits' highest bids from the latest SAVED run, with that run's date and whether it was
// provisional. Nothing here contacts anyone or reaches a message, a draft, a brief or a model.
import { requirePrincipal } from '../../lib/session.mjs';
import { listData } from '../../lib/deals-pages.mjs';
import { listRow, gradeCells, GRADE_WORDS, dollarsWhole, percent, dateWords, NA, NOT_WORKED_OUT } from '../../lib/deals-view.mjs';
import { NotAuthorized, Problem, ContextOnlyBanner, PageHead, Chip, Note } from '../ui.jsx';
import { createDealAction, startDealAction } from './actions.js';

export const metadata = { title: 'Deals · Valley Capital outbound' };

export default async function Deals() {
  const ctx = await requirePrincipal();
  const r = await listData(ctx);   // the principal check and the load are one function (web/lib/deals-pages.mjs)
  if (r.kind === 'denied') return <NotAuthorized email={r.email} />;
  if (r.kind !== 'ok') return <Problem text={r.text} />;
  const d = r.d;
  return (
    <>
      <ContextOnlyBanner />
      <PageHead icon="dollar" tone="t-sale" eyebrow="Market" title="Deals"
        lede="One loan and the property behind it. Add what is known, with where each number came from, and see what the property may be worth, whether its income carries the loan, and the highest bid for each way out that still meets a target return under stated assumptions." />
      <div className="page">
        <Note tone="info" role="note"><span>Returns here are before any borrowing (unlevered). Every assumption comes from <code>underwriting.json</code>, where each number is a placeholder until a principal confirms it, and can be changed for one deal. A deal never holds a borrower&apos;s or owner&apos;s name.</span></Note>

        <section className="sec" aria-labelledby="h-deals">
          <h2 id="h-deals">Deals ({d.rows.length})</h2>
          {d.rows.length ? (
            <div className="card tablebox">
              <div className="scroll"><table className="plain">
                <thead><tr><th>Deal</th><th>Type</th><th>Metro</th><th className="num">Unpaid balance</th><th className="num">Base value</th><th className="num">Loan to value</th><th className="num">Highest bids, lowest to highest (latest saved run)</th><th>Saved run</th><th>Grade: three parts, side by side</th></tr></thead>
                <tbody>{d.rows.map((r) => {
                  if (!r.ok) return <tr key={r.deal.id}><td colSpan={9}>{r.title} <span className="muted small">could not be read</span></td></tr>;
                  const x = listRow(r.deal, r.summary, () => r.title);
                  const typeLabel = d.types.find((t) => t.key === x.type)?.label ?? NA;
                  return (
                    <tr key={x.id}>
                      <td><a href={`/deals/${x.id}`}>{x.title}</a></td>
                      <td>{typeLabel}</td>
                      <td>{x.metro}</td>
                      <td className="num">{dollarsWhole(x.balance)}</td>
                      <td className="num">{dollarsWhole(x.baseValue)}</td>
                      <td className="num">{percent(x.ltv, 1)}</td>
                      <td className="num">{x.notWorked ? <span className="muted">{NOT_WORKED_OUT}</span> : x.noBid ? <span className="muted">No bid meets the target</span> : x.bidLow === null ? NA : `${dollarsWhole(x.bidLow)} to ${dollarsWhole(x.bidHigh)}`}</td>
                      <td>{x.ranOn ? <>{dateWords(x.ranOn)} {x.notWorked ? <span className="muted small">{NOT_WORKED_OUT}</span> : <Chip kind={x.provisional ? 'new' : 'done'}>{x.provisional ? 'Provisional' : 'Final'}</Chip>}</> : <span className="muted">None saved</span>}</td>
                      <td className="small">{(() => {
                        const g = gradeCells(r.grade);
                        if (r.grade?.unavailable) return <span className="muted">{r.grade.text}</span>;
                        return g ? (
                          <>
                            {g.parts.map((p) => <div key={p.key}>{p.title}: <b>{p.text}</b></div>)}
                            <div className="muted">{g.overall}{g.provisional ? ' · provisional' : ''}</div>
                          </>
                        ) : NA;
                      })()}</td>
                    </tr>
                  );
                })}</tbody>
              </table></div>
              <p className="small muted">{GRADE_WORDS} The three parts are always shown together; the overall figure only beside them. A part with data on less than all of its inputs says so.</p>
            </div>
          ) : <p className="muted">No deals yet. Start one below.</p>}
        </section>

        <section className="sec" aria-labelledby="h-new">
          <h2 id="h-new">New deal</h2>
          <form action={createDealAction} className="panel row">
            <label>Kind of property
              <select name="type" defaultValue=""><option value="">Choose</option>{d.types.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}</select>
            </label>
            <label>Metro
              <select name="metro" defaultValue=""><option value="">Elsewhere (give the state)</option>{d.metros.map((m) => <option key={m.cbsa} value={m.cbsa}>{m.label}, {m.state}</option>)}</select>
            </label>
            <label>State, if elsewhere (two letters)<input name="state" maxLength={2} size={3} /></label>
            <label>Property name, if any (the property&apos;s name, never a person&apos;s or an owner&apos;s)<input name="name" maxLength={80} /></label>
            <label>Street, if known<input name="street" maxLength={120} /></label>
            <label>City<input name="city" maxLength={60} /></label>
            <button type="submit">Create deal</button>
          </form>
        </section>

        <section className="sec" aria-labelledby="h-row">
          <h2 id="h-row">Start from a row the tool already holds</h2>
          <form action={startDealAction} className="panel row">
            <label>The row&apos;s id: a county notice (<code>source:number</code>), a CMBS loan (<code>cmbs:…</code>) or an SBA 504 loan (<code>sba504:…</code>)
              <input name="rowId" required maxLength={160} size={48} /></label>
            <button type="submit">Start deal from this row</button>
            <p className="muted small">Copies the row&apos;s facts in as inputs, each marked with the row&apos;s id. No party&apos;s name is copied, and the SBA file&apos;s street is not (it can be an owner&apos;s mailing address). The same row always opens the same deal.</p>
          </form>
        </section>
      </div>
    </>
  );
}
