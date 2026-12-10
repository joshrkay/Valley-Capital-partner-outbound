import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import * as qualification from '../src/opportunities-qualification.mjs';
import * as deals from '../src/deals.mjs';
import * as store from '../src/store.mjs';
import { freezeCoveragePilot,recordCoverageWeek,coveragePilotReport,rankSample,rolloutPilotEvidence } from '../src/opportunities-pilot.mjs';

const member=(id,kind,stratum,sector='hospitality')=>({id,kind,stratum,sector,county:'04013',assetReference:'Invented-'+id,eligibilityEvidence:'Invented private independent frame record'});
const cohort={
 protocol:'valley-origination-coverage-v1',start:'2026-11-01',frame:'authorized',recorder:'unavailable',
 frameCells:['04013','04021'].flatMap(county=>['hospitality','multifamily','retail'].map(sector=>({
  county,sector,status:'authorized',frameN:county==='04013'&&['hospitality','retail'].includes(sector)?1:0,excludedCount:0,sourceRef:'Invented frame file',selectionEvidence:'Invented deterministic selection record',sourceSha256:'a'.repeat(64),classMappingVersion:'1',approvedBy:'Example Principal',approvedOn:'2026-10-30',
 }))),
 members:[member('opaque-rp1','property','R'),member('opaque-rp2','property','R','retail'),member('opaque-rl1','loan','R'),member('opaque-ep1','property','E','retail'),member('opaque-el1','loan','E','retail')],
 budget:{annualMaxUsd:1200,perIncrementalLeadMaxUsd:100,approvedBy:'Example Principal',approvedOn:'2026-10-30'},
};
const right={reference:'Invented rights record',approvedBy:'Example Principal',approvedOn:'2026-10-30',internalUse:true,manual:true,sampleOnly:true};
const obs=(id,field,status,extra={})=>({id,field,status,...(status==='valid'?{verifiedBy:'Independent Reviewer',asOf:'2026-11-01',evidence:'Invented verified evidence'}:{}),...extra});
const week=(n,source='public',outcomes=[],extra={})=>({week:n,source,kind:source==='public'?'public':'vendor',observedOn:`2026-11-${String(n*7).padStart(2,'0')}`,status:'available',rights:right,researchMinutes:60,costUsd:20,outcomes,...extra});
const withPilot=fn=>{
 const dir=mkdtempSync(join(tmpdir(),'pilot-synth-'));
 try{return fn(dir);}finally{rmSync(dir,{recursive:true,force:true});}
};
const freeze=(dir)=>freezeCoveragePilot({dir,manifest:cohort,by:'Example Principal',now:'2026-11-01'});
const approvedRubric={version:'1',approval:{version:'1',by:'Example Principal',on:'2026-10-30'},criteria:['location','property','liquidity','economics'].map(id=>({id,label:id,guidance:'Invented review rule'}))};
const record=(dir,input)=>recordCoverageWeek({dir,input,by:'Example Principal',now:'2026-12-10',rubric:approvedRubric});

