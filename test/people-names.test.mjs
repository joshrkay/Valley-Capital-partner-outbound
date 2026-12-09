// How a person is identified in the people directory: stored under the guard's newest-form hash (personHashesStored), and recognised by ANY hash
// the guard gives for the name (personHashes), old forms included. Accents, case, initials, "Last, First" and non-Latin names. Invented names only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { put } from './kit.mjs';
import { readJson } from '../src/store.mjs';
import { personHashes, personHashesStored } from '../src/guard.mjs';
import { forgetPerson } from '../src/forget.mjs';
import { buildPeople, rejectPerson, personKey, personKeys, sameKeys, strictForm } from '../src/people.mjs';
import { KEY, NOW, BANK, rules, world, finding, person } from './people-kit.mjs';

const R = rules();
const build = (dir) => buildPeople({ dir, institutionKey: KEY, rules: R, now: NOW });
const worldOf = (...names) => {
  const dir = world({ research: false, sweep: false });
  put(dir, 'research/acme-bank.json', { account: 'acme-bank', date: '2026-11-20', mode: 'person', dropped: [], run: {}, findings: names.map((n, i) => finding(`N${i}`, {
    source_url: `https://news.test/n${i}`, quote: `${n}, Chief Credit Officer at Acme Community Bank.`, entities: [person(n, 'Chief Credit Officer')] })) });
  return dir;
};
const names = (d) => d.people.map((p) => p.name);

test('the stored key is the newest-form hash; the check keys hold every form', () => {
  for (const n of ['Jordan Sample', 'José Sample', 'Sample, Jordan', 'Zoë Example', '李 伟', 'Ηλίας Παράδειγμα']) {
    assert.equal(personKey(n, KEY), personHashesStored(strictForm(n), [KEY])[0], n);
    assert.deepEqual(personKeys(n, KEY), [...new Set(personHashes(n, [KEY]))]);
  }
  assert.equal(personKey('X', KEY), null);
});

test('one person: accents, case, initials, honorifics and "Last, First" merge into one record; different people stay different', () => {
  const same = ['Jordán Sámple', 'Sample, Jordan', 'JORDAN SAMPLE', 'Jordan A. Sample', 'Dr. Jordan A. Sample'];
  const d = build(worldOf(...same)).doc;
  assert.equal(d.people.length, 1, names(d).join());
  assert.equal(d.people[0].sources.length, 5);
  assert.equal(d.people[0].key, personHashesStored('Jordan Sample', [KEY])[0]);
  for (const [a, b] of [['Jordán Sámple', 'Jordín Símple'], ['Léa Sample', 'Léo Sample'], ['李 伟', '李 华']]) {
    assert.equal(build(worldOf(a, b)).doc.people.length, 2, `${a} and ${b} are two people`);
    assert.notEqual(personKey(a, KEY), personKey(b, KEY), 'different newest-form keys (the older forms are lossy and are not used to join two names)');
  }
});

test('a document written with an old-form key still works: the person is found, keeps firstSeen, and the rewritten key is the new form', () => {
  const dir = worldOf('José Sample');
  const first = build(dir).doc;
  const old = personHashes('José Sample', [KEY]).find((h) => h !== personKey('José Sample', KEY));
  const rec = first.people[0];
  put(dir, 'people/fdic-99999.json', { ...first, people: [{ ...rec, key: old ?? rec.key, firstSeen: '2026-01-05' }] });
  const again = buildPeople({ dir, institutionKey: KEY, rules: R, now: new Date('2026-12-20T00:00:00Z') }).doc;
  assert.equal(again.people.length, 1);
  assert.equal(again.people[0].firstSeen, '2026-01-05');
  assert.equal(again.people[0].key, personKey('José Sample', KEY));
  // A rejected old-form hash still blocks, and the rejected list survives.
  put(dir, 'people/fdic-99999.json', { ...first, people: [], rejected: [old ?? rec.key] });
  const blocked = build(dir);
  assert.deepEqual(blocked.doc.people, []);
  assert.deepEqual(blocked.doc.rejected, [old ?? rec.key]);
  assert.equal(blocked.summary.dropped.rejected, 1);
});

