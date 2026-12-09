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


// ---- Round four: one rule, stated in three sentences (see the comment in src/guard.mjs) ----------------------------------------------------
// An independent copy of the default branch's guard, to compare the code with something other than itself.
const defNorm = (s) => String(s ?? '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
const defTokens = (name) => defNorm(name).split(' ').filter((t) => t.length > 1 && !HON.has(t));
const defName = (n) => { const x = defTokens(n).join(' '); return x ? [H(`person|${x}`)] : []; };
const defAt = (n, insts) => { const x = defTokens(n).join(' '); return x ? [...new Set(insts.map(defNorm).filter(Boolean))].map((i) => H(`person-at|${x}|${i}`)) : []; };
const INST = ['Acme Community Bank'];

test('invariant: for an ASCII name (no dotted Ph.D.) the first stored hash is byte for byte what the default branch made; 30,000 names', () => {
  const chars = "abcdefgJORDANsample .-'_&0123456789!?/()\",";
  const words = ['Jordan', 'Sample', 'Dr.', 'Mr', 'Jr.', 'III', 'A.', 'J.', 'MBA', 'Mai', 'CFA', 'Ph', 'D', 'PhD', 'van', 'der', "O'Neil", 'Sample-Example', '&', 'and', ',', 'Chief', 'Credit', 'Officer'];
  let n = 0;
  const check = (name) => {
    n++;
    if (/ph\.\s?d/i.test(name)) return;
    const a = nameHashesStored(name);
    const b = defName(name);
    assert.deepEqual(a.slice(0, b.length), b, JSON.stringify(name));
    if (!b.length) assert.deepEqual(a, [], JSON.stringify(name));
    assert.deepEqual(personHashesStored(name, INST).slice(0, defAt(name, INST).length), defAt(name, INST), JSON.stringify(name));
    assert.equal(normName(name), defTokens(name).join(' '), JSON.stringify(name));
  };
  let seed = 12345;
  const rnd = (k) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % k; };
  for (let i = 0; i < 15000; i++) check(Array.from({ length: 3 + (i % 14) }, () => chars[rnd(chars.length)]).join(''));
  for (let i = 0; i < 15000; i++) check(Array.from({ length: 1 + rnd(6) }, () => words[rnd(words.length)]).join(rnd(2) ? ' ' : ', '));
  assert.ok(n >= 30000);
});

test('who is the same person: the expected results of the review', () => {
  const plain = (a, b) => !!suppressedPerson([{ type: 'person', value: a }], b, INST);
  const hashed = (a, b) => !!suppressedPerson([{ type: 'person', hashes: nameHashesStored(a) }], b, INST) && !!suppressedPerson([{ type: 'person', hashes: personHashesStored(a, INST) }], b, INST);
  for (const [a, b] of [['Léa Sample', 'Léo Sample'], ['Jordan Müller', 'Jordan Möller'], ['Ana Sørensen', 'Ana Sårensen'], ['Jordan 李', 'Jordan 王'], ['李 Sample', '王 Sample'], ['Jordan Sample', 'Jordan Sample Mai'], ['Jordan Sample', 'Robin Example']]) {
    assert.equal(plain(a, b), false, `plain ${a} / ${b}`);
    assert.equal(plain(b, a), false, `plain ${b} / ${a}`);
    assert.equal(hashed(a, b), false, `hashed ${a} / ${b}`);
  }
  assert.deepEqual(nameTokens('Nguyen Thi Mai'), ['nguyen', 'thi', 'mai']);
  assert.notEqual(normName('Jordan Sample Mai'), normName('Jordan Sample'));
  // By design: the Latin words of a name written in two scripts are a name.
  for (const [a, b] of [['Jordan Sample', 'Jordan Sample (李明)'], ['Jordan Sample (李明)', 'Jordan Sample'], ['Jordan Sample (李明)', 'Jordan Sample (王伟)'], ['Jordan Sample', 'Jordan 李 Sample'], ['Jordan Sample', 'Jordan Sample 李明']]) {
    assert.equal(plain(a, b), true, `plain ${a} / ${b}`);
    assert.equal(hashed(a, b), true, `hashed ${a} / ${b}`);
  }
  assert.ok(suppressedPerson([{ type: 'person', hashes: nameHashesStored('李明 Sample') }], '李明 Robin', INST), 'the other-script words alone are a form too');
  // A comma is a separator, and order does not matter on the check side.
  for (const [a, b] of [['Garcia Lopez, Maria', 'Maria Garcia Lopez'], ['van der Example, Jordan', 'Jordan van der Example'], ['Sample, Dr. Jordan', 'Jordan Sample'], ['Sample Example, Jordan', 'Jordan Sample Example'], ['Sample, Jordan', 'Jordan Sample'], ['Jordan Sample', 'SAMPLE, Jordan A.'], ['Jordan Sample, MBA', 'Jordan Sample'], ['Jordan Sample, Chief Credit Officer', 'Jordan Sample'], ['Jordan Sample', 'Jordan Sample, Chief Credit Officer'], ['José Sample', 'Jose Sample']]) {
    assert.equal(hashed(a, b), true, `hashed ${a} / ${b}`);
    assert.equal(plain(a, b), true, `plain ${a} / ${b}`);
  }
  assert.deepEqual(nameTokens('Sample, Jordan'), ['sample', 'jordan'], 'a comma is only a separator');
  assert.deepEqual(nameHashesStored('Jordan Sample, MBA'), [H('person|jordan sample mba'), H('person|jordan sample')]);
  assert.deepEqual(nameHashesStored('Jordan Sample (李明)'), [H('person|jordan sample 李明'), H('person|jordan sample'), H('person|李明')]);
  assert.deepEqual(nameHashesStored('Jordan 李'), [H('person|jordan 李')], 'nothing extra');
  // A credential the honorific set does not know is part of the name unless a comma puts two words before it: a known limit, pinned here.
  assert.equal(hashed('Jordan Sample MBA', 'Jordan Sample'), false);
  assert.equal(hashed('Sample, Jordan, MBA', 'Jordan Sample'), false);
  assert.equal(hashed('Jordan Sample, MBA', 'Jordan Sample'), true);
  assert.equal(normName('Jordan Sample, Ph.D.'), 'jordan sample', 'a dotted Ph.D. is read as phd');
});

