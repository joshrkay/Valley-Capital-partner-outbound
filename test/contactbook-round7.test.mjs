// The contact book, round seven: an email's domain may start with a digit, a number written out in small groups needs the flag, and more
// separators between digits. Invented text only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeDir, put, account } from './kit.mjs';
import { loadRules } from '../src/rules.mjs';
import { itemDetails } from '../src/contactcheck.mjs';
import { addItem } from '../src/contactbook.mjs';

const rules = loadRules();
const ID = 'acme-bank';
const NOW = new Date('2026-12-09T12:00:00Z');
const world = () => {
  const dir = makeDir();
  put(dir, `accounts/${ID}.json`, account({ institutionKey: 'fdic:99999', person: { name: 'Jordan Sample', title: 'Chief Credit Officer', email: 'jordan@acmebank.test' } }));
  put(dir, 'suppression.json', { entries: [] });
  return dir;
};
const stored = (text, notPersonal = false) => {
  try { return addItem({ dir: world(), id: ID, kind: 'constraint', text, source: { type: 'interaction', on: '2026-12-01', channel: 'call' }, by: 'Pat Example', rules, now: NOW, notPersonal }).item; } catch (e) { return e; }
};

test('an email whose domain starts with a digit, or is in brackets, or has spaces around the at sign, is refused', () => {
  for (const t of ['jordan@53.com', 'Write to jordan@1stsamplebank.com today.', 'jordan@[192.0.2.1]', 'jordan @ samplebank.com', 'jordan@ samplebank.com', 'jordan @samplebank.com'])
    assert.equal(itemDetails(t).refuse, 'email', t);
  for (const t of ['The note@85 pricing is firm.', 'Pays at par; rate @ 5.5 percent.', 'jordan @ samplebank . test']) assert.notEqual(itemDetails(t).refuse, 'email', t);
  assert.deepEqual(itemDetails('jordan @ samplebank . test'), { flag: 'spelled out' }, 'spelled out is still only a reminder');
  const e = stored('jordan@53.com', true);
  assert.ok(e instanceof Error, 'refused even with the flag');
});

test('ten to fifteen digits in groups of four or fewer need the flag and are never refused', () => {
  for (const t of ['555 867 53 09', 'Call 55 58 67 53 09 please.', '5 5 5 8 6 7 5 3 0 9', 'Branches 101 102 103 104 105 are closing.', '5_5_5_8_6_7_5_3_0_9', '555·867·53·09', '555−867−53−09', '555~867~53~09', '555:867:53:09', '555|867|53|09', '555\\867\\53\\09', '555・867・53・09'])
    assert.deepEqual(itemDetails(t), { flag: 'number written out' }, t);
  const e = stored('Branches 101 102 103 104 105 are closing.');
  assert.ok(e instanceof Error && /phone number written out/.test(e.message) && /--not-personal/.test(e.message), 'the message says what it looks like and how to proceed');
  const ok = stored('Branches 101 102 103 104 105 are closing.', true);
  assert.ok(ok.id && ok.notPersonal, 'stored under the flag');
});

test('numbers that are not phone-shaped still store freely', () => {
  for (const t of ['The 2025 2026 2027 plan.', 'Rates 2026 2027 2028 2029 2030', 'Loan of 12 3 4 5', 'Closed 3 deals on 2026-03-14 and 2026-04-02.', 'Pays at par 99.5-100.25 range; due 2026-12-01 and 2027-01-15.']) assert.deepEqual(itemDetails(t), {}, t);
});

test('pricing shorthand with an at sign is not an email and stores freely', () => {
  for (const t of ['They bought 40 loans@92.5 in March.', 'Pricing: 2@99.5, 3@98.75', 'Bids: 5mm@99.5', 'Data tape @ v2.1 is final.', 'tape @ Rev.3', 'Bid list @ Q3.2026']) {
    assert.deepEqual(itemDetails(t), {}, t);
    const r = stored(t);
    assert.ok(r.id && r.notPersonal === undefined, `${t}: stores with no flag`);
  }
});

test('real addresses, in any of the encoded forms, are still refused outright', () => {
  for (const t of ['jordan@samplebank.com', 'jordan@53.com', 'jordan@[192.0.2.1]', 'jordan @ samplebank.com', 'jordan%40samplebank.com', 'jordan&#64;samplebank.com', 'jordan&#x40;samplebank.com', 'jordan&commat;samplebank.com', 'jordan%2540samplebank.com', 'jordan&amp;#64;samplebank.com'])
    assert.equal(itemDetails(t).refuse, 'email', t);
});

test('an email whose domain is written in another script, or is an IPv6 address literal, is refused outright', () => {
  for (const t of ['service@école.fr', 'service@例子.公司', 'service@[IPv6:2001:db8::1]', 'service@[ipv6:2001:db8::1]', 'Reach service@école.fr for the tape.', 'service @ école.fr', 'jordan@münchen-samplebank.de', 'jordan@samplebank.com'])
    assert.deepEqual(itemDetails(t), { refuse: 'email' }, t);
  for (const t of ['They bought 40 loans@92.5 in March.', 'Pricing: 2@99.5, 3@98.75', 'Bids: 5mm@99.5', 'Data tape @ v2.1 is final.', 'tape @ Rev.3', 'Bid list @ Q3.2026', 'Café tab was 40 @ 12.50 each.'])
    assert.deepEqual(itemDetails(t), {}, t);
});

test('a digit run with U+2027 or a star between the digits is read as a phone number', () => {
  assert.equal(itemDetails('Call 555 \u2027 867 \u2027 5309').refuse, 'phone');
  assert.equal(itemDetails('Call 555*867*5309').refuse, 'phone');
});
