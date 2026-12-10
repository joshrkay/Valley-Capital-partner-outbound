// PRD E12-S2: the platform migration, run against a real Postgres. It needs a disposable server, given as libpq connection settings:
//   OUTBOUND_TEST_PG="host=/tmp/vcpg port=54329 user=postgres" npm test
// Without OUTBOUND_TEST_PG these tests are skipped. Each run creates and drops its own database. Never point it at a real project.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { readdirSync, readFileSync } from 'node:fs';
import { REPO } from './kit.mjs';

const PG = process.env.OUTBOUND_TEST_PG;
const skip = PG ? false : 'set OUTBOUND_TEST_PG to a disposable Postgres to run the database tests';
const DB = `outbound_test_${process.pid}`;

function psql(sql, { db = DB, file } = {}) {
  const args = [`${PG} dbname=${db}`, '-v', 'ON_ERROR_STOP=1', '-X', '-tAq', ...(file ? ['-f', file] : ['-f', '-'])];
  const r = spawnSync('psql', args, { input: file ? undefined : sql, encoding: 'utf8' });
  return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
}
const must = (r) => { assert.ok(r.ok, r.err); return r.out; };
const lit = (v) => `'${String(v).replace(/'/g, "''")}'`;
// Runs SQL as a role with JWT claims, the way PostgREST does for each request.
const as = (role, claims, sql) => psql(`begin;\nset local role ${role};\nset local "request.jwt.claims" = ${lit(JSON.stringify(claims))};\n${sql};\ncommit;`);
const PAT = { role: 'authenticated', email: 'pat@example.test' };
const STRANGER = { role: 'authenticated', email: 'someone@example.test' };
const SERVICE = { role: 'service_role' };
const plan = (docs = [], lines = []) => lit(JSON.stringify({ docs, lines }));

test.before(() => {
  if (skip) return;
  must(psql(`drop database if exists ${DB}; create database ${DB};`, { db: 'postgres' }));
  must(psql('', { file: join(REPO, 'test', 'sql', 'supabase-shim.sql') }));
  for (const f of readdirSync(join(REPO, 'supabase', 'migrations')).sort()) must(psql('', { file: join(REPO, 'supabase', 'migrations', f) }));
  must(psql(`insert into principals (email, name) values ('pat@example.test', 'Pat Example'), ('gone@example.test', 'Former Principal');
             update principals set active = false where email = 'gone@example.test';`));
});
test.after(() => { if (!skip) psql(`drop database if exists ${DB};`, { db: 'postgres' }); });

test('a principal writes a new document, then a newer version of it', { skip }, () => {
  must(as('authenticated', PAT, `select flush_uow(${plan([{ path: 'accounts/acme.json', kind: 'json', body: { id: 'acme' }, baseVersion: 0 }])})`));
  must(as('authenticated', PAT, `select flush_uow(${plan([{ path: 'accounts/acme.json', kind: 'json', body: { id: 'acme', tier: 'A' }, baseVersion: 1 }])})`));
  assert.equal(must(as('authenticated', PAT, `select version || ' ' || (body->>'tier') || ' ' || updated_by from documents where path = 'accounts/acme.json'`)), '2 A pat@example.test');
});

test('a stale version undoes the whole flush and names the path', { skip }, () => {
  const r = as('authenticated', PAT, `select flush_uow(${plan([
    { path: 'accounts/new-one.json', kind: 'json', body: { id: 'new-one' }, baseVersion: 0 },
    { path: 'accounts/acme.json', kind: 'json', body: { id: 'acme', tier: 'B' }, baseVersion: 1 },   // it is at version 2 now
  ], [{ path: 'audit.jsonl', line: { type: 'should_not_land' } }])})`);
  assert.equal(r.ok, false);
  assert.match(r.err, /Conflict: accounts\/acme\.json changed since it was loaded/);
  assert.equal(must(as('authenticated', PAT, `select count(*) from documents where path = 'accounts/new-one.json'`)), '0', 'nothing in the plan was written');
  assert.equal(must(as('authenticated', PAT, `select count(*) from log_lines where line->>'type' = 'should_not_land'`)), '0');
});

test('creating a document someone else already created is a conflict, not an overwrite', { skip }, () => {
  const r = as('authenticated', PAT, `select flush_uow(${plan([{ path: 'accounts/acme.json', kind: 'json', body: { id: 'other' }, baseVersion: 0 }])})`);
  assert.equal(r.ok, false);
  assert.match(r.err, /Conflict: accounts\/acme\.json was created by someone else/);
});

test('text documents and log lines are stored, and log lines record who wrote them', { skip }, () => {
  must(as('authenticated', PAT, `select flush_uow(${plan([{ path: 'briefs/acme.md', kind: 'text', text: '# Brief', baseVersion: 0 }], [{ path: 'audit.jsonl', line: { type: 'research_done' } }])})`));
  assert.equal(must(as('authenticated', PAT, `select text from documents where path = 'briefs/acme.md'`)), '# Brief');
  assert.equal(must(as('authenticated', PAT, `select by from log_lines where line->>'type' = 'research_done'`)), 'pat@example.test');
});

