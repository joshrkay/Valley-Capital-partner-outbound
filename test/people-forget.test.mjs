// PRD E7-S3 and rule B.6.5 item 6, for the people directory: a deletion request removes the person's record, its sources and its rejected entry at
// their own bank, takes out whole any source that mentions them (nothing half redacted), touches another bank's directory only for contact details,
// tells a principal where a record with the same name key is left to look at, and can never be blocked by this store. Suppression stops a later
// build from writing them again. Invented people only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { makeDir, put } from './kit.mjs';
import { readJson } from '../src/store.mjs';
import { personHashes } from '../src/guard.mjs';
import { LOADS, covers } from '../src/uow.mjs';
import { forgetPerson, forgetInFolder } from '../src/forget.mjs';
import { buildPeople, rejectPerson, seatTable } from '../src/people.mjs';
import { KEY, OTHER, NOW, rules, world, finding, person } from './people-kit.mjs';

const R = rules();
const CONFIRM = 'Acme Community Bank';
const doc = (dir, key = 'fdic-99999') => readJson(join(dir, 'people', `${key}.json`));
const names = (d) => d.people.map((p) => p.name);
const jordan = (k) => personHashes('Jordan Sample', [k])[0];
const F = (id, url, quote, name, role = 'Chief Credit Officer') => finding(id, { source_url: url, quote, entities: [person(name, role)] });

// A world where Jordan Sample is named at both banks, and in other people's records and in other forms at Acme.
function seed() {
  const dir = world({ extraFindings: [
    F('F30', 'https://news.test/jordan-sample-profile', 'Lee Newcomer, Chief Financial Officer, Acme Community Bank', 'Lee Newcomer', 'Chief Financial Officer'),
    F('F31', 'https://acmebank.test/team/lee-newcomer', 'Lee Newcomer, Chief Financial Officer, Acme Community Bank, who works with Jordan Sample on funding', 'Lee Newcomer', 'Chief Financial Officer'),
    F('F33', 'https://acmebank.test/team/lee-profile', 'Lee Newcomer, Chief Financial Officer, Acme Community Bank', 'Lee Newcomer', 'Chief Financial Officer'),
    F('F32', 'https://news.test/pat-moves', 'Pat Example, Vice President of Acme Community Bank, reports to Jordan Sample', 'Pat Example', 'Vice President'),
    F('V1', 'https://news.test/v1', 'Sample, Jordan was named Chief Credit Officer at Acme Community Bank.', 'Sample, Jordan'),
    F('V2', 'https://news.test/v2', 'Jordan Sample-Smith, Chief Credit Officer at Acme Community Bank.', 'Jordan Sample-Smith'),
  ] });
  buildPeople({ dir, institutionKey: KEY, rules: R, now: NOW });
  buildPeople({ dir, institutionKey: OTHER, rules: R, now: NOW });
  return dir;
}
const forget = (dir, over = {}) => forgetPerson({ dir, id: 'acme-bank', by: 'Pat Example', reason: 'deletion request', confirm: CONFIRM, rules: R, now: NOW, ...over });

test('LOADS.forget covers people/', () => {
  for (const p of ['people/fdic-99999.json', 'people/fdic-11111.json']) assert.ok(LOADS.forget.some((x) => covers(x, p)), p);
});

test('at their own bank the record, its sources and its rejected entry go; at another bank nothing is removed and a rejection there stays', () => {
  const dir = seed();
  assert.ok(names(doc(dir)).includes('Jordan Sample') && names(doc(dir, 'fdic-11111')).includes('Jordan Sample'));
  const before = JSON.stringify(doc(dir, 'fdic-11111'));
  // A principal rejected someone else at their own bank, and a hash of the same name at the other bank sits on that bank's list.
  put(dir, 'people/fdic-99999.json', { ...doc(dir), rejected: [jordan(KEY), personHashes('Kim Example', [KEY])[0]].sort() });
  put(dir, 'people/fdic-11111.json', { ...doc(dir, 'fdic-11111'), people: [], rejected: [jordan(OTHER)] });
  const r = forget(dir);
  assert.ok(!names(doc(dir)).includes('Jordan Sample'));
  assert.deepEqual(doc(dir).rejected, [personHashes('Kim Example', [KEY])[0]], 'only their own hash left this bank\'s list');
  assert.deepEqual(doc(dir, 'fdic-11111').rejected, [jordan(OTHER)], 'another bank\'s rejection is never lifted');
  assert.equal(r.counts.people, 1, 'one directory changed');
  assert.equal(r.peopleReview, undefined, 'the other bank\'s record was already rejected there: nothing to look at');
  assert.ok(before.includes('Jordan Sample'));
});

