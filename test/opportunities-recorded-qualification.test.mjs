import test from 'node:test';
import assert from 'node:assert/strict';
import { makeDir } from './kit.mjs';
import { readRecordedQualification } from '../src/opportunities-recorded-qualification.mjs';
test('no inferred bank or REO qualification from missing authorized recorder evidence',()=>{
  assert.deepEqual(readRecordedQualification({dir:makeDir()}),[]);
});
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readJson,writeJson,readJsonl } from '../src/store.mjs';
import { loadRules } from '../src/rules.mjs';
import { loadCollateralRubric } from '../src/opportunities-collateral.mjs';
import { loadReoRubric,reviewRecordedOpportunity } from '../src/opportunities-recorded-qualification.mjs';
import { countyRolloutContextDigest,countyRolloutReportPaths } from '../src/opportunities-rollout.mjs';
import * as pilot from '../src/opportunities-pilot.mjs';
import { readLoanIdentity,reviewLoanIdentity } from '../src/origination-identity.mjs';
import { setupIdentity,identityConfig,identityGroups,evidenceFor,identityToday } from './origination-identity-kit.mjs';
import { RECORDED_DEBT_REL } from '../src/origination-recorded-debt.mjs';
import { newDealId } from '../src/deals.mjs';
const now=new Date(identityToday+'T12:00:00Z'), loanRef='recorder:04013:ROOT-1', bankKey='fdic:9001';
const rules={...loadRules(),config:{...loadRules().config,place:{...loadRules().config.place,...identityConfig.place}}}, base=loadCollateralRubric();
const rubric={...base,approval:{version:base.version,by:'Synthetic Principal',on:identityToday}};
const reo=loadReoRubric(), reoRubric={...reo,approval:{version:reo.version,by:'Synthetic Principal',on:identityToday},valueUsd:{min:1000000,max:12000000}};
const propertyRefs=['parcel:04013:11111111'], account={id:'synthetic-bank',institutionKey:bankKey,type:'bank',name:'Invented Fixture Bank'};
const proof=(k,i,sourceKind)=>({sourceKind,sourceId:'SYNTH-SOURCE-'+i,documentRef:'SYNTH-'+k+'-'+i,sha256:(i?'b':'a').repeat(64),
  verifiedBy:'Synthetic Reviewer '+i,rightsApprovalRef:'SYNTH-RIGHTS-'+i,rightsApprovedBy:'Synthetic Principal',rightsApprovedOn:identityToday,
  asOf:identityToday,instrumentRef:loanRef,propertyRefs});
const pair=(k,value,kinds)=>kinds.map((kind,i)=>({value,...proof(k,i,kind)}));
const input={instrumentRef:loanRef,propertyRefs,verifier:'Synthetic Reconciler',verifiedOn:identityToday,conflictFree:true,
 facts:{holder:pair('holder',bankKey,['bank_tape','servicing_document']),balance:pair('balance',4500000,['bank_tape','servicing_document']),
 lien:pair('lien','first',['title_report','recorded_chain']),performance:pair('performance','non-performing',['bank_tape','servicing_document'])},
 criteria:Object.fromEntries(Object.entries({location:'public_record',property:'public_record',liquidity:'market_report',economics:'bank_tape'}).map(([k,kind])=>[k,{decision:'fit',...proof(k,0,kind)}])),
 route:{accountId:account.id},validThrough:'2026-12-20'};
const run=f=>{const root=mkdtempSync(join(tmpdir(),'recorded-qualification-'));try{
 const {dir}=setupIdentity(root);const instPath=join(dir,'sources/fdic/institutions.json'),institutions=readJson(instPath);
 institutions['9001']={...institutions['9001'],status:'active',ACTIVE:1,_source:{period:identityToday}};
 writeJson(instPath,institutions);writeJson(join(dir,'accounts',account.id+'.json'),account);
 reviewLoanIdentity({dir,input:{loanRef,state:'verified',groups:[identityGroups[0]],evidence:evidenceFor(loanRef,[identityGroups[0]]),validThrough:'2026-12-20'},by:'Synthetic Principal',now:identityToday,config:identityConfig});
 return f(dir);
}finally{rmSync(root,{recursive:true,force:true});}};
const opts={rules,rubric,reoRubric,now}, id=newDealId(loanRef);
const read=(dir,override={})=>readRecordedQualification({dir,id,...opts,...override});
const save=(dir,p=input,override={})=>reviewRecordedOpportunity({dir,id,input:p,by:'Synthetic Principal',...opts,...override,expectedToken:read(dir,override).reviewToken});

test('independently verified same-instrument loan evidence and existing bank account can qualify, without modifying source or outreach',()=>run(dir=>{
 assert.equal(read(dir).decision.status,'research-lead','recorded evidence alone is insufficient');
 const result=save(dir);
 assert.equal(result.status,'qualified',result.reasons.join(','));
 assert.equal(result.loanFit.balanceUsd,4500000,'actual current balance is distinct from original principal');
 assert.equal(result.accountId,account.id);
 assert.equal(read(dir).decision.status,'qualified');
 assert.deepEqual(readJson(join(dir,'accounts',account.id+'.json')),account);
 assert.equal(readJsonl(join(dir,'touches.jsonl')).length,0);
 assert.equal(readJson(join(dir,'opportunities','reviews',id+'.json')).loanId,loanRef);
}));

