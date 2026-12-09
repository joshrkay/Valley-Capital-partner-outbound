// SBA 504 first mortgages: the fetch (docs/sba-504.md; docs/data-sources.md 2.8; the shared parts are in src/sba504.mjs).
//
// WHAT WAS CHECKED LIVE on 2026-12-09:
//   - https://data.sba.gov/data.json is a Project Open Data catalogue (JSON, about 90 KB). One dataset in it, identifier SBA-OHA-2016-08-001,
//     "7(a) & 504 FOIA", licence https://www.usa.gov/publicdomain/label/1.0/ (the U.S. government's public-domain label), updated every
//     three months ("R/P3M"). Its `distribution` entries carry a `title` ("FOIA - 504 (FY2010-Present) as of September 30, 2026") and a
//     `downloadURL`. The two 504 files are CSV, 54 MB and 60 MB. The file names change every quarter (FOIA_504_FY2010_Present_asof_260930.csv),
//     so they are never written here: each run reads the catalogue and takes the distributions whose title matches config.sba504.filePattern.
//   - The CKAN-style /api/3/action/... endpoints answer 404 and are not used.
//   - robots.txt: "User-agent: *", no Crawl-delay, and nothing disallows /data.json or /sites/default/files/uploaded_resources/. The run reads
//     robots.txt each time and refuses a path it disallows.
//   - The files are UTF-8 (src/sba504.mjs decodeFile), CRLF line ends, every field double-quoted.
//
// GENTLE BY DESIGN. A run first reads the catalogue (one small request) and does nothing more when the as-of date it shows is the one already
// stored, unless `force` is set. Only then are the two big files downloaded, one request each, spaced config.sba504.minIntervalMs apart.
// On the command line the downloaded files are kept in a cache folder inside the data folder (cache/sba504/<as-of date>/), so a search does
// not download them again; `force` refreshes them. On the platform nothing but JSON and logs can be stored (a unit of work holds documents,
// not raw files), so a job downloads, reads and keeps only its result.
//
// The User-Agent is config.sba504.userAgent: the firm's name and its web site, no person and no email address.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { getJson, getText, getBytes, realSleep, HttpError } from './http.mjs';
import { startRun, finishRun, sourceBlock } from './runlog.mjs';
import { parseRobots, robotsFor, robotsAllows } from './fdicsales.mjs';
import { readJson, writeJson } from '../store.mjs';
import { fdicPaths } from './fdic.mjs';
import { loadAliases } from '../candidates.mjs';
import {
  sba504Rules, sba504Paths, readSba504State, readSba504Loans, readTable, decodeFile, createSearch, resolveFilters, summarizeLoans, lenderMatcher, diffLoans, writeLoanDiff,
  buildSba504Index, saveSearch, describeFilters, REQUIRED_COLUMNS, tidy, createBase, baseDocuments, writeBase,
} from '../sba504.mjs';

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
export function sba504UserAgent(cfg) {
  const ua = String(cfg?.userAgent ?? '').trim();
  if (!ua || /\[confirm/i.test(ua)) throw new Error('config.json sba504.userAgent is a placeholder. Requests name the firm and its web site.');
  if (EMAIL.test(ua)) throw new Error('config.json sba504.userAgent holds an email address. Name the firm and its web site, with no person and no address.');
  return ua;
}

// ---- The catalogue ----------------------------------------------------------------------------------------------------------------------
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const pad = (n) => String(n).padStart(2, '0');
// "FOIA - 504 (FY2010-Present) as of September 30, 2026" -> 2026-09-30; the file name's "asof_260930" is the fallback.
export function asOfOf({ title, url }) {
  const m = /as of\s+([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})/i.exec(String(title ?? ''));
  if (m && MONTHS.includes(m[1].toLowerCase())) return `${m[3]}-${pad(MONTHS.indexOf(m[1].toLowerCase()) + 1)}-${pad(Number(m[2]))}`;
  const f = /asof_(\d{2})(\d{2})(\d{2})/i.exec(String(url ?? ''));
  return f ? `20${f[1]}-${f[2]}-${f[3]}` : null;
}

// The catalogue's dataset, and its 504 distributions. Returns { files: [{ title, url, name, asOf }], asOf, license, modified, title, problems: [] }.
export function readCatalogue(json, cfg) {
  const problems = [];
  const ds = (json?.dataset ?? []).find((d) => d?.identifier === cfg.datasetId);
  if (!ds) return { files: [], asOf: null, problems: [`The catalogue has no dataset ${cfg.datasetId}.`] };
  const re = new RegExp(cfg.filePattern, 'i');
  const hosts = new Set(cfg.hosts);
  const files = [];
  for (const d of ds.distribution ?? []) {
    if (!re.test(String(d?.title ?? '')) || !/csv/i.test(String(d?.format ?? d?.mediaType ?? ''))) continue;
    let u;
    try { u = new URL(String(d.downloadURL)); } catch { problems.push(`A 504 distribution has no readable downloadURL.`); continue; }
    if (u.protocol !== 'https:' || !hosts.has(u.host)) { problems.push(`A 504 file is on ${u.host}, not a host config.sba504.hosts allows; it was not read.`); continue; }
    files.push({ title: String(d.title), url: u.toString(), name: u.pathname.split('/').pop(), asOf: asOfOf({ title: d.title, url: u.toString() }) });
  }
  if (!files.length) problems.push('The catalogue lists no 504 file (no distribution title matches the file pattern).');
  const dates = [...new Set(files.map((f) => f.asOf))];
  if (files.length && (dates.length !== 1 || !dates[0])) problems.push(`The 504 files do not show one as-of date (${dates.map((x) => x ?? 'none').join(', ')}).`);
  return { files, asOf: dates.length === 1 ? dates[0] : null, license: ds.license ?? null, modified: ds.modified ?? null, title: ds.title ?? null, periodicity: ds.accrualPeriodicity ?? null, problems };
}

// ---- The files, from the cache or the site ---------------------------------------------------------------------------------------------
const cacheFolder = (cacheDir, asOf) => join(cacheDir, asOf);
// The newest as-of date with files in the cache (for a search that must not touch the network).
export function newestCached(cacheDir) {
  if (!cacheDir || !existsSync(cacheDir)) return null;
  const d = readdirSync(cacheDir).filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n) && readdirSync(join(cacheDir, n)).some((f) => f.endsWith('.csv'))).sort().at(-1);
  return d ? { asOf: d, files: readdirSync(join(cacheDir, d)).filter((f) => f.endsWith('.csv')).sort() } : null;
}

