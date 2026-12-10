// Phase B2: connecting a principal's own Gmail. Every call to Google and to the database is a fake; nothing touches a network. All names and
// addresses are invented (example.com); every token and key below is a made-up string.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { seal, open, parseKey, keyring, NotSetUp, Unreadable } from '../lib/mailcrypto.mjs';
import { mailConfig } from '../lib/mailconf.mjs';
import { authUrl, newAttempt, hashState, checkIdToken, checkScope, GoogleFailure, EXP_SLACK_MS } from '../lib/google.mjs';
import { mailStore } from '../lib/mailstore.mjs';
import { startConnect, finishConnect, makeGetAccessToken, disconnect, connectionState, mailWords } from '../lib/mailconn.mjs';

const KEY = randomBytes(32).toString('base64');
const KEY2 = randomBytes(32).toString('base64');
const ENV = { GOOGLE_CLIENT_ID: 'client-123.apps.example.com', GOOGLE_CLIENT_SECRET: 'client-secret-abc', MAIL_REDIRECT_URI: 'https://app.example.com/mail/google/callback', MAIL_TOKEN_KEY: KEY };
const PAT = { email: 'pat@example.com', name: 'Pat Example' };
const NOW = Date.parse('2026-12-10T12:00:00Z');
const SEND = 'https://www.googleapis.com/auth/gmail.send';

// ---- encryption ----------------------------------------------------------------------------------------------------------------------
test('seal and open round-trip; a fresh 12-byte IV every time; the principal is bound in; the key version is recorded', () => {
  const ring = keyring({ MAIL_TOKEN_KEY: KEY });
  const a = seal({ ring, principal: 'Pat@Example.com', plaintext: 'refresh-token-1' });
  const b = seal({ ring, principal: 'pat@example.com', plaintext: 'refresh-token-1' });
  assert.notEqual(a.iv, b.iv);
  assert.notEqual(a.ct, b.ct);
  assert.equal(Buffer.from(a.iv, 'base64').length, 12);
  assert.equal(Buffer.from(a.tag, 'base64').length, 16);
  assert.equal(a.keyVersion, 1);
  assert.ok(!a.ct.includes('refresh'));
  assert.equal(open({ ring, principal: 'pat@example.com', ...a }), 'refresh-token-1');
  assert.throws(() => open({ ring, principal: 'lee@example.com', ...a }), Unreadable, 'a row copied to another principal does not open');
});

test('tampering with the ciphertext, the tag or the IV, or using another key, never opens', () => {
  const ring = keyring({ MAIL_TOKEN_KEY: KEY });
  const s = seal({ ring, principal: PAT.email, plaintext: 'refresh-token-1' });
  const flip = (b64) => { const x = Buffer.from(b64, 'base64'); x[0] ^= 1; return x.toString('base64'); };
  for (const bad of [{ ct: flip(s.ct) }, { tag: flip(s.tag) }, { iv: flip(s.iv) }, { iv: 'AAAA' }, { tag: 'AAAA' }]) assert.throws(() => open({ ring, principal: PAT.email, ...s, ...bad }), Unreadable);
  assert.throws(() => open({ ring: keyring({ MAIL_TOKEN_KEY: KEY2 }), principal: PAT.email, ...s }), Unreadable);
});

test('key rotation: a row sealed under version 1 still opens after the key changes, while new rows use the new key', () => {
  const v1 = seal({ ring: keyring({ MAIL_TOKEN_KEY: KEY }), principal: PAT.email, plaintext: 'old-row-token' });
  const rotated = keyring({ MAIL_TOKEN_KEY: KEY2, MAIL_TOKEN_KEY_VERSION: '2', MAIL_TOKEN_KEY_V1: KEY });
  assert.equal(open({ ring: rotated, principal: PAT.email, ...v1 }), 'old-row-token');
  const v2 = seal({ ring: rotated, principal: PAT.email, plaintext: 'new-row-token' });
  assert.equal(v2.keyVersion, 2);
  assert.equal(open({ ring: rotated, principal: PAT.email, ...v2 }), 'new-row-token');
  assert.throws(() => open({ ring: keyring({ MAIL_TOKEN_KEY: KEY2, MAIL_TOKEN_KEY_VERSION: '2' }), principal: PAT.email, ...v1 }), Unreadable, 'the old key was removed: connect again');
});

