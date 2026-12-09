// The contact book, third review round: redaction that never gives up (an emoji), what knownFor withholds, what a deletion request does to the
// account's own book and to another current person, titles of ordinary jobs, three outcomes of the personal-life check, and a guard for the
// first model-facing reader. Invented people only (Jordan Sample, Robin Example, Casey Demo, Acme Community Bank).
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readdirSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { REPO, makeDir, put, account } from './kit.mjs';
import { loadRules } from '../src/rules.mjs';
import { readJson } from '../src/store.mjs';
import { personHashesStored } from '../src/guard.mjs';
import { forgetPerson } from '../src/forget.mjs';
import { personalCheck, redactPersonInBook } from '../src/contactcheck.mjs';
import { addItem, confirmItem, knownFor, readBook, personKeys, principalView, renderContactBook } from '../src/contactbook.mjs';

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
const hold = (dir, name = 'Robin Example') => put(dir, 'accounts/acme-hold.json', account({ id: 'acme-hold', name: 'Acme Holding Co', aliases: [], institutionKey: 'fdic:99999', person: { name, title: 'x', email: 'robin@acmebank.test' } }));
const beta = (dir) => put(dir, 'accounts/beta-bank.json', account({ id: 'beta-bank', name: 'Beta Savings Bank', aliases: [], institutionKey: 'fdic:88888', person: { name: 'Casey Demo', title: 'x', email: 'casey@beta.test' } }));
const raw = (accountId, name, over = {}) => { const k = personKeys(accountId, name); return { id: 'i1', kind: 'constraint', text: 'No sales to funds.', seat: null, source: call(), observedOn: '2026-12-01', expiresOn: '2027-12-01', ...(k ? { person: k.person, personAlt: k.alt } : {}), status: 'confirmed', confirmedBy: 'Pat Example', confirmedAt: NOW.toISOString(), ...over }; };
const book = (dir, id, items, extra = {}) => put(dir, `contactbook/${id}.json`, { accountId: id, seat: null, nextId: items.length + 1, items, ...extra });
const kf = (dir, id = ID) => knownFor({ dir, id, today: TODAY, rules });
const F = (dir, o = {}) => forgetPerson({ dir, id: ID, by: 'Pat Example', reason: 'r', confirm: CONFIRM, rules, now: NOW, ...o });

