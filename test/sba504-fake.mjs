// A fake data.sba.gov for the SBA 504 tests: the catalogue, robots.txt and the two 504 files, with INVENTED banks, borrowers, hotels and
// addresses only. No network. The files are built the way the real ones are: UTF-8, CRLF line ends, every field double-quoted, 39 columns.
import { COLUMNS } from '../src/sba504.mjs';

export const BASE = 'https://data.sba.gov';
export const NAMES = { old: (d) => `FOIA_504_FY1991_FY2009_asof_${d}.csv`, now: (d) => `FOIA_504_FY2010_Present_asof_${d}.csv` };
export const ROBOTS = 'User-agent: *\nDisallow: /profiles/\nDisallow: /dataset/search?\nSitemap: https://data.sba.gov/sitemap.xml\n';

// Invented banks for the match: two with the same name in the same city and state, so that name is ambiguous.
export const INSTITUTIONS = {
  101: { NAME: 'Example Hill Country Bank', CITY: 'Anytown', STALP: 'CO' },
  102: { NAME: 'Sample Desert Savings Bank', CITY: 'Sampleton', STALP: 'AZ' },
  201: { NAME: 'Sample Mesa Bank', CITY: 'Anytown', STALP: 'CO' },
  202: { NAME: 'Sample Mesa Bank', CITY: 'Anytown', STALP: 'CO' },
};

const BANK = { ThirdPartyLender_Name: 'Example Hill Country Bank', ThirdPartyLender_City: 'Anytown', ThirdPartyLender_State: 'CO' };
// One invented row; every field not given is filled in. The borrower is invented ("Zephyrine Holdings" and the like) so a leak is easy to spot.
export function row(over = {}) {
  return {
    AsOfDate: '2026-09-30', Program: '504', LocationID: '12345', BorrName: 'Zephyrine Holdings LLC', BorrStreet: '4417 Quillon Way', BorrCity: 'Anytown', BorrState: 'CO', BorrZip: '80000',
    CDC_Name: 'Example Development Company', CDC_Street: '1 Example Plaza', CDC_City: 'Anytown', CDC_State: 'CO', CDC_Zip: '80001', ...BANK,
    ThirdPartyDollars: '2500000.0', GrossApproval: '1500000.0', ApprovalDate: '2017-03-15', ApprovalFY: '2017', FirstDisbursementDate: '2017-06-01', ProcessingMethod: '504', TermInMonths: '240',
    NaicsCode: '721110', NaicsDescription: 'Hotels (except Casino Hotels) and Motels', FranchiseCode: '', FranchiseName: '', ProjectCounty: 'DENVER', ProjectState: 'CO', SBADistrictOffice: 'Example District',
    CongressionalDistrict: '1', BusinessType: 'CORPORATION', BusinessAge: 'Existing or more than 2 years old', LoanStatus: 'EXEMPT', PaidInFullDate: '', ChargeOffDate: '', GrossChargeOffAmount: '',
    JobsSupported: '12', CollateralInd: 'Y', ...over,
  };
}