test('someone who is not an active principal can read nothing and write nothing', { skip }, () => {
  for (const who of [STRANGER, { role: 'authenticated', email: 'gone@example.test' }]) {
    assert.equal(must(as('authenticated', who, 'select count(*) from documents')), '0');
    assert.equal(must(as('authenticated', who, 'select count(*) from principals')), '0');
    const w = as('authenticated', who, `select flush_uow(${plan([{ path: 'x.json', kind: 'json', body: {}, baseVersion: 0 }])})`);
    assert.equal(w.ok, false); assert.match(w.err, /Not allowed/);
  }
});

test('the anonymous key can do nothing at all', { skip }, () => {
  assert.equal(as('anon', {}, 'select count(*) from documents').ok, false);
  assert.equal(as('anon', {}, `select flush_uow(${plan()})`).ok, false);
  assert.equal(as('anon', {}, `select enqueue_job('score.run')`).ok, false);
});

test('a principal cannot write to a table directly: every write goes through the checked function', { skip }, () => {
  const r = as('authenticated', PAT, `insert into documents (path, kind, body, updated_by) values ('sneak.json', 'json', '{}', 'pat@example.test')`);
  assert.equal(r.ok, false); assert.match(r.err, /permission denied/);
  assert.equal(as('authenticated', PAT, `update documents set body = '{}' where path = 'accounts/acme.json'`).ok, false);
  assert.equal(as('authenticated', PAT, `delete from log_lines`).ok, false);
});

test('paths are checked: no climbing out with "..", and logs only in log_lines', { skip }, () => {
  assert.equal(as('authenticated', PAT, `select flush_uow(${plan([{ path: '../etc/x.json', kind: 'json', body: {}, baseVersion: 0 }])})`).ok, false);
  assert.equal(as('authenticated', PAT, `select flush_uow(${plan([{ path: 'touches.jsonl', kind: 'text', text: 'x', baseVersion: 0 }])})`).ok, false);
});

test('writing candidates/latest.json keeps the candidate table in step, removing banks no longer listed', { skip }, () => {
  const item = (key, tier, score) => ({ key, name: `Bank ${key}`, tier, score, axes: { distress: 10, fit: 20, timing: 5 }, metros: ['31080'], sectors: ['multifamily'], filtersFailed: [], card: { text: `card ${key}` }, latestRepdte: '20260630' });
  must(as('authenticated', PAT, `select flush_uow(${plan([{ path: 'candidates/latest.json', kind: 'json', body: { runId: 'score-1', provisional: true, items: [item('fdic:1', 'A', 70), item('fdic:2', 'B', 30)] }, baseVersion: 0 }])})`));
  assert.equal(must(as('authenticated', PAT, `select string_agg(key || ':' || tier || ':' || provisional || ':' || array_to_string(metros, ','), ' ' order by key) from candidates`)), 'fdic:1:A:true:31080 fdic:2:B:true:31080');
  must(as('authenticated', PAT, `select flush_uow(${plan([{ path: 'candidates/latest.json', kind: 'json', body: { runId: 'score-2', items: [item('fdic:2', 'A', 80)] }, baseVersion: 1 }])})`));
  assert.equal(must(as('authenticated', PAT, `select string_agg(key || ':' || tier || ':' || score || ':' || run_id, ' ') from candidates`)), 'fdic:2:A:80:score-2');
});

test('the job queue: principals queue, only the worker claims and finishes, and two claims never take the same job', { skip }, () => {
  const id = must(as('authenticated', PAT, `select enqueue_job('score.run', '{"draftBuybox": true}')`));
  assert.match(id, /^\d+$/);
  assert.equal(as('authenticated', PAT, 'select * from claim_job()').ok, false, 'a principal cannot claim');
  assert.equal(as('authenticated', PAT, `select enqueue_job('send.email')`).ok, false, 'unknown kinds are refused');
  const edgar = must(as('authenticated', PAT, `select enqueue_job('sources.edgar')`));
  assert.match(edgar, /^\d+$/, 'the second migration adds the CMBS pull');
  must(as('service_role', SERVICE, `update jobs set status = 'done' where id = ${edgar}`));
  const filings = must(as('authenticated', PAT, `select enqueue_job('sources.filings')`));
  assert.match(filings, /^\d+$/, 'the third migration adds the SEC filings listener');
  must(as('service_role', SERVICE, `update jobs set status = 'done' where id = ${filings}`));
  const claimed = must(as('service_role', SERVICE, 'select id || \' \' || kind || \' \' || status || \' \' || requested_by from claim_job()'));
  assert.equal(claimed, `${id} score.run running pat@example.test`);
  assert.equal(must(as('service_role', SERVICE, 'select count(*) from claim_job()')), '0', 'nothing else is queued');
  must(as('service_role', SERVICE, `select finish_job(${id}, true, '{"banks": 268}')`));
  assert.equal(must(as('authenticated', PAT, `select status || ' ' || (result->>'banks') from jobs where id = ${id}`)), 'done 268');
});

