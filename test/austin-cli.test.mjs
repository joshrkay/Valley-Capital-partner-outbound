// The real command line for Austin (outbound sources run austin ...), with fetch replaced by one that records and fails: the pull, --force and the spike refuse before any request
// while config.json records no decision; the file import is not gated and makes no request either.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { makeDir, put } from './kit.mjs';
import { manyRows } from './austin-kit.mjs';
import { NOT_DECIDED, TERMS_CHANGED } from '../src/austin.mjs';

const REPO = new URL('..', import.meta.url).pathname;
const PRELOAD = join(REPO, 'test', 'austin-cli-preload.mjs');
const walk = (d) => (existsSync(d) ? readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; }) : []);
function cli(dir, args, log) {
  const env = { PATH: process.env.PATH, OUTBOUND_DATA_DIR: dir, FAKE_LOG: log, AUSTIN_ENABLED: 'true' };   // an environment variable does not open the gate
  try { return { out: execFileSync(process.execPath, ['--import', PRELOAD, join(REPO, 'cli.mjs'), ...args], { env, encoding: 'utf8', stdio: 'pipe' }), err: '', code: 0 }; } catch (e) { return { out: String(e.stdout), err: String(e.stderr), code: e.status }; }
}
const logOf = (log) => (existsSync(log) ? readFileSync(log, 'utf8') : '');

test('the pull, --force and the spike refuse with one sentence and make no request while config.json records no decision', () => {
  for (const args of [['sources', 'run', 'austin'], ['sources', 'run', 'austin', '--force'], ['sources', 'run', 'austin', '--spike']]) {
    const dir = makeDir(), log = join(makeDir(), 'requests.log');
    const r = cli(dir, args, log);
    assert.notEqual(r.code, 0, args.join(' '));
    assert.ok((r.out + r.err).includes(NOT_DECIDED), r.out + r.err);
    assert.equal(logOf(log), '', 'no request');
    assert.deepEqual(walk(join(dir, 'place')), []);
  }
  const bad = cli(makeDir(), ['sources', 'run', 'austin', '--force', 'no'], join(makeDir(), 'l'));
  assert.notEqual(bad.code, 0);
  assert.match(bad.out + bad.err, /--force takes no value/);
  const noDir = cli(makeDir(), ['sources', 'run', 'austin', '--from-file'], join(makeDir(), 'l'));
  assert.notEqual(noDir.code, 0);
});

test('the file import is not gated, reads only named columns and makes no request', () => {
  const dir = makeDir(), from = makeDir(), log = join(makeDir(), 'requests.log');
  put(from, 'permits.json', manyRows(50).map((r) => ({ ...r, contractor_full_name: 'JORDAN SAMPLE', applicant_org: 'SAMPLE HOLDINGS', description: 'tenant PAT EXAMPLE' })));
  const r = cli(dir, ['sources', 'run', 'austin', '--from-file', from], log);
  assert.equal(r.code, 0, r.out + r.err);
  const out = JSON.parse(r.out.slice(r.out.indexOf('{')));
  assert.deepEqual([out.outcome, out.action, out.counts.permitsStored], ['ok', 'import', 50]);
  assert.equal(logOf(log), '');
  const all = walk(join(dir, 'place')).map((f) => readFileSync(f, 'utf8')).join('\n') + r.out;
  assert.doesNotMatch(all, /JORDAN|HOLDINGS|PAT EXAMPLE|tenant/);
  assert.ok(existsSync(join(dir, 'place/austin/state.json')));
  const missing = cli(makeDir(), ['sources', 'run', 'austin', '--from-file', join(from, 'nope')], join(makeDir(), 'l'));
  assert.notEqual(missing.code, 0);
});

// The spike through the real command line, with the fake City service (test/austin-cli-fake-preload.mjs). The command line reads config.json from the repository root only, so the
// preload answers that one read with the shipped file plus a recorded test decision; the file itself is untouched (and still says enabled false).
function spikeCli(mode) {
  const dir = makeDir(), log = join(makeDir(), 'requests.log');
  const env = { PATH: process.env.PATH, OUTBOUND_DATA_DIR: dir, FAKE_LOG: log, FAKE_MODE: mode };
  let r;
  try { r = { out: execFileSync(process.execPath, ['--import', join(REPO, 'test', 'austin-cli-fake-preload.mjs'), join(REPO, 'cli.mjs'), 'sources', 'run', 'austin', '--spike'], { env, encoding: 'utf8', stdio: 'pipe' }), code: 0 }; } catch (e) { r = { out: String(e.stdout), code: e.status }; }
  return { ...r, requests: logOf(log).split('\n').filter(Boolean), dir };
}
test('the spike through the command line: a changed description stops it after the metadata with the sentence and a non-zero exit; a failed metadata request does too, with no address; good metadata exits 0 with five requests', () => {
  assert.equal(JSON.parse(readFileSync(join(REPO, 'config.json'), 'utf8')).place.austin.enabled, false, 'the shipped file is not the fixture');
  const changed = spikeCli('desc');
  assert.equal(changed.code, 1, changed.out);
  assert.equal(changed.requests.length, 1);
  assert.ok(changed.out.includes(TERMS_CHANGED), changed.out);
  const o = JSON.parse(changed.out);
  assert.deepEqual([o.outcome, o.reason, o.requests, o.metaOk, o.sampled], ['failed', 'terms_changed', 1, false, 0]);
  const down = spikeCli('meta404');
  assert.equal(down.code, 1, down.out);
  assert.equal(JSON.parse(down.out).error, 'The City\'s metadata could not be read (HTTP 404), so nothing more was requested.');
  assert.doesNotMatch(down.out, /https?:|austintexas|\/api\/views/);
  const good = spikeCli('ok');
  assert.equal(good.code, 0, good.out);
  assert.equal(good.requests.length, 5);
  const g = JSON.parse(good.out);
  assert.deepEqual([g.outcome, g.metaOk, g.requests], ['spike', true, 5]);
  assert.deepEqual(walk(join(good.dir, 'place')), []);
});