test('rejection and suppression meet every written form of a name, and non-Latin names are written, rejected and suppressed', () => {
  const dir = worldOf('Jordan Sample');
  const d = build(dir).doc;
  rejectPerson({ dir, institutionKey: KEY, key: d.people[0].key, by: 'Robin Example' });
  const dir2 = worldOf('Jordan Sample', 'Sample, Jordan', 'Jordán Sámple');
  put(dir2, 'people/fdic-99999.json', readJson(join(dir, 'people/fdic-99999.json')));
  assert.deepEqual(build(dir2).doc.people, [], 'every form of a rejected name is blocked');
  const dir3 = worldOf('Jordán Sámple', 'Sample, Jordan', 'JORDAN SAMPLE', 'Jordan A. Sample');
  put(dir3, 'suppression.json', { entries: [{ type: 'person', hashes: personHashesStored('Jordan Sample', [BANK, 'Acme Bancorp', KEY]), reason: 'deletion_request' }] });
  assert.deepEqual(build(dir3).doc.people, [], 'suppression meets every form');
  // Non-Latin names.
  const greek = 'Ηλίας Παράδειγμα';
  const dir4 = worldOf('李 伟', '李 华', greek);
  const w = build(dir4).doc;
  assert.deepEqual(names(w).sort(), ['李 伟', '李 华', greek].sort());
  rejectPerson({ dir: dir4, institutionKey: KEY, key: w.people.find((p) => p.name === '李 伟').key, by: 'Robin Example' });
  assert.deepEqual(names(build(dir4).doc).sort(), ['李 华', greek].sort(), 'rejected, and the other stays');
  put(dir4, 'suppression.json', { entries: [{ type: 'person', hashes: personHashesStored(greek, [BANK, KEY]), reason: 'deletion_request' }] });
  assert.deepEqual(names(build(dir4).doc), ['李 华']);
  // A forgotten non-Latin name leaves the directory, and a mixed-script look-alike is still refused.
  const dir5 = worldOf('李 伟', 'Jordan Samplе');
  const r = build(dir5);
  assert.deepEqual(names(r.doc), ['李 伟']);
  assert.equal(r.summary.dropped.mixedScript, 1);
  forgetPerson({ dir: dir5, id: 'acme-bank', by: 'Pat Example', reason: 'deletion request', confirm: BANK, name: '李 伟', rules: R, now: NOW });
  assert.deepEqual(readJson(join(dir5, 'people/fdic-99999.json')).people, []);
});

test('forget meets every form of the name at its own bank, and a key written in the old form', () => {
  const dir = worldOf('Jordán Sámple', 'Sample, Jordan', 'Jordan A. Sample', 'Jordín Símple');
  build(dir);
  forgetPerson({ dir, id: 'acme-bank', by: 'Pat Example', reason: 'deletion request', confirm: BANK, rules: R, now: NOW });
  const left = readJson(join(dir, 'people/fdic-99999.json')).people;
  assert.deepEqual(left.map((p) => p.name), ['Jordín Símple'], 'a different person stays');
  const old = personHashes('José Sample', [KEY]).at(-1);
  const d2 = worldOf('José Sample', 'Kim Example');
  const b = build(d2).doc;
  put(d2, 'people/fdic-99999.json', { ...b, people: b.people.map((p) => (p.name === 'José Sample' ? { ...p, key: old } : p)) });
  forgetPerson({ dir: d2, id: 'acme-bank', by: 'Pat Example', reason: 'deletion request', confirm: BANK, name: 'José Sample', rules: R, now: NOW });
  assert.deepEqual(readJson(join(d2, 'people/fdic-99999.json')).people.map((p) => p.name), ['Kim Example']);
});

test('a reversed "Sample, Jordan" is not written when the account that holds Jordan Sample has a suppressed address', () => {
  const dir = worldOf('Sample, Jordan', 'Kim Example');
  put(dir, 'suppression.json', { entries: [{ type: 'email', value: 'jordan@acmebank.test', reason: 'asked' }] });
  const r = build(dir);
  assert.deepEqual(names(r.doc), ['Kim Example']);
  assert.equal(r.summary.dropped.suppressed, 1);
});

