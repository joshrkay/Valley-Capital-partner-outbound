// Phase B1: sending ONE approved email as the principal who presses Send. Everything is invented: names, banks, example.test addresses.
// Google is never called: the Gmail endpoint is a fake fetch, the token comes from a fake getAccessToken. No real network call.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { runDrafter, approveDraft, assemble, buildDraftPrompt, textHash } from '../src/draft.mjs';
import { lintEmailTail } from '../src/lint.mjs';
import { loadContext } from '../src/guard.mjs';
import { loadRules } from '../src/rules.mjs';
import { readJson, readJsonl, writeJson } from '../src/store.mjs';
import { snapshotFromDir, applyPlanToDir, withUnitOfWork } from '../src/uow.mjs';
import { ConflictError } from '../src/platform/client.mjs';
import { forgetPerson } from '../src/forget.mjs';
import { sendDraft, resolveSend, senderForPrincipal, sendingEnabled, buildRaw, SEND_URL } from '../src/gmailsend.mjs';
import { makeDir, put, account, fakeClient, textReply, SENDER, REPO } from './kit.mjs';

const shipped = loadRules();
// Sending ships OFF. Turning it on is a deliberate, reviewed change to config.json made together with this assertion; no test below
// changes the shipped file, they switch it on in a copy.
test('the shipped config has sending switched off, and an opt-out sentence waiting for the owner and counsel', () => {
  assert.equal(shipped.config.sending.enabled, false);
  assert.equal(sendingEnabled(shipped.config), false);
  assert.ok(String(shipped.config.optOut.email).length > 20);
  assert.equal(sendingEnabled({ sending: { enabled: 'true' } }), false, 'only the boolean true is on');
  assert.equal(sendingEnabled({}), false);
});

const ON = { ...shipped, config: { ...shipped.config, sending: { ...shipped.config.sending, enabled: true } } };
const NOW = new Date('2026-11-16T14:00:00Z');
const A = account();
const PAT = { email: 'pat@example.test', name: 'Pat Example' };
const SECOND = { id: 'sam', name: 'Sam Example', title: 'Principal', phone: '555-0101', address: '2 Example Way, Anytown', mailbox: 'sam@example.test' };

const F = (id, o = {}) => ({ id: `acme-bank:${id}`, kind: 'intent', claim: 'The bank says it intends to reduce non-performing commercial real estate loans through sales.', quote: 'intends to reduce non-performing commercial real estate loans through sales', url: 'https://acmebank.test/q3', publisher: 'Acme Community Bank', published: '2026-10-28', tier: 'company', use: 'draft', asset_specific: false, ...o });
const FACTS = [F('F1'), F('F2', { kind: 'person', claim: 'Jordan Sample is Chief Credit Officer.', quote: 'serves as Chief Credit Officer' })];
const P1 = { text: 'Your third quarter release said the bank intends to reduce non-performing commercial real estate loans through sales.', fact_ids: ['acme-bank:F1'] };
const BODY = `Jordan, I am writing to introduce Valley Capital Partners. We buy hotel loans from banks, and we buy the hotels themselves.

{{claim:confidential-no-borrower-contact}}

${P1.text} If a loan sale is one option you are weighing for a hotel loan, {{claim:one-page-summary}} {{claim:reply-or-decline}}

{{claim:no-obligation}} {{page:/banks/information-to-send/}}`;
const GOOD = { subject: 'Introduction from a hotel loan buyer', body: BODY, personalization: [P1] };
const DRAFT = join('drafts', 'acme-bank', '2-email.json');

