// City of Austin issued construction permits (docs/austin.md). Part 1, pure: the rule file and its validator, the decision gate's reader, the request grammar (a function of
// austin.json and the clock's year alone: no request holds anything about a deal), strict parsers for every value that is stored, and the checks of a response's shape. Part 2:
// what is stored, and the local match of a deal to the stored documents. No network, no clock of its own (the caller passes `now`), no deal module. NOTHING textual from a response
// is stored unless it is a value from a closed list in austin.json or a code that matches a strict shape; anything else is the fixed marker "not on the list" (counted per field)
// or the word "unreadable". People fields (contractor, applicant), free text (description, legal description, project name), the parcel number and the coordinates are on a
// never-list: they are not requested, not parsed and not stored.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { REPO } from './paths.mjs';
import { parseStreet, shardOf, compareParsed, DIRECTIONS, NO_NUMBER, SUFFIX_FORMS } from './streets.mjs';
import { UNREADABLE, NOT_ON_LIST, looksPersonal, shardName, text, closedFrom, num, ymd, validYmd, ymdOf, placeDecision, docHead, sealBytes, dropShareProblem } from './place.mjs';

export { UNREADABLE, NOT_ON_LIST, shardName };
export const NEVER_PATTERN = /contractor|applicant|description|legal_desc|permit_location|tcad|latitude|longitude|location|link\b|phone|e-?mail|owner|mailing/i;
export const ALLOWED_PARAM_KEYS = Object.freeze(['$select', '$where', '$group', '$order', '$limit']);

// ---- The decision gate ----------------------------------------------------------------------------------------------------------------------------------------
// Whether the network pull and the spike may run: config.json place.austin, `enabled` true AND a `decided` text "A principal's decision of <a real date>: <text>". Anything else
// (no entry, false, true without the text, a date that is not a date, nothing after the colon) refuses before any request. No environment variable opens it. The file import does not ask.
export const NOT_DECIDED = 'A principal has not recorded a decision on Austin\'s terms, so nothing was requested.';
export const austinDecision = (config) => placeDecision(config, 'austin', NOT_DECIDED);

