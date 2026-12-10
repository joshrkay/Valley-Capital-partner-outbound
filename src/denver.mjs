// Denver parcel facts and commercial construction permits (docs/denver.md). Part 1, pure: the rule file and its validator, the decision gate's reader, the request
// grammar (a function of denver.json alone: no request holds anything about a deal), strict parsers for every value that is stored, and the checks of a response's
// shape. No network, no clock, no deal module. NOTHING textual from a response is stored unless it matches a strict pattern for what it is; anything else is the word
// "unreadable", and any text that looks like an email address or a phone number is unreadable too. People fields (owner, mailing address, contractor, bid, free text)
// are on a never-list: they are not requested, not parsed and not stored.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO } from './paths.mjs';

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
  const decided = typeof c?.decided === 'string' && /^A principal's decision of \d{4}-\d{2}-\d{2}\b/.test(c.decided.trim());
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
const LABEL = /^[A-Za-z0-9][A-Za-z0-9 ,&/.()'-]{0,59}$/;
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
export const PARCEL_COLS = Object.freeze(['s', 'n', 'ns', 'pre', 'name', 'type', 'post', 'utype', 'unit', 'zip', 'class', 'dclass', 'dclassCn', 'zone', 'land', 'imp', 'total', 'asLocal', 'asSch', 'landArea', 'resYear', 'resArea', 'comYear', 'comGross', 'comNet', 'struct', 'units', 'saleDate', 'salePrice']);
export const PERMIT_COLS = Object.freeze(['no', 'issued', 'class', 'units', 'valuation', 'final', 'cancel', 'co']);
const DIR = /^(N|S|E|W|NE|NW|SE|SW)$/;
const addrNumber = (v) => { if (v === null || v === undefined || v === '') return null; const s = typeof v === 'number' ? String(v) : v; return typeof s === 'string' && /^\d{1,6}$/.test(s.trim()) ? Number(s.trim()) : UNREADABLE; };
const zip5 = (v) => { if (v === null || v === undefined || v === '') return null; const s = typeof v === 'number' ? String(v).padStart(5, '0') : v; return typeof s === 'string' && /^\d{5}(?:-?\d{4})?$/.test(s.trim()) ? s.trim().slice(0, 5) : UNREADABLE; };
// A parcel's attributes to one compact row (an array aligned with PARCEL_COLS), or a refusal of the row: the schedule number must be 13 digits.
export function parseParcel(a) {
  const s = typeof a?.SCHEDNUM === 'string' ? a.SCHEDNUM.trim() : null;
  if (!s || !/^\d{13}$/.test(s)) return { ok: false, reason: 'schedule' };
  const cls = text(a.PROP_CLASS, /^\d{4}$/);
  const row = [s, addrNumber(a.SITUS_ADDR_NBR), text(a.SITUS_ADDR_NBR_SUFFIX, /^[A-Z]{1,2}$/, { upper: true }), text(a.SITUS_STR_NAME_PRE_DIR, DIR, { upper: true }), text(a.SITUS_STR_NAME, /^[A-Z0-9][A-Z0-9 &'/-]{0,39}$/, { upper: true }),
    text(a.SITUS_STR_NAME_POST_TYPE, /^[A-Z]{1,6}$/, { upper: true }), text(a.SITUS_STR_NAME_POST_DIR, DIR, { upper: true }), text(a.SITUS_UNIT_TYPE, /^[A-Z]{1,6}$/, { upper: true }), text(a.SITUS_UNIT_IDENT, /^[A-Z0-9][A-Z0-9-]{0,7}$/, { upper: true }), zip5(a.SITUS_ZIP),
    cls, text(a.D_CLASS, LABEL), text(a.D_CLASS_CN, LABEL), text(a.ZONE_10, /^[A-Z0-9][A-Z0-9-]{0,11}$/, { upper: true }),
    num(a.APPRAISED_LAND_VALUE), num(a.APPRAISED_IMP_VALUE), num(a.APPRAISED_TOTAL_VALUE), num(a.ASSESSED_TOTAL_VALUE_LOCAL), num(a.ASSESSED_TOTAL_VALUE_SCH),
    num(a.LAND_AREA, { max: 1e10 }), num(a.RES_ORIG_YEAR_BUILT, { min: 1800, max: 2100, int: true, zeroIsNone: true }), num(a.RES_ABOVE_GRADE_AREA, { max: 1e8 }),
    num(a.COM_ORIG_YEAR_BUILT, { min: 1800, max: 2100, int: true, zeroIsNone: true }), num(a.COM_GROSS_AREA, { max: 1e8 }), num(a.COM_NET_AREA, { max: 1e8 }), text(a.COM_STRUCTURE_TYPE, LABEL),
    num(a.TOT_UNITS, { max: 100000, int: true }), readDate(a.SALE_DATE), num(a.SALE_PRICE)];
  return { ok: true, row, class: cls };
}
// A permit's attributes: { schedule (13 digits or null), address parts for the match, row (aligned with PERMIT_COLS) }, or a refusal.
export function parsePermit(a) {
  const no = text(a?.PERMIT_NUM, /^[A-Za-z0-9][A-Za-z0-9-]{0,19}$/);
  if (no === null || no === UNREADABLE) return { ok: false, reason: 'number' };
  const sch = typeof a.SCHEDNUM === 'string' && /^\d{13}$/.test(a.SCHEDNUM.trim()) ? a.SCHEDNUM.trim() : null;
  const row = [no, readDate(a.DATE_ISSUED), text(a.CLASS, LABEL), num(a.UNITS, { max: 100000, int: true }), num(a.VALUATION), readDate(a.FINAL_DATE), text(a.CANCEL, /^[A-Za-z]{1,12}$/), readCoDate(a.DATE_CO_ISSUED)];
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