test('freeze once before comparison, count unknowns instead of changing the cohort, and preserve R/E strata',()=>withPilot(dir=>{
 freeze(dir);
 assert.equal(freeze(dir).unchanged,true);
 assert.throws(()=>freezeCoveragePilot({dir,manifest:{...cohort,members:cohort.members.map((m,i)=>i?m:{...m,assetReference:'Invented different asset'})},by:'Example Principal',now:'2026-11-01'}),/frozen/i);
 record(dir,week(4,'public',[obs('opaque-rp1','parcelRecord','valid'),obs('opaque-rp2','parcelRecord','stale'),obs('opaque-ep1','parcelRecord','valid')]));
 const r=coveragePilotReport({dir,now:'2026-12-10'});
 assert.equal(r.status,'incomplete');assert.equal(r.recorder,'unavailable');
 const groups=r.sources.public.groups;
 assert.deepEqual(groups.find(g=>g.stratum==='R'&&g.kind==='property'&&g.sector==='hospitality').metrics.parcelRecord,{applicable:1,valid:1,unknown:0,stale:0,conflicted:0,unavailable:0,notApplicable:0,coverage:1,vintage:{earliest:'2026-11-01',latest:'2026-11-01'},notApplicableReasons:{hospitalityDoesNotHaveLeaseRates:0,independentlyDocumented:0}});
 assert.equal(groups.find(g=>g.stratum==='R'&&g.kind==='property'&&g.sector==='hospitality').metrics.executedLeaseRate.notApplicable,1);
 const withheld=groups.find(g=>g.stratum==='R'&&g.kind==='property'&&g.sector==='hospitality').metrics.qualifiedOpportunity;
 assert.equal(withheld.coverage,null,'unlinked property qualification is not a measured zero');
 assert.equal(withheld.unknown,1);
 assert.equal(withheld.withheld,'property-to-loan-link-unverified');
 assert.equal(groups.find(g=>g.stratum==='R'&&g.kind==='property'&&g.sector==='retail').metrics.parcelRecord.stale,1);
 assert.doesNotMatch(JSON.stringify(r),/opaque-|Invented private independent|Independent Reviewer/);
}));
test('four weekly snapshots and approved vendor comparison over identical units report marginal cost and separately verified lead yields',()=>withPilot(dir=>{
 freeze(dir);
 const qual={principalAccepted:true,principalAcceptedBy:'Example Principal',verifiedRoute:true,eligible:true,qualificationRef:'Invented review ref',qualifiedLoanRef:'Invented-opaque-rl1',qualificationRubricVersion:'1'};
 for(let n=1;n<=4;n++){
  record(dir,week(n,'public',[obs('opaque-rl1','qualifiedOpportunity','unknown'),obs('opaque-rp1','currentRoute','unknown')]));
  record(dir,week(n,'trial',[obs('opaque-rl1','qualifiedOpportunity','valid',qual),obs('opaque-rp1','currentRoute','valid',{basis:'verified-current-role',routeCheck:'correct'})]));
 }
 const r=coveragePilotReport({dir,now:'2026-12-10'});
 assert.equal(r.status,'degraded');assert.equal(r.sources.public.weeksRecorded,4);
 const compare=r.comparisons.trial;
 assert.equal(compare.byStratum.R.incrementalQualifiedLoans,1);
 assert.equal(compare.byStratum.E.incrementalQualifiedLoans,0);
 assert.equal(compare.totalCostUsd,80);
 assert.equal(compare.costPerIncrementalQualifiedLoanUsd,80);
 assert.equal(compare.purchaseAuthorized,false);
}));
test('reject invalid observations and unapproved vendor access, preserve existing immutable weeks',()=>withPilot(dir=>{
 freeze(dir);
 assert.throws(()=>record(dir,week(1,'trial',[],{rights:null})),/rights|approval/i);
 assert.throws(()=>record(dir,week(1,'public',[obs('not-in-cohort','parcelRecord','valid')])),/cohort/i);
 assert.throws(()=>record(dir,week(1,'public',[obs('opaque-rp1','executedLeaseRate','valid')])),/applicab/i);
 assert.throws(()=>record(dir,week(1,'public',[obs('opaque-rl1','qualifiedOpportunity','valid')])),/qualification|principal/i);
 record(dir,week(1,'public',[])); assert.equal(record(dir,week(1,'public',[])).unchanged,true);
 assert.throws(()=>record(dir,week(1,'public',[obs('opaque-rp1','parcelRecord','valid')])),/immutable/i);
}));

test('fixed sample ranking is deterministic and independent of source ordering',()=>{
 const ids=['invented-A','invented-B','invented-C','invented-D'];
 assert.deepEqual(rankSample(ids,2),rankSample([...ids].reverse(),2));
 assert.equal(rankSample(ids,99).length,4);
 assert.throws(()=>rankSample(['invented-A','invented-A'],2),/distinct/);
});

