import { engine } from './engine.mjs';
export async function investmentData(ctx,raw,now=new Date()){
 if(!ctx||ctx.denied!==false)return {kind:'denied'};
 try{
  if(typeof raw!=='string'||raw.length>250000)throw new Error();
  const request=JSON.parse(raw);
  const {investmentBatchPaths,analyzeInvestmentBatch}=await engine('src/investment-batch.mjs');
  const paths=investmentBatchPaths({request,now});
  const {result}=await ctx.client.unitOfWork(paths,dir=>analyzeInvestmentBatch({dir,request,now}));
  return {kind:'ok',report:result};
 }catch{return {kind:'error',text:'Scenario package or stored evidence could not be validated. No report established.'};}
}

// Server-rendered POST response; private assumptions are never put in a URL,
// persisted, or returned through a client component. Escape all untrusted strings.
const esc=x=>String(x??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
const money=n=>Number.isFinite(n)?n.toLocaleString('en-US',{style:'currency',currency:'USD',maximumFractionDigits:0}):'Unknown';
const pct=n=>Number.isFinite(n)?(n*100).toFixed(1)+'%':'Unknown';
export function investmentResponse(result){
 const r=result?.report;
 const link=(id,base)=>/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id??'')?'<a href="'+base+esc(id)+'">'+esc(id)+'</a>':esc(id);
 const e=esc;
 let body='';
 if(result?.kind==='denied')body='<h2>Access denied.</h2>';
 else if(result?.kind!=='ok'||!r)body='<p role="alert">'+e(result?.text??'Scenario could not be analyzed.')+'</p>';
 else {
  body='<p>Hypothetical, unlevered comparison at a common '+e(pct(r.hurdle))+' annual hurdle. '+(r.comparison.riskLimits?'Explicit downside and duration limits applied.':'No explicit downside or duration limits supplied.')+' No actual offer, calibrated probability, seller willingness or permission to contact anyone is implied.</p>'+
   '<h2>Institutional research priorities</h2>'+ (r.comparison.institutions.length?'<div class="scroll"><table><thead><tr><th>Account</th><th>Loans</th><th>Expected NPV</th><th>Combined worst NPV</th><th>Peak funding</th><th>NPV / funding</th></tr></thead><tbody>'+r.comparison.institutions.map(x=>'<tr><td>'+link(x.accountId,'/accounts/')+'</td><td>'+e(x.opportunities)+'</td><td>'+e(money(x.expectedNpv))+'</td><td>'+e(money(x.worstNpv))+'</td><td>'+e(money(x.worstCapitalAtRisk))+'</td><td>'+e(pct(x.expectedNpvPerCapital))+'</td></tr>').join('')+'</tbody></table></div>':'<p>No eligible comparable institutional routes.</p>')+
   '<p>'+e(r.comparison.excluded.length)+' excluded from ranking.</p><h2>Opportunity scenarios</h2>'+
   r.cases.map(c=>'<article><h3>'+link(c.id,'/deals/')+' — '+e(c.sector??'Unknown')+'</h3><p>Current modeled collateral value: '+e(money(c.valuation?.base))+'. '+(c.provisional?'Provisional or incomplete evidence.':'Initial evidence checks met.')+'</p><p>Note ceiling: '+e(money(c.recovery?.indicativeCeiling))+' · Expected NPV: '+e(money(c.recovery?.expectedNpv))+' · Worst NPV: '+e(money(c.recovery?.worstNpv))+' · Peak funding: '+e(money(c.recovery?.worstCapitalAtRisk))+' · Negative-NPV probability (assumed): '+e(pct(c.recovery?.probabilityNegativeNpv))+' · Expected duration: '+e(c.recovery?.expectedMonths??'Unknown')+' months</p>'+
   (!c.recovery?.ok?'<p>'+e(c.recovery?.reason)+'</p>':'')+
   '<p>Market-relative growth gap: '+e(pct(c.market?.gap))+(c.market?.stale?' (stale)':'')+' · Property stabilization PV versus as-is: '+e(money(c.stabilization?.presentValueVsAsIs))+'</p>'+
   (c.market?.ok?'<p>Market-matched endpoint: '+e(c.market.marketMatchedEndMetric)+' '+e(c.market.unit)+'; observed difference: '+e(c.market.observedVsMarketMatched)+' '+e(c.market.unit)+' (hypothetical comparison, not valuation).</p>':'')+
   '<p>Institutional route: '+e(c.route?.status==='qualified'?c.route.accountId:c.route?.reason??'Unresolved')+'</p>'+
   (r.comparison.excluded.find(x=>x.id===c.id)?'<p>Excluded from ranking: '+e(r.comparison.excluded.find(x=>x.id===c.id).reason)+'</p>':'')+
   '<details><summary>Evidence, assumptions and scenario details</summary><pre>'+e(JSON.stringify(c,null,2))+'</pre></details></article>').join('');
 }
 return new Response('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Investment analysis · Valley Capital</title><style>body{font-family:system-ui,sans-serif;color:#18272a;background:#f5f6f2;margin:0}main{max-width:1100px;margin:auto;padding:24px}a{color:#1b5d60}article{background:white;border:1px solid #c9d2cf;padding:20px;margin:12px 0;border-radius:8px}table{width:100%;border-collapse:collapse;background:white}th,td{padding:12px;text-align:left;border-bottom:1px solid #dce1df}pre{white-space:pre-wrap;overflow-wrap:anywhere}.scroll{overflow:auto}</style></head><body><main><a href="/deals/investment">← Back to scenario inputs</a><h1>Investment analysis</h1>'+body+'</main></body></html>',{status:result?.kind==='denied'?403:result?.kind==='ok'?200:400,headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'"}});
}
