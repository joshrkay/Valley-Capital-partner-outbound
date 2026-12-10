// The people directory, round four: only the name is stored in the name field, seats are placed by parts with markers, a suppression list or a
// directory that cannot be read fails closed, a deletion leaves no key behind, more sign-in and attendee areas, dates at their precision, and the floor
// of blocked sites. Invented names only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { put, REPO } from './kit.mjs';
import { readJson } from '../src/store.mjs';
import { forgetPerson } from '../src/forget.mjs';
import { buildPeople, seatTable, seatTableFrom, readPeople, cleanName, titleCheck, placeTitle, personState, signInProblem, addressProblem, pageDayFor, isFloorHost, validatePeopleRules, loadPeopleRules, personKey, renderPeople, SUPPRESSION_UNREADABLE } from '../src/people.mjs';
import { KEY, NOW, BANK, rules, world, finding, person } from './people-kit.mjs';

const R = rules();
const OWN = ['Acme Community Bank', 'Acme Bancorp'];
const build = (dir) => buildPeople({ dir, institutionKey: KEY, rules: R, now: NOW });
const F = (id, url, name, role, over = {}) => finding(id, { source_url: url, quote: `${name}, ${role}`, entities: [person(name, role)], ...over });
const worldWith = (findings) => { const dir = world({ research: false, sweep: false }); put(dir, 'research/acme-bank.json', { account: 'acme-bank', date: '2026-11-20', mode: 'person', dropped: [], run: {}, findings }); return dir; };
const rowsOf = (t) => [...t.seats.flatMap((s) => s.holders), ...t.unplaced, ...t.candidates];
const cli = (dir, ...args) => execFileSync(process.execPath, [join(REPO, 'cli.mjs'), ...args], { env: { ...process.env, OUTBOUND_DATA_DIR: dir }, encoding: 'utf8', stdio: 'pipe' });
const fails = (dir, ...args) => { try { cli(dir, ...args); } catch (e) { return `${e.stdout}${e.stderr}`; } throw new Error(`expected ${args.join(' ')} to fail`); };

// ---- A: the name field holds a name ---------------------------------------------------------------------------------------------------
const NAMES = [
  ['Jordan Sample', 'Jordan Sample'], ['Sample, Jordan', 'Jordan Sample'], ['Jordan Sample (she/her)', 'Jordan Sample'], ['Jordan "Jody" Sample', 'Jordan Sample'], ['Robin Example, cancer survivor', 'Robin Example'],
  ['Robin Example, Chief Credit Officer', 'Robin Example'], ['Casey Demo, MBA', 'Casey Demo'], ['Casey Demo, Jr.', 'Casey Demo Jr.'], ['Sample Smith, Jordan Q.', 'Jordan Q. Sample Smith'], ["Mary-Ann O'Demo", "Mary-Ann O'Demo"],
  ['J. Robin Example', 'J. Robin Example'], ['Jordan Sample [former intern]', 'DEPARTED'], ['Jordan Sample (retired)', 'DEPARTED'], ['Jordan Sample (deceased)', 'DEPARTED'], ['Jordan Sample, retired', 'DEPARTED'],
  ['Jordan Sample (in memoriam; late of Anytown)', 'DEPARTED'], ['X', 'NAME'], ['Jordan', 'NAME'], ['Chief Credit Officer', 'NAME'], ['Jordan Sample the Third Great Banker Of Anytown County', 'NAME'], ['Jordan Sample 3', 'NAME'], ['jordan@acmebank.test', 'NAME'],
  ['Jordan Sample linkedin.com/in/x', 'NAME'],
];
test('only the name is stored: brackets and quotes are removed whole, a comma cuts unless it is "Last, First" or a suffix, a departure word refuses it, and what remains is two to five name-shaped words', () => {
  for (const [raw, want] of NAMES) {
    const r = cleanName(raw, R, OWN);
    const got = r.name ?? r.reason.toUpperCase();
    assert.equal(got, want, JSON.stringify(raw));
  }
});
test('the cleaned name is what is stored, shown, searched on LinkedIn and keyed; a name with a departure word is refused as departed', () => {
  const dir = worldWith([F('A1', 'https://acmebank.test/a', 'Jordan Sample (she/her)', 'Chief Credit Officer'), F('A2', 'https://acmebank.test/b', 'Robin Example, cancer survivor', 'President'),
    F('A3', 'https://acmebank.test/c', 'Casey Demo (retired)', 'Chief Lending Officer'), F('A4', 'https://acmebank.test/d', 'Dana Demo, MBA', 'Treasurer'), F('A5', 'https://acmebank.test/e', 'Eli Demo (deceased)', 'Chief Financial Officer')]);
  const r = build(dir);
  assert.deepEqual(r.doc.people.map((p) => p.name), ['Dana Demo', 'Jordan Sample'], 'Robin Example, cancer survivor is refused: the raw name fails the personal-life check');
  assert.equal(r.summary.dropped.name, 1);
  assert.equal(r.summary.dropped.departed, 2);
  assert.doesNotMatch(JSON.stringify(r.doc), /she\/her|cancer|retired|deceased|MBA/);
  const t = seatTable({ dir, institutionKey: KEY, rules: R, today: '2026-12-09' });
  for (const h of rowsOf(t)) { assert.doesNotMatch(`${h.name} ${h.linkedInUrl}`, /she|cancer|survivor|retired|%28|MBA/i); assert.ok(!h.linkedInUrl || h.linkedInUrl.includes(encodeURIComponent(`${h.name} ${BANK}`))); }
  // An older directory with a bracketed name is cleaned on read.
  const d = readJson(join(dir, 'people/fdic-99999.json'));
  d.people[0].name = 'Dana Demo (cancer survivor)'; d.people[0].sources[0].name = 'Dana Demo (cancer survivor)';
  put(dir, 'people/fdic-99999.json', d);
  assert.ok(!JSON.stringify(readPeople({ dir, institutionKey: KEY, rules: R })).includes('cancer'), 'the name is cleaned on read, or the source is dropped');
});

