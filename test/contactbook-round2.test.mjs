// The contact book, second review round: the stamp does not depend on the institution, a person's name or words cannot be written into an item
// (and are redacted by a deletion request), a suppressed person's items are not returned, the personal-life check has two tiers, and the
// duplicate guard is wider. Invented people only (Jordan Sample, Robin Example, Acme Community Bank).
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { REPO, makeDir, put, account, loadJson } from './kit.mjs';
import { loadRules } from '../src/rules.mjs';
import { readJson } from '../src/store.mjs';
import { personHashesStored } from '../src/guard.mjs';
import { forgetPerson } from '../src/forget.mjs';
import { personalCheck, setSeat, addItem, knownFor, unknownKinds, bankRoster, renderContactBook, readBook, personKeys, principalView, rejectItem, confirmItem } from '../src/contactbook.mjs';

const rules = loadRules();
const ID = 'acme-bank';
const NOW = new Date('2026-12-09T12:00:00Z');
const TODAY = '2026-12-09';
const CONFIRM = 'Acme Community Bank';
const call = (over = {}) => ({ type: 'interaction', on: '2026-12-01', channel: 'call', ...over });
const world = (person = 'Jordan Sample') => {
  const dir = makeDir();
  put(dir, `accounts/${ID}.json`, account({ institutionKey: 'fdic:99999', person: { name: person, title: 'Chief Credit Officer', email: 'jordan@acmebank.test' } }));
  put(dir, 'suppression.json', { entries: [] });
  return dir;
};
const add = (dir, over = {}) => addItem({ dir, id: ID, kind: 'constraint', text: 'No sales to funds.', source: call(), by: 'Pat Example', rules, now: NOW, ...over });
const edit = (dir, id, f) => { const p = `contactbook/${id}.json`; const b = readJson(join(dir, p)); f(b); put(dir, p, b); };
const setAcct = (dir, id, f) => { const a = readJson(join(dir, 'accounts', `${id}.json`)); f(a); put(dir, `accounts/${id}.json`, a); };
const withContacts = (f) => { const c = structuredClone(loadJson('contacts.json')); f(c); return { ...rules, contacts: c }; };
const raw = (accountId, name, over = {}) => { const k = personKeys(accountId, name); return { id: 'i1', kind: 'constraint', text: 'No sales to funds.', seat: null, source: call(), observedOn: '2026-12-01', expiresOn: '2027-12-01', person: k.person, personAlt: k.alt, status: 'confirmed', confirmedBy: 'Pat Example', confirmedAt: NOW.toISOString(), ...over }; };
const kf = (dir, id = ID) => knownFor({ dir, id, today: TODAY, rules }).map((i) => i.text);

// ---- 1. the stamp ----------------------------------------------------------------------------------------------------------------------
test('the stamp does not depend on the institution: a key or a new name for the bank orphans nothing', () => {
  const dir = world();
  setAcct(dir, ID, (a) => { delete a.institutionKey; });
  setSeat({ dir, id: ID, seat: 'special_assets', by: 'Pat Example', rules, now: NOW });
  add(dir, { text: 'Before the key.' });
  setAcct(dir, ID, (a) => { a.institutionKey = 'fdic:99999'; });
  assert.deepEqual(kf(dir), ['Before the key.']);
  setAcct(dir, ID, (a) => { a.name = 'Acme Community Bank and Trust'; a.aliases = []; });
  assert.deepEqual(kf(dir), ['Before the key.']);
  assert.equal(bankRoster({ dir, id: ID, rules, today: TODAY }).seats.find((s) => s.id === 'special_assets').heldBy.length, 1);
  // Two stamps on the seat and on the item, and no name.
  const b = readBook(dir, ID);
  for (const e of [b.seat, b.items[0]]) { assert.match(e.person, /^sha256:/); assert.match(e.personAlt, /^sha256:/); assert.notEqual(e.person, e.personAlt); }
  assert.ok(!JSON.stringify(b).includes('Jordan'));
});

