// The contact book, third review round: redaction that never gives up (an emoji), what knownFor withholds, what a deletion request does to the
// account's own book and to another current person, titles of ordinary jobs, three outcomes of the personal-life check, and a guard for the
// first model-facing reader. Invented people only (Jordan Sample, Robin Example, Casey Demo, Acme Community Bank).
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, cpSync } from 'node:fs';
import { REPO, makeDir, put, account } from './kit.mjs';
import { loadRules } from '../src/rules.mjs';
import { readJson } from '../src/store.mjs';
import { personHashesStored } from '../src/guard.mjs';
import { forgetPerson } from '../src/forget.mjs';
import { personalCheck, namesPerson } from '../src/contactcheck.mjs';
import { addItem, confirmItem, rejectItem, knownFor, readBook, personKeys, principalView, renderContactBook } from '../src/contactbook.mjs';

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
  assert.ok(needFlag.length <= 6, needFlag.join(' | '));   // a few ordinary sentences need the flag; none is refused. The phrase list holds standing trade terms only, never a sentence fitted to a test.
});

test('an emoji, a zero-width character or mathematical letters do not hide a name: the whole item goes at the bank, and nothing is rewritten', () => {
  const dir = world();
  hold(dir); beta(dir);
  book(dir, 'acme-hold', [raw('acme-hold', 'Robin Example', { id: 'i1', text: 'Jordan decides 🏦, Sample signs' }), raw('acme-hold', 'Robin Example', { id: 'i2', text: 'Jor​dan Sam­ple signs' }), raw('acme-hold', 'Robin Example', { id: 'i3', text: '𝐉𝐨𝐫𝐝𝐚𝐧 𝐒𝐚𝐦𝐩𝐥𝐞 signs' }), raw('acme-hold', 'Robin Example', { id: 'i4', text: 'No sales to funds 👍' }),
    raw('acme-hold', 'Robin Example', { id: 'i5', text: 'Fine.', source: call({ quote: 'Jor​dan Sam­ple told us' }) })]);
  book(dir, 'beta-bank', [raw('beta-bank', 'Casey Demo', { text: 'Jordan Sample at Acme referred us 👍' })]);
  const r = F(dir);
  assert.deepEqual(readBook(dir, 'acme-hold').items.map((i) => i.text), ['No sales to funds 👍']);
  assert.deepEqual(r.contactbookRemoved['acme-hold'], { byStamp: 0, named: 4 });
  assert.equal(readBook(dir, 'beta-bank').items[0].text, 'Jordan Sample at Acme referred us 👍', 'another institution: untouched');
  assert.equal(namesPerson({ text: 'x 😀😀 J.S. y' }, 'Jordan Sample', new Set()), true);
});

test('dotted initials and a possessive name the person; bare initials do not (a known limit); a title after a comma does not make Chief, Credit and Officer names', () => {
  const roles = new Set(['chief', 'credit', 'officer']);
  const n = (text, name = 'Jordan Sample', r = roles) => namesPerson({ text }, name, r);
  for (const t of ['J.S. signs', 'J. S. signs', 'J. Sample signs', 'Jordan S. signs', 'Sample\'s desk', 'Sample’s desk', 'JORDAN decides', 'jordan\'s view is Jordan\'s']) assert.equal(n(t), t === 'jordan\'s view is Jordan\'s' ? true : true, t);
  for (const t of ['JS signs', 'JS Holdings', 'the sample of loans', 'sample-size', 'the jordan valley hotel', 'The chief credit officer signs']) assert.equal(n(t), false, t);
  assert.equal(n('The Chief Credit Officer signs; Credit decides.', 'Jordan Sample, Chief Credit Officer'), false, 'only the part before the comma is the name');
  assert.equal(n('Jordan decides.', 'Jordan Sample, Chief Credit Officer'), true);
  assert.equal(n('Chief decides.', 'Jordan Sample, Chief Credit Officer', new Set()), true, 'without the role list the title words would be names: the rule needs the vocabulary');
  assert.equal(n('A Sample-size.', 'Jordan Sample'), true, 'a capitalised token is a name even in a compound: the whole item goes (it errs toward deleting)');
});