test('an account is linked to a person under any written form of the name', () => {
  const d = build(worldOf('Sample, Jordan')).doc;
  assert.equal(d.people[0].accountId, 'acme-bank');
});

const withTitles = (rows) => {
  const dir = world({ research: false, sweep: false });
  put(dir, 'research/acme-bank.json', { account: 'acme-bank', date: '2026-11-20', mode: 'person', dropped: [], run: {}, findings: rows.map(([n, t], i) => finding(`S${i}`, {
    source_url: `https://acmebank.test/team/s${i}`, quote: `${n}, ${t}`, entities: [person(n, t)] })) });
  return dir;
};
test('an apostrophe surname and a generational suffix make another record, each with its own title; honorifics and credentials do not', () => {
  for (const [a, b] of [["Jordan O'Sample", "Jordan D'Sample"], ['Jordan Sample II', 'Jordan Sample Jr.'], ["Jordan O'Sample", 'Jordan Sample'], ['Jordan Sample III', 'Jordan Sample']]) {
    const d = build(withTitles([[a, 'Chief Credit Officer'], [b, 'Chief Lending Officer']])).doc;
    assert.equal(d.people.length, 2, `${a} and ${b}`);
    assert.deepEqual(d.people.map((p) => p.title).sort(), ['Chief Credit Officer', 'Chief Lending Officer'], 'both titles kept');
    assert.ok(d.people.every((p) => !p.disagree));
  }
  assert.equal(build(withTitles([['Mr. Jordan Sample', 'Chief Credit Officer'], ['Sample, Jordan', 'Chief Credit Officer']])).doc.people.length, 1);
  assert.equal(personKey("Jordan O'Sample", KEY), personKey('Jordan O\u2019Sample', KEY), 'a curly apostrophe is the same name');
  assert.equal(strictForm("Jordan O'Sample"), 'jordan osample');
  assert.equal(strictForm('Jordan Sample Jr.'), 'jordan sample genjr');
  assert.equal(strictForm('Sample, Jordan'), 'jordan sample');
  assert.equal(strictForm('Zo\u00eb Example'), 'example zoe', 'the words are sorted');
  assert.equal(build(withTitles([['Jordan Sample MBA', 'Chief Credit Officer'], ['Jordan Sample', 'Chief Lending Officer']])).doc.people.length, 2, 'a credential is part of the strict name');
});

test('rejecting or forgetting a name removes every written form the guard treats as that name, on purpose: "Jordan Sample II" takes "Jordan Sample Jr." with it', () => {
  const dir = withTitles([['Jordan Sample II', 'Chief Credit Officer'], ['Jordan Sample Jr.', 'Chief Lending Officer'], ["Jordan O'Sample", 'Treasurer'], ['Kim Example', 'President']]);
  const d = build(dir).doc;
  assert.equal(d.people.length, 4);
  const two = d.people.find((p) => p.name === 'Jordan Sample II');
  rejectPerson({ dir, institutionKey: KEY, key: two.key, by: 'Robin Example' });
  const after = readJson(join(dir, 'people/fdic-99999.json'));
  assert.deepEqual(after.people.map((p) => p.name).sort(), ['Kim Example'], 'the guard reads II, Jr. and O\'Sample as the same name, so all three go');
  assert.ok(personHashesStored('Jordan Sample', [KEY]).every((h) => after.rejected.includes(h)), 'the guard\'s keys for the name are on the list');
  assert.deepEqual(build(dir).doc.people.map((p) => p.name), ['Kim Example'], 'and none comes back');
  const dir2 = withTitles([['Jordan Sample II', 'Chief Credit Officer'], ['Jordan Sample Jr.', 'Chief Lending Officer'], ['Kim Example', 'President']]);
  build(dir2);
  forgetPerson({ dir: dir2, id: 'acme-bank', by: 'Pat Example', reason: 'deletion request', confirm: BANK, name: 'Jordan Sample II', rules: R, now: NOW });
  assert.deepEqual(readJson(join(dir2, 'people/fdic-99999.json')).people.map((p) => p.name), ['Kim Example']);
});
