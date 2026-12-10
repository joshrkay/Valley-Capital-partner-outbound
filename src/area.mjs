// The area around a property (docs/area.md): Census Bureau tables pulled once for everyone, never for one deal. Pure: the request list, the strict parsing of
// a response, the jam codes, the derived figures with their margins of error, and the lookup of one ZIP and county in what is stored. No network, no clock,
// no deal module: nothing here takes or returns anything about a deal but the ZIP and county it is asked about. The key is never seen here except to scrub it.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO } from './paths.mjs';

export const NOTICE = 'This product uses the Census Bureau Data API but is not endorsed or certified by the Census Bureau.';
export const CAVEAT = 'These are survey estimates for the whole ZIP area or county, not this building\'s rent, income or occupancy. A ZIP code tabulation area is the Census Bureau\'s approximation of a postal ZIP and can differ from it.';
export const STORED_STATES = 'ZIP areas are stored only for AZ, CA, CO, NV and TX';

// ---- The rule file ------------------------------------------------------------------------------------------------------------------------------------
export function loadAreaRules(root = REPO) {
  const rules = JSON.parse(readFileSync(join(root, 'area.json'), 'utf8'));
  validateAreaRules(rules, JSON.parse(readFileSync(join(root, 'metros.json'), 'utf8')).metros);
  return rules;
}
export function validateAreaRules(rules, metros) {
  const bad = (m) => { throw new Error(`area.json is not valid: ${m}`); };
  if (!rules || typeof rules !== 'object') bad('it is not an object.');
  if (!/^https:\/\/api\.census\.gov\/data$/.test(rules.endpoint ?? '')) bad('the endpoint must be https://api.census.gov/data.');
  if (JSON.stringify(rules.hosts) !== JSON.stringify(['api.census.gov'])) bad('the only host is api.census.gov.');
  if (!(Number.isInteger(rules.maxVariablesPerCall) && rules.maxVariablesPerCall >= 1 && rules.maxVariablesPerCall <= 50)) bad('maxVariablesPerCall must be a whole number from 1 to 50.');
  for (const k of ['minIntervalMs', 'timeoutMs', 'retries', 'maxBytes', 'maxRowDropPercent', 'staleAfterYears', 'maxSuppressedPercent']) if (!(Number.isFinite(rules[k]) && rules[k] >= 0)) bad(`${k} must be a number.`);
  const a = rules.acs5, c = rules.cbp;
  if (!(Number.isInteger(a?.vintage) && /^\d{4}-\d{4}$/.test(a?.period ?? '') && a.dataset === 'acs/acs5')) bad('acs5 needs a vintage, a period and the dataset acs/acs5.');
  if (!Array.isArray(a.variables) || !a.variables.length || !a.variables.every((v) => /^B\d{5}_\d{3}$/.test(v))) bad('acs5.variables must be table variables such as B25064_001.');
  if (!Array.isArray(a.annotated) || !a.annotated.every((v) => a.variables.includes(v))) bad('acs5.annotated must be among acs5.variables.');
  if (a.tracts?.enabled !== false && a.tracts?.enabled !== true) bad('acs5.tracts.enabled must be true or false.');
  if (!(Number.isInteger(c?.vintage) && c.dataset === 'cbp' && Array.isArray(c.naics) && c.naics.length && c.naics.every((n) => /^(\d{2,6}|\d{2}-\d{2})$/.test(n)))) bad('cbp needs a vintage, the dataset cbp and NAICS codes.');
  if (!c.naics.includes('00')) bad('cbp.naics must include 00 (all sectors).');
  const m = rules.margins;
  if (!(m && m.wideFrom > 0 && m.wideFrom < m.unusableFrom && m.minRentalHomes >= 1)) bad('margins: wideFrom must be above 0 and below unusableFrom, and minRentalHomes at least 1.');
  if (!m.cbpNoise || !Object.values(m.cbpNoise).every((x) => Number.isFinite(x) && x >= 0 && x < 1)) bad('margins.cbpNoise must give each noise letter a share between 0 and 1.');
  const states = new Set((metros ?? []).flatMap((x) => Object.keys(x.counties ?? {}).map((f) => f.slice(0, 2))));
  for (const [st, ranges] of Object.entries(rules.zipRanges ?? {})) {
    if (st.startsWith('_')) continue;
    if (!/^[A-Z]{2}$/.test(st) || !Array.isArray(ranges) || !ranges.every((r) => Array.isArray(r) && r.length === 2 && r[0] <= r[1] && r[0] >= 0 && r[1] <= 999)) bad(`zipRanges.${st} must be ranges of three-digit prefixes.`);
  }
  if (!states.size) bad('there are no metro counties to pull.');
  return rules;
}
// The states of the six metros' counties (first two digits of the county codes), and their counties.
// The metros as the rule loader holds them ({ metros: [...] }) or as the list itself.
export const NO_METROS = 'There are no metro counties to pull.';
// The metros as a non-empty list of metros that between them hold at least one five-digit county code, or one plain sentence and nothing else: a bad shape never
// becomes a request, a download or a raw error.
export function metroArray(m) {
  const list = Array.isArray(m) ? m : Array.isArray(m?.metros) ? m.metros : null;
  const ok = list && list.length && list.every((x) => x && typeof x === 'object' && !Array.isArray(x) && x.counties && typeof x.counties === 'object' && !Array.isArray(x.counties) && Object.keys(x.counties).every((f) => /^\d{5}$/.test(f)));
  if (!ok || !list.some((x) => Object.keys(x.counties).length)) throw new Error(NO_METROS);
  return list;
}
export const stateFipsOf = (metros) => [...new Set(metroArray(metros).flatMap((m) => Object.keys(m.counties ?? {}).map((f) => f.slice(0, 2))))].sort();
export const metroCounties = (metros) => new Set(metroArray(metros).flatMap((m) => Object.keys(m.counties ?? {})));
export const zipStatesOf = (rules) => Object.keys(rules.zipRanges ?? {}).filter((k) => !k.startsWith('_'));
export function zipState(zip, rules) {
  if (!/^\d{5}$/.test(String(zip ?? ''))) return null;
  const p = Number(String(zip).slice(0, 3));
  return zipStatesOf(rules).find((st) => rules.zipRanges[st].some(([a, b]) => p >= a && p <= b)) ?? null;
}

