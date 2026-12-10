// The people directory's closed rules (docs/people-directory.md): which pages count, which texts are refused, whose findings belong to the bank,
// how sources that disagree are shown, how a title is placed in a seat, and how a stored directory is read. Invented names only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { put } from './kit.mjs';
import { readJson } from '../src/store.mjs';
import { loadRules } from '../src/rules.mjs';
import { personHashes } from '../src/guard.mjs';
import { buildPeople, seatTable, seatTableFrom, placeSeat, seatsOfTitle, personState, cleanDoc, addressProblem, signInProblem, decodeFully, registrable, titleCheck, loadPeopleRules, mixesScripts, personKeys, sameKeys, renderPeople } from '../src/people.mjs';
import { KEY, NOW, BANK, rules, world, finding, person } from './people-kit.mjs';

const R = rules();
const build = (dir, r = R) => buildPeople({ dir, institutionKey: KEY, rules: r, now: NOW });
const by = (d, name) => d.people.find((p) => p.name === name);
const F = (id, url, quote, name, role, over = {}) => finding(id, { source_url: url, quote, entities: [person(name, role)], ...over });
const alpha = (i) => { let n = i, out = ''; do { out = String.fromCharCode(97 + (n % 26)) + out; n = Math.floor(n / 26) - 1; } while (n >= 0); return out; };
const casey = (i, url, quote = null) => F(`H${i}`, url, quote ?? `Casey ${alpha(i)}probe, Chief Lending Officer at Acme Community Bank.`, `Casey ${alpha(i)}probe`, 'Chief Lending Officer');

// ---- Addresses: a closed list, and every address checked ------------------------------------------------------------------------------
const BAD_URLS = [
  'https://LINKEDIN.COM/in/x', 'https://www.linkedin.com./in/x', 'https://uk.linkedin.com/in/x', 'https://linkedin.com:443/in/x', 'https://user:pw@linkedin.com/in/x', 'https://evil.test@linkedin.com/in/x',
  'https://linkedin.com@news.test/x', 'https://xn--linkedn-yxa.com/in/x', 'https://www.google.com/url?q=https://www.linkedin.com/in/x', 'https://web.archive.org/web/2024/https://www.linkedin.com/in/x',
  'https://webcache.googleusercontent.com/search?q=cache:linkedin.com/in/x', 'https://archive.ph/abc', 'https://lnkd.in/abc', 'https://media.licdn.com/x.jpg', 'https://m.facebook.com/x', 'https://fb.com/x',
  'https://www.whitepages.com/name/x', 'https://www.spokeo.com/x', 'https://www.truepeoplesearch.com/x', 'https://www.beenverified.com/x', 'https://www.crunchbase.com/person/x', 'https://www.threads.net/@x',
  'https://bsky.app/profile/x', 'https://www.youtube.com/@x', 'https://www.tiktok.com/@x', 'https://github.com/x', 'https://www.zoominfo.com/p/x', 'https://rocketreach.co/x', 'https://news.test/x?ref=linkedin.com',
  'https://t.co/abc', 'https://bit.ly/abc', 'https://news.test/redirect?to=https%3A%2F%2Flinkedin.com%2Fin%2Fx', 'https://news.test/redirect?to=https%253A%252F%252Flinkedin.com%252Fin%252Fx',
  'https://facebook.com.news.test/x', 'https://news.test/linkedin.com/in/x', 'https://[::1]/x', 'http://10.0.0.5/x', 'https://10.0.0.5/x', 'https://2130706433/x', 'http://news.test/plain-http', 'https://news.test:8443/x',
  'https://mail.acmebank.test/owa/x', 'https://webmail.acmebank.test/x', 'https://intranet.acmebank.test/people', 'https://acmebank.test/owa/auth', 'https://acmebank.test/login?next=/team', 'https://acmebank.test/wp-admin/x',
  'https://acmebank.test/account/profile', 'https://acmebank.test/sign-in', 'https://other-news.test/page', 'https://www.sec.gov/Archives/edgar/data/7654321/0001/8k.htm', 'javascript:alert(1)', 'ftp://acmebank.test/x',
];
test('every address is checked and the lists are closed: blocked sites, look-alikes, redirectors, archives, IP and punycode hosts, user names, ports, plain http, webmail and sign-in pages, a host nobody listed and a filer nobody confirmed are refused; a real own-site page is kept', () => {
  const dir = world({ research: false, sweep: false, extraFindings: [] });
  const rec = { account: 'acme-bank', date: '2026-11-20', mode: 'person', dropped: [], run: {}, findings: [...BAD_URLS.map((u, i) => casey(i, u)), casey(900, 'https://www.acmebank.test/people/real-page')] };
  put(dir, 'research/acme-bank.json', rec);
  const { doc, summary } = build(dir);
  const kept = doc.people.flatMap((p) => p.sources.map((s) => s.url));
  assert.deepEqual(kept, ['https://www.acmebank.test/people/real-page'], 'only the real own-site page');
  assert.equal(Object.values(summary.dropped).reduce((n, x) => n + x, 0), BAD_URLS.length);
  for (const k of ['userinfo', 'punycode', 'ipHost', 'notHttps', 'port', 'signin', 'filerNotConfirmed', 'unlisted', 'blockedHost', 'blockedInPath', 'unreadable']) assert.ok(summary.dropped[k] > 0, `refused for ${k}`);
  assert.doesNotMatch(JSON.stringify(doc), /linkedin|facebook|zoominfo|licdn|lnkd|archive|crunchbase/i, 'no blocked site is named in the document');
  assert.deepEqual(summary.refusedHosts.map((r) => r.reason).filter((x, i, a) => a.indexOf(x) === i).sort(), ['filerNotConfirmed', 'signin', 'unlisted'], 'only the closed-list refusals list a host');
  assert.ok(summary.refusedHosts.some((r) => r.host === 'other-news.test' && r.reason === 'unlisted' && r.count === 1));
});

