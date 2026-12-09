// A person's name in the guard (src/guard.mjs): accents folded, any script, "Last, First", and the hashes stored before still match.
// Invented names only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { makeDir, put, account } from './kit.mjs';
import { loadRules } from '../src/rules.mjs';
import { readJson } from '../src/store.mjs';
import { forgetPerson, personMatcher } from '../src/forget.mjs';
import { norm, nameTokens, normName, nameHashes, personHashes, nameHashesStored, personHashesStored, suppressedPerson, nameWords, LETTER_FOLD } from '../src/guard.mjs';
import { mentionsSuppressed } from '../src/sweep.mjs';

const rules = loadRules();
const NOW = new Date('2026-12-09T12:00:00Z');
const H = (s) => `sha256:${createHash('sha256').update(`valley-outbound|${s}`).digest('hex')}`;
// The old form, as it was before this change (for the proof that an ASCII name is unchanged and an old entry still matches).
const HON = new Set(['mr', 'mrs', 'ms', 'miss', 'mx', 'dr', 'prof', 'sir', 'jr', 'sr', 'ii', 'iii', 'iv', 'esq', 'phd', 'cpa', 'cfa']);
const oldTokens = (name) => norm(name).split(' ').filter((t) => t.length > 1 && !HON.has(t));

test('an ASCII name gives the same tokens, the same name and the same hashes as before', () => {
  const names = ['Jordan Sample', 'Dr. Jordan A. Sample, Jr.', 'Mary-Jane O\'Neil', 'D\'Angelo Rossi', 'Jean-Luc Picard III', 'J. R. Smith', 'Ann Marie Sample-Lee',
    'Prof. Sam Example, PhD', 'PAT EXAMPLE', 'Pat  Example', 'Robin Lee Esq.', 'Casey Rivers 2nd', 'Sam & Pat Example', 'Jordan Sample, CPA', 'X', 'Mr. Sample'];
  for (const n of names) {
    assert.deepEqual(nameTokens(n), oldTokens(n), n);
    assert.equal(normName(n), oldTokens(n).join(' '), n);
    assert.deepEqual(nameHashes(n), oldTokens(n).length ? [H(`person|${oldTokens(n).join(' ')}`)] : [], n);
    assert.deepEqual(personHashes(n, ['Acme Community Bank', 'fdic:99999']), oldTokens(n).length ? ['acme community bank', 'fdic 99999'].map((i) => H(`person-at|${oldTokens(n).join(' ')}|${i}`)) : [], n);
  }
});

test('accents do not make two names; a short first name does not swallow its accent; "Last, First" is the same name', () => {
  assert.equal(normName('José Sample'), normName('Jose Sample'));
  assert.equal(normName('JOSÉ  SAMPLE'), 'jose sample');
  assert.equal(normName('Zoë Brontë-Sample'), 'zoe bronte sample');
  assert.equal(normName('Søren Ångström'), 'soren angstrom');
  assert.notEqual(normName('Léa Sample'), normName('Léo Sample'));
  assert.notEqual(normName('Léa Sample'), normName('Sample'));
  assert.equal(normName('Sample, Jordan'), 'jordan sample');
  assert.equal(normName('Sample, Jordan A.'), 'jordan sample');
  assert.equal(normName('Jordan Sample, Jr.'), 'jordan sample');
  assert.equal(normName('Jordan Sample, CPA'), 'jordan sample');
  assert.equal(normName('Sample,'), 'sample');
  assert.equal(normName('Sample, Jordan, Jr.'), 'sample jordan jr'.split(' ').filter((t) => t !== 'jr').join(' '), 'two commas: not read as last-first');
  assert.deepEqual(nameWords('Sample, José A.'), ['sample', 'jose']);
});

test('a name with no Latin letters is a name: matched by itself, and by no one else', () => {
  assert.equal(normName('李 伟'), '李 伟');
  assert.notEqual(normName('李 伟'), normName('王 芳'));
  assert.equal(normName('Анна Иванова'), 'анна иванова');
  assert.notEqual(normName('Анна Иванова'), normName('Иван Иванов'));
  assert.equal(normName('محمد علي'), 'محمد علي');
  const inst = ['Acme Community Bank'];
  const entries = [{ type: 'person', hashes: personHashesStored('李 伟', inst), reason: 'deletion_request' }];
  assert.ok(suppressedPerson(entries, '李 伟', inst), 'suppressed by name, and matched');
  assert.ok(suppressedPerson([{ type: 'person', hashes: nameHashesStored('李 伟') }], '李 伟', inst));
  assert.equal(suppressedPerson(entries, '王 芳', inst), null, 'a different non-Latin name is someone else');
  assert.equal(suppressedPerson(entries, 'Robin Example', inst), null, 'and so is an ASCII name');
  assert.equal(suppressedPerson([{ type: 'person', hashes: personHashesStored('Robin Example', inst) }], '李 伟', inst), null);
  assert.ok(suppressedPerson([{ type: 'person', value: '李 伟' }], '李 伟', inst), 'a plain entry');
  assert.equal(suppressedPerson([{ type: 'person', value: '王 芳' }], '李 伟', inst), null);
  assert.equal(suppressedPerson([{ type: 'person', value: '李 伟' }], 'Robin Example', inst), null);
  assert.equal(suppressedPerson(entries, '', inst), null);
  assert.equal(suppressedPerson(entries, '!!!', inst), null);
});

