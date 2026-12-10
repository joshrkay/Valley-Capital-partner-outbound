// County recorder hand-file tracer bullet (#51). Existing county document and lender-match rules,
// separate from the enabled county watchers. Never a current holder, balance, lien priority or distress assertion.
// The only institutional match we persist is the exact FDIC key returned by the existing matcher and present in our store.
import { createHash } from 'node:crypto';
import { readFileSync,lstatSync } from 'node:fs';
import { join } from 'node:path';
import { readJson,writeJson } from './store.mjs';
import { insideRepo } from './paths.mjs';
import { placeDecision } from './place.mjs';
import { DOC_TYPES,documentId,docNumberKey,validYmd } from './loans.mjs';
import { LENDER_ROLES,matchLender } from './lenders.mjs';
import { readMaricopa,readPinal,maricopaApn,MARICOPA_COUNTY,PINAL_COUNTY } from './origination-assessor.mjs';

export const RECORDED_DEBT_REL='place/maricopa-origination/recorded-debt.json';
export const PINAL_RECORDED_DEBT_REL='place/pinal-origination/recorded-debt.json';
const MARICOPA=Object.freeze({fips:MARICOPA_COUNTY,name:'Maricopa',rel:RECORDED_DEBT_REL,gate:'maricopaRecordedDebt',readAssessor:readMaricopa,
  kind:'maricopa_recorder_file',url:'https://recorder.maricopa.gov/recording/account-information.html'});
const PINAL=Object.freeze({fips:PINAL_COUNTY,name:'Pinal',rel:PINAL_RECORDED_DEBT_REL,gate:'pinalRecordedDebt',readAssessor:readPinal,
  kind:'pinal_recorder_file',url:'https://explore.pinal.gov/812/Copy-Image-Service-Fee-Schedule'});
