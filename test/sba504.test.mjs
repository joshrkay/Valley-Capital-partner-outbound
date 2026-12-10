// SBA 504 first mortgages (src/sba504.mjs): the file's reading, the stable id, the one search with its filters, the quarter's change, the
// index and the saved search. No network. Every name, borrower and address is invented (test/sba504-fake.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { makeDir, put, loadJson } from './kit.mjs';
import { readJson, readJsonl } from '../src/store.mjs';
import {
  sba504Rules, validateSba504Config, readTable, decodeFile, tidy, loanId, loanKey, parseFilters, resolveFilters, describeFilters, searchTables, createSearch, diffLoans, writeLoanDiff,
  buildSba504Index, saveSearch, readSearch, bankSummaries, loansFor, readSba504State, readSba504Loans, sba504Paths, filtersFromFlags, jobParams, LABEL_LIST, CONTEXT_NOTE, countyKey, sectorOf,
  FILTER_KEYS, COLUMNS,
} from '../src/sba504.mjs';
import { csv, row, ROWS_NOW, ROWS_OLD, ROWS_NEXT, INSTITUTIONS } from './sba504-fake.mjs';

const config = () => structuredClone(loadJson('config.json').sba504);
const buybox = loadJson('buybox.json');
const metros = loadJson('metros.json');
const rules = (over = {}) => sba504Rules({ config: { ...config(), ...over }, buybox, metros });
const R = rules();
const NOW = new Date('2026-12-09T12:00:00Z');
const tables = (rows = [...ROWS_OLD(), ...ROWS_NOW()]) => [readTable(csv(rows))];
const names = (r) => r.loans.map((l) => l.site.street).sort();
const ids = (rows, filters = {}, over = {}) => searchTables(tables(rows), filters, { rules: R, institutions: INSTITUTIONS, ...over });
const search = (filters = {}, over = {}) => ids([...ROWS_OLD(), ...ROWS_NOW()], filters, over);
const street = (n) => row({ BorrStreet: n }).BorrStreet;
// The invented street of each fixture row, to say which rows a search found.
const S = { R1: '4417 Quillon Way', R2: '77 Mesa Drive', R3: '5 Quillon Beach Road', R4: '8 Quillon Pass', R5: '3 Quillon Plaza', R6: '12 Quillon Ridge', R7: '1 Quillon Strip', R8: '2 Quillon Harbor',
  R9: '6 Quillon Mesa', R10: '14 Quillon Brand Way', R11: '4 Quillon Salt Road', R12: '16 Quillon Café Row', OLD1: '9 Old Road', OLD2: '10 Old Road' };
const found = (r) => r.loans.map((l) => Object.entries(S).find(([, v]) => v === l.site.street)?.[0]).sort();
const BORROWERS = ['Zephyrine', 'Quillon', 'Old Road', 'Mesa Drive'];

test('the rule file: sound as shipped, with only hospitality mapped; an unsound one is refused with every reason', () => {
  assert.deepEqual(validateSba504Config(config()), []);
  assert.deepEqual(config().sectors, { hospitality: ['7211'] }, 'multifamily and retail are not mapped: a 504 borrower occupies the property, so NAICS cannot tell an investor-owned one');
  assert.deepEqual(Object.keys(config().activeStatuses), ['EXEMPT', 'COMMIT']);
  assert.deepEqual([...R.active], ['EXEMPT', 'COMMIT']);
  assert.deepEqual([R.minUsd, R.maxUsd], [buybox.loanSize.minUsd, buybox.loanSize.maxUsd], 'the size bounds are the buy box\'s');
  const bad = validateSba504Config({ ...config(), sectors: { Hotels: ['72'], x: ['abc'] }, activeStatuses: {}, maxSearchLoans: -1, hosts: [] });
  assert.ok(bad.length >= 4, bad.join('; '));
  assert.throws(() => sba504Rules({ config: { ...config(), activeStatuses: {} }, buybox, metros }), /unsound/);
  assert.throws(() => sba504Rules({ config: config(), buybox: { ...buybox, loanSize: { minUsd: 5, maxUsd: 1 } }, metros }), /loanSize/);
});

test('adding a sector is a rule-file change only: the same code finds it', () => {
  const r2 = rules({ sectors: { hospitality: ['7211'], 'food-service': ['7225'] } });
  assert.deepEqual(r2.sectors.map((s) => s.sector), ['hospitality'], 'a sector the buy box does not include is not in the standing view');
  const withBox = sba504Rules({ config: { ...config(), sectors: { hospitality: ['7211'], retail: ['4451'] } }, buybox, metros });
  assert.deepEqual(withBox.sectors.map((s) => s.sector), ['hospitality', 'retail'], 'buybox.json includes retail');
  const rows = [row({ BorrStreet: 'Shop 1', NaicsCode: '445110' }), row({ BorrStreet: 'Inn 1' })];
  const r = searchTables([readTable(csv(rows))], {}, { rules: withBox });
  assert.deepEqual(r.loans.map((l) => [l.site.street, l.sector]).sort(), [['Inn 1', 'hospitality'], ['Shop 1', 'retail']]);
  assert.equal(searchTables([readTable(csv(rows))], {}, { rules: R }).loans.length, 1, 'with only hospitality mapped, the shop is not read');
});

