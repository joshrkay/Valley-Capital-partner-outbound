// The people directory, round six: the suppression list is checked before any refusal is recorded or printed, the name word lists (never-a-name words and
// words that are also ordinary names, with the position rule), page-address wording that needs no cue, more blocked hosts, and the skipped-record line.
// Invented names only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { put, REPO } from './kit.mjs';
import { readJson } from '../src/store.mjs';
import { buildPeople, seatTable, cleanName, cleanDoc, addressPersonal, validatePeopleRules, loadPeopleRules, renderPeople, isFloorHost, addressProblem, signInProblem } from '../src/people.mjs';
import { KEY, NOW, rules, world, finding, person } from './people-kit.mjs';

const R = rules();
const build = (dir) => buildPeople({ dir, institutionKey: KEY, rules: R, now: NOW });
const F = (id, url, name, role, over = {}) => finding(id, { source_url: url, quote: `${name}, ${role}`, entities: [person(name, role)], ...over });
const worldWith = (findings, sup = null) => {
  const dir = world({ research: false, sweep: false });
  put(dir, 'research/acme-bank.json', { account: 'acme-bank', date: '2026-11-20', mode: 'person', dropped: [], run: {}, findings });
  if (sup) put(dir, 'suppression.json', { entries: [{ type: 'person', value: sup, reason: 'asked' }] });
  return dir;
};
const cli = (dir, ...args) => execFileSync(process.execPath, [join(REPO, 'cli.mjs'), ...args], { env: { ...process.env, OUTBOUND_DATA_DIR: dir }, encoding: 'utf8', stdio: 'pipe' });
const stored = (name, url = 'https://acmebank.test/leadership/x') => build(worldWith([F('N1', url, name, 'Chief Credit Officer')])).doc.people.map((p) => p.name);

// ---- 1: the suppression list comes first, for every list the build prints -------------------------------------------------------------------
const SUPPRESSED_CASES = [
  ['Jordan Sample Divorced', 'Chief Credit Officer', 'https://acmebank.test/team/jordan-sample'],                // a personal word after the name
  ['Sample, Jordan Divorced', 'Chief Credit Officer', 'https://acmebank.test/team/x1'],                         // another order, an extra word
  ['Jordan Q. Sample HIV', 'Chief Credit Officer', 'https://acmebank.test/team/x2'],
  ['Ｊｏｒｄａｎ Ｓａｍｐｌｅ Catholics', 'Chief Credit Officer', 'https://acmebank.test/team/x3'],
  ['Jordan Sample', 'Chief Credit Officer and Golfer', 'https://acmebank.test/team/jordan-sample'],               // a title that is not a job title
  ['Jordan Sample', 'Chief Credit Officer', 'https://acmebank.test/team/jordan-sample-divorced'],               // personal wording in the address
  ['Jordan Sample', 'Chief Credit Officer', 'https://acmebank.test/team/jordan-sample-62-years-old'],
  ['Jordan Sample', 'Chief Credit Officer', 'https://www.linkedin.com/in/jordan-sample'],                       // a blocked host
  ['Jordan Sample', 'Chief Credit Officer', 'https://news.test/jordan-sample'],                                 // a host nobody listed
  ['Jordan Sample', 'Chief Credit Officer', 'https://acmebank.test/staff-directory/jordan-sample'],             // a members area
];
test('a suppressed person is only counted: no name, address or host is printed or returned, whatever else is wrong with the source', () => {
  const dir = worldWith(SUPPRESSED_CASES.map(([n, t, u], i) => F(`S${i}`, u, n, t)), 'Jordan Sample');
  const r = build(dir);
  assert.deepEqual(r.doc.people, []);
  assert.equal(r.summary.dropped.suppressed, SUPPRESSED_CASES.length);
  assert.deepEqual(Object.keys(r.summary.dropped), ['suppressed']);
  for (const list of ['refusedNames', 'refusedTitles', 'refusedAddresses', 'refusedHosts']) assert.deepEqual(r.summary[list], [], list);
  assert.doesNotMatch(JSON.stringify(r), /jordan-sample|linkedin|news\.test|x[123]\b|staff-directory/i);
  assert.deepEqual(r.doc.refused, { suppressed: SUPPRESSED_CASES.length });
  const out = cli(dir, 'people', 'build', '--bank', KEY);
  assert.doesNotMatch(out, /acmebank\.test\/team|linkedin|news\.test|Pages whose/i);
});
test('the same sources are still listed on the terminal when nobody is suppressed (the check changes the order, not what is shown)', () => {
  const r = build(worldWith(SUPPRESSED_CASES.map(([n, t, u], i) => F(`S${i}`, u, n, t))));
  assert.ok(r.summary.refusedNames.length >= 3 && r.summary.refusedTitles.length >= 1 && r.summary.refusedAddresses.length >= 2);
});
test('on read, a stored source of a suppressed person is hidden and counted before any other rule looks at it', () => {
  const dir = worldWith([F('A', 'https://acmebank.test/leadership/jordan', 'Jordan Sample', 'Chief Credit Officer'), F('B', 'https://acmebank.test/leadership/kim', 'Kim Demo', 'President')]);
  build(dir);
  const d = readJson(join(dir, 'people/fdic-99999.json'));
  const jordan = d.people.find((p) => p.name === 'Kim Demo');   // a source filed under another record still names the suppressed person
  jordan.sources.push({ ...jordan.sources[0], url: 'https://acmebank.test/team/jordan-sample-divorced', name: 'Jordan Sample Divorced' });
  const c = cleanDoc(d, R, { suppression: [{ type: 'person', value: 'Jordan Sample', reason: 'asked' }] });
  assert.deepEqual(c.people.map((p) => p.name), ['Kim Demo']);
  assert.ok(c.hidden >= 2);
  assert.doesNotMatch(JSON.stringify(c), /Jordan|jordan-sample/);
});

