// The contact book, round six: contact details in two tiers, control characters, two-script names in a deletion request, and the word lists'
// leftovers. Invented people only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { REPO, makeDir, put, account } from './kit.mjs';
import { loadRules } from '../src/rules.mjs';
import { readJson } from '../src/store.mjs';
import { forgetPerson } from '../src/forget.mjs';
import { contactDetail, itemTextCheck, personalCheck } from '../src/contactcheck.mjs';
import { addItem, knownFor, readBook, personKeys, setSeat } from '../src/contactbook.mjs';

const rules = loadRules();
const ID = 'acme-bank';
const NOW = new Date('2026-12-09T12:00:00Z');
const TODAY = '2026-12-09';
const call = (over = {}) => ({ type: 'interaction', on: '2026-12-01', channel: 'call', ...over });
const world = (person = 'Jordan Sample') => {
  const dir = makeDir();
  put(dir, `accounts/${ID}.json`, account({ institutionKey: 'fdic:99999', person: { name: person, title: 'Chief Credit Officer', email: 'jordan@acmebank.test' } }));
  put(dir, 'suppression.json', { entries: [] });
  return dir;
};
const add = (dir, over = {}) => addItem({ dir, id: ID, kind: 'constraint', text: 'No sales to funds.', source: call(), by: 'Pat Example', rules, now: NOW, ...over });
const stored = (text, flag = false) => { const dir = world(); try { return add(dir, { text, notPersonal: flag }).item; } catch (e) { return e; } };

// ---- C1: contact details, two tiers -------------------------------------------------------------------------------------------------------
test('ordinary text with a street word or a run of numbers stores freely', () => {
  for (const t of ['They own 3 strip centers on Main Street and want out.', 'They hold 12 loans on Elm Avenue properties.', 'The note@85 pricing is firm.', 'Pays at par 99.5-100.25 range; due 2026-12-01 and 2027-01-15.', 'The 2025 2026 2027 plan.']) {
    const r = stored(t);
    assert.ok(r.id, `${t}: ${r.message ?? ''}`);
    assert.equal(r.notPersonal, undefined, t);
  }
});

