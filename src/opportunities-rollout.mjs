// Counts-only next-county readiness assessment. A hand-file pilot or completed
// four-week measurement is not a live-source authorization. Nothing writes, purchases or activates.
import { coveragePilotReport,rolloutPilotEvidence,pilotIdentityReportPaths,PILOT_REL } from './opportunities-pilot.mjs';
import { assessRolloutProof,readRolloutProofs,storeRolloutProof,storeRolloutDecision,proofDigest,normalizeRolloutProof,ROLLOUT_PROOF_REL } from './rollout-proof.mjs';
import { join } from 'node:path';
import { readJson,readJsonl,listFiles,exists } from './store.mjs';
import { loadCollateralRubric } from './opportunities-collateral.mjs';
import { loadRules } from './rules.mjs';
import { placeDecision } from './place.mjs';
import { MARICOPA_COUNTY,PINAL_COUNTY,MARICOPA_SNAPSHOT_REL,PINAL_SNAPSHOT_REL,readMaricopa,readPinal } from './origination-assessor.mjs';
import { RECORDED_DEBT_REL,PINAL_RECORDED_DEBT_REL,readRecordedDebt,readPinalRecordedDebt } from './origination-recorded-debt.mjs';

export const COUNTY_ROLLOUT_LOADS=Object.freeze([ROLLOUT_PROOF_REL,PILOT_REL,MARICOPA_SNAPSHOT_REL,RECORDED_DEBT_REL,PINAL_SNAPSHOT_REL,PINAL_RECORDED_DEBT_REL]);
const SECTORS=['hospitality','multifamily','retail'];
const ADAPTERS=Object.freeze({
  [MARICOPA_COUNTY]:{assessor:'maricopaOrigination',recorder:'maricopaRecordedDebt',readAssessor:readMaricopa,readDebt:readRecordedDebt},
  [PINAL_COUNTY]:{assessor:'pinalOrigination',recorder:'pinalRecordedDebt',readAssessor:readPinal,readDebt:readPinalRecordedDebt}
});
const sum=(xs)=>xs.reduce((a,b)=>a+b,0);
const positiveInt=x=>Number.isInteger(x)&&x>=0;
const canUse=(config,key)=>placeDecision(config,key,'Pending source decision.').allowed;
const pilotComplete=p=>p?.status==='complete'&&p.frame==='authorized'&&p.recorder==='authorized'&&p.sources?.public?.complete===true&&
  p.sources.public.weeksRecorded===4&&p.sources.public.weekly?.length===4&&p.sources.public.weekly.every(w=>w.status==='available');

