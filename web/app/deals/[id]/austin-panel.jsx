// The City of Austin's permit facts for a deal in Travis, Williamson or Hays county (docs/austin.md): the stored building permits at the deal's street and number, each table with its
// source and pull date, the City's own words and the credit every time, and the new-permit supply figures of the deal's ZIP. Display only: nothing is graded, nothing is picked for the
// principal and nothing is saved on the deal. A deal that is not an Austin deal gets one line or nothing, never a section.
import * as W from '../../../lib/deals-austin.mjs';
import { Chip, Note } from '../../ui.jsx';

function Sites({ ax, view }) {
  const p = view.permits;
  const rv = ax.rulesView;
  const fromYear = view.state.fromYear;
  const words = { no_street: W.NO_STREET, no_number: W.NO_NUMBER, unreadable_street: W.UNREADABLE_STREET, no_match: W.noMatchWords(fromYear, !!view.permits.dealZip), refreshing: W.REFRESHING, not_loaded: W.PERMITS_NOT_LOADED };
  if (!p.sites.length) return <p className="muted">{words[p.status] ?? W.noMatchWords(fromYear, true)}</p>;
  const tier = p.sites[0].tier;
  return (
    <>
      <p>{p.status === 'one' ? 'One address matches on street number, name, direction and type.' : W.severalWords(p.sites.length + p.hidden, tier)}</p>
      {p.sites.map((s) => (
        <div key={`${s.site.n}${s.site.ns}${s.site.pre}${s.site.name}${s.site.type}${s.site.zip}`}>
          <h4>{W.addressOf(s.site)}{s.tier === 'exact' ? '' : ' (may match)'}</h4>
          <p className="small muted">{W.byWorkLine(s.total, s.byWork)}{s.more ? ` ${W.moreWords(s.more)}` : ''}</p>
          <div className="scroll"><table className="plain">
            <thead><tr>{W.PERMIT_COLUMNS.map((c) => <th key={c}>{c}</th>)}</tr></thead>
            <tbody>{W.permitRows(s.permits, rv).map((r) => (
              <tr key={r.key}>{r.cells.map((x, i) => (i === 0 ? <th key={i} scope="row">{x}</th> : <td key={i} className={i >= 5 && i <= 8 ? 'num' : undefined}>{x}</td>))}</tr>
            ))}</tbody>
          </table></div>
        </div>
      ))}
      {p.hidden ? <p className="muted small">{W.moreSites(p.hidden)}</p> : null}
      {p.looseAlso ? <p className="muted small">{p.looseAlso} other address{p.looseAlso === 1 ? '' : 'es'} at a similar street are loosely matched and not shown.</p> : null}
      {W.marksNotOnList(p.sites, rv) ? <p className="small muted">{W.NOT_ON_LIST_LINE}</p> : null}
    </>
  );
}

function Permits({ ax, view }) {
  const p = view.permits;
  return (
    <>
      <h3>Building permits at this address</h3>
      {p.notes.map((n) => (W.NOTES[n] ? <p key={n} className="muted small">{W.NOTES[n]}</p> : null))}
      {p.otherZip ? <p className="muted small">{W.OTHER_ZIP(p.otherZip)}</p> : null}
      <Sites ax={ax} view={view} />
      <p className="small muted">{W.PERMITS_NOTE} {W.HOTEL_NOTE} {W.sourceLine(view.state.pulledOn, view.state.dataEdited, view.state.latestIssue)}</p>
    </>
  );
}

function Supply({ ax, view }) {
  const s = view.supply;
  const st = view.state;
  const rv = ax.rulesView;
  if (s.status === 'not_loaded') return <p className="muted">{W.SUPPLY_NOT_LOADED}</p>;
  if (s.status === 'no_zip') return <p className="muted">{W.NO_ZIP}</p>;
  if (s.status === 'zip_absent') return <p className="muted">{W.zipAbsent(s.zip, st.fromYear)}</p>;
  if (s.status === 'refreshing') return <p className="muted">{W.REFRESHING}</p>;
  if (s.status === 'missing') return <p className="muted">{W.SUPPLY_MISSING}</p>;
  return (
    <>
      <p>{W.supplyHeading(s.zip)}</p>
      <div className="scroll"><table className="plain">
        <thead><tr>{W.supplyColumns(rv.buckets).map((c) => <th key={c}>{c}</th>)}</tr></thead>
        <tbody>{W.supplyRows(s, rv.buckets, { fromYear: st.fromYear }).map((r) => (
          <tr key={r.key}>{r.cells.map((x, i) => (i === 0 ? <th key={i} scope="row">{x}</th> : <td key={i} className="num">{x}</td>))}</tr>
        ))}</tbody>
      </table></div>
      <p className="small muted">{W.commercialLine(s.commercialSqft, s.commercialNoFigure)}</p>
      {s.years[0]?.partYear && st.latestIssue ? <p className="small muted">{W.partYearNote(st.latestIssue)}</p> : null}
      <p className="small muted">{W.SUPPLY_NOTE} {W.SUPPLY_UNITS_NOTE}</p>
      <p className="small muted">{W.LEFT_OUT(rv.leftOut)}</p>
      {s.excludedShown ? <p className="small muted">{W.implausible(s.excludedShown, rv.maxUnits, rv.maxSqft)}</p> : null}
      {s.lowShare ? <Note tone="warn" role="note"><span>{W.mixWarning(s.sharePercent, st.fromYear)}</span></Note> : null}
      <p className="small muted">{W.COVERAGE}</p>
      <p className="small muted">{W.sourceLine(st.pulledOn, st.dataEdited, st.latestIssue)}</p>
    </>
  );
}

function Body({ d }) {
  const ax = d.austin;
  if (ax.failed) return <p className="muted">{W.FAILED}</p>;
  if (ax.figuresFailed) return <p className="muted">{W.FIGURES_UNREADABLE}</p>;
  const view = ax.view;
  if (!view) return <p className="muted">{W.NOT_LOADED}</p>;
  return (
    <>
      {view.stale ? <Note tone="warn" role="note"><span>{W.staleWords(ax.rulesView.staleDays)}</span></Note> : null}
      {view.refreshing && view.permits.status !== 'refreshing' ? <p className="muted small">{W.REFRESHING}</p> : null}
      <Permits ax={ax} view={view} />
      <h3>New supply in this ZIP</h3>
      <Supply ax={ax} view={view} />
    </>
  );
}

export default function AustinPanel({ d }) {
  const ax = d.austin;
  if (ax.rulesFailed) return ax.line ? <p className="muted small">{W.RULES_UNREADABLE}</p> : null;
  if (!ax.applicable) {
    if (!ax.line) return null;
    return <p className="muted small">{ax.reason === 'no_county' ? W.NO_COUNTY_LINE : W.NOT_APPLICABLE(ax.countyName ?? 'not set')}</p>;
  }
  return (
    <section className="sec" aria-labelledby="h-austin">
      <h2 id="h-austin">Austin permits and new supply <Chip kind="new">Display only</Chip></h2>
      <p className="muted small">{W.CITY_WORDS}</p>
      <p className="muted small">{W.NOT_GRADED}</p>
      <Body d={d} />
    </section>
  );
}
