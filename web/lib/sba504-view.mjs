// The SBA 504 page's display logic (docs/sba-504.md; src/sba504.mjs), kept pure so it can be tested without a server. It reads the URL's
// query (the search lives in the URL, so it can be bookmarked and shared), turns the engine's results and saved searches into rows and
// sentences, and picks and formats only: every figure shown is one the engine stored, as approved. Nothing here adds a figure the engine
// did not, and nothing here holds a borrower's name: none is stored.
import { moneyDollars } from './format.mjs';
import { longDate, shortDate } from './loans-view.mjs';

export const SBA504_CONTEXT = 'Context for principals only. Never in a message, never given to a model, and never part of the score.';
export const PAGE_SIZE = 50;

// ---- Words ---------------------------------------------------------------------------------------------------------------------------
export const STATUS_WORDS = Object.freeze({ EXEMPT: 'Active (disbursed)', COMMIT: 'Approved, not yet disbursed', PIF: 'Paid in full', CHGOFF: 'Charged off', CANCLD: 'Cancelled', 'NOT FUNDED': 'Never funded', CLOSED: 'Closed for another reason' });
export const statusWord = (code) => STATUS_WORDS[String(code ?? '').toUpperCase()] ?? (code ? String(code) : 'Not stated');
// The status groups a search may ask for (src/sba504.mjs resolveFilters), in the order the form offers them. The first is the default. The groups
// are the rule file's (config.json sba504.statusGroups, passed in as `groups`), so a group a principal adds there appears in the form with no
// change here; a group this file has no words for is shown by its name.
const GROUP_WORDS = Object.freeze({ active: 'Active', 'paid-in-full': 'Paid in full', 'charged-off': 'Charged off', cancelled: 'Cancelled or never funded', closed: 'Closed for another reason (a status the SBA no longer uses)', all: 'Any status' });
const groupWord = (g) => GROUP_WORDS[g] ?? `${String(g).charAt(0).toUpperCase()}${String(g).slice(1).replace(/-/g, ' ')}`;
export const statusChoices = (groups = ['paid-in-full', 'charged-off', 'cancelled', 'closed']) => [['active', groupWord('active')], ...groups.filter((g) => g !== 'active' && g !== 'all').map((g) => [g, groupWord(g)]), ['all', groupWord('all')]];
export const STATUS_CHOICES = Object.freeze(statusChoices());
const groupInWords = (g) => groupWord(g).toLowerCase().replace(/ \(.*$/, '');
export const SECTOR_WORDS = Object.freeze({ hospitality: 'Hotels and lodging' });
export const sectorLabel = (s) => SECTOR_WORDS[s] ?? (s ? `${String(s).charAt(0).toUpperCase()}${String(s).slice(1).replace(/-/g, ' ')}` : '');

const upperOnly = (s) => /[A-Z]/.test(s) && !/[a-z]/.test(s);
// "LOS ANGELES" -> "Los Angeles"; text that already has lower-case letters is left as it is.
export const titleCase = (v) => { const s = String(v ?? '').trim(); return upperOnly(s) ? s.toLowerCase().replace(/(^|[\s-])([a-z])/g, (m, a, b) => `${a}${b.toUpperCase()}`) : s; };
// $2,500,000, to the dollar: a first mortgage as approved. A missing figure is a dash, never zero.
export const dollars = (n) => (n === null || n === undefined || Number.isNaN(Number(n)) ? '–' : `$${Math.round(Number(n)).toLocaleString('en-US')}`);

// ---- The URL's query ---------------------------------------------------------------------------------------------------------------
const one = (v) => (Array.isArray(v) ? v[0] : v);
const text = (v) => String(one(v) ?? '').trim();
const many = (v) => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]).map((x) => String(x).trim()).filter(Boolean);