// Weight the representative property-sector sample rates by independent frame size.
// Missing/zero denominators and unavailable frames are not invented. E never enters R.
function weighted(cells,groups,metric){
  if(!cells||!cells.length) return null;
  let n=0,v=0;
  for(const cell of cells){
    if(cell.frameN===0) continue;
    const g=groups.find(x=>x.sector===cell.sector),m=g?.metrics?.[metric];
    if(!g||g.count!==cell.sampleN||!m||m.withheld||m.coverage===null||!positiveInt(m.valid)||!positiveInt(m.applicable)||m.applicable<=0||m.valid>m.applicable)return null;
    n+=cell.frameN;v+=cell.frameN*m.valid/m.applicable;
  }
  return n?Number((v/n).toFixed(6)):null;
}
function qualifiedLoans(groups,stratum){
  const applicable=groups.filter(g=>g.stratum===stratum&&g.kind==='loan');
  if(!applicable.length||applicable.some(g=>!positiveInt(g.metrics?.qualifiedOpportunity?.valid))) return null;
  return sum(applicable.map(g=>g.metrics.qualifiedOpportunity.valid));
}
function countyMetrics(pilot,fips,identityCurrent=false){
  const cells=(pilot?.frameCounts??[]).filter(c=>c.county===fips&&SECTORS.includes(c.sector));
  const frame=cells.length===3&&new Set(cells.map(c=>c.sector)).size===3&&cells.every(c=>c.status==='authorized'&&positiveInt(c.frameN)&&positiveInt(c.sampleN)&&c.sampleN<=c.frameN)?cells:null;
  const groups=(pilot?.sources?.public?.groups??[]).filter(g=>g.county===fips);
  const r=groups.filter(g=>g.stratum==='R'&&g.kind==='property');
  const checked=sum(r.map(g=>positiveInt(g.routeAccuracy?.checked)?g.routeAccuracy.checked:0)),
    correct=sum(r.map(g=>positiveInt(g.routeAccuracy?.correct)?g.routeAccuracy.correct:0));
  return {eligibleFrameN:frame?sum(frame.map(c=>c.frameN)):null,representativeSampleN:frame?sum(frame.map(c=>c.sampleN)):null,
    parcelCoverage:weighted(frame,r,'parcelRecord'),debtCoverage:weighted(frame,r,'debtRecord'),verifiedRouteCoverage:weighted(frame,r,'currentRoute'),
    qualifiedPropertyYield:identityCurrent?weighted(frame,r,'qualifiedOpportunity'):null,propertyQualificationWithheld:identityCurrent?null:'property-to-loan-link-unverified',qualifiedLoanUnits:{R:qualifiedLoans(groups,'R'),E:qualifiedLoans(groups,'E')},
    routeAccuracy:{checked,correct,rate:checked?correct/checked:null},
    // The four-week report reports total costs across both counties; do not allocate
    // equally or divide by county leads to produce a misleading marginal rate.
    costPerIncrementalLeadUsd:null};
}
export function summarizeCountyRollout({pilot,rules=loadRules(),snapshots={},entries={},comparisons={},now=new Date().toISOString().slice(0,10),identityCurrent=false,contextDigest=null}){
  const complete=pilotComplete(pilot);
  const counties=rules.metros.metros.flatMap(m=>Object.entries(m.counties).map(([fips,name])=>{
    const metrics=countyMetrics(pilot,fips,identityCurrent===true||identityCurrent?.has?.(fips)),adapter=ADAPTERS[fips],s=snapshots[fips]??{},b=[];
    if(!adapter)b.push('county-adapter-not-built');
    if(!complete)b.push('four-week-pilot-not-complete');
    if(metrics.eligibleFrameN===null||metrics.parcelCoverage===null)b.push('eligible-property-coverage-unavailable');
    if(metrics.debtCoverage===null||metrics.verifiedRouteCoverage===null)b.push('debt-route-coverage-unavailable');
    if(metrics.qualifiedLoanUnits.R===null||!metrics.routeAccuracy.checked)b.push('verified-opportunity-yield-unavailable');
    if(metrics.qualifiedPropertyYield===null)b.push('property-qualification-linkage-unavailable');
    if(adapter){
      if(!canUse(rules.config,adapter.assessor))b.push('assessor-source-rights-pending');
      if(!canUse(rules.config,adapter.recorder))b.push('recorder-source-rights-pending');
      if(!s.assessor?.sourcePresent)b.push('assessor-pilot-file-unavailable');
      if(!s.debt?.sourcePresent||s.debt?.stale)b.push('recorder-pilot-file-unavailable-or-stale');
      if(s.unreadable)b.push('pilot-snapshot-unreadable');

    }
    if(!adapter)return {fips,name,state:m.state,metro:m.label,offlineAdapter:false,status:'blocked',blockers:b,...metrics};
    const entry=entries[fips],assessment=assessRolloutProof({county:fips,proof:entry?.proof,decision:entry?.decision,snapshots:s,pilot:comparisons[fips],now,externalBlockers:b,contextDigest});
    if(!entry){assessment.blockers.push('county-cost-allocation-unavailable','principal-rollout-decision-pending');}
    return {fips,name,state:m.state,metro:m.label,offlineAdapter:true,...metrics,...assessment};
  }));
  const ranked=counties.filter(c=>['ready','approved'].includes(c.status)).sort((a,b)=>a.costPerIncrementalLeadUsd-b.costPerIncrementalLeadUsd||a.fips.localeCompare(b.fips));
  return {status:ranked.some(c=>c.status==='approved')?'approved':ranked.length?'ready':'blocked',tentativeCounty:ranked[0]?.fips??PINAL_COUNTY,
    tentativeReason:ranked.length?'Measured cost per incremental distinct loan among comparable proof-ready counties; not a source activation.':'Desk candidate only: next adjacent Phoenix county with a published commercial recorder route and compatible reviewed APN form. No measured highest-yield claim.',
    rankingStatus:ranked.length?'measured-comparable':complete&&counties.some(c=>c.eligibleFrameN!==null&&c.debtCoverage!==null&&c.verifiedRouteCoverage!==null)?'cost-unallocated':'not-measured',
    pilotStatus:pilot?.status??'not-run',weeksRecorded:pilot?.sources?.public?.weeksRecorded??0,
    outages:(pilot?.sources?.public?.weekly??[]).filter(w=>w.status!=='available').length,
    combinedPublicCostUsd:pilot?.sources?.public?.costUsd??null,combinedResearchMinutes:pilot?.sources?.public?.researchMinutes??null,
    counties,activationAuthorized:false};
}
// First read only the base rollout evidence; when qualified observations exist,
 // re-read the same base plus the exact review/source contexts required by the pilot.
