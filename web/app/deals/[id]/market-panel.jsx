// Published market benchmarks (docs/underwriting.md, "Published market benchmarks"): the stored aggregate figures for this deal's metro and kind of property, matched to its ZIP and
// county by the engine's own function. Each shows its definition, unit, scope, period, whether it is stale, and its publisher, link and the principal's approval. Display only.
// No import from ui.jsx, so the panel can be rendered to static markup in a test (web/test/render-jsx.mjs).
import { CHOOSE, NONE_STORED, EMPTY_FILE, UNREADABLE, RULES_UNREADABLE, LOAD_FAILED, NONE_FOR_KIND, NO_SCOPE_MATCH, NOT_USED, STALE_WORDS, CURRENT_WORDS, NEW_TAB, CAPTION, wordOf, valueOf, unitOf, scopeOf, rowKey, unmatchedWords, missingWords } from '../../../lib/deals-market.mjs';
import { dateWords } from '../../../lib/deals-view.mjs';

const ONLY = { choose: CHOOSE, loadFailed: LOAD_FAILED, rulesUnreadable: RULES_UNREADABLE, unreadable: UNREADABLE, none: NONE_STORED, empty: EMPTY_FILE };

export default function MarketPanel({ d }) {
  const m = d.market;
  const names = { metros: d.metros, counties: d.counties };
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
                <tr key={rowKey(b, i)}>
                  <th scope="row">{wordOf(b.metric)}</th>
                  <td className="small muted">{b.definition}</td>
                  <td className="num">{valueOf(b)}<div className="small muted">{unitOf(b)}</div></td>
                  <td>{scopeOf(b.scope, names)}</td>
                  <td>{dateWords(b.period.start)} to {dateWords(b.period.end)} <div>{b.status === 'stale' ? <span className="chip new">{STALE_WORDS}</span> : <span className="small muted">{CURRENT_WORDS}</span>}</div></td>
                  <td><a href={b.source.url} target="_blank" rel="noreferrer">{b.source.title}<span className="sr">{NEW_TAB}</span></a><div className="small muted">{b.source.publisher}, retrieved {dateWords(b.source.retrievedOn)}</div><div className="small muted">Approved for internal use {dateWords(b.source.approval.on)}</div></td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
          {m.missing.length ? <p className="small muted">{missingWords(m.missing)}</p> : null}
          {m.unmatchedScopeCount ? <p className="small muted">{unmatchedWords(m.unmatchedScopeCount)}</p> : null}
        </>
      )}
    </section>
  );
}
