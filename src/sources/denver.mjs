// Denver's two layers (docs/denver.md): plan, fetch, store, the spike, and the owner-run file import. Network only in plan, fetch and the spike, and ONLY when a principal
// has recorded a decision on Denver's terms (config.json place.denver: enabled AND a "A principal's decision of <date>" text): without it every one of them refuses before any
// request with one sentence. The file import is not behind that gate: it reads a download the owner dropped into a folder. NOTHING here knows about a deal: the request list is a
// function of denver.json alone (src/denver.mjs) and this module imports no deal module. Nothing textual from a response is stored, returned, printed or logged unless it matches a
// strict pattern (src/denver.mjs); an error is reduced to one sentence. No console output.
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { getText, pacer, realSleep } from './http.mjs';
import { startRun, finishRun } from './runlog.mjs';
import { readJson, writeJson } from '../store.mjs';
import { denverDecision, requestList, pageRequest, requestProblems, readItemInfo, readLayerInfo, readCount, readPage, typeProblems, buildDocuments, kindOf, readDate, STATE_PATH, UNREADABLE, parseParcel, parsePermit } from '../denver.mjs';

export const TERMS_CHANGED = 'The City\'s terms text changed; read it again. Nothing was requested beyond the item information.';
export const MOVED = 'The City\'s data changed while it was being read, twice, so nothing was stored.';
const refusal = (reason, message) => Object.assign(new Error(message), { reason });
const gate = (config) => { const d = denverDecision(config); if (!d.allowed) throw refusal('not_decided', d.reason); };
const iso = (now) => (now instanceof Date ? now : new Date(now)).toISOString();
// One plain sentence for a failure: a status and the base URL only. No body, no message, no host a redirect named.
const failure = (e) => (e?.reason ? e.message : e?.status ? `HTTP ${Number(e.status) || 0} from ${String(e.url ?? '').split('?')[0]}` : e?.name === 'RedirectRefused' ? 'A redirect was refused, so nothing was read from it' : 'The request failed (a network error)');

// One request through the polite client, inside the grammar. Returns the parsed JSON, or throws a refusal with a fixed sentence.
async function ask(rules, req, { fetchImpl, sleep, pace, tally }) {
  const bad = requestProblems(rules, req);
  if (bad.length) throw refusal('outside_grammar', `A request was outside the allowed form (${bad.join('; ')}), so it was not sent.`);
  tally.requests += 1;
  let r;
  try { r = await getText(`${rules.base}/${req.path}`, req.params, { fetchImpl, sleep, pace, userAgent: rules.userAgent, timeoutMs: rules.timeoutMs, retries: rules.retries, allowedHosts: [rules.host], maxBytes: rules.maxBytes }); }
  catch (e) { throw refusal(e?.reason ?? 'request_failed', `${req.id}: ${failure(e)}`); }
  if (r.truncated) throw refusal('too_large', `The response to ${req.id} was larger than the allowed ${rules.maxBytes} bytes, so it was refused.`);
  try { return JSON.parse(r.text); } catch { throw refusal('not_json', `${req.id}: the response was not JSON, so it was refused.`); }
}
const newPace = (rules, sleep) => pacer(rules.minIntervalMs, { sleep });

