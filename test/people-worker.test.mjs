// The people directory as a worker job (people.build): one bank, every bank, bad parameters, a suppression list that cannot be read, one failing bank among
// several, the kind list against the migration, the workflow step and its gate, and that nothing a refused page, a suppressed person or a bank could leak
// reaches the stored result, stdout or stderr. Against the fake Supabase REST API; no network. Invented names only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, readdirSync } from 'node:fs';
import { put, REPO } from './kit.mjs';
import { fakePostgrest } from './postgrest-fake.mjs';
import { platformClient } from '../src/platform/client.mjs';
import { push } from '../src/platform/move.mjs';
import { snapshotFromDir, withUnitOfWork } from '../src/uow.mjs';
import { work, runJob, JOB_KINDS } from '../src/platform/worker.mjs';
import { loadRules } from '../src/rules.mjs';
import { JOB_LABELS } from '../web/lib/status-view.mjs';
import { world, finding, person, KEY, OTHER, NOW } from './people-kit.mjs';

const URL_ = 'https://example-project.supabase.test';
const rules = loadRules();
const deps = { now: () => NOW };
const service = (fake) => platformClient({ url: URL_, key: 'service', fetchImpl: fake.fetchImpl });
const pat = (fake) => platformClient({ url: URL_, key: 'anon-key', accessToken: 'user:pat@example.test', fetchImpl: fake.fetchImpl });
async function platformWith(dir) { const fake = fakePostgrest(); await push({ client: service(fake), dir }); return fake; }
const run = (fake, params) => runJob({ client: service(fake), job: { kind: 'people.build', params }, rules, deps });
// An in-memory platform over a folder, where a document can be made unreadable (a string that is not JSON); every unit of work loads only what it names and flushes into the same state.
function memClient(dir, overrides = {}) {
  const state = { ...snapshotFromDir(dir).docs, ...overrides };
  const covered = (prefixes, path) => prefixes.some((p) => p === '' || path === p || (p.endsWith('/') && path.startsWith(p)));
  const client = { state, units: [], unitOfWork: async (prefixes, fn) => {
    client.units.push(prefixes);
    const { result } = await withUnitOfWork({ load: async (pre) => ({ docs: Object.fromEntries(Object.entries(state).filter(([k]) => covered(pre, k))), texts: {}, logs: {}, versions: {} }),
      flush: async (plan) => { for (const d of plan.docs) state[d.path] = d.body; } }, prefixes, fn);
    return { result };
  } };
  return client;
}
const runOn = (client, params) => runJob({ client, job: { kind: 'people.build', params }, rules, deps });
const peopleDocs = (fake) => [...fake.docs.keys()].filter((p) => p.startsWith('people/')).sort();

