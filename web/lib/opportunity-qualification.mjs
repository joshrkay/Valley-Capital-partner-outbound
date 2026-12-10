// Existing principal session + versioned unit-of-work, no network except own DB.
import { engine } from './engine.mjs';
const ID=/^deal-[0-9a-f]{10}$/;
const TOKEN=/^[a-f0-9]{64}$/;
const fields=['location','property','liquidity','economics'];
export async function qualificationData(ctx,id) {
  if(!ctx||ctx.denied!==false)return {kind:'denied',email:ctx?.email};
  if(!ID.test(id??''))return {kind:'error',text:'Invalid opportunity review.'};
  try {
    const [{opportunityQualificationLoads},{readQualification}]=await Promise.all([engine('src/uow.mjs'),engine('src/opportunities-qualification.mjs')]);
    const {result}=await ctx.client.unitOfWork(opportunityQualificationLoads(id),dir=>readQualification({dir,id}));
    return {kind:'ok',d:result};
  } catch {return {kind:'error',text:'The opportunity review could not be loaded.'};}
}
// Only saved review IDs are rechecked, in one source/account/guard snapshot.
export async function qualificationSummaries(ctx,ids) {
  if(!ctx||ctx.denied!==false)return {};
  try {
    const valid=new Set(ids.filter(id=>ID.test(id)));
    const {docs}=await ctx.client.load(['opportunities/reviews/']);
    const saved=Object.keys(docs).map(path=>/^opportunities\/reviews\/(deal-[0-9a-f]{10})\.json$/.exec(path)?.[1]).filter(id=>valid.has(id));
    if(!saved.length)return {};
    const [{opportunityQualificationLoads},{readQualification}]=await Promise.all([engine('src/uow.mjs'),engine('src/opportunities-qualification.mjs')]);
    const loads=[...new Set(saved.flatMap(opportunityQualificationLoads))];
    const {result}=await ctx.client.unitOfWork(loads,dir=>Object.fromEntries(saved.map(id=>{
      try {return [id,readQualification({dir,id}).decision.status];} catch {return [id,'research-lead'];}
    })));
    return result;
  } catch {return {};}
}
// Qualification gates, not underlying raw source field completeness. The list
// uses the freshly re-evaluated qualification status, not a historical flag.
export function qualificationRowPresentation(row,status){
  if(status==='qualified')return {statusLabel:'Qualified opportunity',qualificationNote:'Review existing route; no send approved',rubricNote:'Principal review completed',unresolved:[],unresolvedText:'Qualification gates resolved as of current review; source-field uncertainties may remain.'};
  return {statusLabel:'Research lead',qualificationNote:'Not yet qualified',rubricNote:row.collateralFit.rubric.approved?'Principal review required':'Rubric approval pending',unresolved:row.unknowns,unresolvedText:null};
}
function formInput(fd) {
  const value=(k)=>String(fd.get(k)??'');
  const proof=(prefix)=>({sourceKind:value(prefix+'.sourceKind'),documentRef:value(prefix+'.documentRef'),asOf:value(prefix+'.asOf')});
  return {
    criteria:Object.fromEntries(fields.map(k=>[k,{decision:value(k+'.decision'),...proof(k)}])),
    loanReviewed:fd.get('loanReviewed')==='yes',
    lien:{position:value('lien.position'),...proof('lien')},
    route:{accountId:value('route.accountId'),role:'special-servicer',...proof('route')},
    validThrough:value('validThrough'),
  };
}
export async function submitQualification(fd,deps) {
  const ctx=await deps.requirePrincipal();
  if(!ctx||ctx.denied!==false)return deps.redirect('/login');
  const id=String(fd.get('id')??''),token=String(fd.get('reviewToken')??'');
  const back=ID.test(id)?'/opportunities/qualify/'+id:'/opportunities';
  try {
    if(!ID.test(id)||!TOKEN.test(token))throw new Error('Invalid review form.');
    const [{opportunityQualificationLoads},{reviewOpportunity}]=await Promise.all([engine('src/uow.mjs'),engine('src/opportunities-qualification.mjs')]);
    const {result}=await ctx.client.unitOfWork(opportunityQualificationLoads(id),dir=>reviewOpportunity({dir,id,input:formInput(fd),by:ctx.principal.name,expectedToken:token}),{retries:0});
    await deps.flash('ok',result.status==='qualified'?'Review saved. Open the existing institution account only; existing outreach controls still apply.':'Review saved. Unresolved evidence remains a research lead.');
  } catch { await deps.flash('error','Review was not saved. Reload and review the current evidence before trying again.'); }
  return deps.redirect(back);
}
