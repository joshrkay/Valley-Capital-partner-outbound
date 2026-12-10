const word=(v)=>String(v).replace(/[_-]/g,' ');
const scope=(s)=>s.kind==='metro'?`Metro ${s.code}`:s.kind==='county'?`County FIPS ${s.code}`:s.kind==='zip'?`ZIP ${s.code}`:s.name;
const amount=(b)=>b.unit==='share'?`${(b.value*100).toFixed(1)}%`:b.value.toLocaleString('en-US');
export default function MarketBenchmarkPanel({evidence,unavailable=false}) {
 return <section className="sec" aria-labelledby="h-benchmarks">
  <h3 id="h-benchmarks">Published commercial market benchmarks</h3>
  {unavailable?<p className="muted">Stored benchmarks could not be read or validated. Market figures are unknown.</p>:
   !evidence?.sourcePresent?<p className="muted">No approved manually imported market evidence is stored. Market figures are unknown.</p>:<>
    <p className="small muted">{evidence.caveat} Evidence older than {evidence.staleAfterDays} days is marked stale for review; it does not establish current coverage.</p>
    {evidence.properties.map((p,i)=><section key={i} aria-label={`Market evidence for property ${i+1}`}>
      <h4>Property {i+1} · {word(p.sector)} · metro {p.metro}</h4>
      {p.benchmarks.length?<div className="scroll"><table className="plain"><thead><tr><th>Metric / definition</th><th>Reported value / unit</th><th>Scope</th><th>Period / status</th><th>Source</th></tr></thead><tbody>
       {p.benchmarks.map(b=><tr key={b.id}><td>{word(b.metric)}<div className="small muted">{b.definition}</div></td><td>{amount(b)}<div className="small muted">{word(b.unit)}</div></td><td>{scope(b.scope)}</td><td>{b.period.start} – {b.period.end}<div className="small">{b.status==='stale'?'Stale; review before use':'Within review window'}</div></td><td>
        <a href={b.source.url} target="_blank" rel="noreferrer">{b.source.title}</a><div className="small muted">{b.source.publisher} · Retrieved {b.source.retrievedOn}</div><div className="small muted">Manual internal-use approval {b.source.approval.on}</div></td></tr>)}
      </tbody></table></div>:<p className="muted">No geographically matched benchmark evidence.</p>}
      {p.missing.length?<p className="small muted">Unknown current metrics: {p.missing.map(word).join(', ')}.</p>:null}
      {p.unmatchedScopeCount?<p className="small muted">{p.unmatchedScopeCount} report value(s) were not geographically matched. No named submarket assignment is inferred.</p>:null}
    </section>)}
   </>}
 </section>;
}
