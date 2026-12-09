// SBA 504 first mortgages (docs/sba-504.md; docs/data-sources.md 2.8): the parts of this source that do not touch the network.
//
// WHAT IT IS. In an SBA 504 project a bank makes a conventional first mortgage (the "third-party lender") and a Certified Development
// Company funds a second, backed by an SBA debenture. The SBA publishes, every quarter, a public file of every 504 loan: the bank, the size
// of its first mortgage, the project's county, the business's industry (NAICS) and the loan's status. For hotels in the firm's six metros it
// is a list of first mortgages that banks hold, in the size range the firm buys. It is a HOLDINGS CENSUS, not a distress document: a loan on
// this list is not in trouble. It does not go through the county-loan pipeline (src/loans.mjs): no event, no triage line, no Watch item, no
// CMBS link.
//
// RULES. Context for the firm's principals only, the same rule as loans/ (src/loans.mjs CONTEXT_NOTE, docs/county-loans.md):
//   - it lives in the data folder's sba504/ and the platform database, never in this repository, a log or a message;
//   - nothing scores it: LOADS.score does not cover sba504/, scoring.json has no signal for it, and no score, weight or tier reads it;
//   - no model-facing action loads it (src/uow.mjs; test/sba504-handoff.test.mjs proves it as test/loans-handoff.test.mjs does for loans/);
//   - a bank's file holds counts and dollars, never a borrower or an address (its brand counts: the hotel loans by franchise name as the
//     SBA's file gives it, the number of projects and the first-mortgage dollars, plus a line for loans with no franchise name); the change log names a field and the status values, never a
//     borrower, an address or an amount.
//
// HONEST LABELS travel with the data (LABELS below, written into every bank file): the amounts are as approved, not current balances; the
// lender is the one named at approval; TermInMonths is the SBA debenture's term, not the bank loan's; the bank loan's rate and maturity are
// not in the file. Nothing here computes or implies a maturity date for the bank's loan.
//
// THE RULE FILE. config.json `sba504` holds every setting a principal may change: the sector map (sector to NAICS prefixes), the active
// statuses and the other status groups, the pacing and the cap on a saved search. The size bounds come from buybox.json loanSize and the metros
// from metros.json. Adding a sector later is a change to that rule file only: nothing in the code names a sector, a metro, a size or a status.
//
// ONE SEARCH, USED TWO WAYS. createSearch / searchTables take filters (parseFilters, resolveFilters: all optional, all validated, defaults from
// the rule files) and return { loans, perBank, review, counts }. The STANDING view is the search with no filters; it is stored loan by loan,
// compared with the last quarter, and summarised per bank. An AD HOC search is the same search with a principal's filters, run on demand and
// optionally saved under a name (sba504/searches/<name>.json), with no diff and no change log, capped by the rule file.
//
// WHAT A STANDING RUN DOES (src/sources/sba504.mjs fetches; everything here is shared):
//   1. every row is read (readTable, buildRecord) and given a stable id (loanId);
//   2. a row is kept when the filters pass (by default: in a metro by the project's county and state, in a mapped sector by NAICS prefix, a
//      first mortgage within the buy box's bounds, an active status), or when its id is already stored (so a loan that was active last quarter
//      and is paid off now is still followed, and its change is recorded);
//   3. the quarter's change against the store (diffLoans, writeLoanDiff): new loans, changed fields, a status change by old and new value;
//   4. the index (buildSba504Index): each active loan's lender matched to a bank (src/lenders.mjs matchLender: an alias, then the exact
//      normalised name narrowed by state and city; nothing fuzzy), a file per matched bank, and the review list.
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { readJson, readJsonl, writeJson, listFiles, appendJsonl, safeId } from './store.mjs';
import { paperFileId } from './paper.mjs';
import { fdicPaths, parseCsv } from './sources/fdic.mjs';
import { loadAliases } from './candidates.mjs';
import { CONTEXT_ONLY_VALUE, sourceBlock } from './sources/runlog.mjs';
import { matchLender, reviewKey, bankLike, cleanLenderName, SET_ASIDE, PERSON_WITHHELD } from './lenders.mjs';
import { resolveParty } from './sources/enforcement.mjs';
import { CONTEXT_NOTE, validYmd } from './loans.mjs';
import { brandCounts, CENSUS_LABELS, franchiseKey } from './brands.mjs';

export { CONTEXT_NOTE };

// The statements every stored summary carries (the principal's decision of 2026-12-09: honest labels travel with the data). The first two and
// the franchise's travel with the brand counts too (src/brands.mjs CENSUS_LABELS), so a brand route can carry them without reading this module.
export const LABELS = Object.freeze({
  asApproved: CENSUS_LABELS.asApproved,
  lenderAtApproval: CENSUS_LABELS.lenderAtApproval,
  debentureTerm: 'TermInMonths is the term of the SBA debenture (the second loan), not of the bank\'s first mortgage.',
  bankTerms: 'The bank loan\'s interest rate and maturity are not in the file.',
  franchise: CENSUS_LABELS.franchise,
});
export const LABEL_LIST = Object.freeze(Object.values(LABELS));
export const AREA_NOTE = 'A holdings census, not a distress list: a loan here is a first mortgage a bank made on a project the SBA also lent to, not a loan in trouble.';

// The columns of the 504 file (the SBA's data dictionary, "504 Data Dictionary" sheet; checked 2026-12-09, 39 columns).
export const COLUMNS = Object.freeze(['AsOfDate', 'Program', 'LocationID', 'BorrName', 'BorrStreet', 'BorrCity', 'BorrState', 'BorrZip', 'CDC_Name', 'CDC_Street', 'CDC_City', 'CDC_State', 'CDC_Zip',
  'ThirdPartyLender_Name', 'ThirdPartyLender_City', 'ThirdPartyLender_State', 'ThirdPartyDollars', 'GrossApproval', 'ApprovalDate', 'ApprovalFY', 'FirstDisbursementDate', 'ProcessingMethod',
  'TermInMonths', 'NaicsCode', 'NaicsDescription', 'FranchiseCode', 'FranchiseName', 'ProjectCounty', 'ProjectState', 'SBADistrictOffice', 'CongressionalDistrict', 'BusinessType', 'BusinessAge',
  'LoanStatus', 'PaidInFullDate', 'ChargeOffDate', 'GrossChargeOffAmount', 'JobsSupported', 'CollateralInd']);
// The columns a run cannot do without. A file that lacks one fails the run loudly and writes nothing, so a renamed column cannot quietly
// empty the list. (BorrName is read only to build the loan's id; it is never stored.)
export const REQUIRED_COLUMNS = Object.freeze(['AsOfDate', 'BorrName', 'BorrStreet', 'BorrZip', 'ThirdPartyLender_Name', 'ThirdPartyLender_City', 'ThirdPartyLender_State', 'ThirdPartyDollars', 'GrossApproval',
  'ApprovalDate', 'NaicsCode', 'ProjectCounty', 'ProjectState', 'LoanStatus']);

export const sba504Paths = (dir) => {
  const base = join(dir, 'sba504');
  return { base, loans: join(base, 'loans.json'), banksDir: join(base, 'banks'), bank: (key) => join(base, 'banks', `${paperFileId(key)}.json`), review: join(base, 'review.json'),
    state: join(base, 'state.json'), changes: join(base, 'changes.jsonl'), baseDir: join(base, 'base'), baseDoc: (cbsa) => join(base, 'base', `${baseId(cbsa)}.json`) };
};
// The base (section "The base" below): one document per metro, named by its CBSA code, so the database's path rule (letters, digits,
// underscore, dot, slash, hyphen; no ".jsonl") accepts it as it accepts every other sba504/ path.
const baseId = (cbsa) => (/^\d{5}$/.test(String(cbsa)) ? String(cbsa) : bad(`"${String(cbsa).slice(0, 20)}" is not a CBSA code.`));
export const sba504BaseRel = (cbsa) => `sba504/base/${baseId(cbsa)}.json`;
export const SBA504_STATE_REL = 'sba504/state.json';
export const sba504BankRel = (key) => `sba504/banks/${paperFileId(key)}.json`;
export const readSba504State = (dir) => readJson(sba504Paths(dir).state, { asOf: null, baselineAsOf: null, lastPull: null, catalogue: null, index: null });
export const readSba504Loans = (dir) => readJson(sba504Paths(dir).loans, {}) ?? {};
export const readSba504Bank = ({ dir, key }) => readJson(sba504Paths(dir).bank(key), null);

// ---- The rule file ----------------------------------------------------------------------------------------------------------------
// config.json `sba504`, with the buy box and the metros. Returns the errors (empty when the rule file is sound).
export function validateSba504Config(c) {
  const errors = [];
  if (!c || typeof c !== 'object') return ['config.sba504 is missing'];
  if (!/^https:\/\/[a-z0-9.-]+\/[A-Za-z0-9._/-]*$/.test(String(c.catalogueUrl ?? ''))) errors.push('sba504.catalogueUrl must be an https URL');
  if (!String(c.datasetId ?? '').trim()) errors.push('sba504.datasetId is required');
  try { new RegExp(c.filePattern ?? ''); if (!c.filePattern) errors.push('sba504.filePattern is required'); } catch { errors.push('sba504.filePattern is not a regular expression'); }
  if (!Array.isArray(c.hosts) || !c.hosts.length || c.hosts.some((h) => !/^[a-z0-9.-]+$/.test(String(h)))) errors.push('sba504.hosts must list every host the pull may read');
  if (!c.sectors || typeof c.sectors !== 'object' || !Object.keys(c.sectors).length) errors.push('sba504.sectors must map each buy-box sector to NAICS prefixes');
  else for (const [s, p] of Object.entries(c.sectors)) {
    if (!/^[a-z][a-z0-9-]{0,40}$/.test(s)) errors.push(`sba504.sectors.${s}: a sector name is lowercase letters, digits and hyphens`);
    if (!Array.isArray(p) || !p.length || p.some((x) => !/^\d{2,6}$/.test(String(x)))) errors.push(`sba504.sectors.${s} must be a list of NAICS prefixes (2 to 6 digits)`);
  }
  if (!c.activeStatuses || typeof c.activeStatuses !== 'object' || !Object.keys(c.activeStatuses).length) errors.push('sba504.activeStatuses must name the statuses that count as active');
  if (!c.statusGroups || typeof c.statusGroups !== 'object') errors.push('sba504.statusGroups must name the other status groups a search may ask for');
  else for (const [g, codes] of Object.entries(c.statusGroups)) {
    if (!/^[a-z][a-z-]{0,20}$/.test(g) || g === 'active' || g === 'all') errors.push(`sba504.statusGroups.${g}: a group name is lowercase letters and hyphens, and not "active" or "all"`);
    if (!Array.isArray(codes) || !codes.length || codes.some((x) => !String(x).trim())) errors.push(`sba504.statusGroups.${g} must list status codes`);
  }
  const posInt = (v, k, max) => { if (!Number.isInteger(v) || v < 0 || v > max) errors.push(`sba504.${k} must be a whole number from 0 to ${max}`); };
  posInt(c.minIntervalMs, 'minIntervalMs', 600000);
  posInt(c.maxBytes, 'maxBytes', 2_000_000_000);
  posInt(c.timeoutMs, 'timeoutMs', 3_600_000);
  posInt(c.maxSearchLoans, 'maxSearchLoans', 100000);
  posInt(c.maxMalformedRows, 'maxMalformedRows', 1_000_000);
  if (typeof c.maxRowDropPercent !== 'number' || !(c.maxRowDropPercent >= 0 && c.maxRowDropPercent <= 100)) errors.push('sba504.maxRowDropPercent must be a number from 0 to 100: how far a file\'s row count may fall against the last read before the read is refused');
  if (!Number.isInteger(c.catalogueMaxBytes) || c.catalogueMaxBytes < 1000 || c.catalogueMaxBytes > 100_000_000) errors.push('sba504.catalogueMaxBytes must be a whole number from 1000 to 100000000');
  if (!Array.isArray(c.requiredFiles) || !c.requiredFiles.length || c.requiredFiles.some((x) => !FILE_STEM.test(String(x))) || new Set(c.requiredFiles.map((x) => String(x).toLowerCase())).size !== c.requiredFiles.length) errors.push('sba504.requiredFiles must list, once each, the file name stems a complete read needs (letters, digits, underscores, dots and hyphens, without the as-of part or .csv)');
  errors.push(...validateBaseConfig(c));
  return errors;
}

