// The data-room reader (src/dataroom.mjs and its parts). Invented documents, temp folders outside the repository, a fake model client.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readdirSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { makeDir, put, loadJson, models as shippedModels, fakeClient, textReply, REPO } from './kit.mjs';
import { readJson, readJsonl } from '../src/store.mjs';
import { evaluatePacket } from '../src/analysis.mjs';
import { buildAllowedNumberSet } from '../src/ic-memo.mjs';
import {
  parseAmount, parseRatio, parseDate, monthLabel, readTable, parseT12, classifyT12Line, renderT12Mapping, T12_LINE_MAP,
  parseRentRoll, parseHotelStats, openDataRoom, registerDocument, listDocuments, loadDocument, resolveConflict, registerPath,
  extractDocument, confirmFigure, loadFigures, quoteShowsValue, crossCheckFigures, EXTRACTION_SCHEMA, EXTRACT_JOB,
  buildPacket, renderDataRoomSummary, renderRequestList, METHOD_ELEMENT,
} from '../src/dataroom.mjs';

// No test may reach the network: any attempt fails loudly.
globalThis.fetch = () => { throw new Error('network call in a test'); };

const NOW = new Date('2026-12-10T15:00:00Z');
const AS_OF = '2026-12-10';
const BY = 'Pat Example';
const playbooks = loadJson('analysis-playbooks.json');
const metros = loadJson('metros.json').metros;
const cell = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
const csv = (rows) => rows.map((r) => r.map(cell).join(',')).join('\n');
const MONTHS = ['Dec-25', 'Jan-26', 'Feb-26', 'Mar-26', 'Apr-26', 'May-26', 'Jun-26', 'Jul-26', 'Aug-26', 'Sep-26', 'Oct-26', 'Nov-26'];
const flat = (label, monthly, total = monthly * 12) => [label, ...MONTHS.map(() => monthly), total];
const codes = (x) => x.flags.map((f) => f.code);

// An invented 40-unit apartment statement: EGI 564,000, operating expenses 250,560, NOI 313,440.
const T12_ROWS = [
  ['Invented Court Apartments - Trailing 12'], [],
  ['', ...MONTHS, 'Total'],
  ['Income'],
  flat('Gross Potential Rent', 50000), flat('Vacancy Loss', -4000), flat('Other Income', 1000), flat('Total Revenue', 47000),
  ['Operating Expenses'],
  flat('Real Estate Taxes', 5000), flat('Insurance', 2000), flat('Utilities', 3000), flat('Repairs & Maintenance', 4000), flat('Payroll', 5000), flat('Management Fee', 1880),
  flat('Total Operating Expenses', 20880),
  flat('Net Operating Income', 26120),
];
const T12_CSV = csv(T12_ROWS);

// ---- Cells ---------------------------------------------------------------------------------------------------------------------------

test('money, shares, dates and month headings are read the way exports write them', () => {
  assert.deepEqual(['$1,234.50', '(1,234)', '($1,234)', '1,234-', '-1,234', '-', '—', '0', '', 'n/a', '12x'].map(parseAmount), [1234.5, -1234, -1234, -1234, -1234, 0, 0, 0, null, null, null]);
  assert.deepEqual(['85%', '85.2', '0.852', '101%', 'x'].map(parseRatio), [0.85, 0.852, 0.852, null, null]);
  assert.deepEqual(['2027-03-31', '3/31/2027', '3/31/27', 'Mar 31, 2027', '2/30/2027', 'MTM'].map(parseDate), ['2027-03-31', '2027-03-31', '2027-03-31', '2027-03-31', null, null]);
  assert.deepEqual(monthLabel('Jan-26'), { month: 1, year: 2026, ordinal: null });
  assert.deepEqual(monthLabel('September 2026'), { month: 9, year: 2026, ordinal: null });
  assert.deepEqual(monthLabel('2026-03'), { month: 3, year: 2026, ordinal: null });
  assert.deepEqual(monthLabel('M7'), { month: null, year: null, ordinal: 7 });
  assert.equal(monthLabel('Total'), null);
  assert.equal(monthLabel('Marketing'), null);
});

// ---- T-12 ----------------------------------------------------------------------------------------------------------------------------

test('a clean T-12 is added up in code: EGI, operating expenses and NOI, with the period end read from the headings', () => {
  const t = parseT12(T12_CSV, 'csv');
  assert.deepEqual(t.totals, { revenue: 612000, deductions: 48000, egi: 564000, opex: 250560, noi: 313440, belowLine: 0 });
  assert.equal(t.monthly.noi.length, 12);
  assert.ok(t.monthly.noi.every((v) => v === 26120));
  assert.deepEqual([t.periodEnd, t.usable, t.flags.length, t.seller.noi], ['2026-11-30', true, 0, 313440]);
  assert.equal(t.lines.find((l) => l.label === 'Vacancy Loss').category, 'revenue_deduction');
  assert.equal(t.lines.find((l) => l.label === 'Total Revenue').category, 'subtotal_revenue');
  assert.match(renderT12Mapping(t), /Real Estate Taxes/);
  assert.ok(T12_LINE_MAP.every((r) => r.category && r.pattern instanceof RegExp && r.note));
});

test('a messy T-12 reads the same: tabs, blank lines, account codes, $ and commas, parentheses, months newest first, expenses as negatives, no section headings', () => {
  const order = ['2026-11', '2026-10', '2026-09', '2026-08', '2026-07', '2026-06', '2026-05', '2026-04', '2026-03', '2026-02', '2026-01', '2025-12'];
  const row = (label, v, total) => [label, ...order.map(() => v), total].join('\t');
  const tsv = [
    'Property: Invented Court\t\t', '', ['Account', ...order, 'TTM'].join('\t'), '',
    row('4000 - Rental Income', '$50,000.00', '$600,000.00'), row('4100 - Concessions', '(4,000)', '(48,000)'), row('4900 - Laundry Income', '1,000', '12,000'),
    row('Total Income', '47,000', '564,000'), '',
    row('6000 - Property Taxes', '(5,000)', '(60,000)'), row('6100 - Insurance', '(2,000)', '(24,000)'), row('6200 - Repairs', '(13,880)', '(166,560)'),
    row('Total Operating Expenses', '(20,880)', '(250,560)'), row('NOI', '26,120', '313,440'),
  ].join('\r\n');
  const t = parseT12(tsv, 'tsv');
  assert.deepEqual([t.totals.egi, t.totals.opex, t.totals.noi, t.usable, t.periodEnd], [564000, 250560, 313440, true, '2026-11-30']);
  assert.equal(t.lines.find((l) => /Property Taxes/.test(l.label)).classifiedBy, 'section');   // after the revenue total, lines are expenses
  assert.deepEqual(codes(t), []);
});

