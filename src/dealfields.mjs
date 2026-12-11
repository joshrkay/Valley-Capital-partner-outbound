// What a deal record may hold, and how what a person types becomes it (docs/underwriting.md). One loan and the property behind it, for the
// firm's principals only. The record is a CLOSED set of fields: numbers (each with where it came from), enumerations, and four short
// pieces of text about the PROPERTY (its name, street, city, state). There is no field for a borrower, owner, guarantor or any individual,
// and no free-text notes. Pure: no file, no network, no model.
//
// How numbers are typed: a percentage as people write it ("6.5" or "6.5%" is 6.5 percent), dollars with or without commas ("9,000,000"),
// counts as whole numbers, dates as YYYY-MM-DD. Anything else is refused with a plain reason. Rates are stored as decimals (0.065) and
// money as dollars to the cent.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO } from './paths.mjs';
import { STAGES, FLAGS, MAX_MOVES, ALL_REASONS } from './dealstages.mjs';

export const TYPES = Object.freeze({
  hospitality: Object.freeze({ label: 'Hotel', sizeUnit: 'keys', sizeLabel: 'Number of keys (rooms)' }),
  multifamily: Object.freeze({ label: 'Apartments', sizeUnit: 'units', sizeLabel: 'Number of units' }),
  retail: Object.freeze({ label: 'Retail', sizeUnit: 'square feet', sizeLabel: 'Net rentable square feet' }),
});
export const SOURCES = Object.freeze({
  public_record: 'Public record',
  bank_tape: 'Bank\'s tape',
  broker: 'Broker',
  cmbs_filing: 'CMBS filing',
  sba_504: 'SBA 504 file',
  principal_estimate: 'Principal\'s estimate',
});
export const STATUSES = Object.freeze({
  current: 'Current', late_30: '30 to 59 days late', late_60: '60 to 89 days late', late_90_plus: '90 or more days late',
  matured_performing: 'Matured, still paying', matured_nonperforming: 'Matured, not paying', in_foreclosure: 'In foreclosure', reo: 'Foreclosed, the bank owns the property',
});
// Who holds the loan now: a bank (whose stored score the holder part of the grade reads), a securitised trust (a special servicer decides; no bank score
// applies) or someone else. Closed, set from the form. A deal started from a CMBS row is stored as a trust; a deal with none stored derives it from where it
// was started (holderKindOf).
export const HOLDER_KINDS = Object.freeze({ bank: 'A bank', trust: 'A securitised trust (CMBS)', other: 'Someone else' });
export const holderKindOf = (d) => d?.loan?.holderKind ?? (d?.startedFrom?.kind === 'cmbs' ? 'trust' : null);
export const LIENS = Object.freeze({ first: 'First lien', second: 'Second lien', other: 'Other' });

