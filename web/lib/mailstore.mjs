// Server only. The seven database functions of supabase/migrations/20261211120000_mail_connections.sql, called as the signed-in principal
// (rest.rpc). The functions key off the caller, so nothing here takes an email to read or write. Every failure becomes a StoreFailure with a
// fixed code, never the server's text:
//   NOT_SET_UP  the migration is not applied yet (function not found); the page says "Gmail connection is not set up yet"
//   DENIED      the caller is not an active principal
//   UNREACHABLE anything else (network, timeout, a server error)
import { NotSetUp } from './mailcrypto.mjs';

export class StoreFailure extends Error { constructor(code) { super(`Gmail connection store: ${code}`); this.name = 'StoreFailure'; this.code = code; } }

// PostgREST says 404 / PGRST202 for a function it does not know; Postgres says 42883 for an undefined function.
const missing = (e) => e?.status === 404 || e?.code === 'PGRST202' || e?.code === '42883' || e?.code === 'PGRST205';

export function mailStore(rpc) {
  const call = async (name, args) => {
    try { return await rpc(name, args); } catch (e) {
      if (missing(e)) throw new NotSetUp();
      if (e?.code === '42501' || e?.status === 401 || e?.status === 403) throw new StoreFailure('DENIED');
      throw new StoreFailure('UNREACHABLE');
    }
  };
  const first = (rows) => (Array.isArray(rows) && rows.length ? rows[0] : null);
  return {
    // The attempt: only the SHA-256 of the state is stored; the verifier and nonce are one-time values.
    statePut: (hash, verifier, nonce) => call('mail_state_put', { p_hash: hash, p_verifier: verifier, p_nonce: nonce }),
    stateTake: async (hash) => first(await call('mail_state_take', { p_hash: hash })),
    connPut: ({ mailbox, scope, sealed }) => call('mail_conn_put', { p_mailbox: mailbox, p_scope: scope, p_ct: sealed.ct, p_iv: sealed.iv, p_tag: sealed.tag, p_key_version: sealed.keyVersion }),
    connGet: async () => first(await call('mail_conn_get', {})),
    connStatus: async () => first(await call('mail_conn_status', {})),
    connRevoke: () => call('mail_conn_revoke', {}),
    connWipe: () => call('mail_conn_wipe', {}),
  };
}