test('a missing, short, long or non-base64 key means "not set up"; an error never holds the key', () => {
  for (const bad of [undefined, '', 'short', randomBytes(31).toString('base64'), randomBytes(33).toString('base64'), `${KEY}x`, 'not base64 !!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!']) {
    assert.throws(() => parseKey(bad), NotSetUp);
    assert.throws(() => keyring({ MAIL_TOKEN_KEY: bad }), (e) => e instanceof NotSetUp && !String(bad ?? '').length || !e.message.includes(String(bad)));
  }
  assert.throws(() => keyring({ MAIL_TOKEN_KEY: KEY, MAIL_TOKEN_KEY_VERSION: '0' }), NotSetUp);
});

// ---- settings --------------------------------------------------------------------------------------------------------------------------
test('settings: every one is needed; the redirect address must be https with the path exactly /mail/google/callback', () => {
  assert.equal(mailConfig(ENV).ok, true);
  for (const k of Object.keys(ENV)) assert.equal(mailConfig({ ...ENV, [k]: '' }).ok, false, k);
  for (const uri of ['http://app.example.com/mail/google/callback', 'https://app.example.com/mail/google/callback/', 'https://app.example.com/mail/google/callback?x=1', 'https://app.example.com/auth/callback', 'https://app.example.com/mail/google/callback#a', 'https://u:p@app.example.com/mail/google/callback', 'not a url', 'https://app.example.com/Mail/google/callback']) {
    assert.equal(mailConfig({ ...ENV, MAIL_REDIRECT_URI: uri }).ok, false, uri);
  }
  assert.equal(mailConfig({ ...ENV, MAIL_TOKEN_KEY: 'bad' }).ok, false);
});

// ---- the authorization address -----------------------------------------------------------------------------------------------------
test('the authorization address: code flow, PKCE S256, offline, consent, exactly the three scopes, redirect from settings, no address in it', () => {
  const a = newAttempt();
  const u = new URL(authUrl({ clientId: ENV.GOOGLE_CLIENT_ID, redirectUri: ENV.MAIL_REDIRECT_URI, state: a.state, challenge: a.challenge, nonce: a.nonce }));
  assert.equal(`${u.origin}${u.pathname}`, 'https://accounts.google.com/o/oauth2/v2/auth');
  const q = Object.fromEntries(u.searchParams);
  assert.deepEqual(Object.keys(q).sort(), ['access_type', 'client_id', 'code_challenge', 'code_challenge_method', 'nonce', 'prompt', 'redirect_uri', 'response_type', 'scope', 'state']);
  assert.equal(q.response_type, 'code'); assert.equal(q.access_type, 'offline'); assert.equal(q.prompt, 'consent'); assert.equal(q.code_challenge_method, 'S256');
  assert.equal(q.scope, `openid email ${SEND}`);
  assert.equal(q.redirect_uri, ENV.MAIL_REDIRECT_URI);
  assert.equal(q.state, a.state); assert.equal(q.nonce, a.nonce);
  assert.ok(!u.toString().includes('@'), 'no email address in the URL');
  assert.ok(!q.code_challenge.includes(a.verifier) && q.code_challenge.length === 43);
  assert.ok(a.state.length >= 43 && a.nonce.length >= 32 && a.verifier.length >= 43);
  assert.notEqual(newAttempt().state, a.state);
  assert.equal(a.stateHash, hashState(a.state));
});

// ---- a fake database (the seven functions) and a fake Google ------------------------------------------------------------------------------
// The fake behaves as the SQL does (test/db.test.mjs checks the real thing): keyed off the caller, one live attempt, take spends.
function fakeDb(caller = PAT.email, { principals = [PAT.email] } = {}) {
  const t = { states: new Map(), conns: new Map(), calls: [], now: NOW };
  const rpc = async (name, a = {}) => {
    t.calls.push(name);
    if (!name.startsWith('mail_')) throw Object.assign(new Error('x'), { status: 404, code: 'PGRST202' });
    if (!principals.includes(caller)) throw Object.assign(new Error('x'), { status: 403, code: '42501' });
    switch (name) {
      case 'mail_state_put': t.states.delete(caller); t.states.set(caller, { state_hash: a.p_hash, verifier: a.p_verifier, nonce: a.p_nonce, expires: t.now + 600000, spent: false }); return null;
      case 'mail_state_take': { const s = t.states.get(caller); if (!s || s.spent || s.expires <= t.now || s.state_hash !== a.p_hash) return []; s.spent = true; return [{ state_hash: s.state_hash, verifier: s.verifier, nonce: s.nonce }]; }
      case 'mail_conn_put': t.conns.set(caller, { google_email: caller, scope: a.p_scope, ct: a.p_ct, iv: a.p_iv, tag: a.p_tag, key_version: a.p_key_version, connected_at: 'now', revoked_at: null }); return null;
      case 'mail_conn_get': { const c = t.conns.get(caller); return c && !c.revoked_at ? [c] : []; }
      case 'mail_conn_status': { const c = t.conns.get(caller); return c ? [{ connected_at: c.connected_at, revoked_at: c.revoked_at }] : []; }
      case 'mail_conn_revoke': { const c = t.conns.get(caller); if (c) c.revoked_at = 'now'; return null; }
      case 'mail_conn_wipe': t.conns.delete(caller); return null;
      default: throw Object.assign(new Error('x'), { status: 404, code: 'PGRST202' });
    }
  };
  return Object.assign(t, { rpc });
}