test('the fourth migration adds call prep and call notes (PRD E15) and keeps every earlier kind; still no kind sends', { skip }, () => {
  const constraint = must(psql(`select pg_get_constraintdef(oid) from pg_constraint where conname = 'jobs_kind_check'`));
  for (const kind of ['sources.fdic', 'sources.edgar', 'sources.filings', 'score.run', 'research.run', 'draft.run', 'call.prep', 'call.extract']) assert.ok(constraint.includes(`'${kind}'`), `${kind} is missing from ${constraint}`);
  for (const kind of ['call.prep', 'call.extract']) {
    const j = must(as('authenticated', PAT, `select enqueue_job('${kind}', '{"account": "acme", "date": "2026-11-17"}')`));
    assert.match(j, /^\d+$/, `${kind} is a job kind`);
    assert.equal(must(as('authenticated', PAT, `select kind || ' ' || status || ' ' || requested_by from jobs where id = ${j}`)), `${kind} queued pat@example.test`);
    must(as('service_role', SERVICE, `update jobs set status = 'done' where id = ${j}`));
  }
  assert.equal(as('authenticated', PAT, `select enqueue_job('call.send')`).ok, false, 'no kind that sends');
  assert.equal(as('anon', {}, `select enqueue_job('call.prep')`).ok, false, 'the anonymous key cannot queue a call brief');
});

test('no caller can run an internal function directly, even with Supabase\'s default grants on new functions', { skip }, () => {
  const item = { key: 'fdic:9', name: 'Sneaky', tier: 'A', score: 99, axes: {}, metros: [], sectors: [], filtersFailed: [] };
  for (const [role, who] of [['authenticated', PAT], ['authenticated', STRANGER], ['anon', {}]]) {
    const r = as(role, who, `select project_candidates(${lit(JSON.stringify({ runId: 'x', items: [item] }))})`);
    assert.equal(r.ok, false, `${role} ${who.email ?? ''} ran project_candidates`);
    assert.match(r.err, /permission denied/);
  }
  assert.equal(must(as('authenticated', PAT, `select count(*) from candidates where key = 'fdic:9'`)), '0');
  assert.equal(as('anon', {}, 'select * from claim_job()').ok, false);
});

test('only the reading grants Supabase gives by default survive: no API role can write a table directly', { skip }, () => {
  const out = must(psql(`select string_agg(grantee || ':' || privilege_type, ',' order by grantee, privilege_type) from information_schema.role_table_grants
    where table_schema = 'public' and table_name = 'documents' and grantee in ('anon', 'authenticated')`));
  assert.equal(out, 'authenticated:SELECT');
});

test('the fifth migration adds the weekly triage (PRD E6-S5) and keeps every earlier kind', { skip }, () => {
  const constraint = must(psql(`select pg_get_constraintdef(oid) from pg_constraint where conname = 'jobs_kind_check'`));
  for (const kind of ['sources.fdic', 'sources.edgar', 'sources.filings', 'score.run', 'triage.run', 'research.run', 'draft.run', 'call.prep', 'call.extract']) assert.ok(constraint.includes(`'${kind}'`), `${kind} is missing from ${constraint}`);
  const j = must(as('authenticated', PAT, `select enqueue_job('triage.run')`));
  assert.match(j, /^\d+$/);
  must(as('service_role', SERVICE, `update jobs set status = 'done' where id = ${j}`));
});

test('the sixth migration adds the FDIC loan-sale pull (PRD E16) and keeps every earlier kind', { skip }, () => {
  const constraint = must(psql(`select pg_get_constraintdef(oid) from pg_constraint where conname = 'jobs_kind_check'`));
  for (const kind of ['sources.fdic', 'sources.edgar', 'sources.filings', 'sources.fdicsales', 'score.run', 'triage.run', 'research.run', 'draft.run', 'call.prep', 'call.extract']) assert.ok(constraint.includes(`'${kind}'`), `${kind} is missing from ${constraint}`);
  const j = must(as('authenticated', PAT, `select enqueue_job('sources.fdicsales')`));
  assert.match(j, /^\d+$/);
  must(as('service_role', SERVICE, `update jobs set status = 'done' where id = ${j}`));
});

test('the enforcement migration adds the enforcement-orders pull (PRD next-five E18-S2) and keeps every earlier kind', { skip }, () => {
  const constraint = must(psql(`select pg_get_constraintdef(oid) from pg_constraint where conname = 'jobs_kind_check'`));
  for (const kind of ['sources.fdic', 'sources.edgar', 'sources.filings', 'sources.fdicsales', 'sources.enforcement', 'score.run', 'triage.run', 'research.run', 'draft.run', 'call.prep', 'call.extract']) assert.ok(constraint.includes(`'${kind}'`), `${kind} is missing from ${constraint}`);
  const j = must(as('authenticated', PAT, `select enqueue_job('sources.enforcement')`));
  assert.match(j, /^\d+$/);
  must(as('service_role', SERVICE, `update jobs set status = 'done' where id = ${j}`));
});