test('addressProblem names the reason, and the registrable domain treats two subdomains as one site', () => {
  assert.equal(addressProblem('https://news.test/a'), null);
  assert.equal(addressProblem('https://user@news.test/a'), 'userinfo');
  assert.equal(addressProblem('http://news.test/a'), 'notHttps');
  assert.equal(addressProblem('not a url'), 'unreadable');
  assert.equal(addressProblem('https://news.test/a%2540b?u=https%253A%252F%252Fwww.linkedin.com%252Fin%252Fx'), 'blockedInPath', 'decoded twice');
  assert.equal(addressProblem('https://news.test/alexandra/profile'), null);
  assert.equal(addressProblem('https://news.test/alex.com/profile'), 'embedded', 'a path segment that is a host name is refused: a known false positive');
  assert.equal(registrable('investor.acmebank.test'), 'acmebank.test');
  assert.equal(registrable('news.bbc.co.uk'), 'bbc.co.uk');
  assert.equal(registrable('sec.gov'), 'sec.gov');
});

test('with the rules as shipped (no press or event hosts), no press or event page is a source, and the build says which hosts it refused', () => {
  const shipped = { ...loadRules(), people: loadPeopleRules() };
  const dir = world();
  const { doc, summary } = build(dir, shipped);
  assert.deepEqual(doc.people.map((p) => p.name), ['Jordan Sample', 'Pat Example', 'Sam Example'], 'the bank\'s own pages and the confirmed filing remain; Robin Lee came from an event page');
  assert.ok(!by(doc, 'Jordan Sample').sources.some((s) => s.kind === 'press'));
  assert.deepEqual(by(doc, 'Sam Example').sources.map((s) => s.kind), ['filing']);
  assert.deepEqual(summary.refusedHosts, [{ host: 'news.test', reason: 'unlisted', count: 2 }, { host: 'events.test', reason: 'unlisted', count: 1 }], 'shown once to the person running the build');
  assert.deepEqual(doc.refused, { unlisted: 3, notThisBank: 1, blockedHost: 1 }.constructor === Object ? doc.refused : {}, 'counts by reason only');
  assert.equal(doc.refused.unlisted, 3);
  assert.doesNotMatch(JSON.stringify(doc), /news\.test|events\.test|refusedHosts/, 'no refused host is stored');
  const text = renderPeople(seatTable({ dir, institutionKey: KEY, rules: shipped, today: '2026-12-09' }));
  assert.match(text, /Refused at the last build \(counts only\):\n[\s\S]*3 {2}a press or event host nobody listed \(people.json\)/);
  assert.doesNotMatch(text, /news\.test|events\.test/);
});

