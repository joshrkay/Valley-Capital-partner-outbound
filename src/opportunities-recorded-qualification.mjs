// Principal-only evidence reconciliation. Recorded chain is context, never a current
// holder, loan balance, priority or title finding. No sender, score, or model workflow.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { REPO } from './paths.mjs';
import { readJson,writeJson,listFiles,audit } from './store.mjs';
import { newDealId } from './deals.mjs';
import { readRecordedDebt,readPinalRecordedDebt } from './origination-recorded-debt.mjs';
import { readMaricopa,readPinal } from './origination-assessor.mjs';
import { readLoanIdentity,canonicalPropertyRef } from './origination-identity.mjs';
import { placeDecision } from './place.mjs';
import { loadRules } from './rules.mjs';
import { loadCollateralRubric,rubricApproval } from './opportunities-collateral.mjs';
import { qualificationValidityThrough,REVIEW_ID } from './opportunities-qualification.mjs';
import { validYmd } from './dealfields.mjs';
import { loadContext,checkTouch,touchFromAccount } from './guard.mjs';
import { suppressedBy } from './candidates.mjs';

export const loadReoRubric=()=>JSON.parse(readFileSync(join(REPO,'reo-origination-rubric.json'),'utf8'));
const sha=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const refs=/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
const ref=x=>typeof x==='string'&&refs.test(x)?x:null;
const person=x=>typeof x==='string'&&x.trim()&&x.length<=120&&!/[\r\n]/.test(x)?x.trim():null;
const money=x=>typeof x==='number'&&Number.isFinite(x)&&x>0?x:null;
const bank=x=>typeof x==='string'&&/^fdic:[1-9]\d*$/.test(x)?x:null;
const date=x=>validYmd(x)?x:null;
const dayOf=now=>new Date(now).toISOString().slice(0,10);
const age=(from,to)=>(Date.parse(to)-Date.parse(from))/86400000;
const kinds={
  holder:['bank_tape','servicing_document'],balance:['bank_tape','servicing_document'],
  lien:['title_report','recorded_chain'],performance:['bank_tape','servicing_document'],
  owner:['title_report','current_deed'],authority:['seller_authority','bank_document'],
  value:['appraisal','bank_document'],
};
const values={holder:bank,balance:money,lien:x=>x==='first'||x==='other'?x:null,
  performance:x=>['non-performing','sub-performing','performing'].includes(x)?x:null,
  owner:bank,authority:bank,value:money};
const collateralKinds={location:['public_record','market_report'],property:['public_record','appraisal','bank_document'],
  liquidity:['market_report','broker'],economics:['appraisal','bank_document','market_report','broker','bank_tape']};
const factKeys=type=>type==='bank-loan'?['holder','balance','lien','performance']:['owner','authority','value'];
const propertyRefs=v=>Array.isArray(v)?v.filter(x=>typeof x==='string'&&/^parcel(?:-group)?:\d{5}:[a-zA-Z0-9]+$/.test(x)).sort():[];
const instrumentRef=v=>typeof v==='string'&&/^recorder:\d{5}:[A-Za-z0-9._-]{1,80}$/.test(v)?v:null;
const proof=(v,allowed)=>({sourceKind:allowed.includes(v?.sourceKind)?v.sourceKind:null,
  documentRef:ref(v?.documentRef),sourceId:ref(v?.sourceId),asOf:date(v?.asOf),rightsApprovalRef:ref(v?.rightsApprovalRef),
  sha256:/^[a-f0-9]{64}$/.test(v?.sha256??'')?v.sha256:null, verifiedBy:person(v?.verifiedBy),rightsApprovedBy:person(v?.rightsApprovedBy),rightsApprovedOn:date(v?.rightsApprovedOn),
  instrumentRef:instrumentRef(v?.instrumentRef),propertyRefs:propertyRefs(v?.propertyRefs)});