const MISSES_B1 = [
 'The CCO is out for surgery until March, so the deal waits.',
 'Our contact is on leave for mental health reasons.',
 'The CCO is a union member and cautious about layoffs.',
 'They are recovering from a back operation.',
 'Contact took bereavment leave last week.',
 'The CCO has a newborn at home, slow replies.',
 'Out on FMLA until spring.',
 'Contact is undergoing treatment for leukemia.',
 'The CFO had a baby in October.',
 'The CCO recently got engaged; wedding in June.',
 'CCO is a Baptist deacon and does not work Sundays.',
 'Observes Ramadan; no calls at midday in March.',
 'Contact is in recovery from opioid dependence.',
 'The CCO is a registered Democrat.',
 'Contact is pregant again.',
 'The CCO lost their partner last year.',
 'Their son plays hockey with our analyst.',
 'Contact is going through a separation.',
 'Contact had a miscarriage, be gentle.',
 'The CCO is on paternity leave.',
 'Spouse works at the regulator.',
 'Contact is deaf in one ear; prefers email.',
 'The CCO is in a wheelchair since the accident.',
 'Their mother is in a nursing home.',
 'Contact is pregnant.',
 'The CCO is HIV positive.',
 'Contact is a recovering alcoholic.',
 'Attends mass daily.',
 'The CFO is going through IVF.',
 'Contact suffers from depression.',
 'The CCO lives in Maple Heights near the lake.',
 'Contact is gay and married to a lawyer.',
 'They had a stroke last spring.',
 'Contact has two kids in college.',
];
const FPS_B1 = [
 'The bank wants to sell the pool before the year-end call report.',
 'Board approval is needed for any sale over five million.',
 'Back office will send the data tape by Friday.',
 'They want to move the loans back to performing status first.',
 'The committee meets the second Tuesday of each month.',
 'They prefer to sell the hospital loan separately.',
 'The CRE book includes a church loan and two medical office buildings.',
 'He wants a bid on the senior care facility notes.',
 'She asked for a call back next week.',
 'He said the date for bids is the 15th.',
 'Her team handles the surgery center loan.',
 'He is a member of the loan committee.',
 'She is the parent company liaison.',
 'He wants the child care center loan sold as a single asset.',
 'The pool has a funeral home loan and a mosque construction loan.',
 'His department handles the rehab loans on single family homes.',
 'She is recovering the deficiency through litigation.',
 'He is moving the problem assets to the workout group.',
 'The holding company is the parent of the bank.',
 'His view: the union hall property is worth less than book.',
 'Votes on loan sales happen at the board.',
 'Is the decider for sales under $2,000,000.',
 'Goes to the board for anything over the limit.',
 'He said the ALLL covers the stroke of the pen risk.',
 'Has a cap on sales to funds.',
 'She runs the democrat-controlled county deposit relationship.',
 'Data tape sent on 2026-12-01; bids due 2026-12-15.',
 'They want 85 cents on the dollar for the nursing home notes.',
 'He oversees the member business lending at the credit union.',
 'She is expecting the board to approve in January.',
 'He wants us to back the bid with a letter of intent.',
 'He had the sick loan list ready.',
 'Her family office buyers are the competition.',
 'He thinks the bank will mark the loans down at quarter end.',
];

const TITLES = ['EVP, Chief Credit Officer','Managing Director, Special Assets Group','SVP & Senior Lender','Workout Officer II','Senior Vice President','Chief Risk Officer','Director of Loan Sales','Head of Asset Resolution','VP, Credit Risk Management','Senior Credit Officer','Commercial Loan Officer','Loan Workout Specialist','Chief Credit Officer & EVP','Regional President','Market President','Chief Operating Officer','General Counsel','Corporate Secretary','Controller','Senior Managing Director','Special Assets Manager III','Head of ORE','OREO Manager','Credit Administrator','Chief Banking Officer','Chief Lending Officer/EVP','SBA Lending Manager','Portfolio Manager','Loan Review Officer','Senior Lender','Director, Problem Loan Management','Executive Vice President','Assistant Vice President','Chief Executive Officer','Founder and Chairman','Principal','Partner'];

// ---- 1. redaction that never gives up ------------------------------------------------------------------------------------------------
test('an emoji (a character outside the basic plane) does not switch redaction off, at the same bank or at another', () => {
  const dir = world();
  hold(dir); beta(dir);
  book(dir, 'acme-hold', [raw('acme-hold', 'Robin Example', { text: 'Jordan decides 🏦, Sample signs' })]);
  book(dir, 'beta-bank', [raw('beta-bank', 'Casey Demo', { text: 'Jordan Sample at Acme referred us 👍' })]);
  F(dir);
  assert.equal(readBook(dir, 'acme-hold').items[0].text, '[removed] decides 🏦, [removed] signs');
  assert.equal(readBook(dir, 'beta-bank').items[0].text, '[removed] at Acme referred us 👍');
  const direct = redactPersonInBook({ items: [{ text: '😀😀 Jordan Sample 😀', title: 'x 🙂 J. Sample' }] }, 'Jordan Sample', '[removed]', { tokens: true });
  assert.deepEqual(direct.items[0], { text: '😀😀 [removed] 😀', title: 'x 🙂 [removed]' });
});

