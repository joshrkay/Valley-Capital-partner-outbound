// The contact book after review (docs/contact-book.md): items carry the person they came from, forget covers a person who has left the
// account, knownFor is a small projection that follows the rules, the personal-life check is a higher floor, titles and public sources are
// tighter, and the store has what the later phases need. Invented people only (Jordan Sample, Robin Lee, Acme Community Bank).
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { REPO, makeDir, put, account, loadJson } from './kit.mjs';
import { loadRules } from '../src/rules.mjs';
import { readJson } from '../src/store.mjs';
import { forgetPerson } from '../src/forget.mjs';
import { setPerson } from '../src/accounts.mjs';
import {
  validateContactRules, personalCheck, setSeat, addItem, confirmItem, rejectItem, withdrawItem, closeItem, knownFor, unknownKinds, bankRoster,
  renderContactBook, readBook, principalView, contactbookLoads,
} from '../src/contactbook.mjs';

const rules = loadRules();
const ID = 'acme-bank';
const NOW = new Date('2026-12-09T12:00:00Z');
const TODAY = '2026-12-09';
const world = () => {
  const dir = makeDir();
  put(dir, `accounts/${ID}.json`, account({ institutionKey: 'fdic:99999' }));
  put(dir, 'suppression.json', { entries: [] });
  return dir;
};
const call = (over = {}) => ({ type: 'interaction', on: '2026-12-01', channel: 'call', ...over });
const add = (dir, over = {}) => addItem({ dir, id: ID, kind: 'constraint', text: 'No sales to funds.', source: call(), by: 'Pat Example', rules, now: NOW, ...over });
const replacePerson = (dir, name, id = ID) => { const a = readJson(join(dir, 'accounts', `${id}.json`)); put(dir, `accounts/${id}.json`, { ...a, person: { ...a.person, name, email: '', phone: '' } }); };
const clone = () => structuredClone(loadJson('contacts.json'));
const withContacts = (edit) => { const c = clone(); edit(c); return { ...rules, contacts: c }; };
const CONFIRM = 'Acme Community Bank';

// ---- 1. the person stamp --------------------------------------------------------------------------------------------------------------
test('an item and the seat carry a key for the person, not the name; a new person on the account inherits nothing', () => {
  const dir = world();
  setSeat({ dir, id: ID, seat: 'chief_credit_officer', by: 'Pat Example', rules, now: NOW });
  add(dir, { kind: 'channel_or_timing', text: 'Prefers a call on Monday mornings.' });
  add(dir, { kind: 'commitment', who: 'them', byDate: '2026-12-20', text: 'Will send the loan tape after the committee meets.' });
  const book = readBook(dir, ID);
  assert.match(book.seat.person, /^sha256:[0-9a-f]{64}$/);
  assert.ok(book.items.every((i) => i.person === book.seat.person));
  assert.ok(!JSON.stringify(book).includes('Jordan'), 'the stamp holds no name');
  assert.equal(knownFor({ dir, id: ID, today: TODAY, rules }).length, 2);
  replacePerson(dir, 'Robin Lee');
  assert.deepEqual(knownFor({ dir, id: ID, today: TODAY, rules }), [], 'the new person has nothing of the last one');
  assert.equal(unknownKinds({ dir, id: ID, today: TODAY, rules }).length, 7);
  assert.deepEqual(bankRoster({ dir, id: ID, rules, today: TODAY }).seats.flatMap((s) => s.heldBy), [], 'a seat stamped with a former person is not held');
  const text = renderContactBook({ dir, id: ID, rules, today: TODAY });
  assert.match(text, /Seat: not set/);
  assert.match(text, /From dealings with a previous contact: kept for the record, not used/);
  assert.match(text, /Prefers a call on Monday mornings/);
  assert.ok(!/Jordan|Robin/.test(text), 'no person is named');
  // The new person starts clean: a new seat and an item that is theirs, and the old items stay apart.
  setSeat({ dir, id: ID, seat: 'special_assets', by: 'Pat Example', rules, now: NOW });
  add(dir, { kind: 'channel_or_timing', text: 'Prefers email.' });
  assert.deepEqual(knownFor({ dir, id: ID, today: TODAY, rules }).map((i) => i.text), ['Prefers email.'], 'the former contact\'s single item is not superseded by, and does not block, the new one');
  const view = principalView({ dir, id: ID, rules, today: TODAY });
  assert.equal(view.current.length, 1);
  assert.equal(view.former.length, 2);
});

