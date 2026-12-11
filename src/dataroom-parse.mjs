// Data-room reading, part 1 (docs/data-room.md): turning a seller's CSV / TSV / plain-text export into rows, and reading a trailing
// 12-month operating statement (T-12). Pure code: no model, no network, no file access. Every total here is added up by this file;
// a seller's own subtotal is only ever something to compare against. The rent roll and hotel readers are in src/dataroom-rentroll.mjs.
import { parseCsvRows } from './csv.mjs';

export const TEXT_FORMATS = Object.freeze(['csv', 'tsv', 'txt']);
// [CONFIRM] Twelve rounded months can sit a few dollars away from a rounded total; anything further is a real difference.
export const SUM_TOLERANCE_USD = 12;
export const MONTHS_IN_T12 = 12;
const QUOTE_MAX = 200;

export const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
export const r6 = (n) => Math.round((n + Number.EPSILON) * 1e6) / 1e6;
export const normLabel = (s) => String(s ?? '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
export const headerKey = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
export const quoteOf = (cells) => cells.map((c) => String(c ?? '').trim()).filter(Boolean).join(' | ').slice(0, QUOTE_MAX);
export const flag = (code, severity, message, extra = {}) => ({ code, severity, message, ...extra });

// ---- 1. Rows ------------------------------------------------------------------------------------------------------------------------
// A row keeps the line (or CSV record) number it came from, so every figure can be cited back to it. Blank rows are dropped here.
// Plain text is split on tabs, pipes or runs of two or more spaces: a label and its first number need two spaces between them.
export function readTable(text, format) {
  if (typeof text !== 'string') throw new Error('Document text must be a string.');
  if (!TEXT_FORMATS.includes(format)) throw new Error(`Cannot read format "${format}" as a table. Use one of: ${TEXT_FORMATS.join(', ')}.`);
  const clean = text.replace(/^﻿/, '');
  const split = (line) => (format === 'tsv' || line.includes('\t') ? line.split('\t') : line.trim().split(/\s*\|\s*|\s{2,}/));
  const raw = format === 'csv' ? parseCsvRows(clean) : clean.split(/\r\n|\r|\n/).map(split);
  return raw.map((cells, i) => ({ row: i + 1, cells: cells.map((c) => String(c ?? '').trim()) })).filter((r) => r.cells.some(Boolean));
}

// ---- 2. Cells -----------------------------------------------------------------------------------------------------------------------
// Money as statements write it: $ and commas, (1,234) or 1,234- or -1,234 for a negative, a lone dash for zero. null = not a number.
export function parseAmount(raw) {
  let s = String(raw ?? '').replace(/\s|\$|USD/gi, '');
  if (!s) return null;
  if (/^[-–—]+$/.test(s)) return 0;
  let negative = false;
  if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1); }
  if (/^[-–]/.test(s)) { negative = !negative; s = s.slice(1); }
  if (/[-–]$/.test(s)) { negative = !negative; s = s.slice(0, -1); }
  if (!/^(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)$/.test(s)) return null;
  const n = Number(s.replace(/,/g, ''));
  if (!Number.isFinite(n)) return null;
  return negative && n !== 0 ? -n : n;
}

// A share: "85%", "85.2" and "0.852" all mean the same. null when it cannot be a share of a whole.
export function parseRatio(raw) {
  const s = String(raw ?? '').trim();
  const percent = s.endsWith('%');
  const n = parseAmount(percent ? s.slice(0, -1) : s);
  if (n === null || n < 0) return null;
  const ratio = percent || n > 1 ? n / 100 : n;
  return ratio <= 1 ? r6(ratio) : null;
}

