// The Census area tables (docs/area.md): plan, fetch, store. Three steps so a unit of work never holds the network: planArea reads the stored state and asks the
// two next-vintage probes; fetchArea only downloads, into memory, and refuses a table that does not look exactly as expected; storeArea writes shards first and
// state.json last. NOTHING here knows about a deal: the request list is a function of area.json and metros.json (src/area.mjs), and this module imports no deal
// module. The Census key is a URL parameter: it rides on every request to api.census.gov (the probes too), and is never logged, stored, put in an error, in the
// run log or in a stored URL (scrubKey wraps every message that leaves a catch).
import { join } from 'node:path';
import { getText, pacer, realSleep } from './http.mjs';
import { startRun, finishRun } from './runlog.mjs';
import { readJson, writeJson } from '../store.mjs';
import { metroArray, NO_METROS, requestList, requestParams, probeList, parseAcsResponse, parseCbpResponse, buildDocuments, scrubKey, scrubDeep, STATE_PATH } from '../area.mjs';

const TABLES = ['acs5', 'cbp'];
const KEY_RE = /^[A-Za-z0-9]{16,64}$/;
const ymd = (iso) => String(iso).slice(0, 10);
// An error that says why, in a sentence that never holds the key. `reason` is the short code the job result carries.
const refusal = (reason, message) => Object.assign(new Error(message), { reason });

// The key from the environment, or a plain refusal that does not echo it. Called before any request.
export function censusKey(env = process.env) {
  const k = env?.CENSUS_API_KEY;
  if (typeof k !== 'string' || !k.trim()) throw refusal('missing_census_key', 'No Census key is set (CENSUS_API_KEY), so nothing was requested.');
  if (!KEY_RE.test(k.trim())) throw refusal('bad_census_key', 'The Census key is not in the form the Census issues (16 to 64 letters and digits), so nothing was requested.');
  return k.trim();
}

// A key handed in as an argument is held to the same test as the one from the environment: nothing is requested with an empty or malformed one.
const assertKey = (key) => censusKey({ CENSUS_API_KEY: key });
const httpOpts = (rules, { fetchImpl, sleep, pace, maxBytes }) => ({ fetchImpl, sleep, userAgent: rules.userAgent, timeoutMs: rules.timeoutMs, retries: rules.retries, allowedHosts: rules.hosts, pace, maxBytes });
// A failure as one plain sentence. Nothing a response or an error carries as text is repeated: not a body, not a message, not a host named in a redirect.
const failure = (e, key) => scrubKey(e?.status ? `HTTP ${Number(e.status) || 0} from ${String(e.url ?? '').split('?')[0]}` : e?.name === 'RedirectRefused' ? 'A redirect was refused, so nothing was read from it' : 'The request failed (a network error)', key);

// ---- 1. Plan --------------------------------------------------------------------------------------------------------------------------------------
// What to do: the stored state against the catalogue's vintages, and the next-vintage probes (a 404 means nothing new; a probe that cannot be read is a
// note, never a failure). `dir` holds area/state.json (a unit of work over LOADS.areaState).
// The stored state is read by the caller (`readAreaState(dir)` inside a unit of work over LOADS.areaState) and handed in, so the probes' network requests never run
// inside a unit of work; `dir` alone also works, for the command line's plain folder.
export const readAreaState = (dir) => readJson(join(dir, STATE_PATH), null);
export async function planArea({ dir = null, state: given, rules, metros, key, fetchImpl = globalThis.fetch, now = new Date(), force = false, sleep = realSleep }) {
  assertKey(key);
  metroArray(metros);   // refused before the probes' first request
  const state = given !== undefined ? given : readAreaState(dir);
  const pace = pacer(rules.minIntervalMs, { sleep });
  const probes = {}, notes = [];
  if (rules.probeNextVintage) {
    for (const p of probeList(rules)) {
      try { await pace(); await getText(p.url.split('?')[0], { key }, { ...httpOpts(rules, { fetchImpl, sleep, pace, maxBytes: 5_000_000 }), retries: 1 }); probes[p.table] = { vintage: p.vintage, available: true }; }
      catch (e) { probes[p.table] = e?.status === 404 ? { vintage: p.vintage, available: false } : { vintage: p.vintage, available: null }; if (e?.status !== 404) notes.push(`The next ${p.table} vintage could not be checked (${failure(e, key)}).`); }
    }
  }
  const tables = TABLES.filter((t) => force || !state?.[t]?.complete || state[t].vintage !== rules[t].vintage);
  for (const t of TABLES) if (probes[t]?.available) notes.push(`A newer ${t} vintage (${probes[t].vintage}) is published; it is not adopted automatically.`);
  return { action: tables.length ? 'pull' : 'quiet', tables, forced: !!force, probes, state, notes, checkedOn: ymd(now.toISOString?.() ?? now) };
}