test('a plain-text T-12 with full month names and no years is read, and its period end is unknown', () => {
  const names = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const line = (label, v) => `${label.padEnd(28)}${names.map(() => String(v).padStart(11)).join('')}`;
  const txt = [`${''.padEnd(28)}${names.map((n) => n.padStart(11)).join('')}`, line('Rental Income', '10,000'), line('Real Estate Taxes', '2,000'), line('Insurance', '500')].join('\n');
  const t = parseT12(txt, 'txt');
  assert.deepEqual([t.totals.egi, t.totals.opex, t.totals.noi, t.periodEnd, t.usable], [120000, 30000, 90000, null, true]);
});

test('months that do not sum to the stated total are flagged, and the sum of the months is what is used', () => {
  const rows = T12_ROWS.map((r) => (r[0] === 'Insurance' ? [...r.slice(0, -1), 30000] : r));
  const t = parseT12(csv(rows), 'csv');
  const f = t.flags.find((x) => x.code === 'total_mismatch');
  assert.deepEqual([f.sum, f.stated, f.severity], [24000, 30000, 'warn']);
  assert.equal(t.totals.opex, 250560);
});

test('a missing month blocks the statement: by column, by gap in the run of months, and by an empty column', () => {
  const drop = (i) => csv(T12_ROWS.map((r) => (r.length > 2 ? r.filter((_, k) => k !== i) : r)));
  const eleven = parseT12(drop(1), 'csv');
  assert.deepEqual([eleven.usable, eleven.flags.find((f) => f.code === 'missing_month').missing], [false, ['2025-12']]);
  const gap = parseT12(drop(6), 'csv');
  assert.deepEqual(gap.flags.find((f) => f.code === 'missing_month').missing, ['2026-05']);
  const empty = parseT12(csv(T12_ROWS.map((r) => (r.length > 2 && r[0] ? r.map((v, k) => (k === 4 ? '' : v)) : r))), 'csv');
  assert.equal(empty.usable, false);
  assert.match(empty.flags.find((f) => f.code === 'missing_month').message, /Mar-26.*empty on every line/);
  const thirteen = parseT12(csv(T12_ROWS.map((r) => (r.length > 2 ? [r[0], r[0] ? 1 : 'Nov-25', ...r.slice(1)] : r))), 'csv');
  assert.ok(codes(thirteen).includes('extra_months') && !thirteen.usable);
});

test('below-the-line items inside the seller\'s NOI are flagged and left out of the NOI used', () => {
  const noiIndex = T12_ROWS.findIndex((r) => r[0] === 'Net Operating Income');
  const rows = [...T12_ROWS.slice(0, noiIndex - 1), flat('Replacement Reserves', 1000), flat('Debt Service', 10000), flat('Total Operating Expenses', 31880), flat('Net Operating Income', 15120), flat('Depreciation', 3000), flat('Owner Distributions', 500)];
  const t = parseT12(csv(rows), 'csv');
  assert.deepEqual([t.totals.noi, t.totals.opex, t.totals.belowLine, t.seller.noi, t.usable], [313440, 250560, 174000, 181440, true]);
  const inside = t.flags.find((f) => f.code === 'below_line_inside_noi');
  assert.equal(inside.amount, 132000);
  assert.match(inside.message, /Replacement Reserves.*Debt Service/);
  assert.equal(t.flags.find((f) => f.code === 'seller_noi_differs').explained, true);
  assert.equal(t.lines.find((l) => l.label === 'Depreciation').category, 'below_line');
});

test('a line that cannot be classed blocks NOI rather than being guessed, and statistics rows are never added in', () => {
  const noHeadings = csv([['', ...MONTHS], flat('Rental Income', 10000).slice(0, -1), flat('Zzyzx Adjustment', 500).slice(0, -1), flat('Occupancy', '92%').slice(0, -1)]);
  const t = parseT12(noHeadings, 'csv');
  assert.deepEqual([t.usable, t.lines.find((l) => l.label === 'Occupancy').category], [false, 'statistic']);
  assert.match(t.flags.find((f) => f.code === 'unclassified_line').message, /Zzyzx Adjustment/);
  assert.equal(classifyT12Line('Interest Income').category, 'revenue');
  assert.equal(classifyT12Line('Interest Expense', 'expense').category, 'below_line');
  assert.equal(classifyT12Line('Occupancy Taxes', 'expense').category, 'opex');
  assert.throws(() => parseT12('a,b\n1,2', 'csv'), /No month columns/);
});

// ---- Rent rolls --------------------------------------------------------------------------------------------------------------------

const mfRoll = (units, { vacant = [], extra = [] } = {}) => csv([
  ['Unit', 'Resident', 'Status', 'Market Rent', 'Monthly Rent', 'Lease Start', 'Lease End'],
  ...Array.from({ length: units }, (_, i) => (vacant.includes(i + 1) ? [`${100 + i}`, 'VACANT', 'Vacant', '$1,300', '', '', ''] : [`${100 + i}`, `Resident ${i + 1}`, 'Occupied', '$1,300', '$1,250.00', '1/1/2026', '6/30/2027'])),
  ...extra,
]);

test('a multifamily rent roll gives occupancy and in-place rent, and keeps no resident name', () => {
  const rr = parseRentRoll(mfRoll(40, { vacant: [3, 17, 29, 40] }), 'csv', { sector: 'multifamily', asOfDate: AS_OF });
  assert.deepEqual(rr.summary, { units: 40, occupiedUnits: 36, vacantUnits: 4, occupancy: 0.9, inPlaceMonthlyRent: 45000, avgInPlaceRent: 1250 });
  assert.deepEqual([rr.usable, rr.flags.length], [true, 0]);
  assert.ok(!JSON.stringify(rr).includes('Resident 1'));
});