// ---- Reading the file ----------------------------------------------------------------------------------------------------------------
test('the file is UTF-8, read as UTF-8: accents and curly quotes survive, CRLF and trailing spaces are handled; Latin-1 bytes are the loud fallback', () => {
  const text = csv([row({ CDC_Name: 'Example Dévelopment “Co” ', BorrStreet: 'Say "hi" Road', ThirdPartyLender_Name: 'Example Hill Country Bank ' })]);
  const bytes = Buffer.from(text, 'utf8');
  const d = decodeFile(bytes);
  assert.equal(d.encoding, 'utf-8');
  const t = readTable(d.text);
  assert.deepEqual(t.missing, []);
  assert.equal(t.rows.length, 1);
  assert.equal(t.rows[0][t.at.CDC_Name], 'Example Dévelopment “Co” ');
  assert.equal(t.rows[0][t.at.BorrStreet], 'Say "hi" Road', 'an embedded quote');
  assert.equal(tidy('A  B ‎'), 'A B');
  const latin = Buffer.from('"CDC_Name"\r\n"Caf\xe9"\r\n', 'latin1');
  const l = decodeFile(latin);
  assert.match(l.encoding, /windows-1252/);
  assert.equal(l.text.includes('Café'), true);
  assert.deepEqual(readTable('﻿"AsOfDate","BorrName"\n"2026-09-30","x"\n').header, ['AsOfDate', 'BorrName']);
});

test('a file that lacks a required column is known at once, by name', () => {
  const cols = COLUMNS.filter((c) => c !== 'ThirdPartyDollars' && c !== 'LoanStatus');
  const t = readTable(csv([row()], { columns: cols }));
  assert.deepEqual(t.missing, ['ThirdPartyDollars', 'LoanStatus']);
  assert.deepEqual(readTable(csv([row()], { columns: [...COLUMNS, 'NewColumn'] })).unknown, ['NewColumn']);
});

// ---- The stable id -----------------------------------------------------------------------------------------------------------------------
test('the id is a hash of fields that do not change: case, spacing and punctuation of the borrower do not move it; status, CDC, lender and NAICS do not enter it', () => {
  const a = row({ BorrName: 'Zephyrine Holdings LLC', BorrStreet: '4417 Quillon Way' });
  const same = row({ BorrName: 'ZEPHYRINE HOLDINGS, L.L.C.', BorrStreet: '4417  quillon way.', BorrZip: '80000-1234', BorrCity: 'Elsewhere', LoanStatus: 'PIF', CDC_Name: 'Another CDC', NaicsCode: '721199', ThirdPartyLender_Name: 'Another Bank', FranchiseName: 'New Brand' });
  assert.equal(loanId(a), loanId(same));
  assert.match(loanId(a), /^sba504:[0-9a-f]{20}$/);
  for (const over of [{ ApprovalDate: '2017-03-16' }, { GrossApproval: '1500001.0' }, { ThirdPartyDollars: '2500001.0' }, { BorrStreet: '4418 Quillon Way' }, { BorrName: 'Other Holdings LLC' }, { BorrZip: '80001' }])
    assert.notEqual(loanId(a), loanId(row(over)), JSON.stringify(over));
  assert.doesNotMatch(loanId(a), /Zephyrine|Quillon/i, 'a hash: it names no borrower and no address');
  assert.match(loanKey(a), /^504\|2017-03-15\|150000000\|250000000\|/);
});

test('two rows alike in every id field are told apart by file order in that read, and counted', () => {
  const r = searchTables([readTable(csv([row({ BorrStreet: 'Twin' }), row({ BorrStreet: 'Twin' })]))], {}, { rules: R });
  assert.equal(r.loans.length, 2);
  assert.match(r.loans[1].id, /~2$/);
  assert.equal(r.counts.duplicateIds, 1);
});