// A data folder with one drafted, approved email from sender "pat".
async function world({ approve = true, senders = [SENDER, SECOND], subject } = {}) {
  const dir = makeDir();
  put(dir, 'senders.json', { senders });
  put(dir, 'accounts/acme-bank.json', A);
  put(dir, 'facts/acme-bank.json', FACTS);
  put(dir, 'research/acme-bank.json', { account: 'acme-bank', riskScreen: { approach: 'ok', reasons: [], finding_ids: [] }, personCheck: { status: 'confirmed' } });
  put(dir, 'suppression.json', { entries: [] });
  put(dir, 'touches.jsonl', `${JSON.stringify({ type: 'touch', accountId: A.id, step: 1, channel: 'letter', sender: 'pat', date: '2026-11-10' })}\n`);
  const ctx = loadContext({ dir, config: ON.config, env: {} });
  const r = await runDrafter({ client: fakeClient([textReply(subject ? { ...GOOD, subject } : GOOD)]), dir, account: A, channel: 'email', step: 2, senderId: 'pat', date: '2026-11-16', ctx, rules: ON, now: new Date('2026-11-16T12:00:00Z') });
  assert.equal(r.status, 'draft', JSON.stringify(r.errors ?? r));
  if (approve) assert.equal(approveDraft({ dir, account: A, channel: 'email', step: 2, by: 'Pat Example', ctx, rules: ON, now: new Date('2026-11-16T13:00:00Z') }).ok, true);
  return dir;
}
const draftOf = (dir) => readJson(join(dir, DRAFT));
const touchesOf = (dir) => readJsonl(join(dir, 'touches.jsonl'));

// A platform stand-in with real version checks: a flush that writes a document whose version moved since it was loaded is a conflict.
function platform(dir, { onFlush } = {}) {
  const versions = new Map();
  const ver = (p) => versions.get(p) ?? 0;
  const log = { units: 0, flushes: 0 };
  const api = {
    log, versions, bump: (p) => versions.set(p, ver(p) + 1),
    async unitOfWork(prefixes, fn, { retries = 1 } = {}) {
      for (let attempt = 0; ; attempt++) {
        log.units++;
        try {
          return await withUnitOfWork({
            load: (pf) => { const s = snapshotFromDir(dir, pf); s.versions = Object.fromEntries([...Object.keys(s.docs), ...Object.keys(s.texts)].map((k) => [k, ver(k)])); return s; },
            flush: (plan) => {
              log.flushes++;
              onFlush?.(plan, api, log.flushes);
              for (const d of plan.docs) if (ver(d.path) !== d.baseVersion) throw new ConflictError(`Conflict: ${d.path} changed since it was loaded.`);
              applyPlanToDir(plan, dir);
              for (const d of plan.docs) versions.set(d.path, ver(d.path) + 1);
            },
          }, prefixes, fn);
        } catch (e) { if (!(e instanceof ConflictError) || attempt >= retries) throw e; }
      }
    },
  };
  return api;
}

const goodToken = async () => ({ accessToken: 'token-abc-123', mailbox: 'pat@example.test' });
function fakeFetch(dir, answer = () => ({ status: 200, body: { id: 'msg-1', threadId: 'thr-1' } })) {
  const calls = [];
  const f = async (url, init) => {
    const state = dir ? draftOf(dir).status : null;
    calls.push({ url, init, stateAtCall: state });
    const a = await answer(calls.length);
    if (a instanceof Error) throw a;
    return { status: a.status, json: async () => a.body ?? {} };
  };
  f.calls = calls;
  return f;
}
const press = (dir, over = {}) => sendDraft({ client: platform(dir), id: 'acme-bank', step: 2, principal: PAT, rules: ON, getAccessToken: goodToken, fetchImpl: fakeFetch(dir), now: NOW, env: {}, ...over });
const decode = (raw) => {
  const msg = Buffer.from(raw, 'base64url').toString('utf8');
  const [head, ...rest] = msg.split('\r\n\r\n');
  const headers = Object.fromEntries(head.split('\r\n').map((l) => [l.slice(0, l.indexOf(':')).toLowerCase(), l.slice(l.indexOf(':') + 2)]));
  return { msg, head, headers, body: Buffer.from(rest.join('\r\n\r\n').replace(/\r\n/g, ''), 'base64').toString('utf8') };
};

