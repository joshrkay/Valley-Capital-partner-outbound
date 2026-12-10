// The platform's worker (PRD E12-S4): takes queued jobs one at a time and runs the same engine functions the command line runs, each
// inside a unit of work, so a ten-minute research run never sits inside a web request. A job's stored result holds counts and
// statuses, never names or message text, because the worker's output also lands in scheduled-job logs.
import { join } from 'node:path';
import { LOADS } from '../uow.mjs';
import { readJson } from '../store.mjs';
import { runFdic } from '../sources/fdic.mjs';
import { runEdgar } from '../sources/edgar.mjs';
import { runFilings, loadFilingRules } from '../sources/filings.mjs';
import { runFdicSales } from '../sources/fdicsales.mjs';
import { runSba504, runSba504Search } from '../sources/sba504.mjs';
import { sba504Rules, jobParams } from '../sba504.mjs';
import { censusKey, planArea, fetchArea, applyArea, readAreaState } from '../sources/area.mjs';
import { loadAreaRules, metroArray } from '../area.mjs';
import { runEnforcement } from '../sources/enforcement.mjs';
import { runOccOrders } from '../sources/occorders.mjs';
import { runMergerApps } from '../sources/mergerapps.mjs';
import { buildLedger } from '../sales.mjs';
import { writeRegistry } from '../intermediaries.mjs';
import { runScoring } from '../score.mjs';
import { runTriage, triageLoads, triageSummary, ymd } from '../triage.mjs';
import { runSweepOn, sweepSummary, resolveLane, sweepConfig } from '../sweep.mjs';
import { runBriefer } from '../research.mjs';
import { loadEvents } from '../events.mjs';
import { runDrafter } from '../draft.mjs';
import { loadContext } from '../guard.mjs';
import { researchGate } from '../pilot.mjs';
import { runCallPrep, runCallExtract, callLoads, needDate } from '../calls.mjs';
import { runNoticeSource, enabledSourceIds } from '../sources/notices.mjs';
import { COUNTY_SOURCES } from '../counties.mjs';
import { buildCmbsLinks } from '../cmbslinks.mjs';
import { lookupParcels } from '../parcels.mjs';
import { realSleep } from '../sources/http.mjs';
import { buildPeople, seatTable, accountsAt, bankKeysWithAccounts, peopleLoads, loadPeopleRules, suppressionEntries } from '../people.mjs';

export const JOB_KINDS = ['sources.fdic', 'sources.edgar', 'sources.filings', 'sources.fdicsales', 'sources.sba504', 'sources.enforcement', 'sources.mergerapps', 'loans.watch', 'score.run', 'triage.run', 'sweep.run', 'research.run', 'draft.run', 'call.prep', 'call.extract', 'people.build', 'sources.area'];
const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const CHANNELS = ['email', 'letter', 'call', 'linkedin_note'];

// One county's run, in counts only: no name, no address, no document link (docs/county-loans.md).
const countySummary = (id, r) => ({ source: id, outcome: r.outcome, listed: r.listed ?? null, read: r.read ?? null, added: r.added ?? null, changed: r.changed ?? null,
  fetched: r.fetched ?? null, held: r.held ?? null, deferred: r.deferred ?? null, requests: r.requests ?? null, blocked: !!r.blocked, missingFields: r.missingFields ?? null,
  inScope: r.inScope ?? null, outOfScope: r.outOfScope ?? null, matchedDocuments: r.index?.matchedDocuments ?? null, eventsNew: r.index?.eventsNew ?? null, review: r.index?.review ?? null,
  ...(r.parcels ? { parcels: parcelSummary(r.parcels) } : {}), ...(r.errors?.length ? { error: String(r.errors[0]).slice(0, 300) } : {}) });
// The parcel lookup of a county run (src/parcels.mjs), in counts only: no address, no parcel number.
const parcelSummary = (p) => ({ outcome: p.outcome, looked: p.looked ?? 0, matched: p.matched ?? 0, ambiguous: p.ambiguous ?? 0, unmatched: p.unmatched ?? 0, noAddress: p.noAddress ?? 0,
  noPlace: p.noPlace ?? 0, failed: p.failed ?? 0, requests: p.requests ?? 0, ...(p.error ? { error: String(p.error).slice(0, 300) } : {}) });