// ---- The default filters are the standing view -----------------------------------------------------------------------------------------
test('the default filters: hotels, the six metros, the buy box\'s size, active (EXEMPT or COMMIT); each stage\'s count is reported', () => {
  const r = search();
  assert.deepEqual(found(r), ['R1', 'R10', 'R12', 'R2', 'R9']);
  const c = r.counts;
  assert.deepEqual([c.rows, c.place, c.sector, c.status, c.size], [14, 12, 10, 7, 5]);
  assert.equal(r.filters.isDefault, true);
  assert.deepEqual(r.loans.map((l) => l.status).sort(), ['COMMIT', 'EXEMPT', 'EXEMPT', 'EXEMPT', 'EXEMPT']);
  assert.deepEqual(describeFilters(r.filters).statuses, ['active']);
  // An explicit restatement of every default is the same search.
  const same = search({ sector: 'hospitality', metro: 'Austin,Denver,Los Angeles,Phoenix,Las Vegas,San Diego', min: 1000000, max: 25000000, status: 'active' });
  assert.deepEqual(found(same), found(r));
});

test('nothing about hotels, the six metros, the size or the statuses is written in the search: other rule files give other searches', () => {
  const small = sba504Rules({ config: { ...config(), sectors: { hospitality: ['445'] }, activeStatuses: { PIF: 'x' } }, buybox: { ...buybox, loanSize: { minUsd: 1, maxUsd: 1e9 } }, metros: { metros: [metros.metros[0]] } });
  const r = searchTables(tables(), {}, { rules: small });
  assert.deepEqual(found(r), [], 'one metro (Austin), the NAICS prefix 445 and PIF: none of those rows');
  const austinGrocery = searchTables([readTable(csv([row({ ProjectState: 'TX', ProjectCounty: 'TRAVIS', NaicsCode: '445110', LoanStatus: 'PIF', ThirdPartyDollars: '5.0' })]))], {}, { rules: small });
  assert.equal(austinGrocery.loans.length, 1);
});

// ---- Each filter ---------------------------------------------------------------------------------------------------------------------
test('place: a metro by label or CBSA code; states anywhere; a state with counties; metro and state together are refused', () => {
  assert.deepEqual(found(search({ metro: 'denver' })), ['R1', 'R10', 'R12', 'R9']);
  assert.deepEqual(found(search({ metro: '38060' })), ['R2']);
  assert.deepEqual(found(search({ metro: 'Phoenix,19740' })), ['R1', 'R10', 'R12', 'R2', 'R9']);
  assert.deepEqual(found(search({ state: 'UT' })), ['R11'], 'outside the six metros');
  assert.deepEqual(found(search({ state: 'co' })), ['R1', 'R10', 'R12', 'R6', 'R9'], 'a state reaches counties outside the metros');
  assert.deepEqual(found(search({ state: 'CO', county: 'Boulder' })), ['R6']);
  assert.deepEqual(found(search({ state: 'CO', county: 'Boulder County,Denver' })), ['R1', 'R10', 'R12', 'R6', 'R9']);
  assert.equal(search({ state: 'UT' }).loans[0].metro.label, null, 'a loan outside the metros says so');
  assert.throws(() => search({ metro: 'Denver', state: 'CO' }), /metro, or states and counties/);
  assert.throws(() => search({ county: 'Boulder' }), /exactly one state/);
  assert.throws(() => search({ state: 'CO,UT', county: 'Boulder' }), /exactly one state/);
  assert.throws(() => search({ metro: 'Atlantis' }), /not a metro in metros.json/);
});

test('sector and NAICS: a rule-file sector by name, or explicit prefixes; both together are refused; an unmapped sector is refused', () => {
  assert.deepEqual(found(search({ naics: '7211' })), found(search()));
  assert.deepEqual(found(search({ naics: '445,5311', status: 'all' })), ['OLD2', 'R5'].sort());
  assert.deepEqual(found(search({ naics: '721191', status: 'all' })), ['R2']);
  assert.deepEqual(search({ naics: '445', status: 'all' }).loans[0].sector, null, 'no rule-file sector holds that code');
  assert.throws(() => search({ sector: 'hospitality', naics: '7211' }), /not both/);
  assert.throws(() => search({ sector: 'casinos' }), /not a sector in the rule file/);
});