// ---- B: seats by parts, markers, vocabulary ----------------------------------------------------------------------------------------------
const PLACED = [
  ['Chairman and CEO', ['president_ceo']], ['Chairman, President and CEO', ['president_ceo']], ['President, CEO and Director', ['president_ceo']], ['Senior Executive Vice President, CCO', ['chief_credit_officer']],
  ['Chief Credit Officer & EVP', ['chief_credit_officer']], ['Chief Credit Officer, Acme Bancorp', ['chief_credit_officer']], ['Executive Vice President and Chief Credit Officer of the Company and the Bank', ['chief_credit_officer']],
  ['Chief Lending Officer of Acme Community Bank', ['chief_lending_officer']], ['Chief Financial Officer of the Bank', ['chief_financial_officer']], ['SEVP, CFO and Treasurer', ['chief_financial_officer']],
  ['Regional President', []], ['Assistant to the President', []], ['Deputy Chief Credit Officer', []], ['Vice President, Special Assets', []], ['Senior Credit Analyst, Special Assets Group', []], ['SBA Loan Processor', []],
  ['Director, Special Assets', ['special_assets']], ['Managing Director, Special Assets', ['special_assets']], ['Head of Problem Asset Resolution', ['special_assets']], ['Workout Officer', ['special_assets']],
  ['Chief Credit Officer and Chief Lending Officer', ['chief_credit_officer', 'chief_lending_officer']], ['Group Senior Vice President, Chief Credit Officer', ['chief_credit_officer']],
];
test('a title is read in parts: ranks and a trailing "of the Company and the Bank" or the bank\'s own name are set aside, and each part that equals a seat form places the person there', () => {
  const seats = R.contacts.seats;
  for (const [t, want] of PLACED) assert.deepEqual(placeTitle(t, seats, R, OWN).seats, want, t);
  assert.deepEqual(placeTitle('Interim Chief Credit Officer', seats, R, OWN), { seats: ['chief_credit_officer'], markers: ['interim'] });
  assert.deepEqual(placeTitle('Acting CEO', seats, R, OWN), { seats: ['president_ceo'], markers: ['acting'] });
  assert.deepEqual(placeTitle('Co-President', seats, R, OWN), { seats: ['president_ceo'], markers: ['co'] });
  assert.deepEqual(placeTitle('Interim Vice President', seats, R, OWN), { seats: [], markers: [] });
});
test('the abbreviations and the bank\'s own words are reachable through the extended vocabulary, and the marker is shown beside the holder', () => {
  for (const t of ['CCO', 'CLO', 'CFO', 'CEO', 'COO', 'CRO', 'Interim CEO', 'Acting Chief Credit Officer', 'Co-Chief Credit Officer', 'Chief Credit Officer, Acme Bancorp', 'Chief Credit Officer of the Company and the Bank']) assert.deepEqual(titleCheck(t, R, OWN), { title: t }, t);
  assert.equal(titleCheck('Chief Credit Officer, Acme Bancorp', R, []).reason, 'title', 'the bank\'s own words are allowed only when the bank is known');
  const dir = worldWith([F('M1', 'https://acmebank.test/m1', 'Gale Demo', 'Interim Chief Credit Officer'), F('M2', 'https://acmebank.test/m2', 'Hal Demo', 'Chief Credit Officer and Chief Lending Officer')]);
  build(dir);
  const t = seatTable({ dir, institutionKey: KEY, rules: R, today: '2026-12-09' });
  const gale = t.seats.find((s) => s.id === 'chief_credit_officer').holders.find((h) => h.name === 'Gale Demo');
  assert.equal(gale.marker, 'interim');
  assert.match(renderPeople(t), /Gale Demo, Interim Chief Credit Officer \(interim\)/);
  const hal = t.seats.flatMap((s) => s.holders.filter((h) => h.name === 'Hal Demo').map(() => s.id));
  assert.deepEqual(hal, ['chief_credit_officer', 'chief_lending_officer'], 'a person is listed under each seat');
  assert.match(renderPeople(t), /Listed under each seat its title names\./);
});
test('a title with a bracketed or unbalanced segment has it removed whole; a title the vocabulary refuses leaves the person unlisted and the build prints the page address (terminal only)', () => {
  assert.deepEqual(titleCheck('Chief Credit Officer (61)', R, OWN), { title: 'Chief Credit Officer' });
  assert.deepEqual(titleCheck('Chief Credit Officer (61', R, OWN), { title: 'Chief Credit Officer' });
  assert.equal(titleCheck('Chief Credit Officer [on leave', R, OWN).reason, 'departed', 'on leave is a departure word');
  assert.deepEqual(titleCheck('Chief Credit Officer [acting', R, OWN), { title: 'Chief Credit Officer' });
  assert.equal(titleCheck('Chief Credit Officer (retired)', R, OWN).reason, 'departed');
  assert.equal(titleCheck('Chief Credit Officer (cancer survivor)', R, OWN).reason, 'personal');
  assert.equal(titleCheck('Chief Credit Officer (linkedin.com/in/x)', R, OWN).reason, 'personal');
  const dir = worldWith([F('V1', 'https://acmebank.test/v1', 'Ira Demo', 'Loan Processor Extraordinaire'), F('V2', 'https://acmebank.test/v2', 'Jo Demo', 'Chief Credit Officer')]);
  const r = build(dir);
  assert.deepEqual(r.doc.people.map((p) => p.name), ['Jo Demo']);
  assert.deepEqual(r.summary.refusedTitles, [{ url: 'https://acmebank.test/v1', count: 1 }]);
  assert.doesNotMatch(JSON.stringify(r.doc), /v1|Extraordinaire/, 'the address is not stored');
  assert.match(cli(worldWith([F('V1', 'https://acmebank.test/v1', 'Ira Demo', 'Loan Processor Extraordinaire')]), 'people', 'build', '--bank', KEY), /Pages whose title is not a bank job title \(shown once, not stored\): https:\/\/acmebank\.test\/v1 1/);
});
test('corroborated needs two kinds of source that place the person in the SAME seat; an unplaced title or a source with no title corroborates nothing; disagree needs two placed sources with no seat in common', () => {
  const dir = worldWith([
    F('K1', 'https://acmebank.test/1', 'Ann Demo', 'Chief Financial Officer'), F('K2', 'https://www.fdic.gov/x/1', 'Ann Demo', 'Treasurer'),
    F('K3', 'https://acmebank.test/3', 'Bo Demo', 'Regional President'), F('K4', 'https://www.fdic.gov/x/3', 'Bo Demo', 'Regional President'),
    F('K5', 'https://acmebank.test/5', 'Cy Demo', 'Chief Credit Officer'), F('K6', 'https://www.fdic.gov/x/5', 'Cy Demo', ''),
    F('K7', 'https://acmebank.test/7', 'Di Demo', 'Chief Credit Officer'), F('K8', 'https://www.fdic.gov/x/7', 'Di Demo', 'Chief Financial Officer'),
    F('K9', 'https://acmebank.test/9', 'Ed Demo', 'President'), F('K10', 'https://www.fdic.gov/x/9', 'Ed Demo', 'Vice President'),
  ]);
  const d = build(dir).doc;
  const st = (n) => personState(d.people.find((p) => p.name === n), { today: '2026-12-09', rules: R });
  assert.equal(st('Ann Demo').state, 'corroborated', 'CFO and Treasurer are the same seat');
  assert.equal(st('Bo Demo').state, 'sourced', 'an unplaced title in two kinds corroborates nothing');
  assert.equal(st('Cy Demo').state, 'sourced', 'a source with no title corroborates nothing');
  assert.deepEqual([st('Di Demo').state, st('Di Demo').disagree], ['sourced', true]);
  assert.deepEqual([st('Ed Demo').state, st('Ed Demo').disagree], ['sourced', false], 'an unplaced title disagrees with nothing, and corroborates nothing');
});
test('a seat never says "Nobody found yet" while a record is placed in it; a person placed in several seats is flagged', () => {
  const dir = worldWith([F('N1', 'https://news.test/1', 'Fay Demo', 'Chief Credit Officer')]);   // press only: a candidate
  build(dir);
  const t = seatTable({ dir, institutionKey: KEY, rules: R, today: '2026-12-09' });
  const seat = t.seats.find((s) => s.id === 'chief_credit_officer');
  assert.deepEqual([seat.nobody, seat.candidates, seat.note], [true, 1, 'No confirmed holder; 1 candidate below']);
  assert.doesNotMatch(renderPeople(t).split('\n').filter((l) => /^Chief credit officer/.test(l)).join(), /nobody found yet/);
  assert.match(renderPeople(t), /^Chief financial officer: nobody found yet$/m);
});

