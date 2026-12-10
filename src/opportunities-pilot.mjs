// Frozen sampling frame and four-week private, principal-entered observation ledger.
// A comparison is a measurement aid: it does not obtain data, authorize purchases or qualify a deal.
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { readJson,writeJson } from './store.mjs';
import { loadRules } from './rules.mjs';
import { loadCollateralRubric,rubricApproval } from './opportunities-collateral.mjs';
import { readRecordedQualification } from './opportunities-recorded-qualification.mjs';
import { recordedQualificationLoads } from './uow.mjs';
import { REVIEW_ID, qualificationValidityThrough } from './opportunities-qualification.mjs';
import { IDENTITY_REL,IDENTITY_LOADS,propertyIdentityOf,verifyPropertyLoanIdentity,loanAliasConflict } from './origination-identity.mjs';

export const PILOT_REL='origination-pilot/pilot.json';
export const PROTOCOL='valley-origination-coverage-v1';
export const REPRESENTATIVE_SEED='valley-origination-pilot-v1';
export const ENRICHED_SEED='valley-origination-enriched-v1';
export const ALLOCATION=Object.freeze({'04013:hospitality':25,'04013:multifamily':25,'04013:retail':25,'04021:hospitality':8,'04021:multifamily':9,'04021:retail':8});
const FIELDS=Object.freeze({
 property:['parcelRecord','buildingFacts','debtRecord','originalLender','currentRoute','actualNoi','executedLeaseRate','qualifiedOpportunity'],
 loan:['originalLender','currentHolder','verifiedServicer','originalAmount','outstandingBalance','maturity','firstLien','loanStatus','qualifiedOpportunity'],
});
const STATES=['valid','unknown','stale','conflicted','unavailable'];
const ROUTE_FIELDS=new Set(['currentRoute','currentHolder','verifiedServicer']);
const METRO_SECTORS=['hospitality','multifamily','retail','mixed'];
const idOk=(x)=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/.test(x);
const text=(x,max=300)=>typeof x==='string'&&x.trim()===x&&x.length>0&&x.length<=max&&!/[\u0000-\u001f\u007f]/.test(x);
const date=(x)=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
const day=(x,n)=>new Date(Date.parse(x)+n*86400000).toISOString().slice(0,10);
const cost=(x)=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=1e12;
const stable=(x)=>Array.isArray(x)?`[${x.map(stable).join(',')}]`:x&&typeof x==='object'?`{${Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+stable(x[k])).join(',')}}`:JSON.stringify(x);
const hash=(x)=>createHash('sha256').update(stable(x)).digest('hex');
const round=(x)=>Math.round(x*100)/100;
const basisFor=Object.freeze({actualNoi:'actual-reported',executedLeaseRate:'executed-lease',originalAmount:'documented-original-principal',outstandingBalance:'documented-outstanding-balance',firstLien:'affirmative-first-lien',loanStatus:'documented-performance',currentRoute:'verified-current-role',currentHolder:'verified-current-role',verifiedServicer:'verified-current-role'});
const reject=(m)=>{throw new Error(m+' Nothing was stored.');};
// Utility for the principal's independently compiled frame (never contacts a source or logs IDs).
// Inputs must be canonical, distinct, already eligible property/loan references.
export function rankSample(ids,limit,{enriched=false}={}) {
 if(!Array.isArray(ids)||ids.some(x=>!text(x))||new Set(ids).size!==ids.length||!Number.isInteger(limit)||limit<0)reject('Sample input must contain distinct canonical identities.');
 const seed=enriched?ENRICHED_SEED:REPRESENTATIVE_SEED;
 return ids.map(id=>({id,rank:createHash('sha256').update(seed+'\n'+id).digest('hex')})).sort((a,b)=>a.rank.localeCompare(b.rank)||a.id.localeCompare(b.id)).slice(0,limit).map(x=>x.id);
}

const CORE_FIELDS=new Set(['parcelRecord','buildingFacts','debtRecord','originalLender','currentRoute','currentHolder','verifiedServicer','qualifiedOpportunity']);
const applicable=(m,field)=>FIELDS[m.kind].includes(field)&&!(m.kind==='property'&&m.sector==='hospitality'&&field==='executedLeaseRate')&&!m.notApplicable?.some(x=>x.field===field);
const pathOf=(dir)=>join(dir,PILOT_REL);

