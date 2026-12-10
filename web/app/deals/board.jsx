// The board: open stages in order, closed stages (won, lost, passed) together in one collapsed section. Each card shows the grade's three parts side by side
// (the overall figure only ever beside them), "on N% of inputs" wherever a part had data on less than all of its inputs, each part's confidence shares, a
// Provisional chip when the grade rests on a value no principal has confirmed, days in the stage, who moved it last, and the move forms. A deal that cannot
// be read has its own row. Server components only: filters are a plain GET form that puts codes in the address, never a name, an address or a deal's id.
import { GRADE_WORDS, NOT_WORKED_OUT, dateWords, gradeCells, gradeStanding, confidenceWords, daysWords, lastMoveWords, dollarsWhole, NA } from '../../lib/deals-view.mjs';
import { cardHref, queryOfBoard, SORTS, SORT_WORDS, DIRS, DIR_WORDS, GRADE_BANDS, GRADE_FILTER_WORDS, ELSEWHERE } from '../../lib/deals-board.mjs';
import { Chip, Note } from '../ui.jsx';
import MoveForms from './move-forms.jsx';

function Filters({ d }) {
  const q = d.query;
  return (
    <form method="get" action="/deals" className="panel row" aria-label="Filter and sort the board">
      <fieldset>
        <legend>Stages</legend>
        {d.stagesAll.map((s) => <label key={s}><input type="checkbox" name="stage" value={s} defaultChecked={q.stages.includes(s)} /> {d.labels[s]}</label>)}
      </fieldset>
      <label>Metro
        <select name="metro" defaultValue={q.metro ?? ''}><option value="">All metros</option>{d.metros.map((m) => <option key={m.cbsa} value={m.cbsa}>{m.label}, {m.state}</option>)}<option value={ELSEWHERE}>Elsewhere</option></select>
      </label>
      <label>Kind of property
        <select name="type" defaultValue={q.type ?? ''}><option value="">All kinds</option>{d.types.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}</select>
      </label>
      <label>Grade band
        <select name="grade" defaultValue={q.grade ?? ''}><option value="">Any</option>{GRADE_BANDS.map((b) => <option key={b} value={b}>{GRADE_FILTER_WORDS[b]}</option>)}</select>
      </label>
      <label>Sort by
        <select name="sort" defaultValue={q.sort}>{SORTS.map((s) => <option key={s} value={s}>{SORT_WORDS[s]}</option>)}</select>
      </label>
      <label>Order
        <select name="dir" defaultValue={q.dir}>{DIRS.map((x) => <option key={x} value={x}>{DIR_WORDS[x]}</option>)}</select>
      </label>
      <button type="submit">Apply</button>
      <a href="/deals">Clear</a>
    </form>
  );
}

function Grade({ card }) {
  const g = card.grade;
  if (!g || g.unavailable) return <p className="muted small">{g?.text ?? 'Grade unavailable: the grade rules could not be read'}</p>;
  const cells = gradeCells(g);
  const standing = gradeStanding(g);
  return (
    <div className="small">
      {cells.parts.map((p) => {
        const conf = confidenceWords(g.parts[p.key].confidence);
        return <div key={p.key}>{p.title}: <b>{p.text}</b>{conf ? <span className="muted"> ({conf})</span> : null}</div>;
      })}
      <div className="muted">{cells.overall}</div>
      {cells.provisional ? <div><Chip kind="new">Provisional</Chip> <span className="muted">{standing.title ?? standing.text}</span></div> : null}
    </div>
  );
}

function Card({ card, q }) {
  return (
    <li className="card panel" id={`deal-${card.id}`}>
      <h4><a href={cardHref(card.id)}>{card.title}</a></h4>
      <p className="small muted">{card.typeLabel ?? NA} · {card.metroLabel ?? NA} · Unpaid balance {dollarsWhole(card.balance)}</p>
      <Grade card={card} />
      <p className="small">{card.run.ranOn ? <>Latest saved run {dateWords(card.run.ranOn)}: {card.run.notWorked ? NOT_WORKED_OUT : card.run.noBid ? 'no bid meets the target' : `highest bids ${dollarsWhole(card.run.bidLow)} to ${dollarsWhole(card.run.bidHigh)}`}{card.run.notWorked ? null : <> <Chip kind={card.run.provisional ? 'new' : 'done'}>{card.run.provisional ? 'Provisional' : 'Final'}</Chip></>}</> : 'No run saved yet'}</p>
      <p className="small">{daysWords(card.days)}. {lastMoveWords(card.lastMove)}.</p>
      <MoveForms id={card.id} expectFrom={card.expectFrom} seen={card.seen} options={card.options} q={q} />
    </li>
  );
}

function Column({ group, d, q }) {
  return (
    <section className="sec" aria-labelledby={`h-${group.stage}`}>
      <h3 id={`h-${group.stage}`}>{d.labels[group.stage]} ({group.cards.length})</h3>
      {group.cards.length ? <ul className="plainlist">{group.cards.map((c) => <Card key={c.id} card={c} q={q} />)}</ul> : <p className="muted small">Nothing here.</p>}
    </section>
  );
}

export default function Board({ d }) {
  const q = queryOfBoard(d.query);
  const g = d.groups;
  return (
    <>
      {d.notes.length ? <Note tone="info" role="note"><span>{d.notes.join(' ')}</span></Note> : null}
      {d.gradeUnavailable ? <Note tone="info" role="note"><span>Grade unavailable: the grade rules could not be read. Deals can still be moved; a move to Bid counts as having an incomplete grade.</span></Note> : null}
      {d.boardDefaults ? <Note tone="info" role="note"><span>The stage rules could not be read, so the built-in defaults are in use.</span></Note> : null}
      {d.areaFailed ? <Note tone="info" role="note"><span>The area facts could not be read, so the three area components of the grade read as not loaded on every card.</span></Note> : null}
      <Filters d={d} />
      <p className="small muted">{d.shown} of {d.total} deals shown. {GRADE_WORDS} The three parts are always shown together; the overall figure only beside them. A part with data on less than all of its inputs says so.</p>
      {d.anyDeals ? null : <p className="muted">No deals yet. Start one below.</p>}
      {g.open.map((x) => <Column key={x.stage} group={x} d={d} q={q} />)}
      <details className="sec">
        <summary>Closed deals: won, lost and passed ({g.closed.count})</summary>
        {g.closed.stages.map((x) => <Column key={x.stage} group={x} d={d} q={q} />)}
      </details>
      {g.unreadable.length ? (
        <section className="sec" aria-labelledby="h-unreadable">
          <h3 id="h-unreadable">Could not be read ({g.unreadable.length})</h3>
          <ul>{g.unreadable.map((c) => <li key={c.id}>{c.title} <span className="muted small">could not be read</span></li>)}</ul>
        </section>
      ) : null}
    </>
  );
}
