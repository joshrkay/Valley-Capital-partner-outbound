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
