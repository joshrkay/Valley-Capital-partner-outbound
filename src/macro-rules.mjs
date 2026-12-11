// The macro layer's rules and store (docs/macro-layer.md). Split out of src/macro.mjs, which re-exports everything here.
//   1. macro-series.json, validated: which national indicators are kept, each one's source, cadence, staleness limit, wording and
//      whether it may go in a message. A proprietary source (Trepp, CRED iQ, Moody's, MBA) can never carry a fetch adapter.
//   2. One store, market-evidence/macro.json in the private data folder, with two ways in: a principal's hand import (here) and the
//      public-endpoint sync (src/sources/macro.mjs). Both go through normalizeObservation, so the same bounds hold for both.
// Pure code: no network, no model. A value outside its plausibility bounds is refused, never clipped.
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { readJson, writeJson } from './store.mjs';
import { REPO } from './paths.mjs';
import { SECTORS } from './sourcing.mjs';
import { parseCsvRows } from './csv.mjs';

export const MACRO_REL = 'market-evidence/macro.json';
export const MACRO_UNITS = Object.freeze(['percent', 'points', 'net_percent', 'count', 'usd_bn']);
export const MACRO_CADENCES = Object.freeze(['daily', 'monthly', 'quarterly', 'annual']);
export const MACRO_GROUPS = Object.freeze(['rates', 'bank_stress', 'credit_conditions', 'maturity_wall']);
export const MACRO_USES = Object.freeze(['outreach_safe', 'internal_only']);
export const MACRO_ADAPTERS = Object.freeze(['treasury', 'nyfed', 'fdic', 'fed_chargeoff', 'fred']);
export const POINT_TOKENS = Object.freeze(['value', 'abs', 'signWord', 'date', 'source', 'vs3', 'vs12']);
const LENS_FIELDS = Object.freeze(['value', 'change3', 'change12']);
const LENS_OPS = Object.freeze(['gt', 'gte', 'lt', 'lte']);
const MAX_IMPORT_ROWS = 2000;
const DAY_MS = 86400000;

