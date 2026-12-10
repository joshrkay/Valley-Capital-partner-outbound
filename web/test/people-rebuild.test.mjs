// "Rebuild this list" on a bank's people card (web/lib/people-actions.mjs, web/lib/ops.mjs queuePeopleBuild and peopleJobState) and the Status page's line for
// the people.build job (web/lib/status-view.mjs). Fakes for the client and the jobs read; no network, no browser. Invented names only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rebuild, MESSAGES } from '../lib/people-actions.mjs';
import * as ops from '../lib/ops.mjs';
import { jobResultLine } from '../lib/status-view.mjs';

const WEB = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => readFileSync(join(WEB, p), 'utf8');
const KEY = 'fdic:99999';
const fd = (o) => ({ get: (k) => o[k] ?? null });
function harness({ jobs = [], known = [KEY], refuse = null, denied = false } = {}) {
  const seen = { queued: [], flash: [], redirect: [] };
  const client = { candidate: async (k) => (known.includes(k) ? { key: k, name: 'Acme Community Bank' } : null), enqueue: async (kind, params) => { if (refuse) throw new Error(refuse); seen.queued.push([kind, params]); return 1; } };
  const rest = { jobs: async () => jobs };
  const redirect = (to) => { seen.redirect.push(to); throw new Error(`NEXT_REDIRECT ${to}`); };
  const deps = { requirePrincipal: async () => (denied ? { denied: true } : { denied: false, client, rest }), flash: async (k, t) => seen.flash.push([k, t]), redirect };
  return { seen, run: (o) => rebuild(fd(o), deps).catch((e) => String(e.message)) };
}

test('a valid bank key queues exactly people.build with { bank } and goes back to the bank page with one plain line', async () => {
  const h = harness();
  assert.equal(await h.run({ key: KEY }), `NEXT_REDIRECT /candidates/${encodeURIComponent(KEY)}`);
  assert.deepEqual(h.seen.queued, [['people.build', { bank: KEY }]]);
  assert.deepEqual(h.seen.flash, [['ok', 'Rebuild queued. The worker runs hourly; this list updates after it runs.']]);
});

test('a malformed key, a key the page does not know, other parameters and a signed-out caller queue nothing', async () => {
  for (const key of ['fdic:abc', 'fdic:', 'acme', '', 'fdic:99999 ', 'fdic:123456789012', 'fdic:99999&kind=score.run', '../x']) {
    const h = harness();
    await h.run({ key, kind: 'score.run', params: '{}', all: '1' });
    assert.deepEqual(h.seen.queued, [], JSON.stringify(key));
    assert.equal(h.seen.flash[0][0], 'error');
  }
  const unknown = harness({ known: [] });
  await unknown.run({ key: KEY });
  assert.deepEqual(unknown.seen.queued, [], 'a well-formed key that is not a bank on this page');
  const out = harness({ denied: true });
  assert.equal(await out.run({ key: KEY }), 'NEXT_REDIRECT /login');
  assert.deepEqual([out.seen.queued, out.seen.flash], [[], []]);
  const extra = harness();
  await extra.run({ key: KEY, kind: 'score.run', bank: 'fdic:11111', params: '{"all":true}' });
  assert.deepEqual(extra.seen.queued, [['people.build', { bank: KEY }]], 'only { bank } for this key can be queued');
});

test('no duplicate: this bank queued, this bank running, and every bank queued are each answered "A rebuild is already queued."', async () => {
  for (const jobs of [[{ kind: 'people.build', status: 'queued', params: { bank: KEY } }], [{ kind: 'people.build', status: 'running', params: { bank: KEY } }], [{ kind: 'people.build', status: 'queued', params: {} }], [{ kind: 'people.build', status: 'running', params: null }]]) {
    const h = harness({ jobs });
    await h.run({ key: KEY });
    assert.deepEqual(h.seen.queued, [], JSON.stringify(jobs));
    assert.deepEqual(h.seen.flash, [['ok', 'A rebuild is already queued.']]);
  }
  // Another bank's job, a finished or failed job, and another kind do not stop it.
  const h = harness({ jobs: [{ kind: 'people.build', status: 'queued', params: { bank: 'fdic:11111' } }, { kind: 'people.build', status: 'done', params: { bank: KEY } }, { kind: 'people.build', status: 'failed', params: {} }, { kind: 'score.run', status: 'queued', params: {} }] });
  await h.run({ key: KEY });
  assert.deepEqual(h.seen.queued, [['people.build', { bank: KEY }]]);
});

test('a database refusal of the kind says the migration is not applied; no database or engine text is shown', async () => {
  const h = harness({ refuse: 'new row for relation "jobs" violates check constraint "jobs_kind_check" at fdic:99999 Jordan Sample' });
  await h.run({ key: KEY });
  assert.deepEqual(h.seen.flash, [['error', 'The rebuild job is not set up yet: the migration 20261210120000_jobs_people.sql has not been applied.']]);
  const other = harness({ refuse: 'connection reset by acmebank.test for Jordan Sample' });
  await other.run({ key: KEY });
  assert.deepEqual(other.seen.flash, [['error', MESSAGES.failed[1]]]);
  for (const [, text] of [...h.seen.flash, ...other.seen.flash]) assert.doesNotMatch(text, /Jordan|acmebank|fdic:|constraint|reset/);
});