// ---- 2 and 3: the name word lists ------------------------------------------------------------------------------------------------------
test('a never-a-name word refuses the source wherever it stands: plural, hyphenated, any case, full-width', () => {
  for (const n of ['Jordan Sample Catholics', 'Jordan Sample-Catholic', 'Jordan Sample Ｃａｔｈｏｌｉｃ', 'Jordan Sample CATHOLIC', 'Catholic Jordan Sample', 'Jordan Catholic Sample', 'Jordan Sample Widows']) assert.equal(cleanName(n, R, []).reason, 'name', n);
  assert.deepEqual(stored('Jordan Sample Catholics'), []);
});
const HOSTILE_WORDS = ['Trans', 'Nonbinary', 'Remarried', 'Republican', 'Democrat', 'Conservative', 'Liberal', 'Hispanic', 'Latina', 'Latino', 'Felon', 'Convict', 'Bankrupt', 'Immigrant', 'Widowed', 'Mother', 'Father', 'Blind', 'Deaf', 'Depressed', 'Retired', 'Ret.', 'Obit', 'Obituary', 'Deceased', 'Profile', 'Http', 'Https'];
test('the listed hostile words after a name are refused, and each refusal is reported with its page address', () => {
  const rows = HOSTILE_WORDS.map((w, i) => F(`H${i}`, `https://acmebank.test/leadership/h${i}`, `Jordan Sample ${w}`, 'Chief Credit Officer'));
  const r = build(worldWith(rows));
  assert.deepEqual(r.doc.people, []);
  assert.equal(r.summary.refusedNames.length, HOSTILE_WORDS.length);
  assert.ok(r.summary.refusedNames.every((x) => /leadership\/h\d+$/.test(x.url)));
});
const KEPT_NAMES = ['Robert Gay', 'Carol Christian', 'Christian Bishop', 'Mary Grace Sample', 'Christian Sample', 'Daniel Sober', 'Dawn Single', 'Peter Deacon', 'Michelle Single', 'Faith Black', 'Hope White', 'Thomas Mann', 'Grace Young', 'Rose Child', 'Marie Pope', 'Jordan Bishop'];
test('a word that is also an ordinary name refuses only as the last word of a name of three or more words', () => {
  for (const n of KEPT_NAMES) assert.deepEqual(stored(n), [n], n);
  for (const n of ['Jordan Sample Gay', 'Jordan Sample Christian', 'Jordan Sample Single', 'Jordan Sample Sober', 'Jordan Sample Gays', 'Jordan A. Sample Bishop']) assert.equal(cleanName(n, R, []).reason, 'name', n);
  assert.deepEqual(stored('Jordan Sample Gay'), []);
  const r = build(worldWith([F('G', 'https://acmebank.test/leadership/g', 'Jordan Sample Gay', 'Chief Credit Officer')]));
  assert.deepEqual(r.summary.refusedNames, [{ url: 'https://acmebank.test/leadership/g', count: 1 }]);
});
test('both word lists are required and must be lower-case words', () => {
  const ok = loadPeopleRules();
  assert.ok(ok.nameRefuseWords.includes('republican') && ok.nameAmbiguousWords.includes('christian'));
  assert.deepEqual(ok.nameRefuseWords.filter((w) => ok.nameAmbiguousWords.includes(w)), [], 'no word is in both lists');
  const c = structuredClone(ok); delete c.nameAmbiguousWords;
  assert.match(validatePeopleRules(c).join(), /nameAmbiguousWords must be a list of lower-case words/);
});

