import test from 'node:test';
import assert from 'node:assert/strict';
import { discoverOpportunities } from '../src/opportunities.mjs';
import { collateralReview, rubricApproval, loadCollateralRubric } from '../src/opportunities-collateral.mjs';
import { newDealId } from '../src/deals.mjs';
import { dealAreaLoads } from '../src/uow.mjs';
const key='cmbs:1111111:3';
const loan = {
 key, cik:'1111111', assetNumber:'3', assetLevel:true, period:'2026-12-01',
 properties:[{name:'Invented Hotel',sector:'hospitality',city:'Denver',state:'CO',county:'Denver',zip:'80202',metro:{cbsa:'19740'},yearBuilt:2002,units:120}],
};
const row = () => discoverOpportunities({ loans:{[key]:loan} }).rows[0];
test('the independent collateral rubric is unapproved by default; no fit is inferred from a loan or property grade', () => {
 const r=row(); assert.equal(r.collateralFit.status,'awaiting-rubric-approval');
 assert.equal(r.collateralFit.rubric.approved,false);
 assert.equal(r.status,'research-lead');
 const ruby=loadCollateralRubric();
 assert.equal(rubricApproval({...ruby,approval:{by:'Example Principal',on:'2026-12-09',version:ruby.version}}).approved,true);
 assert.equal(rubricApproval({...ruby,approval:{by:'Example Principal',on:'2026-02-31',version:ruby.version}}).approved,false);
 assert.equal(rubricApproval({...ruby,approval:{by:'Example Principal',on:'2026-12-09',version:'other'}}).approved,false);
});
test('review loads only the matching deal and separately scoped ZIP/county evidence, never adopts its grade', async () => {
 const id=newDealId(key), dealPath=`deals/${id}.json`, requests=[];
 const evidence={ id,startedFrom:{kind:'cmbs',rowId:key},
   property:{metro:'19740',zip:{value:'80202',source:'public_record',asOf:'2026-11-30'},county:{value:'08031',source:'public_record',asOf:'2026-11-30'}},
   income:{noi:{value:1000000,source:'broker',asOf:'2026-11-30'}},
   grade:{points:99},loan:{paymentStatus:{value:'late_90_plus'}},
 };
 const docs={ [dealPath]:evidence, 'area/state.json':{schema:1,acs5:{vintage:2024,period:'2020-2024'},cbp:{vintage:2023}},
   'area/acs/zcta/802.json':{vintage:2024,geos:{'80202':{B25064_001:[1850,124]}}} };
 const review=await collateralReview({row:row(),load:async(paths)=>{requests.push(paths);return {docs:Object.fromEntries(paths.filter(p=>Object.hasOwn(docs,p)).map(p=>[p,docs[p]]))};}});
 assert.deepEqual(requests,[[dealPath],dealAreaLoads({zip:'80202',county:'08031'}),['market-evidence/benchmarks.json']]);
 assert.equal(review.linkedDealId,id);
 assert.equal(review.economics.find(x=>x.field==='income.noi').value,1000000);
 assert.equal(review.area.facts.zip.find(x=>x.id==='B25064_001').value,1850);
 assert.match(review.area.caveat,/not this building/i);
 assert.equal(review.marketLiquidity.status,'unknown');
 assert.doesNotMatch(JSON.stringify(review), /late_90_plus|"points":99/);
});
test('wrong-origin deal is not associated and portfolio area evidence is not assumed from the first property', async () => {
 const r=row(), id=newDealId(key);
 const review=await collateralReview({row:{...r,collateralCount:2},load:async(paths)=>({docs:{[paths[0]]:{id,startedFrom:{kind:'cmbs',rowId:'cmbs:999:1'},income:{noi:{value:500000}}}}})});
 assert.equal(review.linkedDealId,null);
 assert.equal(review.area,null);
 assert.equal(review.economics.every(x=>x.value===null),true);
});
test('CLI collateral review surfaces the same approved-source evidence without writing or reading a private loan grade', async () => {
 const {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync}=await import('node:fs');
 const {join}=await import('node:path');
 const {tmpdir}=await import('node:os');
 const {execFileSync}=await import('node:child_process');
 const dir=mkdtempSync(join(tmpdir(),'origination-collateral-'));
 try {
  mkdirSync(join(dir,'sources/edgar'),{recursive:true}); mkdirSync(join(dir,'deals'));
  writeFileSync(join(dir,'sources/edgar/loans.json'),JSON.stringify({[key]:loan}));
  const id=newDealId(key),path=join(dir,'deals',id+'.json'),before=JSON.stringify({id,startedFrom:{kind:'cmbs',rowId:key},income:{noi:{value:1234567,source:'broker',asOf:'2026-11-30'}},grade:99});
  writeFileSync(path,before);
  const r=JSON.parse(execFileSync(process.execPath,['cli.mjs','opportunities','collateral','--id',key],{cwd:new URL('..',import.meta.url),env:{...process.env,OUTBOUND_DATA_DIR:dir},encoding:'utf8'}));
  assert.equal(r.economics.find(x=>x.field==='income.noi').value,1234567);
  assert.equal(r.fit.rubric.approved,false);
  assert.equal(readFileSync(path,'utf8'),before);
  assert.doesNotMatch(JSON.stringify(r),/"grade":99/);
 } finally {rmSync(dir,{recursive:true,force:true});}
});