const b64j = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const idToken = (c) => `${b64j({ alg: 'RS256' })}.${b64j(c)}.sig`;
const goodClaims = (nonce, over = {}) => ({ iss: 'https://accounts.google.com', aud: ENV.GOOGLE_CLIENT_ID, exp: Math.floor(NOW / 1000) + 3000, nonce, email: 'Pat@Example.com', email_verified: true, ...over });

// answers: { exchange: (params) => { status, body }, refresh, revoke }
function fakeGoogle(answers = {}) {
  const calls = [];
  const f = async (url, init) => {
    const params = Object.fromEntries(new URLSearchParams(String(init.body)));
    calls.push({ url, params, signal: init.signal });
    const kind = url.endsWith('/revoke') ? 'revoke' : params.grant_type === 'refresh_token' ? 'refresh' : 'exchange';
    const a = await (answers[kind] ?? (() => ({ status: 200, body: {} })))(params);
    if (a instanceof Error) throw a;
    return { status: a.status, json: async () => a.body ?? {} };
  };
  f.calls = calls;
  return f;
}

// Runs the start, then returns what Google would send back to the callback.
async function begin(db) {
  const r = await startConnect({ rpc: db.rpc, env: ENV });
  assert.equal(r.ok, true);
  const q = Object.fromEntries(new URL(r.url).searchParams);
  return { state: q.state, nonce: q.nonce, challenge: q.code_challenge };
}
const SENDER_OK = async (e) => e === 'pat@example.com';
const good = (nonce, over = {}) => ({ exchange: () => ({ status: 200, body: { access_token: 'access-1', refresh_token: 'refresh-1', scope: `openid https://www.googleapis.com/auth/userinfo.email ${SEND}`, id_token: idToken(goodClaims(nonce, over)) } }), revoke: () => ({ status: 200 }) });

// ---- callback: the happy path and every refusal ----------------------------------------------------------------------------------------------
test('connect: state is stored hashed, the code is exchanged with the PKCE verifier, the token is sealed under the principal, nothing else is stored', async () => {
  const db = fakeDb(); const { state, nonce, challenge } = await begin(db);
  const stored = db.states.get(PAT.email);
  assert.equal(stored.state_hash, hashState(state)); assert.notEqual(stored.state_hash, state);
  const g = fakeGoogle(good(nonce));
  const r = await finishConnect({ principal: PAT, query: { state, code: 'the-code' }, rpc: db.rpc, env: ENV, fetchImpl: g, findSender: SENDER_OK, now: NOW });
  assert.deepEqual(r, { ok: true });
  const ex = g.calls[0];
  assert.equal(ex.url, 'https://oauth2.googleapis.com/token');
  assert.equal(ex.params.code, 'the-code'); assert.equal(ex.params.redirect_uri, ENV.MAIL_REDIRECT_URI);
  assert.equal(Buffer.from(Buffer.from(challenge, 'base64url')).length, 32);
  assert.equal(hashState(ex.params.code_verifier) === stored.state_hash, false);
  const { createHash } = await import('node:crypto');
  assert.equal(createHash('sha256').update(ex.params.code_verifier).digest('base64url'), challenge, 'the verifier matches the challenge Google was given');
  assert.ok(ex.signal instanceof AbortSignal, 'the call has a time limit');
  const row = db.conns.get(PAT.email);
  assert.equal(row.google_email, 'pat@example.com');
  assert.ok(!JSON.stringify(row).includes('refresh-1'), 'the token is not stored in plain');
  assert.equal(open({ ring: keyring(ENV), principal: PAT.email, ct: row.ct, iv: row.iv, tag: row.tag, keyVersion: row.key_version }), 'refresh-1');
  assert.equal(g.calls.length, 1, 'no revoke on success');
});