// ---- 1. Plan: the guards, the edit dates and the counts --------------------------------------------------------------------------------------------------------
// Refuses before any request unless the decision is recorded. Then, before any DATA request: each item's id and licence text hash (a change stops the pull), each layer's
// definition (edit date, requested fields and their types) and the count of rows to read. `state`: the stored state document (read by the caller in a unit of work).
export async function planDenver({ state = null, rules, config, fetchImpl = globalThis.fetch, sleep = realSleep, force = false }) {
  gate(config);
  const pace = newPace(rules, sleep), tally = { requests: 0 };
  const meta = {};
  try {
  for (const req of requestList(rules)) {
    await pace();
    const json = await ask(rules, req, { fetchImpl, sleep, pace, tally });
    const L = rules.layers[req.layerKey];
    meta[req.layerKey] ??= {};
    if (req.kind === 'item') {
      const it = readItemInfo(json, L, rules.licence);
      if (!it.ok) throw refusal(it.problem === 'the item id changed' ? 'terms_changed' : 'unexpected_shape', it.problem === 'the item id changed' ? TERMS_CHANGED : `${req.id}: ${it.problem}, so nothing was pulled.`);
      if (it.length !== rules.licence.length || createHash('sha256').update(it.text).digest('hex') !== rules.licence.sha256) throw refusal('terms_changed', TERMS_CHANGED);
    } else if (req.kind === 'layer') {
      const l = readLayerInfo(json, L);
      if (!l.ok) throw refusal('unexpected_shape', `${req.id}: ${l.problem}, so nothing was pulled.`);
      if (typeProblems(L, l.types).length) throw refusal('unexpected_shape', `${req.id}: a requested field has a type that was not expected, so nothing was pulled.`);
      meta[req.layerKey].edited = l.edited;
    } else {
      const c = readCount(json);
      if (!c.ok) throw refusal('unexpected_shape', `${req.id}: ${c.problem}, so nothing was pulled.`);
      meta[req.layerKey].count = c.count;
    }
  }
  } catch (e) { if (e && typeof e === 'object') e.requests = tally.requests; throw e; }   // a failed pull still counts every request that was sent
  const quiet = !force && state?.complete === true && state.layers?.parcels?.edited === new Date(meta.parcels.edited).toISOString().slice(0, 10) && state.layers?.permits?.edited === new Date(meta.permits.edited).toISOString().slice(0, 10);
  return { action: quiet ? 'quiet' : 'pull', meta, requests: tally.requests, previous: state };
}

// ---- 2. Fetch: keyset pages, held in memory ---------------------------------------------------------------------------------------------------------------------
// Network only; nothing is stored. Pages are keyset by OBJECTID (the layers are edited daily). The edit date is read again afterwards: if it moved, the pull is not trusted
// (`moved`). The rows read must match the count query within maxRowDropPercent.
export async function fetchDenver({ plan, rules, config, fetchImpl = globalThis.fetch, sleep = realSleep }) {
  gate(config);
  const pace = newPace(rules, sleep), tally = { requests: 0 };
  const rows = { parcels: [], permits: [] };
  let moved = false;
  try {
  for (const key of ['parcels', 'permits']) {
    const L = rules.layers[key];
    let after = 0;
    for (let page = 0; ; page += 1) {
      if (page >= rules.maxPages) throw refusal('too_many_pages', `The ${key} layer needed more than ${rules.maxPages} pages, so it was refused.`);
      await pace();
      const json = await ask(rules, pageRequest(rules, key, after), { fetchImpl, sleep, pace, tally });
      const r = readPage(json, L);
      if (!r.ok) throw refusal('unexpected_shape', `${key}: ${r.problem}, so nothing was stored.`);
      rows[key].push(...r.features);
      if (!r.more || !r.features.length) break;
      if (r.lastId <= after) throw refusal('unexpected_shape', `${key}: the pages did not advance, so nothing was stored.`);
      after = r.lastId;
    }
    const want = plan.meta[key].count;
    if (want > 0 && Math.abs(rows[key].length - want) / want * 100 > rules.maxRowDropPercent) throw refusal('count_mismatch', `The ${key} layer gave ${rows[key].length} rows but its count said ${want}, so nothing was stored.`);
  }

  for (const req of requestList(rules).filter((r) => r.kind === 'layer')) {
    await pace();
    const l = readLayerInfo(await ask(rules, req, { fetchImpl, sleep, pace, tally }), rules.layers[req.layerKey]);
    if (!l.ok || l.edited !== plan.meta[req.layerKey].edited) moved = true;
  }
  } catch (e) { if (e && typeof e === 'object') e.requests = tally.requests; throw e; }
  return { rows, requests: tally.requests, moved };
}

