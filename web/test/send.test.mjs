// Phase B2: the Send and Settle buttons, their words, the rules the web code must keep, and the page's limits. Invented names and
// example addresses only. No network: the engine's send and settle are stubs here (test/gmailsend.test.mjs tests the real ones).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeDir, put, SENDER } from '../../test/kit.mjs';
import { draftRef, sendWords, settleWords, sendButtonState, SWITCHED_OFF, CONFIRM_SENTENCE, STUCK } from '../lib/send-view.mjs';
import { listSendable, sendNow, settleNow } from '../lib/send-ops.mjs';

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(WEB, '..');
const src = (p) => readFileSync(p, 'utf8');
const walk = (d, out = []) => {
  for (const n of readdirSync(d)) {
    if (['node_modules', '.next'].includes(n)) continue;
    const p = join(d, n);
    statSync(p).isDirectory() ? walk(p, out) : /\.(mjs|js|jsx|json)$/.test(n) && out.push(p);
  }
  return out;
};
const WEB_FILES = walk(WEB).filter((f) => !/package(-lock)?\.json$/.test(f));
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
// The word is built from pieces so this file does not contain it as a token itself.
const CLOCK = ['cl', 'ock'].join('');

// ---- carry-over a: the web code never passes a clock --------------------------------------------------------------------------------------
test('no file under web/ passes a time source to the send engine: none that names sendDraft, resolveSend or the engine\'s send module holds the word at all (outside comments)', () => {
  const names = /sendDraft|resolveSend|gmailsend|sendNow|settleNow/;
  const word = new RegExp(`\\b${CLOCK}\\b`);
  const naming = WEB_FILES.filter((f) => names.test(src(f)));
  assert.ok(naming.length >= 4, `the scan found the send code (${naming.length} files)`);
  assert.ok(naming.some((f) => f.endsWith('send-ops.mjs')) && naming.some((f) => f.endsWith('send-actions.js')) && naming.some((f) => f.endsWith('send.test.mjs')), 'it includes the tests and the actions');
  const hits = naming.filter((f) => word.test(stripComments(src(f)))).map((f) => relative(WEB, f));
  assert.deepEqual(hits, []);
  // and no call passes any of the engine's other timing or network overrides
  for (const f of naming.filter((x) => !/\.test\.mjs$/.test(x))) assert.doesNotMatch(stripComments(src(f)), /\btimeoutMs\b/, relative(WEB, f));
});

test('the scan itself works: a file that passes the word to sendDraft is caught', () => {
  const bad = `await sendDraft({ client, id, step, principal, rules, ${CLOCK}: () => new Date() });`;
  assert.match(stripComments(bad), new RegExp(`\\b${CLOCK}\\b`));
  assert.doesNotMatch(stripComments(`// the engine uses its own ${CLOCK}\nawait sendDraft({ client });`), new RegExp(`\\b${CLOCK}\\b`));
});

test('sendNow and settleNow hand the engine ids and the principal, and nothing that moves its time or network', async () => {
  const seen = [];
  const principal = { email: 'pat@example.com', name: 'Pat Example', active: true, extra: 'x' };
  const rules = { config: { sending: { enabled: false } } };
  const getAccessToken = async () => ({});
  await sendNow({ client: 'C', principal, id: 'acme-bank', step: 2, getAccessToken, deps: { rules, sendDraft: async (a) => { seen.push(a); return { ok: false, code: 'SENDING_OFF' }; } } });
  await settleNow({ client: 'C', principal, id: 'acme-bank', step: 2, outcome: 'sent', deps: { rules, resolveSend: async (a) => { seen.push(a); return { ok: true }; } } });
  assert.deepEqual(Object.keys(seen[0]).sort(), ['client', 'getAccessToken', 'id', 'principal', 'rules', 'step']);
  assert.deepEqual(Object.keys(seen[1]).sort(), ['client', 'draft', 'outcome', 'principal', 'rules']);
  assert.deepEqual(seen[0].principal, { email: 'pat@example.com', name: 'Pat Example' });
  assert.deepEqual(seen[1].draft, { account: 'acme-bank', step: 2 });
});