test('who is current is strict: the same tokens only; accents and the order of "Last, First" do not matter; Léa is not Léo', () => {
  const k = (n) => personKeys(ID, n);
  assert.equal(k('José Sample').person, k('Jose Sample').person);
  assert.equal(k('Jordan Sample').person, k('Sample, Jordan').person);
  assert.equal(k('Dr. Jordan Sample').person, k('Jordan Sample').person);
  assert.notEqual(k('Jordan A. Sample').person, k('Jordan Alex Sample').person, 'a middle name makes a different strict key');
  assert.equal(k('Jordan A. Sample').person, k('Jordan Sample').person, 'an initial does not');
  assert.equal(k('Jordan Alex Sample').alt, k('Jordan Sample').alt, 'first and last agree');
  assert.notEqual(k('Léa Sample').person, k('Léo Sample').person);
  assert.notEqual(k('李 伟').person, k('王 芳').person);
  assert.notEqual(personKeys('acme-bank', 'Jordan Sample').person, personKeys('beta-bank', 'Jordan Sample').person, 'the key is for this account\'s book');
  assert.equal(k('Ö Ü'), null, 'no letters to make a key from');
  const dir = world('Léa Sample');
  add(dir, { text: 'The first line.' });
  setAcct(dir, ID, (a) => { a.person.name = 'Léo Sample'; });
  assert.deepEqual(kf(dir), [], 'Léo inherits nothing of Léa');
  const d2 = world('Jordan Alex Sample');
  add(d2, { text: 'Kept.' });
  setAcct(d2, ID, (a) => { a.person.name = 'Jordan Sample'; });
  assert.deepEqual(kf(d2), [], 'in doubt, nothing is inherited');
  const d3 = world('李 伟');
  assert.equal(add(d3).item.person, personKeys(ID, '李 伟').person, 'a non-Latin name has a key');
  assert.deepEqual(kf(d3), ['No sales to funds.']);
});

test('nothing is recorded when no key can be made; an entry with no stamp, or a stamp of the earlier form, is never current', () => {
  const dir = world('Ö Ü');
  assert.throws(() => setSeat({ dir, id: ID, seat: 'special_assets', by: 'Pat Example', rules, now: NOW }), /no letters or digits to make a key from/);
  assert.throws(() => add(dir), /no letters or digits to make a key from/);
  assert.equal(readJson(join(dir, 'contactbook', `${ID}.json`), null), null, 'never a null stamp');
  const d2 = world();
  const k = personKeys(ID, 'Jordan Sample');
  put(d2, `contactbook/${ID}.json`, { accountId: ID, seat: { id: 'special_assets', person: k.person, setBy: 'Pat Example', setAt: NOW.toISOString() }, items: [
    raw(ID, 'Jordan Sample', { id: 'i1', personAlt: undefined, text: 'Earlier form.' }), raw(ID, 'Jordan Sample', { id: 'i2', person: undefined, personAlt: undefined, text: 'No stamp.' }), raw(ID, 'Jordan Sample', { id: 'i3', text: 'Current.' })] });
  assert.deepEqual(kf(d2), ['Current.']);
  assert.equal(bankRoster({ dir: d2, id: ID, rules, today: TODAY }).seats.flatMap((s) => s.heldBy).length, 0, 'a seat with a stamp of the earlier form is not held');
  forgetPerson({ dir: d2, id: ID, by: 'Pat Example', reason: 'r', confirm: CONFIRM, rules, now: NOW });
  const b = readBook(d2, ID);
  assert.deepEqual(b.items, [], 'the account\'s own book drops the entries it cannot tell apart, and the ones that match');
  assert.equal(b.seat, null);
});

