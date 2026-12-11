// The macro layer's public-endpoint sync (docs/macro-layer.md): the second way into market-evidence/macro.json, beside a principal's
// hand import (src/macro-rules.mjs). Only the endpoints confirmed on 2026-12-10 have an adapter:
//   treasury       home.treasury.gov daily par yield curve XML feed, one request a year (2-, 5-, 10-year and the 10y-2y spread).
//   nyfed          markets.newyorkfed.org reference-rates API, SOFR, one request.
//   fdic           api.fdic.gov /financials aggregated by quarter (agg_by=REPDTE), one request: industry CRE noncurrent rates.
//   fed_chargeoff  www.federalreserve.gov charge-off and delinquency release, one HTML table.
//   fred           api.stlouisfed.org, the SLOOS series. Needs a key (read from the environment, never stored, never in an error or a
//                  stored URL) AND macro-series.json sources.fred.enabled true; until then it makes no request.
// A proprietary series (Trepp, CRED iQ, Moody's, MBA) has no adapter and can never get one: asking for it here is refused.
// Polite as the other adapters: a named User-Agent, robots.txt read once per host and obeyed, requests spaced by minIntervalMs (or a
// longer Crawl-delay), redirects only to the source's own host, a size cap. One adapter or one series failing is reported under its
// own name and never stops the others. `fetchImpl` and `sleep` are injected; nothing else here reaches the network.
import { getText, pacer, realSleep, HttpError } from './http.mjs';
import { parseRobots, robotsFor, robotsAllows } from './fdicsales.mjs';
import { startRun, finishRun } from './runlog.mjs';
import { loadMacroSeries, seriesDef, isProprietary, fetchAdapterOf, normalizeObservation, mergeObservations, isYmd } from '../macro-rules.mjs';

const DAY_MS = 86400000;
const QUARTER_END = Object.freeze({ 1: '03-31', 2: '06-30', 3: '09-30', 4: '12-31' });
const DAYS_PER_QUARTER = 92;
const FRED_KEY_RE = /^[a-z0-9]{32}$/;
const ymd = (d) => (d instanceof Date ? d : new Date(d)).toISOString().slice(0, 10);
const daysBefore = (date, n) => ymd(new Date(Date.parse(`${date}T00:00:00Z`) - n * DAY_MS));
const round4 = (x) => Math.round(x * 1e4) / 1e4;
const refusal = (reason, message) => Object.assign(new Error(message), { reason });
const shape = (what) => new Error(`${what} The response was not in the documented form, so nothing was taken from it.`);

// ---- Parsers: text in, dated numbers out. Pure, so each is tested against a fixture that mirrors the real format. ---------------------

// Treasury's OData-style Atom feed: one <entry> per business day, <d:NEW_DATE> and one <d:BC_...> property per maturity.
export function parseTreasuryYieldXml(xml) {
  if (typeof xml !== 'string' || !/<feed\b/.test(xml)) throw shape('The Treasury yield feed did not start with <feed>.');
  return xml.split(/<entry>/).slice(1).map((entry) => {
    const date = /<d:NEW_DATE[^>]*>(\d{4}-\d{2}-\d{2})T/.exec(entry)?.[1];
    if (!isYmd(date)) throw shape('A Treasury yield entry has no NEW_DATE.');
    const fields = {};
    for (const m of entry.matchAll(/<d:(BC_[A-Z0-9_]+)[^>]*>([^<]+)<\/d:\1>/g)) if (Number.isFinite(Number(m[2]))) fields[m[1]] = Number(m[2]);
    return { date, fields };
  });
}

// The New York Fed's reference-rates JSON: { refRates: [{ effectiveDate, type: "SOFR", percentRate }] }.
export function parseNyFedSofr(json) {
  if (!json || !Array.isArray(json.refRates)) throw shape('The New York Fed response has no refRates list.');
  return json.refRates.filter((r) => r?.type === 'SOFR').map((r) => {
    if (!isYmd(r.effectiveDate) || typeof r.percentRate !== 'number' || !Number.isFinite(r.percentRate)) throw shape('A SOFR row lacks effectiveDate or percentRate.');
    return { date: r.effectiveDate, value: r.percentRate };
  });
}