// Yields each file as { name, text, encoding, bytes, sha256, rows? , from: 'cache' | 'download' }, one at a time, so the caller can read it and let it go.
async function* eachFile({ found, cfg, ctx, cacheDir, force }) {
  for (const f of found.files) {
    const cached = cacheDir ? join(cacheFolder(cacheDir, found.asOf), f.name) : null;
    let bytes, from;
    if (cached && !force && existsSync(cached)) { bytes = readFileSync(cached); from = 'cache'; }
    else {
      if (ctx.offline) throw new Error(`${f.name} is not in the cache and this run may not use the network.`);
      if (!ctx.allowed(new URL(f.url).pathname)) throw new Error(`robots.txt disallows ${new URL(f.url).pathname}; nothing was read.`);
      await ctx.pace(); ctx.requests++;
      const got = await getBytes(f.url, {}, { ...ctx.opts, maxBytes: cfg.maxBytes, timeoutMs: cfg.timeoutMs });
      if (got.truncated) throw new Error(`${f.name} is larger than config.json sba504.maxBytes (${cfg.maxBytes}); nothing was read.`);
      bytes = got.bytes; from = 'download';
      if (cached) {
        mkdirSync(cacheFolder(cacheDir, found.asOf), { recursive: true });
        const tmp = `${cached}.tmp-${process.pid}`;
        writeFileSync(tmp, bytes); renameSync(tmp, cached);
      }
    }
    yield { name: f.name, url: f.url, title: f.title, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), from, ...decodeFile(bytes) };
  }
  // The cache keeps the newest as-of date only: older files are 114 MB a quarter.
  if (cacheDir && existsSync(cacheDir)) for (const n of readdirSync(cacheDir)) if (/^\d{4}-\d{2}-\d{2}$/.test(n) && n < found.asOf) rmSync(join(cacheDir, n), { recursive: true, force: true });
}