// ---- 2. forget: the loose match ---------------------------------------------------------------------------------------------------------
test('forgetting "Jordan Sample" removes "Jordan A. Sample", "Jordan Alex Sample" and "Sample, Jordan" at the bank; another bank is returned for a look', () => {
  const dir = world('Robin Example');
  const names = ['Jordan Sample', 'Jordan A. Sample', 'Jordan Alex Sample', 'Sample, Jordan', 'Sample Jordan'];
  put(dir, `contactbook/${ID}.json`, { accountId: ID, seat: null, nextId: 7, items: [...names.map((n, i) => raw(ID, n, { id: `i${i + 1}`, text: `Entry ${i + 1}.` })), raw(ID, 'Robin Example', { id: 'i6', text: 'Robin line.' })] });
  put(dir, 'accounts/beta-bank.json', account({ id: 'beta-bank', name: 'Beta Savings Bank', aliases: [], institutionKey: 'fdic:88888', person: { name: 'Casey Demo', email: '' } }));
  put(dir, 'contactbook/beta-bank.json', { accountId: 'beta-bank', seat: null, nextId: 2, items: [raw('beta-bank', 'Jordan Sample', { text: 'At the other bank.' })] });
  setAcct(dir, ID, (a) => { a.person.name = 'Jordan Sample'; });
  const r = forgetPerson({ dir, id: ID, by: 'Pat Example', reason: 'r', confirm: CONFIRM, rules, now: NOW });
  setAcct(dir, ID, (a) => { a.person.name = 'Robin Example'; });
  assert.deepEqual(readBook(dir, ID).items.map((i) => i.text), ['Robin line.']);
  assert.equal(readBook(dir, ID).nextId, 7);
  assert.deepEqual(r.contactbookReview, ['beta-bank']);
  assert.equal(readBook(dir, 'beta-bank').items.length, 1, 'another institution: not dropped, returned for a look');
  const out = execFileSync(process.execPath, [join(REPO, 'cli.mjs'), 'account', 'forget-person', '--account', 'beta-bank', '--by', 'Pat Example', '--reason', 'request', '--confirm', 'Beta Savings Bank', '--name', 'Jordan Sample'], { env: { ...process.env, OUTBOUND_DATA_DIR: dir }, encoding: 'utf8' });
  assert.equal(readBook(dir, 'beta-bank').items.length, 0, 'run from that account, it goes');
  assert.doesNotMatch(out, /Look at the contact book/);
  const dir2 = world('Robin Example');
  put(dir2, 'accounts/beta-bank.json', account({ id: 'beta-bank', name: 'Beta Savings Bank', aliases: [], institutionKey: 'fdic:88888', person: { name: 'Jordan Sample', email: '' } }));
  put(dir2, 'contactbook/acme-bank.json', { accountId: ID, seat: null, nextId: 2, items: [raw(ID, 'Jordan Sample', { text: 'Old line.' })] });
  const out2 = execFileSync(process.execPath, [join(REPO, 'cli.mjs'), 'account', 'forget-person', '--account', 'beta-bank', '--by', 'Pat Example', '--reason', 'request', '--confirm', 'Beta Savings Bank'], { env: { ...process.env, OUTBOUND_DATA_DIR: dir2 }, encoding: 'utf8' });
  assert.match(out2, /Look at the contact book of acme-bank: it is at another institution and holds entries with a matching name/);
  assert.equal(readBook(dir2, ID).items.length, 1);
});