// ---- The sourced fields -----------------------------------------------------------------------------------------------------------
// kind: money | percent | count | year | date | status | lien | cert. `min` and `max` are in the stored form (dollars, decimals, counts).
// `minBelievable` (percent fields): a value below it is almost always a decimal typed by mistake (0.065 for 6.5 percent), so it is refused with how to type it.
export const FIELDS = Object.freeze([
  { path: 'property.size', label: 'Size', kind: 'count', min: 1, max: 20000000, group: 'property' },
  { path: 'property.yearBuilt', label: 'Year built', kind: 'year', group: 'property' },
  // Where the property is, for the area facts (docs/area.md): a five-digit ZIP and a county (its five-digit FIPS code, one of the six metros' counties). They are
  // places, not names: a deletion request leaves them. Never guessed from a street or a city.
  { path: 'property.zip', label: 'ZIP code (five digits)', short: 'ZIP code', kind: 'zip', group: 'property' },
  { path: 'property.county', label: 'County', kind: 'county', group: 'property' },
  // The Denver assessor's parcel (its 13-digit schedule number), for the Denver facts (docs/denver.md). A principal's explicit pick from candidates carries the row id
  // denver:<the same 13 digits>. It is a place, not a name, but it points at one property, so a deletion request that blanks the deal's name or street blanks it too.
  { path: 'property.parcel', label: 'Denver parcel (the 13-digit schedule number)', short: 'Denver parcel', kind: 'parcel', group: 'property' },
  { path: 'loan.balance', label: 'Unpaid balance', kind: 'money', min: 1, max: 1e11, group: 'loan' },
  { path: 'loan.owed', label: 'Total owed today (the bank\'s payoff figure: balance plus accrued and default interest, advances and fees)', short: 'Total owed today', kind: 'money', min: 1, max: 1e11, group: 'loan' },
  { path: 'loan.rate', label: 'Interest rate', kind: 'percent', min: 0.0001, minBelievable: 0.01, max: 0.25, group: 'loan' },
  { path: 'loan.maturity', label: 'Maturity date', kind: 'date', group: 'loan' },
  { path: 'loan.paymentStatus', label: 'Payment status', kind: 'status', group: 'loan' },
  { path: 'loan.lien', label: 'Lien position', kind: 'lien', group: 'loan' },
  { path: 'loan.fdicCert', label: 'Bank (FDIC certificate number)', kind: 'cert', group: 'loan' },
  { path: 'income.noi', label: 'Net operating income, a full year', short: 'Net operating income', kind: 'money', min: -1e10, max: 1e10, group: 'income' },
  { path: 'income.occupancy', label: 'Occupancy', kind: 'percent', min: 0, max: 1, group: 'income' },
  { path: 'income.revpar', label: 'Revenue per available room (hotels; shown, never used in the maths)', short: 'Revenue per available room', kind: 'money', min: 0, max: 100000, group: 'income' },
  { path: 'income.assessorValue', label: 'Assessor\'s value', kind: 'money', min: 1, max: 1e11, group: 'income' },
  { path: 'income.cmbsValuation', label: 'CMBS valuation (dated by "as of")', kind: 'money', min: 1, max: 1e11, group: 'income' },
]);
export const FIELD_BY_PATH = Object.freeze(Object.fromEntries(FIELDS.map((f) => [f.path, f])));
export const fieldLabel = (path) => FIELD_BY_PATH[path]?.short ?? FIELD_BY_PATH[path]?.label ?? path;

export const getPath = (o, path) => path.split('.').reduce((x, k) => (x === null || x === undefined ? undefined : x[k]), o);
export function setPath(o, path, v) {
  const ks = path.split('.');
  let x = o;
  for (const k of ks.slice(0, -1)) x = (x[k] ??= {});
  if (v === undefined) delete x[ks.at(-1)]; else x[ks.at(-1)] = v;
}

// ---- Dates and metros -------------------------------------------------------------------------------------------------------------
export const validYmd = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
let metroCache;
export function metroList(root = REPO) {
  metroCache ??= JSON.parse(readFileSync(join(root, 'metros.json'), 'utf8')).metros;
  return metroCache;
}
export const metroOf = (cbsa) => metroList().find((m) => m.cbsa === String(cbsa)) ?? null;
// The state comes from the metro for the six metros.
export const stateOfMetro = (cbsa) => metroOf(cbsa)?.state ?? null;
export const metroOfCounty = (fips) => metroList().find((m) => Object.hasOwn(m.counties ?? {}, String(fips))) ?? null;
// The counties of the six metros: { fips, name, state, cbsa }, in the metros' order.
export const countyList = () => metroList().flatMap((m) => Object.entries(m.counties ?? {}).map(([fips, name]) => ({ fips, name, state: m.state, cbsa: m.cbsa })));
export const countyName = (fips) => countyList().find((c) => c.fips === String(fips))?.name ?? null;
// The FIPS code of a county named in a filing ("Travis", "TRAVIS COUNTY") in a state, or null when it is not one of the six metros' counties or the name is
// not exact. Never a guess: a name that matches nothing, or two counties, gives null.
export function countyFips(state, name) {
  const t = String(name ?? '').trim().toLowerCase().replace(/\s+county$/, '');
  const hits = countyList().filter((c) => c.state === String(state ?? '').toUpperCase() && c.name.toLowerCase() === t);
  return t && hits.length === 1 ? hits[0].fips : null;
}

// ---- Parsing what a person types --------------------------------------------------------------------------------------------------
const ok = (value) => ({ ok: true, value });
const no = (reason) => ({ ok: false, reason });
const clean = (s) => String(s ?? '').trim();