// What a run needs from the site: the catalogue, then each file. `ctx` carries the pacing, the robots rules and the request count.
async function openSite({ cfg, ua, fetchImpl, sleep, nowMs, offline = false }) {
  const interval = Math.max(0, Number(cfg.minIntervalMs ?? 5000));
  let last = -Infinity;
  const ctx = { requests: 0, offline, opts: { fetchImpl, userAgent: ua, sleep, retries: 2 }, interval,
    pace: async () => { const wait = last + interval - nowMs(); if (wait > 0) await sleep(wait); last = nowMs(); },
    allowed: () => true };
  if (offline) return ctx;
  const origin = new URL(cfg.catalogueUrl).origin;
  let robots = { rules: [], crawlDelay: null };
  await ctx.pace(); ctx.requests++;
  try { robots = robotsFor(parseRobots((await getText(`${origin}/robots.txt`, {}, { ...ctx.opts, maxBytes: 2_000_000 })).text), ua); }
  catch (e) { if (!(e instanceof HttpError && e.status === 404)) throw e; }
  if (robots.crawlDelay !== null) ctx.interval = Math.max(ctx.interval, robots.crawlDelay * 1000);
  const wait = ctx.interval;
  ctx.pace = async () => { const w = last + wait - nowMs(); if (w > 0) await sleep(w); last = nowMs(); };
  ctx.allowed = (path) => robotsAllows(robots, path);
  return ctx;
}

async function readCatalogueFrom({ cfg, ctx }) {
  if (!ctx.allowed(new URL(cfg.catalogueUrl).pathname)) throw new Error(`robots.txt disallows ${new URL(cfg.catalogueUrl).pathname}; nothing was read.`);
  await ctx.pace(); ctx.requests++;
  return readCatalogue(await getJson(cfg.catalogueUrl, {}, ctx.opts), cfg);
}

