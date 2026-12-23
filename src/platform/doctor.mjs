// What the platform's database accepts, against what this code can ask of it. Migrations are applied by hand by the owner
// (supabase/migrations/), several of them only when a feature is switched on, and the database keeps no list of which have run. So
// the code can queue a job kind the database refuses, and nothing says so until that job is tried. This check says so up front.
//
// It uses the service key (the worker's) and changes nothing. A table has no readable list of its rules through the REST API, so each
// job kind is asked about by an update that cannot succeed: one existing job row is offered a new kind TOGETHER WITH a status that
// no rule allows. Postgres tests a row's check constraints in name order, and jobs_kind_check sorts before jobs_status_check, so:
//   refused by jobs_kind_check    the database does not accept that kind;
//   refused by jobs_status_check  it accepts the kind, and refuses the row for its status, as intended.
// A made-up kind is offered first as a control: unless it is refused by jobs_kind_check, the order is not what this relies on and the
// check reports that it cannot tell, instead of guessing. Nothing is inserted, so no job id is used up. Should the database ever
// accept the impossible row (only if jobs_status_check has been dropped), the row is put back at once and the check fails.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isJwt } from './client.mjs';
import { JOB_KINDS } from './worker.mjs';

export const PROBE = '__doctor_probe__';
// Tables a migration adds after the foundation, read with select=<one harmless column> and limit=0: no row is ever returned.
export const LATER_TABLES = [{ table: 'mail_connections', column: 'connected_at', feature: 'connecting a Gmail account in the web app' }];

const KIND_LIST = /constraint\s+jobs_kind_check\s+check\s*\(\s*kind\s+in\s*\(([^)]*)\)/gi;
// The foundation migration states the first list inside the jobs table itself (the documents table has a `kind` column of its own).
const INLINE_KINDS = /create\s+table\s+public\.jobs\s*\([^;]*?\bkind\s+text\s+not\s+null\s+check\s*\(\s*kind\s+in\s*\(([^)]*)\)/gi;
const names = (list) => [...String(list).matchAll(/'([^']+)'/g)].map((m) => m[1]);

// From the migration files themselves: which file first allows each job kind, and which first creates each later table. Files are
// read in name order, which is the order they are applied in.
export function migrationMap(dir) {
  const files = readdirSync(dir).filter((f) => /^\d{14}_[a-z0-9_]+\.sql$/.test(f)).sort();
  const kinds = {}, tables = {};
  for (const f of files) {
    const sql = readFileSync(join(dir, f), 'utf8');
    for (const re of [INLINE_KINDS, KIND_LIST]) for (const m of sql.matchAll(re)) for (const k of names(m[1])) kinds[k] ??= f;
    for (const m of sql.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?public\.([a-z_][a-z0-9_]*)/gi)) tables[m[1]] ??= f;
  }
  return { files, kinds, tables };
}

const keyRole = (k) => (String(k).startsWith('sb_secret_') ? 'secret' : String(k).startsWith('sb_publishable_') ? 'publishable' : isJwt(k) ? (() => { try { return JSON.parse(Buffer.from(String(k).split('.')[1], 'base64url').toString('utf8')).role ?? 'jwt'; } catch { return 'jwt'; } })() : 'unknown');

