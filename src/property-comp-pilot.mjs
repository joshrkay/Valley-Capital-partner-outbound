// Maricopa single-parcel multifamily pilot. Only current approved offline evidence.
// This output is research, not a deal mutation, valuation opinion or outreach permission.
import { createHash } from 'node:crypto';
import { newDealId } from './deals.mjs';
import { validYmd, placeDecision } from './place.mjs';
import { summarize } from './comps.mjs';
import { loadRules } from './rules.mjs';
import { readMaricopa } from './origination-assessor.mjs';
import { MULTIFAMILY_MIN_UNITS } from './sources/parcels/colorado.mjs';
import { readMaricopaSales } from './maricopa-sales-layout.mjs';
import { readRecordedDebt } from './origination-recorded-debt.mjs';
import { readRecordedQualification } from './opportunities-recorded-qualification.mjs';
import { loanAliasConflict } from './origination-identity.mjs';

const COUNTY='04013', METRO='38060', MIN_COMPS=5;
const age=(asOf,day)=>(Date.parse(day)-Date.parse(asOf))/86400000;
const current=(asOf,day,max)=>validYmd(asOf)&&age(asOf,day)>=0&&age(asOf,day)<=max;
const date=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&validYmd(x);
const ref=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/.test(x);
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const parcel=x=>typeof x==='string'&&/^parcel:04013:\d{8}[A-Z]?$/.test(x);
const zip=x=>typeof x==='string'&&/^85\d{3}$/.test(x);
const plain=x=>typeof x==='string'&&x.length>0&&x.length<=120&&x.trim()===x&&!/[\x00-\x1f\x7f]/.test(x);
const keys=(o,k)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===k.length&&k.every(x=>Object.hasOwn(o,x));
const sha=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const decision=(config,key,day)=>placeDecision(config,key).allowed&&
 /^A principal's decision of (\d{4}-\d{2}-\d{2}):/.exec(config.place[key].decided.trim())?.[1]<=day;

function validateReview(r,day){
 const fields=['saleId','propertyId','zip','locationRef','propertyRef','unitsAtSale','deedReviewRef','comparisonRef','decision'];
 if(!keys(r,['schema','reviewedOn','reviewedBy','rightsRef','assessorSha256','salesSha256','basis','subject','comps'])||r.schema!==1||
    !date(r.reviewedOn)||!current(r.reviewedOn,day,35)||!plain(r.reviewedBy)||!ref(r.rightsRef)||!hash(r.assessorSha256)||!hash(r.salesSha256)||!hash(r.basis)||
    !keys(r.subject,['propertyId','zip','locationRef','conditionRef'])||!parcel(r.subject.propertyId)||!zip(r.subject.zip)||!ref(r.subject.locationRef)||!ref(r.subject.conditionRef)||
    !Array.isArray(r.comps)||r.comps.length>500||
    r.comps.some(c=>!keys(c,fields)||typeof c.saleId!=='string'||!/^sale:04013:[a-f0-9]{24}$/.test(c.saleId)||!parcel(c.propertyId)||!zip(c.zip)||
      ![c.locationRef,c.propertyRef,c.deedReviewRef,c.comparisonRef].every(ref)||!Number.isSafeInteger(c.unitsAtSale)||c.unitsAtSale<MULTIFAMILY_MIN_UNITS||c.unitsAtSale>1e6||!['include','exclude'].includes(c.decision))||
    new Set(r.comps.map(c=>c.saleId)).size!==r.comps.length)throw Error('Invalid or stale private property comp review package.');
}

