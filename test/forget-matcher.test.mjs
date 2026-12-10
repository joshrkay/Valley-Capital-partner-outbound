// The forget text matcher and the guard's floor (round six). Invented names only.
//   - the initial-and-surname forms are looked for ONLY inside page addresses, never in free text (a bank called "Sample Bank & Trust" must
//     survive a deletion request for a person called Tim Rust);
//   - the guard is never weaker than the default branch's, and what it writes is recognised by the default branch's guard (an independent
//     copy of that guard is in this file);
//   - a request typed with one spelling finds the person's other spellings that are already on file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { makeDir, put, account, ctxWith, touch } from './kit.mjs';
import { loadRules } from '../src/rules.mjs';
import { readJson, readText } from '../src/store.mjs';
import { personMatcher, forgetPerson } from '../src/forget.mjs';
import { checkTouch, suppressedPerson, nameHashesStored, personHashesStored } from '../src/guard.mjs';

// A seeded generator with good low bits (a plain congruential one repeats in its small moduli).
const mulberry = (a) => (k) => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * k); };
const rules = loadRules();
const NOW = new Date('2026-12-09T12:00:00Z');

// ---- G1: the matcher does not eat ordinary words ---------------------------------------------------------------------------------------
test('a name whose initial and surname spell an ordinary word leaves that word alone, at every level', () => {
  const cases = [['Tim Rust', ['Sample Bank & Trust', 'Trust Company of Sample']], ['Kim Ban', ['The Bank of Sample', 'Bank']], ['Carl Ash', ['cash management', 'Cash on hand']], ['Lee Ender', ['the lender', 'Lender of record']]];
  for (const [name, texts] of cases) {
    for (const level of ['contact', 'strong', 'weak']) {
      const m = personMatcher({ name }, { institutionNames: ['Sample Bank & Trust'] });
      for (const t of texts) { assert.equal(m.redact(t, level), t, `${name} ${level}: ${t}`); assert.equal(m.mentions(t, level), false, `${name} ${level}: ${t}`); }
    }
  }
});

const PHRASES = ['Sample Bank & Trust', 'cash management services', 'the lender of record', 'Bank of the Sample Valley', 'Trust Company', 'the loan sale closes in March', 'credit committee approval', 'special assets group', 'the bank will sell the pool', 'participation in the senior tranche',
  'a rate lock for the apartment loan', 'the lender wants a bid', 'asset sale process', 'trust preferred securities', 'banking relationship manager', 'chief credit officer sign-off', 'the sale of nonperforming loans', 'a community bank and trust company',
  'loan tape and data room', 'regulatory capital ratio', 'the Ash Street branch', 'leader of the workout group', 'cash collateral account', 'rust belt manufacturing loans', 'ban on new lending', 'tim the toolman', 'sample size of the pool', 'example of a sale',
  'Rust Belt Bank', 'bankruptcy trustee', 'a trust deed', 'lending standards', 'ender of the quarter', 'the sale of ash', 'Mr Sample at Sample Bank', 'sale price talk', 'cmbs special servicer', 'mortgage servicing rights', 'a hotel loan in Austin, Texas', 'the CA hotel loans',
  'MA multifamily pool', 'Adams County farm loans', 'Jordan Valley hotel note', 'Sample-size of 40 loans', 'note sale at par', 'bank-owned real estate', 'OREO portfolio', 'the J.S. Example Trust', 'JS Holdings', 'US Bancorp bid too', 'senior lender', 'junior lien',
  'workout officer', 'the head of lending', 'loan review committee', 'special servicing fee', 'asset manager', 'board approval needed', 'data room access', 'bid deadline Friday', 'the deal closes quickly', 'credit risk review'];
test('a property: with no page address in it, strong-level redaction of 2,000 random two-word names changes an ordinary phrase only when it holds both the first name and the surname', () => {
  const rnd = mulberry(4242);
  const words = ['rust', 'ban', 'ash', 'ender', 'trust', 'bank', 'sample', 'lend', 'cash', 'loan', 'credit', 'sale', 'asset', 'pool', 'note', 'tim', 'kim', 'carl', 'lee', 'jordan', 'robin', 'special', 'chief', 'officer', 'mortgage', 'review', 'senior', 'junior', 'tape', 'room', 'bid', 'data', 'ash', 'lock', 'rate', 'size'];
  const cap = (w) => w[0].toUpperCase() + w.slice(1);
  let changed = 0;
  for (let i = 0; i < 2000; i++) {
    const first = words[rnd(words.length)];
    const last = words[rnd(words.length)];
    if (first === last) continue;
    const m = personMatcher({ name: `${cap(first)} ${cap(last)}` }, {});
    for (const t of PHRASES) {
      const out = m.redact(t, 'strong');
      if (out === t) continue;
      changed++;
      const low = t.toLowerCase();
      assert.ok(low.includes(first) && low.includes(last), `${first} ${last} changed "${t}" into "${out}"`);
    }
  }
  assert.ok(changed > 0, 'the property is not vacuous: some phrases do hold both names');
});