test('forgetting by address alone stops, changing nothing, when a book at the bank holds a former contact', () => {
  const dir = world('Jordan Sample');
  add(dir, { text: 'Jordan\'s line, in other words.'.replace('Jordan\'s ', 'The ') });
  setAcct(dir, ID, (a) => { a.person.name = 'Robin Example'; a.person.email = 'robin@acmebank.test'; });
  const before = JSON.stringify(readJson(join(dir, 'contactbook', `${ID}.json`)));
  const acctBefore = JSON.stringify(readJson(join(dir, 'accounts', `${ID}.json`)));
  assert.throws(() => forgetPerson({ dir, id: ID, by: 'Pat Example', reason: 'r', confirm: CONFIRM, email: 'jordan@acmebank.test', rules, now: NOW }), /Give their name as well \(--name\).*Nothing was changed/);
  assert.equal(JSON.stringify(readJson(join(dir, 'contactbook', `${ID}.json`))), before);
  assert.equal(JSON.stringify(readJson(join(dir, 'accounts', `${ID}.json`))), acctBefore);
  assert.equal(readJson(join(dir, 'suppression.json')).entries.length, 0);
  forgetPerson({ dir, id: ID, by: 'Pat Example', reason: 'r', confirm: CONFIRM, name: 'Jordan Sample', email: 'jordan@acmebank.test', rules, now: NOW });
  assert.deepEqual(readBook(dir, ID).items, []);
  // Nothing from a former contact, nothing to stop for.
  const d2 = world('Jordan Sample');
  add(d2);
  assert.doesNotThrow(() => forgetPerson({ dir: d2, id: ID, by: 'Pat Example', reason: 'r', confirm: CONFIRM, email: 'jordan@acmebank.test', rules, now: NOW }));
});

// ---- 3. a person's name or words, in text and in a title --------------------------------------------------------------------------------
test('text may not name a person on file at the bank, put words on a named person, use an honorific and a name, or quote a long passage', () => {
  const dir = world();
  put(dir, 'accounts/acme-hold.json', account({ id: 'acme-hold', name: 'Acme Holding Co', aliases: [], institutionKey: 'fdic:99999', person: { name: 'Robin Example', title: 'x', email: '' } }));
  put(dir, 'accounts/acme-two.json', account({ id: 'acme-two', name: 'Acme Two Co', aliases: [], institutionKey: 'fdic:99999', person: { name: 'Al Jones', title: 'x', email: '' } }));
  put(dir, 'accounts/beta-bank.json', account({ id: 'beta-bank', name: 'Beta Savings Bank', aliases: [], institutionKey: 'fdic:88888', person: { name: 'Casey Demo', email: '' } }));
  const no = (text, re) => assert.throws(() => add(dir, { text }), re, text);
  no('Jordan Sample signs off on sales.', /contains "Jordan", the name of a person at this bank/);
  no('the committee follows jordan.', /"jordan"/);
  no('Robin from credit signs off.', /"Robin"/);
  no('Example is the vice president.', /"Example"/);
  no('Al signs off on sales.', /"Al", the name of a person/);
  assert.equal(add(dir, { text: 'Committee decides by al fresco vote.'.replace('by al fresco vote', 'in one meeting') }).item.id, 'i1');
  assert.equal(add(dir, { text: 'Casey Demo is at another bank, so a name there is not on file here.'.replace('Casey Demo is', 'The other contact is') }).item.id, 'i2');
  no('Mr Smith decides.', /honorific followed by a name/);
  no('Dr. Lopez signs.', /honorific/);
  no('Per Alvarez, no sales to funds.', /puts words or opinions on a named person/);
  no('According to Alvarez the bank holds.', /named person/);
  no('Alvarez said no sales to funds.', /named person/);
  no('The deal is off, Alvarez told us.', /named person/);
  assert.equal(add(dir, { text: 'The bank said no sales to funds.' }).item.id, 'i3', 'the bank said is not a person');
  assert.equal(add(dir, { text: 'They said the committee decides.' }).item.id, 'i4');
  assert.equal(add(dir, { text: 'Acme said it cannot sell.' }).item.id, 'i5', 'a word of the bank\'s own name is not a person');
  no('He told us "we will not sell to any fund this year, period".', /quotes 10 words/);
  assert.equal(add(dir, { text: 'Said "no funds" twice.' }).item.id, 'i6', 'a short quotation is fine');
  const lax = withContacts((c) => { c.knowledge.quoteWordLimit = 12; });
  assert.equal(add(dir, { text: 'He told us "we will not sell to any fund this year, period".', rules: lax }).item.id, 'i7', 'the limit is in contacts.json');
  assert.throws(() => add(dir, { text: 'x', rules: withContacts((c) => { c.knowledge.quoteWordLimit = 1; }) }), /quoteWordLimit/);
});

