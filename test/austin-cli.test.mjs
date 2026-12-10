// The real command line for Austin (outbound sources run austin ...), with fetch replaced by one that records and fails: the pull, --force and the spike refuse before any request
// while config.json records no decision; the file import is not gated and makes no request either.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { makeDir, put } from './kit.mjs';
import { manyRows } from './austin-kit.mjs';
import { NOT_DECIDED } from '../src/austin.mjs';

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