// The county watchers: every enabled source (enabledSourceIds: those config.counties.watch lists and config.counties.sources does not
// mark not enabled, and those it marks enabled), each in its own unit of work, one after another. Jefferson and Douglas, registered and
// not enabled, are not read; enabling one in config.counties.sources adds it here with no other change. A source its gate refuses (no
// decision, the terms recheck date passed, a recorded block) is reported as refused; the others still run. After reading a county, the
// run looks up the parcel record of each document it added or changed (src/parcels.mjs; only a county with a parcel source, Jefferson),
// inside the same unit of work and before the index; a lookup that fails is counted in the county's `parcels` and never fails its run.
export async function watchCounties({ client, rules, deps = {}, registry = COUNTY_SOURCES }) {
  const counties = rules.config.counties ?? {};
  const out = [];
  for (const id of enabledSourceIds(counties)) {
    const source = registry[id];
    if (!source) { out.push({ source: id, outcome: 'refused', error: `No county source "${id}" is registered (src/counties.mjs).` }); continue; }
    try {
      const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
      const parcels = (args) => lookupParcels({ ...args, counties, fetchImpl, sleep: deps.sleep ?? realSleep, ...(deps.nowMs ? { nowMs: deps.nowMs } : {}) });
      const { result } = await client.unitOfWork(LOADS.loans, (dir) => runNoticeSource({ dir, source, counties, fetchImpl, now: deps.now?.() ?? new Date(), parcels,
        ...(deps.sleep ? { sleep: deps.sleep } : {}), ...(deps.nowMs ? { nowMs: deps.nowMs } : {}), ...(deps.pdfToText ? { pdfToText: deps.pdfToText } : {}) }), { retries: 0 });
      out.push(countySummary(id, result));
    } catch (e) { out.push({ source: id, outcome: 'refused', error: String(e.message ?? e).slice(0, 300) }); }
  }
  return out;
}

// The CMBS links of county filings (docs/county-loans.md section 9, src/cmbslinks.mjs), rebuilt in their own unit of work from what the
// county watchers and the EDGAR pull stored: after loans.watch and after sources.edgar, as the sale ledger is after the pull. No network.
// Counts only; a failure is reported as one, with its message, and fails the job.
export async function rebuildCmbsLinks({ client, deps = {} }) {
  try {
    const { result } = await client.unitOfWork(LOADS.cmbs, (dir) => buildCmbsLinks({ dir, now: deps.now?.() ?? new Date() }));
    return { outcome: 'ok', documents: result.documents, named: result.named, linked: result.linked, notFound: result.notFound, unconfirmed: result.unconfirmed, outOfScope: result.outOfScope, byReason: result.byReason, written: result.written };
  } catch (e) { return { outcome: 'failed', error: String(e.message ?? e).slice(0, 300) }; }
}

// The SBA 504 job's result, in counts and statuses only: no filter text, no lender, no borrower, no address (docs/sba-504.md).
const sba504Summary = (r, params) => ({ outcome: r.outcome, action: r.action, asOf: r.asOf ?? null, forced: !!params.force, files: Array.isArray(r.files) ? r.files.length : r.files ?? null, rows: r.rows ?? null, requests: r.requests ?? null,
  ...(params.filters ? { search: true, filterKeys: Object.keys(params.filters).sort(), stages: r.stages ?? null, projects: r.totals?.projects ?? null, matched: r.totals?.matched ?? null, stored: r.saved?.stored ?? false, found: r.saved?.found ?? r.totals?.projects ?? null, cap: r.saved?.cap ?? null }
    : { added: r.added ?? null, changed: r.changed ?? null, statusChanged: r.statusChanged ?? null, unlisted: r.unlisted ?? null, baseline: r.baseline ?? null, stages: r.stages ?? null,
      matched: r.index?.matched ?? null, ambiguous: r.index?.ambiguous ?? null, unmatched: r.index?.unmatched ?? null, banks: r.index?.banks ?? null, review: r.index?.review ?? null }),
  ...(r.errors?.length ? { error: String(r.errors[0]).slice(0, 300) } : {}) });

