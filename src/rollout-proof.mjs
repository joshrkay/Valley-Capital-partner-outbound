// Evidence assessment only. Human reviewed references are required; this module never fetches or enables sources.
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {readJson,writeJson,audit} from './store.mjs';
export const ROLLOUT_PROOF_REL='origination-rollout/proofs.json';
const stable=x=>Array.isArray(x)?'['+x.map(stable).join(',')+']':x&&typeof x==='object'?'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+stable(x[k])).join(',')+'}':JSON.stringify(x);
export const proofDigest=x=>createHash('sha256').update(stable(x)).digest('hex');
const str=x=>typeof x==='string'&&x.length>0&&x.length<=300&&x===x.trim()&&!/[\x00-\x1f\x7f]/.test(x);
const sha=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const date=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
const age=(a,b)=>(Date.parse(b)-Date.parse(a))/86400000;
const period=(start,end,now,max)=>date(start)&&date(end)&&start<=now&&now<=end&&age(start,end)<=max;
const int=x=>Number.isSafeInteger(x)&&x>=0;
const cash=x=>Number.isFinite(x)&&x>=0&&x<=1e12&&Math.abs(x*100-Math.round(x*100))<1e-5;
const fields={assessor:['apn','class','parcelState','units'],recorder:['documentNumber','documentType','recordedOn','apn','deedReference','partyRole','amount','releaseScope']};
const sample=(county,role,digest,ids)=>[...new Set(ids)].sort((a,b)=>proofDigest([county,role,digest,a]).localeCompare(proofDigest([county,role,digest,b]))).slice(0,10);
export function sourceExpectations(county,role,s){
 if(!s?.sourcePresent||s.stale||!sha(s.source?.sha256)||!str(s.source.url)||!date(s.asOf))return null;
 const receiptRows=role==='assessor'?s.counts?.read:s.receiptRows;
 if(!int(receiptRows)||receiptRows===0)return null;
 const ids=role==='assessor'?s.rows.map(r=>r.id):[...s.chains.flatMap(c=>c.documents.map(d=>c.id+':'+d.documentNumber)),...s.unlinked.map(d=>'unlinked:'+d.documentNumber)];
 const holderRows=role==='recorder'?s.chains.filter(c=>c.status==='recorded-evidence'&&c.recordedBeneficiary?.key):[];
 const digest=proofDigest(s);
 return {sourceDigest:s.source.sha256,snapshotDigest:digest,sourceUrl:s.source.url,receiptRows,fields:fields[role],sample:sample(county,role,digest,ids),
 holderSample:sample(county,role+'-holder',digest,holderRows.map(c=>c.id)).map(id=>({id,holderKey:holderRows.find(c=>c.id===id).recordedBeneficiary.key}))};
}
function exactChecks(actual,expected,verify){
 return Array.isArray(actual)&&actual.length===expected.length&&new Set(actual.map(a=>a?.id)).size===actual.length&&expected.every(e=>verify(actual.find(a=>a?.id===(typeof e==='string'?e:e.id)),e));
}
function verifySource({county,role,source,snapshot,proof,now}){
 const e=sourceExpectations(county,role,snapshot),r=source?.rights,d=source?.delivery,l=source?.live,b=[];
 const rights=r&&period(r.approvedOn,r.validThrough,now,366)&&str(r.approvedBy)&&str(r.reference)&&['commercialPurpose','internalUse','retention','joins','directCustodian'].every(k=>r[k]===true);
 if(!rights)b.push(role+'-source-rights-proof-pending');
 const delivery=d&&period(d.reviewedOn,d.validThrough,now,90)&&str(d.reviewedBy)&&str(d.reference)&&str(d.deliveryReference)&&d.reference!==d.deliveryReference&&['direct-custodian-file','official-bulk-file'].includes(d.method)&&e&&d.sourceUrl===e.sourceUrl&&sha(d.layoutSha256)&&d.fields&&Object.keys(d.fields).length===e.fields.length&&e.fields.every(f=>str(d.fields[f]))&&new Set(Object.values(d.fields)).size===e.fields.length&&rights&&r.approvedOn<=d.reviewedOn;
 if(!delivery)b.push(role+'-delivery-layout-proof-pending');
 const live=l&&e&&delivery&&period(l.checkedOn,l.validThrough,now,30)&&l.checkedOn<=proof.recordedOn&&l.checkedOn>=snapshot.asOf&&l.checkedOn>=d.reviewedOn&&str(l.verifiedBy)&&l.verifiedBy!==proof.recordedBy&&l.verifiedBy!==r.approvedBy&&str(l.independentCountReference)&&l.independentCountReference!==d.deliveryReference&&l.method==='independent-custodian-live-review'&&l.sourceDigest===e.sourceDigest&&l.snapshotDigest===e.snapshotDigest&&l.liveCustodianRows===e.receiptRows&&l.receiptRows===e.receiptRows&&e.sample.length>0&&exactChecks(l.checks,e.sample,a=>a&&str(a.evidence)&&a.verdicts&&Object.keys(a.verdicts).length===e.fields.length&&e.fields.every(f=>a.verdicts[f]==='match'))&&(role!=='recorder'||e.holderSample.length>0&&exactChecks(l.holderChecks,e.holderSample,(a,h)=>a&&str(a.evidence)&&a.authority==='authoritative-current-holder'&&a.holderKey===h.holderKey&&date(a.asOf)&&a.asOf<=l.checkedOn&&age(a.asOf,l.checkedOn)<=30));
 if(!live)b.push('live-'+role+'-verification-pending');
 return {blockers:b,expected:e?{sourceDigest:e.sourceDigest,snapshotDigest:e.snapshotDigest,receiptRows:e.receiptRows,sampleN:e.sample.length,holderSampleN:e.holderSample.length}:null};
}
function allocation(proof,pilot,county,now){
 const c=proof?.cost,a=c?.allocations;
 if(!pilot?.complete||!pilot.byCounty?.[county]?.comparable||!date(pilot.validThrough)||now>pilot.validThrough||!c||!str(c.verifiedBy)||c.verifiedBy===proof.recordedBy||!str(c.reference)||!date(c.checkedOn)||c.checkedOn>now||c.checkedOn>proof.recordedOn||c.checkedOn<pilot.window.end||c.pilotDigest!==pilot.proofDigest||!Array.isArray(a)||a.length!==pilot.counties.length*2)return null;
 const sources=['public',pilot.source],seen=new Set();
 for(const x of a){const k=x?.county+'|'+x?.source;if(!pilot.counties.includes(x?.county)||!sources.includes(x?.source)||seen.has(k)||!cash(x.costUsd)||!int(x.researchMinutes))return null;seen.add(k);}
 for(const s of sources){const rows=a.filter(x=>x.source===s);if(Math.round(rows.reduce((n,x)=>n+x.costUsd,0)*100)!==Math.round(pilot.totals[s].costUsd*100)||rows.reduce((n,x)=>n+x.researchMinutes,0)!==pilot.totals[s].researchMinutes)return null;}
 const n=pilot.byCounty[county].incremental;
 if(!int(n.R)||!int(n.E)||n.total!==n.R+n.E||n.total<=0)return null;
 const costs=a.filter(x=>x.county===county),trial=costs.find(x=>x.source===pilot.source);
 if(!trial||!cash(pilot.marginalCeilingUsd)||trial.costUsd/n.total>pilot.marginalCeilingUsd||pilot.annualQuoteUsd!==null&&(!cash(pilot.annualCeilingUsd)||pilot.annualQuoteUsd>pilot.annualCeilingUsd))return null;
 return {incrementalLoanUnits:n,allocatedCosts:costs,costPerIncrementalLeadUsd:Number((trial.costUsd/n.total).toFixed(2)),marginalCeilingUsd:pilot.marginalCeilingUsd};
}
export function assessRolloutProof({county,proof,decision,snapshots={},pilot,now,externalBlockers=[],contextDigest=null}){
 const blockers=[...externalBlockers];
 if(!proof||proof.county!==county||!str(proof.recordedBy)||!date(proof.recordedOn)||proof.recordedOn>now||proof.source!==pilot?.source)blockers.push('county-proof-pending');
 const sources={};
 for(const role of ['assessor','recorder']){
  const result=verifySource({county,role,source:proof?.sources?.[role],snapshot:snapshots[role==='assessor'?'assessor':'debt'],proof,now});
  sources[role]=result.expected;blockers.push(...result.blockers);
 }
 const allocated=allocation(proof,pilot,county,now);
 if(!allocated)blockers.push('county-cost-allocation-or-marginal-ceiling-unresolved');
 const digest=proof?proofDigest(proof):null;
 const assessmentDigest=blockers.length?null:proofDigest({county,digest,sources,allocated,pilotDigest:pilot.proofDigest,contextDigest});
 const approved=assessmentDigest&&decision?.county===county&&str(decision.by)&&date(decision.on)&&decision.on>=proof.recordedOn&&decision.on<=now&&decision.proofDigest===digest&&decision.assessmentDigest===assessmentDigest;
 return {status:blockers.length?'blocked':approved?'approved':'ready',blockers,proofDigest:digest,assessmentDigest,sourceExpectations:sources,...(allocated??{costPerIncrementalLeadUsd:null}),activationAuthorized:false};
}
// Keep only the explicitly reviewed metadata; not raw source rows or owner/borrower/contact information.
export function normalizeRolloutProof({county,source,sources,cost,recordedBy,recordedOn}){
 const pick=(x,keys)=>Object.fromEntries(keys.filter(k=>x&&Object.hasOwn(x,k)).map(k=>[k,x[k]]));
 const objects=(x,keys)=>Object.fromEntries(keys.map(k=>[k,x?.[k]]).filter(([,v])=>v!==undefined));
 const cleanCheck=(v,keys)=>Array.isArray(v)&&v.length<=10?v.map(x=>pick(x,keys)):null;
 function cleanSource(role){
  const s=sources?.[role],d=s?.delivery,l=s?.live;
  const rights=pick(s?.rights,['approvedBy','approvedOn','validThrough','reference','commercialPurpose','internalUse','retention','joins','directCustodian']);
  const delivery={...pick(d,['reviewedBy','reviewedOn','validThrough','reference','deliveryReference','method','sourceUrl','layoutSha256']),fields:objects(d?.fields,fields[role])};
  const live={...pick(l,['verifiedBy','checkedOn','validThrough','method','sourceDigest','snapshotDigest','independentCountReference','liveCustodianRows','receiptRows']),
   checks:cleanCheck(l?.checks,['id','evidence','verdicts'])?.map(x=>({...x,verdicts:objects(x.verdicts,fields[role])}))??null,
   holderChecks:cleanCheck(l?.holderChecks,['id','holderKey','evidence','authority','asOf'])};
  return {rights,delivery,live};
 }
 const cleanCost={...pick(cost,['verifiedBy','checkedOn','reference','pilotDigest']),allocations:Array.isArray(cost?.allocations)&&cost.allocations.length<=42?cost.allocations.map(x=>pick(x,['county','source','costUsd','researchMinutes'])):null};
 const normalized={county,source,sources:{assessor:cleanSource('assessor'),recorder:cleanSource('recorder')},cost:cleanCost,recordedBy,recordedOn};
 // Unexpected nested structures cannot smuggle source records into metadata slots.
 function safe(x){if(x===null||typeof x==='boolean'||Number.isFinite(x)||str(x))return true;if(Array.isArray(x))return x.every(safe);return x&&typeof x==='object'&&Object.values(x).every(safe);}
 function primitiveTree(x,path=[]){if(x===null||typeof x!=='object')return safe(x);const key=path.at(-1);if(['fields','verdicts'].includes(key))return Object.values(x).every(v=>v===null||typeof v!=='object'&&safe(v));if(Array.isArray(x))return ['checks','holderChecks','allocations'].includes(key)&&x.every(v=>primitiveTree(v,[...path,'row']));if(!['sources','assessor','recorder','rights','delivery','live','cost','row',undefined].includes(key))return false;return Object.entries(x).every(([k,v])=>primitiveTree(v,[...path,k]));}
 if(!primitiveTree(normalized))throw new Error('Invalid county proof metadata. Nothing stored.');
 return normalized;
}
export function readRolloutProofs(dir){
 const value=readJson(join(dir,ROLLOUT_PROOF_REL),{schema:1,entries:{}});
 if(value?.schema!==1||!value.entries||typeof value.entries!=='object'||Array.isArray(value.entries))throw new Error('County rollout proof ledger unreadable.');
 for(const [county,e] of Object.entries(value.entries))if(e?.proof?.county!==county||e.digest!==proofDigest(e.proof))throw new Error('County rollout proof ledger unreadable.');
 return value;
}
export function storeRolloutProof(dir,proof){
 const state=readRolloutProofs(dir),digest=proofDigest(proof);
 if(state.entries[proof.county]?.digest===digest)return {unchanged:true,county:proof.county,proofDigest:digest};
 state.entries[proof.county]={proof,digest,decision:null};writeJson(join(dir,ROLLOUT_PROOF_REL),state);
 audit(dir,{type:'county_rollout_proof_recorded',county:proof.county,proofDigest:digest});
 return {unchanged:false,county:proof.county,proofDigest:digest};
}
export function storeRolloutDecision(dir,decision){
 const state=readRolloutProofs(dir),e=state.entries[decision.county];
 if(!e||e.digest!==decision.proofDigest)throw new Error('County proof changed.');
 e.decision=decision;writeJson(join(dir,ROLLOUT_PROOF_REL),state);
 audit(dir,{type:'county_rollout_assessment_approved',county:decision.county,proofDigest:decision.proofDigest,assessmentDigest:decision.assessmentDigest});
 return {county:decision.county,status:'approved',activationAuthorized:false};
}
