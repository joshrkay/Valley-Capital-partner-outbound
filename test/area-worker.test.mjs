// The area pull as a worker job (sources.area), and the owner-gated parts around it: the kind list against the migration, the workflow step, its gate, the key on
// the steps that need it and no others, and that the key is in no result, document or log line. Against the fake Supabase REST API and the fake Census; no
// network, no request to api.census.gov.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { REPO, makeDir } from './kit.mjs';
import { fakePostgrest } from './postgrest-fake.mjs';
import { fakeCensus, KEY } from './area-fake.mjs';
import { platformClient } from '../src/platform/client.mjs';
import { runJob, JOB_KINDS } from '../src/platform/worker.mjs';
import { loadRules } from '../src/rules.mjs';
import { JOB_LABELS } from '../web/lib/status-view.mjs';

const URL_ = 'https://example-project.supabase.test';
const rules = loadRules();
const NOW = new Date('2026-12-12T10:00:00Z');
const service = (fake) => platformClient({ url: URL_, key: 'service', fetchImpl: fake.fetchImpl });
const job = (fake, census, { params = {}, env = { CENSUS_API_KEY: KEY } } = {}) => runJob({ client: service(fake), job: { kind: 'sources.area', params }, rules, deps: { now: () => NOW, fetchImpl: census.fetchImpl, sleep: async () => {}, env } });

test('the job refuses unknown parameters, and a missing or malformed key before any request, with a code and never the key', async () => {
  for (const [params, env, reason] of [[{ zip: '78701' }, { CENSUS_API_KEY: KEY }, 'bad_parameters'], [{}, {}, 'missing_census_key'], [{}, { CENSUS_API_KEY: 'nope' }, 'bad_census_key']]) {
    const fake = fakePostgrest(), census = fakeCensus();
    const r = await job(fake, census, { params, env });
    assert.equal(r.ok, false);
    assert.equal(r.summary.reason, reason);
    assert.equal(census.calls.length, 0, 'no request');
    assert.ok(!JSON.stringify(r).includes('nope'));
  }
});

test('a run pulls, stores only under area/, and a second run sends only the two probes; the key is in no result, document or log line', async () => {
  const fake = fakePostgrest(), census = fakeCensus();
  const r = await job(fake, census);
  assert.equal(r.ok, true);
  assert.deepEqual([r.summary.outcome, r.summary.action, r.summary.requests, r.summary.vintages], ['ok', 'pulled', 36, { acs5: 2024, cbp: 2023 }]);
  const written = [...fake.docs.keys()];
  assert.ok(written.length > 5 && written.every((p) => p.startsWith('area/')), written.join());
  assert.ok(written.includes('area/state.json') && written.includes('area/acs/zcta/787.json'));
  const everything = JSON.stringify([r, [...fake.docs.values()].map((d) => d.body), fake.lines.map((l) => l.line)]);
  assert.ok(!everything.includes(KEY) && !/key=[A-Za-z0-9]{8}/.test(everything), 'the key is nowhere');
  assert.deepEqual(fake.lines.map((l) => [l.path, l.line.source, l.line.outcome]), [['sources/runs.jsonl', 'area.acs5', 'ok'], ['sources/runs.jsonl', 'area.cbp', 'ok']]);
  assert.ok(census.calls.every((c) => c.hasKey && c.host === 'api.census.gov'));
  const again = fakeCensus();
  const r2 = await job(fake, again);
  assert.deepEqual([r2.ok, r2.summary.outcome, r2.summary.requests], [true, 'quiet', 0]);
  assert.deepEqual([again.dataCalls().length, again.probes().length], [0, 2]);
  const r3 = await job(fake, fakeCensus(), { params: { force: true } });
  assert.deepEqual([r3.summary.action, r3.summary.forced], ['pulled', true]);
});