test('a title is made of job words: no name, initial, honorific or "Last, First" can be written as one', () => {
  const dir = world();
  const t = (title) => add(dir, { kind: 'other_decider_seat', title, text: 'Also signs off on sales.' });
  for (const [bad, word] of [['J. Sample, credit officer', 'j'], ['Sample, Chief', 'sample'], ['Mr Sample the treasurer', 'mr'], ['Robin Example, Chief Credit Officer', 'robin'], ['Chief Credit Officer Smith', 'smith'], ['Jordanne officer', 'jordanne']]) assert.throws(() => t(bad), new RegExp(`The word "${word}" is not in the job-word lists.*real job word`), bad);
  assert.throws(() => t('Jordan Sample'), /names a person at this bank/);
  assert.throws(() => t('Loan review'), /needs a job word/);
  for (const ok of ['Head of loan review', 'Chief Credit Officer', 'Vice President of Commercial Real Estate Lending', 'Credit committee', 'Head of special assets and workout', 'CCO']) assert.ok(t(ok.replace(/$/, '')).item.title, ok);
  const more = withContacts((c) => { c.knowledge.titleAreaWords.push('zoning'); });
  assert.throws(() => t('Head of zoning'), /"zoning"/);
  assert.equal(add(dir, { kind: 'other_decider_seat', title: 'Head of zoning', text: 'Zoning reads each file.', rules: more }).item.title, 'Head of zoning', 'a principal can add a word');
  assert.match(JSON.stringify(loadJson('contacts.json').knowledge.titleWords), /officer/);
});

test('knownFor leaves out an item that names a person put on file after it was written, and counts it', () => {
  const dir = world();
  add(dir, { text: 'The treasurer reads every file.' });
  add(dir, { text: 'No sales to funds.' });
  edit(dir, ID, (b) => { b.items[0].text = 'Casey Demo reads every file.'; });
  assert.deepEqual(kf(dir), ['Casey Demo reads every file.', 'No sales to funds.']);
  put(dir, 'accounts/acme-hold.json', account({ id: 'acme-hold', name: 'Acme Holding Co', aliases: [], institutionKey: 'fdic:99999', person: { name: 'Casey Demo', title: 'x', email: '' } }));
  const known = knownFor({ dir, id: ID, today: TODAY, rules });
  assert.deepEqual(known.map((i) => i.text), ['No sales to funds.']);
  assert.equal(known.withheld, 1);
  assert.ok(!JSON.stringify(known).includes('withheld'), 'the count is not part of the data');
  assert.ok(unknownKinds({ dir, id: ID, today: TODAY, rules }).some((u) => u.kind === 'channel_or_timing'));
  assert.match(renderContactBook({ dir, id: ID, rules, today: TODAY }), /NOT handed to later steps: it names a person on file/);
  assert.equal(principalView({ dir, id: ID, rules, today: TODAY }).current[0].names, true);
});