test('the merger-applications migration adds sources.mergerapps (PRD next-five E18-S3) and keeps every earlier kind', { skip }, () => {
  const constraint = must(psql(`select pg_get_constraintdef(oid) from pg_constraint where conname = 'jobs_kind_check'`));
  for (const kind of ['sources.fdic', 'sources.edgar', 'sources.filings', 'sources.fdicsales', 'sources.enforcement', 'sources.mergerapps', 'score.run', 'triage.run', 'research.run', 'draft.run', 'call.prep', 'call.extract']) assert.ok(constraint.includes(`'${kind}'`), `${kind} is missing from ${constraint}`);
  const j = must(as('authenticated', PAT, `select enqueue_job('sources.mergerapps')`));
  assert.match(j, /^\d+$/);
  must(as('service_role', SERVICE, `update jobs set status = 'done' where id = ${j}`));
});

test('the county-watcher migration adds loans.watch (docs/county-loans.md) and keeps every earlier kind', { skip }, () => {
  const constraint = must(psql(`select pg_get_constraintdef(oid) from pg_constraint where conname = 'jobs_kind_check'`));
  for (const kind of ['sources.fdic', 'sources.edgar', 'sources.filings', 'sources.fdicsales', 'sources.enforcement', 'sources.mergerapps', 'loans.watch', 'score.run', 'triage.run', 'research.run', 'draft.run', 'call.prep', 'call.extract']) assert.ok(constraint.includes(`'${kind}'`), `${kind} is missing from ${constraint}`);
  const j = must(as('authenticated', PAT, `select enqueue_job('loans.watch')`));
  assert.match(j, /^\d+$/);
  must(as('service_role', SERVICE, `update jobs set status = 'done' where id = ${j}`));
  assert.equal(as('authenticated', PAT, `select enqueue_job('loans.send')`).ok, false, 'no county kind that sends');
});

const NEWEST_KINDS = ['sources.fdic', 'sources.edgar', 'sources.filings', 'sources.fdicsales', 'sources.sba504', 'sources.enforcement', 'sources.mergerapps', 'loans.watch', 'score.run', 'triage.run', 'sweep.run', 'research.run', 'draft.run', 'call.prep', 'call.extract'];
test('the sweep migration (20261209120000) adds sweep.run and keeps every earlier kind', { skip }, () => {
  const constraint = must(psql(`select pg_get_constraintdef(oid) from pg_constraint where conname = 'jobs_kind_check'`));
  for (const kind of NEWEST_KINDS) assert.ok(constraint.includes(`'${kind}'`), `${kind} is missing from ${constraint}`);
  const j = must(as('authenticated', PAT, `select enqueue_job('sweep.run')`));
  assert.match(j, /^\d+$/);
  must(as('service_role', SERVICE, `update jobs set status = 'done' where id = ${j}`));
});

test('the SBA 504 migration (20261209130000) adds sources.sba504, with or without parameters, and no kind that sends', { skip }, () => {
  const constraint = must(psql(`select pg_get_constraintdef(oid) from pg_constraint where conname = 'jobs_kind_check'`));
  for (const kind of NEWEST_KINDS) assert.ok(constraint.includes(`'${kind}'`), `${kind} is missing from ${constraint}`);
  // Not a frozen count: later migrations rightly add kinds. What the count protected is that no kind sends, and that is checked on whatever the list is now.
  assert.deepEqual((constraint.match(/'[a-z0-9._]+'/g) ?? []).filter((k) => /send/.test(k)), [], 'no kind that sends, in the list as it stands after every migration');
  const plain = must(as('authenticated', PAT, `select enqueue_job('sources.sba504')`));
  assert.match(plain, /^\d+$/);
  const searched = must(as('authenticated', PAT, `select enqueue_job('sources.sba504', ${lit(JSON.stringify({ filters: { state: ['UT'] }, name: 'utah' }))}::jsonb)`));
  assert.match(searched, /^\d+$/);
  for (const j of [plain, searched]) must(as('service_role', SERVICE, `update jobs set status = 'done' where id = ${j}`));
  assert.equal(as('authenticated', PAT, `select enqueue_job('sba504.send')`).ok, false, 'no 504 kind that sends');
  assert.equal(as('authenticated', STRANGER, `select enqueue_job('sources.sba504')`).ok, false, 'only a principal queues it');
  // The documents table's path rule accepts the paths the job writes, and sba504/changes.jsonl is a log path.
  const v = must(as('authenticated', PAT, `select flush_uow(${plan([{ path: 'sba504/state.json', kind: 'json', body: { asOf: '2026-09-30' }, baseVersion: 0 }, { path: 'sba504/base/19740.json', kind: 'json', body: { cbsa: '19740' }, baseVersion: 0 }, { path: 'sba504/searches/utah.json', kind: 'json', body: { name: 'utah' }, baseVersion: 0 }], [{ path: 'sba504/changes.jsonl', line: { kind: 'baseline' } }])})`));
  assert.ok(v.length > 0);
});