test('the card shows the latest people.build job that covers this bank, in plain words, from the jobs the Status page reads', async () => {
  const job = (o) => ({ kind: 'people.build', params: { bank: KEY }, created_at: '2026-12-09T10:00:00Z', ...o });
  const state = (jobs) => ops.peopleJobState({ jobs: async () => jobs }, KEY);
  assert.equal(await state([]), null);
  assert.equal((await state([job({ status: 'queued' })])).line, 'A rebuild is queued.');
  assert.equal((await state([job({ status: 'running' })])).line, 'A rebuild is running.');
  assert.equal((await state([job({ status: 'done', finished_at: '2026-12-09T11:00:00Z', result: { built: 1 } })])).line, 'The last rebuild finished on 2026-12-09.');
  assert.equal((await state([job({ status: 'failed', finished_at: '2026-12-09T11:00:00Z', result: { reason: 'suppression_unreadable' } })])).line, 'The last rebuild failed (2026-12-09): the suppression list cannot be read, so nothing was built.');
  assert.match((await state([job({ status: 'failed', finished_at: '2026-12-09T11:00:00Z', result: { failedBy: { directory_unreadable: 1 } } })])).line, /directory file cannot be read/);
  assert.equal((await state([job({ status: 'queued', params: { bank: 'fdic:11111' } }), job({ status: 'done', finished_at: '2026-12-01T00:00:00Z' })])).status, 'done', 'another bank\'s job is skipped');
  assert.equal((await state([job({ status: 'queued', params: {} })])).status, 'queued', 'an all-banks job covers it');
  assert.equal(await ops.peopleJobState({ jobs: async () => { throw new Error('boom'); } }, KEY), null, 'a failed read hides only the line');
  const page = src('app/candidates/[key]/page.jsx');
  assert.match(page, /peopleJobState\(ctx\.rest, d\.item\.key\)/);
  assert.match(src('app/candidates/[key]/people.jsx'), /name="key" value=\{bankKey\}/);
  assert.match(src('app/candidates/[key]/people-actions.js'), /rebuild\(fd, \{ requirePrincipal: \(\) => requirePrincipal\(\), flash, redirect \}\)/);
});

test('the Status page line for people.build: a success from the counts, a partial failure, and each failure code in plain words', () => {
  const line = (status, result) => jobResultLine({ kind: 'people.build', status, result });
  assert.equal(line('done', { built: 3, failed: 0, records: 12, suppressed: 2 }), 'Done: 3 banks built, 12 people, 2 hidden by the suppression list.');
  assert.equal(line('done', { built: 1, failed: 0, records: 1, suppressed: 0 }), 'Done: 1 bank built, 1 person.');
  assert.equal(line('failed', { built: 3, failed: 1, records: 12, suppressed: 2, failedBy: { directory_unreadable: 1 } }), 'Failed: a bank\'s directory file cannot be read, so it was left as it was (3 banks built, 12 people, 2 hidden by the suppression list, 1 bank failed).');
  const words = { bad_parameters: /request it does not accept/, suppression_unreadable: /suppression list cannot be read/, directory_unreadable: /directory file cannot be read/, conflict: /data changed while it ran/, nothing_to_build: /nothing to build/, error: /another reason/ };
  for (const [code, re] of Object.entries(words)) {
    assert.match(line('failed', { reason: code }), re, code);
    assert.match(line('failed', { built: 0, failed: 1, failedBy: { [code]: 1 } }), re, code);
    assert.doesNotMatch(line('failed', { reason: code }), new RegExp(code));
  }
  assert.match(line('failed', { failedBy: { somethingNew: 1 } }), /another reason/);
  assert.doesNotMatch(line('failed', { reason: 'x_unknown' }), /x_unknown/);
  assert.equal(jobResultLine({ kind: 'score.run', status: 'failed', result: { error: 'boom' } }), 'Failed: boom', 'other kinds are unchanged');
});

test('nothing personal is added: the action file names no person field, and the redirect and parameters are the bank key only', () => {
  const a = src('lib/people-actions.mjs').split('\n').filter((l) => !l.trimStart().startsWith('//')).join('\n');
  assert.doesNotMatch(a, /\.name\b|title|\.url\b|host|error\.message|e\.message/);
  const o = src('lib/ops.mjs');
  const body = o.slice(o.indexOf('export async function queuePeopleBuild'), o.indexOf('export async function peopleJobState'));
  assert.match(body, /client\.enqueue\('people\.build', \{ bank: key \}\)/);
  assert.ok([...body.matchAll(/return \{ status: ([^}]*) \}/g)].every((m) => /^'[a-z_]+'$/.test(m[1].trim())), 'every result is a fixed code');
});