// ---- The request list ---------------------------------------------------------------------------------------------------------------------------------
// A pure function of area.json and metros.json. It has no deal parameter, and no request holds a ZIP or a county taken from a deal: the one nationwide ZIP
// request, one county request per state of the metros, and one per NAICS code for each. The key is added only when a request is sent (requestUrl).
export function chunkVariables(vars, max, cost = () => 1) {
  const out = [];
  let cur = [], used = 0;
  for (const v of vars) {
    const c = cost(v);
    if (cur.length && used + c > max) { out.push(cur); cur = []; used = 0; }
    cur.push(v); used += c;
  }
  if (cur.length) out.push(cur);
  return out;
}
export const acsColumns = (v, rules) => (rules.acs5.annotated.includes(v) ? [`${v}E`, `${v}M`, `${v}EA`, `${v}MA`] : [`${v}E`, `${v}M`]);
const CBP_GET = ['ESTAB', 'EMP', 'PAYANN', 'EMP_N', 'EMP_F', 'ESTAB_F', 'PAYANN_F'];
const GEO = {
  'acs5:zcta': { for: 'zip code tabulation area:*', cols: ['zip code tabulation area'] },
  'acs5:county': { for: 'county:*', cols: ['state', 'county'] },
  'cbp:zip': { for: 'zip code:*', cols: ['zip code'] },
  'cbp:county': { for: 'county:*', cols: ['state', 'county'] },
};
export function requestList(rules, metros) {
  metroArray(metros);
  const out = [];
  const states = stateFipsOf(metros);
  const a = rules.acs5, c = rules.cbp;
  const chunks = chunkVariables(a.variables, rules.maxVariablesPerCall, (v) => acsColumns(v, rules).length);
  const acs = (level, state) => chunks.forEach((vars, i) => out.push({
    id: `acs5:${level}${state ? `:${state}` : ''}${chunks.length > 1 ? `:${i + 1}` : ''}`, table: 'acs5', level, vintage: a.vintage, path: `${a.vintage}/${a.dataset}`,
    vars, get: vars.flatMap((v) => acsColumns(v, rules)), for: GEO[`acs5:${level}`].for, in: state ? `state:${state}` : null, geoCols: GEO[`acs5:${level}`].cols, state: state ?? null,
  }));
  acs('zcta', null);
  for (const st of states) acs('county', st);
  const cbp = (level, naics, state) => out.push({
    id: `cbp:${level}:${naics}${state ? `:${state}` : ''}`, table: 'cbp', level, vintage: c.vintage, path: `${c.vintage}/${c.dataset}`, naics,
    get: CBP_GET, predicates: { NAICS2017: naics, ...c.predicates }, for: GEO[`cbp:${level}`].for, in: state ? `state:${state}` : null, geoCols: GEO[`cbp:${level}`].cols, state: state ?? null,
  });
  for (const n of c.naics) cbp('zip', n, null);
  for (const st of states) for (const n of c.naics) cbp('county', n, st);
  return out;
}
// The query parameters of one request, without the key (the sender adds `key` as one more parameter, so an HTTP error that names the base URL never holds it).
export function requestParams(req) {
  return { get: req.get.join(','), ...(req.predicates ?? {}), for: req.for, ...(req.in ? { in: req.in } : {}) };
}
const enc = (s) => encodeURIComponent(s).replace(/%3A/gi, ':').replace(/%2A/g, '*');
// The URL of one request, for display and tests. `key` (optional) is the Census key: the caller must never log or store a URL that holds it.
export function requestUrl(rules, req, key) {
  const q = Object.entries(requestParams(req)).map(([k, v]) => `${enc(k)}=${k === 'get' ? v.split(',').map(enc).join(',') : enc(v)}`);
  if (key !== undefined) q.push(`key=${enc(key)}`);
  return `${rules.endpoint}/${req.path}?${q.join('&')}`;
}
// The next-vintage probes: the metadata page of the next year's tables. A 404 means nothing new.
export function probeList(rules) {
  return [{ table: 'acs5', vintage: rules.acs5.vintage + 1, url: `${rules.endpoint}/${rules.acs5.vintage + 1}/${rules.acs5.dataset}/geography.json` },
    { table: 'cbp', vintage: rules.cbp.vintage + 1, url: `${rules.endpoint}/${rules.cbp.vintage + 1}/${rules.cbp.dataset}/geography.json` }];
}
// The key never goes anywhere: this removes its value, and any `key=...` text, from a piece of text before it is stored, logged or thrown.
// Idempotent: scrubbing scrubbed text changes nothing.
export function scrubKey(text, key) {
  let t = String(text ?? '');
  if (typeof key === 'string' && key.length >= 4) t = t.split(key).join('[key-removed]').split(encodeURIComponent(key)).join('[key-removed]');
  return t.replace(/(^|[?&;\s"'])key=[^&\s"'<>]*/gi, '$1key=[removed]');
}
// Every string in a result, however deep, scrubbed of the key: nothing that leaves the module (a result, a printed line, a job summary) is left unscrubbed.
export function scrubDeep(v, key) {
  if (typeof v === 'string') return scrubKey(v, key);
  if (Array.isArray(v)) return v.map((x) => scrubDeep(x, key));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [scrubKey(k, key), scrubDeep(x, key)]));
  return v;
}

// ---- Cells: jam codes are missing, never numbers ------------------------------------------------------------------------------------------------------
// readCell(raw, 'estimate' | 'moe', annotation) -> { v: number|null, why: string|null }. A value the Census could not publish is `why`, never a number, never 0.
const JAM_ESTIMATE = { '-666666666': 'sample', '-999999999': 'cases', '-888888888': 'na' };
export function readCell(raw, kind, annotation = null) {
  if (raw === null || raw === undefined) return { v: null, why: 'null' };
  if (typeof raw === 'string' && raw.trim() === 'Varies') return { v: null, why: 'open' };
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && /^-?\d+(\.\d+)?$/.test(raw.trim()) ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return { v: null, why: 'unreadable' };
  if (kind === 'moe') {
    if (n === -555555555) return { v: 0, why: null };   // a controlled estimate has no sampling error
    if (n === -222222222) return { v: null, why: 'moe' };
    if (n === -333333333) return { v: null, why: 'open' };
    if (Object.hasOwn(JAM_ESTIMATE, String(n))) return { v: null, why: JAM_ESTIMATE[String(n)] };
    return n >= 0 ? { v: n, why: null } : { v: null, why: 'unreadable' };
  }
  if (Object.hasOwn(JAM_ESTIMATE, String(n))) return { v: null, why: JAM_ESTIMATE[String(n)] };
  if (n < 0) return { v: null, why: 'unreadable' };   // a negative estimate that is not a jam code listed above is never a number (these tables have none)
  return { v: n, why: /^median[-+]$/.test(String(annotation ?? '')) ? 'open' : null };
}
// One ACS cell as stored: [e, m] | [e, null, 'moe'] | [null, null, why] | [e, m, 'open'].
export function acsCell(est, moe, estAnnotation = null) {
  const e = readCell(est, 'estimate', estAnnotation);
  const m = readCell(moe, 'moe');
  if (e.v === null) return [null, null, e.why];
  if (e.why === 'open') return [e.v, m.v, 'open'];
  return m.v === null ? [e.v, null, 'moe'] : [e.v, m.v];
}

// ---- Parsing a response, strictly -----------------------------------------------------------------------------------------------------------------------
// A response is an array of arrays: a header row of names, then rows of strings. Anything else is a problem, and nothing is stored from a table with one.
function table(json, req) {
  const problems = [];
  if (!Array.isArray(json) || json.length < 1 || !json.every(Array.isArray)) return { problems: ['the response is not a table of rows'] };
  const header = json[0];
  if (!header.every((h) => typeof h === 'string')) problems.push('the header row has a name that is not text');
  const idx = new Map(header.map((h, i) => [h, i]));
  if (idx.size !== header.length) problems.push('the header row repeats a name');
  for (const c of [...req.get, ...req.geoCols]) if (!idx.has(c)) problems.push(`the header has no column ${c}`);
  const rows = json.slice(1);
  if (rows.some((r) => r.length !== header.length)) problems.push('a row is not as wide as the header');
  return { problems, idx, rows, header };
}
// A geography id is digits of the exact length: five for a ZIP area, two for a state and three for a county. Nothing else from the response is used as text.
function geoIdOf(row, idx, req) {
  const part = (c, n) => { const v = row[idx.get(c)]; return typeof v === 'string' && new RegExp(`^\\d{${n}}$`).test(v) ? v : null; };
  if (req.geoCols.length === 1) return part(req.geoCols[0], 5);
  const st = part(req.geoCols[0], 2), co = part(req.geoCols[1], 3);
  return st && co ? `${st}${co}` : null;
}
export function parseAcsResponse(json, req, rules) {
  const t = table(json, req);
  if (t.problems.length) return { geos: {}, problems: t.problems };
  const geos = {}, problems = [];
  for (const row of t.rows) {
    const id = geoIdOf(row, t.idx, req);
    if (!id) { problems.push('a row has a geography code that is not five digits'); continue; }
    if (Object.hasOwn(geos, id)) { problems.push('a geography appears twice'); continue; }
    const g = {};
    for (const v of req.vars) {
      const at = (suffix) => (t.idx.has(`${v}${suffix}`) ? row[t.idx.get(`${v}${suffix}`)] : null);
      g[v] = acsCell(at('E'), at('M'), rules.acs5.annotated.includes(v) ? at('EA') : null);
    }
    geos[id] = g;
  }
  return { geos, problems: [...new Set(problems)] };
}
// A flag is one or two capital letters; anything else in a flag cell is not stored, only the word "unreadable". No text from a response body is ever stored.
const flagOf = (f) => { if (f === null || f === undefined || (typeof f === 'string' && f.trim() === '')) return null; return typeof f === 'string' && /^[A-Z]{1,2}$/.test(f.trim()) ? f.trim() : 'unreadable'; };
function cbpCell(raw, flag) {
  const f = flagOf(flag);
  if (f) return [null, null, f];
  const n = typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw) : typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : NaN;
  return Number.isFinite(n) ? [n, null] : [null, null, 'unreadable'];
}
export function parseCbpResponse(json, req) {
  const t = table(json, req);
  if (t.problems.length) return { geos: {}, problems: t.problems };
  const geos = {}, problems = [];
  const at = (row, name) => row[t.idx.get(name)];
  for (const row of t.rows) {
    const id = geoIdOf(row, t.idx, req);
    if (!id) { problems.push('a row has a geography code that is not five digits'); continue; }
    if (Object.hasOwn(geos, id)) { problems.push('a geography appears twice'); continue; }
    const noiseRaw = at(row, 'EMP_N');
    geos[id] = { [req.naics]: { estab: cbpCell(at(row, 'ESTAB'), at(row, 'ESTAB_F')), emp: cbpCell(at(row, 'EMP'), at(row, 'EMP_F')), pay: cbpCell(at(row, 'PAYANN'), at(row, 'PAYANN_F')), empNoise: typeof noiseRaw === 'string' && /^[A-Z]$/.test(noiseRaw.trim()) ? noiseRaw.trim() : null } };
  }
  return { geos, problems: [...new Set(problems)] };
}