test('connect: the state is spent after one use (a replay finds nothing), and a wrong, malformed or missing state stores nothing', async () => {
  const db = fakeDb(); const { state, nonce } = await begin(db);
  const g = fakeGoogle(good(nonce));
  assert.equal((await finishConnect({ principal: PAT, query: { state, code: 'c' }, rpc: db.rpc, env: ENV, fetchImpl: g, findSender: SENDER_OK, now: NOW })).ok, true);
  const replay = await finishConnect({ principal: PAT, query: { state, code: 'c' }, rpc: db.rpc, env: ENV, fetchImpl: g, findSender: SENDER_OK, now: NOW });
  assert.deepEqual([replay.ok, replay.code], [false, 'STATE_INVALID']);
  for (const bad of ['', 'short', 'x'.repeat(50), `${state}!`, undefined]) {
    const db2 = fakeDb(); await begin(db2); const g2 = fakeGoogle(good('n'));
    const r = await finishConnect({ principal: PAT, query: { state: bad, code: 'c' }, rpc: db2.rpc, env: ENV, fetchImpl: g2, findSender: SENDER_OK, now: NOW });
    assert.deepEqual([r.ok, r.code, db2.conns.size, g2.calls.length], [false, 'STATE_INVALID', 0, 0], String(bad));
  }
});

test('connect: an expired state, or one started by another principal, is refused before anything is sent to Google', async () => {
  const db = fakeDb(); const { state, nonce } = await begin(db);
  db.now += 11 * 60000;
  let g = fakeGoogle(good(nonce));
  let r = await finishConnect({ principal: PAT, query: { state, code: 'c' }, rpc: db.rpc, env: ENV, fetchImpl: g, findSender: SENDER_OK, now: NOW });
  assert.deepEqual([r.code, g.calls.length], ['STATE_INVALID', 0]);
  const shared = fakeDb(PAT.email, { principals: [PAT.email, 'lee@example.com'] });
  const started = await begin(shared);
  const leeDb = fakeDb('lee@example.com', { principals: [PAT.email, 'lee@example.com'] });
  leeDb.states = shared.states;                      // one table, two callers
  g = fakeGoogle(good(started.nonce));
  r = await finishConnect({ principal: { email: 'lee@example.com' }, query: { state: started.state, code: 'c' }, rpc: leeDb.rpc, env: ENV, fetchImpl: g, findSender: async () => true, now: NOW });
  assert.deepEqual([r.code, g.calls.length], ['STATE_INVALID', 0]);
  assert.equal(shared.states.get(PAT.email).spent, false, "Lee's attempt did not spend Pat's");
});