// ---- The rule file ----------------------------------------------------------------------------------------------------------------------------------------------
export function loadAustinRules(root = REPO) {
  return validateAustinRules(JSON.parse(readFileSync(join(root, 'austin.json'), 'utf8')));
}
const SAFE_VALUE = /^[A-Za-z0-9][A-Za-z0-9 &,.\/-]{0,63}$/;   // a value written into a where text: no quote, no parenthesis
const CLASS_STRING = /^[CR]- \d{3,4} [A-Za-z][A-Za-z ,&]{0,60}$/;
export function validateAustinRules(rules) {
  const bad = (m) => { throw new Error(`austin.json is not valid: ${m}`); };
  if (!rules || typeof rules !== 'object' || Array.isArray(rules)) bad('it is not an object.');
  if (rules.host !== 'data.austintexas.gov' || rules.base !== 'https://data.austintexas.gov') bad('the host and base must be data.austintexas.gov.');
  if (!/^[a-z0-9]{4}-[a-z0-9]{4}$/.test(rules.datasetId ?? '')) bad('datasetId must be a Socrata dataset id.');
  for (const k of ['minIntervalMs', 'timeoutMs', 'retries', 'maxBytes', 'importMaxBytes', 'maxRowDropPercent', 'staleDays', 'maxPages', 'supplyLimit']) if (!(Number.isFinite(rules[k]) && rules[k] >= 0)) bad(`${k} must be a number.`);
  if (!(Number.isInteger(rules.pageSize) && rules.pageSize >= 1 && rules.pageSize <= 50000)) bad('pageSize must be a whole number from 1 to 50000.');
  if (!(Number.isInteger(rules.shards) && rules.shards >= 1 && rules.shards <= 100)) bad('shards must be a whole number from 1 to 100.');
  if (!(Number.isInteger(rules.maxStoredBytes) && rules.maxStoredBytes > 0)) bad('maxStoredBytes must be a whole number above zero.');
  if (!(Number.isInteger(rules.permitYears) && rules.permitYears >= 1 && rules.permitYears <= 40)) bad('permitYears must be a whole number from 1 to 40.');
  if (typeof rules.userAgent !== 'string' || !rules.userAgent.trim() || rules.userAgent.length > 80) bad('userAgent must be a short text.');
  if (!(Number.isFinite(rules.maxDropShare) && rules.maxDropShare >= 0 && rules.maxDropShare <= 100)) bad('maxDropShare must be a percentage from 0 to 100.');
  if (!(Number.isInteger(rules.rowCountWindow?.min) && Number.isInteger(rules.rowCountWindow?.max) && rules.rowCountWindow.min >= 0 && rules.rowCountWindow.max > rules.rowCountWindow.min)) bad('rowCountWindow needs a min and a larger max.');
  const L = rules.licence;
  if (!L || typeof L.licenseId !== 'string' || typeof L.name !== 'string' || !/^https:\/\//.test(L.termsLink ?? '') || typeof L.attribution !== 'string' || !(L.descriptionLength > 0) || !/^[0-9a-f]{64}$/.test(L.descriptionSha256 ?? '')) bad('licence needs a licence id, name, terms link, attribution, and the length and SHA-256 of the description.');
  if (!Array.isArray(rules.eligibleCounties) || !rules.eligibleCounties.length || !rules.eligibleCounties.every((c) => /^\d{5}$/.test(c)) || !/^\d{5}$/.test(rules.metroCbsa ?? '')) bad('eligibleCounties must be five-digit county codes and metroCbsa a five-digit code.');
  const name = /^[a-z][a-z0-9_]{1,40}$/;
  if (!Array.isArray(rules.fields) || !rules.fields.length || !rules.fields.every((f) => name.test(f))) bad('fields must be a list of field names.');
  if (rules.fields.includes('*')) bad('a field list never holds *.');
  if (!Array.isArray(rules.neverFields) || !rules.neverFields.length) bad('neverFields must list the fields that are never requested.');
  for (const f of rules.fields) { if (rules.neverFields.includes(f) || NEVER_PATTERN.test(f)) bad(`${f} is a field that is never requested (people, free text, parcel or coordinates).`); }
  if (!Array.isArray(rules.pageFields) || !rules.pageFields.length || !rules.pageFields.every((f) => rules.fields.includes(f)) || !rules.pageFields.includes('project_id')) bad('pageFields must be fields from the list and include project_id.');
  if (!rules.fields.every((f) => ['text', 'number', 'calendar_date'].includes(rules.fieldTypes?.[f]))) bad('fieldTypes must give every field a type of text, number or calendar_date.');
  const P = rules.permits;
  if (!P || !SAFE_VALUE.test(P.permittype ?? '') || !SAFE_VALUE.test(P.classMapped ?? '') || !Array.isArray(P.workClasses) || !P.workClasses.length || !P.workClasses.every((w) => SAFE_VALUE.test(w))) bad('permits needs a permit type, a mapped class and work classes.');
  if (!(Number.isInteger(P.remodelMinSqft) && P.remodelMinSqft >= 0 && Number.isInteger(P.maxShown) && P.maxShown >= 1 && Number.isInteger(P.maxSites) && P.maxSites >= 1)) bad('permits needs remodelMinSqft, maxShown and maxSites as whole numbers.');
  if (!P.classLabels || !Object.entries(P.classLabels).every(([c, l]) => /^[CR]\d{3,4}$/.test(c) && typeof l === 'string' && l.length < 60)) bad('permits.classLabels must map class codes (C105) to short labels.');
  if (!P.statusCodes || !Object.entries(P.statusCodes).every(([k, v]) => SAFE_VALUE.test(k) && /^[A-Z]$/.test(v)) || !P.statusLabels || !Object.keys(P.statusLabels).every((k) => Object.values(P.statusCodes).includes(k))) bad('permits.statusCodes must map the City\'s words to one letter, and statusLabels the letters to words.');
  if (!P.limits || !['maxUnits', 'maxSqft', 'maxValuation'].every((k) => Number.isFinite(P.limits[k]) && P.limits[k] > 0) || !Array.isArray(P.certificate)) bad('permits.limits and permits.certificate are needed.');
  const SN = rules.streetName;
  if (!SN || !(Number.isInteger(SN.maxWords) && SN.maxWords >= 1 && SN.maxWords <= 10) || !['businessWords', 'unitWords', 'roadWords', 'roadTypes'].every((k) => Array.isArray(SN[k]) && SN[k].length && SN[k].every((w) => /^[A-Z#]{1,20}$/.test(w)))) bad('streetName needs maxWords, businessWords, unitWords, roadWords and roadTypes.');
  const S = rules.supply;
  if (!S || !SAFE_VALUE.test(S.workClass ?? '') || !Array.isArray(S.excludeStatuses) || !S.excludeStatuses.every((x) => SAFE_VALUE.test(x)) || !Array.isArray(S.excludeStatusPrefixes) || !S.excludeStatusPrefixes.every((x) => /^[A-Za-z]{3,20}$/.test(x))) bad('supply needs a work class and the statuses it leaves out.');
  if (!(S.maxUnitsPerPermit > 0 && S.maxSqftPerPermit > 0 && Number.isInteger(S.yearsShown) && S.yearsShown >= 1 && S.coverageWarnShare > 0 && S.coverageWarnShare <= 1)) bad('supply needs its caps, yearsShown and coverageWarnShare.');
  if (!S.buckets || typeof S.buckets !== 'object' || !Object.keys(S.buckets).length) bad('supply.buckets are needed.');
  const seen = new Set();
  for (const [k, b] of Object.entries(S.buckets)) {
    if (!/^[a-zA-Z0-9]{2,20}$/.test(k) || !['units', 'sqft'].includes(b?.amount) || typeof b.label !== 'string' || !Array.isArray(b.classes) || !b.classes.length) bad(`supply bucket ${k} needs a label, an amount of units or sqft, and classes.`);
    for (const c of b.classes) { if (!CLASS_STRING.test(c)) bad(`supply bucket ${k} holds a class that is not in the City's form.`); if (seen.has(c)) bad(`the class ${c} is in two buckets.`); seen.add(c); }
  }
  for (const k of ['fullPurpose', 'limited', 'etj']) if (!Array.isArray(S.jurisdictions?.[k]) || !S.jurisdictions[k].every((x) => SAFE_VALUE.test(x))) bad('supply.jurisdictions needs fullPurpose, limited and etj lists.');
  return rules;
}
export const bucketClasses = (rules) => Object.values(rules.supply.buckets).flatMap((b) => b.classes);
const bucketOfClass = (rules) => new Map(Object.entries(rules.supply.buckets).flatMap(([k, b]) => b.classes.map((c) => [c, k])));

// ---- The request grammar ----------------------------------------------------------------------------------------------------------------------------------------
// Every request is a GET to the one host with only the keys $select, $where, $group, $order and $limit. `year` is the first calendar year kept (the clock's year minus permitYears);
// `after` is a whole project id. Nothing else enters a request. requestProblems rebuilds the request from its kind, year and after, and refuses anything that is not that exactly.
export const yearFrom = (rules, now) => Number(ymdOf(now).slice(0, 4)) - rules.permitYears;
const q = (s) => `'${s}'`;
const inList = (xs) => `in(${xs.map(q).join(',')})`;
const permitWhere = (rules, year) => {
  const P = rules.permits;
  const w = `permittype=${q(P.permittype)} AND permit_class_mapped=${q(P.classMapped)} AND calendar_year_issued >= ${year} AND work_class ${inList(P.workClasses)}`;
  return P.remodelMinSqft > 0 ? `${w} AND (work_class != 'Remodel' OR remodel_repair_sqft >= ${P.remodelMinSqft})` : w;
};
const statusClause = (S) => `(status_current IS NULL OR (${[`status_current not ${inList(S.excludeStatuses)}`, ...S.excludeStatusPrefixes.map((x) => `status_current not like ${q(`${x}%`)}`)].join(' AND ')}))`;
const supplyBase = (rules, year) => { const S = rules.supply; return `permittype=${q(rules.permits.permittype)} AND work_class=${q(S.workClass)} AND calendar_year_issued >= ${year} AND permit_class ${inList(bucketClasses(rules))}`; };
const supplyWhere = (rules, year) => { const S = rules.supply; return `${supplyBase(rules, year)} AND (housing_units IS NULL OR housing_units <= ${S.maxUnitsPerPermit}) AND (total_new_add_sqft IS NULL OR total_new_add_sqft <= ${S.maxSqftPerPermit}) AND ${statusClause(S)}`; };
const excludedWhere = (rules, year) => { const S = rules.supply; return `${supplyBase(rules, year)} AND (housing_units > ${S.maxUnitsPerPermit} OR total_new_add_sqft > ${S.maxSqftPerPermit}) AND ${statusClause(S)}`; };
const bpWhere = (rules, year) => `permittype=${q(rules.permits.permittype)} AND calendar_year_issued >= ${year}`;
export const KINDS = Object.freeze(['meta', 'count:all', 'count:permits', 'latest', 'classes', 'page', 'supply', 'excluded', 'zipmix']);
const resource = (rules) => `resource/${rules.datasetId}.json`;
export function buildRequest(rules, kind, { year = null, after = null } = {}) {
  const base = { id: kind === 'page' ? `page:${after}` : kind, kind, year, after, path: resource(rules) };
  switch (kind) {
    case 'meta': return { ...base, path: `api/views/${rules.datasetId}.json`, params: {} };
    case 'count:all': return { ...base, params: { $select: 'count(*)' } };
    case 'count:permits': return { ...base, params: { $select: 'count(*)', $where: permitWhere(rules, year) } };
    case 'latest': return { ...base, params: { $select: 'max(issue_date) as latest' } };
    case 'classes': return { ...base, params: { $select: 'permit_class,count(*) as n', $where: `permittype=${q(rules.permits.permittype)} AND work_class=${q(rules.supply.workClass)} AND calendar_year_issued >= ${year}`, $group: 'permit_class', $limit: '200' } };
    case 'page': return { ...base, params: { $select: rules.pageFields.join(','), $where: `${permitWhere(rules, year)} AND project_id > ${after}`, $order: 'project_id ASC', $limit: String(rules.pageSize) } };
    case 'supply': return { ...base, params: { $select: 'original_zip,calendar_year_issued,permit_class,count(*) as n,sum(housing_units) as u,count(housing_units) as uc,sum(total_new_add_sqft) as s,count(total_new_add_sqft) as sc', $where: supplyWhere(rules, year), $group: 'original_zip,calendar_year_issued,permit_class', $order: 'original_zip,calendar_year_issued,permit_class', $limit: String(rules.supplyLimit) } };
    case 'excluded': return { ...base, params: { $select: 'original_zip,calendar_year_issued,count(*) as n', $where: excludedWhere(rules, year), $group: 'original_zip,calendar_year_issued', $order: 'original_zip,calendar_year_issued', $limit: String(rules.supplyLimit) } };
    case 'zipmix': return { ...base, params: { $select: 'original_zip,jurisdiction,count(*) as n', $where: bpWhere(rules, year), $group: 'original_zip,jurisdiction', $order: 'original_zip,jurisdiction', $limit: String(rules.supplyLimit) } };
    default: throw new Error('That is not a request kind.');
  }
}
export const pageRequest = (rules, year, after) => {
  if (!Number.isInteger(after) || after < 0) throw new Error('A page starts after a whole project id.');
  return buildRequest(rules, 'page', { year, after });
};
// The requests that are a function of the rule file and the year alone: the guards first, then the three grouped data requests. (The pages come after, one per keyset step.)
export const GUARD_KINDS = Object.freeze(['meta', 'count:all', 'count:permits', 'latest', 'classes']);
export const DATA_KINDS = Object.freeze(['supply', 'excluded', 'zipmix']);
export const guardRequests = (rules, year) => GUARD_KINDS.map((k) => buildRequest(rules, k, { year }));
export const dataRequests = (rules, year) => DATA_KINDS.map((k) => buildRequest(rules, k, { year }));
export const requestList = (rules, year) => [...guardRequests(rules, year), ...dataRequests(rules, year)];
export const requestUrl = (rules, req) => {
  const qs = Object.entries(req.params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');   // spaces are written %20; the keys keep their $
  return `${rules.base}/${req.path}${qs ? `?${qs}` : ''}`;
};
// Is a request inside the grammar? Returns a list of problems.
export function requestProblems(rules, req) {
  const out = [];
  if (!KINDS.includes(req?.kind)) return ['the request kind is not one of the fixed forms'];
  for (const k of Object.keys(req.params ?? {})) if (!ALLOWED_PARAM_KEYS.includes(k)) out.push(`the parameter ${k} is not allowed`);
  const year = req.kind === 'meta' || req.kind === 'count:all' || req.kind === 'latest' ? null : req.year;
  if (year !== null && !(Number.isInteger(year) && year >= 1900 && year <= 2100)) out.push('the year is not a whole year');
  if (req.kind === 'page' && !(Number.isInteger(req.after) && req.after >= 0)) out.push('a page starts after a whole project id');
  if (out.length) return out;
  const want = buildRequest(rules, req.kind, { year, after: req.after ?? null });
  if (req.path !== want.path || Object.keys(req.params).length !== Object.keys(want.params).length || Object.entries(want.params).some(([k, v]) => req.params[k] !== v)) out.push('the request is not exactly its fixed form');
  const names = new RegExp(`\\b(?:${rules.neverFields.join('|')})\\b`, 'i');
  for (const v of Object.values(req.params ?? {})) if (NEVER_PATTERN.test(String(v)) || names.test(String(v)) || /\*/.test(String(v).replace(/count\(\*\)/g, ''))) out.push('a parameter names a field that is never requested');
  const select = req.params?.$select;
  if (select !== undefined) {
    for (const part of select.split(',').flatMap((p) => p.split(/\)\s*,/))) {
      const f = part.trim().replace(/ as \w+$/, '').replace(/^(?:sum|max|count)\(/, '').replace(/\)$/, '');
      if (f !== '*' && f !== '' && !rules.fields.includes(f) && !['n', 'u', 's', 'uc', 'sc'].includes(f)) out.push('$select names a field outside the allow-list');
    }
  }
  return out;
}

// ---- Strict parsers --------------------------------------------------------------------------------------------------------------------------------------------
// Socrata sends every number as a string, and a timestamp as 2026-12-08T00:00:00.000 with no zone (UNCONFIRMED for rows: read in the metadata and in aggregate answers only).
export function readIssueDate(v) {
  if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) return null;
  if (typeof v !== 'string') return UNREADABLE;
  const m = /^(\d{4})-(\d{2})-(\d{2})T00:00:00(?:\.000)?$/.exec(v.trim());
  if (!m) return UNREADABLE;
  const s = ymd(m[1], m[2], m[3]);
  return validYmd(s) && s >= '1900-01-01' && s <= '2100-12-31' ? s : UNREADABLE;
}
// A number sent as a string of digits (and one optional decimal part), or a number. Negative, signed, exponent or text is unreadable. Zero is "none" when `zeroIsNone`.
export const numStr = (v, o = {}) => {
  if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) return null;
  if (typeof v === 'number') return num(v, o);
  if (typeof v !== 'string' || !/^\d{1,15}(?:\.\d{1,6})?$/.test(v.trim())) return UNREADABLE;
  return num(Number(v.trim()), o);
};
export const PERMIT_NO = /^\d{4}-\d{6} BP$/;
// A permit number has its own strict shape. It is NOT run through looksPersonal: its ten digits and dash would read as a phone number (test/austin.test.mjs).
export const readPermitNumber = (v) => text(v, PERMIT_NO, { personal: false });
// A class string such as "C- 105 Five or More Family Bldgs" or "C-1000 Commercial Remodel" to its code ("C105", "C1000"): shape-checked; the words after it are never stored.
export const readClassCode = (v) => {
  if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) return null;
  if (typeof v !== 'string') return UNREADABLE;
  const m = /^([CR])- ?(\d{3,4})(?:\s|$)/.exec(v.trim());
  return m ? `${m[1]}${m[2]}` : NOT_ON_LIST;
};
const DIR = /^(N|S|E|W|NE|NW|SE|SW)$/;
const NAME = /^[A-Z0-9][A-Z0-9 /-]{0,39}$/;
// ---- The street reader (Austin's own front door to the shared street reader) ---------------------------------------------------------------------------------------------------
// A Texas road word followed by a number is ONE name: RM, RR and FM with a number, RANCH ROAD, RANCH TO MARKET and FARM TO MARKET (with or without RD or ROAD) with a number. Without
// this the shared reader takes the number after "RM" (room) or after a road word for a unit, and the number is lost. The road word is looked for only at the start of the name (after the
// street number and an optional direction), so "RM 915" after a street type is still a unit. The same function reads a stored address and a deal's typed street, so a stored site and a typed
// street are always read alike. Two spellings of one road (RM 920, RANCH ROAD 920) stay two different names: a missed match is acceptable, a wrong one is not. The forms the shared reader
// already knows (HWY, US, SH, IH, CR, COUNTY ROAD with a number) are left to it.
const ROAD_FORMS = [/^(RANCH TO MARKET|FARM TO MARKET)(?: (RD|ROAD))? (\d{1,4}[A-Z]?)(?= |$)/, /^(RANCH ROAD) (\d{1,4}[A-Z]?)(?= |$)/, /^(RM|RR|FM) (\d{1,4}[A-Z]?)(?= |$)/];
const STREET_TYPES = new Set(SUFFIX_FORMS.flat());
export function joinRoadWords(text) {
  const norm = String(text ?? '').normalize('NFKD').replace(/[^\x20-\x7E]/g, ' ').toUpperCase().replace(/[.,']/g, '').replace(/#/g, ' # ').replace(/;/g, ' ').replace(/\s+/g, ' ').trim();
  const t = norm.split(' ');
  if (!t.length || !(/^\d{1,6}[A-Z]?$/.test(t[0]) || /^\d{1,6}-\d{1,6}$/.test(t[0]))) return norm;
  let i = 1;
  if (t[i] === '1/2') i += 1;
  if (t[i] && Object.hasOwn(DIRECTIONS, t[i]) && t[i + 1]) i += 1;
  const rest = t.slice(i).join(' ');
  for (const re of ROAD_FORMS) {
    const m = re.exec(rest);
    if (m) { const word = m.slice(1, -1).filter(Boolean).join('-').replace(/ /g, '-'); return [...t.slice(0, i), `${word}-${m.at(-1)}`, ...rest.slice(m[0].length).split(' ').filter(Boolean)].join(' '); }
  }
  // RM, RR or FM and a number after a name that is not a street type ("QUILLON RM 920"): the road number is part of the name, not a room. After a street type ("QUILLON ST RM 915") it is a unit.
  for (let j = i + 1; j < t.length - 1; j += 1) {
    if (['RM', 'RR', 'FM'].includes(t[j]) && /^\d{1,4}[A-Z]?$/.test(t[j + 1]) && !STREET_TYPES.has(t[j - 1])) return [...t.slice(0, j), `${t[j]}-${t[j + 1]}`, ...t.slice(j + 2)].join(' ');
  }
  return norm;
}
// The rules are always passed in: there is no fallback that loads austin.json behind a caller's back.
const needRules = (rules) => { if (!rules || typeof rules !== 'object' || !rules.streetName) throw new Error('The Austin rules are needed to read a street.'); return rules; };
// The general safety net: a name made ONLY of road words (RANCH, RD, RM, HIGHWAY ... : `streetName.roadWords`), with no street type or a street type that is itself a road word (`streetName.roadTypes`:
// RD, HWY, LOOP ...), is not a street name on its own. A number the shared reader took for a unit belongs to the name and is joined to it; but a number that follows a unit marker (STE, SUITE, UNIT,
// APT, #, BLDG ...) is a unit and never a road number. With no number the street cannot be read, so it is never a match and a stored row at it is dropped. Ordinary streets whose name is one road
// word and an ordinary type (MARKET ST, STATE ST, TEXAS AVE, LOOP DR) are read as they are. None of this depends on a list of spellings.
export const ROAD_ONLY = 'The street name is only road words.';
export function readStreet(text, rules) {
  const SN = needRules(rules).streetName;
  const joined = joinRoadWords(text);
  const st = parseStreet(joined);
  if (!st.ok) return st;
  const roadType = st.suffix === null || SN.roadTypes.includes(st.suffix);
  if (roadType && st.core.split(' ').every((w) => SN.roadWords.includes(w))) {
    if (!st.unit) return { ok: false, reason: ROAD_ONLY };
    const toks = joined.split(' ');
    const viaMarker = toks.some((t, i) => SN.unitWords.includes(t) && (toks[i + 1] ?? '').replace(/^-/, '') === st.unit);
    if (viaMarker) return { ok: false, reason: ROAD_ONLY };
    return { ...st, core: `${st.core}-${st.unit}`, unit: null };
  }
  return st;
}
// A name that is empty or only a direction is not a street name: never a match, exact or loose.
export const emptyName = (core) => !core || Object.hasOwn(DIRECTIONS, core);
// ONE function decides what a typed street is and which shard holds it. The deal page's load list (src/uow.mjs dealAustinLoads) and the match (permitsFor) both use it, so the shard that is
// loaded is always the shard that is read.
export function streetFor(street, rules) {
  if (!street || !String(street).trim()) return { status: 'no_street' };
  const typed = readStreet(street, rules);
  if (!typed.ok) return { status: typed.reason === NO_NUMBER ? 'no_number' : 'unreadable_street' };
  if (emptyName(typed.core)) return { status: 'unreadable_street' };
  return { status: null, typed, path: permitShardPath(shardName(shardOf(typed.core, rules.shards))) };
}
const STREET_WORDS = new Set([...SUFFIX_FORMS.flat(), ...Object.keys(DIRECTIONS)]);   // a unit that is only a street word means the reader cut the street's own type off
// An address as the City writes it to its parts. The text itself is not stored: only the parts, each of which must fit its own strict pattern. Text that looks like an email address
// or a phone number is unreadable; text with no street number is `no_number`. A range ("100-110") keeps its first number. The street name is held to a guard (a shape, not a proof):
// at most `streetName.maxWords` words, no business word, no unit word left inside it, and (by its pattern) no "&".
export function parseAddress(v, rules = null) {
  if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) return { ok: false, reason: 'blank' };
  if (typeof v !== 'string' || v.length > 100 || looksPersonal(v)) return { ok: false, reason: 'unreadable' };
  const st = readStreet(v, rules);
  if (!st.ok) return { ok: false, reason: st.reason === NO_NUMBER ? 'no_number' : 'unreadable' };
  const SN = needRules(rules).streetName;
  const words = st.core.split(' ');
  const nameOk = NAME.test(st.core) && !emptyName(st.core) && words.length <= SN.maxWords && !words.some((w) => SN.businessWords.includes(w) || SN.unitWords.includes(w));
  const parts = { n: st.number, ns: st.numberSuffix, pre: st.pre, name: st.core, type: st.suffix, post: st.post, unit: st.unit };
  const ok = nameOk && Number.isInteger(parts.n) && parts.n >= 0 && (parts.ns === null || /^(?:[A-Z]|1\/2)$/.test(parts.ns)) && (parts.pre === null || DIR.test(parts.pre)) && (parts.type === null || /^[A-Z]{1,6}$/.test(parts.type))
    && (parts.post === null || DIR.test(parts.post)) && (parts.unit === null || (/^[A-Z0-9-]{1,6}$/.test(parts.unit) && !STREET_WORDS.has(parts.unit)));
  return ok ? { ok: true, parts } : { ok: false, reason: 'unreadable' };
}
const zipOf = (v) => { if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) return null; return typeof v === 'string' && /^\d{5}$/.test(v.trim()) ? v.trim() : typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 100000 ? String(v).padStart(5, '0') : UNREADABLE; };
export const SITE_COLS = Object.freeze(['n', 'ns', 'pre', 'name', 'type', 'post', 'zip']);
export const PERMIT_COLS = Object.freeze(['no', 'issued', 'class', 'work', 'status', 'units', 'newSqft', 'remSqft', 'valuation', 'co', 'unit']);
// A permit row (a plain object of the requested fields; extra keys are never read) to { ok, site, row, ... } or a refusal with its reason: filter, number, date, address.
export function parsePermit(a, rules, { year, today }) {
  const P = rules.permits;
  if (a?.permittype !== P.permittype || a?.permit_class_mapped !== P.classMapped || !P.workClasses.includes(a?.work_class)) return { ok: false, reason: 'filter' };
  const no = readPermitNumber(a.permit_number);
  if (no === null || no === UNREADABLE) return { ok: false, reason: 'number' };
  const issued = readIssueDate(a.issue_date);
  const cy = typeof a.calendar_year_issued === 'number' ? String(a.calendar_year_issued) : a.calendar_year_issued;
  const yr = typeof cy === 'string' && /^\d{4}$/.test(cy.trim()) ? Number(cy.trim()) : null;
  if (issued === null || issued === UNREADABLE || issued > today || yr === null || Number(issued.slice(0, 4)) !== yr) return { ok: false, reason: 'date' };
  if (issued < `${year}-01-01`) return { ok: false, reason: 'window' };
  const ad = parseAddress(a.original_address1, rules);
  if (!ad.ok) return { ok: false, reason: 'address' };
  const zip = zipOf(a.original_zip);
  const L = P.limits;
  const cls = readClassCode(a.permit_class);
  const status = a.status_current === null || a.status_current === undefined || String(a.status_current).trim() === '' ? null : typeof a.status_current === 'string' ? (P.statusCodes[Object.keys(P.statusCodes).find((k) => k.toUpperCase() === a.status_current.trim().replace(/\s+/g, ' ').toUpperCase())] ?? NOT_ON_LIST) : UNREADABLE;
  const row = [no, issued, cls, a.work_class, status, numStr(a.housing_units, { max: L.maxUnits, int: true, zeroIsNone: true }), numStr(a.total_new_add_sqft, { max: L.maxSqft, zeroIsNone: true }), numStr(a.remodel_repair_sqft, { max: L.maxSqft, zeroIsNone: true }),
    numStr(a.total_job_valuation, { max: L.maxValuation, zeroIsNone: true }), closedFrom(a.certificate_of_occupancy, P.certificate), ad.parts.unit];
  return { ok: true, site: [ad.parts.n, ad.parts.ns, ad.parts.pre, ad.parts.name, ad.parts.type, ad.parts.post, zip === UNREADABLE ? null : zip], zipUnreadable: zip === UNREADABLE, zipBlank: zip === null, row, core: ad.parts.name };
}

// ---- The shape of a response ------------------------------------------------------------------------------------------------------------------------------------
// Each helper returns { ok: false, problem } with a fixed sentence, never text from the response. The metadata reader reads ONLY whitelisted keys; every other part of the body,
// the block of most frequent values (which holds names) included, is dropped unread and is never returned, stored, printed or logged.
const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
export const TERMS_CHANGED = 'The City\'s terms text changed; read it again. Nothing was requested beyond the metadata.';
export function readMeta(json, rules) {
  if (!isObj(json) || json.error) return { ok: false, problem: 'the metadata was not what was expected' };
  const L = rules.licence;
  if (json.id !== rules.datasetId) return { ok: false, problem: 'the dataset id changed', terms: true };
  const d = json.description;
  if (typeof d !== 'string' || json.licenseId !== L.licenseId || json.license?.name !== L.name || json.license?.termsLink !== L.termsLink || json.attribution !== L.attribution
    || d.length !== L.descriptionLength || createHash('sha256').update(d).digest('hex') !== L.descriptionSha256) return { ok: false, problem: 'the licence or its text changed', terms: true };
  const at = json.rowsUpdatedAt;
  if (!(Number.isInteger(at) && at > 0)) return { ok: false, problem: 'the dataset has no readable last update time' };
  if (!Array.isArray(json.columns)) return { ok: false, problem: 'the metadata lists no columns' };
  const types = {};
  for (const c of json.columns) if (isObj(c) && typeof c.fieldName === 'string' && /^[a-z][a-z0-9_]{0,60}$/.test(c.fieldName) && rules.fields.includes(c.fieldName) && typeof c.dataTypeName === 'string') types[c.fieldName] = c.dataTypeName;
  const wrong = rules.fields.filter((f) => types[f] !== rules.fieldTypes[f]);
  if (wrong.length) return { ok: false, problem: `${wrong.length} requested field(s) are missing or have a type that was not expected` };
  return { ok: true, edited: `${new Date(at * 1000).toISOString().slice(0, 19)}Z` };
}
export function readCount(json) {
  const c = Array.isArray(json) && json.length === 1 && isObj(json[0]) ? json[0].count : null;
  if (typeof c !== 'string' || !/^\d{1,12}$/.test(c)) return { ok: false, problem: 'the count was not what was expected' };
  return { ok: true, count: Number(c) };
}
export function readLatest(json) {
  const v = Array.isArray(json) && json.length === 1 && isObj(json[0]) ? readIssueDate(json[0].latest) : null;
  return v && v !== UNREADABLE ? { ok: true, latest: v } : { ok: false, problem: 'the latest issue date was not what was expected' };
}
// The set of permit classes a grouped answer holds, compared with the classes the rule file counts. A class the City renamed or dropped stops the pull.
export function readClasses(json, rules) {
  if (!Array.isArray(json) || json.length >= 200 || !json.every(isObj)) return { ok: false, problem: 'the list of permit classes was not what was expected' };
  const have = new Set(json.map((r) => r.permit_class).filter((x) => typeof x === 'string'));
  const missing = bucketClasses(rules).filter((c) => !have.has(c));
  return missing.length ? { ok: false, problem: `${missing.length} permit class(es) the supply figures count were not found, so the City may have renamed them` } : { ok: true };
}
// A grouped answer: an array of objects, only `keys` read from each. One as long as its $limit cannot be paged and is refused.
export function readGrouped(json, limit, keys) {
  if (!Array.isArray(json) || !json.every(isObj)) return { ok: false, problem: 'a grouped answer was not what was expected' };
  if (json.length >= limit) return { ok: false, problem: 'a grouped answer was as long as its limit, so it may be cut short' };
  return { ok: true, rows: json.map((r) => Object.fromEntries(keys.map((k) => [k, Object.hasOwn(r, k) ? r[k] : null]))) };
}
export const SUPPLY_KEYS = Object.freeze(['original_zip', 'calendar_year_issued', 'permit_class', 'n', 'u', 'uc', 's', 'sc']);
export const EXCLUDED_KEYS = Object.freeze(['original_zip', 'calendar_year_issued', 'n']);
export const ZIPMIX_KEYS = Object.freeze(['original_zip', 'jurisdiction', 'n']);
// One page of permit rows: only the requested fields are copied out, so nothing else a row carries survives. The project ids must be whole numbers, strictly rising, and unique.
export function readPage(json, rules, afterId = 0) {
  if (!Array.isArray(json) || !json.every(isObj)) return { ok: false, problem: 'the page was not what was expected' };
  const out = [];
  let last = afterId;
  for (const r of json) {
    const id = typeof r.project_id === 'string' && /^\d{1,12}$/.test(r.project_id) ? Number(r.project_id) : null;
    if (!(id > 0) || id <= last) return { ok: false, problem: 'a row has a project id that is not a whole number, or repeats, or is out of order' };
    last = id;
    out.push(Object.fromEntries(rules.pageFields.map((f) => [f, Object.hasOwn(r, f) ? r[f] : null])));
  }
  return { ok: true, rows: out, more: json.length >= rules.pageSize, lastId: out.length ? last : null };
}

// ===== Part 2: what is stored, and the local match ==========================================================================================================
export const PREFIX = 'place/austin';
export const STATE_PATH = `${PREFIX}/state.json`;
export const permitShardPath = (shard) => `${PREFIX}/permits/${shard}.json`;
export const supplyPath = (prefix3) => `${PREFIX}/supply/${prefix3}.json`;
// The keys a stored document may hold (a test checks every key of every document against these).
export const DOC_KEYS = Object.freeze({
  permits: ['schema', 'kind', 'pullId', 'pulledOn', 'dataEdited', 'siteCols', 'cols', 'sites'],
  supply: ['schema', 'kind', 'pullId', 'pulledOn', 'dataEdited', 'zips'],
  state: ['schema', 'kind', 'pullId', 'pulledOn', 'complete', 'parts', 'dataEdited', 'latestIssue', 'fromYear', 'counts', 'zips', 'supplyPrefixes', 'bytes', 'documents'],
});
export const FIGURE_COUNT_BAD = 'a count of permits with a figure from the City did not fit its group, so nothing was stored';
export const FIGURE_COUNT_MISSING = 'the City\'s answer did not say how many permits carried a figure, so nothing was stored';
// The number of permits of a group (of n) that carry a figure, from the City's count of non-null values and the group's sum (null when no row has a value). Returns a whole number, 'missing'
// (no count was given: only a sum of null can then be read, as "no permit has a figure") or 'bad' (not a whole number, over n, 0 with a sum, or above 0 with no sum).
const figureCount = (c, sum, n) => {
  if (c === null || c === undefined || (typeof c === 'string' && c.trim() === '')) return 'missing';
  const k = toInt(c);
  if (k === null || k > n || (k === 0 && sum !== null) || (k > 0 && sum === null)) return 'bad';
  return k;
};
const toInt = (v) => (typeof v === 'string' && /^\d{1,12}$/.test(v.trim()) ? Number(v.trim()) : typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);
const siteKey = (s) => s.slice(0, 7).join('|');

// buildDocuments({ permits, supply, excluded, zipmix, rules, pullId, now, edited, latest, previous }) -> { ok: true, docs, counts, bytes } or { ok: false, problems, counts }.
//   permits: the permit rows (from the service or a file); filtered here again, whatever the source: only the asked-for type, mapped class and work classes, and only permits
//   issued from the first year kept to today. supply, excluded, zipmix: the grouped answers (or null when that part is not loaded). Each part is optional but one is needed.
//   Whole replace: every permit shard is written (empty ones too), each carrying the pull id. A parse reason that takes more than maxDropShare percent of its rows refuses the build.
export function buildDocuments({ permits = null, supply = null, excluded = null, zipmix = null, rules, pullId, now, edited = null, latest = null, previous = null }) {
  const year = yearFrom(rules, now), today = ymdOf(now);
  const counts = { permitsRead: permits?.length ?? 0, permitsStored: 0, permitsDropped: { filter: 0, number: 0, date: 0, address: 0, window: 0, duplicate: 0 }, sites: 0, zipBlank: 0, zipUnreadable: 0,
    notOnList: { class: 0, classLabel: 0, status: 0, certificate: 0 }, supplyGroupsRead: supply?.length ?? 0, supplyCells: 0, supplyDropped: { zip: 0, number: 0, year: 0, class: 0 }, excludedRead: excluded?.length ?? 0, excludedDropped: 0,
    zipmixRead: zipmix?.length ?? 0, zipmixDropped: 0, zips: 0, otherJurisdiction: 0, reconcile: null };
  const parts = { permits: Array.isArray(permits), supply: Array.isArray(supply) && Array.isArray(excluded) && Array.isArray(zipmix) };
  if (!parts.permits && !parts.supply) return { ok: false, problems: ['neither the permits nor the supply figures were given'], counts };
  const head = docHead({ pullId, now });
  const docs = {};
  // -- permits --
  const sitesByShard = new Map();
  if (parts.permits) {
    const ordered = permits.map((a, i) => [a, i]).sort((x, y) => { const p = toInt(x[0]?.project_id), r = toInt(y[0]?.project_id); return p !== null && r !== null && p !== r ? p - r : x[1] - y[1]; }).map((x) => x[0]);
    const seen = new Set(), sites = new Map();
    for (const a of ordered) {
      const p = parsePermit(a, rules, { year, today });
      if (!p.ok) { counts.permitsDropped[p.reason] += 1; continue; }
      if (seen.has(p.row[0])) { counts.permitsDropped.duplicate += 1; continue; }
      seen.add(p.row[0]);
      if (p.row[2] === NOT_ON_LIST) counts.notOnList.class += 1;
      else if (typeof p.row[2] === 'string' && p.row[2] !== UNREADABLE && !Object.hasOwn(rules.permits.classLabels, p.row[2])) counts.notOnList.classLabel += 1;
      if (p.row[4] === NOT_ON_LIST) counts.notOnList.status += 1;
      if (p.row[9] === NOT_ON_LIST) counts.notOnList.certificate += 1;
      if (p.zipBlank) counts.zipBlank += 1;
      if (p.zipUnreadable) counts.zipUnreadable += 1;
      const k = siteKey(p.site);
      if (!sites.has(k)) sites.set(k, { site: p.site, rows: [], core: p.core });
      sites.get(k).rows.push(p.row);
      counts.permitsStored += 1;
    }
    counts.sites = sites.size;
    for (const reason of ['filter', 'number', 'date', 'address']) {
      const problem = dropShareProblem({ dropped: counts.permitsDropped[reason], read: counts.permitsRead, noun: 'permits', reason: { filter: 'type or class', number: 'permit number', date: 'date', address: 'address' }[reason], max: rules.maxDropShare });
      if (problem) return { ok: false, problems: [problem], counts };
    }
    if (!counts.permitsStored) return { ok: false, problems: ['no permit was stored'], counts };
    if (previous?.counts?.permitsStored > 0 && counts.permitsStored < previous.counts.permitsStored * (1 - rules.maxRowDropPercent / 100)) return { ok: false, problems: [`the permit table shrank from ${previous.counts.permitsStored} to ${counts.permitsStored}`], counts };
    for (let i = 0; i < rules.shards; i += 1) sitesByShard.set(shardName(i), []);
    for (const e of [...sites.values()].sort((a, b) => (siteKey(a.site) < siteKey(b.site) ? -1 : 1))) {
      const shard = shardName(shardOf(e.core, rules.shards));
      sitesByShard.get(shard).push([...e.site, e.rows.sort((a, b) => (a[1] < b[1] ? 1 : a[1] > b[1] ? -1 : a[0] < b[0] ? -1 : 1))]);
    }
    for (const [shard, list] of sitesByShard) docs[permitShardPath(shard)] = { ...head, kind: 'austin-permits', dataEdited: edited, siteCols: SITE_COLS, cols: PERMIT_COLS, sites: list };
  }
  // -- supply --
  let zipList = [], prefixes = [];
  if (parts.supply) {
    const bucketOf = bucketOfClass(rules);
    const per = new Map();
    const entry = (zip) => { if (!per.has(zip)) per.set(zip, { cells: new Map(), bp: 0, mix: [0, 0, 0, 0], ex: new Map() }); return per.get(zip); };
    const lastYear = Number(today.slice(0, 4));
    const reasonOf = (zip, y) => (zip === null || zip === UNREADABLE ? 'zip' : y === null || y < year || y > lastYear ? 'year' : null);
    // A grouped answer that repeats a group, or an answer that is empty while the ZIP list is not, or a unit sum that is not a whole number, is not trusted: refused, nothing stored.
    const nz = (v) => { const z = zipOf(v); return z === null || z === UNREADABLE ? String(v) : z; };
    const repeated = (list, keyOf) => { const seen = new Set(); for (const g of list) { const k = keyOf(g); if (seen.has(k)) return true; seen.add(k); } return false; };
    if (repeated(supply, (g) => `${nz(g.original_zip)}|${Number(g.calendar_year_issued)}|${g.permit_class}`) || repeated(excluded, (g) => `${nz(g.original_zip)}|${Number(g.calendar_year_issued)}`) || repeated(zipmix, (g) => `${nz(g.original_zip)}|${String(g.jurisdiction ?? '').trim().replace(/\s+/g, ' ').toUpperCase()}`)) return { ok: false, problems: ['a grouped answer from the City repeated a group, so nothing was stored'], counts };
    if (supply.length === 0 && zipmix.length > 0) return { ok: false, problems: ['the City\'s answer for new permits was empty although its list of ZIP codes was not, so nothing was stored'], counts };
    if (supply.some((g) => g.u !== null && g.u !== undefined && String(g.u).trim() !== '' && !(numStr(g.u, { max: 1e8 }) === UNREADABLE || Number.isInteger(numStr(g.u, { max: 1e8 }))))) return { ok: false, problems: ['a sum of housing units from the City was not a whole number, so nothing was stored'], counts };
    for (const g of supply) {
      const zip = zipOf(g.original_zip), y = /^\d{4}$/.test(String(g.calendar_year_issued ?? '')) ? Number(g.calendar_year_issued) : null, bucket = bucketOf.get(g.permit_class);
      const n = toInt(g.n), u = numStr(g.u, { max: 1e8 }), s = numStr(g.s, { max: 1e11 });
      if (zip === null || zip === UNREADABLE) { counts.supplyDropped.zip += 1; continue; }
      if (reasonOf(zip, y)) { counts.supplyDropped.year += 1; continue; }
      if (!bucket) { counts.supplyDropped.class += 1; continue; }
      if (n === null || u === UNREADABLE || s === UNREADABLE) { counts.supplyDropped.number += 1; continue; }
      const cells = entry(zip).cells, key = `${y}|${bucket}`;
      // A group's sum being non-null never says its figures are complete: the City's own count of the rows that carry a figure does (count(column) counts only rows with a value).
      const units = rules.supply.buckets[bucket].amount === 'units';
      const amount = units ? u : s;
      const withFigure = figureCount(units ? g.uc : g.sc, amount, n);
      if (withFigure === 'bad') return { ok: false, problems: [FIGURE_COUNT_BAD], counts };
      if (withFigure === 'missing' && amount !== null) return { ok: false, problems: [FIGURE_COUNT_MISSING], counts };
      const other = figureCount(units ? g.sc : g.uc, units ? s : u, n);
      if (other === 'bad') return { ok: false, problems: [FIGURE_COUNT_BAD], counts };
      const cell = cells.get(key) ?? cells.set(key, [y, bucket, 0, 0, 0]).get(key);   // [year, bucket, permits, amount, permits in the group with no figure]
      cell[2] += n;
      cell[3] += amount ?? 0;
      cell[4] += n - (withFigure === 'missing' ? 0 : withFigure);   // the count missing and the sum null: every permit of the group has no figure
    }
    for (const reason of ['number', 'year', 'class']) {
      const problem = dropShareProblem({ dropped: counts.supplyDropped[reason], read: counts.supplyGroupsRead, noun: 'supply groups', reason: reason === 'class' ? 'permit class' : reason, max: rules.maxDropShare });
      if (problem) return { ok: false, problems: [problem], counts };
    }
    for (const g of excluded) {
      const zip = zipOf(g.original_zip), y = /^\d{4}$/.test(String(g.calendar_year_issued ?? '')) ? Number(g.calendar_year_issued) : null, n = toInt(g.n);
      if (zip === null || zip === UNREADABLE || y === null || y < year || y > lastYear || n === null) { counts.excludedDropped += 1; continue; }
      const m = entry(zip).ex; m.set(y, (m.get(y) ?? 0) + n);
    }
    const J = rules.supply.jurisdictions;
    for (const g of zipmix) {
      const zip = zipOf(g.original_zip), n = toInt(g.n);
      if (zip === null || zip === UNREADABLE || n === null) { counts.zipmixDropped += 1; continue; }
      const e = entry(zip), j = typeof g.jurisdiction === 'string' ? g.jurisdiction.trim().replace(/\s+/g, ' ').toUpperCase() : null;
      const slot = j && J.fullPurpose.includes(j) ? 0 : j && J.limited.includes(j) ? 1 : j && J.etj.includes(j) ? 2 : 3;
      if (slot === 3) counts.otherJurisdiction += n;
      e.bp += n; e.mix[slot] += n;
    }
    counts.supplyCells = [...per.values()].reduce((s, e) => s + e.cells.size, 0);
    if (counts.supplyGroupsRead > 0 && counts.supplyCells === 0) return { ok: false, problems: ['no supply cell was stored'], counts };
    zipList = [...per.keys()].sort();
    counts.zips = zipList.length;
    prefixes = [...new Set(zipList.map((z) => z.slice(0, 3)))].sort();
    for (const p of prefixes) {
      const zips = {};
      for (const z of zipList.filter((x) => x.startsWith(p))) {
        const e = per.get(z);
        zips[z] = { c: [...e.cells.values()].sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : 1)), bp: e.bp, mix: e.mix, ex: [...e.ex.entries()].sort((a, b) => a[0] - b[0]) };
      }
      docs[supplyPath(p)] = { ...head, kind: 'austin-supply', dataEdited: edited, zips };
    }
  }
  if (parts.permits && parts.supply) {
    const inPermits = [...sitesByShard.values()].flat().flatMap((s) => s[7]).filter((r) => ['C104', 'C105', 'C106'].includes(r[2]) && r[3] === rules.supply.workClass).length;
    const inSupply = Object.values(docs).filter((d) => d.kind === 'austin-supply').flatMap((d) => Object.values(d.zips)).flatMap((z) => z.c).filter((c) => c[1] === 'housing3').reduce((s, c) => s + c[2], 0);
    counts.reconcile = { permitRowsNewMultifamily: inPermits, supplyPermitsHousing3: inSupply };
  }
  const state = { ...head, kind: 'austin-state', complete: true, parts, dataEdited: edited, latestIssue: latest, fromYear: year, counts, zips: zipList, supplyPrefixes: prefixes, bytes: 0, documents: Object.keys(docs).length + 1 };
  const sealed = sealBytes(docs, state, rules.maxStoredBytes);
  if (!sealed.ok) return { ok: false, problems: [`${sealed.problem}; if this is a first pull, raise maxStoredBytes in austin.json or set permits.remodelMinSqft above 0`], counts: { ...counts, wouldStoreBytes: sealed.bytes } };
  docs[STATE_PATH] = state;
  return { ok: true, docs, counts, bytes: state.bytes };
}