test('an unstamped document written before the stamp belongs to nobody current', () => {
  const dir = world();
  put(dir, `contactbook/${ID}.json`, { accountId: ID, seat: { id: 'special_assets', setBy: 'Pat Example', setAt: '2026-11-01T00:00:00.000Z' }, items: [
    { id: 'i1', kind: 'constraint', text: 'No sales to funds.', seat: 'special_assets', source: call(), observedOn: '2026-12-01', expiresOn: '2027-12-01', status: 'confirmed', confirmedBy: 'Pat Example', confirmedAt: '2026-12-01T00:00:00.000Z' }] });
  assert.deepEqual(knownFor({ dir, id: ID, today: TODAY, rules }), []);
  assert.deepEqual(bankRoster({ dir, id: ID, rules, today: TODAY }).seats.flatMap((s) => s.heldBy), []);
  assert.match(renderContactBook({ dir, id: ID, rules, today: TODAY }), /previous contact[\s\S]*No sales to funds/);
  assert.equal(add(dir, { text: 'No sales to hedge funds.' }).item.id, 'i2', 'a new item is stamped, and the id carries on');
});

test('a proposed item from a former contact cannot be confirmed; an account with no person has nothing current', () => {
  const dir = world();
  const p = add(dir, { status: 'proposed', proposedBy: 'call.extract', source: call({ proposalId: 'p-1', index: 0, quote: 'we cannot sell to funds' }) }).item;
  replacePerson(dir, 'Robin Lee');
  assert.throws(() => confirmItem({ dir, id: ID, item: p.id, by: 'Pat Example', rules, now: NOW }), /previous contact/);
  replacePerson(dir, '');
  assert.deepEqual(knownFor({ dir, id: ID, today: TODAY, rules }), []);
  assert.throws(() => confirmItem({ dir, id: ID, item: p.id, by: 'Pat Example', rules, now: NOW }), /no named person/);
});

test('a deletion request removes a person who has left the account from every book, and their key cannot add anything while they are suppressed', () => {
  const dir = world();
  setSeat({ dir, id: ID, seat: 'chief_credit_officer', by: 'Pat Example', rules, now: NOW });
  add(dir, { text: 'No sales to funds.' });
  add(dir, { text: 'No participations.' });
  replacePerson(dir, 'Pat Rivers');                         // Jordan Sample has left the account
  setSeat({ dir, id: ID, seat: 'special_assets', by: 'Pat Example', rules, now: NOW });
  add(dir, { text: 'Only whole loans.' });
  const r = forgetPerson({ dir, id: ID, by: 'Pat Example', reason: 'deletion request', confirm: CONFIRM, name: 'Jordan Sample', email: 'jordan@acmebank.test', rules, now: NOW });
  assert.equal(r.counts.contactbook, 1);
  const b = readJson(join(dir, 'contactbook', `${ID}.json`));
  assert.deepEqual(b.items.map((i) => i.text), ['Only whole loans.'], 'the new person\'s item stays');
  assert.equal(b.seat.id, 'special_assets');
  assert.deepEqual(b.forgotten, ['2026-12-09']);
  assert.ok(b.nextId >= 4, 'ids are never reused');
  assert.equal(add(dir, { text: 'No hedge funds.' }).item.id, 'i4');
  // They are suppressed now: named again, or forced back on the account, nothing can be recorded against their key.
  assert.throws(() => setPerson({ dir, id: ID, name: 'Jordan Sample', title: 'CCO', by: 'Pat Example', source: { kind: 'principal_known' }, now: NOW }), /suppressed/);
  replacePerson(dir, 'Jordan Sample');
  assert.throws(() => add(dir), /is suppressed/);
  assert.throws(() => setSeat({ dir, id: ID, seat: 'special_assets', by: 'Pat Example', rules }), /is suppressed/);
  assert.deepEqual(knownFor({ dir, id: ID, today: TODAY, rules }), []);
});

test('forget by name alone empties a former contact\'s book at the same bank, and leaves another bank\'s book alone', () => {
  const dir = world();
  put(dir, 'accounts/other-bank.json', account({ id: 'other-bank', name: 'Other Sample Bank', aliases: [], institutionKey: 'fdic:11111', person: { name: 'Jordan Sample', title: 'President', email: '' } }));
  add(dir);
  addItem({ dir, id: 'other-bank', kind: 'constraint', text: 'No sales to funds.', source: call(), by: 'Pat Example', rules, now: NOW });
  forgetPerson({ dir, id: ID, by: 'Pat Example', reason: 'deletion request', confirm: CONFIRM, rules, now: NOW });
  assert.deepEqual(readBook(dir, ID).items, []);
  assert.equal(readBook(dir, 'other-bank').items.length, 1, 'the same name at another bank is someone else');
});

