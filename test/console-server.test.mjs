// Deal Desk console, the server and its actions (src/console/server.mjs, actions.mjs): the route table is the whole write surface,
// every writing route needs an Origin, nothing here can approve, send, create a mailbox draft or record a touch, and each action
// validates before it writes. One real server on an ephemeral port; a FAKE pipeline and roster (test/console-kit.mjs).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DAY, NOW, HOSTILE, GATE_FIELDS, fakePipeline, fakeTeam, seedDir, snapshot, call, post } from './console-kit.mjs';
import { createConsoleServer, CONSOLE_ROUTES, CONSOLE_PAGES, CONSOLE_HOST, CONSOLE_DEFAULT_PORT } from '../src/console/server.mjs';
import { validateGateAnswer, leadFromInput } from '../src/console/actions.mjs';
import { createConsoleContext } from '../src/console/data.mjs';
import { CLIENT_JS } from '../src/console/client.mjs';
import { CATEGORIES } from '../src/mailbox.mjs';
import { FAVORED } from '../src/uw-panel.mjs';
import { MARKET_IMPORT_MAX_BODY_BYTES } from '../src/workbench-market.mjs';
import { MAX_TEXT_CHARS } from '../src/workbench-input.mjs';

const SRC = fileURLToPath(new URL('../src/console/', import.meta.url));
const SCRIPT = fileURLToPath(new URL('../scripts/console.mjs', import.meta.url));
// The complete list of things the console may change. Adding a route means adding it here, on purpose.
const WRITING = ['/api/lead-start', '/api/thread-resume', '/api/conversation-card-save', '/api/conversation-stage', '/api/figure-confirm', '/api/conflict-resolve', '/api/panel-resolution', '/api/market-import', '/api/improve-verdict', '/api/agent-brief-activate', '/api/agent-brief-retire'];
const READ_ONLY = ['/api/conversation-preview', '/api/market-view', '/api/market-brief', '/api/agent-brief-preview'];
const ANSWER = { decision: 'confirm', seat: 'special_assets', note: 'Checked the assignment of record.', checkedOn: '2026-12-09', sawNote: true, accountId: 'acme-bank' };

let server; let port; let pipeline; let seeded;
before(async () => {
  seeded = seedDir();
  pipeline = fakePipeline();
  server = createConsoleServer({ dir: seeded.dir, asOfDate: DAY, pipeline, team: fakeTeam(), now: NOW });
  await new Promise((resolve) => server.listen(0, resolve));
  port = server.address().port;
});
after(() => new Promise((resolve) => server.close(resolve)));
const json = (r) => r.json ?? {};

test('the route table is the whole write surface: an explicit allow-list with no approve, send, mailbox-draft or touch action', () => {
  assert.deepEqual(Object.keys(CONSOLE_ROUTES).filter((p) => CONSOLE_ROUTES[p].writes).sort(), [...WRITING].sort());
  assert.deepEqual(Object.keys(CONSOLE_ROUTES).filter((p) => !CONSOLE_ROUTES[p].writes).sort(), [...READ_ONLY].sort());
  for (const [path, route] of Object.entries(CONSOLE_ROUTES)) {
    assert.match(path, /^\/api\/[a-z-]+$/, path);
    assert.equal(typeof route.handler, 'string', path);
    assert.ok(Number.isInteger(route.maxBodyBytes) && route.maxBodyBytes > 0 && route.maxBodyBytes <= MARKET_IMPORT_MAX_BODY_BYTES, `${path} has a body cap`);
    assert.ok(!/approve|send|gmail|mailbox|touch|record-send|draft-/.test(path), `${path} is not an outbound action`);
    if (route.writes) assert.equal(typeof route.writes, 'string', `${path} says in words what it writes`);
  }
  assert.ok(Object.isFrozen(CONSOLE_ROUTES));
  assert.equal(CONSOLE_HOST, '127.0.0.1');
  assert.equal(CONSOLE_DEFAULT_PORT, 3848);
  assert.ok(CONSOLE_PAGES.length >= 13);
});

