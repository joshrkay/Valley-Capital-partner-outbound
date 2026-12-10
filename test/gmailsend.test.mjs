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
import { sendDraft, resolveSend, senderForPrincipal, buildRaw, SEND_URL } from '../src/gmailsend.mjs';
import { sendingEnabled } from '../src/sendgate.mjs';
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
const press = (dir, over = {}) => sendDraft({ client: platform(dir), id: 'acme-bank', step: 2, principal: PAT, rules: ON, getAccessToken: goodToken, fetchImpl: fakeFetch(dir), now: NOW, clock: () => new Date(NOW), env: {}, ...over });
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

// ---- the independent check's four faults, and the hardening --------------------------------------------------------------------------
import { createGmailDraft } from '../src/mailbox.mjs';
import { SEND_TIMEOUT_MS, RESOLVE_MARGIN_MS } from '../src/gmailsend.mjs';
import { existsSync, unlinkSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const held = () => { let release; const gate = new Promise((res) => { release = res; }); return { gate, release }; };
const settleTouches = (dir) => touchesOf(dir).filter((x) => x.type === 'touch').length;
const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const resolveBy = (dir, outcome, now) => resolveSend({ client: platform(dir), draft: { account: 'acme-bank', step: 2 }, outcome, principal: PAT, rules: ON, now, env: {} });

test('FIX 1: the POST has a named timeout, and a send still in progress cannot be settled by hand', async () => {
  assert.ok(Number.isFinite(SEND_TIMEOUT_MS) && SEND_TIMEOUT_MS > 0 && RESOLVE_MARGIN_MS > 0);
  // not_sent while the POST runs: refused, so the second press cannot send a second time
  const dir = await world(); const h = held();
  const f = fakeFetch(dir, async () => { await h.gate; return { status: 200, body: { id: 'm1', threadId: 't1' } }; });
  const first = press(dir, { fetchImpl: f });
  await wait();
  assert.ok(f.calls[0].init.signal instanceof AbortSignal, 'the POST carries a timeout signal');
  const r = await resolveBy(dir, 'not_sent', NOW);
  assert.deepEqual([r.ok, r.code], [false, 'IN_PROGRESS']);
  assert.match(r.reason, /still in progress\. Try again in a minute\./);
  assert.equal((await resolveBy(dir, 'sent', NOW)).code, 'IN_PROGRESS');
  assert.equal((await press(dir, { fetchImpl: f })).code, 'ALREADY_SENDING');
  h.release();
  assert.equal((await first).recorded, true);
  assert.deepEqual([f.calls.length, settleTouches(dir)], [1, 2]);
  // once the window has passed, a stuck "sending" can be settled; and a late finishing POST then records nothing
  const dir2 = await world(); const h2 = held();
  const f2 = fakeFetch(dir2, async () => { await h2.gate; return { status: 200, body: { id: 'm2', threadId: 't2' } }; });
  const slow = press(dir2, { fetchImpl: f2 });
  await wait();
  const later = new Date(NOW.getTime() + SEND_TIMEOUT_MS + RESOLVE_MARGIN_MS + 1000);
  assert.equal((await resolveBy(dir2, 'not_sent', later)).ok, true);
  h2.release();
  const late = await slow;
  assert.deepEqual([late.ok, late.sent, late.recorded, late.code], [true, true, false, 'NOT_RECORDED']);
  assert.equal(settleTouches(dir2), 1, 'the claim was released, so the record step wrote nothing');
  assert.equal(draftOf(dir2).status, 'approved');
  // send_unknown can be settled at once
  const dir3 = await world(); await press(dir3, { fetchImpl: fakeFetch(dir3, () => ({ status: 502 })) });
  assert.equal((await resolveBy(dir3, 'not_sent', NOW)).ok, true);
});

test('FIX 2: when the record step wrote nothing, it says the message went out but was not recorded', async () => {
  const dir = await world();
  const f = fakeFetch(dir, () => { forgetPerson({ dir, id: 'acme-bank', by: 'Pat Example', reason: 'Asked to be removed.', confirm: A.name, now: NOW, rules: ON }); return { status: 200, body: { id: 'm', threadId: 't' } }; });
  const r = await press(dir, { fetchImpl: f });
  assert.deepEqual([r.ok, r.sent, r.recorded, r.code], [true, true, false, 'NOT_RECORDED']);
  assert.match(r.reason, /went out/);
  assert.match(r.reason, /not recorded/);
  assert.equal(settleTouches(dir), 1);
  assert.equal(f.calls.length, 1);
});

test('FIX 3: a draft the command line already put into Gmail cannot also be sent by the engine; the reverse is refused too', async () => {
  const dir = await world();
  const rec = draftOf(dir); writeJson(join(dir, DRAFT), { ...rec, gmail: { draftId: 'r-123', threadId: 'th', createdAt: NOW.toISOString(), createdBy: 'Pat Example', sentAt: null } });
  const f = fakeFetch(dir);
  const r = await press(dir, { fetchImpl: f });
  assert.deepEqual([r.ok, r.code], [false, 'ALREADY_IN_GMAIL']);
  assert.match(r.reason, /already in Gmail as a draft; send it from Gmail/);
  assert.equal(f.calls.length, 0);
  for (const status of ['sending', 'send_unknown', 'sent']) {
    const d = await world(); const r0 = draftOf(d); writeJson(join(d, DRAFT), { ...r0, status });
    let touched = 0;
    const client = new Proxy({}, { get: () => () => { touched++; throw new Error('Gmail must not be called'); } });
    const out = await createGmailDraft({ dir: d, account: A, step: 2, ctx: loadContext({ dir: d, config: ON.config, env: {} }), client, by: 'Pat Example', now: NOW });
    assert.deepEqual([out.ok, out.blocked, touched], [false, 'not_approved', 0], status);
  }
});

test('FIX 4: an email draft records who it was written for; approval refuses if the contact changed, or if there is no record', async () => {
  const dir = await world({ approve: false });
  assert.equal(draftOf(dir).draftedFor, 'jordan@acmebank.test');
  const ctx = () => loadContext({ dir, config: ON.config, env: {} });
  const casey = account({ person: { ...A.person, name: 'Casey Sample', email: 'casey@acmebank.test' } });
  const r = approveDraft({ dir, account: casey, channel: 'email', step: 2, by: 'Pat Example', ctx: ctx(), rules: ON, now: NOW });
  assert.equal(r.ok, false);
  const e = r.errors.find((x) => x.code === 'CONTACT_CHANGED');
  assert.equal(e.message, 'The contact changed after this was drafted. Draft it again.');
  assert.equal(draftOf(dir).status, 'draft');
  const rec = draftOf(dir); const { draftedFor, ...old } = rec;
  writeJson(join(dir, DRAFT), old);
  const m = approveDraft({ dir, account: A, channel: 'email', step: 2, by: 'Pat Example', ctx: ctx(), rules: ON, now: NOW });
  assert.deepEqual([m.ok, m.errors.some((x) => x.code === 'DRAFTED_FOR_MISSING')], [false, true]);
  // a draft approved before this change is refused by the send check too
  const dir2 = await world(); const r2 = draftOf(dir2); const { draftedFor: gone, ...o2 } = r2; writeJson(join(dir2, DRAFT), o2);
  assert.equal((await press(dir2)).code, 'DRAFTED_FOR_MISSING');
  // and a deletion request leaves no copy of the new field
  const dir3 = await world({ approve: false });
  assert.ok(readFileSync(join(dir3, DRAFT), 'utf8').includes('jordan@acmebank.test'));
  forgetPerson({ dir: dir3, id: 'acme-bank', by: 'Pat Example', reason: 'Asked to be removed.', confirm: A.name, now: NOW, rules: ON });
  assert.equal(draftOf(dir3).draftedFor, undefined);
  assert.ok(!/jordan/i.test(readFileSync(join(dir3, DRAFT), 'utf8')));
});

test('item 5: the claim writes an empty suppression list when there is none, so a first entry landing mid-claim makes it lose', async () => {
  const dir = await world(); const f = fakeFetch(dir);
  unlinkSync(join(dir, 'suppression.json'));
  const p = platform(dir, { onFlush: (plan, api) => { if (plan.docs.some((d) => d.path === DRAFT.replace(/\\/g, '/'))) api.bump('suppression.json'); } });   // someone creates it first
  const r = await press(dir, { client: p, fetchImpl: f });
  assert.equal(r.code, 'CLAIM_LOST');
  assert.equal(f.calls.length, 0);
  const ok = await press(dir, { fetchImpl: f });
  assert.equal(ok.sent, true);
  assert.deepEqual(readJson(join(dir, 'suppression.json')), { entries: [] });
  // the migration's rule the claim relies on: a write of a path that was absent at load is an insert, and a unique violation is a conflict
  const sql = readFileSync(join(REPO, 'supabase', 'migrations', '20261113180000_platform_foundation.sql'), 'utf8');
  assert.match(sql, /'baseVersion'\)::bigint, 0\) = 0 then\s+begin\s+insert into documents[\s\S]*?exception when unique_violation then\s+raise exception 'Conflict: % was created by someone else[\s\S]*?errcode = '40001'/);
});

