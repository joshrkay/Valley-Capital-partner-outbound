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
