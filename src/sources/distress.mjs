// Fetch adapters for distress signals (docs/distress-signals.md). ONE source has an adapter: the Travis County Tax Office's
// "Tax Delinquent" open-data file, the only source the research of 2026-12-10 positively confirmed as free bulk data with nothing
// against automated reading. Every other county and signal is manual_export, paid_only or unverified in distress-signals.json and is
// REFUSED here before any request, with the steps to pull it by hand.
//
// Three gates, each refusing in one sentence with no network: (1) the rules must name the source open_data_download, verified, with
// this adapter; (2) a principal must have recorded a decision on the county's terms (config.json distressSignals.<id>: enabled and
// "A principal's decision of YYYY-MM-DD: ..."), exactly as the City of Austin and Denver adapters require; (3) the county refreshes
// the file once a business day, so a second pull inside the interval learns nothing and is not made.
//
// The file is the whole county roll, mostly homeowners. It is parsed in memory; only entity-owned rows inside the amount bounds are
// stored (src/distress-signals.mjs), and the response text is never stored, logged or returned. The owner's mailing address columns
// are never read. A failure is one sentence: a status and the base URL, never a body.
import { join } from 'node:path';
import { getText, pacer, realSleep, HttpError } from './http.mjs';
import { startRun, finishRun } from './runlog.mjs';
import { readJson, writeJson } from '../store.mjs';
import { insideRepo } from '../paths.mjs';
import { loadSignalRules, signalAccess, parseSignalCsv, importDistressSignals, ymdOf } from '../distress-signals.mjs';

export const FETCH_STATE_REL = 'signals/fetch-state.json';
const DECISION = /^A principal's decision of \d{4}-\d{2}-\d{2}: \S/;
const HOUR_MS = 3600000;
const refusal = (reason, message) => Object.assign(new Error(message), { reason });
// One plain sentence: a refusal's own words, or a status and the base URL. Never a response body or a raw error message.
const failure = (e) => (e.reason ? e.message : e.status ? `HTTP ${Number(e.status) || 0} from ${String(e.url ?? '').split('?')[0]}` : 'The request failed (a network error or a refused redirect), so nothing was read');
const expected = (e) => Boolean(e?.reason) || e instanceof HttpError;
const headerKey = (h) => String(h ?? '').replace(/^﻿/, '').toLowerCase().replace(/\s+/g, ' ').trim();

// The adapter for a source id, or a refusal that says how to pull the source by hand. Never opens the network.
export function assertFetchable({ rules, sourceId }) {
  const adapter = Object.hasOwn(rules.adapters ?? {}, sourceId) ? rules.adapters[sourceId] : null;
  if (!adapter) throw refusal('no_adapter', `No fetch adapter "${sourceId}". Adapters exist only for: ${Object.keys(rules.adapters ?? {}).join(', ') || 'none'}. Everything else is exported by a person and imported with --from-file.`);
  const access = signalAccess({ rules, county: adapter.county, signalType: adapter.signalType });
  if (access.status !== 'open_data_download' || access.verified !== true || access.adapter !== sourceId) {
    throw refusal('not_open_data', `${adapter.label} is ${access.status}, not confirmed open data, so nothing was requested. ${access.howTo ?? ''}`.trim());
  }
  return { adapter, access };
}

// The same refusal for a county and signal type with no adapter at all: the question a principal actually asks ("can you pull Clark's tax list?").
export function assertCountyFetchable({ rules, county, signalType }) {
  const access = signalAccess({ rules, county, signalType });
  const name = rules.counties?.[county]?.name ?? county;
  if (access.status !== 'open_data_download' || access.verified !== true || !access.adapter) {
    throw refusal('not_open_data', `${rules.signals[signalType].label} for ${name} County is ${access.status}: there is no automated fetch, and nothing was requested. ${access.howTo ?? ''}`.trim());
  }
  return assertFetchable({ rules, sourceId: access.adapter });
}

function assertDecision(decision, adapter) {
  if (decision?.enabled !== true || typeof decision?.decided !== 'string' || !DECISION.test(decision.decided)) {
    throw refusal('no_decision', `No principal has recorded a decision on the terms of ${adapter.label}, so nothing was requested. Read the county's page and disclaimer, then set config.json distressSignals to enabled with "A principal's decision of YYYY-MM-DD: <text>".`);
  }
}

// The file exactly as documented on 2026-12-10, or a refusal: a renamed or missing column means the layout changed (the county did
// this once, on 2024-05-13) and a silent misread would file the wrong number under "delinquent".
export function parseTravisDelinquentCsv(csvText, adapter) {
  const firstLine = String(csvText ?? '').split(/\r?\n/, 1)[0] ?? '';
  const present = new Set(firstLine.split(',').map(headerKey));
  const missing = adapter.requiredHeaders.filter((h) => !present.has(headerKey(h)));
  if (missing.length) throw refusal('layout_changed', `The file's header row no longer has: ${missing.join(', ')}. The layout changed, so nothing was stored. Compare it with the header recorded in distress-signals.json and update the adapter.`);
  try { return parseSignalCsv(csvText, adapter.signalType); } catch { throw refusal('unreadable', 'The file could not be read as CSV, so nothing was stored.'); }
}