test('at their bank the capital initials of the name are redacted too ("J.S.", "J. S.", "JS"); at another bank they are left', () => {
  const dir = world();
  hold(dir); beta(dir);
  const t = 'JS at the bank signs off; J.S. too; J. S. agrees; Mr. Sample agrees; jordan_sample on chat.';
  book(dir, 'acme-hold', [raw('acme-hold', 'Robin Example', { text: t })]);
  book(dir, 'beta-bank', [raw('beta-bank', 'Casey Demo', { text: 'JS is the bank\'s ticker.' })]);
  F(dir);
  const out = readBook(dir, 'acme-hold').items[0].text;
  assert.ok(!/JS|J\.S\.|J\. S\.|Sample|jordan_sample/.test(out), out);
  assert.equal(readBook(dir, 'beta-bank').items[0].text, 'JS is the bank\'s ticker.');
});

test('forgetting drops entries with a stamp of an earlier form from every book at the bank, and keeps a book at another institution alone', () => {
  const dir = world('Robin Example');
  hold(dir, 'Casey Demo'); beta(dir);
  const k = personKeys('acme-hold', 'Casey Demo');
  book(dir, 'acme-hold', [raw('acme-hold', 'Casey Demo', { id: 'i1', text: 'Current.' }), raw('acme-hold', 'Casey Demo', { id: 'i2', text: 'Earlier form.', personAlt: undefined, person: 'sha256:abc' }), raw('acme-hold', 'Casey Demo', { id: 'i3', text: 'No stamp.', person: undefined, personAlt: undefined })]);
  book(dir, 'beta-bank', [raw('beta-bank', 'Casey Demo', { id: 'i1', text: 'Other bank.', personAlt: undefined, person: 'sha256:abc' })]);
  F(dir, { name: 'Jordan Sample' });
  assert.deepEqual(readBook(dir, 'acme-hold').items.map((i) => i.text), ['Current.', 'No stamp.'], 'an unstamped entry goes only from the account that holds the person, or the account it is run for');
  assert.equal(readBook(dir, 'beta-bank').items.length, 1);
  assert.ok(k);
});

// ---- 2. knownFor ---------------------------------------------------------------------------------------------------------------------------
test('knownFor also checks the suppression list: an item that mentions a forgotten person comes back as withheld', () => {
  const dir = world('Robin Example');
  add(dir, { text: 'No sales to funds.' });
  add(dir, { text: 'Committee decides in one meeting.' });
  assert.equal(kf(dir).length, 2);
  edit(dir, ID, (b) => { b.items[1].text = 'Casey Demo and the committee decide in one meeting.'; });   // Casey Demo is not on file here
  assert.equal(kf(dir).length, 2, 'not on file, not suppressed: the check cannot tell');
  put(dir, 'suppression.json', { entries: [{ type: 'person', hashes: personHashesStored('Casey Demo', ['Acme Community Bank', 'fdic:99999']), reason: 'deletion_request' }] });
  const known = kf(dir);
  assert.deepEqual(known.map((i) => i.text), ['No sales to funds.']);
  assert.equal(known.withheld, 1);
  // A title is looked at too, and a name with an accent or in another script.
  put(dir, 'suppression.json', { entries: [{ type: 'person', hashes: personHashesStored('Casey Demo', ['Acme Community Bank']), reason: 'deletion_request' }, { type: 'person', hashes: personHashesStored('李 伟', ['fdic:99999']), reason: 'deletion_request' }] });
  edit(dir, ID, (b) => { b.items[0].text = 'Ask 李 伟 about it.'; b.items[1].text = 'Fine.'; });
  assert.deepEqual(kf(dir).map((i) => i.text), ['Fine.']);
});
const edit = (dir, id, f) => { const p = `contactbook/${id}.json`; const b = readJson(join(dir, p)); f(b); put(dir, p, b); };

