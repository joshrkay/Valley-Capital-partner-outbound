// A permanent guardrail for the forget text matcher (round seven). Invented names only.
//   - a frozen copy of the matcher as it was at commit 2b192db (test/fixtures/frozen-matcher-2b192db.mjs) is run beside the current one over a few
//     thousand random names and a fixed set of texts, at the strong and the weak level;
//   - (a) everything the frozen matcher redacts, the current one redacts too;
//   - (b) what the current one redacts beyond it is one of: an accent or case variant of the same words, the same words in another order or with a
//     comma, or a page-address segment the page-address rule reads. Anything else fails.
// Direct tests follow for the accent fix, the page-address rule, and "every spelling on file".
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { makeDir, put, account } from './kit.mjs';
import { loadRules } from '../src/rules.mjs';
import { readJson } from '../src/store.mjs';
import { personMatcher, forgetPerson } from '../src/forget.mjs';
import { roleWordsOf } from '../src/contactcheck.mjs';
import { nameTokens, foldText } from '../src/guard.mjs';
import { personMatcher as frozenMatcher, nameTokens as frozenTokens } from './fixtures/frozen-matcher-2b192db.mjs';

const rules = loadRules();
const NOW = new Date('2026-12-09T12:00:00Z');
const mulberry = (a) => (k) => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * k); };
const TOKEN = '[removed]';

// The characters of `text` that `out` (the same text after a redaction) has replaced with the token. The pieces between tokens are found in order.
function mask(text, out) {
  const pieces = out.split(TOKEN);
  const n = pieces.length - 1;
  const memo = new Map();
  const solve = (i, pos) => {
    if (!text.startsWith(pieces[i], pos)) return null;
    pos += pieces[i].length;
    if (i === n) return pos === text.length ? [] : null;
    const key = `${i}:${pos}`;
    if (memo.has(key)) return memo.get(key);
    let res = null;
    for (let end = pos + 1; end <= text.length && !res; end++) { const r = solve(i + 1, end); if (r) res = [[pos, end], ...r]; }
    memo.set(key, res);
    return res;
  };
  const spans = solve(0, 0);
  if (!spans) throw new Error(`cannot align ${JSON.stringify(text)} with ${JSON.stringify(out)}`);
  return spans;
}
const covered = (spans, k) => spans.some(([s, e]) => k >= s && k < e);

const FIRST = ['Jordan', 'Pat', 'Lee', 'Sam', 'Tim', 'Robin', 'Casey', 'Dana', 'Alex', 'Ann', 'Bo', 'Al', 'Ed', 'Kim', 'Ida', 'Ole', 'José', 'Zoë', 'Chloé', 'Zoé', 'Noé', 'Joël', 'Raphaël', 'Michaël', 'Gaëlle', 'Noémie', 'Maëlys', 'Søren', 'Łukasz', 'Renée', 'Iñaki', 'François', 'Jürgen', 'Anaïs', 'Björn', 'Øyvind', 'Ðorđe', 'Ana-María', 'Jean-Luc', "D'Arcy", 'Иван', 'Phœbe'];
const LAST = ['Sample', 'Example', 'Demo', 'Rust', 'Trust', 'Cash', 'Lender', 'Share', 'Rates', 'Price', 'Stock', 'Link', 'Ash', 'Hare', 'Ng', 'Le', 'Citroën', 'Boët', 'García', 'Groß', 'Østergaard', 'Müller', 'Lœb', "O'Brien", 'McNeil', 'de la Cruz', 'Van Dyke', 'Smith-Jones', 'Žižek', 'Çelik', 'Nowak', 'Петров'];
const PRE = ['', '', '', '', 'Dr. ', 'Ms '];
const SUF = ['', '', '', '', '', ' Jr.', ', PhD', ' (王伟)', ' (李明)'];
const strip = (s) => s.normalize('NFD').replace(/\p{M}/gu, '');
const ascii = (s) => foldText(s).replace(/[^a-z0-9]+/g, '');