function normalizedManifest(manifest,{by,now,rules}) {
 if(!text(by,120)||!date(now)||!date(manifest?.start)||manifest.start<now||manifest.protocol!==PROTOCOL)reject('A pilot must be frozen before its four-week window.');
 if(!['authorized','partial','blocked'].includes(manifest.frame)||!['authorized','unavailable'].includes(manifest.recorder)||!Array.isArray(manifest.members)||manifest.members.length>500)reject('Pilot frame/recorder status or member list is invalid.');
 const counties=new Set(rules.metros.metros.flatMap(m=>Object.keys(m.counties)));
 const ids=new Set(),references=new Set(),parcelIdentities=new Set();
 const members=manifest.members.map(m=>{
  if(!idOk(m?.id)||ids.has(m.id)||!Object.hasOwn(FIELDS,m.kind)||!['R','E'].includes(m.stratum)||!METRO_SECTORS.includes(m.sector)||
     (m.kind==='property'&&m.sector==='mixed')||!counties.has(m.county)||!text(m.eligibilityEvidence)||!text(m.assetReference))reject('Pilot cohort identity or independent eligibility evidence is invalid.');
  const reference=m.kind+':'+m.assetReference;
  if(references.has(reference))reject('A property or loan is duplicated across the frozen strata.');
  ids.add(m.id);references.add(reference);
  const property=propertyIdentityOf(m);
  if(m.propertyIdentity!=null&&!property)reject('Frozen property group does not match its canonical identity.');
  if(property)for(const apn of property.apns){
   const key=property.countyFips+':'+apn;
   if(parcelIdentities.has(key))reject('A canonical property parcel overlaps the frozen cohort.');
   parcelIdentities.add(key);
  }
  const omitted=m.notApplicable??[];
  if(!Array.isArray(omitted)||new Set(omitted.map(x=>x?.field)).size!==omitted.length||
    omitted.some(x=>!FIELDS[m.kind].includes(x.field)||CORE_FIELDS.has(x.field)||!text(x.reason)||!text(x.evidence)))reject('Independent not-applicable evidence is required.');
  return {id:m.id,kind:m.kind,stratum:m.stratum,sector:m.sector,county:m.county,assetReference:m.assetReference,eligibilityEvidence:m.eligibilityEvidence,
   notApplicable:omitted.map(x=>({field:x.field,reason:x.reason,evidence:x.evidence})).sort((a,b)=>a.field.localeCompare(b.field)),
   ...(m.propertyIdentity?{propertyIdentity:{countyFips:property.countyFips,apns:property.apns}}:{})};
 }).sort((a,b)=>a.id.localeCompare(b.id));
 const rCount=members.filter(m=>m.stratum==='R'&&m.kind==='property').length;
 if((manifest.frame==='authorized'||manifest.frame==='partial')&&!rCount||manifest.frame==='blocked'&&members.some(m=>m.stratum==='R'))reject('The representative frame is absent or contradicts its status.');
 if(!Array.isArray(manifest.frameCells)||manifest.frameCells.length!==Object.keys(ALLOCATION).length)reject('Freeze the independent frame count and source for every allocation cell.');
 const cellsByKey=new Map();
 for(const c of manifest.frameCells){
  const key=c?.county+':'+c?.sector, target=ALLOCATION[key];
  if(!target||cellsByKey.has(key)||!['authorized','unavailable'].includes(c.status))reject('Invalid or duplicate frame allocation cell.');
  const selected=members.filter(m=>m.stratum==='R'&&m.kind==='property'&&m.county===c.county&&m.sector===c.sector).length;
  if(c.status==='authorized'){
   if(!Number.isInteger(c.frameN)||c.frameN<0||!Number.isInteger(c.excludedCount)||c.excludedCount<0||selected!==Math.min(target,c.frameN)||
      !text(c.sourceRef)||!text(c.selectionEvidence)||!text(c.classMappingVersion,80)||!/^([a-f0-9]{64})$/.test(c.sourceSha256??'')||!text(c.approvedBy,120)||!date(c.approvedOn)||c.approvedOn>now)reject('Frame cell provenance or independently determined sample count is invalid.');
  }else if(selected!==0||c.frameN!=null)reject('Unavailable frame cell cannot supply sample members.');
  cellsByKey.set(key,{county:c.county,sector:c.sector,status:c.status,target,sampleN:selected,frameN:c.status==='authorized'?c.frameN:null,
    excludedCount:c.status==='authorized'?c.excludedCount:null,sourceRef:c.status==='authorized'?c.sourceRef:null,
    sourceSha256:c.status==='authorized'?c.sourceSha256:null,selectionEvidence:c.status==='authorized'?c.selectionEvidence:null,classMappingVersion:c.status==='authorized'?c.classMappingVersion:null,
    approvedBy:c.status==='authorized'?c.approvedBy:null,approvedOn:c.status==='authorized'?c.approvedOn:null});
 }
 if(rCount!==[...cellsByKey.values()].reduce((n,c)=>n+c.sampleN,0))reject('Representative members must belong to the fixed Maricopa/Pinal allocation cells.');
 const authorizedCells=[...cellsByKey.values()].filter(c=>c.status==='authorized').length;
 if((manifest.frame==='authorized'&&authorizedCells!==6)||(manifest.frame==='blocked'&&authorizedCells!==0)||(manifest.frame==='partial'&&(authorizedCells===0||authorizedCells===6)))reject('Frame status does not match availability of its six cells.');
 if(members.filter(m=>m.stratum==='E'&&m.kind==='loan').length>30||members.filter(m=>m.stratum==='E'&&m.kind==='property').length>30)reject('Enriched sample exceeds its fixed limit.');
 const frameCells=[...cellsByKey.values()].sort((a,b)=>(a.county+':'+a.sector).localeCompare(b.county+':'+b.sector));
 let budget=null;
 if(manifest.budget!=null){
  const b=manifest.budget;
  if(!cost(b.annualMaxUsd)||!cost(b.perIncrementalLeadMaxUsd)||!text(b.approvedBy,120)||!date(b.approvedOn)||b.approvedOn>now)reject('Budget must be approved before the pilot.');
  budget={annualMaxUsd:b.annualMaxUsd,perIncrementalLeadMaxUsd:b.perIncrementalLeadMaxUsd,approvedBy:b.approvedBy,approvedOn:b.approvedOn};
 }
 return {protocol:PROTOCOL,representativeSeed:REPRESENTATIVE_SEED,enrichedSeed:ENRICHED_SEED,start:manifest.start,end:day(manifest.start,27),frame:manifest.frame,recorder:manifest.recorder,members,frameCells,budget,frozenOn:now,frozenBy:by};
}
export function freezeCoveragePilot({dir,manifest,by,now=new Date().toISOString().slice(0,10),rules=loadRules()}) {
 const existing=readJson(pathOf(dir),null);
 const m=normalizedManifest(manifest,{by,now:existing?.manifest?.frozenOn??now,rules});
 if(existing){
  if(existing.schema!==1||hash(existing.manifest)!==existing.manifestHash||hash(m)!==existing.manifestHash)reject('Pilot cohort is already frozen, and immutable.');
  return {unchanged:true,members:m.members.length};
 }
 writeJson(pathOf(dir),{schema:1,manifest:m,manifestHash:hash(m),weeks:[]});
 return {unchanged:false,members:m.members.length};
}