const YMD = /^\d{4}-\d{2}-\d{2}$/;
export const isYmd = (x) => {
  if (typeof x !== 'string' || !YMD.test(x)) return false;
  const t = Date.parse(`${x}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === x;
};
export const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
const isPlain = (x, max) => typeof x === 'string' && x.trim() === x && x.length > 0 && x.length <= max && !/[\u0000-\u001f\u007f]/.test(x);
const isHttps = (x) => { try { return new URL(x).protocol === 'https:' && x.length <= 500; } catch { return false; } };
const sameText = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
const tokensOf = (template) => [...String(template).matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]);

// ---- 1. The rules file ---------------------------------------------------------------------------------------------------------

// Throws on the first thing wrong, naming it. A rules file that would let a proprietary number be fetched, or be marked safe for a
// message, is refused here, so no later code has to remember the rule.
export function validateMacroSeries(rules) {
  const fail = (why) => { throw new Error(`macro-series.json: ${why}`); };
  if (!rules || rules.schema !== 1) fail('schema must be 1.');
  if (!rules.sources || typeof rules.sources !== 'object' || !Array.isArray(rules.series) || !rules.series.length) fail('sources and a non-empty series list are required.');
  for (const [id, s] of Object.entries(rules.sources)) {
    if (!['fetch', 'hand_import'].includes(s.access)) fail(`source ${id}: access must be fetch or hand_import.`);
    if (typeof s.proprietary !== 'boolean') fail(`source ${id}: proprietary must be true or false.`);
    if (s.proprietary && s.access !== 'hand_import') fail(`source ${id} is proprietary, so it can only be hand-imported with a citation; it may not be fetched.`);
    if (s.proprietary && !(Array.isArray(s.publishers) && s.publishers.length && s.publishers.every((p) => isPlain(p, 80)))) fail(`source ${id}: a proprietary source lists its publishers.`);
    if (!s.proprietary && !isPlain(s.publisher, 80)) fail(`source ${id}: publisher is required.`);
    if (s.access === 'fetch' && !(isHttps(s.endpoint) && isHttps(s.page) && Array.isArray(s.hosts) && s.hosts.includes(new URL(s.endpoint).host))) fail(`source ${id}: a fetched source needs an https endpoint, a public page to cite, and hosts naming the endpoint's host.`);
  }
  const ids = new Set();
  for (const d of rules.series) {
    const at = `series ${d?.id}`;
    if (!/^[a-z0-9][a-z0-9_]{1,59}$/.test(String(d?.id ?? ''))) fail(`${at}: id must be lowercase letters, digits and underscores.`);
    if (ids.has(d.id)) fail(`${at}: listed twice.`);
    ids.add(d.id);
    const source = rules.sources[d.source];
    if (!source) fail(`${at}: unknown source "${d.source}".`);
    if (!isPlain(d.label, 200) || !MACRO_GROUPS.includes(d.group) || !MACRO_UNITS.includes(d.unit) || !MACRO_CADENCES.includes(d.cadence) || !MACRO_USES.includes(d.use)) fail(`${at}: label, group, unit, cadence and use are required and must be known values.`);
    if (!(Number.isInteger(d.decimals) && d.decimals >= 0 && d.decimals <= 4)) fail(`${at}: decimals must be 0 to 4.`);
    if (!(Number.isInteger(d.staleDays) && d.staleDays > 0)) fail(`${at}: staleDays must be a positive whole number.`);
    if (!(Array.isArray(d.bounds) && d.bounds.length === 2 && d.bounds.every(Number.isFinite) && d.bounds[0] < d.bounds[1])) fail(`${at}: bounds must be [low, high].`);
    if (!(Array.isArray(d.sectors) && d.sectors.length && d.sectors.every((s) => s === 'all' || SECTORS.includes(s)))) fail(`${at}: sectors must be "all" or buy-box sectors.`);
    if (source.proprietary && d.fetch) fail(`${at}: its source is proprietary, so it may only be hand-imported with a citation. Remove the fetch block.`);
    if (source.proprietary && d.use !== 'internal_only') fail(`${at}: a proprietary figure is internal_only until its licence is read.`);
    if (d.fetch) {
      const adapter = rules.sources[d.fetch.adapter];
      if (!MACRO_ADAPTERS.includes(d.fetch.adapter) || !adapter || adapter.access !== 'fetch') fail(`${at}: fetch.adapter must be one of ${MACRO_ADAPTERS.join(', ')} and a source marked fetch.`);
    }
    if (d.point != null) {
      const used = tokensOf(d.point);
      const unknown = used.filter((t) => !POINT_TOKENS.includes(t));
      if (unknown.length) fail(`${at}: unknown token {${unknown[0]}} in its wording.`);
      if (!(used.includes('value') || used.includes('abs')) || !used.includes('date') || !used.includes('source')) fail(`${at}: its wording must carry the figure, {date} and {source}.`);
      if (used.includes('signWord') && !d.signWords) fail(`${at}: {signWord} needs signWords.`);
    }
  }
  for (const [sector, list] of Object.entries(rules.sectorLens ?? {})) {
    if (sector === '_note') continue;
    if (sector !== 'all' && !SECTORS.includes(sector)) fail(`sectorLens: unknown sector "${sector}".`);
    for (const r of list) {
      const at = `sectorLens ${sector}/${r?.id}`;
      if (!isPlain(r?.id, 60) || !MACRO_USES.includes(r.use) || !isPlain(r.text, 1200)) fail(`${at}: id, use and text are required.`);
      if (!(Array.isArray(r.uses) && r.uses.length && r.uses.every((u) => ids.has(u)))) fail(`${at}: uses must name known series.`);
      for (const t of tokensOf(r.text)) {
        const [sid, field, extra] = t.split('.');
        if (extra !== undefined || !r.uses.includes(sid) || !POINT_TOKENS.includes(field)) fail(`${at}: token {${t}} must be {series.field} for a series in uses.`);
      }
      if (r.when && !(r.uses.includes(r.when.series) && LENS_FIELDS.includes(r.when.field) && LENS_OPS.includes(r.when.op) && Number.isFinite(r.when.threshold))) fail(`${at}: when needs a series from uses, a field (${LENS_FIELDS.join(', ')}), an op (${LENS_OPS.join(', ')}) and a threshold.`);
    }
  }
  return rules;
}