test('an entry hashed the old way still matches, and a new entry does not suppress a different person', () => {
  const inst = ['Acme Community Bank', 'fdic:99999'];
  // Written by the old code for "José Sample" (the old form is "jos sample") and for "Sample, Jordan" (old: "sample jordan").
  const old1 = [{ type: 'person', hashes: [H('person-at|jos sample|acme community bank')] }];
  assert.ok(suppressedPerson(old1, 'José Sample', inst));
  assert.ok(suppressedPerson(old1, 'Jos Sample', inst), 'the old match is not lost either');
  const old2 = [{ type: 'person', hashes: [H('person|sample jordan')] }];
  assert.ok(suppressedPerson(old2, 'Sample, Jordan', inst));
  const old3 = [{ type: 'person', hashes: [H('person|jordan sample')] }];
  assert.ok(suppressedPerson(old3, 'Sample, Jordan', inst), 'the new reading of "Sample, Jordan" meets an entry for "Jordan Sample"');
  assert.ok(suppressedPerson(old3, 'Jordan Sample', ['Other Bank']), 'the name-only hash meets any bank, as before');
  // Léa and Léo: the old form of both is "sample", so an old entry for one covers both (as before); a new entry covers one.
  const lea = [{ type: 'person', hashes: personHashesStored('Léa Sample', inst) }];
  assert.ok(suppressedPerson(lea, 'Lea Sample', inst));
  assert.equal(suppressedPerson(lea, 'Léo Sample', inst), null);
  assert.ok(suppressedPerson([{ type: 'person', hashes: [H('person-at|sample|acme community bank')] }], 'Léo Sample', inst), 'an old entry keeps matching what it matched');
  assert.deepEqual(personHashesStored('Jordan Sample', inst), personHashes('Jordan Sample', inst), 'for an ASCII name the stored and the matched hashes are the same');
});

test('a page that names a suppressed person is found whatever the accents or the script', () => {
  const inst = ['Acme Community Bank'];
  const entries = [{ type: 'person', hashes: personHashesStored('José Sample', inst) }, { type: 'person', hashes: personHashesStored('李 伟', inst) }];
  assert.ok(mentionsSuppressed(entries, ['Meet José Sample on Tuesday'], inst));
  assert.ok(mentionsSuppressed(entries, ['Meet Jose Sample on Tuesday'], inst));
  assert.ok(mentionsSuppressed(entries, ['联系 李 伟 了解'], inst));
  assert.ok(mentionsSuppressed(entries, [], inst, ['https://acmebank.test/team/jose-sample']));
  assert.ok(!mentionsSuppressed(entries, ['Meet Robin Example'], inst));
});

const put2 = (dir) => {
  put(dir, 'suppression.json', { entries: [] });
  put(dir, 'accounts/acme-bank.json', account({ institutionKey: 'fdic:99999' }));
  put(dir, 'accounts/acme-hold.json', account({ id: 'acme-hold', name: 'Acme Holding Co', aliases: [], institutionKey: 'fdic:99999', person: { name: 'José Sample', title: 'Treasurer', email: '' } }));
  put(dir, 'accounts/acme-two.json', account({ id: 'acme-two', name: 'Acme Two Co', aliases: [], institutionKey: 'fdic:99999', person: { name: '李 伟', title: 'Treasurer', email: '' } }));
  put(dir, 'accounts/acme-three.json', account({ id: 'acme-three', name: 'Acme Three Co', aliases: [], institutionKey: 'fdic:99999', person: { name: '王 芳', title: 'Treasurer', email: '' } }));
};
test('forget finds a former person however the name is typed, and leaves a different one alone', () => {
  const dir = makeDir();
  put2(dir);
  forgetPerson({ dir, id: 'acme-bank', by: 'Pat Example', reason: 'request', confirm: 'Acme Community Bank', name: 'Jose Sample', email: 'jose@acmebank.test', rules, now: NOW });
  assert.equal(readJson(join(dir, 'accounts', 'acme-hold.json')).person.name, '', 'José Sample, typed Jose Sample');
  assert.equal(readJson(join(dir, 'accounts', 'acme-two.json')).person.name, '李 伟');
  forgetPerson({ dir, id: 'acme-bank', by: 'Pat Example', reason: 'request', confirm: 'Acme Community Bank', name: '李 伟', email: 'li@acmebank.test', rules, now: NOW });
  assert.equal(readJson(join(dir, 'accounts', 'acme-two.json')).person.name, '', 'a non-Latin name');
  assert.equal(readJson(join(dir, 'accounts', 'acme-three.json')).person.name, '王 芳', 'a different non-Latin name is not removed with it');
  const sup = readJson(join(dir, 'suppression.json')).entries;
  assert.ok(suppressedPerson(sup, 'JOSÉ SAMPLE', ['Acme Community Bank']), 'the entry covers both spellings');
  assert.ok(suppressedPerson(sup, '李 伟', ['Acme Community Bank']));
  assert.equal(suppressedPerson(sup, '王 芳', ['Acme Community Bank']), null);
  assert.ok(!JSON.stringify(sup).includes('Sample') && !JSON.stringify(sup).includes('李'), 'hashes only');
});