test('public positive qualification must be an actual existing, dated accepted principal review',()=>withPilot(dir=>{
 const day='2026-12-09',key='cmbs:1111111:3';
 // Own fixture below writes source and account, then calls the real qualification interface.
  const reviewId=deals.newDealId(key);
  const m={...cohort,start:'2026-12-03',members:cohort.members.map(x=>x.id==='opaque-rl1'?{...x,assetReference:key}:x)};
  freezeCoveragePilot({dir,manifest:m,by:'Example Principal',now:'2026-12-03'});
  const q=obs('opaque-rl1','qualifiedOpportunity','valid',{asOf:day,principalAccepted:true,principalAcceptedBy:'Example Principal',verifiedRoute:true,eligible:true,qualificationRef:reviewId,qualifiedLoanRef:key,qualificationRubricVersion:'1'});
  const input={...week(1,'public',[q]),observedOn:day};
  assert.throws(()=>record(dir,input),/same-day accepted engine review/);
  const loan={key,cik:'1111111',assetNumber:'3',assetLevel:true,period:'2026-11-30',balance:7150000,originalBalance:9000000,paymentStatus:{code:'3'},specialServicingSince:'2026-09-30',specialServicer:'Invented Servicer LLC',specialServicerMatched:true,
   properties:[{name:'Invented Hotel',metro:{cbsa:'38060'},sector:'hospitality',state:'AZ'}],_source:{source:'edgar',endpoint:'ABS-EE 0001111111-26-000001 exh_102.xml',fetchedAt:'2026-12-01T00:00:00Z'}};
  store.writeJson(join(dir,'sources/edgar/loans.json'),{[key]:loan});
  store.writeJson(join(dir,'accounts','example-servicer.json'),{id:'example-servicer',name:'Invented Servicer LLC',type:'servicer',sectors:['hospitality'],person:{name:'Invented Contact'}});
  const e=(documentRef,sourceKind='public_record')=>({documentRef,sourceKind,asOf:'2026-12-06'});
  const criteria={location:{decision:'fit',...e('DOC-1')},property:{decision:'fit',...e('DOC-2')},liquidity:{decision:'fit',...e('DOC-3','market_report')},economics:{decision:'fit',...e('DOC-4','bank_tape')}};
  const decision=qualification.reviewOpportunity({dir,id:reviewId,by:'Example Principal',rubric:approvedRubric,now:new Date(day+'T12:00:00Z'),input:{criteria,loanReviewed:true,lien:{position:'first',...e('LIEN-1','title_report')},route:{accountId:'example-servicer',role:'special-servicer',...e('ROUTE-1','servicing_document')},validThrough:'2026-12-20'}});
  assert.equal(decision.status,'qualified');
  // A genuine accepted review of this loan is not evidence that it secures an unrelated sampled parcel.
  const unrelated={...q,id:'opaque-rp1'};
  assert.throws(()=>record(dir,{...input,outcomes:[unrelated]}),/property.*loan.*link/i);
  assert.throws(()=>record(dir,{...input,source:'trial',kind:'vendor',outcomes:[unrelated]}),/property.*loan.*link/i);
  assert.equal(record(dir,input).observations,1);
  assert.equal(coveragePilotReport({dir}).sources.public.groups.find(g=>g.stratum==='R'&&g.kind==='loan').metrics.qualifiedOpportunity.valid,1);
}));

test('blocked representative frame has no representative percentages; no stored pilot is explicitly not run',()=>withPilot(dir=>{
 const empty=coveragePilotReport({dir});
 assert.equal(empty.status,'not-run');
 const m={...cohort,frame:'blocked',members:cohort.members.filter(x=>x.stratum==='E'),frameCells:cohort.frameCells.map(c=>({county:c.county,sector:c.sector,status:'unavailable'}))};
 freezeCoveragePilot({dir,manifest:m,by:'Example Principal',now:'2026-11-01'});
 for(let n=1;n<=4;n++) record(dir,week(n,'public',[],{status:'blocked',rights:null}));
 const r=coveragePilotReport({dir,now:'2026-12-10'});
 assert.equal(r.status,'degraded');
 assert.ok(r.sources.public.groups.every(g=>g.stratum==='E'));
 assert.equal(r.sources.public.groups[0].metrics.originalLender.unavailable,1);
 assert.ok(r.frameCounts.every(c=>c.frameN===null&&c.sampleN===0));
}));

