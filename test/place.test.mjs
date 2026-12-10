// The helpers Denver and Austin share (src/place.mjs, src/sources/place.mjs): the strict readers, the decision gate's reader, the byte-cap seal, the drop-share check, the
// request core and the write order. Invented values only; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { makeDir } from './kit.mjs';
import { UNREADABLE, NOT_ON_LIST, looksPersonal, text, closedFrom, num, validYmd, ymdOf, yearsBack, addrNumber, zip5, shardName, placeDecision, docHead, sealBytes, dropShareProblem } from '../src/place.mjs';
import { refusal, failure, askPlace, storeShards, csvRows } from '../src/sources/place.mjs';

test('the readers: text fits its pattern or is unreadable; a phone or email is unreadable unless the personal check is skipped; blank is none', () => {
  assert.equal(text('  quillon  way ', /^[A-Z ]+$/, { upper: true }), 'QUILLON WAY');
  assert.equal(text('', /^.*$/), null);
  assert.equal(text(null, /^.*$/), null);
  assert.equal(text(7, /^.*$/), UNREADABLE);
  assert.equal(text('x@example.test', /^.*$/), UNREADABLE);
  assert.equal(text('call 303-555-0100', /^.*$/), UNREADABLE);
  assert.equal(text('9000-000001 BP', /^\d{4}-\d{6} BP$/), UNREADABLE, 'the general check reads ten digits as a phone');
  assert.equal(text('9000-000001 BP', /^\d{4}-\d{6} BP$/, { personal: false }), '9000-000001 BP');
  assert.equal(looksPersonal('a@b.test'), true);
  assert.equal(closedFrom('final', ['Final', 'Active']), 'Final');
  assert.equal(closedFrom('Surname', ['Final']), NOT_ON_LIST);
  assert.equal(closedFrom(' ', ['Final']), null);
  assert.equal(num(5), 5);
  assert.equal(num(-1), UNREADABLE);
  assert.equal(num('5'), UNREADABLE);
  assert.equal(num(0, { zeroIsNone: true }), null);
  assert.equal(addrNumber('4417'), 4417);
  assert.equal(addrNumber('44x'), UNREADABLE);
  assert.equal(zip5('78701-1234'), '78701');
  assert.equal(zip5('7870'), UNREADABLE);
  assert.equal(shardName(3), '03');
  assert.equal(validYmd('2026-02-30'), false);
  assert.equal(validYmd('2026-02-28'), true);
  assert.equal(ymdOf(new Date('2026-12-12T10:00:00Z')), '2026-12-12');
  assert.equal(yearsBack('2026-12-12', 10), '2016-12-12');
  assert.deepEqual(docHead({ pullId: 'p', now: new Date('2026-12-12T10:00:00Z') }), { schema: 1, pullId: 'p', pulledOn: '2026-12-12' });
});

test('the decision reader: enabled true and a dated decision with text after the colon; nothing else opens it; no environment variable does', () => {
  const S = 'nothing was requested';
  const ok = { place: { x: { enabled: true, decided: "A principal's decision of 2027-01-05: the terms allow it." } } };
  assert.deepEqual(placeDecision(ok, 'x', S), { allowed: true, reason: null });
  const saved = process.env.PLACE_X_ENABLED; process.env.PLACE_X_ENABLED = 'true';
  try { assert.equal(placeDecision({}, 'x', S).allowed, false); } finally { if (saved === undefined) delete process.env.PLACE_X_ENABLED; else process.env.PLACE_X_ENABLED = saved; }
  for (const bad of [undefined, {}, { place: {} }, { place: { x: { enabled: true } } }, { place: { x: { enabled: false, decided: ok.place.x.decided } } }, { place: { y: ok.place.x } },
    { place: { x: { enabled: true, decided: "A principal's decision of 2027-01-05:" } } }, { place: { x: { enabled: true, decided: "A principal's decision of 2027-01-05:   " } } },
    { place: { x: { enabled: true, decided: "A principal's decision of 2027-02-30: yes" } } }, { place: { x: { enabled: true, decided: "a principal's decision of 2027-01-05: yes" } } }, { place: { x: { enabled: 'true', decided: ok.place.x.decided } } }]) {
    assert.deepEqual(placeDecision(bad, 'x', S), { allowed: false, reason: S }, JSON.stringify(bad));
  }
});

