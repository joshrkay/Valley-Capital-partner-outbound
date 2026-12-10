// Authoritative, principal-reviewed parcel/loan crosswalk. A relationship is a full
// loan-level collateral portfolio, not a property-name/address match or holder assertion.
// Only approved offline snapshots and independently reviewed explicit mappings are used.
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { readJson,writeJson } from './store.mjs';
import { loadRules } from './rules.mjs';
import { placeDecision } from './place.mjs';
import { MARICOPA_SNAPSHOT_REL,PINAL_SNAPSHOT_REL,maricopaApn,readMaricopa,readPinal } from './origination-assessor.mjs';
import { RECORDED_DEBT_REL,PINAL_RECORDED_DEBT_REL,readRecordedDebt,readPinalRecordedDebt } from './origination-recorded-debt.mjs';

export const IDENTITY_REL='origination-identity/links.json';
const SEC_REL='sources/edgar/loans.json';
export const IDENTITY_LOADS=Object.freeze([IDENTITY_REL,MARICOPA_SNAPSHOT_REL,PINAL_SNAPSHOT_REL,RECORDED_DEBT_REL,PINAL_RECORDED_DEBT_REL,SEC_REL]);
const SOURCE_DAYS=35,REVIEW_DAYS=30;
const COUNTY=Object.freeze({
 '04013':{name:'Maricopa',assessorGate:'maricopaOrigination',recorderGate:'maricopaRecordedDebt',readAssessor:readMaricopa,readDebt:readRecordedDebt},
 '04021':{name:'Pinal',assessorGate:'pinalOrigination',recorderGate:'pinalRecordedDebt',readAssessor:readPinal,readDebt:readPinalRecordedDebt},
});
const TERMS=['withdrawn','conflicted'];
const REASONS=['duplicate-loan-alias','overlapping-property-group','source-correction','release-or-termination','parcel-identity-change','contradictory-document','rights-withdrawn','principal-withdrawal'];
const SECTORS=['hospitality','multifamily','retail'];
const PRIMARY={recorder:['recorded-instrument'],cmbs:['servicer-collateral-schedule','current-sec-crosswalk']};
const INDEPENDENT=['independent-title-review','independent-custodian-confirmation','independent-servicing-reconciliation','current-sec-crosswalk'];
const HEX=/^[a-f0-9]{64}$/;
const REF=/^[A-Za-z0-9][A-Za-z0-9:._/-]{0,199}$/;
const LOAN=/^(?:recorder:(?:04013|04021):[A-Za-z0-9][A-Za-z0-9._-]{0,79}|cmbs:[1-9]\d{0,9}:[A-Za-z0-9_-]{1,100})$/;
const INSTRUMENT=/^recorder:(04013|04021):[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const date=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
const dayOf=x=>x instanceof Date?x.toISOString().slice(0,10):x;
const plus=(d,n)=>new Date(Date.parse(d)+n*86400000).toISOString().slice(0,10);
const stable=x=>Array.isArray(x)?`[${x.map(stable).join(',')}]`:x&&typeof x==='object'?`{${Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+stable(x[k])).join(',')}}`:JSON.stringify(x);
const sha=x=>createHash('sha256').update(stable(x)).digest('hex');
const sorted=x=>[...x].sort();
const distinct=x=>new Set(x).size===x.length;
const same=(a,b)=>stable(a)===stable(b);
const plain=(s,max=200)=>typeof s==='string'&&s.trim()===s&&s.length>0&&s.length<=max&&!/[\r\n\u0000-\u001f\u007f]/.test(s);
const reject=m=>{throw new Error(m+' Nothing was stored.');};
const pathOf=dir=>join(dir,IDENTITY_REL);
const privateRef=x=>typeof x==='string'&&REF.test(x);
const kindOf=loanRef=>loanRef.startsWith('cmbs:')?'cmbs':'recorder';
const validLoan=loanRef=>typeof loanRef==='string'&&LOAN.test(loanRef);
const fresh=(d,now)=>date(d)&&d<=now&&plus(d,SOURCE_DAYS)>=now;

function parcelIdentity({countyFips,apns}={}){
 if(!Object.hasOwn(COUNTY,countyFips)||!Array.isArray(apns)||!apns.length||apns.length>100||apns.some(a=>typeof a!=='string'||maricopaApn(a)!==a)||!distinct(apns))
  reject('An exact, active county-scoped canonical parcel group is required.');
 const ids=sorted(apns);
 return {countyFips,apns:ids,propertyRef:ids.length===1?`parcel:${countyFips}:${ids[0]}`:`parcel-group:${countyFips}:${sha(ids)}`};
}
export const canonicalPropertyRef=input=>parcelIdentity(input).propertyRef;
// Frozen input may name a singleton directly, or carry the exact group used to form its hash.
export function propertyIdentityOf(member){
 try {
  if(member?.kind!=='property')return null;
  let raw=member.propertyIdentity;
  if(!raw){
   const m=/^parcel:(04013|04021):(\d{8}[A-Z]?)$/.exec(member.assetReference??'');
   if(m)raw={countyFips:m[1],apns:[m[2]]};
  }
  const p=parcelIdentity(raw);
  return p.countyFips===member.county&&p.propertyRef===member.assetReference?p:null;
 }catch{return null;}
}

function groupsOf(loanRef,input){
 if(!validLoan(loanRef)||!Array.isArray(input)||!input.length||input.length>100)reject('Exact loan identity and complete collateral portfolio are required.');
 const kind=kindOf(loanRef),keys=new Set(),groups=input.map(g=>{
  const p=parcelIdentity(g);
  if(!SECTORS.includes(g.sector)||!Array.isArray(g.instrumentRefs)||!g.instrumentRefs.length||!distinct(g.instrumentRefs)||g.instrumentRefs.some(r=>typeof r!=='string'||INSTRUMENT.exec(r)?.[1]!==p.countyFips))
   reject('An exact county recorded instrument and eligible property sector are required for each parcel group.');
  for(const apn of p.apns){const key=p.countyFips+':'+apn;if(keys.has(key))reject('Overlapping parcel groups would duplicate a property.');keys.add(key);}
  const secPropertyIndex=kind==='cmbs'?g.secPropertyIndex:null;
  if(kind==='cmbs'&&(!Number.isInteger(secPropertyIndex)||secPropertyIndex<0||secPropertyIndex>=100))reject('An explicit SEC collateral row index is required.');
  return {...p,sector:g.sector,instrumentRefs:sorted(g.instrumentRefs),secPropertyIndex};
 }).sort((a,b)=>a.propertyRef.localeCompare(b.propertyRef));
 if(kind==='cmbs'&&!distinct(groups.map(g=>g.secPropertyIndex)))reject('SEC collateral index is duplicated.');
 if(kind==='recorder'&&groups.some(g=>g.instrumentRefs.length!==1||g.instrumentRefs[0]!==loanRef))reject('Recorded-loan identity must reference its exact root instrument.');
 return groups;
}
function rightsOf(x,now){
 if(!plain(x?.approvedBy)||!date(x.approvedOn)||x.approvedOn>now||x.internalUse!==true||x.manual!==true||!privateRef(x.reference))
  reject('Explicit source rights approval is required.');
 return {approvedBy:x.approvedBy,approvedOn:x.approvedOn,internalUse:true,manual:true,reference:x.reference};
}
function evidenceOf({loanRef,groups,evidence,now,by}){
 if(!Array.isArray(evidence)||evidence.length!==2)reject('Two independent authoritative mapping documents are required.');
 const docs=evidence.map(e=>{
  if(!privateRef(e?.sourceId)||!privateRef(e.reference)||!HEX.test(e.sha256??'')||!fresh(e.asOf,now)||!date(e.retrievedOn)||e.retrievedOn<e.asOf||e.retrievedOn>now||!plain(e.verifiedBy)||e.verifiedBy.toLowerCase()===by.toLowerCase()||
    e.loanRef!==loanRef||!same(groupsOf(loanRef,e.groups),groups))
   reject('Independent exact mapping reconciliation failed.');
  const rights=rightsOf(e.rights,now);
  if(rights.approvedOn>e.retrievedOn)reject('Source rights approval must precede document retrieval.');
  const allowed=[...PRIMARY[kindOf(loanRef)],...INDEPENDENT];
  if(!allowed.includes(e.kind))reject('Unrecognized authoritative evidence kind.');
  return {sourceId:e.sourceId,reference:e.reference,sha256:e.sha256,asOf:e.asOf,retrievedOn:e.retrievedOn,verifiedBy:e.verifiedBy,kind:e.kind,rights,loanRef,groups};
 });
 const [a,b]=docs;
 if(a.sourceId.toLowerCase()===b.sourceId.toLowerCase()||a.reference.toLowerCase()===b.reference.toLowerCase()||a.sha256===b.sha256||a.verifiedBy.toLowerCase()===b.verifiedBy.toLowerCase()||
   !(PRIMARY[kindOf(loanRef)].includes(a.kind)&&INDEPENDENT.includes(b.kind)||PRIMARY[kindOf(loanRef)].includes(b.kind)&&INDEPENDENT.includes(a.kind))||a.kind===b.kind)
   reject('Independent authoritative evidence and independent reviewers are required.');
 return docs.sort((a,b)=>a.sourceId.localeCompare(b.sourceId));
}
// A denial may be based on newly contradictory evidence, including a document
// explicitly asserting a different parcel group or a release that establishes no active
// group. Never force negative evidence to pretend to corroborate the superseded mapping.
function terminalEvidenceOf({loanRef,evidence,now,by}){
 if(!Array.isArray(evidence)||!evidence.length||evidence.length>2)reject('A dated authorized conflict or withdrawal document is required.');
 const docs=evidence.map(e=>{
  const kinds=[...PRIMARY[kindOf(loanRef)],...INDEPENDENT,'recorded-release','recorded-foreclosure','assessor-correction','source-rights-revocation'];
  if(e?.loanRef!==loanRef||!privateRef(e.sourceId)||!privateRef(e.reference)||!HEX.test(e.sha256??'')||!fresh(e.asOf,now)||
    !date(e.retrievedOn)||e.retrievedOn<e.asOf||e.retrievedOn>now||!plain(e.verifiedBy)||e.verifiedBy.toLowerCase()===by.toLowerCase()||!kinds.includes(e.kind))
   reject('A dated independently reviewed withdrawal/conflict document is required.');
  const rights=rightsOf(e.rights,now);
  if(rights.approvedOn>e.retrievedOn)reject('Source rights approval must precede document retrieval.');
  const assertedGroups=e.groups==null?null:groupsOf(loanRef,e.groups);
  return {sourceId:e.sourceId,reference:e.reference,sha256:e.sha256,asOf:e.asOf,retrievedOn:e.retrievedOn,verifiedBy:e.verifiedBy,
   kind:e.kind,rights,loanRef,groups:assertedGroups};
 });
 return docs.sort((a,b)=>a.sourceId.localeCompare(b.sourceId));
}
function gate(config,key,now){
 const result=placeDecision(config,key,'Source rights approval unavailable.');
 const decision=config?.place?.[key]?.decided??'';
 const d=/^A principal's decision of (\d{4}-\d{2}-\d{2}):/.exec(decision)?.[1];
 if(!result.allowed||!date(d)||d>now)reject('Current assessor and recorder source rights approval is required.');
 return sha(decision);
}
function bindings({dir,loanRef,groups,now,config}){
 const refs=sorted([...new Set(groups.flatMap(g=>g.instrumentRefs))]);
 const countyKeys=sorted([...new Set(groups.map(g=>g.countyFips))]);
 const countyBindings=[],chains=new Map(),dates=[];
 for(const fips of countyKeys){
  const descriptor=COUNTY[fips],rights=[gate(config,descriptor.assessorGate,now),gate(config,descriptor.recorderGate,now)];
  const assessor=descriptor.readAssessor(dir),debt=descriptor.readDebt(dir,{assessor});
  if(!assessor.sourcePresent||!debt.sourcePresent||debt.stale||!fresh(assessor.asOf,now)||!fresh(debt.asOf,now)||assessor.reconciliation.classMapReviewedOn>now||debt.unlinked.length>0)reject('Fresh, reconciled assessor and recorder snapshots are required.');
  dates.push(assessor.asOf,debt.asOf);
  const relevant=groups.filter(g=>g.countyFips===fips),parcels=[];
  for(const g of relevant)for(const apn of g.apns){
   const p=assessor.rows.find(a=>a.apn===apn);
   if(!p||p.status!=='research-lead'||p.parcelState!=='active'||p.sector!==g.sector||p.reasons.length)
    reject('Parcel identity/sector is split, retired, ambiguous, or unresolved.');
   parcels.push(p);
  }
  const checked=[];
  for(const ref of refs.filter(r=>INSTRUMENT.exec(r)?.[1]===fips)){
   const c=debt.chains.find(c=>c.id===ref);
   if(!c||!['recorded-evidence','needs-review'].includes(c.status)||c.reasons.some(r=>r!=='beneficiary-match-unresolved')||
     c.documents.some(d=>['release','trustees_deed','conflicting-record','cancellation'].includes(d.documentType))||
     c.documents[0]?.documentType!=='deed_of_trust')reject('Recorded instrument is released, terminated, conflicted or unresolved.');
   // Entire recorded collateral scope must agree. No subset, fuzzy name, APN guess or extra parcel.
   const expected=sorted([...new Set(relevant.filter(g=>g.instrumentRefs.includes(ref)).flatMap(g=>g.apns))]);
   if(!same(sorted(c.apns),expected))reject('Recorded root and full property scope do not reconcile.');
   chains.set(ref,c);checked.push(c);
  }
  countyBindings.push({countyFips:fips,rights,assessorSha256:assessor.source.sha256,recorderSha256:debt.source.sha256,
   assessorAsOf:assessor.asOf,recorderAsOf:debt.asOf,parcelsDigest:sha(parcels),chainsDigest:sha(checked)});
 }
 if(chains.size!==refs.length)reject('Recorded instrument scope is incomplete.');
 let sec=null;
 if(kindOf(loanRef)==='cmbs'){
  const loan=readJson(join(dir,SEC_REL),null)?.[loanRef];
  const accession=/^ABS-EE \d{10}-\d{2}-\d{6}(?: [A-Za-z0-9][A-Za-z0-9_.-]{0,150})?$/.test(loan?._source?.endpoint??'');
  const retrieval=typeof loan?._source?.fetchedAt==='string'?loan._source.fetchedAt.slice(0,10):null;
  if(loan?.key!==loanRef||String(loan.cik)!==loanRef.split(':')[1]||String(loan.assetNumber)!==loanRef.split(':')[2]||loan?.assetLevel!==true||loan?.paidOff===true||loan._source?.source!=='edgar'||!accession||
     !fresh(loan.period,now)||!date(retrieval)||retrieval<loan.period||retrieval>now||!Array.isArray(loan.properties)||loan.properties.length!==groups.length)
   reject('SEC portfolio scope and dated filing evidence are incomplete or stale.');
  for(const g of groups){
   const p=loan.properties[g.secPropertyIndex],county=String(p?.county??'').trim().replace(/ county$/i,'');
   if(!p||p.state!=='AZ'||p.sector!==g.sector||county.toLowerCase()!==COUNTY[g.countyFips].name.toLowerCase()||
     ['2','3','4','5'].includes(p.status?.code))reject('SEC property scope conflicts or is unresolved.');
  }
  dates.push(loan.period);
  sec={period:loan.period,digest:sha(loan)};
 }
 return {counties:countyBindings,sec,oldestAsOf:sorted(dates)[0]};
}
const withoutHash=r=>Object.fromEntries(Object.entries(r).filter(([k])=>k!=='recordHash'));
function ledger(dir){
 const raw=readJson(pathOf(dir),null);
 if(raw===null)return {schema:1,records:[]};
 if(raw?.schema!==1||!Array.isArray(raw.records)||raw.records.length>10000)throw new Error('Stored identity ledger is unreadable.');
 for(const r of raw.records){
  if(!validLoan(r?.loanRef)||!['verified',...TERMS].includes(r.state)||!plain(r.by)||!date(r.reviewedOn)||!Array.isArray(r.groups)||!HEX.test(r.recordHash??'')||sha(withoutHash(r))!==r.recordHash)
   throw new Error('Stored identity ledger is unreadable.');
 }
 return raw;
}
const latestFor=(raw,loanRef,now)=>raw.records.filter(r=>r.loanRef===loanRef&&r.reviewedOn<=now).at(-1);
function unavailable(loanRef,status,reasons){
 return {loanRef,status,reasons,properties:[],basisFingerprint:null,review:null};
}
function overlaps(a,b){
 const instruments=new Set(a.groups.flatMap(g=>g.instrumentRefs));
 if(b.groups.some(g=>g.instrumentRefs.some(x=>instruments.has(x))))return true; // duplicate loan aliases
 const propertyGroups=new Map(a.groups.flatMap(g=>g.apns.map(apn=>[g.countyFips+':'+apn,g.propertyRef])));
 return b.groups.some(g=>g.apns.some(apn=>{const other=propertyGroups.get(g.countyFips+':'+apn);return other&&other!==g.propertyRef;}));
}
export function readLoanIdentity({dir,loanRef,now=new Date(),config=loadRules().config}){
 now=dayOf(now);
 if(!validLoan(loanRef)||!date(now))return unavailable(null,'unavailable',['invalid-identity']);
 let raw,r;
 try{raw=ledger(dir);r=latestFor(raw,loanRef,now);}catch{return unavailable(loanRef,'unavailable',['ledger-unreadable']);}
 if(!r)return unavailable(loanRef,'unavailable',['review-unavailable']);
 if(r.state!=='verified')return unavailable(loanRef,r.state,[r.reason]);
 try{
  if(!date(r.validThrough)||r.validThrough<now)return unavailable(loanRef,'stale',['review-expired']);
  const groups=groupsOf(loanRef,r.groups);
  if(!same(groups,r.groups))return unavailable(loanRef,'unavailable',['mapping-unreadable']);
  const evidence=evidenceOf({loanRef,groups,evidence:r.evidence,now,by:r.by});
  const current=bindings({dir,loanRef,groups,now,config});
  if(!same(current,r.bindings))return unavailable(loanRef,'stale',['source-basis-changed']);
  const max=sorted([plus(r.reviewedOn,REVIEW_DAYS),plus(current.oldestAsOf,SOURCE_DAYS),...evidence.map(e=>plus(e.asOf,SOURCE_DAYS))])[0];
  if(r.validThrough>max)return unavailable(loanRef,'unavailable',['review-bound-unreadable']);
  const basisFingerprint=sha({loanRef,groups,evidence,bindings:current,by:r.by,reviewedOn:r.reviewedOn,validThrough:r.validThrough});
  if(basisFingerprint!==r.basisFingerprint)return unavailable(loanRef,'unavailable',['basis-unreadable']);
  const latest=[...new Set(raw.records.map(x=>x.loanRef))].map(key=>latestFor(raw,key,now)).filter(x=>x&&x.loanRef!==loanRef&&x.state==='verified');
  if(latest.some(x=>overlaps(r,x)))return unavailable(loanRef,'conflicted',['duplicate-loan-or-overlapping-property-group']);
  return {loanRef,status:'verified',reasons:[],properties:groups,basisFingerprint,review:{by:r.by,reviewedOn:r.reviewedOn,validThrough:r.validThrough}};
 }catch{return unavailable(loanRef,'unavailable',['source-or-mapping-unresolved']);}
}
export function verifyPropertyLoanIdentity({dir,loanRef,propertyRef,countyFips,sector=null,basisFingerprint,now,config}){
 const current=readLoanIdentity({dir,loanRef,now,config});
 const p=current.properties.find(g=>g.propertyRef===propertyRef&&g.countyFips===countyFips&&(sector===null||g.sector===sector));
 return {verified:current.status==='verified'&&!!p&&HEX.test(basisFingerprint??'')&&basisFingerprint===current.basisFingerprint,status:current.status};
}

export function reviewLoanIdentity({dir,input,by,now=new Date(),config=loadRules().config}){
 now=dayOf(now);
 if(!date(now)||!plain(by)||!validLoan(input?.loanRef)||!['verified',...TERMS].includes(input.state))reject('Principal review, exact loan identity and valid decision required.');
 const loanRef=input.loanRef,raw=ledger(dir),prior=latestFor(raw,loanRef,now);
 if(raw.records.some(r=>r.loanRef===loanRef&&r.reviewedOn>now))reject('Identity review would precede stored evidence.');
 let record;
 if(input.state==='verified'){
  const groups=groupsOf(loanRef,input.groups),evidence=evidenceOf({loanRef,groups,evidence:input.evidence,now,by});
  const current=bindings({dir,loanRef,groups,now,config});
  const max=sorted([plus(now,REVIEW_DAYS),plus(current.oldestAsOf,SOURCE_DAYS),...evidence.map(e=>plus(e.asOf,SOURCE_DAYS))])[0];
  if(!date(input.validThrough)||input.validThrough<now||input.validThrough>max)reject('Identity validity must be bounded by current source and review dates.');
  const basisFingerprint=sha({loanRef,groups,evidence,bindings:current,by,reviewedOn:now,validThrough:input.validThrough});
  record={loanRef,state:'verified',groups,evidence,bindings:current,by,reviewedOn:now,validThrough:input.validThrough,basisFingerprint,reason:null};
 }else{
  if(!prior||!REASONS.includes(input.reason))reject('A dated withdrawal/conflict reason and existing exact identity are required.');
  const groups=groupsOf(loanRef,prior.groups),evidence=terminalEvidenceOf({loanRef,evidence:input.evidence,now,by});
  record={loanRef,state:input.state,groups,evidence,bindings:null,by,reviewedOn:now,validThrough:null,basisFingerprint:null,reason:input.reason};
 }
 record.recordHash=sha(record);
 const unchanged=prior?.recordHash===record.recordHash;
 if(!unchanged){raw.records.push(record);writeJson(pathOf(dir),raw);}
 const effective=readLoanIdentity({dir,loanRef,now,config});
 return {status:effective.status,propertyCount:record.groups.length,unchanged};
}

// Historical reviewed instrument aliases may not create two loan units even when
// the current evidence is stale. This denies an ambiguous/withdrawn duplicate,
// without requiring a property crosswalk for otherwise independent loan-only measures.
export function loanAliasConflict({dir,loanRef,now=new Date()}){
 now=dayOf(now);
 if(!validLoan(loanRef)||!date(now))return false;
 try {
  const raw=ledger(dir),r=latestFor(raw,loanRef,now);
  if(!r)return false;
  if(TERMS.includes(r.state)&&r.reason==='duplicate-loan-alias')return true;
  if(r.state!=='verified')return false;
  const instruments=new Set(r.groups.flatMap(g=>g.instrumentRefs));
  return [...new Set(raw.records.map(x=>x.loanRef))].filter(x=>x!==loanRef).some(key=>{
   const other=latestFor(raw,key,now);
   return other?.state==='verified'&&other.groups.some(g=>g.instrumentRefs.some(ref=>instruments.has(ref)));
  });
 }catch{return true;}
}
