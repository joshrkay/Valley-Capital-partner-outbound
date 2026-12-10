// The SBA 504 page's results: the counts, the banks, the loan list (paged, never cut short), the lenders to review, the honest-label notes, the
// saved searches and the actions. Server components with no data of their own: the page reads them with the principal's own token.
import { longDate } from '../../lib/loans-view.mjs';
import { brandRows, bankRows, reviewRows, loanRows, paging, filtersInWords, savedRows, quarterChanges, changeSentences, searchHref, suggestName, valuesOfFilters, dollars, SBA504_CONTEXT, PAGE_SIZE } from '../../lib/sba504-view.mjs';
import { Disclosure, Note } from '../ui.jsx';
import { queueSearchAction, saveSearchAction, refreshAction } from './actions.js';

// The hotel brands on the standing list (the default view only): which brand relationships reach the most banks, and which franchise names no
// confirmed family in brands.json covers yet. A name is matched whole, as the SBA's file gives it, and can be long: the table shows the start
// and the whole name opens under it.
export function Brands({ d }) {
  const b = brandRows(d.brands);
  return (
    <section className="sec" aria-labelledby="h-sba-brands">
      <h2 id="h-sba-brands">Hotel brands on the standing list</h2>
      <p className="sub">
        {b.withFranchise} hotel{b.withFranchise === 1 ? '' : 's'} carry a franchise name ({b.distinct} distinct name{b.distinct === 1 ? '' : 's'}, {b.uncovered} not covered by a confirmed family in brands.json); {b.noFranchise.projects} carry none ({b.noFranchise.dollars}). {b.banksWithBrand} of {b.banks} matched bank{b.banks === 1 ? '' : 's'} hold at least one. The franchise is as the SBA&apos;s file records it: a hotel may have changed flag since. A name is matched whole, never in parts; to cover one, copy it into a family in brands.json.
      </p>
      {b.rows.length ? (
        <div className="scroll"><table className="plain sba-brands">
          <thead><tr><th>Franchise name (as the SBA&apos;s file gives it)</th><th className="num">Hotels</th><th className="num">First mortgages (as approved)</th><th className="num">Matched banks</th><th>Family</th></tr></thead>
          <tbody>{b.rows.map((r) => (
            <tr key={r.name}>
              <td className="brand-name">{r.short}{r.long ? <details className="small"><summary>Whole name</summary>{r.name}</details> : null}</td>
              <td className="num">{r.projects}</td><td className="num">{r.dollars}</td><td className="num">{r.banks}</td>
              <td className="small">{r.family ?? <span className="chip ex">Not covered</span>}</td>
            </tr>
          ))}</tbody>
        </table></div>
      ) : <p className="muted">No loan on the standing list carries a franchise name.</p>}
    </section>
  );
}

export function Notes({ d }) {
  return (
    <Disclosure id="how-to-read" title="How to read these figures" desc="Amounts as approved, lender at approval, the debenture's term">
      <ul>{d.notes.map((n) => <li key={n}>{n}</li>)}<li>{d.area}</li></ul>
      <p className="small muted">{d.baseNote} {SBA504_CONTEXT}</p>
    </Disclosure>
  );
}

function Pager({ p, values, extra = {} }) {
  if (p.pages <= 1) return null;
  const href = (n) => searchHref(values, { ...extra, ...(n > 1 ? { page: n } : {}) });
  return (
    <nav className="row pager" aria-label="Pages of loans">
      {p.hasPrev ? <a className="btn sm" href={href(p.page - 1)} rel="prev">Previous {PAGE_SIZE}</a> : null}
      <span className="small muted">Loans {p.from + 1} to {p.to} of {p.total} (page {p.page} of {p.pages})</span>
      {p.hasNext ? <a className="btn sm" href={href(p.page + 1)} rel="next">Next {PAGE_SIZE}</a> : null}
    </nav>
  );
}

