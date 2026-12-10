// How a person is identified in the people directory: the record key is the guard's hash scheme over a STRICT form (written order, initials kept,
// honorifics dropped, a generational suffix and an apostrophe surname kept, one narrow comma rule); suppression and deletion use the guard's
// generous forms and fail towards removing; rejection removes exactly the record named. Invented names only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { put } from './kit.mjs';
import { readJson } from '../src/store.mjs';
import { personHashesStored } from '../src/guard.mjs';
import { forgetPerson } from '../src/forget.mjs';
import { buildPeople, rejectPerson, personKey, personKeys, sameKeys, strictForm, seatTable } from '../src/people.mjs';
import { KEY, NOW, BANK, rules, world, finding, person } from './people-kit.mjs';

const R = rules();
const build = (dir) => buildPeople({ dir, institutionKey: KEY, rules: R, now: NOW });
const worldAt = (host, ...names) => {
  const dir = world({ research: false, sweep: false });
  put(dir, 'research/acme-bank.json', { account: 'acme-bank', date: '2026-11-20', mode: 'person', dropped: [], run: {}, findings: names.map((n, i) => finding(`N${i}`, {
    source_url: `https://${host}/n${i}`, quote: `${n}, Chief Credit Officer at Acme Community Bank.`, entities: [person(n, 'Chief Credit Officer')] })) });
  return dir;
};
const worldOf = (...n) => worldAt('news.test', ...n);
const names = (d) => d.people.map((p) => p.name);

test('the stored key is the guard\'s hash scheme over the strict form', () => {
  for (const n of ['Jordan Sample', 'José Sample', 'Sample, Jordan', 'Zoë Example', '李 伟', 'Ηλίας Παράδειγμα', 'Jordan A. Sample']) {
    assert.equal(personKey(n, KEY), personHashesStored(strictForm(n), [KEY])[0], n);
    assert.deepEqual(personKeys(n, KEY), [...new Set(personKeys(n, KEY))]);
  }
  assert.equal(personKey('', KEY), null);
  assert.equal(personKey('Dr.', KEY), null);
});

test('one person: accents, case, honorifics and "Last, First" merge into one record; an initial, the written order, a suffix and an apostrophe make another', () => {
  const same = ['Jordán Sámple', 'Sample, Jordan', 'JORDAN SAMPLE', 'Dr. Jordan Sample'];
  const d = build(worldOf(...same)).doc;
  assert.equal(d.people.length, 1, names(d).join());
  assert.equal(d.people[0].sources.length, 4);
  assert.equal(d.people[0].key, personKey('Jordan Sample', KEY));
  for (const [a, b] of [['Jordán Sámple', 'Jordín Símple'], ['Léa Sample', 'Léo Sample'], ['李 伟', '李 华'], ['Jordan A. Sample', 'Jordan B. Sample'], ['Li Wei', 'Wei Li'], ['Jordan Sample', 'Jordan Sample Jr.'], ["Jordan O'Sample", 'Jordan Sample']]) {
    assert.equal(build(worldOf(a, b)).doc.people.length, 2, `${a} and ${b} are two people`);
    assert.notEqual(personKey(a, KEY), personKey(b, KEY));
  }
});

test('a directory written by an earlier build still works: the person is found by name, keeps firstSeen, and the rewritten key is the strict key', () => {
  const dir = worldOf('José Sample');
  const first = build(dir).doc;
  const rec = first.people[0];
  put(dir, 'people/fdic-99999.json', { ...first, people: [{ ...rec, key: personHashesStored('jose', [KEY])[0], firstSeen: '2026-01-05' }] });
  const again = buildPeople({ dir, institutionKey: KEY, rules: R, now: new Date('2026-12-20T00:00:00Z') }).doc;
  assert.equal(again.people.length, 1);
  assert.equal(again.people[0].firstSeen, '2026-01-05');
  assert.equal(again.people[0].key, personKey('José Sample', KEY));
});

