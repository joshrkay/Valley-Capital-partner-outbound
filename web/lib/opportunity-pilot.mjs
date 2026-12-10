// Principal-only, read-only aggregate pilot report. The private member IDs, loan
// references, individual source approvals and observations never leave this server-side operation.
import { engine } from './engine.mjs';

export async function pilotReportData(ctx) {
 if(!ctx||ctx.denied!==false)return {kind:'denied',email:ctx?.email};
 try {
  const {PILOT_REL,coveragePilotReport}=await engine('src/opportunities-pilot.mjs');
  const {result}=await ctx.client.unitOfWork([PILOT_REL],dir=>coveragePilotReport({dir}));
  return {kind:'ok',d:result};
 } catch{return {kind:'error',text:'The stored pilot could not be read or validated. No measurement is established.'};}
}
