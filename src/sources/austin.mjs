// The City of Austin's permit dataset (docs/austin.md): plan, fetch, store, the spike, and the owner-run file import. Network only in plan, fetch and the spike, and ONLY when a
// principal has recorded a decision on the City's terms (config.json place.austin: enabled AND a "A principal's decision of <date>: <text>" decision): without it every one of them
// refuses before any request with one sentence. No environment variable opens it. The file import is not behind that gate: it reads a download the owner dropped into a folder.
// NOTHING here knows about a deal: the request list is a function of austin.json and the clock's year alone (src/austin.mjs) and this module imports no deal module. Nothing textual from
// a response is stored, returned, printed or logged unless it is a closed-list value or matches a strict shape (src/austin.mjs); the metadata body is read through a whitelist and
// dropped. An error is reduced to one sentence. No console output.
import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { realSleep } from './http.mjs';
import { startRun, finishRun } from './runlog.mjs';
import { readJson } from '../store.mjs';
import { refusal, iso, failure, newPace, askPlace, storeShards, csvRows } from './place.mjs';
import { austinDecision, requestUrl, requestProblems, guardRequests, buildRequest, pageRequest, DATA_KINDS, yearFrom, readMeta, readCount, readLatest, readClasses, readGrouped, readPage, buildDocuments, STATE_PATH, readIssueDate, readPermitNumber, readClassCode, parseAddress, parsePermit,
  SUPPLY_KEYS, EXCLUDED_KEYS, ZIPMIX_KEYS, TERMS_CHANGED, UNREADABLE } from '../austin.mjs';

export { TERMS_CHANGED };
export const MOVED = 'The City\'s data changed while it was being read, twice, so nothing was stored.';
const gate = (config) => { const d = austinDecision(config); if (!d.allowed) throw refusal('not_decided', d.reason); };
// One request through the polite client, inside Austin's grammar. The query string is written with %20 for a space and the keys keep their $.
const ask = (rules, req, ctx) => askPlace(rules, req, ctx, { problems: requestProblems, target: (r, q) => ({ url: requestUrl(r, q), params: {} }) });
const KEYS = { supply: SUPPLY_KEYS, excluded: EXCLUDED_KEYS, zipmix: ZIPMIX_KEYS };

// ---- 1. Plan: the guards and the counts ------------------------------------------------------------------------------------------------------------------------
// Refuses before any request unless the decision is recorded. Then, before any DATA request: the metadata (read through a whitelist: the dataset id, the licence and its text hash,
// the update time, the requested fields and their types), the counts (the permits the filter selects must lie in the rule file's window), the latest issue date, and that every
// permit class the supply figures count still exists. `state`: the stored state document (read by the caller). `now` gives the first year kept.
export async function planAustin({ state = null, rules, config, now = new Date(), fetchImpl = globalThis.fetch, sleep = realSleep, force = false }) {
  gate(config);
  const pace = newPace(rules, sleep), tally = { requests: 0 };
  const year = yearFrom(rules, now);
  const meta = {};
  try {
    for (const req of guardRequests(rules, year)) {
      await pace();
      const json = await ask(rules, req, { fetchImpl, sleep, pace, tally });
      if (req.kind === 'meta') {
        const m = readMeta(json, rules);
        if (!m.ok) throw refusal(m.terms ? 'terms_changed' : 'unexpected_shape', m.terms ? TERMS_CHANGED : `${req.id}: ${m.problem}, so nothing was pulled.`);
        meta.edited = m.edited;
      } else if (req.kind === 'count:all' || req.kind === 'count:permits') {
        const c = readCount(json);
        if (!c.ok) throw refusal('unexpected_shape', `${req.id}: ${c.problem}, so nothing was pulled.`);
        const W = rules.rowCountWindow;
        if (req.kind === 'count:permits' && (c.count < W.min || c.count > W.max)) throw refusal('count_window', `The permit count (${c.count}) is outside the expected window of ${W.min} to ${W.max}, so nothing was pulled.`);
        meta[req.kind === 'count:all' ? 'countAll' : 'count'] = c.count;
      } else if (req.kind === 'latest') {
        const l = readLatest(json);
        if (!l.ok) throw refusal('unexpected_shape', `${req.id}: ${l.problem}, so nothing was pulled.`);
        meta.latest = l.latest;
      } else {
        const c = readClasses(json, rules);
        if (!c.ok) throw refusal('unexpected_shape', `${req.id}: ${c.problem}, so nothing was pulled.`);
      }
    }
  } catch (e) { if (e && typeof e === 'object') e.requests = tally.requests; throw e; }   // a failed pull still counts every request that was sent
  const quiet = !force && state?.complete === true && state.dataEdited === meta.edited && state.fromYear === year && state.parts?.permits === true && state.parts?.supply === true;
  return { action: quiet ? 'quiet' : 'pull', meta, year, requests: tally.requests, previous: state };
}