test('no console module imports or names anything that approves, sends, creates a mailbox draft or records a touch', () => {
  const files = [...readdirSync(SRC).filter((f) => f.endsWith('.mjs')).map((f) => join(SRC, f)), ...(existsSync(SCRIPT) ? [SCRIPT] : [])];
  assert.ok(files.length >= 15);
  const allowedFrom = { 'guard.mjs': ['loadContext'], 'mailbox.mjs': ['CATEGORIES'] };
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/import\s+(?:\{([^}]*)\}|\*\s+as\s+\w+|\w+)\s+from\s+'([^']+)'/g)) {
      const from = m[2].split('/').at(-1);
      assert.ok(!/^(draft|drafter|gmailsend|gmail|sendgate|send|sequence-run|outreach)\.mjs$/.test(from), `${file} imports ${from}`);
      if (allowedFrom[from]) {
        const names = (m[1] ?? '*').split(',').map((s) => s.trim().split(/\s+as\s+/)[0]).filter(Boolean);
        assert.deepEqual(names.filter((n) => !allowedFrom[from].includes(n)), [], `${file} takes only ${allowedFrom[from]} from ${from}`);
      }
    }
    assert.ok(file === SCRIPT || !/\bimport\(/.test(text), `${file} has no dynamic import`);
    assert.ok(!/approveDraft|createGmailDraft|sendOne|recordTouch|recordObservedSend|recordEvent|runDrafter|gmailSend|appendTouch/.test(text), `${file} names an outbound function`);
    assert.ok(text.split('\n').length <= 420, `${file} stays a small file`);
  }
  // The browser script never builds markup from data, and never reaches off the page.
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/.test(CLIENT_JS));
  assert.ok(!/https?:\/\//.test(CLIENT_JS));
});

