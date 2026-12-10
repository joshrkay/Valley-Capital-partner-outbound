// Server only. Connecting a principal's own Gmail, keeping the connection, and turning it into the access token the send engine asks for
// (getAccessToken). No framework code: rpc (rest.rpc) and fetch are injected, so every path is tested against fakes.
//
// Secrets: the refresh token exists in plain only inside this file's functions, between Google's answer and the seal (or between the
// open and Google's refresh). The access token is never stored. Nothing here logs; every outcome is a CODE, and `mailWords` is the one
// place a code becomes a sentence for the principal.
import { mailConfig } from './mailconf.mjs';
import { seal, open, NotSetUp, Unreadable } from './mailcrypto.mjs';
import { mailStore, StoreFailure } from './mailstore.mjs';
import { newAttempt, authUrl, exchangeCode, checkScope, checkIdToken, refreshAccess, revokeToken, hashState, safeEqual, GoogleFailure } from './google.mjs';

const lower = (v) => String(v ?? '').trim().toLowerCase();

// Plain words for every code a principal can meet while connecting or disconnecting. No code names, no addresses, no secrets.
const WORDS = Object.freeze({
  NOT_SET_UP: 'Gmail connection is not set up yet.',
  STATE_INVALID: 'That sign-in attempt is not valid. It may have expired (they last 10 minutes) or been used already. Start again from the Mail page.',
  ACCESS_DENIED: 'Google did not give access, so Gmail was not connected.',
  NO_CODE: 'Google did not send back what was needed, so Gmail was not connected. Try again.',
  GOOGLE_UNREACHABLE: 'Google did not answer in time. Nothing was saved. Try again.',
  CODE_REFUSED: 'Google refused the sign-in. Nothing was saved. Try again.',
  NO_REFRESH_TOKEN: 'Google did not give lasting access, so nothing was saved. Remove this app from your Google account\'s third-party access list, then connect again.',
  SCOPE_MISSING: 'The permission to send email was not granted, so nothing was saved. Connect again and allow it.',
  SCOPE_TOO_WIDE: 'Google reported more access than was asked for, so nothing was saved.',
  ID_MALFORMED: 'Google\'s answer could not be checked, so nothing was saved.',
  ID_ISSUER: 'Google\'s answer could not be checked, so nothing was saved.',
  ID_AUDIENCE: 'Google\'s answer could not be checked, so nothing was saved.',
  ID_EXPIRED: 'Google\'s answer was too old, so nothing was saved. Try again.',
  ID_NONCE: 'Google\'s answer could not be checked, so nothing was saved.',
  EMAIL_NOT_VERIFIED: 'Google says that account\'s email address is not verified, so nothing was saved.',
  WRONG_ACCOUNT: 'That Google account is not the one you signed in to this app with, so nothing was saved. Connect the Gmail account that has your sign-in address.',
  NO_SENDER: 'Your sign-in address is not the mailbox of exactly one sender, so nothing was saved. Fix that on the Senders page, then connect.',
  STORE_FAILED: 'The connection could not be saved. Nothing was connected. Try again.',
  DENIED: 'Only an active principal can connect Gmail.',
  UNREACHABLE: 'The connection could not be reached. Try again.',
  DISCONNECTED: 'Gmail is now disconnected. Connect again.',
  UNREADABLE: 'Your Gmail connection could not be opened. Connect again on the Mail page.',
});
export const mailWords = (code) => WORDS[code] ?? 'Gmail was not connected. Try again.';
// The sentence for a whole result: the reason by code, with what became of an earlier connection when that matters.
export function mailResultWords(r) {
  if (r?.code === 'DISCONNECTED') return WORDS.DISCONNECTED;
  const base = mailWords(r?.code);
  if (r?.left) return `${base} Your earlier connection was left as it was.`;
  if (r?.uncertain) return `${base} Your earlier connection may no longer work. If sending fails, disconnect and connect again.`;
  return base;
}

// Any thrown thing becomes one of the codes above. Never its text.
function codeOf(e) {
  if (e instanceof NotSetUp) return 'NOT_SET_UP';
  if (e instanceof GoogleFailure || e instanceof StoreFailure) return e.code;
  if (e instanceof Unreadable) return 'UNREADABLE';
  return 'UNREACHABLE';
}

// -> 'NOT_SET_UP' | 'NOT_CONNECTED' | 'CONNECTED' | 'REVOKED' | 'UNREACHABLE'
export async function connectionState({ rpc, env = process.env }) {
  if (!mailConfig(env).ok) return { state: 'NOT_SET_UP' };
  try {
    const row = await mailStore(rpc).connStatus();
    if (!row) return { state: 'NOT_CONNECTED' };
    return row.revoked_at ? { state: 'REVOKED', connectedAt: row.connected_at } : { state: 'CONNECTED', connectedAt: row.connected_at };
  } catch (e) { return { state: codeOf(e) === 'NOT_SET_UP' ? 'NOT_SET_UP' : 'UNREACHABLE' }; }
}

// Step 1: a fresh attempt is stored (the hash of the state, the verifier and the nonce) and Google's address is returned.
export async function startConnect({ rpc, env = process.env }) {
  const cfg = mailConfig(env);
  if (!cfg.ok) return { ok: false, code: 'NOT_SET_UP' };
  try {
    const a = newAttempt();
    await mailStore(rpc).statePut(a.stateHash, a.verifier, a.nonce);
    return { ok: true, url: authUrl({ clientId: cfg.clientId, redirectUri: cfg.redirectUri, state: a.state, challenge: a.challenge, nonce: a.nonce }) };
  } catch (e) { return { ok: false, code: codeOf(e) }; }
}