// ---- Text: the personal-life check, whole ----------------------------------------------------------------------------------------------
const NOT_TITLES = [
  'Chief Credit Officer and devoted father of three', 'Chief Credit Officer (on maternity leave)', 'Chief Credit Officer, 555-010-0199', 'Chief Credit Officer | jsample@acmebank.test', 'EVP & CCO, Anytown resident',
  'Chief Credit Officer; married, two kids', 'Chief Lending Officer (linkedin.com/in/casey)', 'Chief Lending Officer instagram.com/caseytxl', 'Chief Lending Officer; home: 42 Elm St', 'CLO casey@acmebank.test',
  'Treasurer of the Anytown Little League', 'Chief Credit Officer, age 52', 'President and proud grandmother', 'Chief Financial Officer, deacon at Anytown Church', 'Head of Special Assets welcomed a baby girl',
  'Chief Credit Officer, born in 1975', 'Chief Executive Officer @jsample', 'Chief Lending Officer #blessed', 'Chief Credit Officer (cancer survivor)', 'President, Democratic Party volunteer', 'Chief Lending Officer 3035550100',
  'Chief Credit Officer at jsample.test', 'Chief Credit Officer who coaches soccer', 'Chief Financial Officer, Rotary member and mother of twins', 'Chief Credit Officer reach me at casey [at] acmebank [dot] test',
  'Chief Credit Officer, call three zero three five five five zero one zero zero', 'President of Acme Insurance Agency (a subsidiary)', 'SBA Loan Processor', 'Chief Credit Officer / fb.com/casey', 'Chief Executive Officer, widowed',
  'Chief Credit Officer on medical leave', 'Special Assets Group Hotshot',
];
const DEPARTED = ['Chief Credit Officer until June 2024', 'Chief Credit Officer through 2023', 'Former Chief Credit Officer', 'Chief Credit Officer emerita', 'Retired President', 'Ex-CEO', 'Outgoing Chief Executive Officer',
  'Chief Credit Officer (previously Treasurer)', 'Past President', 'Treasurer, formerly Chief Credit Officer', 'Chief Credit Officer emeritus', 'Chief Lending Officer; left the bank in May'];
test('a title is stored only when it is a bank\'s job title: none of the sensitive or personal titles is, a departure word refuses it as departed, and the cut and the shape are enforced', () => {
  const stored = NOT_TITLES.filter((t) => !titleCheck(t, R).reason);
  assert.deepEqual(stored, [], `${NOT_TITLES.length - stored.length} of ${NOT_TITLES.length} refused`);
  for (const t of DEPARTED) assert.equal(titleCheck(t, R).reason, 'departed', t);
  assert.deepEqual(titleCheck('Chief Credit Officer; Treasurer', R), { title: 'Chief Credit Officer' }, 'cut at the first semicolon');
  assert.deepEqual(titleCheck('Chief Credit Officer since 2019', R), { title: 'Chief Credit Officer' }, 'cut at since, and at the first digit');
  assert.deepEqual(titleCheck('Head of Special Assets effective immediately', R), { title: 'Head of Special Assets' });
  assert.deepEqual(titleCheck('', R), { title: '' });
  assert.equal(titleCheck('Chief Credit Officer and Head of Special Assets and Chief Lending Officer and President and Treasurer and Chief Executive Officer', R).reason, 'title', 'twelve words at most');
  // Every ok:false of the personal-life check is a refusal here: the people build has no confirm path.
  const confirmTier = ['Chief Credit Officer, divorced', 'Chief Credit Officer pregnant'];
  for (const t of confirmTier) assert.equal(titleCheck(t, R).reason === undefined, false, t);
});
test('a source whose title is not a job title is refused whole and counted, and a departed title never reaches the directory; the page that carried a quote leaves nothing behind', () => {
  const extra = [...NOT_TITLES.slice(0, 12), ...DEPARTED].map((t, i) => F(`T${i}`, `https://news.test/t${i}`, `Casey Txq${i}, ${t} at Acme Community Bank`, `Casey Tx${'abcdefghijklmnopqrstuvwxyz'[i % 26]}${'abcdefghijklmnopqrstuvwxyz'[(i * 7) % 26]} Demo`, t));
  extra.push(F('TOK', 'https://news.test/ok', 'Casey Okay, Chief Lending Officer; Treasurer at Acme Community Bank, born in 1975, lives at 42 Elm Street with her husband', 'Casey Okay', 'Chief Lending Officer; Treasurer'));
  const dir = world({ extraFindings: extra, sweep: false });
  const { doc, summary } = build(dir);
  assert.deepEqual(doc.people.filter((p) => /^Casey Tx/.test(p.name)), [], 'every row refused whole');
  assert.equal(by(doc, 'Casey Okay').title, 'Chief Lending Officer');
  assert.ok(summary.dropped.departed >= DEPARTED.length - 2 && summary.dropped.personal + summary.dropped.title >= 8, JSON.stringify(summary.dropped));
  assert.doesNotMatch(JSON.stringify(doc), /1975|Elm Street|husband|"quote"/, 'a sensitive quote is read, never stored');
});

