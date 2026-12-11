import { requirePrincipal } from '../../../../lib/session.mjs';
import { investmentData,investmentResponse } from '../../../../lib/deals-investment.mjs';
export async function POST(request){
 const ctx=await requirePrincipal();
 if(ctx.denied)return investmentResponse({kind:'denied'});
 try {
  const raw=await request.text();
  if(raw.length>1000000)return investmentResponse({kind:'error',text:'Scenario package exceeds the request limit.'});
  const params=new URLSearchParams(raw);
  return investmentResponse(await investmentData(ctx,params.get('scenario')));
 } catch{return investmentResponse({kind:'error',text:'Scenario package could not be read.'});}
}
