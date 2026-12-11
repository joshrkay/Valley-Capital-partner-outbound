// Data-room reading, part 2 (docs/data-room.md): rent rolls (multifamily units, retail tenants) and hotel operating statistics
// (occupancy, ADR, RevPAR). Pure code over the rows src/dataroom-parse.mjs reads: no model, no network, no file access.
// A multifamily resident's name is never kept: only whether the unit is let. Retail tenants are businesses and are kept by name.
import { readTable, parseAmount, parseRatio, parseDate, monthLabel, isTotalHeading, findMonthHeader, monthCoverage, headerKey, normLabel, quoteOf, flag, r2, r6, MONTHS_IN_T12 } from './dataroom-parse.mjs';

const DAYS_PER_YEAR = 365.25;
const DAY_MS = 86400000;
const MONTHS_PER_YEAR = 12;
// [CONFIRM] RevPAR should equal occupancy x ADR. A gap above both of these (dollars, and share of RevPAR) is flagged.
export const REVPAR_TOLERANCE_USD = 0.5;
export const REVPAR_TOLERANCE_PCT = 0.01;
export const OCCUPANCY_TOLERANCE = 0.005;
const MAX_PLAUSIBLE_KEYS = 5000;   // a "Rooms" line above this is rooms revenue, not a room count

// ---- 1. Rent roll -------------------------------------------------------------------------------------------------------------------
const RENT_ROLL_COLUMNS = Object.freeze({
  unit: ['unit', 'unitno', 'unitnumber', 'unitid', 'suite', 'suiteno', 'ste', 'space', 'apt', 'apartment', 'bldgunit'],
  tenant: ['tenant', 'tenantname', 'resident', 'residentname', 'name', 'lessee', 'occupant', 'dba'],
  sqft: ['sqft', 'sf', 'squarefeet', 'area', 'gla', 'rentablesf', 'nra', 'rsf', 'unitsf', 'unitsqft', 'size'],
  rentMonthly: ['monthlyrent', 'rentmonthly', 'monthlybaserent', 'currentrent', 'actualrent', 'inplacerent', 'leaserent', 'contractrent', 'chargedrent', 'rentmo'],
  rentAnnual: ['annualrent', 'annualbaserent', 'baserentannual', 'annualbase', 'yearlyrent', 'rentannual', 'rentyr'],
  rentPsf: ['rentpsf', 'baserentpsf', 'psf', 'rentsf', 'annualrentpsf', 'rentpersf'],
  rentBare: ['rent', 'baserent'],
  marketRent: ['marketrent', 'market'],
  leaseStart: ['leasestart', 'leasestartdate', 'leasefrom', 'start', 'commencement', 'commencementdate', 'movein', 'moveindate', 'leasebegin'],
  leaseEnd: ['leaseend', 'leaseenddate', 'leaseto', 'expiration', 'expirationdate', 'leaseexpiration', 'expiry', 'leaseexpiry', 'end', 'expires', 'leaseexp'],
  options: ['options', 'option', 'renewaloptions', 'renewal'],
  status: ['status', 'occupancy', 'occupancystatus', 'unitstatus', 'occvac'],
});
const TOTALS_ROW = /^(grand )?(total|totals|subtotal|summary|average|averages|count)\b/;
const NOT_LET = /vacant|\bvac\b|\bdown\b|model|unrentable|offline/;
const MONTH_TO_MONTH = /^(mtm|m2m|month to month|holdover)$/;

function rentRollHeader(rows) {
  for (let i = 0; i < rows.length; i++) {
    const cols = {};
    rows[i].cells.forEach((c, col) => {
      const k = headerKey(c);
      const name = Object.keys(RENT_ROLL_COLUMNS).find((n) => RENT_ROLL_COLUMNS[n].includes(k));
      if (name && !(name in cols)) cols[name] = col;
    });
    if (('unit' in cols || 'tenant' in cols) && Object.keys(cols).length >= 2) return { index: i, row: rows[i].row, cols, cells: rows[i].cells };
  }
  return null;
}