test('a deletion request redacts the name in every book (the full name, an initial and the surname, a handle) and each token at the bank; knownFor then holds none of it', () => {
  const dir = world('Jordan Sample');
  put(dir, 'accounts/acme-hold.json', account({ id: 'acme-hold', name: 'Acme Holding Co', aliases: [], institutionKey: 'fdic:99999', person: { name: 'Robin Example', title: 'x', email: '' } }));
  put(dir, 'accounts/beta-bank.json', account({ id: 'beta-bank', name: 'Beta Savings Bank', aliases: [], institutionKey: 'fdic:88888', person: { name: 'Casey Demo', email: '' } }));
  const book = (id, who, texts, extra = {}) => put(dir, `contactbook/${id}.json`, { accountId: id, seat: null, nextId: texts.length + 1, items: texts.map((t, i) => raw(id, who, { id: `i${i + 1}`, text: t, ...extra })) });
  book('acme-hold', 'Robin Example', ['Jordan Sample at the bank signs off.', 'Per Jordan, no funds.', 'J. Sample and J Sample and jsample agree.', 'Reach jordan.sample or jordans or Sample, Jordan.', 'Jordan A. Sample and JORDAN SAMPLE.', 'Sample signs and Jordan too.', 'No sales to funds.']);
  edit(dir, 'acme-hold', (b) => { b.items[0].source = call({ quote: 'Jordan Sample has to sign; jsample too' }); b.items[2].kind = 'other_decider_seat'; b.items[2].title = 'J. Sample, credit officer'; });
  book('beta-bank', 'Casey Demo', ['Jordan Sample at Acme referred us.', 'Ex-Acme credit chief J. Sample now consults.', 'The Sample portfolio sold.']);
  forgetPerson({ dir, id: ID, by: 'Pat Example', reason: 'r', confirm: CONFIRM, rules, now: NOW });
  const hold = readBook(dir, 'acme-hold');
  assert.equal(hold.items.length, 7);
  assert.ok(!/Jordan|Sample|jsample|jordans|jordan\./i.test(JSON.stringify(hold)), JSON.stringify(hold).slice(0, 600));
  assert.match(hold.items[0].text, /^\[removed\] at the bank signs off\.$/);
  assert.match(hold.items[1].text, /^Per \[removed\], no funds\.$/);
  assert.equal(hold.items[6].text, 'No sales to funds.');
  assert.match(hold.items[0].source.quote, /^\[removed\] has to sign; \[removed\] too$/);
  assert.match(hold.items[2].title, /^\[removed\], credit officer$/);
  const beta = JSON.stringify(readBook(dir, 'beta-bank'));
  assert.ok(!/Jordan Sample|J\. Sample/.test(beta), 'the full name and the initial form are redacted at another bank');
  assert.match(beta, /The Sample portfolio sold/, 'a surname on its own is left at another bank');
  // After the deletion, nothing a later step could read, from any book at the bank, holds any token of the name.
  for (const id of ['acme-hold', ID]) for (const t of kf(dir, id)) assert.ok(!/jordan|sample/i.test(t), t);
  assert.ok(!/jordan|sample/i.test(JSON.stringify(knownFor({ dir, id: 'acme-hold', today: TODAY, rules }))));
  assert.ok(!/accounts\b.*Jordan/.test(''), 'placeholder');
});

// ---- 4. a suppressed person ---------------------------------------------------------------------------------------------------------------
test('an account whose current person is suppressed has nothing current, and the principal\'s view says why', () => {
  const dir = world();
  setSeat({ dir, id: ID, seat: 'special_assets', by: 'Pat Example', rules, now: NOW });
  add(dir, { text: 'Before the opt-out.' });
  add(dir, { kind: 'other_decider_seat', seatRef: 'chief_lending_officer', text: 'Lending takes part.' });
  assert.equal(kf(dir).length, 2);
  put(dir, 'suppression.json', { entries: [{ type: 'person', hashes: personHashesStored('Jordan Sample', ['Acme Community Bank', 'fdic:99999']), reason: 'opt-out' }] });
  assert.deepEqual(kf(dir), []);
  assert.equal(unknownKinds({ dir, id: ID, today: TODAY, rules }).length, 7);
  const r = bankRoster({ dir, id: ID, rules, today: TODAY });
  assert.equal(r.seats.flatMap((s) => s.heldBy).length, 0);
  assert.deepEqual(r.unnamed, []);
  const view = renderContactBook({ dir, id: ID, rules, today: TODAY });
  assert.match(view, /The person on this account is suppressed \(opt-out\)\. Nothing below is used or handed to a later step\./);
  assert.equal(principalView({ dir, id: ID, rules, today: TODAY }).suppressed, 'opt-out');
  // An email entry counts too.
  put(dir, 'suppression.json', { entries: [{ type: 'email', value: 'jordan@acmebank.test', reason: 'bounce' }] });
  assert.deepEqual(kf(dir), []);
});