// ---- 3. Store ------------------------------------------------------------------------------------------------------------------------------------------------------------
// Writes from memory (a unit of work over LOADS.denver): every shard first, the state document LAST, so an interrupted write leaves shards that carry the old or new pull id
// and a state that names the pull id a page may use. A refused build stores nothing.
export function storeDenver({ dir, built }) {
  if (!built.ok) return { written: 0, refused: true, problems: built.problems, counts: built.counts };
  const paths = Object.keys(built.docs).filter((p) => p !== STATE_PATH).sort();
  for (const p of paths) writeJson(join(dir, p), built.docs[p]);
  writeJson(join(dir, STATE_PATH), built.docs[STATE_PATH]);
  return { written: paths.length + 1, refused: false, bytes: built.bytes, counts: built.counts };
}
const logRun = (dir, rules, o, now) => finishRun(dir, startRun({ source: 'denver', query: { layers: ['parcels', 'permits'] }, now: new Date(iso(now)) }), { now: new Date(iso(now)), ...o });

// ---- The whole run, for the command line (a plain data folder) ---------------------------------------------------------------------------------------------------------
export async function runDenver({ dir, rules, config, fetchImpl = globalThis.fetch, now = new Date(), sleep = realSleep, force = false, pullId = null }) {
  const out = (o) => o;
  try { gate(config); } catch (e) { return out({ outcome: 'failed', action: 'refused', reason: e.reason, requests: 0, written: 0, errors: [e.message] }); }
  const state = readJson(join(dir, STATE_PATH), null);
  let requests = 0;
  try {
    let plan, fetched;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      plan = await planDenver({ state, rules, config, fetchImpl, sleep, force });
      requests += plan.requests;
      if (plan.action === 'quiet') { logRun(dir, rules, { quiet: true, notes: ['Nothing new: both layers carry the edit dates already stored.'] }, now); return out({ outcome: 'quiet', action: 'quiet', requests, written: 0, errors: [] }); }
      fetched = await fetchDenver({ plan, rules, config, fetchImpl, sleep });
      requests += fetched.requests;
      if (!fetched.moved) break;
      if (attempt === 1) throw refusal('moved', MOVED);
    }
    const built = buildDocuments({ parcels: fetched.rows.parcels, permits: fetched.rows.permits, rules, pullId: pullId ?? `denver-${iso(now).replace(/\D/g, '').slice(0, 14)}-${randomBytes(2).toString('hex')}`, now, edited: { parcels: plan.meta.parcels.edited, permits: plan.meta.permits.edited }, previous: state });
    const stored = storeDenver({ dir, built });
    logRun(dir, rules, { rowsRead: built.counts.parcelsRead + built.counts.permitsRead, rowsWritten: stored.written, outcome: stored.refused ? 'failed' : undefined, errors: stored.refused ? stored.problems : [] }, now);
    return out({ outcome: stored.refused ? 'failed' : 'ok', action: 'pulled', requests, written: stored.written, bytes: stored.bytes ?? null, counts: built.counts, errors: stored.refused ? stored.problems : [] });
  } catch (e) {
    requests += Number.isInteger(e?.requests) ? e.requests : 0;
    const msg = e?.reason ? e.message : failure(e);
    logRun(dir, rules, { outcome: 'failed', errors: [msg] }, now);
    return out({ outcome: 'failed', action: 'refused', reason: e?.reason ?? 'failed', requests, written: 0, errors: [msg] });
  }
}