// ---- the switch and the kill switch ------------------------------------------------------------------------------------------------
test('with the switch off, every path refuses first: no token asked for, no network call, nothing changed', async () => {
  const dir = await world();
  let asked = 0; const f = fakeFetch(dir); const before = readFileSync(join(dir, DRAFT), 'utf8');
  const off = { ...shipped };                                   // the shipped rules: sending.enabled false
  const r = await press(dir, { rules: off, getAccessToken: async () => { asked++; return goodToken(); }, fetchImpl: f });
  assert.deepEqual([r.ok, r.code], [false, 'SENDING_OFF']);
  assert.match(r.reason, /switched off/);
  assert.deepEqual([asked, f.calls.length], [0, 0]);
  assert.equal(readFileSync(join(dir, DRAFT), 'utf8'), before);
  const rs = await resolveSend({ client: platform(dir), draft: { account: 'acme-bank', step: 2 }, outcome: 'sent', principal: PAT, rules: off, now: NOW, env: {} });
  assert.equal(rs.code, 'NOT_STUCK');                            // settling sends nothing, so it is not behind the switch
});

test('the kill switch overrides the switch: config killSwitch, and OUTBOUND_KILL', async () => {
  const dir = await world();
  const f = fakeFetch(dir);
  const a = await press(dir, { rules: { ...ON, config: { ...ON.config, killSwitch: true } }, fetchImpl: f });
  assert.equal(a.code, 'KILL_SWITCH');
  const b = await press(dir, { env: { OUTBOUND_KILL: '1' }, fetchImpl: f });
  assert.equal(b.code, 'KILL_SWITCH');
  assert.equal(f.calls.length, 0);
  assert.equal(draftOf(dir).status, 'approved');
});

// ---- the draft, the principal, the snapshot --------------------------------------------------------------------------------------------
test('the draft must exist, be approved, and not be sent or sending', async () => {
  const dir = await world({ approve: false });
  const f = fakeFetch(dir);
  assert.equal((await press(dir, { fetchImpl: f })).code, 'NOT_APPROVED');
  assert.equal((await press(dir, { step: 9, fetchImpl: f })).code, 'NO_DRAFT');
  for (const [status, code] of [['sending', 'ALREADY_SENDING'], ['send_unknown', 'SEND_UNKNOWN'], ['sent', 'ALREADY_SENT'], ['forgotten', 'NOT_APPROVED']]) {
    const rec = draftOf(dir); writeJson(join(dir, DRAFT), { ...rec, status });
    assert.equal((await press(dir, { fetchImpl: f })).code, code, status);
  }
  assert.equal(f.calls.length, 0);
});

test('a principal sends only as themselves: the sign-in address must be exactly one sender\'s mailbox, and that sender must own the draft', async () => {
  assert.equal(senderForPrincipal([SENDER, SECOND], { email: 'PAT@Example.Test' }).id, 'pat');
  assert.equal(senderForPrincipal([SENDER, { ...SECOND, mailbox: 'pat@example.test' }], PAT), null, 'two matches is no match');
  assert.equal(senderForPrincipal([SENDER], { email: '' }), null);
  const dir = await world(); const f = fakeFetch(dir);
  assert.equal((await press(dir, { principal: { email: 'sam@example.test', name: 'Sam Example' }, fetchImpl: f })).code, 'NOT_YOUR_DRAFT');
  assert.equal((await press(dir, { principal: { email: 'nobody@example.test', name: 'Nobody' }, fetchImpl: f })).code, 'NO_SENDER_FOR_YOU');
  assert.equal(f.calls.length, 0);
});

test('a draft approved before the snapshot existed, or without the opt-out line, fails with a plain reason', async () => {
  const dir = await world(); const f = fakeFetch(dir);
  const rec = draftOf(dir);
  const { recipient, textHash: h, ...old } = rec;
  writeJson(join(dir, DRAFT), old);
  const a = await press(dir, { fetchImpl: f });
  assert.deepEqual([a.code, /Approve it again/.test(a.reason)], ['NOT_SNAPSHOT', true]);
  const text = rec.text.replace(ON.config.optOut.email, '').trim();
  writeJson(join(dir, DRAFT), { ...rec, text, textHash: textHash(text) });
  const b = await press(dir, { fetchImpl: f });
  assert.equal(b.code, 'OPTOUT_OR_ADDRESS');
  const noAddr = rec.text.replace(SENDER.address, '');
  writeJson(join(dir, DRAFT), { ...rec, text: noAddr, textHash: textHash(noAddr) });
  assert.equal((await press(dir, { fetchImpl: f })).code, 'OPTOUT_OR_ADDRESS');
  assert.equal(f.calls.length, 0);
});