// Monthly rent for a row, and how it was reached. A bare "Rent" column is monthly on an apartment roll; on a retail roll it could be
// monthly, annual or per square foot, so it is not guessed (period 'unknown').
function rentOf(get, sector, sqft) {
  const first = (name) => (get(name) === '' ? null : parseAmount(get(name)));
  const from = (annual, period) => ({ monthly: r2(annual / MONTHS_PER_YEAR), annual: r2(annual), period });
  if (first('rentMonthly') !== null) return { monthly: first('rentMonthly'), annual: r2(first('rentMonthly') * MONTHS_PER_YEAR), period: 'monthly' };
  if (first('rentAnnual') !== null) return from(first('rentAnnual'), 'annual');
  if (first('rentPsf') !== null && sqft !== null) return from(first('rentPsf') * sqft, 'annual_psf');
  if (first('rentBare') !== null) return sector === 'multifamily' ? { monthly: first('rentBare'), annual: r2(first('rentBare') * MONTHS_PER_YEAR), period: 'monthly' } : { monthly: null, annual: null, period: 'unknown', raw: first('rentBare') };
  return { monthly: null, annual: null, period: null };
}

function readRentRollRows(rows, header, sector, asOfDate, flags) {
  const out = [];
  let skippedTotals = 0;
  const cell = (r, name) => (name in header.cols ? (r.cells[header.cols[name]] ?? '') : '');
  for (const r of rows.slice(header.index + 1)) {
    const get = (name) => cell(r, name);
    const unitRaw = get('unit'), tenantRaw = get('tenant');
    if (TOTALS_ROW.test(normLabel(r.cells.find(Boolean)))) { skippedTotals++; continue; }
    if (!unitRaw && !tenantRaw) continue;
    const sqft = get('sqft') === '' ? null : parseAmount(get('sqft'));
    const rent = rentOf(get, sector, sqft);
    const statusRaw = normLabel(get('status'));
    const vacant = NOT_LET.test(statusRaw) || /^vacant\b/.test(normLabel(tenantRaw)) || (!('status' in header.cols) && !tenantRaw && ('tenant' in header.cols || !((rent.monthly ?? rent.raw ?? 0) > 0)));   // no status column: no tenant and no rent is a vacant unit, not an occupied one
    const endRaw = get('leaseEnd');
    const leaseEnd = parseDate(endRaw);
    const unit = unitRaw || `row ${r.row}`;
    const row = {
      row: r.row, unit, vacant, sqft, monthlyRent: rent.monthly, annualRent: rent.annual, rentPeriod: rent.period,
      marketRent: get('marketRent') === '' ? null : parseAmount(get('marketRent')),
      leaseStart: parseDate(get('leaseStart')), leaseEnd, monthToMonth: MONTH_TO_MONTH.test(normLabel(endRaw)),
      options: get('options') || null, quote: quoteOf(sector === 'multifamily' ? r.cells.filter((_, i) => i !== header.cols.tenant) : r.cells),
      ...(sector === 'retail' ? { tenant: vacant ? null : (tenantRaw || null) } : {}),
    };
    const where = `Row ${r.row} (${sector === 'retail' ? 'suite' : 'unit'} ${unit})`;
    if (vacant && (rent.monthly ?? rent.raw ?? 0) > 0) flags.push(flag('vacant_with_rent', 'warn', `${where} is shown vacant but carries rent. Its rent is not counted as in place.`, { row: r.row }));
    if (!vacant && leaseEnd && leaseEnd < asOfDate) flags.push(flag('expired_lease_occupied', 'warn', `${where} is shown occupied on a lease that ended ${leaseEnd}. Ask whether it is month to month, a holdover, or renewed.`, { row: r.row }));
    if (!vacant && endRaw && !leaseEnd && !row.monthToMonth) flags.push(flag('unreadable_date', 'warn', `${where} has a lease end that is not a date ("${endRaw}").`, { row: r.row }));
    if (!vacant && rent.period !== 'unknown' && !(rent.monthly > 0)) flags.push(flag('occupied_no_rent', 'warn', `${where} is shown occupied with no rent.`, { row: r.row }));
    out.push(row);
  }
  const seen = new Map();
  for (const x of out) {
    const k = headerKey(x.unit);
    if (seen.has(k)) flags.push(flag('duplicate_unit', 'warn', `${sector === 'retail' ? 'Suite' : 'Unit'} ${x.unit} appears on rows ${seen.get(k)} and ${x.row}. Both rows are counted: ask the seller which is right.`, { rows: [seen.get(k), x.row] }));
    else seen.set(k, x.row);
  }
  return { units: out, skippedTotals };
}

function multifamilySummary(units) {
  const let_ = units.filter((u) => !u.vacant);
  const rents = let_.filter((u) => u.monthlyRent > 0);
  const inPlaceMonthly = r2(rents.reduce((a, u) => a + u.monthlyRent, 0));
  return {
    units: units.length, occupiedUnits: let_.length, vacantUnits: units.length - let_.length,
    occupancy: units.length ? r6(let_.length / units.length) : null,
    inPlaceMonthlyRent: inPlaceMonthly, avgInPlaceRent: rents.length ? r2(inPlaceMonthly / rents.length) : null,
  };
}