// PRD E7-S3: a deletion request blanks values in a log line that mentions the person. flush_uow takes `redactions` from the seventh
// migration on, for touches.jsonl and outcomes.jsonl only, and only as a redaction: a value becomes "[removed]", no key is added or
// dropped, and the keys the guard and the outcomes report rely on (type, accountId, institution, date, id, ref) never change.
test('the seventh migration: a principal redacts a value in touches.jsonl, and nothing else can be changed that way', { skip }, () => {
  const line = { type: 'reply', accountId: 'acme', institution: 'Acme Community Bank', date: '2026-11-11', note: 'Jordan Sample replied' };
  must(as('authenticated', PAT, `select flush_uow(${plan([], [{ path: 'touches.jsonl', line }, { path: 'audit.jsonl', line: { type: 'note', note: 'Jordan Sample' } }])})`));
  const id = must(psql(`select id from log_lines where path = 'touches.jsonl' and line->>'note' = 'Jordan Sample replied'`));
  const red = (r, docs = []) => lit(JSON.stringify({ docs, lines: [], redactions: [r] }));
  const refused = (r, why) => { const x = as('authenticated', PAT, `select flush_uow(${red(r)})`); assert.equal(x.ok, false, why); assert.match(x.err, /Not allowed/, why); };
  refused({ path: 'touches.jsonl', old: line, new: { ...line, type: '[removed]' } }, 'the event type is protected');
  refused({ path: 'touches.jsonl', old: line, new: { ...line, date: '[removed]' } }, 'the date is protected');
  refused({ path: 'touches.jsonl', old: line, new: { ...line, note: 'someone else' } }, 'only "[removed]" may replace a value');
  refused({ path: 'touches.jsonl', old: line, new: { ...line, note: '[removed]', extra: 1 } }, 'no key is added');
  const { note, ...withoutNote } = line;
  refused({ path: 'touches.jsonl', old: line, new: withoutNote }, 'no key is dropped');
  refused({ path: 'audit.jsonl', old: { type: 'note', note: 'Jordan Sample' }, new: { type: 'note', note: '[removed]' } }, 'the audit log is never rewritten');
  assert.equal(as('authenticated', STRANGER, `select flush_uow(${red({ path: 'touches.jsonl', old: line, new: { ...line, note: '[removed]' } })})`).ok, false, 'a stranger cannot');
  // A line that is not there (changed since it was loaded) is a conflict, and nothing else in the plan lands.
  const gone = as('authenticated', PAT, `select flush_uow(${red({ path: 'touches.jsonl', old: { ...line, note: 'not this' }, new: { ...line, note: '[removed]' } }, [{ path: 'accounts/forget-me.json', kind: 'json', body: { id: 'x' }, baseVersion: 0 }])})`);
  assert.equal(gone.ok, false); assert.match(gone.err, /Conflict: a line of touches\.jsonl changed since it was loaded/);
  assert.equal(must(as('authenticated', PAT, `select count(*) from documents where path = 'accounts/forget-me.json'`)), '0');
  // The redaction itself.
  const r = must(as('authenticated', PAT, `select flush_uow(${red({ path: 'touches.jsonl', old: line, new: { ...line, note: '[removed]' } })})`));
  assert.equal(JSON.parse(r).redacted, 1);
  assert.equal(must(psql(`select id || ' ' || (line->>'type') || ' ' || (line->>'note') || ' ' || (line->>'date') from log_lines where id = ${id}`)), `${id} reply [removed] 2026-11-11`);
  assert.equal(must(psql(`select count(*) from log_lines where line::text like '%Jordan Sample replied%'`)), '0');
  assert.equal(JSON.parse(must(as('authenticated', PAT, `select flush_uow(${plan()})`))).redacted, 0, 'a plan with no redaction answers 0, so the client knows the migration ran');
});

// ---- Gmail connections (phase B2): supabase/migrations/20261211120000_mail_connections.sql -----------------------------------------------
const LEE = { role: 'authenticated', email: 'lee@example.test' };
const GONE = { role: 'authenticated', email: 'gone@example.test' };
const b64 = (n, hex = 'ab') => `encode(decode(repeat('${hex}', ${n}), 'hex'), 'base64')`;
const put = (who, { ct = 32, iv = 12, tag = 16, ver = 1, scope = 'openid email https://www.googleapis.com/auth/gmail.send' } = {}) => as('authenticated', who, `select mail_conn_put('${scope}', ${b64(ct)}, ${b64(iv)}, ${b64(tag)}, ${ver})`);
const HASH = 'a'.repeat(64);
const VERIFIER = 'v'.repeat(43);
const NONCE = 'n'.repeat(24);

test('mail connections: a principal stores and reads only their own sealed token; revoking hides it; a new connection restores it', { skip }, () => {
  must(psql(`insert into principals (email, name) values ('lee@example.test', 'Lee Example') on conflict do nothing`));
  must(put(PAT)); must(put(LEE));
  assert.equal(must(as('authenticated', PAT, `select google_email || ' ' || key_version || ' ' || ct from mail_conn_get()`)), `pat@example.test 1 ${Buffer.alloc(32, 0xab).toString('base64')}`);
  assert.equal(must(as('authenticated', LEE, `select google_email from mail_conn_get()`)), 'lee@example.test', 'each sees their own');
  must(as('authenticated', PAT, `select mail_conn_revoke()`));
  assert.equal(must(as('authenticated', PAT, `select count(*) from mail_conn_get()`)), '0', 'a revoked row returns no token');
  assert.equal(must(as('authenticated', PAT, `select (revoked_at is not null)::text from mail_conn_status()`)), 'true');
  assert.equal(must(as('authenticated', LEE, `select count(*) from mail_conn_get()`)), '1', "revoking Pat's row touched nobody else's");
  must(put(PAT, { ver: 2 }));
  assert.equal(must(as('authenticated', PAT, `select key_version::text from mail_conn_get()`)), '2');
  must(as('authenticated', PAT, `select mail_conn_wipe()`));
  assert.equal(must(psql(`select count(*) from mail_connections where principal = 'pat@example.test'`)), '0');
  assert.equal(must(psql(`select count(*) from mail_connections where principal = 'lee@example.test'`)), '1');
});