// "$2,500,000", "2.5M" or "750k" as dollars; anything else is kept as typed, so the engine refuses it in its own words.
export function parseDollars(v) {
  const s = String(v ?? '').trim();
  const m = /^\$?\s*(\d[\d,]*(?:\.\d+)?)\s*([kKmM])?$/.exec(s);
  if (!m) return s;
  // Commas only as groups of three digits ("1,500,000", "1,500k"): "1,5M" is not $15,000,000, it is left as typed and refused in plain words.
  if (m[1].includes(',') && !/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(m[1])) return s;
  const n = Number(m[1].replace(/,/g, '')) * ({ k: 1e3, m: 1e6 }[String(m[2] ?? '').toLowerCase()] ?? 1);
  return Number.isFinite(n) ? n : s;
}

// The form's fields, as the URL carries them: sector, naics, metro (repeated), state, county, min, max, status, approvedFrom, approvedTo,
// lender, brand. Plus `saved` (open a saved search) and `page`. Returns { filters (for the engine), values (to refill the form), saved, page }.
// An empty box means "not given"; the default status (active) is not sent, so an untouched form is the standing view.
export function readQuery(sp = {}) {
  const values = { sector: text(sp.sector), naics: text(sp.naics), metros: many(sp.metro), state: text(sp.state), county: text(sp.county), min: text(sp.min), max: text(sp.max),
    status: many(sp.status).join(',') || 'active', approvedFrom: text(sp.approvedFrom), approvedTo: text(sp.approvedTo), chargedOffFrom: text(sp.chargedOffFrom), chargedOffTo: text(sp.chargedOffTo), lender: text(sp.lender), brand: text(sp.brand) };
  const filters = {};
  if (values.sector) filters.sector = values.sector;
  if (values.naics) filters.naics = values.naics;
  if (values.metros.length) filters.metro = values.metros;
  if (values.state) filters.state = values.state;
  if (values.county) filters.county = values.county;
  if (values.min) filters.min = parseDollars(values.min);
  if (values.max) filters.max = parseDollars(values.max);
  if (values.status !== 'active') filters.status = values.status;
  if (values.approvedFrom) filters.approvedFrom = values.approvedFrom;
  if (values.approvedTo) filters.approvedTo = values.approvedTo;
  if (values.chargedOffFrom) filters.chargedOffFrom = values.chargedOffFrom;
  if (values.chargedOffTo) filters.chargedOffTo = values.chargedOffTo;
  if (values.lender) filters.lender = values.lender;
  if (values.brand) filters.brand = values.brand;
  const saved = text(sp.saved);
  const page = Math.max(1, Math.floor(Number(text(sp.page))) || 1);
  return { filters, values, saved: saved || null, page };
}

// The engine's filters back into form fields and a query string: for "Run again" on a saved search, the page links and the bank page's link.
export function valuesOfFilters(given = {}) {
  const f = given ?? {};
  const list = (v) => (Array.isArray(v) ? v.join(',') : v ?? '');
  return { sector: list(f.sector), naics: list(f.naics), metros: Array.isArray(f.metro) ? f.metro : f.metro ? [f.metro] : [], state: list(f.state), county: list(f.county), min: f.min ?? '', max: f.max ?? '',
    status: Array.isArray(f.status) ? f.status.join(',') || 'active' : f.status ?? 'active', approvedFrom: f.approvedFrom ?? '', approvedTo: f.approvedTo ?? '', chargedOffFrom: f.chargedOffFrom ?? '', chargedOffTo: f.chargedOffTo ?? '', lender: /name withheld\)$/.test(String(f.lender ?? '')) ? '' : f.lender ?? '', brand: f.brand ?? '' };
}
export function queryOf(values = {}, extra = {}) {
  const p = new URLSearchParams();
  const put = (k, v) => { if (v !== undefined && v !== null && String(v) !== '') p.append(k, String(v)); };
  for (const k of ['sector', 'naics']) put(k, values[k]);
  for (const m of values.metros ?? []) put('metro', m);
  for (const k of ['state', 'county', 'min', 'max']) put(k, values[k]);
  if (values.status && values.status !== 'active') put('status', values.status);
  for (const k of ['approvedFrom', 'approvedTo', 'chargedOffFrom', 'chargedOffTo', 'lender', 'brand']) put(k, values[k]);
  for (const [k, v] of Object.entries(extra)) put(k, v);
  const s = p.toString();
  return s ? `?${s}` : '';
}
export const searchHref = (values, extra) => `/sba504${queryOf(values, extra)}`;