// FDIC BankFind, aggregated: { data: [{ data: { REPDTE: "20260930", count, sum_FIELD... } }] }. The API silently drops a field name it
// does not know (src/sources/fdic.mjs quirk 2), so every asked-for sum must be present. A quarter still being filed has far fewer
// banks than the one before; it is returned under `partial` and never used.
export function parseFdicAggregate(json, fields, { minCountShare = 0.9 } = {}) {
  if (!json || !Array.isArray(json.data)) throw shape('The FDIC response has no data list.');
  const rows = json.data.map((x) => x?.data).map((d) => {
    const rep = String(d?.REPDTE ?? '');
    const date = `${rep.slice(0, 4)}-${rep.slice(4, 6)}-${rep.slice(6, 8)}`;
    if (!isYmd(date) || !Number.isFinite(d.count)) throw shape('An FDIC aggregate row lacks REPDTE or count.');
    const missing = fields.filter((f) => !Number.isFinite(d[`sum_${f}`]));
    if (missing.length) throw shape(`The FDIC aggregate for ${date} lacks ${missing.join(', ')}.`);
    return { date, count: d.count, sums: Object.fromEntries(fields.map((f) => [f, d[`sum_${f}`]])) };
  }).sort((a, b) => a.date.localeCompare(b.date));
  const complete = rows.filter((r, i) => i === 0 || r.count >= minCountShare * rows[i - 1].count);
  return { quarters: complete, partial: rows.filter((r) => !complete.includes(r)).map((r) => r.date) };
}

// The Federal Reserve's delinquency table: a row per quarter (<th id="date1">2026:3</th>), a cell per column, the column named in the
// cell's headers attribute (headers="RE DOMESTIC RECI date1"). RECI is "Real estate loans, booked in domestic offices, Commercial".
export function parseFedDelinquencyHtml(html, column = 'RECI') {
  const header = new RegExp(`<th[^>]*\\bid="${column}"[^>]*>([^<]*)`).exec(String(html ?? ''));
  if (!header || !/commercial/i.test(header[1])) throw shape(`The Federal Reserve table has no "${column}" (commercial real estate) column.`);
  const out = [];
  for (const row of html.matchAll(/<th id="(date\d+)">(\d{4}):([1-4])<\/th>/g)) {
    const cell = new RegExp(`<td[^>]*headers="[^"]*\\b${column}\\s+${row[1]}"[^>]*>([^<]*)<`).exec(html);
    const value = Number(String(cell?.[1] ?? '').replace(/&nbsp;/g, '').trim() || NaN);
    if (Number.isFinite(value)) out.push({ date: `${row[2]}-${QUARTER_END[row[3]]}`, value });
  }
  if (!out.length) throw shape('The Federal Reserve table has no dated rows.');
  return out;
}

// FRED series/observations JSON: { observations: [{ date, value: "8.8" }] }. A value that is not a number (FRED writes "." for a
// missing one) is skipped.
export function parseFredObservations(json) {
  if (!json || !Array.isArray(json.observations)) throw shape('The FRED response has no observations list.');
  return json.observations.filter((o) => isYmd(o?.date) && String(o.value ?? '').trim() !== '' && Number.isFinite(Number(o.value))).map((o) => ({ date: o.date, value: Number(o.value) }));
}

// ---- Adapters: each returns { seriesId: { observations } | { error } } for the series it was asked for. ----------------------------------

const readJsonText = (text, what) => { try { return JSON.parse(text); } catch { throw shape(`${what} did not answer with JSON.`); } };
const sumOf = (sums, fields) => fields.reduce((s, f) => s + sums[f], 0);

async function treasury({ source, defs, get, asOf }) {
  const year = Number(asOf.slice(0, 4));
  const rows = [];
  for (const y of [year - 1, year]) rows.push(...parseTreasuryYieldXml(await get(source.endpoint, { data: 'daily_treasury_yield_curve', field_tdr_date_value: y })));
  const has = (r, fields) => fields.every((f) => Number.isFinite(r.fields[f]));
  return Object.fromEntries(defs.map((d) => {
    const fields = d.fetch.minus ?? [d.fetch.field];
    const value = (r) => (d.fetch.minus ? round4(r.fields[fields[0]] - r.fields[fields[1]]) : r.fields[fields[0]]);
    return [d.id, { observations: rows.filter((r) => has(r, fields)).map((r) => ({ date: r.date, value: value(r) })) }];
  }));
}

async function nyfed({ source, defs, get, asOf, rules }) {
  const text = await get(source.endpoint, { startDate: daysBefore(asOf, rules.http.historyDays), endDate: asOf });
  const observations = parseNyFedSofr(readJsonText(text, 'The New York Fed'));
  return Object.fromEntries(defs.map((d) => [d.id, { observations }]));
}