// ---- the words ---------------------------------------------------------------------------------------------------------------------------
test('every code the engine can answer has plain words, with no code name, address or jargon', () => {
  const codes = [...new Set([...src(join(REPO, 'src', 'gmailsend.mjs')).matchAll(/refuse\('([A-Z_]+)'/g)].map((m) => m[1]))];
  assert.ok(codes.length >= 25);
  for (const code of codes) {
    const w = sendWords({ ok: false, code }); const s = settleWords({ ok: false, code }, 'sent');
    assert.ok(!/unexpected/.test(w.text) || !/unexpected/.test(s.text), `${code} has words`);
    for (const t of [w.text, s.text].filter((x) => !/unexpected/.test(x))) {
      assert.doesNotMatch(t, /[A-Z]{3,}_[A-Z]{2,}|@|senders\.json|config\.json|\bcode\b|guard record/, `${code}: ${t}`);
      assert.match(t, /^[A-Z]/); assert.match(t, /[.]$/);
    }
  }
  assert.equal(sendWords({ ok: false, code: 'NO_CONNECTION' }).text, 'Your Gmail connection is missing or no longer valid. Connect again on the Mail page.');
});

test('the outcomes: sent, sent but not recorded, unknown, refused and released, release failed, settle', () => {
  assert.deepEqual(sendWords({ ok: true, sent: true, recorded: true, messageId: 'm1' }).kind, 'ok');
  assert.match(sendWords({ ok: true, sent: true, recorded: true }).text, /^Sent\./);
  const lost = sendWords({ ok: true, sent: true, recorded: false, code: 'RECORD_FAILED', messageId: 'm1' });
  assert.equal(lost.kind, 'error'); assert.match(lost.text, /WAS sent.*Do not press Send again/);
  assert.ok(!lost.text.includes('m1'), 'no message id');
  const unk = sendWords({ ok: false, code: 'NO_ANSWER', unknown: true });
  assert.match(unk.text, /not known whether the email went out.*Sent folder/);
  assert.match(sendWords({ ok: false, code: 'GMAIL_403', released: true }).text, /nothing went out.*press Send again/i);
  assert.match(sendWords({ ok: false, code: 'TOO_SLOW', released: true }).text, /took too long to start.*Press Send again/);
  assert.match(sendWords({ ok: false, code: 'RELEASE_FAILED', released: false, cause: 'GMAIL_403' }).text, /still shows as being sent.*not sent/);
  assert.match(settleWords({ ok: false, code: 'IN_PROGRESS' }, 'sent').text, /still be running.*Wait a minute/);
  assert.match(settleWords({ ok: true }, 'sent').text, /Marked as sent/);
  assert.match(settleWords({ ok: true }, 'not_sent').text, /Marked as not sent/);
  assert.equal(sendWords(undefined).kind, 'error');
  assert.match(CONFIRM_SENTENCE, /sends one real email now/);
  assert.match(STUCK.send_unknown, /Sent folder/); assert.match(STUCK.sending, /Sent folder/);
});

test('the Send button is enabled only when sending is switched on (the boolean true) and Gmail is connected; otherwise disabled with the reason', () => {
  assert.deepEqual(sendButtonState({ sendingOn: false, connection: 'CONNECTED' }), { disabled: true, note: 'Sending is switched off' });
  assert.equal(SWITCHED_OFF, 'Sending is switched off');
  for (const on of ['true', 1, undefined, null, 'yes']) assert.equal(sendButtonState({ sendingOn: on, connection: 'CONNECTED' }).disabled, true, String(on));
  for (const c of ['NOT_SET_UP', 'NOT_CONNECTED', 'REVOKED', 'UNREACHABLE', undefined]) { const s = sendButtonState({ sendingOn: true, connection: c }); assert.equal(s.disabled, true, String(c)); assert.match(s.note, /Mail page/); }
  assert.deepEqual(sendButtonState({ sendingOn: true, connection: 'CONNECTED' }), { disabled: false, note: '' });
});

test('actions take ids only, validated before anything runs: a bad id or step is refused', () => {
  const fd = (o) => ({ get: (k) => o[k] ?? null });
  assert.deepEqual(draftRef(fd({ id: 'acme-bank', step: '2' })), { id: 'acme-bank', step: 2 });
  for (const bad of [{ id: '../x', step: '2' }, { id: 'Acme', step: '2' }, { id: 'acme-bank', step: '0' }, { id: 'acme-bank', step: '2x' }, { id: 'acme-bank', step: '100' }, { id: '', step: '2' }, { id: 'a'.repeat(65), step: '1' }, {}]) assert.equal(draftRef(fd(bad)), null, JSON.stringify(bad));
});

// ---- the list ------------------------------------------------------------------------------------------------------------------------------
test('the send list holds only the principal\'s own email drafts that are approved or unsettled, and shows what the Approvals list shows and no address', async () => {
  const dir = makeDir();
  const SECOND = { ...SENDER, id: 'sam', name: 'Sam Example', mailbox: 'sam@example.test' };
  put(dir, 'senders.json', { senders: [SENDER, SECOND] });
  put(dir, 'accounts/acme-bank.json', { id: 'acme-bank', name: 'Acme Community Bank', person: { name: 'Jordan Sample', email: 'jordan@acmebank.example.com' } });
  put(dir, 'accounts/zed-bank.json', { id: 'zed-bank', name: 'Zed Bank', person: { name: 'Alex Sample', email: 'alex@zedbank.example.com' } });
  const d = (o) => ({ channel: 'email', step: 2, sender: 'pat', status: 'approved', subject: 'Hello', text: 'Subject: Hello\n\nBody text.', recipient: 'jordan@acmebank.example.com', approvedAt: '2026-12-01T00:00:00Z', ...o });
  put(dir, 'drafts/acme-bank/2-email.json', d());
  put(dir, 'drafts/acme-bank/3-email.json', d({ step: 3, status: 'send_unknown' }));
  put(dir, 'drafts/acme-bank/4-email.json', d({ step: 4, status: 'sent' }));
  put(dir, 'drafts/acme-bank/5-email.json', d({ step: 5, status: 'draft' }));
  put(dir, 'drafts/acme-bank/6-letter.json', d({ step: 6, channel: 'letter' }));
  put(dir, 'drafts/zed-bank/2-email.json', d({ sender: 'sam', recipient: 'alex@zedbank.example.com' }));
  const client = { unitOfWork: async (loads, fn) => ({ result: fn(dir) }) };
  const mine = await listSendable(client, { email: 'Pat@Example.test', name: 'Pat Example' });
  assert.equal(mine.noSender, false);
  assert.deepEqual(mine.items.map((i) => [i.account, i.step, i.status]).sort(), [['acme-bank', 2, 'approved'], ['acme-bank', 3, 'send_unknown']]);
  assert.deepEqual(Object.keys(mine.items[0]).sort(), ['account', 'accountName', 'approvedAt', 'person', 'status', 'step', 'subject', 'text']);
  assert.equal(mine.items[0].person, 'Jordan Sample');
  assert.ok(!JSON.stringify(mine).includes('@acmebank') && !JSON.stringify(mine).includes('recipient'), 'no address');
  const sam = await listSendable(client, { email: 'sam@example.test' });
  assert.deepEqual(sam.items.map((i) => i.account), ['zed-bank']);
  assert.deepEqual(await listSendable(client, { email: 'nobody@example.test' }), { noSender: true, items: [] });
});

// ---- the pages and their limits ----------------------------------------------------------------------------------------------------------------
test('the actions are server actions that each start with requirePrincipal; sending needs the confirming field; none builds a message from an address', () => {
  const s = src(join(WEB, 'app/drafts/send-actions.js'));
  assert.match(s, /^'use server';/m);
  for (const fn of ['askSendAction', 'sendAction', 'settleAction']) assert.match(s, new RegExp(`export async function ${fn}\\(fd\\)`));
  assert.equal((stripComments(s).match(/requirePrincipal\(\)/g) ?? []).length, 1, 'through the one guarded() helper');
  assert.equal((s.match(/await guarded\(fd\)/g) ?? []).length, 3, 'every action uses it');
  assert.match(s, /fd\.get\('confirm'\) !== 'yes'/);
  assert.doesNotMatch(stripComments(s), /recipient|subject|\.email\b/, 'a flash never takes an address, subject or body');
  const m = src(join(WEB, 'app/mail/actions.js'));
  assert.match(m, /^'use server';/m);
  assert.equal((stripComments(m).match(/await requirePrincipal\(\)/g) ?? []).length, 2);
});

test('the callback redirects only to fixed in-app paths with a relative Location; nothing in the mail code reads the Host header', () => {
  const files = ['app/mail/google/callback/route.js', 'app/mail/actions.js', 'app/mail/page.jsx', 'lib/mailconn.mjs', 'lib/mailconf.mjs', 'lib/google.mjs'];
  for (const f of files) assert.doesNotMatch(stripComments(src(join(WEB, f))), /\bhost\b|x-forwarded|headers\(|\.origin|NextResponse\.redirect|request\.url\.(host|origin)/i, f);
  const route = src(join(WEB, 'app/mail/google/callback/route.js'));
  assert.deepEqual([...route.matchAll(/Location: '([^']*)'/g)].map((m) => m[1]).sort(), ['/login', '/mail']);
  assert.match(route, /export async function GET/);
  assert.doesNotMatch(route, /export async function (POST|PUT|DELETE|PATCH)/);
});

test('the limits: the pages that run the actions set maxDuration to 60 (valid on every plan), and the send fits it', () => {
  for (const f of ['app/drafts/page.jsx', 'app/mail/page.jsx', 'app/mail/google/callback/route.js']) assert.match(src(join(WEB, f)), /^export const maxDuration = 60;$/m, f);
  // 8 s per Google call (refresh, in the claim) + the claim + a post of at most 30 s + the record: the engine's own caps.
  const send = src(join(REPO, 'src', 'gmailsend.mjs'));
  assert.match(send, /export const SEND_TIMEOUT_MS = 30000;/);
  assert.match(src(join(WEB, 'lib/google.mjs')), /export const GOOGLE_TIMEOUT_MS = 8000;/);
  assert.ok(8000 + 30000 + 5000 < 60000);
});

test('no page may be shown inside another site\'s frame: both headers, on every path', async () => {
  const cfg = (await import('../next.config.mjs')).default;
  const rules = await cfg.headers();
  const all = rules.find((r) => r.source === '/:path*');
  assert.ok(all, 'a rule for every path');
  const h = Object.fromEntries(all.headers.map((x) => [x.key, x.value]));
  assert.equal(h['X-Frame-Options'], 'DENY');
  assert.match(h['Content-Security-Policy'], /frame-ancestors 'none'/);
  assert.match(src(join(WEB, 'proxy.js')), /matcher: \['\/\(\(\?!_next\/static\|_next\/image\|favicon\.ico\|robots\.txt\)\.\*\)'\]/, 'the proxy covers every page, so the callback needs a sign-in');
  assert.ok(!/OPEN = \[[^\]]*mail/.test(src(join(WEB, 'proxy.js'))), 'the Mail pages are not open');
});

test('the engine\'s send module is imported by the web app only, never by the command line or the worker', () => {
  for (const f of ['cli.mjs', 'src/platform/worker.mjs']) assert.doesNotMatch(src(join(REPO, f)), /gmailsend/, f);
  assert.equal(JSON.parse(src(join(REPO, 'config.json'))).sending.enabled, false, 'sending ships off');
});

test('no secret, key or real address ships in the new files', () => {
  // (this file holds the patterns themselves, so it is the one file not scanned)
  const files = [...WEB_FILES.filter((f) => /\/(mail[^/]*|send-[^/]*|google\.mjs)$|\/app\/mail\//.test(f) && !f.endsWith('send.test.mjs')), join(REPO, 'supabase/migrations/20261211120000_mail_connections.sql')];
  assert.ok(files.length >= 8);
  for (const f of files) {
    const s = src(f);
    assert.doesNotMatch(s, /GOCSPX-|ya29\.|AIza[0-9A-Za-z_-]{20}|1\/\/0[0-9A-Za-z_-]{20}|-----BEGIN|sk-[A-Za-z0-9]{20}|[A-Za-z0-9+/]{43}=(?![A-Za-z0-9])/, relative(REPO, f));
    for (const m of s.matchAll(/[\w.+-]+@([\w-]+\.)+[a-z]{2,}/gi)) assert.match(m[0], /@([\w-]+\.)*example\.(com|test)$/i, `${relative(REPO, f)}: ${m[0]}`);
  }
});

// ---- review fixes: the status line and the approve flash tell the truth about the switch ----------------------------------------------------
import { sendingLine } from '../lib/status-view.mjs';
import { approvedWords } from '../lib/send-view.mjs';

test('the status line is true in every combination of the sending switch and the kill switch', () => {
  const none = { config: false, document: false };
  assert.equal(sendingLine(none, false).text, 'Sending is switched off.');
  assert.equal(sendingLine(none, undefined).text, 'Sending is switched off.', 'only the boolean true is on');
  assert.equal(sendingLine(none, 'true').text, 'Sending is switched off.');
  assert.equal(sendingLine({ config: true, document: false }, false).text, 'Sending is switched off.', 'off wins; the kill switch is mentioned');
  assert.match(sendingLine({ config: true, document: true }, false).detail, /kill switch is also on \(the setting in config\.json and the KILL document\)/);
  const killed = sendingLine({ config: false, document: true }, true);
  assert.deepEqual([killed.paused, killed.text], [true, 'Sending is paused.']);
  assert.match(killed.detail, /the KILL document/);
  const allowed = sendingLine(none, true);
  assert.deepEqual([allowed.paused, allowed.text], [false, 'Sending is allowed.']);
  assert.doesNotMatch(allowed.detail, /Nothing is ever sent/);
  assert.match(src(join(WEB, 'app/status/status-view.jsx')), /sendingLine\(s\.kill, s\.sendingOn\)/);
  assert.match(src(join(WEB, 'lib/ops.mjs')), /sendDecision\(\{ config: rules\.config, killFile: killDoc === true \}\)/);
  assert.match(src(join(WEB, 'lib/ops.mjs')), /sendingOn: send\.on/);
});

test('with sending on and OUTBOUND_KILL set, the status line and the approve message say sending is not allowed, as the engine does; with it unset they say allowed', async () => {
  const { sendDecision } = await import('../../src/sendgate.mjs');
  const { sendingState } = await import('../lib/send-ops.mjs');
  const on = { sending: { enabled: true } };
  const line = (d) => sendingLine({ config: d.kill.config, document: d.kill.file, env: d.kill.env }, d.on);
  const words = (d) => approvedWords(d);
  // Unset: allowed.
  const free = sendDecision({ config: on, env: {} });
  assert.equal(free.allowed, true);
  assert.equal(line(free).text, 'Sending is allowed.');
  assert.match(words(free), /^Approved\. Nothing was sent\. The sender presses Send/);
  // Set: the engine refuses (KILL_SWITCH), so neither page says allowed.
  const killed = sendDecision({ config: on, env: { OUTBOUND_KILL: '1' } });
  assert.deepEqual([killed.allowed, killed.code], [false, 'KILL_SWITCH']);
  assert.deepEqual([line(killed).paused, line(killed).text], [true, 'Sending is paused.']);
  assert.match(line(killed).detail, /OUTBOUND_KILL in the environment/);
  assert.equal(words(killed), 'Approved. Nothing was sent. The kill switch is on.');
  assert.doesNotMatch(words(killed), /presses Send/);
  // Only the exact value 1 is the switch, as in the engine.
  assert.equal(sendDecision({ config: on, env: { OUTBOUND_KILL: '0' } }).allowed, true);
  assert.equal(sendDecision({ config: on, env: { OUTBOUND_KILL: 'true' } }).allowed, true);
  // The other kill sources, and sending off.
  assert.equal(sendDecision({ config: { ...on, killSwitch: true }, env: {} }).code, 'KILL_SWITCH');
  assert.equal(sendDecision({ config: on, killFile: true, env: {} }).code, 'KILL_SWITCH');
  assert.equal(sendDecision({ config: { sending: { enabled: 'true' } }, env: {} }).code, 'SENDING_OFF');
  assert.equal(words(sendDecision({ config: { sending: { enabled: false } }, env: { OUTBOUND_KILL: '1' } })), 'Approved. Nothing was sent. Sending is switched off.', 'off wins when both');
  // The web's own reader of the decision, with the real config (sending stays off in config.json): the environment is read.
  const real = await sendingState(null, { OUTBOUND_KILL: '1' });
  assert.deepEqual([real.on, real.kill.env, real.allowed], [false, true, false]);
  assert.equal((await sendingState({ killDocument: async () => true }, {})).kill.file, true);
  // An unreadable KILL document counts as paused (see the test of the kill switch that cannot be read).
});

test('the approve flash says sending is switched off when it is, and points at the Send button only when that button can be pressed', () => {
  assert.equal(approvedWords(false), 'Approved. Nothing was sent. Sending is switched off.');
  assert.equal(approvedWords(undefined), 'Approved. Nothing was sent. Sending is switched off.');
  assert.match(approvedWords(true), /^Approved\. Nothing was sent\. The sender presses Send under Ready to send/);
  assert.doesNotMatch(approvedWords(false), /presses Send/);
  assert.match(src(join(WEB, 'app/drafts/actions.js')), /approvedWords\(await sendingState\(ctx\.rest\)\.catch\(\(\) => false\)\)/, 'a failed read of the switch counts as off');
});

// ---- round 5: the decision is read from src/sendgate.mjs; a kill switch that cannot be read counts as paused ------------------------------------------
import { loadRules } from '../lib/engine.mjs';
import { sendingReason } from '../lib/send-view.mjs';
import { sendingIsOn, sendingState } from '../lib/send-ops.mjs';
import * as opsLib from '../lib/ops.mjs';

// Switches sending on (or sets the kill switch) in the in-memory copy of config.json for one call, then puts it back. The file is never touched, and nothing
// in web/app or web/lib has a way to do this.
async function withConfig(patch, fn) {
  const { config } = await loadRules();
  const before = { sending: config.sending, killSwitch: config.killSwitch, had: 'killSwitch' in config };
  Object.assign(config, patch);
  try { return await fn(); } finally { config.sending = before.sending; if (before.had) config.killSwitch = before.killSwitch; else delete config.killSwitch; }
}
const SENDING_ON = { sending: { enabled: true } };
const fakeRest = (kill) => ({ killDocument: kill, runs: async () => [], jobs: async () => [] });
const SECRET_TEXT = 'boom at /srv/secret/path value=abc123';
const throwing = async () => { throw new Error(SECRET_TEXT); };

test('only web/lib/send-ops.mjs and the Gmail callback route name src/gmailsend.mjs; every other file under web/app and web/lib reads the decision from src/sendgate.mjs', () => {
  const files = [...walk(join(WEB, 'app')), ...walk(join(WEB, 'lib'))];
  assert.ok(files.length > 50, 'the scan reached the app and its helpers');
  const naming = files.filter((f) => /gmailsend/.test(src(f))).map((f) => relative(WEB, f).split('\\').join('/')).sort();
  assert.deepEqual(naming, ['app/mail/google/callback/route.js', 'lib/send-ops.mjs']);
  const gate = files.filter((f) => /sendgate/.test(src(f))).map((f) => relative(WEB, f).split('\\').join('/'));
  assert.ok(gate.includes('lib/ops.mjs') && gate.includes('lib/send-ops.mjs'), 'the status page and the Drafts page read the decision from the small module');
  assert.doesNotMatch(src(join(WEB, 'lib/ops.mjs')), /gmailsend/);
});

test('the status page and the Drafts page: a KILL document that cannot be read counts as paused, with its own words, and no error text, path or value reaches the page', async () => {
  await withConfig(SENDING_ON, async () => {
    const env = {};
    // The decision.
    const s = await sendingState(fakeRest(throwing), env);
    assert.deepEqual([s.on, s.killed, s.allowed, s.unreadable, s.code], [true, false, false, true, 'KILL_UNREADABLE']);
    assert.equal(await sendingIsOn(fakeRest(throwing), env), false);
    assert.doesNotMatch(JSON.stringify(s), /boom|secret|abc123/);
    // The approve message.
    assert.equal(approvedWords(s), 'Approved. Nothing was sent. The kill switch could not be checked.');
    // The Send button and the note above the drafts.
    assert.deepEqual(sendButtonState({ sendingOn: s.allowed, connection: 'CONNECTED', state: s }), { disabled: true, note: 'The kill switch could not be checked' });
    assert.equal(sendingReason(s).full, 'The kill switch could not be checked. Nothing can be sent until it can be.');
    // The status page.
    const o = await opsLib.statusOverview(fakeRest(throwing), null);
    assert.deepEqual(o.kill, { config: false, document: false, env: false, unreadable: true });
    assert.equal(o.sendingOn, true);
    const line = sendingLine(o.kill, o.sendingOn);
    assert.deepEqual([line.paused, line.text, line.detail], [true, 'Sending is paused.', 'The kill switch could not be checked. Nothing can be sent until it can be.']);
    assert.doesNotMatch(JSON.stringify({ o, line }), /boom|secret|abc123/);
    // A readable document is not "unreadable", and a kill that IS known still says it is on.
    const known = await sendingState(fakeRest(async () => true), env);
    assert.deepEqual([known.allowed, known.unreadable, known.code], [false, undefined, 'KILL_SWITCH']);
    assert.equal(approvedWords(known), 'Approved. Nothing was sent. The kill switch is on.');
    assert.equal((await sendingState(fakeRest(async () => false), env)).allowed, true);
    assert.equal((await opsLib.statusOverview(fakeRest(async () => false), null)).kill.unreadable, undefined);
    // OUTBOUND_KILL names the reason when it is on even though the document cannot be read.
    const both = await sendingState(fakeRest(throwing), { OUTBOUND_KILL: '1' });
    assert.deepEqual([both.allowed, both.code, both.unreadable], [false, 'KILL_SWITCH', true]);
    assert.equal(approvedWords(both), 'Approved. Nothing was sent. The kill switch is on.');
  });
  // With sending switched off, the words stay as they were ("switched off" wins).
  const off = await sendingState(fakeRest(throwing), {});
  assert.deepEqual([off.on, off.allowed, off.code], [false, false, 'SENDING_OFF']);
  assert.equal(approvedWords(off), 'Approved. Nothing was sent. Sending is switched off.');
  assert.equal(sendButtonState({ sendingOn: off.allowed, connection: 'CONNECTED', state: off }).note, 'Sending is switched off');
  assert.equal(sendingReason(off).full, 'Sending is switched off. Nothing can be sent until the owner turns it on.');
  const o = await opsLib.statusOverview(fakeRest(throwing), null);
  assert.equal(sendingLine(o.kill, o.sendingOn).text, 'Sending is switched off.');
  assert.doesNotMatch(sendingLine(o.kill, o.sendingOn).detail, /could not be checked/);
});

test('with sending on and the kill switch on, the Drafts page disables Send and says the kill switch is on; with sending off it says sending is switched off', async () => {
  await withConfig(SENDING_ON, async () => {
    // A KILL document present on the platform, read through the page's own reader (ctx.rest).
    const s = await sendingState(fakeRest(async () => true), {});
    assert.deepEqual([s.on, s.killed, s.allowed, s.kill.file], [true, true, false, true]);
    const btn = sendButtonState({ sendingOn: s.allowed, connection: 'CONNECTED', state: s });
    assert.deepEqual(btn, { disabled: true, note: 'The kill switch is on' });
    assert.equal(sendingReason(s).full, 'The kill switch is on. Nothing can be sent until it is turned off.');
    assert.equal(await sendingIsOn(fakeRest(async () => true), {}), false);
    // The same reader without the KILL document (no rest) cannot know about it: this is what the page must not do.
    assert.equal((await sendingState(null, {})).allowed, true, 'without the platform reader the KILL document is invisible');
    // Config and environment kill switches give the same reason.
    assert.equal(sendingReason(await sendingState(null, { OUTBOUND_KILL: '1' })).short, 'The kill switch is on');
  });
  const src_ = src(join(WEB, 'app/drafts/page.jsx'));
  assert.match(src_, /sendingState\(ctx\.rest\)/, 'the page hands the platform reader to the decision');
  assert.doesNotMatch(src_, /sendingIsOn|sendingState\(\)/, 'and never asks without it');
  assert.match(src_, /sendingOn=\{sending\.allowed\} sending=\{sending\}/);
  assert.match(src(join(WEB, 'app/drafts/send-view.jsx')), /sendingReason\(sending\)\.full/);
  // Sending off with the kill switch also on: "switched off" wins, in the decision and in every sentence.
  const off = await sendingState(fakeRest(async () => true), { OUTBOUND_KILL: '1' });
  assert.deepEqual([off.on, off.killed, off.code], [false, true, 'SENDING_OFF']);
  assert.equal(sendButtonState({ sendingOn: off.allowed, connection: 'CONNECTED', state: off }).note, 'Sending is switched off');
  assert.equal(sendingReason(off).full, 'Sending is switched off. Nothing can be sent until the owner turns it on.');
  assert.equal(approvedWords(off), 'Approved. Nothing was sent. Sending is switched off.');
});

test('a killSwitch of "yes" (any truthy value) is on for the pages as it is for the engine; only "off" and false-like values are not', async () => {
  await withConfig({ ...SENDING_ON, killSwitch: 'yes' }, async () => {
    const s = await sendingState(fakeRest(async () => false), {});
    assert.deepEqual([s.allowed, s.kill.config, s.code], [false, true, 'KILL_SWITCH']);
    assert.equal(approvedWords(s), 'Approved. Nothing was sent. The kill switch is on.');
    assert.equal(sendButtonState({ sendingOn: s.allowed, connection: 'CONNECTED', state: s }).note, 'The kill switch is on');
    const o = await opsLib.statusOverview(fakeRest(async () => false), null);
    assert.equal(o.kill.config, true);
    const line = sendingLine(o.kill, o.sendingOn);
    assert.deepEqual([line.paused, line.text], [true, 'Sending is paused.']);
    assert.match(line.detail, /the setting in config\.json/);
  });
  await withConfig({ ...SENDING_ON, killSwitch: 0 }, async () => assert.equal((await sendingState(fakeRest(async () => false), {})).allowed, true));
});

test('with sending off and the kill switch on, the decision code is SENDING_OFF (the order is pinned for the pages too)', async () => {
  await withConfig({ sending: { enabled: false }, killSwitch: true }, async () => {
    const s = await sendingState(fakeRest(async () => true), { OUTBOUND_KILL: '1' });
    assert.deepEqual([s.on, s.killed, s.allowed, s.code], [false, true, false, 'SENDING_OFF']);
    const o = await opsLib.statusOverview(fakeRest(async () => true), null);
    assert.equal(sendingLine(o.kill, o.sendingOn).text, 'Sending is switched off.');
    assert.match(sendingLine(o.kill, o.sendingOn).detail, /kill switch is also on/);
  });
});

// ---- round 6: the scan covers every web source file, and no engine module a web page loads can reach the send module -------------------------------------
const walkSource = (d, out = []) => {
  for (const n of readdirSync(d)) {
    if (['node_modules', '.next', 'test'].includes(n)) continue;
    const p = join(d, n);
    statSync(p).isDirectory() ? walkSource(p, out) : /\.(mjs|cjs|js|jsx|ts|tsx|json)$/.test(n) && out.push(p);
  }
  return out;
};
const ALLOWED_SEND_FILES = ['app/mail/google/callback/route.js', 'lib/send-ops.mjs'];
const rel = (f) => relative(WEB, f).split('\\').join('/');

test('every web source file (outside node_modules, .next and test, top-level files included) is scanned: only the Gmail callback route and web/lib/send-ops.mjs name gmailsend', () => {
  const files = walkSource(WEB);
  const names = files.map(rel);
  assert.ok(names.includes('proxy.js') || names.some((n) => /^proxy\./.test(n)), 'the scan reaches the top-level proxy file');
  assert.ok(names.some((n) => /^next\.config\./.test(n)), 'and the Next config');
  assert.ok(names.includes('lib/send-ops.mjs') && !names.some((n) => n.startsWith('test/') || n.includes('node_modules')));
  assert.deepEqual(files.filter((f) => /gmailsend/.test(src(f))).map(rel).sort(), ALLOWED_SEND_FILES);
});

test('closure: starting from every src/ module a web file loads (engine(\'src/...\') or a relative import of ../src/), following static imports inside src/, src/gmailsend.mjs is reached only from the two allowed web files', () => {
  const SRC = join(REPO, 'src');
  const importsOf = (file) => [...src(file).matchAll(/(?:from\s+|import\s*\(\s*|import\s+)['"](\.{1,2}\/[^'"]+)['"]/g)].map((m) => resolve(dirname(file), m[1]));
  const reach = (start) => {
    const seen = new Set(); const stack = [start];
    while (stack.length) {
      const f = stack.pop();
      if (seen.has(f) || !/\.(mjs|js)$/.test(f) || !existsSync(f)) continue;
      seen.add(f);
      stack.push(...importsOf(f));
    }
    return seen;
  };
  const entries = (file) => {
    const text = src(file); const out = new Set();
    for (const m of text.matchAll(/engine\(\s*['"`](src\/[^'"`]+)['"`]/g)) out.add(join(REPO, m[1]));
    for (const m of text.matchAll(/['"`]((?:\.\.\/)+src\/[^'"`]+)['"`]/g)) out.add(resolve(dirname(file), m[1]));
    return [...out];
  };
  const sender = join(SRC, 'gmailsend.mjs');
  const files = walkSource(WEB).filter((f) => !ALLOWED_SEND_FILES.includes(rel(f)));
  let starts = 0; const hits = [];
  for (const f of files) for (const e of entries(f)) { starts++; if (reach(e).has(sender)) hits.push(`${rel(f)} -> ${relative(REPO, e)}`); }
  assert.ok(starts > 20, `the walk started from the engine modules the web app loads (${starts})`);
  assert.deepEqual(hits, []);
  // The walk itself finds the sender where it is loaded on purpose: from the allowed files, and through a module that imports it.
  assert.ok(ALLOWED_SEND_FILES.every((a) => entries(join(WEB, a)).some((e) => reach(e).has(sender))), 'the allowed files do reach the sender');
});