const FULL_MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const monthIndex = (word) => (word.length >= 3 ? FULL_MONTHS.findIndex((m) => m.startsWith(word)) + 1 : 0);
const fullYear = (y) => (y === undefined || y === '' ? null : (y.length === 2 ? 2000 + Number(y) : Number(y)));
const validYmd = (y, m, d) => { const s = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`; const t = new Date(`${s}T00:00:00Z`); return Number.isFinite(t.getTime()) && t.toISOString().slice(0, 10) === s ? s : null; };

// A date as exports write it: 2027-03-31, 3/31/2027, 3/31/27, "Mar 31, 2027". null when it is not a date.
export function parseDate(raw) {
  const s = String(raw ?? '').trim();
  let m;
  if ((m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(s))) return validYmd(m[1], m[2], m[3]);
  if ((m = /^(\d{1,2})[-/](\d{1,2})[-/](\d{2}|\d{4})$/.exec(s))) return validYmd(fullYear(m[3]), m[1], m[2]);
  if ((m = /^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})$/.exec(s)) && monthIndex(m[1].toLowerCase())) return validYmd(m[3], monthIndex(m[1].toLowerCase()), m[2]);
  return null;
}

// A column heading that names a month: Jan, January, Jan-26, Jan 2026, 2026-01, 01/2026, 1/31/2026, M1, Month 1, Period 1.
// Returns { month (1-12 or null), year (or null), ordinal (or null) }, or null when the cell is not a month heading.
export function monthLabel(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  let m;
  if ((m = /^([a-z]{3,9})\.?(?:[\s\-/']*(\d{4}|\d{2}))?$/.exec(s)) && monthIndex(m[1])) return { month: monthIndex(m[1]), year: fullYear(m[2]), ordinal: null };
  if ((m = /^(\d{4})[-/](\d{1,2})$/.exec(s)) && m[2] >= 1 && m[2] <= 12) return { month: Number(m[2]), year: Number(m[1]), ordinal: null };
  if ((m = /^(\d{1,2})[-/](\d{4}|\d{2})$/.exec(s)) && m[1] >= 1 && m[1] <= 12) return { month: Number(m[1]), year: fullYear(m[2]), ordinal: null };
  if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})$/.exec(s)) && m[1] >= 1 && m[1] <= 12) return { month: Number(m[1]), year: fullYear(m[3]), ordinal: null };
  if ((m = /^(?:m|month|period|p)\s*(\d{1,2})$/.exec(s)) && m[1] >= 1 && m[1] <= 12) return { month: null, year: null, ordinal: Number(m[1]) };
  return null;
}

const TOTAL_HEADING = /^(total|totals|ttm|t ?12|trailing 12|trailing twelve|annual|12 month total|year total|ytd)( total)?$/;
export const isTotalHeading = (cell) => TOTAL_HEADING.test(normLabel(cell));

// The header row: the first row with at least three month headings. Returns where the months, the total and the labels sit.
export function findMonthHeader(rows) {
  for (let i = 0; i < rows.length; i++) {
    const months = rows[i].cells.map((c, col) => ({ col, label: c, ...(monthLabel(c) ?? { none: true }) })).filter((x) => !x.none);
    if (months.length < 3) continue;
    // A fixed-width text header has no cell over the label column, so its months start one cell early: shift them back into line.
    const shift = months[0].col === 0 ? 1 : 0;
    const totalCol = rows[i].cells.findIndex((c, col) => col > months[0].col && isTotalHeading(c));
    return { index: i, row: rows[i].row, months: months.map((m) => ({ ...m, col: m.col + shift })), totalCol: totalCol >= 0 ? totalCol + shift : null, firstMonthCol: months[0].col + shift };
  }
  return null;
}

// Which months a statement is missing. With years the months must run consecutively; without, the twelve calendar months must appear.
export function monthCoverage(months) {
  const flags = [];
  const keyOf = (m) => (m.ordinal !== null ? `#${m.ordinal}` : (m.year !== null ? `${m.year}-${String(m.month).padStart(2, '0')}` : `m${m.month}`));
  const seen = new Set();
  for (const m of months) {
    if (seen.has(keyOf(m))) flags.push(flag('duplicate_month', 'block', `The month "${m.label}" appears in two columns. Twelve separate months are needed.`));
    seen.add(keyOf(m));
  }
  let missing = [];
  let periodEnd = null;
  if (months.every((m) => m.year !== null && m.month !== null)) {
    const idx = months.map((m) => m.year * 12 + (m.month - 1));
    const last = Math.max(...idx);
    const have = new Set(idx);
    for (let k = last - (MONTHS_IN_T12 - 1); k <= last; k++) if (!have.has(k)) missing.push(`${Math.floor(k / 12)}-${String((k % 12) + 1).padStart(2, '0')}`);
    periodEnd = new Date(Date.UTC(Math.floor(last / 12), (last % 12) + 1, 0)).toISOString().slice(0, 10);
  } else if (months.every((m) => m.month !== null)) {
    missing = FULL_MONTHS.map((name, i) => ({ name, n: i + 1 })).filter((x) => !months.some((m) => m.month === x.n)).map((x) => x.name.slice(0, 3));
  } else {
    for (let k = 1; k <= MONTHS_IN_T12; k++) if (!months.some((m) => m.ordinal === k)) missing.push(`month ${k}`);
  }
  if (missing.length) flags.push(flag('missing_month', 'block', `The statement is missing ${missing.length} of 12 months (${missing.join(', ')}). A trailing-12 figure cannot be read from it.`, { missing }));
  else if (seen.size > MONTHS_IN_T12) flags.push(flag('extra_months', 'block', `The statement has ${seen.size} month columns. Supply exactly the trailing twelve, so nothing is counted twice.`));
  return { complete: seen.size === MONTHS_IN_T12 && !flags.length, missing, periodEnd, flags };
}