// ---- 4: page addresses ------------------------------------------------------------------------------------------------------------------
test('an address is refused for wording that needs no cue, and not for a job title, an id or a bare staff page', () => {
  const B = 'https://acmebank.test';
  const bad = ['/team/jordan-sample-62-years-old', '/team/jordan-sample-1-year-old', '/team/jordan-sample-aged-62', '/team/jordan-sample-age-62', '/team/jordan-sample-sober', '/team/jordan-sample-mother-of-three', '/team/jordan-sample-catholic', '/team/jordan-sample-divorced', '/team/x?mail=jordan%40acmebank.test', '/team/x#jordan%40acmebank.test'];
  for (const u of bad) assert.equal(addressPersonal(B + u, R), true, u);
  const good = ['/team/jordan-black-chief-credit-officer', '/news/covid-update-from-our-ceo', '/leadership/chief-lending-officer-asian-american-heritage', '/about/staff', '/staff/', '/profile/jordan-sample', '/team/jordan-sample?id=20261102001', '/leadership/our-team-2026'];
  for (const u of good) assert.equal(addressPersonal(B + u, R), false, u);
  for (const u of ['https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0001234567&type=10-K', 'https://www.sec.gov/Archives/edgar/data/1234567/000123456726000001/def14a.htm?CIK=0001234567']) assert.equal(addressPersonal(u, R), false, u);
  for (const u of ['/staff-directory', '/staff_list', '/staff-portal', '/premium/team', '/subscribers/team']) assert.ok(signInProblem(B + u, R.people.signInWords, R.people.signInPrefixes), u);
  for (const u of ['/about/staff', '/staff/', '/about/our-staff']) assert.ok(!signInProblem(B + u, R.people.signInWords, R.people.signInPrefixes), u);
});
test('an address refused for personal wording is listed on the terminal like a refused name', () => {
  const dir = worldWith([F('P1', 'https://acmebank.test/team/jordan-sample-sober', 'Jordan Sample', 'Chief Credit Officer'), F('P2', 'https://acmebank.test/team/kim-demo', 'Kim Demo', 'President')]);
  const r = build(dir);
  assert.deepEqual(r.summary.refusedAddresses, [{ url: 'https://acmebank.test/team/jordan-sample-sober', count: 1 }]);
  assert.deepEqual(r.doc.people.map((p) => p.name), ['Kim Demo']);
  assert.match(cli(dir, 'people', 'build', '--bank', KEY), /Pages whose address holds personal wording \(shown once, not stored\): https:\/\/acmebank\.test\/team\/jordan-sample-sober 1/);
});

// ---- 5: blocked hosts ------------------------------------------------------------------------------------------------------------------
test('more people-search, sales-lead and LinkedIn look-alike hosts are on the floor', () => {
  for (const h of ['adapt.io', 'www.adapt.io', 'salesintel.io', 'lnkedin.com', 'www.linkdin.com', 'linked.in', 'in.linked.in']) { assert.equal(isFloorHost(h), true, h); assert.equal(addressProblem(`https://${h}/x`), 'blockedHost', h); }
  for (const h of ['www.fdic.gov', 'acmebank.test', 'linkinfo-news.test']) assert.equal(isFloorHost(h), false, h);
});

// ---- 6: records skipped for a bad key -----------------------------------------------------------------------------------------------------
test('when records are skipped, a seat with nobody does not say "Nobody found yet": it says how many could not be read', () => {
  const dir = world();
  build(dir);
  const d = readJson(join(dir, 'people/fdic-99999.json'));
  for (const p of d.people) p.key = 'not-a-key';
  put(dir, 'people/fdic-99999.json', d);
  const t = seatTable({ dir, institutionKey: KEY, rules: R, today: '2026-12-09' });
  assert.ok(t.skipped >= 1);
  assert.ok(t.seats.every((s) => s.holders.length || /could not be read/.test(s.note)), 'no seat says nobody was found');
  assert.doesNotMatch(renderPeople(t), /nobody found yet/i);
  assert.doesNotMatch(cli(dir, 'people', 'show', '--bank', KEY), /nobody found yet/i);
});