test('a messy rent roll: totals row and blank lines skipped; duplicates, vacant-with-rent and expired-but-occupied flagged', () => {
  const text = [
    'Invented Court - Rent Roll as of 12/1/2026', '',
    'Unit,Resident,Status,Monthly Rent,Lease End',
    '101,Resident A,Occupied,"$1,200.00",6/30/2027', '',
    '102,,Vacant,"$1,150.00",',
    '103,Resident B,Occupied,"1,300",9/30/2026',
    '103,Resident C,Occupied,"1,300",3/31/2027',
    '104,Resident D,Occupied,,MTM',
    'Total,,,"$4,950.00",',
  ].join('\n');
  const rr = parseRentRoll(text, 'csv', { sector: 'multifamily', asOfDate: AS_OF });
  assert.deepEqual([rr.units.length, rr.skippedTotals, rr.summary.occupiedUnits, rr.summary.inPlaceMonthlyRent], [5, 1, 4, 3800]);
  assert.deepEqual(codes(rr).sort(), ['duplicate_unit', 'expired_lease_occupied', 'occupied_no_rent', 'vacant_with_rent']);
  assert.match(rr.flags.find((f) => f.code === 'expired_lease_occupied').message, /unit 103.*2026-09-30/);
  assert.equal(rr.units.find((u) => u.unit === '104').monthToMonth, true);
});

const RETAIL_ROLL = csv([
  ['Suite', 'Tenant', 'SF', 'Annual Base Rent', 'Lease Start', 'Lease Expiration', 'Options'],
  ['A', 'Invented Grocer', '30,000', '$450,000', '1/1/2020', '12/10/2031', '2 x 5 yr'],
  ['B', 'Sample Nails', '2,000', '$50,000', '6/1/2022', '12/10/2027', ''],
  ['C', 'Example Pizza', '3,000', '$75,000', '6/1/2021', '6/30/2026', '1 x 5 yr'],
  ['D', 'VACANT', '5,000', '', '', '', ''],
  ['Totals', '', '40,000', '$575,000', '', '', ''],
]);

test('a retail rent roll gives occupancy by area, lease term, rollover by year and the largest tenant', () => {
  const rr = parseRentRoll(RETAIL_ROLL, 'csv', { sector: 'retail', asOfDate: AS_OF });
  const s = rr.summary;
  assert.deepEqual([s.totalSqft, s.occupiedSqft, s.occupancy, s.annualBaseRent], [40000, 35000, 0.875, 575000]);
  // Rent-weighted: (450,000 x 5 + 50,000 x 1 + 75,000 x 0) / 575,000 = 4.0 years (the expired lease counts as no term left).
  assert.equal(s.waltYearsByRent, 4);
  assert.deepEqual(s.rollover.map((b) => [b.year, b.leases, b.sqft, b.annualRent]), [['2027', 1, 2000, 50000], ['2031', 1, 30000, 450000], ['expired_or_month_to_month', 1, 3000, 75000]]);
  assert.deepEqual([s.largestTenant.tenant, s.largestTenant.shareOfRent, s.largestTenant.shareOfSqft], ['Invented Grocer', 0.782609, 0.75]);
  assert.equal(rr.units[0].options, '2 x 5 yr');
  assert.deepEqual(codes(rr), ['expired_lease_occupied']);
});

test('a retail rent column that does not say monthly or annual is not guessed: rent figures are withheld', () => {
  const rr = parseRentRoll(RETAIL_ROLL.replace('Annual Base Rent', 'Base Rent'), 'csv', { sector: 'retail', asOfDate: AS_OF });
  assert.deepEqual([rr.usable, rr.summary.annualBaseRent, rr.summary.waltYearsByRent, rr.summary.occupancy], [false, null, null, 0.875]);
  assert.ok(codes(rr).includes('rent_period_unknown'));
  assert.equal(rr.summary.waltYearsBySqft, 4.34);   // (30,000 x 5 + 2,000 x 1 + 3,000 x 0) / 35,000
  assert.throws(() => parseRentRoll('a,b\n1,2', 'csv', { sector: 'retail', asOfDate: AS_OF }), /No rent-roll header/);
  assert.throws(() => parseRentRoll(RETAIL_ROLL, 'csv', { sector: 'hospitality', asOfDate: AS_OF }), /multifamily or retail/);
});

// ---- Hotel -------------------------------------------------------------------------------------------------------------------------

const hotelCsv = (over = {}) => csv([
  ['Invented Suites - STR style export'],
  ['', ...MONTHS, 'Total'],
  ['Rooms', ...MONTHS.map(() => 100), ''],
  ['Rooms Available', ...MONTHS.map(() => 3000), 36000],
  ['Rooms Sold', ...MONTHS.map(() => 2100), 25200],
  ['Room Revenue', ...MONTHS.map(() => '$294,000'), '$3,528,000'],
  ['Occupancy', ...MONTHS.map(() => '70.0%'), '70.0%'],
  ['ADR', ...MONTHS.map(() => '$140.00'), '$140.00'],
  ['RevPAR', ...MONTHS.map((m) => over[m] ?? '$98.00'), '$98.00'],
]);

test('hotel statistics: rooms, and 12-month occupancy, ADR and RevPAR weighted from room nights', () => {
  const h = parseHotelStats(hotelCsv(), 'csv');
  assert.deepEqual([h.rooms, h.t12, h.usable, h.flags.length, h.periodEnd], [100, { method: 'weighted_from_room_nights', occupancy: 0.7, adr: 140, revpar: 98 }, true, 0, '2026-11-30']);
});

test('RevPAR that is not occupancy x ADR is flagged beyond the tolerance, and not within it', () => {
  const h = parseHotelStats(hotelCsv({ 'Mar-26': '$104.50', 'Apr-26': '$98.30' }), 'csv');
  const f = h.flags.filter((x) => x.code === 'revpar_mismatch');
  assert.deepEqual(f.map((x) => [x.month, x.stated, x.expected]), [['Mar-26', 104.5, 98]]);
});

