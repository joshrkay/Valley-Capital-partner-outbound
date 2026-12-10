import MarketBenchmarkPanel from './market-benchmarks.jsx';

const show=(v)=>v===null||v===undefined?'Unknown':String(v);
const factValue=(f)=>f.value===null?'Unknown':f.field==='income.occupancy'?`${(f.value*100).toFixed(1)}%`:f.field.startsWith('income.')?`$${f.value.toLocaleString('en-US')}`:String(f.value);

export default function CollateralReviewPanel({review:r}) {
  return <section className="sec panel" aria-labelledby="h-collateral-review">
    <h2 id="h-collateral-review">Independent collateral review</h2>
    <p className="small"><a href="/opportunities">Back to all leads</a></p>
    <p>{r.fit.rubric.approved?'Rubric approved; a principal must still decide the collateral fit.':'Rubric is proposed and unapproved. No positive fit or qualification can be inferred.'} This review is independent of the deal's grade and loan distress.</p>
    <ul>{r.fit.rubric.criteria.map(c=><li key={c.id}><strong>{c.label}:</strong> {c.guidance}</li>)}</ul>
    <h3>Location and property characteristics</h3>
    {r.properties.map((p,i)=><p key={i}>{show(p.name)} · {p.metroLabel} · {show(p.sector)} · Size: {show(p.size)} · Year built: {show(p.yearBuilt)}</p>)}
    <p>ZIP: {show(r.location.zip)}; County FIPS: {show(r.location.county)}</p>
    {r.portfolio?<p className="muted">Portfolio: single-property financials and area evidence cannot stand in for the entire collateral pool.</p>:null}
    {r.linkedDealId?<p><a href={`/deals/${r.linkedDealId}`}>Open the existing sourced deal record</a></p>:<p className="small muted">No exactly linked existing deal record is available. Use the Deal board to start from the stored source row and record verified facts.</p>}
    <h3>Property facts and indicative acquisition economics</h3>
    <table className="plain"><thead><tr><th>Field</th><th>Value</th><th>Source/as of</th></tr></thead><tbody>
      {[...r.propertyFacts,...r.economics].map(f=><tr key={f.field}><td>{f.label}</td><td>{factValue(f)}</td><td>{show(f.source)} · {show(f.asOf)}</td></tr>)}
    </tbody></table>
    <p className="small muted">NOI periods, operating condition and current acquisition price require independent verification. No bid or debt position is inferred here.</p>
    <h3>Market liquidity and area context</h3><p>{r.marketLiquidity.reason}</p>
    {r.area?<>
      <p className="small muted">{r.area.notice} {r.area.caveat}</p>
      {r.area.stale||r.area.refreshing?<p className="muted">Area data may be stale or refreshing; check each vintage.</p>:null}
      {(r.area.warnings??[]).map((w,i)=><p key={i}>{w}</p>)}
      <p>ACS period: {show(r.area.vintages.acs5?.period)}; CBP vintage: {show(r.area.vintages.cbp?.vintage)}</p>
      {['zip','county'].map(scope=><div key={scope}>
        <h4>{scope==='zip'?'ZIP area':'County'} aggregate facts</h4>
        {!r.area.facts[scope]?<p>Unknown</p>:<ul>{r.area.facts[scope].map(f=><li key={f.id}>{f.label}: {f.ok?show(f.value):'Unknown'} {f.ok?(`(${f.unit}; margin ${show(f.margin)})`):''}</li>)}</ul>}
      </div>)}
    </>:<p className="muted">No area facts could be read for this single collateral property.</p>}
    <MarketBenchmarkPanel evidence={r.benchmarks} unavailable={r.marketEvidenceUnavailable}/>
  </section>;
}