// ---- 3. The T-12 line mapping ---------------------------------------------------------------------------------------------------------
// How a line of the statement is classed, in the order the rules are tried. This table is the whole mapping: `renderT12Mapping` prints
// what each line of a given statement was classed as and why, so a principal can see and challenge it.
//   subtotal_*       the seller's own arithmetic. Never added in; only compared with what this code adds up.
//   below_line       not an operating cost of the property: debt service, capital spending, reserves, depreciation, owner items.
//                    (The analysis engine takes its own reserve off NOI, so a reserve left in NOI would be counted twice.)
//   revenue_deduction vacancy, concessions, bad debt: always taken off revenue, whichever sign the export uses.
//   revenue / opex   by the section the line sits in when the statement has sections, else by the words in the label.
export const T12_LINE_MAP = Object.freeze([
  { category: 'statistic', pattern: /^(physical |economic |average )?occupancy( rate| pct| percent)?$|^occ$|^adr$|average daily rate|revpar|rooms? (sold|available|nights?)|room nights|(available|occupied) rooms|^(keys|number of rooms|room count|units|unit count)$|units (occupied|vacant)/, note: 'An operating statistic, not money: never added in. Hotel statistics are read by the hotel reader.' },
  { category: 'subtotal_noi', pattern: /\bnet operating income\b|^noi$/, note: "The seller's NOI: compared, never used." },
  { category: 'subtotal_revenue', pattern: /^total (operating |gross |rental |departmental )?(revenues?|income)$|^effective gross (income|revenue)$|^egi$/, note: "The seller's revenue total." },
  { category: 'subtotal_opex', pattern: /^total (operating |property )?(expenses?|costs)$|^total opex$/, note: "The seller's operating-expense total." },
  { category: 'subtotal_other', pattern: /^(total|subtotal|net)\b|cash flow|^gross operating profit$|^gop$|^house profit$|^ebitda\b|^income before/, note: 'Any other subtotal.' },
  { category: 'below_line', pattern: /debt service|mortgage|\binterest (expense|paid|payments?)\b|^(loan )?interest$|\bprincipal\b|\bloan (payment|fee|interest)|depreciation|amortization|capital (expenditure|improvement|expense|reserve|item)|\bcapex\b|\bcap ex\b|replacement reserve|reserves? for replacement|ff ?e reserve|tenant improvement|leasing commission|\bowner|\bpartner|distribution|contribution|asset management|income tax|renovation|\bpip\b|extraordinary|non ?recurring|\bentity\b/, note: 'Debt service, capital, reserves, depreciation and owner items sit below NOI.' },
  { category: 'revenue_deduction', pattern: /vacanc|concession|bad debt|loss to lease|credit loss|write ?off|collection loss|model unit|employee unit|non revenue|down unit|\ballowances?\b/, note: 'Taken off revenue.' },
  { category: 'revenue', pattern: /\brent|revenue|income|reimburse|recover|\brubs\b|laundry|parking|\bpet\b|late fee|application fee|\brooms?\b|food|beverage|\bsales\b|\bcam\b|gross potential|forfeit|vending|storage/, note: 'Used only when the statement has no section headings.' },
  { category: 'opex', pattern: /tax|insurance|utilit|electric|\bgas\b|water|sewer|trash|repair|maintenance|payroll|salar|wage|benefit|management fee|admin|general|marketing|advertis|contract|landscap|pest|security|turnover|make ready|professional|legal|accounting|franchise|royalt|reservation|suppl|telephone|internet|cable|housekeep|commission|ground rent|\bhoa\b|association|janitor|snow|elevator|expense|license|permit|office|bank/, note: 'Used only when the statement has no section headings.' },
]);
const ALWAYS_BY_WORDS = new Set(['statistic', 'subtotal_noi', 'subtotal_revenue', 'subtotal_opex', 'subtotal_other', 'below_line']);
const WORD_PATTERN = Object.freeze({ revenue: T12_LINE_MAP.find((r) => r.category === 'revenue').pattern, opex: T12_LINE_MAP.find((r) => r.category === 'opex').pattern });
const SETTLES_REVENUE = /revenue|income|reimburse|recover|\brubs\b/;
const SETTLES_OPEX = /expense|payroll|salar|wage|suppl|\bcosts?\b/;
const SECTION_CATEGORY = Object.freeze({ revenue: 'revenue', expense: 'opex', below: 'below_line' });

