// The Deals board: one loan and the property behind it, for principals only, by stage (web/app/deals/board.jsx). Nothing here contacts anyone or reaches a message, a draft, a brief or a model.
import { requirePrincipal } from '../../lib/session.mjs';
import { boardData } from '../../lib/deals-pages.mjs';
import { NotAuthorized, Problem, ContextOnlyBanner, PageHead, Note } from '../ui.jsx';
import Board from './board.jsx';
import { createDealAction, startDealAction } from './actions.js';

export const metadata = { title: 'Deals · Valley Capital outbound' };

export default async function Deals({ searchParams }) {
  const ctx = await requirePrincipal();
  const r = await boardData(ctx, (await searchParams) ?? {});   // the principal check and the load are one function (web/lib/deals-pages.mjs)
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

        <p><a href="/deals/investment">Investment analysis and institutional comparison →</a></p>
        <Board d={d} />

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