test('mail connections: inputs are bounded (iv 12 bytes, tag 16, ciphertext at most 4096, version 1 to 1000)', { skip }, () => {
  assert.equal(put(PAT, { iv: 11 }).ok, false); assert.equal(put(PAT, { iv: 13 }).ok, false);
  assert.equal(put(PAT, { tag: 15 }).ok, false); assert.equal(put(PAT, { tag: 17 }).ok, false);
  assert.equal(put(PAT, { ct: 4097 }).ok, false); assert.equal(put(PAT, { ct: 0 }).ok, false);
  assert.equal(put(PAT, { ver: 0 }).ok, false); assert.equal(put(PAT, { ver: 1001 }).ok, false);
  assert.equal(put(PAT, { scope: 'x'.repeat(321) }).ok, false);
  assert.equal(put(PAT, { scope: '' }).ok, false);
  assert.equal(put(PAT, { ct: 4096 }).ok, true, 'the largest allowed');
  must(as('authenticated', PAT, `select mail_conn_wipe()`));
});

test('mail connections: a stranger, a former principal and the anonymous key can do nothing; no one can touch the tables directly', { skip }, () => {
  for (const who of [STRANGER, GONE]) {
    assert.equal(put(who).ok, false, who.email);
    assert.equal(as('authenticated', who, 'select * from mail_conn_get()').ok, false);
    assert.equal(as('authenticated', who, 'select mail_conn_wipe()').ok, false);
    assert.equal(as('authenticated', who, `select mail_state_put('${HASH}', '${VERIFIER}', '${NONCE}')`).ok, false);
  }
  assert.equal(as('anon', {}, 'select * from mail_conn_get()').ok, false);
  assert.equal(as('anon', {}, `select mail_state_put('${HASH}', '${VERIFIER}', '${NONCE}')`).ok, false);
  for (const table of ['mail_connections', 'mail_oauth_states']) {
    assert.equal(as('authenticated', PAT, `select * from ${table}`).ok, false, `${table}: no read`);
    assert.equal(as('authenticated', PAT, `delete from ${table}`).ok, false, `${table}: no write`);
    assert.equal(as('anon', {}, `select * from ${table}`).ok, false);
    assert.equal(must(psql(`select relrowsecurity::text from pg_class where relname = '${table}'`)), 'true');
    assert.equal(must(psql(`select count(*) from pg_policies where tablename = '${table}'`)), '0', 'no policy');
  }
});

test('mail connections: the functions are executable by authenticated only, and none takes an email or principal argument', { skip }, () => {
  const fns = must(psql(`select p.proname || '|' || pg_get_function_identity_arguments(p.oid) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'mail\\_%' order by 1`)).split('\n');
  assert.equal(fns.length, 7);
  for (const f of fns) assert.doesNotMatch(f.split('|')[1], /email|principal|who|user/i, f);
  for (const role of ['public', 'anon', 'service_role']) assert.equal(must(psql(`select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'mail\\_%' and has_function_privilege('${role}', p.oid, 'execute')`)), '0', role);
  assert.equal(must(psql(`select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'mail\\_%' and has_function_privilege('authenticated', p.oid, 'execute') and p.prosecdef`)), '7');
});

test('mail sign-in attempt: one live attempt per principal, spent once, only by its owner, within ten minutes', { skip }, () => {
  const put1 = (who, h = HASH) => must(as('authenticated', who, `select mail_state_put('${h}', '${VERIFIER}', '${NONCE}')`));
  const take = (who, h = HASH) => must(as('authenticated', who, `select state_hash || ' ' || verifier || ' ' || nonce from mail_state_take('${h}')`));
  put1(PAT);
  assert.equal(take(LEE), '', 'another principal cannot take it');
  assert.equal(take(PAT, 'b'.repeat(64)), '', 'a wrong state');
  assert.equal(take(PAT), `${HASH} ${VERIFIER} ${NONCE}`);
  assert.equal(take(PAT), '', 'spent: a second take finds nothing');
  put1(PAT); put1(PAT, 'c'.repeat(64));
  assert.equal(must(psql(`select count(*) from mail_oauth_states where principal = 'pat@example.test'`)), '1', 'at most one live attempt');
  assert.equal(take(PAT), '', 'the earlier attempt is gone');
  assert.equal(take(PAT, 'c'.repeat(64)), `${'c'.repeat(64)} ${VERIFIER} ${NONCE}`);
  put1(PAT);
  must(psql(`update mail_oauth_states set expires_at = now() - interval '1 second' where principal = 'pat@example.test'`));
  assert.equal(take(PAT), '', 'expired');
  assert.equal(must(psql(`select (expires_at - now() > interval '9 minutes')::text from (select now() + interval '10 minutes' as expires_at) s`)), 'true');
  put1(PAT);
  assert.equal(must(psql(`select (expires_at > now() + interval '9 minutes 50 seconds' and expires_at <= now() + interval '10 minutes')::text from mail_oauth_states where principal = 'pat@example.test'`)), 'true', 'ten minutes');
  assert.equal(as('authenticated', PAT, `select mail_state_put('not-a-hash', '${VERIFIER}', '${NONCE}')`).ok, false);
  assert.equal(as('authenticated', PAT, `select mail_state_put('${HASH}', 'short', '${NONCE}')`).ok, false);
});