// The rows of one quarter. Each is commented with what it tests.
export const ROWS_OLD = () => [
  row({ BorrName: 'Quillon Old Inns LLC', BorrStreet: '9 Old Road', ApprovalDate: '2004-05-01', ApprovalFY: '2004', LoanStatus: 'PIF', PaidInFullDate: '2019-01-15', ThirdPartyDollars: '1800000.0' }),   // old, paid off: not active
  row({ BorrName: 'Quillon Old Retail LLC', BorrStreet: '10 Old Road', ApprovalDate: '2005-05-01', ApprovalFY: '2005', NaicsCode: '445110', NaicsDescription: 'Supermarkets', ThirdPartyDollars: '2000000.0' }),   // not a hotel
];
export const ROWS_NOW = () => [
  row(),                                                                                                           // R1  Denver hotel, EXEMPT, $2.5M, Example Hill Country Bank: in the standing view
  row({ BorrName: 'Zephyrine Desert Lodging LLC', BorrStreet: '77 Mesa Drive', BorrCity: 'Sampleton', BorrState: 'AZ', BorrZip: '85001', ProjectCounty: 'MARICOPA', ProjectState: 'AZ', NaicsCode: '721191', NaicsDescription: 'Bed-and-Breakfast Inns',
    ThirdPartyDollars: '1200000.0', LoanStatus: 'COMMIT', ApprovalDate: '2022-08-10', ApprovalFY: '2022', FirstDisbursementDate: '', ThirdPartyLender_Name: 'Sample Desert Savings Bank', ThirdPartyLender_City: 'Sampleton', ThirdPartyLender_State: 'AZ' }),   // R2  COMMIT, a different bank
  row({ BorrName: 'Zephyrine Coastal Stays Inc', BorrStreet: '5 Quillon Beach Road', BorrCity: 'Exampleport', BorrState: 'CA', BorrZip: '90001', ProjectCounty: 'LOS ANGELES', ProjectState: 'CA', ThirdPartyDollars: '3000000.0', LoanStatus: 'PIF',
    PaidInFullDate: '2025-02-02', ApprovalDate: '2012-04-04', ApprovalFY: '2012' }),                              // R3  paid in full: only a status search finds it
  row({ BorrName: 'Zephyrine Texas Lodging LP', BorrStreet: '8 Quillon Pass', BorrCity: 'Exampleton', BorrState: 'TX', BorrZip: '78701', ProjectCounty: 'TRAVIS', ProjectState: 'TX', ThirdPartyDollars: '900000.0', ApprovalDate: '2018-01-09', ApprovalFY: '2018' }),   // R4  below $1M
  row({ BorrName: 'Zephyrine Plaza Retail LLC', BorrStreet: '3 Quillon Plaza', NaicsCode: '531120', NaicsDescription: 'Lessors of Nonresidential Buildings', ThirdPartyDollars: '2000000.0', ApprovalDate: '2019-02-02', ApprovalFY: '2019' }),   // R5  not a hotel
  row({ BorrName: 'Zephyrine Foothill Lodging LLC', BorrStreet: '12 Quillon Ridge', BorrCity: 'Boulder', ProjectCounty: 'BOULDER', ThirdPartyDollars: '2000000.0', ApprovalDate: '2019-03-03', ApprovalFY: '2019' }),   // R6  Colorado, but not in the Denver metro
  row({ BorrName: 'Zephyrine Strip Resorts LLC', BorrStreet: '1 Quillon Strip', BorrCity: 'Exampleport', BorrState: 'NV', BorrZip: '89101', ProjectCounty: 'CLARK', ProjectState: 'NV', ThirdPartyDollars: '30000000.0', ApprovalDate: '2016-06-06', ApprovalFY: '2016' }),   // R7  above $25M
  row({ BorrName: 'Zephyrine Harbor Inn LLC', BorrStreet: '2 Quillon Harbor', BorrCity: 'Exampleport', BorrState: 'CA', BorrZip: '92101', ProjectCounty: 'SAN DIEGO', ProjectState: 'CA', ThirdPartyDollars: '4000000.0', LoanStatus: 'CHGOFF',
    ChargeOffDate: '2021-05-01', GrossChargeOffAmount: '900000.0', ApprovalDate: '2014-07-07', ApprovalFY: '2014', ThirdPartyLender_Name: 'Sample Prairie Bank', ThirdPartyLender_City: 'Prairieville', ThirdPartyLender_State: 'KS' }),   // R8  charged off; the lender is no bank in the list
  row({ BorrName: 'Zephyrine Mesa Hotel LLC', BorrStreet: '6 Quillon Mesa', ThirdPartyDollars: '5000000.0', ApprovalDate: '2018-09-09', ApprovalFY: '2018', ThirdPartyLender_Name: 'Sample Mesa Bank', ThirdPartyLender_City: 'Anytown', ThirdPartyLender_State: 'CO' }),   // R9  two banks of that name: ambiguous
  row({ BorrName: 'Zephyrine Brand Inn LLC', BorrStreet: '14 Quillon Brand Way', ThirdPartyDollars: '1500000.0', ApprovalDate: '2016-10-10', ApprovalFY: '2016', FranchiseCode: 'EX1', FranchiseName: 'Example Inns' }),   // R10 a hotel brand
  row({ BorrName: 'Zephyrine Salt Flats Lodging LLC', BorrStreet: '4 Quillon Salt Road', BorrCity: 'Exampleton', BorrState: 'UT', BorrZip: '84101', ProjectCounty: 'SALT LAKE', ProjectState: 'UT', ThirdPartyDollars: '2000000.0', ApprovalDate: '2015-05-05', ApprovalFY: '2015' }),   // R11 outside the six metros: only a state search finds it
  row({ BorrName: 'Zephyrine Cañon “Rest” Lodging LLC', BorrStreet: '16 Quillon Café Row  ', ThirdPartyDollars: '2200000.0', ApprovalDate: '2020-11-11', ApprovalFY: '2021', CDC_Name: 'Example Dévelopment Company ' }),   // R12 UTF-8 text, a trailing space
];

