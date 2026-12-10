// Property-first discovery, derived solely from the existing stored CMBS loan records.
// Principal-only research leads; never a score, verified holder, mortgage priority, or outreach authorization.
// A portfolio is one lead per loan, not one lead per collateral property. Re-running the
// projection does not write or mutate source documents. Subsequent review can use the stable loan id.
import { join } from 'node:path';
import { readJson } from './store.mjs';
import { loadRules } from './rules.mjs';
import { readMaricopa } from './origination-assessor.mjs';
import { readRecordedDebt } from './origination-recorded-debt.mjs';
import { collateralFitGate, loadCollateralRubric, collateralReviewId } from './opportunities-collateral.mjs';

export const CMBS_LOANS_REL = 'sources/edgar/loans.json';
export const RESEARCH_LEAD = 'research-lead';
const UNKNOWN = Object.freeze(['collateral fit', 'loan fit', 'lien position', 'loan status', 'institutional route']);
const date = (x) => {
  if (typeof x !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(x)) return null;
  const t = new Date(x);
  return Number.isFinite(t.getTime()) && t.toISOString().slice(0,10) === x ? x : null;
};
const retrieved = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(s) && date(s.slice(0,10)) && Number.isFinite(Date.parse(s)) ? s : null;
const label = (s) => typeof s === 'string' && s.length <= 120 && /^[\p{L}\p{N}][\p{L}\p{N} .,'’()&/-]*$/u.test(s) ? s : null;
const cikOf = (s) => /^\d{1,10}$/.test(String(s ?? '')) && Number(s) > 0 ? String(Number(s)) : null;
const rowId = (loan) => {
  const cik = cikOf(loan?.cik);
  const asset = typeof loan?.assetNumber === 'string' ? loan.assetNumber : null;
  if (!cik || !asset || !/^[A-Za-z0-9_-]{1,100}$/.test(asset)) return null;
  return loan.key === `cmbs:${loan.cik}:${asset}` ? loan.key : null;
};
const positiveSize = (v) => Number.isFinite(v) && v > 0 ? v : null;
const countyFipsOf = (p, rules) => {
  const m=rules.metros.metros.find(m=>m.cbsa===p.metro?.cbsa && m.state===p.state);
  const normalize=(v)=>String(v??'').trim().toLowerCase().replace(/ county$/, '');
  const matches=Object.entries(m?.counties??{}).filter(([,name])=>normalize(name)===normalize(p.county));
  return matches.length===1?matches[0][0]:null;
};
function evidence(loan) {
  const src = loan._source;
  const match = src?.source === 'edgar' && /^ABS-EE (\d{10}-\d{2}-\d{6})(?: ([A-Za-z0-9][A-Za-z0-9_.-]{0,150}))?$/.exec(String(src?.endpoint ?? ''));
  return {
    kind: 'cmbs_filing',
    recordId: rowId(loan), period: date(loan.period), retrievedAt: retrieved(src?.fetchedAt),
    document: match ? match[0] : null,
    url: match ? `https://www.sec.gov/Archives/edgar/data/${cikOf(loan.cik)}/${match[1].replace(/-/g, '')}/${match[2] ?? ''}` : null,
  };
}

export function discoverOpportunities({ loans, rules = loadRules(), rubric = loadCollateralRubric() }) {
  const targetMetros = new Set(rules.buybox.metros);
  const metros = new Map(rules.metros.metros.filter((m) => targetMetros.has(m.cbsa)).map((m) => [m.cbsa, m.label]));
  const sectors = new Set(rules.buybox.sectors.include);
  if (loans === null || loans === undefined) return { sourcePresent: false, rows: [] };
  if (typeof loans !== 'object' || Array.isArray(loans)) throw new Error('Stored CMBS loans are unreadable.');
  const rows = [];
  const collateralFit = collateralFitGate(rubric);
  // Map keys are the EDGAR adapter's unique loan identifiers. A duplicate alias or malformed record is not another loan.
  for (const [key, loan] of Object.entries(loans)) {
    const id = rowId(loan);
    if (!id || id !== key || loan.assetLevel !== true || loan.paidOff === true || !Array.isArray(loan.properties)) continue;
    const props = loan.properties.filter((p) => p && metros.has(p.metro?.cbsa) &&
      (sectors.has(p.sector) || (typeof p.sector === 'string' && p.sector.startsWith('mixed'))));
    if (!props.length) continue;
    const properties = props.map((p) => ({
      name: label(p.name), metro: p.metro.cbsa, metroLabel: metros.get(p.metro.cbsa),
      sector: label(p.sector), city: label(p.city), state: /^[A-Z]{2}$/.test(p.state ?? '') ? p.state : null,
      zip: typeof p.zip === 'string' && /^\d{5}$/.test(p.zip) ? p.zip : null,
      countyFips: countyFipsOf(p, rules),
      yearBuilt: Number.isInteger(p.yearBuilt)&&p.yearBuilt>=1800&&p.yearBuilt<=2100?p.yearBuilt:null,
      size: positiveSize(p.sector==='retail'?p.squareFeet:p.units),
    }));
    rows.push({
      id, status: RESEARCH_LEAD, properties, collateralCount: loan.properties.length,
      source: evidence(loan), unknowns: [...UNKNOWN], collateralFit, reviewId: collateralReviewId({id}),
    });
  }
  rows.sort((a,b) => a.id.localeCompare(b.id));
  return { sourcePresent: true, rows };
}

export function readOpportunities(dir, options = {}) {
  const assessor=readMaricopa(dir);
  return { ...discoverOpportunities({ loans: readJson(join(dir, CMBS_LOANS_REL), null), ...options }), assessor, recordedDebt: readRecordedDebt(dir,{assessor}) };
}