test('item 6: a blank subject or an invisible formatting character in the subject is refused with a plain reason', async () => {
  for (const subject of ['   ', 'Hello​there', 'Hi ‮evil', 'Hi⁠x', '﻿Hi']) {
    const dir = await world(); const f = fakeFetch(dir);
    const rec = draftOf(dir); const text = rec.text.replace(/^Subject: [^\n]*/, `Subject: ${subject}`);
    writeJson(join(dir, DRAFT), { ...rec, text, textHash: textHash(text) });
    const r = await press(dir, { fetchImpl: f });
    assert.deepEqual([r.code, f.calls.length], ['SUBJECT_INVALID', 0], JSON.stringify(subject));
    assert.match(r.reason, /blank|invisible/);
  }
  assert.throws(() => buildRaw({ from: 'pat@example.test', to: 'jordan@acmebank.test', text: 'Subject:  \n\nbody' }), /subject/i);
});

test('item 7: the opt-out sentence must appear exactly once and be the last non-empty line', () => {
  const line = ON.config.optOut.email;
  const base = assemble({ channel: 'email', out: GOOD, account: A, sender: SENDER, claims: ON.claims, config: ON.config, date: '2026-11-16' });
  const codes = (t) => lintEmailTail({ text: t, sender: SENDER, config: ON.config }).map((e) => e.code);
  assert.deepEqual(codes(base), []);
  assert.deepEqual(codes(`${base}\n\n`), [], 'trailing blank lines are fine');
  assert.deepEqual(codes(`${base}\n\nPS. a late thought.`), ['OPTOUT_MISPLACED']);
  assert.deepEqual(codes(`${line}\n\n${base}`), ['OPTOUT_MISPLACED'], 'twice');
  assert.deepEqual(codes(base.replace(`\n\n${line}`, `\n\n${line} Thanks.`)), ['OPTOUT_MISPLACED']);
  assert.deepEqual(codes(base.replace(SENDER.address, `${SENDER.address}\n\n${line}`)), ['OPTOUT_MISPLACED']);
});