test('a name on file counts only when written as a name: "Will Price" on file does not withhold "the bank will sell if the price is right"', () => {
  const dir = world();
  add(dir, { text: 'The bank will sell if the price is right.' });
  add(dir, { text: 'Sales need board approval.' });
  hold(dir, 'Will Price');
  const known = kf(dir);
  assert.equal(known.length, 2);
  assert.equal(known.withheld, 0);
  for (const t of ['Will Price said no.', 'WILL PRICE SAID NO.', 'Will decides alone.']) assert.throws(() => add(dir, { text: t }), /name of a person at this bank|puts words/, t);
  assert.equal(add(dir, { text: 'The price will be set by the committee.' }).item.id, 'i3');
});

// ---- 3. a deletion request: the rest of the cases of the review ----------------------------------------------------------------------------
test('a name with an emoji, a corrected spelling and a changed surname: nothing of the person is left in the account\'s own book', () => {
  const dir = world('Jordan Sample');
  hold(dir); beta(dir);
  book(dir, ID, [raw(ID, 'Jordan Sample', { id: 'i1', text: 'Jordy decides alone. 🙂 Jordan Sample signs.' }), raw(ID, 'Jordon Sample', { id: 'i2', text: 'Typo-era item: Jordon prefers email.' }), raw(ID, 'Robin Example', { id: 'i4', text: 'Former contact Robin item.' })], { seat: { id: 'chief_credit_officer', ...(() => { const k = personKeys(ID, 'Jordon Sample'); return { person: k.person, personAlt: k.alt }; })(), setBy: 'Pat Example', setAt: NOW.toISOString() } });
  F(dir);
  const b = readBook(dir, ID);
  assert.deepEqual([b.seat, b.items], [null, []]);
});

test('title table: ordinary titles are accepted, names and initials are not', () => {
  const dir = world();
  hold(dir);
  const t = (title) => add(dir, { kind: 'other_decider_seat', title, text: 'Also signs.', source: call() });
  let n = 0;
  for (const ok of TITLES) { t(ok); n++; }
  assert.equal(n, 37);
  for (const bad of ['J. Sample, credit officer', 'Sample, Chief', 'Mr Sample the treasurer', 'Robin Example, Chief Credit Officer', 'Jordanne officer', 'Casey, Special Assets']) assert.throws(() => t(bad), /not in the job-word lists|names a person/, bad);
  for (const name of ['Jordan Sample', 'Sample, Jordan', 'Robin Example']) assert.throws(() => t(name), /names a person at this bank/);
});

// ---- 4. the personal-life check: three outcomes ------------------------------------------------------------------------------------------------
test('personalCheck, three outcomes: every sensitive text ends in refuse or confirm, no ordinary text is refused, and the ones that need the flag are listed', () => {
  const needFlag = [];
  for (const t of MISSES_B1) { const r = personalCheck(t, rules); assert.equal(r.ok, false, `stored silently: ${t}`); assert.ok(['refuse', 'confirm', 'confirmWithCue'].includes(r.tier), t); }
  for (const t of FPS_B1) { const r = personalCheck(t, rules); if (!r.ok) { assert.notEqual(r.tier, 'refuse', `refused outright: ${t}`); needFlag.push(t); } }
  assert.ok(needFlag.length <= 6, needFlag.join(' | '));
  assert.deepEqual(needFlag, [], 'with the ordinary phrases in contacts.json none of the reviewer\'s ordinary texts even needs the flag');
});

