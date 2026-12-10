import { requirePrincipal } from '../../../lib/session.mjs';
import { pilotReportData } from '../../../lib/opportunity-pilot.mjs';
import { ContextOnlyBanner, NotAuthorized, Problem, PageHead, Note } from '../../ui.jsx';

const percent=(v)=>v===null||v===undefined?'N/A':`${(v*100).toFixed(1)}%`;
const money=(v)=>v===null||v===undefined?'Unknown':`$${v.toLocaleString('en-US')}`;
export const metadata={title:'Source coverage pilot · Valley Capital outbound'};

export default async function PilotReport(){
 const r=await pilotReportData(await requirePrincipal());
 if(r.kind==='denied')return <NotAuthorized email={r.email}/>;
 if(r.kind!=='ok')return <><ContextOnlyBanner/><Problem text={r.text}/></>;
 const d=r.d;
 return <>
  <ContextOnlyBanner/>
  <PageHead icon="chart" tone="t-mkt" eyebrow="Opportunities" title="Four-week source coverage pilot"
   lede="Counts-only measurement of the same frozen sample across approved sources. A measured field is not a loan acquisition authorization."
   actions={<a className="btn" href="/opportunities">Back to research leads</a>}/>
  <div className="page">
   <p><a className="btn" href="/opportunities/rollout">County rollout readiness</a></p>
   <Note tone="info" role="note">Pilot status: <strong>{d.status}</strong>. No data purchase, source activation or outreach is authorized by this comparison.</Note>
   {d.status==='not-run'?<p>{d.reason}</p>:<>
    <p>Window: {d.window.start} – {d.window.end}; assessor frame: {d.frame}; recorder: {d.recorder}.</p>
    {d.status==='degraded'?<p className="muted">Coverage is incomplete by design because a source or independent frame is unavailable; do not claim full county coverage.</p>:null}
    <h2>Frozen representative allocation</h2>
    <div className="scroll"><table className="plain"><thead><tr><th>County / sector</th><th>Frame</th><th>Target</th><th>Sample</th><th>Shortage</th></tr></thead><tbody>
     {d.frameCounts.map(c=><tr key={c.county+':'+c.sector}><td>{c.county} · {c.sector}</td><td>{c.frameN??'Unavailable'}</td><td>{c.target}</td><td>{c.sampleN}</td><td>{c.shortage}</td></tr>)}
    </tbody></table></div>
    {Object.entries(d.sources).map(([source,s])=><section className="sec" key={source}>
     <h2>{source==='public'?'Public-source baseline':'Approved sample: '+source}</h2>
     <p>{s.weeksRecorded}/4 weeks recorded · last status {s.lastStatus} · latest date {s.lastObservedOn??'Unknown'} · {s.researchMinutes} research minutes · {money(s.costUsd)} observed direct cost.</p>
     <div className="scroll"><table className="plain"><thead><tr><th>Week/date</th><th>Status</th><th>Observations</th><th>Research minutes</th><th>Cost</th></tr></thead><tbody>{s.weekly.map(w=><tr key={w.week}><td>{w.week} · {w.observedOn}</td><td>{w.status}</td><td>{w.observations}</td><td>{w.researchMinutes}</td><td>{money(w.costUsd)}</td></tr>)}</tbody></table></div>
     {s.groups.map(g=><section key={g.stratum+g.kind+g.sector+g.county}>
      <h3>{g.stratum} · {g.kind} · {g.sector} · {g.county} ({g.count} units)</h3>
      <p className="small muted">Independently checked route assertions: {g.routeAccuracy.correct}/{g.routeAccuracy.checked} ({percent(g.routeAccuracy.rate)}).</p>
      <div className="scroll"><table className="plain"><thead><tr><th>Field</th><th>Applicable</th><th>Valid</th><th>Unknown</th><th>Stale</th><th>Conflict</th><th>Unavailable</th><th>N/A</th><th>Coverage</th><th>Vintage</th></tr></thead><tbody>
       {Object.entries(g.metrics).map(([name,m])=><tr key={name}><td>{name}</td><td>{m.applicable}</td><td>{m.valid}</td><td>{m.unknown}</td><td>{m.stale}</td><td>{m.conflicted}</td><td>{m.unavailable}</td><td>{m.notApplicable}</td><td>{m.withheld==='property-to-loan-link-unverified'?'Withheld — property-to-loan link unverified':percent(m.coverage)}</td><td>{m.vintage.earliest??'Unknown'} – {m.vintage.latest??'Unknown'}</td></tr>)}
      </tbody></table></div>
     </section>)}
    </section>)}
    <h2>Incremental licensed-sample comparison</h2>
    {Object.keys(d.comparisons).length===0?<p>No authorized four-week comparison is available.</p>:Object.entries(d.comparisons).map(([label,c])=><section key={label}>
     <h3>{label}</h3>
     {c.publicBaselineDegraded?<p className="muted">Public baseline is degraded; do not infer complete incremental market coverage.</p>:null}
     <p>R: {c.byStratum.R.incrementalQualifiedLoans} additional qualified loan units; E: {c.byStratum.E.incrementalQualifiedLoans} additional qualified loan units.</p>
     {['R','E'].map(stratum=><div key={stratum}>
      <h4>{stratum} — newly valid fields</h4>
      <p>{c.byStratum[stratum].incrementalVerifiedRoutes} distinct loan units with a newly verified role.</p>
      <ul>{Object.entries(c.byStratum[stratum].incrementalFields).map(([field,count])=><li key={field}>{field}: {count}</li>)}</ul>
     </div>)}
     <p>Observed trial cost {money(c.totalCostUsd)}; per incremental qualified loan {money(c.costPerIncrementalQualifiedLoanUsd)}; annual quote {money(c.annualQuoteUsd)}.</p>
     <p>Annual quote compared with pre-approved ceiling: {c.annualBudgetPass===null?'Unknown':c.annualBudgetPass?'Within ceiling':'Above ceiling'}. Sample marginal cost compared with pre-approved ceiling: {c.marginalBudgetPass===null?'Unknown':c.marginalBudgetPass?'Within ceiling':'Above ceiling'}.</p>
     <p className="muted">Purchase not authorized.</p>
    </section>)}
    <ul className="small muted">{d.notes.map(n=><li key={n}>{n}</li>)}</ul>
   </>}
  </div>
 </>;
}