// ---- The files a complete read needs ---------------------------------------------------------------------------------------------------
// config.json sba504.requiredFiles names them by stem: the file's name without ".csv" and without its as-of part ("..._asof_260930"). The SBA
// has split the 504 data in two files by fiscal year; a read that has only one of them would mark every stored loan of the other as no longer
// listed, so a catalogue or a cache that lacks one is refused, never read.
export const FILE_STEM = /^[A-Za-z0-9][A-Za-z0-9_.-]{2,80}$/;
export const fileStem = (name) => String(name ?? '').replace(/\.csv$/i, '').replace(/[_-]?as[_-]?of[_-]?\d{6,8}.*$/i, '').toLowerCase();
// The stems the rule names that none of `names` has. Empty when the set is complete.
export const missingFileStems = (names, config) => {
  const have = new Set((names ?? []).map(fileStem));
  return (config?.requiredFiles ?? []).filter((x) => !have.has(String(x).toLowerCase()));
};
export const missingFilesSentence = (missing, where) => `${where} lacks the SBA 504 file${missing.length === 1 ? '' : 's'} named ${missing.map((x) => `"${x}"`).join(' and ')} (config.json sba504.requiredFiles). Reading the others alone would mark every loan of the missing file as no longer listed, so nothing was read or written.`;

// The base's settings (config.json sba504.base): which status groups it keeps, how recent a paid or charged-off loan must be, and the most
// loans one metro's document may hold.
//   keep               status groups to keep: "active" (the rule file's active statuses) and any name in statusGroups
//   closedWithinYears  for paid-in-full (by its paid date) and charged-off (by its charge-off date): kept only when that date is within this
//                      many years of the file's as-of date; a loan with no such date is not kept
//   maxLoansPerDocument  a metro with more kept loans than this fails the base step; nothing is cut short
export const CLOSED_DATE = Object.freeze({ 'paid-in-full': 'paidInFullDate', 'charged-off': 'chargeOffDate' });
function validateBaseConfig(c) {
  const b = c.base, errors = [];
  if (!b || typeof b !== 'object') return ['sba504.base is required (which statuses the stored base keeps, for how many years, and the cap on one metro\'s document)'];
  const groups = ['active', ...Object.keys(c.statusGroups ?? {})];
  if (!Array.isArray(b.keep) || !b.keep.length || b.keep.some((g) => !groups.includes(g))) errors.push(`sba504.base.keep must list status groups from: ${groups.join(', ')}`);
  if (!Number.isInteger(b.closedWithinYears) || b.closedWithinYears < 1 || b.closedWithinYears > 50) errors.push('sba504.base.closedWithinYears must be a whole number of years from 1 to 50');
  if (!Number.isInteger(b.maxLoansPerDocument) || b.maxLoansPerDocument < 1 || b.maxLoansPerDocument > 100000) errors.push('sba504.base.maxLoansPerDocument must be a whole number from 1 to 100000');
  return errors;
}

const upper = (v) => String(v ?? '').toUpperCase();
// A county's name as the file gives it ("LOS ANGELES", "CLEAR CREEK") and as metros.json does ("Los Angeles"): letters only, with a
// trailing "County" ignored.
export const countyKey = (name) => upper(name).replace(/\bCOUNTY\b/g, '').replace(/[^A-Z]/g, '');

// The rules a run applies, resolved from the three rule files. Throws on an unsound rule file. `sectors` are the DEFAULT sectors: those the
// rule file maps that the buy box includes (a sector the buy box does not include is not in the standing view, but a search may ask for it
// by name: `allSectors`).
export function sba504Rules({ config, buybox, metros }) {
  const errors = validateSba504Config(config);
  const min = Number(buybox?.loanSize?.minUsd), max = Number(buybox?.loanSize?.maxUsd);
  if (!(Number.isFinite(min) && Number.isFinite(max) && min >= 0 && max >= min)) errors.push('buybox.json loanSize.minUsd and maxUsd must be numbers, the first not above the second');
  if (!Array.isArray(metros?.metros) || !metros.metros.length) errors.push('metros.json lists no metro');
  if (errors.length) throw new Error(`The SBA 504 rule file is unsound: ${errors.join('; ')}.`);
  const include = new Set(buybox?.sectors?.include ?? []);
  const allSectors = Object.entries(config.sectors).map(([sector, prefixes]) => ({ sector, prefixes: prefixes.map(String) }));
  const metroOf = new Map();
  for (const m of metros.metros) for (const county of Object.values(m.counties ?? {})) metroOf.set(`${m.state}|${countyKey(county)}`, { cbsa: m.cbsa, label: m.label });
  const active = new Set(Object.keys(config.activeStatuses).map(upper));
  const statusGroups = new Map([['active', active], ...Object.entries(config.statusGroups).map(([g, codes]) => [g, new Set(codes.map((x) => upper(String(x).trim())))])]);
  return { sectors: allSectors.filter((s) => include.has(s.sector)), allSectors, minUsd: min, maxUsd: max, active, statusGroups, metroOf, metroList: metros.metros.map((m) => ({ cbsa: m.cbsa, label: m.label })),
    activeStatuses: config.activeStatuses, maxSearchLoans: config.maxSearchLoans, base: { keep: [...config.base.keep], closedWithinYears: config.base.closedWithinYears, maxLoansPerDocument: config.base.maxLoansPerDocument } };
}
// The sector a NAICS code falls in (the first sector, in the list's order, with a prefix of the code), or null.
export const sectorOf = (naics, sectors) => sectors.find((s) => s.prefixes.some((p) => String(naics ?? '').startsWith(p)))?.sector ?? null;
export const metroOfProject = (state, county, rules) => rules.metroOf.get(`${upper(state).trim()}|${countyKey(county)}`) ?? null;

// ---- Reading the file -------------------------------------------------------------------------------------------------------------
// The file is UTF-8 (checked 2026-12-09 on both files: valid UTF-8 throughout, with curly quotes, accented letters and no-break spaces;
// no byte-order mark). A reader that takes it for Latin-1 shows those as mojibake. Decoded strictly, so a file that is not UTF-8 is known
// at once; then, and only then, Windows-1252 is the fallback, and the run says so.
export function decodeFile(bytes) {
  try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'utf-8' }; }
  catch { return { text: new TextDecoder('windows-1252').decode(bytes), encoding: 'windows-1252 (the file was not valid UTF-8)' }; }
}
// Spaces of every kind (no-break, zero-width, the left-to-right mark the file carries in a few names) become one space; the ends are cut.
export const tidy = (v) => String(v ?? '').replace(/[\s ​-‏‪-‮﻿]+/g, ' ').trim();

// The file's text as { header, at: { name: index }, missing: [...], unknown: [...], rows: [[cell...]], malformed }. `missing` lists a required
// column the header lacks. A row whose number of cells differs from the header's cannot be read by column (a cell may be missing or extra, and
// every cell after it is the wrong field), so it is left out of `rows` and counted in `malformed`; a run says how many, and fails above the rule
// file's maxMalformedRows.
export function readTable(text) {
  const [header = [], ...all] = parseCsv(text);
  const names = header.map(tidy);
  const at = Object.fromEntries(names.map((n, i) => [n, i]));
  const rows = all.filter((r) => r.length === header.length);
  return { header: names, at, missing: REQUIRED_COLUMNS.filter((c) => at[c] === undefined), unknown: names.filter((n) => !COLUMNS.includes(n)), rows, malformed: all.length - rows.length };
}
// The malformed rows of a read, as a plain sentence for the run's notes, and whether they are more than the rule file allows.
export const malformedNote = (name, n) => `${name}: ${n} row${n === 1 ? ' has' : 's have'} a number of cells that differs from the header's and ${n === 1 ? 'was' : 'were'} not read (config.json sba504.maxMalformedRows allowed it). A row that is not read is not in the stored data, and the ids of rows that share a key can have moved.`;
export const tooMalformed = (total, config) => total > (config?.maxMalformedRows ?? 0);
// `files`: [{ name, n }], the files with malformed rows (a bare total is read as one unnamed file). The sentence names each file and how many.
export const malformedFailure = (files, config) => {
  const list = Array.isArray(files) ? files : [{ name: 'The file', n: files }];
  const total = list.reduce((n, f) => n + f.n, 0), max = config?.maxMalformedRows ?? 0;
  return `${list.map((f) => `${f.name}: ${f.n} row${f.n === 1 ? '' : 's'}`).join('; ')} (${total} in all) ${total === 1 ? 'has' : 'have'} a number of cells that differs from the header's, more than config.json sba504.maxMalformedRows allows (${max}). The file may be damaged (one unclosed quote can swallow every row after it into a single row) or its format changed; nothing was written. To read it anyway, raise sba504.maxMalformedRows in config.json: a row that is skipped is not in the stored data, and the ids of rows that share a key can then move.`;
};
// N2(b): a file whose row count has fallen against the last read by more than config.json sba504.maxRowDropPercent. `last`: the stored
// catalogue's files ([{ name, rows }]); `now`: this read's ([{ name, rows }]). Matched by the file's name stem, as requiredFiles are. A file
// renamed, split or merged has no stem in common with the last read, so the TOTAL of the rows of all files is compared too, against the last
// read's total, with the same percentage: a drop in the total is reported as one more entry (`total: true`).
export function rowDrops(last = [], now = [], config) {
  const pct = config?.maxRowDropPercent ?? 1;
  const before = new Map((last ?? []).map((f) => [fileStem(f.name), f.rows]));
  const drops = (now ?? []).filter((f) => Number.isFinite(before.get(fileStem(f.name))) && before.get(fileStem(f.name)) > 0 && f.rows < before.get(fileStem(f.name)) * (1 - pct / 100))
    .map((f) => ({ name: f.name, before: before.get(fileStem(f.name)), now: f.rows, pct }));
  const sum = (list) => (list ?? []).reduce((n, f) => n + (Number.isFinite(f.rows) ? f.rows : 0), 0);
  const was = sum(last), is = sum(now);
  if (!drops.length && was > 0 && is < was * (1 - pct / 100)) drops.push({ name: 'The files together', before: was, now: is, pct, total: true });
  return drops;
}
// The required stems (config.json sba504.requiredFiles) that this read has and the last read has no count for: no baseline to fall against. Allowed,
// and said in the run's notes, so a guard that passes for want of a baseline is never silent.
export function rowNoBaseline(last = [], now = [], config) {
  const had = new Set((last ?? []).filter((f) => Number.isFinite(f.rows)).map((f) => fileStem(f.name)));
  const has = new Set((now ?? []).map((f) => fileStem(f.name)));
  return (config?.requiredFiles ?? []).map((x) => String(x).toLowerCase()).filter((x) => has.has(x) && !had.has(x));
}
export const rowDropFailure = (drops) => `${drops.map((d) => `${d.name} ${d.total ? 'have' : 'has'} ${d.now} rows, down from ${d.before} at the last read (more than ${d.pct}%)`).join('; ')}. A file that shrinks is more likely damaged or cut short than changed, and reading it would mark stored loans as no longer listed, so nothing was written. If the SBA really removed rows, force the pull (--force; on the Status page, the force box), or raise sba504.maxRowDropPercent in config.json.`;

const money = (v) => { const n = Number(String(v ?? '').replace(/[$,\s]/g, '')); return String(v ?? '').trim() !== '' && Number.isFinite(n) ? n : null; };
const wholeNumber = (v) => { const n = money(v); return n === null ? null : Math.round(n); };
const dateOrNull = (v) => { const s = tidy(v).slice(0, 10); return validYmd(s) ? s : null; };
const textOrNull = (v) => tidy(v) || null;