test('a record with the same name at another bank is left, and reported for a principal to look at', () => {
  const dir = seed();
  const other = JSON.stringify(doc(dir, 'fdic-11111'));
  const r = forget(dir);
  assert.deepEqual(r.peopleReview, ['fdic:11111']);
  assert.equal(JSON.stringify(doc(dir, 'fdic-11111')), other, 'that directory is exactly as it was');
  assert.ok(names(doc(dir, 'fdic-11111')).includes('Jordan Sample'));
  const log = readFileSync(join(dir, 'audit.jsonl'), 'utf8');
  assert.doesNotMatch(log, /Jordan|Sample|sha256/, 'the audit log holds counts only');
});

test('nothing is half redacted: a source that mentions them goes whole, a record whose name is theirs in any written form goes, and no "[removed]" is left', () => {
  const dir = seed();
  const before = JSON.stringify(doc(dir));
  assert.match(before, /Sample, Jordan/);
  assert.match(before, /Sample-Smith/);
  assert.match(before, /works with Jordan Sample on funding/);
  forget(dir);
  const after = doc(dir);
  const text = JSON.stringify(after);
  assert.doesNotMatch(text, /Jordan|Sample/, 'no part of the name is left, in any form');
  assert.doesNotMatch(text, /\[removed\]/);
  assert.deepEqual(names(after), ['Lee Newcomer', 'Pat Example', 'Robin Lee', 'Sam Example']);
  const lee = after.people.find((p) => p.name === 'Lee Newcomer');
  assert.ok(lee.sources.length >= 1 && !lee.sources.some((s) => /Jordan|jordan/.test(`${s.quote} ${s.url}`)), 'the sources that named them are gone, the others stay');
  assert.equal(lee.title, 'Chief Financial Officer');
  assert.equal(lee.seat, 'chief_financial_officer', 'derived again from what is left');
  const pat = after.people.find((p) => p.name === 'Pat Example');
  assert.ok(!pat.sources.some((s) => /pat-moves/.test(s.url)), 'the page that said "reports to" them is dropped, not rewritten');
  assert.ok(pat.sources.length >= 1);
});

test('suppression blocks a later build from writing them: not at their own bank, not from a brief or a sweep that still names them', () => {
  const dir = seed();
  forget(dir);
  const sup = readJson(join(dir, 'suppression.json')).entries.find((e) => e.type === 'person');
  assert.ok(sup && !('value' in sup) && sup.hashes.includes(jordan(KEY)), 'suppression holds hashes, never the name');
  const sw = readJson(join(dir, 'sweeps/fdic-99999.json'));
  sw.facts.push({ id: 'F9', topic: 'person', scope: 'category', statement: 's', sourceUrl: 'https://acmebank.test/team/again', sourceDate: '2026-12-02', quote: 'Jordan Sample, Chief Credit Officer', personName: 'Jordan Sample', personTitle: 'Chief Credit Officer', host: 'acmebank.test', primary: true, sourceMatch: 'own_site', quoteCheck: 'verified' });
  put(dir, 'sweeps/fdic-99999.json', sw);
  const rec = readJson(join(dir, 'research/acme-bank.json'));
  rec.findings.push(finding('F40', { source_url: 'https://acmebank.test/leadership/again', quote: 'Jordan Sample, Chief Credit Officer, Acme Community Bank', entities: [person('Jordan Sample', 'Chief Credit Officer')] }));
  put(dir, 'research/acme-bank.json', rec);
  const built = buildPeople({ dir, institutionKey: KEY, rules: R, now: new Date('2026-12-20T12:00:00Z') });
  assert.ok(!names(built.doc).includes('Jordan Sample'));
  assert.ok(built.summary.dropped.suppressed >= 2, 'the fact and the finding were both refused');
  assert.doesNotMatch(readFileSync(join(dir, 'people/fdic-99999.json'), 'utf8'), /Jordan|Sample/);
  assert.doesNotMatch(readFileSync(join(dir, 'people/fdic-99999.json'), 'utf8'), new RegExp(jordan(KEY).slice(7, 30)), 'and no hash of theirs is stored');
  assert.deepEqual(seatTable({ dir, institutionKey: KEY, rules: R, today: '2026-12-21' }).seats.find((s) => s.id === 'chief_credit_officer').holders, []);
});