const yearsBetween = (from, to) => (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS / DAYS_PER_YEAR;

function retailSummary(units, asOfDate, flags) {
  const let_ = units.filter((u) => !u.vacant);
  const sizes = units.every((u) => u.sqft > 0);
  if (!sizes) flags.push(flag('missing_sqft', 'block', 'At least one suite has no square footage, so occupancy by area and total size are withheld.'));
  if (let_.some((u) => u.rentPeriod === 'unknown')) flags.push(flag('rent_period_unknown', 'block', 'The rent column does not say whether it is monthly, annual or per square foot. Rent totals, rent shares and rent-weighted lease term are withheld; ask the seller which it is.'));
  const rentKnown = let_.length > 0 && let_.every((u) => u.monthlyRent !== null);
  const totalSqft = sizes ? units.reduce((a, u) => a + u.sqft, 0) : null;
  const occupiedSqft = sizes ? let_.reduce((a, u) => a + u.sqft, 0) : null;
  const annual = (u) => u.annualRent;
  const annualBaseRent = rentKnown ? r2(let_.reduce((a, u) => a + annual(u), 0)) : null;
  const dated = let_.filter((u) => u.leaseEnd);
  const undated = let_.filter((u) => !u.leaseEnd);
  if (undated.length) flags.push(flag('no_lease_expiry', 'warn', `${undated.length} occupied suite(s) have no lease end (${undated.map((u) => u.unit).join(', ')}). They are left out of the lease-term average and shown as their own line in the rollover.`));
  const remaining = (u) => Math.max(0, yearsBetween(asOfDate, u.leaseEnd));
  const weighted = (weight) => { const w = dated.reduce((a, u) => a + weight(u), 0); return w > 0 ? r2(dated.reduce((a, u) => a + weight(u) * remaining(u), 0) / w) : null; };

  const bucketOf = (u) => (!u.leaseEnd ? 'no_expiry_stated' : (u.leaseEnd < asOfDate ? 'expired_or_month_to_month' : u.leaseEnd.slice(0, 4)));
  const buckets = new Map();
  for (const u of let_) {
    const b = buckets.get(bucketOf(u)) ?? { year: bucketOf(u), leases: 0, sqft: 0, annualRent: 0 };
    buckets.set(b.year, { ...b, leases: b.leases + 1, sqft: b.sqft + (u.sqft ?? 0), annualRent: rentKnown ? r2(b.annualRent + annual(u)) : null });
  }
  const rollover = [...buckets.values()].sort((a, b) => a.year.localeCompare(b.year)).map((b) => ({ ...b, sqft: sizes ? b.sqft : null, shareOfRent: rentKnown && annualBaseRent > 0 ? r6(b.annualRent / annualBaseRent) : null }));

  const byTenant = new Map();
  for (const u of let_) {
    const k = normLabel(u.tenant) || `suite ${u.unit}`;
    const t = byTenant.get(k) ?? { tenant: u.tenant ?? `(unnamed, suite ${u.unit})`, suites: [], sqft: 0, annualRent: 0 };
    byTenant.set(k, { ...t, suites: [...t.suites, u.unit], sqft: t.sqft + (u.sqft ?? 0), annualRent: rentKnown ? r2(t.annualRent + annual(u)) : null });
  }
  const rank = (t) => (rentKnown ? t.annualRent : t.sqft);
  const top = [...byTenant.values()].sort((a, b) => rank(b) - rank(a))[0] ?? null;
  return {
    suites: units.length, occupiedSuites: let_.length, totalSqft, occupiedSqft, occupancy: sizes && totalSqft > 0 ? r6(occupiedSqft / totalSqft) : null,
    annualBaseRent, waltYearsByRent: rentKnown ? weighted(annual) : null, waltYearsBySqft: sizes ? weighted((u) => u.sqft) : null, rollover,
    largestTenant: top ? { tenant: top.tenant, suites: top.suites, sqft: sizes ? top.sqft : null, annualRent: top.annualRent, shareOfRent: rentKnown && annualBaseRent > 0 ? r6(top.annualRent / annualBaseRent) : null, shareOfSqft: sizes && totalSqft > 0 ? r6(top.sqft / totalSqft) : null } : null,
  };
}

// rows from readTable. sector: 'multifamily' or 'retail'. asOfDate decides which leases have already ended.
export function analyzeRentRoll(rows, { sector, asOfDate }) {
  if (sector !== 'multifamily' && sector !== 'retail') throw new Error(`A rent roll is read for multifamily or retail, not "${sector}".`);
  if (!parseDate(asOfDate)) throw new Error('asOfDate must be a valid YYYY-MM-DD date.');
  const header = rentRollHeader(rows);
  if (!header) throw new Error('No rent-roll header row found. It needs a Unit, Suite or Tenant column and at least one more recognised column (rent, square feet, lease dates, status).');
  const flags = [];
  const { units, skippedTotals } = readRentRollRows(rows, header, sector, asOfDate, flags);
  if (!units.length) flags.push(flag('no_units', 'block', 'The rent roll has a header but no unit rows.'));
  const summary = sector === 'multifamily' ? multifamilySummary(units) : retailSummary(units, asOfDate, flags);
  return { kind: 'rent_roll', sector, asOfDate, headerRow: header.row, columns: Object.keys(header.cols), units, skippedTotals, summary, flags, usable: !flags.some((f) => f.severity === 'block') };
}

export const parseRentRoll = (text, format, opts) => analyzeRentRoll(readTable(text, format), opts);

// ---- 2. Hotel statistics ------------------------------------------------------------------------------------------------------------
const HOTEL_METRICS = Object.freeze({
  occupancy: ['occ', 'occupancy', 'occupancypct', 'occupancypercent', 'occupancyrate'],
  adr: ['adr', 'averagedailyrate', 'avgdailyrate', 'averagerate'],
  revpar: ['revpar', 'revenueperavailableroom'],
  roomsAvailable: ['roomsavailable', 'availablerooms', 'roomnightsavailable', 'supply'],
  roomsSold: ['roomssold', 'roomnightssold', 'occupiedrooms', 'demand'],
  roomRevenue: ['roomrevenue', 'roomsrevenue', 'revenue'],
  rooms: ['keys', 'numberofrooms', 'numberofkeys', 'roomcount', 'totalrooms', 'totalkeys', 'guestrooms', 'rooms'],
});
const metricOf = (cell) => { const k = headerKey(cell); return Object.keys(HOTEL_METRICS).find((n) => HOTEL_METRICS[n].includes(k)) ?? null; };
const readMetric = (name, raw) => (raw === '' || raw === undefined ? null : (name === 'occupancy' ? parseRatio(raw) : parseAmount(raw)));

// Layout A: months across the top, one metric per row. Layout B: one month per row, metrics across the top.
function hotelGrid(rows) {
  const a = findMonthHeader(rows);
  if (a) {
    const metricRows = rows.slice(a.index + 1).map((r) => ({ r, name: metricOf(r.cells.slice(0, a.firstMonthCol).filter(Boolean).pop() ?? '') })).filter((x) => x.name);
    const months = a.months.map((m) => ({ ...m, locator: `row ${a.row}, column "${m.label}"`, values: {} }));
    const stated = {};
    for (const { r, name } of metricRows) {
      a.months.forEach((m, i) => { if (!(name in months[i].values)) months[i].values[name] = readMetric(name, r.cells[m.col]); });
      if (a.totalCol !== null && !(name in stated)) stated[name] = readMetric(name, r.cells[a.totalCol]);
    }
    return { layout: 'months_in_columns', headerRow: a.row, months, stated, metricRows: metricRows.map((x) => ({ name: x.name, row: x.r.row, quote: quoteOf(x.r.cells) })) };
  }
  for (let i = 0; i < rows.length; i++) {
    const cols = rows[i].cells.map((c, col) => ({ col, name: metricOf(c) })).filter((x) => x.name);
    if (cols.length < 2) continue;
    const months = [];
    let stated = {};
    for (const r of rows.slice(i + 1)) {
      const values = Object.fromEntries(cols.map((c) => [c.name, readMetric(c.name, r.cells[c.col])]));
      const m = monthLabel(r.cells[0]);
      if (m) months.push({ ...m, label: r.cells[0], col: null, locator: `row ${r.row}`, quote: quoteOf(r.cells), values });
      else if (isTotalHeading(r.cells[0])) stated = values;
    }
    if (months.length) return { layout: 'months_in_rows', headerRow: rows[i].row, months, stated, metricRows: [] };
  }
  return null;
}

const revparGap = (occ, adr, revpar) => { const expected = occ * adr; const gap = Math.abs(revpar - expected); return gap > REVPAR_TOLERANCE_USD && gap > REVPAR_TOLERANCE_PCT * Math.abs(revpar) ? r2(expected) : null; };

// The room count: a constant whole number on a Rooms / Keys line. A "Rooms" line that varies or is large is rooms revenue.
function roomCount(grid) {
  const values = grid.months.map((m) => m.values.rooms).filter((v) => v !== null && v !== undefined);
  const one = values.length && values.every((v) => v === values[0]) ? values[0] : (grid.stated.rooms ?? null);
  return Number.isInteger(one) && one > 0 && one <= MAX_PLAUSIBLE_KEYS ? one : null;
}

// rows from readTable: a STR-style export or the statistics block of a hotel T-12. Returns null when the rows carry no hotel
// statistics at all (so a plain financial T-12 can be offered to this reader without raising an error).
export function analyzeHotelStats(rows) {
  const grid = hotelGrid(rows);
  const has = (name) => grid?.months.some((m) => typeof m.values[name] === 'number');
  if (!grid || !(has('occupancy') || has('adr') || has('revpar') || has('roomsSold'))) return null;
  const coverage = monthCoverage(grid.months.map((m) => ({ label: m.label, month: m.month, year: m.year, ordinal: m.ordinal })));
  const flags = [...coverage.flags];
  const num = (v) => typeof v === 'number';
  for (const m of grid.months) {
    const v = m.values;
    if (num(v.occupancy) && num(v.adr) && num(v.revpar)) {
      const expected = revparGap(v.occupancy, v.adr, v.revpar);
      if (expected !== null) flags.push(flag('revpar_mismatch', 'warn', `${m.label}: RevPAR is stated as ${v.revpar} but occupancy ${v.occupancy} x ADR ${v.adr} is ${expected}.`, { month: m.label, stated: v.revpar, expected }));
    }
    if (num(v.occupancy) && num(v.roomsSold) && v.roomsAvailable > 0 && Math.abs(v.occupancy - v.roomsSold / v.roomsAvailable) > OCCUPANCY_TOLERANCE) {
      flags.push(flag('occupancy_mismatch', 'warn', `${m.label}: occupancy is stated as ${v.occupancy} but rooms sold / rooms available is ${r6(v.roomsSold / v.roomsAvailable)}.`, { month: m.label }));
    }
  }
  const all = (name) => grid.months.every((m) => num(m.values[name]));
  const sum = (name) => grid.months.reduce((a, m) => a + m.values[name], 0);
  let t12 = null;
  if (all('roomsAvailable') && all('roomsSold') && all('roomRevenue') && sum('roomsAvailable') > 0 && sum('roomsSold') > 0) {
    t12 = { method: 'weighted_from_room_nights', occupancy: r6(sum('roomsSold') / sum('roomsAvailable')), adr: r2(sum('roomRevenue') / sum('roomsSold')), revpar: r2(sum('roomRevenue') / sum('roomsAvailable')) };
  } else if (num(grid.stated.occupancy) && num(grid.stated.adr) && num(grid.stated.revpar)) {
    t12 = { method: 'stated_total', occupancy: grid.stated.occupancy, adr: grid.stated.adr, revpar: grid.stated.revpar };
  } else if (all('occupancy') && all('adr') && all('revpar')) {
    const mean = (name) => sum(name) / grid.months.length;
    t12 = { method: 'simple_average_of_months', occupancy: r6(mean('occupancy')), adr: r2(mean('adr')), revpar: r2(mean('revpar')) };
    flags.push(flag('unweighted_average', 'info', 'No room-night counts or stated total: the 12-month occupancy, ADR and RevPAR are plain averages of the months, which overweights short and slow months.'));
  } else {
    flags.push(flag('incomplete_hotel_stats', 'block', 'Occupancy, ADR and RevPAR are not all present for every month, so no 12-month figure is stated.'));
  }
  if (t12) {
    const expected = revparGap(t12.occupancy, t12.adr, t12.revpar);
    if (expected !== null) flags.push(flag('revpar_mismatch', 'warn', `12 months: RevPAR ${t12.revpar} but occupancy ${t12.occupancy} x ADR ${t12.adr} is ${expected}.`, { month: 'total', stated: t12.revpar, expected }));
  }
  const usable = !flags.some((f) => f.severity === 'block') && grid.months.length === MONTHS_IN_T12;
  return {
    kind: 'hotel_stats', layout: grid.layout, headerRow: grid.headerRow, periodEnd: coverage.periodEnd,
    months: grid.months.map((m) => ({ label: m.label, locator: m.locator, ...m.values })), metricRows: grid.metricRows,
    rooms: roomCount(grid), t12: usable ? t12 : null, flags, usable,
  };
}

export const parseHotelStats = (text, format) => analyzeHotelStats(readTable(text, format));