test('conflicting balance, stale facts, wrong parcel, duplicated sources and wrong bank do not qualify',()=>run(dir=>{
 for(const modify of [
   p=>p.facts.balance[1].value=5000000,
   p=>p.facts.holder[1].asOf='2026-10-01',
   p=>p.facts.lien[1].propertyRefs=['parcel:04021:11111111'],
   p=>p.facts.balance[1].sourceId=p.facts.balance[0].sourceId,
   p=>p.route.accountId='different-bank',
   p=>p.facts.holder.forEach(e=>e.value='fdic:9002'),
   p=>p.validThrough='2027-01-01',
   p=>p.verifier='Synthetic Principal',
   p=>p.facts.balance[1].rightsApprovalRef=null,
 ]){
  const bad=structuredClone(input);modify(bad);
  assert.equal(save(dir,bad).status,'research-lead');
 }
 assert.equal(save(dir).status,'qualified');
 writeJson(join(dir,'suppression.json'),{entries:[{type:'institution',value:account.name}]});
 assert.ok(read(dir).decision.reasons.includes('institutional-route-guard-blocked'));
}));

test('release invalidates bank loan review; REO is distinct, unapproved by default and has no loan balance',()=>run(dir=>{
 assert.equal(save(dir).status,'qualified');
 const path=join(dir,RECORDED_DEBT_REL),snap=readJson(path),chain=snap.chains.find(c=>c.id===loanRef);
 chain.status='released';chain.recordedBeneficiary=null;writeJson(path,snap);
 assert.equal(read(dir).decision.status,'research-lead');
 chain.status='foreclosed-recorded';chain.documents.push({documentNumber:'TRUSTEE-1',documentType:'trustees_deed',recordedOn:identityToday,rootRef:'ROOT-1',roles:[]});
 writeJson(path,snap);
 const reoId=newDealId('reo:'+propertyRefs[0]);
 const p={...input,facts:{owner:pair('owner',bankKey,['title_report','current_deed']),authority:pair('authority',bankKey,['seller_authority','bank_document']),value:pair('value',5000000,['appraisal','bank_document'])}};
 const get=r=>read(dir,{id:reoId,reoRubric:r});
 assert.equal(get(reo).decision.status,'research-lead');
 const put=r=>reviewRecordedOpportunity({dir,id:reoId,input:p,by:'Synthetic Principal',...opts,reoRubric:r,expectedToken:get(r).reviewToken});
 assert.equal(put(reo).status,'research-lead');
 const accepted=put(reoRubric);
 assert.equal(accepted.status,'qualified',accepted.reasons.join(','));
 assert.equal(accepted.propertyFit.valueUsd,5000000);
 assert.equal(accepted.loanFit,undefined);
 const history=readJson(join(dir,'opportunities','reviews',reoId+'.json'));
 assert.equal(history.loanId,undefined);
 assert.equal(history.assetId,propertyRefs[0]);
 assert.equal(history.reviews.at(-1).loanReportedAsOf,undefined);
}));
test('private UOW carries the exact review and source scope, no candidate/model load includes its review',async()=>{
  const {recordedQualificationLoads,LOADS,covers,withUnitOfWork,snapshotFromDir}=await import('../src/uow.mjs');
  const root=mkdtempSync(join(tmpdir(),'recorded-uow-'));
  try{
    const {dir}=setupIdentity(root);
    const path='opportunities/reviews/'+id+'.json', loads=recordedQualificationLoads(id);
    assert.ok(loads.includes(path));assert.ok(!loads.includes('opportunities/reviews/'));
    for(const [name,prefixes] of Object.entries(LOADS))assert.ok(!prefixes.some(p=>covers(p,path)),name);
    const {result,plan}=await withUnitOfWork({load:async p=>snapshotFromDir(dir,p),flush:async()=>assert.fail('unexpected write')},loads,d=>read(d));
    assert.equal(result.decision.status,'research-lead'); assert.equal(plan.docs.length,0);
  }finally{rmSync(root,{recursive:true,force:true});}
});
test('pilot accepts a same-day actual bank review, not a suppressed or stale bank route; exact APN proof is required',()=>run(dir=>{
 const {freezeCoveragePilot,recordCoverageWeek,coveragePilotReport,pilotIdentityReportPaths}=pilot;
 const m={protocol:'valley-origination-coverage-v1',start:identityToday,frame:'authorized',recorder:'unavailable',
  frameCells:['04013','04021'].flatMap(county=>['hospitality','multifamily','retail'].map(sector=>({county,sector,status:'authorized',
    frameN:county==='04013'&&sector==='hospitality'?1:0,excludedCount:0,sourceRef:'SYNTH-FRAME',selectionEvidence:'SYNTH-SELECTION',sourceSha256:'a'.repeat(64),classMappingVersion:'1',approvedBy:'Synthetic Principal',approvedOn:identityToday}))),
  members:[{id:'synth-p1',kind:'property',stratum:'R',sector:'hospitality',county:'04013',assetReference:propertyRefs[0],eligibilityEvidence:'Synthetic frame'},
    {id:'synth-l1',kind:'loan',stratum:'R',sector:'hospitality',county:'04013',assetReference:loanRef,eligibilityEvidence:'Synthetic loan frame'}]};
 freezeCoveragePilot({dir,manifest:m,by:'Synthetic Principal',now:identityToday,rules});
 const accepted=save(dir);assert.equal(accepted.status,'qualified');
 const identity=readLoanIdentity({dir,loanRef,now,config:rules.config});
 const observation={id:'synth-l1',field:'qualifiedOpportunity',status:'valid',verifiedBy:'Synthetic Reviewer',asOf:identityToday,evidence:'SYNTH-PILOT',principalAccepted:true,principalAcceptedBy:'Synthetic Principal',verifiedRoute:true,eligible:true,qualificationRef:id,qualifiedLoanRef:loanRef,qualificationRubricVersion:rubric.version};
 const p={...observation,id:'synth-p1',identityBasisFingerprint:identity.basisFingerprint};
 const week={week:1,source:'public',kind:'public',observedOn:identityToday,status:'available',rights:{reference:'SYNTH-PILOT-RIGHTS',approvedBy:'Synthetic Principal',approvedOn:identityToday,internalUse:true,manual:true,sampleOnly:true},researchMinutes:0,costUsd:0,outcomes:[observation,p]};
 const record=()=>recordCoverageWeek({dir,input:week,by:'Synthetic Principal',now:identityToday,rubric,config:rules.config});
 writeJson(join(dir,'suppression.json'),{entries:[{type:'institution',value:account.name}]});
 assert.throws(record,/same-day accepted engine review/i);
 writeJson(join(dir,'suppression.json'),{entries:[]});
 assert.equal(record().observations,2);
 const paths=pilotIdentityReportPaths({dir});
 assert.ok(paths.includes('sources/fdic/institutions.json')&&paths.includes('accounts/'));
 const report=()=>coveragePilotReport({dir,now:identityToday,rubric,config:rules.config});
 const metric=()=>report().sources.public.groups.find(g=>g.kind==='property').metrics.qualifiedOpportunity;
 assert.equal(metric().valid,1);
 const aggregate=report(),before=countyRolloutContextDigest({dir,pilot:aggregate,rules});
 assert.ok(countyRolloutReportPaths({dir}).includes('accounts/'));
 writeJson(join(dir,'accounts',account.id+'.json'),{...account,notes:'changed synthetic administrative note'});
 assert.notEqual(countyRolloutContextDigest({dir,pilot:aggregate,rules}),before,'exact context changes even with same aggregate');
 writeJson(join(dir,'accounts',account.id+'.json'),account);
 writeJson(join(dir,'suppression.json'),{entries:[{type:'institution',value:account.name}]});
 assert.equal(metric().valid,0);
}));