const TITLE_INITIALS = ['c', 'm', 'a', 'p', 's'];
const textsFor = (name) => {
  const clean = name.replace(/\([^)]*\)/g, ' ').replace(/,?\s*(?:PhD|Jr\.)/g, ' ').replace(/^(?:Dr\.|Ms)\s+/, '').replace(/\s+/g, ' ').trim();
  const w = clean.split(' ');
  const first = w[0], last = w.at(-1), rest = w.slice(0, -1).join(' ');
  const f = ascii(first) || 'ivan', l = ascii(last) || 'petrov';
  const full = clean;
  return [
    `Met ${full} today.`, `${full.toUpperCase()} asked for a call.`, `Notes: ${strip(full)}; call back.`, `${last}, ${rest} signed.`, `${last} ${rest} signed.`,
    `Sample Bank & Trust: ${full} is the CCO.`, `${first} said yes; ${last} is on leave.`, `FIRST: ${first.toUpperCase()}, LAST: ${last.toUpperCase()}.`,
    'Sample Bank & Trust raised its trust fees and cash management pricing; the lender sold the share of the stock.',
    `https://samplebank.test/team/${f[0]}${l}`, `https://samplebank.test/people/${f[0]}-${l}.html`, `https://samplebank.test/people/${l}_${f[0]}/`, `https://samplebank.test/people/${f}-${l}`,
    `https://samplebank.test/team/${f}${l}`, `(https://samplebank.test/team/${f[0]}${l}).`, `www.samplebank.test/${f[0]}${l}`, `https://x.test/in/${f}-${l}-12ab`,
    `https://samplebank.test/wealth/${l}`, `https://samplebank.test/${f[0]}${l}?x=1#top`, `see https://samplebank.test/trust, https://samplebank.test/lender; and ${full}`,
    `https://samplebank.test/${l}/${f}`, `https://samplebank.test/about/${f[0]}${l}`, `https://samplebank.test/team/${l}${f[0]}.html`,
    // A colleague whose name is the requester's two words reversed ("Sam Jordan" for "Jordan Sample"): never read.
    `https://samplebank.test/team/${l[0]}-${f}`, ...TITLE_INITIALS.map((c) => `https://samplebank.test/team/${c}${l}`), `https://samplebank.test/team/${l[0]}${f}`, `https://samplebank.test/team/${l[0]}${f}.html`, `https://samplebank.test/people/${l[0]}_${f}/`,
    // The bank's own pages.
    'Sample Bank & Trust', 'https://samplebank.test/wealth/trust', 'https://samplebank.test/about/trust', 'https://samplebank.test/about/cash and https://samplebank.test/board/price',
  ];
};
const orders = (xs) => (xs.length <= 1 ? [xs] : xs.flatMap((x, i) => orders([...xs.slice(0, i), ...xs.slice(i + 1)]).map((r) => [x, ...r])));
// The same words, whatever the accents, the case, the order, the commas, the gaps (or no gap at all: "anamaria-le" is "Ana-María Le").
const variantOf = (S, words, toks) => {
  const ts = nameTokens(S);
  if (ts.length > 0 && ts.every((t) => words.has(t))) return true;
  const fused = foldText(S).replace(/[^a-z0-9]+/g, '');
  const sets = [toks, toks.filter((t) => /^[a-z0-9]+$/.test(t))];   // the whole name, or its Latin words alone (a name in two scripts is searched for both ways)
  return fused.length > 0 && sets.some((ws) => ws.length >= 1 && ws.length <= 4 && orders(ws).some((o) => new RegExp(`^${o.join('[a-z]?')}$`).test(fused)));   // a middle initial may sit between the words
};
const URL_RE = /https?:\/\/[^\s<>"'`)\]]+/gi;
const decode = (x) => { try { return decodeURIComponent(x); } catch { return x; } };
// An independent reading of the page-address rule: the span is a whole path segment whose parts hold the initial or the first name and the last
// word of the name, in either order, as two parts or as one.
// The people sections, written out here on purpose: a copy that does not follow the engine's list, so a change to that list shows up as a failure.
const PEOPLE = new Set(['team', 'teams', 'our-team', 'people', 'our-people', 'staff', 'leadership', 'leaders', 'executives', 'officers', 'directors', 'bios', 'bio', 'profile', 'profiles', 'authors', 'author', 'lenders', 'bankers', 'advisors', 'experts', 'employees']);
const segmentRule = (text, start, end, f, l) => {
  const u = [...text.matchAll(URL_RE)].find((m) => start >= m.index && end <= m.index + m[0].length);
  if (!u) return false;
  const S = text.slice(start, end);
  if (/[/?#]/.test(S)) return false;
  const stem = foldText(decode(S)).replace(/\.(?:html?|php|aspx?|jsp|shtml|xhtml|cfm|pdf)$/, '');
  const parts = stem.split(/[-_.+~]+/).filter(Boolean);
  const firsts = [[...f][0], f];
  if (parts.length === 1) {
    // Joined: the first name with the surname is read anywhere; the initial with the surname only directly under a people section.
    const before = text.slice(u.index, start).split('/');
    const under = before.length >= 5 && PEOPLE.has(foldText(decode(before.at(-2))).replace(/\.(?:html?|php|pdf)$/, ''));
    return firsts.some((i) => (i === f || under) && (parts[0] === i + l || parts[0] === l + i));
  }
  return parts.some((t, k) => firsts.some((i) => (t === i && parts[k + 1] === l) || (t === l && parts[k + 1] === i)));
};

// What the frozen matcher can see of a name is only its ASCII letters ("Zoë Østergaard" is "zo" and "stergaard" to it, "Jordan Lœb" is just "jordan").
// So (a) is checked on the plain spelling: the frozen matcher gets the name and the text with accents and ligatures written out ("Zoe Ostergaard"),
// the current one gets the name as typed and the same plain text. When even that leaves the frozen matcher with different words than the name has
// (a second script outside brackets), (a) is not checked for that name, and the run says how many. (b) is always checked on the text as it is.
const plain = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').replace(/[øØłŁđĐðÐ]/g, (c) => ({ ø: 'o', Ø: 'O', ł: 'l', Ł: 'L', đ: 'd', Đ: 'D', ð: 'd', Ð: 'D' })[c]).replace(/[æÆœŒß]/g, (c) => ({ æ: 'ae', Æ: 'AE', œ: 'oe', Œ: 'OE', ß: 'ss' })[c]);

test('differential: the current matcher redacts everything the frozen one of 2b192db did, and adds only variants and page-address segments', () => {
  const pick = mulberry(20261209);
  const counts = { names: 0, comparisons: 0, checkedA: 0, skippedA: 0, extra: 0, variant: 0, segment: 0 };
  const failA = [], failB = [], failC = [];
  const compare = (oldM, newM, text, level, ti, name, words, toks, f, l, checkA) => {
    counts.comparisons++;
    const o = oldM.redact(text, level), n = newM.redact(text, level);
    const mo = mask(text, o), mn = mask(text, n);
    if (checkA) for (let k = 0; k < text.length; k++) if (covered(mo, k) && !covered(mn, k)) { failA.push(`t${ti} ${level} | ${name} | ${text} | old: ${o} | new: ${n}`); break; }
    for (const [s, e] of mn) {
      let extra = false;
      for (let k = s; k < e; k++) if (!covered(mo, k)) { extra = true; break; }
      if (!extra) continue;
      counts.extra++;
      if (variantOf(text.slice(s, e), words, toks)) counts.variant++;
      else if (segmentRule(text, s, e, f, l)) counts.segment++;
      else failB.push(`t${ti} ${level} | ${name} | ${text} | extra: ${text.slice(s, e)} | new: ${n}`);
    }
  };
  for (let i = 0; i < 2500; i++) {
    const first0 = FIRST[pick(FIRST.length)], last0 = LAST[pick(LAST.length)], pre0 = PRE[pick(PRE.length)], suf0 = SUF[pick(SUF.length)];
    const natural = `${pre0}${first0} ${last0}${suf0}`;
    // One name in six is typed or on file surname-first with a comma ("Sample, Jordan"); the texts are still about the natural order.
    const CRED = ['CCO', 'MBA', 'Chief Credit Officer', 'Acme Bank', 'Phoenix', 'CPA', 'SVP'];
    const titled = pick(8) === 0 ? CRED[pick(CRED.length)] : '';
    const name = titled ? `${first0} ${last0}, ${titled}` : pick(6) === 0 ? `${last0}, ${first0}${suf0.startsWith(' (') ? suf0 : ''}` : natural;
    const inst = pick(2) ? { institutionNames: ['Sample Bank & Trust'] } : { institutionNames: [] };
    const newM = personMatcher({ name }, inst);
    const latin = name.replace(/\([^)]*\)/g, ' ');
    const toks = nameTokens(natural.replace(/\([^)]*\)/g, ' '));
    const words = new Set([...nameTokens(name), ...toks]);
    const f = toks[0] ?? '', l = toks.at(-1) ?? '';
    const faithful = frozenTokens(plain(latin)).sort().join(' ') === [...toks].sort().join(' ');
    counts.names++;
    const asTyped = frozenMatcher({ name }, inst), spelledOut = frozenMatcher({ name: plain(name) }, inst);
    // Whatever the frozen matcher does, the current one must find the name as typed, with the accents written out, and in capitals ("Chloé Sample").
    const t0 = textsFor(natural)[0];
    // (A name in three scripts, "Noé Петров (王伟)", is stored whole and found only whole: a stated limit of the two-script rule.)
    // (A surname-first comma spelling is checked when it has two words and no apostrophe: "Le, Ana-María" and "O'Brien, Ole" are not found in natural order; a stated limit that is older than this test.)
    const commaOk = !titled && (name === natural || (toks.length === 2 && !/'/.test(name)));
    if (commaOk && !(name !== latin && /\p{Script=Cyrillic}/u.test(latin))) for (const t of [t0, plain(t0), t0.toUpperCase()]) if (newM.redact(t, 'strong') === t) failC.push(`${name} | ${t}`);
    for (const [ti, text] of textsFor(natural).entries()) for (const level of ['strong', 'weak']) {
      compare(asTyped, newM, text, level, ti, name, words, toks, f, l, faithful && plain(name) === name);
      if (plain(name) !== name || plain(text) !== text) {
        if (faithful) { counts.checkedA++; compare(spelledOut, newM, plain(text), level, ti, name, words, toks, f, l, true); }
        else counts.skippedA++;
      }
    }
  }
  assert.ok(counts.names >= 2500 && counts.comparisons >= 100000, JSON.stringify(counts));
  const by = (xs) => JSON.stringify(Object.entries(xs.reduce((o, x) => { const k = x.split(' ')[0]; o[k] = (o[k] ?? 0) + 1; return o; }, {})));
  assert.deepEqual(failA.slice(0, 5), [], `(a) ${failA.length} things the frozen matcher redacted and the current one did not, by text ${by(failA)}`);
  assert.deepEqual(failB.slice(0, 5), [], `(b) ${failB.length} extra redactions that are neither a variant nor a page-address segment, by text ${by(failB)}`);
  assert.deepEqual(failC.slice(0, 5), [], `(c) ${failC.length} names the current matcher does not find as typed`);
  assert.ok(counts.variant > 0 && counts.segment > 0, `both kinds of extra were exercised: ${JSON.stringify(counts)}`);
  console.log(`# differential sizes: ${JSON.stringify(counts)}`);
});

// ---- Item 1: an accent on the second letter of "oe" and "ae" ----------------------------------------------------------------------------
test('names with an accented e after o or a are found as written, without accents, and in capitals', () => {
  for (const name of ['Chloé Sample', 'Zoé Example', 'Noé Demo', 'Joël Sample', 'Raphaël Example', 'Michaël Demo', 'Gaëlle Sample', 'Noémie Demo', 'Zoë Sample', 'Jordan Citroën', 'Jordan Boët', 'Phœbe Sample']) {
    const m = personMatcher({ name }, {});
    for (const text of [name, strip(name), name.toUpperCase()]) assert.equal(m.redact(`Met ${text} today.`, 'strong'), 'Met [removed] today.', `${name} / ${text}`);
    const first = name.split(' ')[0];
    assert.equal(m.redact(`${first} called.`, 'weak'), '[removed] called.', `${name}: the first name alone at the weak level`);
  }
});

// ---- Item 2: the surname's initial is not paired with the first name -----------------------------------------------------------------------
test('forgetting Jordan Sample leaves a colleague Sam Jordan and his page addresses alone', () => {
  const m = personMatcher({ name: 'Jordan Sample' }, { institutionNames: ['Acme Community Bank'] });
  for (const t of ['https://acme.test/team/s-jordan', 'https://acme.test/team/sjordan.html', 'https://acme.test/team/jordan-s', 'https://acme.test/team/sam-jordan'])
    assert.equal(m.mentions(t, 'strong'), false, t);
  const lee = personMatcher({ name: 'Lee Rodriguez' }, {});
  assert.equal(lee.mentions('https://acme.test/team/rlee', 'strong'), false);
  assert.equal(lee.mentions('https://acme.test/team/lrodriguez', 'strong'), true);
  assert.equal(lee.mentions('https://acme.test/team/lee-rodriguez', 'strong'), true);
});

test('end to end: Sam Jordan\'s findings and account link survive a deletion request for Jordan Sample', () => {
  const dir = makeDir();
  put(dir, 'suppression.json', { entries: [] });
  put(dir, 'accounts/acme-bank.json', account({ id: 'acme-bank', institutionKey: 'fdic:99999', person: { name: 'Jordan Sample', title: 'CCO', email: 'js@acmebank.test', phone: '', phoneType: '', timezone: '', mailingAddress: '' }, notes: 'Jordan Sample.' }));
  put(dir, 'accounts/acme-sa.json', account({ id: 'acme-sa', institutionKey: 'fdic:99999', person: { name: 'Sam Jordan', title: 'Head of Special Assets', email: 'sj@acmebank.test', phone: '', phoneType: '', timezone: '', mailingAddress: '' }, notes: 'Profile https://acmebank.test/team/s-jordan' }));
  put(dir, 'research/acme-sa.json', { findings: [{ id: 'p1', kind: 'person', claim: 'Sam Jordan is Head of Special Assets', quote: 'Sam Jordan, Head of Special Assets', source_url: 'https://acmebank.test/team/s-jordan' }, { id: 'p2', kind: 'person', claim: 'Sam Jordan joined in 2019', quote: 'joined 2019', source_url: 'https://acmebank.test/team/sjordan.html' }] });
  const before = JSON.stringify(readJson(join(dir, 'research', 'acme-sa.json')));
  forgetPerson({ dir, id: 'acme-bank', by: 'Pat Example', reason: 'r', confirm: 'Acme Community Bank', rules, now: NOW });
  assert.equal(JSON.stringify(readJson(join(dir, 'research', 'acme-sa.json'))), before, 'his findings are untouched');
  const sa = readJson(join(dir, 'accounts', 'acme-sa.json'));
  assert.equal(sa.notes, 'Profile https://acmebank.test/team/s-jordan');
  assert.equal(sa.person.name, 'Sam Jordan');
});

test('a surname-first spelling with a comma, typed or on file, still leaves Sam Jordan alone and removes j-sample', () => {
  for (const [onFile, typed] of [['Jordan Sample', 'Sample, Jordan'], ['Sample, Jordan', undefined], ['Sample, Jordan A.', undefined], ['Jordan Sample', 'Sample, Jordan A.']]) {
    const dir = makeDir();
    put(dir, 'suppression.json', { entries: [] });
    const P = (name, email) => ({ name, title: 'CCO', email, phone: '', phoneType: '', timezone: '', mailingAddress: '' });
    put(dir, 'accounts/acme-bank.json', account({ id: 'acme-bank', institutionKey: 'fdic:99999', person: P(onFile, 'js@acmebank.test'), notes: 'Pages https://acmebank.test/team/j-sample and https://acmebank.test/team/jsample.' }));
    put(dir, 'accounts/acme-sa.json', account({ id: 'acme-sa', institutionKey: 'fdic:99999', person: P('Sam Jordan', 'sj@acmebank.test'), notes: 'Profile https://acmebank.test/team/s-jordan and https://acmebank.test/team/sjordan' }));
    put(dir, 'research/acme-sa.json', { findings: [{ id: 'p1', kind: 'person', claim: 'Sam Jordan is Head of Special Assets', quote: 'Sam Jordan, Head of Special Assets', source_url: 'https://acmebank.test/team/s-jordan' }, { id: 'p2', kind: 'person', claim: 'Sam Jordan joined in 2019', quote: 'joined 2019', source_url: 'https://acmebank.test/team/sjordan.html' }] });
    const before = JSON.stringify(readJson(join(dir, 'research', 'acme-sa.json')));
    forgetPerson({ dir, id: 'acme-bank', by: 'Pat Example', reason: 'r', confirm: 'Acme Community Bank', ...(typed ? { name: typed } : {}), rules, now: NOW });
    const tag = `${onFile} / ${typed}`;
    assert.equal(JSON.stringify(readJson(join(dir, 'research', 'acme-sa.json'))), before, `${tag}: both findings stay`);
    assert.equal(readJson(join(dir, 'accounts', 'acme-sa.json')).notes, 'Profile https://acmebank.test/team/s-jordan and https://acmebank.test/team/sjordan', `${tag}: his links stay`);
    assert.equal(readJson(join(dir, 'accounts', 'acme-bank.json')).notes, 'Pages https://acmebank.test/team/[removed] and https://acmebank.test/team/[removed].', `${tag}: hers go`);
  }
});

test('"/about", "/board" and "/management" are not people sections: ordinary pages stay', () => {
  for (const [name, seg] of [['Tim Rust', 'trust'], ['Carl Ash', 'cash'], ['Pat Rice', 'price']]) {
    const m = personMatcher({ name }, {});
    for (const sec of ['about', 'about-us', 'who-we-are', 'board', 'management']) assert.equal(m.mentions(`https://acmebank.test/${sec}/${seg}`, 'strong'), false, `${sec}/${seg}`);
    assert.equal(m.mentions(`https://acmebank.test/team/${seg}`, 'strong'), true, `team/${seg}`);
  }
});

test('a title or a credential after a comma is never read as a first name', () => {
  const roleWords = roleWordsOf(rules.contacts?.knowledge, rules.contacts?.seats);
  const hits = (name, ts) => { const m = personMatcher({ name }, { institutionNames: ['Acme Community Bank'], roleWords }); return ts.map((x) => m.mentions(`https://acme.test/team/${x}`, 'strong')); };
  for (const name of ['Jordan Sample, CCO', 'Jordan Sample, Chief Credit Officer', 'Jordan Sample, MBA', 'Jordan Sample, Acme Bank', 'Jordan Sample, Phoenix'])
    assert.deepEqual(hits(name, ['csample', 'c-sample', 'msample', 'asample', 'psample', 's-jordan']), [false, false, false, false, false, false], name);
  for (const name of ['Sample, Jordan', 'Sample, Jordan A.']) assert.deepEqual(hits(name, ['j-sample', 'jsample', 's-jordan', 'sjordan']), [true, true, false, false], name);
  assert.deepEqual(hits('Sample-Example, Jordan', ['s-example', 's-jordan', 'sjordan', 'jsample']), [false, false, false, false]);
  assert.deepEqual(hits('Sample, CCO', ['csample', 'c-sample']), [false, false], 'a title after a one-word surname is not a first name');
  for (const name of ['Jordan Sample, PhD', 'Jordan Sample']) assert.deepEqual(hits(name, ['jsample', 'j-sample', 's-jordan', 'sjordan', 'csample']), [true, true, false, false, false], name);
  // The same on file, end to end: the spelling is the account's person.
  for (const onFile of ['Jordan Sample, CCO', 'Jordan Sample, MBA']) {
    const dir = makeDir();
    put(dir, 'suppression.json', { entries: [] });
    const P = (n, email) => ({ name: n, title: 'CCO', email, phone: '', phoneType: '', timezone: '', mailingAddress: '' });
    put(dir, 'accounts/acme-bank.json', account({ id: 'acme-bank', institutionKey: 'fdic:99999', person: P(onFile, 'js@acmebank.test'), notes: 'Mina https://acmebank.test/team/msample and Casey https://acmebank.test/team/csample.' }));
    forgetPerson({ dir, id: 'acme-bank', by: 'Pat Example', reason: 'r', confirm: 'Acme Community Bank', rules, now: NOW });
    assert.equal(readJson(join(dir, 'accounts', 'acme-bank.json')).notes, 'Mina https://acmebank.test/team/msample and Casey https://acmebank.test/team/csample.', onFile);
  }
});

// ---- Item 3: every spelling on file means the same words ----------------------------------------------------------------------------------
test('a spelling with a second-script part or an extra word is another person, not another spelling', () => {
  const dir = makeDir();
  put(dir, 'suppression.json', { entries: [] });
  const P = (name, email) => ({ name, title: 'CCO', email, phone: '', phoneType: '', timezone: '', mailingAddress: '' });
  put(dir, 'accounts/acme-bank.json', account({ id: 'acme-bank', institutionKey: 'fdic:99999', person: P('Jordan Sample', 'js@acmebank.test'), notes: 'Jordan Sample leads credit. The auditor 王伟 visited; Wang Wei signed.', people: [{ name: '王伟', title: 'Auditor' }, { name: 'Robin Lee', title: 'CFO' }] }));
  put(dir, 'accounts/other.json', account({ id: 'other', name: 'Other Bank', aliases: [], institutionKey: 'fdic:1111', person: P('Jordan Sample (王伟)', 'jsw@other.test') }));
  put(dir, 'contacts/known.json', { people: [{ name: 'Jordan Sample (王伟)', email: 'jsw@other.test', institution: 'Other Bank' }] });
  put(dir, 'calls/acme-bank/notes.md', 'Jordan Sample and 王伟 (auditor) on the call.\n');
  forgetPerson({ dir, id: 'acme-bank', by: 'Pat Example', reason: 'r', confirm: 'Acme Community Bank', rules, now: NOW });
  const a = readJson(join(dir, 'accounts', 'acme-bank.json'));
  assert.match(a.notes, /^\[removed\] leads credit\. The auditor 王伟 visited/, 'his name is gone, the other person\'s is not');
  assert.deepEqual(a.people.map((p) => p.name), ['王伟', 'Robin Lee'], 'the people list keeps 王伟');
  assert.equal(readJson(join(dir, 'accounts', 'other.json')).person.name, 'Jordan Sample (王伟)', 'the other bank\'s record is untouched');
  assert.equal(readJson(join(dir, 'contacts', 'known.json')).people[0].name, 'Jordan Sample (王伟)');
  assert.match(readFileSync(join(dir, 'calls', 'acme-bank', 'notes.md'), 'utf8'), /王伟 \(auditor\)/, 'the call note keeps 王伟');
});

test('a spelling whose every word is already a word of the typed name is still found (accents, order, comma)', () => {
  for (const [stored, typed] of [['José García', 'Jose Garcia'], ['García, José', 'Jose Garcia'], ['Garcia José', 'José García']]) {
    const dir = makeDir();
    put(dir, 'accounts/acme.json', account({ id: 'acme', institutionKey: 'fdic:1', person: { name: stored, title: 'CCO', email: 'p@acmebank.test', phone: '' }, notes: `Call with ${stored}.` }));
    put(dir, 'suppression.json', { entries: [] });
    forgetPerson({ dir, id: 'acme', by: 'Pat Example', reason: 'r', confirm: 'Acme Community Bank', name: typed, rules, now: NOW });
    assert.ok(!/Jos[eé]|Garc[ií]a/.test(readJson(join(dir, 'accounts', 'acme.json')).notes), `${stored} / ${typed}`);
  }
});

// ---- Item 4: the whole-word case ------------------------------------------------------------------------------------------------------------
test('"Tim Rust": ordinary page addresses stay; a segment directly under a people section goes', () => {
  const m = personMatcher({ name: 'Tim Rust' }, { institutionNames: ['Acme Community Bank'] });
  for (const p of ['trust', 'cash', 'lender', 'share', 'sales', 'rates', 'price', 'grants', 'stock', 'link']) assert.equal(m.mentions(`https://acmebank.test/wealth/${p}`, 'strong'), false, p);
  assert.equal(m.mentions('https://acmebank.test/wealth/trust', 'weak'), false);
  for (const section of ['team', 'our-team', 'people', 'staff', 'leadership', 'bios', 'profile', 'authors', 'lenders', 'advisors']) assert.equal(m.mentions(`https://acmebank.test/${section}/trust`, 'strong'), true, section);
  assert.equal(m.mentions('https://acmebank.test/news/trust', 'strong'), false, 'a section that is not a people section');
  for (const sep of ['t-rust', 't_rust', 't.rust', 'rust-t', 'tim-rust', 'timrust']) assert.equal(m.mentions(`https://acmebank.test/wealth/${sep}`, 'strong'), true, `${sep} counts anywhere`);
  assert.equal(m.redact('(https://acmebank.test/team/trust). And "https://acmebank.test/team/t-rust"; ok.', 'strong'), '(https://acmebank.test/team/[removed]). And "https://acmebank.test/team/[removed]"; ok.', 'trailing marks are not part of the address');
  for (const tail of ['.', ',', ';', ':', '!', '?', ')', ']', '}', "'", '"']) assert.equal(m.redact(`see https://acmebank.test/team/trust${tail}`, 'strong'), `see https://acmebank.test/team/[removed]${tail}`, `trailing ${tail}`);
  const bank = personMatcher({ name: 'Tim Rust' }, { institutionNames: ['Sample Bank & Trust'] });
  assert.equal(bank.mentions('https://samplebanktrust.test/team/trust', 'strong'), false, 'the bank\'s own name word is still kept');
});