test('size: the minimum and maximum of the bank\'s first mortgage, either alone, the buy box for the one not given', () => {
  assert.deepEqual(found(search({ min: 2000000 })), ['R1', 'R12', 'R9']);
  assert.deepEqual(found(search({ max: 2500000 })), ['R1', 'R10', 'R12', 'R2']);
  assert.deepEqual(found(search({ min: 500000 , status: 'all' })).includes('R4'), true, 'below the buy box when asked');
  assert.throws(() => search({ min: 25000001 }), /is above the maximum \(25000000, the buy box's\)/, 'a range above the buy box needs both ends');
  assert.deepEqual(found(search({ min: 25000001, max: 40000000 })), ['R7']);
  assert.throws(() => search({ min: 5000000, max: 1000000 }), /above the maximum/);
});

test('status: active, paid-in-full, charged-off, cancelled, all, and lists of them', () => {
  assert.deepEqual(found(search({ status: 'paid-in-full' })), ['OLD1', 'R3']);
  assert.deepEqual(found(search({ status: 'paid in full' })), ['OLD1', 'R3'], 'spaces are read as hyphens');
  assert.deepEqual(found(search({ status: 'charged-off' })), ['R8']);
  assert.deepEqual(found(search({ status: 'cancelled' })), []);
  assert.deepEqual(found(search({ status: 'active,charged-off' })), ['R1', 'R10', 'R12', 'R2', 'R8', 'R9']);
  assert.equal(search({ status: 'all' }).loans.length, 8, 'every status, hotels in the six metros, in size: with the two paid off and the charged-off one');
  assert.throws(() => search({ status: 'bogus' }), /not a status group/);
  assert.throws(() => search({ status: 'all,active' }), /stands alone/);
});

test('approval and charge-off dates: a year or a date; a charge-off range needs a status that includes charged-off', () => {
  assert.deepEqual(found(search({ approvedFrom: 2016, approvedTo: 2018 })), ['R1', 'R10', 'R9']);
  assert.deepEqual(found(search({ approvedFrom: '2018-09-09', approvedTo: '2018-09-09' })), ['R9']);
  assert.deepEqual(found(search({ approvedFrom: 2020 })), ['R12', 'R2']);
  assert.deepEqual(found(search({ status: 'charged-off', chargedOffFrom: 2021, chargedOffTo: '2021-12-31' })), ['R8']);
  assert.deepEqual(found(search({ status: 'charged-off', chargedOffFrom: 2022 })), []);
  assert.deepEqual(found(search({ status: 'all', chargedOffFrom: 2021 })), ['R8']);
  assert.throws(() => search({ chargedOffFrom: 2021 }), /charge-off date range needs a status/);
  assert.throws(() => search({ approvedFrom: 2019, approvedTo: 2015 }), /backwards/);
  assert.throws(() => search({ approvedFrom: '15' }), /year .* or a date/);
  assert.throws(() => search({ approvedTo: '2015-02-30' }), /year .* or a date/);
});

test('lender (a bank id or an exact name) and brand (exact, case, spacing and punctuation aside)', () => {
  assert.deepEqual(found(search({ lender: 'fdic:101' })), ['R1', 'R10', 'R12']);
  assert.deepEqual(found(search({ lender: 'fdic:102' })), ['R2']);
  assert.deepEqual(found(search({ lender: 'fdic:201' })), [], 'two banks share that name: the lender is ambiguous, so it is no one\'s');
  assert.deepEqual(found(search({ lender: 'SAMPLE MESA  BANK' })), ['R9'], 'an exact name, whoever it matches');
  assert.deepEqual(found(search({ lender: 'Sample Bank' })), [], 'nothing fuzzy');
  assert.deepEqual(found(search({ brand: 'example inns' })), ['R10']);
  assert.deepEqual(found(search({ brand: 'EXAMPLE-INNS.' })), ['R10']);
  assert.deepEqual(found(search({ brand: 'Example' })), [], 'exact');
});

test('an unknown key and a malformed value are refused with a plain message, never guessed', () => {
  assert.throws(() => parseFilters({ metros: 'Denver' }), /Unknown filter "metros"\. The filters are: sector, naics/);
  assert.throws(() => parseFilters([]), /object/);
  for (const [k, v] of [['min', '-5'], ['min', 'abc'], ['max', 1e11], ['state', 'COL'], ['state', '1'], ['naics', '1'], ['naics', '7211x'], ['sector', 'Hotels'], ['metro', 'D3nver!'], ['county', '<script>'],
    ['status', 'a;b'], ['brand', '<b>'], ['lender', 'x'.repeat(121)], ['approvedFrom', '1850'], ['approvedFrom', 2015.5], ['metro', { a: 1 }], ['naics', [1, {}]]])
    assert.throws(() => parseFilters({ [k]: v }), /Filter|valid|dollar|year/, `${k}=${JSON.stringify(v)}`);
  assert.throws(() => parseFilters({ state: Array.from({ length: 51 }, (_, i) => `A${String.fromCharCode(65 + (i % 26))}`) }), /more than 50/);
  assert.deepEqual(parseFilters({ state: 'co, az', naics: [7211, '7225'], min: '1000000', brand: '  Example   Inns ' }), { state: ['CO', 'AZ'], naics: ['7211', '7225'], min: 1000000, brand: 'Example Inns' });
  assert.deepEqual(parseFilters({ state: '', min: null, metro: [] }), {}, 'an empty filter is no filter');
  assert.equal(FILTER_KEYS.length, 14);
});

test('the command line\'s flags become filters; an unknown flag is refused', () => {
  assert.deepEqual(filtersFromFlags({ metro: 'denver', 'approved-from': '2015', min: '2000000', save: 'x', principals: true, force: true }), { metro: 'denver', approvedFrom: '2015', min: '2000000' });
  assert.throws(() => filtersFromFlags({ metro: true }), /--metro needs a value/);
  assert.throws(() => filtersFromFlags({ colour: 'red' }), /Unknown option --colour/);
});

// ---- The summary ------------------------------------------------------------------------------------------------------------------------
test('the per-bank summary: counts and dollars by bank, status, metro and approval year; lender names that match no bank or several go to the review list', () => {
  const r = search();
  const b = r.perBank.get('fdic:101');
  assert.deepEqual([b.projects, b.firstMortgageDollars, b.largestFirstMortgage], [3, 2500000 + 1500000 + 2200000, 2500000]);
  assert.deepEqual(b.byStatus, { EXEMPT: 3 });
  assert.deepEqual(b.byMetro, { Denver: { projects: 3, firstMortgageDollars: 6200000 } });
  assert.deepEqual(Object.keys(b.byApprovalYear).sort(), ['2016', '2017', '2020']);
  assert.deepEqual(b.bank, { name: 'Example Hill Country Bank', city: 'Anytown', state: 'CO' });
  assert.equal(r.perBank.get('fdic:102').byStatus.COMMIT, 1);
  assert.deepEqual(r.review.map((e) => [e.name, e.status, e.projects]), [['Sample Mesa Bank', 'ambiguous', 1]]);
  assert.deepEqual(r.review[0].candidates.map((c) => c.key), ['fdic:201', 'fdic:202']);
  assert.deepEqual([r.totals.projects, r.totals.matched, r.totals.ambiguous, r.totals.unmatched], [5, 4, 1, 0]);
  const wide = search({ status: 'all' });
  assert.deepEqual(wide.review.map((e) => [e.name, e.status]).sort(), [['Sample Mesa Bank', 'ambiguous'], ['Sample Prairie Bank', 'unmatched']]);
  // Nothing in a summary holds a borrower or an address.
  const text = JSON.stringify([...wide.perBank.values()]) + JSON.stringify(wide.review);
  for (const leak of BORROWERS) assert.ok(!text.includes(leak), leak);
});

test('a lender match uses an alias a principal added, and nothing fuzzy', () => {
  const al = { 'fdic:201': ['Sample Mesa Bank'] };
  const r = search({}, { aliases: al });
  assert.equal(r.perBank.get('fdic:201').projects, 1);
  assert.equal(r.review.length, 0);
  const near = searchTables([readTable(csv([row({ ThirdPartyLender_Name: 'Example Hills Country Bank' })]))], {}, { rules: R, institutions: INSTITUTIONS });
  assert.deepEqual([near.totals.matched, near.totals.unmatched], [0, 1]);
});

// ---- The quarter's change ------------------------------------------------------------------------------------------------------------------
const stored = (rows, asOf, prev = {}, runId = 'r1') => {
  const s = createSearch(resolveFilters({}, R), R, { stored: prev });
  s.addTable(readTable(csv(rows)));
  return diffLoans(prev, s.finish().loans, { asOf, previousAsOf: Object.values(prev)[0]?.lastSeenAsOf ?? null, runId, now: NOW });
};
test('the first read is a baseline, an unchanged re-read is a no-op, and a new quarter records new loans and status changes by old and new value', () => {
  const dir = makeDir();
  const q1 = stored(ROWS_NOW(), '2026-09-30');
  assert.equal(q1.baseline, true);
  assert.equal(q1.added.length, 5);
  writeLoanDiff(dir, q1, { runId: 'r1', asOf: '2026-09-30' });
  assert.deepEqual(readJsonl(sba504Paths(dir).changes).map((l) => l.kind), ['baseline'], 'one baseline line, not one per loan');
  // The same file again: nothing new, nothing changed, nothing rewritten.
  const again = stored(ROWS_NOW(), '2026-09-30', q1.next, 'r1b');
  assert.deepEqual([again.added.length, again.changed.length, again.unchanged.length, again.restamped], [0, 0, 5, 0]);
  assert.equal(writeLoanDiff(dir, again, { runId: 'r1b', asOf: '2026-09-30' }), false);
  assert.equal(readJsonl(sba504Paths(dir).changes).length, 1);
  // A quarter later: R1 paid off (followed though no longer active), R12 gone from the file, one new loan.
  const q2 = stored(ROWS_NEXT(), '2026-12-31', q1.next, 'r2');
  assert.equal(q2.baseline, false);
  assert.deepEqual([q2.added.length, q2.changed.length, q2.statusChanges.length, q2.newlyUnlisted.length], [1, 1, 1, 1]);
  assert.deepEqual(q2.statusChanges.map(({ old, new: n }) => [old, n]), [['EXEMPT', 'PIF']]);
  writeLoanDiff(dir, q2, { runId: 'r2', asOf: '2026-12-31' });
  const log = readJsonl(sba504Paths(dir).changes).filter((l) => l.runId === 'r2');
  assert.deepEqual(log.map((l) => [l.kind, l.field ?? null, l.old ?? null, l.new ?? null]).sort(), [['changed', 'paidInFullDate', '[context only: not logged]', '[context only: not logged]'], ['changed', 'status', 'EXEMPT', 'PIF'], ['new', null, null, null], ['unlisted', null, null, null]].sort());
  const text = JSON.stringify(log);
  for (const leak of [...BORROWERS, 'Way', '2500000', 'Denver', '80000']) assert.ok(!text.includes(leak), `the change log holds "${leak}"`);
  assert.ok(log.every((l) => /^sba504:[0-9a-f]{20}$/.test(l.id ?? 'sba504:00000000000000000000')));
  const moved = Object.values(q2.next).find((l) => l.status === 'PIF');
  assert.deepEqual([moved.previousStatus, moved.statusChangedAsOf, moved.firstSeenAsOf, moved.lastSeenAsOf], ['EXEMPT', '2026-12-31', '2026-09-30', '2026-12-31']);
  assert.equal(q2.next[q2.unlisted[0]].lastSeenAsOf, '2026-09-30', 'a loan the file stopped listing stays, as last seen');
});

test('the stored loan keeps the site fields and not the borrower\'s name', () => {
  const l = stored(ROWS_NOW(), '2026-09-30').next;
  const r1 = Object.values(l).find((x) => x.site.street === S.R1);
  assert.deepEqual(r1.site, { street: '4417 Quillon Way', city: 'Anytown', state: 'CO', zip: '80000' });
  assert.deepEqual([r1.projectCounty, r1.projectState, r1.naics.code, r1.cdc, r1.businessType, r1.debentureDollars, r1.firstMortgageDollars, r1.approvalDate, r1.firstDisbursementDate, r1.termInMonths, r1.status, r1.jobsSupported],
    ['DENVER', 'CO', '721110', 'Example Development Company', 'CORPORATION', 1500000, 2500000, '2017-03-15', '2017-06-01', 240, 'EXEMPT', 12]);
  assert.deepEqual(Object.keys(r1).filter((k) => /name/i.test(k)), [], 'no field holds the borrower\'s name');
  assert.ok(!JSON.stringify(l).includes('Zephyrine'));
  const brand = Object.values(l).find((x) => x.site.street === S.R10);
  assert.deepEqual(brand.franchise, { code: 'EX1', name: 'Example Inns' });
  assert.equal(Object.values(l).find((x) => x.site.street === S.R12).cdc, 'Example Dévelopment Company', 'trailing spaces are cut, accents kept');
  assert.equal(r1._source, undefined, 'no source block unless the run gives one');
});

// ---- The index -------------------------------------------------------------------------------------------------------------------------------
function indexed(rows = ROWS_NOW(), asOf = '2026-09-30') {
  const dir = makeDir();
  put(dir, 'sources/fdic/institutions.json', INSTITUTIONS);
  const d = stored(rows, asOf);
  writeLoanDiff(dir, d, { runId: 'r1', asOf });
  put(dir, 'sba504/state.json', { asOf, baselineAsOf: asOf });
  const counts = buildSba504Index({ dir, rules: R, now: NOW, runId: 'r1' });
  return { dir, counts };
}
test('each matched bank gets one file of counts and dollars, with the honest labels and no borrower and no address; the review list holds the rest', () => {
  const { dir, counts } = indexed();
  assert.deepEqual([counts.active, counts.matched, counts.ambiguous, counts.unmatched, counts.banks, counts.lendersMatched, counts.lendersAmbiguous], [5, 4, 1, 0, 2, 2, 1]);
  const b = readJson(sba504Paths(dir).bank('fdic:101'));
  assert.equal(b.contextOnly, true);
  assert.equal(b.note, CONTEXT_NOTE);
  assert.deepEqual(b.notes, [...LABEL_LIST]);
  assert.match(b.notes.join(' '), /as approved, not current balances/);
  assert.match(b.notes.join(' '), /may since have sold the loan/);
  assert.match(b.notes.join(' '), /TermInMonths is the term of the SBA debenture.*not of the bank/);
  assert.match(b.notes.join(' '), /rate and maturity are not in the file/);
  assert.deepEqual([b.counts.projects, b.counts.firstMortgageDollars, b.counts.largestFirstMortgage], [3, 6200000, 2500000]);
  assert.deepEqual(Object.keys(b.counts.byApprovalYear), ['2016', '2017', '2020'], 'counts by approval year');
  const text = JSON.stringify(b);
  for (const leak of [...BORROWERS, 'Way', '80000', 'Anytown, CO 8', 'maturity date', 'matures']) assert.ok(!text.replace(/rate and maturity are not in the file/, '').includes(leak), `the bank file holds "${leak}"`);
  assert.ok(!/maturesOn|maturityDate/.test(text));
  assert.deepEqual(Object.keys(b), ['key', 'builtAt', 'runId', 'asOf', 'contextOnly', 'note', 'area', 'notes', 'bank', 'counts', 'brands', 'closed', 'lastQuarter']);
  const review = readJson(sba504Paths(dir).review);
  assert.deepEqual(review.entries.map((e) => [e.name, e.status]), [['Sample Mesa Bank', 'ambiguous']]);
  assert.equal(review.contextOnly, true);
  assert.deepEqual(bankSummaries(dir).map((s) => s.key), ['fdic:101', 'fdic:102'].sort((a, c) => (a < c ? -1 : 1)).sort((a, c) => readJson(sba504Paths(dir).bank(c)).counts.firstMortgageDollars - readJson(sba504Paths(dir).bank(a)).counts.firstMortgageDollars));
  assert.equal(readSba504State(dir).index.counts.active, 5);
});

test('the next quarter: a paid-off loan leaves the bank\'s count and shows under closed; the quarter\'s new loans and status changes are counted, with no value', () => {
  const dir = makeDir();
  put(dir, 'sources/fdic/institutions.json', INSTITUTIONS);
  const q1 = stored(ROWS_NOW(), '2026-09-30');
  writeLoanDiff(dir, q1, { runId: 'r1', asOf: '2026-09-30' });
  const q2 = stored(ROWS_NEXT(), '2026-12-31', q1.next, 'r2');
  writeLoanDiff(dir, q2, { runId: 'r2', asOf: '2026-12-31' });
  put(dir, 'sba504/state.json', { asOf: '2026-12-31', baselineAsOf: '2026-09-30' });
  buildSba504Index({ dir, rules: R, now: NOW, runId: 'r2' });
  const b = readJson(sba504Paths(dir).bank('fdic:101'));
  assert.equal(b.counts.projects, 2, 'R10 and the new loan: R1 is paid, R12 is not listed');
  assert.deepEqual(b.closed, { PIF: 1 });
  assert.deepEqual(b.lastQuarter, { asOf: '2026-12-31', baseline: false, new: 1, statusChanges: { 'EXEMPT > PIF': 1 } });
  const c = readJson(sba504Paths(dir).bank('fdic:102'));
  assert.equal(c.lastQuarter.new, 0);
});

test('the standing view\'s lists for a principal: one bank\'s loans, one metro\'s; the bank file does not hold them', () => {
  const { dir } = indexed();
  const mine = loansFor({ dir, rules: R, key: 'fdic:101' });
  assert.deepEqual(mine.map((l) => l.site.street), [S.R1, S.R12, S.R10]);
  assert.deepEqual(loansFor({ dir, rules: R, metro: 'phoenix' }).map((l) => l.site.street), [S.R2]);
  assert.deepEqual(loansFor({ dir, rules: R, metro: '19740' }).length, 4);
});

// ---- A saved search -----------------------------------------------------------------------------------------------------------------------------
test('a saved search holds the filters, the as-of date, the honest-label notes, the per-bank summary and the loans with their site fields; no diff, no change log', () => {
  const dir = makeDir();
  const r = search({ metro: 'denver', min: 2000000 });
  const out = saveSearch({ dir, name: 'denver-big', result: r, asOf: '2026-09-30', runId: 'x1', now: NOW, rules: R, match: (l, s) => ({ status: 'unmatched' }) });
  assert.deepEqual([out.stored, out.found], [true, 3]);
  const s = readSearch({ dir, name: 'denver-big' });
  assert.deepEqual([s.name, s.asOf, s.contextOnly, s.note, s.notes], ['denver-big', '2026-09-30', true, CONTEXT_NOTE, [...LABEL_LIST]]);
  assert.deepEqual(s.filters.given, { metro: ['denver'], min: 2000000 });
  assert.deepEqual(s.filters.firstMortgage, { minUsd: 2000000, maxUsd: 25000000 });
  assert.equal(s.loans.length, 3);
  assert.deepEqual(s.loans.map((l) => l.site.street).sort(), [S.R1, S.R12, S.R9].sort());
  assert.ok(s.loans.every((l) => l.site.zip && l.naics.code && 'franchise' in l));
  assert.ok(!JSON.stringify(s).includes('Zephyrine'), 'no borrower name');
  assert.equal(existsSync(sba504Paths(dir).changes), false, 'no change log');
  assert.equal(existsSync(sba504Paths(dir).loans), false, 'the standing store is not touched');
  assert.throws(() => saveSearch({ dir, name: 'Bad Name', result: r, rules: R }), /Invalid id/);
});

test('the cap: a search over the rule file\'s limit stores nothing and says how many it found and to narrow it; its summary still stands', () => {
  const dir = makeDir();
  const small = rules({ maxSearchLoans: 3 });
  const r = search({ status: 'all' });
  assert.equal(r.loans.length, 8);
  const out = saveSearch({ dir, name: 'too-wide', result: r, asOf: '2026-09-30', runId: 'x', now: NOW, rules: small, match: () => ({ status: 'unmatched' }) });
  assert.deepEqual([out.stored, out.found, out.cap], [false, 8, 3]);
  assert.match(out.reason, /8 loans, more than the 3/);
  assert.match(out.reason, /Narrow the filters/);
  assert.equal(readSearch({ dir, name: 'too-wide' }), null, 'nothing was stored');
  assert.equal(existsSync(join(dir, 'sba504')), false);
  assert.equal(r.perBank.size > 0, true, 'the per-bank summary is still there to print');
  const exact = saveSearch({ dir, name: 'just-fits', result: r, asOf: '2026-09-30', runId: 'x', now: NOW, rules: rules({ maxSearchLoans: 8 }), match: () => ({ status: 'unmatched' }) });
  assert.equal(exact.stored, true, 'at the cap is allowed');
  assert.equal(readSearch({ dir, name: 'just-fits' }).loans.length, 8);
});

test('the job parameters: force, filters and a name, nothing else; filters need a name and a name needs filters', () => {
  assert.deepEqual(jobParams(undefined, R), {});
  assert.deepEqual(jobParams({}, R), {});
  assert.deepEqual(jobParams({ force: true }, R), { force: true });
  assert.deepEqual(jobParams({ filters: { state: 'ut' }, name: 'utah' }, R), { filters: { state: ['UT'] }, name: 'utah' });
  assert.throws(() => jobParams({ filters: { state: 'UT' } }, R), /needs a name/);
  assert.throws(() => jobParams({ name: 'x' }, R), /name is for a search with filters/);
  assert.throws(() => jobParams({ force: 'yes' }, R), /true or false/);
  assert.throws(() => jobParams({ colour: 1 }, R), /Unknown SBA 504 job parameter/);
  assert.throws(() => jobParams({ filters: { nope: 1 }, name: 'x' }, R), /Unknown filter/);
  assert.throws(() => jobParams({ filters: { sector: 'casinos' }, name: 'x' }, R), /not a sector in the rule file/);
  assert.throws(() => jobParams({ filters: { state: 'UT' }, name: '../x' }, R), /Invalid id/);
  assert.throws(() => jobParams('x', R), /object/);
});

test('small helpers: a county\'s name as the file and metros.json each give it; a NAICS code\'s sector', () => {
  assert.equal(countyKey('LOS ANGELES'), countyKey('Los Angeles County'));
  assert.equal(countyKey("St. Mary's"), 'STMARYS');
  assert.equal(sectorOf('721110', R.sectors), 'hospitality');
  assert.equal(sectorOf('445110', R.sectors), null);
  assert.equal(street('x'), 'x');
});

test('the bank file carries brand counts: the standing hotel loans by franchise name as the file gives it, a line for none, and nothing else (no address, no borrower, no loan id)', () => {
  const { dir } = indexed();
  for (const key of ['fdic:101', 'fdic:102']) {
    const b = readJson(sba504Paths(dir).bank(key));
    const all = [...b.brands.byFranchise, b.brands.noFranchise];
    assert.equal(all.reduce((n, x) => n + x.projects, 0), b.counts.projects, 'every project is in exactly one line');
    assert.equal(all.reduce((n, x) => n + x.firstMortgageDollars, 0), b.counts.firstMortgageDollars);
    assert.deepEqual(Object.keys(b.brands), ['byFranchise', 'noFranchise']);
    for (const x of b.brands.byFranchise) assert.deepEqual(Object.keys(x), ['name', 'projects', 'firstMortgageDollars']);
    assert.match(b.notes.join(' '), /franchise is as the SBA's file records it/, 'the franchise label travels with the counts');
  }
  const found = [...readJson(sba504Paths(dir).bank('fdic:101')).brands.byFranchise, ...readJson(sba504Paths(dir).bank('fdic:102')).brands.byFranchise];
  assert.ok(found.some((x) => x.name === 'Example Inns'), 'the invented brand is counted by the name the file gives');
  const text = JSON.stringify(found);
  for (const leak of [...BORROWERS, 'Way', '80000', 'sba504:']) assert.ok(!text.includes(leak), `the brand counts hold "${leak}"`);
});
