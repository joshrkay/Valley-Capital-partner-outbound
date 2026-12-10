// Property-first discovery, derived solely from the existing stored CMBS loan records.
// Principal-only research leads; never a score, verified holder, mortgage priority, or outreach authorization.
// A portfolio is one lead per loan, not one lead per collateral property. Re-running the
// projection does not write or mutate source documents. Subsequent review can use the stable loan id.
import { join } from 'node:path';
import { readJson } from './store.mjs';
import { loadRules } from './rules.mjs';
import { readMaricopa, readPinal } from './origination-assessor.mjs';
import { readRecordedDebt, readPinalRecordedDebt } from './origination-recorded-debt.mjs';
import { collateralFitGate, loadCollateralRubric, collateralReviewId } from './opportunities-collateral.mjs';
import { CODES } from './edgar-codes.mjs';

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

// Allowlist structured financial values; no raw statements, borrower or commentary.
const number = (v) => typeof v === 'number' && Number.isFinite(v) ? v : null;
const fraction = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1 ? v : null;
const noiMethod = (v) => ['CREFC', 'PSA', 'UW'].includes(v) ? v : null;
function propertyFinancials(p) {
  // Older snapshots preserved NOI and occupancy, but not dates or which DSCR
  // numerator was used. Do not coerce those values into a more specific basis.
  const legacy = p.reportedFinancials === undefined;
  const r = legacy ? { noiUsd: p.noi, physicalOccupancyFraction: p.occupancy } : (p.reportedFinancials ?? {});
  const s = p.securitizationFinancials ?? {};
  return {
    reportedFinancials: {
      noiUsd: number(r.noiUsd),
      statementFrom: date(r.statementFrom),
      statementTo: date(r.statementTo),
      noiMethod: noiMethod(r.noiMethod),
      physicalOccupancyFraction: fraction(r.physicalOccupancyFraction),
      occupancyAsOf: null,
      dscrNoi: number(r.dscrNoi),
      dscrNcf: number(r.dscrNcf),
      dscrUnspecifiedBasis: legacy ? number(p.dscr) : null,
    },
    securitizationFinancials: {
      noiUsd: number(s.noiUsd), statementAsOf: date(s.statementAsOf), noiMethod: noiMethod(s.noiMethod),
    },
    // No projected operating-statement field in this adapter.
    projectedFinancials: null,
  };
}

const nonnegative = (v) => number(v) !== null && v >= 0 ? v : null;
function reportedCode(table, obj) {
  const code = obj?.code;
  return typeof code === 'string' && Object.hasOwn(CODES[table], code) ? { code, label: CODES[table][code] } : null;
}
function reportedLoan(loan) {
  const reportedAsOf = date(loan.period);
  const historical = (v) => date(v) && reportedAsOf && v <= reportedAsOf ? v : null;
  const transfer = historical(loan.specialServicingSince);
  const returned = historical(loan.returnedToMasterOn);
  // The servicing dates are historical evidence only; no present-status guarantee.
  const specialServicing = returned && (!transfer || returned >= transfer) ? 'reported returned to master'
    : transfer ? 'reported in special servicing' : null;
  const workoutStrategies = new Map();
  for (const item of [...(Array.isArray(loan.workouts) ? loan.workouts : []), loan.workout]) {
    const decoded = reportedCode('workout', item);
    if (decoded) workoutStrategies.set(decoded.code, decoded);
  }
  return {
    reportedAsOf,
    originalPrincipalUsd: nonnegative(loan.originalBalance),
    outstandingBalanceUsd: nonnegative(loan.balance),
    originalMaturity: date(loan.maturity),
    modifiedMaturity: date(loan.postModificationMaturity),
    paymentStatus: reportedCode('paymentStatus', loan.paymentStatus),
    workoutStrategies: [...workoutStrategies.values()],
    specialServicingSince: transfer,
    returnedToMasterOn: returned,
    specialServicing,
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
      ...propertyFinancials(p),
      reportedStatus: reportedCode('propertyStatus', p.status),
      sector: label(p.sector), city: label(p.city), state: /^[A-Z]{2}$/.test(p.state ?? '') ? p.state : null,
      zip: typeof p.zip === 'string' && /^\d{5}$/.test(p.zip) ? p.zip : null,
      countyFips: countyFipsOf(p, rules),
      yearBuilt: Number.isInteger(p.yearBuilt)&&p.yearBuilt>=1800&&p.yearBuilt<=2100?p.yearBuilt:null,
      size: positiveSize(p.sector==='retail'?p.squareFeet:p.units),
    }));
    rows.push({
      id, status: RESEARCH_LEAD, properties, collateralCount: loan.properties.length,
      source: evidence(loan), reportedLoan: reportedLoan(loan), unknowns: [...UNKNOWN], collateralFit, reviewId: collateralReviewId({id}),
    });
  }
  rows.sort((a,b) => a.id.localeCompare(b.id));
  return { sourcePresent: true, rows };
}

export function readOpportunities(dir, options = {}) {
  const assessor=readMaricopa(dir), pinalAssessor=readPinal(dir);
  return { ...discoverOpportunities({ loans: readJson(join(dir, CMBS_LOANS_REL), null), ...options }), assessor, recordedDebt: readRecordedDebt(dir,{assessor}), pinalAssessor, pinalRecordedDebt:readPinalRecordedDebt(dir,{assessor:pinalAssessor}) };
}