async function fdic({ source, defs, get, asOf, rules }) {
  const fields = [...new Set(defs.flatMap((d) => [...d.fetch.numerator, ...d.fetch.denominator]))];
  const from = daysBefore(asOf, source.quarters * DAYS_PER_QUARTER).replaceAll('-', '');
  const text = await get(source.endpoint, { filters: `REPDTE:[${from} TO ${asOf.replaceAll('-', '')}]`, fields: 'REPDTE', agg_by: 'REPDTE', agg_sum_fields: fields.join(','), agg_limit: source.quarters + 4, limit: 1, format: 'json' });
  const { quarters } = parseFdicAggregate(readJsonText(text, 'The FDIC'), fields, { minCountShare: rules.http.minCountShare });
  return Object.fromEntries(defs.map((d) => {
    if (quarters.some((q) => !(sumOf(q.sums, d.fetch.denominator) > 0))) return [d.id, { error: 'A quarter has a zero denominator, so no rate was computed.' }];
    return [d.id, { observations: quarters.map((q) => ({ date: q.date, value: round4((100 * sumOf(q.sums, d.fetch.numerator)) / sumOf(q.sums, d.fetch.denominator)) })) }];
  }));
}

async function fedChargeoff({ source, defs, get }) {
  const observations = parseFedDelinquencyHtml(await get(source.endpoint), source.column);
  return Object.fromEntries(defs.map((d) => [d.id, { observations }]));
}

// The key rides on each request as a URL parameter and nowhere else: `say` strips it from any sentence that leaves this function.
async function fred({ source, defs, get, asOf, rules, env, say }) {
  if (source.enabled !== true) throw refusal('source_off', `FRED is switched off in macro-series.json (sources.fred.enabled): ${source.waitingOn ?? 'waiting on a principal\'s decision'} Nothing was requested; hand-import the figure from ${source.page}.`);
  const key = String(env?.[source.keyEnv] ?? '').trim();
  if (!FRED_KEY_RE.test(key)) throw refusal('missing_key', `No usable FRED key is set (${source.keyEnv}: 32 lowercase letters and digits), so nothing was requested.`);
  const out = {};
  for (const d of defs) {
    try {
      const text = await get(source.endpoint, { series_id: d.fetch.seriesId, api_key: key, file_type: 'json', observation_start: daysBefore(asOf, rules.http.historyDays) });
      out[d.id] = { observations: parseFredObservations(readJsonText(text, 'FRED')) };
    } catch (e) { out[d.id] = { error: say(e, key) }; }
  }
  return out;
}

const ADAPTERS = Object.freeze({ treasury, nyfed, fdic, fed_chargeoff: fedChargeoff, fred });
const MACRO_ADAPTER_ORDER = Object.freeze(Object.keys(ADAPTERS));

// ---- The run ---------------------------------------------------------------------------------------------------------------------

// A failure as one plain sentence. An HTTP error names the status and the address without its query (which may hold a key); any key is
// also stripped from whatever text is left.
function sentence(e, key = null) {
  const text = e instanceof HttpError && e.status ? `HTTP ${e.status} from ${String(e.url ?? '').split('?')[0]}` : String(e?.message ?? 'The request failed.');
  return key ? text.split(key).join('[key]') : text;
}

// One host's polite reader: robots.txt once (a 404 means no rules), then every request paced, capped and counted.
function reader({ rules, source, userAgent, fetchImpl, sleep, counter }) {
  let interval = Math.max(0, Number(source.minIntervalMs ?? 5000));
  let pace = pacer(interval, { sleep });
  let robots = null;
  const opts = () => ({ fetchImpl, sleep, userAgent, timeoutMs: rules.http.timeoutMs, retries: rules.http.retries, allowedHosts: source.hosts, pace: async () => { await pace(); counter.requests++; } });
  return async (url, params = {}) => {
    if (!robots) {
      await pace(); counter.requests++;
      try { robots = robotsFor(parseRobots((await getText(`${new URL(url).origin}/robots.txt`, {}, { ...opts(), maxBytes: 2_000_000 })).text), userAgent); }
      catch (e) { if (!(e instanceof HttpError && e.status === 404)) throw e; robots = { rules: [], crawlDelay: null }; }
      if (robots.crawlDelay !== null && robots.crawlDelay * 1000 > interval) { interval = robots.crawlDelay * 1000; pace = pacer(interval, { sleep }); }
    }
    const path = new URL(url).pathname;
    if (!robotsAllows(robots, path)) throw new Error(`robots.txt on ${new URL(url).host} disallows ${path}; nothing was read.`);
    await pace(); counter.requests++;
    const got = await getText(url, params, { ...opts(), maxBytes: source.maxBytes });
    if (got.truncated) throw new Error(`The response from ${new URL(url).host} was larger than the allowed ${source.maxBytes} bytes, so it was refused.`);
    return got.text;
  };
}