function sectionOfHeading(label) {
  const s = normLabel(label);
  if (/non ?operating|below the line|debt|capital|other (income|expense)s? and/.test(s)) return 'below';
  if (/expense|costs|disbursement/.test(s)) return 'expense';
  if (/revenue|income|receipts/.test(s)) return 'revenue';
  return null;
}

export function classifyT12Line(label, section = null) {
  const s = normLabel(label).replace(/^\d[\d ]*/, '').trim();   // "4010 - Rental Income" reads as "rental income"
  const hit = T12_LINE_MAP.find((r) => r.pattern.test(s));
  if (hit && ALWAYS_BY_WORDS.has(hit.category)) return { category: hit.category, classifiedBy: 'words' };
  if (hit?.category === 'revenue_deduction' && section !== 'expense' && section !== 'below') return { category: 'revenue_deduction', classifiedBy: 'words' };
  if (section) return { category: SECTION_CATEGORY[section], classifiedBy: 'section' };
  if (!hit) return { category: 'unclassified', classifiedBy: 'none' };
  if (hit.category !== 'revenue' && hit.category !== 'opex') return { category: hit.category, classifiedBy: 'words' };
  // With no section headings, a label can read both ways ("Rooms Payroll", "Rent Expense", "Sales Tax"). A word that settles it
  // decides; otherwise the line is unclassified and NOI is withheld, because a cost booked as revenue overstates NOI unseen.
  const asRevenue = WORD_PATTERN.revenue.test(s), asOpex = WORD_PATTERN.opex.test(s) || SETTLES_OPEX.test(s);
  if (asRevenue && asOpex) {
    const revenue = SETTLES_REVENUE.test(s), opex = SETTLES_OPEX.test(s);
    if (revenue === opex) return { category: 'unclassified', classifiedBy: 'none' };
    return { category: revenue ? 'revenue' : 'opex', classifiedBy: 'words' };
  }
  return { category: asOpex ? 'opex' : 'revenue', classifiedBy: 'words' };
}