// Counts only, for a job's stored result.
const ledgerSummary = (l) => (l ? { outcome: l.outcome, events: l.events ?? null, added: l.added ?? null, unsupported: l.unsupported ?? null, byKind: l.byKind ?? null } : null);

// The people directory (docs/people-directory.md), built on the platform. Its stored result holds NUMBERS ONLY: the worker's logs are public, and the
// build knows refused names, titles, page addresses and hosts that only the person running the CLI may see. Nothing of those is returned here, and a
// failure is reported as a code, never as the error's text (which can hold a path, and so a bank key).
const BANK_KEY = /^fdic:\d{1,10}$/;
const failureCode = (e) => {
  const m = String(e?.message ?? e);
  if (/suppression list \(suppression\.json\) cannot be read/i.test(m)) return 'suppression_unreadable';
  if (/cannot be read, so it was not overwritten/.test(m)) return 'directory_unreadable';
  if (/Conflict|changed since it was loaded|created by someone else/i.test(m)) return 'conflict';
  if (/Nothing to build/.test(m)) return 'nothing_to_build';
  return 'error';
};
export async function runPeopleBuild({ client, rules, params = {}, deps = {} }) {
  const keys = Object.keys(params ?? {}).filter((k) => params[k] !== undefined);
  if (keys.some((k) => k !== 'bank') || (keys.includes('bank') && !BANK_KEY.test(String(params.bank)))) return { ok: false, summary: { reason: 'bad_parameters' } };
  const R = { ...rules, people: loadPeopleRules() };
  const now = deps.now?.() ?? new Date();
  // One read-only unit of work: the suppression list must be readable (fail closed, nothing is written otherwise), and which banks have accounts.
  let plan;
  try {
    plan = (await client.unitOfWork(['accounts/', 'suppression.json'], (dir) => {
      suppressionEntries(dir);
      const banks = keys.includes('bank') ? [params.bank] : bankKeysWithAccounts(dir);
      return banks.map((k) => ({ key: k, accountIds: accountsAt(dir, k).map((a) => a.id) }));
    }, { retries: 1 })).result;
  } catch (e) { return { ok: false, summary: { reason: failureCode(e) } }; }
  const t = { banks: plan.length, built: 0, failed: 0, failedBy: {}, records: 0, seatsFilled: 0, seatsEmpty: 0, sources: 0, suppressed: 0, dropped: {} };
  // One unit of work per bank, so one bank's conflict or failure never loses another's. Nothing here prints anything.
  for (const { key, accountIds } of plan) {
    try {
      const { result } = await client.unitOfWork(peopleLoads('build', key, accountIds), (dir) => {
        const r = buildPeople({ dir, institutionKey: key, rules: R, now, accountIds });
        const table = seatTable({ dir, institutionKey: key, rules: R, today: now.toISOString().slice(0, 10) });
        return { people: r.doc.people, dropped: r.summary.dropped, filled: table.seats.filter((x) => x.holders.length).length, empty: table.seats.filter((x) => !x.holders.length).length };
      }, { retries: 1 });
      t.built++; t.records += result.people.length; t.sources += result.people.reduce((n, p) => n + (Array.isArray(p.sources) ? p.sources.length : 0), 0);
      t.seatsFilled += result.filled; t.seatsEmpty += result.empty;
      for (const [reason, n] of Object.entries(result.dropped ?? {})) if (/^[a-zA-Z]+$/.test(reason) && Number.isInteger(n) && n > 0) t.dropped[reason] = (t.dropped[reason] ?? 0) + n;
    } catch (e) { t.failed++; const c = failureCode(e); t.failedBy[c] = (t.failedBy[c] ?? 0) + 1; }
  }
  t.suppressed = t.dropped.suppressed ?? 0;
  return { ok: t.failed === 0, summary: t };
}

function account(dir, id) {
  if (!ID.test(String(id ?? ''))) throw new Error('The job needs a valid account id (params.account).');
  const a = readJson(join(dir, 'accounts', `${id}.json`), null);
  if (!a) throw new Error(`No account "${id}".`);
  return a;
}