// ---- The spike: shapes only, nothing written ---------------------------------------------------------------------------------------------------------------------------
// Gated like the pull. Reads each layer's definition and one small page, and prints field names (a strict pattern; others are only counted), counts, how many sampled rows
// conform to the patterns the parsers use, and the years the sampled dates span. No value of any row, no text of a response, no URL.
const FIELD = /^[A-Z][A-Z0-9_]{1,40}$/;
export async function spikeDenver({ rules, config, fetchImpl = globalThis.fetch, sleep = realSleep, sample = 50 }) {
  gate(config);
  const pace = newPace(rules, sleep), tally = { requests: 0 };
  const out = { outcome: 'spike', requests: 0, written: 0, layers: {} };
  const small = { ...rules, pageSize: sample };
  for (const key of ['parcels', 'permits']) {
    const L = rules.layers[key];
    const layerReq = requestList(rules).find((r) => r.layerKey === key && r.kind === 'layer');
    const countReq = requestList(rules).find((r) => r.layerKey === key && r.kind === 'count');
    const shape = { fieldNames: [], otherFieldNames: 0, count: null, sampled: 0, conform: {}, years: {} };
    await pace();
    const lj = await ask(rules, layerReq, { fetchImpl, sleep, pace, tally }).catch((e) => ({ __error: failure(e) }));
    if (lj.__error) { shape.error = lj.__error; out.layers[key] = shape; continue; }
    const names = Array.isArray(lj.fields) ? lj.fields.map((f) => f?.name) : [];
    shape.fieldNames = names.filter((n) => typeof n === 'string' && FIELD.test(n)).filter((n) => L.fields.includes(n));
    shape.otherFieldNames = names.length - shape.fieldNames.length;
    await pace();
    const cj = await ask(rules, countReq, { fetchImpl, sleep, pace, tally }).catch(() => null);
    shape.count = cj && Number.isInteger(cj.count) ? cj.count : null;
    await pace();
    const pj = await ask(small, pageRequest(small, key, 0), { fetchImpl, sleep, pace, tally }).catch((e) => ({ __error: failure(e) }));
    if (pj.__error) { shape.error = pj.__error; out.layers[key] = shape; continue; }
    const pr = readPage(pj, L);
    if (!pr.ok) { shape.error = `the sample page was not what was expected (${pr.problem})`; out.layers[key] = shape; continue; }
    shape.sampled = pr.features.length;
    const yr = (d) => (typeof d === 'string' && /^\d{4}/.test(d) ? Number(d.slice(0, 4)) : null);
    const years = [];
    let sched = 0, parsed = 0, co = 0, coRows = 0;
    for (const a of pr.features) {
      if (key === 'parcels') { if (typeof a.SCHEDNUM === 'string' && /^\d{13}$/.test(a.SCHEDNUM)) sched += 1; const p = parseParcel(a); if (p.ok) parsed += 1; const d = readDate(a.SALE_DATE); if (d && d !== UNREADABLE) years.push(yr(d)); }
      else { const p = parsePermit(a); if (p.ok) { parsed += 1; if (p.schedule) sched += 1; if (a.DATE_CO_ISSUED) { coRows += 1; if (p.row[7] !== UNREADABLE) co += 1; } const d = p.row[1]; if (d && d !== UNREADABLE) years.push(yr(d)); } }
    }
    shape.conform = { schedule13: sched, rowsParsed: parsed, ...(key === 'permits' ? { coDateText: coRows, coDateParsed: co } : {}) };
    shape.years = years.length ? { min: Math.min(...years), max: Math.max(...years) } : {};
    out.layers[key] = shape;
  }
  out.requests = tally.requests;
  return out;
}