// ---- The standing view -----------------------------------------------------------------------------------------------------------------
// runSba504: reads the catalogue; does nothing more when its as-of date is the one stored (unless force); else reads the files, applies
// the standing filters (the search with no filters), writes the loans, the quarter's change, each bank's file and the review list. The
// result says which happened: action 'unchanged' (nothing downloaded) or 'pulled' (and whether it was forced).
export async function runSba504({ dir, sba504: cfg, buybox, metros, force = false, cacheDir = null, institutions, aliases, fetchImpl = globalThis.fetch, now = new Date(), clock = () => new Date(), sleep = realSleep, nowMs = () => Date.now() }) {
  const ua = sba504UserAgent(cfg);
  const rules = sba504Rules({ config: cfg, buybox, metros });
  const run = startRun({ source: 'sba504', query: { standing: true }, now });
  const P = sba504Paths(dir);
  const counts = { requests: 0, files: 0, rows: 0 };
  const notes = [], errors = [];
  const fail = (msg, extra = {}) => {
    const line = finishRun(dir, run, { rowsRead: counts.rows, outcome: 'failed', errors: [msg], notes, now: clock() });
    return { runId: run.runId, outcome: 'failed', action: 'failed', forced: !!force, ...counts, errors: line.errors, ...extra };
  };
  let ctx;
  try {
    ctx = await openSite({ cfg, ua, fetchImpl, sleep, nowMs });
    const found = await readCatalogueFrom({ cfg, ctx });
    counts.requests = ctx.requests;
    if (found.problems.length) return fail(found.problems.join(' '));
    const state = readSba504State(dir);
    // Unchanged only when the standing view AND the base are both of this file's date (a store from before the base existed is pulled once more).
    if (!force && state.asOf === found.asOf && state.base?.asOf === found.asOf) {
      notes.push(`The catalogue shows as-of date ${found.asOf}, the one already stored: nothing was downloaded.`);
      const line = finishRun(dir, run, { rowsRead: 0, quiet: true, notes, now: clock() });
      return { runId: run.runId, outcome: line.outcome, action: 'unchanged', pulled: false, forced: false, asOf: found.asOf, stored: state.asOf, ...counts, notes };
    }
    // Read the files, one at a time, applying the standing filters (no filters given) and following every stored loan.
    const stored = readSba504Loans(dir);
    const inst = institutions ?? readJson(fdicPaths(dir).institutions, {});
    const search = createSearch(resolveFilters({}, rules), rules, { stored });
    const base = createBase(rules, { asOf: found.asOf });
    const fileInfo = [];
    for await (const f of eachFile({ found, cfg, ctx, cacheDir, force })) {
      const table = readTable(f.text);
      if (table.missing.length) return fail(`${f.name} has no column ${table.missing.map((c) => `"${c}"`).join(', ')} (it has: ${table.header.length} columns). The format may have changed; nothing was written.`);
      if (table.unknown.length) notes.push(`${f.name}: ${table.unknown.length} column(s) the dictionary does not list: ${table.unknown.slice(0, 5).join(', ')}`);
      const first = tidy(table.rows[0]?.[table.at.AsOfDate]).slice(0, 10);
      if (first && first !== found.asOf) notes.push(`${f.name}: its AsOfDate column says ${first}, the catalogue ${found.asOf}`);
      if (f.encoding !== 'utf-8') notes.push(`${f.name}: ${f.encoding}`);
      counts.files++; counts.rows += table.rows.length;
      fileInfo.push({ name: f.name, title: f.title, asOf: found.asOf, bytes: f.bytes, sha256: f.sha256, rows: table.rows.length, from: f.from });
      search.addTable(table);
      base.addTable(table);
    }
    counts.requests = ctx.requests;
    if (!counts.rows) return fail('The 504 files held no rows; nothing was written.');
    const { loans: records, counts: sc } = search.finish();
    // The base (docs/sba-504.md, "The base"): built from the same rows. A metro over the cap fails this step loudly; the standing view is
    // still written, the state says the base is not of this file's date, and the run is marked failed.
    let baseDocs = null, baseError = null;
    try { baseDocs = baseDocuments(base.finish(), { rules, asOf: found.asOf, runId: run.runId, now }); } catch (e) { baseError = String(e.message).slice(0, 500); }
    const fetchedAt = now.toISOString();
    const source = sourceBlock({ source: 'sba504', endpoint: cfg.catalogueUrl, query: { datasetId: cfg.datasetId }, recordId: found.asOf, period: found.asOf, fetchedAt, runId: run.runId });
    const diff = diffLoans(stored, records, { asOf: found.asOf, previousAsOf: state.asOf, runId: run.runId, now, source });
    // Guard: a file that yields nothing in the buy box, when loans are stored, is a broken read, not an empty market.
    const suspect = sc.size === 0 && Object.keys(stored).length > 0;
    if (suspect) notes.push('No active loan in the buy box was found, though loans are stored: the file or the rule file may have changed. Nothing was written.');
    else {
      writeLoanDiff(dir, diff, { runId: run.runId, asOf: found.asOf });
      const baseWritten = baseDocs ? writeBase(dir, baseDocs) : null;
      const baseState = baseDocs ? { asOf: found.asOf, builtAt: fetchedAt, runId: run.runId, keep: baseDocs[0].keep, rows: base.finish().counts, metros: baseWritten.metros, error: null }
        : { ...(state.base ?? {}), error: baseError, failedAsOf: found.asOf };
      writeJson(P.state, { ...state, asOf: found.asOf, baselineAsOf: state.baselineAsOf ?? found.asOf, base: baseState,
        catalogue: { url: cfg.catalogueUrl, datasetId: cfg.datasetId, title: found.title, license: found.license, modified: found.modified, periodicity: found.periodicity, files: fileInfo },
        lastPull: { at: fetchedAt, runId: run.runId, asOf: found.asOf, forced: !!force, baseline: diff.baseline, rows: counts.rows, matchedFilters: sc.size, followed: sc.followed, duplicateIds: sc.duplicateIds,
          added: diff.added.length, changed: diff.changed.length, statusChanged: diff.statusChanges.length, unlisted: diff.newlyUnlisted.length, unchanged: diff.unchanged.length, stages: { place: sc.place, sector: sc.sector, status: sc.status, size: sc.size } } });
    }
    const index = suspect ? null : buildSba504Index({ dir, rules, now, runId: run.runId, institutions: inst, aliases });
    if (baseError && !suspect) notes.push(`base: ${baseError}`);
    const line = finishRun(dir, run, { rowsRead: counts.rows, rowsWritten: suspect ? 0 : diff.added.length + diff.changed.length, rowsChanged: diff.changed.length, suspect, notes,
      ...(baseError && !suspect ? { outcome: 'failed', errors: [baseError] } : {}), now: clock() });
    return { runId: run.runId, outcome: line.outcome, action: 'pulled', ...(baseError && !suspect ? { errors: line.errors } : {}), base: baseDocs ? { loans: baseDocs.reduce((n, d) => n + d.loans.length, 0), metros: baseDocs.map((d) => ({ cbsa: d.cbsa, label: d.label, loans: d.loans.length })) } : null, baseError, pulled: true, forced: !!force, asOf: found.asOf, ...counts, stages: { rows: sc.rows, place: sc.place, sector: sc.sector, status: sc.status, size: sc.size },
      added: diff.added.length, changed: diff.changed.length, statusChanged: diff.statusChanges.length, unlisted: diff.newlyUnlisted.length, baseline: diff.baseline, duplicateIds: sc.duplicateIds, index, notes, files: fileInfo.map(({ name, bytes, rows, from }) => ({ name, bytes, rows, from })) };
  } catch (e) {
    return fail(`${e.message}`.slice(0, 500));
  }
}