export const loadMacroSeries = (root = REPO) => validateMacroSeries(JSON.parse(readFileSync(join(root, 'macro-series.json'), 'utf8')));

export const seriesDef = (rules, id) => rules.series.find((d) => d.id === id) ?? null;
export const isProprietary = (rules, def) => rules.sources[def.source].proprietary === true;
// The adapter that may fetch a series, or null: a hand-import series, and always null for a proprietary one.
export const fetchAdapterOf = (rules, def) => (isProprietary(rules, def) ? null : def.fetch?.adapter ?? null);

// ---- 2. One observation ------------------------------------------------------------------------------------------------------------

// One figure as it was published. Throws with the row's problem. `via` is 'hand' (a principal read it) or 'fetch' (the sync did).
export function normalizeObservation(raw, { rules, now, via = 'hand' }) {
  const fail = (why) => { throw new Error(`Observation rejected: ${why}`); };
  if (!raw || typeof raw !== 'object') fail('not an object.');
  const def = seriesDef(rules, raw.seriesId);
  if (!def) fail(`"${raw.seriesId}" is not a series in macro-series.json. Known: ${rules.series.map((d) => d.id).join(', ')}.`);
  const source = rules.sources[def.source];
  if (!isYmd(raw.date) || raw.date > now) fail(`${def.id}: date must be the YYYY-MM-DD date the figure is for, not in the future.`);
  if (typeof raw.value !== 'number' || !Number.isFinite(raw.value)) fail(`${def.id}: value must be a number.`);
  if (def.integer && !Number.isInteger(raw.value)) fail(`${def.id}: value must be a whole number.`);
  const [low, high] = def.bounds;
  if (raw.value < low || raw.value > high) fail(`${def.id}: ${raw.value} is outside the plausible range ${low} to ${high} (${def.unit}). Check the unit: a rate is entered as 4.25, not 0.0425.`);
  if (!isHttps(raw.sourceUrl)) fail(`${def.id}: sourceUrl must be the https link the figure was read at.`);
  let publisher = source.publisher;
  if (source.proprietary) {
    if (via !== 'hand') fail(`${def.id} is proprietary: it may only be hand-imported with a citation, never fetched.`);
    publisher = source.publishers.find((p) => sameText(p, raw.publisher));
    if (!publisher) fail(`${def.id}: publisher must be one of ${source.publishers.join(', ')} (the citation).`);
  }
  return { seriesId: def.id, date: raw.date, value: raw.value, sourceUrl: raw.sourceUrl, publisher, via };
}