// One source: gates, one polite request, parse, store entity-owned rows only, one run-log line. Returns a result, never throws for a
// refusal or a failed request: { sourceId, outcome: 'ok' | 'refused' | 'failed', reason, message, read, kept, added, updated }.
export async function fetchDistressSource({
  dir, sourceId, decision = null, rules = null, metros = null, fetchImpl = globalThis.fetch, sleep = realSleep, now = new Date(),
}) {
  if (typeof dir !== 'string' || !dir.trim() || insideRepo(dir)) throw new Error('A private data directory outside the repository is required.');
  const activeRules = rules ?? loadSignalRules();
  const result = { sourceId, outcome: 'refused', reason: null, message: null, read: 0, kept: 0, added: 0, updated: 0 };
  let adapter;
  try {
    ({ adapter } = assertFetchable({ rules: activeRules, sourceId }));
    assertDecision(decision, adapter);
    const last = readJson(join(dir, FETCH_STATE_REL), {})?.[sourceId]?.lastOkAt ?? null;
    const hoursSince = last ? (now.getTime() - Date.parse(last)) / HOUR_MS : Infinity;
    if (hoursSince < adapter.minHoursBetweenPulls) throw refusal('too_soon', `${adapter.label} was read ${Math.floor(hoursSince)} hour(s) ago and is refreshed once a business day, so nothing was requested.`);
  } catch (e) {
    if (!e.reason) throw e;
    return { ...result, reason: e.reason, message: e.message };
  }

  const run = startRun({ source: `distress:${sourceId}`, query: { url: adapter.url }, now });
  try {
    const pace = pacer(adapter.minIntervalMs, { sleep });
    await pace();
    const res = await getText(adapter.url, {}, { fetchImpl, sleep, pace, userAgent: adapter.userAgent, timeoutMs: adapter.timeoutMs, retries: adapter.retries, maxBytes: adapter.maxBytes, allowedHosts: adapter.hosts });
    if (res.truncated) throw refusal('too_large', `The file reached ${adapter.maxBytes} bytes, more than this source has ever held, so it was refused unread.`);
    const records = parseTravisDelinquentCsv(res.text, adapter);
    if (!records.length) throw refusal('empty', 'The file had a header row and no data rows, so nothing was stored.');
    const imported = importDistressSignals({
      dir, records, signalType: adapter.signalType, county: adapter.county, source: adapter.label, by: `adapter:${sourceId}`,
      now, rules: activeRules, metros, rollDate: ymdOf(now),
    });
    const state = readJson(join(dir, FETCH_STATE_REL), {});
    writeJson(join(dir, FETCH_STATE_REL), { ...state, [sourceId]: { lastOkAt: now.toISOString(), read: imported.read, kept: imported.kept, decision: decision.decided } });
    finishRun(dir, run, { rowsRead: imported.read, rowsWritten: imported.added, rowsChanged: imported.updated, outcome: 'ok', now });
    return { ...result, outcome: 'ok', read: imported.read, kept: imported.kept, added: imported.added, updated: imported.updated, dropped: imported.dropped };
  } catch (e) {
    // A refusal or an HTTP failure is this source's result. Anything else is a bug here: log the run as failed and let it surface.
    const message = expected(e) ? failure(e) : 'An internal error stopped the run';
    finishRun(dir, run, { outcome: 'failed', errors: [message], now });
    if (!expected(e)) throw e;
    return { ...result, outcome: 'failed', reason: e.reason ?? 'request_failed', message };
  }
}

// Every adapter (or the ones named), one after another. A refused or failed source never stops the next one.
export async function runDistressFetch({ dir, decisions = {}, only = null, rules = null, ...rest }) {
  const activeRules = rules ?? loadSignalRules();
  const known = Object.keys(activeRules.adapters ?? {});
  const ids = only ? (Array.isArray(only) ? only : String(only).split(',')).map((s) => String(s).trim()).filter(Boolean) : known;
  const results = [];
  for (const sourceId of ids) {
    const decision = Object.hasOwn(decisions ?? {}, sourceId) ? decisions[sourceId] : null;
    results.push(await fetchDistressSource({ dir, sourceId, decision, rules: activeRules, ...rest }));
  }
  const count = (outcome) => results.filter((r) => r.outcome === outcome).length;
  return { results, counts: { total: results.length, ok: count('ok'), refused: count('refused'), failed: count('failed') } };
}

export function renderFetchReport(report) {
  return [
    `Distress signal fetch — ${report.counts.total} source(s) | OK: ${report.counts.ok} | Refused: ${report.counts.refused} | Failed: ${report.counts.failed}`,
    ...report.results.map((r) => (r.outcome === 'ok'
      ? `- ${r.sourceId}: ok — ${r.read} rows read, ${r.kept} entity-owned rows kept (${r.added} new, ${r.updated} updated); the rest were never stored`
      : `- ${r.sourceId}: ${r.outcome} — ${r.message}`)),
  ].join('\n');
}