// ---- 2. Fetch: keyset pages and the three grouped answers, held in memory ----------------------------------------------------------------------------------------
// Network only; nothing is stored. Pages are keyset by project id. The rows read must match the count within maxRowDropPercent. The update time is read again afterwards: if it moved,
// the pull is not trusted (`moved`).
export async function fetchAustin({ plan, rules, config, fetchImpl = globalThis.fetch, sleep = realSleep }) {
  gate(config);
  const pace = newPace(rules, sleep), tally = { requests: 0 };
  const rows = { permits: [], supply: [], excluded: [], zipmix: [] };
  let moved = false;
  try {
    let after = 0;
    for (let page = 0; ; page += 1) {
      if (page >= rules.maxPages) throw refusal('too_many_pages', `The permit table needed more than ${rules.maxPages} pages, so it was refused.`);
      await pace();
      const r = readPage(await ask(rules, pageRequest(rules, plan.year, after), { fetchImpl, sleep, pace, tally }), rules, after);
      if (!r.ok) throw refusal('unexpected_shape', `permits: ${r.problem}, so nothing was stored.`);
      rows.permits.push(...r.rows);
      if (!r.more || !r.rows.length) break;
      if (r.lastId <= after) throw refusal('unexpected_shape', 'permits: the pages did not advance, so nothing was stored.');
      after = r.lastId;
    }
    const want = plan.meta.count;
    if (want > 0 && Math.abs(rows.permits.length - want) / want * 100 > rules.maxRowDropPercent) throw refusal('count_mismatch', `The permit table gave ${rows.permits.length} rows but its count said ${want}, so nothing was stored.`);
    for (const kind of DATA_KINDS) {
      await pace();
      const g = readGrouped(await ask(rules, buildRequest(rules, kind, { year: plan.year }), { fetchImpl, sleep, pace, tally }), rules.supplyLimit, KEYS[kind]);
      if (!g.ok) throw refusal('unexpected_shape', `${kind}: ${g.problem}, so nothing was stored.`);
      rows[kind] = g.rows;
    }
    await pace();
    const m = readMeta(await ask(rules, buildRequest(rules, 'meta'), { fetchImpl, sleep, pace, tally }), rules);
    if (!m.ok || m.edited !== plan.meta.edited) moved = true;
  } catch (e) { if (e && typeof e === 'object') e.requests = tally.requests; throw e; }
  return { rows, requests: tally.requests, moved };
}

// ---- 3. Store ------------------------------------------------------------------------------------------------------------------------------------------------------------
// Every shard first, the state document LAST (src/sources/place.mjs). A refused build stores nothing.
export const storeAustin = ({ dir, built, write }) => storeShards({ dir, built, statePath: STATE_PATH, write });
const logRun = (dir, o, now) => finishRun(dir, startRun({ source: 'austin', query: { dataset: 'permits' }, now: new Date(iso(now)) }), { now: new Date(iso(now)), ...o });

// ---- The whole run, for the command line (a plain data folder) -----------------------------------------------------------------------------------------------------------
export async function runAustin({ dir, rules, config, fetchImpl = globalThis.fetch, now = new Date(), sleep = realSleep, force = false, pullId = null }) {
  try { gate(config); } catch (e) { return { outcome: 'failed', action: 'refused', reason: e.reason, requests: 0, written: 0, errors: [e.message] }; }
  const state = readJson(join(dir, STATE_PATH), null);
  let requests = 0;
  try {
    let plan, fetched;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      plan = await planAustin({ state, rules, config, now, fetchImpl, sleep, force });
      requests += plan.requests;
      if (plan.action === 'quiet') { logRun(dir, { quiet: true, notes: ['Nothing new: the dataset carries the update time already stored.'] }, now); return { outcome: 'quiet', action: 'quiet', requests, written: 0, errors: [] }; }
      fetched = await fetchAustin({ plan, rules, config, fetchImpl, sleep });
      requests += fetched.requests;
      if (!fetched.moved) break;
      if (attempt === 1) throw refusal('moved', MOVED);
    }
    const built = buildDocuments({ ...fetched.rows, rules, pullId: pullId ?? `austin-${iso(now).replace(/\D/g, '').slice(0, 14)}-${randomBytes(2).toString('hex')}`, now, edited: plan.meta.edited, latest: plan.meta.latest, previous: state });
    const stored = storeAustin({ dir, built });
    logRun(dir, { rowsRead: built.counts.permitsRead + built.counts.supplyGroupsRead, rowsWritten: stored.written, outcome: stored.refused ? 'failed' : undefined, errors: stored.refused ? stored.problems : [] }, now);
    return { outcome: stored.refused ? 'failed' : 'ok', action: 'pulled', requests, written: stored.written, bytes: stored.bytes ?? null, counts: built.counts, errors: stored.refused ? stored.problems : [] };
  } catch (e) {
    requests += Number.isInteger(e?.requests) ? e.requests : 0;
    const msg = e?.reason ? e.message : failure(e);
    logRun(dir, { outcome: 'failed', errors: [msg] }, now);
    return { outcome: 'failed', action: 'refused', reason: e?.reason ?? 'failed', requests, written: 0, errors: [msg] };
  }
}

