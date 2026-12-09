// PRD E7-S3 and rule B.6.5 item 6, for the people directory: a deletion request removes the person's record from every bank's directory by its
// hash, redacts their name in the quotes and titles of other records, drops a source whose page address names them, leaves their hash on no
// list, and suppression stops a later build from writing them again. Invented people only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { put } from './kit.mjs';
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

// A world where Jordan Sample is named in both banks' directories, and in other people's records at Acme.
function seed() {
  const dir = world({ extraFindings: [
    finding('F30', { source_url: 'https://acmebank.test/team/jordan-sample-profile', quote: 'Lee Newcomer, Chief Financial Officer, Acme Community Bank', entities: [person('Lee Newcomer', 'Chief Financial Officer')] }),
    finding('F31', { source_url: 'https://acmebank.test/team/lee-newcomer', quote: 'Lee Newcomer, Chief Financial Officer, Acme Community Bank, who works with Jordan Sample on funding', entities: [person('Lee Newcomer', 'Chief Financial Officer')] }),
    finding('F32', { source_url: 'https://news.test/jordan-sample-moves', quote: 'Pat Example, Vice President of Acme Community Bank', entities: [person('Pat Example', 'Vice President')] }),
  ] });
  buildPeople({ dir, institutionKey: KEY, rules: R, now: NOW });
  buildPeople({ dir, institutionKey: OTHER, rules: R, now: NOW });
  return dir;
}
const forget = (dir, over = {}) => forgetPerson({ dir, id: 'acme-bank', by: 'Pat Example', reason: 'deletion request', confirm: CONFIRM, rules: R, now: NOW, ...over });

test('LOADS.forget covers people/', () => {
  for (const p of ['people/fdic-99999.json', 'people/fdic-11111.json']) assert.ok(LOADS.forget.some((x) => covers(x, p)), p);
});

test('forgetting a person removes their record from every bank\'s directory by its hash, and their hash from the rejected lists', () => {
  const dir = seed();
  assert.ok(names(doc(dir)).includes('Jordan Sample') && names(doc(dir, 'fdic-11111')).includes('Jordan Sample'));
  const other = doc(dir, 'fdic-11111');
  put(dir, 'people/fdic-11111.json', { ...other, rejected: [jordan(OTHER), jordan(KEY)].sort() });
  const r = forget(dir);
  assert.equal(r.counts.people, 2, 'both directories changed');
  for (const f of ['fdic-99999', 'fdic-11111']) {
    const d = doc(dir, f);
    assert.ok(!names(d).includes('Jordan Sample'), f);
    assert.deepEqual(d.rejected, f === 'fdic-99999' ? [] : d.rejected.filter((h) => ![jordan(OTHER), jordan(KEY)].includes(h)), `${f}: their hash is on no list`);
    const text = JSON.stringify(d);
    assert.ok(!text.includes(jordan(KEY)) && !text.includes(jordan(OTHER)), `${f}: their hash appears nowhere`);
  }
  assert.deepEqual(doc(dir, 'fdic-11111').rejected, [], 'the other bank\'s rejected list lost their hash too');
  // Everyone else stays, derived again from the sources left.
  assert.deepEqual(names(doc(dir)), ['Lee Newcomer', 'Pat Example', 'Robin Lee', 'Sam Example']);
  const log = readFileSync(join(dir, 'audit.jsonl'), 'utf8');
  assert.match(log, /"type":"person_forgotten"/);
  assert.doesNotMatch(log, /Jordan|Sample|sha256/, 'the audit log holds counts only');
});

test('their name is redacted in a quote of another record, and a source whose page address names them goes with it', () => {
  const dir = seed();
  const before = JSON.stringify(doc(dir));
  assert.match(before, /works with Jordan Sample on funding/);
  assert.match(before, /jordan-sample-profile/);
  forget(dir);
  const after = doc(dir);
  const text = JSON.stringify(after);
  assert.doesNotMatch(text, /Jordan|Sample/, 'no part of the name is left');
  const lee = after.people.find((p) => p.name === 'Lee Newcomer');
  assert.match(lee.sources.find((s) => /who works with/.test(s.quote)).quote, /who works with \[removed\] on funding/);
  assert.ok(!lee.sources.some((s) => /jordan-sample-profile/.test(s.url)), 'a link that names them is dropped, not half redacted');
  assert.ok(lee.sources.length >= 1 && lee.title === 'Chief Financial Officer', 'the person stays, derived again from what is left');
  assert.equal(lee.seat, 'chief_financial_officer');
  const pat = after.people.find((p) => p.name === 'Pat Example');
  assert.ok(!pat.sources.some((s) => /jordan-sample-moves/.test(s.url)));
  assert.ok(pat.sources.length >= 1);
});

test('in a directory of another bank only contact details are looked for: the same name there may be someone else, so a quote is not rewritten', () => {
  const dir = seed();
  const other = doc(dir, 'fdic-11111');
  other.people.push({ key: personHashes('Casey Rivers', [OTHER])[0], name: 'Casey Rivers', title: 'Chief Financial Officer', seat: 'chief_financial_officer', firstSeen: '2026-11-01', lastSeen: '2026-11-01', accountId: null,
    sources: [{ url: 'https://samplebank.test/about', host: 'samplebank.test', kind: 'own_site', name: 'Casey Rivers', title: 'Chief Financial Officer', quote: 'Casey Rivers, Chief Financial Officer, reports to Jordan Sample', pageDate: '2026-11', retrievedAt: '2026-11-01', quoteChecked: true, from: 'brief', ref: 'x:F1' }] });
  put(dir, 'people/fdic-11111.json', other);
  forget(dir);
  const casey = doc(dir, 'fdic-11111').people.find((p) => p.name === 'Casey Rivers');
  assert.match(casey.sources[0].quote, /reports to Jordan Sample/);
});

test('suppression blocks a later build from writing them: not at their own bank, not from a brief or a sweep that still names them', () => {
  const dir = seed();
  forget(dir);
  const sup = readJson(join(dir, 'suppression.json')).entries.find((e) => e.type === 'person');
  assert.ok(sup && !('value' in sup) && sup.hashes.includes(jordan(KEY)), 'suppression holds hashes, never the name');
  // The sweep and the brief at Acme were scrubbed by the deletion; put the name back in both, as a later run would.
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

test('a request again for the same person changes nothing, and a directory with nothing of them is left alone', () => {
  const dir = seed();
  forget(dir);
  const once = JSON.stringify([doc(dir), doc(dir, 'fdic-11111')]);
  const r = forget(dir, { name: 'Jordan Sample' });   // the account's person is already cleared: name them
  assert.equal(r.counts.people ?? 0, 0);
  assert.equal(JSON.stringify([doc(dir), doc(dir, 'fdic-11111')]), once);
  // A request with no directory at all is fine.
  const bare = world({ sweep: false });
  assert.equal(forget(bare).counts.people ?? 0, 0);
});

test('the command line\'s run, a unit of work with exactly the deletion\'s load list, can reach and rewrite every directory', async () => {
  const dir = seed();
  const rej = rejectPerson({ dir, institutionKey: KEY, key: doc(dir).people.find((p) => p.name === 'Robin Lee').key, by: 'Pat Example' });
  assert.equal(rej.rejected, 1);
  const r = await forgetInFolder({ dir, id: 'acme-bank', by: 'Pat Example', reason: 'deletion request', confirm: CONFIRM, rules: R, now: NOW });
  assert.equal(r.counts.people, 2);
  assert.ok(!names(doc(dir)).includes('Jordan Sample'));
  assert.equal(doc(dir).rejected.length, 1, 'a rejected person who is someone else stays rejected');
});
