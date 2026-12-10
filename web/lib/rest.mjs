// Server only. Small reads the engine's platform client does not offer (principals, jobs, run log lines), made the same way: Supabase's
// REST API with the anon key and the signed-in principal's token, so row-level security decides what comes back.
export function restReader({ url, key, accessToken, fetchImpl = globalThis.fetch }) {
  const base = `${String(url).replace(/\/$/, '')}/rest/v1`;
  // A new-style key (sb_publishable_...) is not a JWT and goes in apikey only; Authorization carries the user's session token.
  const bearer = accessToken ?? (String(key ?? '').split('.').length === 3 ? key : null);
  const headers = { apikey: key, ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}), Accept: 'application/json' };
  async function get(table, query = {}) {
    const u = new URL(`${base}/${table}`);
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
    const res = await fetchImpl(u.toString(), { method: 'GET', headers });
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    if (!res.ok) throw new Error(data?.message ?? `Reading ${table} failed (HTTP ${res.status}).`);
    return data ?? [];
  }
  async function rpc(name, args = {}) {
    // A database function (POST /rpc/<name>), as the signed-in principal. The error carries the HTTP status and Postgres's error code
    // only, never the server's text: the Gmail functions handle sealed tokens, and nothing about them may land in a message.
    if (!/^[a-z_]+$/.test(name)) throw new Error('Bad function name.');
    const res = await fetchImpl(`${base}/rpc/${name}`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(args), signal: AbortSignal.timeout(8000) });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!res.ok) throw Object.assign(new Error('The database call failed.'), { status: res.status, code: typeof data?.code === 'string' ? data.code : '' });
    return data;
  }
  return {
    get,
    rpc,
    // The signed-in user's principal row, or null. Row-level security returns no row to anyone who is not an active principal.
    async principal(email) {
      if (!email) return null;
      const rows = await get('principals', { select: 'email,name,active', email: `eq.${String(email).toLowerCase()}`, limit: 1 });
      const p = rows[0];
      return p && p.active ? p : null;
    },
    jobs: (limit = 25) => get('jobs', { select: 'id,kind,params,status,requested_by,created_at,started_at,finished_at,result', order: 'id.desc', limit }),
    runs: (limit = 20) => get('log_lines', { select: 'line,at', path: 'eq.sources/runs.jsonl', order: 'id.desc', limit }),
    killDocument: async () => (await get('documents', { select: 'path', path: 'eq.KILL', limit: 1 })).length > 0,
  };
}