const TYPES=new Set([...Object.keys(DOC_TYPES),'modification','cancellation']);
const ROLES=new Set([...LENDER_ROLES,'trustee','servicer']);
const STATUSES=['recorded-evidence','needs-review','released','foreclosed-recorded'];
const REASONS=['conflicting-document','parcel-reference-conflict','chronology-unresolved','assignment-continuity-unresolved','beneficiary-match-unresolved','holder-evidence-conflict','release-scope-unresolved','after-termination','lifecycle-change-unresolved','property-scope-unresolved'];
const ROLE_MATCH=['matched','unmatched','ambiguous','set-aside','unknown','not-holder-role'];
const MAX_DOCS=10000, MAX_FILE=20*1024*1024;
const isSha=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const sha=b=>createHash('sha256').update(b).digest('hex');
const isDate=s=>typeof s==='string'&&validYmd(s);
const isObject=x=>!!x&&typeof x==='object'&&!Array.isArray(x);
const isBankKey=k=>typeof k==='string'&&/^fdic:[1-9]\d{0,9}$/.test(k);
const money=n=>typeof n==='number'&&Number.isFinite(n)&&n>0&&n<=1e11;
const unique=xs=>[...new Set(xs)].sort();
const assessorFrame=assessor=>sha(JSON.stringify([assessor.asOf,assessor.rows]));
const numberOf=x=>{
  if(typeof x!=='string'||!/[0-9]/.test(x)||x.length>80) return null;
  try{documentId('arizona-recorder',x);return docNumberKey(x);}catch{return null;}
};
function privateFile(path,limit){
  if(typeof path!=='string'||insideRepo(path)) throw new Error('Recorder input must be a private file outside the repository.');
  try{
    const stat=lstatSync(path);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.size>limit) throw new Error();
    const bytes=readFileSync(path);
    if(bytes.length>limit) throw new Error();
    return {bytes,value:JSON.parse(bytes.toString('utf8'))};
  }catch{throw new Error('Private recorder input is unreadable or exceeds the pilot file limit.');}
}
function matchedRole(p,ctx){
  if(!LENDER_ROLES.includes(p.role)) return {role:p.role,match:'not-holder-role',key:null};
  if(typeof p.name!=='string'||p.name.length>250||!p.name.trim()||/[@\n\r]/.test(p.name)) return {role:p.role,match:'unknown',key:null};
  const m=matchLender({role:p.role,name:p.name,city:typeof p.city==='string'?p.city:null,state:/^[A-Z]{2}$/.test(p.state??'')?p.state:null},ctx);
  if(m.status==='matched'&&String(m.how??'').includes('MERS as nominee')) return {role:p.role,match:'set-aside',key:null};
  if(m.status==='matched'&&isBankKey(m.key)&&Object.hasOwn(ctx.institutions,m.key.slice(5))) return {role:p.role,match:'matched',key:m.key};
  return {role:p.role,match:ROLE_MATCH.includes(m.status)&&m.status!=='matched'?m.status:'unknown',key:null};
}
function normalizeDoc(raw,ctx,asOf){
  const documentNumber=numberOf(raw?.documentNumber),documentType=raw?.documentType,recordedOn=raw?.dates?.recorded;
  if(!documentNumber||!TYPES.has(documentType)||!isDate(recordedOn)||recordedOn>asOf) throw new Error('A recorder document id, type or recording date is invalid.');
  const apnInput=raw.property?.apns??(raw.property?.apn?[raw.property.apn]:[]);
  if(!Array.isArray(apnInput)||apnInput.length>100||apnInput.some(x=>!maricopaApn(x))) throw new Error('A recorder document has an invalid parcel reference.');
  const apns=unique(apnInput.map(maricopaApn));
  if(raw.property?.apn && (!maricopaApn(raw.property.apn)||!apns.includes(maricopaApn(raw.property.apn)))) throw new Error('A recorder document has conflicting parcel references.');
  const rootInput=raw.deedOfTrust?.documentNumber??null;
  const rootRef=rootInput===null?null:numberOf(rootInput);
  if(rootInput!==null&&!rootRef) throw new Error('A recorder document has an invalid deed reference.');
  // Keep only lender-side role states and known institutional keys; servicer/trustee presence
  // is evidence of that role only, never substituted for a lender. No names retained.
  const parties=Array.isArray(raw.parties)?raw.parties.filter(p=>ROLES.has(p?.role)):[];
  if(parties.length>30) throw new Error('A recorder document exceeds the pilot role limit.');
  const roles=[...new Map(parties.map(p=>matchedRole(p,ctx)).map(p=>[JSON.stringify(p),p])).values()].sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
  const a=raw.amounts?.originalPrincipal,b=raw.amounts?.unpaidBalance;
  const originalPrincipal=a?.basis==='document'&&money(a.value)?a.value:null;
  const reportedUnpaidBalance=b?.basis==='document'&&money(b.value)&&isDate(b.asOf)&&b.asOf<=recordedOn?{value:b.value,asOf:b.asOf}:null;
  const releaseScope=documentType==='release'&&['full','partial'].includes(raw.releaseScope)?raw.releaseScope:null;
  const doc={documentNumber,documentType,recordedOn,apns,rootRef,roles,originalPrincipal,reportedUnpaidBalance,releaseScope};
  // The transient fingerprint conservatively detects distinct names in duplicate rows even when
  // both fail matching. It is never written to storage, nor are the original names.
  const roleEvidence=parties.map(p=>[p.role,String(p.name??'').trim().replace(/\s+/g,' ').toUpperCase(),p.city??null,p.state??null]).map(p=>JSON.stringify(p)).sort();
  return {doc,fingerprint:sha(JSON.stringify([doc,roleEvidence]))};
}
function matchFor(doc,role){
  const p=doc.roles.filter(x=>x.role===role);
  if(!p.length||p.some(x=>x.match!=='matched')) return null;
  const keys=unique(p.map(x=>x.key));
  return keys.length===1?{key:keys[0],role,documentNumber:doc.documentNumber,recordedOn:doc.recordedOn}:null;
}
function trace(d){
  return {documentNumber:d.documentNumber,documentType:d.documentType,recordedOn:d.recordedOn,rootRef:d.rootRef,roles:d.roles};
}
function conflictTrace(n){return{documentNumber:n,documentType:'conflicting-record',recordedOn:null,rootRef:null,roles:[]};}