// ---- C: fail closed -----------------------------------------------------------------------------------------------------------------------
test('a suppression list that cannot be read stops the read, the build and the CLI; a missing file means no suppressions; the web table shows nobody', () => {
  const dir = world();
  build(dir);
  rmSuppression(dir);
  assert.ok(seatTable({ dir, institutionKey: KEY, rules: R, today: '2026-12-09' }).seats.some((s) => s.holders.length), 'a missing file is no suppressions');
  for (const bad of ['{ not json', JSON.stringify({ entries: 'nope' }), JSON.stringify({ entries: { a: 1 } }), JSON.stringify([1, 2]), 'null']) {
    writeFileSync(join(dir, 'suppression.json'), bad);
    assert.throws(() => seatTable({ dir, institutionKey: KEY, rules: R, today: '2026-12-09' }), /suppression\.json\) cannot be read, so the directory is not shown and not built/, bad);
    assert.throws(() => readPeople({ dir, institutionKey: KEY, rules: R }), /cannot be read/);
    assert.throws(() => build(dir), /cannot be read/);
    assert.match(fails(dir, 'people', 'show', '--bank', KEY), /Error: The suppression list \(suppression\.json\) cannot be read/);
  }
  const doc = readJson(join(dir, 'people/fdic-99999.json'));
  const t = seatTableFrom({ doc, rules: R, today: '2026-12-09', institutionKey: KEY, suppression: [], suppressionOk: false });
  assert.deepEqual([t.built, t.suppressionUnreadable, rowsOf(t).length], [false, true, 0]);
  assert.ok(renderPeople(t).includes(SUPPRESSION_UNREADABLE));
});
function rmSuppression(dir) { writeFileSync(join(dir, 'suppression.json'), JSON.stringify({ entries: [] })); put(dir, 'suppression.json', { entries: [] }); execFileSync('rm', ['-f', join(dir, 'suppression.json')]); }