export async function doctor({ url, key, migrationsDir, kinds = JOB_KINDS, fetchImpl = globalThis.fetch }) {
  const role = keyRole(key);
  if (role === 'anon' || role === 'publishable') throw new Error('That is the public key. This check needs the service key (SUPABASE_SERVICE_ROLE_KEY); for the public key, run: outbound platform smoke');
  const base = String(url ?? '').replace(/\/$/, '');
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(base)) throw new Error(`Expected a project URL like https://<ref>.supabase.co, got "${url}".`);
  const headers = { apikey: key, ...(isJwt(key) ? { Authorization: `Bearer ${key}` } : {}), Accept: 'application/json', 'Content-Type': 'application/json', Prefer: 'return=minimal' };
  const call = async (method, path, body) => {
    const res = await fetchImpl(`${base}/rest/v1/${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let data = null; try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    return { status: res.status, data };
  };
  const map = migrationMap(migrationsDir);
  const checks = [];
  const add = (id, ok, summary, extra = {}) => checks.push({ id, ok, summary, ...extra });
  const apply = new Set();
  const need = (file) => { if (file) apply.add(file); return file ? `Apply supabase/migrations/${file}.` : 'No migration in this repository adds it.'; };

  // 1. A code and migrations that agree with each other: every kind the code can queue has a migration that allows it.
  const unwritten = kinds.filter((k) => !map.kinds[k]);
  add('repo.kinds', !unwritten.length, unwritten.length ? `The code can queue ${unwritten.join(', ')}, which no migration allows. Write the migration first.` : `Every one of the ${kinds.length} job kinds the code can queue has a migration that allows it.`);

  // 2. The later tables.
  for (const t of LATER_TABLES) {
    const r = await call('GET', `${t.table}?select=${t.column}&limit=0`);
    if (r.status >= 200 && r.status < 300) add(`table.${t.table}`, true, `Table ${t.table} exists.`);
    else if (r.status === 404 || r.data?.code === 'PGRST205' || r.data?.code === '42P01') add(`table.${t.table}`, false, `Table ${t.table} does not exist, so ${t.feature} cannot work. ${need(map.tables[t.table])}`, { missing: true });
    else add(`table.${t.table}`, false, `Table ${t.table}: unexpected answer (HTTP ${r.status}${r.data?.code ? `, ${r.data.code}` : ''}). Check the URL and that this is the service key.`, { unknown: true });
  }

  // 3. The job kinds.
  const first = await call('GET', 'jobs?select=id,kind,status&order=id.asc&limit=1');
  const row = Array.isArray(first.data) ? first.data[0] : null;
  if (first.status < 200 || first.status >= 300) add('jobs.kinds', false, `Could not read the jobs table (HTTP ${first.status}${first.data?.code ? `, ${first.data.code}` : ''}). Check the URL and that this is the service key.`, { unknown: true });
  else if (!row) add('jobs.kinds', false, 'The jobs table is empty, so the job kinds cannot be asked about without adding a row, which this check never does. Queue any one job, let the worker run it, and run this again.', { unknown: true });
  else {
    let broke = null;
    const ask = async (kind) => {
      const r = await call('PATCH', `jobs?id=eq.${encodeURIComponent(row.id)}`, { kind, status: PROBE });
      if (r.status >= 200 && r.status < 300) {   // must never happen: put the row back exactly, then say so
        await call('PATCH', `jobs?id=eq.${encodeURIComponent(row.id)}`, { kind: row.kind, status: row.status });
        broke = `The database accepted a job status no rule allows: jobs_status_check is missing. Job ${row.id} was put back as it was. Re-apply the foundation migration's rule on jobs.status before anything else.`;
        return 'broken';
      }
      const msg = String(r.data?.message ?? '');
      if (r.data?.code === '23514' && /"jobs_kind_check"/.test(msg)) return 'refused';
      if (r.data?.code === '23514' && /"jobs_status_check"/.test(msg)) return 'accepted';
      return 'unknown';
    };
    const control = await ask(PROBE);
    if (control === 'broken') add('jobs.kinds', false, broke);
    else if (control !== 'refused') add('jobs.kinds', false, 'Cannot tell which job kinds the database accepts: a made-up kind was not refused by jobs_kind_check, so the rules are not named or ordered as the migrations leave them. Nothing was changed.', { unknown: true });
    else {
      const refused = [], unknown = [];
      for (const k of kinds) {
        const a = await ask(k);
        if (a === 'broken') break;
        if (a === 'refused') refused.push(k); else if (a === 'unknown') unknown.push(k);
      }
      if (broke) add('jobs.kinds', false, broke);
      else {
        for (const k of refused) add(`kind.${k}`, false, `The database refuses job kind ${k}: a job of that kind cannot be queued. ${need(map.kinds[k])}`, { missing: true });
        if (unknown.length) add('jobs.kinds.unclear', false, `No clear answer for: ${unknown.join(', ')}.`, { unknown: true });
        add('jobs.kinds', !refused.length && !unknown.length, `${kinds.length - refused.length - unknown.length} of ${kinds.length} job kinds the code can queue are accepted by the database.`);
      }
    }
  }

  const files = map.files.filter((f) => apply.has(f));
  return { keyKind: role, checks, apply: files, ok: checks.every((c) => c.ok) };
}

// Plain lines for the command line. Holds table, kind and file names only: safe in a scheduled job's log.
export function doctorReport(r) {
  const lines = r.checks.map((c) => `${c.ok ? 'PASS' : c.unknown ? 'UNKNOWN' : 'FAIL'}  ${c.id}: ${c.summary}`);
  if (r.apply.length) lines.push('', `To bring the database up to this code, apply in this order (SQL Editor, or the Supabase CLI), then run this again:`, ...r.apply.map((f) => `  supabase/migrations/${f}`), 'A migration that switches a feature on is the owner\'s decision: read its first lines before applying it.');
  else if (r.ok) lines.push('', 'The database accepts everything this code can ask of it.');
  return lines.join('\n');
}