// ---- 2. knownFor ------------------------------------------------------------------------------------------------------------------------
test('knownFor takes the rules, leaves out a kind switched off since, and returns a small projection without source, names or the key', () => {
  const dir = world();
  add(dir, { text: 'No sales to funds.', source: call({ quote: 'we will not sell to funds' }) });
  add(dir, { kind: 'other_decider_seat', title: 'Head of loan review', text: 'Loan review reads each file.' });
  add(dir, { kind: 'commitment', who: 'them', byDate: '2026-12-20', text: 'They send the policy.' });
  const known = knownFor({ dir, id: ID, today: TODAY, rules });
  assert.deepEqual(Object.keys(known[0]).sort(), ['expiresOn', 'id', 'kind', 'observedOn', 'text']);
  assert.deepEqual(known.map((i) => i.id), ['contact:i1', 'contact:i2', 'contact:i3']);
  assert.equal(known[1].title, 'Head of loan review');
  assert.deepEqual([known[2].who, known[2].byDate], ['them', '2026-12-20']);
  const s = JSON.stringify(known);
  for (const bad of ['source', 'quote', 'we will not sell', 'Pat Example', 'confirmedBy', 'sha256', 'person']) assert.ok(!s.includes(bad), `the projection holds ${bad}`);
  const FIELDS = new Set(['id', 'kind', 'text', 'seatRef', 'title', 'who', 'byDate', 'observedOn', 'expiresOn']);
  for (const i of known) for (const k of Object.keys(i)) assert.ok(FIELDS.has(k), `the projection holds the field ${k}`);
  const off = withContacts((c) => { c.knowledge.kinds.constraint.enabled = false; });
  assert.deepEqual(knownFor({ dir, id: ID, today: TODAY, rules: off }).map((i) => i.kind), ['other_decider_seat', 'commitment']);
  assert.ok(unknownKinds({ dir, id: ID, today: TODAY, rules: off }).every((u) => u.kind !== 'constraint'), 'a switched-off kind is not unknown either');
  assert.throws(() => knownFor({ dir, id: ID, today: TODAY }), /contacts\.json/);
  // The principals' screen keeps everything.
  const full = principalView({ dir, id: ID, rules, today: TODAY }).current[0];
  assert.equal(full.source.quote, 'we will not sell to funds');
  assert.equal(full.confirmedBy, 'Pat Example');
});

// ---- 3. the personal-life check -------------------------------------------------------------------------------------------------------
const refused = (t, cat) => { const r = personalCheck(t, rules); assert.equal(r.ok, false, `passed: ${t}`); if (cat) assert.equal(r.category, cat, `${t} -> ${r.category}`); return r; };
const passes = (t) => assert.deepEqual(personalCheck(t, rules), { ok: true }, `refused: ${t}`);

test('personalCheck: emails in other forms, a full-width at sign, invisible characters', () => {
  for (const t of ['Reach him at jordan at acmebank dot test', 'jordan＠acmebank.test', 'jordan@acmebank', 'jordan [at] acmebank [dot] test', 'jordan (at) acmebank (dot) test']) refused(t, 'email');
  refused('his wife​ is ill', 'family');
  refused('his w­ife', 'family');
  refused('ｗｉｆｅ', 'family');
  refused('wіfe is unwell', 'family');                     // a Cyrillic i
  refused('her husb-and', 'family');
  refused('w.i.f.e', 'family');
  passes('Sign-off by the credit committee; a follow-up call.');
  passes('Meet at noon at the bank.');
  passes('We look at the trend, a dot plot of rates.');
});

test('personalCheck: phones with any separators and full-width digits; dates, amounts and counts pass', () => {
  for (const t of ['cell (555)0100199', 'cell 555/010/0199', 'cell 0151 23456789', 'cell 555 01 00 199', 'cell ５５５-０１０-０１９９', 'cell +44 20 7946 0958', 'cell 555.010.0199', 'cell 555-010-0199 x12', 'cell 5550100199', 'call +4930123456', 'cell 55501 00199', 'ring 555 0100']) refused(t, 'phone');
  for (const t of ['Sign-off by 2026-12-01.', 'Due 2026-12-01 and 2026-12-15.', 'About $1,500,000 of loans.', 'Sold 120 loans in 2026 for $4500000.', 'The 2025 2026 2027 plan.', 'Call on 12/09/2026; 3 phases.', 'A tape of 1,250 loans, 3.5 million.', 'Q3 2026 tape 2026-0412']) passes(t);
});