test('end to end: forgetting Tim Rust at "Sample Bank & Trust" leaves the bank\'s names, claims and notes alone; a second request passes its confirm step; the bank-level opt-out still protects the bank\'s other account', () => {
  const dir = makeDir();
  const a = account({ id: 'sbt-1', name: 'Sample Bank & Trust', aliases: ['Sample Bank and Trust Company', 'SBT'], institutionKey: 'fdic:77001', person: { name: 'Tim Rust', title: 'Chief Credit Officer', email: 'tim@samplebanktrust.test', phone: '', phoneType: '', timezone: '', mailingAddress: '' }, notes: 'Sample Bank & Trust: Tim Rust prefers letters; the bank is a trust company with a cash management arm.' });
  const b = account({ id: 'sbt-2', name: 'Sample Bank & Trust (special assets)', aliases: ['Sample Bank and Trust Company'], institutionKey: 'fdic:77001', person: { name: 'Robin Example', title: 'Head of Special Assets', email: 'robin@samplebanktrust.test', phone: '', phoneType: '', timezone: '', mailingAddress: '' }, notes: 'Sample Bank & Trust holds the lender relationship.' });
  put(dir, 'accounts/sbt-1.json', a);
  put(dir, 'accounts/sbt-2.json', b);
  put(dir, 'suppression.json', { entries: [{ type: 'institution', value: 'Sample Bank & Trust (special assets)', reason: 'opt_out', added: '2026-11-01' }] });
  put(dir, 'research/sbt-1.json', { date: '2026-11-01', findings: [{ id: 'f1', kind: 'institution', claim: 'Sample Bank & Trust is a trust company with a cash management arm and a lender desk.', source_url: 'https://samplebanktrust.test/about' }] });
  put(dir, 'calls/sbt-1/n.md', 'Sample Bank & Trust call: Tim Rust said the lender will bid.');
  forgetPerson({ dir, id: 'sbt-1', by: 'Pat Example', reason: 'deletion request', confirm: 'Sample Bank & Trust', rules, now: NOW });
  const a2 = readJson(join(dir, 'accounts', 'sbt-1.json'));
  assert.equal(a2.name, 'Sample Bank & Trust');
  assert.deepEqual(a2.aliases, ['Sample Bank and Trust Company', 'SBT']);
  assert.equal(a2.notes, 'Sample Bank & Trust: [removed] prefers letters; the bank is a trust company with a cash management arm.');
  assert.equal(readJson(join(dir, 'accounts', 'sbt-2.json')).notes, b.notes);
  assert.equal(readJson(join(dir, 'research', 'sbt-1.json')).findings[0].claim, 'Sample Bank & Trust is a trust company with a cash management arm and a lender desk.');
  assert.equal(readText(join(dir, 'calls', 'sbt-1', 'n.md')), 'Sample Bank & Trust call: [removed] said the lender will bid.');
  // A second request for the same person still finds the account by its name.
  assert.doesNotThrow(() => forgetPerson({ dir, id: 'sbt-1', by: 'Pat Example', reason: 'again', confirm: 'Sample Bank & Trust', name: 'Tim Rust', email: 'tim@samplebanktrust.test', rules, now: NOW }));
  const sup = readJson(join(dir, 'suppression.json')).entries;
  assert.equal(sup.find((e) => e.type === 'institution').value, 'Sample Bank & Trust (special assets)', 'the opt-out still names the bank');
  const t = touch(readJson(join(dir, 'accounts', 'sbt-2.json')), {});
  const r = checkTouch(t, ctxWith({ suppression: sup }));
  assert.ok(r.errors.some((e) => e.code === 'SUPPRESSED_INSTITUTION'), 'the bank\'s other account is still protected');
});