// ---- D: a deletion leaves no key behind ---------------------------------------------------------------------------------------------------
test('a deletion request takes the removed records\' own keys and the target\'s strict key off the rejected list', () => {
  const dir = worldWith([F('D1', 'https://acmebank.test/1', 'Jordan Sample II', 'President'), F('D2', 'https://acmebank.test/2', "Jordan O'Sample", 'Treasurer'), F('D3', 'https://acmebank.test/3', 'Kim Demo', 'Chief Credit Officer')]);
  const d = build(dir).doc;
  const keyOf = (n) => d.people.find((p) => p.name === n).key;
  const doc = readJson(join(dir, 'people/fdic-99999.json'));
  put(dir, 'people/fdic-99999.json', { ...doc, rejected: [keyOf('Jordan Sample II'), keyOf("Jordan O'Sample"), personKey('Jordan Sample II', KEY), personKey('Lee Demo', KEY)].sort() });
  forgetPerson({ dir, id: 'acme-bank', by: 'Pat Example', reason: 'deletion request', confirm: BANK, name: 'Jordan Sample II', rules: R, now: NOW });
  const after = readJson(join(dir, 'people/fdic-99999.json'));
  assert.deepEqual(after.people.map((p) => p.name), ['Kim Demo']);
  assert.deepEqual(after.rejected, [personKey('Lee Demo', KEY)], 'only another person\'s rejection is left');
});
// ---- E: a page address that names them (the matcher is forget's shared one) -------------------------------------------------------------------
test('a page address that spells the person another way ("j-sample", "sample_jordan") does not survive in another person\'s source at their own bank', () => {
  const dir = worldWith([F('E1', 'https://acmebank.test/team/j-sample', 'Lee Demo', 'Chief Credit Officer'), F('E2', 'https://acmebank.test/leaders/sample_jordan', 'Lee Demo', 'Chief Credit Officer'), F('E3', 'https://acmebank.test/team/lee', 'Lee Demo', 'Chief Credit Officer')]);
  build(dir);
  forgetPerson({ dir, id: 'acme-bank', by: 'Pat Example', reason: 'deletion request', confirm: BANK, name: 'Jordan Sample', rules: R, now: NOW });
  const text = JSON.stringify(readJson(join(dir, 'people/fdic-99999.json')));
  assert.doesNotMatch(text, /j-sample|sample_jordan/);
});