// ---- The stored documents ------------------------------------------------------------------------------------------------------------------------------
const SHARD = { 'acs5:zcta': ['area/acs/zcta', 3], 'acs5:county': ['area/acs/county', 2], 'cbp:zip': ['area/cbp/zip', 3], 'cbp:county': ['area/cbp/county', 2] };
export function shardPath(tableName, level, geoid) {
  const s = SHARD[`${tableName}:${level}`];
  if (!s || !/^\d{5}$/.test(String(geoid))) throw new Error('That is not an area geography.');
  return `${s[0]}/${String(geoid).slice(0, s[1])}.json`;   // a string, so 070 keeps its zero
}
export const STATE_PATH = 'area/state.json';
const ymd = (iso) => String(iso).slice(0, 10);
const allSuppressed = (g, table_) => (table_ === 'acs5' ? Object.values(g).every((c) => c[0] === null) : Object.values(g).every((c) => c.emp[0] === null && c.estab[0] === null));
function mergeParts(parts) {
  const merged = {};
  const problems = [];
  const byLevel = {};
  for (const p of parts) (byLevel[p.request.level] ??= []).push(p);
  for (const [level, ps] of Object.entries(byLevel)) {
    const out = {};
    // Chunks of one geography (same request apart from the variables) must carry the same geographies.
    const byGeo = new Map();
    for (const p of ps) { const k = `${p.request.state ?? ''}|${p.request.naics ?? ''}`; (byGeo.get(k) ?? byGeo.set(k, []).get(k)).push(p); }
    for (const group of byGeo.values()) {
      const ids = new Set(Object.keys(group[0].geos));
      for (const p of group) if (Object.keys(p.geos).length !== ids.size || !Object.keys(p.geos).every((i) => ids.has(i))) problems.push('the parts of one request name different geographies');
      for (const p of group) for (const [id, cells] of Object.entries(p.geos)) {
        out[id] ??= {};
        for (const [k, v] of Object.entries(cells)) { if (Object.hasOwn(out[id], k) && !(typeof v === 'object' && !Array.isArray(v))) problems.push('a figure appears twice'); out[id][k] = v; }
      }
    }
    merged[level] = out;
  }
  return { merged, problems };
}
// Everything one table (acs5 or cbp) is stored as, from the parsed parts of all its requests; or { problems } and nothing to store. `previous` is that
// table's block of the stored state.json. Only ZIP areas of the stored states, and only the six metros' counties, are kept.
export function buildDocuments({ table: tbl, parts, rules, metros, previous = null, now }) {
  metroArray(metros);
  const { merged, problems } = mergeParts(parts);
  const counties = metroCounties(metros);
  const cfg = rules[tbl];
  const zipLevel = tbl === 'acs5' ? 'zcta' : 'zip';
  const rows = { [zipLevel]: Object.keys(merged[zipLevel] ?? {}).length, county: Object.keys(merged.county ?? {}).length };
  const kept = { [zipLevel]: {}, county: {} };
  for (const [id, g] of Object.entries(merged[zipLevel] ?? {})) if (zipState(id, rules)) kept[zipLevel][id] = g;
  for (const [id, g] of Object.entries(merged.county ?? {})) if (counties.has(id)) kept.county[id] = g;
  for (const c of counties) if (!Object.hasOwn(merged.county ?? {}, c)) problems.push(`the county ${c} is missing from its state's response`);
  for (const level of [zipLevel, 'county']) {
    const before = previous?.rows?.[level];
    if (Number.isFinite(before) && before > 0 && rows[level] < before * (1 - rules.maxRowDropPercent / 100)) problems.push(`the ${level} table shrank from ${before} rows to ${rows[level]}`);
    const all = Object.values(merged[level] ?? {});
    if (all.length && all.filter((g) => allSuppressed(g, tbl)).length / all.length * 100 > rules.maxSuppressedPercent) problems.push(`the ${level} response is mostly suppressed`);
  }
  if (!rows[zipLevel] || !rows.county) problems.push('a level has no rows');
  if (problems.length) return { docs: {}, rows, problems: [...new Set(problems)] };
  const docs = {};
  const base = { schema: 1, table: tbl, vintage: cfg.vintage, ...(tbl === 'acs5' ? { period: cfg.period } : {}), pulledOn: ymd(now), source: `${rules.endpoint}/${cfg.vintage}/${cfg.dataset}` };
  for (const level of [zipLevel, 'county']) for (const [id, g] of Object.entries(kept[level])) {
    const path = shardPath(tbl, level, id);
    (docs[path] ??= { ...base, level, geos: {} }).geos[id] = g;
  }
  for (const d of Object.values(docs)) d.geos = Object.fromEntries(Object.entries(d.geos).sort(([a], [b]) => (a < b ? -1 : 1)));
  return { docs, rows, stored: { [zipLevel]: Object.keys(kept[zipLevel]).length, county: Object.keys(kept.county).length }, problems: [] };
}

