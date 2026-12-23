// The schema check (src/platform/doctor.mjs), against a fake that answers the way Supabase's REST API does for the service key.
// The fake keeps one jobs row and applies Postgres's rule: a row's check constraints are tested in name order, so an unknown kind is
// refused by jobs_kind_check before the impossible status is refused by jobs_status_check (seen on the live project, 2026-12-22).
import test from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { doctor, doctorReport, migrationMap, PROBE, LATER_TABLES } from '../src/platform/doctor.mjs';
import { JOB_KINDS } from '../src/platform/worker.mjs';

const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), '..', 'supabase', 'migrations');
const URL_ = 'https://abcdefghijklmnop.supabase.co';
const KEY = 'sb_secret_example';
const json = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status });
const STATUSES = ['queued', 'running', 'done', 'failed'];
const violation = (c) => json(400, { code: '23514', message: `new row for relation "jobs" violates check constraint "${c}"`, details: 'Failing row contains (redacted).' });

function fakeProject({ accepts = JOB_KINDS, tables = LATER_TABLES.map((t) => t.table), rows = [{ id: 4, kind: 'score.run', status: 'done' }], statusRule = true, kindRuleName = 'jobs_kind_check' } = {}) {
  const calls = [];
  const jobs = structuredClone(rows);
  const fetchImpl = async (url, init) => {
    const u = new URL(url); const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method: init.method, path: u.pathname, search: u.search, body, headers: init.headers });
    const name = u.pathname.replace('/rest/v1/', '');
    if (init.method === 'GET' && name === 'jobs') return json(200, jobs.slice(0, 1));
    if (init.method === 'GET') return tables.includes(name) ? json(200, []) : json(404, { code: 'PGRST205', message: `Could not find the table 'public.${name}' in the schema cache` });
    if (init.method === 'PATCH' && name === 'jobs') {
      const row = jobs.find((j) => `?id=eq.${j.id}` === u.search);
      if (!row) return json(204);
      if (!accepts.includes(body.kind)) return violation(kindRuleName);
      if (statusRule && !STATUSES.includes(body.status)) return violation('jobs_status_check');
      Object.assign(row, body);
      return json(204);
    }
    return json(405, { message: 'not allowed' });
  };
  return { fetchImpl, calls, jobs };
}
const run = (f, over = {}) => doctor({ url: URL_, key: KEY, migrationsDir: MIGRATIONS, fetchImpl: f.fetchImpl, ...over });
const byId = (r) => Object.fromEntries(r.checks.map((c) => [c.id, c]));

test('the migration files: which file first allows each job kind and creates each later table; every kind the code can queue has one', () => {
  const m = migrationMap(MIGRATIONS);
  assert.deepEqual(JOB_KINDS.filter((k) => !m.kinds[k]), []);
  assert.deepEqual(Object.keys(m.kinds).sort(), [...JOB_KINDS].sort(), 'job kinds only: the documents table has a kind column of its own');
  assert.equal(m.kinds['sources.fdic'], '20261113180000_platform_foundation.sql');
  assert.equal(m.kinds['sources.area'], '20261212120000_jobs_area.sql');
  assert.equal(m.tables.mail_connections, '20261211120000_mail_connections.sql');
  assert.deepEqual(m.files, [...m.files].sort());
});

test('a database with every migration applied passes, and nothing in it is changed', async () => {
  const f = fakeProject();
  const r = await run(f);
  assert.equal(r.ok, true, JSON.stringify(r.checks.filter((c) => !c.ok)));
  assert.deepEqual(r.apply, []);
  assert.deepEqual(f.jobs, [{ id: 4, kind: 'score.run', status: 'done' }]);
  assert.match(doctorReport(r), /accepts everything this code can ask of it/);
  // Every write is an update of the one existing row carrying the impossible status; nothing is inserted, nothing is deleted, no function is called.
  const writes = f.calls.filter((c) => c.method !== 'GET');
  assert.equal(writes.length, JOB_KINDS.length + 1);
  for (const w of writes) { assert.equal(w.method, 'PATCH'); assert.equal(w.path, '/rest/v1/jobs'); assert.equal(w.search, '?id=eq.4'); assert.equal(w.body.status, PROBE); }
  assert.equal(writes[0].body.kind, PROBE, 'the control comes first');
  assert.ok(!f.calls.some((c) => c.path.includes('/rpc/')));
  // A later table is asked for no rows.
  assert.ok(f.calls.some((c) => c.path === '/rest/v1/mail_connections' && /limit=0/.test(c.search)));
});

