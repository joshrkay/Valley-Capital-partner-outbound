// Principal-only, read-only aggregate pilot report. The private member IDs, loan
// references, individual source approvals and observations never leave this server-side operation.
import { engine } from './engine.mjs';

export async function pilotReportData(ctx) {
 if(!ctx||ctx.denied!==false)return {kind:'denied',email:ctx?.email};
 try {
  const {PILOT_REL,coveragePilotReport,pilotIdentityReportPaths}=await engine('src/opportunities-pilot.mjs');
  const {result}=await ctx.client.unitOfWork([PILOT_REL],dir=>{
   const paths=pilotIdentityReportPaths({dir});
   return paths.length===1?{d:coveragePilotReport({dir})}:{paths};
  });
  if(result.d)return {kind:'ok',d:result.d};
  const verified=await ctx.client.unitOfWork(result.paths,dir=>coveragePilotReport({dir}));
  return {kind:'ok',d:verified.result};
 } catch{return {kind:'error',text:'The stored pilot could not be read or validated. No measurement is established.'};}
}