export function countyRolloutReportPaths({dir}){
  return [...new Set([...COUNTY_ROLLOUT_LOADS,...pilotIdentityReportPaths({dir})])];
}
export function countyRolloutContextDigest({dir,pilot,rules=loadRules()}){
  // Digest exact private corroboration, not just aggregate counts that might stay
  // unchanged after a new review. No raw references or account facts leave this function.
  const paths=pilotIdentityReportPaths({dir}).filter(p=>p!==PILOT_REL).sort();
  const context=Object.fromEntries(paths.map(p=>{
    const path=join(dir,p);
    if(p==='accounts/')return [p,listFiles(path,'.json').map(f=>[f,readJson(join(path,f),null)])];
    if(p==='KILL')return [p,exists(path)];
    if(p.endsWith('.jsonl'))return [p,readJsonl(path)];
    if(p.endsWith('.json'))return [p,readJson(path,null)];
    throw new Error('Unsupported private rollout context path.');
  }));
  return proofDigest({pilot,config:rules.config,buybox:rules.buybox,rubric:loadCollateralRubric(),context});
}
export function countyRolloutReport({dir,rules=loadRules(),now=new Date().toISOString().slice(0,10)}){
  const pilot=coveragePilotReport({dir,config:rules.config,...(now?{now}:{})});
  const snapshots={};
  for(const [k,a] of Object.entries(ADAPTERS)){
    try {const assessor=a.readAssessor(dir);snapshots[k]={assessor,debt:a.readDebt(dir,{assessor})};}
    catch {snapshots[k]={unreadable:true};}
  }
  const entries=readRolloutProofs(dir).entries,comparisons={};
  for(const fips of Object.keys(ADAPTERS))if(entries[fips])comparisons[fips]=rolloutPilotEvidence({dir,source:entries[fips].proof.source,now,config:rules.config});
  // A reviewed identity projection must explicitly mark property qualification as verified.
  const propertyGroups=(pilot.sources?.public?.groups??[]).filter(g=>g.kind==='property'&&g.stratum==='R');
  const identityCurrent=new Set(Object.keys(ADAPTERS).filter(fips=>{const groups=propertyGroups.filter(g=>g.county===fips);return groups.length>0&&groups.every(g=>g.metrics?.qualifiedOpportunity?.identityVerified===true);}));
  return summarizeCountyRollout({pilot,rules,snapshots,entries,comparisons,now,identityCurrent,contextDigest:countyRolloutContextDigest({dir,pilot,rules})});
}

export function recordRolloutProof({dir,input,by,now=new Date().toISOString().slice(0,10)}){
 if(!Object.hasOwn(ADAPTERS,input?.county)||typeof by!=='string'||!by.trim()||by.length>120||typeof input.source!=='string'||!/^[-a-zA-Z0-9:_]{1,128}$/.test(input.source)||input.source==='public'||!input.sources||!input.cost)throw new Error('Invalid private county proof.');
 const proof={county:input.county,source:input.source,sources:input.sources,cost:input.cost,recordedBy:by,recordedOn:now};
 return storeRolloutProof(dir,normalizeRolloutProof(proof));
}
export function approveCountyRollout({dir,county,by,proof,assessment,rules=loadRules(),now=new Date().toISOString().slice(0,10)}){
 const row=countyRolloutReport({dir,rules,now}).counties.find(c=>c.fips===county);
 if(row?.status!=='ready'||typeof by!=='string'||!by.trim()||by.length>120||row.proofDigest!==proof||row.assessmentDigest!==assessment)throw new Error('Exact current ready proof and principal decision are required.');
 return storeRolloutDecision(dir,{county,by,on:now,proofDigest:proof,assessmentDigest:assessment});
}