test('connect: every refusal stores nothing, revokes what Google just gave (the refresh token, else the access token) and reports a plain reason by code', async () => {
  const cases = [
    ['no refresh token', (n) => ({ ...good(n), exchange: () => ({ status: 200, body: { access_token: 'access-1', scope: `openid ${SEND}`, id_token: idToken(goodClaims(n)) } }) }), 'NO_REFRESH_TOKEN', 'access-1'],
    ['scope missing', (n) => ({ ...good(n), exchange: () => ({ status: 200, body: { access_token: 'access-1', refresh_token: 'refresh-1', scope: 'openid email', id_token: idToken(goodClaims(n)) } }) }), 'SCOPE_MISSING', 'refresh-1'],
    ['scope too wide', (n) => ({ ...good(n), exchange: () => ({ status: 200, body: { access_token: 'access-1', refresh_token: 'refresh-1', scope: `openid ${SEND} https://mail.google.com/`, id_token: idToken(goodClaims(n)) } }) }), 'SCOPE_TOO_WIDE', 'refresh-1'],
    ['wrong issuer', (n) => good(n, { iss: 'https://evil.example.com' }), 'ID_ISSUER', 'refresh-1'],
    ['wrong audience', (n) => good(n, { aud: 'someone-else' }), 'ID_AUDIENCE', 'refresh-1'],
    ['expired', (n) => good(n, { exp: Math.floor(NOW / 1000) - 3600 }), 'ID_EXPIRED', 'refresh-1'],
    ['wrong nonce', (n) => good('another-nonce-value-0123456789', {}), 'ID_NONCE', 'refresh-1'],
    ['email not verified', (n) => good(n, { email_verified: false }), 'EMAIL_NOT_VERIFIED', 'refresh-1'],
    ['email_verified as a string', (n) => good(n, { email_verified: 'true' }), 'EMAIL_NOT_VERIFIED', 'refresh-1'],
    ['a different Google account', (n) => good(n, { email: 'someone.else@example.com' }), 'WRONG_ACCOUNT', 'refresh-1'],
    ['not the mailbox of exactly one sender', (n) => good(n), 'NO_SENDER', 'refresh-1', async () => false],
  ];
  for (const [name, answers, code, revoked, findSender] of cases) {
    const db = fakeDb(); const { state, nonce } = await begin(db);
    const g = fakeGoogle(answers(nonce));
    const r = await finishConnect({ principal: PAT, query: { state, code: 'c' }, rpc: db.rpc, env: ENV, fetchImpl: g, findSender: findSender ?? SENDER_OK, now: NOW });
    assert.deepEqual([r.ok, r.code], [false, code], name);
    assert.equal(db.conns.size, 0, `${name}: nothing stored`);
    const rev = g.calls.filter((c) => c.url.endsWith('/revoke'));
    assert.deepEqual(rev.map((c) => c.params.token), [revoked], `${name}: revoked the right token`);
    assert.ok(mailWords(code).length > 20 && !/[A-Z_]{6,}/.test(mailWords(code)), `${name}: plain words`);
  }
});

test('connect: Google not answering, refusing the code, or the user cancelling stores nothing', async () => {
  const db = fakeDb(); const { state } = await begin(db);
  let r = await finishConnect({ principal: PAT, query: { state, error: 'access_denied' }, rpc: db.rpc, env: ENV, fetchImpl: fakeGoogle(), findSender: SENDER_OK, now: NOW });
  assert.deepEqual([r.code, db.conns.size], ['ACCESS_DENIED', 0]);
  const db2 = fakeDb(); const s2 = await begin(db2);
  r = await finishConnect({ principal: PAT, query: { state: s2.state, code: 'c' }, rpc: db2.rpc, env: ENV, fetchImpl: fakeGoogle({ exchange: () => new Error('socket secret-detail') }), findSender: SENDER_OK, now: NOW });
  assert.deepEqual([r.code, db2.conns.size], ['GOOGLE_UNREACHABLE', 0]);
  const db3 = fakeDb(); const s3 = await begin(db3);
  r = await finishConnect({ principal: PAT, query: { state: s3.state, code: 'c' }, rpc: db3.rpc, env: ENV, fetchImpl: fakeGoogle({ exchange: () => ({ status: 400, body: { error: 'invalid_grant', secret: 'x' } }) }), findSender: SENDER_OK, now: NOW });
  assert.deepEqual([r.code, db3.conns.size], ['CODE_REFUSED', 0]);
  assert.ok(!JSON.stringify(r).includes('secret'));
});

test('the ID token check: both issuer spellings, 60 seconds of slack on expiry, nothing from a malformed token', () => {
  const claims = (o = {}) => goodClaims('nonce-value-0123456789', o);
  const check = (c) => checkIdToken(idToken(c), { clientId: ENV.GOOGLE_CLIENT_ID, nonce: 'nonce-value-0123456789', now: NOW });
  assert.equal(check(claims()), 'pat@example.com');
  assert.equal(check(claims({ iss: 'accounts.google.com' })), 'pat@example.com');
  assert.equal(check(claims({ exp: Math.floor((NOW - EXP_SLACK_MS) / 1000) + 1 })), 'pat@example.com', 'within the slack');
  assert.throws(() => check(claims({ exp: Math.floor((NOW - EXP_SLACK_MS) / 1000) - 1 })), (e) => e.code === 'ID_EXPIRED');
  assert.throws(() => check(claims({ exp: '99999999999' })), (e) => e.code === 'ID_EXPIRED');
  assert.throws(() => check(claims({ nonce: undefined })), (e) => e.code === 'ID_NONCE');
  assert.throws(() => check(claims({ email: undefined })), (e) => e.code === 'ID_MALFORMED');
  for (const junk of ['', 'a.b', 'a.!!!.c', 'a.bnVsbA.c']) assert.throws(() => checkIdToken(junk, { clientId: 'x', nonce: 'n', now: NOW }), GoogleFailure);
  assert.deepEqual(checkScope(`openid email ${SEND}`), ['openid', 'email', SEND]);
});