// ---- follow-ups: a phone number in a query, a staff host -----------------------------------------------------------------------------------
test('a query is refused for a contact key with a value, an email address in any value, or a phone-shaped value; a bare run of digits passes', () => {
  const B = 'https://acmebank.test/team';
  for (const q of ['?phone=5551234567', '?Phone=5551234567', '?contact_phone=5551234567', '?mobile_number=5551234567', '?FAX=5551234567', '?x=555-123-4567', '?x=(555)%20123-4567', '?x=%2B15551234567', '?note=a%40b.test']) assert.equal(addressPersonal(B + q, R), true, q);
  for (const q of ['?contact=board', '?tel=1', '?email=x', '?CIK=0001234567', '?id=20261102001', '?phone=', '?page=2&lang=es', '?telephony=1x']) assert.equal(addressPersonal(B + q, R), false, q);
  assert.equal(addressPersonal('https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0001234567', R), false);
});
test('"staff" is refused as a host label but not as a path segment', () => {
  const w = R.people.signInWords, p = R.people.signInPrefixes;
  for (const u of ['https://staff.acmebank.test/', 'https://staff.acmebank.test/team', 'https://a.staff.acmebank.test/x']) assert.ok(signInProblem(u, w, p), u);
  for (const u of ['https://acmebank.test/about/staff', 'https://acmebank.test/staff/leadership', 'https://staffing.acmebank.test/x']) assert.ok(!signInProblem(u, w, p), u);
});

// ---- final check: initials, surnames, a comma, a host, ordinary paths -------------------------------------------------------------------------
test('an initial is not a word of the name; very common surnames are not on the ambiguous list; Latino and Latina are ambiguous, not never-a-name', () => {
  for (const n of ['Robert J. White', 'Jordan A. Young', 'Robin Sample Brown', 'Billy Joe King', 'Anna Maria Rose', 'Ana Latino', 'Marco Latina', 'Mary Ann Black', 'Tom Q. Love', 'Jo Ann Cross']) assert.deepEqual(stored(n), [n], n);
  for (const n of ['Jordan Sample Latino', 'Jordan Sample Latina', 'Jordan A. Sample Gay', 'Jordan Q. Sample Christian']) assert.equal(cleanName(n, R, []).reason, 'name', n);
  const ok = loadPeopleRules();
  for (const w of ['white', 'black', 'brown', 'young', 'king', 'rose', 'love', 'cross']) assert.ok(!ok.nameAmbiguousWords.includes(w), w);
  assert.ok(ok.nameAmbiguousWords.includes('latino') && ok.nameAmbiguousWords.includes('latina') && !ok.nameRefuseWords.includes('latino'));
});
test('the word lists are applied to the name as written, before "Last, First" is reversed', () => {
  for (const n of ['Jordan Sample, Gay', 'Jordan Sample, Christian', 'Jordan Sample, Catholic', 'Jordan Sample, Sober']) assert.equal(cleanName(n, R, []).reason, 'name', n);
  assert.deepEqual(stored('Jordan Sample, Gay'), []);
  for (const n of ['Sample, Jordan', 'Bishop, Christian', 'Sample, Jordan A.', 'Jordan Sample, MBA']) assert.ok(cleanName(n, R, []).name, n);
});
test('a suppressed name inside a host is never listed under refused hosts', () => {
  const rows = [F('Z1', 'https://jordansample.test/team/kim-demo', 'Kim Demo', 'President'), F('Z2', 'https://www.jordan-sample.test/x', 'Kim Demo', 'President')];
  const sup = build(worldWith(rows, 'Jordan Sample')).summary;
  assert.doesNotMatch(JSON.stringify(sup.refusedHosts), /jordan/i);
  const open = build(worldWith(rows)).summary;
  assert.match(JSON.stringify(open.refusedHosts), /jordansample\.test/);
});
test('words such as they, recovering, disabled and cancer in a path refuse the page, even when the page is ordinary (a stated limit); a contact key refuses only for an email or phone-like value', () => {
  const B = 'https://acmebank.test';
  for (const x of ['-cancer-survivor', '-disabled', '-married', '-recovering-alcoholic', '-survivor', '-she-her']) assert.equal(addressPersonal(`${B}/team/jordan-sample${x}`, R), true, x);
  assert.equal(addressPersonal(`${B}/team/jordan-sample-single`, R), false);
  for (const u of ['/team/robin-example-cancer-survivor', '/news/what-they-said-ceo-interview', '/news/recovering-economy-ceo-outlook', '/news/acme-cfo-on-disabled-veterans-program', '/news/cancer-walk-sponsorship-ceo']) assert.equal(addressPersonal(B + u, R), true, u);
  assert.equal(addressPersonal(`${B}/news/single-family-lending-head-named`, R), false);
  assert.equal(addressPersonal(`${B}/team/x?contact=board`, R), false);
  assert.equal(addressPersonal(`${B}/team/x?contact=5551234567`, R), true);
  for (const q of ['?tel=tel:+15551234567', '?phone=5551234567x12', '?mobile=ph-555-123-4567', '?contact=call%20555%20123%204567%20ext%205', '?email=mailto:jordan%40acmebank.test']) assert.equal(addressPersonal(`${B}/team/x${q}`, R), true, q);
  for (const q of ['?contact=jordan-sample', '?contact=board-2026', '?email=signup']) assert.equal(addressPersonal(`${B}/team/x${q}`, R), false, q);
});
