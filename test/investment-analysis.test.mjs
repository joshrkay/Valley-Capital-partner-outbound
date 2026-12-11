import {test} from 'node:test';
import assert from 'node:assert/strict';
import {marketRelative,stabilizationCase,recoveryComparison,rankInstitutionalOpportunities} from '../src/investment-analysis.mjs';
const now='2026-12-11';
const obs=(value,start,end,sourceRef)=>({value,start,end,sourceRef});
const b=(value,start,end,id,extra={})=>({id,sector:'hospitality',metro:'38060',scope:{kind:'metro',code:'38060'},metric:'revpar',unit:'usd-per-available-room-night',definition:'Same reporting universe',period:{start,end},source:{publisher:'Test report',url:'https://example.org/report',approval:{internalUse:true}},value,...extra});
test('matched annual property and market observations show relative growth and no inferred cause',()=>{
 const property={metro:'38060',sector:'hospitality'};
 const records=[b(100,'2024-01-01','2024-12-31','old'),b(120,'2025-01-01','2025-12-31','new')];
 const input={metric:'revpar',unit:'usd-per-available-room-night',marketStartId:'old',marketEndId:'new',propertyStart:obs(100,'2024-01-01','2024-12-31','a'),propertyEnd:obs(75,'2025-01-01','2025-12-31','b')};
 const r=marketRelative({property,records,input,now});
 assert.equal(r.propertyGrowth,-.25);assert.equal(r.marketGrowth,.2);assert.equal(r.gap,-.45);
 assert.equal(marketRelative({property,records:[records[0],{...records[1],scope:{kind:'county',code:'04013'}}],input,now}).ok,false);
 assert.equal(marketRelative({property,records,input:{...input,propertyEnd:{...input.propertyEnd,start:'2025-02-01'}},now}).ok,false);
 assert.equal(marketRelative({property,records,input:{...input,propertyStart:{...input.propertyStart,value:0}},now}).ok,false);
});
test('stabilization keeps property ownership economics separate and charges timing, capital and carrying costs',()=>{
 const r=stabilizationCase({asIsValue:10000000,assumptions:{targetAnnualNcf:900000,exitCapRate:.075,months:12,capitalCost:500000,monthlyCarry:10000,sellingCostRate:.02},hurdle:.2});
 assert.equal(r.stabilizedValue,12000000);assert.equal(r.nominalNetValue,11140000);
 // 11.76M at month 12, less 500k upfront and the monthly carry PV.
 assert.ok(Math.abs(r.presentValue-(11760000/1.2-500000-Array.from({length:12},(_,m)=>10000/1.2**((m+1)/12)).reduce((a,b)=>a+b,0)))<.01);
 assert.equal(stabilizationCase({asIsValue:100,assumptions:{targetAnnualNcf:10,exitCapRate:0,months:12,capitalCost:0,monthlyCarry:0,sellingCostRate:0},hurdle:.2}).ok,false);
});
const exits={dpo:{ok:true,months:12,flows:[{month:12,amount:120}]},modify:{ok:true,months:24,flows:[{month:24,amount:144}]},foreclose:{ok:true,months:12,flows:[{month:0,amount:-20},{month:12,amount:60}]}};
test('weighted note NPV, downside and bid cap use mutually exclusive explicit probabilities, not averaged IRR',()=>{
 const r=recoveryComparison({exits,probabilities:{dpo:.4,modify:.3,foreclose:.3},hurdle:.2,price:70});
 assert.equal(r.ok,true);assert.equal(r.indicativeCeiling,79);assert.equal(r.expectedNpv,9);assert.equal(r.worstNpv,-40);assert.equal(r.probabilityNegativeNpv,.3);assert.equal(r.worstCapitalAtRisk,90);assert.equal(r.expectedMonths,15.6);
 assert.equal(recoveryComparison({exits,probabilities:{dpo:.4,modify:.3,foreclose:.2},hurdle:.2,price:70}).ok,false);
 assert.equal(recoveryComparison({exits:{...exits,foreclose:{ok:false}},probabilities:{dpo:.4,modify:.3,foreclose:.3},hurdle:.2,price:70}).ok,false);
});
test('comparison never ranks duplicate loan identities or unverified/incomplete/provisional routes',()=>{
 const base={hurdle:.2,recovery:{ok:true,expectedNpv:9,worstNpv:-40,worstCapitalAtRisk:90},route:{status:'qualified',accountId:'bank-a'},provisional:false};
 const r=rankInstitutionalOpportunities([{...base,id:'a',loanId:'loan-1'},{...base,id:'b',loanId:'loan-2',recovery:{...base.recovery,expectedNpv:20}},{...base,id:'c',loanId:'loan-3',route:{status:'research-lead'}},{...base,id:'d',loanId:'loan-4',provisional:true},{...base,id:'e',loanId:'loan-5'},{...base,id:'f',loanId:'loan-5'}],.2);
 assert.deepEqual(r.ranked.map(x=>x.id),['b','a']);assert.equal(r.institutions[0].opportunities,2);assert.equal(r.institutions[0].expectedNpv,29);assert.equal(r.excluded.length,4);
});
test('explicit downside and duration constraints exclude a high modeled expected NPV',()=>{
 const r=recoveryComparison({exits,probabilities:{dpo:.4,modify:.3,foreclose:.3},hurdle:.2,price:70,acquisitionCost:5});
 assert.equal(r.indicativeCeiling,74);assert.equal(r.expectedNpv,4);assert.equal(r.worstNpv,-45);assert.equal(r.worstCapitalAtRisk,95);
 const row={id:'a',loanId:'loan-1',hurdle:.2,recovery:r,route:{status:'qualified',accountId:'bank-a'},provisional:false};
 const ranked=rankInstitutionalOpportunities([row],.2,{maxNegativeNpvProbability:.2,maxWorstNpvLossPerCapital:.6,maxExpectedMonths:30});
 assert.equal(ranked.ranked.length,0);assert.match(ranked.excluded[0].reason,/downside/);
});
test('market matched sale-price growth is a counterfactual per-key metric, not property valuation',()=>{
 const property={metro:'38060',sector:'hospitality'};
 const metric='sale_price_per_key',unit='usd-per-key';
 const records=[b(100000,'2024-01-01','2024-12-31','old',{metric,unit}),b(120000,'2025-01-01','2025-12-31','new',{metric,unit})];
 const input={metric,unit,marketStartId:'old',marketEndId:'new',propertyStart:obs(100000,'2024-01-01','2024-12-31','a'),propertyEnd:obs(75000,'2025-01-01','2025-12-31','b')};
 const r=marketRelative({property,records,input,now});
 assert.equal(r.ok,true);assert.equal(r.marketMatchedEndMetric,120000);assert.equal(r.observedVsMarketMatched,-45000);
});
