// Principal-only read-only analysis of stored deal records. The caller cannot supply
// an institutional route, a cash-flow output or a qualification decision.
import { join } from 'node:path';
import { readJson } from './store.mjs';
import { readDealForWrite } from './deals.mjs';
import { validYmd } from './dealfields.mjs';
import { loadUnderwriting,underwrite } from './underwrite.mjs';
import { loadRules } from './rules.mjs';
import { marketEvidenceFor,MARKET_EVIDENCE_REL } from './opportunities-market.mjs';
import { readQualification } from './opportunities-qualification.mjs';
import { loanAliasConflict,IDENTITY_REL } from './origination-identity.mjs';
import { opportunityQualificationLoads } from './uow.mjs';
import { marketRelative,stabilizationCase,recoveryComparison,rankInstitutionalOpportunities } from './investment-analysis.mjs';

const ID=/^deal-[a-f0-9]{10}$/;
const valid=(x)=>x&&typeof x==='object'&&!Array.isArray(x);
const allowed=(x,keys)=>valid(x)&&Object.keys(x).every(k=>keys.includes(k));
const dayOf=now=>now.toISOString().slice(0,10);
const age=(d,now)=>(Date.parse(now)-Date.parse(d))/86400000;
const current=(d,now,days)=>validYmd(d)&&age(d,now)>=0&&age(d,now)<=days;
const types={hospitality:'hospitality',multifamily:'multifamily',retail:'retail'};
const unavailable=reason=>({ok:false,reason});
function validateRequest(request,day){
 if(!allowed(request,['schema','hurdle','assumptionsAsOf','cases'])||request.schema!==1||typeof request.hurdle!=='number'||!Number.isFinite(request.hurdle)||request.hurdle<0||request.hurdle>1||!Array.isArray(request.cases)||!request.cases.length||request.cases.length>50)throw new Error('Invalid or unsupported investment scenario package.');
 if(!current(request.assumptionsAsOf,day,30))throw new Error('A dated scenario package no older than 30 days is required.');
 for(const c of request.cases){
  if(!allowed(c,['id','price','probabilities','market','stabilization'])||!ID.test(c.id??''))throw new Error('Invalid or unsupported investment scenario fields.');
  if(c.market!==undefined&&(!allowed(c.market,['metric','unit','marketStartId','marketEndId','propertyStart','propertyEnd'])||![c.market.propertyStart,c.market.propertyEnd].every(o=>allowed(o,['value','start','end','sourceRef']))))throw new Error('Invalid or unsupported market observation fields.');
  if(c.stabilization!==undefined&&!allowed(c.stabilization,['targetAnnualNcf','exitCapRate','months','capitalCost','monthlyCarry','sellingCostRate']))throw new Error('Invalid or unsupported stabilization fields.');
 }
 if(new Set(request.cases.map(c=>c.id)).size!==request.cases.length)throw new Error('Duplicate or duplicated deal ID in scenario package.'.toLowerCase());
}
export function investmentBatchPaths({request,now=new Date()}){
 validateRequest(request,dayOf(now));
 return [...new Set([MARKET_EVIDENCE_REL,IDENTITY_REL,...request.cases.flatMap(c=>opportunityQualificationLoads(c.id))])];
}
function routeFor({dir,deal,rules,now,rubric}){
 if(deal.startedFrom?.kind!=='cmbs')return {status:'research-lead',reason:'No exact qualified loan-to-deal binding for this origin; recorded and REO analysis is research-only.'};
 const loanId=deal.startedFrom.rowId;
 try {
  const q=readQualification({dir,id:deal.id,rules,now,...(rubric?{rubric}:{})});
  const loan=readJson(join(dir,'sources','edgar','loans.json'),{})[loanId];
  if(q.loanId!==loanId||loan?.properties?.length!==1||loanAliasConflict({dir,loanRef:loanId,now}))return {status:'research-lead',reason:'Exact single-collateral loan basis unresolved or duplicated.'};
  const d=q.decision;
  if(d.status!=='qualified'||!d.accountId||d.loanFit.balanceUsd!==deal.loan?.balance?.value)return {status:'research-lead',reason:'Current qualified route or exact outstanding balance not established.'};
  return {status:'qualified',accountId:d.accountId,loanId};
 }catch{return {status:'research-lead',reason:'Current qualification could not be established.'};}
}
export function analyzeInvestmentBatch({dir,request,rules=loadRules(),underwriting=loadUnderwriting(),now=new Date(),rubric}){
 const day=dayOf(now);validateRequest(request,day);
 const stored=readJson(join(dir,MARKET_EVIDENCE_REL),null);
 const cases=request.cases.map(c=>{
  const deal=readDealForWrite(dir,c.id);
  if(!deal)return {id:c.id,provisional:true,route:{status:'research-lead'},recovery:unavailable('Deal unavailable.'),hurdle:request.hurdle};
  const result=underwrite({deal,rules:underwriting,now:day});
  const base=result.values?.baseValue;
  const property={metro:deal.property?.metro,sector:types[deal.property?.type],zip:deal.property?.zip?.value,countyFips:deal.property?.county?.value};
  let market=unavailable('No comparable dated market and property pair selected.');
  if(c.market)try{
   const records=marketEvidenceFor({row:{properties:[property]},stored,now:day,rules}).properties[0].benchmarks;
   market=marketRelative({property,records,input:c.market,now:day});
  }catch{market=unavailable('Approved market benchmark series could not be validated.');}
  const stabilization=c.stabilization?stabilizationCase({asIsValue:base?.ok?base.base:null,assumptions:c.stabilization,hurdle:request.hurdle}):unavailable('No explicit stabilization assumptions.');
  const recovery=recoveryComparison({exits:result.exits,probabilities:c.probabilities,hurdle:request.hurdle,price:c.price});
  const route=routeFor({dir,deal,rules,now,rubric});
  // A per-unit fallback or guessed/old operating figure may be useful for research,
  // but is not enough to rank a note acquisition route.
  const noi=deal.income?.noi,size=deal.property?.size;
  const evidenceCurrent=['bank_tape','broker','cmbs_filing'].includes(noi?.source)&&current(noi.asOf,day,365)&&['bank_tape','broker','cmbs_filing','public_record'].includes(size?.source)&&current(size.asOf,day,365);
  const provisional=result.provisional!==false||!base?.ok||base.method!=='income'||!evidenceCurrent;
  return {id:c.id,loanId:route.loanId??null,hurdle:request.hurdle,sector:property.sector??null,metro:property.metro??null,
   valuation:base??null,position:result.position,market,stabilization,recovery,route,provisional,evidenceCurrent,
   underwritingInputs:result.inputs,underwritingAssumptions:result.assumptions,underwritingWarnings:result.warnings};
 });
 return {asOf:day,assumptionsAsOf:request.assumptionsAsOf,hurdle:request.hurdle,cases,comparison:rankInstitutionalOpportunities(cases,request.hurdle),caveat:'All scenarios are hypothetical. Principal review only. No change to accounts, scores, qualification, or outreach.'};
}