test('personalCheck: more street words and a PO Box, but not "on our way"', () => {
  for (const t of ['at 42 Elm Terrace', 'house on 42 Oak Circle', '9 Bay Court', '12 Rose Place', '5 Mill Way', '7 Pine Lane', '3 Fox Trail', '8 Lake Parkway', '6 King Boulevard', '42 Old Mill Pond Road', '42 Elm St.', '10 Ash Ct', 'PO Box 123, Anytown', 'P.O. Box 9', 'Post Office Box 77']) refused(t, 'address');
  for (const t of ['We are 30 days on the way to a decision.', '12 loans in place.', 'We spent 120 days in court on it.', 'a 5 year plan']) passes(t);
});

test('personalCheck: every key under knowledge.confirm is used, and the lists cover life events, health, religion and the rest', () => {
  const extra = withContacts((c) => { c.knowledge.confirm.hobbies = ['sailing club']; });
  assert.equal(personalCheck('he is in the sailing club', extra).category, 'hobbies', 'a new category is not ignored');
  assert.deepEqual(validateContactRules(extra.contacts), [], 'and the validator accepts it');
  assert.match(validateContactRules(withContacts((c) => { c.knowledge.confirm.hobbies = []; }).contacts).join('\n'), /confirm\.hobbies must be a list/);
  assert.match(validateContactRules(withContacts((c) => { c.knowledge.confirm['Bad Name'] = ['x']; }).contacts).join('\n'), /Bad Name/);
  for (const [t, cat] of [['his son is at college', 'family'], ['her daughter', 'family'], ['his child', 'family'], ['her children', 'family'], ['their kids', 'family'], ['his mother died', 'family'], ['her father', 'family'], ['her parents', 'family'],
    ['he passed away', 'family'], ['his funeral is Friday', 'family'], ['she is pregnant', 'family'], ['on maternity leave', 'family'], ['paternity leave', 'family'], ['their family', 'family'], ['their health', 'health'],
    ['his diagnosis', 'health'], ['he has diabetes', 'health'], ['recovering from cancer', 'health'], ['he is in rehab', 'health'], ['her medical leave', 'health'],
    ['he is a devout Catholic', 'religion'], ['a Muslim holiday', 'religion'], ['he is Jewish', 'religion'], ['their faith', 'religion'], ['he is gay', 'orientation'], ['sexual orientation', 'orientation'],
    ['his ethnicity', 'ethnicity'], ['immigration status', 'immigration'], ['green card', 'immigration'], ['he has a union membership', 'union'], ['a trade union member', 'union'], ['he is a Democrat', 'politics'],
    ['a friend of the president', 'relationships'], ['they are close friends', 'relationships']]) refused(t, cat);
  // The decision stands: a bare home, health or family in a business phrase passes; so does a parent bank and a credit union.
  for (const t of ['The home office reviews every sale.', 'The health of the portfolio.', 'A family office may buy the loans.', 'The parent bank decides.', 'The credit union buys pools.', 'The president has final say on any sale.']) passes(t);
  const r = refused('He is a devout Catholic who attends mass', 'religion');
  assert.match(r.reason, /^It contains "[^"]+", which can be about a person \(religion\)/);
  assert.ok(!/mass/.test(r.reason), 'only the one matched term is repeated');
});

test('proposedBy is an id, and a principal\'s name (by) holds no address or number; nothing refused is stored', () => {
  const dir = world();
  const prop = (over) => add(dir, { status: 'proposed', source: call({ proposalId: 'p-1', index: 0, quote: 'no sales' }), ...over });
  assert.throws(() => prop({ proposedBy: 'jordan.sample@acmebank.test cell 555 010 0199' }), /proposedBy/);
  assert.throws(() => prop({ proposedBy: 'Call Extract' }), /proposedBy/);
  assert.throws(() => add(dir, { by: 'Pat 555 010 0199' }), /\(--by\) must be a name only/);
  assert.throws(() => add(dir, { by: 'pat@acmebank.test' }), /\(--by\) must be a name only/);
  assert.throws(() => confirmItem({ dir, id: ID, item: 'i1', by: 'pat@acmebank.test', rules, now: NOW }), /\(--by\) must be a name only/);
  assert.equal(readJson(join(dir, 'contactbook', `${ID}.json`), null), null);
  assert.equal(prop({ proposedBy: 'call.extract' }).item.proposedBy, 'call.extract');
});

