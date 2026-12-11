// Principal-only read-only analysis of stored deal records. The caller cannot supply
// an institutional route, a cash-flow output or a qualification decision.
import { join } from 'node:path';
import { readJson } from './store.mjs';
import { readDealForWrite,newDealId,applyPatch,writeDeal,SCHEMA } from './deals.mjs';
import { validYmd } from './dealfields.mjs';
import { loadUnderwriting,underwrite } from './underwrite.mjs';
import { loadRules } from './rules.mjs';
import { marketEvidenceFor,MARKET_EVIDENCE_REL } from './opportunities-market.mjs';
import { readQualification } from './opportunities-qualification.mjs';
import { readRecordedQualification } from './opportunities-recorded-qualification.mjs';
import { loanAliasConflict,IDENTITY_REL,readLoanIdentity } from './origination-identity.mjs';
import { opportunityQualificationLoads,recordedQualificationLoads } from './uow.mjs';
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
 if(!allowed(request,['schema','hurdle','assumptionsAsOf','cases','riskLimits'])||request.schema!==1||typeof request.hurdle!=='number'||!Number.isFinite(request.hurdle)||request.hurdle<0||request.hurdle>1||!Array.isArray(request.cases)||!request.cases.length||request.cases.length>50)throw new Error('Invalid or unsupported investment scenario package.');
 if(request.riskLimits!==undefined&&(!allowed(request.riskLimits,['maxNegativeNpvProbability','maxWorstNpvLossPerCapital','maxExpectedMonths'])||!['maxNegativeNpvProbability','maxWorstNpvLossPerCapital','maxExpectedMonths'].every(k=>typeof request.riskLimits[k]==='number'&&Number.isFinite(request.riskLimits[k]))||request.riskLimits.maxNegativeNpvProbability<0||request.riskLimits.maxNegativeNpvProbability>1||request.riskLimits.maxWorstNpvLossPerCapital<0||request.riskLimits.maxWorstNpvLossPerCapital>10||request.riskLimits.maxExpectedMonths<1||request.riskLimits.maxExpectedMonths>360))throw new Error('Invalid explicit comparison risk limits.');
 if(!current(request.assumptionsAsOf,day,30))throw new Error('A dated scenario package no older than 30 days is required.');
 for(const c of request.cases){
  if(!allowed(c,['id','kind','price','acquisitionCost','probabilities','market','stabilization','annualIncome'])||!ID.test(c.id??'')||(c.kind!==undefined&&c.kind!=='recorded'))throw new Error('Invalid or unsupported investment scenario fields.');
  if(c.market!==undefined&&(!allowed(c.market,['metric','unit','marketStartId','marketEndId','propertyStart','propertyEnd'])||![c.market.propertyStart,c.market.propertyEnd].every(o=>allowed(o,['value','start','end','sourceRef']))))throw new Error('Invalid or unsupported market observation fields.');
  if(c.annualIncome!==undefined&&!allowed(c.annualIncome,['value','start','end','sourceRef','assetRef']))throw new Error('Invalid or unsupported annual income fields.');
  if(c.stabilization!==undefined&&!allowed(c.stabilization,['targetAnnualNcf','exitCapRate','months','capitalCost','monthlyCarry','sellingCostRate']))throw new Error('Invalid or unsupported stabilization fields.');
 }
 if(new Set(request.cases.map(c=>c.id)).size!==request.cases.length)throw new Error('Duplicate or duplicated deal ID in scenario package.'.toLowerCase());
}
export function investmentBatchPaths({request,now=new Date()}){
 validateRequest(request,dayOf(now));
 return [...new Set([MARKET_EVIDENCE_REL,IDENTITY_REL,...request.cases.flatMap(c=>[...opportunityQualificationLoads(c.id),...(c.kind==='recorded'?recordedQualificationLoads(c.id):[])])])];
}
function routeFor({dir,deal,rules,now,rubric,kind}){
 if(kind==='recorded'){
  try{
   const q=readRecordedQualification({dir,id:deal.id,rules,now,...(rubric?{rubric}:{})});
   const identity=readLoanIdentity({dir,loanRef:q.loanId,now,config:rules.config});
   const g=identity.properties?.[0];
   if(q.type!=='bank-loan'||q.decision.status!=='qualified'||deal.startedFrom?.kind!=='county'||deal.startedFrom.rowId!==q.loanId||deal.id!==newDealId(q.loanId)||identity.status!=='verified'||identity.properties.length!==1||g.apns.length!==1||g.sector!==deal.property?.type||deal.property?.county?.value!==g.countyFips||deal.property?.metro!=='38060'||deal.loan?.holderKind!=='bank'||deal.loan?.balance?.value!==q.decision.loanFit?.balanceUsd||loanAliasConflict({dir,loanRef:q.loanId,now}))return {status:'research-lead',reason:'Current recorded loan, exact collateral or verified institutional route unresolved.'};
   return {status:'qualified',accountId:q.decision.accountId,loanId:q.loanId,assetRef:g.propertyRef};
  }catch{return {status:'research-lead',reason:'Current recorded qualification could not be established.'};}
 }
 if(deal.startedFrom?.kind!=='cmbs')return {status:'research-lead',reason:'No exact qualified loan-to-deal binding for this origin; use a verified recorded bank loan or CMBS review. REO remains a separate property disposition.'};
 const loanId=deal.startedFrom.rowId;
 try {
  const q=readQualification({dir,id:deal.id,rules,now,...(rubric?{rubric}:{})});
  const loan=readJson(join(dir,'sources','edgar','loans.json'),{})[loanId];
  if(q.loanId!==loanId||loan?.properties?.length!==1||loan.properties[0].sector!==deal.property?.type||loan.properties[0].metro?.cbsa!==deal.property?.metro||loanAliasConflict({dir,loanRef:loanId,now}))return {status:'research-lead',reason:'Exact single-collateral loan basis unresolved or duplicated.'};
  const d=q.decision;
  if(d.status!=='qualified'||!d.accountId||d.loanFit.balanceUsd!==deal.loan?.balance?.value)return {status:'research-lead',reason:'Current qualified route or exact outstanding balance not established.'};
  return {status:'qualified',accountId:d.accountId,loanId,assetRef:loanId};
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
  const recovery=recoveryComparison({exits:result.exits,probabilities:c.probabilities,hurdle:request.hurdle,price:c.price,acquisitionCost:c.acquisitionCost});
  const route=routeFor({dir,deal,rules,now,rubric,kind:c.kind});
  // A per-unit fallback or guessed/old operating figure may be useful for research,
  // but is not enough to rank a note acquisition route.
  const noi=deal.income?.noi,size=deal.property?.size;
  const annual=(a,b)=>validYmd(a)&&validYmd(b)&&a<=b&&age(a,b)>=359&&age(a,b)<=366&&current(b,day,365);
  const loan=deal.startedFrom?.kind==='cmbs'?readJson(join(dir,'sources','edgar','loans.json'),{})[deal.startedFrom.rowId]:null;
  const reported=loan?.properties?.length===1?loan.properties[0]?.reportedFinancials:null;
  const manual=c.annualIncome;
  const annualReported=noi?.source==='cmbs_filing'&&reported?.noiMethod!=='UW'&&['CREFC','PSA'].includes(reported?.noiMethod)&&reported.noiUsd===noi.value&&annual(reported.statementFrom,reported.statementTo);
  const annualAttested=['bank_tape','broker'].includes(noi?.source)&&manual?.value===noi.value&&route.status==='qualified'&&manual.assetRef===route.assetRef&&annual(manual.start,manual.end)&&manual.end===noi.asOf&&typeof manual.sourceRef==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(manual.sourceRef);
  const evidenceCurrent=(annualReported||annualAttested)&&current(noi.asOf,day,365)&&['bank_tape','broker','cmbs_filing','public_record'].includes(size?.source)&&current(size.asOf,day,365);
  const claim=deal.loan?.owed;
  const claimCurrent=!claim||claim.source==='bank_tape'&&current(claim.asOf,day,35)&&Number.isFinite(claim.value)&&claim.value>=deal.loan?.balance?.value;
  const costExplicit=typeof c.acquisitionCost==='number'&&Number.isFinite(c.acquisitionCost)&&c.acquisitionCost>=0;
  const provisional=result.provisional!==false||!base?.ok||base.method!=='income'||!evidenceCurrent||!costExplicit||!claimCurrent;
  return {id:c.id,loanId:route.loanId??null,hurdle:request.hurdle,sector:property.sector??null,metro:property.metro??null,
   valuation:base??null,position:result.position,market,stabilization,recovery,route,provisional,evidenceCurrent,costExplicit,claimCurrent,annualIncomeReference:annualAttested?{sourceRef:manual.sourceRef,assetRef:manual.assetRef,start:manual.start,end:manual.end}:null,annualIncomeBasis:annualReported?'reported-annual':annualAttested?'principal-attested-annual':'unresolved',
   underwritingInputs:result.inputs,underwritingAssumptions:result.assumptions,underwritingWarnings:result.warnings};
 });
 return {asOf:day,assumptionsAsOf:request.assumptionsAsOf,hurdle:request.hurdle,cases,comparison:rankInstitutionalOpportunities(cases,request.hurdle,request.riskLimits??null),caveat:'All scenarios are hypothetical. Principal review only. No change to accounts, scores, qualification, or outreach.'};
}

