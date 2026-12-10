// Published market benchmarks (docs/underwriting.md, "Published market benchmarks"): the stored aggregate figures for this deal's metro and kind of property, matched to its ZIP and
// county by the engine's own function. Each shows its definition, unit, scope, period, whether it is stale, and its publisher, link and the principal's approval. Display only.
import { CHOOSE, NONE_STORED, UNREADABLE, LOAD_FAILED, NO_MATCH, NOT_USED, STALE_WORDS, CURRENT_WORDS, wordOf, valueOf, unitOf, scopeOf, unmatchedWords, missingWords } from '../../../lib/deals-market.mjs';
import { dateWords } from '../../../lib/deals-view.mjs';
import { Chip } from '../../ui.jsx';

export default function MarketPanel({ d }) {
  const m = d.market;
  return (
    <section className="sec" aria-labelledby="h-market">
      <h2 id="h-market">Published market benchmarks</h2>
      {m.state === 'choose' ? <p className="muted">{CHOOSE}</p>
        : m.state === 'loadFailed' ? <p className="muted">{LOAD_FAILED}</p>
          : m.state === 'unreadable' ? <p className="muted">{UNREADABLE}</p>
            : m.state === 'none' ? <p className="muted">{NONE_STORED}</p>
              : (
                <>
                  <p className="muted small">{m.caveat} Evidence older than {m.staleAfterDays} days is marked stale for review; it does not establish current coverage. {NOT_USED}</p>
                  {m.state === 'noMatch' ? <p className="muted">{NO_MATCH}</p> : (
                    <div className="scroll"><table className="plain">
                      <thead><tr><th>Metric and definition</th><th className="num">Reported value and unit</th><th>Scope</th><th>Period and status</th><th>Source</th></tr></thead>
                      <tbody>{m.benchmarks.map((b) => (
                        <tr key={b.id}>
                          <th scope="row">{wordOf(b.metric)}<div className="small muted">{b.definition}</div></th>
                          <td className="num">{valueOf(b)}<div className="small muted">{unitOf(b)}</div></td>
                          <td>{scopeOf(b.scope)}</td>
                          <td>{dateWords(b.period.start)} to {dateWords(b.period.end)} <div>{b.status === 'stale' ? <Chip kind="new">{STALE_WORDS}</Chip> : <span className="small muted">{CURRENT_WORDS}</span>}</div></td>
                          <td><a href={b.source.url} target="_blank" rel="noreferrer">{b.source.title}</a><div className="small muted">{b.source.publisher}, retrieved {dateWords(b.source.retrievedOn)}</div><div className="small muted">Approved for internal use {dateWords(b.source.approval.on)}</div></td>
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