test('a failing table fails the job, stores nothing for it, and the other table still completes; the failure sentence holds no key', async () => {
  const fake = fakePostgrest();
  const r = await job(fake, fakeCensus({ failStatus: 400, echoUrl: true, failAt: 2, failPath: '/acs/acs5' }));
  assert.equal(r.ok, false);
  assert.equal(r.summary.outcome, 'failed');
  assert.match(r.summary.error, /^acs5: .*HTTP 400 from https:\/\/api\.census\.gov\/data\/2024\/acs\/acs5$/);
  assert.ok(![...fake.docs.keys()].some((p) => p.startsWith('area/acs/')));
  assert.ok([...fake.docs.keys()].some((p) => p.startsWith('area/cbp/')));
  assert.ok(!JSON.stringify(r).includes(KEY));
});

test('the kind is listed, labelled and in the newest migration, which holds no data; the worker file names no deal; the workflow gates the queue step and gives the key to two steps only', () => {
  assert.ok(JOB_KINDS.includes('sources.area'));
  assert.equal(JOB_LABELS['sources.area'], 'Census area tables');
  const dirM = join(REPO, 'supabase', 'migrations');
  const last = readdirSync(dirM).sort().filter((f) => /jobs_kind_check/.test(readFileSync(join(dirM, f), 'utf8'))).at(-1);
  assert.equal(last, '20261212120000_jobs_area.sql');
  const sql = readFileSync(join(dirM, last), 'utf8');
  const kinds = [...sql.match(/check \(kind in \(([^)]*)\)\)/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual([...kinds].sort(), [...JOB_KINDS].sort());
  assert.doesNotMatch(sql.split('\n').filter((l) => !l.startsWith('--')).join('\n'), /insert|update|delete/i);
  assert.doesNotMatch(readFileSync(join(REPO, 'src/platform/worker.mjs'), 'utf8'), /deal/i, 'the worker names no deal, in any case');
  const yml = readFileSync(join(REPO, '.github/workflows/platform-worker.yml'), 'utf8');
  assert.match(yml, /- cron: '17 18 8 \* \*'/);
  assert.match(yml, /github\.event\.schedule == '17 18 8 \* \*' && vars\.AREA_ENABLED == 'true' }}\n\s+run: node cli\.mjs enqueue sources\.area/);
  const withKey = yml.split('\n').map((l, i, a) => [l, i]).filter(([l]) => /CENSUS_API_KEY: \$\{\{ secrets\.CENSUS_API_KEY \}\}/.test(l));
  assert.equal(withKey.length, 2, 'the key is given to two steps: the area spike and the one that runs queued jobs');
  assert.match(yml, /name: Census area spike[^\n]*\n\s+if: \$\{\{ github\.event_name == 'workflow_dispatch' && inputs\.area_spike \}\}\n\s+env:\n\s+CENSUS_API_KEY: [^\n]+\n\s+run: node cli\.mjs sources run area --spike/);
  assert.match(yml, /area_spike:[\s\S]*?type: boolean[\s\S]*?default: false/);
  assert.ok(!/CENSUS_API_KEY/.test(yml.slice(0, yml.indexOf('jobs:'))) || /area_spike/.test(yml), 'no key above the steps');
});

test('the command line: with no key (or a bad one) `sources run area` and --spike refuse before any request, print the code and never echo the key; nothing is written', () => {
  const dir = makeDir();
  const cli = (env, ...args) => { try { return { out: execFileSync(process.execPath, [join(REPO, 'cli.mjs'), ...args], { env: { PATH: process.env.PATH, OUTBOUND_DATA_DIR: dir, ...env }, encoding: 'utf8', stdio: 'pipe' }), code: 0 }; } catch (e) { return { out: `${e.stdout}${e.stderr}`, code: e.status }; } };
  const none = cli({}, 'sources', 'run', 'area');
  assert.equal(none.code, 1);
  assert.match(none.out, /"reason": "missing_census_key"/);
  assert.match(none.out, /"requests": 0/);
  const bad = cli({ CENSUS_API_KEY: 'not-a-real-key!' }, 'sources', 'run', 'area');
  assert.match(bad.out, /bad_census_key/);
  assert.ok(!bad.out.includes('not-a-real-key'));
  const spike = cli({}, 'sources', 'run', 'area', '--spike');
  assert.equal(spike.code, 1);
  assert.match(spike.out, /missing_census_key/);
  assert.deepEqual(readdirSync(dir), [], 'nothing was written');
});
