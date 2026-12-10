// A deal: its inputs and assumptions, the comparables beside them, what the calculator worked out, and its saved runs. Principals only, like every
// page. Nothing here contacts anyone or reaches a message, a draft, a brief or a model; returns are before any borrowing (unlevered).
import { cache } from 'react';
import { requirePrincipal as signedIn } from '../../../lib/session.mjs';
import { dealPage, DEAL_ID } from '../../../lib/deals-ops.mjs';
import { dateWords } from '../../../lib/deals-view.mjs';
import { NotAuthorized, Problem, ContextOnlyBanner, PageHead, Chip, Note } from '../../ui.jsx';
import { saveRunAction } from '../actions.js';
import InputsForm from './inputs-form.jsx';
import CompsPanel from './comps-panel.jsx';
import Outputs from './outputs.jsx';

const requirePrincipal = cache(signedIn);

export async function generateMetadata() { return { title: 'Deal · Valley Capital outbound' }; }

export default async function Deal({ params, searchParams }) {
  const ctx = await requirePrincipal();
  if (ctx.denied) return <NotAuthorized email={ctx.email} />;
  const { id: raw } = await params;
  const id = decodeURIComponent(raw);
  if (!DEAL_ID.test(id)) return <Problem text="That is not a deal." />;
  const sp = (await searchParams) ?? {};
  const run = typeof sp.run === 'string' && /^\d{1,4}$/.test(sp.run) ? sp.run : null;
  let d;
  try { d = await dealPage(ctx.client, id, { run }); } catch (e) { return <Problem text={`This deal could not be loaded: ${e.message}`} />; }
  if (!d) return <Problem text="There is no such deal." />;
  const sizeUnit = { hospitality: 'keys', multifamily: 'units', retail: 'square feet' }[d.deal.property?.type] ?? 'units';
  return (
    <>
      <ContextOnlyBanner />
      <PageHead icon="dollar" tone="t-sale" eyebrow="Deals" title={d.title}
        lede="Unlevered: returns here are before any borrowing. The calculator states its assumptions; it does not recommend a bid."
        actions={<a className="btn" href="/deals">All deals</a>} />
      <div className="page">
        {run && !d.chosen ? <Problem text={`There is no saved run ${run} for this deal.`} /> : null}
        {d.chosen ? (
          <Note tone="info" role="note"><span>Showing <b>saved run {d.chosen.n}</b>, saved {dateWords(d.chosen.ranOn)} by {d.chosen.by}, with the inputs and assumptions it used. <a href={`/deals/${id}`}>Back to today&apos;s numbers and the inputs.</a></span></Note>
        ) : (
          <>
            <InputsForm d={d} />
            <CompsPanel d={d} />
          </>
        )}
        <Outputs result={d.shown} sizeUnit={sizeUnit} />
        {!d.chosen ? (
          <section className="sec" aria-labelledby="h-save">
            <h2 id="h-save">Save this run</h2>
            <form action={saveRunAction} className="panel">
              <input type="hidden" name="id" value={id} />
              <p className="muted small">Saves what is shown above as a new version: who saved it, when, the inputs, the assumptions used (the rule file&apos;s value and yours) and every result. It holds numbers, sources and dates only, none of the property&apos;s name or address. Earlier runs stay readable.</p>
              <button type="submit">Save this run</button>
            </form>
          </section>
        ) : null}
        <section className="sec" aria-labelledby="h-runs">
          <h2 id="h-runs">Saved runs ({d.saved.length})</h2>
          {d.saved.length ? (
            <ul>{[...d.saved].reverse().map((r) => (
              <li key={r.n}><a href={`/deals/${id}?run=${r.n}`}>Run {r.n}</a>, {dateWords(r.ranOn)}, saved by {r.by} <Chip kind={r.provisional ? 'new' : 'done'}>{r.provisional ? 'Provisional' : 'Final'}</Chip></li>
            ))}</ul>
          ) : <p className="muted">None saved yet.</p>}
        </section>
      </div>
    </>
  );
}