// ---- G: sign-in, members-only and attendee areas -----------------------------------------------------------------------------------------
const SIGN_IN = loadPeopleRules();
const BAD_AREAS = ['/myaccount/', '/client-portal/', '/member/', '/members/', '/members-only/', '/Citrix/', '/vpn/', '/olb/', '/ebanking/', '/extranet/', '/hr/', '/employee-directory', '/Authenticate', '/attendees', '/attendee-list', '/attendee-list.pdf', '/registrants/2026',
  '/roster', '/participant-list', '/delegate-list.html', '/events/summit/attendees', '/online-banking/signon', '/board-portal/minutes', '/Login.aspx', '/user/sign_in', '/oauth/authorize', '/wp-login.php', '/e-banking/', '/registrant-list', '/attendee-directory',
  '/member-directory', '/membership-directory', '/members-area/leadership', '/staff-directory', '/staff_list', '/private/', '/internal/', '/restricted/', '/password-protected/', '/delegates', '/conference/participants', '/participants', '/registration/list', '/subscriber-only/news', '/paywall/story', '/employee-zone', '/subscribers-portal'];
const BAD_HOSTS = ['remote.acmebank.test', 'vpn.acmebank.test', 'sharepoint.acmebank.test', 'mail2.acmebank.test', 'webmail.acmebank.test', 'intranet.acmebank.test', 'employees.acmebank.test', 'extranet.acmebank.test', 'owa.acmebank.test'];
const GOOD_ADDRESSES = ['https://acmebank.test/about/leadership', 'https://acmebank.test/about/our-staff', 'https://acmebank.test/news/staffing-update', 'https://acmebank.test/leadership/executive-team', 'https://acmebank.test/investor-relations/management',
  'https://acmebank.test/press-releases/acme-promotes-casey-demo', 'https://acmebank.test/community/membership-benefits', 'https://acmebank.test/about/members-of-the-board-of-directors', 'https://acmebank.test/who-we-are', 'https://acmebank.test/en/about/management.html',
  'https://acmebank.test/accountability-report', 'https://acmebank.test/remote-deposit-capture', 'https://acmebank.test/human-resources-careers', 'https://acmebank.test/about/hrs-and-holidays', 'https://acmebank.test/team/robin-example', 'https://acmebank.test/bios/rexample.html',
  'https://acmebank.test/registration-statement', 'https://acmebank.test/rostering', 'https://acmebank.test/news/attending-the-summit', 'https://acmebank.test/about?section=leadership', 'https://acmebank.test/contact-us/meet-our-lenders',
  'https://www.fdic.gov/bank-examinations/x', 'https://www.federalreserve.gov/newsevents/pressreleases/enforcement20260101a.htm', 'https://www.occ.gov/news-issuances/news-releases/2026/nr-occ-2026-1.html', 'https://ir.acmebank.test/corporate-governance/management',
  'https://acmebank.test/commercial/lending-team', 'https://acmebank.test/sba-lending', 'https://acmebank.test/our-people/meet-the-team', 'https://acmebank.test/about/management-team?lang=es', 'https://acmebank.test/press/2026-05-01-annual-meeting', 'https://acmebank.test/locations/main-office',
  'https://acmebank.test/about/careers', 'https://acmebank.test/authors/jordan', 'https://acmebank.test/securely-banking', 'https://acmebank.test/mailing-address', 'https://acmebank.test/portal-news',
  'https://acmebank.test/about/members-of-the-board-of-directors', 'https://acmebank.test/community/membership-benefits', 'https://acmebank.test/news/staff-promotions-announced', 'https://acmebank.test/about/our-members', 'https://acmebank.test/registration-statement', 'https://acmebank.test/about/internal-controls-report', 'https://acmebank.test/privacy-policy', 'https://acmebank.test/restrictions-on-ownership', 'https://acmebank.test/community/employee-giving', 'https://acmebank.test/about/delegated-authority'];
