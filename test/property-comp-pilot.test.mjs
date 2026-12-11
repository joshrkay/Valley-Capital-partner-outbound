import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as pilot from '../src/property-comp-pilot.mjs';
import { importMaricopa, MARICOPA_SNAPSHOT_REL } from '../src/origination-assessor.mjs';
import { importMaricopaSales, SALES_LAYOUT } from '../src/maricopa-sales-layout.mjs';
import { importRecordedDebt } from '../src/origination-recorded-debt.mjs';
import { writeJson } from '../src/store.mjs';
import { loadRules } from '../src/rules.mjs';

const day='2026-12-11', sha=x=>createHash('sha256').update(x).digest('hex');
const ids=Array.from({length:11},(_,i)=>String(11111111+i));
const property=i=>'parcel:04013:'+ids[i];
const date=new Date(day+'T12:00:00Z');
function fixture(t){
 const root=mkdtempSync(join(tmpdir(),'valley-property-comp-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const dir=join(root,'data'), rules=loadRules();
 const decision={enabled:true,decided:"A principal's decision of 2026-12-01: invented fixture only."};
 rules.config={...rules.config,place:Object.fromEntries(['maricopaOrigination','maricopaRecordedDebt','maricopaSalesAffidavit'].map(k=>[k,decision]))};
 const deliver=(name,bytes,extra)=>{
  const file=join(root,name),manifest=file+'.receipt',hash=sha(bytes);
  writeFileSync(file,bytes);writeFileSync(manifest,JSON.stringify({schema:1,countyFips:'04013',asOf:day,scope:'pilot-sample',expectedSha256:hash,...extra}));
  return {dir,file,manifest,config:rules.config,now:day};
 };
 const properties=JSON.stringify({schema:1,countyFips:'04013',rows:ids.map(apn=>({apn,classCode:'0100',parcelState:'active',units:40}))});
 importMaricopa(deliver('assessor',properties,{expectedRows:ids.length,classMapReviewedOn:day,classMap:{'0100':'multifamily'}}));
 const bank='Invented Fixture Bank';
 writeJson(join(dir,'sources/fdic/institutions.json'),{'9001':{NAME:bank,CERT:9001,STALP:'AZ'}});
 const documents=[{documentNumber:'LOAN-1',documentType:'deed_of_trust',dates:{recorded:'2020-01-01'},property:{apn:ids[0]},
  parties:[{role:'beneficiary',name:bank}],amounts:{originalPrincipal:{value:3000000,basis:'document'}}}];
 importRecordedDebt(deliver('recorder',JSON.stringify({schema:1,countyFips:'04013',documents}),{expectedRows:1,assessorSha256:sha(properties)}));
 const sales=ids.slice(1).map((apn,n)=>{
  const c=Array(44).fill('');
  Object.entries({1:apn,2:n===8?'112025':'112026',3:String(4000000+400000*n),4:'2026000'+n,5:n===8?'11202025':'11202026',6:'A',7:'WD',15:'PRIVATE-GRANTOR',32:n===9?'Y':'N',35:'N',36:'0',37:'N',42:'N'}).forEach(([k,v])=>c[k-1]=v);
  return c.join('|');
 }).join('\n')+'\n';
 importMaricopaSales({...deliver('sales',sales,{product:'R102',taxYear:2026,expectedRows:10,
  layout:{sha256:SALES_LAYOUT.sha256,reviewedBy:'reviewer',reviewedOn:day,reference:'layout',headerless:true,encoding:'utf-8'},
  rights:{approvedBy:'principal',approvedOn:day,validThrough:'2026-12-31',reference:'rights',commercialPurpose:true,internalRetention:true,normalize:true,source:'direct-custodian-file'},
  receipt:{verifiedBy:'independent',reference:'receipt'},flagReview:{reviewedBy:'reviewer',reference:'flags',reviewedOn:day,maps:Object.fromEntries(['partial','multi','related','personal'].map(k=>[k,{Y:true,N:false}]))}}),commit:true});
 const review={schema:1,reviewedOn:day,reviewedBy:'Principal',rightsRef:'PILOT-USE',assessorSha256:sha(properties),salesSha256:sha(sales),
  subject:{propertyId:property(0),zip:'85016',locationRef:'SUBJECT-ZIP',conditionRef:'SUBJECT-OPS'},
  comps:ids.slice(1).map((apn,n)=>({saleId:'sale:04013:'+sha('2026000'+n).slice(0,24),propertyId:property(n+1),zip:n===6?'85018':'85016',
   locationRef:'ZIP-'+n,propertyRef:'SIZE-AT-SALE-'+n,unitsAtSale:n===7?85:40,deedReviewRef:'DEED-'+n,comparisonRef:'CHECK-'+n,decision:n===5?'exclude':'include'}))};
 return {dir,review,rules,now:date};
}
test('inventory joins the offline feeds and reports a recorded loan without inventing a holder or balance',t=>{
 const f=fixture(t), outcome=pilot.maricopaPropertyPilot({...f,review:null});
 assert.equal(outcome.inventory.length,11);
 const lead=outcome.inventory.find(r=>r.propertyId===property(0));
 assert.equal(lead.recordedContext.length,1);assert.equal(lead.recordedContext[0].status,'recorded-evidence');
 assert.doesNotMatch(JSON.stringify(outcome),/bank|originalPrincipal|PRIVATE-GRANTOR|balance/i);
 assert.equal(outcome.sources.recorder.status,'usable-offline-sample');
});
test('report applies exact reviewed sold comps and returns a sample benchmark and indicative price range',t=>{
 const f=fixture(t), path=join(f.dir,MARICOPA_SNAPSHOT_REL), before=readFileSync(path,'utf8'), r=pilot.maricopaPropertyPilot(f);
 assert.equal(r.comps.included.length,5);assert.deepEqual(r.benchmark,{n:5,unit:'usd-per-unit',q1:110000,median:120000,q3:130000});
 assert.deepEqual(r.valueRange,{currency:'USD',low:4400000,mid:4800000,high:5200000});
 assert.deepEqual(r.comps.excluded.map(e=>e.reason).sort(),['not-property-level-consideration','outside-lookback','outside-pilot-zip','reviewer-excluded','unit-count-outside-band']);
 assert.equal(r.institutionalResearch.accountId,null);
 assert.equal(readFileSync(path,'utf8'),before);
});
test('thin cohorts and changed evidence suppress the price range rather than broadening geography or using asks',t=>{
 const f=fixture(t);f.review.comps.splice(0,1);
 let r=pilot.maricopaPropertyPilot(f);
 assert.equal(r.valueRange,null);assert.equal(r.benchmark.n,4);
 assert.ok(r.comps.excluded.some(e=>e.reason==='not-reviewed'));
 f.review.salesSha256='0'.repeat(64);
 r=pilot.maricopaPropertyPilot(f);
 assert.equal(r.valueRange,null);assert.equal(r.status,'review-source-changed');
});
test('no approvals, stale evidence, and fake route or substituted identity fail closed',t=>{
 const f=fixture(t);
 assert.equal(pilot.maricopaPropertyPilot({...f,now:new Date('2027-02-01'),review:null}).inventory.length,0);
 assert.equal(pilot.maricopaPropertyPilot({...f,rules:{...f.rules,config:{}}}).status,'assessor-unavailable');
 f.review.accountId='fake';
 assert.throws(()=>pilot.maricopaPropertyPilot(f),/review package/i);
 delete f.review.accountId;
 f.review.comps[0].propertyId=property(3);
 assert.ok(pilot.maricopaPropertyPilot(f).comps.excluded.some(e=>e.reason==='review-property-mismatch'));
});