test('hotel statistics with one month per row are read too; a short year gives no 12-month figure', () => {
  const rows = [['Month', 'Occ %', 'ADR', 'RevPAR'], ...MONTHS.map((m) => [m, '65.0', '120.00', '78.00']), ['Total', '65.0', '120.00', '78.00']];
  const h = parseHotelStats(csv(rows), 'csv');
  assert.deepEqual([h.layout, h.t12, h.rooms], ['months_in_rows', { method: 'stated_total', occupancy: 0.65, adr: 120, revpar: 78 }, null]);
  const short = parseHotelStats(csv(rows.filter((r) => r[0] !== 'Jun-26')), 'csv');
  assert.deepEqual([short.t12, short.usable], [null, false]);
  assert.ok(codes(short).includes('missing_month'));
  assert.equal(parseHotelStats(T12_CSV, 'csv'), null);
});

// ---- The register ------------------------------------------------------------------------------------------------------------------

const room = (over = {}) => {
  const dir = makeDir(), inbox = makeDir();
  openDataRoom({ dir, dealId: 'deal-one', sector: 'multifamily', metro: 'Phoenix', assetId: 'L-100', by: BY, now: NOW, ...over });
  const file = (name, data) => { put(inbox, name, data); return join(inbox, name); };
  const add = (name, data, kind, extra = {}) => registerDocument({ dir, dealId: 'deal-one', file: file(name, data), kind, by: BY, now: NOW, ...extra });
  return { dir, inbox, file, add, dealId: 'deal-one' };
};

test('a room is opened once, for a target metro and a known sector', () => {
  const { dir } = room();
  const reg = readJson(registerPath(dir, 'deal-one'));
  assert.deepEqual([reg.metro, reg.state, reg.sector, reg.assetId, reg.openedBy], ['38060', 'AZ', 'multifamily', 'L-100', BY]);
  const again = (over, pattern) => assert.throws(() => openDataRoom({ dir: makeDir(), dealId: 'deal-two', sector: 'retail', metro: 'Denver', by: BY, ...over }), pattern);
  again({ sector: 'office' }, /Unknown sector/);
  again({ metro: 'Miami' }, /target metros/);
  again({ by: '' }, /--by/);
  again({ dir: join(REPO, 'tmp-data') }, /inside the repository/);
  assert.throws(() => openDataRoom({ dir, dealId: 'deal-one', sector: 'retail', metro: 'Denver', by: BY }), /already open/);
  assert.throws(() => listDocuments({ dir, dealId: 'deal-none' }), /No data room is open/);
});

test('registering stores metadata only: the file is not copied, and a file inside the repository is refused', () => {
  const { dir, add, file, dealId } = room();
  const doc = add('Invented T12.csv', T12_CSV, 't12', { asOf: '2026-11-30' });
  assert.match(doc.id, /^doc-[0-9a-f]{12}$/);
  assert.deepEqual([doc.kind, doc.format, doc.originalName, doc.size, doc.by, doc.asOf, doc.sha256.length], ['t12', 'csv', 'Invented T12.csv', T12_CSV.length, BY, '2026-11-30', 64]);
  assert.deepEqual(readdirSync(join(dir, 'dataroom', dealId)), ['register.json']);
  assert.ok(!JSON.stringify(readJson(registerPath(dir, dealId))).includes('Gross Potential Rent'));
  assert.deepEqual(readJsonl(join(dir, 'audit.jsonl')).map((e) => e.type), ['dataroom_open', 'dataroom_register']);

  const refuse = (args, pattern) => assert.throws(() => registerDocument({ dir, dealId, file: file('x.csv', 'a,b'), kind: 'other', by: BY, now: NOW, ...args }), pattern);
  refuse({ file: join(REPO, 'package.json') }, /inside the repository/);
  refuse({ kind: 'lease' }, /Unknown document kind/);
  refuse({ by: ' ' }, /--by/);
  refuse({ file: file('x.xlsx', 'binary') }, /not a format this reader takes/);
  refuse({ file: file('empty.csv', '') }, /is empty/);
  refuse({ file: join(dir, 'nope.csv') }, /No file at/);
  refuse({ asOf: '2027-01-01' }, /not in the future/);
  refuse({ file: file('same.csv', T12_CSV), kind: 'rent_roll' }, /already registered as t12/);
  assert.equal(listDocuments({ dir, dealId }).length, 1);
});

test('a moved file is a clear error; registering it from its new place keeps the same document; a changed file is refused', () => {
  const { dir, inbox, add, dealId } = room();
  const doc = add('t12.csv', T12_CSV, 't12');
  assert.equal(add('t12.csv', T12_CSV, 't12').duplicate, true);
  renameSync(join(inbox, 't12.csv'), join(inbox, 'moved.csv'));
  assert.throws(() => loadDocument({ dir, dealId, docId: doc.id }), /no longer at .*t12\.csv.*register it again/);
  assert.throws(() => buildPacket({ dir, dealId, asOfDate: AS_OF, playbooks }), /no longer at/);
  const back = registerDocument({ dir, dealId, file: join(inbox, 'moved.csv'), kind: 't12', by: BY, now: NOW });
  assert.deepEqual([back.id, back.relocated, back.originalName], [doc.id, true, 'moved.csv']);
  assert.equal(loadDocument({ dir, dealId, docId: doc.id }).bytes.toString(), T12_CSV);
  writeFileSync(join(inbox, 'moved.csv'), T12_CSV.replace('50000', '55000'));
  assert.throws(() => loadDocument({ dir, dealId, docId: doc.id }), /has changed since it was registered/);
});

// ---- The model path ----------------------------------------------------------------------------------------------------------------