const proofOk=(p,day)=>!!(p.sourceKind&&p.documentRef&&p.sourceId&&p.sha256&&p.verifiedBy&&p.rightsApprovalRef&&p.rightsApprovedBy&&p.rightsApprovedOn&&p.rightsApprovedOn<=day&&p.asOf&&age(p.asOf,day)>=0&&age(p.asOf,day)<=35);
const assetRef=chain=>canonicalPropertyRef({countyFips:chain.id.split(':')[1],apns:chain.apns});
const reviewId=(chain,type)=>newDealId(type==='bank-loan'?chain.id:'reo:'+assetRef(chain));
function candidates(dir){
  const all=[readRecordedDebt(dir),readPinalRecordedDebt(dir)].flatMap(s=>s.chains.map(chain=>{
    const type=chain.status==='foreclosed-recorded'?'reo-property':'bank-loan';
    const overlapping=type==='reo-property'&&s.chains.some(other=>other.id!==chain.id&&other.status!=='released'&&other.apns.some(p=>chain.apns.includes(p)));
    return {id:reviewId(chain,type),type,chain,snapshot:s,overlapping};
  }));
  return all.filter((c,i)=>all.findIndex(a=>a.id===c.id)===i);
}
function normalize(raw,type){
  return {propertyRefs:propertyRefs(raw?.propertyRefs),
    instrumentRef:instrumentRef(raw?.instrumentRef),
    verifier:person(raw?.verifier),verifiedOn:date(raw?.verifiedOn),conflictFree:raw?.conflictFree===true,
    facts:Object.fromEntries(factKeys(type).map(k=>[k,(Array.isArray(raw?.facts?.[k])?raw.facts[k].slice(0,3):[]).map(f=>({...proof(f,kinds[k]),value:values[k](f?.value)}))])),
    criteria:Object.fromEntries(Object.entries(collateralKinds).map(([k,allowed])=>[k,{...proof(raw?.criteria?.[k],allowed),decision:raw?.criteria?.[k]?.decision==='fit'?'fit':'unknown'}])),
    route:{accountId:ref(raw?.route?.accountId)},validThrough:date(raw?.validThrough)};
}
function pathFor(dir,id){if(!REVIEW_ID.test(String(id??'')))throw new Error('Invalid recorded opportunity review id.');return join(dir,'opportunities','reviews',id+'.json');}
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function accountFor(dir,key,accountId,day){
  const cert=key?.split(':')[1];
  const inst=cert?readJson(join(dir,'sources/fdic/institutions.json'),{})[cert]:null;
  if(!inst||String(inst.CERT)!==cert||inst.status!=='active'||Number(inst.ACTIVE)!==1||
    !validYmd(inst._source?.period)||age(inst._source.period,day)<0||age(inst._source.period,day)>35)return {account:null,inst};
  const matches=listFiles(join(dir,'accounts'),'.json').map(f=>[f,readJson(join(dir,'accounts',f),null)]).filter(([f,a])=>a?.institutionKey===key&&a.id===f.slice(0,-5));
  const account=matches.length===1&&matches[0][1].type==='bank'&&matches[0][1].id===accountId?matches[0][1]:null;
  return {account,inst};
}
function evaluate({dir,candidate,input,by,reviewDay,rules,rubric,reoRubric,now,storedBasis=null}){
  const {id,type,chain,snapshot}=candidate, day=dayOf(now), reasons=[], fail=x=>reasons.push(x);
  const isLoan=type==='bank-loan';
  const assessor=chain.id.startsWith('recorder:04013:')?readMaricopa(dir):readPinal(dir);
  const gates=chain.id.startsWith('recorder:04013:')?['maricopaOrigination','maricopaRecordedDebt']:['pinalOrigination','pinalRecordedDebt'];
  const rights=gates.map(g=>rules.config?.place?.[g]?.decided??null);
  const rightsOk=gates.every((g,i)=>placeDecision(rules.config,g,'Source approval unavailable.').allowed&&date(/^A principal's decision of (\d{4}-\d{2}-\d{2}):/.exec(rights[i]??'')?.[1])&&/^A principal's decision of (\d{4}-\d{2}-\d{2}):/.exec(rights[i])[1]<=day);
  const reoProperties=!isLoan&&assessor.sourcePresent&&rightsOk&&age(assessor.asOf,day)>=0&&age(assessor.asOf,day)<=35?[{countyFips:assessor.countyFips,apns:[...chain.apns].sort(),propertyRef:canonicalPropertyRef({countyFips:assessor.countyFips,apns:chain.apns})}]:[];
  // REO historical root is context only; no active loan identity can survive foreclosure.
  const identity=isLoan?readLoanIdentity({dir,loanRef:chain.id,now,config:rules.config}):{status:reoProperties.length?'verified':'unavailable',properties:reoProperties,
    basisFingerprint:sha({reoProperties,assessor,rights}),review:{validThrough:qualificationValidityThrough(reviewDay,assessor.asOf)}};
  const properties=identity.properties??[], expected=properties.map(p=>p.propertyRef).sort();
  if(identity.status!=='verified'||!expected.length||!same(expected,input.propertyRefs)||input.instrumentRef!==chain.id)fail('identity-unverified');
  const assessorRows=new Map([readMaricopa(dir),readPinal(dir)].flatMap(s=>s.rows.map(r=>[r.id,r])));
  if(!properties.length||properties.some(p=>p.apns.some(apn=>{const r=assessorRows.get(`parcel:${p.countyFips}:${apn}`);return r?.status!=='research-lead'||!rules.buybox.sectors.include.includes(r.sector);}))||!rules.buybox.metros.includes('38060'))fail('collateral-scope-unresolved');
  if(candidate.overlapping)fail('overlapping-reo-instrument-conflict');
  if(chain.status!==(isLoan?'recorded-evidence':'foreclosed-recorded')||chain.reasons.length)fail('recorded-chain-unresolved');
  if(!date(snapshot.asOf)||age(snapshot.asOf,day)<0||age(snapshot.asOf,day)>35)fail('recorded-snapshot-stale');
  const selectedRubric=isLoan?rubric:reoRubric, approval=rubricApproval(selectedRubric);
  if(!approval.approved||approval.approvedOn>reviewDay)fail('rubric-unapproved');
  if(!input.verifier||input.verifier.toLowerCase()===by?.toLowerCase()||!input.verifiedOn||input.verifiedOn>reviewDay||age(input.verifiedOn,reviewDay)>35||!input.conflictFree)fail('independent-review-unresolved');
  const bound=p=>proofOk(p,day)&&p.instrumentRef===chain.id&&same(p.propertyRefs,expected);
  const resolved={}, dates=[];
  for(const [k,docs] of Object.entries(input.facts)){
    if(docs.length!==2||docs[0].documentRef===docs[1].documentRef||docs[0].sourceId===docs[1].sourceId||docs[0].sourceKind===docs[1].sourceKind||docs[0].sha256===docs[1].sha256||docs[0].verifiedBy===docs[1].verifiedBy||docs.some(d=>!bound(d)||d.asOf>input.verifiedOn||d.value===null)||!same(docs[0].value,docs[1].value)){
      fail(k+'-unverified-or-conflicting');continue;
    }
    // No pre-recording evidence can prove the current state after a later instrument.
    const latestRecord=chain.documents.map(d=>d.recordedOn).sort().at(-1);
    if(docs.some(d=>d.asOf<latestRecord)){fail(k+'-before-latest-record');continue;}
    resolved[k]=docs[0].value;dates.push(...docs.map(d=>d.asOf));
  }
  for(const [k,p] of Object.entries(input.criteria)){
    if(p.decision!=='fit'||!bound(p)||p.asOf>input.verifiedOn)fail('collateral-'+k+'-unresolved');
    else dates.push(p.asOf);
  }
  const key=isLoan?resolved.holder:resolved.owner;
  if(isLoan){
    if(resolved.holder!==chain.recordedBeneficiary?.key)fail('holder-recorded-chain-conflict');
    if(rules.buybox.lien!=='first'||resolved.lien!=='first')fail('first-lien-unverified');
    if(!money(rules.buybox.loanSize.minUsd)||!money(rules.buybox.loanSize.maxUsd)||rules.buybox.loanSize.maxUsd<rules.buybox.loanSize.minUsd||!money(resolved.balance)||resolved.balance<rules.buybox.loanSize.minUsd||resolved.balance>rules.buybox.loanSize.maxUsd)fail('balance-outside-buybox');
    if(!['non-performing','sub-performing'].includes(resolved.performance)||!rules.buybox.statuses.includes(resolved.performance))fail('performance-outside-buybox');
  }else{
    const bounds=reoRubric?.valueUsd;
    if(!money(bounds?.min)||!money(bounds?.max)||bounds.max<bounds.min||!money(resolved.value)||resolved.value<bounds.min||resolved.value>bounds.max)fail('reo-property-value-rubric-unresolved');
    if(!resolved.owner||resolved.authority!==resolved.owner)fail('reo-owner-seller-conflict');
  }
  const {account,inst}=accountFor(dir,key,input.route.accountId,day);
  if(!account)fail('institutional-route-unverified');
  if(account){
    const ctx=loadContext({dir,config:rules.config}),sent=ctx.touches.filter(t=>t.accountId===account.id&&t.type==='touch').length;
    const verdict=checkTouch(touchFromAccount(account,{channel:'email',step:sent+1,date:day,sender:ctx.senders[0]?.id,text:''}),ctx);
    if(verdict.errors.some(e=>e.code.startsWith('SUPPRESSED_')||['KILL_SWITCH','SEQUENCE_STOPPED','OTHER_CONTACT_ACTIVE','EMAIL_BOUNCED'].includes(e.code))||
      suppressedBy({key,name:account.name,cert:key.split(':')[1]},ctx.suppression,{[key]:account.aliases??[]}))fail('institutional-route-guard-blocked');
  }
  const reportedAsOf=dates.length?dates.sort()[0]:null;
  const validity=qualificationValidityThrough(reviewDay,reportedAsOf);
  const sourceLimits=[snapshot.asOf,assessor.asOf,inst?._source?.period].map(d=>qualificationValidityThrough(reviewDay,d));
  const limit=validity&&date(identity.review?.validThrough)&&sourceLimits.every(Boolean)?[validity,identity.review.validThrough,...sourceLimits].sort()[0]:null;
  if(!input.validThrough||input.validThrough<day||!limit||input.validThrough>limit||reviewDay>day)fail('review-expired-or-undated');
  const basis=sha({id,type,chain,source:{...snapshot.source,asOf:snapshot.asOf},identity:identity.basisFingerprint,rules:rules.buybox,selectedRubric,inst,account,input});
  if(storedBasis!==null&&storedBasis!==basis)fail('review-basis-changed');
  return {status:reasons.length?'research-lead':'qualified',reasons,basis,propertyRefs:expected,identityBasisFingerprint:isLoan?identity.basisFingerprint??null:null,accountId:reasons.length?null:account.id,reportedAsOf,
    ...(isLoan?{loanFit:{balanceUsd:resolved.balance??null,status:resolved.performance??null,reportedAsOf}}:{propertyFit:{valueUsd:resolved.value??null,reportedAsOf}})};
}
function loadCandidate(dir,candidate,opts){
  const {id,type,chain}=candidate,path=pathFor(dir,id),history=readJson(path,null),assetKey=type==='bank-loan'?'loanId':'assetId',asset=type==='bank-loan'?chain.id:assetRef(chain);
  if(history!==null&&(history.id!==id||history.type!==type||history[assetKey]!==asset||!Array.isArray(history.reviews)))throw new Error('Stored review is unreadable.');
  const latest=history?.reviews.at(-1);
  const record=latest&&person(latest.by)&&date(latest.at?.slice(0,10))&&/^[a-f0-9]{64}$/.test(latest.basis??'')?latest:null;
  const input=normalize(record?.input,type);
  const decision=evaluate({...opts,dir,candidate,input,by:record?.by,reviewDay:date(record?.at?.slice(0,10))??dayOf(opts.now),storedBasis:record?.basis??null});
  if(record?.status!=='qualified'&&decision.status==='qualified'){decision.status='research-lead';decision.accountId=null;decision.reasons.push('explicit-new-review-required');}
  return {id,type,[assetKey]:asset,instrumentRef:chain.id,proofKinds:Object.fromEntries(factKeys(type).map(k=>[k,kinds[k]])),criteriaKinds:collateralKinds,decision,input,reviewToken:sha([decision.basis,history]),latestReview:record?{by:record.by,at:record.at}:null};
}
export function readRecordedQualification({dir,id=null,instrument=null,rules=loadRules(),rubric=loadCollateralRubric(),reoRubric=loadReoRubric(),now=new Date()}){
  if(instrument!==null&&(!instrumentRef(instrument)||id!==null))throw new Error('Invalid recorded instrument selector.');
  const all=candidates(dir).filter(c=>(id===null||c.id===id)&&(instrument===null||c.chain.id===instrument));
  const single=id!==null||instrument!==null;
  if(single&&all.length!==1)throw new Error('No matching recorded opportunity.');
  const results=all.map(candidate=>loadCandidate(dir,candidate,{rules,rubric,reoRubric,now}));
  return single?results[0]:results;
}
export function reviewRecordedOpportunity({dir,id,input,by,expectedToken,rules=loadRules(),rubric=loadCollateralRubric(),reoRubric=loadReoRubric(),now=new Date()}){
  if(!REVIEW_ID.test(String(id??'')))throw new Error('Invalid recorded opportunity review id.');
  if(!person(by))throw new Error('Principal reviewer required.');
  const opts={rules,rubric,reoRubric,now},candidate=candidates(dir).find(c=>c.id===id);
  if(!candidate)throw new Error('No matching recorded opportunity.');
  const existing=loadCandidate(dir,candidate,opts);
  if(expectedToken!==existing.reviewToken)throw new Error('Evidence changed; reload review.');
  const clean=normalize(input,candidate.type),reviewDay=dayOf(now);
  const result=evaluate({...opts,dir,candidate,input:clean,by:person(by),reviewDay});
  const path=pathFor(dir,id),history=readJson(path,null),isLoan=candidate.type==='bank-loan';
  const record={by:person(by),at:new Date(now).toISOString(),input:clean,basis:result.basis,status:result.status,reasons:result.reasons,
    ...(isLoan?{loanReportedAsOf:result.reportedAsOf,identityBasisFingerprint:result.identityBasisFingerprint}:{propertyReportedAsOf:result.reportedAsOf})};
  writeJson(path,{id,type:candidate.type,[isLoan?'loanId':'assetId']:isLoan?candidate.chain.id:assetRef(candidate.chain),reviews:[...(history?.reviews??[]),record]});
  audit(dir,{type:'recorded_opportunity_review',reviewId:id,status:result.status,unresolvedCount:result.reasons.length});
  return result;
}