// ---- the job kinds: read only from each migration's constraint text, never from its comments --------------------------------------------------
// The list of kinds the jobs table accepts TODAY. Adding a job kind means adding it here too, which is a reviewed change to this test.
const CURRENT_KINDS = ['call.extract', 'call.prep', 'draft.run', 'loans.watch', 'people.build', 'research.run', 'score.run', 'sources.area', 'sources.edgar', 'sources.enforcement', 'sources.fdic', 'sources.fdicsales', 'sources.filings', 'sources.mergerapps', 'sources.sba504', 'sweep.run', 'triage.run'];
// SQL with its comments removed, read the way Postgres reads them: `--` to the end of the line, and `/* ... */` blocks, which NEST (a `/*` inside a block opens an
// inner one, and the block ends only when every one is closed). Quoted text ('...' with '' for a quote) is left as it is, so a `--` or `/*` inside a string is not a
// comment. An unclosed block comment swallows the rest of the file, as it does in Postgres.
export function sqlWithoutComments(sql) {
  let out = '', i = 0;
  while (i < sql.length) {
    const c = sql[i], d = sql[i + 1];
    if (c === "'") { let j = i + 1; while (j < sql.length && !(sql[j] === "'" && sql[j + 1] !== "'")) j += sql[j] === "'" ? 2 : 1; out += sql.slice(i, j + 1); i = j + 1; continue; }
    if (c === '-' && d === '-') { while (i < sql.length && sql[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') {
      let depth = 1; i += 2;
      while (i < sql.length && depth > 0) { if (sql[i] === '/' && sql[i + 1] === '*') { depth++; i += 2; } else if (sql[i] === '*' && sql[i + 1] === '/') { depth--; i += 2; } else i++; }
      out += ' ';
      continue;
    }
    out += c; i++;
  }
  return out;
}
// The kinds a jobs migration's `add constraint jobs_kind_check check (kind in (...))` lists, or null when it has no such statement.
function constraintKinds(sql) {
  const m = sqlWithoutComments(sql).match(/add\s+constraint\s+jobs_kind_check\s+check\s*\(\s*kind\s+in\s*\(([^)]*)\)\s*\)/i);
  return m ? [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]) : null;
}
// Every migration must carry the kinds of the one before it. -> a list of problems.
function chainProblems(migrations) {
  const problems = []; let before = [];
  for (const { name, sql } of migrations) {
    const now = constraintKinds(sql);
    if (now === null) { problems.push(`${name}: no jobs_kind_check constraint to read`); continue; }
    for (const k of before) if (!now.includes(k)) problems.push(`${name} drops the kind ${k}`);
    before = now;
  }
  return problems;
}
const jobMigrations = () => readdirSync(join(REPO, 'supabase', 'migrations')).filter((f) => /_jobs_/.test(f)).sort().map((name) => ({ name, sql: readFileSync(join(REPO, 'supabase', 'migrations', name), 'utf8') }));

// sqlWithoutComments follows Postgres for `--`, nested block comments and '...' strings only. It does not follow dollar-quoted text ($$...$$, $tag$...$tag$), E'...' strings
// (backslash escapes) or "quoted identifiers", and a `--` or `'` inside one of those could mislead it. Rather than half-follow them, the job-kinds tests refuse to read a
// migration that holds one: the opening mark of each form is left in the text by the stripper, so this check cannot be hidden by the stripper's own mistake.
const UNSUPPORTED_SQL_FORMS = /\$|"|(?<![A-Za-z0-9_$])[eE]'/;
const unsupportedForm = (sql) => UNSUPPORTED_SQL_FORMS.exec(sqlWithoutComments(sql))?.[0] ?? null;

test('job kinds: every jobs migration holds only the SQL forms the comment stripper understands (no dollar quotes, E strings or quoted identifiers), so a future file that does cannot mislead these tests', () => {
  const ms = jobMigrations();
  assert.ok(ms.length >= 12);
  assert.deepEqual(ms.filter((m) => unsupportedForm(m.sql)).map((m) => m.name), []);
  // The check itself: each form is found where the stripper would misread it, and a comment that merely mentions one is not a hit.
  assert.equal(unsupportedForm("do $$ begin perform 'it''s'; -- x\n end $$;"), '$');
  assert.equal(unsupportedForm('do $tag$ select 1 $tag$;'), '$');
  assert.equal(unsupportedForm("select E'a\\'--b';"), "E'");
  assert.equal(unsupportedForm('alter table "Jobs" add column x int;'), '"');
  assert.equal(unsupportedForm("-- $$ \"quoted\" E'x'\n/* $tag$ */ select 'a b', 'price' ;"), null);
});

