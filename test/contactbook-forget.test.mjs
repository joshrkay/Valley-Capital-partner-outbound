// PRD E7-S3 and rule B.6.5 item 6, for the contact book: a deletion request empties the book of every account whose person is forgotten,
// redacts a mention of them in every other book, and the book cannot be started again while they are suppressed. Invented people only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { makeDir, put, account } from './kit.mjs';
import { loadRules } from '../src/rules.mjs';
import { readJson } from '../src/store.mjs';
import { LOADS, covers } from '../src/uow.mjs';
import { forgetPerson, forgetInFolder } from '../src/forget.mjs';
import { setPerson } from '../src/accounts.mjs';
import { setSeat, addItem, knownFor, readBook } from '../src/contactbook.mjs';

const rules = loadRules();
const NOW = new Date('2026-12-09T12:00:00Z');
const CONFIRM = 'Acme Community Bank';
const call = (over = {}) => ({ type: 'interaction', on: '2026-12-01', channel: 'call', ...over });

function seed() {
  const dir = makeDir();
  put(dir, 'suppression.json', { entries: [] });
  put(dir, 'accounts/acme-bank.json', account({ institutionKey: 'fdic:99999' }));
  put(dir, 'accounts/acme-bank-sa.json', account({ id: 'acme-bank-sa', institutionKey: 'fdic:99999', person: { name: 'Robin Lee', title: 'Head of Special Assets', email: 'robin.lee@acmebank.test' } }));
  put(dir, 'accounts/other-bank.json', account({ id: 'other-bank', name: 'Other Sample Bank', aliases: [], institutionKey: 'fdic:11111', person: { name: 'Casey Rivers', title: 'President', email: 'casey@otherbank.test' } }));
  for (const [id, seat] of [['acme-bank', 'chief_credit_officer'], ['acme-bank-sa', 'special_assets'], ['other-bank', 'president_ceo']]) setSeat({ dir, id, seat, by: 'Pat Example', rules, now: NOW });
  const base = { kind: 'decision_process', source: call(), by: 'Pat Example', rules, now: NOW };
  addItem({ dir, id: 'acme-bank', ...base, text: 'The credit committee signs off on a sale.' });
  addItem({ dir, id: 'acme-bank', ...base, kind: 'constraint', text: 'Will not sell loans that are in workout.' });
  addItem({ dir, id: 'acme-bank-sa', ...base, text: 'Special assets recommends; the credit officer signs off.' });
  addItem({ dir, id: 'acme-bank-sa', ...base, kind: 'role', text: 'Runs the workout team.', source: { type: 'public', url: 'https://acmebank.test/team/jordan-sample', quote: 'Robin Lee, Head of Special Assets, reports to Jordan Sample', retrievedAt: '2026-12-01' } });
  addItem({ dir, id: 'other-bank', ...base, text: 'The president decides alone on any sale.' });
  // The names cannot be written into an item any more (the check refuses them), so a person's name is put into a book as it could be
  // after the person was put on file later, or in a quote.
  const edit = (id, f) => { const b = readJson(join(dir, 'contactbook', `${id}.json`)); f(b); put(dir, `contactbook/${id}.json`, b); };
  edit('acme-bank-sa', (b) => { b.items[0].text = 'Special assets recommends; Jordan Sample signs off.'; });
  edit('other-bank', (b) => { b.items[0].text = 'Jordan Sample, the president, decides alone on any sale.'; });
  return dir;
}

test('LOADS.forget covers contactbook/', () => {
  assert.ok(LOADS.forget.some((p) => covers(p, 'contactbook/acme-bank.json')));
});