export function Results({ d, values, page, extra = {} }) {
  const r = d.result;
  const t = r.totals ?? {};
  const banks = bankRows(r.perBank, d.known);
  const review = reviewRows(r.review);
  const rows = loanRows(r.loans, { known: d.known, asOf: r.standing ? d.newAsOf : null });
  const pg = paging(rows.length, page);
  const metroLabel = (c) => d.metros.find((m) => m.cbsa === c)?.label ?? c;
  const projects = t.projects ?? rows.length;
  const reviewProjects = review.reduce((n, x) => n + x.projects, 0);
  return (
    <section className="page" aria-labelledby="h-sba-results">
      <div className="card">
        <div className="card-head"><h2 id="h-sba-results">{r.standing ? 'Our standing list' : 'Search results'}</h2><span className="card-head-r">SBA file as of {d.asOf ? longDate(d.asOf) : 'an unknown date'}</span></div>
        <div className="card-body">
          <p>{filtersInWords(r.filters, { metroLabel })}</p>
          <p className="stat-line"><b className="tnum">{projects}</b> loan{projects === 1 ? '' : 's'} · <b className="tnum">{dollars(t.firstMortgageDollars)}</b> of first mortgages as approved · <b className="tnum">{banks.length}</b> bank{banks.length === 1 ? '' : 's'} matched{review.length ? <> · <a href="#lenders-to-review">{review.length} lender name{review.length === 1 ? '' : 's'} not matched</a></> : null}</p>
          {r.coverage && !r.coverage.complete ? <Note tone="warn" role="note"><span>{r.coverage.limits.join(' ')} To search all of them, queue this search below.</span></Note> : null}
        </div>
      </div>

      <section className="sec" aria-labelledby="h-sba-banks">
        <h2 id="h-sba-banks">Banks</h2>
        {banks.length ? (
          <div className="scroll"><table className="plain">
            <thead><tr><th>Bank</th><th className="num">Projects</th><th className="num">First mortgages (as approved)</th><th>Metros</th><th>Approved in</th></tr></thead>
            <tbody>{banks.map((b) => (
              <tr key={b.key}>
                <td>{b.href ? <a href={b.href}>{b.name}</a> : b.name}<span className="src">{b.place}{b.href ? '' : ' · not on our banks list'}</span></td>
                <td className="num">{b.projects}</td><td className="num">{b.dollars}</td><td className="small">{b.metros}</td>
                <td className="small">{b.years}{b.yearsDetail ? <span className="src">{b.yearsDetail}</span> : null}</td>
              </tr>
            ))}</tbody>
          </table></div>
        ) : <p className="muted">No loan here is matched to a bank in our list.</p>}
        {reviewProjects ? <p className="small muted">{reviewProjects} more project{reviewProjects === 1 ? '' : 's'} have a lender that is not matched to one bank: see <a href="#lenders-to-review">lenders to review</a>.</p> : null}
        {(r.setAside ?? []).length ? <p className="small muted">{r.setAside.reduce((n, x) => n + x.projects, 0)} project{r.setAside.reduce((n, x) => n + x.projects, 0) === 1 ? ' has' : 's have'} a lender that is not a bank (an individual or a servicer); {SBA_PERSON}</p> : null}
      </section>

      <section className="sec" aria-labelledby="h-sba-loans">
        <h2 id="h-sba-loans">Loans ({rows.length})</h2>
        <p className="sub">Principals only: the address is the borrower&apos;s, usually the property itself, possibly the owner&apos;s mailing address. No borrower name is kept. Amounts are as approved, not balances; the lender is the one named at approval.</p>
        {!rows.length ? <p className="muted">No loan matches this search.</p> : (
          <>
            <Pager p={pg} values={values} extra={extra} />
            <div className="scroll"><table className="plain sba-loans">
              <thead><tr><th>Address</th><th>County</th><th>Brand</th><th>Type of business</th><th className="num">First mortgage (as approved)</th><th className="num">SBA second loan</th><th>Approved</th><th>First money out</th><th>Status</th><th>Lender at approval</th></tr></thead>
              <tbody>{rows.slice(pg.from, pg.to).map((l) => (
                <tr key={l.id}>
                  <td>{l.street}<span className="src">{[l.city, l.siteState].filter(Boolean).join(', ')}</span></td>
                  <td className="small">{l.county}</td>
                  <td className="small">{l.brand || '–'}</td>
                  <td className="small">{l.business}</td>
                  <td className="num">{l.first}</td><td className="num">{l.second}</td>
                  <td className="small nowrap">{l.approved}</td><td className="small nowrap">{l.disbursed}</td>
                  <td className="small">{l.status}{l.newThisQuarter ? <> <span className="chip new">New this quarter</span></> : null}{l.closed ? <span className="src">{l.closed}</span> : null}</td>
                  <td className="small">{l.href ? <a href={l.href}>{l.lender}</a> : l.lender}<span className="src">{l.lenderPlace}{l.match ? ` · ${l.match}` : ''}</span></td>
                </tr>
              ))}</tbody>
            </table></div>
            <Pager p={pg} values={values} extra={extra} />
          </>
        )}
      </section>

      {r.standing && d.brands ? <Brands d={d} /> : null}
      {r.standing && d.brandsError ? <p className="small muted" role="status">{d.brandsError}</p> : null}

      <section className="sec" id="lenders-to-review" aria-labelledby="h-sba-review">
        <h2 id="h-sba-review">Lenders to review ({review.length})</h2>
        {review.length ? (
          <Disclosure title="Lender names we could not match to one bank" desc={`${review.length} name${review.length === 1 ? '' : 's'}, ${reviewProjects} project${reviewProjects === 1 ? '' : 's'}`}>
            <p className="small muted">Nothing is guessed: a name matches a bank only when it is the same name (or a principal added an alias for it). Many are credit unions, non-bank SBA lenders or banks with no branch in our metros. To match one to a bank, ask whoever runs the data to add an alias, then rebuild the match.</p>
            <div className="scroll"><table className="plain">
              <thead><tr><th>Lender as the SBA names it</th><th>Why not matched</th><th className="num">Projects</th><th className="num">First mortgages</th><th>Metros</th></tr></thead>
              <tbody>{review.map((x) => (
                <tr key={`${x.name}|${x.place}`}>
                  <td>{x.name}<span className="src">{x.place}</span>{x.candidates.length ? <span className="src">Could be: {x.candidates.join('; ')}</span> : null}</td>
                  <td className="small">{x.status}</td><td className="num">{x.projects}</td><td className="num">{x.dollars}</td><td className="small">{x.metros}</td>
                </tr>
              ))}</tbody>
            </table></div>
          </Disclosure>
        ) : <p className="muted">Every lender here is matched to a bank.</p>}
      </section>
      <Notes d={d} />
    </section>
  );
}
const SBA_PERSON = 'a lender named as an individual is counted and never named.';