test('item 9: neither the worker nor the command line imports the send module, directly or through anything they import', () => {
  const seen = new Set(); const hits = [];
  const walk = (file) => {
    if (seen.has(file) || !existsSync(file)) return; seen.add(file);
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const target = resolve(dirname(file), m[1]);
      if (target.endsWith('gmailsend.mjs')) hits.push(file);
      if (target.endsWith('.mjs') || target.endsWith('.js')) walk(target);
    }
  };
  for (const entry of ['cli.mjs', join('src', 'platform', 'worker.mjs')]) { assert.ok(existsSync(join(REPO, entry)), entry); walk(join(REPO, entry)); }
  assert.ok(seen.size > 10, 'the walk reached the engine');
  assert.deepEqual(hits, []);
});

// ---- round 3: the deadline is stamped when the claim is built, not when the button was pressed ---------------------------------------------
import { MAX_SEND_TIMEOUT_MS, MIN_POST_WINDOW_MS } from '../src/gmailsend.mjs';
import { lintDraft } from '../src/lint.mjs';

test('ROUND 3 (1): a slow token cannot make the in-progress window end before the POST does', async () => {
  const dir = await world(); const h = held();
  let t = NOW.getTime(); const clock = () => new Date(t);
  const slowToken = async () => { t += 45000; return goodToken(); };            // the token arrives 45 s after the press
  const f = fakeFetch(dir, async () => { await h.gate; return { status: 200, body: { id: 'm', threadId: 't' } }; });
  const first = press(dir, { fetchImpl: f, getAccessToken: slowToken, clock });
  await wait();
  const rec = draftOf(dir);
  assert.equal(Date.parse(rec.send.deadline), NOW.getTime() + 45000 + SEND_TIMEOUT_MS, 'the deadline is stamped after the token is in hand');
  const at61 = new Date(NOW.getTime() + 61000);
  const r = await resolveBy(dir, 'not_sent', at61);
  assert.deepEqual([r.ok, r.code], [false, 'IN_PROGRESS']);
  assert.equal((await press(dir, { fetchImpl: f, clock })).code, 'ALREADY_SENDING');
  assert.equal(f.calls.length, 1);
  h.release(); await first;
  assert.equal(f.calls.length, 1);
});

