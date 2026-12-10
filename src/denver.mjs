// Denver parcel facts and commercial construction permits (docs/denver.md). Part 1, pure: the rule file and its validator, the decision gate's reader, the request
// grammar (a function of denver.json alone: no request holds anything about a deal), strict parsers for every value that is stored, and the checks of a response's
// shape. No network, no clock, no deal module. NOTHING textual from a response is stored unless it matches a strict pattern for what it is; anything else is the word
// "unreadable", and any text that looks like an email address or a phone number is unreadable too. People fields (owner, mailing address, contractor, bid, free text)
// are on a never-list: they are not requested, not parsed and not stored.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO } from './paths.mjs';
import { parseStreet, shardOf, compareParsed } from './streets.mjs';

export const UNREADABLE = 'unreadable';
export const NEVER_PATTERN = /OWNER|CONTRACTOR|APPLICANT|MAIL|PHONE|EMAIL|BID_AUTH|CONTACT|LEGAL_DESC|LOCATION/i;
export const ALLOWED_PARAM_KEYS = Object.freeze(['where', 'outFields', 'returnGeometry', 'orderByFields', 'resultRecordCount', 'returnCountOnly', 'f']);
export const DENVER_COUNTY = '08031';

// ---- The decision gate ------------------------------------------------------------------------------------------------------------------------------
// Whether the network pull and the spike may run: config.json place.denver, `enabled` true AND a `decided` text of the form the county sources use ("A principal's
// decision of <date>: ..."). Anything else (no entry, false, true without the text) refuses before any request. The file import does not ask.
export const NOT_DECIDED = 'A principal has not recorded a decision on Denver\'s terms, so nothing was requested.';
export function denverDecision(config) {
  const c = config?.place?.denver;
  const m = typeof c?.decided === 'string' ? /^A principal's decision of (\d{4}-\d{2}-\d{2}): (\S.*)$/s.exec(c.decided.trim()) : null;
  const decided = !!m && validYmd(m[1]);   // a real calendar date, then some text
  return c?.enabled === true && decided ? { allowed: true, reason: null } : { allowed: false, reason: NOT_DECIDED };
}