test('a confirm outcome is not stored without --not-personal; with it, it is stored, recorded with who and when, and knownFor withholds it; a contact detail has no override', () => {
  const dir = world();
  const risky = 'The CCO is out for surgery until March, so the deal waits.';
  assert.throws(() => add(dir, { text: risky }), /"surgery", which can be about a person \(health\) and is not stored yet\. If it is about a person, reword it.*--not-personal/);
  assert.equal(readJson(join(dir, 'contactbook', `${ID}.json`), null), null, 'nothing stored');
  const { item } = add(dir, { text: 'The surgery center loan is on the list; the CCO decides.', notPersonal: true });
  assert.deepEqual(item.notPersonal, undefined, 'an ordinary phrase: nothing to override');
  const w = add(dir, { text: 'He is back after knee surgery.', notPersonal: true, by: 'Sam Example' }).item;
  assert.deepEqual(w.notPersonal, { by: 'Sam Example', at: NOW.toISOString(), about: ['text: health'] });
  assert.deepEqual(kf(dir).map((i) => i.text), ['The surgery center loan is on the list; the CCO decides.'], 'the flagged item is not returned');
  assert.equal(kf(dir).withheld, 1);
  assert.throws(() => add(dir, { text: 'Call him on 555 010 0199.', notPersonal: true }), /phone number/, 'no override for a contact detail');
  assert.throws(() => add(dir, { text: 'Ok.', notPersonal: true, source: call({ quote: 'write to jordan@acmebank.test' }) }), /quote was not stored/);
  assert.equal(add(dir, { text: 'The wife of the borrower signs.', notPersonal: true }).item.notPersonal.about[0], 'text: family', 'a word list hit can always be stored with the flag');
  // A proposal is checked exactly like a confirmed item: text that needs the flag cannot be stored as one.
  const prop = (text, i) => add(dir, { text, status: 'proposed', proposedBy: 'call.extract', source: call({ proposalId: 'p1', index: i, quote: `the call ${i}` }) });
  assert.throws(() => prop('The CCO has a hospital stay planned.', 0), /"hospital stay".*--not-personal/);
  assert.throws(() => add(dir, { text: 'The CCO has a hospital stay planned.', status: 'proposed', notPersonal: true, proposedBy: 'call.extract', source: call({ proposalId: 'p1', index: 1, quote: 'x' }) }), /--not-personal/, 'a proposal cannot carry the flag');
  const p = prop('The CCO wants bids by Friday.', 2).item;
  assert.ok(p, 'a role is not a name: "The CCO wants bids" is stored without the flag');
  const c = confirmItem({ dir, id: ID, item: p.id, by: 'Pat Example', edits: { text: 'The CCO has had a long day. It is the hospital loan.' }, rules, now: NOW });
  assert.equal(c.item.notPersonal, undefined);
  assert.throws(() => confirmItem({ dir, id: ID, item: prop('The CFO wants bids.', 3).item.id, by: 'Pat Example', edits: { text: 'The CFO is in the hospital.' }, rules, now: NOW }), /--not-personal/);
  const cli = (d, ...args) => execFileSync(process.execPath, [join(REPO, 'cli.mjs'), ...args], { env: { ...process.env, OUTBOUND_DATA_DIR: d }, encoding: 'utf8', stdio: 'pipe' });
  const d2 = world();
  const know = (...extra) => cli(d2, 'contactbook', 'know', '--account', ID, '--kind', 'constraint', '--text', 'He is out for surgery until March.', '--on', '2026-12-01', '--channel', 'call', '--by', 'Pat Example', ...extra);
  assert.throws(know, (e) => /--not-personal/.test(`${e.stderr}`));
  assert.match(know('--not-personal'), /Recorded i1/);
  assert.equal(readBook(d2, ID).items[0].notPersonal.by, 'Pat Example');
  assert.match(renderContactBook({ dir: d2, id: ID, rules, today: TODAY }), /i1 \[confirmed\] He is out for surgery until March\./);
  assert.equal(principalView({ dir: d2, id: ID, rules, today: TODAY }).current[0].notPersonal.by, 'Pat Example');
});

test('a rejected proposal is removed from the file, text and quote with it; only its place in the proposal is kept so it is not proposed again', () => {
  const dir = world();
  const p = add(dir, { text: 'The committee decides on Tuesdays.', status: 'proposed', proposedBy: 'call.extract', source: call({ proposalId: 'p9', index: 0, quote: 'the zebra committee decides on Tuesdays' }) }).item;
  rejectItem({ dir, id: ID, item: p.id, by: 'Pat Example', now: NOW });
  const raw1 = readFileSync(join(dir, 'contactbook', `${ID}.json`), 'utf8');
  assert.ok(!/zebra|Tuesdays/.test(raw1), raw1);
  assert.deepEqual(readJson(join(dir, 'contactbook', `${ID}.json`)).rejected, [['p9', 0]]);
  assert.throws(() => add(dir, { text: 'The committee decides on Tuesdays.', status: 'proposed', proposedBy: 'call.extract', source: call({ proposalId: 'p9', index: 0, quote: 'again' }) }), /already stored/);
});