// ---- using the connection -------------------------------------------------------------------------------------------------------------------------
async function connected() {
  const db = fakeDb(); const { state, nonce } = await begin(db);
  await finishConnect({ principal: PAT, query: { state, code: 'c' }, rpc: db.rpc, env: ENV, fetchImpl: fakeGoogle(good(nonce)), findSender: SENDER_OK, now: NOW });
  return db;
}

test('getAccessToken: reads the principal\'s own row, decrypts, refreshes, returns { accessToken, mailbox }, and stores no access token', async () => {
  const db = await connected();
  const g = fakeGoogle({ refresh: () => ({ status: 200, body: { access_token: 'access-2', expires_in: 3599 } }) });
  const t = await makeGetAccessToken({ rpc: db.rpc, env: ENV, fetchImpl: g })({ email: 'Pat@Example.com', name: 'Pat Example' });
  assert.deepEqual(t, { accessToken: 'access-2', mailbox: 'pat@example.com' });
  assert.equal(g.calls[0].params.refresh_token, 'refresh-1'); assert.equal(g.calls[0].params.grant_type, 'refresh_token');
  assert.ok(!JSON.stringify([...db.conns.values()]).includes('access-2'));
});

test('getAccessToken: Google saying the grant is no longer valid marks the row revoked, and the principal is told to connect again', async () => {
  const db = await connected();
  const f = makeGetAccessToken({ rpc: db.rpc, env: ENV, fetchImpl: fakeGoogle({ refresh: () => ({ status: 400, body: { error: 'invalid_grant' } }) }) });
  await assert.rejects(f(PAT));
  assert.ok(db.conns.get(PAT.email).revoked_at);
  assert.equal((await connectionState({ rpc: db.rpc, env: ENV })).state, 'REVOKED');
  await assert.rejects(f(PAT), 'a revoked row gives no token');
});

test('getAccessToken: a timeout or a Google error does NOT revoke the row; no row, a damaged row and a missing setting all throw', async () => {
  const db = await connected();
  for (const a of [new Error('timeout'), { status: 500, body: {} }, { status: 400, body: { error: 'other' } }]) {
    await assert.rejects(makeGetAccessToken({ rpc: db.rpc, env: ENV, fetchImpl: fakeGoogle({ refresh: () => a }) })(PAT));
    assert.equal(db.conns.get(PAT.email).revoked_at, null);
  }
  await assert.rejects(makeGetAccessToken({ rpc: fakeDb().rpc, env: ENV, fetchImpl: fakeGoogle() })(PAT), 'no row');
  db.conns.get(PAT.email).ct = Buffer.from('damaged').toString('base64');
  await assert.rejects(makeGetAccessToken({ rpc: db.rpc, env: ENV, fetchImpl: fakeGoogle() })(PAT), 'damaged row');
  await assert.rejects(makeGetAccessToken({ rpc: db.rpc, env: { ...ENV, MAIL_TOKEN_KEY: '' }, fetchImpl: fakeGoogle() })(PAT), 'no key');
});

test('every call to Google has a time limit of 8 seconds or less', async () => {
  const { GOOGLE_TIMEOUT_MS } = await import('../lib/google.mjs');
  assert.ok(GOOGLE_TIMEOUT_MS <= 8000);
  const db = await connected(); const g = fakeGoogle({ refresh: () => ({ status: 200, body: { access_token: 'a' } }) });
  await makeGetAccessToken({ rpc: db.rpc, env: ENV, fetchImpl: g })(PAT);
  await disconnect({ rpc: db.rpc, env: ENV, fetchImpl: g, principal: PAT });
  assert.ok(g.calls.length >= 2 && g.calls.every((c) => c.signal instanceof AbortSignal));
});

test('disconnect: revokes at Google (best effort) and wipes the stored token, even when Google does not answer', async () => {
  let db = await connected(); let g = fakeGoogle({ revoke: () => ({ status: 200 }) });
  assert.deepEqual(await disconnect({ rpc: db.rpc, env: ENV, fetchImpl: g, principal: PAT }), { ok: true, revoked: true });
  assert.equal(g.calls[0].params.token, 'refresh-1');
  assert.equal(db.conns.size, 0);
  db = await connected(); g = fakeGoogle({ revoke: () => new Error('down') });
  assert.deepEqual(await disconnect({ rpc: db.rpc, env: ENV, fetchImpl: g, principal: PAT }), { ok: true, revoked: false });
  assert.equal(db.conns.size, 0);
  assert.equal((await connectionState({ rpc: db.rpc, env: ENV })).state, 'NOT_CONNECTED');
});