// ---- 2. Fetch -------------------------------------------------------------------------------------------------------------------------------------
// Network only: no unit of work, nothing stored. All requests of a table run first; one failing stops that table (the other still runs). Returns
// { results: { acs5: parts | null, cbp: parts | null }, requests, failures: { table: sentence } } with every sentence scrubbed of the key.
export async function fetchArea({ plan, rules, metros, key, fetchImpl = globalThis.fetch, sleep = realSleep }) {
  assertKey(key);
  metroArray(metros);
  const pace = pacer(rules.minIntervalMs, { sleep });
  const results = {}, failures = {};
  let requests = 0;
  const all = requestList(rules, metros);
  for (const table of plan.tables) {
    const parts = [];
    try {
      for (const req of all.filter((r) => r.table === table)) {
        await pace();
        requests += 1;
        let text;
        try {
          const r = await getText(`${rules.endpoint}/${req.path}`, { ...requestParams(req), key }, httpOpts(rules, { fetchImpl, sleep, pace, maxBytes: rules.maxBytes }));
          if (r.truncated) throw refusal('too_large', `The response to ${req.id} was larger than the allowed ${rules.maxBytes} bytes, so it was refused.`);
          text = r.text;
        } catch (e) { throw refusal(e?.reason ?? 'request_failed', e?.reason ? scrubKey(e.message, key) : `${req.id}: ${failure(e, key)}`); }   // a refusal of ours has a fixed sentence; anything else is reduced to one
        let json;
        try { json = JSON.parse(text); } catch { throw refusal('not_json', `${req.id}: the response was not JSON (a cut or wrong download), so it was refused.`); }
        const parsed = table === 'acs5' ? parseAcsResponse(json, req, rules) : parseCbpResponse(json, req);
        if (parsed.problems.length) throw refusal('unexpected_shape', `${req.id}: the response was not what was expected (${parsed.problems.join('; ')}), so nothing was stored from this table.`);
        parts.push({ request: req, geos: parsed.geos });
      }
      results[table] = parts;
    } catch (e) { results[table] = null; failures[table] = scrubKey(e?.message ?? 'The table could not be read.', key); }
  }
  return { results, requests, failures };
}

// ---- 3. Store -------------------------------------------------------------------------------------------------------------------------------------
// Writes from memory (a unit of work over LOADS.area): the shards first, state.json last, so an interrupted write leaves shards that carry their own vintage and
// date and a state that was not advanced; a re-run repairs it. A table that fails validation stores nothing and does not advance its block of the state.
export function storeArea({ dir, results, rules, metros, now, failures = {} }) {
  const prev = readJson(join(dir, STATE_PATH), null) ?? { schema: 1, acs5: null, cbp: null, lastFailure: null };
  const next = { ...prev, schema: 1 };
  const problems = {}, written = [], rows = {};
  for (const table of TABLES) {
    const parts = results[table];
    if (!parts) continue;
    const r = buildDocuments({ table, parts, rules, metros, previous: prev[table], now });
    rows[table] = r.rows;
    if (r.problems.length) { problems[table] = r.problems.map((p) => scrubKey(p)).join('; '); continue; }
    for (const [path, doc] of Object.entries(r.docs)) { writeJson(join(dir, path), doc); written.push(path); }
    next[table] = { vintage: rules[table].vintage, ...(table === 'acs5' ? { period: rules.acs5.period } : { naics: rules.cbp.naics }), pulledOn: ymd(now), complete: true,
      requests: parts.length, rows: r.rows, stored: r.stored, next: prev[table]?.next ?? null };
  }
  const failed = [...new Set([...Object.keys(failures), ...Object.keys(problems)])];
  next.lastFailure = failed.length ? { table: failed[0], on: ymd(now) } : null;
  if (written.length || failed.length) { writeJson(join(dir, STATE_PATH), next); written.push(STATE_PATH); }
  return { written, rows, problems, failed };
}