// ---- The rule file --------------------------------------------------------------------------------------------------------------------------------------
export function loadDenverRules(root = REPO) {
  const rules = JSON.parse(readFileSync(join(root, 'denver.json'), 'utf8'));
  return validateDenverRules(rules);
}
export function validateDenverRules(rules) {
  const bad = (m) => { throw new Error(`denver.json is not valid: ${m}`); };
  if (!rules || typeof rules !== 'object' || Array.isArray(rules)) bad('it is not an object.');
  if (rules.host !== 'services1.arcgis.com' || rules.base !== 'https://services1.arcgis.com/zdB7qR0BtYrg0Xpl/ArcGIS/rest/services') bad('the host and base must be services1.arcgis.com and its ArcGIS rest services path.');
  for (const k of ['minIntervalMs', 'timeoutMs', 'retries', 'maxBytes', 'maxRowDropPercent', 'maxPages', 'staleDays']) if (!(Number.isFinite(rules[k]) && rules[k] >= 0)) bad(`${k} must be a number.`);
  if (!(Number.isInteger(rules.pageSize) && rules.pageSize >= 1 && rules.pageSize <= 2000)) bad('pageSize must be a whole number from 1 to 2000.');
  if (!(Number.isInteger(rules.shards) && rules.shards >= 1 && rules.shards <= 100)) bad('shards must be a whole number from 1 to 100.');
  if (!(Number.isInteger(rules.maxStoredBytes) && rules.maxStoredBytes > 0)) bad('maxStoredBytes must be a whole number above zero.');
  if (!(Number.isInteger(rules.permitYears) && rules.permitYears >= 1 && rules.permitYears <= 40)) bad('permitYears must be a whole number from 1 to 40.');
  if (typeof rules.userAgent !== 'string' || !rules.userAgent.trim() || rules.userAgent.length > 80) bad('userAgent must be a short text.');
  if (!/^[0-9a-f]{64}$/.test(rules.licence?.sha256 ?? '') || !(rules.licence.length > 0)) bad('licence needs a SHA-256 and a length.');
  if (!Array.isArray(rules.lists?.zoneWords) || !rules.lists.zoneWords.every((z) => /^[A-Z][A-Z0-9-]{0,11}$/.test(z))) bad('lists.zoneWords must be a list of zoning words.');
  if (!(Number.isFinite(rules.maxDropShare) && rules.maxDropShare >= 0 && rules.maxDropShare <= 100)) bad('maxDropShare must be a percentage from 0 to 100.');
  const shortText = (x) => typeof x === 'string' && /^[A-Za-z][A-Za-z0-9 ,&/.()'-]{0,39}$/.test(x);
  for (const k of ['structureTypes', 'permitClasses', 'cancelValues']) if (!Array.isArray(rules.lists?.[k]) || !rules.lists[k].every(shortText)) bad(`lists.${k} must be a list of short labels.`);
  if (!rules.lists.classLabels || typeof rules.lists.classLabels !== 'object' || Array.isArray(rules.lists.classLabels) || !Object.entries(rules.lists.classLabels).every(([c, l]) => /^\d{4}$/.test(c) && shortText(l))) bad('lists.classLabels must map four-digit class codes to short labels.');
  const t = rules.tolerances;
  if (!(t && ['yearsDiffer', 'unitsPercent', 'areaPercent', 'valuePercent'].every((k) => Number.isFinite(t[k]) && t[k] >= 0))) bad('tolerances need yearsDiffer, unitsPercent, areaPercent and valuePercent.');
  for (const key of ['parcels', 'permits']) {
    const L = rules.layers?.[key];
    if (!L || !Number.isInteger(L.layer) || !/^[A-Za-z0-9_]+$/.test(L.service ?? '') || !/^[0-9a-f]{32}$/.test(L.itemId ?? '')) bad(`layers.${key} needs a service, a layer number and an item id.`);
    if (!Array.isArray(L.fields) || !L.fields.length || !L.fields.every((f) => /^[A-Z][A-Z0-9_]{1,40}$/.test(f))) bad(`layers.${key}.fields must be a list of field names.`);
    if (!L.fields.includes('OBJECTID') || !L.fields.includes('SCHEDNUM')) bad(`layers.${key}.fields must include OBJECTID and SCHEDNUM.`);
    if (L.fields.includes('*')) bad('a field list never holds *.');
    if (!Array.isArray(L.neverFields) || !L.neverFields.length) bad(`layers.${key}.neverFields must list the fields that are never requested.`);
    for (const f of L.fields) { if (L.neverFields.includes(f) || NEVER_PATTERN.test(f)) bad(`${f} is a field that is never requested (people or free text).`); }
    if (key === 'parcels') {
      if (!Array.isArray(L.keepClasses) || !L.keepClasses.every((c) => /^\d{4}$/.test(c)) || !Array.isArray(L.keepClassPrefixes) || !L.keepClassPrefixes.every((c) => /^\d$/.test(c))) bad('the parcel class lists must be four-digit codes and one-digit prefixes.');
    }
  }
  return rules;
}

// ---- The request grammar -------------------------------------------------------------------------------------------------------------------------------------
// The `where` text is one of two fixed forms, built from rule-file class codes and an integer and nothing else.
export function whereFor(rules, layerKey, afterId) {
  if (!Number.isInteger(afterId) || afterId < 0) throw new Error('A page starts after a whole object number.');
  if (layerKey === 'permits') return `1=1 AND OBJECTID > ${afterId}`;
  if (layerKey !== 'parcels') throw new Error('That is not a layer.');
  const L = rules.layers.parcels;
  const clause = [`PROP_CLASS IN (${L.keepClasses.map((c) => `'${c}'`).join(',')})`, ...L.keepClassPrefixes.map((p) => `PROP_CLASS LIKE '${p}%'`)].join(' OR ');
  return `(${clause}) AND OBJECTID > ${afterId}`;
}
export const WHERE_FORMS = Object.freeze([/^1=1 AND OBJECTID > \d+$/, /^\((?:PROP_CLASS IN \('\d{4}'(?:,'\d{4}')*\)|PROP_CLASS LIKE '\d%')(?: OR (?:PROP_CLASS IN \('\d{4}'(?:,'\d{4}')*\)|PROP_CLASS LIKE '\d%'))*\) AND OBJECTID > \d+$/]);
// The class clause alone (for the count query).
const classClause = (rules) => whereFor(rules, 'parcels', 0).replace(/ AND OBJECTID > 0$/, '').slice(1, -1);
const layerPath = (L) => `${L.service}/FeatureServer/${L.layer}`;
// One request: { id, layerKey, kind, path, params }. Every request is a GET to the one host, with only the allowed parameter keys.
export function pageRequest(rules, layerKey, afterId) {
  const L = rules.layers[layerKey];
  return { id: `${layerKey}:page:${afterId}`, layerKey, kind: 'page', path: `${layerPath(L)}/query`, params: { where: whereFor(rules, layerKey, afterId), outFields: L.fields.join(','), returnGeometry: 'false', orderByFields: 'OBJECTID ASC', resultRecordCount: String(rules.pageSize), f: 'json' } };
}
// The metadata and count requests: a function of denver.json alone. Nothing about a deal is in any of them.
export function requestList(rules) {
  const out = [];
  for (const key of ['parcels', 'permits']) {
    const L = rules.layers[key];
    out.push({ id: `${key}:item`, layerKey: key, kind: 'item', path: `${L.service}/FeatureServer/info/itemInfo`, params: { f: 'json' } });
    out.push({ id: `${key}:layer`, layerKey: key, kind: 'layer', path: layerPath(L), params: { f: 'json' } });
    out.push({ id: `${key}:count`, layerKey: key, kind: 'count', path: `${layerPath(L)}/query`, params: { where: key === 'parcels' ? classClause(rules) : '1=1', returnCountOnly: 'true', f: 'json' } });
  }
  return out;
}
export const requestUrl = (rules, req) => `${rules.base}/${req.path}?${Object.entries(req.params).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')}`;
// Is a request inside the grammar? (the test and the pull both ask). Returns a list of problems.
export function requestProblems(rules, req) {
  const out = [];
  for (const k of Object.keys(req.params ?? {})) if (!ALLOWED_PARAM_KEYS.includes(k)) out.push(`the parameter ${k} is not allowed`);
  const w = req.params?.where;
  if (w !== undefined && req.kind === 'page' && !WHERE_FORMS.some((re) => re.test(w))) out.push('the where text is not one of the two fixed forms');
  if (w !== undefined && req.kind === 'count' && !(w === '1=1' || w === classClause(rules))) out.push('the count where text is not a fixed form');
  const o = req.params?.outFields;
  if (o !== undefined) {
    const L = rules.layers[req.layerKey];
    const names = o.split(',');
    if (o === '*' || names.some((n) => !L.fields.includes(n) || NEVER_PATTERN.test(n) || L.neverFields.includes(n))) out.push('outFields is not exactly the allow-list');
  }
  if (!/^[A-Za-z0-9_/]+$/.test(req.path ?? '')) out.push('the path is not a service path');
  return out;
}

// ---- Strict parsers ---------------------------------------------------------------------------------------------------------------------------------------
// Text that looks like an email address or a phone number is never stored.
export const looksPersonal = (s) => /@/.test(s) || /\(?\d{3}\)?[-. ]\d{3}[-. ]\d{4}/.test(s) || /\d{10,}/.test(s.replace(/[-. ()]/g, ''));
const text = (v, re, { upper = false } = {}) => {
  if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) return null;
  if (typeof v !== 'string') return UNREADABLE;
  const t = (upper ? v.trim().toUpperCase() : v.trim()).replace(/\s+/g, ' ');
  return re.test(t) && !looksPersonal(t) ? t : UNREADABLE;
};
// The marker for a value that is not on its closed list. Text from the service is never stored unless it equals an entry of a list in denver.json; anything else is this
// fixed marker (shown on the page in these words and counted per field in the state).
export const NOT_ON_LIST = 'not on the list';
const closedFrom = (v, list) => {
  if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) return null;
  if (typeof v !== 'string') return UNREADABLE;
  const t = v.trim().replace(/\s+/g, ' ').toUpperCase();
  return (list ?? []).find((x) => x.toUpperCase() === t) ?? NOT_ON_LIST;
};
let defaultLists = null;
const listsOf = (lists) => lists ?? (defaultLists ??= loadDenverRules().lists);
// A class code and a zoning code are checked by SHAPE: a class code must hold a digit; a zoning code must hold a digit or a hyphen and no run of more than four letters, or be
// a word on lists.zoneWords. A plain word (a surname) fails and is the fixed marker, exactly as an off-list value is; text that does not fit the strict pattern is unreadable.
const shaped = (v, ok) => (typeof v === 'string' && v !== UNREADABLE && !ok(v) ? NOT_ON_LIST : v);
const classCodeOk = (v) => /\d/.test(v);
const zoneOk = (zoneWords) => (v) => (zoneWords ?? []).includes(v) || (/[-\d]/.test(v) && !/[A-Z]{5,}/.test(v));
const PERMIT_NO = /^(?=.*\d)[A-Za-z0-9-]{1,24}$/;
const num = (v, { min = 0, max = 1e11, int = false, zeroIsNone = false } = {}) => {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v !== 'number' || !Number.isFinite(v)) return UNREADABLE;
  if (zeroIsNone && v === 0) return null;
  if (v < min || v > max || (int && !Number.isInteger(v))) return UNREADABLE;
  return Math.round(v * 100) / 100;
};
const ymd = (y, m, d) => `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const validYmd = (s) => { const d = new Date(`${s}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s; };
// A date field: epoch milliseconds (how an ArcGIS date field arrives; Unconfirmed) or a YYYY-MM-DD text; years 1900 to 2100; else unreadable. UTC.
export function readDate(v) {
  if (v === null || v === undefined || v === '') return null;
  let s = null;
  if (typeof v === 'number' && Number.isFinite(v)) { const d = new Date(v); s = Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10); }
  else if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.trim())) s = v.trim();
  if (!s || !validYmd(s) || s < '1900-01-01' || s > '2100-12-31') return UNREADABLE;
  return s;
}
// DATE_CO_ISSUED is a TEXT field of 22 characters whose format is Unconfirmed: two strict patterns are accepted, anything else is unreadable.
export function readCoDate(v) {
  if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) return null;
  if (typeof v !== 'string') return UNREADABLE;
  const t = v.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})[ T]\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z?$/.exec(t);
  if (!m) { const u = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?: \d{1,2}:\d{2}(?::\d{2})?(?: ?[AP]M)?)?$/.exec(t); if (u) m = [t, u[3], u[1].padStart(2, '0'), u[2].padStart(2, '0')]; }
  if (!m) return UNREADABLE;
  const s = ymd(m[1], m[2], m[3]);
  return validYmd(s) && s >= '1900-01-01' && s <= '2100-12-31' ? s : UNREADABLE;
}
export const PARCEL_COLS = Object.freeze(['s', 'n', 'ns', 'pre', 'name', 'type', 'post', 'utype', 'unit', 'zip', 'class', 'dclass', 'zone', 'land', 'imp', 'total', 'asLocal', 'asSch', 'landArea', 'resYear', 'resArea', 'comYear', 'comGross', 'comNet', 'struct', 'units', 'saleDate', 'salePrice']);
export const PERMIT_COLS = Object.freeze(['no', 'issued', 'class', 'units', 'valuation', 'final', 'cancel', 'co']);
const DIR = /^(N|S|E|W|NE|NW|SE|SW)$/;
const addrNumber = (v) => { if (v === null || v === undefined || v === '') return null; const s = typeof v === 'number' ? String(v) : v; return typeof s === 'string' && /^\d{1,6}$/.test(s.trim()) ? Number(s.trim()) : UNREADABLE; };
const zip5 = (v) => { if (v === null || v === undefined || v === '') return null; const s = typeof v === 'number' ? String(v).padStart(5, '0') : v; return typeof s === 'string' && /^\d{5}(?:-?\d{4})?$/.test(s.trim()) ? s.trim().slice(0, 5) : UNREADABLE; };
// A parcel's attributes to one compact row (an array aligned with PARCEL_COLS), or a refusal of the row: the schedule number must be 13 digits.
export function parseParcel(a, lists = null) {
  const L = listsOf(lists);
  const s = typeof a?.SCHEDNUM === 'string' ? a.SCHEDNUM.trim() : null;
  if (!s || !/^\d{13}$/.test(s)) return { ok: false, reason: 'schedule' };
  const cls = text(a.PROP_CLASS, /^\d{4}$/);
  const row = [s, addrNumber(a.SITUS_ADDR_NBR), text(a.SITUS_ADDR_NBR_SUFFIX, /^[A-Z]{1,2}$/, { upper: true }), text(a.SITUS_STR_NAME_PRE_DIR, DIR, { upper: true }), text(a.SITUS_STR_NAME, /^[A-Z0-9][A-Z0-9 &'/-]{0,39}$/, { upper: true }),
    text(a.SITUS_STR_NAME_POST_TYPE, /^[A-Z]{1,6}$/, { upper: true }), text(a.SITUS_STR_NAME_POST_DIR, DIR, { upper: true }), text(a.SITUS_UNIT_TYPE, /^[A-Z]{1,6}$/, { upper: true }), text(a.SITUS_UNIT_IDENT, /^[A-Z0-9][A-Z0-9-]{0,7}$/, { upper: true }), zip5(a.SITUS_ZIP),
    cls, shaped(text(a.D_CLASS, /^[A-Z0-9]{1,8}$/, { upper: true }), classCodeOk), shaped(text(a.ZONE_10, /^[A-Z0-9][A-Z0-9-]{0,11}$/, { upper: true }), zoneOk(L.zoneWords)),
    num(a.APPRAISED_LAND_VALUE), num(a.APPRAISED_IMP_VALUE), num(a.APPRAISED_TOTAL_VALUE), num(a.ASSESSED_TOTAL_VALUE_LOCAL), num(a.ASSESSED_TOTAL_VALUE_SCH),
    num(a.LAND_AREA, { max: 1e10 }), num(a.RES_ORIG_YEAR_BUILT, { min: 1800, max: 2100, int: true, zeroIsNone: true }), num(a.RES_ABOVE_GRADE_AREA, { max: 1e8 }),
    num(a.COM_ORIG_YEAR_BUILT, { min: 1800, max: 2100, int: true, zeroIsNone: true }), num(a.COM_GROSS_AREA, { max: 1e8 }), num(a.COM_NET_AREA, { max: 1e8 }), closedFrom(a.COM_STRUCTURE_TYPE, L.structureTypes),
    num(a.TOT_UNITS, { max: 100000, int: true }), readDate(a.SALE_DATE), num(a.SALE_PRICE)];
  return { ok: true, row, class: cls };
}
// A permit's attributes: { schedule (13 digits or null), address parts for the match, row (aligned with PERMIT_COLS) }, or a refusal.
export function parsePermit(a, lists = null) {
  const L = listsOf(lists);
  const no = typeof a?.PERMIT_NUM === 'string' && PERMIT_NO.test(a.PERMIT_NUM.trim()) ? a.PERMIT_NUM.trim() : null;   // its own strict pattern: letters, digits and dashes, one digit at least, no @
  if (no === null) return { ok: false, reason: 'number' };
  const sch = typeof a.SCHEDNUM === 'string' && /^\d{13}$/.test(a.SCHEDNUM.trim()) ? a.SCHEDNUM.trim() : null;
  const row = [no, readDate(a.DATE_ISSUED), closedFrom(a.CLASS, L.permitClasses), num(a.UNITS, { max: 100000, int: true }), num(a.VALUATION), readDate(a.FINAL_DATE), closedFrom(a.CANCEL, L.cancelValues), readCoDate(a.DATE_CO_ISSUED)];
  const addr = { n: addrNumber(a.ADDRESS_NUMBER), dir: text(a.ADDRESS_STREETDIR, DIR, { upper: true }), name: text(a.ADDRESS_STREETNAME, /^[A-Z0-9][A-Z0-9 &'/-]{0,39}$/, { upper: true }), type: text(a.ADDRESS_STREETTYPE, /^[A-Z]{1,6}$/, { upper: true }) };
  return { ok: true, schedule: sch, address: addr, row };
}

// ---- The shape of a response -----------------------------------------------------------------------------------------------------------------------------------
// Unconfirmed shapes are refused: each helper returns { ok: false, problem } with a fixed sentence, never text from the response.
const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
export function readItemInfo(json, layerRules, licence) {
  if (!isObj(json) || json.error) return { ok: false, problem: 'the item information was not what was expected' };
  if (json.id !== layerRules.itemId) return { ok: false, problem: 'the item id changed' };
  if (typeof json.licenseInfo !== 'string') return { ok: false, problem: 'the item has no licence text' };
  return { ok: true, text: json.licenseInfo, length: json.licenseInfo.length };
}
export function readLayerInfo(json, layerRules) {
  if (!isObj(json) || json.error) return { ok: false, problem: 'the layer definition was not what was expected' };
  const edit = json.editingInfo?.dataLastEditDate ?? json.dataLastEditDate;
  if (!(typeof edit === 'number' && Number.isFinite(edit) && edit > 0)) return { ok: false, problem: 'the layer has no readable last edit date' };
  if (json.id !== undefined && json.id !== layerRules.layer) return { ok: false, problem: 'the layer number changed' };
  if (!Array.isArray(json.fields) || !json.fields.every((f) => isObj(f) && typeof f.name === 'string')) return { ok: false, problem: 'the layer lists no fields' };
  const names = new Set(json.fields.map((f) => f.name));
  const missing = layerRules.fields.filter((f) => !names.has(f));
  if (missing.length) return { ok: false, problem: `the layer lacks ${missing.length} requested field(s)` };
  return { ok: true, edited: edit, types: Object.fromEntries(json.fields.filter((f) => layerRules.fields.includes(f.name)).map((f) => [f.name, f.type])) };
}
export function readCount(json) {
  if (!isObj(json) || json.error || !(Number.isInteger(json.count) && json.count >= 0)) return { ok: false, problem: 'the count was not what was expected' };
  return { ok: true, count: json.count };
}
// The kind each requested field must have. A field whose type is not as listed here is refused, not guessed.
const KIND = { oid: ['esriFieldTypeOID'], text: ['esriFieldTypeString'], number: ['esriFieldTypeDouble', 'esriFieldTypeSingle', 'esriFieldTypeInteger', 'esriFieldTypeSmallInteger', 'esriFieldTypeBigInteger'], date: ['esriFieldTypeDate'], either: ['esriFieldTypeString', 'esriFieldTypeDouble', 'esriFieldTypeInteger', 'esriFieldTypeSmallInteger'] };
const FIELD_KIND = { OBJECTID: 'oid', SITUS_ADDR_NBR: 'either', SITUS_ZIP: 'either', ADDRESS_NUMBER: 'either', ADDRESS_UNIT: 'either', SITUS_UNIT_IDENT: 'either', SALE_DATE: 'date', DATE_ISSUED: 'date', FINAL_DATE: 'date', DATE_CO_ISSUED: 'text',
  APPRAISED_LAND_VALUE: 'number', APPRAISED_IMP_VALUE: 'number', APPRAISED_TOTAL_VALUE: 'number', ASSESSED_TOTAL_VALUE_LOCAL: 'number', ASSESSED_TOTAL_VALUE_SCH: 'number', LAND_AREA: 'number', RES_ORIG_YEAR_BUILT: 'number', RES_ABOVE_GRADE_AREA: 'number',
  COM_ORIG_YEAR_BUILT: 'number', COM_GROSS_AREA: 'number', COM_NET_AREA: 'number', TOT_UNITS: 'number', SALE_PRICE: 'number', UNITS: 'number', VALUATION: 'number' };
export const kindOf = (field) => FIELD_KIND[field] ?? 'text';
export function typeProblems(rulesLayer, types) {
  return rulesLayer.fields.filter((f) => !KIND[kindOf(f)].includes(types?.[f])).length ? ['a requested field has a type that was not expected'] : [];
}
// One page: { ok, features (the attribute objects), more } or a refusal. A repeated object id inside a page is refused; so is an error object in a 200 response.
export function readPage(json, layerRules) {
  if (!isObj(json) || json.error || !Array.isArray(json.features)) return { ok: false, problem: 'the page was not what was expected' };
  const seen = new Set();
  const out = [];
  for (const f of json.features) {
    const a = f?.attributes;
    if (!isObj(a) || !layerRules.fields.every((n) => Object.hasOwn(a, n))) return { ok: false, problem: 'a row lacks a requested field' };
    if (!(Number.isInteger(a.OBJECTID) && a.OBJECTID > 0) || seen.has(a.OBJECTID)) return { ok: false, problem: 'a row has an object id that is not a whole number, or repeats' };
    seen.add(a.OBJECTID);
    out.push(a);
  }
  return { ok: true, features: out, more: json.exceededTransferLimit === true, lastId: out.length ? Math.max(...out.map((a) => a.OBJECTID)) : null };
}

// ===== Part 2: what is stored, and the local match ==========================================================================================================
export const PREFIX = 'place/denver';
export const STATE_PATH = `${PREFIX}/state.json`;
export const shardName = (n) => String(n).padStart(2, '0');
export const parcelShardPath = (shard) => `${PREFIX}/parcels/${shard}.json`;
export const indexShardPath = (shard) => `${PREFIX}/index/${shard}.json`;
// The keys a stored document may hold (a test checks every key of every document against these).
export const DOC_KEYS = Object.freeze({
  parcels: ['schema', 'kind', 'pullId', 'pulledOn', 'layerEdited', 'cols', 'permitCols', 'parcels'],
  index: ['schema', 'kind', 'pullId', 'pulledOn', 'map'],
  state: ['schema', 'kind', 'pullId', 'pulledOn', 'complete', 'layers', 'counts', 'bytes', 'documents'],
});
const ymdOf = (x) => (x instanceof Date ? x.toISOString() : String(x)).slice(0, 10);
const col = (name) => PARCEL_COLS.indexOf(name);
// The street text a parcel row gives, parsed with the same normaliser a deal's typed street goes through.
const rowStreet = (row) => parseStreet([`${row[col('n')] ?? ''}${row[col('ns')] ?? ''}`, row[col('pre')], row[col('name')], row[col('type')], row[col('post')]].filter((x) => x !== null && x !== UNREADABLE && x !== '').join(' '));
const permitStreet = (a) => parseStreet([a.n, a.dir, a.name, a.type].filter((x) => x !== null && x !== UNREADABLE && x !== undefined).join(' '));
const keepClass = (rules, cls) => typeof cls === 'string' && cls !== UNREADABLE && (rules.layers.parcels.keepClasses.includes(cls) || rules.layers.parcels.keepClassPrefixes.some((p) => cls.startsWith(p)));
const yearsBack = (now, years) => { const d = new Date(`${ymdOf(now)}T00:00:00Z`); d.setUTCFullYear(d.getUTCFullYear() - years); return d.toISOString().slice(0, 10); };
const editedOn = (ms) => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString().slice(0, 10) : null);

// buildDocuments({ parcels, permits, rules, pullId, now, edited, previous }) -> { ok: true, docs, counts, bytes } or { ok: false, problems, counts } with nothing to store.
//   parcels, permits: the attribute objects of the two layers (from the service or from a file). Filtered here again, whatever the source: only the kept classes; only
//   permits issued within permitYears; only permits linked to a kept parcel (by schedule number, else by an address that names exactly one kept parcel). A parcel's
//   permits are stored INSIDE its shard. Whole replace: all shards of each family are written, empty ones too, each carrying the pull id. Over maxStoredBytes: refused.
export function buildDocuments({ parcels, permits, rules, pullId, now, edited = {}, previous = null }) {
  const counts = { parcelsRead: parcels.length, parcelsKept: 0, parcelsDropped: { schedule: 0, class: 0, duplicate: 0 }, permitsRead: permits.length, permitsStored: 0, permitsDropped: { number: 0, date: 0, window: 0, unlinked: 0, ambiguous: 0, duplicate: 0 },
    notOnList: { classLabel: 0, classCode: 0, zone: 0, structure: 0, permitClass: 0, cancel: 0 } };
  const bySched = new Map();
  for (const a of parcels) {
    const p = parseParcel(a, rules.lists);
    if (!p.ok) { counts.parcelsDropped.schedule += 1; continue; }
    if (!keepClass(rules, p.class)) { counts.parcelsDropped.class += 1; continue; }
    if (bySched.has(p.row[0])) { counts.parcelsDropped.duplicate += 1; continue; }
    const street = rowStreet(p.row);
    if (!Object.hasOwn(rules.lists.classLabels, p.class)) counts.notOnList.classLabel += 1;
    if (p.row[col('struct')] === NOT_ON_LIST) counts.notOnList.structure += 1;
    if (p.row[col('dclass')] === NOT_ON_LIST) counts.notOnList.classCode += 1;
    if (p.row[col('zone')] === NOT_ON_LIST) counts.notOnList.zone += 1;
    bySched.set(p.row[0], { row: p.row, permits: [], seen: new Set(), street, shard: shardName(shardOf(street.ok ? street.core : '', rules.shards)) });
  }
  counts.parcelsKept = bySched.size;
  // The address index of the kept parcels, for a permit with no schedule number of a kept parcel: "number|core" to the parcels at that number and street name.
  const byAddress = new Map();
  for (const e of bySched.values()) if (e.street.ok) { const k = `${e.street.number}${e.street.numberSuffix ?? ''}|${e.street.core}`; (byAddress.get(k) ?? byAddress.set(k, []).get(k)).push(e); }
  const since = yearsBack(now, rules.permitYears), today = ymdOf(now);
  // The first row of a permit number wins, so the permits are read in object-id order.
  const ordered = permits.map((a, i) => [a, i]).sort((x, y) => (Number.isFinite(x[0]?.OBJECTID) && Number.isFinite(y[0]?.OBJECTID) && x[0].OBJECTID !== y[0].OBJECTID ? x[0].OBJECTID - y[0].OBJECTID : x[1] - y[1])).map((x) => x[0]);
  for (const a of ordered) {
    const p = parsePermit(a, rules.lists);
    if (!p.ok) { counts.permitsDropped.number += 1; continue; }
    const issued = p.row[1];
    if (issued === null || issued === UNREADABLE || issued > today) { counts.permitsDropped.date += 1; continue; }   // a permit dated after the pull is an unreadable date
    if (issued < since) { counts.permitsDropped.window += 1; continue; }
    let target = p.schedule ? bySched.get(p.schedule) : null;
    if (!target) {
      // By address, only when exactly one kept parcel is an EXACT match (number, name, direction and street type all equal); several is ambiguous, none is unlinked.
      const st = permitStreet(p.address);
      const hits = st.ok ? (byAddress.get(`${st.number}${st.numberSuffix ?? ''}|${st.core}`) ?? []).filter((e) => compareParsed(st, e.street) === 'exact') : [];
      if (hits.length === 1) target = hits[0]; else if (hits.length > 1) { counts.permitsDropped.ambiguous += 1; continue; }
    }
    if (!target) { counts.permitsDropped.unlinked += 1; continue; }
    if (target.seen.has(p.row[0])) { counts.permitsDropped.duplicate += 1; continue; }
    target.seen.add(p.row[0]);
    if (p.row[2] === NOT_ON_LIST) counts.notOnList.permitClass += 1;
    if (p.row[6] === NOT_ON_LIST) counts.notOnList.cancel += 1;
    target.permits.push(p.row);
    counts.permitsStored += 1;
  }
  // A parse reason (an unreadable number or date) that takes more than maxDropShare percent of the permits read means the layer's shape is not what was expected: refused.
  for (const reason of ['number', 'date']) {
    const share = counts.permitsRead ? counts.permitsDropped[reason] / counts.permitsRead * 100 : 0;
    if (share > rules.maxDropShare) return { ok: false, problems: [`${counts.permitsDropped[reason]} of ${counts.permitsRead} permits (${Math.round(share * 10) / 10} percent) were dropped for an unreadable ${reason}, over the limit of ${rules.maxDropShare} percent`], counts };
  }
  if (previous?.counts?.parcelsKept > 0 && counts.parcelsKept < previous.counts.parcelsKept * (1 - rules.maxRowDropPercent / 100)) return { ok: false, problems: [`the parcel table shrank from ${previous.counts.parcelsKept} to ${counts.parcelsKept}`], counts };
  if (!counts.parcelsKept) return { ok: false, problems: ['no parcel was kept'], counts };
  const head = { schema: 1, pullId, pulledOn: ymdOf(now) };
  const docs = {};
  const pShards = new Map(), iShards = new Map();
  for (let i = 0; i < rules.shards; i += 1) { pShards.set(shardName(i), []); iShards.set(shardName(i), {}); }
  for (const e of [...bySched.values()].sort((a, b) => (a.row[0] < b.row[0] ? -1 : 1))) {
    pShards.get(e.shard).push([e.row, e.permits.sort((a, b) => (a[1] < b[1] ? 1 : a[1] > b[1] ? -1 : a[0] < b[0] ? -1 : 1))]);
    iShards.get(shardName(shardOf(e.row[0], rules.shards)))[e.row[0]] = e.shard;
  }
  for (const [shard, list] of pShards) docs[parcelShardPath(shard)] = { ...head, kind: 'denver-parcels', layerEdited: editedOn(edited.parcels), cols: PARCEL_COLS, permitCols: PERMIT_COLS, parcels: list };
  for (const [shard, map] of iShards) docs[indexShardPath(shard)] = { ...head, kind: 'denver-index', map };
  const size = (o) => Buffer.byteLength(JSON.stringify(o));
  const bytes = Object.values(docs).reduce((s, d) => s + size(d), 0);
  const state = { ...head, kind: 'denver-state', complete: true, layers: { parcels: { edited: editedOn(edited.parcels), read: counts.parcelsRead, kept: counts.parcelsKept }, permits: { edited: editedOn(edited.permits), read: counts.permitsRead, stored: counts.permitsStored } }, counts, bytes: 0, documents: Object.keys(docs).length + 1 };
  state.bytes = bytes + size(state) + 8;
  if (state.bytes > rules.maxStoredBytes) return { ok: false, problems: [`this would store ${state.bytes} bytes, over the cap of ${rules.maxStoredBytes}`], counts: { ...counts, wouldStoreBytes: state.bytes } };
  docs[STATE_PATH] = state;
  return { ok: true, docs, counts, bytes: state.bytes };
}

// ---- The local match --------------------------------------------------------------------------------------------------------------------------------------------
export const decodeParcel = (row) => Object.fromEntries(PARCEL_COLS.map((c, i) => [c, row[i]]));
export const decodePermit = (row) => Object.fromEntries(PERMIT_COLS.map((c, i) => [c, row[i]]));
export const parcelNumberOf = (text) => { const d = String(text ?? '').replace(/[\s-]/g, ''); return /^\d{13}$/.test(d) ? d : null; };
const MAX_SHOWN = 12;
// denverFor({ county, street, parcel }, read, rules, { now }) -> null when no Denver tables are stored at all; else { status, ... }. Takes only the deal's county, its typed street
// and its parcel number (plain text), and reads stored documents through `read(path)`. It never picks among several, and never matches on a nearby number or a similar name.
export function denverFor({ county = null, street = null, parcel = null } = {}, read, rules, { now = null } = {}) {
  const state = read(STATE_PATH);
  if (!state || typeof state !== 'object' || state.complete !== true) return null;
  const out = { loaded: true, state, status: null, candidates: [], hidden: 0, notes: [], stale: false, refreshing: false, by: null };
  if (now && state.pulledOn) out.stale = (Date.parse(`${ymdOf(now)}T00:00:00Z`) - Date.parse(`${state.pulledOn}T00:00:00Z`)) / 86400000 > rules.staleDays;
  if (county !== DENVER_COUNTY) { out.status = county ? 'not_denver' : 'no_county'; return out; }
  const doc = (path) => { const d = read(path); if (d && typeof d === 'object' && d.pullId !== state.pullId) { out.refreshing = true; return null; } return d && typeof d === 'object' ? d : null; };
  const pick = (entry, tier) => ({ parcel: decodeParcel(entry[0]), permits: entry[1].map(decodePermit), tier });
  const num = parcelNumberOf(parcel);
  const typed = street ? parseStreet(street) : null;
  if (parcel && !num) out.notes.push('parcel_not_13_digits');
  if (num) {
    out.by = 'parcel';
    const idx = doc(indexShardPath(shardName(shardOf(num, rules.shards))));
    const shard = idx?.map?.[num];
    const pdoc = shard ? doc(parcelShardPath(shard)) : null;
    const entry = pdoc?.parcels?.find((e) => e[0][0] === num);
    if (!entry) { out.status = out.refreshing ? 'refreshing' : 'parcel_not_found'; return out; }
    out.status = 'one';
    out.candidates = [pick(entry, 'parcel')];
    if (typed?.ok && !compareParsed(typed, rowStreet(entry[0]))) out.notes.push('address_differs');
    return out;
  }
  if (!street) { out.status = 'no_input'; return out; }
  out.by = 'street';
  if (!typed.ok) { out.status = 'no_number'; return out; }
  const shard = shardName(shardOf(typed.core, rules.shards));
  const pdoc = doc(parcelShardPath(shard));
  if (!pdoc) { out.status = out.refreshing ? 'refreshing' : 'no_match'; return out; }
  const found = [];
  for (const e of pdoc.parcels) { const k = compareParsed(typed, rowStreet(e[0])); if (k) found.push({ e, tier: k }); }
  let exact = found.filter((f) => f.tier === 'exact'), loose = found.filter((f) => f.tier === 'loose');
  if (typed.unit) {
    const same = (list) => list.filter((f) => String(f.e[0][col('unit')] ?? '') === typed.unit);
    if (exact.length > 1 && same(exact).length === 1) exact = same(exact);
    if (loose.length > 1 && same(loose).length === 1) loose = same(loose);
    if (found.length && !same(found).length) out.notes.push('unit_not_found');
  }
  const chosen = exact.length ? exact : loose;
  if (!chosen.length) { out.status = 'no_match'; return out; }
  out.candidates = chosen.slice(0, MAX_SHOWN).map((f) => pick(f.e, f.tier));
  out.hidden = Math.max(0, chosen.length - MAX_SHOWN);
  out.looseAlso = exact.length ? loose.length : 0;
  out.status = chosen.length === 1 && chosen[0].tier === 'exact' ? 'one' : 'several';   // a single doubtful (loose) match is listed to be picked, never shown as the deal's parcel on its own
  if (chosen.length > 1 && chosen.every((f) => f.e[0][col('class')] === '2245' || f.e[0][col('unit')])) out.notes.push('condominium');
  return out;
}

// ---- Cross-check lines ---------------------------------------------------------------------------------------------------------------------------------------------
// Lines in plain words, only when both sides exist. `facts`: { type, yearBuilt, size, assessorValue, zip } as plain { value, source, asOf } cells (or null). Tolerances are the rule file's.
const sourceNote = (c, words = {}) => `${words[c.source] ?? c.source}, as of ${c.asOf}`;
const usd = (v) => `$${Math.round(v).toLocaleString('en-US')}`;
export function denverCrossChecks(parcel, facts, rules, sources = {}) {
  const t = rules.tolerances, lines = [];
  const yearP = parcel.comYear ?? parcel.resYear;
  if (typeof yearP === 'number' && facts.yearBuilt) {
    const d = Math.abs(yearP - facts.yearBuilt.value);
    lines.push(d > t.yearsDiffer ? `The assessor has ${yearP}; the deal says ${facts.yearBuilt.value} (${sourceNote(facts.yearBuilt, sources)}). They differ by ${d} years.` : `The assessor has ${yearP}; the deal says ${facts.yearBuilt.value} (${sourceNote(facts.yearBuilt, sources)}). They agree within ${t.yearsDiffer} year${t.yearsDiffer === 1 ? '' : 's'}.`);
  }
  const pct = (a, b) => Math.abs(a - b) / b * 100;
  const within = (a, b, tol, what) => { const p = pct(a, b); return p <= tol ? `${what} Within ${tol} percent (${Math.round(p * 10) / 10} percent apart).` : `${what} They differ by ${Math.round(p)} percent.`; };
  if (facts.type === 'multifamily' && typeof parcel.units === 'number' && facts.size) lines.push(within(parcel.units, facts.size.value, t.unitsPercent, `The assessor counts ${parcel.units} units; the deal says ${facts.size.value} (${sourceNote(facts.size, sources)}).`));
  if (facts.type === 'retail' && typeof parcel.comNet === 'number' && facts.size) lines.push(within(parcel.comNet, facts.size.value, t.areaPercent, `The assessor has ${Math.round(parcel.comNet).toLocaleString('en-US')} net square feet${typeof parcel.comGross === 'number' ? ` (${Math.round(parcel.comGross).toLocaleString('en-US')} gross)` : ''}; the deal says ${facts.size.value.toLocaleString('en-US')} (${sourceNote(facts.size, sources)}).`));
  if (facts.type === 'hospitality' && (typeof parcel.comNet === 'number' || typeof parcel.comGross === 'number')) lines.push(`Denver holds no room count, so only the building area is shown: ${typeof parcel.comNet === 'number' ? `${Math.round(parcel.comNet).toLocaleString('en-US')} net` : 'no net area'}${typeof parcel.comGross === 'number' ? `, ${Math.round(parcel.comGross).toLocaleString('en-US')} gross` : ''} square feet.`);
  if (typeof parcel.total === 'number' && facts.assessorValue) lines.push(within(parcel.total, facts.assessorValue.value, t.valuePercent, `Denver's appraised total is ${usd(parcel.total)}; the deal's assessor's value is ${usd(facts.assessorValue.value)} (${sourceNote(facts.assessorValue, sources)}).`));
  if (typeof parcel.zip === 'string' && /^\d{5}$/.test(parcel.zip) && facts.zip) lines.push(parcel.zip === facts.zip.value ? `Denver's situs ZIP ${parcel.zip} matches the deal's.` : `Denver's situs ZIP is ${parcel.zip}; the deal's is ${facts.zip.value} (${sourceNote(facts.zip, sources)}).`);
  return lines;
}