// ---- Derived figures, with their margins of error --------------------------------------------------------------------------------------------------------
// Formulas as the Census handbook gives them (from memory; docs/area.md marks them Unconfirmed until read): a sum's margin is the root of the summed squares;
// a proportion of a subset P = X/Y has sqrt(mX^2 - P^2 mY^2)/Y, or with a plus under the root when that would be negative; a ratio R = X/Y has
// sqrt(mX^2 + R^2 mY^2)/Y.
export const sumMargin = (ms) => Math.sqrt(ms.reduce((s, m) => s + m * m, 0));
// A sum of estimates, some of them zero: the Census's rule (as read in a search result only, not in a document: docs/area.md) is that when more than one of the
// summed estimates is zero, only the largest of their margins is included, once. `cells` are [estimate, margin] pairs.
export function sumOfCells(cells) {
  const zeros = cells.filter((c) => c[0] === 0).map((c) => c[1]);
  const rest = cells.filter((c) => c[0] !== 0).map((c) => c[1]);
  return sumMargin([...rest, ...(zeros.length ? [Math.max(...zeros)] : [])]);
}
export function proportionMargin(x, mx, y, my) {
  if (x === y) return mx / y;   // P = 1: SE(P) = SE(A) / B (Instructions for Applying Statistical Testing to ACS Data, 2025, p. 4)
  const p = x / y, inner = mx * mx - p * p * my * my;
  return Math.sqrt(inner >= 0 ? inner : mx * mx + p * p * my * my) / y;
}
export const ratioMargin = (x, mx, y, my) => { const r = x / y; return Math.sqrt(mx * mx + r * r * my * my) / y; };

