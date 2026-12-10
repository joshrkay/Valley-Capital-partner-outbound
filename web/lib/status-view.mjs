// System status (docs/design-redesign.md, 5.7), kept pure so it can be tested without a server: one line that says whether the data is
// current or what is wrong, sending paused or allowed in words, and each job as a plain label and a one-line result. It reads the stored
// run log, the jobs table and the kill switch; it adds no fact.

export const JOB_LABELS = Object.freeze({
  'sources.fdic': 'FDIC data pull', 'sources.edgar': 'CMBS loan pull (SEC EDGAR)', 'sources.filings': 'SEC filings check', 'sources.fdicsales': 'FDIC loan-sale pages', 'sources.sba504': 'SBA 504 first mortgages',
  'sources.enforcement': 'Enforcement orders', 'sources.mergerapps': 'Merger applications', 'loans.watch': 'County records', 'score.run': 'Scoring', 'triage.run': 'Weekly triage',
  'research.run': 'Research', 'draft.run': 'Draft', 'call.prep': 'Call brief', 'call.extract': 'Reading call notes', 'people.build': 'People directory build', 'sources.area': 'Census area tables',
});
export const SOURCE_LABELS = Object.freeze({
  fdic: 'FDIC data', edgar: 'CMBS loan data (SEC EDGAR)', filings: 'SEC filings', fdicsales: 'FDIC loan-sale pages', sba504: 'SBA 504 first mortgages', area: 'Census area tables', enforcement: 'Enforcement orders', mergerapps: 'Merger applications',
  'sba504-search': 'SBA 504 searches', 'sba504-base': 'SBA 504 stored data rebuild',
});
// Runs a principal asks for (an ad hoc SBA 504 search, a rebuild of the stored base from the cache) are logged under their own source names. They
// say nothing about whether the standing data is current: no staleness limit applies to them, and a failed one is not "the last pull failed".
export const ON_REQUEST_SOURCES = Object.freeze(['sba504-search', 'sba504-base']);
export const jobLabel = (kind) => JOB_LABELS[kind] ?? String(kind ?? 'job');
// A county watcher's runs are logged as county:<source id> (docs/county-loans.md).
export const sourceLabel = (s) => SOURCE_LABELS[s] ?? (/^county:/.test(String(s ?? '')) ? `county records (${String(s).slice(7)})` : String(s ?? 'a source'));
const sourceOf = (run) => run?.source ?? String(run?.runId ?? '').split(/[-:]/)[0];
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const days = (ms) => Math.floor(ms / 86400000);

// What each queue button does, and roughly how long the work is, in words: the worker runs it at its next pass.
export const QUEUE_HELP = Object.freeze({
  fdic: 'Pulls the latest Call Reports, branches and deposits for every bank in our metros. The longest job: it reads every bank.',
  edgar: 'Reads the CMBS trusts\' loan filings on SEC EDGAR since the last pull, for special servicers and loans in our metros.',
  sba504: 'Reads the SBA\'s quarterly list of 504 loans and keeps the first mortgages banks hold on hotels in our metros. Does nothing when the SBA\'s date has not changed. For principals only; never scored.',
  area: 'Reads the Census Bureau\'s area tables (rental vacancy, household income and jobs for ZIP areas and the six metros\' counties) once for everyone. Does nothing when the stored vintage is the current one. Public figures about places, never about a person or one property.',
  score: 'Scores every bank again from the stored data and rewrites the bank list and the paper estimates. Quick: it reads nothing new.',
});

// Whether the data is current, or what is wrong. Runs are the run log's lines, newest first; jobs the jobs table, newest first; staleDays
// the limits in triage.json (health.staleDays). Problems are listed most serious first.
export function healthSummary(overview, { now = new Date(), staleDays = {} } = {}) {
  const runs = overview?.recentRuns ?? overview?.runs ?? [];
  const jobs = overview?.jobs ?? [];
  const problems = [];
  if (!runs.length) problems.push('No data has been pulled yet. Queue an FDIC pull, then scoring.');
  const latest = new Map();
  for (const r of runs) { const s = sourceOf(r); if (s && !latest.has(s)) latest.set(s, r); }
  for (const [s, r] of latest) {
    if (ON_REQUEST_SOURCES.includes(s)) continue;
    if (r.outcome === 'failed') problems.push(`The last ${sourceLabel(s)} run failed${r.errors?.length ? `: ${String(r.errors[0]?.message ?? r.errors[0]).slice(0, 140)}` : '.'}`);
    else if (r.outcome === 'suspect') problems.push(`The last ${sourceLabel(s)} run looked wrong (it read nothing where the one before read data). Check its notes.`);
  }
  for (const [s, limit] of Object.entries(staleDays)) {
    if (s === 'scoring' || ON_REQUEST_SOURCES.includes(s) || !latest.has(s) || latest.get(s).outcome !== 'ok') continue;   // a failed or suspect last run is reported above
    const ok = runs.find((r) => sourceOf(r) === s && r.outcome === 'ok');
    const at = Date.parse(ok?.finishedAt ?? '');
    if (!ok) problems.push(`${sourceLabel(s)} has no successful run on record.`);
    else if (Number.isFinite(at) && days(now - at) > limit) problems.push(`${sourceLabel(s)} was last pulled ${plural(days(now - at), 'day')} ago (the limit is ${limit}).`);
  }
  if (overview?.edgar?.failure && !problems.some((p) => p.includes(sourceLabel('edgar')))) problems.push(`The last CMBS pull failed: ${overview.edgar.failure.text}`);
  const seen = new Set();
  for (const j of jobs) {
    // An SBA 504 job with filters is a search, not the standing pull: it is judged on its own, and never stands for the standing pull's failure.
    const search = j.kind === 'sources.sba504' && !!j.params?.filters && Object.keys(j.params.filters).length > 0;
    const key = search ? 'sources.sba504:search' : j.kind;
    if (seen.has(key)) continue;
    seen.add(key);
    const src = !search && String(j.kind ?? '').startsWith('sources.') ? j.kind.slice(8) : null;
    if (src && latest.has(src) && latest.get(src).outcome !== 'ok') continue;   // its run's failure is already said
    if (j.status === 'failed') problems.push(search ? 'The last queued SBA 504 search failed.' : `${jobLabel(j.kind)} failed in its last run.`);
  }
  return {
    ok: problems.length === 0,
    headline: problems.length === 0 ? 'Data is current. Every source\'s last run succeeded, and no job failed.' : problems.length === 1 ? problems[0] : `${plural(problems.length, 'thing')} need attention.`,
    problems,
  };
}