test('every entry the default branch could have stored for the reviewer\'s names still matches the same typed name; so does an earlier entry of this branch', () => {
  let checked = 0;
  for (const n of LEGACY_NAMES) {
    if (!defTokens(n).length) continue;
    const entries = [{ type: 'person', value: n }, { type: 'person', hashes: defName(n) }, { type: 'person', hashes: defAt(n, OLD_INSTS) }];
    for (const e of entries) { assert.ok(suppressedPerson([e], n, OLD_INSTS), `${n} ${JSON.stringify(e).slice(0, 50)}`); checked++; }
  }
  assert.ok(checked > 120);
  // Entries of the earlier commits of this branch, as the reviewer lists them.
  for (const [stored, typed] of [['mba jordan sample', 'Jordan Sample, MBA'], ['jordan sample example', 'Sample Example, Jordan'], ['chief credit officer jordan sample', 'Jordan Sample, Chief Credit Officer'], ['jordan sample', 'Sample, Jordan']]) assert.ok(suppressedPerson([{ type: 'person', hashes: [H(`person|${stored}`)] }], typed), `${stored} / ${typed}`);
});

test('the chain: a plain opt-out for Léa does not stand in for Léo, so Léo\'s deletion writes its own entry and Léo stays suppressed after Léa is forgotten', async () => {
  const { forgetInFolder } = await import('../src/forget.mjs');
  const dir = makeDir();
  put(dir, 'accounts/acme-bank.json', account({ person: { name: 'Léo Sample', email: 'p1@acmebank.test' } }));
  put(dir, 'accounts/beta-bank.json', account({ id: 'beta-bank', name: 'Beta Savings Bank', aliases: [], institutionKey: 'fdic:88888', person: { name: 'Léa Sample', email: 'p2@beta.test' }, domains: [] }));
  put(dir, 'suppression.json', { entries: [{ type: 'person', value: 'Léa Sample', reason: 'opt_out', added: '2026-11-01' }] });
  await forgetInFolder({ dir, id: 'acme-bank', by: 'Pat Example', reason: 'deletion request', confirm: 'Acme Community Bank', rules, now: NOW });
  let e = readJson(join(dir, 'suppression.json')).entries;
  assert.equal(e.filter((x) => x.type === 'person' && !x.value).length, 1, 'Léo has an entry of his own');
  await forgetInFolder({ dir, id: 'beta-bank', by: 'Pat Example', reason: 'deletion request', confirm: 'Beta Savings Bank', rules, now: NOW });
  e = readJson(join(dir, 'suppression.json')).entries;
  assert.ok(suppressedPerson(e, 'Léo Sample', ['Acme Community Bank', 'fdic:99999']));
  assert.ok(suppressedPerson(e, 'Léa Sample', ['Beta Savings Bank']));
  assert.ok(!JSON.stringify(e).includes('Sample'), 'hashes only');
});