const WHY = Object.freeze({
  sample: 'the Census published no figure for this area (too few survey responses)', cases: 'the Census published no figure for this area (too few survey responses)',
  na: 'the Census marks this figure not applicable for this area', null: 'the Census holds no data for this figure in this area', open: 'the figure sits at the open end of the Census\'s range, so it is not used',
  moe: 'the Census could not compute a margin of error for this figure', unreadable: 'the stored figure could not be read',
});
export const whyWords = (why) => WHY[why] ?? WHY.unreadable;
export const REASONS = Object.freeze({
  noZip: 'no ZIP code recorded for this deal', noCounty: 'no county recorded for this deal', outsideStates: STORED_STATES, notZcta: 'this ZIP is not a Census ZIP area (ZCTA) in the 2024 tables',
  fewRentals: 'fewer than 100 rental homes in the ZIP area', marginAsLarge: 'the margin of error is as large as the figure', notStored: 'area tables not stored yet', noCountyArea: 'this county has no stored area figures',
  noJobsFigure: 'County Business Patterns lists no job count for this county', noNoise: 'the Census gave no noise range for the job count',
});
// A figure with its margin under the margin rule: `rel` is margin over |value|. Up to wideFrom it is normal; above it counts but is wide; from unusableFrom
// (or a zero figure with a margin) it is not used.
export function judge(value, margin, m, span = null) {
  if (!Number.isFinite(value) || !Number.isFinite(margin) || margin < 0) return { ok: false, reason: REASONS.marginAsLarge, why: 'margin' };
  const relFig = value === 0 ? (margin === 0 ? 0 : Infinity) : margin / Math.abs(value);
  const pc = (x) => `${Math.round(x * 100)} percent`;
  if (span === null || span === undefined) {
    // A figure that fails the rule still carries its value and margin, so the grade (which keeps its own copy of the two thresholds) can judge it itself.
    if (value === 0 && margin > 0) return { ok: false, reason: REASONS.marginAsLarge, why: 'margin', value, margin };
    if (relFig >= m.unusableFrom) return { ok: false, reason: REASONS.marginAsLarge, why: 'margin', value, margin, rel: relFig };
    return { ok: true, value, margin, rel: relFig, wide: relFig > m.wideFrom };
  }
  // A graded measure: the margin is judged by the SMALLER of two shares, the margin over the figure and the margin over the width of the component's scale |best - worst|
  // (a zero figure, the tightest market, has an infinite first share and is judged by the second). A zero figure with a zero margin is usable.
  const relScale = span > 0 ? margin / span : Infinity;
  const share = Math.min(relFig, relScale);
  const out = { value, margin, rel: Number.isFinite(relFig) ? relFig : null, relScale: Number.isFinite(relScale) ? relScale : null, share };
  if (share >= m.unusableFrom) return { ok: false, why: 'margin', ...out, reason: `the margin of error is ${Number.isFinite(relFig) ? pc(relFig) : 'unbounded'} of the figure and ${Number.isFinite(relScale) ? pc(relScale) : 'unbounded'} of the component's scale, and the smaller of the two, ${pc(share)}, is at or above the ${pc(m.unusableFrom)} limit` };
  return { ok: true, ...out, wide: share > m.wideFrom };
}
const cellOk = (c) => Array.isArray(c) && c[0] !== null && c[0] !== undefined && c[2] !== 'open';
const cellWhy = (c) => (!Array.isArray(c) ? 'null' : c[2] ?? 'null');
const missing = (reason) => ({ ok: false, reason });
// A directly published figure, for the page: value and margin as the Census gave them (a margin it could not compute shows as unknown), or why there is none.
export function figure(cell, m) {
  if (!cellOk(cell)) return missing(whyWords(cellWhy(cell)));
  if (cell[1] === null || cell[1] === undefined) return { ok: true, value: cell[0], margin: null, rel: null, wide: false };
  if (cell[0] === 0) return { ok: true, value: 0, margin: cell[1], rel: null, wide: false };   // a zero figure with a margin shows as 0 ± m, with no verdict word
  const rel = cell[1] / Math.abs(cell[0]);
  return { ok: true, value: cell[0], margin: cell[1], rel, wide: rel > m.wideFrom };
}
const known = (c) => cellOk(c) && c[1] !== null && c[1] !== undefined;
const noMargin = (c) => (c?.[2] === 'moe' ? whyWords('moe') : null);
const reasonOfCell = (c) => noMargin(c) ?? whyWords(cellWhy(c));