const MODELS = () => ({ ...shippedModels(), [EXTRACT_JOB]: { model: 'claude-haiku-5-5', effort: 'high', maxTokens: 16000 } });
const PDF = '%PDF-1.4 invented appraisal bytes';
const fig = (field, value, unit, page, quote, period = null) => ({ field, value, unit, period, page, quote });
const APPRAISAL = {
  documentDate: { value: '2026-09-15', page: 1, quote: 'Date of value: September 15, 2026' },
  figures: [
    fig('appraised_value_as_is', 5200000, 'usd', 3, 'As-is market value: $5,200,000', 'as is'),
    fig('noi', 350000, 'usd', 41, 'Net Operating Income $350,000', 'year 1 pro forma'),
    fig('cap_rate', 6.5, 'percent', 42, 'capitalized at 6.50%'),
    fig('year_built', 1988, 'count', 12, 'The improvements were built in 1988.'),
    fig('occupancy', 91, 'percent', 14, 'The property was 93% occupied'),          // the quote does not show 91
    fig('property_size_keys', 120, 'count', 2, '120 guest rooms'),                   // wrong sector for this room: stored, never used
    { field: 'loan_balance', value: 4200000, unit: 'usd', period: null, page: 0, quote: 'UPB $4,200,000' },   // no page
    fig('adr', 140, 'percent', 5, 'ADR of 140'),                                      // unit does not fit
  ],
  t12: { months: [], rows: [] },
};

test('a PDF goes to the model as a base64 document block ahead of the text, under a strict schema; every figure comes back unconfirmed', async () => {
  const { dir, add, dealId } = room();
  const doc = add('appraisal.pdf', PDF, 'appraisal', { asOf: '2026-09-15' });   // the date comes from the registration, never from the document's own text
  const client = fakeClient([textReply(APPRAISAL)]);
  const res = await extractDocument({ dir, dealId, docId: doc.id, client, models: MODELS(), by: BY, now: NOW });

  const { params, kind } = client.calls[0];
  assert.equal(client.calls.length, 1);
  assert.deepEqual([kind, params.model, params.max_tokens, params.output_config.effort], ['messages', 'claude-haiku-5-5', 16000, 'high']);
  assert.deepEqual(params.output_config.format, { type: 'json_schema', schema: EXTRACTION_SCHEMA });
  const [block, text] = params.messages[0].content;
  assert.deepEqual(block, { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: Buffer.from(PDF).toString('base64') } });
  assert.equal(text.type, 'text');
  assert.ok(!('citations' in block));   // citations cannot be combined with a JSON schema reply

  assert.equal(res.ok, true);
  assert.deepEqual(res.figures.map((f) => [f.field, f.value, f.page, f.quoteCheck]), [
    ['appraised_value_as_is', 5200000, 3, 'value_in_quote'], ['noi', 350000, 41, 'value_in_quote'], ['cap_rate', 0.065, 42, 'value_in_quote'],
    ['year_built', 1988, 12, 'value_in_quote'], ['occupancy', 0.91, 14, 'value_not_in_quote'], ['property_size_keys', 120, 2, 'value_in_quote'],
  ]);
  assert.ok(res.figures.every((f) => f.source === 'model_extracted' && f.confirmed === false && f.asOf === '2026-09-15' && f.docId === doc.id));
  assert.deepEqual(res.rejected.map((r) => [r.field, r.reason]), [['loan_balance', 'no page number'], ['adr', 'unit "percent" does not fit adr (expected usd)']]);
  // Stated cap rate 6.5% against 350,000 / 5,200,000 = 6.73%: within tolerance, so no flag.
  assert.deepEqual(res.checks, []);
  assert.ok(Math.abs(res.costUsd - (1000 * 0.1 + 500 * 0.5) / 1e6) < 1e-12);
  const stored = loadFigures({ dir, dealId });
  assert.deepEqual([stored.figures.length, stored.runs.length, stored.runs[0].by, stored.runs[0].usage.input_tokens], [6, 1, BY, 1000]);
  assert.ok(readJsonl(join(dir, 'audit.jsonl')).some((e) => e.type === 'dataroom_extract' && e.ok && e.figures === 6));
});

test('extraction fails closed: no job configured, not a PDF, no name, a refusal and an API error are all reported, and nothing is stored as a figure', async () => {
  const { dir, add, dealId } = room();
  const pdf = add('appraisal.pdf', PDF, 'appraisal');
  const t12 = add('t12.csv', T12_CSV, 't12');
  const args = { dir, dealId, docId: pdf.id, client: fakeClient([textReply(APPRAISAL)]), models: MODELS(), by: BY, now: NOW };
  await assert.rejects(extractDocument({ ...args, models: { ...shippedModels(), [EXTRACT_JOB]: undefined } }), new RegExp(`no "${EXTRACT_JOB}" job`));
  await assert.rejects(extractDocument({ ...args, docId: t12.id }), /code reads it directly/);
  await assert.rejects(extractDocument({ ...args, by: '' }), /--by/);
  assert.equal(args.client.calls.length, 0);
  const refused = await extractDocument({ ...args, client: fakeClient([textReply('', { stop_reason: 'refusal', stop_details: { category: 'other' } })]) });
  assert.deepEqual([refused.ok, refused.reason], [false, 'refusal']);
  const down = await extractDocument({ ...args, client: fakeClient([Object.assign(new Error('overloaded'), { status: 529 })]) });
  assert.deepEqual([down.ok, down.reason], [false, 'api_error']);
  const cut = await extractDocument({ ...args, client: fakeClient([textReply('{"figures": [', { stop_reason: 'max_tokens' })]) });
  assert.equal(cut.reason, 'max_tokens');
  const state = loadFigures({ dir, dealId });
  assert.deepEqual([state.figures.length, state.runs.map((r) => r.reason)], [0, ['refusal', 'api_error', 'max_tokens']]);
});

test('the quote must show the number, and figures of one document must agree with each other', () => {
  assert.equal(quoteShowsValue('As-is market value: $5,200,000', 5200000, 'usd'), true);
  assert.equal(quoteShowsValue('value of $5.2 million', 5200000, 'usd'), true);
  assert.equal(quoteShowsValue('capitalized at 6.50%', 6.5, 'percent'), true);
  assert.equal(quoteShowsValue('a rate of 6.5%', 0.065, 'ratio'), true);
  assert.equal(quoteShowsValue('for the 12 months ended', 350000, 'usd'), false);
  assert.equal(quoteShowsValue('The property was 93% occupied', 91, 'percent'), false);
  const f = (field, value) => ({ field, value, quoteCheck: 'value_in_quote' });
  assert.deepEqual(crossCheckFigures([f('noi', 350000), f('egi', 600000), f('operating_expenses', 200000)]).map((x) => x.code), ['noi_components_mismatch']);
  assert.deepEqual(crossCheckFigures([f('occupancy', 0.7), f('adr', 140), f('revpar', 110)]).map((x) => x.code), ['revpar_mismatch']);
  assert.deepEqual(crossCheckFigures([f('noi', 350000), f('appraised_value_as_is', 5000000), f('cap_rate', 0.055)]).map((x) => x.code), ['cap_rate_mismatch']);
  assert.deepEqual(crossCheckFigures([f('noi', 350000), f('noi', 300000), f('egi', 600000), f('operating_expenses', 200000)]), []);   // two NOIs: no telling which pairs
});