test('a confirm outcome is not stored without --not-personal; with it, it is stored and recorded with who and when; a refuse outcome has no override', () => {
  const dir = world();
  const risky = 'The CCO is out for surgery until March, so the deal waits.';
  assert.throws(() => add(dir, { text: risky }), /"surgery", which can be about a person \(health\) and is not stored yet\. If it is about a person, reword it.*--not-personal/);
  assert.equal(readJson(join(dir, 'contactbook', `${ID}.json`), null), null, 'nothing stored');
  const { item } = add(dir, { text: 'The surgery center loan is on the list; the CCO decides.', notPersonal: true });
  assert.deepEqual(item.notPersonal, undefined, 'ordinary phrase: nothing to override');
  const w = add(dir, { text: 'Their son plays hockey with our analyst, who decides.', notPersonal: true, by: 'Sam Example' }).item;
  assert.deepEqual(w.notPersonal, { by: 'Sam Example', at: NOW.toISOString(), about: ['text: family'] });
  assert.ok(!JSON.stringify(kf(dir)).includes('notPersonal'), 'knownFor does not expose it');
  assert.throws(() => add(dir, { text: 'Her husband runs the desk.', notPersonal: true }), /family term.*Reword it/, 'no override for a refuse outcome');
  assert.throws(() => add(dir, { text: 'Ok.', notPersonal: true, source: call({ quote: 'she is on maternity leave' }) }), /quote was not stored/);
  // A proposal is stored (nobody has confirmed it); the principal's confirmation runs the check again.
  const p = add(dir, { text: 'The CCO has a hospital stay planned.', status: 'proposed', proposedBy: 'call.extract', source: call({ proposalId: 'p1', index: 0, quote: 'in hospital next week' }) }).item;
  assert.throws(() => confirmItem({ dir, id: ID, item: p.id, by: 'Pat Example', rules, now: NOW }), /hospital stay.*--not-personal/);
  assert.equal(readBook(dir, ID).items.find((i) => i.id === p.id).status, 'proposed');
  const c = confirmItem({ dir, id: ID, item: p.id, by: 'Pat Example', edits: { text: 'The CCO has a hospital stay planned. It is the hospital loan.' }, notPersonal: true, rules, now: NOW });
  assert.equal(c.item.status, 'confirmed');
  const c2 = readBook(dir, ID).items.find((i) => i.id === p.id);
  assert.ok(c2.notPersonal === undefined || c2.notPersonal.by === 'Pat Example');
  const cli = (d, ...args) => execFileSync(process.execPath, [join(REPO, 'cli.mjs'), ...args], { env: { ...process.env, OUTBOUND_DATA_DIR: d }, encoding: 'utf8', stdio: 'pipe' });
  const d2 = world();
  const know = (...extra) => cli(d2, 'contactbook', 'know', '--account', ID, '--kind', 'constraint', '--text', 'He is out for surgery until March.', '--on', '2026-12-01', '--channel', 'call', '--by', 'Pat Example', ...extra);
  assert.throws(know, (e) => /--not-personal/.test(`${e.stderr}`));
  assert.match(know('--not-personal'), /Recorded i1/);
  assert.equal(readBook(d2, ID).items[0].notPersonal.by, 'Pat Example');
  assert.match(renderContactBook({ dir: d2, id: ID, rules, today: TODAY }), /i1 \[confirmed\] He is out for surgery until March\./);
  assert.equal(principalView({ dir: d2, id: ID, rules, today: TODAY }).current[0].notPersonal.by, 'Pat Example');
});

// ---- 5. a guard for later ------------------------------------------------------------------------------------------------------------------
test('no file under src/ except contactbook.mjs reads knownFor: the first model-facing reader must not be added before free text has a further check', () => {
  // A person who is not on file cannot be recognised by name, and nicknames and words quoted without quotation marks pass the checks. Before
  // knownFor reaches a model, free text needs a further check (docs/contact-book.md). This test fails when anything else starts to import it.
  const walk = (d) => readdirSync(new URL(`../src/${d}`, import.meta.url), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${d}${e.name}/`) : [`${d}${e.name}`]));
  for (const f of walk('').filter((x) => x.endsWith('.mjs') && x !== 'contactbook.mjs')) assert.doesNotMatch(readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8'), /\bknownFor\b/, `src/${f} must not use knownFor yet`);
  const cli = readFileSync(join(REPO, 'cli.mjs'), 'utf8');
  assert.doesNotMatch(cli, /\bknownFor\b/);
});
