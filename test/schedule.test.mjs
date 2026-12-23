// The schedule as data and the worker host's tick (src/platform/schedule.mjs, docs/mac-mini.md). No network, no database: the
// client and the worker are stand-ins that record what they were asked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeDir, REPO } from './kit.mjs';
import { SCHEDULE, lastOccurrence, dueEntries, tick, statePath, readState, writeState } from '../src/platform/schedule.mjs';
import { JOB_KINDS } from '../src/platform/worker.mjs';

const WORKFLOW = readFileSync(join(REPO, '.github', 'workflows', 'platform-worker.yml'), 'utf8');
const at = (s) => new Date(s);
const entry = (id) => SCHEDULE.find((e) => e.id === id);
const ALL_ON = { COUNTIES_ENABLED: 'true', FDICSALES_ENABLED: 'true', SBA504_ENABLED: 'true', PEOPLE_BUILD_ENABLED: 'true', FILINGS_ENABLED: 'true', AREA_ENABLED: 'true' };

test('the schedule is the workflow\'s: every cron line but the hourly one, every job it queues, every gate and every check', () => {
  const crons = [...WORKFLOW.matchAll(/- cron: '([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(SCHEDULE.map((e) => e.cron).sort(), crons.filter((c) => c !== '17 12-23 * * 1-5').sort());
  // The cron text and the fields the code uses say the same thing.
  for (const e of SCHEDULE) {
    const [mi, h, dom, , dow] = e.cron.split(' ');
    assert.equal(e.minute, Number(mi), e.id); assert.equal(e.hour, Number(h), e.id);
    assert.equal(e.dom ?? '*', dom === '*' ? '*' : Number(dom), e.id);
    assert.deepEqual(e.dow ?? '*', dow === '*' ? '*' : dow === '1-5' ? [1, 2, 3, 4, 5] : [Number(dow)], e.id);
  }
  // Every kind the workflow queues is queued by the entry with that step's cron line, under the same variable.
  const steps = WORKFLOW.split(/\n {6}- name: /).slice(1);
  let seen = 0;
  for (const s of steps) {
    const kinds = [...s.matchAll(/node cli\.mjs enqueue ([a-z0-9.]+)/g)].map((m) => m[1]);
    if (!kinds.length) continue;
    const cron = /github\.event\.schedule == '([^']+)'/.exec(s)[1];
    const gate = /vars\.([A-Z0-9_]+) == 'true'/.exec(s)?.[1];
    const e = SCHEDULE.find((x) => x.cron === cron);
    for (const k of kinds) {
      const j = e.jobs.find((x) => x.kind === k);
      assert.ok(j, `${k} under ${cron}`);
      if (gate) assert.ok(e.gate === gate || j.gate === gate, `${k} is gated by ${gate}`);
      seen++;
    }
  }
  assert.equal(seen, SCHEDULE.reduce((n, e) => n + e.jobs.length, 0));
  for (const e of SCHEDULE) for (const j of e.jobs) assert.ok(JOB_KINDS.includes(j.kind), j.kind);
  // The checks that follow each schedule.
  for (const s of steps) {
    const names = [...s.matchAll(/node cli\.mjs platform verify ([a-z0-9]+)/g)].map((m) => m[1]);
    if (!names.length) continue;
    const cron = /github\.event\.schedule == '([^']+)'/.exec(s)[1];
    assert.deepEqual(SCHEDULE.find((x) => x.cron === cron).verify, names, cron);
  }
  // The weekly order matters: the FDIC check, then the county read, then scoring, then the triage.
  assert.deepEqual(entry('weekly-fdic').jobs.map((j) => j.kind), ['sources.fdic', 'loans.watch', 'score.run', 'triage.run']);
});