// Records what the next-vintage probes found into the state (counts and a date only), without touching the tables' own blocks.
export function noteProbes({ state, probes, now }) {
  if (!state) return state;
  const out = { ...state };
  for (const t of TABLES) if (out[t] && probes?.[t]) out[t] = { ...out[t], next: { vintage: probes[t].vintage, checkedOn: ymd(now), available: probes[t].available } };
  return out;
}

// ---- Applying a plan and what was fetched --------------------------------------------------------------------------------------------------------------
// Everything that writes, in one place: the shards and the state, the run-log lines, and the note of what the next-vintage probes found. `dir` is a plain folder
// (the command line) or a unit of work's folder (over LOADS.area for a pull, LOADS.areaState for a quiet run). `fetched` is null for a quiet run.
export function applyArea({ dir, rules, metros, plan, fetched, now, key = null }) {
  metroArray(metros);
  if (key !== null && key !== undefined) assertKey(key);
  const iso = (now instanceof Date ? now : new Date(now)).toISOString();
  const log = (table, o) => finishRun(dir, startRun({ source: `area.${table}`, query: { table, vintage: rules[table].vintage }, now: new Date(iso) }), { now: new Date(iso), ...o });
  if (plan.action === 'quiet' || !fetched) {
    // The state is read AGAIN here, in the unit of work that writes: the copy the plan read earlier may be older than what is stored now (a second worker, a push), and
    // writing the probe note onto the old copy would lose the newer write without a conflict.
    const cur = readAreaState(dir);
    const st = noteProbes({ state: cur, probes: plan.probes, now: iso });
    if (st && JSON.stringify(st) !== JSON.stringify(cur)) writeJson(join(dir, STATE_PATH), st);
    for (const t of TABLES) log(t, { quiet: true, notes: ['Nothing new: the stored vintage is the catalogue\'s.', ...plan.notes.map((n) => scrubKey(n, key))] });
    return scrubDeep({ outcome: 'quiet', action: 'quiet', requests: 0, written: 0, errors: [], notes: plan.notes, probes: plan.probes }, key);
  }
  const s = storeArea({ dir, results: fetched.results, rules, metros, now: iso, failures: fetched.failures });
  const errors = [];
  for (const t of plan.tables) {
    const err = fetched.failures[t] ?? s.problems[t] ?? null;
    if (err) errors.push(`${t}: ${err}`);
    log(t, { rowsRead: Object.values(s.rows[t] ?? {}).reduce((a, b) => a + b, 0), rowsWritten: err ? 0 : s.written.filter((p) => p.startsWith(t === 'acs5' ? 'area/acs/' : 'area/cbp/')).length, outcome: err ? 'failed' : undefined, errors: err ? [scrubKey(err, key)] : [], notes: plan.notes.map((n) => scrubKey(n, key)) });
  }
  const st = readJson(join(dir, STATE_PATH), null);
  if (st && Object.keys(plan.probes).length) { const n = noteProbes({ state: st, probes: plan.probes, now: iso }); if (JSON.stringify(n) !== JSON.stringify(st)) writeJson(join(dir, STATE_PATH), n); }
  return scrubDeep({ outcome: errors.length ? 'failed' : 'ok', action: 'pulled', forced: plan.forced, vintages: { acs5: rules.acs5.vintage, cbp: rules.cbp.vintage }, requests: fetched.requests, rows: s.rows, written: s.written.length, errors, notes: plan.notes, probes: plan.probes }, key);
}

// ---- The whole run, for the command line (a plain data folder) --------------------------------------------------------------------------------------------------
export async function runArea({ dir, rules, metros, env = process.env, key = null, force = false, fetchImpl = globalThis.fetch, now = new Date(), sleep = realSleep }) {
  let k;
  try { k = key !== null && key !== undefined ? assertKey(key) : censusKey(env); } catch (e) { return { outcome: 'failed', action: 'refused', reason: e.reason, requests: 0, written: 0, errors: [e.message], notes: [] }; }
  try { metroArray(metros); } catch (e) { return { outcome: 'failed', action: 'refused', reason: 'no_metro_counties', requests: 0, written: 0, errors: [e.message], notes: [] }; }
  const plan = await planArea({ dir, rules, metros, key: k, fetchImpl, now, force, sleep });
  const fetched = plan.action === 'quiet' ? null : await fetchArea({ plan, rules, metros, key: k, fetchImpl, sleep });
  return applyArea({ dir, rules, metros, plan, fetched, now, key: k });
}