test('the contact\'s address changing after approval refuses the send; so does any change to the approved text', async () => {
  const dir = await world(); const f = fakeFetch(dir);
  put(dir, 'accounts/acme-bank.json', account({ person: { ...A.person, email: 'robin@acmebank.test' } }));
  const a = await press(dir, { fetchImpl: f });
  assert.equal(a.code, 'ADDRESS_CHANGED');
  assert.equal(a.reason, 'The contact\'s address changed after this draft was approved. Approve it again.');
  assert.ok(!JSON.stringify(a).includes('robin@') && !JSON.stringify(a).includes('jordan@'));
  put(dir, 'accounts/acme-bank.json', A);
  const rec = draftOf(dir);
  writeJson(join(dir, DRAFT), { ...rec, text: rec.text.replace('Hi Jordan,', 'Hi Jordan, hello,') });
  assert.equal((await press(dir, { fetchImpl: f })).code, 'TEXT_CHANGED');
  assert.equal(f.calls.length, 0);
});

test('the linter and the guard run again at the moment of sending', async () => {
  const dir = await world(); const f = fakeFetch(dir);
  put(dir, 'suppression.json', { entries: [{ type: 'email', value: 'jordan@acmebank.test', reason: 'opt_out' }] });
  const r = await press(dir, { fetchImpl: f });
  assert.equal(r.code, 'CHECKS_FAILED');
  assert.ok(r.codes.includes('GUARD_SUPPRESSED_EMAIL'));
  assert.equal(f.calls.length, 0);
});

test('the connected mailbox must be the sender\'s mailbox; a missing connection is a plain refusal', async () => {
  const dir = await world(); const f = fakeFetch(dir);
  assert.equal((await press(dir, { getAccessToken: async () => ({ accessToken: 't', mailbox: 'other@example.test' }), fetchImpl: f })).code, 'MAILBOX_MISMATCH');
  const r = await press(dir, { getAccessToken: async () => { throw new Error('secret-detail token-xyz'); }, fetchImpl: f });
  assert.equal(r.code, 'NO_CONNECTION');
  assert.ok(!JSON.stringify(r).includes('token-xyz'));
  assert.equal(f.calls.length, 0);
  assert.equal(draftOf(dir).status, 'approved');
});

// ---- the send ----------------------------------------------------------------------------------------------------------------------
test('a send: claim first, one POST to the send endpoint, the touch recorded with Gmail\'s ids, the draft marked sent', async () => {
  const dir = await world(); const f = fakeFetch(dir);
  const r = await press(dir, { fetchImpl: f });
  assert.deepEqual([r.ok, r.sent, r.recorded, r.messageId, r.threadId], [true, true, true, 'msg-1', 'thr-1']);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].stateAtCall, 'sending', 'the marker was durable before the network call');
  assert.equal(f.calls[0].url, 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send');
  assert.equal(f.calls[0].url, SEND_URL);
  assert.equal(f.calls[0].init.method, 'POST');
  assert.equal(f.calls[0].init.headers.authorization, 'Bearer token-abc-123');
  const sent = JSON.parse(f.calls[0].init.body);
  assert.deepEqual(Object.keys(sent), ['raw']);
  const m = decode(sent.raw);
  assert.deepEqual(Object.keys(m.headers).sort(), ['content-transfer-encoding', 'content-type', 'from', 'mime-version', 'subject', 'to']);   // no Cc, no Bcc
  assert.equal(m.headers.from, 'pat@example.test');
  assert.equal(m.headers.to, draftOf(dir).recipient);
  assert.equal(m.headers.to, 'jordan@acmebank.test');
  assert.equal(m.headers.subject, 'Introduction from a hotel loan buyer');
  assert.match(m.headers['content-type'], /^text\/plain; charset=UTF-8$/);
  const rec = draftOf(dir);
  assert.equal(m.body, rec.text.replace(/^Subject: [^\n]*\n\n/, ''), 'the body is exactly the approved text without its Subject line');
  assert.ok(m.body.endsWith(ON.config.optOut.email));
  assert.ok(!/https?:\/\/[^\s]*\?/.test(m.body) && !/<img|<a /i.test(m.msg), 'no tracking pixel, no rewritten link');
  assert.equal(rec.status, 'sent');
  assert.deepEqual([rec.send.state, rec.send.messageId, rec.send.threadId, rec.send.by], ['sent', 'msg-1', 'thr-1', 'Pat Example']);
  const t = touchesOf(dir).filter((x) => x.type === 'touch');
  assert.equal(t.length, 2);
  assert.deepEqual([t[1].step, t[1].channel, t[1].sender, t[1].gmailMessageId, t[1].gmailThreadId], [2, 'email', 'pat', 'msg-1', 'thr-1']);
  // nothing the result or the log holds is a token, an address or the message
  for (const blob of [JSON.stringify(r), readFileSync(join(dir, 'audit.jsonl'), 'utf8'), JSON.stringify(t)]) {
    assert.ok(!blob.includes('token-abc') && !blob.includes('jordan@') && !blob.includes('Valley Capital Partners'), 'leak');
  }
  // pressing again: refused, and nothing else is sent
  const again = await press(dir, { fetchImpl: f });
  assert.equal(again.code, 'ALREADY_SENT');
  assert.equal(f.calls.length, 1);
});

