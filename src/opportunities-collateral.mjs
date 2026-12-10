// Independent collateral review. The selected opportunity may read one matching deal's
// allow-listed evidence and separately stored aggregate area facts, never its loan terms,
// grade, notes, outreach account, or borrower. No external requests or writes.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO } from './paths.mjs';
import { newDealId } from './deals.mjs';
import { getPath, validYmd, SOURCES } from './dealfields.mjs';
import { dealLoads, dealAreaLoads } from './uow.mjs';
import { areaFor, loadAreaRules, CAVEAT, NOTICE } from './area.mjs';
import { loadRules } from './rules.mjs';
import { MARKET_EVIDENCE_REL, marketEvidenceFor } from './opportunities-market.mjs';

export const loadCollateralRubric = (root = REPO) => JSON.parse(readFileSync(join(root, 'origination-rubric.json'), 'utf8'));
const CRITERIA = ['location','property','liquidity','economics'];
export function rubricApproval(rubric) {
  const criteria=Array.isArray(rubric?.criteria) && rubric.criteria.map(c=>c?.id).join(',') === CRITERIA.join(',') ?
    rubric.criteria.map(c=>({id:c.id,label:typeof c.label==='string'?c.label:'',guidance:typeof c.guidance==='string'?c.guidance:''})) : [];
  const a = rubric?.approval;
  const approved = criteria.length===CRITERIA.length && criteria.every(c=>c.label&&c.guidance) &&
    typeof rubric.version==='string' && !!rubric.version && a?.version===rubric.version &&
    typeof a.by==='string' && !!a.by.trim() && validYmd(a.on);
  return { approved:!!approved, version:rubric?.version??null, approvedOn:approved ? a.on : null, criteria };
}
export function collateralFitGate(rubric = loadCollateralRubric()) {
  const approval=rubricApproval(rubric);
  return { rubric:approval, status:approval.approved?'needs-principal-review':'awaiting-rubric-approval' };
}
export const collateralReviewId=(row)=>newDealId(row.id);

const FACTS = [
 ['property.size','Property size'],['property.yearBuilt','Year built'],
 ['income.occupancy','Property occupancy'],['income.noi','Reported or estimated NOI (check period)'],
 ['income.revpar','RevPAR'],['income.assessorValue','Assessed value'],['income.cmbsValuation','CMBS reported valuation'],
];
function selectedFacts(deal) {
  return FACTS.map(([field,label])=>{
    const s=getPath(deal,field), ok=typeof s?.value==='number' && Number.isFinite(s.value) && Object.hasOwn(SOURCES,s.source) && validYmd(s.asOf);
    return {field,label,value:ok?s.value:null,source:ok?s.source:null,asOf:ok?s.asOf:null};
  });
}
export async function collateralReview({row,load,rules=loadRules(),now=new Date().toISOString().slice(0,10)}) {
  const id=collateralReviewId(row), path=dealLoads(id)[0];
  let deal=null, dealUnavailable=false;
  try {
    const snap=await load([path]), stored=snap.docs?.[path];
    // Even with a matching hashed file ID, source identity is checked; no fuzzy matches.
    if(stored?.id===id && stored.startedFrom?.kind==='cmbs' && stored.startedFrom.rowId===row.id) deal=stored;
  } catch {dealUnavailable=true;}
  // An existing deal start copies a single property. It is not representative of a portfolio.
  const single=row.collateralCount===1;
  const facts=selectedFacts(single?deal:null);
  const p=single?row.properties[0]:null;
  const geo=(s)=>typeof s==='string' && /^\d{5}$/.test(s)?s:null;
  const sourcedGeo=(s)=>Object.hasOwn(SOURCES,s?.source)&&validYmd(s?.asOf)?geo(s.value):null;
  const zip=single ? sourcedGeo(deal?.property?.zip) ?? geo(p?.zip) : null;
  const county=single ? sourcedGeo(deal?.property?.county) ?? geo(p?.countyFips) : null;
  let area=null, areaUnavailable=false;
  if(single&&(zip||county)) {
    try {
      const {docs}=await load(dealAreaLoads({zip,county}));
      const a=areaFor({zip,county},path=>docs?.[path]??null,loadAreaRules(),rules.metros,{now});
      if(a) area={facts:a.facts, measures:a.measures, vintages:a.vintages, warnings:a.warnings, stale:a.stale,
        refreshing:a.refreshing, zip:a.zip.zip, county:a.county.fips, notice:NOTICE,caveat:CAVEAT};
    } catch {areaUnavailable=true;}
  }
  let benchmarks=null,marketEvidenceUnavailable=false;
  try {
    const {docs}=await load([MARKET_EVIDENCE_REL]);
    const resolvedRow=single?{...row,properties:[{
      ...p,
      zip:p.zip&&zip&&p.zip!==zip?null:zip,
      countyFips:p.countyFips&&county&&p.countyFips!==county?null:county,
    }]}:row;
    benchmarks=marketEvidenceFor({row:resolvedRow,stored:docs?.[MARKET_EVIDENCE_REL]??null,rules,now});
  } catch {marketEvidenceUnavailable=true;}
  const hasSales=benchmarks?.properties.some(p=>p.benchmarks.some(b=>b.metric==='closed_sales'&&b.status==='current'));
  return {
    id:row.id,fit:row.collateralFit??collateralFitGate(),linkedDealId:deal?.id??null,
    dealUnavailable,areaUnavailable,properties:row.properties, portfolio:!single,
    location:{zip,county}, propertyFacts:facts.filter(x=>x.field.startsWith('property.')),
    economics:facts.filter(x=>x.field.startsWith('income.')),
    marketLiquidity:hasSales?{status:'needs-principal-review',reason:'Published aggregate sales counts are available; liquidity remains a principal decision.'}:
      {status:'unknown',reason:'No current dated local commercial transaction evidence is supplied by this review; Census area facts are context only.'},
    area,benchmarks,marketEvidenceUnavailable,
  };
}