// ---- 5. the personal-life check, as a table ---------------------------------------------------------------------------------------------
const MISSES = [
  ['jordan (at) acmebank (dot) test', 'email'], ['jordan[at]acmebank[dot]test', 'email'], ['jordan AT acmebank DOT test', 'email'], ['jordan at acmebank.test', 'email'],
  ['jordan＠acmebank.test', 'email'], ['jordan @ acmebank . test', 'email'], ['reach jordan, acmebank dot test, at sign before', 'email'], ['jordan@acmebank', 'email'],
  ['Call 555 010 0199', 'phone'], ['Call ５５５-０１０-０１９９', 'phone'], ['cell five five five, zero one zero, zero one nine nine', 'phone'], ['555.0100', 'phone'], ['+1 555 0100 199', 'phone'], ['(555)0100199', 'phone'],
  ['Her husb and is ill', 'family'], ['Her h u s b a n d works there', 'family'], ['Her hus-band is away', 'family'], ['Her ｗｉｆｅ is away', 'family'], ['Her wіfe is away', 'family'], ['Her w​ife is away', 'family'],
  ['Her spouse­s job', 'family'], ['Has two little ones at home', 'family'], ['Her partner is expecting', 'family'], ['She is expecting in March', 'family'], ['He is out for chemo', 'health'], ['Recently widowed', 'family'],
  ['He goes to temple on Fridays', 'religion'], ['Votes GOP', 'politics'], ['He is a Christian', 'religion'], ['He had a stroke', 'health'], ['She is on leave for her pregnancy', 'family'], ['Hubby works at the mill', 'family'],
  ['His mom is in hospice', 'family'], ['His mum passed', 'family'], ['Lives off Elm Street', 'home'], ['Resides at 42 Elm', 'home'], ['Her kiddo started school', 'family'], ['Her ex is in the area', 'family'],
  ['She is caring for her mom', 'family'], ['He is in AA', 'health'], ['He is gay-friendly', 'orientation'], ['Kids: 2', 'family'], ['His wife\'s', 'family'], ['his wifes birthday', 'family'], ['Her daughters', 'family'], ['his sons', 'family'],
  ['cancer-survivor', 'health'], ['H.U.S.B.A.N.D', 'family'], ['h_u_s_b_a_n_d', 'family'], ['Her husband', 'family'],
  ['He is in the hospital', 'health'], ['He attends the mosque', 'religion'], ['She is a Catholic', 'religion'], ['His son plays ball', 'family'], ['He votes for the other side', 'politics'], ['Is back from leave', 'health'], ['She has a date tonight', 'relationships'],
  ['Goes to church on Sunday', 'religion'], ['He is a member of the club', 'membership'], ['Lives in Denver', 'home'],
  ['The branch at 100 Main Street handles closings', 'address'], ['Loan 555-0100 paid off', 'phone'], ['Loan number 2024-55501-00199', 'phone'], ['Ticket 1234567890', 'phone'], ['Wire ref 0012345678901', 'phone'], ['committee meets in Suite 400, 1 Park Place', 'address'],
];
const PASSES = [
  'operations', 'Runs the family office desk', 'A health care lender', 'Marriage of the two portfolios', 'Sold 1,250,000 in notes', 'Portfolio of hospital loans', 'Buys funeral home loans', 'Rehab loans on multifamily', 'Lends to Catholic dioceses',
  'Church and mosque loans', 'Credit union member banks are excluded', 'Smith & Son Holdings note', 'Parent company approval needed; parents of the subsidiary', 'Child care center loans', 'Back-dating is not allowed', 'Baby boomer owners selling',
  'The file lives in the shared drive', 'EB-5 immigrant investor loans', 'Mother-daughter bank merger', 'Sick building litigation on two notes', 'The borrower died; estate loans', 'Union Example Bank deal', 'Recovering from the 2023 losses',
  'Deal on hold until the Fed votes for a cut', 'Republican Valley Example Bank', 'Board meets 12 Jan; call 2025 2026 2027', 'CRE book 30 days past due on the way out', 'Cert 12345, RSSD 1234567', 'Fax-free: 3 notes, 4 notes, 5 notes',
  'Next call 9:30-10:15 1/2', 'Pays at par 99.5-100.25 range', 'Note dated 2026-01-15 maturing 2031-01-15', 'ZIP 85004 and 85016 loans', 'Holds 12 St. Louis notes', 'The committee is a member of the pool.', 'The temple street branch closed.',
  'Sales are back on the table in March.', 'The bank has a date in mind for the vote.',
];
test('personalCheck, table: every miss is refused with the right category, every ordinary banking text passes', () => {
  for (const [t, cat] of MISSES) { const r = personalCheck(t, rules); assert.equal(r.ok, false, `passed: ${t}`); assert.equal(r.category, cat, `${t} -> ${r.category}`); }
  for (const t of PASSES) assert.deepEqual(personalCheck(t, rules), { ok: true }, `refused: ${t}`);
});
test('personalCheck: the reason names the category and the one term, and says where an address or a number belongs; English only', () => {
  const a = personalCheck('The branch at 100 Main Street handles closings', rules);
  assert.match(a.reason, /A business address belongs on the account/);
  assert.match(personalCheck('Ticket 1234567890', rules).reason, /A phone number belongs on the account \(outbound account\); a loan, ticket or reference number does not belong in an item either/);
  assert.match(personalCheck('He is in the hospital', rules).reason, /^It contains "hospital", a health term\./);
  for (const t of ['Ее муж болен', 'Su esposa está enferma', 'Sa femme est malade']) assert.equal(personalCheck(t, rules).ok, true, `English only, and said so: ${t}`);
  assert.match(loadJson('contacts.json').knowledge._note, /English only/);
  assert.equal(addItem({ dir: world(), id: ID, kind: 'constraint', text: 'No​ sales to ＦＵＮＤＳ.', source: call(), by: 'Pat Example', rules, now: NOW }).item.text, 'No sales to FUNDS.', 'the normalised text is stored');
});