test('the seal counts the bytes the way the stored set is counted, and refuses over the cap; the drop share names its reason', () => {
  const docs = { a: { k: 1 }, b: { k: 2 } };
  const state = { kind: 's', bytes: 0 };
  const r = sealBytes(docs, state, 1000);
  assert.deepEqual([r.ok, r.bytes], [true, Buffer.byteLength('{"k":1}') * 2 + Buffer.byteLength('{"kind":"s","bytes":0}') + 8]);
  assert.equal(state.bytes, r.bytes);
  const big = sealBytes(docs, { bytes: 0 }, 10);
  assert.equal(big.ok, false);
  assert.match(big.problem, /^this would store \d+ bytes, over the cap of 10$/);
  assert.equal(dropShareProblem({ dropped: 1, read: 100, noun: 'permits', reason: 'date', max: 2 }), null);
  assert.equal(dropShareProblem({ dropped: 3, read: 100, noun: 'permits', reason: 'date', max: 2 }), '3 of 100 permits (3 percent) were dropped for an unreadable date, over the limit of 2 percent');
  assert.equal(dropShareProblem({ dropped: 0, read: 0, noun: 'permits', reason: 'date', max: 0 }), null);
});

test('the request core refuses outside the grammar before any request, reduces a failure to one sentence, and never returns response text', async () => {
  const rules = { base: 'https://example.test', host: 'example.test', userAgent: 'Public-data research client', timeoutMs: 1000, retries: 0, maxBytes: 100 };
  const tally = { requests: 0 };
  const calls = [];
  const fetchImpl = async (u) => { calls.push(String(u)); return { status: 500, ok: false, headers: { get: () => null }, text: async () => 'SECRET MARKER' }; };
  const ctx = { fetchImpl, sleep: async () => {}, pace: async () => {}, tally };
  const target = (r, q) => ({ url: `${r.base}/${q.path}`, params: q.params });
  await assert.rejects(askPlace(rules, { id: 'x', path: 'a', params: {} }, ctx, { problems: () => ['nope'], target }), (e) => e.reason === 'outside_grammar' && !/SECRET/.test(e.message));
  assert.deepEqual([tally.requests, calls.length], [0, 0]);
  await assert.rejects(askPlace(rules, { id: 'x', path: 'a', params: {} }, ctx, { problems: () => [], target }), (e) => e.message === 'x: HTTP 500 from https://example.test/a' && !/SECRET/.test(e.message));
  assert.equal(failure(new Error('SECRET MARKER')), 'The request failed (a network error)');
  assert.equal(refusal('r', 'm').reason, 'r');
});

test('the shards are written first and the state last; a refused build writes nothing; the CSV reader keeps quotes', () => {
  const dir = makeDir();
  const order = [];
  const built = { ok: true, bytes: 5, counts: {}, docs: { 'p/state.json': { s: 1 }, 'p/b.json': { b: 1 }, 'p/a.json': { a: 1 } } };
  const r = storeShards({ dir, built, statePath: 'p/state.json' });
  assert.deepEqual([r.written, r.refused], [3, false]);
  for (const f of ['p/a.json', 'p/b.json', 'p/state.json']) { assert.ok(existsSync(join(dir, f))); order.push(JSON.parse(readFileSync(join(dir, f), 'utf8'))); }
  const none = storeShards({ dir: makeDir(), built: { ok: false, problems: ['x'], counts: {} }, statePath: 'p/state.json' });
  assert.deepEqual([none.written, none.refused], [0, true]);
  assert.deepEqual(csvRows('a,"b,c"\n1,"x ""y"""\n'), [['a', 'b,c'], ['1', 'x "y"']]);
});