// ---- An ad hoc search -------------------------------------------------------------------------------------------------------------------
// runSba504Search: the same search with a principal's filters. Reads the files (the cache when there is one, else a download that is not
// kept), writes nothing but a saved search, when a name is given and the result is under the cap. No diff, no change log, and the
// standing view is not touched. `offline` uses the newest cached files and makes no request at all.
export async function runSba504Search({ dir, sba504: cfg, buybox, metros, filters = {}, name = null, force = false, offline = false, cacheDir = null, institutions, aliases, fetchImpl = globalThis.fetch, now = new Date(), clock = () => new Date(), sleep = realSleep, nowMs = () => Date.now() }) {
  const ua = sba504UserAgent(cfg);
  const rules = sba504Rules({ config: cfg, buybox, metros });
  const resolved = resolveFilters(filters, rules);   // refused before anything is requested
  const run = startRun({ source: 'sba504', query: { search: name ?? null, filters: resolved.given }, now });
  const counts = { requests: 0, files: 0, rows: 0 };
  const notes = [];
  const fail = (msg) => { const line = finishRun(dir, run, { rowsRead: counts.rows, outcome: 'failed', errors: [msg], notes, now: clock() }); return { runId: run.runId, outcome: 'failed', action: 'failed', ...counts, errors: line.errors }; };
  try {
    const ctx = await openSite({ cfg, ua, fetchImpl, sleep, nowMs, offline });
    let found;
    if (offline) {
      const c = newestCached(cacheDir);
      if (!c) return fail('No cached file to search: run a search or the pull once with the network first.');
      found = { asOf: c.asOf, files: c.files.map((n) => ({ name: n, url: null, title: n })), problems: [] };
    } else found = await readCatalogueFrom({ cfg, ctx });
    if (found.problems.length) return fail(found.problems.join(' '));
    const inst = institutions ?? readJson(fdicPaths(dir).institutions, {});
    const al = aliases ?? loadAliases(dir);
    const match = lenderMatcher({ institutions: inst, aliases: al });
    const search = createSearch(resolved, rules, { matchOf: (lender, state) => match(lender, state) });
    const fileInfo = [];
    for await (const f of eachFile({ found, cfg, ctx, cacheDir, force })) {
      const table = readTable(f.text);
      if (table.missing.length) return fail(`${f.name} has no column ${table.missing.map((c) => `"${c}"`).join(', ')}; the format may have changed.`);
      counts.files++; counts.rows += table.rows.length;
      fileInfo.push({ name: f.name, from: f.from, rows: table.rows.length });
      search.addTable(table);
    }
    counts.requests = ctx.requests;
    const { loans, counts: sc } = search.finish();
    const sum = summarizeLoans(loans, { match, institutions: inst });
    const result = { filters: resolved, loans, perBank: sum.perBank, review: sum.review, setAside: sum.setAside, counts: sc, totals: sum.totals };
    const saved = name ? saveSearch({ dir, name, result, asOf: found.asOf, runId: run.runId, now, rules, match }) : null;
    if (saved && !saved.stored) notes.push(`not stored: ${saved.found} loans, over the cap of ${saved.cap}`);
    const line = finishRun(dir, run, { rowsRead: counts.rows, rowsWritten: saved?.stored ? 1 : 0, notes, quiet: true, now: clock() });
    return { runId: run.runId, outcome: line.outcome, action: 'searched', asOf: found.asOf, filters: describeFilters(resolved), ...counts, files: fileInfo, stages: sc, totals: sum.totals, result, saved, notes };
  } catch (e) {
    return fail(`${e.message}`.slice(0, 500));
  }
}