// ---- The stable id ----------------------------------------------------------------------------------------------------------------
// The 504 file has no loan number and no FDIC certificate number. The id is the hash of the fields that do not change over a loan's life:
//   the program, the approval date, the SBA debenture amount (GrossApproval) and the first mortgage (ThirdPartyDollars), both as approved,
//   and the borrower's name, street and ZIP code, read as letters and digits only (so a change of case, spacing or punctuation is not a
//   change of loan).
// Not used, because each can change: the status, the dates of disbursement, payoff or charge-off, the CDC (the file says it is the one the
// loan is "currently assigned to"), the lender (the bank may sell the loan), LocationID, the NAICS code and the franchise (corrected over
// time) and the borrower's city. Two projects that agree on every one of these fields are told apart by their order in the file, in this
// run only (the id then ends in ~2, ~3): a run counts them (duplicateIds) so a principal sees whether it ever happens.
// The id is a hash: it names no borrower and no address, so the change log may carry it.
const alnum = (v) => upper(tidy(v)).replace(/[^A-Z0-9]/g, '');
export function loanKey(c) {
  const amount = (v) => { const n = money(v); return n === null ? '' : String(Math.round(n * 100)); };
  return [upper(tidy(c.Program || '504')), tidy(c.ApprovalDate).slice(0, 10), amount(c.GrossApproval), amount(c.ThirdPartyDollars), alnum(c.BorrName), alnum(c.BorrStreet), alnum(c.BorrZip).slice(0, 5)].join('|');
}
export const loanId = (c) => `sba504:${createHash('sha256').update(loanKey(c)).digest('hex').slice(0, 20)}`;
// The ids of a read, in order. Rows that share every id field are told apart by their place among the SBA's rows (the id then ends in ~2, ~3), so
// the ordinal must count EVERY 504 row of the files, kept by the filters or not, in one fixed order (the files in a fixed order, the rows in file
// order). The standing view, an ad hoc search and the base each make one of these and feed it every row, so one row has one id in all three, and in
// every quarter. Returns { id, n } (n is 1 for the first row with that key). The limit that remains: if the SBA reorders otherwise identical rows,
// their histories swap.
export function idAssigner() {
  const seen = new Map();
  return (c) => { const root = loanId(c); const n = (seen.get(root) ?? 0) + 1; seen.set(root, n); return { id: n === 1 ? root : `${root}~${n}`, n }; };
}

// ---- The record --------------------------------------------------------------------------------------------------------------------
// The fields that make a loan's content (hashed, so a re-read of an unchanged loan is a no-op), with where each comes from.
export const CONTENT = Object.freeze(['sector', 'metro', 'projectCounty', 'projectState', 'site', 'naics', 'franchise', 'businessType', 'businessAge', 'cdc', 'lender', 'debentureDollars', 'firstMortgageDollars',
  'approvalDate', 'approvalFY', 'firstDisbursementDate', 'termInMonths', 'processingMethod', 'status', 'paidInFullDate', 'chargeOffDate', 'chargeOffDollars', 'jobsSupported']);
const stable = (v) => (Array.isArray(v) ? `[${v.map(stable).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}` : JSON.stringify(v ?? null));
export const contentOf = (r) => Object.fromEntries(CONTENT.map((k) => [k, r?.[k] ?? null]));
export const hashLoan = (r) => createHash('sha256').update(stable(contentOf(r))).digest('hex').slice(0, 16);
export const approvalYear = (r) => (validYmd(r?.approvalDate) ? Number(r.approvalDate.slice(0, 4)) : null);

// One row as an object by column name.
export const rowObject = (cells, at) => Object.fromEntries(Object.entries(at).map(([name, i]) => [name, cells[i] ?? '']));