// ---- The owner-run file import (not behind the gate) ----------------------------------------------------------------------------------------------------------------
// A download the owner dropped into a folder: the service's own JSON query response ({ features: [{ attributes }] }) or a CSV whose header row uses the layer's field names.
// Only allow-listed columns are read; every other column (owner, contractor, free text) is dropped without being read. The FORMAT OF A HAND DOWNLOAD IS UNCONFIRMED (docs/denver.md):
// what does not fit is refused or read as "unreadable", never guessed. The same filters, strict parsers and cap as a pull.
function csvRows(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i += 1; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i += 1; row.push(cell); cell = ''; if (row.some((x) => x !== '')) rows.push(row); row = []; }
    else cell += c;
  }
  row.push(cell); if (row.some((x) => x !== '')) rows.push(row);
  return rows;
}
const csvValue = (field, raw) => {
  const v = raw.trim();
  if (v === '') return null;
  const kind = kindOf(field);
  if (kind === 'number' || field === 'OBJECTID') return /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : UNREADABLE;
  if (kind === 'date') { if (/^\d{10,13}$/.test(v)) return Number(v); const m = /^(\d{4}-\d{2}-\d{2})/.exec(v) ?? null; if (m) return m[1]; const u = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(v); return u ? `${u[3]}-${u[1].padStart(2, '0')}-${u[2].padStart(2, '0')}` : UNREADABLE; }
  return v;
};
export function readImportFiles({ fromDir, rules }) {
  const result = { parcels: [], permits: [], files: 0, skipped: 0, symlinks: 0 };
  const pick = (a, L) => Object.fromEntries(L.fields.map((f) => [f, Object.hasOwn(a, f) ? a[f] : null]));
  let seq = 0;
  for (const name of readdirSync(fromDir).sort()) {
    const path = join(fromDir, name);
    const st = lstatSync(path);   // a link is never followed: it is skipped and counted
    if (st.isSymbolicLink()) { result.skipped += 1; result.symlinks += 1; continue; }
    if (!st.isFile() || !/\.(json|csv)$/i.test(name) || st.size > rules.maxBytes) { result.skipped += 1; continue; }
    const text = readFileSync(path, 'utf8');
    let records;
    if (/\.json$/i.test(name)) {
      let j; try { j = JSON.parse(text); } catch { result.skipped += 1; continue; }
      records = Array.isArray(j?.features) ? j.features.map((f) => f?.attributes).filter((a) => a && typeof a === 'object' && !Array.isArray(a)) : null;
      if (!records) { result.skipped += 1; continue; }
    } else {
      const rows = csvRows(text);
      const header = rows[0] ?? [];
      const wanted = new Set([...rules.layers.parcels.fields, ...rules.layers.permits.fields]);
      const keep = header.map((h, i) => [h.trim(), i]).filter(([h]) => wanted.has(h));
      records = rows.slice(1).map((r) => Object.fromEntries(keep.map(([h, i]) => [h, csvValue(h, r[i] ?? '')])));
    }
    if (!records.length) { result.skipped += 1; continue; }
    const first = records[0];
    const layer = Object.hasOwn(first, 'PROP_CLASS') ? 'parcels' : Object.hasOwn(first, 'PERMIT_NUM') ? 'permits' : null;
    if (!layer) { result.skipped += 1; continue; }
    result.files += 1;
    for (const a of records) { const p = pick(a, rules.layers[layer]); if (p.OBJECTID === null) p.OBJECTID = (seq += 1); result[layer].push(p); }
  }
  return result;
}
export function runImport({ dir, fromDir, rules, now = new Date(), pullId = null }) {
  let read;
  try { read = readImportFiles({ fromDir, rules }); } catch { return { outcome: 'failed', action: 'import', written: 0, errors: ['The folder could not be read.'] }; }
  if (!read.parcels.length) return { outcome: 'failed', action: 'import', written: 0, errors: ['No parcel file was found in the folder (a JSON query response or a CSV with the layer\'s field names).'], files: read.files, skipped: read.skipped };
  const state = readJson(join(dir, STATE_PATH), null);
  const built = buildDocuments({ parcels: read.parcels, permits: read.permits, rules, pullId: pullId ?? `denver-file-${iso(now).replace(/\D/g, '').slice(0, 14)}-${randomBytes(2).toString('hex')}`, now, edited: {}, previous: state });
  const stored = storeDenver({ dir, built });
  logRun(dir, rules, { rowsRead: read.parcels.length + read.permits.length, rowsWritten: stored.written, outcome: stored.refused ? 'failed' : undefined, errors: stored.refused ? stored.problems : [], notes: ['file import'] }, now);
  return { outcome: stored.refused ? 'failed' : 'ok', action: 'import', written: stored.written, bytes: stored.bytes ?? null, counts: built.counts, files: read.files, skipped: read.skipped, errors: stored.refused ? stored.problems : [] };
}