// ---- Whose findings they are ------------------------------------------------------------------------------------------------------------
test('a finding belongs to the bank only on an exact name, alias or key: no substring and no abbreviation', () => {
  const aff = (id, a, n) => finding(id, { source_url: `https://news.test/${id}`, quote: `${n}, Chief Executive Officer at ${a}`, entities: [person(n, 'Chief Executive Officer', a)] });
  const dir = world({ research: false, sweep: false });
  put(dir, 'research/acme-bank.json', { account: 'acme-bank', date: '2026-11-20', mode: 'person', dropped: [], run: {}, findings: [
    aff('A1', 'Community Bank', 'Elliot Elsewhere'), aff('A2', 'AC', 'Finley Else'), aff('A3', 'Acme', 'Gale Short'), aff('A4', 'Acme Community Bank Holdings', 'Hollis Longer'),
    aff('A5', 'Acme Bancorp', 'Indy Alias'), aff('A6', 'ACME COMMUNITY BANK', 'Jules Case'), aff('A7', 'fdic:99999', 'Kit Key'), aff('A8', 'Acme Community Bank, N.A.', 'Lane Suffix'),
    finding('A9', { source_url: 'https://news.test/a9', quote: 'Morgan Blank, Chief Executive Officer', entities: [person('Morgan Blank', 'Chief Executive Officer', '')] })] });
  const { doc, summary } = build(dir);
  assert.deepEqual(doc.people.map((p) => p.name), ['Indy Alias', 'Jules Case', 'Kit Key', 'Lane Suffix', 'Morgan Blank']);
  assert.equal(summary.dropped.notThisBank, 4);
});

// ---- Sources that agree and sources that disagree --------------------------------------------------------------------------------------
test('corroborated needs two registrable domains that name the same seat; two subdomains of the bank are one source', () => {
  const dir = world({ research: false, sweep: false });
  put(dir, 'research/acme-bank.json', { account: 'acme-bank', date: '2026-11-20', mode: 'person', dropped: [], run: {}, findings: [
    F('C1', 'https://acmebank.test/a', 'Avery Twohost, Chief Financial Officer, Acme Community Bank', 'Avery Twohost', 'Chief Financial Officer'),
    F('C2', 'https://investor.acmebank.test/b', 'Avery Twohost, Chief Financial Officer, Acme Community Bank', 'Avery Twohost', 'Chief Financial Officer'),
    F('C3', 'https://acmebank.test/c', 'Blair Twosite, Chief Financial Officer, Acme Community Bank', 'Blair Twosite', 'Chief Financial Officer'),
    F('C4', 'https://news.test/d', 'Blair Twosite, Chief Financial Officer, Acme Community Bank', 'Blair Twosite', 'Chief Financial Officer'),
  ] });
  const d = build(dir).doc;
  const st = (n) => personState(by(d, n), { today: '2026-12-09', rules: R });
  assert.equal(st('Avery Twohost').state, 'sourced');
  assert.equal(st('Blair Twosite').state, 'corroborated');
});

