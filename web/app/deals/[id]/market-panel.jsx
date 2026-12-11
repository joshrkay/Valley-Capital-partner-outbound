// Published market benchmarks (docs/underwriting.md, "Published market benchmarks"): the stored aggregate figures for this deal's metro and kind of property, matched to its ZIP and
// county by the engine's own function. Each shows its definition, unit, scope, period, whether it is stale, and its publisher, link and the principal's approval. Display only.
// No import from ui.jsx, so the panel can be rendered to static markup in a test (web/test/render-jsx.mjs).
import { CHOOSE, NONE_STORED, EMPTY_FILE, UNREADABLE, RULES_UNREADABLE, LOAD_FAILED, NONE_FOR_KIND, NO_SCOPE_MATCH, NOT_USED, STALE_WORDS, CURRENT_WORDS, NEW_TAB, CAPTION, wordOf, valueOf, unitOf, scopeOf, rowKey, unmatchedWords, leftOutMode, missingWords } from '../../../lib/deals-market.mjs';
import { dateWords } from '../../../lib/deals-view.mjs';
import { FORM_TITLE, FORM_HELP, NO_SUBMARKETS, RECORDED_TITLE, RECORDED_NOT_USED, SUBMARKET_SCOPE, LIST_UNREADABLE, BASIS_NOTE, recordedWords } from '../../../lib/deals-submarket.mjs';

const ONLY = { choose: CHOOSE, loadFailed: LOAD_FAILED, rulesUnreadable: RULES_UNREADABLE, unreadable: UNREADABLE, none: NONE_STORED, empty: EMPTY_FILE };

// `actions`: { record, remove }, the server actions (web/app/deals/actions.js), handed in by the page so the panel itself imports nothing that needs the session.
function RecordedList({ d, actions }) {
  if (d.submarkets?.listUnreadable) return <p className="muted">{LIST_UNREADABLE}</p>;
  const list = d.submarkets?.recorded ?? [];
  if (!list.length) return null;
  const sources = d.sources ?? {};
  return (
    <div>
      <h3>{RECORDED_TITLE}</h3>
      <ul>{list.map((r) => (
        <li key={`${r.entry.metro}-${r.entry.type}-${r.entry.publisher}`}>
          {r.used ? null : <b>{RECORDED_NOT_USED}: </b>}{recordedWords(r.entry, sources[r.entry.source] ?? r.entry.source, dateWords(r.entry.asOf))}
          {r.used ? null : <> <span className="muted small">{r.reason}</span></>}
          <form action={actions?.remove} className="inline">
            <input type="hidden" name="id" value={d.deal.id} /><input type="hidden" name="seen" value={d.deal.updatedAt} />
            <input type="hidden" name="metro" value={r.entry.metro} /><input type="hidden" name="type" value={r.entry.type} /><input type="hidden" name="publisher" value={r.entry.publisher} />
            <button type="submit">Remove<span className="sr"> {r.entry.name}, {r.entry.publisher}</span></button>
          </form>
        </li>
      ))}</ul>
    </div>
  );
}

function RecordForm({ d, actions }) {
  const pairs = d.submarkets?.pairs ?? [];
  if (!pairs.length) return <p className="muted small">{NO_SUBMARKETS}</p>;
  const byPublisher = [...new Set(pairs.map((x) => x.publisher))];
  return (
    <form action={actions?.record} aria-label={FORM_TITLE}>
      <h3>{FORM_TITLE}</h3>
      <p className="muted small">{FORM_HELP}</p>
      <input type="hidden" name="id" value={d.deal.id} /><input type="hidden" name="seen" value={d.deal.updatedAt} />
      <input type="hidden" name="metro" value={d.deal.property.metro} /><input type="hidden" name="type" value={d.deal.property.type} />
      <label>Sub-market <select name="pair" required defaultValue="">
        <option value="" disabled>Choose one</option>
        {byPublisher.map((pub) => (
          <optgroup key={pub} label={pub}>{pairs.filter((x) => x.publisher === pub).map((x) => <option key={x.name} value={JSON.stringify([x.publisher, x.name])}>{x.name}</option>)}</optgroup>
        ))}
      </select></label>
      {' '}<label>Where you learned it <select name="source" defaultValue="principal_estimate">{Object.entries(d.sources ?? {}).map(([k, label]) => <option key={k} value={k}>{label}</option>)}</select></label>
      {' '}<label>As of <input type="date" name="asOf" defaultValue={d.today} max={d.today} required /></label>
      {' '}<button type="submit">Record</button>
    </form>
  );
}

export default function MarketPanel({ d, actions }) {
  const m = d.market;
  const names = { metros: d.metros, counties: d.counties };
  const showForm = ['matches', 'noneForKind', 'noScopeMatch'].includes(m.state) && !d.submarkets?.listUnreadable;
  return (
    <section className="sec" aria-labelledby="h-market">
      <h2 id="h-market">Published market benchmarks</h2>
      {ONLY[m.state] ? <p className="muted">{ONLY[m.state]}</p> : (
        <>
          <p className="muted small">{m.caveat} Evidence older than {m.staleAfterDays} days is marked stale for review; it does not establish current coverage. {NOT_USED}</p>
          {m.state === 'noneForKind' ? <p className="muted">{NONE_FOR_KIND}</p> : m.state === 'noScopeMatch' ? <p className="muted">{NO_SCOPE_MATCH}</p> : (
            <div className="scroll"><table className="plain">
              <caption className="sr">{CAPTION}</caption>
              <thead><tr><th scope="col">Metric</th><th scope="col">Definition</th><th scope="col" className="num">Published aggregate value</th><th scope="col">Scope</th><th scope="col">Period and status</th><th scope="col">Source</th></tr></thead>
              <tbody>{m.benchmarks.map((b, i) => (
                <tr key={rowKey(b, i)} className={b.recorded ? 'recorded' : undefined}>
                  <th scope="row">{wordOf(b.metric)}</th>
                  <td className="small muted">{b.definition}</td>
                  <td className="num">{valueOf(b)}<div className="small muted">{unitOf(b)}</div></td>
                  <td>{b.recorded ? <><b>{SUBMARKET_SCOPE}: {b.recorded.name}</b><div className="small muted">{recordedWords(b.recorded, (d.sources ?? {})[b.recorded.source] ?? b.recorded.source, dateWords(b.recorded.asOf))}</div></> : scopeOf(b.scope, names)}</td>
                  <td>{dateWords(b.period.start)} to {dateWords(b.period.end)} <div>{b.status === 'stale' ? <span className="chip new">{STALE_WORDS}</span> : <span className="small muted">{CURRENT_WORDS}</span>}</div></td>
                  <td><a href={b.source.url} target="_blank" rel="noreferrer">{b.source.title}<span className="sr">{NEW_TAB}</span></a><div className="small muted">{b.source.publisher}, retrieved {dateWords(b.source.retrievedOn)}</div><div className="small muted">Approved for internal use {dateWords(b.source.approval.on)}</div></td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
          {m.missing.length ? <p className="small muted">{missingWords(m.missing)}</p> : null}
          {m.unmatchedScopeCount ? <p className="small muted">{unmatchedWords(m.unmatchedScopeCount, leftOutMode(d.submarkets))}</p> : null}
        </>
      )}
      <RecordedList d={d} actions={actions} />
      {showForm ? <RecordForm d={d} actions={actions} /> : null}
      {d.opportunityLink && (showForm || (d.submarkets?.recorded ?? []).length) ? <p className="muted small">{BASIS_NOTE}</p> : null}
    </section>
  );
}
