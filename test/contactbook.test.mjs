// The contact book (docs/contact-book.md, src/contactbook.mjs): the rule file, the personal-life check, the store, expiry, the single
// kinds, the roster, and the command line. Invented people and banks only (Jordan Sample, Robin Lee, Acme Community Bank).
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { REPO, makeDir, put, account, loadJson } from './kit.mjs';
import { loadRules } from '../src/rules.mjs';
import { readJson, readJsonl } from '../src/store.mjs';
import { withUnitOfWork, snapshotFromDir, applyPlanToDir } from '../src/uow.mjs';
import {
  validateContactRules, personalCheck, setSeat, clearSeat, addItem, confirmItem, rejectItem, withdrawItem, itemState, knownFor, unknownKinds,
  bankRoster, renderContactBook, readBook, contactbookLoads, KINDS,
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
const add = (dir, over = {}) => addItem({ dir, id: ID, kind: 'decision_process', text: 'The credit committee meets on the second Tuesday and signs off on any sale.', source: call(), by: 'Pat Example', rules, now: NOW, ...over });
const clone = () => structuredClone(loadJson('contacts.json'));

// ---- The rule file -------------------------------------------------------------------------------------------------------------------
test('the shipped contacts.json validates, keeps its old keys, marks the two person kinds [CONFIRM] (the seats, which are in use, are a PLACEHOLDER), and ships placeholder values only', () => {
  const c = loadJson('contacts.json');
  assert.deepEqual(validateContactRules(c), []);
  assert.equal(c.reverifyDays, 180, 'the old keys are untouched');
  assert.ok(c.vendorPass.minSample);
  assert.deepEqual(c.seats.map((s) => s.id), ['special_assets', 'chief_credit_officer', 'chief_lending_officer', 'sba_department', 'president_ceo', 'chief_financial_officer']);
  assert.doesNotMatch(c.seatsNote, /\[CONFIRM/, 'the seats are in use, so they carry no [CONFIRM] marker');
  assert.match(c.seatsNote, /PLACEHOLDER/);
  assert.match(c.seatsNote, /used as shipped/);
  assert.match(c.knowledge._note, /PLACEHOLDER/);
  assert.equal(c.knowledge.maxTextChars, 400);
  assert.deepEqual(Object.keys(c.knowledge.kinds), KINDS, 'a closed set');
  for (const k of ['tenure', 'public_statement']) {
    assert.equal(c.knowledge.kinds[k].enabled, false);
    assert.match(c.knowledge.kinds[k]._note, /\[CONFIRM\].*D13/);
  }
  for (const [k, r] of Object.entries(c.knowledge.kinds)) if (!['tenure', 'public_statement'].includes(k)) assert.equal(r.enabled, true, k);
  assert.deepEqual(c.knowledge.kinds.role.sources, ['interaction', 'public']);
  assert.equal(c.knowledge.kinds.role.expiresAfterDays, 365);
  for (const k of ['commitment', 'next_step']) assert.ok(Number.isInteger(c.knowledge.kinds[k].graceDays));
  assert.equal(loadRules().contacts.knowledge.maxTextChars, 400, 'loadRules still gives the file to the guard and to this module');
  assert.ok(loadRules().config.contacts.seats, 'and as config.contacts');
});

test('broken rule shapes are refused with plain messages', () => {
  const bad = (edit) => { const c = clone(); edit(c); return validateContactRules(c); };
  assert.match(validateContactRules(null)[0], /not an object/);
  assert.match(bad((c) => { c.seats = []; })[0], /at least one seat/);
  assert.match(bad((c) => { c.seats[1].id = c.seats[0].id; }).join('\n'), /used twice/);
  assert.match(bad((c) => { c.seats[0].id = 'Bad Id'; }).join('\n'), /seats\[0\]\.id must be lowercase/);
  assert.match(bad((c) => { c.seats[0].titleKeywords = [''] }).join('\n'), /titleKeywords/);
  assert.match(bad((c) => { delete c.seatsNote; }).join('\n'), /seatsNote is required/);
  assert.match(bad((c) => { delete c.knowledge; }).join('\n'), /knowledge is required/);
  assert.match(bad((c) => { c.knowledge.maxTextChars = 'many'; }).join('\n'), /maxTextChars must be a whole number/);
  assert.match(bad((c) => { c.knowledge.kinds.favourite_food = { ...c.knowledge.kinds.role }; }).join('\n'), /favourite_food is not a kind the code knows/);
  assert.match(bad((c) => { delete c.knowledge.kinds.constraint; }).join('\n'), /kinds\.constraint is required/);
  assert.match(bad((c) => { c.knowledge.kinds.role.enabled = 'yes'; }).join('\n'), /role\.enabled must be true or false/);
  assert.match(bad((c) => { c.knowledge.kinds.role.sources = ['rumour']; }).join('\n'), /role\.sources must list/);
  assert.match(bad((c) => { delete c.knowledge.kinds.role.expiresAfterDays; }).join('\n'), /role\.expiresAfterDays must be a whole number/);
  assert.match(bad((c) => { delete c.knowledge.kinds.commitment.graceDays; }).join('\n'), /commitment\.graceDays must be a whole number/);
  assert.match(bad((c) => { c.knowledge.kinds.next_step.expiresAfterDays = 30; }).join('\n'), /carries a date, so it has graceDays/);
  assert.match(bad((c) => { c.knowledge.kinds.tenure.enabled = true; }).join('\n'), /tenure still has \[CONFIRM\] in it, so it must stay off/);
  assert.match(bad((c) => { delete c.knowledge.confirm.health; }).join('\n'), /confirm\.health must be a list/);
});

test('an error in the rule file stops an action before anything is written', () => {
  const dir = world();
  const broken = { ...rules, contacts: (() => { const c = clone(); c.knowledge.maxTextChars = 0; return c; })() };
  assert.throws(() => add(dir, { rules: broken }), /contacts\.json has errors/);
  assert.equal(readJson(join(dir, 'contactbook', `${ID}.json`), null), null);
});

// ---- The personal-life check ---------------------------------------------------------------------------------------------------------
test('the personal-life check refuses a note about a person\'s life, an address and a number, and passes a business note', () => {
  const r1 = personalCheck('her husband is ill; lives on Maple Street', rules);
  assert.equal(r1.ok, false);
  assert.equal(r1.category, 'family');
  assert.equal(r1.match, 'husband');
  assert.match(r1.reason, /"husband", which can be about a person \(family\) and is not stored yet/);
  assert.equal(r1.tier, 'confirm');
  assert.equal(personalCheck('call his mobile 555 0100', rules).category, 'phone');
  assert.equal(personalCheck('lives on Maple Street', rules).category, 'home');
  assert.equal(personalCheck('He is out for surgery next week', rules).category, 'health');
  assert.equal(personalCheck('attends church on Sundays', rules).category, 'religion');
  assert.equal(personalCheck('He voted for the Republican candidate', rules).category, 'politics');
  assert.equal(personalCheck('write to jordan@acmebank.test', rules).category, 'email');
  assert.equal(personalCheck('their office is at 100 Main Street', rules).category, 'address');
  for (const p of ['(555) 010-0199', '555-010-0199', '+1 555 010 0199', '5550100199', '555.0100']) assert.equal(personalCheck(`ring ${p} after five`, rules).category, 'phone', p);
  assert.deepEqual(personalCheck('credit committee meets on the second Tuesday', rules), { ok: true });
});

test('false positives: ordinary business words pass (the decision), whole words only, case-insensitive', () => {
  for (const t of [
    'The home office reviews every sale.', 'We discussed the health of the portfolio.', 'A family office may buy the loans.', 'Church loans are not for sale.',
    'Sign-off by 2026-12-09, about $1,500,000 of loans, 120 days.', 'Call the credit committee on 12/09; the 2026 plan has 3 phases.',
  ]) assert.deepEqual(personalCheck(t, rules), { ok: true }, t);
  assert.equal(personalCheck('HER HUSBAND called', rules).ok, false, 'case-insensitive');
  assert.deepEqual(personalCheck('a sicker market; the cancerous loans were sold; a husbandry loan', rules), { ok: true }, 'a whole word only: sicker, cancerous and husbandry are not sick, cancer or husband');
  // The two tiers: an ordinary banking word is refused only with a personal cue in the same sentence.
  assert.deepEqual(personalCheck('Hospital loans are not for sale.', rules), { ok: true });
  assert.equal(personalCheck('He is in the hospital.', rules).category, 'health');
  // A word that is never ordinary banking language is refused wherever it is.
  assert.equal(personalCheck('Cancer centers are not for sale.', rules).category, 'health');   // flagged: stored only with --not-personal
  const other = clone(); other.knowledge.confirm.family = ['spouse'];
  assert.deepEqual(personalCheck('her husband', other), { ok: true }, 'the lists decide; the file is the rule');
});

test('refused text is stored nowhere: not in the book, not in the audit log', () => {
  const dir = world();
  for (const text of ['her husband is ill; lives on Maple Street', 'call his mobile 555 0100']) assert.throws(() => add(dir, { text }), /The text was not stored/);
  assert.throws(() => add(dir, { kind: 'other_decider_seat', title: 'Lives on Maple Street', text: 'Takes part.' }), /The title was not stored/);
  assert.throws(() => add(dir, { kind: 'role', text: 'Runs special assets.', source: { type: 'public', url: 'https://acmebank.test/team', quote: 'his health is poor', retrievedAt: '2026-12-01' } }), /The quote was not stored/);
  assert.throws(() => add(dir, { source: call({ quote: 'mobile 555 0100' }) }), /The quote was not stored/);
  assert.equal(readJson(join(dir, 'contactbook', `${ID}.json`), null), null, 'no document was even created');
  assert.equal(readJsonl(join(dir, 'audit.jsonl')).length, 0, 'and no audit line');
});

// ---- The store -----------------------------------------------------------------------------------------------------------------------
test('setSeat and clearSeat: only with a person, a seat from the list and a principal\'s name', () => {
  const dir = world();
  assert.throws(() => setSeat({ dir, id: ID, seat: 'special_assets', by: '', rules, now: NOW }), /--by\) is required/);
  assert.throws(() => setSeat({ dir, id: ID, seat: 'janitor', by: 'Pat Example', rules, now: NOW }), /not a seat in contacts\.json/);
  const doc = setSeat({ dir, id: ID, seat: 'special_assets', by: 'Pat Example', rules, now: NOW });
  assert.match(doc.seat.person, /^sha256:[0-9a-f]{64}$/, 'the seat carries a key for the person, not the name');
  assert.match(doc.seat.personAlt, /^sha256:[0-9a-f]{64}$/);
  assert.deepEqual({ ...doc.seat, person: undefined, personAlt: undefined }, { id: 'special_assets', person: undefined, personAlt: undefined, setBy: 'Pat Example', setAt: NOW.toISOString() });
  assert.deepEqual(readJson(join(dir, 'contactbook', `${ID}.json`)).seat, doc.seat);
  clearSeat({ dir, id: ID, by: 'Pat Example', now: NOW });
  assert.equal(readBook(dir, ID).seat, null);
  assert.throws(() => clearSeat({ dir, id: ID, by: 'Pat Example' }), /no seat set/);
  put(dir, 'accounts/empty.json', account({ id: 'empty', person: { name: '', title: '' } }));
  assert.throws(() => setSeat({ dir, id: 'empty', seat: 'special_assets', by: 'Pat Example', rules }), /no named person/);
  const lines = readJsonl(join(dir, 'audit.jsonl')).filter((l) => l.type?.startsWith('contactbook_'));
  assert.deepEqual(lines.map((l) => l.type), ['contactbook_seat_set', 'contactbook_seat_cleared']);
});

test('addItem by hand: confirmed by the principal, with its seat, source, dates and an audit line of ids and codes only', () => {
  const dir = world();
  setSeat({ dir, id: ID, seat: 'chief_credit_officer', by: 'Pat Example', rules, now: NOW });
  const { item } = add(dir);
  assert.match(item.person, /^sha256:[0-9a-f]{64}$/);
  assert.match(item.personAlt, /^sha256:[0-9a-f]{64}$/);
  assert.deepEqual({ ...item, person: undefined, personAlt: undefined }, {
    person: undefined, personAlt: undefined, id: 'i1', kind: 'decision_process', text: 'The credit committee meets on the second Tuesday and signs off on any sale.', seat: 'chief_credit_officer',
    source: { type: 'interaction', on: '2026-12-01', channel: 'call' }, observedOn: '2026-12-01', expiresOn: '2027-12-01', status: 'confirmed', confirmedBy: 'Pat Example', confirmedAt: NOW.toISOString(),
  });
  const ev = readJsonl(join(dir, 'audit.jsonl')).find((l) => l.type === 'contactbook_item_added');
  assert.deepEqual({ ...ev, ts: undefined }, { ts: undefined, type: 'contactbook_item_added', accountId: ID, itemId: 'i1', kind: 'decision_process', status: 'confirmed', source: 'interaction', by: 'Pat Example' });
  assert.ok(!JSON.stringify(ev).includes('committee'), 'the audit line holds no text');
});

test('addItem refuses what the rules forbid, each with a plain sentence', () => {
  const dir = world();
  const no = (over, re) => assert.throws(() => add(dir, over), re);
  no({ kind: 'favourite_food' }, /not a kind of item/);
  no({ kind: 'tenure', text: 'Four years.', source: { type: 'public', url: 'https://acmebank.test/team', quote: 'Chief credit officer since 2022', retrievedAt: '2026-12-01' } }, /switched off/);
  no({ kind: 'public_statement', text: 'Said it.', source: { type: 'public', url: 'https://acmebank.test/q3', quote: 'q', retrievedAt: '2026-12-01' } }, /switched off/);
  no({ source: { type: 'public', url: 'https://acmebank.test/team', quote: 'x', retrievedAt: '2026-12-01' } }, /cannot come from a public source/);
  no({ text: 'x'.repeat(401) }, /401 characters; the most is 400/);
  no({ text: '   ' }, /text of the item is required/);
  no({ by: '' }, /who recorded it/);
  no({ status: 'maybe' }, /confirmed .* or proposed/);
  no({ source: call({ on: '2026-12-10' }) }, /in the future/);
  no({ source: call({ on: 'yesterday' }) }, /date \(YYYY-MM-DD\)/);
  no({ source: call({ channel: 'fax' }) }, /call, meeting, email/);
  no({ source: undefined }, /needs a type/);
  no({ kind: 'commitment', text: 'Send the list.', byDate: '2026-12-20' }, /Who said it would do it/);
  no({ kind: 'commitment', text: 'Send the list.', who: 'us' }, /date it is due/);
  no({ kind: 'commitment', text: 'Send the list.', who: 'us', byDate: '2026-02-30' }, /date it is due/);
  no({ kind: 'commitment', text: 'Send the list.', who: 'us', byDate: '2026-10-01' }, /before the day it was said/);
  no({ kind: 'commitment', text: 'Send the list.', who: 'us', byDate: '2026-01-15', source: call({ on: '2026-01-02' }) }, /already have stopped counting/);
  no({ kind: 'next_step', text: 'Meet.' }, /date it is due/);
  no({ kind: 'next_step', text: 'Meet.', byDate: '2026-12-20', who: 'us' }, /does not carry who/);
  no({ text: 'x', byDate: '2026-12-20' }, /does not carry byDate/);
  no({ kind: 'other_decider_seat', text: 'Takes part.' }, /one of: a seat from the list/);
  no({ kind: 'other_decider_seat', text: 'Takes part.', seatRef: 'special_assets', title: 'Head of workout' }, /not both/);
  no({ kind: 'other_decider_seat', text: 'Takes part.', seatRef: 'janitor' }, /not a seat in contacts\.json/);
  no({ kind: 'other_decider_seat', text: 'Takes part.', title: 'x'.repeat(81) }, /81 characters; the most is 80/);
  const sup = world();
  put(sup, 'accounts/none.json', account({ id: 'none', person: { name: '', title: '' } }));
  assert.throws(() => addItem({ dir: sup, id: 'none', kind: 'role', text: 'x', source: call(), by: 'Pat Example', rules, now: NOW }), /no named person/);
  assert.equal(readJson(join(dir, 'contactbook', `${ID}.json`), null), null, 'every refusal left nothing behind');
  const ok = add(dir, { kind: 'other_decider_seat', text: 'Special assets takes part.', seatRef: 'special_assets' });
  assert.equal(ok.item.seatRef, 'special_assets');
  assert.equal(add(dir, { kind: 'other_decider_seat', text: 'The loan review committee takes part.', title: 'Head of loan review' }).item.title, 'Head of loan review');
});

test('a public source: https only, a host not on the blocked list, a quote and a date; role only', () => {
  const dir = world();
  const pub = (over = {}) => add(dir, { kind: 'role', text: 'Leads the bank\'s special assets work.', source: { type: 'public', url: 'https://acmebank.test/team', quote: 'Head of Special Assets', retrievedAt: '2026-12-08', ...over } });
  assert.throws(() => pub({ url: 'http://acmebank.test/team' }), /https address/);
  assert.throws(() => pub({ url: 'https://user:pw@acmebank.test/team' }), /https address with no login/);
  assert.throws(() => pub({ url: 'not a url' }), /web address/);
  assert.throws(() => pub({ url: 'https://www.linkedin.com/in/someone' }), /linkedin\.com is a site the firm does not read/);
  assert.throws(() => pub({ url: 'https://example.org/team' }), /not one of Acme Community Bank's confirmed domains/);
  assert.throws(() => pub({ url: 'https://api.zoominfo.com/x' }), /zoominfo\.com/);
  assert.throws(() => pub({ quote: '' }), /needs the words the item rests on/);
  assert.throws(() => pub({ retrievedAt: '' }), /when the page was read/i);
  assert.throws(() => pub({ retrievedAt: '2027-01-01' }), /in the future/);
  assert.throws(() => addItem({ dir, id: ID, kind: 'role', text: 'x', by: 'Pat', rules: { ...rules, models: {} }, now: NOW, source: { type: 'public', url: 'https://acmebank.test/team', quote: 'q', retrievedAt: '2026-12-08' } }), /no research\.fetchBlockedDomains/);
  const { item } = pub();
  assert.deepEqual(item.source, { type: 'public', url: 'https://acmebank.test/team', quote: 'Head of Special Assets', retrievedAt: '2026-12-08' });
  assert.equal(item.observedOn, '2026-12-08');
  assert.equal(item.expiresOn, '2027-12-08');
});

test('a proposed item (phase 2 will make them): needs the proposal and the quote, is not known until a principal confirms it, and can be rejected', () => {
  const dir = world();
  const prop = (over = {}) => addItem({ dir, id: ID, kind: 'constraint', text: 'Will not sell loans in a pending workout.', status: 'proposed', proposedBy: 'call.extract', source: call({ proposalId: 'p-20261201-ab12', index: 0, quote: 'we cannot sell anything that is in workout' }), rules, now: NOW, ...over });
  assert.throws(() => prop({ proposedBy: '' }), /Who proposed it/);
  assert.throws(() => prop({ source: call({ quote: 'x' }) }), /needs the proposal it came from/);
  assert.throws(() => prop({ source: call({ proposalId: 'x y', index: 0, quote: 'x' }) }), /not an id/);
  const { item } = prop();
  assert.equal(item.status, 'proposed');
  assert.equal(item.proposedBy, 'call.extract');
  assert.equal(item.confirmedBy, undefined);
  assert.deepEqual(knownFor({ dir, id: ID, today: TODAY, rules }), [], 'a proposal is not known');
  assert.deepEqual(unknownKinds({ dir, id: ID, today: TODAY, rules }).map((u) => u.kind).includes('constraint'), true);
  assert.throws(() => confirmItem({ dir, id: ID, item: item.id, by: '', rules, now: NOW }), /who confirmed it/);
  const c = confirmItem({ dir, id: ID, item: item.id, by: 'Sam Example', rules, now: NOW });
  assert.equal(c.item.status, 'confirmed');
  assert.equal(c.item.confirmedBy, 'Sam Example');
  assert.throws(() => confirmItem({ dir, id: ID, item: item.id, by: 'Sam Example', rules, now: NOW }), /only a proposed item can be confirmed/);
  const p2 = prop({ source: call({ proposalId: 'p-2', index: 0, quote: 'we do not buy participations' }), text: 'Does not take participations.' });
  const r = rejectItem({ dir, id: ID, item: p2.item.id, by: 'Sam Example', now: NOW });
  assert.equal(r.item.status, 'rejected');
  assert.equal(r.item.rejectedBy, 'Sam Example');
  assert.throws(() => confirmItem({ dir, id: ID, item: p2.item.id, by: 'Sam Example', rules, now: NOW }), /No item/, 'a rejected proposal is removed from the file');
  assert.ok(!JSON.stringify(readBook(dir, ID)).includes('participations'), 'text and quote are gone');
  assert.deepEqual(knownFor({ dir, id: ID, today: TODAY, rules }).map((i) => i.id), [`contact:${item.id}`]);
  assert.throws(() => confirmItem({ dir, id: ID, item: 'i99', by: 'Sam Example', rules, now: NOW }), /No item "i99"/);
});

test('a single kind: a newer confirmed item supersedes the earlier one, which is kept; an older one is refused; withdrawing keeps history', () => {
  const dir = world();
  const a = add(dir, { source: call({ on: '2026-06-01' }), text: 'Sign-off by the credit committee.' }).item;
  const b = add(dir, { source: call({ on: '2026-12-01' }), text: 'Sign-off by the credit committee and the board.' }).item;
  const book = readBook(dir, ID);
  assert.equal(book.items.find((i) => i.id === a.id).status, 'superseded');
  assert.equal(book.items.find((i) => i.id === a.id).supersededBy, b.id);
  assert.equal(book.items.find((i) => i.id === a.id).text, 'Sign-off by the credit committee.', 'history is kept');
  assert.equal(book.items.length, 2);
  assert.throws(() => add(dir, { source: call({ on: '2026-09-01' }) }), /A newer decision_process item .* already confirmed/);
  // A kind that is not single keeps all.
  add(dir, { kind: 'constraint', text: 'No loans in workout.' });
  add(dir, { kind: 'constraint', text: 'No participations.' });
  assert.equal(readBook(dir, ID).items.filter((i) => i.kind === 'constraint' && i.status === 'confirmed').length, 2);
  // Confirming a proposal of a single kind supersedes too.
  const p = addItem({ dir, id: ID, kind: 'next_step', text: 'Send the tape list.', byDate: '2026-12-20', status: 'proposed', proposedBy: 'call.extract', source: call({ proposalId: 'p1', index: 0, quote: 'send the list' }), rules, now: NOW }).item;
  add(dir, { kind: 'next_step', text: 'Meet in January.', byDate: '2027-01-15', source: call({ on: '2026-12-02' }) });
  assert.throws(() => confirmItem({ dir, id: ID, item: p.id, by: 'Pat Example', rules, now: NOW }), /A newer next_step item/, 'the proposal is older than the confirmed next step');
  const w = withdrawItem({ dir, id: ID, item: b.id, by: 'Pat Example', now: NOW });
  assert.equal(w.item.status, 'withdrawn');
  assert.equal(w.item.withdrawnBy, 'Pat Example');
  assert.equal(readBook(dir, ID).items.find((i) => i.id === a.id).status, 'confirmed', 'withdrawing the newest brings back the earlier one, which is unexpired (test/contactbook-review.test.mjs has the cases where it does not)');
  assert.throws(() => withdrawItem({ dir, id: ID, item: b.id, by: 'Pat Example' }), /only a confirmed item can be withdrawn/);
});

test('expiry is computed on read: a confirmed item past expiresOn is expired, a dated one lasts to byDate plus the grace, and nothing is rewritten', () => {
  const dir = world();
  add(dir);                                                                         // observed 2026-12-01, a year
  add(dir, { kind: 'commitment', text: 'We send the loan list.', who: 'us', byDate: '2026-12-20' });   // 30 days of grace: 2027-01-19
  add(dir, { kind: 'next_step', text: 'Meet in January.', byDate: '2026-12-20' });                       // 14 days of grace: 2027-01-03
  add(dir, { kind: 'channel_or_timing', text: 'Prefers a call before ten, business line only.' });         // 180 days: 2027-05-30
  const before = readFileSync(join(dir, 'contactbook', `${ID}.json`), 'utf8');
  const items = readBook(dir, ID).items;
  assert.deepEqual(items.map((i) => i.expiresOn), ['2027-12-01', '2027-01-19', '2027-01-03', '2027-05-30']);
  assert.equal(itemState(items[2], '2027-01-03'), 'confirmed', 'it still counts on its last day');
  assert.equal(itemState(items[2], '2027-01-04'), 'expired');
  assert.deepEqual(knownFor({ dir, id: ID, today: '2027-01-10', rules }).map((i) => i.kind), ['decision_process', 'commitment', 'channel_or_timing']);
  assert.deepEqual(knownFor({ dir, id: ID, today: '2028-01-01', rules }), []);
  assert.deepEqual(unknownKinds({ dir, id: ID, today: '2028-01-01', rules }).map((u) => u.kind), ['role', 'decision_process', 'other_decider_seat', 'constraint', 'channel_or_timing', 'commitment', 'next_step']);
  assert.equal(readFileSync(join(dir, 'contactbook', `${ID}.json`), 'utf8'), before, 'reading never rewrites the document');
  assert.equal(itemState({ status: 'rejected', expiresOn: '2000-01-01' }, TODAY), 'rejected');
  assert.throws(() => confirmItem({ dir, id: ID, item: 'i1', by: 'x', rules, now: NOW }), /only a proposed item/);
});

test('knownFor is plain data with ids like the call inputs\'; unknownKinds lists only enabled kinds with nothing current', () => {
  const dir = world();
  add(dir);
  add(dir, { kind: 'commitment', text: 'They send the policy.', who: 'them', byDate: '2026-12-15' });
  const known = knownFor({ dir, id: ID, today: TODAY, rules });
  assert.deepEqual(known.map((i) => [i.id, i.kind]), [['contact:i1', 'decision_process'], ['contact:i2', 'commitment']]);
  assert.deepEqual(JSON.parse(JSON.stringify(known)), known, 'plain data');
  known[0].text = 'changed';
  assert.notEqual(readBook(dir, ID).items[0].text, 'changed', 'a copy: changing it changes nothing stored');
  const unknown = unknownKinds({ dir, id: ID, today: TODAY, rules }).map((u) => u.kind);
  assert.deepEqual(unknown, ['role', 'other_decider_seat', 'constraint', 'channel_or_timing', 'next_step']);
  assert.ok(!unknown.includes('tenure') && !unknown.includes('public_statement'), 'a switched-off kind is never unknown');
  assert.deepEqual(knownFor({ dir, id: 'acme-bank-nobook', today: TODAY, rules }), []);
});

test('the bank roster: each seat with the account that holds it, seats named as taking part with nobody named, and free titles', () => {
  const dir = world();
  put(dir, 'accounts/acme-bank-sa.json', account({ id: 'acme-bank-sa', name: 'Acme Community Bank (special assets)', institutionKey: 'fdic:99999', person: { name: 'Robin Lee', title: 'Head of Special Assets' } }));
  put(dir, 'accounts/other-bank.json', account({ id: 'other-bank', name: 'Other Sample Bank', institutionKey: 'fdic:11111' }));
  put(dir, 'accounts/no-person.json', account({ id: 'no-person', name: 'Acme Community Bank (SBA)', institutionKey: 'fdic:99999', person: { name: '', title: '' } }));
  setSeat({ dir, id: ID, seat: 'chief_credit_officer', by: 'Pat Example', rules, now: NOW });
  setSeat({ dir, id: 'acme-bank-sa', seat: 'special_assets', by: 'Pat Example', rules, now: NOW });
  setSeat({ dir, id: 'other-bank', seat: 'president_ceo', by: 'Pat Example', rules, now: NOW });
  add(dir, { kind: 'other_decider_seat', text: 'The chief lending officer takes part.', seatRef: 'chief_lending_officer' });
  addItem({ dir, id: 'acme-bank-sa', kind: 'other_decider_seat', text: 'Special assets recommends; the credit officer signs.', seatRef: 'chief_credit_officer', source: call(), by: 'Pat Example', rules, now: NOW });
  add(dir, { kind: 'other_decider_seat', text: 'The loan review committee reads each file.', title: 'Head of loan review' });
  const r = bankRoster({ dir, id: ID, rules, today: TODAY });
  const by = Object.fromEntries(r.seats.map((s) => [s.id, s]));
  assert.deepEqual(by.chief_credit_officer.heldBy, [{ accountId: ID, name: 'Acme Community Bank' }]);
  assert.equal(by.chief_credit_officer.takesPart, true);
  assert.deepEqual(by.special_assets.heldBy, [{ accountId: 'acme-bank-sa', name: 'Acme Community Bank (special assets)' }]);
  assert.deepEqual(by.president_ceo.heldBy, [], 'another bank\'s seat is not this bank\'s');
  assert.deepEqual(r.unnamed, [{ seatRef: 'chief_lending_officer', label: 'Chief lending officer' }]);
  assert.deepEqual(r.titles, ['Head of loan review']);
  assert.ok(!JSON.stringify(r).includes('Robin') && !JSON.stringify(r).includes('Jordan'), 'no person is named');
  const text = renderContactBook({ dir, id: ID, rules, today: TODAY });
  assert.match(text, /Chief lending officer: takes part; nobody named/);
  assert.match(text, /Chief credit officer: acme-bank \(takes part in the decision\)/);
  assert.match(text, /Other jobs named as taking part: Head of loan review\./);
  assert.match(text, /Seat: Chief credit officer \(set by Pat Example, 2026-12-09\)\./);
  assert.match(text, /Still unknown: What the seat is responsible for, How the bank decides.*, Something the bank said it cannot or will not do, .*, The agreed next step \(by date\)\./);
  assert.match(text, /For principals only\. Nothing here is sent, and no model reads it\./);
});

test('a forgotten or suppressed person: no seat and no item can be recorded', () => {
  const dir = world();
  put(dir, 'suppression.json', { entries: [{ type: 'person', value: 'Jordan Sample', reason: 'deletion_request', added: '2026-12-01' }] });
  assert.throws(() => setSeat({ dir, id: ID, seat: 'special_assets', by: 'Pat Example', rules }), /is suppressed/);
  assert.throws(() => add(dir), /is suppressed \(deletion_request\)/);
  assert.throws(() => addItem({ dir, id: ID, kind: 'constraint', text: 'x', status: 'proposed', proposedBy: 'call.extract', source: call({ proposalId: 'p', index: 0, quote: 'q' }), rules, now: NOW }), /is suppressed/);
  assert.equal(readJson(join(dir, 'contactbook', `${ID}.json`), null), null);
});

test('the actions\' load lists: one account\'s own document, and a unit of work cannot reach another\'s', async () => {
  const dir = world();
  put(dir, 'accounts/acme-bank-sa.json', account({ id: 'acme-bank-sa', institutionKey: 'fdic:99999' }));
  put(dir, 'contactbook/acme-bank-sa.json', { accountId: 'acme-bank-sa', seat: null, items: [] });
  assert.deepEqual(contactbookLoads('write', ID), ['accounts/', 'suppression.json', `contactbook/${ID}.json`]);
  assert.deepEqual(contactbookLoads('show', ID), ['accounts/', 'suppression.json', 'contactbook/']);
  assert.throws(() => contactbookLoads('write', '../x'), /Invalid id/);
  assert.throws(() => contactbookLoads('purge', ID), /Unknown contact book action/);
  const run = (kind, fn) => withUnitOfWork({ load: async (p) => snapshotFromDir(dir, p), flush: async (plan) => applyPlanToDir(plan, dir) }, contactbookLoads(kind, ID), fn);
  await run('write', (root) => { add(root); });
  assert.equal(readBook(dir, ID).items.length, 1, 'the change was written through the unit of work');
  await run('write', (root) => assert.throws(() => readJson(join(root, 'contactbook', 'acme-bank-sa.json')), /was not loaded/));
  await run('write', (root) => assert.equal(readJson(join(root, 'accounts', 'acme-bank-sa.json')).id, 'acme-bank-sa'));   // a change reads the accounts, to see the bank's other people
  const { result } = await run('show', (root) => renderContactBook({ dir: root, id: ID, rules, today: TODAY }));
  assert.match(result, /Contact book: Acme Community Bank/);
});

// ---- The command line ----------------------------------------------------------------------------------------------------------------
const cli = (dir, ...args) => execFileSync(process.execPath, [join(REPO, 'cli.mjs'), ...args], { env: { ...process.env, OUTBOUND_DATA_DIR: dir }, encoding: 'utf8', stdio: 'pipe' });
const fails = (dir, ...args) => { try { cli(dir, ...args); } catch (e) { return `${e.stdout}${e.stderr}`; } throw new Error(`expected ${args.join(' ')} to fail`); };

test('outbound contactbook: seat, know, show, confirm, reject, withdraw, as a person runs them; errors are plain sentences', () => {
  const dir = world();
  const A = ['--account', ID];
  assert.match(cli(dir, 'contactbook', 'seat', ...A, '--set', 'special_assets', '--by', 'Pat Example'), /Seat set for acme-bank: special_assets\./);
  assert.match(cli(dir, 'contactbook', 'know', ...A, '--kind', 'decision_process', '--text', 'The credit committee meets on the second Tuesday.', '--on', '2026-12-01', '--channel', 'call', '--by', 'Pat Example'), /Recorded i1 \(decision_process\), confirmed by Pat Example\. It counts until 2027-12-01\./);
  assert.match(cli(dir, 'contactbook', 'know', ...A, '--kind', 'commitment', '--text', 'We send the loan list.', '--on', '2026-12-01', '--channel', 'email', '--by', 'Pat Example', '--who', 'us', '--by-date', '2027-03-01'), /Recorded i2/);
  assert.match(cli(dir, 'contactbook', 'know', ...A, '--kind', 'other_decider_seat', '--text', 'Lending takes part.', '--on', '2026-12-01', '--channel', 'meeting', '--by', 'Pat Example', '--seat-ref', 'chief_lending_officer'), /Recorded i3/);
  assert.match(cli(dir, 'contactbook', 'know', ...A, '--kind', 'role', '--text', 'Leads special assets.', '--url', 'https://acmebank.test/team', '--quote', 'Head of Special Assets', '--by', 'Pat Example'), /Recorded i4 \(role\)/);
  const shown = cli(dir, 'contactbook', 'show', ...A);
  assert.match(shown, /Seat: Head of special assets/);
  assert.match(shown, /i1 \[confirmed\] The credit committee meets on the second Tuesday\./);
  assert.match(shown, /from a call on 2026-12-01; observed 2026-12-01; counts until 2027-12-01; confirmed by Pat Example/);
  assert.match(shown, /i2 \[confirmed\] We send the loan list\. \(who us, by 2027-03-01\)/);
  assert.match(shown, /from a public page \(https:\/\/acmebank\.test\/team\), read \d{4}-\d{2}-\d{2}/);
  assert.match(shown, /Still unknown: Something the bank said it cannot or will not do, How and when this seat asked to be approached \(business channels only\), The agreed next step \(by date\)\./);
  assert.match(shown, /Chief lending officer: takes part; nobody named/);
  assert.match(cli(dir, 'contactbook', 'withdraw', ...A, '--item', 'i2', '--by', 'Pat Example'), /i2 is now withdrawn\./);
  assert.match(fails(dir, 'contactbook', 'reject', ...A, '--item', 'i1', '--by', 'Pat Example'), /Error: Item i1 is confirmed; only a proposed item can be rejected/);
  assert.match(fails(dir, 'contactbook', 'know', ...A, '--kind', 'constraint', '--text', 'Her husband is ill.', '--on', '2026-12-01', '--channel', 'call', '--by', 'Pat Example'), /Error: The text was not stored\. It contains "husband", which can be about a person/);
  assert.match(fails(dir, 'contactbook', 'know', ...A, '--kind', 'tenure', '--text', 'Since 2020.', '--url', 'https://acmebank.test/team', '--quote', 'q', '--by', 'Pat Example'), /switched off/);
  assert.match(fails(dir, 'contactbook', 'know', ...A, '--kind', 'role', '--text', 'x', '--url', 'https://www.linkedin.com/in/x', '--quote', 'q', '--by', 'Pat Example'), /linkedin\.com is a site the firm does not read/);
  assert.match(fails(dir, 'contactbook', 'show'), /Error: --account is required\./);
  assert.match(fails(dir, 'contactbook', 'know', ...A, '--kind', 'role', '--text', 'x', '--on', '2026-12-01', '--channel', 'call'), /Error: --by is required\./);
  assert.match(cli(dir, 'contactbook', 'seat', ...A, '--clear', '--by', 'Pat Example'), /Seat cleared/);
  assert.match(cli(dir, '--help'), /outbound contactbook know --account ID --kind KIND/);
  assert.equal(readBook(dir, ID).items.length, 4);
});
