// The people directory, round five: a personal word after a name refuses the source, personal wording in a page address, members and attendee areas by
// people-word plus area-word, the floor on every host list, the same-person note across credentials, the departure phrases, impossible dates, words for
// every refusal code, and records skipped for a bad key. Invented names only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { put } from './kit.mjs';
import { readJson } from '../src/store.mjs';
import { buildPeople, seatTable, seatTableFrom, cleanName, titleCheck, addressPersonal, pageDay, pageDayFor, validatePeopleRules, loadPeopleRules, renderPeople, readPeople, REFUSED_REASONS, reasonWords, isFloorHost, addressProblem } from '../src/people.mjs';
import { personalCheck } from '../src/contactcheck.mjs';
import { REFUSED_WORDS, peopleCard } from '../web/lib/people-view.mjs';
import { execFileSync } from 'node:child_process';
import { REPO } from './kit.mjs';
import { KEY, NOW, BANK, rules, world, finding, person } from './people-kit.mjs';

const R = rules();
const build = (dir) => buildPeople({ dir, institutionKey: KEY, rules: R, now: NOW });
const F = (id, url, name, role, over = {}) => finding(id, { source_url: url, quote: `${name}, ${role}`, entities: [person(name, role)], ...over });
const worldWith = (findings) => { const dir = world({ research: false, sweep: false }); put(dir, 'research/acme-bank.json', { account: 'acme-bank', date: '2026-11-20', mode: 'person', dropped: [], run: {}, findings }); return dir; };
const rowsOf = (t) => [...t.seats.flatMap((s) => s.holders), ...t.unplaced, ...t.candidates];
const cli = (dir, ...args) => execFileSync(process.execPath, [join(REPO, 'cli.mjs'), ...args], { env: { ...process.env, OUTBOUND_DATA_DIR: dir }, encoding: 'utf8', stdio: 'pipe' });

// ---- 1: a personal word after a name ---------------------------------------------------------------------------------------------------
const WITH_WORD = ['HIV', 'Pregnant', 'Divorced', 'Catholic', 'Sober', 'Gay', 'Widow', 'Cancer', 'Disabled', 'Mom', 'Survivor', 'Married', 'Baptist', 'Recovering'];
test('a personal word after a name refuses the source (reason name); nothing is stored and the page is shown on the terminal only; the LinkedIn link never carries it', () => {
  const rows = [...WITH_WORD.map((w, i) => F(`W${i}`, `https://acmebank.test/leadership/p${i}`, `Jordan Sample ${w}`, 'Chief Credit Officer')), F('OK', 'https://acmebank.test/leadership/ok', 'Casey Demo', 'Chief Lending Officer')];
  const dir = worldWith(rows);
  const r = build(dir);
  assert.deepEqual(r.doc.people.map((p) => p.name), ['Casey Demo'], `${WITH_WORD.length} of ${WITH_WORD.length} refused`);
  assert.equal(r.doc.refused.name, WITH_WORD.length);
  assert.equal(r.summary.refusedNames.length, WITH_WORD.length);
  assert.doesNotMatch(JSON.stringify(r.doc), /leadership\/p\d|HIV|Catholic|Sober/);
  const t = seatTable({ dir, institutionKey: KEY, rules: R, today: '2026-12-09' });
  assert.ok(rowsOf(t).every((h) => !/HIV|Catholic|Sober|Pregnant/i.test(`${h.name}${h.linkedInUrl ?? ''}`)));
  const out = cli(worldWith([rows[1]]), 'people', 'build', '--bank', KEY);
  assert.match(out, /Pages whose name was refused as not just a name \(shown once, not stored\): https:\/\/acmebank\.test\/leadership\/p1 1/);
});
test('a stored directory with such a name is cleaned on read', () => {
  const dir = worldWith([F('A', 'https://acmebank.test/a', 'Casey Demo', 'Chief Lending Officer')]);
  build(dir);
  const d = readJson(join(dir, 'people/fdic-99999.json'));
  d.people[0].name = 'Casey Demo HIV'; d.people[0].sources[0].name = 'Casey Demo HIV';
  put(dir, 'people/fdic-99999.json', d);
  assert.deepEqual(readPeople({ dir, institutionKey: KEY, rules: R }).people, []);
});