test('ROUND 3 (1): a caller\'s longer timeout is honored up to the maximum, and settling waits for it', async () => {
  const dir = await world(); const h = held();
  const clock = () => new Date(NOW);
  const f = fakeFetch(dir, async () => { await h.gate; return { status: 200, body: { id: 'm', threadId: 't' } }; });
  const first = press(dir, { fetchImpl: f, clock, timeoutMs: 50000 });
  await wait();
  assert.equal(Date.parse(draftOf(dir).send.deadline), NOW.getTime() + 50000);
  assert.equal((await resolveBy(dir, 'not_sent', new Date(NOW.getTime() + 61000))).code, 'IN_PROGRESS');
  assert.equal((await resolveBy(dir, 'not_sent', new Date(NOW.getTime() + 50000 + RESOLVE_MARGIN_MS + 1000))).ok, true);
  h.release(); await first;
  // above the maximum, the timeout is capped
  const dir2 = await world(); const h2 = held();
  const f2 = fakeFetch(dir2, async () => { await h2.gate; return { status: 200, body: {} }; });
  const p2 = press(dir2, { fetchImpl: f2, clock, timeoutMs: 600000 });
  await wait();
  assert.equal(Date.parse(draftOf(dir2).send.deadline), NOW.getTime() + MAX_SEND_TIMEOUT_MS);
  assert.equal(MAX_SEND_TIMEOUT_MS, 60000);
  h2.release(); await p2;
});

test('ROUND 3 (1): a claim that commits too late posts nothing and leaves the draft approved', async () => {
  const dir = await world(); const f = fakeFetch(dir);
  let t = NOW.getTime(); const clock = () => new Date(t);
  // the claim commits, then the clock jumps so that less than the minimum window is left
  const p = platform(dir);
  const orig = p.unitOfWork.bind(p); let units = 0;
  p.unitOfWork = async (...args) => { const r = await orig(...args); if (++units === 1) t += SEND_TIMEOUT_MS - MIN_POST_WINDOW_MS + 1000; return r; };
  const r = await press(dir, { client: p, fetchImpl: f, clock });
  assert.deepEqual([r.ok, r.code, r.released], [false, 'TOO_SLOW', true]);
  assert.equal(r.reason, 'Sending took too long to start. Press Send again.');
  assert.equal(f.calls.length, 0);
  assert.equal(draftOf(dir).status, 'approved');
  assert.equal(draftOf(dir).send, undefined);
  assert.ok(MIN_POST_WINDOW_MS === 5000);
});