// Runs one job. `deps` holds what reaches outside: fetch for public data, a factory for the model client. Retries are 0 for anything
// that spends money: a conflict is reported, never repeated.
export async function runJob({ client, job, rules, deps = {} }) {
  const p = job.params ?? {};
  switch (job.kind) {
    case 'sources.fdic': {
      const { result } = await client.unitOfWork(LOADS.sources, (dir) => runFdic({ dir, metros: rules.metros, includeHq: !!p.includeHq, fetchImpl: deps.fetchImpl ?? globalThis.fetch }), { retries: 0 });
      return { ok: result.outcome !== 'failed', summary: { outcome: result.outcome, banks: result.banks, latestRepdte: result.latestRepdte, newQuarter: result.newQuarter, missingFields: result.missingFields, changed: result.changed } };
    }
    case 'sources.edgar': {   // then the sale ledger is rebuilt, so a liquidation in this month's reports is recorded (PRD E16-S1)
      const { result } = await client.unitOfWork(LOADS.sales, async (dir) => {
        const r = await runEdgar({ dir, metros: rules.metros, buybox: rules.buybox, scoring: rules.scoring, sec: rules.config.sec, fetchImpl: deps.fetchImpl ?? globalThis.fetch, now: deps.now?.() ?? new Date() });
        const ledger = r.outcome === 'failed' ? null : buildLedger({ dir, config: rules.config, now: deps.now?.() ?? new Date() });
        if (ledger && ledger.outcome !== 'failed') writeRegistry({ dir, config: rules.config, now: deps.now?.() ?? new Date() });   // next-five E19-S1
        return { ...r, ledger };
      }, { retries: 0 });
      // Then the CMBS links of county filings, from this month's loans (docs/county-loans.md section 9).
      const cmbsLinks = result.outcome === 'failed' ? null : await rebuildCmbsLinks({ client, deps });
      return { ok: result.outcome !== 'failed' && result.ledger?.outcome !== 'failed' && cmbsLinks?.outcome !== 'failed', summary: { outcome: result.outcome, cmbsTrusts: result.cmbsTrusts, loansRead: result.loansRead, loansKept: result.loansKept, servicers: result.servicers, dispositions: result.dispositions, dispositionsNew: result.dispositionsNew, notes: result.notes, changed: result.changed, ledger: ledgerSummary(result.ledger), cmbsLinks } };
    }
    case 'sources.fdicsales': {   // FDIC loan-sale announcements (PRD E16-S2); refused while config.fdic.userAgent is a placeholder
      const { result } = await client.unitOfWork(LOADS.sales, async (dir) => {
        const r = await runFdicSales({ dir, fdic: rules.config.fdic, personalDomains: rules.config.personalDomains, fetchImpl: deps.fetchImpl ?? globalThis.fetch, now: deps.now?.() ?? new Date(), ...(deps.sleep ? { sleep: deps.sleep } : {}) });
        const ledger = r.outcome === 'failed' ? null : buildLedger({ dir, config: rules.config, now: deps.now?.() ?? new Date() });
        if (ledger && ledger.outcome !== 'failed') writeRegistry({ dir, config: rules.config, now: deps.now?.() ?? new Date() });   // next-five E19-S1
        return { ...r, ledger };
      }, { retries: 0 });
      return { ok: result.outcome !== 'failed' && result.ledger?.outcome !== 'failed', summary: { outcome: result.outcome, listed: result.listed, pagesRead: result.pagesRead, salesNew: result.salesNew, pdfsRead: result.pdfsRead, pdfsUnreadable: result.pdfsUnreadable, matched: result.matched, requests: result.requests, missingFields: result.missingFields, ledger: ledgerSummary(result.ledger) } };
    }
    case 'sources.sba504': {   // SBA 504 first mortgages (docs/sba-504.md): context for principals only; counts only in the result
      // No parameters: the standing view, refreshed (a no-op when the catalogue's as-of date is the one stored; force: true downloads anyway).
      // With filters and a name: an ad hoc search over the same files, stored under that name and nothing else. Parameters are checked first.
      const cfg = rules.config.sba504;
      // No bank list here: a lender filter that reads like a person's is checked by runSba504Search, which has it (a bank named like a person is not refused)
      const params = jobParams(p, sba504Rules({ config: cfg, buybox: rules.buybox, metros: rules.metros }), { deferLenderCheck: true });
      const common = { sba504: cfg, buybox: rules.buybox, metros: rules.metros, fetchImpl: deps.fetchImpl ?? globalThis.fetch, now: deps.now?.() ?? new Date(), ...(deps.sleep ? { sleep: deps.sleep } : {}), ...(deps.nowMs ? { nowMs: deps.nowMs } : {}) };
      const { result } = await client.unitOfWork(LOADS.sba504, (dir) => (params.filters ? runSba504Search({ dir, ...common, filters: params.filters, name: params.name, force: !!params.force }) : runSba504({ dir, ...common, force: !!params.force })), { retries: 0 });
      return { ok: result.outcome !== 'failed', summary: sba504Summary(result, params) };
    }
    case 'sources.area': {   // The Census area tables (docs/area.md): pulled once for everyone, never for one place; counts only in the result, and the key is never in it
      // Parameters: force (pull again although the stored vintage is the current one). The key is CENSUS_API_KEY in this step's environment only; without a valid one the
      // job fails before any request. Three short steps so no unit of work holds the network: read the stored state, plan and fetch (network only), then write.
      const keys = Object.keys(p ?? {}).filter((k) => p[k] !== undefined);
      // `force` is true or absent: any other value (a string, a number, null) is a parameter this job does not take, and nothing is requested.
      if (Array.isArray(p) || keys.some((k) => k !== 'force') || (p?.force !== undefined && p.force !== true)) return { ok: false, summary: { outcome: 'failed', reason: 'bad_parameters', requests: 0, error: 'Unknown parameters.' } };
      let key;
      try { key = censusKey(deps.env ?? process.env); } catch (e) { return { ok: false, summary: { outcome: 'failed', reason: e.reason ?? 'bad_census_key', requests: 0, error: e.reason === 'missing_census_key' ? 'No Census key is set.' : 'The Census key is not in the expected form.' } }; }
      try { metroArray(rules.metros?.metros); } catch { return { ok: false, summary: { outcome: 'failed', reason: 'no_metro_counties', requests: 0, error: 'There are no metro counties to pull.' } }; }
      const areaRules = loadAreaRules();
      const opts = { rules: areaRules, key, fetchImpl: deps.fetchImpl ?? globalThis.fetch, ...(deps.sleep ? { sleep: deps.sleep } : {}) };
      const now = deps.now?.() ?? new Date();
      const state = (await client.unitOfWork(LOADS.areaState, (dir) => readAreaState(dir), { retries: 0 })).result;
      const plan = await planArea({ ...opts, state, now, force: p.force === true, metros: rules.metros?.metros });
      const fetched = plan.action === 'quiet' ? null : await fetchArea({ ...opts, plan, metros: rules.metros?.metros });
      const { result } = await client.unitOfWork(fetched ? LOADS.area : LOADS.areaState, (dir) => applyArea({ dir, rules: areaRules, metros: rules.metros?.metros, plan, fetched, now, key }), { retries: 1 });
      return { ok: result.outcome !== 'failed', summary: { outcome: result.outcome, action: result.action, forced: !!p.force, vintages: result.vintages ?? null, requests: result.requests, written: result.written, rows: result.rows ?? null, probes: result.probes ?? null, ...(result.errors?.length ? { errors: result.errors.length, error: String(result.errors[0]).slice(0, 300) } : {}) } };
    }
    case 'sources.filings': {   // the SEC filings listener (PRD E13-S1); refused while config.sec.userAgent is a placeholder
      const { result } = await client.unitOfWork(LOADS.sources, (dir) => runFilings({ dir, sec: rules.config.sec, rules: rules.filings ?? loadFilingRules(), since: p.since, fetchImpl: deps.fetchImpl ?? globalThis.fetch, now: deps.now?.() ?? new Date(), ...(deps.sleep ? { sleep: deps.sleep } : {}) }), { retries: 0 });
      // Done only on `ok`, unlike the FDIC and CMBS jobs above. Their records are state that the next run reads again, so a suspect
      // run there is mended by the next one. The listener records events and its window moves past a suspect run, which no later
      // run searches again; so a suspect run fails the job and turns the scheduled workflow red (PRD E11-S2).
      return { ok: result.outcome === 'ok', summary: { outcome: result.outcome, filers: result.filers, requests: result.requests, hitsRead: result.hitsRead, filings: result.filings, filingsNew: result.filingsNew, proxies: result.proxies, discovered: result.discovered, changed: result.changed, notes: result.notes, missingFields: result.missingFields } };
    }
    case 'sources.enforcement': {   // enforcement orders (PRD next-five E18-S2): the Federal Reserve's action files, monthly
      // Then the OCC's monthly releases (no key), into their own store in the same folder.
      const { result } = await client.unitOfWork(LOADS.enforcement, async (dir) => {
        const opts = { dir, enforcement: rules.config.enforcement, fetchImpl: deps.fetchImpl ?? globalThis.fetch, now: deps.now?.() ?? new Date(), ...(deps.sleep ? { sleep: deps.sleep } : {}) };
        const fed = await runEnforcement(opts);
        return { ...fed, occ: await runOccOrders(opts) };
      }, { retries: 0 });
      // Orders are state the next run reads again in full (both files are read whole every time), so a suspect run is mended by the
      // next one, as for the FDIC job: done unless the run failed.
      const occ = result.occ ? { outcome: result.occ.outcome, releasesRead: result.occ.releasesRead, enforcementReleases: result.occ.enforcementReleases, ordersNew: result.occ.ordersNew, terminationsNew: result.occ.terminationsNew, skippedIndividual: result.occ.skippedIndividual, unparsed: result.occ.unparsed, missingFields: result.occ.missingFields } : null;
      return { ok: result.outcome !== 'failed' && result.occ?.outcome !== 'failed', summary: { occ, outcome: result.outcome, actionsRead: result.actionsRead, skippedIndividual: result.skippedIndividual, orders: result.orders, ordersNew: result.ordersNew, terminations: result.terminations, terminationsNew: result.terminationsNew, inUniverse: result.inUniverse, docsRead: result.docsRead, docsUnreadable: result.docsUnreadable, docsDeferred: result.docsDeferred, requests: result.requests, changed: result.changed, missingFields: result.missingFields } };
    }
    case 'sources.mergerapps': {   // merger applications (PRD next-five E18-S3): the Federal Reserve's weekly H.2
      const { result } = await client.unitOfWork(LOADS.mergers, (dir) => runMergerApps({ dir, mergers: rules.config.mergers, fetchImpl: deps.fetchImpl ?? globalThis.fetch, now: deps.now?.() ?? new Date(), ...(deps.sleep ? { sleep: deps.sleep } : {}) }), { retries: 0 });
      return { ok: result.outcome !== 'failed', summary: { outcome: result.outcome, weeks: result.weeks, rowsRead: result.rowsRead, kept: result.kept, applications: result.applications, applicationsNew: result.applicationsNew, outcomes: result.outcomes, closed: result.closed, requests: result.requests, changed: result.changed, missingFields: result.missingFields } };
    }
    case 'loans.watch': {   // the county watchers (docs/county-loans.md), weekly: every county in config.counties.watch
      const counties = await watchCounties({ client, rules, deps });
      // Then the CMBS links of county filings, from the documents now stored (docs/county-loans.md section 9).
      const cmbsLinks = await rebuildCmbsLinks({ client, deps });
      // Done only when every watched county ran: a refusal (the terms recheck is due, a block) or a failure turns the workflow red,
      // which is how a principal hears of it.
      return { ok: counties.every((c) => c.outcome === 'ok') && cmbsLinks.outcome === 'ok', summary: { watched: counties.length, counties, cmbsLinks } };
    }
    case 'people.build': return runPeopleBuild({ client, rules, params: p, deps });   // the people directory: internal; counts only in the result (docs/people-directory.md)
    case 'score.run': {
      const { result } = await client.unitOfWork(LOADS.score, (dir) => runScoring({ dir, buybox: rules.buybox, scoring: rules.scoring, metros: rules.metros, allowPlaceholders: !!p.draftBuybox, now: deps.now?.() ?? new Date() }));
      const n = (t) => result.items.filter((i) => i.tier === t).length;
      return { ok: true, summary: { banks: result.items.length, tierA: n('A'), tierB: n('B'), untiered: n(null), provisional: result.provisional, latestRepdte: result.latestRepdte } };
    }
    case 'triage.run': {   // the weekly triage (PRD E6-S5): internal, for the principals; its result holds counts only, never names
      const now = deps.now?.() ?? new Date();
      const { result } = await client.unitOfWork(triageLoads(ymd(now)), (dir) => runTriage({ dir, rules: rules.triage, metros: rules.metros, scoring: rules.scoring, buybox: rules.buybox, since: p.since, now }));
      return { ok: true, summary: triageSummary(result) };
    }
    case 'sweep.run': {   // the disclosure sweep: internal, for the principals; its result holds counts, verdict counts and cost, never names
      const env = deps.env ?? process.env;
      // The lane (param `lane`, default general) and `force` are checked before anything is loaded or spent: a lane that is unknown, not turned
      // on or not a lane id, or a `force` that is not a boolean, is the bad-parameters shape (an unusable lanes.json its own reason).
      if (p.force !== undefined && p.force !== null && typeof p.force !== 'boolean') return { ok: false, summary: { reason: 'bad_parameters' } };
      if (p.lane !== undefined && p.lane !== null && p.lane !== '') {
        if (typeof p.lane !== 'string' || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(p.lane)) return { ok: false, summary: { reason: 'bad_parameters' } };
      }
      const picked = resolveLane({ params: { lane: p.lane ?? undefined }, blocked: sweepConfig(rules.models).blocked });
      if (!picked.ok) return { ok: false, summary: { reason: picked.reason === 'lanes_invalid' ? 'lanes_invalid' : 'bad_parameters' } };
      if ((p.escalate === true || p.escalate === 'true') && picked.lane.id !== 'general') return { ok: false, summary: { reason: 'bad_parameters' } };   // the medium rerun is for the general lane only
      if (!env.PERPLEXITY_API_KEY) return { ok: false, summary: { reason: 'missing_perplexity_key' } };   // up front: nothing loaded, nothing spent
      // Not one big unit of work: the banks are chosen in a read-only one, each paid call is made outside any, and each bank is written in its
      // own unit of work over its one document (src/sweep.mjs runSweepOn), so a crash or a conflict never loses a result already paid for.
      const result = await runSweepOn({ client, models: rules.models, buybox: rules.buybox, params: p, env, fetchImpl: deps.fetchImpl ?? globalThis.fetch, now: deps.now?.() ?? new Date(), ...(deps.sleep ? { sleep: deps.sleep } : {}) });
      return { ok: !!result.ok, summary: sweepSummary(result) };
    }
    case 'research.run': {
      const model = deps.makeModelClient ? await deps.makeModelClient({ timeout: rules.models.research.timeoutMs }) : null;
      if (!model) throw new Error('No model client: research needs ANTHROPIC_API_KEY on the worker.');
      const events = loadEvents();   // events.json, the forum event list (PRD E22-S2): a rule file, checked before any spend
      const { result } = await client.unitOfWork(LOADS.research, async (dir) => {
        const a = account(dir, p.account);
        const g = researchGate({ dir, account: a, config: rules.config });
        if (!g.allowed) return { ok: false, reason: 'pilot_gate', detail: g.reason };
        return runBriefer({ client: model, dir, account: a, models: rules.models, playbooks: rules.playbooks, events, now: deps.now?.() ?? new Date(), retrieval: p.retrieval, ...(deps.search ? { search: deps.search } : {}), ...(deps.env ? { env: deps.env } : {}) });
      }, { retries: 0 });
      return { ok: !!result.ok, summary: { mode: result.mode, findings: result.findings, draftReady: result.draftReady, dropped: result.dropped, risk: result.risk, person: result.person, costUsd: result.costUsd, reason: result.reason, ...(result.retrieval ? { retrieval: result.retrieval, searchRequests: result.searchRequests ?? 0, searchFailures: result.searchFailures ?? 0, blockedResults: result.blockedResults ?? 0 } : {}) } };
    }
    case 'draft.run': {
      if (!CHANNELS.includes(p.channel)) throw new Error(`The job needs a channel: ${CHANNELS.join(', ')}.`);
      const model = deps.makeModelClient ? await deps.makeModelClient({}) : null;
      if (!model) throw new Error('No model client: drafting needs ANTHROPIC_API_KEY on the worker.');
      const { result } = await client.unitOfWork(LOADS.draft, async (dir) => {
        const a = account(dir, p.account);
        const ctx = loadContext({ dir, config: rules.config });
        const sent = ctx.touches.filter((t) => t.accountId === a.id && t.type === 'touch').length;
        return runDrafter({ client: model, dir, account: a, channel: p.channel, step: Number(p.step ?? sent + 1), senderId: p.sender ?? ctx.senders[0]?.id, date: p.date ?? (deps.now?.() ?? new Date()).toISOString().slice(0, 10), ctx, rules, ackRisk: !!p.ackRisk });
      }, { retries: 0 });
      return { ok: !!result.ok, summary: { status: result.status ?? null, blocked: result.blocked ?? null, errors: (result.errors ?? []).map((e) => e.code), costUsd: result.costUsd ?? null } };
    }
    // Call prep and outcome capture (PRD E15). Each loads one account's call folder. Results hold codes and counts: no name, no note text.
    case 'call.prep': {
      if (!ID.test(String(p.account ?? ''))) throw new Error('The job needs a valid account id (params.account).');
      const date = needDate(p.date ?? (deps.now?.() ?? new Date()).toISOString().slice(0, 10));
      const model = deps.makeModelClient ? await deps.makeModelClient({}) : null;
      if (!model) throw new Error('No model client: call prep needs ANTHROPIC_API_KEY on the worker.');
      const { result } = await client.unitOfWork(callLoads('callPrep', p.account), (dir) => runCallPrep({ client: model, dir, account: account(dir, p.account), date, rules, now: deps.now?.() ?? new Date() }), { retries: 0 });
      return { ok: !!result.ok, summary: { status: result.status ?? null, problems: (result.problems ?? []).map((e) => e.code), warnings: (result.warnings ?? []).map((e) => e.code), costUsd: result.costUsd ?? null, reason: result.reason ?? null } };
    }
    case 'call.extract': {
      if (!ID.test(String(p.account ?? ''))) throw new Error('The job needs a valid account id (params.account).');
      const date = needDate(p.date);
      const model = deps.makeModelClient ? await deps.makeModelClient({}) : null;
      if (!model) throw new Error('No model client: reading call notes needs ANTHROPIC_API_KEY on the worker.');
      const { result } = await client.unitOfWork(callLoads('callExtract', p.account), (dir) => runCallExtract({ client: model, dir, id: p.account, date, by: p.by, models: rules.models, now: deps.now?.() ?? new Date() }), { retries: 0 });
      return { ok: !!result.ok, summary: { proposal: result.proposalId ?? null, codes: result.codes ?? [], outcomes: result.outcomes ?? 0, objections: result.objections ?? 0, commitments: result.commitments ?? 0, people: result.people ?? 0, problems: result.problems ?? 0, costUsd: result.costUsd ?? null, reason: result.reason ?? null } };
    }
    default:
      throw new Error(`Unknown job kind "${job.kind}".`);
  }
}

// Claims and runs jobs until the queue is empty or `max` have run. Returns one line per job: id, kind, outcome. No data.
export async function work({ client, rules, deps = {}, max = 10, log = () => {} }) {
  const done = [];
  for (let i = 0; i < max; i++) {
    const job = await client.claimJob();
    if (!job) break;
    let ok = false, summary;
    try { ({ ok, summary } = await runJob({ client, job, rules, deps })); }
    catch (e) { summary = { error: String(e.message ?? e).slice(0, 500) }; }
    await client.finishJob(job.id, ok, summary);
    const line = { id: job.id, kind: job.kind, outcome: ok ? 'done' : 'failed' };
    log(`job ${line.id} ${line.kind} ${line.outcome}`);
    done.push(line);
  }
  return done;
}
