// The Gmail connection migration, checked as TEXT so it runs without a database (test/db.test.mjs runs it against a real Postgres when
// OUTBOUND_TEST_PG is set). Every function must follow the existing definer functions: security definer, search_path = public, an active
// principal required on its first line of work, no email or principal argument, executable by `authenticated` only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO } from './kit.mjs';

const sql = readFileSync(join(REPO, 'supabase', 'migrations', '20261211120000_mail_connections.sql'), 'utf8');
const code = sql.replace(/--[^\n]*/g, '');
const fns = [...code.matchAll(/create function public\.(mail_\w+)\(([^)]*)\)([\s\S]*?)\nend \$\$;/g)].map((m) => ({ name: m[1], args: m[2], body: m[3] }));

test('seven mail functions, each a security definer with search_path = public that requires an active principal first', () => {
  assert.deepEqual(fns.map((f) => f.name).sort(), ['mail_conn_get', 'mail_conn_put', 'mail_conn_revoke', 'mail_conn_status', 'mail_conn_wipe', 'mail_state_put', 'mail_state_take']);
  for (const f of fns) {
    assert.match(f.body, /security definer set search_path = public/, f.name);
    const first = f.body.slice(f.body.indexOf('begin') + 5).trim();
    assert.match(first, /^if not public\.is_principal\(\) then\s+raise exception/, `${f.name}: the caller must be an active principal before anything else`);
    assert.match(first, /errcode = '42501'/, f.name);
  }
});

test('no function takes an email, principal or user argument, and every one keys off caller_email()', () => {
  for (const f of fns) {
    assert.doesNotMatch(f.args, /email|principal|\buser\b|\bwho\b/i, `${f.name}(${f.args})`);
    assert.match(f.body, /public\.caller_email\(\)/, f.name);
  }
});

test('every function is revoked from public, anon, authenticated and service_role, then granted to authenticated alone; the tables have RLS, no policy and no grant', () => {
  const revoke = code.match(/revoke all on function ([\s\S]*?) from public, anon, authenticated, service_role;/)?.[1] ?? '';
  const grant = code.match(/grant execute on function ([\s\S]*?) to authenticated;/)?.[1] ?? '';
  for (const f of fns) { assert.ok(revoke.includes(`public.${f.name}(`), `${f.name} revoked`); assert.ok(grant.includes(`public.${f.name}(`), `${f.name} granted`); }
  assert.deepEqual([...code.matchAll(/\bgrant [^;]*? to ([^;]+);/g)].map((m) => m[1].trim()), ['authenticated'], 'the only grant is to authenticated');
  for (const t of ['mail_connections', 'mail_oauth_states']) {
    assert.match(code, new RegExp(`alter table public\\.${t} enable row level security`));
  }
  assert.match(code, /revoke all on public\.mail_connections, public\.mail_oauth_states from anon, authenticated;/);
  assert.doesNotMatch(code, /create policy/i);
});

test('the bounds are in the SQL: iv 12 bytes, tag 16, ciphertext at most 4096, scope and address at most 320, a small positive key version', () => {
  assert.match(code, /octet_length\(token_iv\) = 12/);
  assert.match(code, /octet_length\(token_tag\) = 16/);
  assert.match(code, /octet_length\(token_ct\) between 1 and 4096/);
  assert.match(code, /char_length\(google_email\) between 3 and 320/);
  assert.match(code, /char_length\(scope\) between 1 and 320/);
  assert.match(code, /key_version between 1 and 1000/);
  assert.match(code, /principal text primary key references public\.principals \(email\)/);
  assert.match(code, /state_hash ~ '\^\[0-9a-f\]\{64\}\$'/, 'only a SHA-256 hex digest of the state is stored');
});