test('an entry\'s most recent time in a window: weekday, day of month, the exact minute, and nothing outside the window', () => {
  const mon = entry('weekly-fdic');   // Mondays 13:41 UTC; 2026-12-21 is a Monday
  assert.equal(lastOccurrence(mon, at('2026-12-21T13:00:00Z'), at('2026-12-21T14:00:00Z')).toISOString(), '2026-12-21T13:41:00.000Z');
  assert.equal(lastOccurrence(mon, at('2026-12-21T13:41:00Z'), at('2026-12-21T14:00:00Z')), null, 'the window is open at its start');
  assert.equal(lastOccurrence(mon, at('2026-12-21T13:00:00Z'), at('2026-12-21T13:41:00Z')).toISOString(), '2026-12-21T13:41:00.000Z', 'and closed at its end');
  assert.equal(lastOccurrence(mon, at('2026-12-21T13:00:00Z'), at('2026-12-21T13:40:59Z')), null);
  assert.equal(lastOccurrence(mon, at('2026-12-22T00:00:00Z'), at('2026-12-27T23:59:00Z')), null, 'no Monday in Tuesday to Sunday');
  assert.equal(lastOccurrence(mon, at('2026-12-07T00:00:00Z'), at('2026-12-22T00:00:00Z')).toISOString(), '2026-12-21T13:41:00.000Z', 'the latest of several');
  const cmbs = entry('monthly-cmbs');   // the 20th, 14:23 UTC
  assert.equal(lastOccurrence(cmbs, at('2026-12-19T00:00:00Z'), at('2026-12-21T00:00:00Z')).toISOString(), '2026-12-20T14:23:00.000Z');
  assert.equal(lastOccurrence(cmbs, at('2026-12-21T00:00:00Z'), at('2027-01-19T00:00:00Z')), null);
  const filings = entry('daily-filings');   // weekdays 23:37 UTC: Friday yes, Saturday and Sunday no
  assert.equal(lastOccurrence(filings, at('2026-12-18T23:00:00Z'), at('2026-12-21T00:00:00Z')).toISOString(), '2026-12-18T23:37:00.000Z');
  assert.equal(lastOccurrence(filings, at('2026-12-18T23:37:00Z'), at('2026-12-20T23:59:00Z')), null);
});

test('what is due: gates off leave a step out; a strict scoring loses the draft flag; a long sleep catches up once, within the lookback', () => {
  const monday = { last: at('2026-12-21T13:17:00Z'), now: at('2026-12-21T14:17:00Z') };
  const plain = dueEntries({ ...monday, env: {} });
  assert.deepEqual(plain.map((e) => e.id), ['weekly-fdic']);
  assert.deepEqual(plain[0].jobs, [{ kind: 'sources.fdic', params: {} }, { kind: 'score.run', params: { draftBuybox: true } }, { kind: 'triage.run', params: {} }]);
  assert.deepEqual(plain[0].verify, ['fdic']);
  const full = dueEntries({ ...monday, env: { ...ALL_ON, SCORING_STRICT: 'true' } })[0].jobs;
  assert.deepEqual(full.map((j) => j.kind), ['sources.fdic', 'loans.watch', 'score.run', 'triage.run']);
  assert.deepEqual(full.find((j) => j.kind === 'score.run').params, {});
  assert.deepEqual(dueEntries({ ...monday, env: { FILINGS_ENABLED: 'yes' } }).map((e) => e.id), ['weekly-fdic'], 'only the word true switches a gate on');
  // Asleep from Friday morning to Monday afternoon: Friday's filings, Saturday's merger applications, Sunday's people build, the
  // 20th's CMBS pull (that Sunday) and Monday's weekly set, each once, oldest first.
  const slept = dueEntries({ last: at('2026-12-18T09:17:00Z'), now: at('2026-12-21T20:17:00Z'), env: ALL_ON });
  assert.deepEqual(slept.map((e) => e.id), ['daily-filings', 'weekly-mergerapps', 'weekly-people', 'monthly-cmbs', 'weekly-fdic']);
  assert.equal(new Set(slept.map((e) => e.id)).size, slept.length);
  // Off for a month: nothing older than the lookback (eight days) is caught up, so the 20th's CMBS pull of last month is not queued.
  const long = dueEntries({ last: at('2026-11-15T00:00:00Z'), now: at('2026-12-18T12:00:00Z'), env: {} });
  assert.deepEqual(long.map((e) => e.id).sort(), ['weekly-fdic', 'weekly-mergerapps']);
  assert.ok(long.every((e) => e.at >= '2026-12-10T12:00:00.000Z'));
  assert.deepEqual(dueEntries({ last: at('2026-12-22T08:17:00Z'), now: at('2026-12-22T09:17:00Z'), env: ALL_ON }), [], 'a quiet hour');
});

