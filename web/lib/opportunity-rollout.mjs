// Principal-only, aggregate county rollout readiness. No private member IDs or document references returned.
import { engine } from './engine.mjs';

export async function countyRolloutData(ctx) {
  if(!ctx||ctx.denied!==false)return {kind:'denied',email:ctx?.email};
  try{
    const {COUNTY_ROLLOUT_LOADS,countyRolloutReport}=await engine('src/opportunities-rollout.mjs');
    const {result}=await ctx.client.unitOfWork(COUNTY_ROLLOUT_LOADS,dir=>countyRolloutReport({dir}));
    return {kind:'ok',d:result};
  }catch{return{kind:'error',text:'County readiness evidence could not be read. Activation remains blocked.'};}
}
