import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { MARICOPA_SNAPSHOT_REL } from '../src/origination-assessor.mjs';
import { RECORDED_DEBT_REL, importRecordedDebt, readRecordedDebt } from '../src/origination-recorded-debt.mjs';
import { readOpportunities } from '../src/opportunities.mjs';
import { loadRules } from '../src/rules.mjs';
import { LOADS,covers } from '../src/uow.mjs';

const config={place:{maricopaRecordedDebt:{enabled:true,decided:"A principal's decision of 2026-12-10: invented fixture only."}}};
const digest=(s)=>createHash('sha256').update(s).digest('hex');
const bank1='Invented First Bank',bank2='Invented Second Bank';
const party=(role,name)=>({role,name});
const doc=(number,type,date,apn,parties,ref=null,extra={})=>({documentNumber:number,documentType:type,dates:{recorded:date},property:apn?{apn}:null,parties,
  ...(ref?{deedOfTrust:{documentNumber:ref}}:{}),...extra});
const fixture=[
  doc('TEST-1','deed_of_trust','2020-01-01','111-11-111',[party('lender',bank1),party('beneficiary',bank1),party('trustee',bank2),party('borrower','Invented Private Person')],null,{amounts:{originalPrincipal:{value:3000000,basis:'document'}}}),
  doc('TEST-2','assignment','2022-01-01',null,[party('assignor',bank1),party('assignee',bank2)],'TEST-1'),
  doc('TEST-3','modification','2024-01-01','11111111',[party('beneficiary',bank2)],'TEST-1',{amounts:{originalPrincipal:{value:9000000,basis:'document'}}}),
  doc('TEST-4','notice_of_default','2025-01-01','11111111',[party('holder',bank2),party('servicer',bank1)],'TEST-1',{amounts:{unpaidBalance:{value:2100000,basis:'document',asOf:'2024-12-01'}}}),
  doc('TEST-5','deed_of_trust','2021-01-01','22222222',[party('beneficiary',bank1)]),
  doc('TEST-6','release','2022-01-01',null,[],'TEST-5',{releaseScope:'full'}),
  doc('TEST-7','deed_of_trust','2021-01-01','33333333',[party('beneficiary',bank1)]),
  doc('TEST-8','assignment','2022-01-01','44444444',[party('assignor',bank1),party('assignee',bank2)],'TEST-7'),
  doc('TEST-9','notice_of_trustee_sale','2022-01-01','11111111',[party('beneficiary',bank1)],'MISSING-ROOT1'),
  doc('TEST-10','deed_of_trust','2021-01-01','44444444',[party('beneficiary',bank1)]),
  doc('TEST-11','assignment','2022-01-01',null,[party('assignor',bank2),party('assignee',bank1)],'TEST-10'),
];
const put=(dir,rel,x)=>{const path=join(dir,rel);mkdirSync(join(path,'..'),{recursive:true});writeFileSync(path,JSON.stringify(x));};
function setup(documents=fixture){
  const root=mkdtempSync(join(tmpdir(),'recorded-debt-test-')),dir=join(root,'outbound-data'),file=join(root,'records.json'),manifest=join(root,'receipt.json');mkdirSync(dir);
  const assessorHash='a'.repeat(64);
  put(dir,MARICOPA_SNAPSHOT_REL,{schema:1,countyFips:'04013',asOf:'2026-12-01',scope:'pilot-sample',source:{sha256:assessorHash},
    reconciliation:{expectedRows:4,classMapReviewedOn:'2026-12-10',offlineVerified:true,liveVerified:false},rows:['11111111','22222222','33333333','44444444'].map(apn=>({id:`parcel:04013:${apn}`,apn,classCodes:['TEST1'],sector:'hospitality',status:'research-lead',reasons:[],units:null,parcelState:'active'}))});
  put(dir,'sources/fdic/institutions.json',{'9001':{NAME:bank1,CERT:9001,STALP:'AZ'},'9002':{NAME:bank2,CERT:9002,STALP:'AZ'}});
  const bytes=JSON.stringify({schema:1,countyFips:'04013',documents});writeFileSync(file,bytes);
  const receipt={schema:1,countyFips:'04013',asOf:'2026-12-10',scope:'pilot-sample',expectedRows:documents.length,expectedSha256:digest(bytes),assessorSha256:assessorHash};
  writeFileSync(manifest,JSON.stringify(receipt));
  return{root,dir,file,manifest,receipt};
}
const cleanup=x=>rmSync(x.root,{recursive:true,force:true});
test('approved recorder file traces exact reference and APN, preserves dated role evidence, does not infer present balance/lien/holder',()=>{
  const x=setup();
  try{
    const counts=importRecordedDebt({...x,config});
    assert.equal(counts.read,fixture.length);assert.equal(counts.chains,4);assert.equal(counts.unlinked,1);
    const result=readRecordedDebt(x.dir);
    assert.equal(result.liveVerified,false);
    const [first,release,conflict,broken]=['TEST-1','TEST-5','TEST-7','TEST-10'].map(n=>result.chains.find(c=>c.rootDocumentNumber===n));
    assert.deepEqual(first.apns,['11111111']);assert.equal(first.originalLender.key,'fdic:9001');
    assert.equal(first.recordedBeneficiary.key,'fdic:9002');
    assert.equal(first.status,'recorded-evidence');
    assert.equal(first.originalPrincipal.value,3000000);
    assert.deepEqual(first.reportedUnpaidBalance,{value:2100000,asOf:'2024-12-01',documentNumber:'TEST-4'});
    assert.equal(first.currentHolder,null);assert.equal(first.currentBalance,null);assert.equal(first.lienPosition,null);
    assert.ok(first.documents[0].roles.some(p=>p.role==='trustee'&&p.key===null));
    assert.ok(first.documents[3].roles.some(p=>p.role==='servicer'&&p.key===null));
    assert.equal(release.status,'released');assert.equal(release.recordedBeneficiary,null);
    assert.equal(conflict.status,'needs-review');assert.ok(conflict.reasons.includes('parcel-reference-conflict'));assert.equal(conflict.recordedBeneficiary,null);
    assert.equal(broken.status,'needs-review');assert.ok(broken.reasons.includes('assignment-continuity-unresolved'));
    assert.equal(broken.recordedBeneficiary,null);
    assert.equal(result.unlinked[0].documentNumber,'TEST-9');
    assert.doesNotMatch(JSON.stringify(result),/Invented Private Person/);
    assert.deepEqual(readOpportunities(x.dir).recordedDebt,result);
    const before=readFileSync(join(x.dir,RECORDED_DEBT_REL),'utf8');
    assert.deepEqual(importRecordedDebt({...x,config}),counts);
    assert.equal(readFileSync(join(x.dir,RECORDED_DEBT_REL),'utf8'),before);
  }finally{cleanup(x);}
});
test('source approval, exact receipt and current assessor snapshot are prerequisites; no stale route projected',()=>{
  const x=setup();
  try{
    assert.throws(()=>importRecordedDebt({...x,file:'missing',config:loadRules().config}),/principal.*decision/i);
    assert.equal(existsSync(join(x.dir,RECORDED_DEBT_REL)),false);
    importRecordedDebt({...x,config});
    const before=readFileSync(join(x.dir,RECORDED_DEBT_REL),'utf8');
    writeFileSync(x.manifest,JSON.stringify({...x.receipt,expectedRows:100}));
    assert.throws(()=>importRecordedDebt({...x,config}),/reconciliation/i);
    assert.equal(readFileSync(join(x.dir,RECORDED_DEBT_REL),'utf8'),before);
    const a=JSON.parse(readFileSync(join(x.dir,MARICOPA_SNAPSHOT_REL),'utf8'));
    a.source.sha256='b'.repeat(64);put(x.dir,MARICOPA_SNAPSHOT_REL,a);
    const stale=readRecordedDebt(x.dir);
    assert.equal(stale.stale,true);assert.deepEqual(stale.chains,[]);
  }finally{cleanup(x);}
});
test('multiple same-day assignments, duplicate conflicting records and partial release never assert a current route',()=>{
  const x=setup([
    doc('ROOT1','deed_of_trust','2020-01-01','11111111',[party('beneficiary',bank1)]),
    doc('A1','assignment','2021-01-01',null,[party('assignor',bank1),party('assignee',bank2)],'ROOT1'),
    doc('A2','assignment','2021-01-01',null,[party('assignor',bank2),party('assignee',bank1)],'ROOT1'),
    doc('ROOT2','deed_of_trust','2020-01-01','22222222',[party('beneficiary',bank1)]),
    doc('A3','assignment','2021-01-01',null,[party('assignor',bank1),party('assignee',bank2)],'ROOT2'),
    doc('A3','assignment','2021-01-01',null,[party('assignor',bank2),party('assignee',bank1)],'ROOT2'),
    doc('ROOT3','deed_of_trust','2020-01-01','33333333',[party('beneficiary',bank1)]),
    doc('REL1','release','2021-01-01',null,[],'ROOT3',{releaseScope:'partial'}),
  ]);
  try{
    importRecordedDebt({...x,config});
    for(const c of readRecordedDebt(x.dir).chains) {
      assert.equal(c.status,'needs-review');assert.equal(c.recordedBeneficiary,null);
      assert.equal(c.currentHolder,null);assert.equal(c.currentBalance,null);assert.equal(c.lienPosition,null);
    }
  }finally{cleanup(x);}
});
test('a nominee is not a recorded holder, and a deed over two parcels is one unresolved or recorded loan chain, never two balances',()=>{
  const x=setup([
    doc('TEST-12','deed_of_trust','2021-01-01','11111111',[party('beneficiary','MERS, as nominee for '+bank1)]),
    {...doc('TEST-13','deed_of_trust','2021-01-01',null,[party('beneficiary',bank1)]),property:{apns:['22222222','33333333']},amounts:{originalPrincipal:{value:7000000,basis:'document'}}},
  ]);
  try{
    importRecordedDebt({...x,config});
    const [nominee,portfolio]=readRecordedDebt(x.dir).chains;
    assert.equal(nominee.recordedBeneficiary,null);assert.equal(nominee.status,'needs-review');
    assert.deepEqual(portfolio.apns,['22222222','33333333']);
    assert.equal(portfolio.originalPrincipal.value,7000000);
    assert.equal(portfolio.status,'recorded-evidence');
  }finally{cleanup(x);}
});
test('only the opportunity projection reads the recorded debt snapshot',()=>{
  const readers=Object.entries(LOADS).filter(([,paths])=>paths.some(p=>covers(p,RECORDED_DEBT_REL))).map(([key])=>key);
  assert.deepEqual(readers,['opportunities']);
});

test('approved recorder imports refuse raw files and receipts within the outbound snapshot directory',()=>{
 const x=setup();
 try{
  const raw=join(x.dir,'raw-recorder.json'),receipt=join(x.dir,'raw-receipt.json');
  writeFileSync(raw,readFileSync(x.file));writeFileSync(receipt,readFileSync(x.manifest));
  assert.throws(()=>importRecordedDebt({...x,file:raw,config}),/outside.*OUTBOUND_DATA_DIR/i);
  assert.throws(()=>importRecordedDebt({...x,manifest:receipt,config}),/outside.*OUTBOUND_DATA_DIR/i);
  assert.equal(existsSync(join(x.dir,RECORDED_DEBT_REL)),false);
  assert.throws(()=>importRecordedDebt({...x,file:raw,config:loadRules().config}),/principal.*decision/i);
 }finally{cleanup(x);}
});
