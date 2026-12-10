import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonicalPropertyRef, reviewLoanIdentity, readLoanIdentity, verifyPropertyLoanIdentity, IDENTITY_REL, IDENTITY_LOADS } from '../src/origination-identity.mjs';
import { setupIdentity, evidenceFor, identityConfig, identityLoan, identityGroups, identityToday } from './origination-identity-kit.mjs';
import { readJson,writeJson } from '../src/store.mjs';
import { MARICOPA_SNAPSHOT_REL } from '../src/origination-assessor.mjs';
import { RECORDED_DEBT_REL } from '../src/origination-recorded-debt.mjs';
import { LOADS,covers,withUnitOfWork,snapshotFromDir } from '../src/uow.mjs';

const run=(f)=>{const root=mkdtempSync(join(tmpdir(),'origin-identity-test-'));try{return f(setupIdentity(root));}finally{rmSync(root,{recursive:true,force:true});}};
const save=(x,loanRef,groups,extra={})=>reviewLoanIdentity({dir:x.dir,by:'Invented Principal',now:identityToday,config:identityConfig,
 input:{loanRef,state:'verified',groups,evidence:evidenceFor(loanRef,groups),validThrough:'2026-12-20',...extra}});
test('review requires exact county-scoped canonical APNs, full recorded root and independently corroborated mapping',()=>run(x=>{
 const loan='recorder:04013:ROOT-1',groups=[identityGroups[0]];
 const saved=save(x,loan,groups);
 assert.equal(saved.status,'verified');
 const got=readLoanIdentity({dir:x.dir,loanRef:loan,now:identityToday,config:identityConfig});
 assert.equal(got.status,'verified');
 assert.deepEqual(got.properties.map(p=>p.propertyRef),['parcel:04013:11111111']);
 assert.ok(verifyPropertyLoanIdentity({dir:x.dir,loanRef:loan,propertyRef:'parcel:04013:11111111',countyFips:'04013',basisFingerprint:got.basisFingerprint,now:identityToday,config:identityConfig}).verified);
 assert.equal(verifyPropertyLoanIdentity({dir:x.dir,loanRef:loan,propertyRef:'parcel:04021:11111111',countyFips:'04021',basisFingerprint:got.basisFingerprint,now:identityToday,config:identityConfig}).verified,false);
 assert.notEqual(canonicalPropertyRef({countyFips:'04013',apns:['11111111']}),canonicalPropertyRef({countyFips:'04021',apns:['11111111']}));
 assert.doesNotMatch(JSON.stringify(saved),/11111111|ROOT-1|Invented Principal/,'receipt counts only');
}));
test('full CMBS portfolio across counties verified once, duplicate recorder alias conflicts until explicitly withdrawn',()=>run(x=>{
 const saved=save(x,identityLoan,identityGroups);
 assert.equal(saved.status,'verified');
 let got=readLoanIdentity({dir:x.dir,loanRef:identityLoan,now:identityToday,config:identityConfig});
 assert.equal(got.properties.length,2);
 assert.deepEqual(got.properties.map(p=>p.propertyRef),['parcel:04013:11111111','parcel:04021:11111111']);
 const loan='recorder:04013:ROOT-1';
 save(x,loan,[identityGroups[0]]);
 assert.equal(readLoanIdentity({dir:x.dir,loanRef:identityLoan,now:identityToday,config:identityConfig}).status,'conflicted');
 assert.equal(readLoanIdentity({dir:x.dir,loanRef:loan,now:identityToday,config:identityConfig}).status,'conflicted');
 reviewLoanIdentity({dir:x.dir,by:'Invented Principal',now:identityToday,config:identityConfig,input:{loanRef:loan,state:'withdrawn',reason:'duplicate-loan-alias',evidence:evidenceFor(loan,[identityGroups[0]])}});
 got=readLoanIdentity({dir:x.dir,loanRef:identityLoan,now:identityToday,config:identityConfig});
 assert.equal(got.status,'verified');
}));
test('source rights, source freshness, independent matching and full collateral scope are gates',()=>run(x=>{
 const loan='recorder:04013:ROOT-1',groups=[identityGroups[0]];
 assert.throws(()=>reviewLoanIdentity({dir:x.dir,by:'Invented Principal',now:identityToday,config:{},input:{loanRef:loan,state:'verified',groups,evidence:evidenceFor(loan,groups),validThrough:'2026-12-20'}}),/rights|approval/i);
 assert.throws(()=>save(x,identityLoan,[groups[0]]),/portfolio|property scope/i);
 assert.throws(()=>save(x,loan,groups,{evidence:evidenceFor(loan,groups).map((d,i)=>i?{...d,sourceId:'source-primary'}:d)}),/independent/i);
 assert.throws(()=>save(x,loan,groups,{evidence:evidenceFor(loan,groups).map((d,i)=>i?{...d,loanRef:'recorder:04021:ROOT-1'}:d)}),/mapping|reconciliation/i);
 save(x,loan,groups);
 assert.equal(readLoanIdentity({dir:x.dir,loanRef:loan,now:'2026-12-21',config:identityConfig}).status,'stale');
 assert.equal(readLoanIdentity({dir:x.dir,loanRef:loan,now:identityToday,config:{}}).status,'unavailable');
 const assessor=readJson(join(x.dir,MARICOPA_SNAPSHOT_REL));assessor.source.sha256='f'.repeat(64);writeJson(join(x.dir,MARICOPA_SNAPSHOT_REL),assessor);
 assert.notEqual(readLoanIdentity({dir:x.dir,loanRef:loan,now:identityToday,config:identityConfig}).status,'verified');
}));
test('changed instrument chain, release and unresolved parcel withdraw a relationship without rewriting history',()=>run(x=>{
 const loan='recorder:04013:ROOT-1',groups=[identityGroups[0]];
 save(x,loan,groups);
 const before=readJson(join(x.dir,IDENTITY_REL));
 const d=readJson(join(x.dir,RECORDED_DEBT_REL));
 d.chains[0].status='released';d.chains[0].recordedBeneficiary=null;d.source.sha256='e'.repeat(64);
 writeJson(join(x.dir,RECORDED_DEBT_REL),d);
 assert.notEqual(readLoanIdentity({dir:x.dir,loanRef:loan,now:identityToday,config:identityConfig}).status,'verified');
 assert.deepEqual(readJson(join(x.dir,IDENTITY_REL)),before);
}));
test('principal-only UOW exact paths and no model-facing identity load',async()=>{
 const root=mkdtempSync(join(tmpdir(),'origin-identity-uow-'));
 try{
  const x=setupIdentity(root),loan='recorder:04013:ROOT-1';save(x,loan,[identityGroups[0]]);
  const {result,plan}=await withUnitOfWork({load:async p=>snapshotFromDir(x.dir,p),flush:async()=>assert.fail('unexpected write')},IDENTITY_LOADS,dir=>readLoanIdentity({dir,loanRef:loan,now:identityToday,config:identityConfig}));
  assert.equal(result.status,'verified');assert.equal(plan.docs.length,0);
  for(const [action,paths] of Object.entries(LOADS))assert.ok(!paths.some(p=>covers(p,IDENTITY_REL)),action);
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('same accepted bounded loan review and exact frozen property links qualify public/vendor property observations, without portfolio loan double count',async()=>{
 const root=mkdtempSync(join(tmpdir(),'identity-pilot-'));
 try {
  const x=setupIdentity(root),loan=identityLoan,groups=identityGroups;
  save(x,loan,groups);
  const identity=readLoanIdentity({dir:x.dir,loanRef:loan,now:identityToday,config:identityConfig});
  const {newDealId}=await import('../src/deals.mjs');
  const {reviewOpportunity}=await import('../src/opportunities-qualification.mjs');
  const {freezeCoveragePilot,recordCoverageWeek,coveragePilotReport,pilotIdentityReportPaths,PILOT_REL}=await import('../src/opportunities-pilot.mjs');
  const id=newDealId(loan);
  writeJson(join(x.dir,'accounts','example-servicer.json'),{id:'example-servicer',name:'Invented Servicer LLC',type:'servicer',sectors:['hospitality'],person:{name:'Invented Contact'}});
  const rubric={version:'1',approval:{version:'1',by:'Invented Principal',on:'2026-12-09'},criteria:['location','property','liquidity','economics'].map(id=>({id,label:id,guidance:'Invented criterion'}))};
  const e=(documentRef,sourceKind='public_record')=>({documentRef,sourceKind,asOf:'2026-12-09'});
  const criteria={location:{decision:'fit',...e('LOC')},property:{decision:'fit',...e('PROP')},liquidity:{decision:'fit',...e('LIQ','market_report')},economics:{decision:'fit',...e('ECON','bank_tape')}};
  const accepted=reviewOpportunity({dir:x.dir,id,now:new Date(identityToday+'T12:00:00Z'),rubric,by:'Invented Principal',input:{criteria,loanReviewed:true,
   lien:{position:'first',...e('LIEN','title_report')},route:{accountId:'example-servicer',role:'special-servicer',...e('ROUTE','servicing_document')},validThrough:'2026-12-20'}});
  assert.equal(accepted.status,'qualified');
  const p1={id:'p1',kind:'property',stratum:'R',sector:'hospitality',county:'04013',assetReference:'parcel:04013:11111111',eligibilityEvidence:'Invented independently verified parcel'},
   p2={...p1,id:'p2',county:'04021',assetReference:'parcel:04021:11111111'},
   unrelated={...p1,id:'p3',assetReference:'parcel:04013:22222222'},
   unit={...p1,id:'loan1',kind:'loan',assetReference:loan};
  const frameCells=['04013','04021'].flatMap(county=>['hospitality','retail','multifamily'].map(sector=>({county,sector,status:'authorized',
   frameN:sector==='hospitality'?(county==='04013'?2:1):0,excludedCount:0,sourceRef:'SyntheticFrame',sourceSha256:'a'.repeat(64),selectionEvidence:'Synthetic selection',classMappingVersion:'1',approvedBy:'Invented Principal',approvedOn:identityToday})));
  const manifest={protocol:'valley-origination-coverage-v1',start:identityToday,frame:'authorized',recorder:'authorized',frameCells,members:[p1,p2,unrelated,unit],
   budget:{annualMaxUsd:1200,perIncrementalLeadMaxUsd:100,approvedBy:'Invented Principal',approvedOn:identityToday}};
  freezeCoveragePilot({dir:x.dir,manifest,by:'Invented Principal',now:identityToday});
  const positive=member=>({id:member.id,field:'qualifiedOpportunity',status:'valid',asOf:identityToday,verifiedBy:'Invented Reviewer',evidence:'Independent exact verification',
   principalAccepted:true,principalAcceptedBy:'Invented Principal',verifiedRoute:true,eligible:true,qualificationRef:id,qualifiedLoanRef:loan,qualificationRubricVersion:'1',
   ...(member.kind==='property'?{identityBasisFingerprint:identity.basisFingerprint}:{})});
  const week=(source,outcomes)=>({week:1,source,kind:source==='public'?'public':'vendor',observedOn:identityToday,status:'available',rights:{approvedBy:'Invented Principal',approvedOn:identityToday,internalUse:true,manual:true,reference:'Synthetic rights',sampleOnly:true},researchMinutes:10,costUsd:0,outcomes});
  const record=input=>recordCoverageWeek({dir:x.dir,input,by:'Invented Principal',now:identityToday,config:identityConfig,rubric});
  assert.throws(()=>record(week('public',[positive(unrelated)])),/property-to-loan link/);
  assert.throws(()=>record(week('trial',[positive(unrelated)])),/property-to-loan link/);
  assert.throws(()=>record(week('trial',[{...positive(p1),qualificationRef:'deal-aaaaaaaaaa'}])),/property-to-loan link/);
  assert.equal(record(week('public',[positive(p1),positive(p2),positive(unit)])).observations,3);
  assert.equal(record(week('trial',[positive(p1),positive(p2),positive(unit)])).observations,3);
  const report=()=>coveragePilotReport({dir:x.dir,now:identityToday,config:identityConfig,rubric});
  const values=(r,source)=>r.sources[source].groups.filter(g=>g.kind==='property').map(g=>({c:g.county,m:g.metrics.qualifiedOpportunity}));
  assert.deepEqual(values(report(),'public').map(v=>[v.c,v.m.valid,v.m.applicable,v.m.coverage,v.m.identityVerified]),[['04013',1,2,.5,true],['04021',1,1,1,true]]);
  assert.deepEqual(values(report(),'trial').map(v=>v.m.valid),[1,1]);
  assert.equal(report().sources.public.groups.find(g=>g.kind==='loan').metrics.qualifiedOpportunity.valid,1);
  assert.equal(pilotIdentityReportPaths({dir:x.dir}).filter(p=>p.startsWith('opportunities/reviews/')).length,1);
  assert.doesNotMatch(JSON.stringify(report()),/11111111|22222222|Invented Principal|ROOT-1|cmbs:/);
  const alias='recorder:04013:ROOT-1';
  save(x,alias,[groups[0]]);
  assert.equal(report().sources.public.groups.find(g=>g.kind==='loan').metrics.qualifiedOpportunity.valid,0,'ambiguous alias is not a distinct counted loan');
  reviewLoanIdentity({dir:x.dir,by:'Invented Principal',now:identityToday,config:identityConfig,input:{loanRef:alias,state:'withdrawn',reason:'duplicate-loan-alias',evidence:evidenceFor(alias,[groups[0]])}});
  assert.equal(report().sources.public.groups.find(g=>g.kind==='loan').metrics.qualifiedOpportunity.valid,1);
  const pilotBefore=readJson(join(x.dir,PILOT_REL));
  const rec=readJson(join(x.dir,RECORDED_DEBT_REL));rec.source.sha256='e'.repeat(64);writeJson(join(x.dir,RECORDED_DEBT_REL),rec);
  assert.ok(values(report(),'public').every(v=>v.m.valid===0&&v.m.unavailable===1&&v.m.coverage===null&&!v.m.identityVerified));
  assert.ok(values(report(),'trial').every(v=>v.m.valid===0&&v.m.coverage===null));
  assert.equal(report().sources.public.groups.find(g=>g.kind==='loan').metrics.qualifiedOpportunity.valid,1,'loan-only historical metric remains available');
  assert.deepEqual(readJson(join(x.dir,PILOT_REL)),pilotBefore,'report withdrawal does not rewrite immutable weekly observations');
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('canonical overlapping parcel groups cannot enter the frozen representative denominator',async()=>{
 const root=mkdtempSync(join(tmpdir(),'identity-cohort-overlap-'));
 try{
  const {freezeCoveragePilot}=await import('../src/opportunities-pilot.mjs');
  const group={countyFips:'04013',apns:['11111111','22222222']};
  const member={id:'p1',kind:'property',stratum:'R',sector:'hospitality',county:'04013',assetReference:canonicalPropertyRef(group),propertyIdentity:group,eligibilityEvidence:'Synthetic evidence'};
  assert.throws(()=>freezeCoveragePilot({dir:root,now:identityToday,by:'Invented Principal',manifest:{protocol:'valley-origination-coverage-v1',start:identityToday,frame:'authorized',recorder:'authorized',members:[member,{...member,id:'p2',assetReference:'parcel:04013:11111111',propertyIdentity:null}]}}),/overlaps/);
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('a principal can record genuinely contradictory or terminating evidence without asserting the old mapping',()=>run(x=>{
 const loanRef='recorder:04013:ROOT-1',groups=[identityGroups[0]];
 save(x,loanRef,groups);
 const contradictory=[{...groups[0],apns:['22222222']}];
 const [proof]=evidenceFor(loanRef,contradictory);
 const declined=reviewLoanIdentity({dir:x.dir,by:'Invented Principal',now:identityToday,config:identityConfig,
  input:{loanRef,state:'conflicted',reason:'contradictory-document',evidence:[proof]}});
 assert.equal(declined.status,'conflicted');
 const ledger=readJson(join(x.dir,IDENTITY_REL));
 assert.deepEqual(ledger.records[0].groups[0].apns,['11111111']);
 assert.deepEqual(ledger.records[1].evidence[0].groups[0].apns,['22222222']);
 assert.equal(readLoanIdentity({dir:x.dir,loanRef,now:identityToday,config:identityConfig}).basisFingerprint,null);
 const denied=reviewLoanIdentity({dir:x.dir,by:'Invented Principal',now:identityToday,config:identityConfig,
  input:{loanRef,state:'withdrawn',reason:'release-or-termination',evidence:[{...proof,kind:'recorded-release',groups:null}]}});
 assert.equal(denied.status,'withdrawn');
}));