test('public-data pilot stays out of all model-facing load lists and scoped snapshots',async()=>{
 const {LOADS,covers,withUnitOfWork}=await import('../src/uow.mjs');
 const {PILOT_REL}=await import('../src/opportunities-pilot.mjs');
 for(const [name,paths] of Object.entries(LOADS))assert.ok(!paths.some(p=>covers(p,PILOT_REL)),name);
 const snap={docs:{[PILOT_REL]:{schema:1,secret:'PRIVATE'}}};
 for(const action of ['research','draft','callPrep','callDesk','score','triage']){
  await withUnitOfWork({load:async()=>snap,flush:async()=>assert.fail('unexpected write')},LOADS[action],dir=>assert.throws(()=>store.readJson(join(dir,PILOT_REL)),/was not loaded/));
 }
});

test('private CLI freezes a new cohort and reports only counts, not the source/member identities',()=>withPilot(dir=>{
 const now=new Date().toISOString().slice(0,10);
 const inputDir=mkdtempSync(join(tmpdir(),'pilot-input-'));
 try{
  const m={...cohort,start:now};
  const manifestFile=join(inputDir,'manifest.json'),weekFile=join(inputDir,'week.json');
  store.writeJson(manifestFile,m);
  store.writeJson(weekFile,{...week(1,'public',[obs('opaque-rp1','parcelRecord','valid')]),observedOn:now});
  const run=(...args)=>JSON.parse(execFileSync(process.execPath,['cli.mjs','opportunities',...args],{cwd:new URL('..',import.meta.url),env:{...process.env,OUTBOUND_DATA_DIR:dir},encoding:'utf8'}));
  assert.equal(run('pilot-report').status,'not-run');
  assert.equal(run('pilot-freeze','--file',manifestFile,'--by','Example Principal').members,5);
  assert.equal(run('pilot-week','--file',weekFile,'--by','Example Principal').observations,1);
  const report=run('pilot-report');
  assert.equal(report.status,'incomplete');
  assert.equal(report.sources.public.weeksRecorded,1);
  assert.doesNotMatch(JSON.stringify(report),/opaque-|Invented private independent|Example Principal/);
 }finally{rmSync(inputDir,{recursive:true,force:true});}
}));

test('rollout comparison requires all four verified comparable weeks and separates distinct loan yield',()=>withPilot(dir=>{
 const manifest={...cohort,recorder:'authorized'};
 freezeCoveragePilot({dir,manifest,by:'Example Principal',now:'2026-11-01'});
 const fields={property:['parcelRecord','debtRecord','currentRoute','qualifiedOpportunity'],loan:['currentHolder','verifiedServicer','qualifiedOpportunity']};
 function outcomes(trial){
  return cohort.members.flatMap(m=>fields[m.kind].map(field=>{
   const evidence={asOf:'2026-11-01',verifiedBy:'Independent Reviewer',evidence:'Invented verification'};
   if(trial&&m.kind==='loan'&&field==='qualifiedOpportunity')return obs(m.id,field,'valid',{...evidence,principalAccepted:true,principalAcceptedBy:'Example Principal',verifiedRoute:true,eligible:true,qualificationRef:'Invented qualified loan review',qualifiedLoanRef:m.assetReference,qualificationRubricVersion:'1'});
   return obs(m.id,field,'unknown',evidence);
  }));
 }
 for(let n=1;n<=4;n++){
  record(dir,week(n,'public',outcomes(false)));record(dir,week(n,'trial',outcomes(true)));
  if(n<4)assert.equal(rolloutPilotEvidence({dir,source:'trial',now:'2026-12-10'}).complete,false);
 }
 const e=rolloutPilotEvidence({dir,source:'trial',now:'2026-12-10'});
 assert.equal(e.complete,true);assert.equal(e.byCounty['04013'].comparable,true);
 assert.deepEqual(e.byCounty['04013'].incremental,{R:1,E:1,total:2});
 assert.equal(e.totals.trial.costUsd,80);assert.equal(e.marginalCeilingUsd,100);
 assert.equal(rolloutPilotEvidence({dir,source:'trial',now:'2027-04-01'}).complete,false);
}));