// ---- The spike: shapes only, nothing written ---------------------------------------------------------------------------------------------------------------------------
// Gated like the pull. Asks for the metadata, the count, the latest date, one small page and one small grouped answer, and reports field names (only those the rule file lists; others
// are only counted), counts, and how many sampled values fit the patterns the parsers use. No value of any row, no text of a response, no URL. It settles what the plan could not:
// whether the City accepts the query form, and what a row's values look like.
export async function spikeAustin({ rules, config, now = new Date(), fetchImpl = globalThis.fetch, sleep = realSleep, sample = 50 }) {
  gate(config);
  const pace = newPace(rules, sleep), tally = { requests: 0 };
  const year = yearFrom(rules, now);
  const out = { outcome: 'spike', requests: 0, written: 0, metaOk: null, count: null, latest: null, sampled: 0, fieldNames: [], otherFieldNames: 0, conform: {}, years: {}, supply: { groups: null, cut: null, conform: {} } };
  // An error text in the spike's output never carries an address: the request's own sentence is cut back to its status.
  const plain = (e) => failure(e).replace(/ from https?:\/\/\S*/g, '').replace(/https?:\/\/\S*/g, 'the City');
  const once = async (r, req) => { await pace(); return ask(r, req, { fetchImpl, sleep, pace, tally }).catch((e) => ({ __error: plain(e) })); };
  const meta = await once(rules, buildRequest(rules, 'meta'));
  if (meta.__error) {
    const status = /\bHTTP (\d{3})\b/.exec(meta.__error)?.[1];
    const error = `The City's metadata could not be read${status ? ` (HTTP ${status})` : ''}, so nothing more was requested.`;
    return { ...out, outcome: 'failed', action: 'refused', reason: 'metadata_failed', error, errors: [error], requests: tally.requests };
  }
  const m = readMeta(meta, rules);
  out.metaOk = m.ok;
  if (!m.ok && m.terms) {   // the same promise as the plan: when the City's terms text changed, nothing is requested beyond the metadata
    return { ...out, outcome: 'failed', action: 'refused', reason: 'terms_changed', error: TERMS_CHANGED, errors: [TERMS_CHANGED], requests: tally.requests };
  }
  if (!m.ok) out.metaProblem = m.problem;   // a fixed sentence from readMeta (a count or a name from the rule file at most, never a value from the response)
  const c = await once(rules, buildRequest(rules, 'count:permits', { year }));
  out.count = !c.__error && readCount(c).ok ? readCount(c).count : null;
  const l = await once(rules, buildRequest(rules, 'latest'));
  out.latest = !l.__error && readLatest(l).ok ? Number(readLatest(l).latest.slice(0, 4)) : null;
  const small = { ...rules, pageSize: sample, supplyLimit: sample };
  const pj = await once(small, pageRequest(small, year, 0));
  if (pj.__error) out.error = pj.__error;
  else if (!Array.isArray(pj) || !pj.every((r) => r && typeof r === 'object' && !Array.isArray(r))) out.error = 'the sample page was not what was expected';
  else {
    out.sampled = pj.length;
    const keys = new Set(pj.flatMap((r) => Object.keys(r)));
    out.fieldNames = rules.pageFields.filter((f) => keys.has(f));
    out.otherFieldNames = [...keys].filter((k) => !rules.pageFields.includes(k)).length;
    const n = (f) => pj.filter(f).length;
    const years = [];
    for (const r of pj) { const d = readIssueDate(r.issue_date); if (d && d !== UNREADABLE) years.push(Number(d.slice(0, 4))); }
    const okNum = (v) => v === undefined || v === null || /^\d{1,15}(?:\.\d{1,6})?$/.test(String(v).trim());
    out.conform = { permitNumber: n((r) => { const v = readPermitNumber(r.permit_number); return v !== null && v !== UNREADABLE; }), issueDate: n((r) => { const v = readIssueDate(r.issue_date); return v !== null && v !== UNREADABLE; }), zip5: n((r) => /^\d{5}$/.test(String(r.original_zip ?? ''))),
      addressParsed: n((r) => parseAddress(r.original_address1, rules).ok), classShape: n((r) => { const v = readClassCode(r.permit_class); return v !== null && v !== UNREADABLE && v !== 'not on the list'; }), numbersReadable: n((r) => ['housing_units', 'total_new_add_sqft', 'remodel_repair_sqft', 'total_job_valuation'].every((f) => okNum(r[f]))) };
    // How many sample rows the permit reader would drop, and for which reason (counts only): the owner sees the drop share before a first pull, which is refused over maxDropShare percent.
    out.wouldDrop = { filter: 0, number: 0, date: 0, address: 0, window: 0 };
    for (const r of pj) { const p = parsePermit(r, rules, { year, today: iso(now).slice(0, 10) }); if (!p.ok) out.wouldDrop[p.reason] += 1; }
    out.years = years.length ? { min: Math.min(...years), max: Math.max(...years) } : {};
  }
  const sj = await once(small, buildRequest(small, 'supply', { year }));
  if (!sj.__error && Array.isArray(sj)) {
    out.supply.groups = sj.length; out.supply.cut = sj.length >= sample;
    // Counts only, no value: whether the City's count(column) leaves out the permits with no value. A count below the group's permits is the proof; a count above 0 beside no sum is the sign of a service
    // that counts every permit (the pull refuses on such a group).
    const tally2 = () => ({ countBelowPermits: 0, noSumAndCountZero: 0, noSumAndCountAboveZero: 0, countAbovePermits: 0 });
    const evidence = { units: tally2(), floorArea: tally2() };
    const whole = (v) => (/^\d{1,12}$/.test(String(v ?? '').trim()) ? Number(String(v).trim()) : null);
    for (const r of sj) {
      const n = whole(r?.n);
      if (n === null) continue;
      for (const [field, sumKey, countKey] of [['units', 'u', 'uc'], ['floorArea', 's', 'sc']]) {
        const c = whole(r?.[countKey]), t = evidence[field], noSum = r?.[sumKey] === null || r?.[sumKey] === undefined || String(r[sumKey]).trim() === '';
        if (c === null) continue;
        if (c < n) t.countBelowPermits += 1;
        if (c > n) t.countAbovePermits += 1;
        if (noSum && c === 0) t.noSumAndCountZero += 1;
        if (noSum && c > 0) t.noSumAndCountAboveZero += 1;
      }
    }
    out.supply.figureCountEvidence = evidence;
    out.supply.conform = { zip5: sj.filter((r) => /^\d{5}$/.test(String(r?.original_zip ?? ''))).length, numbers: sj.filter((r) => /^\d{1,12}$/.test(String(r?.n ?? ''))).length, figureCounts: sj.filter((r) => ['uc', 'sc'].every((k) => /^\d{1,12}$/.test(String(r?.[k] ?? '')))).length };
  } else if (sj.__error) out.supply.error = sj.__error;
  out.requests = tally.requests;
  return out;
}