const fakeClient = () => { const queued = []; let n = 100; return { queued, enqueue: async (kind, params) => { queued.push({ kind, params }); return ++n; } }; };
const fakeWork = (outcomes = []) => { const seen = []; return { seen, workImpl: async (a) => { seen.push({ max: a.max }); return outcomes; } }; };

test('a tick with queueing off runs the queue and nothing else: no job queued, no check, the state untouched', async () => {
  const client = fakeClient(), w = fakeWork([{ id: 7, kind: 'research.run', outcome: 'done' }]);
  const state = { lastTick: '2026-12-14T00:00:00.000Z' };
  const r = await tick({ client, rules: {}, env: ALL_ON, now: at('2026-12-21T14:17:00Z'), state, workImpl: w.workImpl, verify: async () => { throw new Error('not called'); } });
  assert.deepEqual(client.queued, []);
  assert.deepEqual(r, { queued: [], jobs: [{ id: 7, kind: 'research.run', outcome: 'done' }], checks: [], ok: true, state });
  assert.deepEqual(w.seen, [{ max: 20 }]);
});

test('a tick with queueing on: queues what came due in order, runs the queue, runs those checks, and moves its clock', async () => {
  const client = fakeClient(), w = fakeWork([{ id: 101, kind: 'sources.fdic', outcome: 'done' }]);
  const checked = [];
  const now = at('2026-12-21T14:17:00Z');
  const r = await tick({ client, rules: {}, env: {}, now, state: { lastTick: '2026-12-21T13:17:00.000Z' }, queue: true, workImpl: w.workImpl, verify: async (n) => { checked.push(n); return true; } });
  assert.deepEqual(client.queued, [{ kind: 'sources.fdic', params: {} }, { kind: 'score.run', params: { draftBuybox: true } }, { kind: 'triage.run', params: {} }]);
  assert.deepEqual(r.queued.map((q) => [q.entry, q.kind, q.id]), [['weekly-fdic', 'sources.fdic', 101], ['weekly-fdic', 'score.run', 102], ['weekly-fdic', 'triage.run', 103]]);
  assert.deepEqual(checked, ['fdic']);
  assert.equal(r.ok, true);
  assert.equal(r.state.lastTick, now.toISOString());
  // The next tick an hour later queues nothing again.
  const again = fakeClient();
  await tick({ client: again, rules: {}, env: {}, now: at('2026-12-21T15:17:00Z'), state: r.state, queue: true, workImpl: fakeWork().workImpl });
  assert.deepEqual(again.queued, []);
});