function resolveChains(docs,assessor,ctx,asOf,county){
  const grouped=new Map();
  for(const raw of docs){
    const {doc,fingerprint}=normalizeDoc(raw,ctx,asOf);
    const group=grouped.get(doc.documentNumber)??new Map();
    group.set(fingerprint,doc);grouped.set(doc.documentNumber,group);
  }
  const groups=[...grouped].map(([number,map])=>({number,variants:[...map.values()],conflict:map.size>1}));
  const roots=new Map(groups.filter(g=>g.variants.some(v=>v.documentType==='deed_of_trust')).map(g=>[g.number,g]));
  const sample=new Map(assessor.rows.filter(r=>r.status!=='out-of-scope').map(r=>[r.apn,r]));
  const children=new Map(),unlinked=[];
  let outside=0;
  for(const group of groups){
    const linked=unique(group.variants.filter(v=>v.documentType!=='deed_of_trust').map(v=>v.rootRef).filter(v=>v&&roots.has(v)));
    for(const root of linked){
      const list=children.get(root)??[];list.push(group);children.set(root,list);
    }
    if(group.variants.some(v=>v.documentType!=='deed_of_trust'&&(!v.rootRef||!roots.has(v.rootRef)))){
      if(group.variants.some(v=>v.apns.some(a=>sample.has(a)))) unlinked.push({documentNumber:group.number,reason:'missing-exact-deed-reference'});
      else outside++;
    }
  }
  const chains=[];
  for(const group of roots.values()){
    const rootsOnly=group.variants.filter(v=>v.documentType==='deed_of_trust');
    const allApns=unique(rootsOnly.flatMap(v=>v.apns)),apns=allApns.filter(a=>sample.has(a));
    if(!apns.length){outside++;continue;}
    const reasons=new Set();
    if(apns.length!==allApns.length||apns.some(a=>sample.get(a).status!=='research-lead')) reasons.add('property-scope-unresolved');
    let originalLender=null,beneficiary=null,originalPrincipal=null,reportedUnpaidBalance=null,termination=null;
    const documents=[];
    const root=!group.conflict&&rootsOnly.length===1?rootsOnly[0]:null;
    if(group.conflict||!root){reasons.add('conflicting-document');documents.push(conflictTrace(group.number));}
    else{
      documents.push(trace(root));
      originalLender=matchFor(root,'lender');beneficiary=matchFor(root,'beneficiary');
      if(root.originalPrincipal!==null) originalPrincipal={value:root.originalPrincipal,documentNumber:root.documentNumber,recordedOn:root.recordedOn};
      if(root.rootRef) reasons.add('conflicting-document');
    }
    const attached=(children.get(group.number)??[]).sort((a,b)=>(a.variants[0]?.recordedOn??'').localeCompare(b.variants[0]?.recordedOn??'')||a.number.localeCompare(b.number));
    const dates=new Map();
    for(const g of attached) if(!g.conflict){
      const d=g.variants[0];dates.set(d.recordedOn,(dates.get(d.recordedOn)??0)+1);
    }
    for(const g of attached){
      if(g.conflict){reasons.add('conflicting-document');documents.push(conflictTrace(g.number));continue;}
      const d=g.variants[0];documents.push(trace(d));
      if(!root||d.recordedOn<=root.recordedOn||dates.get(d.recordedOn)>1){reasons.add('chronology-unresolved');continue;}
      if(d.apns.some(a=>!allApns.includes(a))){reasons.add('parcel-reference-conflict');continue;}
      if(termination){reasons.add('after-termination');continue;}
      if(d.documentType==='assignment'){
        const from=matchFor(d,'assignor'),to=matchFor(d,'assignee');
        if(!beneficiary||!from||!to||from.key!==beneficiary.key){reasons.add('assignment-continuity-unresolved');beneficiary=null;}
        else beneficiary=to; // explicitly recorded assignee, only as of the assignment date
      } else if(d.documentType==='release'){
        if(d.releaseScope==='full'&&(!d.apns.length||d.apns.length===allApns.length)){
          termination='released';beneficiary=null;
        }else reasons.add('release-scope-unresolved');
      }else if(d.documentType==='trustees_deed'){
        termination='foreclosed-recorded';beneficiary=null;
      }else if(d.documentType==='cancellation') reasons.add('lifecycle-change-unresolved');
      else if(d.roles.some(p=>['beneficiary','holder'].includes(p.role))){
        // A notice or modification cannot silently advance the assignment chain.
        for(const role of ['beneficiary','holder']) if(d.roles.some(p=>p.role===role)){
          const seen=matchFor(d,role);
          if(!seen||!beneficiary||seen.key!==beneficiary.key) reasons.add('holder-evidence-conflict');
        }
      }
      if(d.reportedUnpaidBalance){
        const b={...d.reportedUnpaidBalance,documentNumber:d.documentNumber};
        if(!reportedUnpaidBalance||b.asOf>reportedUnpaidBalance.asOf) reportedUnpaidBalance=b;
        else if(b.asOf===reportedUnpaidBalance.asOf&&b.value!==reportedUnpaidBalance.value) {
          reportedUnpaidBalance=null;reasons.add('conflicting-document');
        }
      }
    }
    if(!termination&&!beneficiary) reasons.add('beneficiary-match-unresolved');
    const status=reasons.size?'needs-review':termination??'recorded-evidence';
    chains.push({id:`recorder:${county.fips}:${group.number}`,rootDocumentNumber:group.number,apns,status,reasons:[...reasons].sort(),
      originalLender,recordedBeneficiary:status==='recorded-evidence'?beneficiary:null,originalPrincipal,
      reportedUnpaidBalance:reasons.has('conflicting-document')?null:reportedUnpaidBalance,
      currentHolder:null,currentBalance:null,lienPosition:null,loanStatus:null,documents});
  }
  chains.sort((a,b)=>a.id.localeCompare(b.id));
  unlinked.sort((a,b)=>a.documentNumber.localeCompare(b.documentNumber));
  return {chains,unlinked,statistics:{read:docs.length,distinctDocuments:groups.length,duplicates:docs.length-groups.length,outside,unlinked:unlinked.length,chains:chains.length,
    review:chains.filter(c=>c.status==='needs-review').length,released:chains.filter(c=>c.status==='released').length,liveVerified:false}};
}
function importCountyDebt({dir,file,manifest,config},county){
  const gate=placeDecision(config,county.gate,`A principal has not recorded a decision on ${county.name} recorder file access; no file was read.`);
  if(!gate.allowed) throw new Error(gate.reason);
  if(insideRepo(dir)||insideRepo(join(dir,county.rel))) throw new Error('Recorder snapshot must be stored outside the repository.');
  if([file,manifest].some(p=>typeof p!=='string'||insideRepo(p)||insideRepo(p,dir))) throw new Error('Recorder raw input and receipt must be outside both the repository and OUTBOUND_DATA_DIR.');
  const assessor=county.readAssessor(dir);
  if(!assessor.sourcePresent||assessor.countyFips!==county.fips) throw new Error(`An approved ${county.name} assessor pilot file is required before linking recorder records.`);
  const m=privateFile(manifest,128*1024).value;
  if(!isObject(m)||m.schema!==1||m.countyFips!==county.fips||!isDate(m.asOf)||m.asOf<assessor.asOf||m.scope!=='pilot-sample'||
     !Number.isInteger(m.expectedRows)||m.expectedRows<1||m.expectedRows>MAX_DOCS||!isSha(m.expectedSha256)||m.assessorSha256!==assessor.source.sha256)
    throw new Error('Recorder reconciliation failed: invalid receipt or different assessor snapshot.');
  const {value,bytes}=privateFile(file,MAX_FILE),digest=sha(bytes);
  if(digest!==m.expectedSha256||value?.schema!==1||value?.countyFips!==county.fips||!Array.isArray(value.documents)||value.documents.length!==m.expectedRows)
    throw new Error('Recorder reconciliation failed: hash, row count or county did not match receipt.');
  const institutions=readJson(join(dir,'sources/fdic/institutions.json'),{})??{},aliases=readJson(join(dir,'candidates/aliases.json'),{})??{};
  const resolved=resolveChains(value.documents,assessor,{institutions,aliases,documentState:'AZ'},m.asOf,county);
  const snapshot={schema:1,countyFips:county.fips,asOf:m.asOf,scope:m.scope,source:{sha256:digest},assessorSha256:m.assessorSha256,assessorFrameSha256:assessorFrame(assessor),offlineVerified:true,liveVerified:false,...resolved};
  const prev=readJson(join(dir,county.rel),null);
  if(prev&&(!isDate(prev.asOf)||prev.asOf>snapshot.asOf)) throw new Error('Recorder snapshot date would replace newer or unreadable evidence.');
  writeJson(join(dir,county.rel),snapshot);
  return resolved.statistics;
}
export const importRecordedDebt=args=>importCountyDebt(args,MARICOPA);
export const importPinalRecordedDebt=args=>importCountyDebt(args,PINAL);