// ---- before it is set up ---------------------------------------------------------------------------------------------------------------------------
test('not set up: before the migration (function not found), with a missing setting, or a malformed key, every path says so plainly and nothing throws a stack', async () => {
  const noFunctions = async () => { throw Object.assign(new Error('Could not find the function public.mail_conn_status in the schema cache secret-detail'), { status: 404, code: 'PGRST202' }); };
  assert.deepEqual(await connectionState({ rpc: noFunctions, env: ENV }), { state: 'NOT_SET_UP' });
  assert.deepEqual(await startConnect({ rpc: noFunctions, env: ENV }), { ok: false, code: 'NOT_SET_UP' });
  const q = { state: 'x'.repeat(43), code: 'c' };
  assert.deepEqual(await finishConnect({ principal: PAT, query: q, rpc: noFunctions, env: ENV, fetchImpl: fakeGoogle(), findSender: SENDER_OK }), { ok: false, code: 'NOT_SET_UP' });
  await assert.rejects(makeGetAccessToken({ rpc: noFunctions, env: ENV, fetchImpl: fakeGoogle() })(PAT), (e) => e instanceof NotSetUp && e.message === 'Gmail connection is not set up yet');
  for (const bad of [{}, { ...ENV, MAIL_TOKEN_KEY: 'bad' }, { ...ENV, GOOGLE_CLIENT_SECRET: '' }, { ...ENV, MAIL_REDIRECT_URI: 'http://app.example.com/mail/google/callback' }]) {
    assert.deepEqual(await connectionState({ rpc: fakeDb().rpc, env: bad }), { state: 'NOT_SET_UP' });
    assert.deepEqual(await startConnect({ rpc: fakeDb().rpc, env: bad }), { ok: false, code: 'NOT_SET_UP' });
  }
  assert.equal(mailWords('NOT_SET_UP'), 'Gmail connection is not set up yet.');
  const store = mailStore(noFunctions);
  await assert.rejects(store.connGet(), (e) => e instanceof NotSetUp && !e.message.includes('secret-detail'));
});

test('a stranger (not an active principal) is denied by the store, in plain words, with no database text', async () => {
  const db = fakeDb('stranger@example.com');
  const r = await startConnect({ rpc: db.rpc, env: ENV });
  assert.deepEqual(r, { ok: false, code: 'DENIED' });
  assert.equal(mailWords('DENIED'), 'Only an active principal can connect Gmail.');
});

test('nothing secret is logged or put in a result: a run of every path writes nothing to the console and no result holds a token, the secret or the key', async () => {
  const seen = []; const orig = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const k of Object.keys(orig)) console[k] = (...a) => seen.push(a.join(' '));
  const results = [];
  try {
    const db = await connected();
    results.push(await startConnect({ rpc: db.rpc, env: ENV }));
    results.push(await disconnect({ rpc: db.rpc, env: ENV, fetchImpl: fakeGoogle(), principal: PAT }));
    const db2 = fakeDb(); const s = await begin(db2);
    results.push(await finishConnect({ principal: PAT, query: { state: s.state, code: 'c' }, rpc: db2.rpc, env: ENV, fetchImpl: fakeGoogle(good(s.nonce, { email: 'x@example.com' })), findSender: SENDER_OK, now: NOW }));
    results.push(await connectionState({ rpc: db.rpc, env: ENV }));
  } finally { Object.assign(console, orig); }
  assert.deepEqual(seen, []);
  const blob = JSON.stringify(results.map((r) => (r.url ? { ...r, url: new URL(r.url).origin } : r)));
  for (const secret of ['refresh-1', 'access-1', ENV.GOOGLE_CLIENT_SECRET, KEY, 'the-code']) assert.ok(!blob.includes(secret), secret);
});

// ---- review fix: a failed reconnect must not silently break a working connection --------------------------------------------------------------
import { mailResultWords } from '../lib/mailconn.mjs';

