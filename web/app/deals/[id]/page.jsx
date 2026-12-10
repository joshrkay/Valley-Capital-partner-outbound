// A deal: its inputs and assumptions, the comparables beside them, what the calculator worked out, and its saved runs. Principals only, like every
// page. Nothing here contacts anyone or reaches a message, a draft, a brief or a model; returns are before any borrowing (unlevered).
import { cache } from 'react';
import { requirePrincipal as signedIn } from '../../../lib/session.mjs';
import { dealData } from '../../../lib/deals-pages.mjs';
import { dateWords, NOT_WORKED_OUT } from '../../../lib/deals-view.mjs';
import { NotAuthorized, Problem, ContextOnlyBanner, PageHead, Chip, Note } from '../../ui.jsx';
import { saveRunAction } from '../actions.js';
import InputsForm from './inputs-form.jsx';
import CompsPanel from './comps-panel.jsx';
import AreaPanel from './area-panel.jsx';
import DenverPanel from './denver-panel.jsx';
import AustinPanel from './austin-panel.jsx';
import MarketPanel from './market-panel.jsx';
import Outputs from './outputs.jsx';
import Grade from './grade.jsx';
import StagePanel from './stage-panel.jsx';

const requirePrincipal = cache(signedIn);

export async function generateMetadata() { return { title: 'Deal · Valley Capital outbound' }; }

export default async function Deal({ params, searchParams }) {
  const ctx = await requirePrincipal();
  const { id: raw } = await params;
  const sp = (await searchParams) ?? {};
  // The principal check, the id check and the load are one function (web/lib/deals-pages.mjs), so a denied principal reads nothing and a malformed id
  // is this page's own refusal rather than an error.
  const r = await dealData(ctx, raw, sp.run);
  if (r.kind === 'denied') return <NotAuthorized email={r.email} />;
  if (r.kind !== 'ok') return <Problem text={r.text} />;
  const { id, run, d } = r;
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
            {d.opportunityLink ? <p className="small" aria-label="This deal's opportunity review"><a href={d.opportunityLink.reviewHref}>Collateral review</a> · <a href={d.opportunityLink.qualifyHref}>Qualification and route</a></p> : null}
            <InputsForm d={d} />
            <CompsPanel d={d} />
            <MarketPanel d={d} />
            <AreaPanel d={d} />
            <DenverPanel d={d} id={id} />
            <AustinPanel d={d} />
          </>
        )}
        <StagePanel d={d} id={id} />
        <Grade d={d} />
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
            <ul>{[...d.saved].reverse().map((r2) => (
              <li key={r2.n}><a href={`/deals/${id}?run=${r2.n}`}>Run {r2.n}</a>, {dateWords(r2.ranOn)}, saved by {r2.by} {r2.notWorked ? <span className="muted small">{NOT_WORKED_OUT}</span> : <Chip kind={r2.provisional ? 'new' : 'done'}>{r2.provisional ? 'Provisional' : 'Final'}</Chip>}</li>
            ))}</ul>
          ) : <p className="muted">None saved yet.</p>}
        </section>
      </div>
    </>
  );
}