function readRole(r){
  if(!ROLES.has(r?.role)||!ROLE_MATCH.includes(r.match)||!(r.key===null||isBankKey(r.key))||((r.match==='matched')!==(r.key!==null))||
     (!LENDER_ROLES.includes(r.role)&&r.key!==null)) throw new Error('Stored recorder role is unreadable.');
  return {role:r.role,match:r.match,key:r.key};
}
function readTrace(d){
  if(!numberOf(d?.documentNumber)||d.documentNumber!==numberOf(d.documentNumber)||!(TYPES.has(d.documentType)||d.documentType==='conflicting-record')||
     (d.documentType==='conflicting-record'?d.recordedOn!==null:!isDate(d.recordedOn))||!(d.rootRef===null||(numberOf(d.rootRef)&&numberOf(d.rootRef)===d.rootRef))||!Array.isArray(d.roles)) throw new Error('Stored recorder evidence is unreadable.');
  return {documentNumber:d.documentNumber,documentType:d.documentType,recordedOn:d.recordedOn,rootRef:d.rootRef,roles:d.roles.map(readRole)};
}
function readMatch(m,docs,roles){
  if(m===null) return null;
  if(!isBankKey(m?.key)||!roles.includes(m.role)||!isDate(m.recordedOn)||
    !docs.some(d=>d.documentNumber===m.documentNumber&&d.recordedOn===m.recordedOn&&d.roles.some(r=>r.role===m.role&&r.key===m.key&&r.match==='matched'))) throw new Error('Stored recorder match is unreadable.');
  return {key:m.key,role:m.role,documentNumber:m.documentNumber,recordedOn:m.recordedOn};
}
function readChain(c,sample,county){
  if(!numberOf(c?.rootDocumentNumber)||c.id!==`recorder:${county.fips}:${c.rootDocumentNumber}`||!STATUSES.includes(c.status)||
     !Array.isArray(c.apns)||!c.apns.length||c.apns.some(a=>maricopaApn(a)!==a||!sample.has(a))||
     !Array.isArray(c.reasons)||c.reasons.some(r=>!REASONS.includes(r))||
     !Array.isArray(c.documents)||!c.documents.length) throw new Error('Stored recorder chain is unreadable.');
  const documents=c.documents.map(readTrace);
  if(new Set(documents.map(d=>d.documentNumber)).size!==documents.length||documents[0].documentNumber!==c.rootDocumentNumber) throw new Error('Stored recorder chain is unreadable.');
  const originalLender=readMatch(c.originalLender,documents,['lender']);
  const recordedBeneficiary=c.status==='recorded-evidence'?readMatch(c.recordedBeneficiary,documents,['beneficiary','assignee']):null;
  if(c.status==='recorded-evidence'&&(c.reasons.length||!recordedBeneficiary||c.apns.some(a=>sample.get(a).status!=='research-lead'))) throw new Error('Stored recorder chain is unreadable.');
  const a=c.originalPrincipal,b=c.reportedUnpaidBalance;
  const originalPrincipal=a&&money(a.value)&&a.documentNumber===c.rootDocumentNumber&&documents.some(d=>d.documentNumber===a.documentNumber&&d.recordedOn===a.recordedOn&&d.documentType==='deed_of_trust')?{value:a.value,documentNumber:a.documentNumber,recordedOn:a.recordedOn}:null;
  const reportedUnpaidBalance=b&&money(b.value)&&isDate(b.asOf)&&documents.some(d=>d.documentNumber===b.documentNumber&&d.recordedOn>=b.asOf)?{value:b.value,asOf:b.asOf,documentNumber:b.documentNumber}:null;
  return {id:c.id,rootDocumentNumber:c.rootDocumentNumber,apns:c.apns,status:c.status,reasons:c.reasons,originalLender,recordedBeneficiary,
    originalPrincipal,reportedUnpaidBalance,currentHolder:null,currentBalance:null,lienPosition:null,loanStatus:null,documents};
}
function readCountyDebt(dir,county,{assessor=county.readAssessor(dir)}={}){
  const s=readJson(join(dir,county.rel),null);
  if(!s) return {sourcePresent:false,chains:[],unlinked:[],liveVerified:false};
  if(s.schema!==1||s.countyFips!==county.fips||!isDate(s.asOf)||s.scope!=='pilot-sample'||!isSha(s.source?.sha256)||
     !isSha(s.assessorSha256)||!isSha(s.assessorFrameSha256)||s.offlineVerified!==true||s.liveVerified!==false||!Array.isArray(s.chains)||s.chains.length>MAX_DOCS||!Array.isArray(s.unlinked)||s.unlinked.length>MAX_DOCS)
    throw new Error('Stored recorder snapshot is unreadable.');
  const source={kind:county.kind,url:county.url,sha256:s.source.sha256};
  if(!assessor.sourcePresent||assessor.countyFips!==county.fips||assessor.source.sha256!==s.assessorSha256||assessorFrame(assessor)!==s.assessorFrameSha256) return {sourcePresent:true,stale:true,asOf:s.asOf,source,chains:[],unlinked:[],liveVerified:false};
  const sample=new Map(assessor.rows.map(r=>[r.apn,r]));
  const chains=s.chains.map(c=>readChain(c,sample,county));
  if(new Set(chains.map(c=>c.id)).size!==chains.length) throw new Error('Stored recorder chain is unreadable.');
  const unlinked=s.unlinked.map(r=>{
    if(!numberOf(r?.documentNumber)||numberOf(r.documentNumber)!==r.documentNumber||r.reason!=='missing-exact-deed-reference') throw new Error('Stored recorder reference is unreadable.');
    return {documentNumber:r.documentNumber,reason:r.reason};
  });
  // Older/incomplete snapshots can still show their trace evidence but cannot serve
  // independent rollout count reconciliation; the original receipt row count must exist.
  const counts=s.statistics, seen=new Set([...chains.flatMap(c=>c.documents.map(d=>d.documentNumber)),...unlinked.map(d=>d.documentNumber)]);
  const receiptRows=Number.isInteger(counts?.read)&&counts.read>=1&&counts.read<=MAX_DOCS&&
    Number.isInteger(counts.distinctDocuments)&&counts.distinctDocuments>=seen.size&&counts.distinctDocuments<=counts.read&&
    counts.duplicates===counts.read-counts.distinctDocuments&&counts.liveVerified===false?counts.read:null;
  return {sourcePresent:true,stale:false,asOf:s.asOf,scope:s.scope,source,offlineVerified:true,liveVerified:false,receiptRows,chains,unlinked};
}

export const readRecordedDebt=(dir,options)=>readCountyDebt(dir,MARICOPA,options);
export const readPinalRecordedDebt=(dir,options)=>readCountyDebt(dir,PINAL,options);