test('what is spelled out, a street address and a PO box need the flag and are never refused', () => {
  for (const t of ['The data room is at intralinks dot com.', 'Their problem loan is the hotel at 450 Main Street.', 'Mail goes to PO Box 77, Anytown.', 'Write to jordan at samplebank dot com.', 'Call five five five eight six seven five three oh nine.', 'Branches 101 102 103 104 105 are closing.']) {
    const e = stored(t);
    assert.ok(e instanceof Error && /--not-personal/.test(e.message), `${t}: needs the flag`);
    const r = stored(t, true);
    assert.ok(r.id, `${t}: stored with the flag`);
    assert.equal(r.notPersonal.by, 'Pat Example');
  }
  assert.match(stored('Their problem loan is the hotel at 450 Main Street.').message, /A property's address is fine; where a person lives or works is not/);
});

test('an email address in real syntax and a phone-shaped number are refused with the flag and without it, however they are written', () => {
  for (const t of ['Reach him on 555–867–5309.', 'Reach him on 555‑867‑5309.', 'jordan%40samplebank.test is best', 'jordan&#64;samplebank.test is best', 'jordan&#x40;samplebank.test is best', 'jordan&commat;samplebank.test', 'jordan＠samplebank.test', 'Call ٥٥٥٨٦٧٥٣٠٩', 'Call 𝟓𝟓𝟓𝟖𝟔𝟕𝟓𝟑𝟎𝟗', 'Call +1 555 867 5309', 'Call (555) 867-5309', 'Call 555 867 5309', 'Call 5558675309', 'Call 867-5309', 'write to jordan@samplebank']) {
    for (const flag of [false, true]) {
      const e = stored(t, flag);
      assert.ok(e instanceof Error && /phone number|email address/.test(e.message) && !/--not-personal/.test(e.message), `${t} flag=${flag}`);
    }
  }
  assert.equal(itemTextCheck('Reach him on 555–867–5309.', rules).tier, 'refuse');
});

test('the strict check stays strict for name fields and the people directory', () => {
  assert.equal(contactDetail('Their problem loan is the hotel at 450 Main Street.'), 'address');
  assert.equal(contactDetail('jordan at samplebank dot com'), 'email');
  assert.equal(personalCheck('They own 3 strip centers on Main Street', rules).ok, false, 'the strict street rule: the people directory still refuses it');
  assert.throws(() => add(world(), { by: 'Pat at samplebank dot com' }), /must be a name only/);
});

// ---- C2: control characters ----------------------------------------------------------------------------------------------------------------------
test('control characters are turned into spaces in every stored text and name, and nothing of them is printed', () => {
  const dir = world();
  const { item } = add(dir, { text: 'They sell in spring.\u001b[2J\b\b\u0000 now\u009b2J\u007f.', by: 'Pat\u001b[31m Exam\u0000ple', source: call({ quote: 'quote\u001b[1m bold\u0008' }) });
  const all = JSON.stringify(readBook(dir, ID));
  assert.ok(!/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(JSON.stringify(readJson(join(dir, 'contactbook', `${ID}.json`)).items.map((i) => [i.text, i.confirmedBy, i.source.quote]).flat().join('')).replace(/\\u[0-9a-f]{4}/gi, (m) => (/\\u00(0[0-8b-f]|1[0-9a-f]|7f|[89][0-9a-f])/i.test(m) ? '\u0001' : m))), 'no control character is stored');
  assert.ok(!/\\u00(0[0-8b-f]|1[0-9a-f]|7f|[89][0-9a-f])/i.test(all), all);
  assert.equal(item.confirmedBy, 'Pat [31m Exam ple');
  const cliOut = execFileSync(process.execPath, [join(REPO, 'cli.mjs'), 'contactbook', 'know', '--account', ID, '--kind', 'constraint', '--text', 'No funds.\u001b[2J', '--on', '2026-12-01', '--channel', 'call', '--by', 'Sam\u001b[31m Example\u0008'], { env: { ...process.env, OUTBOUND_DATA_DIR: dir }, encoding: 'utf8' });
  assert.ok(!/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(cliOut.replace(/\n/g, '')), JSON.stringify(cliOut));
  assert.match(cliOut, /confirmed by Sam \[31m Example\./);
  const shown = execFileSync(process.execPath, [join(REPO, 'cli.mjs'), 'contactbook', 'show', '--account', ID], { env: { ...process.env, OUTBOUND_DATA_DIR: dir }, encoding: 'utf8' });
  assert.ok(!/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(shown.replace(/\n/g, '')));
  setSeat({ dir, id: ID, seat: 'special_assets', by: 'Pat\u001b[0m Example', rules, now: NOW });
  assert.equal(readBook(dir, ID).seat.setBy, 'Pat [0m Example');
});

// ---- C3: two-script names in a deletion request -------------------------------------------------------------------------------------------------
const stampOf = (accountId, name) => { const k = personKeys(accountId, name); return { person: k.person, personAlt: k.alt, ...(k.forms.length > 1 ? { personForms: k.forms } : {}) }; };
const item = (who, over = {}) => ({ id: 'i1', kind: 'constraint', text: 'No sales to funds.', seat: null, source: call(), observedOn: '2026-12-01', expiresOn: '2027-12-01', ...stampOf(ID, who), status: 'confirmed', confirmedBy: 'Pat Example', confirmedAt: NOW.toISOString(), ...over });
test('whenever sameName says two names are one person, a deletion request for one removes the items held under the other, in both directions', () => {
  for (const [held, typed] of [['Jordan Sample (李明)', 'Jordan Sample'], ['Jordan Sample', 'Jordan Sample (李明)'], ['Jordan Sample (李明)', 'Jordan Sample (王伟)'], ['Sample, Jordan', 'Jordan Sample']]) {
    const dir = world('Robin Example');
    put(dir, `contactbook/${ID}.json`, { accountId: ID, seat: { id: 'special_assets', ...stampOf(ID, held), setBy: 'Pat Example', setAt: NOW.toISOString() }, nextId: 4, items: [item(held, { id: 'i1' }), item(held, { id: 'i2', text: 'No participations.' }), item('Robin Example', { id: 'i3', text: 'A third line.' })] });
    const r = forgetPerson({ dir, id: ID, by: 'Pat Example', reason: 'r', confirm: 'Acme Community Bank', name: typed, rules, now: NOW });
    assert.deepEqual(readBook(dir, ID).items.map((i) => i.text), ['A third line.'], `${held} / ${typed}`);
    assert.equal(readBook(dir, ID).seat, null);
    assert.deepEqual(r.contactbookRemoved[ID], { byStamp: 3, named: 0 });
  }
  // An item recorded by this code for a two-script account person carries the stamp of each stored form.
  const dir = world('Jordan Sample (李明)');
  const { item: made } = add(dir);
  assert.equal(made.personForms.length, 2);
  assert.equal(made.person, made.personForms[0]);
  assert.equal(add(world('Jordan Sample')).item.personForms, undefined, 'a one-script name adds nothing');
  const d2 = world('Jordan Sample (李明)');
  add(d2);
  const a = readJson(join(d2, 'accounts', `${ID}.json`));
  put(d2, `accounts/${ID}.json`, { ...a, person: { ...a.person, name: 'Robin Example', email: '' } });
  forgetPerson({ dir: d2, id: ID, by: 'Pat Example', reason: 'r', confirm: 'Acme Community Bank', name: 'Jordan Sample', rules, now: NOW });
  assert.deepEqual(readBook(d2, ID).items, []);
});

// ---- C5: the word lists ----------------------------------------------------------------------------------------------------------------------------
test('word lists: hospitality, lend and an old loan are ordinary; age, jail and the like are flagged only where they should be', () => {
  const needs = (t) => { const e = stored(t); return e instanceof Error && /--not-personal/.test(e.message); };
  for (const t of ['Hospitality loans are the focus of the pool.', 'The bank lent 5 million to the borrower.', 'A 10-year-old loan is on the list.', 'The note is 12 years old.', 'The note is in the black.', 'The covid deferral ended in 2022.', 'The prison construction loan is performing.', 'Jail facility bonds are not for sale.', 'Alcohol licenses transfer with the sale.']) assert.equal(needs(t), false, t);
  for (const t of ['He gave up sweets for Lent.', 'He turns 40 next week.', 'She turned 61 in June.', 'The CCO is 52 years old.', 'Their CFO is a 58-year-old veteran.', 'The CCO attempted suicide.', 'He sees a psychiatrist weekly.', 'The CFO has PTSD.', 'His prison term ends in May.', 'She is in jail.', 'He is Black and proud.', 'The CCO is Hispanic.', 'He has a drinking problem.', 'She was hospitalised in May.', 'He is Muslim.', 'They discuss Islam at lunch.']) assert.equal(needs(t), true, t);
  assert.equal(stored('He is in the black.').id !== undefined, true, 'a cue alone is not enough: "in the black" passes');
});

test('the ordinary-phrase list holds standing trade terms, not sentences', () => {
  const list = rules.contacts.knowledge.ordinaryPhrases;
  assert.ok(list.length > 20);
  for (const p of list) assert.ok(p.split(/\s+/).length <= 4 && !/[.!?]$/.test(p), p);
});

test('knownFor still returns a clean item and withholds a flagged one', () => {
  const dir = world();
  add(dir, { text: 'The data room is at intralinks dot com.', notPersonal: true });
  add(dir, { text: 'They want out of the hotel pool.' });
  const known = knownFor({ dir, id: ID, today: TODAY, rules });
  assert.deepEqual(known.map((i) => i.text), ['They want out of the hotel pool.']);
  assert.equal(known.withheld, 1);
});