export function Changes({ d }) {
  const c = quarterChanges(d.changeLines ?? [], d.asOf);
  return (
    <section className="card" aria-labelledby="h-sba-changes">
      <div className="card-head"><h2 id="h-sba-changes">What changed since the previous quarter</h2></div>
      <div className="card-body">{changeSentences(c).map((s) => <p key={s}>{s}</p>)}</div>
    </section>
  );
}

// A search the stored data cannot answer: say so plainly, and offer to queue it under a name.
export function Outside({ d, values, query }) {
  const name = suggestName(values);
  return (
    <section className="panel" aria-labelledby="h-sba-outside">
      <h2 id="h-sba-outside">This search needs the SBA&apos;s full file</h2>
      <p>{d.message ?? 'The stored data cannot answer this search.'}</p>
      <ul>{(d.reasons ?? []).map((x) => <li key={x.text}>{x.text}.</li>)}</ul>
      <p className="small muted">{d.baseNote} The full file is 114 MB, so the worker reads it, not this page. Queue the search under a name: it runs at the worker&apos;s next pass and then appears under saved searches below.</p>
      <QueueForm name={name} query={query} label="Queue this search" />
    </section>
  );
}

export function QueueForm({ name, query, label }) {
  return (
    <form action={queueSearchAction} className="row">
      <input type="hidden" name="q" value={query} />
      <label htmlFor="q-name">Name for the saved search (lowercase letters, digits and hyphens)
        <input id="q-name" name="name" className="ctl" type="text" defaultValue={name} required pattern="[a-z0-9][a-z0-9_\-]{0,63}" />
      </label>
      <button type="submit" className="btn primary">{label}</button>
    </form>
  );
}