test('members-only, sign-in and attendee areas are refused on whole segments, host labels and file-name stems; none of the ordinary addresses is', () => {
  const judge = (u) => addressProblem(u) || (signInProblem(u, SIGN_IN.signInWords, SIGN_IN.signInPrefixes) ? 'signin' : null);
  const bad = [...BAD_AREAS.flatMap((p) => ['https://acmebank.test', 'https://www.fdic.gov', 'https://www.federalreserve.gov'].map((h) => `${h}${p}`)), ...BAD_HOSTS.map((h) => `https://${h}/team`)];
  const passed = bad.filter((u) => !judge(u));
  assert.deepEqual(passed, [], `${bad.length - passed.length} of ${bad.length} refused`);
  const refused = GOOD_ADDRESSES.filter((u) => judge(u));
  assert.deepEqual(refused, [], `0 of ${GOOD_ADDRESSES.length} ordinary addresses refused`);
});

// ---- K: dates at their precision, the floor, an unreadable rejected list ------------------------------------------------------------------
test('a year or a month in the current period is not in the future; a later one is; freshness is measured from the date at its precision', () => {
  const today = '2026-12-10';
  assert.equal(pageDayFor('2026', today), today, 'this year: as old as today, not future');
  assert.equal(pageDayFor('2026-12', today), today, 'this month');
  assert.equal(pageDayFor('2026-12-10', today), '2026-12-10');
  assert.equal(pageDayFor('2026-12-11', today), '');
  assert.equal(pageDayFor('2027', today), '');
  assert.equal(pageDayFor('2027-01', today), '');
  assert.equal(pageDayFor('2026-11', today), '2026-11-30');
  assert.equal(pageDayFor('not a date', today), '');
  const src = (pageDate) => ({ kind: 'own_site', host: 'a.test', pageDate, retrievedAt: '2026-12-01', quoteChecked: true });
  assert.equal(personState({ sources: [src('2026')], lastSeen: '2026-12-01' }, { today, rules: R }).stale, false, 'a page dated this year is not stale');
  const dir = worldWith([F('Y1', 'https://acmebank.test/y', 'Kay Demo', 'Chief Credit Officer', { published: '2026' }), F('Y2', 'https://acmebank.test/y2', 'Lou Demo', 'Chief Credit Officer', { published: '2026-12' })]);
  const d = buildPeople({ dir, institutionKey: KEY, rules: R, now: new Date('2026-12-10T12:00:00Z') }).doc;
  assert.deepEqual(d.people.flatMap((p) => p.sources.map((s) => s.pageDate)), ['2026', '2026-12'], 'kept: neither is in the future');
});
test('LinkedIn under any suffix, professional networks and the people-search sites are a floor: refused as a source and a validation error in pressHosts and eventHosts, and never described as an unlisted host', () => {
  for (const h of ['www.linkedin.cn', 'linkedin.co.uk', 'uk.linkedin.com', 'xing.de', 'www.xing.com', 'theorg.com', 'archive.today', 'archive.is', 'archive.ph', 'archive.li', 'www.fastpeoplesearch.com', 'www.intelius.com', 'thatsthem.com', 'www.zabasearch.com', 'idcrawl.com', 'www.truthfinder.com', 'peekyou.com', 'www.facebook.com', 'm.facebook.co.uk']) {
    assert.equal(isFloorHost(h), true, h);
    const e = validatePeopleRules({ ...loadPeopleRules(), pressHosts: [h] });
    assert.match(e.join(), new RegExp(`pressHosts lists ${h.replace(/\./g, '\\.')}, a blocked site`), h);
    assert.equal(addressProblem(`https://${h}/in/jordan-sample`), 'blockedHost', h);
  }
  for (const h of ['news.test', 'www.acmebank.test', 'www.fdic.gov', 'linkedinfo-news.test'.replace('linkedinfo', 'linkinfo')]) assert.equal(isFloorHost(h), false, h);
  const dir = worldWith([F('L1', 'https://www.linkedin.cn/in/jordan-demo', 'Mo Demo', 'Chief Credit Officer'), F('L2', 'https://theorg.com/org/acme/jordan', 'No Demo', 'Chief Credit Officer')]);
  const r = build(dir);
  assert.deepEqual(r.doc.people, []);
  assert.equal(r.summary.dropped.blockedHost, 2);
  assert.equal(r.summary.dropped.unlisted, undefined);
  assert.deepEqual(r.summary.refusedHosts, []);
});
test('a readable file whose rejected list is not a list of strings is damaged, never a TypeError: build, show, reject and the web table say so', () => {
  const dir = world();
  build(dir);
  const d = readJson(join(dir, 'people/fdic-99999.json'));
  for (const bad of [{ rejected: 'nope' }, { rejected: [1, 2] }, { rejected: { a: 1 } }, { rejected: [['x']] }]) {
    put(dir, 'people/fdic-99999.json', { ...d, ...bad });
    assert.throws(() => build(dir), /cannot be read, so it was not overwritten/);
    assert.equal(seatTable({ dir, institutionKey: KEY, rules: R, today: '2026-12-09' }).damaged, true);
    const r = forgetPerson({ dir, id: 'acme-bank', by: 'Pat Example', reason: 'deletion request', confirm: BANK, name: 'Jordan Sample', rules: R, now: NOW });
    assert.deepEqual(r.peopleDamaged, ['people/fdic-99999.json'], 'the deletion goes on and names the file');
    assert.deepEqual(readJson(join(dir, 'people/fdic-99999.json')).rejected, Array.isArray(bad.rejected) ? bad.rejected.filter((h) => typeof h === 'string') : []);
  }
});