test('a second press while the first is in flight finds the marker and refuses', async () => {
  const dir = await world();
  let release; const gate = new Promise((res) => { release = res; });
  const f = fakeFetch(dir, async () => { await gate; return { status: 200, body: { id: 'm', threadId: 't' } }; });
  const first = press(dir, { fetchImpl: f });
  await new Promise((r) => setTimeout(r, 30));
  const second = await press(dir, { fetchImpl: f });
  assert.equal(second.code, 'ALREADY_SENDING');
  release();
  assert.equal((await first).sent, true);
  assert.equal(f.calls.length, 1);
});

test('a concurrent change to anything the checks read makes the claim lose: nothing is sent', async () => {
  for (const path of ['suppression.json', 'senders.json', 'accounts/acme-bank.json', DRAFT.replace(/\\/g, '/')]) {
    const dir = await world(); const f = fakeFetch(dir);
    const p = platform(dir, { onFlush: (plan, api) => { if (plan.docs.some((d) => d.path === DRAFT.replace(/\\/g, '/'))) api.bump(path); } });
    const r = await press(dir, { client: p, fetchImpl: f });
    assert.equal(r.code, 'CLAIM_LOST', path);
    assert.equal(f.calls.length, 0, path);
    assert.equal(draftOf(dir).status, 'approved', path);
  }
});

test('a definite refusal (4xx) releases the claim with a code; the draft can be pressed again', async () => {
  const dir = await world(); const f = fakeFetch(dir, () => ({ status: 403, body: { error: 'secret body' } }));
  const r = await press(dir, { fetchImpl: f });
  assert.deepEqual([r.ok, r.code, r.released], [false, 'GMAIL_403', true]);
  assert.ok(!JSON.stringify(r).includes('secret body'));
  const rec = draftOf(dir);
  assert.deepEqual([rec.status, rec.send, rec.sendFailure.code], ['approved', undefined, 'GMAIL_403']);
  assert.equal(touchesOf(dir).filter((x) => x.type === 'touch').length, 1);
  assert.equal(f.calls.length, 1, 'no automatic retry');
  const ok = await press(dir, { fetchImpl: fakeFetch(dir) });
  assert.equal(ok.sent, true);
});

test('an unknown outcome (5xx, timeout, dropped connection) keeps the claim as unknown and is never retried', async () => {
  for (const answer of [() => ({ status: 503 }), () => ({ status: 408 }), () => new Error('socket hang up'), () => Object.assign(new Error('The operation was aborted'), { name: 'TimeoutError' })]) {
    const dir = await world(); const f = fakeFetch(dir, answer);
    const r = await press(dir, { fetchImpl: f });
    assert.equal(r.unknown, true);
    assert.match(r.reason, /Sent folder/);
    assert.equal(f.calls.length, 1);
    const rec = draftOf(dir);
    assert.deepEqual([rec.status, rec.send.state], ['send_unknown', 'unknown']);
    assert.equal(touchesOf(dir).filter((x) => x.type === 'touch').length, 1, 'no touch is recorded for an unknown outcome');
    const again = await press(dir, { fetchImpl: f });
    assert.equal(again.code, 'SEND_UNKNOWN');
    assert.equal(f.calls.length, 1);
  }
});

