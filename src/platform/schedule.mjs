// The platform's schedule as data, and one "tick" that acts on it: for a worker host that is not GitHub Actions (a principal's Mac
// mini, docs/mac-mini.md). .github/workflows/platform-worker.yml stays the reference: each entry below copies one of its cron lines,
// the jobs that line queues, the repository variable that gates it and the checks that follow it. A test fails if the two disagree.
//
// A tick does what one run of that workflow does: queue what has come due since the last tick, run the queue, then run the checks
// for what came due. It differs in two ways. It may run every day of the week, at any hour. And a machine that slept through a
// scheduled time catches up at its next tick: each entry is queued at most once per tick, however many of its times were missed,
// and nothing older than `maxLookbackHours` is caught up. Like the workflow, it prints job ids, kinds and outcomes only.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { homedir } from 'node:os';
import { insideRepo } from '../paths.mjs';
import { work } from './worker.mjs';

// Times are UTC, as in the workflow. `dow`: 0 is Sunday. `dom`: day of the month. `gate`: a variable that must be "true" (the
// workflow's `vars.X == 'true'`); the worker host sets the same names in its environment file.
export const SCHEDULE = Object.freeze([
  { id: 'weekly-fdic', cron: '41 13 * * 1', minute: 41, hour: 13, dow: [1],
    jobs: [{ kind: 'sources.fdic' }, { kind: 'loans.watch', gate: 'COUNTIES_ENABLED' }, { kind: 'score.run', params: { draftBuybox: true }, strictGate: 'SCORING_STRICT' }, { kind: 'triage.run' }], verify: ['fdic'] },
  { id: 'monthly-cmbs', cron: '23 14 20 * *', minute: 23, hour: 14, dom: 20, jobs: [{ kind: 'sources.edgar' }], verify: ['edgar'] },
  { id: 'weekly-fdicsales', cron: '53 15 * * 3', minute: 53, hour: 15, dow: [3], gate: 'FDICSALES_ENABLED', jobs: [{ kind: 'sources.fdicsales' }], verify: [] },
  { id: 'monthly-enforcement', cron: '29 16 3 * *', minute: 29, hour: 16, dom: 3, jobs: [{ kind: 'sources.enforcement' }], verify: ['enforcement', 'occorders'] },
  { id: 'weekly-mergerapps', cron: '19 15 * * 6', minute: 19, hour: 15, dow: [6], jobs: [{ kind: 'sources.mergerapps' }], verify: ['mergerapps'] },
  { id: 'monthly-sba504', cron: '11 17 6 * *', minute: 11, hour: 17, dom: 6, gate: 'SBA504_ENABLED', jobs: [{ kind: 'sources.sba504' }], verify: [] },
  { id: 'weekly-people', cron: '23 4 * * 0', minute: 23, hour: 4, dow: [0], gate: 'PEOPLE_BUILD_ENABLED', jobs: [{ kind: 'people.build' }], verify: [] },
  { id: 'daily-filings', cron: '37 23 * * 1-5', minute: 37, hour: 23, dow: [1, 2, 3, 4, 5], gate: 'FILINGS_ENABLED', jobs: [{ kind: 'sources.filings' }], verify: ['filings'] },
  { id: 'monthly-area', cron: '17 18 8 * *', minute: 17, hour: 18, dom: 8, gate: 'AREA_ENABLED', jobs: [{ kind: 'sources.area' }], verify: [] },
]);

const HOUR = 3600000;
const on = (env, name) => String(env?.[name] ?? '') === 'true';

// The entry's most recent scheduled time t with after < t <= until, or null. Walks the hours between the two (at most a few hundred).
export function lastOccurrence(entry, after, until) {
  const start = Math.floor(after.getTime() / HOUR) * HOUR;
  let found = null;
  for (let h = start; h <= until.getTime(); h += HOUR) {
    const t = new Date(h + entry.minute * 60000);
    if (t.getTime() <= after.getTime() || t.getTime() > until.getTime()) continue;
    if (t.getUTCHours() !== entry.hour) continue;
    if (entry.dow && !entry.dow.includes(t.getUTCDay())) continue;
    if (entry.dom && t.getUTCDate() !== entry.dom) continue;
    found = t;
  }
  return found;
}