// Step 2, Google's return. query: the callback's search parameters. principal: the signed-in principal ({ email }).
// findSender(email) -> true when that address is the mailbox of exactly one sender (the rule of senderForPrincipal).
// On ANY failure nothing is stored, the token just received is revoked (best effort: the refresh token if one came back, else the access
// token), and the result is a code.
export async function finishConnect({ principal, query, rpc, env = process.env, fetchImpl = fetch, findSender, now = Date.now() }) {
  const cfg = mailConfig(env);
  if (!cfg.ok) return { ok: false, code: 'NOT_SET_UP' };
  const store = mailStore(rpc);
  const state = typeof query?.state === 'string' ? query.state : '';
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(state)) return { ok: false, code: 'STATE_INVALID' };
  const hash = hashState(state);
  let attempt;
  try { attempt = await store.stateTake(hash); } catch (e) { return { ok: false, code: codeOf(e) }; }   // spends it: one use
  if (!attempt || !safeEqual(attempt.state_hash, hash)) return { ok: false, code: 'STATE_INVALID' };
  if (typeof query.error === 'string' && query.error) return { ok: false, code: 'ACCESS_DENIED' };
  const code = typeof query.code === 'string' ? query.code : '';
  if (!code || code.length > 2000) return { ok: false, code: 'NO_CODE' };

  let tokens;
  try { tokens = await exchangeCode({ fetchImpl, clientId: cfg.clientId, clientSecret: cfg.clientSecret, redirectUri: cfg.redirectUri, code, verifier: attempt.verifier }); } catch (e) { return { ok: false, code: codeOf(e) }; }
  try {
    if (!tokens.refreshToken) throw new GoogleFailure('NO_REFRESH_TOKEN');
    checkScope(tokens.scope);
    const email = checkIdToken(tokens.idToken, { clientId: cfg.clientId, nonce: attempt.nonce, now });
    if (email !== lower(principal?.email)) throw new GoogleFailure('WRONG_ACCOUNT');
    if (!(await findSender(email))) throw new GoogleFailure('NO_SENDER');
    const sealed = seal({ ring: cfg.ring, principal: principal.email, plaintext: tokens.refreshToken });
    try { await store.connPut({ scope: tokens.scope.slice(0, 320), sealed }); } catch (e) { throw e instanceof StoreFailure && e.code === 'DENIED' ? e : new StoreFailure('STORE_FAILED'); }
    return { ok: true };
  } catch (e) {
    await revokeToken({ fetchImpl, token: tokens.refreshToken ?? tokens.accessToken });
    return afterFailure({ store, principal, tokens, code: codeOf(e) });
  }
}

// The email an ID token CLAIMS, read without any check: used only to decide what to tell the principal about an earlier connection, never to
// trust anyone. null when it cannot be read.
function claimedEmail(idToken) {
  try { const c = JSON.parse(Buffer.from(String(idToken).split('.')[1], 'base64url').toString('utf8')); return typeof c?.email === 'string' && c.email.trim() ? c.email.trim().toLowerCase() : null; } catch { return null; }
}

// Google issued a token and the attempt failed, and the token was revoked. Revoking a refresh token can end the whole grant, so if the
// account is the principal's OWN (or cannot be told), an earlier working connection may now be dead without anyone knowing: wipe it and say
// so. If the account was a DIFFERENT one, its grant is separate: leave the stored row alone and say so. With no stored row, nothing changes.
async function afterFailure({ store, principal, tokens, code }) {
  let had = false;
  try { had = (await store.connStatus()) !== null; } catch { /* no earlier connection that we know of */ }
  if (!had) return { ok: false, code };
  const claimed = claimedEmail(tokens.idToken);
  if (claimed !== null && claimed !== lower(principal?.email)) return { ok: false, code, left: true };
  try { await store.connWipe(); } catch { return { ok: false, code, uncertain: true }; }
  return { ok: false, code: 'DISCONNECTED', cause: code, wiped: true };
}

// What sendDraft calls (and the only way a token reaches it). Reads the caller's own row, opens it, asks Google for an access token.
// Throws on any problem, with no text of use to anyone: sendDraft turns every throw into its NO_CONNECTION refusal.
export function makeGetAccessToken({ rpc, env = process.env, fetchImpl = fetch }) {
  return async (principal) => {
    const cfg = mailConfig(env);
    if (!cfg.ok) throw new NotSetUp();
    const store = mailStore(rpc);
    const row = await store.connGet();   // only the caller's own, unrevoked row
    if (!row) throw new StoreFailure('NO_CONNECTION');
    const refreshToken = open({ ring: cfg.ring, principal: lower(principal?.email), ct: row.ct, iv: row.iv, tag: row.tag, keyVersion: row.key_version });
    const r = await refreshAccess({ fetchImpl, clientId: cfg.clientId, clientSecret: cfg.clientSecret, refreshToken });
    if (r.invalidGrant) {
      try { await store.connRevoke(); } catch { /* the next press tries again */ }
      throw new StoreFailure('NO_CONNECTION');
    }
    return { accessToken: r.accessToken, mailbox: lower(row.google_email) };
  };
}

// Revoke at Google (best effort), then wipe the stored token. The wipe happens whether or not Google answered.
export async function disconnect({ rpc, env = process.env, fetchImpl = fetch, principal }) {
  const store = mailStore(rpc);
  const cfg = mailConfig(env);
  let revoked = false;
  try {
    const row = cfg.ok ? await store.connGet() : null;
    if (row) revoked = await revokeToken({ fetchImpl, token: open({ ring: cfg.ring, principal: lower(principal?.email), ct: row.ct, iv: row.iv, tag: row.tag, keyVersion: row.key_version }) });
  } catch { /* wipe it anyway */ }
  try { await store.connWipe(); } catch (e) { return { ok: false, code: codeOf(e) }; }
  return { ok: true, revoked };
}