test('a scanned T-12 comes back as rows and the same reader adds it up: the model never supplies the total', async () => {
  const { dir, add, dealId } = room();
  const doc = add('scan.pdf', '%PDF-1.4 invented scan', 't12');
  const line = (label, v, page = 1) => ({ label, values: MONTHS.map(() => v), total: v === null ? null : v * 12, page, quote: `${label} ${v ?? ''}`.trim() });
  const t12 = { months: MONTHS, rows: [{ label: 'Income', values: [], total: null, page: 1, quote: 'Income' }, line('Rental Income', 47000), { label: 'Operating Expenses', values: [], total: null, page: 1, quote: 'Operating Expenses' }, line('Real Estate Taxes', 20880), { ...line('Net Operating Income', 26120, 2), total: 999999 }] };
  const res = await extractDocument({ dir, dealId, docId: doc.id, client: fakeClient([textReply({ documentDate: { value: null, page: null, quote: null }, figures: [], t12 })]), models: MODELS(), by: BY, now: NOW });
  assert.deepEqual(res.figures.map((f) => [f.field, f.value, f.quoteCheck, f.page, f.confirmed, f.asOf]), [['noi', 313440, 'computed', 2, false, '2026-11-30'], ['egi', 564000, 'computed', 2, false, '2026-11-30'], ['operating_expenses', 250560, 'computed', 2, false, '2026-11-30']]);
  assert.ok(res.checks.some((c) => c.code === 'total_mismatch' || c.code === 'seller_noi_differs'));   // the transcribed 999,999 is flagged, not used

  const short = { months: MONTHS.slice(1), rows: t12.rows.map((r) => ({ ...r, values: r.values.slice(1) })) };
  const bad = await extractDocument({ dir, dealId, docId: doc.id, client: fakeClient([textReply({ documentDate: { value: null, page: null, quote: null }, figures: [], t12: short })]), models: MODELS(), by: BY, now: NOW });
  assert.deepEqual([bad.figures.length, bad.checks.some((c) => c.code === 'missing_month')], [0, true]);
});

// ---- The packet --------------------------------------------------------------------------------------------------------------------

const TAPE = csv([
  ['Loan ID', 'Property Name', 'Property Type', 'Metro', 'UPB', 'Total Payoff', 'Units', 'Interest Rate', 'Lien Position', 'Status'],
  ['L-100', 'Invented Court Apartments', 'Multifamily', 'Phoenix', '$4,200,000', '$4,450,000', 40, '6.5%', 'First', 'Non-performing'],
  ['L-200', 'Another Invented Asset', 'Retail', 'Denver', '$9,000,000', '', '', '7%', 'First', 'Non-performing'],
]);
const fullRoom = () => {
  const r = room();
  const docs = { tape: r.add('tape.csv', TAPE, 'loan_tape', { asOf: '2026-12-01' }), t12: r.add('t12.csv', T12_CSV, 't12'), roll: r.add('roll.csv', mfRoll(40, { vacant: [3, 17, 29, 40] }), 'rent_roll', { asOf: '2026-12-01' }) };
  return { ...r, docs, build: (over = {}) => buildPacket({ dir: r.dir, dealId: r.dealId, asOfDate: AS_OF, playbooks, ...over }) };
};

test('the packet carries a citation on every number and runs through evaluatePacket', () => {
  const { build, docs } = fullRoom();
  const packet = build();
  assert.deepEqual([packet.schemaVersion, packet.track, packet.assetId, packet.sector, packet.metro, packet.holderKind], ['1.0', 'sourcing_handoff', 'L-100', 'multifamily', '38060', 'bank']);
  const f = packet.facts;
  assert.deepEqual([f.loan_balance.value, f.total_owed_payoff.value, f.loan_rate.value, f.lien_position.value, f.property_size.value, f.noi_t12.value, f.occupancy.value, f.in_place_rents.value],
    [4200000, 4450000, 0.065, 'first', 40, 313440, 0.9, 1250]);
  for (const [k, fact] of Object.entries(f)) {
    const c = fact.citation;
    assert.ok(c.docId && c.kind && c.locator && c.quote && c.confirmed === true, k);
    assert.ok(fact.evidenceRef.startsWith(c.docId) && fact.source.startsWith('dataroom:') && /^\d{4}-\d{2}-\d{2}$/.test(fact.asOf), k);
  }
  assert.deepEqual([f.noi_t12.citation.docId, f.noi_t12.asOf, f.loan_balance.citation.locator, f.property_size.citation.kind], [docs.t12.id, '2026-11-30', 'row 2', 'rent_roll']);
  assert.match(f.loan_balance.quote, /L-100.*\$4,200,000/);
  assert.match(f.noi_t12.quote, /Net Operating Income.*EGI 564000 less operating expenses 250560/);
  assert.deepEqual(f.property_size.corroboratedBy, [`${docs.tape.id}#row 2`]);   // the tape's 40 units agrees with the rent roll
  assert.deepEqual([packet.conflicts, packet.flags], [[], []]);
  assert.equal(packet.sourcingSignoff, undefined);

  const ev = evaluatePacket({ packet, playbooks, metros, asOfDate: AS_OF });
  assert.equal(ev.ok, true, JSON.stringify(ev.validation));
  assert.deepEqual([ev.baseRun.ncf, ev.readiness.missingRequired, ev.provisional], [313440 - 40 * 250, [], true]);
  assert.ok(ev.baseRun.exits.foreclose.maxBid > 0);
  assert.ok(buildAllowedNumberSet({ evaluation: ev, packet }).dollars.includes(313440));
});

