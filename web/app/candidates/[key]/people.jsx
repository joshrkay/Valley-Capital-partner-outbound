// "People at this bank" on a bank's page (docs/people-directory.md): one row per seat with who the tool has already seen there and the pages that say
// so, then the people whose title matches no seat. The one form queues a rebuild of this bank's list (web/lib/people-actions.mjs); nothing else here writes. A server component with no data of its own: the
// seat table comes from the page (candidateDetail, read as the signed-in principal), and web/lib/people-view.mjs picks and formats it.
// The LinkedIn link is a plain link a principal opens in their own browser; this page never requests it.
import { peopleCard } from '../../../lib/people-view.mjs';
import { Tile } from '../../icons.jsx';
import { rebuildPeopleAction } from './people-actions.js';

function Holder({ h }) {
  return (
    <li>
      <span>
        <b>{h.name}</b>{h.titleKnown ? <>, {h.title}</> : <span className="muted">, {h.title}</span>}{h.marker ? <span className="muted"> ({h.marker})</span> : null}
        {h.badges.map((b) => <span key={b.id} className="pill">{b.label}</span>)}
      </span>
      <span className="rel-m">
        {h.sourceLine}
        {h.sources.length ? (
          <>
            {' ('}
            {h.sources.map((s, i) => (
              <span key={s.href}>{i ? ', ' : ''}<a href={s.href} target="_blank" rel="noreferrer noopener nofollow">{s.host}</a> <span className="xs muted">{s.date}</span></span>
            ))}
            {')'}
          </>
        ) : null}
      </span>
      {h.disagreeNote ? <span className="rel-m">{h.disagreeNote}{h.titles.length ? <> {h.titles.join('; ')}.</> : null}</span> : null}
      {h.multiSeatNote ? <span className="rel-m">{h.multiSeatNote}</span> : null}
      {h.sameAs.map((n) => <span key={n} className="rel-m">{n}</span>)}
      <span className="rel-m">{h.lastSeen}</span>
      {h.linkedIn ? <span className="rel-m xs"><a href={h.linkedIn.href} target={h.linkedIn.target} rel={h.linkedIn.rel}>{h.linkedIn.label}</a></span> : null}
    </li>
  );
}

export function PeopleCard({ table, bankKey = null, job = null }) {
  const c = peopleCard(table);
  if (!c) return null;
  return (
    <section className="card" aria-labelledby="h-people">
      <div className="card-head"><Tile icon="people" tone="t-net" size="sm" /><h2 id="h-people">{c.title}</h2></div>
      <p className="card-body xs muted">{c.context}</p>
      {c.blocked ? <p className="card-body">{c.blocked}</p> : null}
      {!c.built && !c.blocked ? <p className="card-body muted">{c.builtLine}</p> : null}
      <ul className="rel-list">
        {c.rows.map((r) => (
          <li key={r.id}>
            <span><b>{r.label}</b></span>
            {r.empty ? <span className="rel-m muted">{r.nobody}</span> : null}
            {r.empty ? null : <ul className="rel-list">{r.holders.map((h) => <Holder key={h.key} h={h} />)}</ul>}
          </li>
        ))}
        {c.unplaced.length ? (
          <li>
            <span><b>Not placed in a seat</b></span>
            <span className="rel-m muted">{c.unplacedNote}</span>
            <ul className="rel-list">{c.unplaced.map((h) => <Holder key={h.key} h={h} />)}</ul>
          </li>
        ) : null}
      </ul>
      {c.candidates.length ? (
        <>
          <h3 className="card-body">Candidates</h3>
          <p className="card-body xs muted">{c.candidatesNote}</p>
          <ul className="rel-list">{c.candidates.map((h) => <li key={h.key}><span className="rel-m xs muted">{h.seatLabel ? `Title suggests: ${h.seatLabel}` : 'Title matches no seat'}</span><ul className="rel-list"><Holder h={h} /></ul></li>)}</ul>
        </>
      ) : null}
      {c.refusedLine ? <p className="card-body xs muted">{c.refusedLine}</p> : null}
      {c.skippedLine ? <p className="card-body xs muted">{c.skippedLine}</p> : null}
      {c.hiddenLine ? <p className="card-body xs muted">{c.hiddenLine}</p> : null}
      <ul className="card-body xs muted">{c.legend.map((l) => <li key={l.id}><b>{l.label}:</b> {l.help}</li>)}</ul>
      {c.built ? <p className="card-body xs muted">{c.builtLine}</p> : null}
      {bankKey ? (
        <form action={rebuildPeopleAction} className="card-body row">
          <input type="hidden" name="key" value={bankKey} />
          <button type="submit" className="btn">Rebuild this list</button>
          {job ? <span className="small muted">{job.line}</span> : null}
        </form>
      ) : null}
    </section>
  );
}