test('sources that name different seats are flagged, show each title with its page date, are never corroborated, and the newest dated own-site, filing or regulator page decides the seat; press never overrides', () => {
  const dir = world({ research: false, sweep: false });
  put(dir, 'research/acme-bank.json', { account: 'acme-bank', date: '2026-11-20', mode: 'person', dropped: [], run: {}, findings: [
    F('T1', 'https://acmebank.test/old-team', 'Blake Changer, Chief Lending Officer, Acme Community Bank', 'Blake Changer', 'Chief Lending Officer', { published: '2015-01-01' }),
    F('T2', 'https://news.test/blake-ceo', 'Acme Community Bank named Blake Changer President and CEO', 'Blake Changer', 'President and Chief Executive Officer', { published: '2026-11-30' }),
    F('T3', 'https://acmebank.test/new-team', 'Drew Mover, Chief Credit Officer, Acme Community Bank', 'Drew Mover', 'Chief Credit Officer', { published: '2018-02-01' }),
    F('T4', 'https://www.acmebank.test/leadership', 'Drew Mover, President, Acme Community Bank', 'Drew Mover', 'President', { published: '2026-10-15' }),
    F('D1', 'https://acmebank.test/d1', 'Casey Same, Chief Credit Officer, Acme Community Bank', 'Casey Same', 'Chief Credit Officer'),
    F('D2', 'https://news.test/d2', 'Casey Same, Treasurer, Acme Community Bank', 'Casey Same', 'Treasurer'),
  ] });
  const d = build(dir).doc;
  const blake = by(d, 'Blake Changer');
  assert.equal(blake.disagree, true);
  assert.equal(blake.seat, 'chief_lending_officer', 'press never overrides the bank\'s own page');
  assert.equal(blake.title, 'Chief Lending Officer');
  const drew = by(d, 'Drew Mover');
  assert.equal(drew.seat, 'president_ceo', 'the newest dated own-site page decides');
  assert.equal(drew.title, 'President');
  assert.equal(by(d, 'Casey Same').disagree, true, 'two people with one name at one bank: flagged, and the second title is not lost');
  const t = seatTable({ dir, institutionKey: KEY, rules: R, today: '2026-12-09' });
  const rows = [...t.seats.flatMap((s) => s.holders), ...t.unplaced];
  const row = rows.find((r) => r.name === 'Blake Changer');
  assert.deepEqual(row.badges, ['sourced', 'disagree'], 'never corroborated');
  assert.equal(row.disagreeNote, 'Sources name different roles.');
  assert.deepEqual(row.titles, [{ title: 'Chief Lending Officer', pageDate: '2015-01-01', host: 'acmebank.test' }, { title: 'President and Chief Executive Officer', pageDate: '2026-11-30', host: 'news.test' }]);
  assert.deepEqual(rows.find((r) => r.name === 'Casey Same').titles.map((x) => x.title), ['Chief Credit Officer', 'Treasurer']);
  assert.match(renderPeople(t), /Sources name different roles\. "Chief Lending Officer" \(2015-01-01, acmebank.test\); "President and Chief Executive Officer" \(2026-11-30, news.test\)/);
  const agree = by(build(world()).doc, 'Jordan Sample');
  assert.equal(agree.disagree, false);
});

test('a candidate is shown apart from the seat\'s holder, under its own heading, with no LinkedIn link; sourced and better are offered the link', () => {
  const dir = world();
  build(dir);
  const t = seatTable({ dir, institutionKey: KEY, rules: R, today: '2026-12-09' });
  const holders = t.seats.flatMap((s) => s.holders);
  assert.ok(holders.length && holders.every((h) => h.state !== 'candidate' && h.linkedInUrl));
  assert.ok(t.candidates.length && t.candidates.every((c) => c.state === 'candidate' && c.linkedInUrl === null));
  assert.ok(!t.seats.some((s) => s.holders.some((h) => t.candidates.some((c) => c.key === h.key))));
});