import {startRecordedInvestmentDeal,analyzeInvestmentBatch} from '../src/investment-batch.mjs';
import {saveInputs} from '../src/deals.mjs';
import {loadUnderwriting,ruleValuePaths} from '../src/underwrite.mjs';
test('verified recorded bank note starts an exact deal and can enter private investment comparison; suppression removes route',()=>run(dir=>{
 assert.equal(save(dir).status,'qualified');
 assert.deepEqual(startRecordedInvestmentDeal({dir,id,by:'Synthetic Principal',...opts}),{id,created:true});
 assert.deepEqual(startRecordedInvestmentDeal({dir,id,by:'Synthetic Principal',...opts}),{id,created:false});
 const d=readJson(join(dir,'deals',id+'.json'));assert.equal(d.startedFrom.rowId,loanRef);
 saveInputs({dir,id,by:'Synthetic Principal',now:now.toISOString(),patch:{sourced:{'property.size':{value:100,source:'bank_tape',asOf:identityToday},'income.noi':{value:1200000,source:'bank_tape',asOf:identityToday}}}});
 const underwriting=loadUnderwriting();underwriting.confirmed=[...ruleValuePaths(underwriting)];
 const begin=new Date(Date.parse(identityToday)-364*86400000).toISOString().slice(0,10);
 const request={schema:1,hurdle:.2,assumptionsAsOf:identityToday,cases:[{id,kind:'recorded',price:100000,acquisitionCost:1000,probabilities:{dpo:1,modify:0,foreclose:0},annualIncome:{value:1200000,start:begin,end:identityToday,sourceRef:'SYNTH-NOI',assetRef:propertyRefs[0]}}]};
 const report=()=>analyzeInvestmentBatch({dir,request,underwriting,...opts});
 assert.equal(report().comparison.institutions[0].accountId,account.id);
 request.cases[0].annualIncome.assetRef='parcel:04013:22222222';assert.equal(report().comparison.ranked.length,0);request.cases[0].annualIncome.assetRef=propertyRefs[0];
 writeJson(join(dir,'suppression.json'),{entries:[{type:'institution',value:account.name}]});
 assert.equal(report().comparison.ranked.length,0);
}));