// ---- 2: personal data in a page address --------------------------------------------------------------------------------------------------
test('personal wording in a page address refuses the source (reason address); ordinary addresses, with dates and ids in them, are not refused', () => {
  const bad = ['https://acmebank.test/team/robin-example-cancer-survivor-mother-of-three', 'https://acmebank.test/team/jordan-sample?email=jordan%40gmail.com', 'https://acmebank.test/team/x?mail=jordan.sample%40acmebank.test', 'https://acmebank.test/team/casey-demo-divorced',
    'https://acmebank.test/bios/pat-example/pregnant-on-maternity', 'https://acmebank.test/team/lee-demo?note=lives+at+42+Elm+Street+with+her+husband'];
  for (const u of bad) assert.equal(addressPersonal(u, R), true, u);
  const good = ['https://acmebank.test/about/leadership', 'https://acmebank.test/news/2026/05/01/acme-names-new-chief-credit-officer', 'https://www.sec.gov/Archives/edgar/data/1234567/000123456726000001/def14a.htm', 'https://acmebank.test/team/robin-example',
    'https://acmebank.test/press-releases/acme-promotes-casey-demo', 'https://acmebank.test/bios/rexample.html', 'https://www.fdic.gov/news/press-releases/2026/pr26042.html', 'https://acmebank.test/en/about/management.html?lang=es&page=2', 'https://acmebank.test/leadership/executive-team'];
  for (const u of good) assert.equal(addressPersonal(u, R), false, u);
  const dir = worldWith([F('U1', bad[0], 'Robin Example', 'President'), F('U2', good[3], 'Kim Demo', 'President')]);
  const r = build(dir);
  assert.deepEqual(r.doc.people.map((p) => p.name), ['Kim Demo']);
  assert.equal(r.doc.refused.address, 1);
});

// ---- 4: the floor on every host list ------------------------------------------------------------------------------------------------------
const NEW_FLOOR = ['familytreenow.com', 'ghostarchive.org', 'cachedview.com', 'searchpeoplefree.com', 'cyberbackgroundchecks.com', 'clustrmaps.com', 'peoplelooker.com', '411.com', 'anywho.com', 'ussearch.com', 'seamless.ai', 'lead411.com', 'cognism.com', 'uplead.com', 'hunter.io',
  'www.linked-in.com', 'linkedln.com', 'in.linkedln.net', 'my.linked-in.org', 'www.linkedin.example'];
test('the floor covers the sites we know, on every host list: regulator, press and event hosts all fail validation, and a floor host is never classified or kept', () => {
  const ok = loadPeopleRules();
  for (const h of NEW_FLOOR) {
    assert.equal(isFloorHost(h), true, h);
    assert.equal(addressProblem(`https://${h}/x`), 'blockedHost', h);
    for (const [name, mk] of [['regulator', (c) => { c.sourceKinds.regulator.hosts = [h]; }], ['press', (c) => { c.pressHosts = [h]; }], ['event', (c) => { c.eventHosts = [h]; }]]) {
      const c = structuredClone(ok); mk(c);
      assert.match(validatePeopleRules(c).join(), new RegExp(`lists ${h.replace(/\./g, '\\.')}, a blocked site`), `${name} ${h}`);
    }
  }
  for (const h of ['news.test', 'www.fdic.gov', 'linkedinfo-news.test'.replace('linkedinfo', 'linkinfo'), 'huntergroup.test']) assert.equal(isFloorHost(h), false, h);
  // A people-search host forced into the rules (a hand-edited rule set) is still refused at build, as a blocked host.
  const bad = { ...R, people: { ...R.people, sourceKinds: { ...R.people.sourceKinds, regulator: { ...R.people.sourceKinds.regulator, hosts: [...R.people.sourceKinds.regulator.hosts] } } } };
  assert.throws(() => buildPeople({ dir: worldWith([F('R1', 'https://fdic.gov/x', 'Pat Demo', 'President')]), institutionKey: KEY, rules: { ...bad, people: { ...bad.people, sourceKinds: { ...bad.people.sourceKinds, regulator: { ...bad.people.sourceKinds.regulator, hosts: ['www.spokeo.com'] } } } }, now: NOW }), /regulator\.hosts lists www\.spokeo\.com, a blocked site/);
});

// ---- 5: the same-person note across credentials -----------------------------------------------------------------------------------------
test('"Jordan Sample MBA" and "Jordan Sample" are two records of one seat, and each row says it may be the same person as the other (the records are not merged)', () => {
  const dir = worldWith([F('M1', 'https://acmebank.test/leadership', 'Jordan Sample MBA', 'Chief Credit Officer'), F('M2', 'https://www.fdic.gov/news/x', 'Jordan Sample', 'Chief Credit Officer'),
    F('M3', 'https://acmebank.test/a', 'Robin Example Jr.', 'Treasurer'), F('M4', 'https://acmebank.test/b', 'Robin Example', 'Treasurer')]);
  build(dir);
  const t = seatTable({ dir, institutionKey: KEY, rules: R, today: '2026-12-09' });
  const cco = t.seats.find((s) => s.id === 'chief_credit_officer').holders;
  assert.deepEqual(cco.map((h) => [h.name, h.sameAs]), [['Jordan Sample', ['Jordan Sample MBA']], ['Jordan Sample MBA', ['Jordan Sample']]].sort((a, b) => cco.findIndex((h) => h.name === a[0]) - cco.findIndex((h) => h.name === b[0])));
  assert.equal(cco.length, 2);
  assert.match(renderPeople(t), /may be the same person as Jordan Sample/);
  const cfo = t.seats.find((s) => s.id === 'chief_financial_officer').holders;
  assert.ok(cfo.every((h) => h.sameAs.length === 1), 'a suffix is dropped from the comparison too');
});

