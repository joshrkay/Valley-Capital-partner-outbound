// Counts-only next-county readiness assessment. A hand-file pilot or completed
// four-week measurement is not a live-source authorization. Nothing writes, purchases or activates.
import { coveragePilotReport,PILOT_REL } from './opportunities-pilot.mjs';
import { loadRules } from './rules.mjs';
import { placeDecision } from './place.mjs';
import { MARICOPA_COUNTY,PINAL_COUNTY,MARICOPA_SNAPSHOT_REL,PINAL_SNAPSHOT_REL,readMaricopa,readPinal } from './origination-assessor.mjs';
import { RECORDED_DEBT_REL,PINAL_RECORDED_DEBT_REL,readRecordedDebt,readPinalRecordedDebt } from './origination-recorded-debt.mjs';

export const COUNTY_ROLLOUT_LOADS=Object.freeze([PILOT_REL,MARICOPA_SNAPSHOT_REL,RECORDED_DEBT_REL,PINAL_SNAPSHOT_REL,PINAL_RECORDED_DEBT_REL]);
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
    if(!g||g.count!==cell.sampleN||!m||!positiveInt(m.valid)||!positiveInt(m.applicable)||m.applicable<=0||m.valid>m.applicable)return null;
    n+=cell.frameN;v+=cell.frameN*m.valid/m.applicable;
  }
  return n?Number((v/n).toFixed(6)):null;
}
function qualifiedLoans(groups,stratum){
  const applicable=groups.filter(g=>g.stratum===stratum&&g.kind==='loan');
  if(!applicable.length||applicable.some(g=>!positiveInt(g.metrics?.qualifiedOpportunity?.valid))) return null;
  return sum(applicable.map(g=>g.metrics.qualifiedOpportunity.valid));
}
function countyMetrics(pilot,fips){
  const cells=(pilot?.frameCounts??[]).filter(c=>c.county===fips&&SECTORS.includes(c.sector));
  const frame=cells.length===3&&new Set(cells.map(c=>c.sector)).size===3&&cells.every(c=>c.status==='authorized'&&positiveInt(c.frameN)&&positiveInt(c.sampleN)&&c.sampleN<=c.frameN)?cells:null;
  const groups=(pilot?.sources?.public?.groups??[]).filter(g=>g.county===fips);
  const r=groups.filter(g=>g.stratum==='R'&&g.kind==='property');
  const checked=sum(r.map(g=>positiveInt(g.routeAccuracy?.checked)?g.routeAccuracy.checked:0)),
    correct=sum(r.map(g=>positiveInt(g.routeAccuracy?.correct)?g.routeAccuracy.correct:0));
  return {eligibleFrameN:frame?sum(frame.map(c=>c.frameN)):null,representativeSampleN:frame?sum(frame.map(c=>c.sampleN)):null,
    parcelCoverage:weighted(frame,r,'parcelRecord'),debtCoverage:weighted(frame,r,'debtRecord'),verifiedRouteCoverage:weighted(frame,r,'currentRoute'),
    qualifiedPropertyYield:null,propertyQualificationWithheld:'property-to-loan-link-unverified',qualifiedLoanUnits:{R:qualifiedLoans(groups,'R'),E:qualifiedLoans(groups,'E')},
    routeAccuracy:{checked,correct,rate:checked?correct/checked:null},
    // The four-week report reports total costs across both counties; do not allocate
    // equally or divide by county leads to produce a misleading marginal rate.
    costPerIncrementalLeadUsd:null};
}
export function summarizeCountyRollout({pilot,rules=loadRules(),snapshots={}}){
  const complete=pilotComplete(pilot);
  const counties=rules.metros.metros.flatMap(m=>Object.entries(m.counties).map(([fips,name])=>{
    const metrics=countyMetrics(pilot,fips),adapter=ADAPTERS[fips],s=snapshots[fips]??{},b=[];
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
      // Both existing adapters are offline only and cannot establish live evidence.
      b.push('live-assessor-verification-pending','live-recorder-verification-pending');
    }
    b.push('county-cost-allocation-unavailable','principal-rollout-decision-pending');
    return {fips,name,state:m.state,metro:m.label,offlineAdapter:!!adapter,blockers:b,...metrics};
  }));
  return {status:'blocked',tentativeCounty:PINAL_COUNTY,
    tentativeReason:'Desk candidate only: next adjacent Phoenix county with a published commercial recorder route and compatible reviewed APN form. No measured highest-yield claim.',
    rankingStatus:complete&&counties.some(c=>c.eligibleFrameN!==null&&c.debtCoverage!==null&&c.verifiedRouteCoverage!==null)?'cost-unallocated':'not-measured',
    pilotStatus:pilot?.status??'not-run',weeksRecorded:pilot?.sources?.public?.weeksRecorded??0,
    outages:(pilot?.sources?.public?.weekly??[]).filter(w=>w.status!=='available').length,
    combinedPublicCostUsd:pilot?.sources?.public?.costUsd??null,combinedResearchMinutes:pilot?.sources?.public?.researchMinutes??null,
    counties,activationAuthorized:false};
}
export function countyRolloutReport({dir,rules=loadRules(),now}){
  const pilot=coveragePilotReport({dir,...(now?{now}:{})});
  const snapshots={};
  for(const [k,a] of Object.entries(ADAPTERS)){
    try {const assessor=a.readAssessor(dir);snapshots[k]={assessor,debt:a.readDebt(dir,{assessor})};}
    catch {snapshots[k]={unreadable:true};}
  }
  return summarizeCountyRollout({pilot,rules,snapshots});
}