// ---- The owner-run file import (not behind the gate) ------------------------------------------------------------------------------------------------------------------------
// A download the owner dropped into a folder: a JSON array of permit rows, or a CSV whose header uses the dataset's field names, and optionally the three grouped answers as JSON
// arrays. Only the allow-listed columns are read; every other column (people, free text, coordinates) is dropped unread. THE FORMAT OF A HAND DOWNLOAD IS UNCONFIRMED (docs/austin.md):
// what does not fit is read as "unreadable" or dropped and counted, never guessed. A file larger than importMaxBytes is skipped WITHOUT being opened (an export of the whole table must
// be filtered by the owner first). A symbolic link is never followed. The same filters, strict parsers, drop guards and cap as a pull.
const GROUPED = [['supply', SUPPLY_KEYS, (r) => Object.hasOwn(r, 'permit_class') && Object.hasOwn(r, 'n')], ['zipmix', ZIPMIX_KEYS, (r) => Object.hasOwn(r, 'jurisdiction') && Object.hasOwn(r, 'n')], ['excluded', EXCLUDED_KEYS, (r) => Object.hasOwn(r, 'calendar_year_issued') && Object.hasOwn(r, 'n') && !Object.hasOwn(r, 'permit_class') && !Object.hasOwn(r, 'jurisdiction')]];
export function readImportFiles({ fromDir, rules }) {
  const result = { permits: [], supply: null, excluded: null, zipmix: null, files: 0, skipped: 0, symlinks: 0, tooLarge: 0 };
  const pick = (a, keys) => Object.fromEntries(keys.map((f) => [f, Object.hasOwn(a, f) ? a[f] : null]));
  let seq = 0;
  for (const name of readdirSync(fromDir).sort()) {
    const path = join(fromDir, name);
    const st = lstatSync(path);   // a link is never followed: it is skipped and counted
    if (st.isSymbolicLink()) { result.skipped += 1; result.symlinks += 1; continue; }
    if (st.isFile() && /\.(json|csv)$/i.test(name) && st.size > rules.importMaxBytes) { result.skipped += 1; result.tooLarge += 1; continue; }   // too large: skipped without being opened
    if (!st.isFile() || !/\.(json|csv)$/i.test(name)) { result.skipped += 1; continue; }
    const text = readFileSync(path, 'utf8');
    let records;
    if (/\.json$/i.test(name)) {
      let j; try { j = JSON.parse(text); } catch { result.skipped += 1; continue; }
      records = Array.isArray(j) ? j.filter((a) => a && typeof a === 'object' && !Array.isArray(a)) : null;
    } else {
      const rows = csvRows(text);
      const header = (rows[0] ?? []).map((h) => h.trim());
      const wanted = new Set([...rules.pageFields, 'n', 'u', 'uc', 's', 'sc', 'jurisdiction']);
      const keep = header.map((h, i) => [h, i]).filter(([h]) => wanted.has(h));
      records = rows.slice(1).map((r) => Object.fromEntries(keep.map(([h, i]) => [h, (r[i] ?? '').trim()])));
    }
    if (!records?.length) { result.skipped += 1; continue; }
    const first = records[0];
    const grouped = GROUPED.find(([, , is]) => is(first));
    if (grouped) { result[grouped[0]] = [...(result[grouped[0]] ?? []), ...records.map((a) => pick(a, grouped[1]))]; result.files += 1; continue; }
    if (!Object.hasOwn(first, 'permit_number')) { result.skipped += 1; continue; }
    result.files += 1;
    for (const a of records) { const p = pick(a, rules.pageFields); if (p.project_id === null || p.project_id === '') p.project_id = String(seq += 1); result.permits.push(p); }
  }
  return result;
}
export function runAustinImport({ dir, fromDir, rules, now = new Date(), pullId = null }) {
  let read;
  try { read = readImportFiles({ fromDir, rules }); } catch { return { outcome: 'failed', action: 'import', written: 0, errors: ['The folder could not be read.'] }; }
  if (!read.permits.length && !(read.supply && read.excluded && read.zipmix) && read.tooLarge) return { outcome: 'failed', action: 'import', written: 0, errors: [`${read.tooLarge} file(s) in the folder are larger than the allowed ${rules.importMaxBytes} bytes and were skipped without being opened; filter the download to the building permits you need first.`], files: read.files, skipped: read.skipped };
  if (!read.permits.length && !(read.supply && read.excluded && read.zipmix)) return { outcome: 'failed', action: 'import', written: 0, errors: ['No permit file was found in the folder (a JSON array of permit rows or a CSV with the dataset\'s field names).'], files: read.files, skipped: read.skipped };
  const full = !!(read.supply && read.excluded && read.zipmix);
  const state = readJson(join(dir, STATE_PATH), null);
  const dates = read.permits.map((r) => readIssueDate(r.issue_date)).filter((d) => d && d !== UNREADABLE).sort();
  const built = buildDocuments({ permits: read.permits.length ? read.permits : null, supply: full ? read.supply : null, excluded: full ? read.excluded : null, zipmix: full ? read.zipmix : null, rules,
    pullId: pullId ?? `austin-file-${iso(now).replace(/\D/g, '').slice(0, 14)}-${randomBytes(2).toString('hex')}`, now, edited: null, latest: dates.at(-1) ?? null, previous: state });
  const stored = storeAustin({ dir, built });
  logRun(dir, { rowsRead: read.permits.length + (read.supply?.length ?? 0), rowsWritten: stored.written, outcome: stored.refused ? 'failed' : undefined, errors: stored.refused ? stored.problems : [], notes: ['file import'] }, now);
  return { outcome: stored.refused ? 'failed' : 'ok', action: 'import', written: stored.written, bytes: stored.bytes ?? null, counts: built.counts, files: read.files, skipped: read.skipped, errors: stored.refused ? stored.problems : [] };
}
