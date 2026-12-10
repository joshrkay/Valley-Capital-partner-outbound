import test from 'node:test';
import assert from 'node:assert/strict';
import { makeDir } from './kit.mjs';
import { join } from 'node:path';
import { writeJson, readJson, readJsonl, appendJsonl } from '../src/store.mjs';
import { loadCollateralRubric } from '../src/opportunities-collateral.mjs';
import { newDealId } from '../src/deals.mjs';
import { LOADS, covers } from '../src/uow.mjs';
import * as qualification from '../src/opportunities-qualification.mjs';

const key = 'cmbs:1111111:3', reviewId = newDealId(key), now = new Date('2026-12-09T12:00:00Z');
const loansPath = 'sources/edgar/loans.json';
const accountId = 'example-servicer';
const loan = {
  key, cik:'1111111', assetNumber:'3', assetLevel:true, period:'2026-11-30', balance:7150000, originalBalance:9000000,
  paymentStatus:{code:'3',label:'90 or more days delinquent'}, specialServicingSince:'2026-09-30',
  specialServicer:'Example Servicer LLC', specialServicerMatched:true,
  properties:[{name:'Invented Hotel', metro:{cbsa:'38060'}, sector:'hospitality', state:'AZ'}],
  _source:{source:'edgar',endpoint:'ABS-EE 0001111111-26-000001 exh_102.xml',fetchedAt:'2026-12-01T00:00:00Z'},
};
const account = {id:accountId,name:'Example Servicer LLC',type:'servicer',sectors:['hospitality'],person:{name:'Named Example'}};
const rubric = loadCollateralRubric();
const approved = {...rubric,approval:{version:rubric.version,by:'Example Principal',on:'2026-12-05'}};
const evidence = (documentRef,sourceKind='public_record',asOf='2026-12-06')=>({ documentRef, sourceKind, asOf });
const reviewed = {
  criteria:{
    location:{decision:'fit',...evidence('DOC-01')},
    property:{decision:'fit',...evidence('DOC-02')},
    liquidity:{decision:'fit',...evidence('DOC-03','market_report')},
    economics:{decision:'fit',...evidence('DOC-04','bank_tape')},
  },
  loanReviewed:true,
  lien:{position:'first',...evidence('LIEN-01','title_report')},
  route:{accountId,role:'special-servicer',...evidence('ROUTE-01','servicing_document')},
  validThrough:'2026-12-20',
};
const setup = () => {
  const dir=makeDir();
  writeJson(join(dir,loansPath),{[key]:loan});
  writeJson(join(dir,'accounts',accountId+'.json'),account);
  return dir;
};
const submit=(dir, input=reviewed, r=approved)=>qualification.reviewOpportunity({dir,id:reviewId,by:'Reviewing Principal',input,rubric:r,now});
const detail=(dir,options={})=>qualification.readQualification({dir,id:reviewId,rubric:approved,now,...options});

test('principal can qualify only with the approved collateral rubric, documented lien, reported debt and existing verified route', () => {
  const dir=setup();
  const blocked=submit(dir,reviewed,rubric);
  assert.equal(blocked.status,'research-lead');
  assert.ok(blocked.reasons.includes('rubric-unapproved'));
  assert.equal(blocked.accountId,null);
  const result=submit(dir);
  assert.equal(result.status,'qualified');
  assert.equal(result.accountId,accountId);
  assert.equal(result.loanFit.balanceUsd,7150000);
  assert.equal(result.loanFit.status,'non-performing');
  assert.equal(detail(dir).decision.status,'qualified');
  assert.deepEqual(readJson(join(dir,'accounts',accountId+'.json')),account,'account is read only, no outreach or candidate changes');
  assert.deepEqual(readJson(join(dir,loansPath)),{[key]:loan});
  assert.equal(readJsonl(join(dir,'touches.jsonl')).length,0);
});

