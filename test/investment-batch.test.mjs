import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {makeDir} from './kit.mjs';
import {createDeal} from '../src/deals.mjs';
import {writeJson,readJsonl} from '../src/store.mjs';
import {analyzeInvestmentBatch} from '../src/investment-batch.mjs';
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