// ---- 4. a job title -------------------------------------------------------------------------------------------------------------------
test('a title may not be a person\'s name, and must contain a job word', () => {
  const dir = world();
  put(dir, 'accounts/acme-bank-sa.json', account({ id: 'acme-bank-sa', institutionKey: 'fdic:99999', person: { name: 'Robin Lee', title: 'x', email: '' } }));
  const t = (title) => add(dir, { kind: 'other_decider_seat', title, text: 'Also signs off on sales.' });
  for (const bad of ['Robin Lee', 'Lee, Robin', 'Robin Lee, head of loan review', 'Jordan Sample']) assert.throws(() => t(bad), /names a person/, bad);
  assert.throws(() => t('Robin Lee'), (e) => !/Robin|Lee/.test(e.message), 'the refusal does not repeat the name');
  assert.throws(() => t('Maple Street Group'), /not in the job-word lists/);
  assert.throws(() => t('Sam'), /job word/);
  assert.equal(t('Head of loan review').item.title, 'Head of loan review');
  assert.equal(t('Credit committee').item.title, 'Credit committee');
  assert.equal(t('Chief Lending Officer').item.title, 'Chief Lending Officer');
  // The same name at another bank is not this bank's person.
  put(dir, 'accounts/other-bank.json', account({ id: 'other-bank', name: 'Other Sample Bank', aliases: [], institutionKey: 'fdic:11111', person: { name: 'Casey Rivers', title: 'x', email: '' } }));
  assert.throws(() => t('Casey Rivers, President'), /"casey" is not in the job-word lists/, 'a name that is not on file is still not a job word');
});

// ---- 5. public sources ----------------------------------------------------------------------------------------------------------------
test('a public source must be on one of the account\'s confirmed domains or a listed regulator; never a bare IP', () => {
  const dir = world();
  const pub = (url, over = {}) => add(dir, { kind: 'role', text: 'Heads special assets.', source: { type: 'public', url, quote: 'Head of Special Assets', retrievedAt: '2026-12-01' }, ...over });
  for (const url of ['https://lnkd.in/abc', 'https://fb.com/x', 'https://www.spokeo.com/Jordan-Sample', 'https://www.whitepages.com/name/x', 'https://example.org/acmebank.test', 'https://acmebank.test.evil.example/x', 'https://notacmebank.test/x']) assert.throws(() => pub(url), /not one of/, url);
  for (const url of ['https://93.184.216.34/team', 'https://[2001:db8::1]/team']) assert.throws(() => pub(url), /bare IP address/, url);
  assert.throws(() => pub('https://www.linkedin.com/in/x'), /linkedin\.com is a site the firm does not read/, 'the blocked list still applies');
  for (const url of ['https://acmebank.test/leadership', 'https://www.acmebank.test/about/team', 'https://www.fdic.gov/bank/x', 'https://www.sec.gov/Archives/x', 'https://www.federalreserve.gov/x', 'https://occ.gov/x']) assert.equal(pub(url, { text: `Heads special assets ${url.length}.` }).item.source.url, url);
  const none = world();
  put(none, `accounts/${ID}.json`, account({ institutionKey: 'fdic:99999', domains: [] }));
  assert.throws(() => addItem({ dir: none, id: ID, kind: 'role', text: 'x', by: 'Pat', rules, now: NOW, source: { type: 'public', url: 'https://acmebank.test/team', quote: 'q', retrievedAt: '2026-12-01' } }), /not one of/);
});