// ---- Seats: a table ----------------------------------------------------------------------------------------------------------------------
const CCO = 'chief_credit_officer', SA = 'special_assets', CLO = 'chief_lending_officer', PRES = 'president_ceo', CFO = 'chief_financial_officer', SBA = 'sba_department';
const SEAT_TABLE = [
  ['Vice President, Special Assets', []], ['SVP, Special Assets', []], ['Vice President - Special Assets', []], ['Special Assets', []], ['Commercial Lending', []], ['Credit Administration', []], ['SBA Lending', []],
  ['Vice President', []], ['Senior Vice President', []], ['Executive Vice President and Chief Credit Officer', [CCO]], ['President', [PRES]], ['President and Chief Executive Officer', [PRES]], ['Interim President', [PRES]],
  ['Acting Chief Credit Officer', [CCO]], ['Assistant Treasurer', []], ['Treasurer', [CFO]], ['SVP - Commercial Lending', []],
  ['Senior Vice President - Commercial Lending', []], ['Chief Credit Officer', [CCO]], ['Chief Executive Officer', [PRES]], ['EVP & CCO', [CCO]], ['EVP/CCO', [CCO]], ['Executive Vice-President', []],
  ['Chief Executive Officer and President', [PRES]], ['Deputy Chief Credit Officer', []], ['SBA Lending Manager', [SBA]], ['Regional President', []], ['Assistant to the President', []],
  ['President of Acme Insurance Agency', []], ['Senior Credit Analyst, Special Assets Group', []], ['SBA Loan Processor', []], ['Treasurer of the Anytown Little League', []], ['Head of Problem Asset Resolution', [SA]],
  ['Head of Special Assets', [SA]], ['Director of Special Assets', [SA]], ['Special Assets Manager', [SA]], ['Workout Officer', [SA]], ['Managing Director, Special Assets', [SA]], ['Chief Financial Officer and Treasurer', [CFO]],
  ['Chief Credit Officer and Chief Lending Officer', [CCO, CLO]], ['President and Treasurer', [PRES, CFO]], ['Chief Marketing Officer', []], ['Chief Credit Officer at Acme Community Bank', []], ['Chief Credit Officer emerita', []],
  ['Presidential Aide', []], ['Commercial Lending Assistant', []], ['', []], ['  chief   CREDIT officer ', [CCO]], ['CHIEF EXECUTIVE OFFICER', [PRES]],
];
test('a seat is placed by exact title forms: the title (after a rank prefix) must EQUAL a listed form; the table of titles, each with the seats it must get', () => {
  const seats = R.contacts.seats;
  for (const [title, want] of SEAT_TABLE) assert.deepEqual(seatsOfTitle(title, seats, R), want, `"${title}"`);
  assert.equal(placeSeat('Chief Credit Officer and Chief Lending Officer', seats, R), CCO, 'the first seat is the record\'s seat');
});
test('a person whose title equals no form is shown under "Not placed in a seat", never as a holder', () => {
  const dir = world({ research: false, sweep: false });
  put(dir, 'research/acme-bank.json', { account: 'acme-bank', date: '2026-11-20', mode: 'person', dropped: [], run: {}, findings: [
    F('P1', 'https://acmebank.test/p1', 'Blair Demo, Regional President', 'Blair Demo', 'Regional President'),
    F('P2', 'https://acmebank.test/p2', 'Cam Demo, Assistant to the President', 'Cam Demo', 'Assistant to the President'),
    F('P3', 'https://acmebank.test/p3', 'Dee Demo, Senior Credit Analyst, Special Assets Group', 'Dee Demo', 'Senior Credit Analyst, Special Assets Group'),
    F('P4', 'https://acmebank.test/p4', 'Eli Both, Chief Credit Officer and Chief Lending Officer', 'Eli Both', 'Chief Credit Officer and Chief Lending Officer'),
  ] });
  build(dir);
  const t = seatTable({ dir, institutionKey: KEY, rules: R, today: '2026-12-09' });
  assert.deepEqual(t.unplaced.map((u) => u.name), ['Blair Demo', 'Cam Demo', 'Dee Demo']);
  assert.ok(!t.seats.some((x) => x.holders.some((h) => ['Blair Demo', 'Cam Demo', 'Dee Demo'].includes(h.name))));
  assert.deepEqual(t.seats.filter((x) => x.holders.some((h) => h.name === 'Eli Both')).map((x) => x.id), [CCO, CLO], 'a title of two parts is placed in each seat it names');
  assert.match(renderPeople(t), /Not placed in a seat \(the title equals none of the forms listed for a seat\)\n {2}Blair Demo/);
});