// ---- The base alone, from the cached files ---------------------------------------------------------------------------------------------
// runSba504Base: rebuilds sba504/base/ from the newest cached raw files (cache/sba504/<as-of date>/), with no request at all, for a data
// folder whose standing view is already of that date or whose base rules have changed. It writes the base and its record in the state
// (the as-of date the files carry) and nothing else: the standing view, the change log and the bank files are not touched.
export function runSba504Base({ dir, sba504: cfg, buybox, metros, cacheDir, now = new Date() }) {
  const rules = sba504Rules({ config: cfg, buybox, metros });
  const c = newestCached(cacheDir);
  if (!c) throw new Error('No cached file to read: pull the SBA 504 files once first (outbound sources run sba504), on this machine.');
  const run = startRun({ source: 'sba504', query: { base: true }, now });
  const base = createBase(rules, { asOf: c.asOf });
  let rows = 0;
  for (const name of c.files) {
    const { text } = decodeFile(readFileSync(join(cacheDir, c.asOf, name)));
    const table = readTable(text);
    if (table.missing.length) throw new Error(`${name} has no column ${table.missing.map((x) => `"${x}"`).join(', ')}; the format may have changed.`);
    rows += table.rows.length;
    base.addTable(table);
  }
  const built = base.finish();
  const docs = baseDocuments(built, { rules, asOf: c.asOf, runId: run.runId, now });
  const written = writeBase(dir, docs);
  const state = readSba504State(dir);
  writeJson(sba504Paths(dir).state, { ...state, base: { asOf: c.asOf, builtAt: now.toISOString(), runId: run.runId, keep: docs[0].keep, rows: built.counts, metros: written.metros, error: null } });
  finishRun(dir, run, { rowsRead: rows, rowsWritten: written.written, quiet: true, notes: [`base rebuilt from the cache (${c.asOf})`], now });
  return { runId: run.runId, asOf: c.asOf, rows, written: written.written, counts: built.counts, metros: written.metros, standingAsOf: state.asOf };
}