// ---- Round three: what must never stop matching ----------------------------------------------------------------------------------------
const LEGACY_NAMES = ['Jordan Sample', 'jordan sample', 'JORDAN SAMPLE', 'Jordan  Sample', 'Jordan A. Sample', 'J. Sample', 'J Robin Sample', 'Dr. Jordan Sample', 'Mr Jordan Sample, Jr.', 'Jordan Sample, Jr.', 'Jordan Sample, CFA', 'Jordan Sample, MBA', 'Jordan Sample III',
  'Jordan Sample-Example', 'Jordan O\'Sample', 'Jordan D’Sample', 'Sample, Jordan', 'Sample, Jordan R.', 'Sample, Jordan, Jr.', 'Léa Sample', 'José Sample', 'Jose Sample', 'François Exemple', 'Zoë Sample', 'Øyvind Sample', 'Łukasz Sample', 'Jürgen Groß', 'Ægir Sample',
  'Jordan Sample 2', 'Jordan2 Sample', 'Jordan & Robin Sample', '李明', '王 李明', 'Иван Образец', 'Jordan 李', 'Robin Παράδειγμα', 'محمد مثال', 'Jordan Sample (李明)', 'R. J. Sample', 'Jo Sample', 'Al Sample', 'Jordan Sample, Chief Credit Officer', 'Sample, Jr., Jordan', 'Ng Sample',
  'Ms. Robin Example-Sample', 'ROBIN EXAMPLE, ESQ.', 'Robin Ex́ample', 'ﬁona Sample', 'Ｊｏｒｄａｎ Ｓａｍｐｌｅ', 'Jordan Sample, Ph.D.', 'Jordan Sample PhD', 'Ölof Sample'];
const OLD_INSTS = ['Acme Community Bank', 'Acme Community Bank, N.A.', 'Acme Bancorp', 'fdic:99999'];
const oldNorm = (n) => oldTokens(n).join(' ');
const oldHashes = (n) => (oldNorm(n) ? { name: [H(`person|${oldNorm(n)}`)], at: [...new Set(OLD_INSTS.map(norm).filter(Boolean))].map((i) => H(`person-at|${oldNorm(n)}|${i}`)) } : null);
test('nothing that matched before stops matching: an entry made the old way (plain, name hash, name at the bank) meets the same typed name', () => {
  let checked = 0;
  for (const n of LEGACY_NAMES) {
    const o = oldHashes(n);
    if (!o) continue;   // the old form of such a name was empty: it matched nothing, and does now
    for (const e of [{ type: 'person', value: n }, { type: 'person', hashes: o.name }, { type: 'person', hashes: o.at }]) { assert.ok(suppressedPerson([e], n, OLD_INSTS), `${JSON.stringify(n)} ${JSON.stringify(e).slice(0, 40)}`); checked++; }
  }
  assert.ok(checked > 120);
  // The reviewer's cases: a plain entry and a name with a Chinese suffix, in both directions.
  for (const [a, b] of [['Jordan Sample', 'Jordan Sample (李明)'], ['Jordan Sample', 'Jordan Sample 李明'], ['Jordan Sample (李明)', 'Jordan Sample'], ['Jordan Sample 李明', 'Jordan Sample']]) assert.ok(suppressedPerson([{ type: 'person', value: a }], b, OLD_INSTS), `${a} / ${b}`);
  assert.equal(suppressedPerson([{ type: 'person', value: '李明' }], '李名', OLD_INSTS), null);
  assert.equal(suppressedPerson([{ type: 'person', value: 'Jordan Sample' }], 'Robin Example', OLD_INSTS), null);
});