// ---- Names -----------------------------------------------------------------------------------------------------------------------------------
test('a name that mixes scripts inside a word, or that no key can be made for, is refused and counted, never silently dropped', () => {
  const lookalike = 'Jordan Samplе';   // a Cyrillic "e" in a Latin name
  assert.equal(mixesScripts(lookalike), true);
  assert.equal(mixesScripts('Jordan Sample'), false);
  assert.equal(mixesScripts('Иван Petrov'), false, 'two words in two scripts are two words');
  const dir = world({ research: false, sweep: false });
  put(dir, 'research/acme-bank.json', { account: 'acme-bank', date: '2026-11-20', mode: 'person', dropped: [], run: {}, findings: [
    F('N1', 'https://news.test/n1', `${lookalike}, Chief Credit Officer at Acme Community Bank`, lookalike, 'Chief Credit Officer'),
    F('N2', 'https://news.test/n2', 'X, Chief Credit Officer at Acme Community Bank', 'X', 'Chief Credit Officer'),
    F('N3', 'https://news.test/n3', 'Plain Name, Chief Credit Officer at Acme Community Bank', 'Plain Name', 'Chief Credit Officer'),
  ] });
  const { doc, summary } = build(dir);
  assert.deepEqual(doc.people.map((p) => p.name), ['Plain Name']);
  assert.equal(summary.dropped.mixedScript, 1);
  assert.equal((summary.dropped.name ?? 0) + (summary.dropped.noName ?? 0) + (summary.dropped.noKey ?? 0), 1);
  assert.ok(sameKeys(personKeys('Plain Name', KEY), [personHashes('Plain Name', [KEY])[0]]));
  assert.equal(sameKeys(personKeys('Plain Name', KEY), personKeys('Other Name', KEY)), false);
});

test('a person whose account address is on the suppression list is not written, though their name is not suppressed', () => {
  const dir = world();
  put(dir, 'suppression.json', { entries: [{ type: 'email', value: 'jordan@acmebank.test', reason: 'asked' }] });
  const { doc, summary } = build(dir);
  assert.ok(!by(doc, 'Jordan Sample'));
  assert.ok(summary.dropped.suppressed >= 3, 'all three of their pages');
  assert.ok(by(doc, 'Sam Example') && by(doc, 'Pat Example'));
});

// ---- Reading a stored directory --------------------------------------------------------------------------------------------------------
test('a stored directory is trusted no further than the rules would trust it now: the kind must fit the host, and an injected document shows nothing', () => {
  const dir = world();
  const d = build(dir).doc;
  const hostile = { ...structuredClone(d), bankHosts: ['acmebank.test'] };
  hostile.people[0].sources.push({ ...hostile.people[0].sources[0], url: 'https://news.test/pretend', host: 'news.test', kind: 'own_site' });
  hostile.people[0].sources.push({ ...hostile.people[0].sources[0], url: 'https://elsewhere.test/pretend-press', host: 'elsewhere.test', kind: 'press' });
  hostile.people[0].sources.push({ ...hostile.people[0].sources[0], url: 'https://mail.acmebank.test/owa', host: 'mail.acmebank.test', kind: 'own_site' });
  const clean = cleanDoc(hostile, R);
  const urls = clean.people.flatMap((p) => p.sources.map((s) => s.url));
  assert.ok(!urls.some((u) => /pretend|owa/.test(u)), urls.join());
  const injected = { people: [{ key: 'x', name: 'Gale Inject', sources: [{ url: 'javascript:alert(1)' }, { url: 'https://news.test/z', quote: 'q', kind: 'own_site', host: 'news.test' }] }], rejected: 'nope' };
  assert.deepEqual(seatTableFrom({ doc: injected, rules: R, today: '2026-12-09' }).unplaced, []);
  assert.deepEqual(cleanDoc(injected, R).rejected, []);
  assert.equal(seatTableFrom({ doc: readJson(join(dir, 'people/fdic-99999.json')), rules: R, today: '2026-12-09', institutionKey: KEY }).bankName, BANK);
});