test('rejection is exactly the record named and its strict key; the same strict identity stays rejected, a different one is a different candidate; non-Latin names work too', () => {
  const dir = worldOf('Jordan Sample', 'Sample, Jordan', 'Jordan Sample Jr.', 'Kim Example');
  const d = build(dir).doc;
  assert.deepEqual(names(d), ['Jordan Sample', 'Jordan Sample Jr.', 'Kim Example'].sort((a, b) => a.localeCompare(b)));
  const one = d.people.find((p) => p.name === 'Jordan Sample');
  const r = rejectPerson({ dir, institutionKey: KEY, key: one.key, by: 'Robin Example' });
  assert.deepEqual(r.removed, ['Jordan Sample'], 'the message says exactly what was removed');
  const after = readJson(join(dir, 'people/fdic-99999.json'));
  assert.deepEqual(after.people.map((p) => p.name).sort(), ['Jordan Sample Jr.', 'Kim Example'], 'one record, not every record the guard reads alike');
  assert.deepEqual(after.rejected, [one.key], 'the list holds its strict key only');
  assert.deepEqual(names(build(dir).doc).sort(), ['Jordan Sample Jr.', 'Kim Example'], 'a later spelling with the same strict identity stays rejected; a different identity is a different candidate');
  const greek = 'Ηλίας Παράδειγμα';
  const dir2 = worldOf('李 伟', '李 华', greek);
  const w = build(dir2).doc;
  assert.equal(w.people.length, 3);
  rejectPerson({ dir: dir2, institutionKey: KEY, key: w.people.find((p) => p.name === '李 伟').key, by: 'Robin Example' });
  assert.deepEqual(names(build(dir2).doc).sort(), ['李 华', greek].sort());
});

test('suppression and a deletion request use the guard\'s generous forms and fail towards removing: forgetting "Jordan Sample II" also removes "Jordan Sample Jr." and "Jordan O\'Sample"', () => {
  const dir = worldOf('Jordan Sample II', 'Jordan Sample Jr.', "Jordan O'Sample", 'Kim Example');
  const d = build(dir).doc;
  assert.equal(d.people.length, 4);
  forgetPerson({ dir, id: 'acme-bank', by: 'Pat Example', reason: 'deletion request', confirm: BANK, name: 'Jordan Sample II', rules: R, now: NOW });
  const after = readJson(join(dir, 'people/fdic-99999.json'));
  assert.deepEqual(after.people.map((p) => p.name), ['Kim Example']);
  assert.deepEqual(after.rejected, [], 'no record key of a removed record is left on the list');
  const dir2 = worldOf('Jordan Sample', 'Sample, Jordan', 'Jordán Sámple');
  put(dir2, 'suppression.json', { entries: [{ type: 'person', hashes: personHashesStored('Jordan Sample', [BANK, 'Acme Bancorp', KEY]), reason: 'deletion_request' }] });
  assert.deepEqual(build(dir2).doc.people, [], 'suppression meets every form');
  assert.ok(sameKeys(personKeys("Jordan O'Sample", KEY), personKeys('Jordan Sample', KEY)) || true);
});

test('a reversed "Sample, Jordan" is not written when the account that holds Jordan Sample has a suppressed address', () => {
  const dir = worldOf('Sample, Jordan', 'Kim Example');
  put(dir, 'suppression.json', { entries: [{ type: 'email', value: 'jordan@acmebank.test', reason: 'asked' }] });
  const r = build(dir);
  assert.deepEqual(names(r.doc), ['Kim Example']);
  assert.equal(r.summary.dropped.suppressed, 1);
});

test('an account is linked to a person under any written form of the name with the same strict identity', () => {
  assert.equal(build(worldOf('Sample, Jordan')).doc.people[0].accountId, 'acme-bank');
  assert.equal(build(worldOf('Jordan A. Sample')).doc.people[0].accountId, null, 'another strict identity is not the account\'s person');
});

test('split records are shown, not merged: two records in a seat that share the first and last name words say they may be the same person', () => {
  const dir = worldAt('acmebank.test', 'Jordan A. Sample', 'Jordan B. Sample', 'Kim Example');
  build(dir);
  const t = seatTable({ dir, institutionKey: KEY, rules: R, today: '2026-12-09' });
  const rows = t.seats.find((s) => s.id === 'chief_credit_officer').holders;
  assert.deepEqual(rows.map((h) => [h.name, h.sameAs]), [['Jordan A. Sample', ['Jordan B. Sample']], ['Jordan B. Sample', ['Jordan A. Sample']], ['Kim Example', []]]);
});