test('page addresses: the forms of round five still match, and "/trust" at a bank whose name holds "Trust" does not', () => {
  const m = personMatcher({ name: 'Jordan Sample' }, { institutionNames: ['Acme Community Bank'] });
  for (const t of ['https://acme.test/team/jordan-sample', 'https://acme.test/people/jsample', 'https://acme.test/people/j-sample', 'https://acme.test/people/j.sample', 'https://acme.test/people/sample_jordan', 'https://acme.test/people/samplej', 'https://acme.test/people/sample-j', 'https://acme.test/team/Sample%5Fj/', 'https://acme.test/people/j.sample.html?x=1'])
    assert.equal(m.mentions(t, 'strong'), true, t);
  assert.equal(m.redact('see https://acme.test/people/j.sample.html?x=1 and https://acme.test/people/sample', 'strong'), 'see https://acme.test/people/[removed]?x=1 and https://acme.test/people/sample', 'the segment only; the surname alone does not count');
  // A segment with two people in it. The pair is the first and last word as typed, or with a comma the first word after it and the last before it,
  // so a request typed "SAMPLE, Jordan" reads "j-sample" and never "s-jordan" (a colleague, Sam Jordan); with no comma a surname-first spelling is
  // read as written and relies on the natural spelling being on file (the stated limit).
  assert.equal(m.mentions('https://acme.test/team/j-sample-and-r-example', 'strong'), true);
  assert.equal(personMatcher({ name: 'SAMPLE, Jordan' }, {}).mentions('https://acme.test/team/j-sample-and-r-example', 'strong'), true);
  assert.equal(personMatcher({ name: 'SAMPLE, Jordan' }, {}).mentions('https://acme.test/team/s-jordan', 'strong'), false);
  assert.equal(personMatcher({ name: 'Sample Jordan' }, {}).mentions('https://acme.test/team/j-sample', 'strong'), false, 'no comma: read as written');
  assert.equal(personMatcher({ name: 'Sample Jordan' }, { alsoNames: ['Jordan Sample'] }).mentions('https://acme.test/team/j-sample', 'strong'), true);
  const trust = personMatcher({ name: 'Tim Rust' }, { institutionNames: ['Sample Bank & Trust'] });
  assert.equal(trust.mentions('https://samplebanktrust.test/trust', 'strong'), false);
  assert.equal(trust.mentions('https://samplebanktrust.test/trust-services', 'strong'), false);
  const bare = personMatcher({ name: 'Tim Rust' }, {});
  assert.equal(bare.mentions('https://elsewhere.test/trust', 'strong'), false, 'initial+surname with no separator counts only directly under a people section');
  assert.equal(bare.mentions('https://elsewhere.test/team/trust', 'strong'), true, 'under a people section it is removed: the stated limit');
  assert.equal(bare.mentions('https://elsewhere.test/t-rust', 'strong'), true);
});

// ---- G3: every spelling on file ---------------------------------------------------------------------------------------------------------
test('a request typed with one spelling also finds the other spellings already on file for the same person', () => {
  for (const [stored, typed, note] of [['José García', 'Jose Garcia', 'Call with José García; García wants a sale.'], ['Maria Jose de la Cruz', 'de la Cruz, Maria Jose', 'Maria Jose de la Cruz said de la Cruz, Maria Jose is out.'], ['de la Cruz, Maria Jose', 'Maria Jose de la Cruz', 'de la Cruz, Maria Jose signs; Maria Jose de la Cruz agrees.']]) {
    const dir = makeDir();
    put(dir, 'accounts/acme.json', account({ id: 'acme', institutionKey: 'fdic:1', person: { name: stored, title: 'CCO', email: 'p@acmebank.test', phone: '' }, notes: note }));
    put(dir, 'suppression.json', { entries: [] });
    forgetPerson({ dir, id: 'acme', by: 'Pat Example', reason: 'r', confirm: 'Acme Community Bank', name: typed, rules, now: NOW });
    const notes = readJson(join(dir, 'accounts', 'acme.json')).notes;
    assert.ok(!/Jos[eé]|Garc[ií]a|Cruz|Maria/.test(notes), `${stored} / ${typed}: ${notes}`);
  }
});

