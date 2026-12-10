import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { importMaricopa, importPinal, PINAL_SNAPSHOT_REL, readPinal } from '../src/origination-assessor.mjs';
import { importRecordedDebt, importPinalRecordedDebt, PINAL_RECORDED_DEBT_REL, readPinalRecordedDebt } from '../src/origination-recorded-debt.mjs';
import { countyRolloutReport, summarizeCountyRollout } from '../src/opportunities-rollout.mjs';
import { readOpportunities } from '../src/opportunities.mjs';
import { LOADS,covers } from '../src/uow.mjs';
import { loadRules } from '../src/rules.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
const gate={enabled:true,decided:"A principal's decision of 2026-12-10: synthetic offline fixture only."};
const config={place:{maricopaOrigination:gate,maricopaRecordedDebt:gate,pinalOrigination:gate,pinalRecordedDebt:gate}};
const put=(dir,rel,x)=>{const p=join(dir,rel);mkdirSync(join(p,'..'),{recursive:true});writeFileSync(p,JSON.stringify(x));return p;};
const prepare=(dir,fips)=>{
  const rows=[{apn:'111-11-111a',classCode:'TEST1',parcelState:'active'}];
  const assessor=put(dir,fips+'-assessor.json',{schema:1,countyFips:fips,rows});
  const assessorSha256=hash(readFileSync(assessor));
  const assessorReceipt=put(dir,fips+'-assessor-receipt.json',{schema:1,countyFips:fips,asOf:'2026-12-01',scope:'pilot-sample',expectedRows:1,expectedSha256:assessorSha256,classMapReviewedOn:'2026-12-10',classMap:{TEST1:'hospitality'}});
  const documents=[{documentNumber:'TEST-1',documentType:'deed_of_trust',dates:{recorded:'2021-01-01'},property:{apn:'11111111A'},parties:[{role:'beneficiary',name:'Invented First Bank'}]}];
  const debt=put(dir,fips+'-debt.json',{schema:1,countyFips:fips,documents});
  const debtReceipt=put(dir,fips+'-debt-receipt.json',{schema:1,countyFips:fips,asOf:'2026-12-10',scope:'pilot-sample',expectedRows:1,expectedSha256:hash(readFileSync(debt)),assessorSha256});
  return{assessor,assessorReceipt,debt,debtReceipt};
};
test('Pinal offline pilot reuses parcel and recorded-debt seams with independent county gates and identities',()=>{
  const root=mkdtempSync(join(tmpdir(),'pinal-rollout-test-')),dir=join(root,'outbound-data');mkdirSync(dir);
  try {
    const m=prepare(root,'04013'),p=prepare(root,'04021');
    put(dir,'sources/fdic/institutions.json',{'9001':{NAME:'Invented First Bank',CERT:9001,STALP:'AZ'}});
    assert.throws(()=>importPinal({dir,file:p.assessor,manifest:p.assessorReceipt,config:loadRules().config}),/principal.*decision/i);
    assert.equal(existsSync(join(dir,PINAL_SNAPSHOT_REL)),false);
    assert.throws(()=>importPinal({dir,file:m.assessor,manifest:m.assessorReceipt,config}),/receipt|county/i);
    importMaricopa({dir,file:m.assessor,manifest:m.assessorReceipt,config});
    importRecordedDebt({dir,file:m.debt,manifest:m.debtReceipt,config});
    importPinal({dir,file:p.assessor,manifest:p.assessorReceipt,config});
    assert.throws(()=>importPinalRecordedDebt({dir,file:m.debt,manifest:m.debtReceipt,config}),/reconciliation/i);
    importPinalRecordedDebt({dir,file:p.debt,manifest:p.debtReceipt,config});
    const d=readOpportunities(dir);
    assert.equal(d.assessor.rows[0].id,'parcel:04013:11111111A');
    assert.equal(d.pinalAssessor.rows[0].id,'parcel:04021:11111111A');
    assert.equal(d.recordedDebt.chains[0].id,'recorder:04013:TEST-1');
    assert.equal(d.pinalRecordedDebt.chains[0].id,'recorder:04021:TEST-1');
    assert.equal(d.pinalRecordedDebt.chains[0].recordedBeneficiary.key,'fdic:9001');
    assert.equal(d.pinalRecordedDebt.chains[0].currentHolder,null);
    assert.equal(d.pinalAssessor.reconciliation.liveVerified,false);
    assert.equal(d.pinalRecordedDebt.liveVerified,false);
    for(const rel of [PINAL_SNAPSHOT_REL,PINAL_RECORDED_DEBT_REL]){
      assert.deepEqual(Object.entries(LOADS).filter(([,paths])=>paths.some(x=>covers(x,rel))).map(([k])=>k),['opportunities']);
    }
  } finally {rmSync(root,{recursive:true,force:true});}
});
test('rollout assessment keeps actual production rollout blocked on unmeasured sources and separate rights/live gates',()=>{
  const dir=mkdtempSync(join(tmpdir(),'rollout-gate-test-'));
  try{
    const report=countyRolloutReport({dir});
    assert.equal(report.status,'blocked');assert.equal(report.tentativeCounty,'04021');assert.equal(report.rankingStatus,'not-measured');
    assert.equal(report.activationAuthorized,false);
    assert.equal(report.counties.length,21);
    const p=report.counties.find(c=>c.fips==='04021');
    assert.equal(p.eligibleFrameN,null);assert.equal(p.costPerIncrementalLeadUsd,null);
    assert.ok(p.blockers.includes('four-week-pilot-not-complete'));
    assert.ok(p.blockers.includes('live-assessor-verification-pending'));
    assert.ok(p.blockers.includes('live-recorder-verification-pending'));
  }finally{rmSync(dir,{recursive:true,force:true});}
});
test('complete counts-only measurement can surface county coverage and yield, not fabricate marginal county cost or live authorization',()=>{
  const metric=(valid,applicable)=>({valid,applicable,coverage:valid/applicable});
  const groups=['hospitality','multifamily','retail'].map(sector=>({stratum:'R',kind:'property',sector,county:'04021',count:5,
    metrics:{parcelRecord:metric(5,5),debtRecord:metric(3,5),currentRoute:metric(2,5),qualifiedOpportunity:metric(1,5)},
    routeAccuracy:{checked:2,correct:2,rate:1}}));
  groups.push({stratum:'E',kind:'loan',sector:'hospitality',county:'04021',count:2,metrics:{qualifiedOpportunity:metric(1,2)},routeAccuracy:{checked:1,correct:1,rate:1}});
  const pilot={status:'complete',frame:'authorized',recorder:'authorized',
    frameCounts:groups.filter(g=>g.kind==='property').map(g=>({county:g.county,sector:g.sector,status:'authorized',frameN:50,sampleN:5})),
    sources:{public:{complete:true,weeksRecorded:4,lastStatus:'available',weekly:[1,2,3,4].map(week=>({week,status:'available'})),groups,costUsd:200,researchMinutes:500}}};
  const report=summarizeCountyRollout({pilot,rules:loadRules(),snapshots:{}});
  const p=report.counties.find(c=>c.fips==='04021');
  assert.equal(p.eligibleFrameN,150);assert.equal(p.representativeSampleN,15);
  assert.equal(p.debtCoverage,0.6);assert.equal(p.verifiedRouteCoverage,0.4);assert.equal(p.qualifiedPropertyYield,null,'no verified property-to-loan linkage contract');
  assert.deepEqual(p.qualifiedLoanUnits,{R:null,E:1});
  assert.equal(report.rankingStatus,'cost-unallocated');assert.equal(p.costPerIncrementalLeadUsd,null);
  assert.equal(report.activationAuthorized,false);
  assert.ok(p.blockers.includes('county-cost-allocation-unavailable'));
});
