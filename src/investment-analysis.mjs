// Principal-only scenario calculations. No model calls, network, purchase recommendation,
// probability calibration or outreach action. All probabilities and future assumptions are hypothetical.
import { cents, r6, presentValue } from './underwrite.mjs';
import { validYmd } from './dealfields.mjs';
const fail=reason=>({ok:false,reason});
const finite=(n,min=0,max=1e12)=>typeof n==='number'&&Number.isFinite(n)&&n>=min&&n<=max;
const ref=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(x);
const dayDiff=(a,b)=>(Date.parse(b)-Date.parse(a))/86400000;
const scopeMatches=(s,p)=>s?.kind==='metro'&&s.code===p.metro||s?.kind==='county'&&s.code===p.countyFips||s?.kind==='zip'&&s.code===p.zip;
const metricAllowed={hospitality:{sale_price_per_key:'usd-per-key',revpar:'usd-per-available-room-night',adr:'usd-per-occupied-room-night',occupancy:'share'},multifamily:{sale_price_per_unit:'usd-per-unit',asking_rent:'usd-per-unit-month',effective_rent:'usd-per-unit-month'},retail:{sale_price_per_sf:'usd-per-sf',asking_rent:'usd-per-sf-year',effective_rent:'usd-per-sf-year'}};
const obsValid=o=>o&&finite(o.value)&&validYmd(o.start)&&validYmd(o.end)&&o.start<=o.end&&ref(o.sourceRef);
const sameScope=(a,b)=>a?.kind===b?.kind&&a?.code===b?.code;
export function marketRelative({property,records=[],input,now}) {
 if(!input||!property||!validYmd(now)||!Object.hasOwn(metricAllowed[property.sector]??{},input.metric)||metricAllowed[property.sector][input.metric]!==input.unit)return fail('A matching property and market metric and unit are required.');
 const a=input.propertyStart,z=input.propertyEnd;
 if(!obsValid(a)||!obsValid(z)||a.value<=0||z.end>now||a.end>=z.start)return fail('Two dated, sourced property observations with positive baseline and nonoverlapping periods are required.');
 if(Math.abs(dayDiff(a.start,a.end)-dayDiff(z.start,z.end))>1)return fail('Property reporting periods must have comparable duration.');
 const find=id=>{const rows=records.filter(r=>r.id===id);return rows.length===1?rows[0]:null;};
 const m0=find(input.marketStartId),m1=find(input.marketEndId);
 const match=(r,o)=>r&&r.metro===property.metro&&r.sector===property.sector&&r.metric===input.metric&&r.unit===input.unit&&scopeMatches(r.scope,property)&&r.period?.start===o.start&&r.period?.end===o.end&&r.source?.approval?.internalUse===true&&finite(r.value)&&typeof r.definition==='string'&&!!r.definition&&typeof r.source.publisher==='string'&&!!r.source.publisher;
 if(!match(m0,a)||!match(m1,z)||m0.value<=0||!sameScope(m0.scope,m1.scope)||m0.definition!==m1.definition||m0.source.publisher!==m1.source.publisher)return fail('Market series must match the same scope, metric, definition, publisher and property reporting periods.');
 if(input.unit==='share'&&[a,z,m0,m1].some(x=>x.value>1))return fail('Shares must be between zero and one.');
 const p=a.value===0?null:z.value/a.value-1,m=m1.value/m0.value-1;
 return {ok:true,metric:input.metric,unit:input.unit,scope:m0.scope,propertyGrowth:r6(p),marketGrowth:r6(m),gap:r6(p-m),marketMatchedEndMetric:r6(a.value*(1+m)),observedVsMarketMatched:r6(z.value-a.value*(1+m)),property:[a,z].map(x=>({value:x.value,start:x.start,end:x.end,sourceRef:x.sourceRef})),market:[m0,m1].map(x=>({id:x.id,value:x.value,period:x.period,publisher:x.source.publisher,url:x.source.url})),stale:dayDiff(z.end,now)>365,caveat:'Relative change is descriptive. Market-matched endpoint is a hypothetical benchmark, not a property valuation, recoverable upside or causation.'};
}
export function stabilizationCase({asIsValue,assumptions:a,hurdle}) {
 if(!a||!finite(asIsValue,1)||!finite(hurdle,0,1)||!finite(a.targetAnnualNcf,1)||!finite(a.exitCapRate,.001,1)||!Number.isInteger(a.months)||a.months<1||a.months>120||!finite(a.capitalCost)||!finite(a.monthlyCarry)||!finite(a.sellingCostRate,0,1))return fail('Explicit valid stabilization assumptions and an as-is value are required.');
 const stabilized=a.targetAnnualNcf/a.exitCapRate;
 const proceeds=stabilized*(1-a.sellingCostRate);
 const flows=[{month:0,amount:-a.capitalCost},...Array.from({length:a.months},(_,i)=>({month:i+1,amount:-a.monthlyCarry})),{month:a.months,amount:proceeds}];
 const pv=presentValue(hurdle,flows);
 return {ok:true,stabilizedValue:cents(stabilized),nominalNetValue:cents(proceeds-a.capitalCost-a.monthlyCarry*a.months),presentValue:cents(pv),presentValueVsAsIs:cents(pv-asIsValue),assumptions:{targetAnnualNcf:a.targetAnnualNcf,exitCapRate:a.exitCapRate,months:a.months,capitalCost:a.capitalCost,monthlyCarry:a.monthlyCarry,sellingCostRate:a.sellingCostRate},caveat:'Hypothetical property ownership case only. Does not establish title, entitlement to upside, note recovery or feasibility.'};
}
const SCENARIOS=['dpo','modify','foreclose'];
export function recoveryComparison({exits,probabilities,hurdle,price,acquisitionCost=0}) {
 if(!finite(hurdle,0,1)||!probabilities||Object.keys(probabilities).length!==SCENARIOS.length||!SCENARIOS.every(k=>finite(probabilities[k],0,1))||Math.abs(SCENARIOS.reduce((s,k)=>s+probabilities[k],0)-1)>1e-8)return fail('Explicit mutually exclusive recovery probabilities totaling one and a common hurdle are required.');
 if(!finite(acquisitionCost)||price!==null&&price!==undefined&&!finite(price,1))return fail('An assumed acquisition price must be positive.');
 const scenarios=[];
 for(const key of SCENARIOS){
  const probability=probabilities[key],exit=exits?.[key];
  if(probability===0)continue;
  if(!exit?.ok||!Number.isInteger(exit.months)||exit.months<1||exit.months>360||!Array.isArray(exit.flows)||!exit.flows.length||exit.flows.some(f=>!Number.isInteger(f.month)||f.month<0||f.month>exit.months||!finite(f.amount,-1e12)))return fail('A positive-probability recovery scenario lacks valid cash flows.');
  const pv=presentValue(hurdle,exit.flows);
  let peak=null,net=null;
  if(price!=null){
   // Conservative peak funding: costs in a month occur before receipts.
   let cash=-price-acquisitionCost;peak=price+acquisitionCost;
   for(let m=0;m<=exit.months;m++){
    const flows=exit.flows.filter(f=>f.month===m);
    cash+=flows.filter(f=>f.amount<0).reduce((s,f)=>s+f.amount,0);peak=Math.max(peak,-cash);
    cash+=flows.filter(f=>f.amount>=0).reduce((s,f)=>s+f.amount,0);
   }
   net=cash;
  }
  scenarios.push({key,probability,months:exit.months,pv,peak,net});
 }
 const expected=scenarios.reduce((s,x)=>s+x.probability*x.pv,0),worst=Math.min(...scenarios.map(x=>x.pv));
 return {ok:true,probabilityBasis:'hypothetical',indicativeCeiling:cents(expected-acquisitionCost),noPositiveCeiling:expected-acquisitionCost<=0,expectedMonths:r6(scenarios.reduce((s,x)=>s+x.probability*x.months,0)),price:price??null,acquisitionCost,
  expectedNpv:price==null?null:cents(expected-price-acquisitionCost),worstNpv:price==null?null:cents(worst-price-acquisitionCost),probabilityNegativeNpv:price==null?null:r6(scenarios.filter(x=>x.pv<price+acquisitionCost).reduce((s,x)=>s+x.probability,0)),
  worstCapitalAtRisk:price==null?null:cents(Math.max(...scenarios.map(x=>x.peak))),
  worstNominalNet:price==null?null:cents(Math.min(...scenarios.map(x=>x.net))),
  scenarios:scenarios.map(x=>({key:x.key,probability:x.probability,months:x.months,presentValue:cents(x.pv),npv:price==null?null:cents(x.pv-price-acquisitionCost),peakFunding:cents(x.peak??NaN),nominalNet:cents(x.net??NaN)})),
  caveat:'Scenario-weighted PV using stated assumptions, not calibrated probability, quoted price, expected IRR or purchase recommendation.'};
}
export function rankInstitutionalOpportunities(rows,hurdle,riskLimits=null){
 if(riskLimits!==null&&(!finite(riskLimits.maxNegativeNpvProbability,0,1)||!finite(riskLimits.maxWorstNpvLossPerCapital,0,10)||!finite(riskLimits.maxExpectedMonths,1,360)))throw new Error('Invalid explicit comparison risk limits.');
 const counts=new Map(),ids=new Map();
 for(const r of rows){counts.set(r.loanId,(counts.get(r.loanId)??0)+1);ids.set(r.id,(ids.get(r.id)??0)+1);}
 const ranked=[],excluded=[];
 for(const r of rows){
  const e=r.recovery;let reason=null;
  if(!r.loanId||counts.get(r.loanId)!==1||ids.get(r.id)!==1)reason='loan identity unresolved or duplicated';
  else if(r.provisional!==false)reason='provisional assumptions or incomplete evidence';
  else if(r.route?.status!=='qualified'||!r.route.accountId)reason='no current verified institutional route';
  else if(!finite(hurdle,0,1)||r.hurdle!==hurdle||!e?.ok||!finite(e.expectedNpv,-1e12)||!finite(e.worstNpv,-1e12)||!finite(e.worstCapitalAtRisk,1))reason='not comparable at the common hurdle and assumed price';
  else if(e.expectedNpv<=0)reason='nonpositive modeled NPV at assumed price';
  else if(riskLimits&&(!finite(e.probabilityNegativeNpv,0,1)||!finite(e.expectedMonths,1,360)||e.probabilityNegativeNpv>riskLimits.maxNegativeNpvProbability||Math.max(0,-e.worstNpv)/e.worstCapitalAtRisk>riskLimits.maxWorstNpvLossPerCapital||e.expectedMonths>riskLimits.maxExpectedMonths))reason='outside explicitly stated modeled downside or duration limits';
  if(reason){excluded.push({id:r.id,reason});continue;}
  ranked.push({id:r.id,loanId:r.loanId,accountId:r.route.accountId,expectedNpv:e.expectedNpv,worstNpv:e.worstNpv,worstCapitalAtRisk:e.worstCapitalAtRisk,expectedNpvPerCapital:r6(e.expectedNpv/e.worstCapitalAtRisk),expectedMonths:e.expectedMonths??null,probabilityNegativeNpv:e.probabilityNegativeNpv??null});
 }
 ranked.sort((a,b)=>b.expectedNpvPerCapital-a.expectedNpvPerCapital||b.expectedNpv-a.expectedNpv||a.id.localeCompare(b.id));
 const groups=new Map();
 for(const r of ranked){const g=groups.get(r.accountId)??{accountId:r.accountId,opportunities:0,expectedNpv:0,worstCapitalAtRisk:0,worstNpv:0};g.opportunities++;g.expectedNpv+=r.expectedNpv;g.worstCapitalAtRisk+=r.worstCapitalAtRisk;g.worstNpv+=r.worstNpv;groups.set(r.accountId,g);}
 const institutions=[...groups.values()].map(g=>({...g,expectedNpv:cents(g.expectedNpv),worstNpv:cents(g.worstNpv),worstCapitalAtRisk:cents(g.worstCapitalAtRisk),expectedNpvPerCapital:r6(g.expectedNpv/g.worstCapitalAtRisk)})).sort((a,b)=>b.expectedNpvPerCapital-a.expectedNpvPerCapital||b.expectedNpv-a.expectedNpv||a.accountId.localeCompare(b.accountId));
 return {ranked,excluded,institutions,riskLimits,caveat:'Principal-only hypothetical comparison; summed peak funding is conservative, not portfolio optimization. No seller willingness, send permission, or actual deal availability implied.'};
}
