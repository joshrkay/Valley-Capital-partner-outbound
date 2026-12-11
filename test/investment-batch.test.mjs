import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {makeDir} from './kit.mjs';
import {createDeal} from '../src/deals.mjs';
import {writeJson,readJsonl} from '../src/store.mjs';
import {analyzeInvestmentBatch,investmentBatchPaths} from '../src/investment-batch.mjs';
import {loadUnderwriting} from '../src/underwrite.mjs';
const now=new Date('2026-12-11T12:00:00Z');
test('batch reads saved deal, recomputes underwriter, does not accept caller-supplied route or mutate data',()=>{
 const dir=makeDir();
 const {id}=createDeal({dir,by:'Example Principal',now:now.toISOString(),patch:{property:{type:'hospitality',metro:'38060'},sourced:{
  'loan.balance':{value:7000000,source:'bank_tape',asOf:'2026-12-01'},'property.size':{value:100,source:'public_record',asOf:'2026-12-01'},'income.noi':{value:1100000,source:'bank_tape',asOf:'2026-11-30'}
 }}});
 const request={schema:1,hurdle:.2,assumptionsAsOf:'2026-12-11',cases:[{id,price:3000000,probabilities:{dpo:1,modify:0,foreclose:0},route:{status:'qualified',accountId:'fake-bank'}}]};
 assert.throws(()=>analyzeInvestmentBatch({dir,request,now}),/unsupported/);
 delete request.cases[0].route;
 const report=analyzeInvestmentBatch({dir,request,now,underwriting:loadUnderwriting()});
 assert.equal(report.cases.length,1);assert.equal(report.cases[0].recovery.ok,true);assert.equal(report.cases[0].route.status,'research-lead');
 assert.equal(report.comparison.ranked.length,0);assert.equal(report.comparison.institutions.length,0);
 assert.equal(readJsonl(join(dir,'touches.jsonl')).length,0);
});
test('batch refuses duplicate IDs and stale assumption package',()=>{
 const dir=makeDir(), c={id:'deal-0123456789',price:1,probabilities:{dpo:1,modify:0,foreclose:0}};
 assert.throws(()=>analyzeInvestmentBatch({dir,request:{schema:1,hurdle:.2,assumptionsAsOf:'2026-12-11',cases:[c,c]},now}),/duplicate/);
 assert.throws(()=>analyzeInvestmentBatch({dir,request:{schema:1,hurdle:.2,assumptionsAsOf:'2026-10-01',cases:[c]},now}),/dated/);
});

import {startFromRow} from '../src/deals.mjs';
import {ruleValuePaths} from '../src/underwrite.mjs';
import {loadCollateralRubric} from '../src/opportunities-collateral.mjs';
import {reviewOpportunity} from '../src/opportunities-qualification.mjs';
import {snapshotFromDir,withUnitOfWork} from '../src/uow.mjs';
test('current reviewed CMBS loan can rank; partial-period NOI, stale qualification, and absent acquisition costs cannot',async()=>{
 const dir=makeDir(),key='cmbs:1111111:3',accountId='example-servicer';
 const property={name:'Invented Hotel',metro:{cbsa:'38060'},sector:'hospitality',state:'AZ',units:100,noi:1000000,reportedFinancials:{noiUsd:1000000,statementFrom:'2025-12-01',statementTo:'2026-11-30',noiMethod:'CREFC'}};
 const loan={key,cik:'1111111',assetNumber:'3',assetLevel:true,period:'2026-11-30',balance:7150000,rate:.06,paymentStatus:{code:'3'},specialServicingSince:'2026-09-30',specialServicer:'Example Servicer LLC',specialServicerMatched:true,properties:[property],_source:{source:'edgar',endpoint:'ABS-EE 0001111111-26-000001 exh_102.xml',fetchedAt:'2026-12-01T00:00:00Z'}};
 writeJson(join(dir,'sources','edgar','loans.json'),{[key]:loan});
 writeJson(join(dir,'accounts',accountId+'.json'),{id:accountId,name:'Example Servicer LLC',type:'servicer',sectors:['hospitality'],person:{name:'Named Example'}});
 const {id}=startFromRow({dir,rowId:key,by:'Example Principal',now:now.toISOString()});
 const rubric=loadCollateralRubric();rubric.approval={version:rubric.version,by:'Example Principal',on:'2026-12-05'};
 const e=(documentRef,sourceKind='public_record')=>({documentRef,sourceKind,asOf:'2026-12-06'});
 const review={criteria:{location:{decision:'fit',...e('LOC')},property:{decision:'fit',...e('PROP')},liquidity:{decision:'fit',...e('LIQ','market_report')},economics:{decision:'fit',...e('ECON','bank_tape')}},loanReviewed:true,lien:{position:'first',...e('LIEN','title_report')},route:{accountId,role:'special-servicer',...e('SERV','servicing_document')},validThrough:'2026-12-20'};
 assert.equal(reviewOpportunity({dir,id,input:review,by:'Reviewing Principal',rubric,now}).status,'qualified');
 const underwriting=loadUnderwriting();underwriting.confirmed=[...ruleValuePaths(underwriting)];
 const c={id,price:100000,acquisitionCost:10000,probabilities:{dpo:1,modify:0,foreclose:0}};
 const request={schema:1,hurdle:.2,assumptionsAsOf:'2026-12-11',cases:[c]};
 const report=()=>analyzeInvestmentBatch({dir,request,rubric,underwriting,now});
 assert.equal(report().cases[0].annualIncomeBasis,'reported-annual');assert.equal(report().comparison.institutions[0].accountId,accountId);
 const paths=investmentBatchPaths({request,now});
 const {result,plan}=await withUnitOfWork({load:async p=>snapshotFromDir(dir,p),flush:async()=>assert.fail('analysis must not write')},paths,v=>analyzeInvestmentBatch({dir:v,request,rubric,underwriting,now}));
 assert.deepEqual(result,report());assert.equal(plan.docs.length,0);assert.equal(plan.lines.length,0);
 delete c.acquisitionCost;assert.equal(report().comparison.ranked.length,0);c.acquisitionCost=10000;
 writeJson(join(dir,'sources','edgar','loans.json'),{[key]:{...loan,properties:[{...property,reportedFinancials:{...property.reportedFinancials,statementFrom:'2026-07-01'}}]}});
 assert.equal(report().cases[0].annualIncomeBasis,'unresolved');assert.equal(report().comparison.ranked.length,0);
});