test('job kinds: no jobs migration drops a kind an earlier one added, reading only the constraint text', () => {
  const ms = jobMigrations();
  assert.ok(ms.length >= 12);
  assert.deepEqual(chainProblems(ms), []);
  assert.deepEqual([...constraintKinds(ms.at(-1).sql)].sort(), CURRENT_KINDS, 'the newest migration lists exactly the current kinds');
  assert.deepEqual(CURRENT_KINDS.filter((k) => /send/.test(k)), [], 'no kind that sends');
});

test('job kinds: a kind dropped from the constraint but still named in a comment (or elsewhere in the file) is caught', () => {
  const a = { name: 'a_jobs_one.sql', sql: "-- adds people.build and sweep.run\nalter table public.jobs drop constraint jobs_kind_check;\nalter table public.jobs add constraint jobs_kind_check check (kind in ('sources.fdic', 'sweep.run'));" };
  const b = { name: 'b_jobs_two.sql', sql: "-- keeps sweep.run (the list below no longer holds it; this comment must not count)\nalter table public.jobs add constraint jobs_kind_check check (kind in ('sources.fdic', 'score.run')); -- 'sweep.run'\n/* 'sweep.run' */ select 'sweep.run';" };
  assert.deepEqual(chainProblems([a, b]), ['b_jobs_two.sql drops the kind sweep.run']);
  assert.deepEqual(constraintKinds(b.sql), ['sources.fdic', 'score.run']);
  assert.deepEqual(chainProblems([a, { ...b, sql: b.sql.replace("'score.run'", "'sweep.run'") }]), []);
  assert.deepEqual(chainProblems([{ name: 'c_jobs.sql', sql: '-- nothing here' }]), ['c_jobs.sql: no jobs_kind_check constraint to read']);
});

test('job kinds: the database holds exactly the current kinds after every migration, and none that sends', { skip }, () => {
  const constraint = must(psql(`select pg_get_constraintdef(oid) from pg_constraint where conname = 'jobs_kind_check'`));
  assert.deepEqual([...constraint.matchAll(/'([^']+)'/g)].map((m) => m[1]).sort(), CURRENT_KINDS);
});

test('job kinds: block comments are not SQL: a constraint inside one does not count, a kind named only in one is not a kind, and they nest as Postgres reads them', () => {
  const real = "alter table public.jobs add constraint jobs_kind_check check (kind in ('sources.fdic', 'score.run'));";
  // The whole constraint sits inside a block comment: there is no constraint to read.
  assert.equal(constraintKinds(`/* ${real} */`), null);
  assert.equal(constraintKinds(`/* old:\n${real}\n*/\n-- and a line comment\n`), null);
  // A kind named only in a block comment (inside or beside the live constraint) is not in the list.
  assert.deepEqual(constraintKinds(`/* sweep.run and people.build were here */ ${real}`), ['sources.fdic', 'score.run']);
  assert.deepEqual(constraintKinds(`alter table public.jobs add constraint jobs_kind_check check (kind in ('sources.fdic', /* 'sweep.run', */ 'score.run'));`), ['sources.fdic', 'score.run']);
  // Nested comments, as Postgres reads them: the inner close does not end the outer comment.
  assert.equal(constraintKinds(`/* outer /* inner */ still outer: ${real} */`), null);
  assert.deepEqual(constraintKinds(`/* a /* b */ c */ ${real}`), ['sources.fdic', 'score.run']);
  assert.equal(sqlWithoutComments('select 1 /* a /* b */ c */ + 2').replace(/\s+/g, ' '), 'select 1 + 2');
  // Quoted text is not a comment: a kind name or a string holding the comment markers stays.
  assert.deepEqual(constraintKinds("alter table public.jobs add constraint jobs_kind_check check (kind in ('a--b', 'c/*d', 'e'));"), ['a--b', 'c/*d', 'e']);
  assert.equal(sqlWithoutComments("select '/* not a comment */', 'it''s -- fine' -- real comment"), "select '/* not a comment */', 'it''s -- fine' ");
  // An unclosed block comment swallows the rest, as in Postgres.
  assert.equal(constraintKinds(`/* never closed ${real}`), null);
  // The chain check ignores a dropped kind that survives only in a block comment.
  const a = { name: 'a_jobs_one.sql', sql: "alter table public.jobs add constraint jobs_kind_check check (kind in ('sources.fdic', 'sweep.run'));" };
  const b = { name: 'b_jobs_two.sql', sql: "/* keeps sweep.run: add constraint jobs_kind_check check (kind in ('sources.fdic', 'sweep.run')) */ alter table public.jobs add constraint jobs_kind_check check (kind in ('sources.fdic'));" };
  assert.deepEqual(chainProblems([a, b]), ['b_jobs_two.sql drops the kind sweep.run']);
});