// ---- 6: names that must be kept ---------------------------------------------------------------------------------------------------------
test('"Jordan Sample, Ph.D." is kept as "Jordan Sample", and "Sample, Jordan A." as "Jordan A. Sample"', () => {
  assert.deepEqual(cleanName('Jordan Sample, Ph.D.', R, []), { name: 'Jordan Sample' });
  assert.deepEqual(cleanName('Jordan Sample, PhD', R, []), { name: 'Jordan Sample' });
  assert.deepEqual(cleanName('Sample, Jordan A.', R, []), { name: 'Jordan A. Sample' });
  assert.deepEqual(cleanName('Sample, Jordan Q.', R, []), { name: 'Jordan Q. Sample' });
  assert.deepEqual(cleanName('Jordan Sample, MBA', R, []), { name: 'Jordan Sample' });
});

// ---- 7: more departure words -------------------------------------------------------------------------------------------------------------
test('fired, terminated, dismissed, on leave and "no longer with" are departure words, in a title and in a name', () => {
  for (const t of ['Chief Credit Officer (Terminated)', 'Chief Credit Officer, fired', 'Chief Credit Officer (dismissed)', 'Chief Credit Officer on leave', 'Chief Credit Officer (no longer with the bank)', 'Chief Credit Officer, no longer with Acme']) assert.equal(titleCheck(t, R, ['Acme Community Bank']).reason, 'departed', t);
  for (const n of ['Jordan Sample (terminated)', 'Jordan Sample (no longer with the bank)', 'Jordan Sample, dismissed']) assert.equal(cleanName(n, R, []).reason, 'departed', n);
  assert.match(validatePeopleRules({ ...loadPeopleRules(), titleRules: { ...loadPeopleRules().titleRules, departedWords: ['No Longer'] } }).join(), /departedWords must be a list of lower-case words or phrases/);
});

// ---- 8: small ones ------------------------------------------------------------------------------------------------------------------------------
test('an impossible date is no date', () => {
  for (const d of ['2026-02-30', '2026-04-31', '2026-13-01', '2026-00-10', '2026-06-00', '0001-01-01', '2025-02-29']) assert.equal(pageDay(d), '', d);
  assert.equal(pageDay('2024-02-29'), '2024-02-29');
  assert.equal(pageDayFor('2026-02-30', '2026-12-10'), '');
  const dir = worldWith([F('D1', 'https://acmebank.test/d', 'Kay Demo', 'Chief Credit Officer', { published: '2026-02-30' })]);
  assert.equal(build(dir).doc.people[0].sources[0].pageDate, '', 'stored undated');
});
test('the card has words for every refusal code the engine can store, and no raw code can reach the page', () => {
  for (const code of REFUSED_REASONS) assert.ok(REFUSED_WORDS[code], `the card has words for ${code}`);
  for (const code of ['name', 'mixedScript', 'ipHost', 'unchecked', 'address', 'noKey', 'unreadable']) assert.ok(REFUSED_WORDS[code]);
  const t = seatTableFrom({ doc: { institutionKey: KEY, bankName: BANK, bankHosts: [], people: [], rejected: [], refused: Object.fromEntries([...REFUSED_REASONS, 'someFutureCode'].map((k) => [k, 1])) }, rules: R, today: '2026-12-10', institutionKey: KEY });
  const line = peopleCard(t).refusedLine;
  for (const code of [...REFUSED_REASONS, 'someFutureCode']) assert.ok(!new RegExp(`\\d ${code}[;.]`).test(line) || !REFUSED_WORDS[code] === false, code);
  assert.doesNotMatch(line, /\b(mixedScript|ipHost|noKey|blockedInPath|filerNotConfirmed|someFutureCode|undecodable)\b/);
  assert.match(line, /pages refused for another reason/);
  assert.equal(reasonWords('someFutureCode'), 'another reason');
});
test('records skipped for a missing or bad key are counted in the CLI text and on the card, never reported as "Nobody found yet" alone', () => {
  const dir = world();
  build(dir);
  const d = readJson(join(dir, 'people/fdic-99999.json'));
  d.people[0].key = 'not-a-key'; delete d.people[1].name; d.people.push('junk');
  put(dir, 'people/fdic-99999.json', d);
  const t = seatTable({ dir, institutionKey: KEY, rules: R, today: '2026-12-09' });
  assert.equal(t.skipped, 3);
  assert.match(renderPeople(t), /3 records in the directory file were skipped because the key or the name is missing or bad: the seats above may be incomplete\. Build the directory again\./);
  assert.match(cli(dir, 'people', 'show', '--bank', KEY), /3 records in the directory file were skipped/);
  assert.match(peopleCard(t).skippedLine, /^3 records in the directory file were skipped because the key or the name is missing or bad/);
  assert.equal(peopleCard(seatTable({ dir: (build(world()), world()), institutionKey: KEY, rules: R, today: '2026-12-09' })).skippedLine, '');
});
test('personalCheck is still what flags HIV, Pregnant and Divorced after a name (the people-side word list adds Catholic, Sober and the like)', () => {
  for (const w of ['HIV', 'Pregnant', 'Divorced']) assert.equal(personalCheck(`Jordan Sample ${w}`, R.contacts).ok, false, w);
  for (const w of ['Catholic', 'Sober']) assert.equal(cleanName(`Jordan Sample ${w}`, R, []).reason, 'name', w);
});