test('ROUND 3 (1): a deadline that is missing, malformed or far in the future can be settled at once; a normal send still works', async () => {
  for (const deadline of [undefined, 'not a date', new Date(NOW.getTime() + MAX_SEND_TIMEOUT_MS + RESOLVE_MARGIN_MS + 60000).toISOString()]) {
    const dir = await world(); const rec = draftOf(dir);
    writeJson(join(dir, DRAFT), { ...rec, status: 'sending', send: { state: 'sending', by: 'Pat Example', at: NOW.toISOString(), claimId: 'c1', ...(deadline === undefined ? {} : { deadline }) } });
    assert.equal((await resolveBy(dir, 'not_sent', NOW)).ok, true, String(deadline));
    assert.equal(draftOf(dir).status, 'approved');
  }
  const dir = await world(); const rec = draftOf(dir);
  writeJson(join(dir, DRAFT), { ...rec, status: 'sending', send: { state: 'sending', by: 'Pat Example', at: NOW.toISOString(), claimId: 'c1', deadline: new Date(NOW.getTime() + 20000).toISOString() } });
  assert.equal((await resolveBy(dir, 'not_sent', NOW)).code, 'IN_PROGRESS');
  const d2 = await world();
  const ok = await press(d2, { fetchImpl: fakeFetch(d2), clock: () => new Date(NOW) });
  assert.deepEqual([ok.sent, ok.recorded], [true, true]);
  assert.equal(draftOf(d2).send.state, 'sent');
});

test('ROUND 3 (2): a draft with no record of who it was written for gets its own refusal, not "contact changed"', async () => {
  const dir = await world(); const rec = draftOf(dir); const { draftedFor, ...old } = rec;
  writeJson(join(dir, DRAFT), old);
  const r = await press(dir);
  assert.deepEqual([r.code, r.reason], ['DRAFTED_FOR_MISSING', 'This draft does not record who it was written for. Draft it again.']);
});

test('ROUND 3 (3): the model-written body may not talk about opting out; only the fixed sentence does', () => {
  const lintBody = (body, channel = 'email') => lintDraft({ channel, audience: 'bank', sector: 'hospitality', recipient: { name: A.person.name, title: A.person.title, institution: A.name, aliases: A.aliases }, sender: SENDER, facts: FACTS.filter((f) => f.use === 'draft'), contextFacts: [], claims: ON.claims, rules: ON, pages: ON.pages, subject: GOOD.subject, body, personalization: [P1] }).errors.map((e) => e.code);
  assert.ok(!lintBody(BODY).includes('OPTOUT_IN_BODY'));
  for (const phrase of ['You can unsubscribe at any time.', 'Please opt out if you like.', 'Use our opt-out link.', 'Tell us to stop receiving this.', 'UNSUBSCRIBE here.']) {
    assert.ok(lintBody(`${BODY} ${phrase}`).includes('OPTOUT_IN_BODY'), phrase);
  }
});

// ---- phase B2 carry-over: a release write that fails is reported as such -----------------------------------------------------------------
// A platform stand-in whose release (the unit of work after the claim) always fails.
const failingRelease = (dir) => {
  const p = platform(dir); const orig = p.unitOfWork.bind(p); let units = 0;
  p.unitOfWork = async (...args) => { if (++units > 1) throw new Error('write failed'); return orig(...args); };
  return p;
};

test('B2 carry-over: Gmail refuses (4xx) and the release write fails: released is false, with its own code, and the draft still shows "sending"', async () => {
  const dir = await world(); const f = fakeFetch(dir, () => ({ status: 403, body: {} }));
  const r = await press(dir, { client: failingRelease(dir), fetchImpl: f });
  assert.deepEqual([r.ok, r.code, r.released, r.cause], [false, 'RELEASE_FAILED', false, 'GMAIL_403']);
  assert.match(r.reason, /still shows "sending"/);
  assert.equal(draftOf(dir).status, 'sending');
  assert.equal(f.calls.length, 1, 'never posted twice');
  // it can be settled once the wait has passed
  const later = new Date(NOW.getTime() + SEND_TIMEOUT_MS + RESOLVE_MARGIN_MS + 1000);
  assert.equal((await resolveSend({ client: platform(dir), draft: { account: 'acme-bank', step: 2 }, outcome: 'not_sent', principal: PAT, rules: ON, now: later, env: {} })).ok, true);
  assert.equal(draftOf(dir).status, 'approved');
});