function checkedState(dir){
 const s=readJson(pathOf(dir),null);
 if(s===null)return null;
 if(s.schema!==1||hash(s.manifest)!==s.manifestHash||!Array.isArray(s.weeks))throw new Error('Stored pilot could not be verified.');
 const seen=new Set();
 for(const w of s.weeks){
  const k=w.source+'|'+w.week,i=normalWeek(w,s.manifest,{now:w.observedOn,by:w.enteredBy});
  if(seen.has(k)||stable(i)!==stable(w))throw new Error('Stored pilot week could not be verified.');
  seen.add(k);
 }
 return s;
}
function normalWeek(input,manifest,{now,by}) {
 const w=input?.week;
 if(!Number.isInteger(w)||w<1||w>4||!date(now)||!text(by,120)||!idOk(input.source)||!['public','vendor'].includes(input.kind)||
   (input.source==='public')!==(input.kind==='public')||!['available','blocked'].includes(input.status))reject('Invalid pilot week or source.');
 const start=day(manifest.start,(w-1)*7),end=day(start,6);
 if(!date(input.observedOn)||input.observedOn<start||input.observedOn>end||input.observedOn>now)reject('Observation date is outside its specified pilot week.');
 if(!cost(input.costUsd)||!Number.isInteger(input.researchMinutes)||input.researchMinutes<0||input.researchMinutes>1e6)reject('Research time or cost is invalid.');
 let rights=null;
 if(input.status==='available'){
  const a=input.rights;
  if(!text(a?.approvedBy,120)||!date(a?.approvedOn)||a.approvedOn>input.observedOn||a.internalUse!==true||a.manual!==true||!text(a.reference)||
     (input.kind==='vendor'&&(a.sampleOnly!==true||!manifest.budget||manifest.budget.approvedOn>manifest.start)))reject('Source rights or prior vendor budget approval is missing.');
  rights={approvedBy:a.approvedBy,approvedOn:a.approvedOn,internalUse:true,manual:true,sampleOnly:input.kind==='vendor',reference:a.reference};
 }
 if(!Array.isArray(input.outcomes)||input.outcomes.length>10000||input.status==='blocked'&&input.outcomes.length)reject('Blocked source has observations or invalid outcomes.');
 const cohort=new Map(manifest.members.map(m=>[m.id,m])),seen=new Set();
 const outcomes=input.outcomes.map(o=>{
  const m=cohort.get(o?.id),k=o?.id+'|'+o?.field;
  if(!m||seen.has(k))reject('An outcome is outside the frozen cohort or duplicated.');
  if(!applicable(m,o.field))reject('An outcome is not applicable under the frozen manifest.');
  if(!STATES.includes(o.status))reject('Invalid field outcome status.');
  seen.add(k);
  if(o.status==='valid'&&(!text(o.verifiedBy,120)||!text(o.evidence)||!date(o.asOf)||o.asOf>input.observedOn))reject('A valid field requires independently verified dated evidence.');
  if(o.status==='valid'&&Object.hasOwn(basisFor,o.field)&&o.basis!==basisFor[o.field])reject('A valid field requires the explicit evidence basis, not an estimate or proxy.');
  // A loan review alone never proves it covers the sampled property. Both public and vendor
  // positives require the exact frozen county/APN group and reviewed relationship fingerprint.
  const propertyPositive=m.kind==='property'&&o.field==='qualifiedOpportunity'&&o.status==='valid';
  if(propertyPositive&&(!propertyIdentityOf(m)||!/^([a-f0-9]{64})$/.test(o.identityBasisFingerprint??'')||o.asOf!==input.observedOn))
   reject('A positive property qualification requires a verified property-to-loan link and same-day evidence; record unknown while unavailable.');
  if(o.field==='qualifiedOpportunity'&&o.status==='valid'&&!(o.principalAccepted===true&&text(o.principalAcceptedBy,120)&&o.verifiedRoute===true&&o.eligible===true&&text(o.qualificationRef)&&text(o.qualifiedLoanRef)&&text(o.qualificationRubricVersion,80)&&(m.kind!=='loan'||o.qualifiedLoanRef===m.assetReference)))reject('Qualified opportunity requires principal acceptance, verified route, eligibility and review evidence reference.');
  if(o.status==='valid'&&o.field==='actualNoi'&&(!date(o.periodStart)||!date(o.periodEnd)||o.periodEnd<o.periodStart||o.periodEnd>o.asOf))reject('Actual NOI requires a documented reporting period.');
  if(o.status==='valid'&&o.field==='executedLeaseRate'&&!['usd-per-unit-month','usd-per-sf-year'].includes(o.unit))reject('Executed lease coverage requires a documented comparable unit.');
  const verdict=o.routeCheck??null;
  if(verdict!==null&&(!ROUTE_FIELDS.has(o.field)||!['correct','incorrect'].includes(verdict)||!text(o.verifiedBy,120)||!text(o.evidence)||
    !date(o.asOf)||o.asOf>input.observedOn||((verdict==='correct'&&o.status!=='valid')||(verdict==='incorrect'&&o.status!=='conflicted'))))reject('Route accuracy verdict contradicts verified evidence.');
  return {id:o.id,field:o.field,status:o.status,asOf:date(o.asOf)?o.asOf:null,verifiedBy:text(o.verifiedBy,120)?o.verifiedBy:null,evidence:text(o.evidence)?o.evidence:null,
   basis:o.status==='valid'&&Object.hasOwn(basisFor,o.field)?o.basis:null,periodStart:o.field==='actualNoi'&&o.status==='valid'?o.periodStart:null,periodEnd:o.field==='actualNoi'&&o.status==='valid'?o.periodEnd:null,unit:o.field==='executedLeaseRate'&&o.status==='valid'?o.unit:null,principalAcceptedBy:o.field==='qualifiedOpportunity'&&o.status==='valid'?o.principalAcceptedBy:null,qualificationRef:o.field==='qualifiedOpportunity'&&o.status==='valid'?o.qualificationRef:null,qualifiedLoanRef:o.field==='qualifiedOpportunity'&&o.status==='valid'?o.qualifiedLoanRef:null,qualificationRubricVersion:o.field==='qualifiedOpportunity'&&o.status==='valid'?o.qualificationRubricVersion:null,routeCheck:verdict,principalAccepted:o.principalAccepted===true,verifiedRoute:o.verifiedRoute===true,eligible:o.eligible===true,
   ...(propertyPositive?{identityBasisFingerprint:o.identityBasisFingerprint}:{})};
 }).sort((a,b)=>(a.id+'|'+a.field).localeCompare(b.id+'|'+b.field));
 const annualQuoteUsd=input.annualQuoteUsd??null;
 if(annualQuoteUsd!==null&&(input.kind!=='vendor'||!cost(annualQuoteUsd)))reject('Annual vendor quote is invalid.');
 return {week:w,source:input.source,kind:input.kind,status:input.status,observedOn:input.observedOn,rights,costUsd:input.costUsd,researchMinutes:input.researchMinutes,
  annualQuoteUsd,outcomes,enteredBy:by};
}
// The engine's existing qualification module stores an immutable dated review history in a private
// directory. For a public-source positive qualification field, verify the actual same-day accepted
// review instead of trusting a newly asserted boolean. We do not reinterpret historic pilot evidence
// as a current recommendation: the principal qualification route must still be re-evaluated separately.
function acceptedReview({dir,w,o,checkDay=w.observedOn,requireCurrent=false,config=loadRules().config,rubric=loadCollateralRubric()}){
 const expected='deal-'+createHash('sha256').update(o.qualifiedLoanRef).digest('hex').slice(0,10);
 if(!REVIEW_ID.test(o.qualificationRef)||o.qualificationRef!==expected)return false;
 const history=readJson(join(dir,'opportunities','reviews',o.qualificationRef+'.json'),null);
 const candidates=history?.id===o.qualificationRef&&history.loanId===o.qualifiedLoanRef&&Array.isArray(history.reviews)?
   history.reviews.filter(r=>typeof r?.at==='string'&&date(r.at.slice(0,10))&&r.at.slice(0,10)<=w.observedOn):[];
 const latest=candidates.at(-1);
 if(latest?.status!=='qualified'||latest.by!==o.principalAcceptedBy||latest.at.slice(0,10)!==w.observedOn||
    !/^[a-f0-9]{64}$/.test(latest.basis??'')||!date(latest.input?.validThrough)||latest.input.validThrough<checkDay||
    !qualificationValidityThrough(w.observedOn,latest.loanReportedAsOf)||latest.input.validThrough>qualificationValidityThrough(w.observedOn,latest.loanReportedAsOf))return false;
 if(requireCurrent&&history.reviews.filter(r=>typeof r?.at==='string'&&date(r.at.slice(0,10))&&r.at.slice(0,10)<=checkDay).at(-1)!==latest)return false;
 // A recorded-loan review binds the exact existing identity proof explicitly; CMBS legacy
 // accepted reviews are tied to their canonical loan ID and the separately reviewed crosswalk.
 if(o.identityBasisFingerprint&&latest.identityBasisFingerprint&&latest.identityBasisFingerprint!==o.identityBasisFingerprint)return false;
 // Bank reviews depend on specific current authoritative facts, exact A identity,
 // existing matched account and guard state, not the historical qualified flag.
 if(o.qualifiedLoanRef.startsWith('recorder:')){
  if(history.type!=='bank-loan'||!/^[a-f0-9]{64}$/.test(latest.identityBasisFingerprint??''))return false;
  try{
   const result=readRecordedQualification({dir,id:o.qualificationRef,rules:{...loadRules(),config},rubric,now:new Date(checkDay+'T23:59:59Z')});
   return result.type==='bank-loan'&&result.loanId===o.qualifiedLoanRef&&result.latestReview?.at===latest.at&&
    result.decision.status==='qualified'&&result.decision.basis===latest.basis&&result.decision.identityBasisFingerprint===latest.identityBasisFingerprint;
  }catch{return false;}
 }
 return true;
}
function verifiedPropertyObservation({dir,m,o,w,now,config,rubric}){
 try{
  const p=propertyIdentityOf(m),approval=rubricApproval(rubric);
  if(!p||!approval.approved||approval.approvedOn>w.observedOn||o.qualificationRubricVersion!==approval.version)return false;
  const ver=verifyPropertyLoanIdentity({dir,loanRef:o.qualifiedLoanRef,propertyRef:p.propertyRef,countyFips:p.countyFips,
   sector:m.sector,basisFingerprint:o.identityBasisFingerprint,now,config});
  return ver.verified&&acceptedReview({dir,w,o,checkDay:now,requireCurrent:true,config,rubric});
 }catch{return false;}
}
function verifyQualificationObservations({dir,w,rubric,manifest,config}){
 const accepted=w.outcomes.filter(o=>o.field==='qualifiedOpportunity'&&o.status==='valid');
 if(!accepted.length)return;
 const approval=rubricApproval(rubric);
 if(!approval.approved||approval.approvedOn>w.observedOn||accepted.some(o=>o.qualificationRubricVersion!==approval.version))reject('Approved collateral rubric/version is required for qualification observations.');
 const cohort=new Map(manifest.members.map(m=>[m.id,m]));
 for(const o of accepted){
  const m=cohort.get(o.id);
  if(m.kind==='property'){
   if(!verifiedPropertyObservation({dir,m,o,w,now:w.observedOn,config,rubric}))
    reject('The property-to-loan link or same-day accepted bounded review does not match the frozen property identity.');
  }else if(loanAliasConflict({dir,loanRef:o.qualifiedLoanRef,now:w.observedOn}))
   reject('An unresolved duplicate loan alias cannot count as a distinct qualified loan.');
  else if(w.kind==='public'&&!acceptedReview({dir,w,o,config,rubric}))
   reject('The public-source qualification observation is not supported by a same-day accepted engine review.');
  // Vendor-only loan observations retain separately principal-attested sample semantics;
  // any positive property observation has the stronger exact engine-review and identity gate.
 }
}
export function recordCoverageWeek({dir,input,by,now=new Date().toISOString().slice(0,10),rubric=loadCollateralRubric(),config=loadRules().config}) {
 const state=checkedState(dir);
 if(!state)reject('Freeze a pilot cohort before recording outcomes.');
 const w=normalWeek(input,state.manifest,{now,by});
 const existing=state.weeks.find(x=>x.source===w.source&&x.week===w.week);
 if(existing){
  if(stable(existing)!==stable(w))reject('Recorded pilot weeks are immutable.');
  return {unchanged:true,observations:w.outcomes.length};
 }
 verifyQualificationObservations({dir,w,rubric,manifest:state.manifest,config});
 state.weeks.push(w);
 state.weeks.sort((a,b)=>a.source.localeCompare(b.source)||a.week-b.week);
 writeJson(pathOf(dir),state);
 return {unchanged:false,observations:w.outcomes.length};
}
const observations=(w)=>new Map((w?.outcomes??[]).map(x=>[x.id+'|'+x.field,x]));
function valueFor(m,field,last,map) {
 if(!applicable(m,field))return 'notApplicable';
 if(!last)return 'unknown';
 if(last.status==='blocked')return 'unavailable';
 return map.get(m.id+'|'+field)?.status??'unknown';
}
function summarizeGroup(members,last) {
 const fields=FIELDS[members[0].kind], map=observations(last);
 const metrics={};
 for(const field of fields){
  const c={applicable:0,valid:0,unknown:0,stale:0,conflicted:0,unavailable:0,notApplicable:0,coverage:null};
  const dates=[],naReasons={hospitalityDoesNotHaveLeaseRates:0,independentlyDocumented:0};
  for(const m of members){
    const value=valueFor(m,field,last,map);c[value]++;
    if(value!=='notApplicable')c.applicable++;
    else if(m.kind==='property'&&m.sector==='hospitality'&&field==='executedLeaseRate')naReasons.hospitalityDoesNotHaveLeaseRates++;
    else naReasons.independentlyDocumented++;
    const asOf=map.get(m.id+'|'+field)?.asOf;if((value==='valid'||value==='stale')&&date(asOf))dates.push(asOf);
  }
  if(members[0].kind==='property'&&field==='qualifiedOpportunity'){
    c.identityVerified=c.valid>0;
    if(c.identityVerified)c.coverage=c.applicable?c.valid/c.applicable:null;
    else {c.coverage=null;c.withheld='property-to-loan-link-unverified';}
  }else c.coverage=c.applicable?c.valid/c.applicable:null;
  dates.sort();c.vintage={earliest:dates[0]??null,latest:dates.at(-1)??null};c.notApplicableReasons=naReasons;
  metrics[field]=c;
 }
 let checked=0,correct=0;
 for(const m of members)for(const field of ROUTE_FIELDS){const v=map.get(m.id+'|'+field);if(v?.routeCheck){checked++;if(v.routeCheck==='correct')correct++;}}
 return {stratum:members[0].stratum,kind:members[0].kind,sector:members[0].sector,county:members[0].county,count:members.length,metrics,routeAccuracy:{checked,correct,rate:checked?correct/checked:null}};
}
function groupMembers(manifest) {
 const groups=new Map();
 for(const m of manifest.members){
  const key=m.stratum+'|'+m.kind+'|'+m.sector+'|'+m.county;
  if(!groups.has(key))groups.set(key,[]);
  groups.get(key).push(m);
 }
 return [...groups.values()].sort((a,b)=>(a[0].stratum+'|'+a[0].kind+'|'+a[0].sector+'|'+a[0].county).localeCompare(b[0].stratum+'|'+b[0].kind+'|'+b[0].sector+'|'+b[0].county));
}
function compareSource(manifest,baseline,trial,trialWeeks){
 const pub=observations(baseline),vendor=observations(trial);
 let totalIncremental=0;
 const byStratum=Object.fromEntries(['R','E'].map(s=>{
  const incrementalFields={},members=manifest.members.filter(m=>m.stratum===s);
  let incrementalQualifiedLoans=0;const incrementalRouteLoans=new Set();
  for(const m of members)for(const f of FIELDS[m.kind]){
   const added=valueFor(m,f,trial,vendor)==='valid'&&valueFor(m,f,baseline,pub)!=='valid';
   if(!added)continue;
   const name=m.kind+':'+f;incrementalFields[name]=(incrementalFields[name]??0)+1;
   if(m.kind==='loan'&&f==='qualifiedOpportunity')incrementalQualifiedLoans++;
   if(m.kind==='loan'&&['currentHolder','verifiedServicer'].includes(f))incrementalRouteLoans.add(m.id);
  }
  totalIncremental+=incrementalQualifiedLoans;
  return [s,{incrementalFields,incrementalQualifiedLoans,incrementalVerifiedRoutes:incrementalRouteLoans.size}];
 }));
 const totalCostUsd=round(trialWeeks.reduce((n,w)=>n+w.costUsd,0));
 const costPerIncrementalQualifiedLoanUsd=totalIncremental?round(totalCostUsd/totalIncremental):null;
 const quote=trialWeeks.filter(w=>w.annualQuoteUsd!==null).at(-1)?.annualQuoteUsd??null;
 return {byStratum,totalCostUsd,costPerIncrementalQualifiedLoanUsd,annualQuoteUsd:quote,
  annualBudgetPass:quote===null?null:quote<=manifest.budget.annualMaxUsd,
  marginalBudgetPass:costPerIncrementalQualifiedLoanUsd===null?null:costPerIncrementalQualifiedLoanUsd<=manifest.budget.perIncrementalLeadMaxUsd,publicBaselineDegraded:manifest.frame!=='authorized'||manifest.recorder==='unavailable'||baseline?.status!=='available',purchaseAuthorized:false};
}
// Principal-only operation: dynamically narrow report reads to the actual private
// positive property review references, never the whole qualification ledger.
export function pilotIdentityReportPaths({dir}){
 const state=checkedState(dir);
 const members=new Map((state?.manifest?.members??[]).map(m=>[m.id,m]));
 const refs=new Set(),bankPaths=new Set();
 let hasLoanPositive=false;
 for(const w of state?.weeks??[])for(const o of w.outcomes){
  if(o.field!=='qualifiedOpportunity'||o.status!=='valid')continue;
  if(members.get(o.id)?.kind==='property'&&REVIEW_ID.test(o.qualificationRef)){
   refs.add('opportunities/reviews/'+o.qualificationRef+'.json');
   if(o.qualifiedLoanRef.startsWith('recorder:'))for(const path of recordedQualificationLoads(o.qualificationRef))bankPaths.add(path);
  }
  if(members.get(o.id)?.kind==='loan')hasLoanPositive=true;
 }
 return refs.size?[...new Set([PILOT_REL,...IDENTITY_LOADS,...sortedPaths(refs),...sortedPaths(bankPaths)])]:hasLoanPositive?[PILOT_REL,IDENTITY_REL]:[PILOT_REL];
}
const sortedPaths=refs=>[...refs].sort();
export function coveragePilotReport({dir,now=new Date().toISOString().slice(0,10),config=loadRules().config,rubric=loadCollateralRubric()}) {
 const state=checkedState(dir);
 if(!state)return {status:'not-run',reason:'No frozen authorized frame or four-week observations. No coverage percentages are established.'};
 if(!date(now))throw new Error('Report date is invalid.');
 const {manifest}=state;
 const groups=groupMembers(manifest),sources={},comparisons={};
 const bySource=new Map([['public',[]]]),cohort=new Map(manifest.members.map(m=>[m.id,m]));
 for(const w of state.weeks.filter(w=>w.observedOn<=now)){
  if(!bySource.has(w.source))bySource.set(w.source,[]);
  // Preserve immutable observations, but withdraw the active property-positive
  // measurement if identity, source rights/fingerprint, review or expiry changed.
  const reviewed={...w,outcomes:w.outcomes.map(o=>{
   const m=cohort.get(o.id);
   if(o.field==='qualifiedOpportunity'&&o.status==='valid'&&(
    m.kind==='property'&&!verifiedPropertyObservation({dir,m,o,w,now,config,rubric})||
    m.kind==='loan'&&loanAliasConflict({dir,loanRef:o.qualifiedLoanRef,now})
   ))return {...o,status:'unavailable'};
   return o;
  })};
  bySource.get(w.source).push(reviewed);
 }
 for(const [source,weeks] of bySource){
  const last=weeks.at(-1),count=weeks.length;
  sources[source]={kind:source==='public'?'public':'vendor',weeksRecorded:count,complete:count===4,
   lastObservedOn:last?.observedOn??null,lastStatus:last?.status??'not-run',weekly:weeks.map(w=>({week:w.week,observedOn:w.observedOn,status:w.status,observations:w.outcomes.length,costUsd:w.costUsd,researchMinutes:w.researchMinutes})),
   costUsd:round(weeks.reduce((n,w)=>n+w.costUsd,0)),researchMinutes:weeks.reduce((n,w)=>n+w.researchMinutes,0),groups:count?groups.map(g=>summarizeGroup(g,last)):[]};
 }
 const baseline=bySource.get('public');
 // Only a full four-week, authorized sample comparison is eligible to compute marginal yield.
 for(const [source,weeks] of bySource)if(source!=='public'&&baseline.length===4&&weeks.length===4&&now>=manifest.end&&weeks.every(w=>w.status==='available'))
  comparisons[source]={...compareSource(manifest,baseline.at(-1),weeks.at(-1),weeks),publicBaselineDegraded:manifest.frame!=='authorized'||manifest.recorder==='unavailable'||baseline.some(w=>w.status==='blocked')};
 const complete=baseline.length===4&&now>=manifest.end;
 const blocked=manifest.frame!=='authorized'||manifest.recorder==='unavailable'||baseline.some(w=>w.status==='blocked');
 return {status:!complete?'incomplete':blocked?'degraded':'complete',frame:manifest.frame,recorder:manifest.recorder,window:{start:manifest.start,end:manifest.end},
  frameCounts:manifest.frameCells.map(c=>({county:c.county,sector:c.sector,status:c.status,target:c.target,sampleN:c.sampleN,frameN:c.frameN,excludedCount:c.excludedCount,shortage:c.target-c.sampleN})),
  cohort:groups.map(g=>({stratum:g[0].stratum,kind:g[0].kind,sector:g[0].sector,county:g[0].county,count:g.length})),sources,comparisons,purchaseAuthorized:false,
  notes:['Valid public qualification observations must reference the actual same-day principal-approved engine review. Vendor loan comparison qualification is separately principal-attested against approved rubric, not an activation or current qualification. Positive property qualification for public and vendor observations requires exact frozen identity, current verified crosswalk and the same accepted bounded review; withdrawn/conflicted/stale mappings are unavailable, and an unmeasured zero is withheld.', 'R representative property sample and E enriched known-loan sample are separate; loan denominator is distinct independently identified loans, not the unknown universe of all outstanding debt.',
   'Valid/applicable includes unknown, stale, conflicted and unavailable fields in the denominator. No applicable member means no percentage.',
   'Recorder unavailable or blocked frame means degraded coverage; no complete county claim. Costs are observed sample costs, not projected annual lead yields. Any vendor purchase requires separate approval.']};
}