// share = X / Y where X is part of Y (renter share, vacant share).
function share(x, y, m) {
  if (!known(x) || !known(y)) return missing(reasonOfCell(!known(x) ? x : y));
  if (!(y[0] > 0)) return missing(REASONS.marginAsLarge);
  const p = x[0] / y[0];
  return judge(p, proportionMargin(x[0], x[1], y[0], y[1]), m);
}
// The share of homes for rent among the rental homes (for rent, rented but not occupied, renter occupied): the grade's tightness measure.
export function rentalVacancy(zipCells, m, span = null) {
  const F = zipCells?.B25004_002, R = zipCells?.B25004_003, O = zipCells?.B25003_003;
  for (const c of [F, R, O]) if (!known(c)) return missing(reasonOfCell(c));
  const D = F[0] + R[0] + O[0];
  if (D < m.minRentalHomes) return missing(REASONS.fewRentals);
  const dm = sumOfCells([F, R, O]);
  return judge(F[0] / D, proportionMargin(F[0], F[1], D, dm), m, span);
}
export function incomeRatio(zipCells, countyCells, m, span = null) {
  const X = zipCells?.B19013_001, Y = countyCells?.B19013_001;
  if (!known(X) || !known(Y)) return missing(reasonOfCell(!known(X) ? X : Y));
  if (!(Y[0] > 0)) return missing(REASONS.marginAsLarge);
  return judge(X[0] / Y[0], ratioMargin(X[0], X[1], Y[0], Y[1]), m, span);
}
export function jobsPerResident(countyCells, countyCbp, m, span = null) {
  const e = countyCbp?.['00'];
  if (!e) return missing(REASONS.noJobsFigure);
  if (!cellOk(e.emp)) return missing(`County Business Patterns withholds the job count for this county (${e.emp?.[2] ?? 'no figure'})`);
  if (!e.empNoise || !Object.hasOwn(m.cbpNoise, e.empNoise)) return missing(REASONS.noNoise);
  const pop = countyCells?.B01003_001;
  if (!known(pop)) return missing(reasonOfCell(pop));
  if (!(pop[0] > 0)) return missing(REASONS.marginAsLarge);
  const value = e.emp[0] / pop[0];
  const noise = m.cbpNoise[e.empNoise];
  const rel = Math.sqrt(noise * noise + (pop[1] / pop[0]) ** 2);
  return judge(value, rel * value, m, span);
}