test('gaps list the documents and fields still missing, as a request a principal can send', () => {
  const { build } = fullRoom();
  const packet = build();
  assert.deepEqual(packet.gaps.filter((g) => g.type === 'document').map((g) => g.id), ['appraisal', 'pca']);
  assert.deepEqual(packet.gaps.filter((g) => g.type === 'field').map((g) => [g.field, g.state]), [['deferred_capex', 'missing'], ['year_built', 'missing']]);
  const list = renderRequestList(packet);
  assert.match(list, /Needed before a final bid:\n {2}1\. Most recent appraisal/);
  assert.match(list, /Year built/);
  assert.ok(!/Estimate of deferred maintenance/.test(list));   // the condition assessment being requested already covers it
  assert.match(list, /Nothing is sent automatically/);

  const empty = room({ sector: 'hospitality' });
  const bare = buildPacket({ dir: empty.dir, dealId: empty.dealId, asOfDate: AS_OF, playbooks });
  assert.deepEqual(bare.gaps.filter((g) => g.type === 'document').map((g) => g.id), ['loan', 't12', 'str', 'appraisal', 'pca']);
  assert.match(renderRequestList(bare), /Needed to price the loan:\n {2}1\. Current payoff statement[\s\S]*STR report/);
  assert.equal(evaluatePacket({ packet: bare, playbooks, metros, asOfDate: AS_OF }).ok, true);   // an empty room still validates; it is just not ready
});

test('two documents that disagree are a conflict: neither value is used until a principal chooses, and the choice is on the record', () => {
  const r = room();
  const tape = r.add('tape.csv', TAPE, 'loan_tape', { asOf: '2026-12-01' });
  const roll = r.add('roll.csv', mfRoll(38), 'rent_roll', { asOf: '2026-12-01' });
  const build = () => buildPacket({ dir: r.dir, dealId: r.dealId, asOfDate: AS_OF, playbooks });
  const before = build();
  assert.ok(!('property_size' in before.facts));
  assert.deepEqual(before.conflicts.map((c) => [c.field, c.status, c.values.map((v) => [v.value, v.kind])]), [['property_size', 'unresolved', [[40, 'loan_tape'], [38, 'rent_roll']]]]);
  assert.deepEqual(before.gaps.find((g) => g.field === 'property_size').state, 'conflict_unresolved');
  assert.match(before.nextSteps.join('\n'), /Settle property_size: 40 in doc-.* against 38 in doc-/);
  assert.match(renderRequestList(before), /Please clarify:\n {2}1\. Number of units.*40 \(loan tape\) and 38 \(rent roll\)/);
  assert.match(renderDataRoomSummary(before), /property_size \[unresolved\]/);

  assert.throws(() => resolveConflict({ dir: r.dir, dealId: r.dealId, field: 'property_size', docId: roll.id, by: BY, reason: '' }), /--reason/);
  assert.throws(() => resolveConflict({ dir: r.dir, dealId: r.dealId, field: 'property_size', docId: 'doc-nope', by: BY, reason: 'x' }), /No document/);
  resolveConflict({ dir: r.dir, dealId: r.dealId, field: 'property_size', docId: roll.id, by: BY, reason: 'Counted on site; two units were combined.', now: NOW });
  const after = build();
  assert.deepEqual([after.facts.property_size.value, after.facts.property_size.citation.docId, after.conflicts[0].status, after.conflicts[0].resolution.by], [38, roll.id, 'resolved', BY]);
  assert.ok(tape.id !== roll.id);
});

test('model-extracted figures stay out of the usable numbers until confirmed; a confirmed appraisal NOI then conflicts with the T-12', async () => {
  const { dir, dealId, add, build, docs } = fullRoom();
  const pdf = add('appraisal.pdf', PDF, 'appraisal', { asOf: '2026-09-15' });
  const awaiting = build();
  assert.equal(awaiting.documents.find((d) => d.id === pdf.id).status, 'awaiting_extraction');
  assert.match(awaiting.nextSteps.join('\n'), new RegExp(`Extract ${pdf.id}`));

  const res = await extractDocument({ dir, dealId, docId: pdf.id, client: fakeClient([textReply(APPRAISAL)]), models: MODELS(), by: BY, now: NOW });
  const id = (field) => res.figures.find((f) => f.field === field).id;
  const unconfirmed = build();
  assert.ok(!('year_built' in unconfirmed.facts) && !('appraised_value_as_is' in unconfirmed.facts));
  assert.deepEqual([unconfirmed.facts.noi_t12.value, unconfirmed.facts.noi_t12.citation.docId], [313440, docs.t12.id]);   // the code-read T-12 still stands
  assert.deepEqual(unconfirmed.conflicts.map((c) => [c.field, c.status]), [['noi_t12', 'awaiting_confirmation']]);
  assert.deepEqual(unconfirmed.gaps.find((g) => g.field === 'year_built').state, 'awaiting_confirmation');
  const out = unconfirmed.excluded.map((e) => [e.field, e.reason.slice(0, 9)]);
  assert.ok(out.some(([field, why]) => field === 'year_built' && why === 'extracted') && out.some(([field, why]) => field === 'occupancy' && why === 'the quote'));
  assert.ok(!unconfirmed.excluded.some((e) => e.value === 120));   // the hotel room count does not belong to an apartment room
  assert.match(unconfirmed.nextSteps.join('\n'), /Confirm or reject 4 model-extracted figure/);
  assert.ok(!/Year built/.test(renderRequestList(unconfirmed)));   // it is in the room: a principal confirms it, the seller is not asked again
  const ev = evaluatePacket({ packet: unconfirmed, playbooks, metros, asOfDate: AS_OF });
  assert.ok(ev.ok && ev.readiness.missingCriticalSector.includes('year_built'));

  assert.throws(() => confirmFigure({ dir, dealId, figureId: id('occupancy'), by: BY, now: NOW }), /quote does not show that number/);
  assert.throws(() => confirmFigure({ dir, dealId, figureId: id('year_built'), by: '' }), /--by/);
  assert.throws(() => confirmFigure({ dir, dealId, figureId: 'fig-nope', by: BY }), /No extracted figure/);
  const done = confirmFigure({ dir, dealId, figureId: id('year_built'), by: BY, now: NOW });
  assert.deepEqual([done.confirmed, done.confirmedBy, done.confirmedAt], [true, BY, NOW.toISOString()]);
  const one = build();
  assert.deepEqual([one.facts.year_built.value, one.facts.year_built.citation.locator, one.facts.year_built.citation.basis, one.facts.year_built.asOf], [1988, 'page 12', 'model_extracted', '2026-09-15']);
  assert.match(renderDataRoomSummary(one), /year_built: 1988 .*page 12 \(model-extracted, confirmed\)/);

  confirmFigure({ dir, dealId, figureId: id('noi'), by: BY, now: NOW });
  const clash = build();
  assert.ok(!('noi_t12' in clash.facts));
  assert.deepEqual(clash.conflicts.map((c) => [c.field, c.status, c.values.map((v) => v.value)]), [['noi_t12', 'unresolved', [313440, 350000]]]);
  assert.ok(evaluatePacket({ packet: clash, playbooks, metros, asOfDate: AS_OF }).readiness.missingRequired.includes('noi_t12'));

  // A re-run replaces unconfirmed figures and keeps what a principal confirmed.
  const again = await extractDocument({ dir, dealId, docId: pdf.id, client: fakeClient([textReply({ ...APPRAISAL, figures: [fig('pip_estimate', 250000, 'usd', 50, 'PIP estimated at $250,000')] })]), models: MODELS(), by: BY, now: NOW });
  assert.equal(again.figures.length, 1);
  assert.deepEqual(loadFigures({ dir, dealId }).figures.map((f) => [f.field, f.confirmed]).sort(), [['noi', true], ['pip_estimate', false], ['year_built', true]]);
});