test('a contact book that is not valid JSON, or not a book, never stops a deletion request: replaced at the bank, skipped elsewhere, reported by account', async () => {
  const { forgetInFolder } = await import('../src/forget.mjs');
  for (const run of ['direct', 'unit']) {
    const dir = world();
    hold(dir); beta(dir);
    put(dir, 'contactbook/acme-hold.json', '{ "accountId": "acme-hold", "items": [ {"text": "Jordan Sample decides"} ');
    put(dir, 'contactbook/beta-bank.json', [{ text: 'Jordan Sample decides' }]);
    put(dir, 'contactbook/ghost.json', '{ broken');
    book(dir, ID, [raw(ID, 'Jordan Sample', { text: 'Fine.' })]);
    put(dir, 'drafts/acme-bank/1.md', 'Dear Jordan Sample');
    const r = run === 'direct' ? F(dir) : await forgetInFolder({ dir, id: ID, by: 'Pat Example', reason: 'r', confirm: CONFIRM, rules, now: NOW });
    assert.deepEqual(r.contactbookDamaged, ['acme-hold'], run);
    assert.deepEqual([...r.contactbookSkipped].sort(), ['beta-bank', 'ghost'], run);
    assert.deepEqual(readJson(join(dir, 'contactbook', 'acme-hold.json')).items, []);
    assert.equal(readBook(dir, ID).items.length, 0, 'the other books were still done');
    assert.ok(!readFileSync(join(dir, 'drafts', 'acme-bank', '1.md'), 'utf8').includes('Jordan Sample'), 'and the other stores');
    assert.equal(readJson(join(dir, 'suppression.json')).entries.length >= 1, true);
    const out = execFileSync(process.execPath, [join(REPO, 'cli.mjs'), 'account', 'forget-person', '--account', 'acme-bank', '--by', 'Pat Example', '--reason', 'again', '--confirm', CONFIRM, '--name', 'Jordan Sample'], { env: { ...process.env, OUTBOUND_DATA_DIR: dir }, encoding: 'utf8' });
    assert.match(out, /could not be read or changed and was left as it is \(account beta-bank, ghost\)/);
  }
});

test('forgetting a FORMER person of the account also deletes every item that is not the current person\'s (an earlier spelling included), and says how many', () => {
  const dir = world('Casey Demo');
  put(dir, `contactbook/${ID}.json`, { accountId: ID, seat: null, nextId: 6, items: [raw(ID, 'Jordon Sample', { id: 'i1', text: 'Typo-era item.' }), raw(ID, 'Jordan Sample', { id: 'i2', text: 'Jordan era.' }), raw(ID, 'Robin Example', { id: 'i3', text: 'A third person.' }), raw(ID, 'Casey Demo', { id: 'i4', text: 'Current.' })] });
  const r = F(dir, { name: 'Jordan Sample' });
  assert.deepEqual(readBook(dir, ID).items.map((i) => i.text), ['Current.']);
  assert.deepEqual(r.contactbookRemoved[ID], { byStamp: 3, named: 0 });
});

test('a rule file that is not valid JSON stops every command at loadRules, and the message names the file (a known limit)', () => {
  const dir = makeDir();
  const root = join(dir, 'root');
  cpSync(REPO, root, { recursive: true, filter: (f) => !/^(node_modules|\.git|\.claude|web|test|docs|supabase)(\/|$)/.test(f.slice(REPO.length + 1)) });
  writeFileSync(join(root, 'contacts.json'), '{ "reverifyDays": ');
  assert.throws(() => loadRules(root), new RegExp(`${join(root, 'contacts.json').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} is not valid JSON`));
});

test('an account person written with a title ("Jordan Sample, Chief Credit Officer") does not make Chief, Credit and Officer names', () => {
  const dir = world('Jordan Sample, Chief Credit Officer');
  assert.equal(add(dir, { text: 'The Chief Credit Officer decides, and Credit committee agrees.' }).item.id, 'i1');
  assert.throws(() => add(dir, { text: 'Jordan decides.' }), /name of a person at this bank/);
  assert.equal(kf(dir).length, 1);
  assert.equal(kf(dir).withheld, 0);
});