// ---- 6. the rule file -----------------------------------------------------------------------------------------------------------------
test('the seats note is a PLACEHOLDER with no [CONFIRM] marker (the seats are in use); public sources are for role only', () => {
  const c = loadJson('contacts.json');
  assert.doesNotMatch(c.seatsNote, /\[CONFIRM/);
  assert.match(c.seatsNote, /PLACEHOLDER/);
  assert.match(c.seatsNote, /label/i);
  for (const k of ['tenure', 'public_statement']) assert.equal(c.knowledge.kinds[k].enabled, false, 'the two kinds that carry a [CONFIRM] stay off');
  for (const [k, r] of Object.entries(c.knowledge.kinds)) if (r.enabled) assert.doesNotMatch(JSON.stringify(r), /\[CONFIRM/, k);
  const bad = (edit) => validateContactRules((() => { const x = clone(); edit(x); return x; })()).join('\n');
  assert.match(bad((x) => { x.knowledge.kinds.constraint.sources = ['interaction', 'public']; }), /constraint\.sources: public is for role only/);
  assert.match(bad((x) => { x.knowledge.kinds.tenure.enabled = true; x.knowledge.kinds.tenure._note = ''; }), /public is for role only/);
  assert.match(bad((x) => { x.knowledge.byDateHorizonDays = 0; }), /byDateHorizonDays/);
  assert.match(bad((x) => { x.knowledge.titleWords = []; }), /titleWords/);
  assert.match(bad((x) => { x.knowledge.publicSourceHosts = ['https://fdic.gov/x']; }), /publicSourceHosts/);
  assert.equal(c.knowledge.byDateHorizonDays, 1095);
  assert.ok(c.knowledge.publicSourceHosts.includes('fdic.gov'));
  // The code refuses it too, whatever the file says.
  const sneaky = withContacts((x) => { x.knowledge.kinds.constraint.sources = ['interaction', 'public']; });
  assert.throws(() => add(world(), { rules: sneaky }), /contacts\.json has errors/);
});

// ---- 7. logic -------------------------------------------------------------------------------------------------------------------------
test('withdrawing the newest single item restores the most recent superseded one if it is unexpired and the current person\'s', () => {
  const dir = world();
  const dp = (text, on) => add(dir, { kind: 'decision_process', text, source: call({ on }) }).item;
  const a = dp('Credit committee signs off.', '2026-11-01');
  const b = dp('Board signs off.', '2026-12-01');
  assert.equal(readBook(dir, ID).items[0].status, 'superseded');
  withdrawItem({ dir, id: ID, item: b.id, by: 'Pat Example', now: NOW });
  assert.deepEqual(readBook(dir, ID).items.map((i) => `${i.id}:${i.status}`), ['i1:confirmed', 'i2:withdrawn']);
  assert.equal(readBook(dir, ID).items[0].supersededBy, undefined);
  assert.deepEqual(knownFor({ dir, id: ID, today: TODAY, rules }).map((i) => i.id), [`contact:${a.id}`]);
  // An expired earlier item is not brought back: the kind is unknown. (A channel lasts 180 days: 2026-01-01 ended 2026-06-30.)
  const d2 = world();
  const old = new Date('2026-03-01T12:00:00Z');
  add(d2, { kind: 'channel_or_timing', text: 'Prefers calls.', source: call({ on: '2026-01-01' }), now: old });
  const n = add(d2, { kind: 'channel_or_timing', text: 'Prefers email.', source: call({ on: '2026-12-01' }) }).item;
  withdrawItem({ dir: d2, id: ID, item: n.id, by: 'Pat Example', now: NOW });
  assert.equal(readBook(d2, ID).items[0].status, 'superseded');
  assert.ok(unknownKinds({ dir: d2, id: ID, today: TODAY, rules }).some((u) => u.kind === 'channel_or_timing'));
  // And not one of a former contact.
  const d3 = world();
  add(d3, { kind: 'decision_process', text: 'Committee signs off.', source: call({ on: '2026-11-01' }) });
  replacePerson(d3, 'Robin Lee');
  const m = add(d3, { kind: 'decision_process', text: 'Board signs off.', source: call({ on: '2026-12-01' }) }).item;
  assert.equal(readBook(d3, ID).items[0].status, 'confirmed', 'the former contact\'s item was not superseded by the new person\'s');
  withdrawItem({ dir: d3, id: ID, item: m.id, by: 'Pat Example', now: NOW });
  assert.deepEqual(knownFor({ dir: d3, id: ID, today: TODAY, rules }), []);
});

test('a dated item: not before the day it was observed, a real date, within the horizon', () => {
  const dir = world();
  const c = (byDate, kind = 'commitment') => add(dir, { kind, who: 'us', byDate, text: 'We send our bid.' });
  assert.throws(() => c('2026-11-25'), /before the day it was said/);
  assert.throws(() => c('9999-12-31'), /more than 1095 days/);
  assert.throws(() => c('2026-02-30'), /date it is due/);
  assert.throws(() => add(dir, { kind: 'next_step', byDate: '9999-12-31', text: 'Follow-up call.' }), /more than 1095 days/);
  assert.equal(c('2026-12-01').item.byDate, '2026-12-01', 'the same day is allowed');
  const short = withContacts((x) => { x.knowledge.byDateHorizonDays = 30; });
  assert.throws(() => add(dir, { kind: 'next_step', byDate: '2027-03-01', text: 'Meet.', rules: short }), /more than 30 days/);
});

test('ids are never reused after a deletion empties a book', () => {
  const dir = world();
  add(dir); add(dir, { text: 'No participations.' });
  forgetPerson({ dir, id: ID, by: 'Pat Example', reason: 'deletion request', confirm: CONFIRM, rules, now: NOW });
  assert.equal(readBook(dir, ID).items.length, 0);
  assert.equal(readJson(join(dir, 'contactbook', `${ID}.json`)).nextId, 3);
  replacePerson(dir, 'Robin Lee');
  assert.equal(add(dir, { text: 'No hedge funds.' }).item.id, 'i3');
});

test('a seat removed from the rule file still shows in the roster, marked', () => {
  const dir = world();
  setSeat({ dir, id: ID, seat: 'sba_department', by: 'Pat Example', rules, now: NOW });
  add(dir, { kind: 'other_decider_seat', seatRef: 'sba_department', text: 'SBA takes part.' });
  const fewer = withContacts((x) => { x.seats = x.seats.filter((s) => s.id !== 'sba_department'); });
  const r = bankRoster({ dir, id: ID, rules: fewer, today: TODAY });
  const s = r.seats.find((x) => x.id === 'sba_department');
  assert.deepEqual([s.inRuleFile, s.heldBy.length, s.takesPart], [false, 1, true]);
  assert.match(renderContactBook({ dir, id: ID, rules: fewer, today: TODAY }), /sba_department.*no longer in contacts\.json/);
});

test('the forgotten mark is a list of dates and never a name; show says so', () => {
  const dir = world();
  add(dir);
  forgetPerson({ dir, id: ID, by: 'Pat Example', reason: 'deletion request', confirm: CONFIRM, rules, now: NOW });
  const b = readJson(join(dir, 'contactbook', `${ID}.json`));
  assert.deepEqual(b.forgotten, ['2026-12-09']);
  replacePerson(dir, 'Robin Lee');
  add(dir, { text: 'No hedge funds.' });
  assert.deepEqual(readBook(dir, ID).forgotten, ['2026-12-09'], 'it stays when the book is refilled');
  assert.match(renderContactBook({ dir, id: ID, rules, today: TODAY }), /A deletion request removed entries from this book on 2026-12-09/);
});

// ---- 8. what later phases need -----------------------------------------------------------------------------------------------------------
test('confirmItem takes a principal\'s edits and re-runs every check', () => {
  const dir = world();
  const p = add(dir, { status: 'proposed', proposedBy: 'call.extract', source: call({ proposalId: 'p-1', index: 0, quote: 'no sales to funds' }) }).item;
  assert.throws(() => confirmItem({ dir, id: ID, item: p.id, by: 'Pat Example', edits: { text: 'Her husband is ill.' }, rules, now: NOW }), /text was not stored.*husband/);
  assert.throws(() => confirmItem({ dir, id: ID, item: p.id, by: 'Pat Example', edits: { text: 'Call 555 010 0199.' }, rules, now: NOW }), /phone/);
  assert.throws(() => confirmItem({ dir, id: ID, item: p.id, by: 'Pat Example', edits: { kind: 'tenure' }, rules, now: NOW }), /switched off/);
  assert.throws(() => confirmItem({ dir, id: ID, item: p.id, by: 'Pat Example', edits: { kind: 'commitment', who: 'us', byDate: '9999-12-31' }, rules, now: NOW }), /more than 1095 days/);
  assert.throws(() => confirmItem({ dir, id: ID, item: p.id, by: 'Pat Example', rules: withContacts((x) => { x.knowledge.confirm.family.push('sales'); }), now: NOW }), /sales/, 'a stricter rule file applies at confirmation');
  assert.equal(readBook(dir, ID).items[0].status, 'proposed', 'every refusal left it as it was');
  const c = confirmItem({ dir, id: ID, item: p.id, by: 'Sam Example', edits: { kind: 'commitment', who: 'us', byDate: '2026-12-20', text: 'We send our bid.' }, rules, now: NOW });
  assert.deepEqual([c.item.status, c.item.kind, c.item.who, c.item.byDate, c.item.expiresOn], ['confirmed', 'commitment', 'us', '2026-12-20', '2027-01-19']);
  assert.deepEqual([...c.item.editedFields].sort(), ['byDate', 'kind', 'text', 'who']);
  assert.equal(c.item.source.quote, 'no sales to funds', 'the quote stays as it was said');
});

test('a proposal cannot be stored twice: the same proposalId and index', () => {
  const dir = world();
  const prop = (index, text) => add(dir, { status: 'proposed', proposedBy: 'call.extract', text, source: call({ proposalId: 'p-1', index, quote: 'q' }) });
  assert.throws(() => add(dir, { status: 'proposed', proposedBy: 'call.extract', source: call({ proposalId: 'p-1', quote: 'q' }) }), /index/);
  prop(0, 'No sales to funds.');
  prop(1, 'No participations.');
  assert.throws(() => prop(0, 'No sales to funds, again.'), /already stored/);
  rejectItem({ dir, id: ID, item: 'i1', by: 'Pat Example', now: NOW });
  assert.throws(() => prop(0, 'No sales to funds.'), /already stored/, 'a rejected proposal is not proposed again');
  assert.throws(() => add(dir, { source: call({ proposalId: 'p-1', index: 1 }) }), /already stored/);
  assert.equal(readBook(dir, ID).items.length, 1, 'the rejected proposal is gone from the file; only its place in the proposal is kept');
});

test('closeItem marks a commitment or next step done; knownFor leaves it out, the principals\' view shows it', () => {
  const dir = world();
  const c = add(dir, { kind: 'commitment', who: 'us', byDate: '2026-12-20', text: 'We send our bid.' }).item;
  const k = add(dir, { text: 'No participations.' }).item;
  assert.throws(() => closeItem({ dir, id: ID, item: k.id, by: 'Pat Example', now: NOW }), /commitment or a next step/);
  assert.throws(() => closeItem({ dir, id: ID, item: c.id, by: '', now: NOW }), /--by\) is required/);
  const d = closeItem({ dir, id: ID, item: c.id, by: 'Pat Example', now: NOW });
  assert.deepEqual([d.item.status, d.item.doneBy, d.item.doneOn], ['done', 'Pat Example', TODAY]);
  assert.deepEqual(knownFor({ dir, id: ID, today: TODAY, rules }).map((i) => i.kind), ['constraint']);
  assert.ok(unknownKinds({ dir, id: ID, today: TODAY, rules }).some((u) => u.kind === 'commitment'), 'nothing open');
  assert.match(renderContactBook({ dir, id: ID, rules, today: TODAY }), /i1 \[done\] We send our bid\./);
  assert.throws(() => closeItem({ dir, id: ID, item: c.id, by: 'Pat Example', now: NOW }), /only a confirmed/);
  assert.equal(principalView({ dir, id: ID, rules, today: TODAY }).current.find((i) => i.id === c.id).status, 'done');
});

test('a change loads the accounts (to see the bank\'s other people) and the one book', () => {
  assert.deepEqual(contactbookLoads('write', ID), ['accounts/', 'suppression.json', `contactbook/${ID}.json`]);
});

// ---- 9. the command line ----------------------------------------------------------------------------------------------------------------
const cli = (dir, ...args) => execFileSync(process.execPath, [join(REPO, 'cli.mjs'), ...args], { env: { ...process.env, OUTBOUND_DATA_DIR: dir }, encoding: 'utf8', stdio: 'pipe' });
const fails = (dir, ...args) => { try { cli(dir, ...args); } catch (e) { return `${e.stdout}${e.stderr}`; } throw new Error(`expected ${args.join(' ')} to fail`); };

test('cli: an unknown subcommand gets one sentence; still unknown shows labels; done closes a commitment', () => {
  const dir = world();
  const A = ['--account', ID];
  const msg = fails(dir, 'contactbook', 'frobnicate', ...A);
  assert.match(msg, /Error: "frobnicate" is not a contact book command\. Use seat, show, know, confirm, reject, withdraw or done\.\n$/);
  assert.equal(msg.trim().split('\n').length, 1);
  assert.match(fails(dir, 'contactbook'), /Use seat, show, know/);
  cli(dir, 'contactbook', 'know', ...A, '--kind', 'commitment', '--text', 'We send the loan list.', '--on', '2026-12-01', '--channel', 'email', '--by', 'Pat Example', '--who', 'us', '--by-date', '2026-12-20');
  const shown = cli(dir, 'contactbook', 'show', ...A);
  assert.match(shown, /Still unknown: What the seat is responsible for, How the bank decides/);
  assert.doesNotMatch(shown, /Still unknown:.*decision_process/);
  assert.match(cli(dir, 'contactbook', 'done', ...A, '--item', 'i1', '--by', 'Pat Example'), /i1 is now done\./);
  assert.match(cli(dir, 'contactbook', 'show', ...A), /i1 \[done\]/);
  assert.match(fails(dir, 'contactbook', 'done', ...A, '--item', 'i1'), /--by is required/);
});
