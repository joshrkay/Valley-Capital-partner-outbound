// SBA 504 first mortgages: search the SBA's quarterly list of 504 loans at any time (docs/sba-504.md). The search lives in the URL, so it can be
// bookmarked and shared; the answer comes from the stored data (the standing list, or the base of every 504 loan in our six metros), never from
// the worker and never from a download. A search the stored data cannot answer says so and offers to queue it. Context for principals only.
import { requirePrincipal } from '../../lib/session.mjs';
import { sba504Page } from '../../lib/ops.mjs';
import { readQuery, queryOf, plainRefusal, filtersInWords, valuesOfFilters } from '../../lib/sba504-view.mjs';
import { longDate } from '../../lib/loans-view.mjs';
import { NotAuthorized, Problem, ContextOnlyBanner, PageHead, Note } from '../ui.jsx';
import SearchForm from './form.jsx';
import { Results, Changes, Outside, SaveBar, SavedList, Refresh, Notes } from './results.jsx';

export const metadata = { title: 'SBA 504 first mortgages · Valley Capital outbound' };

export default async function Sba504({ searchParams }) {
  const ctx = await requirePrincipal();
  if (ctx.denied) return <NotAuthorized email={ctx.email} />;
  const q = readQuery(await searchParams);
  let d;
  try { d = await sba504Page(ctx.client, { filters: q.filters, saved: q.saved }, { rest: ctx.rest }); } catch (e) { return <Problem text={`The SBA 504 data could not be loaded: ${e.message}`} />; }
  const query = queryOf(q.values);
  const metroLabel = (c) => d.metros.find((m) => m.cbsa === c)?.label ?? c;
  // A saved search fills the form with what it asked for, so it can be changed and run again.
  const values = d.kind === 'saved' && d.saved?.filters?.given ? { ...q.values, ...valuesOfFilters(d.saved.filters.given) } : q.values;
  return (
    <>
      <ContextOnlyBanner />
      <PageHead icon="bank" tone="t-sale" eyebrow="Market" title="SBA 504 first mortgages"
        lede={<>Loans banks made on hotels and other projects the SBA also lent to, from the SBA&apos;s public quarterly list{d.asOf ? `, as of ${longDate(d.asOf)}` : ''}. It is a list of loans banks hold, not loans in trouble. Change the search and see the answer at once.</>} />
      <div className="page">
        <Refresh d={d} query={query} />
        {d.baseError ? <Note tone="warn" role="note"><span>The stored data for searching is not up to date: {d.baseError}</span></Note> : null}
        <SearchForm values={values} metros={d.metros} sectors={d.sectors} statusGroups={d.statusGroups} error={d.kind === 'refused' ? plainRefusal(d.message) : null} />
        {d.kind === 'none' ? <p className="muted">No SBA file has been read yet. Press &quot;Refresh from the SBA&quot;; the worker reads it at its next pass.</p> : null}
        {d.kind === 'refused' ? <p className="muted">Change the search above and try again.</p> : null}
        {d.kind === 'savedMissing' ? <Problem text={plainRefusal(d.message)} /> : null}
        {d.kind === 'saved' ? <Note tone="info" role="note"><span>Saved search <b>{d.saved.name}</b>: {filtersInWords(d.saved.filters, { metroLabel })}. Saved from the SBA file as of {longDate(d.saved.asOf)}; it does not update. <a href={`/sba504${queryOf(values)}`}>Run it again on the stored data</a>.</span></Note> : null}
        {d.kind === 'standing' ? <Changes d={d} /> : null}
        {d.kind === 'outside' ? <Outside d={d} values={q.values} query={query} /> : null}
        {['standing', 'results', 'saved'].includes(d.kind) ? <Results d={d} values={q.values} page={q.page} extra={d.kind === 'saved' ? { saved: q.saved } : {}} /> : null}
        {d.kind === 'results' ? <SaveBar d={d} values={q.values} query={query} /> : null}
        <SavedList d={d} />
        {!['standing', 'results', 'saved'].includes(d.kind) ? <Notes d={d} /> : null}
      </div>
    </>
  );
}