test('unknown documentation and estimates never pass the first-lien, status or loan-size tests', () => {
  const dir=setup();
  const input={...reviewed,lien:{position:'first',...evidence('EST-01','principal_estimate')},criteria:{...reviewed.criteria,liquidity:{decision:'fit'}}};
  const blocked=submit(dir,input);
  assert.equal(blocked.status,'research-lead');
  assert.ok(blocked.reasons.includes('current-first-lien-not-documented'));
  assert.ok(blocked.reasons.includes('collateral-liquidity-unresolved'));
  writeJson(join(dir,loansPath),{[key]:{...loan,balance:null,paymentStatus:{code:'4',label:'Performing matured balloon'}}});
  const next=submit(dir);
  assert.equal(next.status,'research-lead');
  assert.ok(next.reasons.includes('loan-size-unresolved-or-outside-buybox'));
  assert.ok(next.reasons.includes('loan-status-unresolved-or-outside-buybox'));
});
test('expired evidence and an amended underlying SEC filing return a previously qualified lead to review', () => {
  const dir=setup();
  submit(dir);
  assert.equal(detail(dir,{now:new Date('2026-12-21T00:00:00Z')}).decision.status,'research-lead');
  writeJson(join(dir,loansPath),{[key]:{...loan,balance:7151000}});
  const changed=detail(dir).decision;
  assert.equal(changed.status,'research-lead');
  assert.ok(changed.reasons.includes('review-basis-changed'));
  assert.equal(changed.accountId,null);
});
test('institutional route resolves solely to one existing matched account; opt-outs and suppression block it without account changes', () => {
  const dir=setup();
  const unknown=submit(dir,{...reviewed,route:{...reviewed.route,accountId:'not-an-existing-account'}});
  assert.ok(unknown.reasons.includes('institutional-route-unverified'));
  writeJson(join(dir,'accounts','second.json'),{...account,id:'second'});
  const ambiguous=submit(dir);
  assert.ok(ambiguous.reasons.includes('institutional-route-unverified'));
  const {dir:unique}= {dir:setup()};
  submit(unique);
  writeJson(join(unique,'suppression.json'),{entries:[{type:'institution',value:account.name}]});
  const suppressed=detail(unique).decision;
  assert.ok(suppressed.reasons.includes('institutional-route-guard-blocked'));
  assert.equal(suppressed.accountId,null);
  const stopped=setup();submit(stopped);
  appendJsonl(join(stopped,'touches.jsonl'),{type:'opt_out',accountId,institution:account.name,date:'2026-12-08T00:00:00Z'});
  assert.ok(detail(stopped).decision.reasons.includes('institutional-route-guard-blocked'));
});

test('a later documented conflicting existing deal cannot be ignored in qualification', () => {
  const dir=setup();
  submit(dir);
  writeJson(join(dir,'deals',reviewId+'.json'),{id:reviewId,startedFrom:{kind:'cmbs',rowId:key},
    updatedAt:'2026-12-08T00:00:00Z',
    loan:{lien:{value:'second',source:'bank_tape',asOf:'2026-12-07'}}});
  const changed=detail(dir).decision;
  assert.equal(changed.status,'research-lead');
  assert.ok(changed.reasons.includes('linked-deal-conflicting-loan-evidence'));
});

test('the platform qualification transaction can write only its private review and a counts-only audit; model-facing and score load lists cannot read it', async () => {
  const {opportunityQualificationLoads,withUnitOfWork,snapshotFromDir}=await import('../src/uow.mjs');
  const dir=setup(), prefixes=opportunityQualificationLoads(reviewId), path='opportunities/reviews/'+reviewId+'.json';
  const changes=[];
  const result=await withUnitOfWork({load:async p=>snapshotFromDir(dir,p),flush:async plan=>changes.push(plan)},prefixes,
    (mounted)=>submit(mounted));
  assert.equal(result.result.status,'qualified');
  assert.deepEqual(changes[0].docs.map(x=>x.path),[path]);
  assert.equal(changes[0].lines.length,1);
  assert.doesNotMatch(JSON.stringify(changes[0].lines), /Invented Hotel|ROUTE-01|LIEN-01|Reviewing Principal|7150000|example-servicer/);
  for(const action of ['research','draft','approve','callPrep','callDesk','score','triage'])
    assert.ok(!LOADS[action].some(p=>covers(p,path)),action);
});

test('a stale form cannot overwrite a newer principal review of the same evidence',()=>{
  const dir=setup(),token=detail(dir).reviewToken;
  submit(dir);
  assert.throws(()=>qualification.reviewOpportunity({dir,id:reviewId,by:'Another Principal',input:reviewed,rubric:approved,now,expectedToken:token}),/changed/);
  assert.equal(detail(dir).latestReview.revision,1);
});

test('qualification refuses stale filing periods and validity extending beyond the conservative review/source limits',()=>{
  const dir=setup();
  const unbounded=submit(dir,{...reviewed,validThrough:'2099-12-31'});
  assert.equal(unbounded.status,'research-lead');
  assert.ok(unbounded.reasons.includes('review-validity-too-long'));
  // A newly retrieved copy of an old statement is not newly reported loan evidence.
  writeJson(join(dir,loansPath),{[key]:{...loan,period:'2026-10-01',_source:{...loan._source,fetchedAt:'2026-12-08T00:00:00Z'}}});
  const stale=submit(dir);
  assert.equal(stale.status,'research-lead');
  assert.ok(stale.reasons.includes('filing-evidence-stale'));
});

test('private CLI refuses qualification input in the outbound snapshot tree', async()=>{
 const dir=setup(),file=join(dir,'staged-review.json');
 writeJson(file,reviewed);
 const {spawnSync}=await import('node:child_process');
 const result=spawnSync(process.execPath,['cli.mjs','opportunities','qualify','--id',reviewId,'--file',file,'--by','Reviewing Principal'],
  {cwd:new URL('..',import.meta.url),env:{...process.env,OUTBOUND_DATA_DIR:dir},encoding:'utf8'});
 assert.notEqual(result.status,0);
 assert.match(result.stderr,/outside.*OUTBOUND_DATA_DIR/i);
 assert.equal(readJson(join(dir,'opportunities','reviews',reviewId+'.json'),null),null);
});