test('the comma rule: swap only a one-token left side and a one to three token right side with no suffix or credential; a credential trails off; the left side of a comma is also checked', () => {
  assert.equal(normName('Sample, Jordan'), 'jordan sample');
  assert.equal(normName('Sample, Jordan R.'), 'jordan sample');
  assert.equal(normName('Sample, Jordan and Robin'), 'jordan and robin sample');
  for (const n of ['Jordan Sample, MBA', 'Jordan Sample MBA', 'Jordan Sample, CFP', 'Jordan Sample, CCIM, SIOR', 'Jordan Sample, Jr.', 'Jordan Sample, Ph.D.']) assert.equal(normName(n), 'jordan sample', n);
  assert.equal(normName('Jordan Sample, Chief Credit Officer'), 'jordan sample chief credit officer', 'written order, the comma ignored');
  assert.equal(normName('Sample, Jordan Jr.'), 'sample jordan', 'a suffix on the right: no swap');
  assert.equal(normName('Sample, Jordan, MBA'), 'sample jordan');
  assert.equal(normName('Jordan Mai'), 'jordan mai', 'a credential that is also a surname stays while only two tokens remain');
  assert.equal(normName('Jordan Mai Sample'), 'jordan mai sample');
  // The check side tries more forms: the left side of the comma alone. The stored side stays one form.
  const inst = ['Acme Community Bank'];
  const stored = [{ type: 'person', hashes: personHashesStored('Jordan Sample', inst) }];
  assert.ok(suppressedPerson(stored, 'Jordan Sample, Chief Credit Officer', inst));
  assert.ok(suppressedPerson(stored, 'Jordan Sample, MBA', inst));
  assert.ok(suppressedPerson([{ type: 'person', hashes: nameHashesStored('Jordan Sample') }], 'Jordan Sample, Chief Credit Officer', inst));
  assert.equal(suppressedPerson(stored, 'Jordan, Chief Credit Officer', inst), null, 'a one-token left side is not tried alone');
  assert.deepEqual(personHashesStored('Jordan Sample, Chief Credit Officer', inst), [H('person-at|jordan sample chief credit officer|acme community bank')], 'one canonical stored form');
  assert.ok(personHashes('Jordan Sample, Chief Credit Officer', inst).length > personHashesStored('Jordan Sample, Chief Credit Officer', inst).length);
});

test('forget redacts a name with every letter of the fold table, as it is written or folded, at least what the old matcher removed', () => {
  for (const [ch, v] of Object.entries(LETTER_FOLD)) {
    const first = `A${ch}b`;                       // folds to "a" + v + "b"
    assert.equal(nameTokens(`${first} Sample`)[0], `a${v}b`, ch);
    const m = personMatcher({ name: `${first} Sample` }, { institutionNames: ['Acme Community Bank'] });
    for (const lv of ['strong', 'weak']) for (const t of [`${first} Sample`, `a${ch}b sample`, `A${v}b Sample`, `${first.toUpperCase()} SAMPLE`]) assert.equal(m.redact(`Call ${t} today.`, lv), 'Call [removed] today.', `${lv} ${ch} ${t}`);
  }
  const m = personMatcher({ name: 'Jürgen Groß' }, { institutionNames: [] });
  for (const t of ['Jürgen Groß', 'Jurgen Gross', 'JÜRGEN GROSS', 'Jürgen Gross']) assert.equal(m.redact(t, 'strong'), '[removed]', t);
  assert.equal(personMatcher({ name: 'Øyvind Sample' }, {}).redact('Call with Øyvind Sample about the pool.', 'weak'), 'Call with [removed] about the pool.');
  assert.equal(personMatcher({ name: '李明' }, {}).redact('Spoke to 李明 today.', 'strong'), 'Spoke to [removed] today.');
  // An ASCII name is matched exactly as before.
  assert.equal(personMatcher({ name: 'Jordan Sample' }, {}).redact('Jordan Sample and Jórdan Sample', 'strong'), '[removed] and Jórdan Sample');
});

test('an entry stored by the first version of the comma rule still matches the same typed name (the check tries every reading of a comma)', () => {
  const inst = ['Acme Community Bank'];
  // The first version swapped any one-comma name whose two sides had a name in them: right side, then left side.
  for (const [typed, swapped] of [['Jordan Sample, MBA', 'mba jordan sample'], ['Sample Example, Jordan', 'jordan sample example'], ['Sample, Jordan', 'jordan sample'], ['Jordan Sample, Chief Credit Officer', 'chief credit officer jordan sample']]) {
    for (const e of [{ type: 'person', hashes: [H(`person-at|${swapped}|acme community bank`)] }, { type: 'person', hashes: [H(`person|${swapped}`)] }]) assert.ok(suppressedPerson([e], typed, inst), `${typed} / ${swapped}`);
  }
  // The stored side is one canonical form.
  assert.deepEqual(personHashesStored('Sample Example, Jordan', inst), [H('person-at|sample example jordan|acme community bank')]);
  assert.deepEqual(personHashesStored('Jordan Sample, MBA', inst), [H('person-at|jordan sample|acme community bank')]);
});
