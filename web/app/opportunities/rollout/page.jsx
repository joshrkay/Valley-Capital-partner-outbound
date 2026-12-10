import { requirePrincipal } from '../../../lib/session.mjs';
import { countyRolloutData } from '../../../lib/opportunity-rollout.mjs';
import { ContextOnlyBanner, NotAuthorized, Problem, PageHead, Note } from '../../ui.jsx';

const n=x=>x===null||x===undefined?'Unknown':x.toLocaleString('en-US');
const p=x=>x===null||x===undefined?'Unknown':(x*100).toFixed(1)+'%';
export const metadata={title:'County rollout readiness · Valley Capital outbound'};
export default async function RolloutPage(){
  const r=await countyRolloutData(await requirePrincipal());
  if(r.kind==='denied')return <NotAuthorized email={r.email}/>;
  if(r.kind!=='ok')return <><ContextOnlyBanner/><Problem text={r.text}/></>;
  const d=r.d;
  return <>
    <ContextOnlyBanner/>
    <PageHead icon="chart" tone="t-mkt" eyebrow="Opportunities" title="County rollout readiness"
      lede="Compare independently measured coverage and yield by county. No source has been activated by this assessment."
      actions={<a className="btn" href="/opportunities">Back to research leads</a>}/>
    <div className="page">
      <Note tone="info">Status: <strong>{d.status}</strong>. {d.tentativeReason} An offline pilot import is not an activation. Assessment approval is not an activation or acquisition authorization.</Note>
      <p>Pilot {d.pilotStatus}; {d.weeksRecorded}/4 weeks recorded; {d.outages} unavailable weeks. Ranking: {d.rankingStatus}. Combined public sample cost: {d.combinedPublicCostUsd===null?'Unknown':'$'+n(d.combinedPublicCostUsd)}. County marginal cost requires independently allocated comparable evidence.</p>
      <div className="scroll"><table className="plain">
        <thead><tr><th>County</th><th>Eligible frame / representative sample</th><th>Parcel / debt / verified route coverage</th><th>Qualified property yield / distinct loan units (R,E)</th><th>Route check</th><th>Cost/lead</th><th>Pending gates</th></tr></thead>
        <tbody>{d.counties.map(c=><tr key={c.fips}>
          <td>{c.name}, {c.state} · {c.metro}{c.fips===d.tentativeCounty&&<div className="small muted">{d.status==='blocked'?'Tentative offline candidate':'Highest measured comparable cost efficiency'}</div>}</td>
          <td>{n(c.eligibleFrameN)} / {n(c.representativeSampleN)}</td>
          <td>{p(c.parcelCoverage)} / {p(c.debtCoverage)} / {p(c.verifiedRouteCoverage)}</td>
          <td>{c.propertyQualificationWithheld?'Withheld':p(c.qualifiedPropertyYield)} / {n(c.qualifiedLoanUnits.R)}, {n(c.qualifiedLoanUnits.E)}</td>
          <td>{c.routeAccuracy.correct}/{c.routeAccuracy.checked}</td>
          <td>{c.costPerIncrementalLeadUsd===null?'Unknown':'$'+n(c.costPerIncrementalLeadUsd)}</td>
          <td><strong>{c.status}</strong><div>{c.blockers.join(' · ')}</div>{c.status==='ready'&&<details><summary>Principal decision references</summary><div>Proof: {c.proofDigest}</div><div>Assessment: {c.assessmentDigest}</div></details>}</td>
        </tr>)}</tbody></table></div>
      <p className="small muted">Representative property rates are weighted by independently recorded sector frame sizes. R and enriched E loan counts are separate. Unknown is not zero; complete county ranking requires separately attributable incremental cost and comparable verified yield as well as rights, live checks and a principal decision.</p>
    </div>
  </>;
}
