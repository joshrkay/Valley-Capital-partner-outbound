import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { importMarketEvidence, marketEvidenceFor, MARKET_EVIDENCE_REL } from '../src/opportunities-market.mjs';
import { readJson } from '../src/store.mjs';
import { LOADS, covers } from '../src/uow.mjs';

const source = {publisher:'Invented Tourism Board', title:'Synthetic quarterly hotel report',url:'https://example.test/report',retrievedOn:'2026-10-15',
  approval:{by:'Example Principal',on:'2026-10-16',internalUse:true,method:'manual'}};
const metric = (over={}) => ({
 sector:'hospitality', metro:'38060',scope:{kind:'metro',code:'38060'},metric:'adr',unit:'usd-per-occupied-room-night',
 value:150,definition:'Average room revenue divided by occupied room nights; published actual, not a property estimate.',
 period:{start:'2026-07-01',end:'2026-09-30'},source,...over,
});
const row={id:'cmbs:2222222:1',properties:[{name:'Invented Hotel',metro:'38060',sector:'hospitality',countyFips:'04013',zip:'85001'}]};
test('approved manual report import is private, idempotent and retains original metric/period/scope definitions', () => {
 const dir=mkdtempSync(join(tmpdir(),'market-evidence-test-'));
 try {
  const result=importMarketEvidence({dir,records:[metric()],by:'Example Principal',now:'2026-12-10'});
  assert.equal(result.added,1);
  assert.equal(importMarketEvidence({dir,records:[metric()],by:'Example Principal',now:'2026-12-10'}).added,0);
  const view=marketEvidenceFor({row,stored:readJson(join(dir,MARKET_EVIDENCE_REL)),now:'2026-12-10'});
  const f=view.properties[0].benchmarks[0];
  assert.equal(f.value,150);assert.equal(f.scope.kind,'metro');assert.equal(f.source.url,'https://example.test/report');
  assert.equal(f.period.end,'2026-09-30');assert.equal(f.definition,metric().definition);
  assert.equal(f.status,'current');assert.ok(view.properties[0].missing.includes('revpar'));
  assert.match(view.caveat,/not .*property/i);
 } finally {rmSync(dir,{recursive:true,force:true});}
});
test('refuse unapproved rights, wrong units, unsupported geography, invalid date, or speculative future period before writing', () => {
 const dir=mkdtempSync(join(tmpdir(),'market-evidence-refuse-'));
 try {
  for(const m of [metric({source:{...source,approval:null}}),metric({unit:'usd-month'}),metric({scope:{kind:'county',code:'99999'}}),metric({source:{...source,url:'file:///private/report'}}),metric({period:{start:'2026-02-31',end:'2026-03-31'}}),metric({period:{start:'2026-07-01',end:'2027-09-30'}})]) {
   assert.throws(()=>importMarketEvidence({dir,records:[metric(),m],by:'Example Principal',now:'2026-12-10'}));
   assert.equal(readJson(join(dir,MARKET_EVIDENCE_REL),null),null);
  }
 } finally {rmSync(dir,{recursive:true,force:true});}
});
test('named submarket is not inferred from ZIP/county and older approved data is explicitly stale', () => {
 const dir=mkdtempSync(join(tmpdir(),'market-evidence-scope-'));
 try {
  const old=metric({source:{...source,retrievedOn:'2025-09-01',approval:{...source.approval,on:'2025-09-02'}},period:{start:'2025-01-01',end:'2025-06-30'}});
  importMarketEvidence({dir,by:'Example Principal',now:'2026-12-10',records:[old,metric({scope:{kind:'named-submarket',name:'Invented Downtown'}}),metric({metro:'19740',scope:{kind:'metro',code:'19740'}})]});
  const view=marketEvidenceFor({row,stored:readJson(join(dir,MARKET_EVIDENCE_REL)),now:'2026-12-10'});
  assert.equal(view.properties[0].benchmarks.length,1);
  assert.equal(view.properties[0].benchmarks[0].status,'stale');
  assert.equal(view.properties[0].unmatchedScopeCount,1);
  assert.ok(view.properties[0].missing.includes('adr'),'stale alone cannot establish a current metric');
 } finally {rmSync(dir,{recursive:true,force:true});}
});
test('manual evidence store is never loaded by any existing model-facing action',()=>{
 for(const [action,list] of Object.entries(LOADS)) assert.ok(!list.some(p=>covers(p,MARKET_EVIDENCE_REL)),action);
});

test('private CLI imports a permitted synthetic report and selected collateral review shows aggregate context',async()=>{
 const {mkdirSync,writeFileSync}=await import('node:fs');
 const {execFileSync}=await import('node:child_process');
 const dir=mkdtempSync(join(tmpdir(),'market-cli-'));
 const inputDir=mkdtempSync(join(tmpdir(),'market-cli-input-'));
 try {
  const file=join(inputDir,'approved-input.json');
  writeFileSync(file,JSON.stringify([metric()]));
  const env={...process.env,OUTBOUND_DATA_DIR:dir};
  const run=(...args)=>JSON.parse(execFileSync(process.execPath,['cli.mjs','opportunities',...args],{cwd:new URL('..',import.meta.url),env,encoding:'utf8'}));
  assert.equal(run('market-import','--from-file',file,'--by','Example Principal').added,1);
  const colocated=join(dir,'raw-input.json');
  writeFileSync(colocated,JSON.stringify([metric()]));
  assert.throws(()=>run('market-import','--from-file',colocated,'--by','Example Principal'),/outside both/);
  mkdirSync(join(dir,'sources/edgar'),{recursive:true});
  const key='cmbs:2222222:1';
  writeFileSync(join(dir,'sources/edgar/loans.json'),JSON.stringify({[key]:{key,cik:'2222222',assetNumber:'1',assetLevel:true,period:'2026-09-30',
   properties:[{name:'Invented Hotel',metro:{cbsa:'38060'},sector:'hospitality'}]}}));
  const detail=run('collateral','--id',key);
  assert.equal(detail.benchmarks.properties[0].benchmarks[0].value,150);
  assert.equal(detail.marketLiquidity.status,'unknown');
  assert.equal(detail.fit.rubric.approved,false);
 } finally {rmSync(dir,{recursive:true,force:true});rmSync(inputDir,{recursive:true,force:true});}
});
test('conflicting values from the same source and period are rejected instead of overwritten',()=>{
 const dir=mkdtempSync(join(tmpdir(),'market-conflict-'));
 try {
  importMarketEvidence({dir,records:[metric()],by:'Example Principal',now:'2026-12-10'});
  const before=readJson(join(dir,MARKET_EVIDENCE_REL));
  assert.throws(()=>importMarketEvidence({dir,records:[metric({value:151})],by:'Example Principal',now:'2026-12-10'}),/conflict/i);
  assert.deepEqual(readJson(join(dir,MARKET_EVIDENCE_REL)),before);
 } finally {rmSync(dir,{recursive:true,force:true});}
});