// A lender named as a person is counted and never named (docs/sba-504.md): the engine's own lender matcher decides, and the existing
// withheld marker (the one review.json uses) is stored in place of the name, so no writer (the loans, a saved search, the base, the
// command line, the web page) ever holds it.
//
// A NAME THAT READS LIKE A PERSON'S IS NOT ALWAYS ONE. The shared matcher (src/lenders.mjs) tests for a person before it tests aliases, and a few
// real banks are named like people. So here (and only here; the county pipeline's order of checks is unchanged) a lender is a person only if the
// matcher says so AND the name is not a principal's alias AND it does not match exactly one institution under the engine's exact rule (the
// normalised name, narrowed by the lender's state and then city). An alias wins first. A person-looking name that equals a bank's name but is
// ambiguous, or fails the state and city narrowing, stays withheld. `lenderPolicy` holds the institutions and aliases the decision needs.
const TAILS = [
  // A leading "Estate of ..." or "Trustee of the ... Trust" (the person's name follows).
  /^(?:the\s+)?(?:estate\s+of|(?:(?:successor|substitute|co)[\s-]+)?(?:trustees?|ttees?)\s+of)\s+(?:the\s+)?/i,
  /[\s,]+(?:as\s+)?(?:(?:successor|substitute|co)[\s-]+)?(?:trustees?|ttees?)\b.*$/i,
  // A year or number of four figures inside a trust's name ("Pat Example 1998 Trust") is part of a person's trust.
  /[\s,]+(?:the\s+)?(?:\d{4}\s+)?(?:(?:family|living|revocable|irrevocable|joint|marital|bypass|survivors?|declaration\s+of)\s+)*trust(?:\s+(?:dated|dtd|u\/a|udt)\b.*|\s+\d{1,4})?$/i,
  /[\s,]+(?:the\s+)?estate(?:\s+of\b.*)?$/i,
  /[\s,#-]+\d{1,3}$/,
];
// The name with each tail removed in turn (and every combination of them, in order), never empty and never the name itself.
export function withoutTail(name) {
  const out = new Set();
  let cur = [String(name ?? '').trim()];
  for (let pass = 0; pass < 3; pass++) {
    const next = [];
    for (const n of cur) for (const t of TAILS) { const s = n.replace(t, '').trim(); if (s && s !== n && !out.has(s)) { out.add(s); next.push(s); } }
    cur = next;
  }
  return [...out];
}
// Bank words the shared list lacks. ALWAYS: BANK (singular), BNK, BKG, BANKING, BANKERS (plural), BANCORP, BANCORPORATION, BANCSHARES, BANC, BANCO and BANCO-prefixed words,
// BANCFIRST, BANCOMPANY, FCU, NATL, FSB, SSB, SVGS, S&L / S AND L (never a bare "SL"), CREDIT UNION, NATIONAL ASSOCIATION, N.A. POSITIONAL, because each can be a
// surname: BK / BKS only when it is not the first word; BANKS only before "of" or after "&" / "and"; TRADERS only beside "&" or "and". Not bank words: singular
// BANKER, THRIFT, bare SL and other BANC* words (Bancroft is a surname).
const BANKISH_ALWAYS = /\b(?:bank|bnk|bkg|banking|bankers|bancorp|bancshares|banc|banco\w*|bancfirst|fcu|natl|fsb|ssb|svgs|s\s?&\s?l|s\s?and\s?l|credit\s+union|national\s+association)\b|\bN\.A\b/i;
const BANKISH_POSITIONAL = [/^\S+\s.*?\bbks?\b/i, /\bbanks\s+of\b/i, /(?:&|\band)\s+banks\b/i, /(?:&|\band)\s+traders\b|\btraders\s*(?:&|and\b)/i];
const BANKISH = { test: (v) => { const t = String(v ?? ''); return BANKISH_ALWAYS.test(t) || BANKISH_POSITIONAL.some((r) => r.test(t)); } };
const CUT_OFF = /(?:&|,|\band)\s*$/i;
const STREET_TRUST = /\b(?:street|avenue|boulevard|plaza|square)\s+trust\b/i;
export function lenderPolicy({ institutions = {}, aliases = {} } = {}) {
  const memo = new Map();
  const baseLike = (name) => { const m = matchLender({ role: 'lender', name: String(name ?? '') }, {}); return m.status === 'set-aside' && m.class === 'person'; };
  // A person with a trust word or a trailing number ("Pat Example, Trustee", "Pat Example Living Trust", "Pat Example 2") is a person too: the name
  // with that tail removed is tested as above. (Here only: the shared matcher, and the county pipeline's order of checks, are unchanged.) A trust
  // COMPANY is not touched: the tail must end the name.
  // The tail-stripped test never makes a bank a person: not when the ORIGINAL name or the remainder carries a bank word (BANKISH: the always-words and the
  // positional ones named above, so a surname such as Banks, Banker, Bancroft, Thrift or Traders, or a first word BK, stays a person), not when the remainder ends in "&", "and" or a
  // comma (a name cut in the middle: "X Banking and" from "X Banking and Trust"), and not for a street word before a bare TRUST ("Elm Street
  // Trust" reads as an institution; "Pat Example Family Trust" does not). The cost: a person whose surname is Bank or Street and whose trust is
  // named that way is not withheld by the tail rule (a name with no tail and no bank word is judged as before).
  const personLike = (name) => {
    const s = String(name ?? '');
    // An abbreviation the shared list lacks (BK, BNK, NATL, FCU, BANCO ...) marks an institution too (only where it cannot be a surname: see BANKISH). The cost: a bank named "Xxx Banks" or "Xxx Traders", with no alias and no exact one-bank match, stays withheld until a principal enters an alias.
    if (BANKISH.test(s) || bankLike(s)) return false;
    if (baseLike(s)) return true;
    if (STREET_TRUST.test(s)) return false;
    return withoutTail(s).some((r) => !CUT_OFF.test(r) && !BANKISH.test(r) && !bankLike(r) && baseLike(r));
  };
  // The match that takes a person-looking name out of the person class: an alias, else exactly one institution. null when there is none.
  const recovered = (name, city = null, state = null) => {
    const raw = String(name ?? '').replace(/\s+/g, ' ').trim(), clean = cleanLenderName(raw);
    if (!raw || raw === PERSON_WITHHELD) return null;
    for (const n of new Set([raw, clean])) { const a = resolveParty({ name: n }, { institutions: {}, aliases }); if (a.key) return { key: a.key, how: 'alias', matchedName: n }; }
    const m = resolveParty({ name: clean, city: city || null, state: state || null }, { institutions, aliases: {} });
    return m.key ? { key: m.key, how: m.how, matchedName: clean } : null;
  };
  const isPerson = (name, city = null, state = null) => {
    if (name === PERSON_WITHHELD) return true;
    const k = `${String(name ?? '')}|${upper(state)}|${upper(city)}`;
    if (!memo.has(k)) memo.set(k, personLike(name) && !recovered(name, city, state));
    return memo.get(k);
  };
  // A lender-name FILTER, as typed and as cleaned (punctuation stripped, as reviewKey does before it compares): a person if either form reads as
  // one, unless an alias or exactly one institution (by name alone: a filter has no city or state) says otherwise.
  const filterIsPerson = (text) => {
    const forms = [...new Set([String(text ?? ''), reviewKey(text)])].filter(Boolean);
    return forms.some(personLike) && !forms.some((f) => recovered(f));
  };
  const shown = (name, city = null, state = null) => (isPerson(name, city, state) ? PERSON_WITHHELD : name);
  return { isPerson, filterIsPerson, shown, recovered, personLike };
}
const NO_CONTEXT = lenderPolicy();
export const isPersonLender = (name, { city = null, state = null, lenders = NO_CONTEXT } = {}) => lenders.isPerson(name, city, state);
export const lenderShown = (name, { city = null, state = null, lenders = NO_CONTEXT } = {}) => lenders.shown(name, city, state);
// A stored loan with its lender's name withheld when it is a person (a loan stored before the rule, or one whose name the policy now withholds).
export const withheldLender = (l, lenders = NO_CONTEXT) => (l?.lender?.name && lenders.shown(l.lender.name, l.lender.city, l.lender.state) !== l.lender.name ? { ...l, lender: { ...l.lender, name: PERSON_WITHHELD } } : l);
// A stored filters description with a person's name removed: `given.lender` (as typed) and `lender` (as normalised).
export function withheldFilters(filters, lenders = NO_CONTEXT) {
  if (!filters || typeof filters !== 'object') return filters;
  const person = (v) => typeof v === 'string' && !/^fdic:\d+$/.test(v) && lenders.filterIsPerson(v);
  let out = filters;
  // The value is replaced by the withheld marker, not deleted, so the description still says a lender filter was given.
  if (person(filters.lender)) out = { ...out, lender: PERSON_WITHHELD };
  if (person(filters.given?.lender)) out = { ...out, given: { ...filters.given, lender: PERSON_WITHHELD } };
  return out;
}
// The version of the person rule a saved search was written under. A search stamped with it is already withheld on every read (withheldSearch)
// and is never rewritten: only a search saved before the rule existed (no stamp) is rewritten at a pull, once, and then stamped. So a change in
// the bank list later cannot rewrite a newer search for good.
export const SEARCH_RULE_VERSION = 2;
// A stored saved search as it may be shown: every loan's lender withheld when a person, and no person's name in its filters. One helper for every
// reader (the web page, the command line) and for the scrub at each standing pull.
export function withheldSearch(doc, lenders = NO_CONTEXT) {
  if (!doc || typeof doc !== 'object') return doc;
  return { ...doc, ...(Array.isArray(doc.loans) ? { loans: doc.loans.map((l) => withheldLender(l, lenders)) } : {}), ...(doc.filters ? { filters: withheldFilters(doc.filters, lenders) } : {}) };
}
// Rewrites the stored saved searches that hold a person's name (loans or filters). Returns how many were rewritten.
export function scrubSearches(dir, lenders = NO_CONTEXT) {
  let n = 0;
  for (const name of listSearches(dir)) {
    const doc = readSearch({ dir, name });
    if (!doc) continue;
    if ((doc.ruleVersion ?? 0) >= SEARCH_RULE_VERSION) continue;
    const clean = { ...withheldSearch(doc, lenders), ruleVersion: SEARCH_RULE_VERSION };
    if (stable(clean) !== stable(doc)) { writeJson(searchPath(dir, name), clean); if (stable(withheldSearch(doc, lenders)) !== stable(doc)) n++; }
  }
  return n;
}

// A row's record, without the run's provenance. The borrower's NAME is read for the id and never stored. The borrower's address (usually
// the hotel itself, though it can be the owner's mailing address) and the project's county and state are kept, so later enrichment can
// attach to them.
export function buildRecord(c, { sector, metro, id, lenders = NO_CONTEXT }) {
  return {
    id, sector: sector ?? null, metro: { cbsa: metro?.cbsa ?? null, label: metro?.label ?? null }, projectCounty: textOrNull(c.ProjectCounty), projectState: textOrNull(c.ProjectState),
    site: { street: textOrNull(c.BorrStreet), city: textOrNull(c.BorrCity), state: textOrNull(c.BorrState), zip: textOrNull(c.BorrZip) },
    naics: { code: textOrNull(c.NaicsCode), description: textOrNull(c.NaicsDescription) }, franchise: { code: textOrNull(c.FranchiseCode), name: textOrNull(c.FranchiseName) },
    businessType: textOrNull(c.BusinessType), businessAge: textOrNull(c.BusinessAge), cdc: textOrNull(c.CDC_Name),
    lender: { name: lenders.shown(textOrNull(c.ThirdPartyLender_Name), textOrNull(c.ThirdPartyLender_City), textOrNull(c.ThirdPartyLender_State)), city: textOrNull(c.ThirdPartyLender_City), state: textOrNull(c.ThirdPartyLender_State) },
    debentureDollars: money(c.GrossApproval), firstMortgageDollars: money(c.ThirdPartyDollars), approvalDate: dateOrNull(c.ApprovalDate), approvalFY: wholeNumber(c.ApprovalFY),
    firstDisbursementDate: dateOrNull(c.FirstDisbursementDate), termInMonths: wholeNumber(c.TermInMonths), processingMethod: textOrNull(c.ProcessingMethod),
    status: upper(tidy(c.LoanStatus)) || null, paidInFullDate: dateOrNull(c.PaidInFullDate), chargeOffDate: dateOrNull(c.ChargeOffDate), chargeOffDollars: money(c.GrossChargeOffAmount),
    jobsSupported: wholeNumber(c.JobsSupported),
  };
}

// ---- The filters ---------------------------------------------------------------------------------------------------------------------
// ONE search, used two ways. The STANDING view is the search with no filters: its defaults come from the rule files (the sectors the rule
// file maps that buybox.json includes, the six metros in metros.json, buybox.json's loan size, the active statuses). An AD HOC search is
// the same search with a principal's filters. Nothing about hotels, the six metros, the size bounds or the statuses is written in the
// search itself. Every key is optional; an unknown key or a malformed value is refused with a plain message, never guessed.
//
//   sector         a sector the rule file maps (config.json sba504.sectors), e.g. hospitality; one or more
//   naics          explicit NAICS prefixes, 2 to 6 digits, e.g. 7211 or 7225,4471 (not together with sector)
//   metro          metro labels or CBSA codes from metros.json, e.g. Denver or 19740
//   state          two-letter states, anywhere in the country, e.g. CO,AZ (not together with metro)
//   county         county names, with exactly one state, e.g. state CO and county Clear Creek (not together with metro)
//   min, max       the bank's first mortgage (ThirdPartyDollars), in dollars
//   status         active (the rule file's EXEMPT and COMMIT), paid-in-full, charged-off, cancelled (cancelled and not funded), closed (the
//                  dictionary's CLOSED, no longer in use), or all
//   approvedFrom   approval date range: a year (2015) or a date (2015-06-30)
//   approvedTo
//   chargedOffFrom charge-off date range: only with a status that includes charged-off, or all
//   chargedOffTo
//   lender         a bank id from the institution list (fdic:12345), or a lender's name exactly as the file gives it (case, spacing and
//                  punctuation aside)
//   brand          a hotel brand, the franchise name exactly (case, spacing and punctuation aside)
export const FILTER_KEYS = Object.freeze(['sector', 'naics', 'metro', 'state', 'county', 'min', 'max', 'status', 'approvedFrom', 'approvedTo', 'chargedOffFrom', 'chargedOffTo', 'lender', 'brand']);
const LIST_KEYS = new Set(['sector', 'naics', 'metro', 'state', 'county', 'status']);
const ITEM = { sector: /^[a-z][a-z0-9-]{0,40}$/, naics: /^\d{2,6}$/, metro: /^(?:\d{5}|[A-Za-z][A-Za-z .'-]{0,40})$/, state: /^[A-Za-z]{2}$/, county: /^[A-Za-z][A-Za-z .'-]{0,40}$/, status: /^[a-z][a-z -]{0,20}$/ };
const NAME = /^[A-Za-z0-9][A-Za-z0-9 .,&'()/:-]{0,119}$/;
const bad = (msg) => { throw new Error(msg); };

// A filters object (or the command line's flags, as strings) checked for form: known keys, right types, lengths and characters. Returns
// the canonical object: lists as arrays, numbers as numbers, states in capitals, dates as YYYY or YYYY-MM-DD. Throws a plain error.
export function parseFilters(input = {}) {
  if (input === null || input === undefined) return {};
  if (typeof input !== 'object' || Array.isArray(input)) bad('Filters must be an object of named filters.');
  const out = {};
  for (const [k, raw] of Object.entries(input)) {
    if (!FILTER_KEYS.includes(k)) bad(`Unknown filter "${String(k).slice(0, 40)}". The filters are: ${FILTER_KEYS.join(', ')}.`);
    if (raw === undefined || raw === null || raw === '') continue;
    if (LIST_KEYS.has(k)) {
      const items = (Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : bad(`Filter ${k} must be a list or comma-separated text.`)).map((x) => (typeof x === 'string' || typeof x === 'number' ? String(x).trim() : bad(`Filter ${k} holds something that is not text.`))).filter(Boolean);
      if (!items.length) continue;
      if (items.length > 50) bad(`Filter ${k} has more than 50 values.`);
      out[k] = [...new Set(items.map((x) => { if (!ITEM[k].test(x)) bad(`Filter ${k}: "${x.slice(0, 40)}" is not a valid value.`); return k === 'state' ? x.toUpperCase() : k === 'status' ? x.toLowerCase().replace(/ +/g, '-') : k === 'sector' ? x : x; }))];
    } else if (k === 'min' || k === 'max') {
      const n = typeof raw === 'number' ? raw : /^\d{1,11}(?:\.\d+)?$/.test(String(raw).trim()) ? Number(String(raw).trim()) : NaN;
      if (!Number.isFinite(n) || n < 0 || n > 1e10) bad(`Filter ${k} must be a dollar amount from 0 to 10,000,000,000.`);
      out[k] = n;
    } else if (/From$|To$/.test(k)) {
      const s = String(raw).trim();
      const ok = /^\d{4}$/.test(s) ? Number(s) >= 1980 && Number(s) <= 2100 : /^\d{4}-\d{2}-\d{2}$/.test(s) && validYmd(s);
      if (!ok) bad(`Filter ${k} must be a year (2015) or a date (2015-06-30).`);
      out[k] = s;
    } else if (k === 'lender' || k === 'brand') {
      const s = tidy(raw);
      if (!NAME.test(s)) bad(`Filter ${k} must be a name of letters, digits and ordinary punctuation, up to 120 characters.`);
      out[k] = s;
    }
  }
  return out;
}

const yearStart = (s) => (s.length === 4 ? `${s}-01-01` : s);
const yearEnd = (s) => (s.length === 4 ? `${s}-12-31` : s);
export const nameKey = (v) => franchiseKey(v);   // the one normal form of a franchise name (src/brands.mjs): accents folded, then letters and digits only

// The filters checked against the rule files and resolved into what the search applies. `parsed` is parseFilters' result (or the raw
// input; it is parsed again). Throws a plain error for an unknown sector, metro or status, a combination that makes no sense, or a range
// that is backwards. isDefault is true when no filter was given.
export function resolveFilters(input, rules, { lenders = NO_CONTEXT } = {}) {
  const f = parseFilters(input);
  if (f.sector && f.naics) bad('Give a sector or NAICS prefixes, not both.');
  if (f.metro && (f.state || f.county)) bad('Give a metro, or states and counties, not both.');
  if (f.county && (!f.state || f.state.length !== 1)) bad('A county needs exactly one state: --state XX --county NAME.');
  let sectors = rules.sectors;
  if (f.sector) sectors = f.sector.map((s) => rules.allSectors.find((x) => x.sector === s) ?? bad(`"${s}" is not a sector in the rule file (config.json sba504.sectors: ${rules.allSectors.map((x) => x.sector).join(', ')}).`));
  if (f.naics) sectors = [{ sector: null, prefixes: f.naics }];
  let place = { kind: 'metros', cbsas: new Set(rules.metroList.map((m) => m.cbsa)) };
  if (f.metro) {
    const cbsas = f.metro.map((m) => rules.metroList.find((x) => x.cbsa === m || x.label.toLowerCase() === m.toLowerCase())?.cbsa ?? bad(`"${m}" is not a metro in metros.json (${rules.metroList.map((x) => `${x.label} ${x.cbsa}`).join(', ')}).`));
    place = { kind: 'metros', cbsas: new Set(cbsas) };
  } else if (f.county) place = { kind: 'counties', state: f.state[0], counties: new Set(f.county.map(countyKey)) };
  else if (f.state) place = { kind: 'states', states: new Set(f.state) };
  const minUsd = f.min ?? rules.minUsd, maxUsd = f.max ?? rules.maxUsd;
  if (minUsd > maxUsd) bad(`The minimum first mortgage (${minUsd}${f.min === undefined ? ", the buy box's" : ''}) is above the maximum (${maxUsd}${f.max === undefined ? ", the buy box's" : ''}). Give both when you leave the buy box's range.`);
  const names = f.status ?? ['active'];
  let statuses = null;
  if (names.includes('all')) { if (names.length > 1) bad('Status "all" stands alone.'); }
  else {
    statuses = new Set();
    for (const n of names) (rules.statusGroups.get(n) ?? bad(`"${n}" is not a status group (${[...rules.statusGroups.keys(), 'all'].join(', ')}).`)).forEach((c) => statuses.add(c));
  }
  const from = f.approvedFrom ? yearStart(f.approvedFrom) : null, to = f.approvedTo ? yearEnd(f.approvedTo) : null;
  if (from && to && from > to) bad('The approval range is backwards.');
  const cFrom = f.chargedOffFrom ? yearStart(f.chargedOffFrom) : null, cTo = f.chargedOffTo ? yearEnd(f.chargedOffTo) : null;
  if (cFrom && cTo && cFrom > cTo) bad('The charge-off range is backwards.');
  if ((cFrom || cTo) && statuses && !names.includes('charged-off')) bad('A charge-off date range needs a status that includes charged-off (or all).');
  if (f.lender && !/^fdic:\d+$/.test(f.lender) && lenders.filterIsPerson(f.lender)) bad('Filter lender reads as a person\'s name. A lender named as a person is never named, so it cannot be searched for.');
  const lender = f.lender ? (/^fdic:\d+$/.test(f.lender) ? { key: f.lender, name: null } : { key: null, name: reviewKey(f.lender) }) : null;
  if (lender && !lender.key && !lender.name) bad('Filter lender must hold a name.');
  return { given: f, isDefault: !Object.keys(f).length, sectors, place, minUsd, maxUsd, statuses, statusNames: names, from, to, cFrom, cTo, lender, brand: f.brand ? nameKey(f.brand) : null };
}

// The filters in words, for a stored search and for printing: what was asked and what the defaults were.
export function describeFilters(r) {
  return {
    given: r.given, standing: r.isDefault,
    sectors: r.sectors.map((s) => s.sector ?? `NAICS ${s.prefixes.join(', ')}`),
    naicsPrefixes: r.sectors.flatMap((s) => s.prefixes),
    place: r.place.kind === 'metros' ? { metros: [...r.place.cbsas] } : r.place.kind === 'states' ? { states: [...r.place.states] } : { state: r.place.state, counties: [...r.place.counties] },
    firstMortgage: { minUsd: r.minUsd, maxUsd: r.maxUsd }, statuses: r.statuses ? r.statusNames : ['all'],
    approved: { from: r.from, to: r.to }, chargedOff: { from: r.cFrom, to: r.cTo }, lender: r.lender ? (r.lender.key ?? r.lender.name) : null, brand: r.given.brand ?? null,
  };
}

// ---- The search ----------------------------------------------------------------------------------------------------------------------
// createSearch(resolvedFilters, rules, { matchOf, stored }) returns { addTable(table), finish() }. Tables are fed one at a time (the two
// 504 files are about 60 MB each, so a table can be dropped once its rows are read). `matchOf(lender)` is the lender match (only a lender
// filter needs it). `stored` (the standing view only) is the stored loans by id: a stored loan is followed whatever its status is now, so
// a loan that was active last quarter and is paid off now is read, and its change recorded.
// finish() returns { loans, counts }: the records, in file order, and how many rows survived each filter in turn (cumulative):
//   rows, place, sector, status, size, approved, chargedOff, brand, lender   (and `matched`, the last)
// The filter stages, applied to one project in turn, as a view of its fields: a raw row (rowView) or a stored record (recordView). Each stage
// counts a project only if it passed the ones before it. Returns whether the project passed them all.
const STAGE_NAMES = ['rows', 'place', 'sector', 'status', 'size', 'approved', 'chargedOff', 'brand', 'lender'];
const emptyStages = () => Object.fromEntries(STAGE_NAMES.map((k) => [k, 0]));
const inRange = (v, from, to) => (!from && !to) || (v !== null && (!from || v >= from) && (!to || v <= to));
function passesStages(filters, v, stages, matchOf) {
  const p = filters.place;
  stages.rows++;
  const placeOk = p.kind === 'metros' ? !!v.metro && p.cbsas.has(v.metro.cbsa) : p.kind === 'states' ? p.states.has(v.state) : v.state === p.state && p.counties.has(countyKey(v.county));
  let ok = placeOk; if (ok) stages.place++;
  ok = ok && filters.sectors.some((s) => s.prefixes.some((x) => v.naics.startsWith(x))); if (ok) stages.sector++;
  ok = ok && (!filters.statuses || filters.statuses.has(v.status)); if (ok) stages.status++;
  ok = ok && v.first !== null && v.first >= filters.minUsd && v.first <= filters.maxUsd; if (ok) stages.size++;
  ok = ok && inRange(v.approved, filters.from, filters.to); if (ok) stages.approved++;
  ok = ok && inRange(v.off, filters.cFrom, filters.cTo); if (ok) stages.chargedOff++;
  ok = ok && (!filters.brand || nameKey(v.brand) === filters.brand); if (ok) stages.brand++;
  if (ok && filters.lender) {
    if (filters.lender.name) ok = reviewKey(v.lender.name) === filters.lender.name;
    else { const m = matchOf?.(v.lender, v.state); ok = m?.status === 'matched' && m.key === filters.lender.key; }
  }
  if (ok) stages.lender++;
  return ok;
}
// A raw row's view (the fields tidied as the search reads them), and a stored record's.
const rowView = (c, metro, lenders = NO_CONTEXT) => ({ state: upper(tidy(c.ProjectState)), county: c.ProjectCounty, metro, naics: tidy(c.NaicsCode), status: upper(tidy(c.LoanStatus)), first: money(c.ThirdPartyDollars),
  approved: dateOrNull(c.ApprovalDate), off: dateOrNull(c.ChargeOffDate), brand: tidy(c.FranchiseName), lender: { name: lenders.shown(tidy(c.ThirdPartyLender_Name), tidy(c.ThirdPartyLender_City), tidy(c.ThirdPartyLender_State)), city: tidy(c.ThirdPartyLender_City), state: tidy(c.ThirdPartyLender_State) } });   // a person's name is never compared with a filter
const recordView = (r, lenders = NO_CONTEXT) => ({ state: upper(tidy(r.projectState)), county: r.projectCounty, metro: r.metro?.cbsa ? r.metro : null, naics: r.naics?.code ?? '', status: upper(r.status), first: r.firstMortgageDollars ?? null,
  approved: r.approvalDate ?? null, off: r.chargeOffDate ?? null, brand: r.franchise?.name ?? '', lender: { name: lenders.shown(r.lender?.name ?? '', r.lender?.city ?? '', r.lender?.state ?? ''), city: r.lender?.city ?? '', state: r.lender?.state ?? '' } });

export function createSearch(filters, rules, { matchOf = null, stored = null, lenders = NO_CONTEXT } = {}) {
  const known = stored instanceof Set ? stored : new Set(Object.keys(stored ?? {}));
  const stages = emptyStages();
  const extra = { programOther: 0, followed: 0, duplicateIds: 0, duplicateRows: 0, kept: 0 };
  const nextId = idAssigner(), records = [];
  const fileSectors = rules.allSectors;
  function addTable(table) {
    for (const cells of table.rows) {
      const c = rowObject(cells, table.at);
      const program = upper(tidy(c.Program));
      if (program && program !== '504') { extra.programOther++; continue; }
      // Every 504 row gets its id, kept or not, so the ordinal of a duplicate does not depend on the filters or on what is stored.
      const { id, n } = nextId(c);
      if (n > 1) extra.duplicateRows++;
      const metro = metroOfProject(c.ProjectState, c.ProjectCounty, rules);
      const ok = passesStages(filters, rowView(c, metro, lenders), stages, matchOf);
      // A stored loan is followed wherever the file now puts it, so a loan paid off since last quarter is read and its change recorded.
      if (!ok && !known.has(id)) continue;
      if (n > 1) extra.duplicateIds++;
      extra.kept++;
      if (!ok) extra.followed++;
      // Sector and metro are the current row's, never the stored loan's: a corrected NAICS code or county shows as it now is.
      records.push(buildRecord(c, { sector: sectorOf(tidy(c.NaicsCode), fileSectors), metro, id, lenders }));
    }
  }
  return { addTable, finish: () => ({ loans: records, counts: { ...stages, ...extra, matched: stages.lender } }) };
}

// ---- The summary of a set of loans ------------------------------------------------------------------------------------------------
const plus = (o, k, n = 1) => { o[k] = (o[k] ?? 0) + n; };
const bump = (o, k, dollars) => { const e = (o[k] ??= { projects: 0, firstMortgageDollars: 0 }); e.projects++; e.firstMortgageDollars += dollars ?? 0; };
const sorted = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
const sansStamp = ({ builtAt, runId, ...rest }) => stable(rest);

// The lender of a loan, matched to a bank (src/lenders.mjs matchLender: an alias, then the exact normalised name narrowed by state and
// city; one bank is a match, several are ambiguous, none is unmatched; nothing fuzzy), cached by name, city and state.
export function lenderMatcher({ institutions = {}, aliases = {} } = {}) {
  const memo = new Map(), policy = lenderPolicy({ institutions, aliases });
  const match = (lender, projectState = null) => {
    if (lender?.name === PERSON_WITHHELD) return { status: 'set-aside', class: 'person', name: PERSON_WITHHELD };
    const k = `${reviewKey(lender?.name)}|${upper(lender?.state)}|${upper(lender?.city)}`;
    if (!memo.has(k)) {
      const party = { role: 'lender', name: lender?.name ?? '', city: lender?.city, state: lender?.state };
      let m = matchLender(party, { institutions, aliases, documentState: projectState });
      // The shared matcher sets a person-looking name aside before it tries an alias or an institution; here an alias, or exactly one institution, wins (lenderPolicy).
      if (m.status === 'set-aside' && m.class === 'person') { const r = policy.recovered(party.name, party.city, party.state); if (r) m = { status: 'matched', key: r.key, how: r.how, name: party.name, matchedName: r.matchedName }; }
      memo.set(k, m);
    }
    return memo.get(k);
  };
  match.policy = policy;
  match.key = (lender) => `${reviewKey(lender?.name)}|${upper(lender?.state)}|${upper(lender?.city)}`;
  return match;
}

// Counts and dollars of loans, by matched bank; and the review list of lender names that matched no bank or several. `loans` are records.
// Counts only: no borrower, no address. Returns { perBank: Map(key -> counts), review: [...], setAside: [...], totals }.
export function summarizeLoans(loans, { match, institutions = {} }) {
  const perBank = new Map(), review = new Map(), aside = new Map();
  const totals = { projects: 0, firstMortgageDollars: 0, matched: 0, matchedDollars: 0, ambiguous: 0, unmatched: 0, setAside: 0 };
  const lenders = { matched: new Set(), ambiguous: new Set(), unmatched: new Set() };
  for (const l of loans) {
    const m = match(l.lender, l.projectState);
    const dollars = l.firstMortgageDollars ?? 0;
    const lk = match.key(l.lender);
    totals.projects++; totals.firstMortgageDollars += dollars;
    if (m.status === 'matched') {
      totals.matched++; totals.matchedDollars += dollars; lenders.matched.add(lk);
      const i = institutions?.[m.key.slice(5)] ?? {};
      const e = perBank.get(m.key) ?? { key: m.key, bank: { name: i.NAME ?? null, city: i.CITY ?? null, state: i.STALP ?? null }, projects: 0, firstMortgageDollars: 0, largestFirstMortgage: 0, byStatus: {}, byMetro: {}, bySector: {}, byApprovalYear: {} };
      perBank.set(m.key, e);
      e.projects++; e.firstMortgageDollars += dollars; e.largestFirstMortgage = Math.max(e.largestFirstMortgage, dollars);
      plus(e.byStatus, l.status ?? 'unknown');
      bump(e.byMetro, l.metro?.label ?? 'outside the six metros', dollars); bump(e.bySector, l.sector ?? 'other', dollars); bump(e.byApprovalYear, String(approvalYear(l) ?? 'unknown'), dollars);
    } else if (m.status === 'set-aside') {
      totals.setAside++;
      const k = m.class === 'person' ? 'person' : `${m.class}:${reviewKey(m.name)}`;
      const e = aside.get(k) ?? { name: m.class === 'person' ? PERSON_WITHHELD : m.name, class: m.class, why: SET_ASIDE[m.class], projects: 0 };
      e.projects++; aside.set(k, e);
    } else {
      totals[m.status]++; lenders[m.status].add(lk);
      const e = review.get(lk) ?? { name: l.lender.name, city: l.lender.city, state: l.lender.state, status: m.status, bankLike: bankLike(m.matchedName || m.name), candidates: m.candidates ?? [], suggestions: m.suggestions ?? [], projects: 0, firstMortgageDollars: 0, metros: [] };
      e.projects++; e.firstMortgageDollars += dollars;
      const label = l.metro?.label ?? 'outside the six metros';
      if (!e.metros.includes(label)) e.metros.push(label);
      review.set(lk, e);
    }
  }
  const entries = [...review.values()].sort((a, b) => (Number(b.bankLike) - Number(a.bankLike)) || (Number(b.status === 'ambiguous') - Number(a.status === 'ambiguous')) || (b.projects - a.projects) || (a.name < b.name ? -1 : 1));
  const setAside = [...aside.values()].sort((a, b) => (a.class !== b.class ? (a.class < b.class ? -1 : 1) : b.projects - a.projects || (a.name < b.name ? -1 : 1)));
  return { perBank, review: entries, setAside, totals: { ...totals, lendersMatched: lenders.matched.size, lendersAmbiguous: lenders.ambiguous.size, lendersUnmatched: lenders.unmatched.size } };
}

// The whole search over parsed tables: filters -> { loans, perBank, review, setAside, counts, totals }. `ctx` holds the rules, the
// institution list and the aliases (for the lender match). Pure. The standing view and an ad hoc search both call it.
export function searchTables(tables, input, { rules, institutions = {}, aliases = {}, stored = null } = {}) {
  const match = lenderMatcher({ institutions, aliases });
  const filters = resolveFilters(input, rules, { lenders: match.policy });
  const s = createSearch(filters, rules, { matchOf: (lender, state) => match(lender, state), stored, lenders: match.policy });
  for (const t of tables) s.addTable(t);
  const { loans, counts } = s.finish();
  const sum = summarizeLoans(loans, { match, institutions });
  return { filters, loans, perBank: sum.perBank, review: sum.review, setAside: sum.setAside, counts, totals: sum.totals };
}

// ---- The base --------------------------------------------------------------------------------------------------------------------------
// WHY. A principal wants to change the search and see the answer at once, at any time. The SBA's files are 114 MB, so a web request can
// neither wait for the worker nor download them. So every standing pull also stores a BASE: every 504 loan in the rule file's metros, of
// every industry and size, in sba504/base/<cbsa>.json (one document per metro), built from the same parsed rows as the standing view and
// in the same record shape (no borrower name). searchBase runs the one search over it. Context for principals only, like the rest of
// sba504/: never scored, never given to a model (LOADS.sba504 is the only list that covers it; test/sba504-handoff.test.mjs).
//
// WHAT IT KEEPS (config.json sba504.base): the active loans, and the paid-in-full and charged-off loans whose paid or charge-off date is
// within closedWithinYears of the file's as-of date. Cancelled and not-funded loans are not kept, nor is anything older. A search that asks
// for what the base does not hold is not answered as if it did: see baseNeeds, baseStatusCover and searchBase.
export const BASE_NOTE = 'The stored data holds every 504 loan in the six metros that is active, and the loans paid in full or charged off within the last few years. It does not hold cancelled, unfunded or closed loans, older paid or charged-off loans, or anything outside the six metros.';
export const closedSince = (asOf, years) => `${Number(String(asOf).slice(0, 4)) - years}${String(asOf).slice(4)}`;
const CLOSED_COLUMN = { 'paid-in-full': 'PaidInFullDate', 'charged-off': 'ChargeOffDate' };

// createBase(rules, { asOf }) returns { addTable(table), finish() }, fed the tables as createSearch is. finish() gives { byMetro: Map(cbsa -> records), counts, since }.
export function createBase(rules, { asOf, lenders = NO_CONTEXT }) {
  const keep = new Set(rules.base.keep), since = closedSince(asOf, rules.base.closedWithinYears);
  const groupOf = (status) => (rules.active.has(status) ? 'active' : [...rules.statusGroups].find(([g, set]) => g !== 'active' && set.has(status))?.[0] ?? null);
  const byMetro = new Map(rules.metroList.map((m) => [m.cbsa, []]));
  const counts = { inMetros: 0, kept: 0, byGroup: {}, notKept: 0, undated: 0, tooOld: 0, duplicateIds: 0 };
  const nextId = idAssigner();
  function addTable(table) {
    for (const cells of table.rows) {
      const c = rowObject(cells, table.at);
      const program = upper(tidy(c.Program));
      if (program && program !== '504') continue;
      const { id, n } = nextId(c);   // every 504 row advances the ordinal, in or out of the metros, kept or not (idAssigner)
      const metro = metroOfProject(c.ProjectState, c.ProjectCounty, rules);
      if (!metro) continue;
      counts.inMetros++;
      const group = groupOf(upper(tidy(c.LoanStatus)));
      if (!group || !keep.has(group)) { counts.notKept++; continue; }
      if (CLOSED_COLUMN[group]) {
        const d = dateOrNull(c[CLOSED_COLUMN[group]]);
        if (!d) { counts.undated++; continue; }
        if (d < since) { counts.tooOld++; continue; }
      }
      if (n > 1) counts.duplicateIds++;
      byMetro.get(metro.cbsa).push(buildRecord(c, { sector: sectorOf(tidy(c.NaicsCode), rules.allSectors), metro, id, lenders }));
      counts.kept++; counts.byGroup[group] = (counts.byGroup[group] ?? 0) + 1;
    }
  }
  return { addTable, finish: () => ({ byMetro, counts, since }) };
}

// A record without its metro (the document names it once); baseRecords puts it back.
const lean = ({ metro, ...rest }) => rest;
// The documents, one per metro. Throws, naming each metro over the cap and its count, when a metro holds more than
// base.maxLoansPerDocument: the base is never cut short to fit. Counts only in the message.
export function baseDocuments({ byMetro, since }, { rules, asOf, runId = null, now = new Date() }) {
  const over = [...byMetro].filter(([, l]) => l.length > rules.base.maxLoansPerDocument).map(([cbsa, l]) => `${rules.metroList.find((m) => m.cbsa === cbsa)?.label ?? cbsa} (${l.length})`);
  if (over.length) throw new Error(`The base step stopped: ${over.join(', ')} hold more loans than config.json sba504.base.maxLoansPerDocument (${rules.base.maxLoansPerDocument}). Nothing was stored for the base. Raise the cap (check the database copes with a larger document) or narrow what the base keeps.`);
  const keep = { groups: [...rules.base.keep], closedWithinYears: rules.base.closedWithinYears, closedSince: since };
  return rules.metroList.map((m) => {
    const loans = (byMetro.get(m.cbsa) ?? []).slice().sort((a, b) => (a.id < b.id ? -1 : 1));
    const byStatus = {};
    for (const l of loans) plus(byStatus, l.status ?? 'unknown');
    return { cbsa: m.cbsa, label: m.label, asOf, builtAt: now.toISOString(), runId, contextOnly: true, note: CONTEXT_NOTE, area: AREA_NOTE, keep, counts: { loans: loans.length, byStatus: sorted(byStatus) }, loans: loans.map(lean) };
  });
}
export const baseDocSize = (doc) => Buffer.byteLength(JSON.stringify(doc));

// Writes the documents that changed (a re-read of the same file rewrites nothing). Returns { written, metros: [{ cbsa, label, loans, bytes }] }.
export function writeBase(dir, docs) {
  const P = sba504Paths(dir);
  let written = 0;
  for (const d of docs) {
    const old = readJson(P.baseDoc(d.cbsa), null);
    if (old && sansStamp(old) === sansStamp(d)) continue;
    writeJson(P.baseDoc(d.cbsa), d); written++;
  }
  return { written, metros: docs.map((d) => ({ cbsa: d.cbsa, label: d.label, loans: d.loans.length, bytes: baseDocSize(d) })) };
}
export const readBaseDoc = ({ dir, cbsa }) => readJson(sba504Paths(dir).baseDoc(cbsa), null);
// A document's records with the metro put back, as the standing view stores them.
export const baseRecords = (doc) => (doc?.loans ?? []).map((l) => ({ ...l, metro: { cbsa: doc.cbsa, label: doc.label } }));

// What a search needs from the base, and what the base cannot answer. `filters` is resolveFilters' result. Returns
//   { cbsas: [the metros whose documents to read], outside: [{ kind: 'place', what, text }] }
// A metro search needs those metros. A county search needs the metros the counties belong to; a county in none of them is outside. A state
// search reaches counties outside the metros, so it is outside: the base is not a state's loans.
export function baseNeeds(filters, rules) {
  const p = filters.place;
  if (p.kind === 'metros') return { cbsas: [...p.cbsas], outside: [] };
  if (p.kind === 'states') return { cbsas: [], outside: [...p.states].map((st) => ({ kind: 'place', what: st, text: `${st} as a whole reaches counties outside the six metros` })) };
  const cbsas = new Set(), outside = [];
  for (const name of filters.given.county ?? []) {
    const m = rules.metroOf.get(`${p.state}|${countyKey(name)}`);
    if (m) cbsas.add(m.cbsa); else outside.push({ kind: 'place', what: `${name}, ${p.state}`, text: `${name} County, ${p.state} is not in one of the six metros` });
  }
  return { cbsas: [...cbsas], outside };
}

// How far the base's statuses answer the search: { outside: [statuses the base does not hold], limits: [sentences], complete }. `keep` is
// the base document's own record of what it kept. The paid or charged-off loans it holds are the recent ones: a search is complete for them
// only when its approval range starts inside the window (a loan cannot be paid off before it is approved), or, for charged-off, its
// charge-off range does.
export function baseStatusCover(filters, keep) {
  const groups = new Set(keep.groups);
  const outside = [], limits = [];
  const since = keep.closedSince;
  const names = filters.statusNames;
  const inWindow = (name) => (filters.from && filters.from >= since) || (name === 'charged-off' && filters.cFrom && filters.cFrom >= since);
  if (names.includes('all')) return { outside, limits: [`Cancelled and unfunded loans, closed loans, and loans paid in full or charged off before ${since}, are not in the stored data.`], complete: false };
  for (const n of names) {
    if (!groups.has(n)) outside.push({ kind: 'status', what: n, text: `Loans with the status "${n}" are not kept in the stored data` });
    else if (n !== 'active' && !inWindow(n)) limits.push(`Only loans ${n === 'paid-in-full' ? 'paid in full' : 'charged off'} since ${since} are stored; older ones are in the SBA's full file.`);
  }
  return { outside, limits, complete: !outside.length && !limits.length };
}

const largestFirst = (a, b) => (b.firstMortgageDollars ?? 0) - (a.firstMortgageDollars ?? 0) || (a.id < b.id ? -1 : 1);
// The search over the base. `docs` are the base documents by CBSA (the ones baseNeeds names; others may be present and are ignored).
// For a search the base can answer, the same result as searchTables over the raw rows:
//   { status: 'ok', asOf, filters, loans, perBank, review, setAside, counts, totals, coverage: { complete, limits, since } }
// and for one it cannot, never a partial answer in its place:
//   { status: 'outside', asOf, reasons: [{ kind: 'place' | 'status' | 'missing', what, text }], filters, message }
// A refused filter throws a plain error (resolveFilters), as everywhere. Pure.
export function searchBase({ docs = {}, input = {}, rules, institutions = {}, aliases = {} }) {
  const match = lenderMatcher({ institutions, aliases });
  const filters = resolveFilters(input, rules, { lenders: match.policy });
  const needs = baseNeeds(filters, rules);
  const reasons = [...needs.outside];
  const labelOf = (c) => rules.metroList.find((m) => m.cbsa === c)?.label ?? c;
  for (const c of needs.cbsas) if (!docs[c]) reasons.push({ kind: 'missing', what: labelOf(c), text: `The stored data for ${labelOf(c)} has not been built yet` });
  const have = needs.cbsas.map((c) => docs[c]).filter(Boolean);
  const asOf = have[0]?.asOf ?? null;
  let cover = { limits: [], complete: true };
  if (have.length) {
    if (new Set(have.map((d) => d.asOf)).size > 1) reasons.push({ kind: 'missing', what: 'as-of date', text: 'The stored data for the metros comes from different SBA files' });
    cover = baseStatusCover(filters, have[0].keep);
    reasons.push(...cover.outside);
  }
  if (reasons.length) return { status: 'outside', asOf, reasons, filters: describeFilters(filters), message: `The stored data cannot answer this search: ${reasons.map((r) => r.text).join('; ')}. It needs the SBA's full file.` };
  const matchOf = (lender, state) => match(lender, state);
  const stages = emptyStages();
  const loans = [];
  for (const doc of have) for (const r of baseRecords(doc)) if (passesStages(filters, recordView(r, match.policy), stages, matchOf)) loans.push({ ...withheldLender(r, match.policy), sector: sectorOf(r.naics?.code, rules.allSectors) });   // the sector by the rule file as it is now
  loans.sort(largestFirst);   // the order the standing view lists, so its sums add up in the same order too
  const sum = summarizeLoans(loans, { match, institutions });
  return { status: 'ok', asOf, filters, loans, perBank: sum.perBank, review: sum.review, setAside: sum.setAside, counts: { ...stages, matched: stages.lender, kept: loans.length }, totals: sum.totals,
    coverage: { complete: cover.complete, limits: cover.limits, since: have[0]?.keep?.closedSince ?? null } };
}

// The standing view from the stored loans (sba504/loans.json and state.json), as the same kind of result: the loans the bank files count.
export function standingView({ loans = {}, state = {}, rules, institutions = {}, aliases = {} }) {
  const filters = resolveFilters({}, rules);
  const asOf = state?.asOf ?? null;
  const match = lenderMatcher({ institutions, aliases });
  const live = standingLoans(loans, rules, asOf, match.policy).sort(largestFirst);
  const sum = summarizeLoans(live, { match, institutions });
  return { status: 'ok', standing: true, asOf, filters, loans: live, perBank: sum.perBank, review: sum.review, setAside: sum.setAside, counts: { kept: live.length, lender: live.length, matched: sum.totals.matched }, totals: sum.totals,
    coverage: { complete: true, limits: [], since: null } };
}

// Each loan with its lender's match, for display and for a saved search: { ...loan, bank: 'fdic:123' | null, lenderMatch: 'matched' | 'ambiguous' | 'unmatched' | 'set-aside' }.
export function withBanks(loans, { institutions = {}, aliases = {} } = {}) {
  const match = lenderMatcher({ institutions, aliases });
  return loans.map((l) => { const m = match(l.lender, l.projectState); return { ...l, bank: m.status === 'matched' ? m.key : null, lenderMatch: m.status }; });
}

// ---- The quarter's change ---------------------------------------------------------------------------------------------------------
// Pure. `store` is the stored loans by id; `incoming` the records this read built. A new id is stored with this file's as-of date as its
// first sighting; a known id whose content hash differs is updated (and the changed fields named); a known id with the same hash is left
// as it is (the same object, so nothing is rewritten and a re-read of the same file is a no-op). A stored loan the file does not list
// now stays, as last seen: it is counted as unlisted, and the index leaves it out of every count. Within one read an id counts once.
// `baseline` is true on the first read ever: its "new" loans are the starting list, not a quarter's news.
export function diffLoans(store = {}, incoming = [], { asOf, previousAsOf = null, runId = null, now = new Date(), source = null } = {}) {
  const at = now.toISOString();
  const baseline = !Object.keys(store).length;
  const byId = new Map();
  for (const r of incoming) byId.set(r.id, r);
  const next = { ...store };
  const added = [], changed = [], unchanged = [], statusChanges = [];
  let restamped = 0;
  for (const rec of [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const old = store[rec.id];
    const stamped = { ...rec, contentHash: hashLoan(rec), contextOnly: true, ...(source ? { _source: source } : {}) };
    if (!old) { next[rec.id] = { ...stamped, firstSeenAsOf: asOf, firstRunId: runId, lastSeenAsOf: asOf, updatedAsOf: null, previousStatus: null, statusChangedAsOf: null }; added.push(rec.id); continue; }
    if (old.contentHash === stamped.contentHash) {
      unchanged.push(rec.id);
      if (old.lastSeenAsOf !== asOf) { next[rec.id] = { ...old, lastSeenAsOf: asOf, ...(source ? { _source: source } : {}) }; restamped++; }
      continue;
    }
    const fields = CONTENT.filter((k) => stable(old[k]) !== stable(rec[k]));
    const statusMoved = old.status !== rec.status;
    next[rec.id] = { ...old, ...stamped, firstSeenAsOf: old.firstSeenAsOf, firstRunId: old.firstRunId, lastSeenAsOf: asOf, updatedAsOf: asOf,
      previousStatus: statusMoved ? old.status : old.previousStatus ?? null, statusChangedAsOf: statusMoved ? asOf : old.statusChangedAsOf ?? null };
    changed.push({ id: rec.id, fields });
    if (statusMoved) statusChanges.push({ id: rec.id, old: old.status, new: rec.status });
  }
  const unlisted = Object.values(store).filter((r) => !byId.has(r.id) && r.lastSeenAsOf !== asOf).map((r) => r.id);
  const newlyUnlisted = unlisted.filter((id) => store[id].lastSeenAsOf === previousAsOf);
  return { next, added, changed, unchanged, statusChanges, unlisted, newlyUnlisted, restamped, baseline, at };
}

// Writes the quarter's change after a diff: first the change log (sba504/changes.jsonl), then the loans, only when something was added,
// changed or re-stamped. The log goes FIRST and each line is appended once per as-of date (a line already in the log for that date, with the
// same kind, id, field and values, is not written again), so a run that stops between the two writes is repaired by the next one: it finds the
// loans unwritten, computes the same change and does not repeat a line. (The state, which says which as-of date is stored, is written by the
// caller after both.) Lines: one for a new loan (its id), one for each changed field (the field's name; its value only for `status`, whose values
// are the point), one for a loan the file stopped listing. No borrower, no address, no amount. On the first read, one baseline line replaces a
// line per loan. Returns whether the loans file was written.
export function writeLoanDiff(dir, diff, { runId, asOf }) {
  const P = sba504Paths(dir);
  const dirty = !!(diff.added.length || diff.changed.length || diff.restamped);
  const lineKey = (x) => `${x.kind}|${x.id ?? ''}|${x.field ?? ''}|${x.old ?? ''}|${x.new ?? ''}`;
  const have = new Set((existsSync(P.changes) ? readJsonl(P.changes) : []).filter((x) => x.asOf === asOf).map(lineKey));
  const line = (x) => { if (have.has(lineKey(x))) return; have.add(lineKey(x)); appendJsonl(P.changes, { runId, asOf, at: diff.at, ...x }); };
  if (diff.baseline) { if (diff.added.length) line({ kind: 'baseline', loans: diff.added.length }); }
  else for (const id of diff.added) line({ kind: 'new', id });
  for (const c of diff.changed) for (const field of c.fields) {
    const s = field === 'status' ? diff.statusChanges.find((x) => x.id === c.id) : null;
    line(s ? { kind: 'changed', id: c.id, field, old: s.old, new: s.new } : { kind: 'changed', id: c.id, field, old: CONTEXT_ONLY_VALUE, new: CONTEXT_ONLY_VALUE });
  }
  for (const id of diff.newlyUnlisted) line({ kind: 'unlisted', id });
  if (dirty) writeJson(P.loans, diff.next);
  return dirty;
}

// ---- The index (the standing view) ---------------------------------------------------------------------------------------------------
// The loans that count: listed in the latest file AND passing the default filters as they are NOW (resolveFilters({}, rules)): the project's
// county in a metro, a mapped and included sector by NAICS code, a first mortgage within the buy box's bounds, an active status. Stored loans are
// followed for the change log whatever they become, but the bank files, loansFor and the web's standing view count and list only these; the
// place and the sector are worked out again from the stored county and NAICS code by today's rule files, so a size bound raised, a NAICS code or
// a county corrected by the SBA, or a rule changed, takes a loan out (and the label it carries is the current one, not the one it was stored
// with). Default filters over the base give the same loans (searchBase), which test/sba504.test.mjs holds.
// Returns the loan as the standing view shows it (lender withheld when a person; current sector and metro), or null.
export function standingLoan(r, rules, asOf, filters = resolveFilters({}, rules), lenders = NO_CONTEXT) {
  if (!r || (asOf && r.lastSeenAsOf !== asOf)) return null;
  const m = metroOfProject(r.projectState, r.projectCounty, rules);
  const metro = m ? { cbsa: m.cbsa, label: m.label } : { cbsa: null, label: null };
  if (!passesStages(filters, recordView({ ...r, metro }, lenders), emptyStages(), null)) return null;
  return { ...withheldLender(r, lenders), sector: sectorOf(r.naics?.code, rules.allSectors), metro };
}
export function standingLoans(stored, rules, asOf, lenders = NO_CONTEXT) {
  const filters = resolveFilters({}, rules);
  return Object.values(stored ?? {}).map((l) => standingLoan(l, rules, asOf, filters, lenders)).filter(Boolean);
}
export const countsAsActive = (r, rules, asOf) => standingLoan(r, rules, asOf) !== null;

// Matches every stored loan's lender to a bank, then writes each bank's file (counts and dollars, no borrower, no address), the review list
// of lender names that matched no bank or several, and the index's counts into the state. Reads the stored loans, the FDIC institution list
// and the aliases; never the network. Returns counts only.
export function buildSba504Index({ dir, rules, now = new Date(), runId = null, institutions, aliases } = {}) {
  const P = sba504Paths(dir);
  const inst = institutions ?? readJson(fdicPaths(dir).institutions, {});
  const al = aliases ?? loadAliases(dir);
  const state = readSba504State(dir);
  const asOf = state.asOf;
  const at = now.toISOString();
  const loans = Object.values(readSba504Loans(dir));
  const match = lenderMatcher({ institutions: inst, aliases: al });
  const baseline = !!state.baselineAsOf && state.baselineAsOf === asOf;
  const listed = (l) => !asOf || l.lastSeenAsOf === asOf;
  const live = standingLoans(readSba504Loans(dir), rules, asOf, match.policy);
  const sum = summarizeLoans(live, { match, institutions: inst });
  // What changed in the latest file, and what has left the list, by bank: counts only.
  const quarter = new Map();
  const tally = (key) => { if (!quarter.has(key)) quarter.set(key, { new: 0, statusChanges: {}, closed: {} }); return quarter.get(key); };
  for (const l of loans) {
    const m = match(l.lender, l.projectState);
    if (m.status !== 'matched') continue;
    const t = tally(m.key);
    if (!baseline && l.firstSeenAsOf === asOf) t.new++;
    if (l.statusChangedAsOf === asOf && l.previousStatus) plus(t.statusChanges, `${l.previousStatus} > ${l.status}`);
    if (listed(l) && !rules.active.has(upper(l.status))) plus(t.closed, l.status ?? 'unknown');
  }
  // The standing view's loans of each matched bank, for its brand counts (counts and dollars by franchise name: no address, no borrower, no id).
  const loansOf = new Map();
  for (const l of live) { const m = match(l.lender, l.projectState); if (m.status === 'matched') loansOf.set(m.key, [...(loansOf.get(m.key) ?? []), l]); }
  let bankFilesWritten = 0;
  const known = new Set(listFiles(P.banksDir, '.json').map((f) => f.replace(/\.json$/, '')).filter((f) => /^fdic-\d+$/.test(f)).map((f) => `fdic:${f.slice(5)}`));
  for (const key of [...new Set([...sum.perBank.keys(), ...known])].sort()) {
    const e = sum.perBank.get(key);
    const t = quarter.get(key) ?? { new: 0, statusChanges: {}, closed: {} };
    const rec = { key, builtAt: at, runId, asOf, contextOnly: true, note: CONTEXT_NOTE, area: AREA_NOTE, notes: [...LABEL_LIST],
      bank: e?.bank ?? null,
      counts: { projects: e?.projects ?? 0, firstMortgageDollars: e?.firstMortgageDollars ?? 0, largestFirstMortgage: e?.largestFirstMortgage ?? 0, byStatus: sorted(e?.byStatus ?? {}), byMetro: sorted(e?.byMetro ?? {}),
        bySector: sorted(e?.bySector ?? {}), byApprovalYear: sorted(e?.byApprovalYear ?? {}) },
      brands: brandCounts(loansOf.get(key) ?? []),
      closed: sorted(t.closed), lastQuarter: { asOf, baseline, new: t.new, statusChanges: sorted(t.statusChanges) } };
    const old = readJson(P.bank(key), null);
    if (old && sansStamp(old) === sansStamp(rec)) continue;
    writeJson(P.bank(key), rec);
    bankFilesWritten++;
  }
  const reviewRec = { builtAt: at, runId, asOf, contextOnly: true, note: CONTEXT_NOTE, entries: sum.review, setAside: sum.setAside };
  const oldReview = readJson(P.review, null);
  if (!oldReview || sansStamp(oldReview) !== sansStamp(reviewRec)) writeJson(P.review, reviewRec);
  const t = sum.totals;
  const counts = { loans: loans.length, active: live.length, activeOutsideFilters: loans.filter((l) => listed(l) && rules.active.has(upper(l.status))).length - live.length, notActive: loans.filter((l) => listed(l) && !rules.active.has(upper(l.status))).length, unlisted: loans.filter((l) => !listed(l)).length,
    firstMortgageDollars: t.firstMortgageDollars, matched: t.matched, matchedDollars: t.matchedDollars, ambiguous: t.ambiguous, unmatched: t.unmatched, setAside: t.setAside,
    banks: sum.perBank.size, lendersMatched: t.lendersMatched, lendersAmbiguous: t.lendersAmbiguous, lendersUnmatched: t.lendersUnmatched, review: sum.review.length, bankFilesWritten };
  writeJson(P.state, { ...readSba504State(dir), index: { builtAt: at, runId, asOf, counts } });
  return counts;
}

// Whether a stored bank file was written before brand counts were kept (a refresh that finds the SBA's file unchanged rebuilds the bank files
// from the stored loans when one is, with no download: src/sources/sba504.mjs).
export function bankFilesLackBrands(dir) {
  const P = sba504Paths(dir);
  return listFiles(P.banksDir, '.json').some((f) => /^fdic-\d+\.json$/.test(f) && !Array.isArray(readJson(join(P.banksDir, f), null)?.brands?.byFranchise));
}

// The per-bank summary, for printing: every bank file, largest first-mortgage total first. Counts and dollars only.
export function bankSummaries(dir) {
  const P = sba504Paths(dir);
  return listFiles(P.banksDir, '.json').map((f) => readJson(join(P.banksDir, f), null)).filter((b) => b?.key && b.counts?.projects > 0)
    .sort((a, b) => (b.counts.firstMortgageDollars - a.counts.firstMortgageDollars) || (a.key < b.key ? -1 : 1));
}

// A bank's loans, or a metro's, from the stored loan-level records (the standing view), for a principal only. Active and listed in the
// latest file, as the bank's file counts them.
export function loansFor({ dir, rules, key = null, metro = null, institutions, aliases } = {}) {
  const inst = institutions ?? readJson(fdicPaths(dir).institutions, {});
  const al = aliases ?? loadAliases(dir);
  const match = lenderMatcher({ institutions: inst, aliases: al });
  const asOf = readSba504State(dir).asOf;
  const want = metro ? String(metro).toLowerCase() : null;
  return standingLoans(readSba504Loans(dir), rules, asOf, match.policy).filter((l) => {
    if (want && !(String(l.metro?.label ?? '').toLowerCase() === want || l.metro?.cbsa === want)) return false;
    if (key) { const m = match(l.lender, l.projectState); if (!(m.status === 'matched' && m.key === key)) return false; }
    return true;
  }).sort((a, b) => (b.firstMortgageDollars ?? 0) - (a.firstMortgageDollars ?? 0) || (a.id < b.id ? -1 : 1));
}

// ---- A saved search -----------------------------------------------------------------------------------------------------------------
// sba504/searches/<name>.json: the filters used, the file's as-of date, the honest-label notes, the per-bank summary, the review list and
// the loans with their site fields. Context for principals only, under the same rules as the rest of sba504/ (never scored, never given
// to a model: the same load list covers it). No diff and no change log: a search is a snapshot, rerun when wanted. It is capped (the rule
// file's maxSearchLoans): a search that finds more stores nothing, and the caller says how many it found and asks for narrower filters.
export const searchName = (name) => safeId(name);
export const searchRel = (name) => `sba504/searches/${safeId(name)}.json`;
export const searchPath = (dir, name) => join(dir, 'sba504', 'searches', `${safeId(name)}.json`);
export const readSearch = ({ dir, name }) => readJson(searchPath(dir, name), null);
export const listSearches = (dir) => listFiles(join(dir, 'sba504', 'searches'), '.json').map((f) => f.replace(/\.json$/, ''));

// The part of a search result that is stored. `result` is searchTables' (or the runner's) result.
export function searchRecord({ name, result, asOf, runId, now = new Date(), match }) {
  return {
    name, builtAt: now.toISOString(), runId, asOf, contextOnly: true, ruleVersion: SEARCH_RULE_VERSION, note: CONTEXT_NOTE, area: AREA_NOTE, notes: [...LABEL_LIST],
    filters: describeFilters(result.filters), counts: { ...result.counts, ...result.totals },
    perBank: [...result.perBank.values()].sort((a, b) => b.firstMortgageDollars - a.firstMortgageDollars || (a.key < b.key ? -1 : 1)),
    review: result.review, setAside: result.setAside,
    loans: result.loans.map((l) => { const m = match(l.lender, l.projectState); return { ...l, bank: m.status === 'matched' ? m.key : null, lenderMatch: m.status }; }),
  };
}

// Stores a search under its name, unless it is over the cap. Returns { stored, reason, found, cap }.
export function saveSearch({ dir, name, result, asOf, runId, now, rules, match, overwrite = false }) {
  safeId(name);
  if (!overwrite && readSearch({ dir, name })) return { stored: false, kind: 'exists', found: result.loans.length, cap: rules.maxSearchLoans, reason: `A saved search named "${name}" already exists. Nothing was stored. Choose another name.` };
  const found = result.loans.length, cap = rules.maxSearchLoans;
  if (found > cap) return { stored: false, found, cap, reason: `The search found ${found} loans, more than the ${cap} a stored search may hold (config.json sba504.maxSearchLoans). Nothing was stored. Narrow the filters (a metro, a state, a size range, a status or an approval range) and run it again; the per-bank summary above still stands.` };
  writeJson(searchPath(dir, name), searchRecord({ name, result, asOf, runId, now, match }));
  return { stored: true, found, cap, reason: null };
}

// Saving a search the base can answer, as a quick action (the web app's, in a unit of work over exactly searchLoads(...)): the same
// search as searchBase, stored by saveSearch as the worker's job stores it. Not stored, with the reason: a search that is not answerable
// from the stored data (it needs the SBA's full file: queue it), or only partly (older paid or charged-off loans are not stored), or over
// the cap. A name already in use is refused, so a saved search is never overwritten by accident. Throws a plain error for a bad name or filter.
export const searchLoads = (cbsas, name) => ['sba504/state.json', ...cbsas.map(sba504BaseRel), searchRel(name), 'sources/fdic/institutions.json', 'candidates/aliases.json'];
export function saveBaseSearch({ dir, name, input, rules, now = new Date(), runId = null }) {
  safeId(name);
  const institutions = readJson(fdicPaths(dir).institutions, {}), aliases = loadAliases(dir);
  const f = resolveFilters(input, rules, { lenders: lenderMatcher({ institutions, aliases }).policy });
  if (!Object.keys(f.given).length) throw new Error('A search with no filters is the standing view, which is already stored. Change a filter first.');
  if (readSearch({ dir, name })) throw new Error(`A saved search named "${name}" already exists. Choose another name.`);
  const docs = {};
  for (const c of baseNeeds(f, rules).cbsas) { const d = readBaseDoc({ dir, cbsa: c }); if (d) docs[c] = d; }
  const result = searchBase({ docs, input, rules, institutions, aliases });
  if (result.status !== 'ok') return { stored: false, kind: 'outside', found: 0, cap: rules.maxSearchLoans, reason: result.message };
  if (!result.coverage.complete) return { stored: false, kind: 'partial', found: result.loans.length, cap: rules.maxSearchLoans, reason: `${result.coverage.limits.join(' ')} Queue the search instead, to read the SBA's full file.` };
  const saved = saveSearch({ dir, name, result, asOf: result.asOf, runId, now, rules, match: lenderMatcher({ institutions, aliases }) });
  return { ...saved, kind: saved.stored ? 'stored' : 'cap', name, asOf: result.asOf };
}

// ---- The command line's flags -------------------------------------------------------------------------------------------------------
// --sector hospitality  --naics 7211,7225  --metro denver,"las vegas"  --state CO,AZ  --state CO --county "Clear Creek"  --min 2000000  --max 8000000
// --status active|paid-in-full|charged-off|cancelled|all  --approved-from 2015  --approved-to 2019-06-30  --charged-off-from 2020  --charged-off-to 2022
// --lender fdic:12345 | --lender "Exact Lender Name"  --brand "Exact Brand Name"
// and, for the command, --save NAME  --overwrite (replace a saved search of that name)  --principals  --force  --offline  --json. Any other flag is refused.
export const FLAG_FILTERS = Object.freeze({ sector: 'sector', naics: 'naics', metro: 'metro', state: 'state', county: 'county', min: 'min', max: 'max', status: 'status', 'approved-from': 'approvedFrom', 'approved-to': 'approvedTo',
  'charged-off-from': 'chargedOffFrom', 'charged-off-to': 'chargedOffTo', lender: 'lender', brand: 'brand' });
export const SEARCH_OPTIONS = Object.freeze(['save', 'overwrite', 'principals', 'force', 'offline', 'json']);
export function filtersFromFlags(flags = {}) {
  const out = {};
  for (const [k, v] of Object.entries(flags)) {
    if (k === 'save' && (typeof v !== 'string' || !v.trim())) bad('--save needs a name: --save NAME (lowercase letters, numbers, hyphens and underscores).');
    if (SEARCH_OPTIONS.includes(k)) continue;
    if (!FLAG_FILTERS[k]) bad(`Unknown option --${String(k).slice(0, 40)}. The filters are: ${Object.keys(FLAG_FILTERS).map((x) => `--${x}`).join(' ')}; the options are: ${SEARCH_OPTIONS.map((x) => `--${x}`).join(' ')}.`);
    if (v === true || v === undefined || v === '') bad(`--${k} needs a value.`);
    out[FLAG_FILTERS[k]] = v;
  }
  return out;
}

// ---- A job's parameters (the platform worker and the web app's queue) -------------------------------------------------------------------
// { force?: boolean, filters?: object, name?: string }, nothing else. No parameters: the standing view. Filters need a name to be stored
// under, and a name needs filters (a name alone would store the standing view under it, which the standing view already is). Returns the
// parameters as the job should carry them; throws a plain error for an unknown key, a wrong type or a bad filter.
export const JOB_PARAM_KEYS = Object.freeze(['force', 'filters', 'name']);
// `deferLenderCheck`: the worker's pre-check has no bank list, so it cannot tell a bank named like a person from a person: it leaves the person
// check to runSba504Search, which applies it with the list loaded, before anything is requested or stored. (The web checks with the list at queue time.)
export function jobParams(p, rules, { lenders, deferLenderCheck = false } = {}) {
  if (p === null || p === undefined) return {};
  if (typeof p !== 'object' || Array.isArray(p)) throw new Error('The SBA 504 job takes an object of parameters.');
  for (const k of Object.keys(p)) if (!JOB_PARAM_KEYS.includes(k)) throw new Error(`Unknown SBA 504 job parameter "${String(k).slice(0, 40)}". The parameters are: ${JOB_PARAM_KEYS.join(', ')}.`);
  if (p.force !== undefined && typeof p.force !== 'boolean') throw new Error('The SBA 504 job parameter force must be true or false.');
  const filters = parseFilters(p.filters);
  if (p.name !== undefined && p.name !== null) { if (typeof p.name !== 'string') throw new Error('The saved search name must be text.'); safeId(p.name); }
  const searching = Object.keys(filters).length > 0;
  if (searching && !p.name) throw new Error('A search with filters needs a name to be stored under (lowercase letters, digits, hyphens and underscores).');
  if (!searching && p.name) throw new Error('A name is for a search with filters; with no filters the job refreshes the standing view.');
  if (rules && searching) resolveFilters(filters, rules, lenders ? { lenders } : deferLenderCheck ? { lenders: { ...NO_CONTEXT, filterIsPerson: () => false } } : {});
  return { ...(p.force ? { force: true } : {}), ...(searching ? { filters, name: p.name } : {}) };
}

export { sourceBlock };
