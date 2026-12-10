import test from 'node:test';
import assert from 'node:assert/strict';
import { fakePostgrest } from '../../test/postgrest-fake.mjs';
import { platformClient } from '../../src/platform/client.mjs';
import { newDealId } from '../../src/deals.mjs';
import * as q from '../lib/opportunity-qualification.mjs';

const key='cmbs:123456:1',id=newDealId(key);
const fixture=()=>{
 const fake=fakePostgrest({principals:['principal@example.test']});
 const client=platformClient({url:'https://example-project.supabase.test',key:'anon-key',accessToken:'user:principal@example.test',fetchImpl:fake.fetchImpl});
 const path='sources/edgar/loans.json';
 fake.docs.set(path,{path,kind:'json',body:{[key]:{key,cik:'123456',assetNumber:'1',assetLevel:true,period:'2026-10-31',
   properties:[{name:'Invented Collateral',sector:'retail',metro:{cbsa:'38060'},state:'AZ'}]}},text:null,version:1});
 const ctx={denied:false,principal:{name:'Authenticated Principal'},client};
 return {fake,ctx};
};
test('principal can save a documented review using existing UOW; default unapproved rubric stays a lead', async ()=>{
 const {fake,ctx}=fixture();
 const page=await q.qualificationData(ctx,id);
 assert.equal(page.kind,'ok');
 const fd=new FormData();
 fd.set('id',id);fd.set('reviewToken',page.d.reviewToken);fd.set('reviewedBy','Forged Reviewer');
 const flashes=[],dest=[];
 await q.submitQualification(fd,{requirePrincipal:async()=>ctx,flash:async(...a)=>flashes.push(a),redirect:x=>dest.push(x)});
 assert.equal(dest[0],'/opportunities/qualify/'+id);
 const path='opportunities/reviews/'+id+'.json';
 assert.equal(fake.docs.get(path).body.reviews[0].by,'Authenticated Principal');
 assert.equal(fake.docs.get(path).body.reviews[0].status,'research-lead');
 assert.doesNotMatch(JSON.stringify(fake.docs.get(path)),/Forged Reviewer|Invented Collateral/);
 assert.equal(flashes[0][0],'ok');
 assert.equal((await q.qualificationData(ctx,id)).d.decision.accountId,null);
});
test('denied principal cannot read or save any review', async ()=>{
 const {fake,ctx}=fixture();ctx.denied=true;
 assert.equal((await q.qualificationData(ctx,id)).kind,'denied');
 const dest=[];const fd=new FormData();fd.set('id',id);
 await q.submitQualification(fd,{requirePrincipal:async()=>ctx,flash:async()=>assert.fail(),redirect:x=>dest.push(x)});
 assert.deepEqual(dest,['/login']);assert.equal(fake.calls.length,0);
});

test('reviewed queue summaries re-evaluate the stored decision and do not send private evidence back to the list',async()=>{
 const {ctx,fake}=fixture();
 const page=await q.qualificationData(ctx,id);
 const fd=new FormData();fd.set('id',id);fd.set('reviewToken',page.d.reviewToken);
 fd.set('location.documentRef','PRIVATE-DOC-001');fd.set('location.sourceKind','public_record');fd.set('location.asOf','2026-10-31');
 await q.submitQualification(fd,{requirePrincipal:async()=>ctx,flash:async()=>{},redirect:()=>{}});
 const summary=await q.qualificationSummaries(ctx,[id]);
 assert.deepEqual(summary,{[id]:'research-lead'});
 assert.doesNotMatch(JSON.stringify(summary),/PRIVATE-DOC|Invented Collateral/);
});

test('queue presentation does not show qualification gates as unresolved after a current approved review',()=>{
 const row={unknowns:['collateral fit','loan fit','lien position','loan status','institutional route'],collateralFit:{rubric:{approved:true}}};
 const done=q.qualificationRowPresentation(row,'qualified');
 assert.equal(done.statusLabel,'Qualified opportunity');
 assert.equal(done.rubricNote,'Principal review completed');
 assert.deepEqual(done.unresolved,[]);
 assert.match(done.unresolvedText,/qualification gates resolved/i);
 assert.doesNotMatch(done.unresolvedText,/all fields/i);
 const pending=q.qualificationRowPresentation(row,'research-lead');
 assert.deepEqual(pending.unresolved,row.unknowns);
 assert.equal(pending.rubricNote,'Principal review required');
});
