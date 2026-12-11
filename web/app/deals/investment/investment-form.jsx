'use client';
import {useActionState} from 'react';
import {analyzeScenarioAction} from './actions.js';
const money=n=>Number.isFinite(n)?n.toLocaleString('en-US',{style:'currency',currency:'USD',maximumFractionDigits:0}):'Unknown';
const pct=n=>Number.isFinite(n)?(n*100).toFixed(1)+'%':'Unknown';
export default function InvestmentForm({today}){
 const [result,action,pending]=useActionState(analyzeScenarioAction,null);
 const template=JSON.stringify({schema:1,hurdle:.2,assumptionsAsOf:today,cases:[{id:'deal-0123456789',price:3000000,acquisitionCost:100000,probabilities:{dpo:.4,modify:.3,foreclose:.3}}]},null,2);
 const r=result?.report;
 return <>
 <section className="sec"><h2>Scenario assumptions</h2><p>Replace the illustrative deal ID, assumed purchase price, return hurdle and resolution probabilities with your own inputs. Probabilities must total 1. Add other stored deal IDs to compare them. No defaults represent market prices or measured probabilities.</p>
 <form action={action} className="panel"><label>Private scenario JSON<textarea name="scenario" required rows={15} defaultValue={template} maxLength={250000} style={{width:'100%',fontFamily:'monospace'}}/></label><button type="submit" disabled={pending}>{pending?'Analyzing…':'Analyze scenarios'}</button></form>
 {result?.kind==='error'?<p role="alert">{result.text}</p>:result?.kind==='denied'?<p role="alert">Access denied.</p>:null}</section>
 {r?<><section className="sec"><h2>Institutional research priorities</h2><p>Ranked by modeled NPV per conservative peak funding at a common hurdle of {pct(r.hurdle)}. These are hypothetical comparisons, not offers or investment decisions. {r.comparison.riskLimits?'Explicit downside and duration limits applied.':'No explicit downside or duration limits supplied.'}</p>
 {r.comparison.institutions.length?<div className="scroll"><table className="plain"><thead><tr><th>Account</th><th>Loans</th><th>Expected NPV</th><th>Combined worst NPV</th><th>Peak funding</th><th>NPV / funding</th></tr></thead><tbody>{r.comparison.institutions.map(x=><tr key={x.accountId}><td><a href={'/accounts/'+encodeURIComponent(x.accountId)}>{x.accountId}</a></td><td>{x.opportunities}</td><td>{money(x.expectedNpv)}</td><td>{money(x.worstNpv)}</td><td>{money(x.worstCapitalAtRisk)}</td><td>{pct(x.expectedNpvPerCapital)}</td></tr>)}</tbody></table></div>:<p>No eligible comparable institutional routes.</p>}
 <p>{r.comparison.excluded.length} excluded from ranking.</p></section>
 <section className="sec"><h2>Opportunity scenarios</h2>{r.cases.map(c=><article className="panel" key={c.id}><h3><a href={'/deals/'+c.id}>{c.id}</a> — {c.sector??'Unknown'}</h3>
 <p>Current modeled collateral value: {money(c.valuation?.base)}. {c.provisional?'Provisional or incomplete evidence.':'Underwriting inputs meet initial evidence checks.'}</p>
 <p>Note ceiling: {money(c.recovery?.indicativeCeiling)} · Expected NPV: {money(c.recovery?.expectedNpv)} · Worst NPV: {money(c.recovery?.worstNpv)} · Peak funding: {money(c.recovery?.worstCapitalAtRisk)} · Negative-NPV probability (assumed): {pct(c.recovery?.probabilityNegativeNpv)} · Expected duration: {Number.isFinite(c.recovery?.expectedMonths)?c.recovery.expectedMonths.toFixed(1)+' months':'Unknown'}</p>
 {!c.recovery?.ok?<p>{c.recovery?.reason}</p>:null}
 <p>Market-relative growth gap: {pct(c.market?.gap)} {c.market?.stale?'(stale)':''} · Property stabilization PV versus as-is: {money(c.stabilization?.presentValueVsAsIs)}</p>
 {c.market?.ok?<p>Market-matched endpoint: {c.market.marketMatchedEndMetric} {c.market.unit}; observed difference: {c.market.observedVsMarketMatched} {c.market.unit} (hypothetical comparison, not valuation).</p>:null}
 <p>Institutional route: {c.route?.status==='qualified'?c.route.accountId:c.route?.reason??'Unresolved'}</p>
 {r.comparison.excluded.find(x=>x.id===c.id)?<p>Excluded from ranking: {r.comparison.excluded.find(x=>x.id===c.id).reason}</p>:null}
 <details><summary>Evidence, modeled scenarios and assumptions</summary><pre style={{whiteSpace:'pre-wrap'}}>{JSON.stringify(c,null,2)}</pre></details></article>)}</section></>:null}
 </>;
}