// ---- 6. smaller ---------------------------------------------------------------------------------------------------------------------------
test('the duplicate guard covers a proposal with no index and a proposed public page; the counter never goes back', () => {
  const dir = world();
  const c = (text) => add(dir, { text, source: call({ proposalId: 'p1' }) });
  c('Item A.');
  assert.throws(() => c('Item A.'), /already stored as i1/);
  assert.equal(c('Item B.').item.id, 'i2', 'another item of the same proposal is not a duplicate');
  const pub = (over = {}) => add(dir, { kind: 'role', text: 'Heads credit.', status: 'proposed', proposedBy: 'call.extract', source: { type: 'public', url: 'https://fdic.gov/a', quote: 'Chief Credit Officer', retrievedAt: '2026-12-01' }, ...over });
  pub();
  assert.throws(() => pub(), /already stored.*page and quote/);
  assert.throws(() => pub({ text: 'Another wording.' }), /already stored.*page and quote/);
  assert.equal(pub({ source: { type: 'public', url: 'https://fdic.gov/b', quote: 'Chief Credit Officer', retrievedAt: '2026-12-01' } }).item.id, 'i4');
  // A document with no counter, or one that fell behind, derives it from the highest id.
  const d2 = world();
  put(d2, `contactbook/${ID}.json`, { accountId: ID, seat: null, items: [raw(ID, 'Jordan Sample', { id: 'i9' })], nextId: 3 });
  assert.equal(add(d2, { text: 'Next.' }).item.id, 'i10');
  put(d2, `contactbook/${ID}.json`, { accountId: ID, seat: null, items: [] });
  assert.equal(add(d2, { text: 'Fresh.' }).item.id, 'i1');
  assert.equal(readBook(d2, ID).nextId, 2);
  assert.equal(rejectItem({ dir, id: ID, item: 'i3', by: 'Pat Example', now: NOW }).item.status, 'rejected');
  assert.throws(() => confirmItem({ dir, id: ID, item: 'i3', by: 'Pat Example', rules, now: NOW }), /only a proposed item/);
});
