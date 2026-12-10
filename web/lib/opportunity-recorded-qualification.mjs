import { engine } from './engine.mjs';
const ID=/^deal-[0-9a-f]{10}$/;
export async function recordedQualificationData(ctx,id=null){
  if(!ctx||ctx.denied!==false)return {kind:'denied',email:ctx?.email};
  if(id!==null&&!ID.test(id))return {kind:'error',text:'Invalid recorded opportunity review.'};
  try{
    const [{recordedQualificationLoads},{readRecordedQualification}]=await Promise.all([engine('src/uow.mjs'),engine('src/opportunities-recorded-qualification.mjs')]);
    const {result}=await ctx.client.unitOfWork(recordedQualificationLoads(id),dir=>readRecordedQualification({dir,id}));
    return {kind:'ok',d:result};
  }catch{return {kind:'error',text:'Recorded opportunity reviews could not be loaded.'};}
}
export async function submitRecordedQualification(fd,deps){
  const ctx=await deps.requirePrincipal();
  if(!ctx||ctx.denied!==false)return deps.redirect('/login');
  const id=String(fd.get('id')??''),token=String(fd.get('reviewToken')??'');
  try{
    const json=String(fd.get('input')??'');
    if(!ID.test(id)||!/^[a-f0-9]{64}$/.test(token)||json.length>1024*1024)throw new Error('Invalid form.');
    const input=JSON.parse(json);
    const [{recordedQualificationLoads},{reviewRecordedOpportunity}]=await Promise.all([engine('src/uow.mjs'),engine('src/opportunities-recorded-qualification.mjs')]);
    const {result}=await ctx.client.unitOfWork(recordedQualificationLoads(id),dir=>reviewRecordedOpportunity({dir,id,input,by:ctx.principal.name,expectedToken:token}),{retries:0});
    await deps.flash('ok',result.status==='qualified'?'Review saved. Existing institutional route only; no send authorized.':'Review saved. Evidence remains unresolved.');
  }catch{await deps.flash('error','Review not saved. Reload and review the source evidence.');}
  return deps.redirect('/opportunities/recorded-qualification'+(ID.test(id)?'?id='+id:''));
}