// ---- The spike: shapes only, nothing written ------------------------------------------------------------------------------------------------------------------
// Four requests (Colorado counties, all ZIP areas capped, the CBP total for Colorado's counties, the CBP hotel row for ZIPs). Prints header names, row counts,
// the flag letters seen and how many of each jam code, and nothing else: no value of any row, no URL, no key.
const JAMS = ['-666666666', '-999999999', '-888888888', '-222222222', '-333333333', '-555555555'];
// A header name is printed only when the request asked for it: it is in the request's `get` list, its geography columns or its predicate names. Every other
// header name is only counted, whatever it looks like, so a response cannot make the spike print a piece of the key.
const askedNames = (req) => new Set([...(req.get ?? []), ...(req.geoCols ?? []), ...Object.keys(req.predicates ?? {})]);
// The annotation values the spike may print, from a fixed list; any other value in an annotation column is only counted.
const ANNOTATIONS = new Set(['median-', 'median+', '*****', '***', '**', '(X)', '-', 'N']);
const FLAG_LETTERS = /^[A-Z]{1,2}$/;
export async function spikeArea({ rules, metros, key, fetchImpl = globalThis.fetch, sleep = realSleep, capBytes = 3_000_000 }) {
  assertKey(key);
  metroArray(metros);
  const pace = pacer(rules.minIntervalMs, { sleep });
  const all = requestList(rules, metros);
  const pick = [all.find((r) => r.id.startsWith('acs5:county:08')), all.find((r) => r.id === 'acs5:zcta'), all.find((r) => r.id === 'cbp:county:00:08'), all.find((r) => r.id === 'cbp:zip:721')].filter(Boolean);
  const shapes = [];
  // Only what is known in advance is shown: a header name the request asked for, a flag letter that is one or two capitals, an annotation value from a fixed list,
  // a jam code that is one of the six; every other header name or value is only counted. Nothing else of a response is ever printed.
  const names = (list, asked) => ({ names: list.filter((h) => typeof h === 'string' && asked.has(h)), otherNames: list.filter((h) => !(typeof h === 'string' && asked.has(h))).length });
  for (const req of pick) {
    await pace();
    const asked = askedNames(req);
    try {
      const r = await getText(`${rules.endpoint}/${req.path}`, { ...requestParams(req), key }, httpOpts(rules, { fetchImpl, sleep, pace, maxBytes: capBytes }));
      const text = r.text;
      let header = null, rowCount = null, flags = {}, other = 0, annotations = {}, otherAnn = 0, jams = {};
      if (!r.truncated) {
        try {
          const json = JSON.parse(text);
          header = Array.isArray(json[0]) ? json[0] : null; rowCount = json.length - 1;
          (header ?? []).forEach((h, i) => {
            if (typeof h !== 'string' || !asked.has(h)) return;
            const seen = () => new Set(json.slice(1).map((row) => row[i]).filter((v) => v !== null && v !== ''));
            if (/^(?:[A-Za-z0-9]+_(?:F|N)|EMP_N)$/.test(h)) {
              flags[h] = [...seen()].filter((v) => typeof v === 'string' && FLAG_LETTERS.test(v)).sort();
              other += [...seen()].filter((v) => !(typeof v === 'string' && FLAG_LETTERS.test(v))).length;
            } else if (/^[A-Za-z0-9_]+(?:EA|MA)$/.test(h)) {
              annotations[h] = [...seen()].filter((v) => typeof v === 'string' && ANNOTATIONS.has(v)).sort();
              otherAnn += [...seen()].filter((v) => !(typeof v === 'string' && ANNOTATIONS.has(v))).length;
            }
          });
          for (const row of json.slice(1)) for (const v of row) if (JAMS.includes(String(v))) jams[String(v)] = (jams[String(v)] ?? 0) + 1;
        } catch { header = null; }
      } else {
        const m = /^\[\[([^\]]*)\]/.exec(text);
        header = m ? m[1].split(',').map((x) => x.trim().replace(/^"|"$/g, '')) : null;
        rowCount = (text.match(/\],\s*\[/g) ?? []).length;
      }
      shapes.push({ request: req.id, header: header ? names(header, asked) : null, rows: rowCount, capped: !!r.truncated, flagLetters: flags, otherFlagValues: other, annotations, otherAnnotationValues: otherAnn, jamCounts: jams });
    } catch (e) { shapes.push({ request: req.id, error: failure(e, key) }); }
  }
  return scrubDeep({ outcome: 'spike', requests: pick.length, shapes, written: 0 }, key);
}
