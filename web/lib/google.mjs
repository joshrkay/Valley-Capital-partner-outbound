// Server only. The three things the web app says to Google, and the checks on what comes back. fetch is injected, so no test touches the
// network. Every call aborts after GOOGLE_TIMEOUT_MS, so the whole of a send (token refresh, claim, post, record) fits the page's 60 s.
// Nothing here puts a token, a code, the client secret or a response body in an error: failures are fixed codes.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { MAIL_SCOPE } from './mailconf.mjs';

export const GOOGLE_TIMEOUT_MS = 8000;
export const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
export const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
// What Google may report as granted for the scopes asked for ("email" comes back as its long name). Anything else is too wide.
const GRANTED_OK = new Set(['openid', 'email', 'https://www.googleapis.com/auth/userinfo.email', GMAIL_SEND_SCOPE]);
const ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);
export const EXP_SLACK_MS = 60000;

export class GoogleFailure extends Error { constructor(code) { super(`Google: ${code}`); this.name = 'GoogleFailure'; this.code = code; } }

const sha256 = (s, enc) => createHash('sha256').update(s).digest(enc);
export const hashState = (state) => sha256(String(state), 'hex');
export function safeEqual(a, b) {
  const x = Buffer.from(String(a ?? '')); const y = Buffer.from(String(b ?? ''));
  return x.length === y.length && timingSafeEqual(x, y);
}

// One sign-in attempt's secrets: unguessable (256, 384 and 192 random bits).
export function newAttempt() {
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(48).toString('base64url');   // 64 characters, within RFC 7636's 43 to 128
  return { state, stateHash: hashState(state), verifier, challenge: sha256(verifier, 'base64url'), nonce: randomBytes(24).toString('base64url') };
}

// Authorization-code flow with PKCE (S256), offline access and the consent prompt (so a refresh token comes back), the three scopes and
// no more. No login hint and no include_granted_scopes: the address of the principal never goes in the URL, and the request cannot widen.
export function authUrl({ clientId, redirectUri, state, challenge, nonce }) {
  const u = new URL(AUTH_URL);
  const q = { response_type: 'code', client_id: clientId, redirect_uri: redirectUri, scope: MAIL_SCOPE, state, nonce, code_challenge: challenge, code_challenge_method: 'S256', access_type: 'offline', prompt: 'consent' };
  for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
  return u.toString();
}

async function form(fetchImpl, url, params) {
  let res;
  try {
    res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: new URLSearchParams(params).toString(), signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS) });
  } catch { throw new GoogleFailure('GOOGLE_UNREACHABLE'); }
  let body = null;
  try { body = await res.json(); } catch { body = null; }
  return { status: res.status, body: body && typeof body === 'object' ? body : {} };
}

// -> { refreshToken|null, accessToken|null, idToken|null, scope }. Never a body in an error.
export async function exchangeCode({ fetchImpl, clientId, clientSecret, redirectUri, code, verifier }) {
  const r = await form(fetchImpl, TOKEN_URL, { grant_type: 'authorization_code', code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, code_verifier: verifier });
  if (r.status !== 200 || typeof r.body.id_token !== 'string') throw new GoogleFailure('CODE_REFUSED');
  const s = (v) => (typeof v === 'string' && v ? v : null);
  return { refreshToken: s(r.body.refresh_token), accessToken: s(r.body.access_token), idToken: r.body.id_token, scope: typeof r.body.scope === 'string' ? r.body.scope : '' };
}

// The granted scope: must include gmail.send, and nothing wider than the three asked for.
export function checkScope(scope) {
  const granted = String(scope ?? '').split(/\s+/).filter(Boolean);
  if (!granted.includes(GMAIL_SEND_SCOPE)) throw new GoogleFailure('SCOPE_MISSING');
  if (granted.some((s) => !GRANTED_OK.has(s))) throw new GoogleFailure('SCOPE_TOO_WIDE');
  return granted;
}

// The ID token came straight from Google's token endpoint over TLS in answer to our own request, so, according to Google's documentation,
// its signature need not be checked here; its claims are. -> the lower-cased email. Throws a GoogleFailure with the claim that failed.
export function checkIdToken(idToken, { clientId, nonce, now = Date.now() }) {
  const parts = String(idToken ?? '').split('.');
  let c;
  try { if (parts.length !== 3) throw new Error('x'); c = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); } catch { throw new GoogleFailure('ID_MALFORMED'); }
  if (!c || typeof c !== 'object') throw new GoogleFailure('ID_MALFORMED');
  if (!ISSUERS.has(c.iss)) throw new GoogleFailure('ID_ISSUER');
  if (typeof c.aud !== 'string' || !safeEqual(c.aud, clientId)) throw new GoogleFailure('ID_AUDIENCE');
  if (typeof c.exp !== 'number' || !Number.isFinite(c.exp) || c.exp * 1000 + EXP_SLACK_MS < now) throw new GoogleFailure('ID_EXPIRED');
  if (typeof c.nonce !== 'string' || !safeEqual(c.nonce, nonce)) throw new GoogleFailure('ID_NONCE');
  if (c.email_verified !== true) throw new GoogleFailure('EMAIL_NOT_VERIFIED');
  const email = typeof c.email === 'string' ? c.email.trim().toLowerCase() : '';
  if (!email) throw new GoogleFailure('ID_MALFORMED');
  return email;
}

// A new access token from the refresh token. -> { accessToken } | { invalidGrant: true }. Anything else is "unreachable": the stored grant
// is left alone, because a timeout does not mean it is bad.
export async function refreshAccess({ fetchImpl, clientId, clientSecret, refreshToken }) {
  const r = await form(fetchImpl, TOKEN_URL, { grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId, client_secret: clientSecret });
  if (r.status === 200 && typeof r.body.access_token === 'string' && r.body.access_token) return { accessToken: r.body.access_token };
  if (r.status === 400 && r.body.error === 'invalid_grant') return { invalidGrant: true };
  throw new GoogleFailure('REFRESH_FAILED');
}

// Best effort: tell Google to drop a token. Never throws; says whether Google answered 200.
export async function revokeToken({ fetchImpl, token }) {
  if (!token) return false;
  try { return (await form(fetchImpl, REVOKE_URL, { token })).status === 200; } catch { return false; }
}