test('a failed reconnect with the principal\'s OWN Google account: the token is revoked, the stored row is wiped, and they are told plainly', async () => {
  const db = await connected();
  assert.equal(db.conns.size, 1);
  const { state, nonce } = await begin(db);
  const g = fakeGoogle({ ...good(nonce), exchange: () => ({ status: 200, body: { access_token: 'access-9', refresh_token: 'refresh-9', scope: `openid email`, id_token: idToken(goodClaims(nonce)) } }) });   // own account, but the send permission was not granted
  const r = await finishConnect({ principal: PAT, query: { state, code: 'c' }, rpc: db.rpc, env: ENV, fetchImpl: g, findSender: SENDER_OK, now: NOW });
  assert.deepEqual([r.ok, r.code, r.cause, r.wiped], [false, 'DISCONNECTED', 'SCOPE_MISSING', true]);
  assert.equal(mailResultWords(r), 'Gmail is now disconnected. Connect again.');
  assert.equal(db.conns.size, 0, 'the earlier row is gone');
  assert.deepEqual(g.calls.filter((c) => c.url.endsWith('/revoke')).map((c) => c.params.token), ['refresh-9']);
});

test('a failed reconnect with a DIFFERENT Google account: the earlier connection is left exactly as it was, and they are told so', async () => {
  const db = await connected();
  const before = JSON.stringify(db.conns.get(PAT.email));
  const { state, nonce } = await begin(db);
  const g = fakeGoogle(good(nonce, { email: 'someone.else@example.com' }));
  const r = await finishConnect({ principal: PAT, query: { state, code: 'c' }, rpc: db.rpc, env: ENV, fetchImpl: g, findSender: SENDER_OK, now: NOW });
  assert.deepEqual([r.ok, r.code, r.left], [false, 'WRONG_ACCOUNT', true]);
  assert.match(mailResultWords(r), /not the one you signed in to this app with.*Your earlier connection was left as it was\.$/);
  assert.equal(JSON.stringify(db.conns.get(PAT.email)), before, 'the stored row is untouched');
  assert.equal(g.calls.filter((c) => c.url.endsWith('/revoke')).length, 1, 'the new token was still revoked');
});

test('a failure before Google issued any token changes nothing; with no earlier connection, nothing to wipe or say', async () => {
  const db = await connected();
  const before = JSON.stringify(db.conns.get(PAT.email));
  const { state } = await begin(db);
  const g = fakeGoogle({ exchange: () => ({ status: 400, body: { error: 'invalid_grant' } }) });
  const r = await finishConnect({ principal: PAT, query: { state, code: 'c' }, rpc: db.rpc, env: ENV, fetchImpl: g, findSender: SENDER_OK, now: NOW });
  assert.deepEqual([r.ok, r.code, r.left, r.wiped], [false, 'CODE_REFUSED', undefined, undefined]);
  assert.equal(JSON.stringify(db.conns.get(PAT.email)), before);
  assert.equal(g.calls.filter((c) => c.url.endsWith('/revoke')).length, 0, 'nothing to revoke');
  // user cancelled
  const s2 = await begin(db);
  assert.equal((await finishConnect({ principal: PAT, query: { state: s2.state, error: 'access_denied' }, rpc: db.rpc, env: ENV, fetchImpl: fakeGoogle(), findSender: SENDER_OK, now: NOW })).code, 'ACCESS_DENIED');
  assert.equal(JSON.stringify(db.conns.get(PAT.email)), before);
  // a token was issued but there was no earlier connection: just the reason
  const empty = fakeDb(); const s3 = await begin(empty);
  const r3 = await finishConnect({ principal: PAT, query: { state: s3.state, code: 'c' }, rpc: empty.rpc, env: ENV, fetchImpl: fakeGoogle(good(s3.nonce, { email: 'someone.else@example.com' })), findSender: SENDER_OK, now: NOW });
  assert.deepEqual([r3.code, r3.left, r3.wiped], ['WRONG_ACCOUNT', undefined, undefined]);
  assert.equal(mailResultWords(r3), mailWords('WRONG_ACCOUNT'));
});

test('the stored address is the caller\'s own: the store call has no address in it', async () => {
  const seen = [];
  const rpc = async (name, args) => { seen.push([name, Object.keys(args ?? {})]); return null; };
  await mailStore(rpc).connPut({ scope: 'openid', sealed: { ct: 'a', iv: 'b', tag: 'c', keyVersion: 1 } });
  assert.deepEqual(seen, [['mail_conn_put', ['p_scope', 'p_ct', 'p_iv', 'p_tag', 'p_key_version']]]);
});