// ---- The local match --------------------------------------------------------------------------------------------------------------------------------------------
export const decodeSite = (s) => Object.fromEntries(SITE_COLS.map((c, i) => [c, s[i]]));
export const decodePermit = (row) => Object.fromEntries(PERMIT_COLS.map((c, i) => [c, row[i]]));
const siteStreet = (s) => ({ ok: true, number: s[0], numberSuffix: s[1], rangeEnd: null, pre: s[2], core: s[3], suffix: s[4], post: s[5], unit: null });
// Is the deal an Austin deal? By county (Travis, Williamson, Hays); with no county, by the Austin metro. The city text is never used. A county that is not on the list is not applicable,
// even if the metro is Austin's (Bastrop and Caldwell lie in it).
export function austinEligibility({ county = null, metro = null } = {}, rules) {
  const c = typeof county === 'string' ? county.trim() : '';
  if (c) return rules.eligibleCounties.includes(c) ? { eligible: true, by: 'county', reason: null } : { eligible: false, by: null, reason: 'not_applicable' };
  return String(metro ?? '') === rules.metroCbsa ? { eligible: true, by: 'metro', reason: null } : { eligible: false, by: null, reason: 'no_county' };
}
export const zipOfDeal = (zip) => { const m = /^(\d{5})(?:-?\d{4})?$/.exec(String(zip ?? '').trim()); return m ? m[1] : null; };

