// Private, principal-only opportunity adjudication. A qualification is a dated,
// expiring record of a principal's documented review, not purchase authorization
// and never a touch, score, model input, or change to an institution account.
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { readJson, writeJson, listFiles, audit } from './store.mjs';
import { discoverOpportunities, CMBS_LOANS_REL, RESEARCH_LEAD } from './opportunities.mjs';
import { loadCollateralRubric, rubricApproval } from './opportunities-collateral.mjs';
import { loadRules } from './rules.mjs';
import { validYmd } from './dealfields.mjs';
import { readDeal } from './deals.mjs';
import { loadContext, checkTouch, touchFromAccount, norm } from './guard.mjs';
import { suppressedBy } from './candidates.mjs';

export const REVIEW_ID = /^deal-[0-9a-f]{10}$/;
// Monthly CMBS filings: conservative hard cap matches the existing 35-day
// EDGAR health window (triage.json). A principal review expires sooner if
// the underlying filing becomes stale, even if it was just downloaded again.
export const MAX_FILING_AGE_DAYS=35;
export const MAX_REVIEW_DAYS=30;
const addDays=(day,n)=>new Date(Date.parse(day)+n*86400000).toISOString().slice(0,10);
export function qualificationValidityThrough(reviewDay,reportingDay){
  if(!validYmd(reviewDay)||!validYmd(reportingDay)||reportingDay>reviewDay)return null;
  return [addDays(reviewDay,MAX_REVIEW_DAYS),addDays(reportingDay,MAX_FILING_AGE_DAYS)].sort()[0];
}
const ACCOUNT_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const REF = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
export const EVIDENCE_KINDS = Object.freeze({
  public_record:'Public record', bank_tape:'Current lender/servicer loan tape', cmbs_filing:'Filed CMBS source',
  broker:'Dated broker evidence', market_report:'Dated commercial market evidence', title_report:'Current title report',
  recorded_chain:'Current recorded instrument chain', current_sec_document:'Current SEC document expressly supporting this fact',
  servicing_document:'Current asset-specific servicing document',
});
const CRITERIA_KINDS = {
  location:['public_record','cmbs_filing','market_report'],
  property:['public_record','cmbs_filing','broker','bank_tape'],
  liquidity:['market_report','broker','public_record'],
  economics:['bank_tape','cmbs_filing','broker','market_report','public_record'],
};
const LIEN_KINDS = ['title_report','recorded_chain','bank_tape','current_sec_document'];
const ROUTE_KINDS = ['servicing_document','current_sec_document','bank_tape'];
export const QUALIFICATION_FIELDS = Object.freeze({ criteria:CRITERIA_KINDS, lien:LIEN_KINDS, route:ROUTE_KINDS });
const digest = (x) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const idOf=(id)=>{if(!REVIEW_ID.test(String(id??'')))throw new Error('Invalid opportunity review id.');return id;};
const reviewPath=(dir,id)=>join(dir,'opportunities','reviews',idOf(id)+'.json');
const today=(now)=>new Date(now).toISOString().slice(0,10);
const payStatus = {'1':'sub-performing','2':'sub-performing','3':'non-performing','5':'non-performing'};
const refOf=(v)=>typeof v==='string'&&REF.test(v)?v:null;
const byOf=(by)=>{
  if(typeof by!=='string'||!by.trim()||by.length>120||/[\r\n]/.test(by))throw new Error('A principal reviewer is required.');
  return by.trim();
};
function evidenceOf(value,kinds) {
  return {
    sourceKind:kinds.includes(value?.sourceKind)?value.sourceKind:null,
    documentRef:refOf(value?.documentRef),
    asOf:validYmd(value?.asOf)?value.asOf:null,
  };
}
const complete=(e,day,earliest=null)=>!!(e.sourceKind&&e.documentRef&&e.asOf&&e.asOf<=day&&(!earliest||e.asOf>=earliest));
function inputOf(input={}) {
  return {
    criteria:Object.fromEntries(Object.entries(CRITERIA_KINDS).map(([key,kinds])=>[key,{
      decision:['fit','not-fit','unknown'].includes(input.criteria?.[key]?.decision)?input.criteria[key].decision:'unknown',
      ...evidenceOf(input.criteria?.[key],kinds),
    }])),
    loanReviewed:input.loanReviewed===true,
    lien:{position:['first','second','other'].includes(input.lien?.position)?input.lien.position:null,...evidenceOf(input.lien,LIEN_KINDS)},
    route:{accountId:typeof input.route?.accountId==='string'&&ACCOUNT_ID.test(input.route.accountId)?input.route.accountId:null,
      role:input.route?.role==='special-servicer'?'special-servicer':null,...evidenceOf(input.route,ROUTE_KINDS)},
    validThrough:validYmd(input.validThrough)?input.validThrough:null,
  };
}
function getRows(dir,id,rules,rubric) {
  const loans=readJson(join(dir,CMBS_LOANS_REL),null);
  const row=discoverOpportunities({loans,rules,rubric}).rows.find(r=>r.reviewId===idOf(id));
  if(!row)throw new Error('No matching stored CMBS opportunity.');
  return {row,loan:loans[row.id]};
}
function eligibleAccounts(dir,loan) {
  const wanted=norm(loan.specialServicer);
  if(!wanted||loan.specialServicerMatched!==true)return [];
  const rows=[];
  for(const file of listFiles(join(dir,'accounts'),'.json')) {
    const a=readJson(join(dir,'accounts',file),null);
    if(a?.id!==file.slice(0,-5)||!ACCOUNT_ID.test(a.id)||a.type!=='servicer')continue;
    if([a.name,...(Array.isArray(a.aliases)?a.aliases:[])].some(n=>norm(n)===wanted))rows.push(a);
  }
  return rows;
}
function matchingDeal(dir,row) {
  const d=readDeal(dir,row.reviewId);
  return d?.id===row.reviewId&&d?.startedFrom?.kind==='cmbs'&&d.startedFrom.rowId===row.id?d:null;
}
const documented=(f,day,earliest)=>['bank_tape','public_record','cmbs_filing'].includes(f?.source)&&validYmd(f.asOf)&&f.asOf<=day&&(!earliest||f.asOf>=earliest);
const dealStatus={late_30:'sub-performing',late_60:'sub-performing',late_90_plus:'non-performing',matured_nonperforming:'non-performing'};
function conflictingDeal(deal,input,loanFit,day) {
  if(!deal?.loan)return false;
  const d=deal.loan;
  return (documented(d.lien,day,input.lien.asOf)&&d.lien.value!=='first')||
    (documented(d.balance,day,loanFit.reportedAsOf)&&(!Number.isFinite(d.balance.value)||Math.abs(d.balance.value-loanFit.balanceUsd)>0.01))||
    (documented(d.paymentStatus,day,loanFit.reportedAsOf)&&dealStatus[d.paymentStatus.value]!==loanFit.status)||
    (!!d.holderKind&&d.holderKind!=='trust');
}
function currentBasis(row,loan,rules,rubric,account,deal) {
  const {retrievedAt,...source}=row.source;
  return digest({ row:{...row,source}, servicer:[loan.specialServicer,loan.specialServicerMatched],
    buybox:rules.buybox, rubric, linkedDeal:deal?{id:deal.id,updatedAt:deal.updatedAt??null,loan:deal.loan??null}:null, account:account?{id:account.id,name:account.name,aliases:account.aliases??[],type:account.type,institutionKey:account.institutionKey??null}:null });
}
function reviewToken(dir,row,loan,rules,rubric,accounts,history) {
  const deal=matchingDeal(dir,row);
  return digest([currentBasis(row,loan,rules,rubric,null,deal),...accounts.map(a=>currentBasis(row,loan,rules,rubric,a,deal)),history]);
}
function evaluate({dir,row,loan,input,rules,rubric,now,accounts,storedBasis=null,reviewedOn=today(now)}) {
  const day=today(now), reasons=[], add=(r)=>reasons.push(r), approved=rubricApproval(rubric);
  const source=row.source, reported=row.reportedLoan, date=reported.reportedAsOf;
  if(!approved.approved||approved.approvedOn>day)add('rubric-unapproved');
  if(!source.url||!source.retrievedAt||!date||date>day||source.retrievedAt.slice(0,10)>day||source.retrievedAt.slice(0,10)<date)add('filing-evidence-incomplete');
  else if(addDays(date,MAX_FILING_AGE_DAYS)<day)add('filing-evidence-stale');
  if(row.properties.length!==row.collateralCount||row.properties.some(p=>!rules.buybox.sectors.include.includes(p.sector)))add('collateral-scope-unresolved');
  for(const [k,e] of Object.entries(input.criteria))if(e.decision!=='fit'||!complete(e,day))add(`collateral-${k}-unresolved`);
  const loanFit={ balanceUsd:reported.outstandingBalanceUsd,status:payStatus[reported.paymentStatus?.code]??null,reportedAsOf:date };
  if(!input.loanReviewed)add('loan-review-missing');
  if(!Number.isFinite(rules.buybox.loanSize.minUsd)||!Number.isFinite(rules.buybox.loanSize.maxUsd)||rules.buybox.loanSize.minUsd<=0||rules.buybox.loanSize.maxUsd<rules.buybox.loanSize.minUsd||!Number.isFinite(loanFit.balanceUsd)||loanFit.balanceUsd<rules.buybox.loanSize.minUsd||loanFit.balanceUsd>rules.buybox.loanSize.maxUsd)add('loan-size-unresolved-or-outside-buybox');
  if(!loanFit.status||!rules.buybox.statuses.includes(loanFit.status))add('loan-status-unresolved-or-outside-buybox');
  if(row.properties.some(p=>p.reportedStatus?.code==='2'))add('reo-requires-property-review');
  if(rules.buybox.lien!=='first'||input.lien.position!=='first'||!complete(input.lien,day,date))add('current-first-lien-not-documented');
  const account=accounts.find(a=>a.id===input.route.accountId)??null;
  if(!account||accounts.length!==1||input.route.role!=='special-servicer'||reported.specialServicing!=='reported in special servicing'||!complete(input.route,day,date))add('institutional-route-unverified');
  const deal=matchingDeal(dir,row);
  if(conflictingDeal(deal,input,loanFit,day))add('linked-deal-conflicting-loan-evidence');
  const basis=currentBasis(row,loan,rules,rubric,account,deal);
  if(storedBasis!==null&&storedBasis!==basis)add('review-basis-changed');
  if(!input.validThrough||input.validThrough<day||reviewedOn>day)add('review-expired-or-undated');
  const latestAllowed=qualificationValidityThrough(reviewedOn,date);
  if(input.validThrough&&(!latestAllowed||input.validThrough>latestAllowed))add('review-validity-too-long');
  if(account) {
    const ctx=loadContext({dir,config:rules.config});
    const sent=ctx.touches.filter(t=>t.accountId===account.id&&t.type==='touch').length;
    const touch=touchFromAccount(account,{channel:'email',step:sent+1,date:day,sender:ctx.senders[0]?.id,
      text:row.properties.map(p=>p.name??'').join(' ')});
    const verdict=checkTouch(touch,ctx);
    const stops=verdict.errors.filter(e=>e.code.startsWith('SUPPRESSED_')||['KILL_SWITCH','SEQUENCE_STOPPED','OTHER_CONTACT_ACTIVE','EMAIL_BOUNCED'].includes(e.code));
    if(stops.length||suppressedBy({key:account.institutionKey??account.id,name:account.name,cert:String(account.institutionKey??'').split(':')[1]},ctx.suppression,{[account.institutionKey??account.id]:account.aliases??[]}))add('institutional-route-guard-blocked');
  }
  return {status:reasons.length?RESEARCH_LEAD:'qualified',reasons,
    accountId:reasons.length?null:account.id,loanFit,basis};
}
export function readQualification({dir,id,rules=loadRules(),rubric=loadCollateralRubric(),now=new Date()}) {
  const {row,loan}=getRows(dir,id,rules,rubric);
  const history=readJson(reviewPath(dir,id),null);
  const latest=history?.id===id&&history?.loanId===row.id&&Array.isArray(history.reviews)?history.reviews.at(-1):null;
  const record=latest&&typeof latest.by==='string'&&latest.by.trim()&&/^[a-f0-9]{64}$/.test(latest.basis??'')&&typeof latest.at==='string'&&validYmd(latest.at.slice(0,10))?latest:null;
  const accounts=eligibleAccounts(dir,loan);
  const input=inputOf(record?.input);
  const decision=evaluate({dir,row,loan,input,rules,rubric,accounts,now,storedBasis:record?.basis??null,reviewedOn:record?.at.slice(0,10)??today(now)});
  if(record?.status!=='qualified'&&decision.status==='qualified') {
    decision.status=RESEARCH_LEAD; decision.accountId=null; decision.reasons.push('explicit-new-review-required');
  }
  return {id,loanId:row.id,source:row.source,rubric:rubricApproval(rubric),input,
    reviewToken:reviewToken(dir,row,loan,rules,rubric,accounts,history),
    validityLimits:{maxReviewDays:MAX_REVIEW_DAYS,maxFilingAgeDays:MAX_FILING_AGE_DAYS,latestAllowed:qualificationValidityThrough(today(now),row.reportedLoan.reportedAsOf)},
    accounts:accounts.map(a=>({id:a.id,name:a.name})),decision,
    latestReview:record?{reviewedBy:record.by,reviewedAt:record.at,revision:history.reviews.length}:null,
    fields:QUALIFICATION_FIELDS,kinds:EVIDENCE_KINDS};
}
export function reviewOpportunity({dir,id,input,by,expectedToken=null,rules=loadRules(),rubric=loadCollateralRubric(),now=new Date()}) {
  const reviewer=byOf(by);
  const {row,loan}=getRows(dir,id,rules,rubric);
  const path=reviewPath(dir,id), previous=readJson(path,null);
  if(previous!==null&&(previous.id!==id||previous.loanId!==row.id||!Array.isArray(previous.reviews)))throw new Error('Stored review is unreadable. Nothing changed.');
  const accounts=eligibleAccounts(dir,loan);
  if(expectedToken!==null&&expectedToken!==reviewToken(dir,row,loan,rules,rubric,accounts,previous))throw new Error('Opportunity evidence changed; reload and review the updated sources.');
  const clean=inputOf(input);
  const result=evaluate({dir,row,loan,input:clean,rules,rubric,accounts,now});
  const review={by:reviewer,at:new Date(now).toISOString(),input:clean,basis:result.basis,loanReportedAsOf:result.loanFit.reportedAsOf,status:result.status,reasons:result.reasons};
  writeJson(path,{id,loanId:row.id,reviews:[...(previous?.reviews??[]),review]});
  audit(dir,{type:'opportunity_review',reviewId:id,status:result.status,unresolvedCount:result.reasons.length});
  return result;
}