// What has come due: [{ id, at, jobs: [{ kind, params }], verify, skipped }]. An entry whose gate is off is left out whole, as the
// workflow leaves its step out. Within an entry a gated job is left out, and score.run loses --draft-buybox when SCORING_STRICT is
// "true". Oldest first, so jobs are queued in the order their times passed; within the weekly FDIC entry the order is the workflow's.
export function dueEntries({ schedule = SCHEDULE, last, now, env = {}, maxLookbackHours = 192 }) {
  const floor = new Date(now.getTime() - maxLookbackHours * HOUR);
  const after = last && last.getTime() > floor.getTime() ? last : floor;
  const out = [];
  for (const e of schedule) {
    if (e.gate && !on(env, e.gate)) continue;
    const at = lastOccurrence(e, after, now);
    if (!at) continue;
    const jobs = e.jobs.filter((j) => !j.gate || on(env, j.gate)).map((j) => ({ kind: j.kind, params: j.strictGate && on(env, j.strictGate) ? {} : { ...(j.params ?? {}) } }));
    out.push({ id: e.id, at: at.toISOString(), jobs, verify: [...e.verify] });
  }
  return out.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

// ---- The tick's own state: one small file on the worker host, never in the repository -------------------------------------------
export function statePath(env = process.env) {
  const p = resolve(env.OUTBOUND_MINI_STATE || resolve(homedir(), '.valley-outbound', 'mini-state.json'));
  if (insideRepo(p)) throw new Error(`OUTBOUND_MINI_STATE (${p}) is inside the repository. Choose a path outside it.`);
  return p;
}
export function readState(path) {
  if (!existsSync(path)) return {};
  try { const s = JSON.parse(readFileSync(path, 'utf8')); return s && typeof s === 'object' && !Array.isArray(s) ? s : {}; } catch { return {}; }
}
export function writeState(path, state) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
}

// One tick. `queue` false (the default) runs the queue only: GitHub Actions is still the scheduler, and this host is an extra
// runner. `queue` true also queues what has come due: do that only once the workflow's schedule is switched off (the repository
// variable PLATFORM_ENABLED), or every scheduled job is queued twice. `verify(name)` runs one source's checks and returns true when
// they pass. Returns counts and ids only. The state is advanced only after the queueing succeeded, so a tick that could not reach
// the database queues the same entries next time.
export async function tick({ client, rules, env = {}, now = new Date(), state = {}, queue = false, dryRun = false, max = 20, deps = {}, verify = async () => true, log = () => {}, schedule = SCHEDULE, firstLookbackHours = 1, workImpl = work }) {
  const last = state.lastTick && !Number.isNaN(Date.parse(state.lastTick)) ? new Date(state.lastTick) : new Date(now.getTime() - firstLookbackHours * HOUR);
  const due = queue ? dueEntries({ schedule, last, now, env }) : [];
  const queued = [];
  for (const e of due) for (const j of e.jobs) {
    if (dryRun) { log(`would queue ${j.kind} (${e.id}, due ${e.at})`); queued.push({ entry: e.id, kind: j.kind, id: null }); continue; }
    const id = await client.enqueue(j.kind, j.params);
    log(`queued job ${id} ${j.kind} (${e.id})`);
    queued.push({ entry: e.id, kind: j.kind, id });
  }
  const next = queue && !dryRun ? { ...state, lastTick: now.toISOString() } : state;
  if (dryRun) return { queued, jobs: [], checks: [], ok: true, state: next };
  const jobs = await workImpl({ client, rules, deps, max, log });
  const checks = [];
  for (const e of due) for (const name of e.verify) {
    let ok = false;
    try { ok = (await verify(name)) === true; } catch (err) { log(`verify ${name}: ${String(err.message ?? err).slice(0, 200)}`); }
    checks.push({ entry: e.id, name, ok });
  }
  return { queued, jobs, checks, ok: jobs.every((j) => j.outcome !== 'failed') && checks.every((c) => c.ok), state: next };
}