test('the kind is in JOB_KINDS, has a status label, and the newest migration that sets the kinds lists exactly the worker\'s kinds', () => {
  assert.ok(JOB_KINDS.includes('people.build'));
  assert.equal(JOB_LABELS['people.build'], 'People directory build');
  const dirM = join(REPO, 'supabase', 'migrations');
  const last = readdirSync(dirM).sort().filter((f) => /jobs_kind_check/.test(readFileSync(join(dirM, f), 'utf8'))).at(-1);
  assert.equal(last, '20261212120000_jobs_area.sql', 'the newest migration (the people kind is still in its list)');
  const sql = readFileSync(join(dirM, last), 'utf8');
  const kinds = [...sql.match(/check \(kind in \(([^)]*)\)\)/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual([...kinds].sort(), [...JOB_KINDS].sort());
  assert.doesNotMatch(sql.split('\n').filter((l) => !l.startsWith('--')).join('\n'), /insert|update|delete/i, 'no data in it');
  // The documents table accepts the directory's paths.
  const foundation = readFileSync(join(dirM, '20261113180000_platform_foundation.sql'), 'utf8');
  const rule = new RegExp(foundation.match(/path text primary key check \(path ~ '([^']+)'/)[1]);
  assert.ok(rule.test('people/fdic-99999.json'));
});

test('the workflow queues people.build weekly, only when PEOPLE_BUILD_ENABLED is "true", before the worker runs', () => {
  const y = readFileSync(join(REPO, '.github', 'workflows', 'platform-worker.yml'), 'utf8');
  const cron = y.match(/- cron: '(\d+ \d+ \* \* \d)'\s+# Sundays[^\n]*people-directory/)?.[1];
  assert.ok(cron, 'a weekly cron for it');
  const step = new RegExp(`- name: Queue the weekly people-directory build\\n\\s+if: \\$\\{\\{ github\\.event\\.schedule == '${cron.replace(/\*/g, '\\*')}' && vars\\.PEOPLE_BUILD_ENABLED == 'true' \\}\\}\\n\\s+run: node cli\\.mjs enqueue people\\.build\\n`).exec(y);
  assert.ok(step, 'the step, gated on PEOPLE_BUILD_ENABLED');
  assert.ok(step.index < y.indexOf('- name: Run queued jobs'));
  assert.match(y, /20261210120000_jobs_people\.sql\) is applied/, 'the comment says the migration must be applied first');
  assert.equal(y.split(cron).length, 3, 'the cron appears once in the schedule and once in the gate');
});

test('one bank: only that bank is built, and the result holds numbers only', async () => {
  const fake = await platformWith(world());
  const out = await run(fake, { bank: KEY });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.deepEqual(peopleDocs(fake), ['people/fdic-99999.json']);
  assert.deepEqual(Object.keys(out.summary).sort(), ['banks', 'built', 'dropped', 'failed', 'failedBy', 'records', 'seatsEmpty', 'seatsFilled', 'sources', 'suppressed']);
  assert.deepEqual([out.summary.banks, out.summary.built, out.summary.failed], [1, 1, 0]);
  assert.ok(out.summary.records >= 2 && out.summary.sources >= 2 && out.summary.seatsFilled >= 1 && out.summary.seatsFilled + out.summary.seatsEmpty === 6, JSON.stringify(out.summary));
  const flat = (v) => (v && typeof v === 'object' ? Object.values(v).flatMap(flat) : [v]);
  assert.ok(flat(out.summary).every((x) => typeof x === 'number'), 'numbers only');
  assert.ok(Object.keys(out.summary.dropped).every((k) => /^[a-zA-Z]+$/.test(k)));
});

test('no parameters: every bank that has an account is built, each in its own unit of work; running it again changes nothing', async () => {
  const fake = await platformWith(world());
  const out = await run(fake, {});
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.deepEqual(peopleDocs(fake), ['people/fdic-11111.json', 'people/fdic-99999.json']);
  assert.deepEqual([out.summary.banks, out.summary.built, out.summary.failed], [2, 2, 0]);
  const again = await run(fake, undefined);
  assert.deepEqual(again.summary, out.summary);
});

test('bad parameters fail before anything is loaded', async () => {
  const fake = await platformWith(world());
  const calls = () => fake.requests?.length ?? 0;
  for (const params of [{ bank: 'fdic:abc' }, { bank: 'fdic:' }, { bank: 'acme' }, { bank: 7 }, { bank: 'fdic:99999 ' }, { bank: 'fdic:123456789012' }, { extra: 1 }, { bank: KEY, force: true }, { account: 'acme-bank' }]) {
    const before = calls();
    const out = await run(fake, params);
    assert.deepEqual([out.ok, out.summary], [false, { reason: 'bad_parameters' }], JSON.stringify(params));
    assert.equal(calls(), before, 'nothing was loaded');
  }
  assert.deepEqual(peopleDocs(fake), []);
});

test('a suppression list that cannot be read fails the job and writes nothing', async () => {
  const client = memClient(world(), { 'suppression.json': '{ not json' });
  for (const params of [{}, { bank: KEY }]) {
    const out = await runOn(client, params);
    assert.deepEqual([out.ok, out.summary], [false, { reason: 'suppression_unreadable' }]);
  }
  assert.deepEqual(Object.keys(client.state).filter((k) => k.startsWith('people/')), []);
});

test('one failing bank among several: the others are built, the failed one\'s file is not overwritten, and the job reports failure with a code', async () => {
  const client = memClient(world(), { 'people/fdic-11111.json': '{ damaged' });
  const out = await runOn(client, {});
  assert.equal(out.ok, false);
  assert.deepEqual([out.summary.banks, out.summary.built, out.summary.failed, out.summary.failedBy], [2, 1, 1, { directory_unreadable: 1 }]);
  assert.equal(client.state['people/fdic-11111.json'], '{ damaged', 'not overwritten');
  assert.ok(client.state['people/fdic-99999.json'], 'the other bank is built');
  assert.doesNotMatch(JSON.stringify(out.summary), /fdic|people\/|json/);
  assert.equal(client.units.length, 3, 'one read-only unit of work, then one per bank');
});

test('nothing refused, suppressed or identifying reaches the stored result, stdout or stderr', async () => {
  const dir = world({ extraFindings: [
    finding('L1', { source_url: 'https://acmebank.test/team/leakpage-one', quote: 'Jordan Sample Divorced, Chief Credit Officer, Acme Community Bank', entities: [person('Jordan Sample Divorced', 'Chief Credit Officer')] }),                       // a refused name
    finding('L2', { source_url: 'https://acmebank.test/team/leakpage-two-sober', quote: 'Kim Leakname, President, Acme Community Bank', entities: [person('Kim Leakname', 'President')] }),                                            // a refused page address
    finding('L3', { source_url: 'https://refused-host-leak.test/leakpage-three', quote: 'Lee Leakhost, President, Acme Community Bank', entities: [person('Lee Leakhost', 'President')] }),                                           // a refused host
    finding('L4', { source_url: 'https://acmebank.test/leakpage-four', quote: 'Quinn Hiddenname, President, Acme Community Bank', entities: [person('Quinn Hiddenname', 'President')] }),                                              // a suppressed person
    finding('L5', { source_url: 'https://acmebank.test/leakpage-five', quote: 'Pat Leaktitle, Chief Credit Officer and Golfer, Acme Community Bank', entities: [person('Pat Leaktitle', 'Chief Credit Officer and Golfer')] }),    // a refused title
  ] });
  put(dir, 'suppression.json', { entries: [{ type: 'person', value: 'Quinn Hiddenname', reason: 'asked' }] });
  const fake = await platformWith(dir);
  await pat(fake).enqueue('people.build');
  const captured = [];
  const w = { out: process.stdout.write, err: process.stderr.write }, c = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  process.stdout.write = (s) => { captured.push(String(s)); return true; };
  process.stderr.write = (s) => { captured.push(String(s)); return true; };
  for (const k of Object.keys(c)) console[k] = (...a) => captured.push(a.join(' '));
  let done, logged = [];
  try { done = await work({ client: service(fake), rules, deps, log: (l) => logged.push(l) }); }
  finally { process.stdout.write = w.out; process.stderr.write = w.err; Object.assign(console, c); }
  assert.deepEqual(done.map((d) => [d.kind, d.outcome]), [['people.build', 'done']]);
  const job = fake.jobs[0];
  assert.equal(job.status, 'done', JSON.stringify(job.result));
  assert.ok(job.result.dropped.name >= 1 && job.result.dropped.address >= 1 && job.result.dropped.suppressed >= 1 && job.result.dropped.unlisted >= 1 && job.result.dropped.title >= 1, JSON.stringify(job.result.dropped));
  const everything = JSON.stringify([job, job.result, done]) + captured.join('\n') + logged.join('\n');
  for (const s of ['Jordan', 'Sample', 'Kim', 'Leak', 'Quinn', 'Hidden', 'Pat ', 'Golfer', 'Divorced', 'leakpage', 'sober', 'refused-host', 'acmebank', 'samplebank', 'news.test', 'linkedin', 'Acme', 'Zeta', 'fdic:', 'fdic-', '99999', '11111', 'people/', 'http', 'Credit Officer', 'Robin', 'Example', 'Riley', 'Morgan', 'Placeholder']) {
    assert.ok(!everything.includes(s), `"${s}" appears in the stored result, the output or the log`);
  }
  assert.ok(logged.every((l) => /^job \d+ people\.build (done|failed)$/.test(l)), logged.join('|'));
  assert.deepEqual(captured, [], 'nothing was printed');
});