test('B2 carry-over: too slow to post and the release write fails: released is false, with its own code', async () => {
  const dir = await world(); const f = fakeFetch(dir);
  let t = NOW.getTime(); const clock = () => new Date(t);
  const p = failingRelease(dir); const orig = p.unitOfWork.bind(p); let units = 0;
  p.unitOfWork = async (...args) => { units++; const r = await orig(...args); if (units === 1) t += SEND_TIMEOUT_MS - MIN_POST_WINDOW_MS + 1000; return r; };
  const r = await press(dir, { client: p, fetchImpl: f, clock });
  assert.deepEqual([r.ok, r.code, r.released, r.cause], [false, 'RELEASE_FAILED', false, 'TOO_SLOW']);
  assert.equal(f.calls.length, 0);
  assert.equal(draftOf(dir).status, 'sending');
});

// ---- phase B2: the platform kills the function in the middle of a send ----------------------------------------------------------------
test('B2: a function killed after the claim leaves "sending"; Settle refuses until the deadline and margin pass, then resolves it either way', async () => {
  for (const outcome of ['not_sent', 'sent']) {
    const dir = await world(); const h = held();
    const f = fakeFetch(dir, async () => { await h.gate; return { status: 200, body: {} }; });
    const pending = press(dir, { fetchImpl: f });          // never answers: the process is gone
    await wait();
    assert.equal(draftOf(dir).status, 'sending');
    const settle = (now) => resolveSend({ client: platform(dir), draft: { account: 'acme-bank', step: 2 }, outcome, principal: PAT, rules: ON, now, env: {} });
    assert.equal((await settle(new Date(NOW.getTime() + 1000))).code, 'IN_PROGRESS');
    const r = await settle(new Date(NOW.getTime() + SEND_TIMEOUT_MS + RESOLVE_MARGIN_MS + 1000));
    assert.equal(r.ok, true, outcome);
    assert.equal(draftOf(dir).status, outcome === 'sent' ? 'sent' : 'approved');
    h.release(); await pending.catch(() => {});
  }
});

test('sendDecision is the decision the send gate makes: with sending on, the kill switch from config, from OUTBOUND_KILL and from a KILL file all refuse, and unset it sends', async () => {
  const { sendDecision } = await import('../src/sendgate.mjs');
  const dir = await world();
  const f = fakeFetch(dir);
  const cases = [
    [{ rules: ON, env: {} }, { config: ON.config, env: {} }, null],
    [{ rules: { ...ON, config: { ...ON.config, killSwitch: true } }, env: {} }, { config: { ...ON.config, killSwitch: true }, env: {} }, 'KILL_SWITCH'],
    [{ rules: ON, env: { OUTBOUND_KILL: '1' } }, { config: ON.config, env: { OUTBOUND_KILL: '1' } }, 'KILL_SWITCH'],
  ];
  for (const [press_, decide, code] of cases) {
    const d = sendDecision(decide);
    assert.equal(d.code, code);
    if (code) {
      const r = await press(dir, { ...press_, fetchImpl: f });
      assert.equal(r.code, d.code, 'the engine refuses with the code the decision names');
    }
  }
  assert.equal(f.calls.length, 0);
  assert.equal(draftOf(dir).status, 'approved');
});

