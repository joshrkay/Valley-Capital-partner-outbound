// Local Interactive Sourcer & Veteran Outreach Workbench tests (src/sourcer-workbench.mjs, scripts/sourcer-ui.mjs).
// Offline: the server listens on 127.0.0.1 port 0 and is called with node:http. Invented data in a temp folder outside the repo.
import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REPO } from '../src/paths.mjs';
import { buildWorkbenchState, renderWorkbenchHtml, createWorkbenchServer, validateInput, WORKBENCH_HOST } from '../src/sourcer-workbench.mjs';

const AS_OF = '2026-12-10';

function makeDataDir() {
  const dir = mkdtempSync(join(tmpdir(), 'vcp-workbench-'));
  mkdirSync(join(dir, 'sources', 'edgar'), { recursive: true });
  writeFileSync(join(dir, 'sources', 'edgar', 'loans.json'), JSON.stringify({
    loans: [{
      key: 'cmbs:1234567:7', cik: '1234567', trust: 'Example Commercial Mortgage Trust 2019-X', propertyName: 'Zinnia Test Inn',
      metros: ['12420'], sectors: ['hospitality'], balance: 9000000, units: 110, noi: 700000, maturity: '2027-02-01',
      specialServicer: 'Example Special Servicing LLC', period: '2026-11-01', signals: [{ type: 'special_servicing' }],
    }],
  }));
  return dir;
}

function snapshot(dir) {
  const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); const s = statSync(p); return s.isDirectory() ? walk(p) : [`${p}:${s.size}:${s.mtimeMs}`]; });
  return walk(dir).sort();
}