function getSource(config,key,day,load,max){
 if(!decision(config,key,day))return {data:null,meta:{status:'not-approved'}};
 const data=load();
 if(!data.sourcePresent)return {data:null,meta:{status:'missing-offline-sample'}};
 if(data.stale||!current(data.asOf,day,max))return {data:null,meta:{status:'stale-or-source-changed',asOf:data.asOf??null}};
 return {data,meta:{status:'usable-offline-sample',asOf:data.asOf,...data.source}};
}
function groupBy(rows,ids){
 const map=new Map();
 for(const row of rows)for(const id of ids(row)){
  if(!map.has(id))map.set(id,[]);
  map.get(id).push(row);
 }
 return map;
}
function latestWithReason({sales,review,properties,subject,day}){
 const reviews=new Map(review.comps.map(c=>[c.saleId,c])), seen=new Set(), excluded=[], eligible=[];
 const nowMonth=Number(day.slice(0,4))*12+Number(day.slice(5,7));
 const saleById=new Map(sales.map(s=>[s.id,s]));
 for(const s of sales){
  const c=reviews.get(s.id);
  const reject=reason=>excluded.push({saleId:s.id,reason});
  if(s.propertyIds.includes(subject.id))reject('subject-sale');
  else if(!s.propertyReportedPriceUsd)reject('not-property-level-consideration');
  else if(!s.propertyIds.some(p=>properties.has(p)))reject('not-eligible-multifamily');
  else if(!c)reject('not-reviewed');
  else if(c.propertyId!==s.propertyIds[0])reject('review-property-mismatch');
  else if(c.decision==='exclude')reject('reviewer-excluded');
  else if(c.zip!==review.subject.zip)reject('outside-pilot-zip');
  else if(c.unitsAtSale<subject.units*0.5||c.unitsAtSale>subject.units*2)reject('unit-count-outside-band');
  else {
   const saleMonth=Number(s.saleMonth.slice(0,4))*12+Number(s.saleMonth.slice(5,7));
   if(nowMonth-saleMonth<0||nowMonth-saleMonth>=12)reject('outside-lookback');
   else if(s.saleMonth>s.recordedOn.slice(0,7))reject('sale-after-deed-recording');
   else eligible.push({saleId:s.id,deedReference:s.deedReference,propertyId:c.propertyId,saleMonth:s.saleMonth,recordedOn:s.recordedOn,
    priceUsd:s.propertyReportedPriceUsd,unitsAtSale:c.unitsAtSale,pricePerUnit:s.propertyReportedPriceUsd/c.unitsAtSale,
    sourceRefs:{location:c.locationRef,propertyAtSale:c.propertyRef,deedReview:c.deedReviewRef,comparison:c.comparisonRef}});
  }
 }
 for(const c of review.comps)if(!saleById.has(c.saleId))excluded.push({saleId:c.saleId,reason:'sale-not-in-approved-snapshot'});
 const included=[];
 const parcelMonth=groupBy(eligible,c=>[c.propertyId+'/'+c.saleMonth]);
 for(const c of eligible.sort((a,b)=>b.saleMonth.localeCompare(a.saleMonth)||a.saleId.localeCompare(b.saleId))){
  if(parcelMonth.get(c.propertyId+'/'+c.saleMonth).length>1){
   seen.add(c.propertyId);
   excluded.push({saleId:c.saleId,reason:'ambiguous-repeat-sale-month'});
  }else if(seen.has(c.propertyId))excluded.push({saleId:c.saleId,reason:'repeat-sale-same-parcel'});
  else {seen.add(c.propertyId);included.push(c);}
 }
 return {included,excluded};
}
function researchRoute({dir,rules,now,rubric,subject,chains}){
 const unknown=reason=>({accountId:null,reason});
 const active=chains.filter(c=>c.status!=='released');
 if(active.length!==1||active[0].apns.length!==1||active[0].status!=='recorded-evidence')return unknown('one-current-single-parcel-loan-not-established');
 const chain=active[0];
 try{
  const q=readRecordedQualification({dir,id:newDealId(chain.id),rules,now,rubric});
  if(q.type!=='bank-loan'||q.loanId!==chain.id||q.decision.status!=='qualified'||q.decision.propertyRefs.length!==1||
     q.decision.propertyRefs[0]!==subject.id||!q.decision.accountId||loanAliasConflict({dir,loanRef:chain.id,now}))return unknown('current-institutional-qualification-unavailable');
  return {accountId:q.decision.accountId,qualificationId:q.id,instrumentRef:chain.id,reason:'existing-qualified-account-for-research-only'};
 }catch{return unknown('current-institutional-qualification-unavailable');}
}
export function maricopaPropertyPilot({dir,review=null,rules=loadRules(),now=new Date(),rubric}){
 const day=new Date(now).toISOString().slice(0,10), config=rules.config;
 if(review!==null)validateReview(review,day);
 const assessor=getSource(config,'maricopaOrigination',day,()=>readMaricopa(dir),35);
 const dependent=(key,fn,max)=>getSource(config,key,day,()=>assessor.data?fn():{sourcePresent:false},max);
 const sale=dependent('maricopaSalesAffidavit',()=>readMaricopaSales(dir,{assessor:assessor.data,config,now:day}),90);
 const recorder=dependent('maricopaRecordedDebt',()=>readRecordedDebt(dir,{assessor:assessor.data}),35);
 const sources={assessor:assessor.meta,sales:sale.meta,recorder:recorder.meta};
 const rows=(assessor.data?.rows??[]).filter(x=>x.status==='research-lead'&&x.sector==='multifamily');
 const properties=new Map(rows.map(x=>[x.id,x]));
 const sales=sale.data?.sales??[], salesByProperty=groupBy(sales,s=>s.propertyIds);
 const chains=groupBy(recorder.data?.chains??[],c=>c.apns.map(apn=>'parcel:'+COUNTY+':'+apn));
 const basis=sale.data&&assessor.data?sha({sources:{assessor:assessor.meta,sales:sale.meta},rows:assessor.data.rows,sales}):null;
 const base={asOf:day,countyFips:COUNTY,metro:METRO,sector:'multifamily',sources,basis,liveVerified:false};
 const inventoryEntry=r=>({propertyId:r.id,units:r.units,
  sales:(salesByProperty.get(r.id)??[]).map(x=>({saleId:x.id,deedReference:x.deedReference,saleMonth:x.saleMonth,reportedPropertyPriceUsd:x.propertyReportedPriceUsd})),
  recordedContext:(chains.get(r.id)??[]).map(x=>({instrumentRef:x.id,status:x.status,parcelCount:x.apns.length}))});
 if(!review)return {...base,status:assessor.data?'inventory':'assessor-unavailable',inventory:rows.map(inventoryEntry)};
 const subject=properties.get(review.subject.propertyId);
 const noValue=status=>({...base,status,subject:subject?inventoryEntry(subject):null,valueRange:null});
 if(!assessor.data)return noValue('assessor-unavailable');
 if(!subject)return noValue('subject-unavailable');
 if(!sale.data)return noValue('sales-unavailable');
 if(review.assessorSha256!==assessor.meta.sha256||review.salesSha256!==sale.meta.sha256||review.basis!==basis||
    review.reviewedOn<assessor.meta.asOf||review.reviewedOn<sale.meta.asOf)return noValue('review-source-changed');
 const comps=latestWithReason({sales,review,properties,subject,day});
 const {n,q1,median,q3,suppressed}=summarize(comps.included.map(c=>c.pricePerUnit),MIN_COMPS);
 return {...base,status:suppressed?'thin-reviewed-sample':'indicative-range',
  subject:{...inventoryEntry(subject),locationRef:review.subject.locationRef,conditionRef:review.subject.conditionRef},
  scope:{kind:'reviewed-situs-zip',zip:review.subject.zip,lookbackMonths:12,minimumClosedComps:MIN_COMPS},
  review:{on:review.reviewedOn,rightsRef:review.rightsRef},comps,benchmark:{n,unit:'usd-per-unit',q1,median,q3},
  valueRange:suppressed?null:{currency:'USD',low:Math.round(q1*subject.units),mid:Math.round(median*subject.units),high:Math.round(q3*subject.units)},
  institutionalResearch:researchRoute({dir,rules,now,rubric,subject,chains:chains.get(subject.id)??[]}),
  caveat:'Reviewed offline sample, not a market index, appraisal, loan valuation or evidence of sale intent. No time or condition adjustment.'};
}