test('recording a real send retries on a conflict; if recording fails outright the claim stays and the result says so', async () => {
  const dir = await world(); let conflicts = 0;
  const p = platform(dir, { onFlush: (plan, api) => { if (plan.docs.some((d) => d.path.endsWith('2-email.json')) && plan.lines.some((l) => l.path === 'touches.jsonl') && conflicts < 2) { conflicts++; api.bump(DRAFT.replace(/\\/g, '/')); } } });
  const r = await press(dir, { client: p });
  assert.deepEqual([r.sent, r.recorded, conflicts], [true, true, 2]);
  assert.equal(draftOf(dir).status, 'sent');
  const dir2 = await world(); const f = fakeFetch(dir2);
  const bad = platform(dir2, { onFlush: (plan) => { if (plan.lines.some((l) => l.path === 'touches.jsonl')) throw new Error('database down'); } });
  const r2 = await press(dir2, { client: bad, fetchImpl: f });
  assert.deepEqual([r2.sent, r2.recorded], [true, false]);
  assert.match(r2.reason, /WAS sent/);
  assert.equal(draftOf(dir2).status, 'sending');
  assert.equal((await press(dir2, { fetchImpl: f })).code, 'ALREADY_SENDING');
  assert.equal(f.calls.length, 1);
});

// ---- the message -------------------------------------------------------------------------------------------------------------------
test('header injection is impossible: a line break or control character in the subject, an address or the body is refused', () => {
  const ok = 'Subject: Hello\n\nA body.';
  assert.ok(buildRaw({ from: 'pat@example.test', to: 'jordan@acmebank.test', text: ok }));
  for (const bad of ['Subject: Hi\rBcc: x@example.test\n\nbody', 'Subject: Hi\u0007\n\nbody', 'Subject: Hi x\n\nbody', 'Subject: Hi\n\nbody\u0000', 'Subject: Hi\n\nbody\rmore', 'no subject line\n\nbody', 'Subject: \n\nbody']) {
    assert.throws(() => buildRaw({ from: 'pat@example.test', to: 'jordan@acmebank.test', text: bad }), /cannot|control|no "Subject|empty/, JSON.stringify(bad));
  }
  for (const addr of ['jordan@acmebank.test\r\nBcc: x@example.test', 'a@example.test, b@example.test', 'Jordan <jordan@acmebank.test>', 'jordan@acmebank.test\u0000', 'not-an-address', '']) {
    assert.throws(() => buildRaw({ from: 'pat@example.test', to: addr, text: ok }), /header/, JSON.stringify(addr));
    assert.throws(() => buildRaw({ from: addr, to: 'jordan@acmebank.test', text: ok }), /header/, JSON.stringify(addr));
  }
});

test('a non-ASCII subject and body travel as UTF-8 and decode exactly', () => {
  const text = 'Subject: Café loans for a lóng subject line here\n\nHi José,\n\nA body with é and a long line. '.concat('x'.repeat(200));
  const m = decode(buildRaw({ from: 'pat@example.test', to: 'jordan@acmebank.test', text }));
  assert.match(m.headers.subject, /^=\?UTF-8\?B\?/);
  const words = m.head.split('\r\nSubject: ')[1].split('\r\n').filter((l) => !/^[A-Za-z-]+:/.test(l.trimStart()) || l.startsWith(' ') || l.startsWith('=?')).slice(0, 4);
  assert.ok(words.length >= 1);
  const subj = m.head.match(/Subject: ([\s\S]*?)\r\nMIME/)[1].split('\r\n ').map((w) => Buffer.from(w.replace(/^=\?UTF-8\?B\?|\?=$/g, ''), 'base64').toString('utf8')).join('');
  assert.equal(subj, 'Café loans for a lóng subject line here');
  assert.equal(m.body, text.replace(/^Subject: [^\n]*\n\n/, ''));
});

// ---- recovery ----------------------------------------------------------------------------------------------------------------------
test('resolveSend: a person settles a stuck draft; only its own sender may', async () => {
  const dir = await world(); const f = fakeFetch(dir, () => ({ status: 503 }));
  await press(dir, { fetchImpl: f });
  const by = (principal, outcome, d = dir) => resolveSend({ client: platform(d), draft: { account: 'acme-bank', step: 2 }, outcome, principal, rules: ON, now: NOW, env: {} });
  assert.equal((await by({ email: 'sam@example.test', name: 'Sam' }, 'sent')).code, 'NOT_YOUR_DRAFT');
  assert.equal((await by(PAT, 'maybe')).code, 'BAD_OUTCOME');
  const released = await by(PAT, 'not_sent');
  assert.deepEqual([released.ok, draftOf(dir).status, draftOf(dir).send], [true, 'approved', undefined]);
  assert.equal(touchesOf(dir).filter((x) => x.type === 'touch').length, 1);
  assert.equal((await by(PAT, 'sent')).code, 'NOT_STUCK');
  const dir2 = await world(); await press(dir2, { fetchImpl: fakeFetch(dir2, () => ({ status: 500 })) });
  const done = await by(PAT, 'sent', dir2);
  assert.equal(done.ok, true);
  const rec = draftOf(dir2);
  assert.deepEqual([rec.status, rec.send.state, rec.send.resolvedBy, rec.send.messageId], ['sent', 'sent', 'Pat Example', undefined]);
  const t = touchesOf(dir2).filter((x) => x.type === 'touch');
  assert.deepEqual([t.length, t[1].gmailMessageId], [2, undefined]);
  assert.equal((await press(dir2)).code, 'ALREADY_SENT');
});

// ---- nothing overwrites or re-approves a sent-state draft ---------------------------------------------------------------------------
test('a draft that is sending, unknown or sent is never rewritten by a re-draft, and never approved again', async () => {
  for (const status of ['sending', 'send_unknown', 'sent']) {
    const dir = await world();
    const rec = draftOf(dir); writeJson(join(dir, DRAFT), { ...rec, status });
    const client = fakeClient([new Error('the model must not be called')]);
    const ctx = loadContext({ dir, config: ON.config, env: {} });
    const r = await runDrafter({ client, dir, account: A, channel: 'email', step: 2, senderId: 'pat', date: '2026-11-16', ctx, rules: ON, now: NOW });
    assert.deepEqual([r.ok, r.blocked], [false, 'already_sent'], status);
    assert.equal(client.calls.length, 0);
    assert.deepEqual(draftOf(dir), { ...rec, status });
    assert.throws(() => approveDraft({ dir, account: A, channel: 'email', step: 2, by: 'Pat Example', ctx, rules: ON, now: NOW }), /cannot be approved again/, status);
  }
  const dir = await world();   // an approved (not yet sent) draft may still be re-drafted, as before
  const ctx = loadContext({ dir, config: ON.config, env: {} });
  const r = await runDrafter({ client: fakeClient([textReply(GOOD)]), dir, account: A, channel: 'email', step: 2, senderId: 'pat', date: '2026-11-16', ctx, rules: ON, now: NOW });
  assert.equal(r.ok, true);
  assert.equal(draftOf(dir).status, 'draft');
});

// ---- the opt-out line and the postal address ----------------------------------------------------------------------------------------
test('the opt-out sentence is added by code to an email, after the signature, and to nothing else', () => {
  const line = ON.config.optOut.email;
  const text = assemble({ channel: 'email', out: GOOD, account: A, sender: SENDER, claims: ON.claims, config: ON.config, date: '2026-11-16' });
  assert.ok(text.endsWith(`${SENDER.address}\n\n${line}`));
  assert.ok(!assemble({ channel: 'letter', out: GOOD, account: A, sender: SENDER, claims: ON.claims, config: ON.config, date: '2026-11-16' }).includes(line));
  assert.ok(!assemble({ channel: 'linkedin_note', out: GOOD, account: A, sender: SENDER, claims: ON.claims, config: ON.config, date: '2026-11-16' }).includes(line));
  const { system, user } = buildDraftPrompt({ account: A, channel: 'email', step: 2, sender: SENDER, facts: FACTS, claims: ON.claims, priorTouches: [], rules: ON });
  assert.ok(!system.includes(line) && !user.includes(line), 'the model never sees it');
  assert.deepEqual(lintEmailTail({ text, sender: SENDER, config: ON.config }), []);
  assert.deepEqual(lintEmailTail({ text: text.replace(line, ''), sender: SENDER, config: ON.config }).map((e) => e.code), ['OPTOUT_MISSING']);
  assert.deepEqual(lintEmailTail({ text: text.replace(SENDER.address, ''), sender: SENDER, config: ON.config }).map((e) => e.code), ['POSTAL_ADDRESS_MISSING']);
  assert.deepEqual(lintEmailTail({ text, sender: SENDER, config: { ...ON.config, optOut: {} } }).map((e) => e.code), ['OPTOUT_NOT_CONFIGURED']);
});

test('approval refuses an email that lacks the opt-out line, and never sends', async () => {
  const dir = await world({ approve: false });
  const rec = draftOf(dir); writeJson(join(dir, DRAFT), { ...rec, text: rec.text.replace(ON.config.optOut.email, '') });
  const ctx = loadContext({ dir, config: ON.config, env: {} });
  const r = approveDraft({ dir, account: A, channel: 'email', step: 2, by: 'Pat Example', ctx, rules: ON, now: NOW });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.code === 'OPTOUT_MISSING'));
});

