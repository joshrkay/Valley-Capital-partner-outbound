// Principal-only, aggregate county rollout readiness. No private member IDs or document references returned.
import { engine } from './engine.mjs';

// The source receipt/snapshot hashes are useful for private CLI proof
// preparation; the principal dashboard only needs aggregate sample sizes.
function countOnly(report){
  return {...report,counties:report.counties.map(c=>{
    if(!c.sourceExpectations)return c;
    return {...c,sourceExpectations:Object.fromEntries(Object.entries(c.sourceExpectations).map(([role,e])=>[role,e?{receiptRows:e.receiptRows,sampleN:e.sampleN,holderSampleN:e.holderSampleN}:null]))};
  })};
}
export async function countyRolloutData(ctx) {
  if(!ctx||ctx.denied!==false)return {kind:'denied',email:ctx?.email};
  try{
    const {COUNTY_ROLLOUT_LOADS,countyRolloutReport,countyRolloutReportPaths}=await engine('src/opportunities-rollout.mjs');
    const {result}=await ctx.client.unitOfWork(COUNTY_ROLLOUT_LOADS,dir=>{
      const paths=countyRolloutReportPaths({dir});
      return paths.length===COUNTY_ROLLOUT_LOADS.length?{d:countOnly(countyRolloutReport({dir}))}:{paths};
    });
    if(result.d)return {kind:'ok',d:result.d};
    const verified=await ctx.client.unitOfWork(result.paths,dir=>countOnly(countyRolloutReport({dir})));
    return {kind:'ok',d:verified.result};
  }catch{return{kind:'error',text:'County readiness evidence could not be read. Activation remains blocked.'};}
}