// Under a result of an ad hoc search: save it now (the stored data answers it), or queue it to read the full file.
export function SaveBar({ d, values, query }) {
  const name = suggestName(values);
  const complete = d.result.coverage?.complete;
  return (
    <section className="panel" aria-labelledby="h-sba-save">
      <h2 id="h-sba-save">Keep this search</h2>
      {complete ? (
        <form action={saveSearchAction} className="row">
          <input type="hidden" name="q" value={query} />
          <label htmlFor="s-name">Name (lowercase letters, digits and hyphens)
            <input id="s-name" name="name" className="ctl" type="text" defaultValue={name} required pattern="[a-z0-9][a-z0-9_\-]{0,63}" />
          </label>
          <button type="submit" className="btn primary">Save this search</button>
          <span className="small muted">Saved now, from the file as of {d.asOf ? longDate(d.asOf) : '–'}. Up to {d.maxSearchLoans} loans.</span>
        </form>
      ) : <><p className="small muted">The stored data holds only part of what this search asks for, so it cannot be saved as it is. Queue it to read the SBA&apos;s full file.</p><QueueForm name={name} query={query} label="Queue this search" /></>}
    </section>
  );
}

export function Refresh({ d, query }) {
  return (
    <form action={refreshAction} className="row">
      <input type="hidden" name="q" value={query} />
      <button type="submit" className="btn">Refresh from the SBA</button>
      <label className="check small" htmlFor="r-force"><input type="checkbox" id="r-force" name="force" /> Download again even if the SBA&apos;s date has not changed</label>
      <span className="small muted">Queues the standing refresh; the worker runs it at its next pass. Stored file as of {d.asOf ? longDate(d.asOf) : 'none yet'}.</span>
    </form>
  );
}

export function SavedList({ d }) {
  const rows = savedRows(d.savedList, { metroLabel: (c) => d.metros.find((m) => m.cbsa === c)?.label ?? c });
  return (
    <section className="sec" aria-labelledby="h-sba-saved">
      <h2 id="h-sba-saved">Saved searches ({rows.length})</h2>
      {rows.length ? (
        <div className="scroll"><table className="plain">
          <thead><tr><th>Name</th><th>What it asks for</th><th>SBA file as of</th><th className="num">Loans</th><th className="num">First mortgages</th><th>Again</th></tr></thead>
          <tbody>{rows.map((s) => (
            <tr key={s.name}>
              <td><a href={s.href}>{s.name}</a></td><td className="small">{s.words}</td><td className="small nowrap">{s.asOf}</td><td className="num">{s.loans ?? '–'}</td><td className="num">{s.dollars}</td>
              <td className="small">{s.filters?.given ? <a href={searchHref(valuesOfFilters(s.filters.given))}>Run on the stored data</a> : '–'}</td>
            </tr>
          ))}</tbody>
        </table></div>
      ) : <p className="muted">No saved search yet. A search you save, or queue, appears here. A queued one appears after the worker&apos;s next run.</p>}
    </section>
  );
}