test('a request again for the same person changes nothing, and a world with no directory is fine', () => {
  const dir = seed();
  forget(dir);
  const once = JSON.stringify([doc(dir), doc(dir, 'fdic-11111')]);
  const r = forget(dir, { name: 'Jordan Sample' });   // the account's person is already cleared: name them
  assert.equal(r.counts.people ?? 0, 0);
  assert.equal(JSON.stringify([doc(dir), doc(dir, 'fdic-11111')]), once);
  assert.equal(forget(world({ sweep: false })).counts.people ?? 0, 0);
});

test('a directory file that cannot be read does not stop the request: it is replaced by an empty one marked damaged, and the result names the file', () => {
  const dir = seed();
  const p = join(dir, 'people/fdic-99999.json');
  writeFileSync(p, readFileSync(p, 'utf8').slice(0, 200));
  const r = forget(dir);
  assert.deepEqual(r.peopleDamaged, ['people/fdic-99999.json']);
  assert.deepEqual(doc(dir), { institutionKey: 'fdic:99999', bankName: '', builtAt: null, people: [], rejected: [], damaged: '2026-12-09' });
  put(dir, 'people/fdic-11111.json', { notADirectory: true });
  assert.deepEqual(forget(dir, { name: 'Jordan Sample' }).peopleDamaged, ['people/fdic-11111.json']);
  assert.equal(forget(dir, { name: 'Jordan Sample' }).peopleDamaged, undefined, 'a marked file is left alone the next time');
  // A build refuses to start from a file it cannot read (the rejected list is only in it), in words; reading it says there is no directory.
  const bad = seed();
  writeFileSync(join(bad, 'people/fdic-99999.json'), '{"people": [');
  assert.throws(() => buildPeople({ dir: bad, institutionKey: KEY, rules: R, now: NOW }), /cannot be read, and the people a principal rejected are kept only in it/);
  assert.equal(seatTable({ dir: bad, institutionKey: KEY, rules: R, today: '2026-12-09' }).damaged, true);
  assert.throws(() => rejectPerson({ dir: bad, institutionKey: KEY, key: jordan(KEY), by: 'Pat Example' }), /cannot be read/);
});

test('a broken people.json never stops a request, and is not read when there is no directory', () => {
  const root = makeDir();
  writeFileSync(join(root, 'people.json'), '{ not json');
  const none = world({ sweep: false });
  assert.equal(forget(none, { peopleRoot: root }).counts.people ?? 0, 0);
  const dir = seed();
  const r = forget(dir, { peopleRoot: root });
  assert.ok(!names(doc(dir)).includes('Jordan Sample'));
  assert.ok(names(doc(dir)).includes('Lee Newcomer'), 'other people are derived again with built-in rules');
  assert.equal(r.counts.people, 1);
});

test('the command line\'s run, a unit of work with exactly the deletion\'s load list, can reach and rewrite every directory', async () => {
  const dir = seed();
  const rej = rejectPerson({ dir, institutionKey: KEY, key: doc(dir).people.find((p) => p.name === 'Robin Lee').key, by: 'Pat Example' });
  assert.equal(rej.rejected, 1);
  const r = await forgetInFolder({ dir, id: 'acme-bank', by: 'Pat Example', reason: 'deletion request', confirm: CONFIRM, rules: R, now: NOW });
  assert.equal(r.counts.people, 1);
  assert.deepEqual(r.peopleReview, ['fdic:11111']);
  assert.ok(!names(doc(dir)).includes('Jordan Sample'));
  assert.equal(doc(dir).rejected.length, 1, 'a rejected person who is someone else stays rejected');
});