test('approve records the one recipient checked and a hash of the approved text', async () => {
  const dir = await world();
  const rec = draftOf(dir);
  assert.equal(rec.recipient, 'jordan@acmebank.test');
  assert.equal(rec.textHash, textHash(rec.text));
  assert.match(rec.textHash, /^[0-9a-f]{64}$/);
});

// ---- deletion ----------------------------------------------------------------------------------------------------------------------
test('after a deletion request no copy of the address remains in any draft: not the snapshot, not the send block', async () => {
  for (const stage of ['approved', 'sent', 'unknown']) {
    const dir = await world();
    if (stage === 'sent') await press(dir);
    if (stage === 'unknown') await press(dir, { fetchImpl: fakeFetch(dir, () => ({ status: 502 })) });
    const before = readFileSync(join(dir, DRAFT), 'utf8');
    assert.ok(before.includes('jordan@acmebank.test'), 'the draft holds the address before');
    forgetPerson({ dir, id: 'acme-bank', by: 'Pat Example', reason: 'Asked to be removed.', confirm: A.name, now: NOW, rules: ON });
    const after = readJson(join(dir, DRAFT));
    assert.equal(after.status, 'forgotten');
    for (const k of ['recipient', 'textHash', 'send', 'text', 'sendFailure']) assert.equal(after[k], undefined, `${stage}: ${k}`);
    const all = ['drafts/acme-bank/2-email.json', 'drafts/acme-bank/2-email.md'].map((f) => readFileSync(join(dir, f), 'utf8')).join('\n');
    assert.ok(!/jordan/i.test(all), `${stage}: a name or address remains`);
    // and the forgotten draft can no longer be sent
    assert.equal((await press(dir)).code, 'NOT_APPROVED');
  }
});

// ---- hygiene -----------------------------------------------------------------------------------------------------------------------
test('src/gmailsend.mjs holds no secret and logs nothing; src/mailbox.mjs still names no delivery endpoint', () => {
  const src = readFileSync(join(REPO, 'src', 'gmailsend.mjs'), 'utf8');
  assert.ok(!/console\.|process\.stdout|process\.stderr/.test(src));
  assert.ok(!/client_secret|refresh_token|GMAIL_CLIENT|GMAIL_REFRESH/.test(src));
  const mb = readFileSync(join(REPO, 'src', 'mailbox.mjs'), 'utf8');
  assert.ok(!/\/send\b|\.send\(|drafts\.send|messages\.send/i.test(mb));
});