export function parseMoney(raw, label = 'This amount') {
  const t = clean(raw).replace(/^\$\s*/, '');
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.abs(raw * 100 - Math.round(raw * 100)) < 1e-6 ? ok(Math.round(raw * 100) / 100) : no(`${label}: dollars to the cent at most.`);
  const m = /^(-?)(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/.exec(t);
  if (!m) return no(`${label}: type dollars such as 9,000,000 or 9000000.50. "${t.slice(0, 20)}" is not an amount.`);
  const cents = Number(m[2].replace(/,/g, '')) * 100 + Number((m[3] ?? '').padEnd(2, '0') || 0);
  return ok((m[1] ? -cents : cents) / 100);
}
export function parsePercent(raw, label = 'This rate') {
  const t = clean(raw).replace(/%$/, '').trim();
  const m = /^(\d+)(?:\.(\d{1,4}))?$/.exec(t);
  if (!m) return no(`${label}: type a percentage as people write it, such as 6.5 for 6.5 percent. "${t.slice(0, 20)}" is not one.`);
  return ok(Number((Number(t) / 100).toFixed(8)));
}
export function parseCount(raw, label = 'This number') {
  const t = clean(raw);
  if (!/^(\d{1,3}(,\d{3})+|\d+)$/.test(t)) return no(`${label}: type a whole number such as 120 or 85,000. "${t.slice(0, 20)}" is not one.`);
  return ok(Number(t.replace(/,/g, '')));
}
export function parseDate(raw, label = 'This date') {
  const t = clean(raw);
  return validYmd(t) ? ok(t) : no(`${label}: type a date as year-month-day, such as 2026-12-31.`);
}

// One field's typed text to its stored value, or a plain refusal. `now` is a YYYY-MM-DD date, for the year built's upper limit.
export function parseField(field, raw, { now = '2100-01-01' } = {}) {
  const label = field.short ?? field.label;
  let r;
  switch (field.kind) {
    case 'money': r = parseMoney(raw, label); break;
    case 'percent': r = parsePercent(raw, label); break;
    case 'count': r = parseCount(raw, label); break;
    case 'year': { r = parseCount(raw, label); if (r.ok && (r.value < 1800 || r.value > Number(now.slice(0, 4)) + 3)) r = no(`${label}: a year between 1800 and ${Number(now.slice(0, 4)) + 3}.`); return r; }
    case 'date': return parseDate(raw, label);
    case 'status': return Object.hasOwn(STATUSES, clean(raw)) ? ok(clean(raw)) : no(`${label}: choose one of the listed statuses.`);
    case 'lien': return Object.hasOwn(LIENS, clean(raw)) ? ok(clean(raw)) : no(`${label}: choose first, second or other.`);
    case 'zip': { const t = clean(raw); if (/^\d{5}$/.test(t)) return ok(t); return no(/^\d{5}-\d{4}$/.test(t) ? `${label}: type the five digits only (without the four after the dash).` : `${label}: type the five digits, such as 78701.`); }
    case 'county': { const t = clean(raw); return countyList().some((c) => c.fips === t) ? ok(t) : no(`${label}: choose one of the listed counties (the six metros' counties).`); }
    case 'parcel': { const t = clean(raw).replace(/[\s-]/g, ''); return /^\d{13}$/.test(t) ? ok(t) : no(`${label}: the 13 digits of the schedule number, such as 0123456789012 (spaces and dashes are fine).`); }
    case 'cert': { const t = clean(raw); return /^\d{1,6}$/.test(t) && Number(t) > 0 ? ok(String(Number(t))) :   // a certificate is a number: 012345 is stored as 12345
     no(`${label}: the number only, up to 6 digits.`); }
    default: return no(`${label}: unknown kind of field.`);
  }
  if (!r.ok) return r;
  if (field.minBelievable !== undefined && r.value < field.minBelievable) return tooLowPercent(label, raw, field.minBelievable, field.max ?? 1);
  if (field.min !== undefined && r.value < field.min) return no(`${label}: ${field.kind === 'percent' ? `${(field.min * 100).toFixed(2).replace(/\.?0+$/, '')} percent` : field.min} is the lowest accepted.`);
  if (field.max !== undefined && r.value > field.max) return no(`${label}: ${field.kind === 'percent' ? `${field.max * 100} percent` : field.max} is the most accepted.`);
  return r;
}

// ---- Text about the property ------------------------------------------------------------------------------------------------------
// Never a person's or an owner's name: this is what the property is called, as on its sign. The characters are limited, a phone-like
// string is refused, and an @ is refused. A deletion request still blanks a name or street that matches a person (src/forget.mjs).
const PHONE_LIKE = /\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}|\d{10,}/;
export function textCheck(kind, raw) {
  const t = clean(raw).replace(/\s+/g, ' ');
  if (!t) return ok(null);
  const rule = {
    name: { max: 80, re: /^[A-Za-z0-9 .,'&#/-]+$/, label: 'The property\'s name', chars: 'letters, digits, spaces and . , \' & # - /' },
    street: { max: 120, re: /^[A-Za-z0-9 .,'&#/-]+$/, label: 'The street address', chars: 'letters, digits, spaces and . , \' & # - /' },
    city: { max: 60, re: /^[A-Za-z .'-]+$/, label: 'The city', chars: 'letters, spaces and . \' -' },
  }[kind];
  if (t.length > rule.max) return no(`${rule.label} can be at most ${rule.max} characters.`);
  if (t.includes('@')) return no(`${rule.label} cannot contain an @.`);
  if (PHONE_LIKE.test(t)) return no(`${rule.label} cannot contain a phone number.`);
  if (!rule.re.test(t)) return no(`${rule.label} can use only ${rule.chars}.`);
  return ok(t);
}

// What an input box shows for a stored value, in the form a person types it (6.5 for 6.5 percent, 9,000,000 for dollars). The page shows it, and
// a save compares what came back with it: a field counts as changed only when its text differs from what the form showed for the stored value.
export function typed(kind, v) {
  if (v === undefined || v === null) return '';
  switch (kind) {
    case 'money': return Number(v).toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 });
    case 'percent': return String(Number((v * 100).toFixed(4)));
    case 'count': return Number(v).toLocaleString('en-US');
    case 'year': return String(v);
    default: return String(v);
  }
}
export function typedAssumption(unit, v) {
  if (v === undefined || v === null) return '';
  if (unit === 'percent') return String(Number((v * 100).toFixed(4)));
  if (unit === 'dollars' || unit === 'dollarsPerSize') return typed('money', v);
  return String(v);
}
// The sentence for a percentage below its believable lowest: it says how to type it.
// `maxFrac`: the field's own highest value as a decimal. The hint (type 100 times as much) is given only when it is a value the field accepts; otherwise the
// sentence says plainly that a value this low is not accepted here.
function tooLowPercent(label, raw, minPct, maxFrac = 1) {
  const n = Number(String(raw).replace(/%$/, '').trim());
  const hinted = Number((n * 100).toFixed(4));
  if (!(n > 0 && hinted / 100 <= maxFrac)) return no(`${label}: a rate below ${Number((minPct * 100).toFixed(4))} percent is not accepted in this field.`);
  return no(`${label}: ${n} percent is below ${Number((minPct * 100).toFixed(4))} percent, which is almost always a decimal typed by mistake. Type ${hinted} for ${hinted} percent.`);
}

// ---- Assumption overrides ---------------------------------------------------------------------------------------------------------
// `opts`: { minPct } the lowest believable percentage, as a decimal; { positive } for a value that must be above zero (a per-unit value).
export function parseOverride(kindOfUnit, raw, label, opts = {}) {
  switch (kindOfUnit) {
    case 'percent': {
      const r = parsePercent(raw, label);
      if (r.ok && r.value > 1) return no(`${label}: more than 100 percent.`);
      if (r.ok && opts.minPct !== undefined && r.value < opts.minPct) return tooLowPercent(label, raw, opts.minPct);
      return r;
    }
    case 'dollars': case 'dollarsPerSize': {
      const r = parseMoney(raw, label);
      if (r.ok && r.value < 0) return no(`${label}: cannot be negative.`);
      if (r.ok && opts.positive && !(r.value > 0)) return no(`${label}: must be more than zero.`);
      return r;
    }
    case 'months': { const r = parseCount(raw, label); return r.ok && r.value > 600 ? no(`${label}: at most 600 months.`) : r; }
    case 'years': { const r = parseCount(raw, label); return r.ok && (r.value < 1 || r.value > 60) ? no(`${label}: between 1 and 60 years.`) : r; }
    case 'ratio': { const t = clean(raw); const m = /^(\d+)(?:\.(\d{1,3}))?$/.exec(t); return m && Number(t) > 0 && Number(t) <= 20 ? ok(Number(t)) : no(`${label}: a number such as 1.25 (more than 0, at most 20).`); }
    default: return no(`${label}: unknown unit.`);
  }
}

// ---- The stored record ------------------------------------------------------------------------------------------------------------
const DEAL_KEYS = ['id', 'schema', 'createdAt', 'createdBy', 'updatedAt', 'updatedBy', 'startedFrom', 'runCount', 'latest', 'property', 'loan', 'income', 'overrides', 'stage', 'moves'];
const PROPERTY_KEYS = ['type', 'name', 'street', 'city', 'state', 'metro', 'size', 'yearBuilt', 'zip', 'county', 'parcel', 'submarkets'];
// The named sub-markets a principal has recorded this deal as sitting in (docs/underwriting.md, "Published market benchmarks"): a publisher's own area, chosen from the stored
// benchmarks and never typed. An entry applies only while the deal still has the metro and kind of property it was recorded for. A closed list, at most this many.
export const MAX_SUBMARKETS = 6;
export const SUBMARKET_KEYS = ['metro', 'type', 'publisher', 'name', 'source', 'asOf'];
const plainName = (x) => typeof x === 'string' && x.trim() === x && x.length > 0 && x.length <= 120 && !/[\u0000-\u001f\u007f]/.test(x);
export const isPlainName = plainName;
// The one set of checks a recorded sub-markets list must pass: the plain reason it does not, or null. validateDeal uses it, and so does the deal page before it reads the list, so the
// two can never differ. Nothing is thrown, and a list that is not valid is never partly used.
export function submarketsProblem(list) {
  if (list === undefined || list === null) return null;
  if (!Array.isArray(list)) return 'the recorded sub-markets are not a list.';
  if (list.length > MAX_SUBMARKETS) return `a deal can hold at most ${MAX_SUBMARKETS} recorded sub-markets.`;
  const seen = new Set();
  for (const e of list) {
    if (!e || typeof e !== 'object' || Array.isArray(e)) return 'a recorded sub-market is not a record.';
    for (const k of Object.keys(e)) if (!SUBMARKET_KEYS.includes(k)) return `a recorded sub-market has a field "${k}" that a deal does not hold.`;
    if (typeof e.metro !== 'string' || !metroOf(e.metro)) return 'a recorded sub-market has a metro that is not one of the six.';
    if (typeof e.type !== 'string' || !Object.hasOwn(TYPES, e.type)) return 'a recorded sub-market has a kind of property that is not hotel, apartments or retail.';
    if (!plainName(e.publisher) || !plainName(e.name)) return 'a recorded sub-market has no valid publisher or name.';
    if (typeof e.source !== 'string' || !Object.hasOwn(SOURCES, e.source)) return 'a recorded sub-market has no known source.';
    if (!validYmd(e.asOf)) return 'a recorded sub-market has no valid "as of" date.';
    const k = JSON.stringify([e.metro, e.type, e.publisher]);
    if (seen.has(k)) return 'a publisher is recorded twice for the same metro and kind of property.';
    seen.add(k);
  }
  return null;
}
const LOAN_KEYS = ['balance', 'owed', 'rate', 'maturity', 'paymentStatus', 'lien', 'fdicCert', 'interestOnly', 'holderKind'];
const INCOME_KEYS = ['noi', 'occupancy', 'revpar', 'assessorValue', 'cmbsValuation'];
const SOURCED_KEYS = ['value', 'source', 'asOf', 'rowId', 'copiedFrom'];
const OVERRIDE_KEYS = ['value', 'source', 'by', 'at'];

export const ID_RE = /^deal-[0-9a-f]{10}$/;
export const ROW_ID_RE = /^[A-Za-z0-9:_./-]{1,160}$/;

// Throws, in plain words, on anything the record may not hold. A closed set of keys at every level: an unknown key is refused.
export function validateDeal(d, { catalogue = null } = {}) {
  const bad = (msg) => { throw new Error(`The deal record is not valid: ${msg}`); };
  const closed = (o, keys, where) => { for (const k of Object.keys(o ?? {})) if (!keys.includes(k)) bad(`${where} has a field "${k}" that a deal does not hold.`); };
  if (!d || typeof d !== 'object' || Array.isArray(d)) bad('it is not an object.');
  closed(d, DEAL_KEYS, 'the deal');
  if (!ID_RE.test(d.id ?? '')) bad('its id is not in the form deal-0123456789.');
  for (const [part, keys] of [['property', PROPERTY_KEYS], ['loan', LOAN_KEYS], ['income', INCOME_KEYS]]) closed(d[part] ?? {}, keys, part);
  const p = d.property ?? {};
  if (p.type !== undefined && p.type !== null && !Object.hasOwn(TYPES, p.type)) bad('the property type is not hotel, apartments or retail.');
  for (const k of ['name', 'street', 'city']) { if (p[k] !== undefined && p[k] !== null) { const r = textCheck(k, p[k]); if (!r.ok) bad(r.reason); } }
  if (p.state !== undefined && p.state !== null && !/^[A-Z]{2}$/.test(p.state)) bad('the state is not a two-letter code.');
  if (p.metro !== undefined && p.metro !== null && !metroOf(p.metro)) bad('the metro is not one of the six.');
  { const why = submarketsProblem(p.submarkets); if (why) bad(why); }
  for (const f of FIELDS) {
    const s = getPath(d, f.path);
    if (s === undefined || s === null) continue;
    if (typeof s !== 'object' || Array.isArray(s)) bad(`${f.path} is not a sourced value.`);
    closed(s, SOURCED_KEYS, f.path);
    if (!Object.hasOwn(SOURCES, s.source)) bad(`${f.path} has no known source.`);
    if (!validYmd(s.asOf)) bad(`${f.path} has no valid "as of" date.`);
    if (s.rowId !== null && s.rowId !== undefined && !ROW_ID_RE.test(s.rowId)) bad(`${f.path} has a row id that is not valid.`);
    const typed = s.value;
    if (f.kind === 'status') { if (!Object.hasOwn(STATUSES, typed)) bad(`${f.path} is not a known status.`); }
    else if (f.kind === 'lien') { if (!Object.hasOwn(LIENS, typed)) bad(`${f.path} is not a known lien position.`); }
    else if (f.kind === 'cert') { if (!/^\d{1,6}$/.test(String(typed))) bad(`${f.path} is not a certificate number.`); }
    else if (f.kind === 'date') { if (!validYmd(typed)) bad(`${f.path} is not a date.`); }
    else if (f.kind === 'parcel') { if (!/^\d{13}$/.test(String(typed))) bad(`${f.path} is not a 13-digit schedule number.`); else if (s.rowId !== null && s.rowId !== undefined && s.rowId !== `denver:${typed}`) bad(`${f.path} has a row id that is not denver:<its own 13 digits>.`); }
    else if (f.kind === 'zip') { if (!/^\d{5}$/.test(String(typed))) bad(`${f.path} is not a five-digit ZIP code.`); }
    else if (f.kind === 'county') { if (!countyList().some((c) => c.fips === typed)) bad(`${f.path} is not one of the six metros' counties.`); else if (p.metro && metroOfCounty(typed)?.cbsa !== p.metro) bad(`${f.path} is not in the metro chosen.`); }
    else {
      if (typeof typed !== 'number' || !Number.isFinite(typed)) bad(`${f.path} is not a number.`);
      if (f.min !== undefined && typed < f.min) bad(`${f.path} is below its lowest value.`);
      if (f.max !== undefined && typed > f.max) bad(`${f.path} is above its highest value.`);
      if (f.kind === 'money' && Math.abs(typed * 100 - Math.round(typed * 100)) > 1e-6) bad(`${f.path} is not to the cent.`);
    }
  }
  // The county and the deal's state must agree (the county's state is the state of its metro).
  { const cty = p.county?.value; const cst = cty ? countyList().find((c) => c.fips === cty)?.state : null; if (cst && p.state && p.state !== cst) bad(`the county is in ${cst} but the deal's state is ${p.state}.`); }
  if (p.type && p.size && !Number.isInteger(p.size.value)) bad('the size is not a whole number.');
  if (d.stage !== undefined && !STAGES.includes(d.stage)) bad('the stage is not one of found, screened, researching, underwritten, bid, won, lost or passed.');
  if (d.moves !== undefined) {
    if (!Array.isArray(d.moves)) bad('the moves are not a list.');
    if (d.moves.length > MAX_MOVES) bad(`a deal can hold at most ${MAX_MOVES} moves.`);
    for (const m of d.moves) {
      closed(m, ['at', 'by', 'from', 'to', 'reason', 'run', 'flags'], 'a move');
      if (typeof m.at !== 'string' || Number.isNaN(Date.parse(m.at))) bad('a move has no valid time.');
      if (typeof m.by !== 'string' || !m.by.trim() || m.by.length > 120) bad('a move has no who.');
      if (!STAGES.includes(m.from) || !STAGES.includes(m.to)) bad('a move names a stage that is not known.');
      if (m.reason !== null && !ALL_REASONS.includes(m.reason)) bad('a move has a reason that is not one of the fixed reasons.');
      if (m.run !== null && !(Number.isInteger(m.run) && m.run >= 1)) bad('a move has a run number that is not a whole number.');
      if (!Array.isArray(m.flags) || !m.flags.every((f) => FLAGS.includes(f))) bad('a move has a warning that is not known.');
    }
  }
  if (d.startedFrom !== null && d.startedFrom !== undefined) {
    closed(d.startedFrom, ['kind', 'rowId'], 'startedFrom');
    if (!['county', 'cmbs', 'sba504'].includes(d.startedFrom.kind)) bad('startedFrom has an unknown kind of row.');
    if (!ROW_ID_RE.test(d.startedFrom.rowId ?? '')) bad('startedFrom has a row id that is not valid.');
  }
  if (d.latest !== null && d.latest !== undefined) {
    const l = d.latest;
    closed(l, ['n', 'ranOn', 'at', 'provisional', 'exitsWorked', 'bidLow', 'bidHigh'], 'latest');
    if (!Number.isInteger(l.exitsWorked) || l.exitsWorked < 0 || l.exitsWorked > 3) bad('latest does not say how many ways out were worked out.');
    if (!Number.isInteger(l.n) || l.n < 1) bad('latest has no run number.');
    if (!validYmd(l.ranOn)) bad('latest has no valid run date.');
    if (l.at !== undefined && (typeof l.at !== 'string' || Number.isNaN(Date.parse(l.at)))) bad('latest has no valid save time.');
    if (typeof l.provisional !== 'boolean') bad('latest does not say whether the run was provisional.');
    for (const k of ['bidLow', 'bidHigh']) if (l[k] !== null && !(typeof l[k] === 'number' && Number.isFinite(l[k]) && l[k] > 0)) bad(`latest ${k} is not a bid above zero or empty.`);
  }
  if (d.loan?.interestOnly !== undefined && typeof d.loan.interestOnly !== 'boolean') bad('"interest only" is not yes or no.');
  if (d.loan?.holderKind !== undefined && !Object.hasOwn(HOLDER_KINDS, d.loan.holderKind)) bad('who holds the loan is not a bank, a securitised trust or someone else.');
  for (const [k, o] of Object.entries(d.overrides ?? {})) {
    if (catalogue && !Object.hasOwn(catalogue, k)) bad(`"${k}" is not an assumption.`);
    closed(o, OVERRIDE_KEYS, `the override ${k}`);
    if (typeof o.value !== 'number' || !Number.isFinite(o.value)) bad(`the override ${k} is not a number.`);
    if (o.source !== 'principal_estimate') bad(`the override ${k} is not marked as the principal's estimate.`);
    if (typeof o.by !== 'string' || !o.by || typeof o.at !== 'string' || Number.isNaN(Date.parse(o.at))) bad(`the override ${k} has no who or when.`);
  }
  return d;
}

// The deal's title: the property's name when it has one, else its kind of property; then the city.
export function titleOf(d) {
  const p = d?.property ?? {};
  const head = p.name || TYPES[p.type]?.label || 'Deal';
  return p.city ? `${head}, ${p.city}` : head;
}
