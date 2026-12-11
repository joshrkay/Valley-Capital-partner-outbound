import {test} from 'node:test';
import assert from 'node:assert/strict';
import {investmentData} from '../lib/deals-investment.mjs';
test('denied principals cannot run analysis or load any private documents',async()=>{
 let called=0;
 const r=await investmentData({denied:true,client:{unitOfWork(){called++;}}},'{}');
 assert.equal(r.kind,'denied');assert.equal(called,0);
});
test('bad JSON and unsupported case shape fail without private reads',async()=>{
 let called=0;const ctx={denied:false,client:{unitOfWork(){called++;}}};
 assert.equal((await investmentData(ctx,'{')).kind,'error');
 assert.equal((await investmentData(ctx,JSON.stringify({schema:1,hurdle:.2,assumptionsAsOf:'2026-12-11',cases:[{id:'../../secret'}]}))).kind,'error');
 assert.equal(called,0);
});

import {makeDir} from '../../test/kit.mjs';
import {createDeal} from '../../src/deals.mjs';
test('an authorized principal runs against exact selected deal paths and no writes',async()=>{
 const dir=makeDir(),now=new Date('2026-12-11T12:00:00Z');
 const {id}=createDeal({dir,by:'Example Principal',now:now.toISOString(),patch:{property:{type:'hospitality',metro:'38060'},sourced:{'loan.balance':{value:7000000,source:'bank_tape',asOf:'2026-12-01'},'property.size':{value:100,source:'public_record',asOf:'2026-12-01'},'income.noi':{value:1100000,source:'bank_tape',asOf:'2026-11-30'}}}});
 let received;
 const ctx={denied:false,client:{async unitOfWork(paths,fn){received=paths;return {result:fn(dir)};}}};
 const raw=JSON.stringify({schema:1,hurdle:.2,assumptionsAsOf:'2026-12-11',cases:[{id,price:3000000,acquisitionCost:10000,probabilities:{dpo:1,modify:0,foreclose:0}}]});
 const r=await investmentData(ctx,raw,now);assert.equal(r.kind,'ok');
 assert.ok(received.includes('deals/'+id+'.json'));assert.ok(!received.includes('deals/'));
 assert.equal(r.report.cases[0].id,id);assert.equal(r.report.comparison.institutions.length,0);
});
import {investmentResponse} from '../lib/deals-investment.mjs';
test('server POST report is no-store, script-free, and escapes source text',async()=>{
 const report={hurdle:.2,comparison:{institutions:[],excluded:[]},cases:[{id:'deal-0123456789',sector:'<img src=x>',route:{reason:'<script>alert(1)</script>'},market:{ok:false},recovery:{ok:false,reason:'<unsafe>'}}]};
 const response=investmentResponse({kind:'ok',report}),html=await response.text();
 assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');assert.ok(!html.includes('<script>'));assert.ok(html.includes('&lt;script&gt;'));assert.ok(html.includes('&lt;img src=x&gt;'));
 assert.equal(investmentResponse({kind:'denied'}).status,403);
});