// The engine's refusal in plain words: its filter names and command-line flags are replaced by the form's labels. Never a stack trace.
const FILTER_LABEL = Object.freeze({ sector: 'Business type', naics: 'Industry codes', metro: 'Metro', state: 'State', county: 'County', min: 'The smallest first mortgage', max: 'The largest first mortgage', status: 'Status',
  approvedFrom: 'Approved from', approvedTo: 'Approved to', chargedOffFrom: 'Charged off from', chargedOffTo: 'Charged off to', lender: 'Lender', brand: 'Brand' });
export function plainRefusal(message) {
  let s = String(message ?? 'The search could not be run.').trim();
  s = s.replace(/Filter (\w+)/g, (m, k) => FILTER_LABEL[k] ?? m).replace(/the minimum first mortgage/i, 'the smallest first mortgage');
  s = s.replace(/ \(config\.json[^)]*\)/g, '').replace(/ in metros\.json( \([^)]*\))?/g, '').replace(/A county needs exactly one state: --state XX --county NAME\./, 'A county needs exactly one state. Give one state with the county.')
    .replace(/Give a sector or NAICS prefixes, not both\./, 'Give a business type or industry codes, not both.').replace(/--[a-z-]+/g, '').replace(/Unknown filter "[^"]*"\. The filters are:.*$/, 'That search asked for something this page does not offer.');
  return /[.!?]$/.test(s) ? s : `${s}.`;
}