const CSV_HEADERS = Object.freeze({
  seriesId: ['series', 'series id', 'seriesid', 'id', 'indicator'],
  date: ['date', 'as of', 'period', 'observation date'],
  value: ['value', 'rate', 'figure'],
  sourceUrl: ['source url', 'sourceurl', 'url', 'link', 'source'],
  publisher: ['publisher', 'vendor', 'published by'],
});
const headerKey = (h) => String(h ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// "4.25%", "$875" and "1,250" are the numbers 4.25, 875 and 1250; anything else stays text so the import refuses it by name.
const numberOf = (text) => {
  const cleaned = String(text ?? '').replace(/[$,%\s]/g, '');
  return cleaned !== '' && Number.isFinite(Number(cleaned)) ? Number(cleaned) : String(text ?? '');
};

// A hand-typed sheet (series, date, value, source url, publisher) into records for importMacroObservations.
export function parseMacroCsv(csvText) {
  const rows = parseCsvRows(csvText).filter((r) => r.some((c) => String(c).trim()));
  if (rows.length < 2) return [];
  const headers = rows[0].map(headerKey);
  const cell = (row, name) => { const i = CSV_HEADERS[name].map((a) => headers.indexOf(a)).find((x) => x >= 0); return i === undefined ? '' : String(row[i] ?? '').trim(); };
  return rows.slice(1).map((row) => ({
    seriesId: cell(row, 'seriesId'), date: cell(row, 'date'), value: numberOf(cell(row, 'value')),
    sourceUrl: cell(row, 'sourceUrl'), publisher: cell(row, 'publisher') || null,
  }));
}

// ---- 3. The store ----------------------------------------------------------------------------------------------------------------

export function readMacroStore(dir) {
  const stored = dir ? readJson(join(dir, MACRO_REL), null) : null;
  if (stored !== null && (stored.schema !== 1 || !Array.isArray(stored.observations))) throw new Error('The stored macro file is not in the expected shape. Nothing was read or stored.');
  return stored?.observations ?? [];
}

// Fetched daily figures older than keepDailyDays are thinned to the last of each week: enough for the 3- and 12-month anchors
// (toleranceDays.daily), without a year of every rate. A principal's own imports are never thinned.
function thinDaily(observations, rules) {
  const keepDays = rules.http?.keepDailyDays ?? 14;
  const daily = new Set(rules.series.filter((d) => d.cadence === 'daily').map((d) => d.id));
  const newest = new Map();
  for (const o of observations) if (!newest.has(o.seriesId) || newest.get(o.seriesId) < o.date) newest.set(o.seriesId, o.date);
  const lastOfWeek = new Map();
  const week = (o) => `${o.seriesId}|${Math.floor(Date.parse(`${o.date}T00:00:00Z`) / (7 * DAY_MS))}`;
  const thinnable = (o) => o.via === 'fetch' && daily.has(o.seriesId) && daysBetween(o.date, newest.get(o.seriesId)) > keepDays;
  for (const o of observations.filter(thinnable)) if (!lastOfWeek.has(week(o)) || lastOfWeek.get(week(o)) < o.date) lastOfWeek.set(week(o), o.date);
  return observations.filter((o) => !thinnable(o) || lastOfWeek.get(week(o)) === o.date);
}

// Merges normalized observations into the store. One figure per series and date: a later import of the same date replaces the earlier
// one (a revision), and an import dated before the stored one never does. Returns counts and the revisions, old and new value.
export function mergeObservations({ dir, rules, observations, by, now }) {
  const keyOf = (o) => `${o.seriesId}|${o.date}`;
  const before = new Map(readMacroStore(dir).map((o) => [keyOf(o), o]));
  const byKey = new Map(before);
  for (const o of observations) {
    const prior = byKey.get(keyOf(o));
    if (prior && prior.importedOn > now) continue;
    if (prior && prior.value === o.value && prior.sourceUrl === o.sourceUrl && prior.publisher === o.publisher) continue;
    byKey.set(keyOf(o), { ...o, importedBy: by, importedOn: now });
  }
  // Counted after thinning, so a daily figure the sync reads again and thins again is not reported as new on every run.
  const kept = thinDaily([...byKey.values()], rules).sort((a, b) => a.seriesId.localeCompare(b.seriesId) || a.date.localeCompare(b.date));
  const changed = kept.filter((o) => before.get(keyOf(o)) !== o);
  const added = changed.filter((o) => !before.has(keyOf(o))).length;
  const revised = changed.filter((o) => before.has(keyOf(o)) && before.get(keyOf(o)).value !== o.value).map((o) => ({ seriesId: o.seriesId, date: o.date, from: before.get(keyOf(o)).value, to: o.value }));
  if (changed.length) writeJson(join(dir, MACRO_REL), { schema: 1, observations: kept });
  return { added, updated: changed.length - added, unchanged: observations.length - changed.length, revised, total: kept.length };
}

// The hand import: a principal read each figure at its source and names themselves. Every row is validated before anything is written.
export function importMacroObservations({ dir, records, by, now = new Date().toISOString().slice(0, 10), series: rules = loadMacroSeries() }) {
  if (!isPlain(by, 120)) throw new Error('--by NAME is required: the principal who read these figures at their source.');
  if (!isYmd(now)) throw new Error('now must be YYYY-MM-DD.');
  if (!dir) throw new Error('A private data folder (dir) is required.');
  if (!Array.isArray(records) || !records.length || records.length > MAX_IMPORT_ROWS) throw new Error(`Give between 1 and ${MAX_IMPORT_ROWS} observations.`);
  const incoming = records.map((r, i) => {
    try { return normalizeObservation(r, { rules, now, via: 'hand' }); } catch (err) { throw new Error(`Row ${i + 1}: ${err.message} Nothing was stored.`); }
  });
  return mergeObservations({ dir, rules, observations: incoming, by, now });
}