test('forgetting a person empties the book of every account whose person they are, and redacts their name in the books of others', () => {
  const dir = seed();
  const before = readBook(dir, 'acme-bank');
  assert.equal(before.items.length, 2);
  const r = forgetPerson({ dir, id: 'acme-bank', by: 'Pat Example', reason: 'deletion request', confirm: CONFIRM, rules, now: NOW });
  assert.equal(r.counts.contactbook, 3, 'one book emptied, two redacted (the other bank\'s book too: a full name is redacted in every book)');
  // Their own account: an empty record, no seat, no items, and when it happened.
  assert.deepEqual(readJson(join(dir, 'contactbook', 'acme-bank.json')), { accountId: 'acme-bank', seat: null, items: [], nextId: 3, forgotten: ['2026-12-09'] });
  assert.deepEqual(knownFor({ dir, id: 'acme-bank', today: '2026-12-09', rules }), []);
  // The special assets account at the same bank is a different person's, so its book stays, with their name removed everywhere.
  const sa = JSON.stringify(readJson(join(dir, 'contactbook', 'acme-bank-sa.json')));
  assert.ok(!/Jordan|Sample/.test(sa), sa);
  assert.match(sa, /\[removed\] signs off/);
  assert.match(sa, /Robin Lee, Head of Special Assets, reports to \[removed\]/);
  assert.equal(readBook(dir, 'acme-bank-sa').items.length, 2, 'the items are kept, redacted');
  assert.equal(readBook(dir, 'acme-bank-sa').seat.id, 'special_assets');
  // Another institution: the same name may be someone else, so nothing is DROPPED there (no stamp of theirs is removed), but their full name is redacted in the text, as in every book.
  assert.match(JSON.stringify(readJson(join(dir, 'contactbook', 'other-bank.json'))), /\[removed\], the president, decides alone/);
  assert.equal(readBook(dir, 'other-bank').items.length, 1);
});

test('the audit log holds counts only, and a second request leaves an emptied book alone', () => {
  const dir = seed();
  forgetPerson({ dir, id: 'acme-bank', by: 'Pat Example', reason: 'deletion request', confirm: CONFIRM, rules, now: NOW });
  const again = forgetPerson({ dir, id: 'acme-bank', by: 'Pat Example', reason: 'again', confirm: CONFIRM, name: 'Jordan Sample', email: 'jordan@acmebank.test', rules, now: new Date('2026-12-10T12:00:00Z') });
  assert.equal(again.counts.contactbook, undefined, 'nothing left to change');
  assert.deepEqual(readJson(join(dir, 'contactbook', 'acme-bank.json')).forgotten, ['2026-12-09'], 'the first removal\'s date stands');
});

test('through a unit of work with the deletion\'s own load list, the same result is written', async () => {
  const dir = seed();
  const r = await forgetInFolder({ dir, id: 'acme-bank', by: 'Pat Example', reason: 'deletion request', confirm: CONFIRM, rules, now: NOW });
  assert.equal(r.counts.contactbook, 3);
  assert.deepEqual(readBook(dir, 'acme-bank').items, []);
  assert.deepEqual(readJson(join(dir, 'contactbook', 'acme-bank.json')).forgotten, ['2026-12-09']);
});

test('a forgotten person\'s book cannot be recreated: the account has no person, and the same person cannot be named again or given a seat', () => {
  const dir = seed();
  forgetPerson({ dir, id: 'acme-bank', by: 'Pat Example', reason: 'deletion request', confirm: CONFIRM, rules, now: NOW });
  const base = { dir, id: 'acme-bank', kind: 'constraint', text: 'Will not sell loans in workout.', source: call(), by: 'Pat Example', rules, now: NOW };
  assert.throws(() => addItem(base), /no named person/);
  assert.throws(() => setSeat({ dir, id: 'acme-bank', seat: 'special_assets', by: 'Pat Example', rules }), /no named person/);
  // Naming them again is refused by the suppression entry the deletion left (hashes only), so no book can follow.
  assert.throws(() => setPerson({ dir, id: 'acme-bank', name: 'Jordan Sample', title: 'Chief Credit Officer', by: 'Pat Example', source: { kind: 'principal_known' }, now: NOW }), /suppressed/);
  assert.equal(readBook(dir, 'acme-bank').items.length, 0);
  // And if the person were somehow on the account still, the suppression check in the book refuses on its own.
  const acct = readJson(join(dir, 'accounts', 'acme-bank.json'));
  put(dir, 'accounts/acme-bank.json', { ...acct, person: { ...acct.person, name: 'Jordan Sample' } });
  assert.throws(() => addItem(base), /is suppressed \(deletion_request\)/);
  assert.throws(() => setSeat({ dir, id: 'acme-bank', seat: 'special_assets', by: 'Pat Example', rules }), /is suppressed/);
  assert.deepEqual(knownFor({ dir, id: 'acme-bank', today: '2026-12-09', rules }), []);
});