// ---- round 5: the decision lives in src/sendgate.mjs, a module that cannot send ---------------------------------------------------------
test('src/sendgate.mjs imports nothing that can send or reach the network: no gmailsend, nothing under src/sources/, no fetch, no token, no Gmail', () => {
  const text = readFileSync(join(REPO, 'src', 'sendgate.mjs'), 'utf8');
  const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
  assert.deepEqual([...code.matchAll(/\bimport\b[^;\n]*/g)].map((m) => m[0]), [], 'it has no import statement at all');
  assert.doesNotMatch(code, /\brequire\s*\(|\bimport\s*\(|getBuiltinModule/, 'and no dynamic way in');
  assert.doesNotMatch(code, /\bfrom\s*['"]/, 'and no re-export or other `from` clause');
  assert.doesNotMatch(code, /\bexport\s*(?:\*|\{[^}]*\}\s*from)/, 'and no export-from');
  assert.doesNotMatch(code, /gmailsend|sources\/|mailbox|oauth|token|googleapis|\bfetch\b|node:https?|node:net/i);
  // The send module takes its two functions from it (one copy of the logic).
  const sender = readFileSync(join(REPO, 'src', 'gmailsend.mjs'), 'utf8');
  assert.match(sender, /import \{ sendingEnabled, sendDecision \} from '\.\/sendgate\.mjs'/);
  assert.doesNotMatch(sender, /export (?:const|function) (?:sendingEnabled|sendDecision)\b/);
});

test('the decision: sending off wins over the kill switch (the order is pinned); any truthy killSwitch counts as on; only OUTBOUND_KILL=1 counts; the result shape is fixed', async () => {
  const { sendDecision } = await import('../src/sendgate.mjs');
  const on = { sending: { enabled: true } };
  const off = { sending: { enabled: false } };
  assert.deepEqual(Object.keys(sendDecision({ config: on, env: {} })).sort(), ['allowed', 'code', 'kill', 'killed', 'on']);
  assert.deepEqual(sendDecision({ config: on, env: {} }), { on: true, killed: false, kill: { config: false, file: false, env: false }, allowed: true, code: null });
  // Off and killed: the code is SENDING_OFF, whichever kill source is on.
  for (const d of [{ config: { ...off, killSwitch: true }, env: {} }, { config: off, killFile: true, env: {} }, { config: off, env: { OUTBOUND_KILL: '1' } }]) {
    const r = sendDecision(d);
    assert.deepEqual([r.on, r.killed, r.allowed, r.code], [false, true, false, 'SENDING_OFF']);
  }
  // Any truthy killSwitch is a kill switch.
  for (const v of ['yes', 1, 'true', {}, [], 'false']) { const r = sendDecision({ config: { ...on, killSwitch: v }, env: {} }); assert.deepEqual([r.killed, r.code], [true, 'KILL_SWITCH'], String(v)); }
  for (const v of [false, 0, '', null, undefined]) assert.equal(sendDecision({ config: { ...on, killSwitch: v }, env: {} }).allowed, true, String(v));
  for (const v of ['0', 'true', ' 1', 'yes', '']) assert.equal(sendDecision({ config: on, env: { OUTBOUND_KILL: v } }).allowed, true, `OUTBOUND_KILL=${JSON.stringify(v)} is not the switch`);
  assert.equal(sendDecision({ config: on, env: { OUTBOUND_KILL: '1' } }).code, 'KILL_SWITCH');
});

test('the engine agrees with the decision: killSwitch "yes" refuses with KILL_SWITCH; with sending off and the kill switch on it refuses with SENDING_OFF; neither reaches the network', async () => {
  const dir = await world();
  const f = fakeFetch(dir);
  const yes = await press(dir, { rules: { ...ON, config: { ...ON.config, killSwitch: 'yes' } }, fetchImpl: f });
  assert.equal(yes.code, 'KILL_SWITCH');
  const offAndKilled = await press(dir, { rules: { ...ON, config: { ...ON.config, sending: { ...ON.config.sending, enabled: false }, killSwitch: true } }, env: { OUTBOUND_KILL: '1' }, fetchImpl: f });
  assert.equal(offAndKilled.code, 'SENDING_OFF');
  assert.equal(f.calls.length, 0);
  assert.equal(draftOf(dir).status, 'approved');
});

test('a KILL file in the data folder refuses with KILL_SWITCH through the real sendDraft, with sending on, and Google is never called', async () => {
  const dir = await world();
  const f = fakeFetch(dir);
  put(dir, 'KILL', 'stop');
  const r = await press(dir, { fetchImpl: f });
  assert.equal(r.code, 'KILL_SWITCH');
  assert.equal(f.calls.length, 0);
  assert.equal(draftOf(dir).status, 'approved');
});