// Separate private-to-aggregate proof seam for county rollout. Unlike the optional descriptive
// comparison, this requires explicit dated verification of each gate field in all four available
// weekly observations. Missing/conflicted/stale/unavailable is not a measured baseline negative.
export function rolloutPilotEvidence({dir,source,now=new Date().toISOString().slice(0,10),config=loadRules().config,rubric=loadCollateralRubric()}){
 const state=checkedState(dir);
 if(!state||!idOk(source)||source==='public'||!date(now))return {complete:false,reason:'comparison-not-available'};
 const {manifest}=state,baseline=state.weeks.filter(w=>w.source==='public'&&w.observedOn<=now),trial=state.weeks.filter(w=>w.source===source&&w.kind==='vendor'&&w.observedOn<=now);
 const four=weeks=>weeks.length===4&&weeks.every((w,i)=>w.week===i+1&&w.status==='available');
 if(manifest.frame!=='authorized'||manifest.recorder!=='authorized'||now<manifest.end||!four(baseline)||!four(trial))return {complete:false,reason:'four-week-comparison-not-complete'};
 if(now>day(manifest.end,90))return {complete:false,reason:'four-week-comparison-expired'};
 if(!manifest.budget||manifest.budget.approvedOn>manifest.start)return {complete:false,reason:'marginal-ceiling-not-preapproved'};
 const cohort=new Map(manifest.members.map(m=>[m.id,m]));
 const project=(w,latest)=>({...w,outcomes:w.outcomes.map(o=>{
  if(o.field!=='qualifiedOpportunity'||o.status!=='valid')return o;
  const m=cohort.get(o.id);
  const invalid=m.kind==='loan'?loanAliasConflict({dir,loanRef:o.qualifiedLoanRef,now}):
    latest&&!verifiedPropertyObservation({dir,m,o,w,now,config,rubric});
  return invalid?{...o,status:'unavailable'}:o;
 })});
 const currentBaseline=baseline.map((w,i)=>project(w,i===baseline.length-1)),currentTrial=trial.map((w,i)=>project(w,i===trial.length-1));
 // Bind the immutable four-week proof and its current qualifying projection:
 // duplicate aliases and withdrawn property links invalidate a prior cost allocation.
 const proofDigest=hash({manifestHash:state.manifestHash,baseline,trial,currentBaseline,currentTrial});
 const counties=[...new Set(manifest.members.map(m=>m.county))].sort();
 const group=new Map(counties.map(c=>[c,manifest.members.filter(m=>m.county===c)]));
 const latestPublic=observations(currentBaseline.at(-1)),latestTrial=observations(currentTrial.at(-1));
 const known=v=>v&&['valid','unknown'].includes(v.status)&&text(v.verifiedBy,120)&&text(v.evidence)&&date(v.asOf);
 const fields=m=>m.kind==='property'?['parcelRecord','debtRecord','currentRoute','qualifiedOpportunity']:['currentHolder','verifiedServicer','qualifiedOpportunity'];
 const allWeeks=[...currentBaseline,...currentTrial].map(w=>({w,observations:observations(w)}));
 const byCounty=Object.fromEntries([...group].map(([county,members])=>{
  const counts={R:{property:0,loan:0},E:{property:0,loan:0}};
  for(const m of members)counts[m.stratum][m.kind]++;
  let unresolved=0;
  for(const {observations:map} of allWeeks)for(const m of members)for(const f of fields(m)){
   if(applicable(m,f)&&!known(map.get(m.id+'|'+f)))unresolved++;
  }
  const incremental=Object.fromEntries(['R','E'].map(stratum=>{
   const qualified=new Set();
   for(const m of members.filter(x=>x.kind==='loan'&&x.stratum===stratum)){
    const a=latestPublic.get(m.id+'|qualifiedOpportunity'),b=latestTrial.get(m.id+'|qualifiedOpportunity');
    if(known(a)&&a.status==='unknown'&&known(b)&&b.status==='valid'&&b.qualifiedLoanRef===m.assetReference)qualified.add(m.assetReference);
   }
   return [stratum,qualified.size];
  }));
  return [county,{counts,unresolved,comparable:counts.R.property>0&&counts.R.loan>0&&counts.E.loan>0&&unresolved===0,
   incremental:{...incremental,total:incremental.R+incremental.E}}];
 }));
 const totals=weeks=>({costUsd:round(weeks.reduce((n,w)=>n+w.costUsd,0)),researchMinutes:weeks.reduce((n,w)=>n+w.researchMinutes,0)});
 return {complete:true,proofDigest,source,window:{start:manifest.start,end:manifest.end},validThrough:day(manifest.end,90),
  counties,byCounty,totals:{public:totals(baseline),[source]:totals(trial)},marginalCeilingUsd:manifest.budget.perIncrementalLeadMaxUsd,
  annualCeilingUsd:manifest.budget.annualMaxUsd,annualQuoteUsd:trial.filter(w=>w.annualQuoteUsd!==null).at(-1)?.annualQuoteUsd??null};
}