test('a first tick looks back one hour only; a failed job or check makes the tick not ok; a check that throws is a failed check', async () => {
  const first = fakeClient();
  await tick({ client: first, rules: {}, env: ALL_ON, now: at('2026-12-21T20:17:00Z'), state: {}, queue: true, workImpl: fakeWork().workImpl });
  assert.deepEqual(first.queued, [], 'Monday 13:41 was more than an hour ago: a new host does not replay the week');
  const bad = await tick({ client: fakeClient(), rules: {}, env: {}, now: at('2026-12-21T14:17:00Z'), state: { lastTick: '2026-12-21T13:17:00.000Z' }, queue: true, workImpl: fakeWork([{ id: 1, kind: 'sources.fdic', outcome: 'failed' }]).workImpl });
  assert.equal(bad.ok, false);
  const lines = [];
  const thrown = await tick({ client: fakeClient(), rules: {}, env: {}, now: at('2026-12-21T14:17:00Z'), state: { lastTick: '2026-12-21T13:17:00.000Z' }, queue: true, workImpl: fakeWork().workImpl, verify: async () => { throw new Error('source unreachable'); }, log: (l) => lines.push(l) });
  assert.deepEqual(thrown.checks, [{ entry: 'weekly-fdic', name: 'fdic', ok: false }]);
  assert.equal(thrown.ok, false);
  assert.ok(lines.some((l) => /verify fdic: source unreachable/.test(l)));
});

test('a queue that cannot be reached leaves the clock where it was, so the same entries are queued next time; a dry run queues nothing', async () => {
  const state = { lastTick: '2026-12-21T13:17:00.000Z' };
  const down = { enqueue: async () => { throw new Error('HTTP 522'); } };
  await assert.rejects(() => tick({ client: down, rules: {}, env: {}, now: at('2026-12-21T14:17:00Z'), state, queue: true, workImpl: fakeWork().workImpl }), /522/);
  assert.deepEqual(state, { lastTick: '2026-12-21T13:17:00.000Z' });
  const client = fakeClient(), w = fakeWork(), lines = [];
  const dry = await tick({ client, rules: {}, env: {}, now: at('2026-12-21T14:17:00Z'), state, queue: true, dryRun: true, workImpl: w.workImpl, log: (l) => lines.push(l) });
  assert.deepEqual(client.queued, []); assert.deepEqual(w.seen, []);
  assert.equal(dry.queued.length, 3); assert.equal(dry.state, state);
  assert.match(lines[0], /^would queue sources\.fdic \(weekly-fdic, due 2026-12-21T13:41:00\.000Z\)$/);
});

test('the state file: outside the repository only, readable by its owner only, and a damaged file reads as empty', () => {
  assert.throws(() => statePath({ OUTBOUND_MINI_STATE: join(REPO, 'mini-state.json') }), /inside the repository/);
  const p = join(makeDir(), 'nested', 'mini-state.json');
  assert.equal(statePath({ OUTBOUND_MINI_STATE: p }), p);
  assert.deepEqual(readState(p), {});
  writeState(p, { lastTick: '2026-12-21T14:17:00.000Z' });
  assert.deepEqual(readState(p), { lastTick: '2026-12-21T14:17:00.000Z' });
  assert.equal(statSync(p).mode & 0o777, 0o600);
  writeState(p, { lastTick: 'x' }); assert.deepEqual(readState(p), { lastTick: 'x' });
  for (const junk of ['not json', '[1]', 'null']) { writeFileSync(p, junk); assert.deepEqual(readState(p), {}); }
});

test('the launchd pieces: the script refuses a readable secrets file and one inside the repository; the plist runs it hourly', () => {
  const sh = readFileSync(join(REPO, 'scripts', 'mini', 'run-tick.sh'), 'utf8');
  assert.match(sh, /chmod 600/); assert.match(sh, /must not be inside the repository/); assert.match(sh, /exec node cli\.mjs mini tick "\$@"/);
  assert.ok(statSync(join(REPO, 'scripts', 'mini', 'run-tick.sh')).mode & 0o100, 'executable');
  assert.doesNotMatch(sh, /SUPABASE_SERVICE_ROLE_KEY=|sb_secret_|eyJ/, 'no secret in the script');
  const plist = readFileSync(join(REPO, 'scripts', 'mini', 'com.valleycapital.outbound-worker.plist'), 'utf8');
  assert.match(plist, /<key>Minute<\/key><integer>17<\/integer>/);
  assert.match(plist, /scripts\/mini\/run-tick\.sh/);
  assert.doesNotMatch(plist, /\/Users\/[a-z]/i, 'a template: no real path');
});