// ---- G2: never weaker than the default branch, and recognised by it --------------------------------------------------------------------
// An independent copy of the default branch's guard (norm, honorifics, nameTokens with t.length > 1, the hashes, the plain rule).
const dNorm = (s) => String(s ?? '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
const D_HON = new Set(['mr', 'mrs', 'ms', 'miss', 'mx', 'dr', 'prof', 'sir', 'jr', 'sr', 'ii', 'iii', 'iv', 'esq', 'phd', 'cpa', 'cfa']);
const dName = (n) => dNorm(n).split(' ').filter((t) => t.length > 1 && !D_HON.has(t)).join(' ');
const dH = (s) => `sha256:${createHash('sha256').update(`valley-outbound|${s}`).digest('hex')}`;
const dNameHashes = (n) => { const x = dName(n); return x ? [dH(`person|${x}`)] : []; };
const dPersonHashes = (n, insts) => { const x = dName(n); return x ? [...new Set(insts.map(dNorm).filter(Boolean))].map((i) => dH(`person-at|${x}|${i}`)) : []; };
const dSuppressed = (entries, name, insts) => {
  if (!dName(name)) return null;
  const hs = [...dNameHashes(name), ...dPersonHashes(name, insts)];
  return entries.find((x) => x?.type === 'person' && ((x.value && dNorm(x.value) === dNorm(name)) || (Array.isArray(x.hashes) && hs.some((h) => x.hashes.includes(h))))) ?? null;
};
const I2 = ['Acme Community Bank', 'fdic:12345'];
test('the guard is never weaker than the default branch, and an entry written here is recognised by it (random names with accents, fold-table letters, apostrophes, dots and a second script)', () => {
  const pool = ['Jordan', 'Sample', 'José', 'Jose', 'García', 'Garcia', 'Zoë', 'Zoe', 'Zo', 'Øyvind', 'Oyvind', 'Groß', 'Gross', 'Ph.D.', 'Ph', 'D', "O'Neil", 'ONeil', 'Dr.', 'Mr', 'J.', '李明', '王伟', 'Æsa', 'Łukasz', 'de', 'la', 'Cruz', 'Müller', 'Möller', 'Jr.', 'III', 'MBA', 'Sam-ple', 'Sam', 'ple', 'D’Arcy'];
  const rnd = mulberry(31337);
  const make = () => Array.from({ length: 1 + rnd(5) }, () => pool[rnd(pool.length)]).join(rnd(6) === 0 ? ', ' : ' ');
  const flat = (n) => n.normalize('NFD').replace(/\p{M}/gu, '');
  let mainHits = 0;
  for (let i = 0; i < 8000; i++) {
    const a = make();
    const b = i % 4 === 0 ? make() : i % 4 === 1 ? flat(a) : i % 4 === 2 ? a.replace(/\./g, ' ') : a.split(/\s+/).reverse().join(' ');
    const kinds = { plain: { type: 'person', value: a }, name: { type: 'person', hashes: dNameHashes(a) }, at: { type: 'person', hashes: dPersonHashes(a, I2) } };
    for (const [k, e] of Object.entries(kinds)) {
      if (dSuppressed([e], b, I2)) { mainHits++; assert.ok(suppressedPerson([e], b, I2), `main suppresses ${k} ${JSON.stringify(a)} / ${JSON.stringify(b)}`); }
    }
    // (b) what is written here for a is recognised by main wherever main's own entry for a would be.
    const mine = { name: { type: 'person', hashes: nameHashesStored(a) }, at: { type: 'person', hashes: personHashesStored(a, I2) } };
    for (const k of ['name', 'at']) if (dSuppressed([kinds[k]], b, I2)) assert.ok(dSuppressed([mine[k]], b, I2), `main does not recognise what is written for ${k} ${JSON.stringify(a)} / ${JSON.stringify(b)}`);
  }
  assert.ok(mainHits > 1500, `only ${mainHits} pairs matched in the default branch: the generator is too thin`);
  // The reviewer's examples.
  assert.ok(suppressedPerson([{ type: 'person', value: 'Jordan Sample Ph. D.' }], 'Jordan Sample Ph D', I2));
  assert.ok(suppressedPerson([{ type: 'person', value: 'Zoë Sample' }], 'Zo Sample', I2));
  assert.ok(suppressedPerson([{ type: 'person', value: 'Sample 李明' }], 'Sample', I2));
  for (const n of ['José García', 'Zoë Example', 'Øyvind Sample', 'Jürgen Groß', 'Jordan Sample Ph.D.']) assert.ok(dSuppressed([{ type: 'person', hashes: personHashesStored(n, I2) }], n, I2), `the default branch recognises an entry written here for ${n}`);
});
