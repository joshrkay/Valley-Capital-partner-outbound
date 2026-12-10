// Denver's parcel and commercial construction permit facts for a deal in the City and County of Denver (docs/denver.md): what the assessor's parcel layer and the
// permit layer say about the matched parcel, each row with its source and pull date, the City's own words and the credit every time, cross-check lines against what the
// deal says, and nothing graded. Nothing is guessed: no match, several matches and a mistyped number each say so in words.
import * as W from '../../../lib/deals-denver.mjs';
import { Chip, Note } from '../../ui.jsx';
import { pickParcelAction, clearParcelAction } from '../actions.js';

function PickForm({ id, seen, parcel, label }) {
  return (
    <form action={pickParcelAction}>
      <input type="hidden" name="id" value={id} /><input type="hidden" name="seen" value={seen} /><input type="hidden" name="parcel" value={parcel} />
      <button type="submit">{label}</button>
    </form>
  );
}

function Several({ view, id, seen, labels }) {
  return (
    <>
      <p>{W.severalWords(view.candidates.length + view.hidden)}</p>
      <div className="scroll"><table className="plain">
        <thead><tr>{W.SEVERAL_COLUMNS.map((c) => <th key={c}>{c}</th>)}<th>Choose</th></tr></thead>
        <tbody>{view.candidates.map((c) => (
          <tr key={c.parcel.s}>
            {W.severalRow(c.parcel).map((x, i) => (i === 0 ? <th key={i} scope="row">{x}</th> : <td key={i} className={i >= 5 ? 'num' : undefined}>{x}</td>))}
            <td><PickForm id={id} seen={seen} parcel={c.parcel.s} label="Use this parcel" /></td>
          </tr>
        ))}</tbody>
      </table></div>
      {view.hidden ? <p className="muted small">{W.moreWords(view.hidden)}</p> : null}
      {W.marksNotOnList(view.candidates, labels, { list: true }) ? <p className="small muted">{W.NOT_ON_LIST_LINE}</p> : null}
    </>
  );
}

function Permits({ list }) {
  if (!list.length) return <p className="muted">{W.NO_PERMITS}</p>;
  return (
    <div className="scroll"><table className="plain">
      <thead><tr>{W.PERMIT_COLUMNS.map((c) => <th key={c}>{c}</th>)}</tr></thead>
      <tbody>{W.permitRows(list).map((r) => (
        <tr key={r.key}>{r.cells.map((x, i) => (i === 0 ? <th key={i} scope="row">{x}</th> : <td key={i} className={i === 3 || i === 4 ? 'num' : undefined}>{x}</td>))}</tr>
      ))}</tbody>
    </table></div>
  );
}

function One({ dn, c, id, seen }) {
  const v = dn.view;
  return (
    <>
      <p className="small muted">{dn.parcel?.rowId ? W.PICKED_WORDS : v.by === 'parcel' ? 'Looked up by the parcel number on this deal.' : `Parcel ${c.tier === 'exact' ? W.MATCHED_ON : 'matched loosely: a direction or street type is missing on one side'}.`}</p>
      <div className="scroll"><table className="plain"><tbody>
        {W.parcelRows(c.parcel, dn.classLabels).map(([k, x]) => <tr key={k}><th scope="row">{k}</th><td>{x}</td></tr>)}
      </tbody></table></div>
      <p className="small muted">{W.ONE_PARCEL_NOTE} {W.sourceLine(v.state.pulledOn, v.state.layers?.parcels?.edited)}. {W.CREDIT_PARCELS}.</p>
      {dn.lines.length ? <><h4>Checked against the deal</h4><ul>{dn.lines.map((l) => <li key={l}>{l}</li>)}</ul></> : null}
      <h4>Commercial construction permits, last {dn.permitYears} years</h4>
      <Permits list={c.permits} />
      <p className="small muted">{W.PERMITS_NOTE} {W.sourceLine(v.state.pulledOn, v.state.layers?.permits?.edited, 'permit')}. {W.CREDIT_PERMITS}.</p>
      {W.marksNotOnList([c], dn.classLabels) ? <p className="small muted">{W.NOT_ON_LIST_LINE}</p> : null}
      {dn.parcel ? <form action={clearParcelAction}><input type="hidden" name="id" value={id} /><input type="hidden" name="seen" value={seen} /><button type="submit">Clear the parcel on this deal</button></form> : null}
    </>
  );
}

function Body({ d, id }) {
  const dn = d.denver;
  const seen = d.deal.updatedAt;
  if (dn.rulesFailed) return <p className="muted">{W.RULES_UNREADABLE}</p>;
  if (dn.figuresFailed) return <p className="muted">{W.FIGURES_UNREADABLE}</p>;
  if (dn.failed) return <p className="muted">{W.UNREADABLE}</p>;
  const v = dn.view;
  if (!v) return <p className="muted">{W.NOT_LOADED}</p>;
  const words = { no_input: W.NO_INPUT, no_number: W.NO_NUMBER, no_match: W.NO_MATCH, parcel_not_found: W.PARCEL_NOT_FOUND, refreshing: W.REFRESHING };
  return (
    <>
      {v.stale ? <Note tone="warn" role="note"><span>{W.staleWords(dn.staleDays)}</span></Note> : null}
      {v.refreshing && v.status !== 'refreshing' ? <p className="muted small">{W.REFRESHING}</p> : null}
      {v.notes.map((n) => (W.NOTES[n] ? <p key={n} className="muted small">{W.NOTES[n]}</p> : null))}
      {v.status === 'one' ? <One dn={dn} c={v.candidates[0]} id={id} seen={seen} /> : v.status === 'several' ? <Several view={v} id={id} seen={seen} labels={dn.classLabels} /> : <p className="muted">{words[v.status] ?? W.NO_MATCH}</p>}
      {v.status === 'one' && v.looseAlso ? <details><summary>{W.LOOSE_ALSO} ({v.looseAlso})</summary><p className="muted small">Other parcels at a similar address are not shown. Type a parcel number under Inputs to look one up.</p></details> : null}
    </>
  );
}

export default function DenverPanel({ d, id }) {
  const dn = d.denver;
  // A deal whose county is set and is not Denver's draws nothing. With no county, one line, and only for a deal that may be in Denver (state CO or the Denver metro).
  if (!dn.applicable) {
    const p = d.deal.property ?? {};
    if (dn.county || !(p.state === 'CO' || p.metro === '19740')) return null;
    return <section className="sec" aria-labelledby="h-denver"><h2 id="h-denver">Denver parcel and permits</h2><p className="muted">{W.NO_COUNTY_LINE}</p></section>;
  }
  return (
    <section className="sec" aria-labelledby="h-denver">
      <h2 id="h-denver">Denver parcel and permits <Chip kind="new">Display only</Chip></h2>
      <p className="muted small">{W.CITY_WORDS}</p>
      <p className="muted small">{W.VALUE_CAVEAT} {W.NOT_GRADED}</p>
      <Body d={d} id={id} />
    </section>
  );
}