// ---- 4. Reading the statement -------------------------------------------------------------------------------------------------------
function readLines(rows, header, flags) {
  const lines = [];
  let section = null;
  for (const r of rows.slice(header.index + 1)) {
    const label = r.cells.slice(0, header.firstMonthCol).filter((c) => /[a-z]/i.test(c)).pop() ?? '';
    const cells = header.months.map((m) => r.cells[m.col] ?? '');
    const statedRaw = header.totalCol !== null ? (r.cells[header.totalCol] ?? '') : '';
    if (!label) continue;
    if (![...cells, statedRaw].some((c) => c !== '')) { section = sectionOfHeading(label) ?? section; continue; }
    const { category, classifiedBy } = classifyT12Line(label, section);
    const monthly = cells.map((c) => (c === '' || category === 'statistic' ? 0 : parseAmount(c)));
    if (monthly.some((v) => v === null)) {
      flags.push(flag('unreadable_cell', 'block', `Row ${r.row} ("${label}") has a month that is not a number.`, { row: r.row }));
      continue;
    }
    const line = { row: r.row, label, category, classifiedBy, monthly, total: r2(monthly.reduce((a, b) => a + b, 0)), statedTotal: statedRaw === '' || category === 'statistic' ? null : parseAmount(statedRaw), quote: r.quote ?? quoteOf(r.cells), page: r.page ?? null };
    lines.push(line);
    if (category === 'subtotal_revenue') section = 'expense';
    if (category === 'subtotal_noi') section = 'below';
  }
  return lines;
}

const sumBy = (lines, pick) => r2(lines.reduce((a, l) => a + pick(l), 0));
const monthlySum = (lines, n, pick) => Array.from({ length: n }, (_, i) => r2(lines.reduce((a, l) => a + pick(l.monthly[i]), 0)));

// The seller's own subtotals against what the lines add to: which below-the-line items sit above the seller's NOI line, and whether
// they explain the gap between the two NOI figures.
function compareWithSeller({ of, noi, expenseSign, flags }) {
  const noiRow = of('subtotal_noi')[0] ?? null;
  const sellerValue = (l) => (l ? (l.statedTotal ?? l.total) : null);
  const seller = { noi: sellerValue(noiRow), noiRow: noiRow?.row ?? null, egi: sellerValue(of('subtotal_revenue').pop()), opex: sellerValue(of('subtotal_opex').pop()) };
  const inside = noiRow ? of('below_line').filter((l) => l.row < noiRow.row && l.total !== 0) : [];
  const insideTotal = r2(expenseSign * sumBy(inside, (l) => l.total));
  if (inside.length) {
    flags.push(flag('below_line_inside_noi', 'warn', `The seller's NOI sits below ${inside.length} item(s) that are not operating costs (${inside.map((l) => `row ${l.row} "${l.label}" ${r2(expenseSign * l.total)}`).join('; ')}), ${insideTotal} in all. They are left out of the NOI used here.`, { rows: inside.map((l) => l.row), amount: insideTotal }));
  }
  if (seller.noi !== null && Math.abs(seller.noi - noi) > SUM_TOLERANCE_USD) {
    const explained = Math.abs(seller.noi - (noi - insideTotal)) <= SUM_TOLERANCE_USD;
    flags.push(flag('seller_noi_differs', 'warn', `The seller states NOI of ${seller.noi}; the lines add to ${noi}.${explained ? ' The difference is the below-the-line items inside the seller\'s figure.' : ' The difference is not explained by the lines read: check the statement.'}`, { seller: seller.noi, computed: noi, explained }));
  }
  return seller;
}