test('the transport: loopback only, Host allow-list, methods, content type, size, JSON, Origin', async () => {
  assert.equal(server.address().address, '127.0.0.1', 'bound to loopback whatever the caller asked for');
  const page = await call(port, { path: '/' });
  assert.equal(page.status, 200);
  assert.match(page.headers['content-type'], /^text\/html; charset=utf-8/);
  const nonce = /script-src 'nonce-([A-Za-z0-9+/=_-]+)'/.exec(page.headers['content-security-policy'])?.[1];
  assert.ok(nonce && nonce.length >= 16, 'a per-response nonce');
  assert.ok(page.text.includes(`<script nonce="${nonce}">`) && page.text.includes(`<style nonce="${nonce}">`));
  const csp = page.headers['content-security-policy'];
  for (const part of ["default-src 'none'", "connect-src 'self'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'self'"]) assert.ok(csp.includes(part), part);
  assert.ok(!/unsafe-inline|unsafe-eval|https?:/.test(csp));
  assert.notEqual(/nonce-([^']+)/.exec((await call(port, { path: '/' })).headers['content-security-policy'])[1], nonce, 'a fresh nonce each time');
  assert.equal(page.headers['x-content-type-options'], 'nosniff');
  assert.equal(page.headers['cache-control'], 'no-store');
  assert.equal(page.headers['x-frame-options'], 'DENY');
  assert.equal(page.headers['referrer-policy'], 'no-referrer');

  for (const host of ['evil.example', 'evil.example:' + port, '127.0.0.1.evil.example', `127.0.0.1:${port + 1}`]) assert.equal((await call(port, { path: '/', headers: { Host: host } })).status, 421, `Host ${host}`);
  for (const host of [`127.0.0.1:${port}`, `localhost:${port}`]) assert.equal((await call(port, { path: '/healthz', headers: { Host: host } })).status, 200, host);
  assert.equal((await call(port, { path: '/api/thread-resume' })).status, 405, 'GET on an action');
  assert.equal((await call(port, { method: 'POST', path: '/leads', headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` }, body: '{}' })).status, 405, 'POST on a page');
  assert.equal((await call(port, { method: 'DELETE', path: '/api/lead-start' })).status, 405);
  assert.equal((await call(port, { path: '/api/nope', method: 'POST', headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` }, body: '{}' })).status, 405, 'an unknown address takes no POST');
  assert.equal((await call(port, { path: '/' + 'a'.repeat(5000) })).status, 414);
  assert.equal((await call(port, { path: '/nowhere' })).status, 404);
  const origin = `http://127.0.0.1:${port}`;
  const form = await call(port, { method: 'POST', path: '/api/thread-resume', headers: { 'content-type': 'application/x-www-form-urlencoded', origin }, body: 'threadId=th-1' });
  assert.equal(form.status, 415, 'a plain HTML form cannot reach an action');
  const text = await call(port, { method: 'POST', path: '/api/thread-resume', headers: { 'content-type': 'text/plain', origin }, body: '{}' });
  assert.equal(text.status, 415);
  const badJson = await call(port, { method: 'POST', path: '/api/thread-resume', headers: { 'content-type': 'application/json', origin }, body: '{nope' });
  assert.deepEqual([badJson.status, json(badJson).ok], [400, false]);
  const array = await call(port, { method: 'POST', path: '/api/thread-resume', headers: { 'content-type': 'application/json', origin }, body: '[1]' });
  assert.equal(array.status, 400, 'the body must be an object');
  const big = await call(port, { method: 'POST', path: '/api/thread-resume', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify({ pad: 'x'.repeat(CONSOLE_ROUTES['/api/thread-resume'].maxBodyBytes + 10) }) });
  assert.ok(big.status === 400 || big.status === 'reset', `an oversized body is refused (${big.status})`);
  assert.equal(pipeline.calls.resume.length, 0, 'none of that reached the pipeline');
});

test('every route needs a same-machine Origin: required on each writing route, and a foreign one is refused everywhere', async () => {
  const before = snapshot(seeded.dir);
  for (const path of WRITING) {
    const none = await post(port, path, { by: 'Pat Principal' }, { Origin: null });
    assert.equal(none.status, 403, `${path} without an Origin`);
    assert.equal(json(none).ok, false);
  }
  for (const path of [...WRITING, ...READ_ONLY]) {
    for (const origin of ['https://evil.example', `http://evil.example:${port}`, `http://127.0.0.1:${port + 1}`, 'null']) assert.equal((await post(port, path, { by: 'Pat Principal' }, { Origin: origin })).status, 403, `${path} from ${origin}`);
  }
  assert.deepEqual(snapshot(seeded.dir), before, 'nothing was written');
  assert.deepEqual([pipeline.calls.start.length, pipeline.calls.resume.length], [0, 0]);
});

test('a sign-off: the validated answer and the principal\'s name reach pipeline.resumeThread; anything else is refused first', async () => {
  const refused = [
    [{ threadId: 'th-1', gate: 'ownership_gate', answer: ANSWER }, /by is required/, 'no name'],
    [{ threadId: 'th-1', gate: 'ownership_gate', by: '   ', answer: ANSWER }, /by is required/, 'a blank name'],
    [{ threadId: 'th-1', gate: 'ownership_gate', by: 'Pat Principal', answer: { ...ANSWER, extra: 'x' } }, /extra/, 'a field the gate did not ask for'],
    [{ threadId: 'th-1', gate: 'ownership_gate', by: 'Pat Principal', answer: { ...ANSWER, decision: 'maybe' } }, /Decision/i, 'a choice that is not offered'],
    [{ threadId: 'th-1', gate: 'ownership_gate', by: 'Pat Principal', answer: { seat: 'special_assets' } }, /Decision/i, 'a required field missing'],
    [{ threadId: 'th-1', gate: 'ownership_gate', by: 'Pat Principal', answer: { ...ANSWER, checkedOn: '12/09/2026' } }, /date/i, 'a date in the wrong form'],
    [{ threadId: 'th-1', gate: 'ownership_gate', by: 'Pat Principal', answer: { ...ANSWER, sawNote: 'yes' } }, /true or false/i, 'a boolean that is not one'],
    [{ threadId: 'th-1', gate: 'ownership_gate', by: 'Pat Principal', answer: { ...ANSWER, accountId: '../etc' } }, /id/i, 'an id with a path in it'],
    [{ threadId: 'th-1', gate: 'another_gate', by: 'Pat Principal', answer: ANSWER }, /question has changed/i, 'the wrong gate'],
    [{ threadId: 'th-2', gate: 'ownership_gate', by: 'Pat Principal', answer: ANSWER }, /not waiting/i, 'a lead that is not waiting'],
    [{ threadId: 'th-404', gate: 'ownership_gate', by: 'Pat Principal', answer: ANSWER }, /No lead/i, 'an unknown lead'],
    [{ threadId: '../x', gate: 'ownership_gate', by: 'Pat Principal', answer: ANSWER }, /./, 'a hostile id'],
    [{ threadId: 'th-1', gate: 'ownership_gate', by: 'Pat Principal', answer: 'confirm' }, /./, 'an answer that is not an object'],
  ];
  for (const [payload, message, why] of refused) {
    const r = await post(port, '/api/thread-resume', payload);
    assert.equal(r.status, 400, why);
    assert.match(json(r).error, message, why);
  }
  assert.equal(pipeline.calls.resume.length, 0, 'no refused answer reached the pipeline');

  const ok = await post(port, '/api/thread-resume', { threadId: 'th-1', gate: 'ownership_gate', by: '  Pat Principal ', answer: ANSWER });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(json(ok).ok, true);
  assert.equal(pipeline.calls.resume.length, 1);
  const sent = pipeline.calls.resume[0];
  assert.deepEqual([sent.dir, sent.threadId, sent.gate, sent.by], [seeded.dir, 'th-1', 'ownership_gate', 'Pat Principal']);
  assert.deepEqual(sent.answer, ANSWER);
  assert.match(json(ok).data.headline, /recorded/i);
  // The lead is no longer waiting, so a second click on a stale page is refused, not sent twice.
  assert.equal((await post(port, '/api/thread-resume', { threadId: 'th-1', gate: 'ownership_gate', by: 'Pat Principal', answer: ANSWER })).status, 400);
  assert.equal(pipeline.calls.resume.length, 1);

  // The pure validator: optional fields may be left out; nothing is coerced.
  assert.deepEqual(validateGateAnswer(GATE_FIELDS, { decision: 'reject' }), { decision: 'reject' });
  assert.deepEqual(validateGateAnswer(GATE_FIELDS, { decision: 'reject', note: '  ', sawNote: false }), { decision: 'reject', sawNote: false });
  assert.throws(() => validateGateAnswer(GATE_FIELDS, { decision: 'reject', note: 'x'.repeat(MAX_TEXT_CHARS + 1) }), /longer than/);
  assert.throws(() => validateGateAnswer(GATE_FIELDS, { decision: ['reject'] }));
  assert.throws(() => validateGateAnswer(GATE_FIELDS, { decision: 'reject', __proto__: null, constructor: 'x' }));
});

test('a pipeline that fails during a sign-off is reported as an error, never as success', async () => {
  const failing = { ...fakePipeline(), resumeThread: async () => { throw new Error(`checkpoint locked ${HOSTILE}`); } };
  const s = createConsoleServer({ dir: seedDir().dir, asOfDate: DAY, pipeline: failing, team: fakeTeam(), now: NOW });
  await new Promise((resolve) => s.listen(0, resolve));
  try {
    const r = await post(s.address().port, '/api/thread-resume', { threadId: 'th-1', gate: 'ownership_gate', by: 'Pat Principal', answer: ANSWER });
    assert.ok(r.status >= 400, `status ${r.status}`);
    assert.equal(json(r).ok, false);
    assert.match(r.headers['content-type'], /^application\/json/);
  } finally { await new Promise((resolve) => s.close(resolve)); }
  // With no pipeline at all, the actions say so.
  const bare = createConsoleServer({ dir: seedDir().dir, asOfDate: DAY });
  await new Promise((resolve) => bare.listen(0, resolve));
  try {
    for (const path of ['/api/thread-resume', '/api/lead-start']) {
      const r = await post(bare.address().port, path, { threadId: 'th-1', gate: 'g', by: 'Pat Principal', answer: {}, deskLeadId: 'cmbs-002' });
      assert.equal(r.status, 400, path);
      assert.match(json(r).error, /not available yet/);
    }
  } finally { await new Promise((resolve) => bare.close(resolve)); }
});

test('New lead: one way in at a time, validated, then pipeline.startThread with the lead and the name', async () => {
  const start = () => pipeline.calls.start.length;
  const n0 = start();
  for (const [payload, why] of [
    [{ deskLeadId: 'cmbs-002' }, 'no name'],
    [{ by: 'Pat Principal' }, 'no lead at all'],
    [{ by: 'Pat Principal', deskLeadId: 'cmbs-002', leadJson: '{"label":"x"}' }, 'two ways at once'],
    [{ by: 'Pat Principal', deskLeadId: 'no-such-lead' }, 'an unknown data-folder lead'],
    [{ by: 'Pat Principal', leadJson: '{not json' }, 'malformed JSON'],
    [{ by: 'Pat Principal', label: 'Palm Court', sector: 'spaceport', metro: 'Phoenix' }, 'an unknown sector'],
    [{ by: 'Pat Principal', sector: 'retail', metro: 'Phoenix' }, 'no label'],
    [{ by: 'Pat Principal', label: 'Palm Court', sector: 'retail', metro: 'Phoenix', balance: 'lots' }, 'a balance that is not a number'],
  ]) assert.equal((await post(port, '/api/lead-start', payload)).status, 400, why);
  assert.equal(start(), n0, 'no refused lead reached the pipeline');

  const fromDesk = await post(port, '/api/lead-start', { by: 'Pat Principal', deskLeadId: 'cmbs-002' });
  assert.equal(fromDesk.status, 200, fromDesk.text);
  assert.equal(start(), n0 + 1);
  const first = pipeline.calls.start.at(-1);
  assert.deepEqual([first.dir, first.by], [seeded.dir, 'Pat Principal']);
  assert.equal(first.lead.id, 'cmbs-002');
  assert.match(json(fromDesk).data.redirect, /^\/leads\/[A-Za-z0-9_.:~-]+$/, 'the page then opens the new lead');

  const typed = await post(port, '/api/lead-start', { by: 'Pat Principal', label: 'Palm Court', sector: 'retail', metro: 'Phoenix', recordedLender: 'Example Savings Bank', balance: 4200000 });
  assert.equal(typed.status, 200, typed.text);
  const second = pipeline.calls.start.at(-1).lead;
  assert.equal(second.label, 'Palm Court');
  assert.equal(second.sector, 'retail');
  assert.match(second.id, /^lead-palm-court-[0-9a-f]{6}$/, 'a typed lead gets an id of its own');
  const ctx = createConsoleContext({ dir: seeded.dir, asOfDate: DAY, pipeline, team: fakeTeam(), now: NOW });
  assert.throws(() => leadFromInput(ctx, {}), /Give the lead/);
});

test('Conversations: the preview writes nothing; saving the card and recording a stage each write one thing', async () => {
  const before = snapshot(seeded.dir);
  const plan = { accountId: 'acme-bank', category: CATEGORIES[0], replyDate: '2026-12-08', snippet: `Could you send an NDA? ${HOSTILE}` };
  const preview = await post(port, '/api/conversation-preview', plan);
  assert.equal(preview.status, 200, preview.text);
  assert.ok(json(preview).data.blocks.length > 0);
  assert.deepEqual(snapshot(seeded.dir), before, 'a preview writes nothing');
  assert.ok(!preview.text.includes('<img src=x'), 'the card never carries the words of the reply itself');
  for (const [payload, why] of [[{ accountId: 'acme-bank' }, 'no kind of reply'], [{ ...plan, accountId: 'nope' }, 'an unknown account'], [{ ...plan, accountId: '../x' }, 'a hostile id'], [{ ...plan, category: 'gossip' }, 'an unknown kind of reply'], [{ ...plan, replyDate: 'yesterday' }, 'a date in the wrong form']]) assert.equal((await post(port, '/api/conversation-preview', payload)).status, 400, why);

  assert.equal((await post(port, '/api/conversation-card-save', plan)).status, 400, 'saving needs a name');
  const saved = await post(port, '/api/conversation-card-save', { ...plan, by: 'Pat Principal' });
  assert.equal(saved.status, 200, saved.text);
  const afterSave = snapshot(seeded.dir);
  const added = Object.keys(afterSave).filter((f) => !(f in before));
  assert.deepEqual(added, ['conversations/acme-bank/2026-12-10-1.json', 'conversations/acme-bank/2026-12-10-1.md'], 'the card, as data and as a page to read');
  for (const f of Object.keys(before).filter((x) => x !== 'audit.jsonl')) assert.equal(afterSave[f], before[f], `${f} is untouched`);
  assert.match(afterSave['audit.jsonl'].trim().split('\n').at(-1), /"type":"conversation_card"/, 'and one line in the audit log');
  assert.ok(!added.some((f) => /touches|drafts|approved|gmail/.test(f)), 'a saved card is not a draft, an approval or a touch');

  assert.equal((await post(port, '/api/conversation-stage', { accountId: 'acme-bank', stage: 'replied' })).status, 400, 'a stage needs a name');
  assert.equal((await post(port, '/api/conversation-stage', { accountId: 'acme-bank', stage: 'won_the_lottery', by: 'Pat Principal' })).status, 400);
  assert.equal((await post(port, '/api/conversation-stage', { accountId: 'acme-bank', stage: 'nda_signed', by: 'Pat Principal' })).status, 400, 'a stage that cannot come next');
  const staged = await post(port, '/api/conversation-stage', { accountId: 'acme-bank', stage: 'replied', by: 'Pat Principal' });
  assert.equal(staged.status, 200, staged.text);
  const afterStage = snapshot(seeded.dir);
  const changed = Object.keys(afterStage).filter((f) => afterStage[f] !== afterSave[f]);
  assert.deepEqual(changed.sort(), ['audit.jsonl', 'conversations/acme-bank/stages.jsonl'], 'the stage, and its line in the audit log');
  const page = await call(port, { path: '/conversations/acme-bank' });
  assert.match(page.text, /<li class="current" aria-current="step"><span class="path-label">Replied/);
});

test('Deals: confirm a figure, resolve a conflict and record who was right, each validated against what is stored', async () => {
  const figuresFile = 'dataroom/deal-1/figures.json';
  const before = snapshot(seeded.dir);
  for (const [payload, why] of [
    [{ dealId: 'deal-1', figureId: 'fig-noi' }, 'no name'],
    [{ dealId: 'deal-1', figureId: 'fig-bad', by: 'Pat Principal' }, 'a figure whose quote does not show the number'],
    [{ dealId: 'deal-1', figureId: 'fig-404', by: 'Pat Principal' }, 'an unknown figure'],
    [{ dealId: 'deal-404', figureId: 'fig-noi', by: 'Pat Principal' }, 'an unknown deal'],
    [{ dealId: '../deal-1', figureId: 'fig-noi', by: 'Pat Principal' }, 'a hostile deal id'],
  ]) assert.equal((await post(port, '/api/figure-confirm', payload)).status, 400, why);
  assert.deepEqual(snapshot(seeded.dir), before, 'no refused confirmation wrote anything');
  const confirmed = await post(port, '/api/figure-confirm', { dealId: 'deal-1', figureId: 'fig-noi', by: 'Pat Principal' });
  assert.equal(confirmed.status, 200, confirmed.text);
  const fig = JSON.parse(readFileSync(join(seeded.dir, figuresFile), 'utf8')).figures.find((f) => f.id === 'fig-noi');
  assert.equal(fig.confirmedBy, 'Pat Principal');

  assert.equal((await post(port, '/api/conflict-resolve', { dealId: 'deal-1', field: 'loan_balance', docId: seeded.docA, reason: 'The servicer statement is later.' })).status, 400, 'no name');
  assert.equal((await post(port, '/api/conflict-resolve', { dealId: 'deal-1', field: 'loan_balance', docId: 'doc-nope', by: 'Pat Principal', reason: 'x' })).status, 400, 'a document that is not in the room');
  assert.equal((await post(port, '/api/conflict-resolve', { dealId: 'deal-1', field: 'no_such_field', docId: seeded.docA, by: 'Pat Principal', reason: 'x' })).status, 400, 'a field with no conflict');
  const resolved = await post(port, '/api/conflict-resolve', { dealId: 'deal-1', field: 'loan_balance', docId: seeded.docA, by: 'Pat Principal', reason: 'The servicer statement is later.' });
  assert.equal(resolved.status, 200, resolved.text);

  const panelBefore = snapshot(seeded.dir);
  for (const [payload, why] of [
    [{ dealId: 'deal-1', disagreementId: 'd-exit_cap', settledBy: 'A current appraisal', favored: FAVORED[0] }, 'no name'],
    [{ dealId: 'deal-1', disagreementId: 'd-exit_cap', settledBy: 'A current appraisal', favored: 'the_intern', by: 'Pat Principal' }, 'a side that does not exist'],
    [{ dealId: 'deal-1', disagreementId: 'd-nope', settledBy: 'A current appraisal', favored: FAVORED[0], by: 'Pat Principal' }, 'a disagreement that is not in the run'],
  ]) assert.equal((await post(port, '/api/panel-resolution', payload)).status, 400, why);
  assert.deepEqual(snapshot(seeded.dir), panelBefore);
  const recorded = await post(port, '/api/panel-resolution', { dealId: 'deal-1', disagreementId: 'd-exit_cap', settledBy: 'A current appraisal', favored: FAVORED[0], by: 'Pat Principal' });
  assert.equal(recorded.status, 200, recorded.text);
  const lines = readFileSync(join(seeded.dir, 'panel/resolutions.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.at(-1).disagreementId, 'd-exit_cap');
  assert.equal(lines.at(-1).by, 'Pat Principal');
  const reports = await call(port, { path: '/reports' });
  assert.equal(reports.status, 200);
  const final = snapshot(seeded.dir);
  assert.ok(!Object.keys(final).some((f) => !(f in before) && /touch|gmail|approved/.test(f)), 'nothing outbound was created along the way');
});

test('errors never leak a stack or a path, and a page that fails still answers as a page', async () => {
  const r = await post(port, '/api/figure-confirm', { dealId: 'deal-1', figureId: 'fig-404', by: 'Pat Principal' });
  assert.ok(!/\bat \w+ \(|node:internal|\/Users\//.test(r.text));
  const s = createConsoleServer({ dir: seedDir().dir, asOfDate: DAY, pipeline: { ...fakePipeline(), listThreads: () => { throw new Error('boom'); } }, team: fakeTeam(), now: NOW });
  await new Promise((resolve) => s.listen(0, resolve));
  try {
    const page = await call(s.address().port, { path: '/leads' });
    assert.equal(page.status, 200);
    assert.match(page.text, /could not be read/);
    assert.ok(!/node:internal|\.mjs:\d+/.test(page.text));
  } finally { await new Promise((resolve) => s.close(resolve)); }
});

test('with a launch key: nothing answers without it, the printed link stores it, and a wrong key is refused', async () => {
  const key = 'k'.repeat(48);
  assert.throws(() => createConsoleServer({ dir: seedDir().dir, asOfDate: DAY, key: 'short' }), /console key/);
  const s = createConsoleServer({ dir: seedDir().dir, asOfDate: DAY, pipeline: fakePipeline(), team: fakeTeam(), now: NOW, key });
  await new Promise((resolve) => s.listen(0, resolve));
  const p = s.address().port;
  try {
    assert.equal((await call(p, { path: '/' })).status, 401);
    assert.equal((await call(p, { path: '/leads' })).status, 401);
    assert.equal((await call(p, { path: '/healthz' })).status, 401);
    assert.equal((await call(p, { path: `/?k=${'x'.repeat(48)}` })).status, 401);
    assert.equal((await post(p, '/api/market-view', {})).status, 401);
    const opened = await call(p, { path: `/leads?k=${key}` });
    assert.deepEqual([opened.status, opened.headers.location], [303, '/leads']);
    assert.match(String(opened.headers['set-cookie']), /^deal_desk_key=k{48}; HttpOnly; SameSite=Strict; Path=\/$/);
    const cookie = { Cookie: `other=1; deal_desk_key=${key}` };
    assert.equal((await call(p, { path: '/leads', headers: cookie })).status, 200);
    assert.equal((await call(p, { path: '/leads', headers: { Cookie: `deal_desk_key=${'x'.repeat(48)}` } })).status, 401);
    assert.notEqual((await post(p, '/api/market-view', {}, cookie)).status, 401);
  } finally {
    await new Promise((resolve) => s.close(resolve));
  }
});

test('the agent builder: a preview stores nothing, a conflict is named and refused, and activating writes one versioned brief', async () => {
  const s = createConsoleServer({ dir: seedDir().dir, asOfDate: DAY, pipeline: fakePipeline(), team: fakeTeam(), now: NOW });
  await new Promise((resolve) => s.listen(0, resolve));
  const p = s.address().port; const dir = s.consoleContext.dir;
  const agentId = fakeTeam().loadAgentTeam().agents[0].id;
  const good = 'Keep it short and plain. If you are not sure, stop and say what record I should pull.';
  try {
    const page = await call(p, { path: `/agents/${agentId}/brief` });
    assert.equal(page.status, 200);
    assert.match(page.text, /id="brief-said"/);
    assert.match(page.text, /id="speak-row" hidden/);   // Speak appears only where the browser can turn speech into text
    assert.equal((await call(p, { path: '/agents/no-such-agent/brief' })).status, 404);

    const before = snapshot(dir);
    const preview = json(await post(p, '/api/agent-brief-preview', { agentId, said: good }));
    assert.equal(preview.ok, true);
    assert.match(preview.data.headline, /Ready to activate: 2 instruction/);
    const refused = json(await post(p, '/api/agent-brief-preview', { agentId, said: 'Send the email automatically.' }));
    assert.match(refused.data.headline, /cannot be in a brief/);
    assert.deepEqual(snapshot(dir), before);

    const blocked = await post(p, '/api/agent-brief-activate', { agentId, said: 'Send the email automatically.', by: 'Pat Example' });
    assert.equal(blocked.status, 400);
    assert.equal((await post(p, '/api/agent-brief-activate', { agentId, said: good })).status, 400);   // no name
    assert.equal((await post(p, '/api/agent-brief-activate', { agentId: 'no-such-agent', said: good, by: 'Pat Example' })).status, 400);
    assert.equal((await post(p, '/api/agent-brief-activate', { agentId, said: good, by: 'Pat Example' }, { Origin: null })).status, 403);
    assert.deepEqual(snapshot(dir), before);

    const done = await post(p, '/api/agent-brief-activate', { agentId, said: good, source: 'spoken', by: 'Pat Example' });
    assert.equal(done.status, 200);
    const stored = JSON.parse(readFileSync(join(dir, 'agent-briefs', `${agentId}.json`), 'utf8'));
    assert.deepEqual(stored.versions.map((v) => [v.version, v.status, v.source, v.activatedBy, v.lines.length]), [[1, 'active', 'spoken', 'Pat Example', 2]]);
    assert.match((await call(p, { path: '/agents' })).text, /How you told it to work/);
    assert.match((await call(p, { path: `/agents/${agentId}/brief` })).text, /Brief version 1 is active/);
    assert.equal((await post(p, '/api/agent-brief-retire', { agentId, by: 'Pat Example' })).status, 200);
    assert.equal(JSON.parse(readFileSync(join(dir, 'agent-briefs', `${agentId}.json`), 'utf8')).versions[0].status, 'retired');
  } finally {
    await new Promise((resolve) => s.close(resolve));
  }
});