// ---- Filters in words ----------------------------------------------------------------------------------------------------------------
// `f` is the engine's describeFilters(...) (what a result and a saved search carry): sectors, place, firstMortgage, statuses, approved,
// chargedOff, lender, brand. `metroLabel` turns a CBSA code into the metro's name.
const range = (from, to, what) => (from && to ? `${what} ${from} to ${to}` : from ? `${what} from ${from}` : to ? `${what} up to ${to}` : '');
const list = (xs) => (xs.length <= 1 ? xs.join('') : xs.length === 2 ? `${xs[0]} and ${xs[1]}` : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
export function filtersInWords(f, { metroLabel = (c) => c } = {}) {
  if (!f) return '';
  const parts = [];
  const naics = f.naicsPrefixes ?? [];
  parts.push((f.sectors ?? []).every((s) => /^NAICS /.test(s)) && naics.length ? `Industry codes ${naics.join(', ')}` : (f.sectors ?? []).map(sectorLabel).join(' and '));
  const p = f.place ?? {};
  if (p.metros) parts.push(list(p.metros.map(metroLabel)));
  else if (p.states) parts.push(`In ${list(p.states)}`);
  else if (p.counties) parts.push(`${list(p.counties.map(titleCase))} ${p.counties.length === 1 ? 'County' : 'counties'}, ${p.state}`);
  const m = f.firstMortgage;
  if (m) parts.push(`first mortgage ${moneyDollars(m.minUsd)} to ${moneyDollars(m.maxUsd)}`);
  parts.push((f.statuses ?? ['active']).map(groupInWords).join(' or '));
  parts.push(range(f.approved?.from, f.approved?.to, 'approved'));
  parts.push(range(f.chargedOff?.from, f.chargedOff?.to, 'charged off'));
  if (f.lender) parts.push(/^fdic:/.test(f.lender) ? `lender: the bank ${f.lender}` : `lender: ${f.lender}`);
  if (f.brand) parts.push(`brand: ${f.brand}`);
  const out = parts.filter(Boolean);
  return out.map((s, i) => (i === 0 ? s.charAt(0).toUpperCase() + s.slice(1) : s)).join(' · ');
}

// A name to offer for a saved or queued search, from the filters: lowercase letters, digits and hyphens, at most 40 characters.
export function suggestName(values = {}) {
  const bits = [values.sector, values.naics ? `naics-${values.naics}` : '', values.state, values.county, ...(values.metros ?? []), values.status !== 'active' ? values.status : '', values.approvedFrom && `from-${values.approvedFrom}`, values.approvedTo && `to-${values.approvedTo}`, values.brand, values.lender]
    .filter(Boolean).join('-').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  return bits || 'my-search';
}

// ---- Rows ------------------------------------------------------------------------------------------------------------------------------
const metrosText = (byMetro = {}) => Object.entries(byMetro).sort((a, b) => b[1].projects - a[1].projects || String(a[0]).localeCompare(String(b[0]))).map(([k, v]) => `${k} (${v.projects})`).join(', ');
// "2015 to 2022", "2018", or "not stated": the years the bank's projects were approved in, with each year's count as a second line.
export function yearsText(byYear = {}) {
  const ys = Object.keys(byYear).filter((y) => /^\d{4}$/.test(y)).sort();
  if (!ys.length) return { range: 'Not stated', detail: '' };
  return { range: ys.length === 1 ? ys[0] : `${ys[0]} to ${ys.at(-1)}`, detail: ys.map((y) => `${y}: ${byYear[y].projects}`).join(', ') };
}
const bankHref = (key, known) => (key && known?.has(key) ? `/candidates/${encodeURIComponent(key)}` : null);

// The banks table: the lenders matched to a bank, largest total first mortgages first. `known` is the set of bank keys the app has a page for.
export function bankRows(perBank = [], known = new Set()) {
  return [...perBank].sort((a, b) => (b.firstMortgageDollars - a.firstMortgageDollars) || (a.key < b.key ? -1 : 1)).map((b) => {
    const y = yearsText(b.byApprovalYear);
    return { key: b.key, name: b.bank?.name ?? b.key, place: [b.bank?.city, b.bank?.state].filter(Boolean).join(', '), href: bankHref(b.key, known), projects: b.projects, dollars: dollars(b.firstMortgageDollars),
      metros: metrosText(b.byMetro) || '–', years: y.range, yearsDetail: y.detail, filterHref: searchHref({ lender: b.key }) };
  });
}

// Lenders the engine could not match to one bank: the review list. Counts and the lender's name as the file gives it (a business, never a
// person: a person is set aside and not named).
export function reviewRows(review = []) {
  return review.map((r) => ({ name: r.name, place: [r.city, r.state].filter(Boolean).join(', '), ambiguous: r.status === 'ambiguous', status: r.status === 'ambiguous' ? 'Several banks have this name' : 'No bank in our list has this name',
    projects: r.projects, dollars: dollars(r.firstMortgageDollars), metros: (r.metros ?? []).join(', '), candidates: (r.candidates ?? []).map((c) => [c.name, c.city, c.state].filter(Boolean).join(', ')), bankLike: !!r.bankLike }));
}

// One row per loan, as approved. The lender is shown as the file names it, with how it was matched. Dates are the file's; no maturity is
// computed or implied (the 504 file does not have the bank loan's).
export function loanRows(loans = [], { known = new Set(), asOf = null } = {}) {
  return loans.map((l) => {
    const m = l.lenderMatch ?? null;
    const closed = l.status === 'PIF' ? (l.paidInFullDate ? `Paid ${shortDate(l.paidInFullDate)}` : '') : l.status === 'CHGOFF' ? [l.chargeOffDate ? `Charged off ${shortDate(l.chargeOffDate)}` : '', l.chargeOffDollars ? `${dollars(l.chargeOffDollars)} written off` : ''].filter(Boolean).join(', ') : '';
    return { id: l.id, street: l.site?.street ?? '', city: titleCase(l.site?.city), siteState: l.site?.state ?? '', county: l.projectCounty ? `${titleCase(l.projectCounty)}, ${l.projectState ?? ''}`.replace(/, $/, '') : '', metro: l.metro?.label ?? '',
      brand: l.franchise?.name ?? '', business: l.naics?.description ?? l.naics?.code ?? '', first: dollars(l.firstMortgageDollars), second: dollars(l.debentureDollars),
      approved: l.approvalDate ? shortDate(l.approvalDate) : '–', disbursed: l.firstDisbursementDate ? shortDate(l.firstDisbursementDate) : 'Not yet', status: statusWord(l.status), closed,
      lender: l.lender?.name ?? '', lenderPlace: [l.lender?.city, l.lender?.state].filter(Boolean).join(', '),
      match: m === 'matched' ? 'Matched to a bank' : m === 'ambiguous' ? 'Several banks have this name' : m === 'set-aside' ? 'Not named' : m === 'unmatched' ? 'No bank in our list has this name' : '', matched: m === 'matched',
      href: bankHref(l.bank, known), newThisQuarter: !!asOf && l.firstSeenAsOf === asOf };
  });
}

// Which rows of the loan list to show: the first PAGE_SIZE, then the next, never dropping one. `page` is 1-based.
export function paging(total, page = 1, size = PAGE_SIZE) {
  const pages = Math.max(1, Math.ceil(total / size));
  const p = Math.min(Math.max(1, page), pages);
  const from = total ? (p - 1) * size : 0;
  return { page: p, pages, size, from, to: Math.min(total, from + size), total, hasPrev: p > 1, hasNext: p < pages };
}

// ---- What changed since the previous quarter -------------------------------------------------------------------------------------------
// From the change log's lines for the latest file (sba504/changes.jsonl: a new loan's id, a status change by old and new value, a loan the
// file stopped listing). Counts only: the log names no borrower, no address and no amount. The first file ever read is a baseline, not news.
export function quarterChanges(lines = [], asOf = null) {
  const mine = lines.filter((l) => l && (!asOf || l.asOf === asOf));
  if (!mine.length) return { asOf, any: false, baseline: false, baselineLoans: 0, added: 0, statusChanges: [], otherChanges: 0, unlisted: 0 };
  const baseline = mine.find((l) => l.kind === 'baseline');
  const moves = new Map();
  for (const l of mine.filter((x) => x.kind === 'changed' && x.field === 'status')) { const k = `${l.old}\n${l.new}`; moves.set(k, (moves.get(k) ?? 0) + 1); }
  return { asOf, any: true, baseline: !!baseline, baselineLoans: baseline?.loans ?? 0, added: mine.filter((l) => l.kind === 'new').length,
    statusChanges: [...moves].map(([k, n]) => { const [from, to] = k.split('\n'); return { from: statusWord(from), to: statusWord(to), n }; }).sort((a, b) => b.n - a.n),
    otherChanges: mine.filter((l) => l.kind === 'changed' && l.field !== 'status').length, unlisted: mine.filter((l) => l.kind === 'unlisted').length };
}
// The change in a sentence or two, or null when there is nothing to say.
export function changeSentences(c) {
  if (!c?.any) return ['The change log has nothing for this file yet.'];
  if (c.baseline) return [`This is the first SBA file read: ${c.baselineLoans} loans are the starting list, so there is no earlier quarter to compare with.`];
  const out = [`${c.added} new loan${c.added === 1 ? '' : 's'} in this file.`];
  if (c.statusChanges.length) out.push(`Status changes: ${c.statusChanges.map((s) => `${s.n} from ${s.from.toLowerCase()} to ${s.to.toLowerCase()}`).join('; ')}. A loan that is no longer active is not in the list below.`);
  else out.push('No loan changed status.');
  if (c.unlisted) out.push(`${c.unlisted} loan${c.unlisted === 1 ? ' is' : 's are'} no longer in the SBA file.`);
  return out;
}

// ---- Saved searches ---------------------------------------------------------------------------------------------------------------------
// The rows read from the documents table (path, name, asOf, builtAt, filters, counts), newest first.
export function savedRows(rows = [], { metroLabel } = {}) {
  return rows.map((r) => {
    const name = String(r.name ?? String(r.path ?? '').replace(/^sba504\/searches\//, '').replace(/\.json$/, ''));
    const c = r.counts ?? {};
    return { name, href: `/sba504?saved=${encodeURIComponent(name)}`, words: filtersInWords(r.filters, { metroLabel }), asOf: r.asOf ? longDate(r.asOf) : '–', builtAt: r.builtAt ?? '', loans: c.projects ?? c.kept ?? null, dollars: c.firstMortgageDollars !== undefined ? dollars(c.firstMortgageDollars) : '–', filters: r.filters };
  }).sort((a, b) => String(b.builtAt).localeCompare(String(a.builtAt)) || (a.name < b.name ? -1 : 1));
}

// A query string back into the object a page's searchParams gives (repeated keys become lists): the server actions re-read the search from the
// form's hidden copy of it and check it again, never trusting it.
export function spFromString(qs) {
  const o = {};
  for (const [k, v] of new URLSearchParams(String(qs ?? '').replace(/^\?/, ''))) o[k] = k in o ? [].concat(o[k], v) : v;
  return o;
}

// ---- The bank page's block -------------------------------------------------------------------------------------------------------------
// "SBA 504 first mortgages" on a bank's page: that bank's file (sba504/banks/fdic-<CERT>.json). Nothing (null) when the bank has none.
export function bankBlock(file, key) {
  const c = file?.counts;
  if (!c || !(c.projects > 0)) return null;
  const y = yearsText(c.byApprovalYear);
  return { projects: c.projects, dollars: dollars(c.firstMortgageDollars), largest: dollars(c.largestFirstMortgage), metros: metrosText(c.byMetro) || '–', years: y.range, yearsDetail: y.detail, notes: file.notes ?? [],
    asOf: file.asOf ? longDate(file.asOf) : '', href: searchHref({ lender: key ?? file.key }), context: SBA504_CONTEXT, area: file.area ?? '' };
}

// The hotel brands on the standing list (src/brands.mjs brandRollup): one row per franchise name as the SBA's file gives it. A name can be
// over a hundred characters (the field lists several variants of one brand), so the row carries a short form for the table and the whole name.
export const BRAND_SHORT = 80;
export function brandRows(rollup) {
  if (!rollup) return { rows: [], families: [], uncovered: 0, withFranchise: 0, noFranchise: { projects: 0, dollars: dollars(0) } };
  const short = (n) => (n.length <= BRAND_SHORT ? n : `${n.slice(0, BRAND_SHORT - 1).trimEnd()}…`);
  return {
    rows: rollup.rows.map((r) => ({ name: r.name, short: short(r.name), long: r.name.length > BRAND_SHORT, projects: r.projects, dollars: dollars(r.firstMortgageDollars), banks: r.banks, family: r.family ? `${r.family.name} (parent: ${r.family.parent})` : null })),
    families: rollup.families.map((f) => ({ id: f.id, name: f.name, parent: f.parent, names: f.names, projects: f.projects, dollars: dollars(f.firstMortgageDollars), banks: f.banks })),
    uncovered: rollup.uncovered, withFranchise: rollup.withFranchise, distinct: rollup.distinct, banksWithBrand: rollup.banksWithBrand, banks: rollup.banks,
    noFranchise: { projects: rollup.noFranchise.projects, dollars: dollars(rollup.noFranchise.firstMortgageDollars) },
  };
}