// Start a separate, principal-requested underwriting record for a current, verified
// single-parcel bank loan. No REO or portfolio is ever forced into a one-property model.
export function startRecordedInvestmentDeal({dir,id,by,rules=loadRules(),now=new Date(),rubric}){
 if(!ID.test(id??'')||typeof by!=='string'||!by.trim()||by.length>120||/[\r\n]/.test(by))throw new Error('A principal and exact recorded review ID are required.');
 const q=readRecordedQualification({dir,id,rules,now,...(rubric?{rubric}:{})});
 if(q.type!=='bank-loan'||q.decision.status!=='qualified'||id!==newDealId(q.loanId))throw new Error('A current qualified bank loan is required.');
 const identity=readLoanIdentity({dir,loanRef:q.loanId,now,config:rules.config}),g=identity.properties?.[0];
 if(identity.status!=='verified'||identity.properties.length!==1||g.apns.length!==1||loanAliasConflict({dir,loanRef:q.loanId,now}))throw new Error('An exact single-parcel loan identity is required.');
 const prior=readDealForWrite(dir,id);
 if(prior){if(prior.startedFrom?.kind!=='county'||prior.startedFrom.rowId!==q.loanId)throw new Error('The existing underwriting record has a different origin.');return {id,created:false};}
 const balance=q.input.facts.balance.find(f=>f.sourceKind==='bank_tape'&&f.value===q.decision.loanFit.balanceUsd);
 if(!balance)throw new Error('A verified bank-tape balance is required to start this underwriting record.');
 const stamp=now.toISOString(),loanRef=q.loanId;
 const empty={id,schema:SCHEMA,createdAt:stamp,createdBy:by,updatedAt:stamp,updatedBy:by,startedFrom:{kind:'county',rowId:loanRef},runCount:0,latest:null,property:{},loan:{},income:{},overrides:{},stage:'found',moves:[]};
 const deal=applyPatch(empty,{property:{type:g.sector,metro:'38060'},holderKind:'bank',sourced:{'property.county':{value:g.countyFips,source:'public_record',asOf:dayOf(now)},'loan.balance':{value:balance.value,source:'bank_tape',asOf:balance.asOf}}},{by,now:stamp});
 deal.loan.balance.rowId=loanRef;deal.property.county.rowId=loanRef;
 writeDeal(dir,deal,{stamp:{at:stamp,by}});
 return {id,created:true};
}