// rows: [{ row, cells, quote?, page? }] (readTable gives them; the PDF path builds them from a model's extraction).
// Returns the lines with their classes, the totals this code added up, the seller's own subtotals, and every flag raised.
// `usable` is false when a trailing-12 NOI cannot honestly be stated (a missing month, a line that could not be classed, no revenue).
export function analyzeT12(rows) {
  const header = findMonthHeader(rows);
  if (!header) throw new Error('No month columns found. A T-12 needs a header row naming the months (for example Jan, Feb-26, 2026-03, or M1 to M12) and one row per line item.');
  const coverage = monthCoverage(header.months);
  const flags = [...coverage.flags];
  const lines = readLines(rows, header, flags);
  const of = (category) => lines.filter((l) => l.category === category);

  const money = lines.filter((l) => l.category !== 'statistic');
  header.months.forEach((m, i) => {
    if (money.length && money.every((l) => l.monthly[i] === 0)) flags.push(flag('missing_month', 'block', `The column "${m.label}" is empty on every line. A trailing-12 figure cannot be read from it.`, { missing: [m.label] }));
  });
  for (const l of lines) {
    if (l.statedTotal !== null && Math.abs(l.total - l.statedTotal) > SUM_TOLERANCE_USD) {
      flags.push(flag('total_mismatch', 'warn', `Row ${l.row} ("${l.label}"): the months add to ${l.total} but the stated total is ${l.statedTotal}. The sum of the months is used.`, { row: l.row, sum: l.total, stated: l.statedTotal }));
    }
  }
  const unclassified = of('unclassified').filter((l) => l.total !== 0);
  if (unclassified.length) flags.push(flag('unclassified_line', 'block', `${unclassified.length} line(s) could not be classed as revenue, operating expense or below the line: ${unclassified.map((l) => `row ${l.row} "${l.label}"`).join('; ')}. NOI is withheld until the statement has section headings or the mapping covers them.`, { rows: unclassified.map((l) => l.row) }));
  if (!of('revenue').length) flags.push(flag('no_revenue_lines', 'block', 'No revenue line was found, so NOI cannot be added up.'));

  // Expenses are exported as positives by some systems and negatives by others: one convention per statement, read from the total.
  const expenseSign = sumBy(of('opex'), (l) => l.total) < 0 ? -1 : 1;
  const n = header.months.length;
  const revenue = sumBy(of('revenue'), (l) => l.total);
  const deductions = sumBy(of('revenue_deduction'), (l) => Math.abs(l.total));
  const opex = r2(expenseSign * sumBy(of('opex'), (l) => l.total));
  const belowLine = r2(expenseSign * sumBy(of('below_line'), (l) => l.total));
  const egi = r2(revenue - deductions);
  const noi = r2(egi - opex);
  const mDeductions = monthlySum(of('revenue_deduction'), n, Math.abs);
  const mEgi = monthlySum(of('revenue'), n, (v) => v).map((v, i) => r2(v - mDeductions[i]));
  const mOpex = monthlySum(of('opex'), n, (v) => expenseSign * v);

  const seller = compareWithSeller({ of, noi, expenseSign, flags });
  const usable = !flags.some((f) => f.severity === 'block');
  return {
    kind: 't12', months: header.months.map((m) => ({ label: m.label, month: m.month, year: m.year })), periodEnd: coverage.periodEnd, headerRow: header.row,
    lines, totals: { revenue, deductions, egi, opex, noi, belowLine }, monthly: { egi: mEgi, opex: mOpex, noi: mEgi.map((v, i) => r2(v - mOpex[i])) },
    seller, flags, usable,
  };
}

export const parseT12 = (text, format) => analyzeT12(readTable(text, format));

export function renderT12Mapping(t12) {
  const lines = ['T-12 line mapping (row | class | how it was classed | 12-month sum | line)'];
  for (const l of t12.lines) lines.push(`  ${String(l.row).padStart(4)} | ${l.category.padEnd(17)} | ${l.classifiedBy.padEnd(7)} | ${String(l.total).padStart(14)} | ${l.label}`);
  const t = t12.totals;
  lines.push(`  Added up in code: revenue ${t.revenue} - deductions ${t.deductions} = EGI ${t.egi}; operating expenses ${t.opex}; NOI ${t.noi}; below the line ${t.belowLine}.`);
  if (!t12.usable) lines.push('  NOT USABLE as a trailing-12 NOI: see the flags.');
  return lines.join('\n');
}