// Fetches the series whose public endpoints were confirmed, validates every figure against the same bounds as a hand import, and
// merges what passed. `only`: series ids to limit the run to. Returns a per-series report; it throws only for a caller's mistake
// (an unknown series id, no data folder).
export async function syncMacro({ dir, series: rules = loadMacroSeries(), fetchImpl = globalThis.fetch, env = process.env, now = new Date(), only = null, userAgent = null, sleep = realSleep }) {
  if (!dir) throw new Error('A private data folder (dir) is required.');
  const asOf = ymd(now);
  const unknown = (only ?? []).filter((id) => !seriesDef(rules, id));
  if (unknown.length) throw new Error(`Unknown series: ${unknown.join(', ')}. Known: ${rules.series.map((d) => d.id).join(', ')}.`);
  const wanted = rules.series.filter((d) => !only || only.includes(d.id));
  const report = {};
  const ua = String(userAgent ?? rules.http.userAgent ?? '').trim();
  const placeholder = !ua || /\[confirm/i.test(ua);
  for (const d of wanted) {
    const adapter = fetchAdapterOf(rules, d);
    // Asked for by name, a proprietary series is a refusal; in a run of everything it is simply not this function's to fill.
    if (isProprietary(rules, d)) report[d.id] = { outcome: only ? 'refused' : 'hand_import', adapter: null, error: `${d.id} is proprietary (${rules.sources[d.source].publishers.join(', ')}): it is never fetched or scraped. A principal imports the figure by hand with its citation.` };
    else if (!adapter) report[d.id] = { outcome: 'hand_import', adapter: null, error: `${d.id} has no confirmed public endpoint. Read it at ${rules.sources[d.source].page} and import it by hand.` };
    else if (placeholder) report[d.id] = { outcome: 'refused', adapter, error: 'macro-series.json http.userAgent is a placeholder. Requests name the firm; a principal fills it. Nothing was requested.' };
  }
  const counter = { requests: 0 };
  const accepted = [];
  for (const name of MACRO_ADAPTER_ORDER) {
    const defs = wanted.filter((d) => !report[d.id] && fetchAdapterOf(rules, d) === name);
    if (!defs.length) continue;
    const source = rules.sources[name];
    const before = counter.requests;
    const run = startRun({ source: `macro.${name}`, query: { series: defs.map((d) => d.id) }, now: new Date(now) });
    let results;
    try { results = await ADAPTERS[name]({ rules, source, defs, env, asOf, say: sentence, get: reader({ rules, source, userAgent: ua, fetchImpl, sleep, counter }) }); }
    catch (e) { results = Object.fromEntries(defs.map((d) => [d.id, { error: sentence(e, env?.[source.keyEnv] || null), refused: Boolean(e?.reason) }])); }
    for (const d of defs) {
      const r = results[d.id] ?? { error: 'The adapter returned nothing for this series.' };
      if (r.error) { report[d.id] = { outcome: r.refused ? 'refused' : 'failed', adapter: name, error: r.error }; continue; }
      try {
        const sourceUrl = rules.sources[d.source].page ?? source.page;
        const good = r.observations.filter((o) => o.date <= asOf).map((o) => normalizeObservation({ seriesId: d.id, date: o.date, value: o.value, sourceUrl }, { rules, now: asOf, via: 'fetch' }));
        if (!good.length) throw new Error('The source returned no observation.');
        const latest = good.reduce((a, b) => (a.date >= b.date ? a : b));
        accepted.push(...good);
        report[d.id] = { outcome: 'ok', adapter: name, observations: good.length, latest: { date: latest.date, value: latest.value } };
      } catch (e) { report[d.id] = { outcome: 'failed', adapter: name, error: `${sentence(e)} Nothing was stored for this series.` }; }
    }
    const failed = defs.filter((d) => report[d.id].outcome !== 'ok');
    finishRun(dir, run, { now: new Date(now), rowsRead: defs.reduce((n, d) => n + (report[d.id].observations ?? 0), 0), outcome: failed.length === defs.length ? 'failed' : undefined, errors: failed.map((d) => `${d.id}: ${report[d.id].error}`), notes: [`${counter.requests - before} request(s)`] });
  }
  const stored = accepted.length ? mergeObservations({ dir, rules, observations: accepted, by: 'sync', now: asOf }) : { added: 0, updated: 0, unchanged: 0, revised: [], total: null };
  const outcomes = Object.values(report).map((r) => r.outcome);
  const ok = outcomes.filter((o) => o === 'ok').length;
  const bad = outcomes.filter((o) => o === 'failed' || o === 'refused').length;
  return {
    outcome: ok && !bad ? 'ok' : ok ? 'partial' : bad ? 'failed' : 'nothing_to_fetch',
    asOf, requests: counter.requests, series: report, stored,
    errors: Object.entries(report).filter(([, r]) => r.outcome === 'failed' || r.outcome === 'refused').map(([id, r]) => `${id}: ${r.error}`),
  };
}
