import test from 'node:test';
import assert from 'node:assert/strict';
import { assessRolloutProof,sourceExpectations,proofDigest } from '../src/rollout-proof.mjs';
const now='2026-12-10',county='04021', sha='a'.repeat(64);
const assessor={sourcePresent:true,asOf:'2026-12-01',source:{sha256:sha,url:'https://example.invalid/assessor'},counts:{read:1},rows:[{id:'parcel:04021:1',classCodes:['1'],parcelState:'active',units:5}]};
const debt={sourcePresent:true,asOf:'2026-12-01',source:{sha256:sha,url:'https://example.invalid/recorder'},receiptRows:1,chains:[{id:'chain:1',rootDocumentNumber:'1',status:'recorded-evidence',recordedBeneficiary:{key:'fdic:1'},documents:[{documentNumber:'1'}]}],unlinked:[]};
const snapshots={assessor,debt};
const pilot={complete:true,proofDigest:sha,source:'trial',window:{end:'2026-12-01'},validThrough:'2027-01-01',counties:[county],byCounty:{[county]:{comparable:true,incremental:{R:1,E:1,total:2}}},totals:{public:{costUsd:20,researchMinutes:30},trial:{costUsd:60,researchMinutes:40}},marginalCeilingUsd:31,annualCeilingUsd:1000,annualQuoteUsd:900};
const proof={county,source:'trial',recordedBy:'operator',recordedOn:now,sources:{},cost:{verifiedBy:'independent',checkedOn:now,reference:'allocation:review',pilotDigest:sha,allocations:[{county,source:'public',costUsd:20,researchMinutes:30},{county,source:'trial',costUsd:60,researchMinutes:40}]}};
for(const role of ['assessor','recorder']){
 const e=sourceExpectations(county,role,snapshots[role==='assessor'?'assessor':'debt']);
 proof.sources[role]={rights:{approvedBy:'principal',approvedOn:'2026-11-01',validThrough:'2027-01-01',reference:'rights:'+role,commercialPurpose:true,internalUse:true,retention:true,joins:true,directCustodian:true},
 delivery:{reviewedBy:'reviewer',reviewedOn:'2026-11-30',validThrough:'2027-01-01',reference:'layout:'+role,deliveryReference:'delivery:'+role,method:'direct-custodian-file',sourceUrl:e.sourceUrl,layoutSha256:sha,fields:Object.fromEntries(e.fields.map(f=>[f,f]))},
 live:{verifiedBy:'independent',checkedOn:now,validThrough:'2027-01-01',method:'independent-custodian-live-review',sourceDigest:e.sourceDigest,snapshotDigest:e.snapshotDigest,independentCountReference:'count:'+role,liveCustodianRows:e.receiptRows,receiptRows:e.receiptRows,
 checks:e.sample.map(id=>({id,evidence:'sample:'+id,verdicts:Object.fromEntries(e.fields.map(f=>[f,'match']))})),holderChecks:e.holderSample.map(h=>({id:h.id,holderKey:h.holderKey,evidence:'holder:'+h.id,authority:'authoritative-current-holder',asOf:now}))}};
}
const run=(p=proof,decision=null,options={})=>assessRolloutProof({county,proof:p,decision,snapshots,pilot,now,...options});
test('synthetic evidence can become ready then exactly approved, never activate',()=>{
 const ready=run(); assert.equal(ready.status,'ready'); assert.equal(ready.costPerIncrementalLeadUsd,30);
 const decision={county,by:'principal',on:now,proofDigest:proofDigest(proof),assessmentDigest:ready.assessmentDigest};
 assert.equal(run(proof,decision).status,'approved'); assert.equal(run(proof,decision).activationAuthorized,false);
 assert.equal(run(proof,{...decision,assessmentDigest:'b'.repeat(64)}).status,'ready');
});
test('missing, stale and changed evidence or cost ceiling fail closed',()=>{
 for(const f of ['rights','delivery','live']){const p=structuredClone(proof);delete p.sources.recorder[f];assert.equal(run(p).status,'blocked');}
 const p=structuredClone(proof);p.sources.recorder.live.holderChecks=[];assert.equal(run(p).status,'blocked');
 assert.equal(run(proof,null,{now:'2027-02-01'}).status,'blocked');
 assert.equal(run(proof,null,{snapshots:{...snapshots,assessor:{...assessor,rows:[]}}}).status,'blocked');
 assert.equal(run(proof,null,{pilot:{...pilot,marginalCeilingUsd:29}}).status,'blocked');
 assert.equal(run(proof,null,{pilot:{...pilot,byCounty:{[county]:{comparable:true,incremental:{R:0,E:0,total:0}}}}}).status,'blocked');
});

test('unchanged aggregate counts with altered exact context require a fresh decision',()=>{
 const ready=run(proof,null,{contextDigest:'a'.repeat(64)});
 const decision={county,by:'principal',on:now,proofDigest:proofDigest(proof),assessmentDigest:ready.assessmentDigest};
 assert.equal(run(proof,decision,{contextDigest:'a'.repeat(64)}).status,'approved');
 const changed=run(proof,decision,{contextDigest:'b'.repeat(64)});
 assert.equal(changed.status,'ready');assert.notEqual(changed.assessmentDigest,decision.assessmentDigest);
 assert.equal(changed.activationAuthorized,false);
});