// A quarter later: R1 paid off, R2 unchanged, R12 gone from the file, and one new hotel.
export const ROWS_NEXT = () => {
  const rows = ROWS_NOW().filter((r) => !r.BorrName.includes('Cañon'));
  rows[0] = { ...rows[0], LoanStatus: 'PIF', PaidInFullDate: '2026-11-20', AsOfDate: '2026-12-31' };
  return [...rows.map((r) => ({ ...r, AsOfDate: '2026-12-31' })), row({ BorrName: 'Zephyrine New Quarter Hotel LLC', BorrStreet: '99 Quillon Newtown', ThirdPartyDollars: '6000000.0', ApprovalDate: '2026-10-10', ApprovalFY: '2027', LoanStatus: 'COMMIT', AsOfDate: '2026-12-31' })];
};

const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
export function csv(rows, { columns = COLUMNS, eol = '\r\n' } = {}) {
  return `${columns.map(q).join(',')}${eol}${rows.map((r) => columns.map((c) => q(r[c])).join(',')).join(eol)}${eol}`;
}

// The catalogue as the site gives it: the 7(a) files and the 504 files, each with its title and downloadURL.
export function catalogue(asOfLong, ymd, { extra = [] } = {}) {
  const u = (n) => `${BASE}/sites/default/files/uploaded_resources/${n}`;
  return { '@type': 'dcat:Catalog', dataset: [
    { identifier: 'SOMETHING-ELSE', title: 'Another dataset', distribution: [{ title: 'FOIA - 504 (decoy)', format: 'csv', downloadURL: u('decoy.csv') }] },
    { identifier: 'SBA-OHA-2016-08-001', title: '7(a) & 504 FOIA', accrualPeriodicity: 'R/P3M', modified: '2026-04-28T18:42:49+00:00', license: 'https://www.usa.gov/publicdomain/label/1.0/',
      distribution: [
        { title: '7(a) and 504 FOIA Data Dictionary', format: 'xlsx', downloadURL: u('7a_504_foia_data_dictionary.xlsx') },
        { title: `FOIA - 504 (FY1991-FY2009) as of ${asOfLong}`, format: 'csv', mediaType: 'text/csv', downloadURL: u(NAMES.old(ymd)) },
        { title: `FOIA - 504 (FY2010-Present) as of ${asOfLong}`, format: 'csv', mediaType: 'text/csv', downloadURL: u(NAMES.now(ymd)) },
        { title: `FOIA - 7(a) (FY2020-Present) as of ${asOfLong}`, format: 'csv', mediaType: 'text/csv', downloadURL: u(`FOIA_7a_FY2020_Present_asof_${ymd}.csv`) },
        ...extra,
      ] },
  ] };
}

// The fake site. `quarters` is a list of { asOfLong, ymd, old: rows, now: rows }; the catalogue shows quarters[state.q]. Bytes are UTF-8.
export function fakeSba({ quarters, robots = ROBOTS, encoding = 'utf8' } = {}) {
  const state = { q: 0, calls: [], agents: [], failCatalogue: false };
  const body = (text) => (encoding === 'latin1' ? Buffer.from(text, 'latin1') : Buffer.from(text, 'utf8'));
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    state.calls.push(u.pathname);
    state.agents.push(init?.headers?.['user-agent'] ?? null);
    if (u.host !== 'data.sba.gov') return new Response('no', { status: 404 });
    const qd = quarters[state.q];
    if (u.pathname === '/robots.txt') return new Response(robots, { status: 200 });
    if (u.pathname === '/data.json') return state.failCatalogue ? new Response('down', { status: 503 }) : new Response(JSON.stringify(catalogue(qd.asOfLong, qd.ymd)), { status: 200, headers: { 'content-type': 'application/json' } });
    if (u.pathname.endsWith(NAMES.old(qd.ymd))) return new Response(body(csv(qd.old)), { status: 200 });
    if (u.pathname.endsWith(NAMES.now(qd.ymd))) return new Response(body(csv(qd.now, qd.columns ? { columns: qd.columns } : {})), { status: 200 });
    return new Response('not found', { status: 404 });
  };
  const downloads = () => state.calls.filter((p) => p.endsWith('.csv')).length;
  return { state, fetchImpl, downloads };
}

export const Q1 = () => ({ asOfLong: 'September 30, 2026', ymd: '260930', old: ROWS_OLD(), now: ROWS_NOW() });
export const Q2 = () => ({ asOfLong: 'December 31, 2026', ymd: '261231', old: ROWS_OLD().map((r) => ({ ...r, AsOfDate: '2026-12-31' })), now: ROWS_NEXT() });