test('the live state seen on 2026-12-22: three kinds refused and the mail table missing, each with its migration, in apply order', async () => {
  const f = fakeProject({ accepts: JOB_KINDS.filter((k) => !['sources.sba504', 'people.build', 'sources.area'].includes(k)), tables: [] });
  const r = await run(f);
  const c = byId(r);
  assert.equal(r.ok, false);
  assert.deepEqual(r.apply, ['20261209130000_jobs_sba504.sql', '20261210120000_jobs_people.sql', '20261211120000_mail_connections.sql', '20261212120000_jobs_area.sql']);
  assert.match(c['kind.sources.sba504'].summary, /refuses job kind sources\.sba504.*Apply supabase\/migrations\/20261209130000_jobs_sba504\.sql/);
  assert.match(c['table.mail_connections'].summary, /does not exist.*20261211120000_mail_connections\.sql/);
  assert.match(c['jobs.kinds'].summary, new RegExp(`^${JOB_KINDS.length - 3} of ${JOB_KINDS.length} job kinds`));
  assert.equal(c['kind.sweep.run'], undefined, 'an accepted kind gets no line of its own');
  assert.deepEqual(f.jobs, [{ id: 4, kind: 'score.run', status: 'done' }]);
  const text = doctorReport(r);
  assert.match(text, /FAIL  kind\.people\.build/);
  assert.match(text, /apply in this order[\s\S]*jobs_sba504\.sql\n[\s\S]*jobs_area\.sql/);
});

test('it never guesses: an empty jobs table, rules not named as the migrations name them, or an unreadable table are UNKNOWN', async () => {
  const empty = byId(await run(fakeProject({ rows: [] })))['jobs.kinds'];
  assert.equal(empty.ok, false); assert.equal(empty.unknown, true); assert.match(empty.summary, /empty/);
  const renamed = fakeProject({ kindRuleName: 'jobs_check1' });
  const odd = byId(await run(renamed))['jobs.kinds'];
  assert.equal(odd.unknown, true); assert.match(odd.summary, /Cannot tell/);
  assert.equal(renamed.calls.filter((c) => c.method === 'PATCH').length, 1, 'after a failed control no kind is asked about');
  const denied = { fetchImpl: async () => json(401, { code: '42501', message: 'permission denied' }) };
  const d = byId(await run(denied));
  assert.equal(d['jobs.kinds'].unknown, true); assert.equal(d['table.mail_connections'].unknown, true);
  assert.match(doctorReport(await run(denied)), /^UNKNOWN  table\.mail_connections/m);
});

test('a database that would accept the impossible row: the row is put back exactly and the check fails', async () => {
  const f = fakeProject({ statusRule: false });
  const r = await run(f);
  assert.equal(r.ok, false);
  assert.match(byId(r)['jobs.kinds'].summary, /jobs_status_check is missing\. Job 4 was put back/);
  assert.deepEqual(f.jobs, [{ id: 4, kind: 'score.run', status: 'done' }]);
});

test('it refuses the public key and a URL that is not a project URL; a kind with no migration fails the repository check', async () => {
  const f = fakeProject();
  await assert.rejects(() => run(f, { key: 'sb_publishable_abc' }), /public key/);
  await assert.rejects(() => run(f, { url: 'https://example.test' }), /project URL/);
  assert.equal(f.calls.length, 0);
  const r = await run(fakeProject({ accepts: [...JOB_KINDS, 'new.kind'] }), { kinds: [...JOB_KINDS, 'new.kind'] });
  assert.equal(byId(r)['repo.kinds'].ok, false);
  assert.match(byId(r)['repo.kinds'].summary, /new\.kind, which no migration allows/);
});