test('a document that cannot be read, a blocked statement and an undated document are flagged in the packet, never passed through', () => {
  const r = room();
  const noiIndex = T12_ROWS.findIndex((row) => row[0] === 'Net Operating Income');
  const eleven = csv(T12_ROWS.map((row) => (row.length > 2 ? row.filter((_, k) => k !== 12) : row)));
  r.add('t12.csv', eleven, 't12');
  r.add('roll.csv', 'nothing,useful\n1,2', 'rent_roll');
  r.add('notes.txt', 'Invented broker notes.', 'other');
  const undated = r.add('roll2.csv', mfRoll(40), 'rent_roll');
  const packet = buildPacket({ dir: r.dir, dealId: r.dealId, asOfDate: AS_OF, playbooks });
  assert.ok(noiIndex > 0 && !('noi_t12' in packet.facts));
  assert.deepEqual([...new Set(packet.flags.map((f) => `${f.code}:${f.severity}`))].sort(), ['document_date_unknown:warn', 'missing_month:block', 'seller_noi_differs:warn', 'total_mismatch:warn', 'unreadable_document:block']);
  assert.deepEqual(packet.flags.filter((f) => f.code === 'document_date_unknown').map((f) => f.docId), [undated.id]);
  assert.equal(packet.facts.occupancy.asOf, AS_OF);   // dated the day it was registered, and flagged
  assert.deepEqual(packet.documents.map((d) => d.status), ['read', 'unreadable', 'not_read', 'read']);
  assert.equal(packet.gaps.find((g) => g.field === 'noi_t12').state, 'withheld');
  assert.ok(packet.excluded.some((e) => e.field === 'noi_t12' && /blocking flag/.test(e.reason)));
  const summary = renderDataRoomSummary(packet);
  assert.match(summary, /\[BLOCK\] doc-[0-9a-f]{12} missing_month/);
  assert.match(summary, /NOT USABLE as a trailing-12 NOI/);
  assert.throws(() => buildPacket({ dir: r.dir, dealId: r.dealId, asOfDate: '12/10/2026', playbooks }), /asOfDate/);
});

test('a hotel room: the STR export supplies occupancy, rooms and the STR fact; a retail room: the rollover schedule', () => {
  const h = room({ sector: 'hospitality', assetId: null });
  h.add('str.csv', hotelCsv(), 'str_report');
  const hp = buildPacket({ dir: h.dir, dealId: h.dealId, asOfDate: AS_OF, playbooks });
  assert.deepEqual([hp.facts.occupancy.value, hp.facts.property_size.value, hp.facts.hotel_str_occupancy_adr_revpar.value], [0.7, 100, { occupancy: 0.7, adr: 140, revpar: 98, method: 'weighted_from_room_nights' }]);
  assert.equal(hp.facts.occupancy.asOf, '2026-11-30');
  assert.equal(evaluatePacket({ packet: hp, playbooks, metros, asOfDate: AS_OF }).ok, true);

  const s = room({ sector: 'retail', metro: 'Denver', assetId: null });
  s.add('roll.csv', RETAIL_ROLL, 'rent_roll', { asOf: '2026-12-01' });
  const sp = buildPacket({ dir: s.dir, dealId: s.dealId, asOfDate: AS_OF, playbooks });
  assert.deepEqual([sp.facts.property_size.value, sp.facts.occupancy.value, sp.facts.lease_rollover_schedule.value.waltYearsByRent, sp.facts.base_rent_annual.value], [40000, 0.875, 4, 575000]);
  assert.equal(sp.facts.lease_rollover_schedule.value.rollover.length, 3);
  assert.equal(evaluatePacket({ packet: sp, playbooks, metros, asOfDate: AS_OF }).ok, true);
  assert.match(renderDataRoomSummary(sp), /largest tenant Invented Grocer/);
});

test('the packet is tagged with its method version when methods.json names the element, and untagged otherwise', () => {
  const { build } = fullRoom();
  const shipped = loadJson('methods.json');
  const withElement = { ...shipped, elements: { ...shipped.elements, [METHOD_ELEMENT]: { label: 'Data-room reading', champion: 'v1', challenger: null, challengerShare: 0, results: ['right', 'wrong'], good: ['right'] } } };
  assert.deepEqual(build({ methods: withElement }).method, { element: METHOD_ELEMENT, version: 'v1' });
  assert.equal(build().method, null);
  assert.equal(existsSync(join(REPO, 'dataroom')), false);   // nothing was ever written inside the repository
});