// austinFor({ county, metro, street, zip }, read, rules, { now }) -> null when no Austin tables are stored at all (or the deal is eligible but the state is missing); else
// { eligible, status, ... }. Takes only plain text from the deal, and reads stored documents through `read(path)`. It never picks among several, and never matches on a nearby
// number or a similar name.
export function austinFor({ county = null, metro = null, street = null, zip = null } = {}, read, rules, { now = null } = {}) {
  const el = austinEligibility({ county, metro }, rules);
  if (!el.eligible) return { loaded: false, eligible: false, status: el.reason };
  const state = read(STATE_PATH);
  if (!state || typeof state !== 'object' || state.complete !== true || !isObj(state.parts)) return null;
  if (!(Number.isInteger(state.fromYear) && /^\d{4}-\d{2}-\d{2}$/.test(String(state.pulledOn)) && Array.isArray(state.zips) && typeof state.pullId === 'string' && ['permits', 'supply'].every((k) => typeof state.parts[k] === 'boolean'))) throw new Error('the Austin state record is damaged');
  const out = { loaded: true, eligible: true, by: el.by, state, stale: false, refreshing: false, permits: { status: null, sites: [], hidden: 0, otherZip: 0, notes: [] }, supply: null };
  if (now && state.pulledOn) out.stale = (Date.parse(`${ymdOf(now)}T00:00:00Z`) - Date.parse(`${state.pulledOn}T00:00:00Z`)) / 86400000 > rules.staleDays;
  const doc = (path) => { const d = read(path); if (d && typeof d === 'object' && d.pullId !== state.pullId) { out.refreshing = true; return null; } return d && typeof d === 'object' ? d : null; };
  const dealZip = zipOfDeal(zip);
  out.permits = permitsFor({ street, dealZip }, doc, state, rules, out);
  out.supply = supplyFor({ zip: dealZip }, doc, state, rules, out);
  return out;
}
function permitsFor({ street, dealZip }, doc, state, rules, out) {
  const res = { status: null, sites: [], hidden: 0, otherZip: 0, notes: [], looseAlso: 0, dealZip };
  if (!state.parts.permits) { res.status = 'not_loaded'; return res; }
  const sf = streetFor(street, rules);
  if (sf.status) { res.status = sf.status; return res; }
  const typed = sf.typed;
  const d = doc(sf.path);
  if (!d && out.refreshing) { res.status = 'refreshing'; return res; }
  if (!d || !Array.isArray(d.sites)) throw new Error('an Austin permit shard is missing or damaged');   // every shard is written on every pull, so an absent one is damage, not no match
  const found = [];
  for (const s of d.sites) {
    if (emptyName(s[3])) continue;
    const tier = compareParsed(typed, siteStreet(s));
    if (!tier) continue;
    if (dealZip && s[6] && s[6] !== dealZip) { res.otherZip += s[7].length; continue; }
    found.push({ s, tier: dealZip && !s[6] ? 'loose' : tier });
  }
  if (!dealZip) res.notes.push('no_deal_zip');
  if (typed.unit) res.notes.push('unit_listed');
  const exact = found.filter((f) => f.tier === 'exact'), loose = found.filter((f) => f.tier === 'loose');
  const chosen = exact.length ? exact : loose;
  if (!chosen.length) { res.status = 'no_match'; return res; }
  const P = rules.permits;
  res.sites = chosen.slice(0, P.maxSites).map((f) => {
    const all = f.s[7].map(decodePermit);
    const byWork = {};
    for (const p of all) byWork[p.work] = (byWork[p.work] ?? 0) + 1;
    return { site: decodeSite(f.s), tier: f.tier, permits: all.slice(0, P.maxShown), total: all.length, more: Math.max(0, all.length - P.maxShown), byWork };
  });
  res.hidden = Math.max(0, chosen.length - P.maxSites);
  res.looseAlso = exact.length ? loose.length : 0;
  res.status = chosen.length === 1 && chosen[0].tier === 'exact' ? 'one' : 'several';   // a single doubtful (loose) match is listed as "may match", never shown as the deal's own
  return res;
}
// The supply figures for the deal's ZIP: years newest first, each with the permits and the amount per bucket (a missing cell is a real zero), totals since the first year kept, the
// jurisdiction mix of the City's building permits there, and the implausible permits left out. Plain data; the words are the web's.
export function supplyFor({ zip }, doc, state, rules, out = {}) {
  const S = rules.supply;
  if (!state.parts.supply) return { status: 'not_loaded' };
  if (!zip) return { status: 'no_zip' };
  const p3 = zip.slice(0, 3);
  if (!state.zips.includes(zip)) return { status: 'zip_absent', zip };
  const d = doc(supplyPath(p3));
  if (!d) return { status: out.refreshing ? 'refreshing' : 'missing', zip };
  const e = d.zips?.[zip];
  if (!e || !Array.isArray(e.c) || !Array.isArray(e.ex) || !Array.isArray(e.mix)) return { status: 'missing', zip };
  const keys = Object.keys(S.buckets);
  const top = Number((state.latestIssue ?? state.pulledOn).slice(0, 4));
  const years = [];
  for (let y = top; y > top - S.yearsShown && y >= state.fromYear; y -= 1) {
    const cells = Object.fromEntries(keys.map((k) => [k, { permits: 0, amount: 0, noFigure: 0 }]));
    for (const c of e.c) if (c[0] === y && cells[c[1]]) { cells[c[1]].permits += c[2]; cells[c[1]].amount += c[3]; cells[c[1]].noFigure += c[4] ?? 0; }
    years.push({ year: y, partYear: y === top && !!state.latestIssue && state.latestIssue < `${y}-12-31`, cells, excluded: (e.ex.find((x) => x[0] === y) ?? [y, 0])[1] });
  }
  const totals = Object.fromEntries(keys.map((k) => [k, { permits: 0, amount: 0, noFigure: 0 }]));
  for (const c of e.c) if (totals[c[1]]) { totals[c[1]].permits += c[2]; totals[c[1]].amount += c[3]; totals[c[1]].noFigure += c[4] ?? 0; }
  const commercialKeys = keys.filter((k) => S.buckets[k].amount === 'sqft');
  const total = e.mix.reduce((a, b) => a + b, 0);
  const share = total > 0 ? (e.mix[0] + e.mix[1]) / total : null;
  return { status: 'ok', zip, years, totals, commercialSqft: commercialKeys.reduce((s, k) => s + totals[k].amount, 0), commercialNoFigure: commercialKeys.reduce((s, k) => s + totals[k].noFigure, 0), excludedShown: years.reduce((s, y) => s + y.excluded, 0), mix: e.mix, bp: e.bp, share, lowShare: share !== null && share < S.coverageWarnShare, sharePercent: share === null ? null : Math.round(share * 100) };
}