// Whether sending is possible, as a sentence, true in every combination of the two switches: config.json's sending.enabled (off unless it is
// the boolean true) and the kill switch (config.json killSwitch or the KILL document).
export function sendingLine(kill, sendingOn) {
  const where = [kill?.config ? 'the setting in config.json' : null, kill?.document ? 'the KILL document' : null].filter(Boolean);
  const killed = where.length > 0;
  if (sendingOn !== true) {
    return { paused: true, text: 'Sending is switched off.', detail: `No email goes out until the owner switches sending on, which is a separate reviewed change.${killed ? ` The kill switch is also on (${where.join(' and ')}).` : ''} Drafts can still be created and approved.` };
  }
  if (killed) return { paused: true, text: 'Sending is paused.', detail: `No draft is created and no mailbox is touched until it is turned off (${where.join(' and ')}).` };
  return { paused: false, text: 'Sending is allowed.', detail: 'Drafts can be created. This app sends nothing by itself: an email goes out only when its own sender presses Send on one approved draft.' };
}

// The people directory build's failure codes (src/platform/worker.mjs runPeopleBuild) in plain words. Counts and fixed wording only.
export const PEOPLE_FAILURE_WORDS = Object.freeze({ bad_parameters: 'the job was given a request it does not accept', suppression_unreadable: 'the suppression list cannot be read, so nothing was built',
  directory_unreadable: 'a bank\'s directory file cannot be read, so it was left as it was', conflict: 'the data changed while it ran', nothing_to_build: 'there was nothing to build it from', error: 'it failed for another reason' });
export function peopleFailureWords(r) {
  const codes = r?.reason ? [r.reason] : Object.keys(r?.failedBy ?? {});
  return [...new Set(codes.map((c) => PEOPLE_FAILURE_WORDS[c] ?? PEOPLE_FAILURE_WORDS.error))].join('; ');
}
const n = (v) => (Number.isFinite(Number(v)) && v !== null && typeof v !== 'boolean' ? Number(v) : null);
const peopleCount = (k, one, many) => `${k} ${k === 1 ? one : many}`;
function peopleBuildLine(status, r) {
  const parts = [];
  if (n(r.built) !== null) parts.push(`${peopleCount(n(r.built), 'bank', 'banks')} built`);
  if (n(r.records) !== null) parts.push(peopleCount(n(r.records), 'person', 'people'));
  if (n(r.suppressed)) parts.push(`${n(r.suppressed)} hidden by the suppression list`);
  if (n(r.failed)) parts.push(`${peopleCount(n(r.failed), 'bank', 'banks')} failed`);
  const why = peopleFailureWords(r);
  if (status === 'failed' || r.reason) return `Failed${why ? `: ${why}` : ''}${parts.length ? ` (${parts.join(', ')})` : ''}.`;
  return `Done${parts.length ? `: ${parts.join(', ')}` : ''}${n(r.failed) && why ? `. ${why[0].toUpperCase()}${why.slice(1)}` : ''}.`;
}

// A job's result in one line instead of its raw JSON.
export function jobResultLine(job) {
  if (job?.status === 'queued') return 'Waiting for the worker.';
  if (job?.status === 'running') return 'Running now.';
  const r = job?.result;
  if (job?.kind === 'people.build' && r && typeof r === 'object' && (job.status === 'failed' || job.status === 'done')) return peopleBuildLine(job.status, r);
  if (job?.status === 'failed') {
    const why = typeof r === 'string' ? r : r?.error ?? r?.message ?? '';
    return `Failed${why ? `: ${String(why).slice(0, 160)}` : '.'}`;
  }
  if (!r || typeof r !== 'object') return job?.status === 'done' ? 'Done.' : '';
  const COUNTS = [['rowsRead', 'rows read'], ['rowsWritten', 'written'], ['rowsChanged', 'changed'], ['scored', 'banks scored'], ['items', 'banks listed'], ['loansRead', 'loans read'], ['loansKept', 'loans kept'], ['trusts', 'trusts read'], ['actNow', 'act now'], ['watch', 'watch'], ['findings', 'findings']];
  const parts = COUNTS.filter(([k]) => Number.isFinite(Number(r[k])) && r[k] !== null && typeof r[k] !== 'boolean').map(([k, w]) => `${r[k]} ${w}`);
  const outcome = r.outcome === 'suspect' ? 'Done, but it looked wrong' : r.outcome === 'failed' ? 'Failed' : 'Done';
  return `${outcome}${parts.length ? `: ${parts.slice(0, 4).join(', ')}` : ''}.`;
}