// ---- The lookup ----------------------------------------------------------------------------------------------------------------------------------------
// areaFor({ zip, county }, read, rules, metros, { now }) -> null when no area tables are stored at all (the page then says they are not loaded), else what
// is known about this ZIP and county and the three measures the grade reads. `read(path)` returns a stored document or null. It takes only a ZIP and a
// county: never a tract, an address or a name, and it never substitutes a nearby ZIP.
export function areaFor({ zip = null, county = null } = {}, read, rules, metros, { now = null, scales = {} } = {}) {
  const state = read(STATE_PATH);
  if (!state || typeof state !== 'object') return null;
  const m = rules.margins;
  const z = typeof zip === 'string' && /^\d{5}$/.test(zip) ? zip : null;
  const c = typeof county === 'string' && /^\d{5}$/.test(county) ? county : null;
  const out = { loaded: true, state, vintages: { acs5: state.acs5 ?? null, cbp: state.cbp ?? null }, zip: { zip: z, status: 'ok', reason: null, cells: null, cbp: null, state: null }, county: { fips: c, status: 'ok', reason: null, cells: null, cbp: null, name: null }, shards: [] };
  const doc = (path) => { const d = read(path); if (d && typeof d === 'object') out.shards.push({ path, vintage: d.vintage ?? null, pulledOn: d.pulledOn ?? null }); return d && typeof d === 'object' ? d : null; };
  if (!z) Object.assign(out.zip, { status: 'none', reason: REASONS.noZip });
  else if (!zipState(z, rules)) Object.assign(out.zip, { status: 'outside', reason: STORED_STATES });
  else {
    out.zip.state = zipState(z, rules);
    const a = doc(shardPath('acs5', 'zcta', z));
    if (!a) Object.assign(out.zip, { status: 'unavailable', reason: REASONS.notStored });
    else if (!a.geos?.[z]) Object.assign(out.zip, { status: 'not_zcta', reason: REASONS.notZcta });
    else out.zip.cells = a.geos[z];
    const b = doc(shardPath('cbp', 'zip', z));
    out.zip.cbp = b?.geos?.[z] ?? null;
  }
  const names = new Map(metroArray(metros).flatMap((x) => Object.entries(x.counties ?? {})));
  if (!c) Object.assign(out.county, { status: 'none', reason: REASONS.noCounty });
  else if (!names.has(c)) Object.assign(out.county, { status: 'outside', reason: REASONS.noCountyArea });
  else {
    out.county.name = names.get(c);
    const a = doc(shardPath('acs5', 'county', c));
    if (!a?.geos?.[c]) Object.assign(out.county, { status: 'unavailable', reason: a ? REASONS.noCountyArea : REASONS.notStored });
    else out.county.cells = a.geos[c];
    out.county.cbp = doc(shardPath('cbp', 'county', c))?.geos?.[c] ?? null;
  }
  const need = (loc, f) => (loc.cells ? f() : missing(loc.reason));
  // The ZIP's state (from the prefix ranges, which are Unconfirmed) and the county's state (from metros.json) can contradict each other. When they do, the ZIP's income
  // is NOT divided by that county's: the two would describe different places. Rental tightness (ZIP only) and the job base (county only) are unaffected.
  const stateOfCounty = new Map(metroArray(metros).flatMap((x) => Object.keys(x.counties ?? {}).map((f) => [f, x.state])));
  const zipSt = out.zip.state, cSt = c ? stateOfCounty.get(c) ?? null : null;
  out.warnings = [];
  const mismatch = !!(z && c && zipSt && cSt && zipSt !== cSt);
  if (mismatch) out.warnings.push(`The ZIP code ${z} is in ${zipSt} but the county is in ${cSt}, so the ZIP area's income is not compared with that county's. Check the ZIP code and the county on the deal.`);
  out.measures = {
    rentalVacancy: need(out.zip, () => rentalVacancy(out.zip.cells, m, scales.rentalVacancy ?? null)),
    incomeRatio: !out.zip.cells ? missing(out.zip.reason) : !out.county.cells ? missing(out.county.reason) : mismatch ? missing(`the ZIP code and the county are in different states (${zipSt} and ${cSt})`) : incomeRatio(out.zip.cells, out.county.cells, m, scales.incomeRatio ?? null),
    jobsPerResident: !out.county.cells ? missing(out.county.reason) : jobsPerResident(out.county.cells, out.county.cbp, m, scales.jobsPerResident ?? null),
  };
  // The older tables get a warning of their own, never silently.
  const yr = now ? Number(String(now).slice(0, 4)) : null;
  out.stale = yr !== null && state.acs5?.vintage ? yr - state.acs5.vintage >= rules.staleAfterYears : false;
  out.refreshing = out.shards.some((s) => s.vintage !== null && ((s.path.includes('/acs/') && state.acs5?.vintage !== s.vintage) || (s.path.includes('/cbp/') && state.cbp?.vintage !== s.vintage)));
  // What the page shows beside the three measures.
  const direct = (cells, id, label, table_, unit) => ({ id, label, table: table_, unit, ...(cells ? figure(cells[id], m) : missing(REASONS.notStored)) });
  const facts = (cells) => [
    direct(cells, 'B25064_001', 'Median gross rent', 'B25064', 'dollars'), direct(cells, 'B19013_001', 'Median household income', 'B19013', 'dollars'),
    direct(cells, 'B01003_001', 'Population', 'B01003', 'count'), direct(cells, 'B25001_001', 'Housing units', 'B25001', 'count'),
    { id: 'renterShare', label: 'Renter share of occupied homes', table: 'B25003', unit: 'share', ...(cells ? share(cells.B25003_003, cells.B25003_001, m) : missing(REASONS.notStored)) },
    { id: 'vacantShare', label: 'Vacant share of homes', table: 'B25002', unit: 'share', ...(cells ? share(cells.B25002_003, cells.B25002_001, m) : missing(REASONS.notStored)) },
  ];
  out.facts = { zip: out.zip.cells ? facts(out.zip.cells) : null, county: out.county.cells ? facts(out.county.cells) : null };
  return out;
}