function call(port, { method = 'GET', path = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: WORKBENCH_HOST, port, method, path, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { json = null; }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

const post = (port, path, payload, headers = {}) => call(port, { method: 'POST', path, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(payload) });

async function withServer(opts, fn) {
  const server = createWorkbenchServer({ asOfDate: AS_OF, ...opts });
  await new Promise((r) => server.listen(0, r));
  try {
    return await fn(server.address().port, server);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test('buildWorkbenchState works with no data folder, an empty one, and a missing one, and refuses a folder inside the repository', () => {
  for (const dir of [null, undefined]) {
    const s = buildWorkbenchState({ dir, asOfDate: AS_OF });
    assert.equal(s.dataDir.status, 'not_set');
    assert.deepEqual(s.errors, []);
    assert.equal(s.desk.counts.totalLeads, 0);
    assert.equal(s.shadow.totalFirms, 0);
    assert.equal(s.coverage.rows.length, 18, '6 metros × 3 sectors');
    assert.ok(s.gaps.gaps.length > 0);
    assert.ok(s.objections.length > 0);
  }
  const empty = mkdtempSync(join(tmpdir(), 'vcp-workbench-empty-'));
  try {
    const s = buildWorkbenchState({ dir: empty, asOfDate: AS_OF });
    assert.equal(s.dataDir.status, 'readable');
    assert.equal(s.desk.counts.totalLeads, 0);
  } finally { rmSync(empty, { recursive: true, force: true }); }
  assert.equal(buildWorkbenchState({ dir: join(tmpdir(), 'vcp-does-not-exist-9f3a'), asOfDate: AS_OF }).dataDir.status, 'missing');
  assert.throws(() => buildWorkbenchState({ dir: join(REPO, 'tmp-data'), asOfDate: AS_OF }), /inside the repository/);
  assert.throws(() => buildWorkbenchState({ asOfDate: '12/10/2026' }), /YYYY-MM-DD/);
});

test('with a data folder, the Morning Desk and Shadow Network fill in, and nothing in the folder is written', async () => {
  const dir = makeDataDir();
  try {
    const before = snapshot(dir);
    const s = buildWorkbenchState({ dir, asOfDate: AS_OF });
    assert.equal(s.desk.counts.totalLeads, 1);
    assert.ok(s.shadow.firms.some((f) => f.firmName === 'Example Special Servicing LLC' && f.kind === 'servicer'));
    const html = renderWorkbenchHtml(s, { nonce: 'n0nce' });
    assert.match(html, /Zinnia Test Inn/);
    assert.match(html, /Example Special Servicing LLC/);
    await withServer({ dir }, async (port) => {
      assert.equal((await call(port)).status, 200);
      assert.equal((await post(port, '/api/screen', { sector: 'hospitality', metro: 'Austin', balance: 9000000 })).status, 200);
    });
    assert.deepEqual(snapshot(dir), before, 'the data folder is read-only to the workbench');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the HTML has the nine tabs, a quarter-end badge, no external requests, no send buttons, and escapes data', () => {
  const s = buildWorkbenchState({ dir: null, asOfDate: AS_OF });
  const html = renderWorkbenchHtml(s, { nonce: 'abc123' });
  // The last three (Market Intel, Engagement Plan, Improvement) are covered in test/workbench-tabs.test.mjs.
  for (const label of ['Morning Desk', 'Shadow Network', '60-Sec Basis Screener', 'Who Owns What', 'LinkedIn Drafter &amp; Tourist Detector', 'Sourcing Coverage &amp; Gaps', 'Market Intel', 'Engagement Plan', 'Improvement']) {
    assert.ok(html.includes(`>${label}</button>`), label);
  }
  assert.equal((html.match(/role="tabpanel"/g) ?? []).length, 9);
  assert.equal((html.match(/role="tab"/g) ?? []).length, 9);
  assert.match(html, /Bank quarter-end window OPEN — 21 days to 2026-12-31/);
  for (const api of ['/api/screen', '/api/ownership', '/api/linkedin', '/api/lint']) assert.ok(html.includes(`data-api="${api}"`), api);
  assert.match(html, /<script nonce="abc123">/);
  assert.match(html, /<style nonce="abc123">/);
  // Nothing leaves the machine: no external scripts, styles, fonts, images or links.
  assert.doesNotMatch(html, /https?:\/\//);
  assert.doesNotMatch(html, /<script[^>]+src=|<link[^>]+href=|@import|url\(/i);
  assert.doesNotMatch(html, /<form[^>]+action=/i);
  // No send buttons and no LinkedIn automation: the only "send" is the human doing it.
  const buttons = [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1]);
  assert.ok(buttons.every((b) => !/^\s*send\b|send (it|message|now)$|connect now|auto/i.test(b)), buttons.join(' | '));
  assert.ok(buttons.includes('Copy draft (you send it)'));
  assert.doesNotMatch(html, /linkedin\.com|voyager|navigator\.sendBeacon|mailto:/i);
  assert.match(html, /Nothing here sends or automates LinkedIn/);
  // Coverage matrix and gap roadmap.
  assert.match(html, /<h3>P0 \(\d+\)<\/h3>/);
  assert.match(html, /<h3>P1 \(\d+\)<\/h3>/);
  assert.match(html, /<h3>P2 \(\d+\)<\/h3>/);
  // Escaping: data cannot inject markup.
  const evil = renderWorkbenchHtml({ ...s, objections: [{ id: 'x', question: '<script>alert(1)</script>', whatTheyAreTesting: '"><img src=x>', veteranResponse: 'ok', neverSay: [] }] });
  assert.ok(!evil.includes('<script>alert(1)</script>'));
  assert.ok(evil.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(!evil.includes('"><img src=x>'));
});

test('the server binds to 127.0.0.1 only, whatever host the caller passes', async () => {
  const server = createWorkbenchServer({ asOfDate: AS_OF });
  await new Promise((r) => server.listen(0, '0.0.0.0', r));
  try {
    assert.equal(server.address().address, '127.0.0.1');
    assert.equal(server.address().family, 'IPv4');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('GET / serves the dashboard with a strict nonce CSP and safe headers; unknown routes are 404', async () => {
  await withServer({}, async (port) => {
    const res = await call(port);
    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /text\/html/);
    const csp = res.headers['content-security-policy'];
    const nonce = /script-src 'nonce-([^']+)'/.exec(csp)?.[1];
    assert.ok(nonce, csp);
    assert.ok(res.text.includes(`<script nonce="${nonce}">`));
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /connect-src 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.equal(res.headers['x-frame-options'], 'DENY');
    assert.equal(res.headers['cache-control'], 'no-store');
    const second = await call(port);
    assert.notEqual(/nonce-([^']+)/.exec(second.headers['content-security-policy'])[1], nonce, 'a fresh nonce per response');
    const missing = await call(port, { path: '/etc/passwd' });
    assert.equal(missing.status, 404);
    assert.equal(missing.json.ok, false);
  });
});

test('requests addressed to another host name, from another origin, or without JSON are refused', async () => {
  await withServer({}, async (port) => {
    const rebinding = await call(port, { headers: { Host: `evil.example:${port}` } });
    assert.equal(rebinding.status, 421);
    assert.equal((await call(port, { headers: { Host: `localhost:${port}` } })).status, 200);
    const cross = await post(port, '/api/screen', { sector: 'hospitality', metro: 'Austin' }, { Origin: 'https://evil.example' });
    assert.equal(cross.status, 403);
    const formPost = await call(port, { method: 'POST', path: '/api/lint', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'text=hi' });
    assert.equal(formPost.status, 415);
    assert.equal((await call(port, { path: '/api/screen' })).status, 405);
    const notJson = await call(port, { method: 'POST', path: '/api/screen', headers: { 'Content-Type': 'application/json' }, body: '{nope' });
    assert.equal(notJson.status, 400);
    assert.match(notJson.json.error, /not valid JSON/);
    const huge = await post(port, '/api/lint', { text: 'x'.repeat(70 * 1024) }).catch((e) => ({ status: 'reset', error: e }));
    assert.ok(huge.status === 400 || huge.status === 'reset', `oversized body refused (${huge.status})`);
  });
});

test('POST /api/screen runs screenBasis60s live and validates its input', async () => {
  await withServer({}, async (port) => {
    const res = await post(port, '/api/screen', { sector: 'hospitality', metro: 'Austin', balance: 9000000, size: 110, noi: 700000, maturityDate: '2027-02-01', holderKind: 'bank' });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.error, null);
    assert.equal(res.json.data.result.verdict, 'PRIORITY_CHASE');
    assert.equal(res.json.data.result.metrics.debtPerUnit, 81818);
    assert.match(res.json.data.text, /60-SECOND BASIS TRIAGE/);

    const out = await post(port, '/api/screen', { sector: 'industrial', metro: 'Austin' });
    assert.equal(out.status, 400);
    assert.match(out.json.error, /sector must be one of/);
    assert.equal((await post(port, '/api/screen', { sector: 'retail' })).json.error, 'metro is required.');
    assert.match((await post(port, '/api/screen', { sector: 'retail', metro: 'Austin', balance: '9M' })).json.error, /balance must be a non-negative number/);
    assert.match((await post(port, '/api/screen', { sector: 'retail', metro: 'Austin', maturityDate: '02/01/2027' })).json.error, /YYYY-MM-DD/);
    assert.match((await post(port, '/api/screen', [1, 2])).json.error, /JSON object/);
  });
});

test('POST /api/ownership resolves who owns what live (OREO vs. SBA 504 vs. CMBS)', async () => {
  await withServer({}, async (port) => {
    const oreo = await post(port, '/api/ownership', { assetId: 'inv-oreo', titleEntity: 'Example Bank OREO LLC', foreclosedToLender: true, hasTitleUpdate: true });
    assert.equal(oreo.status, 200);
    assert.equal(oreo.json.data.result.capitalStructure, 'oreo_fee_simple');
    assert.equal(oreo.json.data.result.verificationStatus, 'verified_current');
    assert.match(oreo.json.data.text, /WHO OWNS WHAT/);
    const sba = await post(port, '/api/ownership', { recordedLender: 'Example Community Bank', sba504FirstLien: true, holderKind: 'bank' });
    assert.equal(sba.json.data.result.capitalStructure, 'sba_504_first_lien');
    assert.equal(sba.json.data.result.verificationStatus, 'recorded_only');
    const cmbs = await post(port, '/api/ownership', { cmbsTrustCik: '1234567', specialServicer: 'Example Special Servicing LLC', asOf: '2026-11-01' });
    assert.equal(cmbs.json.data.result.capitalStructure, 'cmbs_trust');
    const bad = await post(port, '/api/ownership', { foreclosedToLender: 'yes' });
    assert.equal(bad.status, 400);
    assert.match(bad.json.error, /true or false/);
  });
});

test('POST /api/linkedin drafts a human-send-only note and POST /api/lint flags tourist language', async () => {
  await withServer({}, async (port) => {
    const draft = await post(port, '/api/linkedin', { seat: 'special_assets', stage: 'connect', metro: 'Phoenix', sector: 'hospitality', targetFirstName: 'Jordan' });
    assert.equal(draft.status, 200);
    const d = draft.json.data.result;
    assert.equal(d.deliveryMode, 'HUMAN_PRINCIPAL_MANUAL_SEND_ONLY');
    assert.match(d.draftText, /Jordan/);
    assert.equal(d.metro.label, 'Phoenix');
    assert.ok(['PASS', 'WARN', 'BLOCK'].includes(d.lint.verdict));
    const unknownMetro = await post(port, '/api/linkedin', { seat: 'broker', metro: 'Boise' });
    assert.equal(unknownMetro.status, 400);
    assert.match(unknownMetro.json.error, /Unknown metro/);
    assert.equal((await post(port, '/api/linkedin', { seat: 'wholesaler', metro: 'Austin' })).status, 400);

    const lint = await post(port, '/api/lint', { text: 'Motivated seller? We wholesale distressed opportunity deals fast!', seat: 'broker', stage: 'dm' });
    assert.equal(lint.status, 200);
    assert.equal(lint.json.data.result.verdict, 'BLOCK');
    assert.ok(lint.json.data.result.issues.some((i) => i.code === 'WHOLESALER_SLANG'));
    assert.match(lint.json.data.text, /Veteran Voice Check: BLOCK/);
    assert.equal((await post(port, '/api/lint', { text: '   ' })).json.error, 'text is required.');
  });
});

test('validateInput keeps only known fields and rejects overlong text', () => {
  assert.deepEqual(validateInput('lint', { text: ' hi ', seat: 'broker', extra: 'dropped' }), { text: 'hi', seat: 'broker' });
  assert.throws(() => validateInput('lint', { text: 'x'.repeat(5001) }), /longer than 5000/);
  assert.throws(() => validateInput('nope', {}), /Unknown request kind/);
});

test('the workbench and its script stay clear of restricted folders, sending modules and dynamic loading', () => {
  const NAMED = /['"`]deals['"`/]|deals-[a-z]+\.mjs|dealgrade|dealstages|\/(?:deals|underwrite|comps|dealfields)\.mjs|dealLoads|dealShowLoads|dealStartLoads|LOADS\.deal/;
  const tabModules = readdirSync(join(REPO, 'src')).filter((f) => /^workbench-.*\.mjs$/.test(f)).map((f) => `src/${f}`);
  assert.ok(tabModules.length >= 6, 'the shell\'s own modules are checked too');
  for (const rel of ['src/sourcer-workbench.mjs', 'scripts/sourcer-ui.mjs', 'src/ic-memo.mjs', ...tabModules]) {
    const text = readFileSync(join(REPO, rel), 'utf8');
    assert.doesNotMatch(text, NAMED, rel);
    assert.doesNotMatch(text, /\bimport\s*\(|\brequire\s*\(/, rel);
    assert.doesNotMatch(text, /from '[^']*(?:model|gmailsend|sendgate|mailbox|draft|research|senders|contactbook|people|calls|sweep|triage|score|routes)\.mjs'/, rel);
    assert.doesNotMatch(text, /writeFileSync|appendFileSync|mkdirSync|renameSync|rmSync|unlinkSync/, `${rel} writes nothing`);
  }
  const script = readFileSync(join(REPO, 'scripts/sourcer-ui.mjs'), 'utf8');
  assert.doesNotMatch(script, /dataDir\(/, 'the script never creates OUTBOUND_DATA_DIR');
  assert.match(script, /createWorkbenchServer/);
});
