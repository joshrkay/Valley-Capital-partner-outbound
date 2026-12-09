// The people directory's closed rules (docs/people-directory.md): which pages count, which texts are refused, whose findings belong to the bank,
// how sources that disagree are shown, how a title is placed in a seat, and how a stored directory is read. Invented names only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { put } from './kit.mjs';
import { readJson } from '../src/store.mjs';
import { loadRules } from '../src/rules.mjs';
import { personHashes } from '../src/guard.mjs';
import { buildPeople, seatTable, seatTableFrom, placeSeat, personState, cleanDoc, addressProblem, registrable, cleanTitle, loadPeopleRules, mixesScripts, personKeys, sameKeys, renderPeople } from '../src/people.mjs';
import { KEY, NOW, BANK, rules, world, finding, person } from './people-kit.mjs';

const R = rules();
const build = (dir, r = R) => buildPeople({ dir, institutionKey: KEY, rules: r, now: NOW });
const by = (d, name) => d.people.find((p) => p.name === name);
const F = (id, url, quote, name, role, over = {}) => finding(id, { source_url: url, quote, entities: [person(name, role)], ...over });
const casey = (i, url, quote = null) => F(`H${i}`, url, quote ?? `Casey Probe${'abcdefghijklmnopqrstuvwxyz'[i % 26]}${i}, Chief Lending Officer at Acme Community Bank.`, `Casey Probe${'abcdefghijklmnopqrstuvwxyz'[i % 26]}${i}`, 'Chief Lending Officer');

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
  for (const k of ['userinfo', 'punycode', 'ipHost', 'notHttps', 'port', 'webmail', 'filerNotConfirmed', 'notListed', 'blockedHost', 'blockedInPath', 'unreadable']) assert.ok(summary.dropped[k] > 0, `refused for ${k}`);
  assert.doesNotMatch(JSON.stringify(doc), /linkedin|facebook|zoominfo|licdn|lnkd|archive|crunchbase/i, 'no blocked site is named in the document');
  assert.deepEqual(summary.refusedHosts.map((r) => r.reason).filter((x, i, a) => a.indexOf(x) === i).sort(), ['filerNotConfirmed', 'notListed', 'webmail'], 'only the closed-list refusals list a host');
  assert.ok(summary.refusedHosts.some((r) => r.host === 'other-news.test' && r.reason === 'notListed' && r.count === 1));
});

test('addressProblem names the reason, and the registrable domain treats two subdomains as one site', () => {
  assert.equal(addressProblem('https://news.test/a'), null);
  assert.equal(addressProblem('https://user@news.test/a'), 'userinfo');
  assert.equal(addressProblem('http://news.test/a'), 'notHttps');
  assert.equal(addressProblem('not a url'), 'unreadable');
  assert.equal(addressProblem('https://news.test/a%2540b?u=https%253A%252F%252Fwww.linkedin.com%252Fin%252Fx'), 'blockedInPath', 'decoded twice');
  assert.equal(addressProblem('https://news.test/alex.com/profile'), null, '"alex.com" is not "x.com"');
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
  assert.deepEqual(summary.refusedHosts, [{ host: 'news.test', reason: 'notListed', count: 2 }, { host: 'events.test', reason: 'notListed', count: 1 }]);
  const text = renderPeople(seatTable({ dir, institutionKey: KEY, rules: shipped, today: '2026-12-09' }));
  assert.match(text, /Pages refused at the last build, by host \(add a press or event host to people.json to use it\):\n {2}news.test {2}2 {2}not on the press or event hosts a principal listed/);
  assert.match(text, /events.test {2}1 /);
  assert.doesNotMatch(text, /Jordan Sample.*news\.test/);
});

// ---- Text: the personal-life check, whole ----------------------------------------------------------------------------------------------
const TEXTS = [
  ['title with a LinkedIn address', 'Chief Lending Officer (linkedin.com/in/casey)', 'Casey Txa, CLO at Acme Community Bank'],
  ['quote with the word LinkedIn', 'Chief Lending Officer', 'Casey Txb, CLO at Acme Community Bank, per her LinkedIn profile'],
  ['spelled-out email', 'Chief Lending Officer', 'Casey Txc CLO at Acme Community Bank, reach casey [at] acmebank [dot] test'],
  ['email', 'Chief Lending Officer', 'Casey Txd CLO at Acme Community Bank, casey.txd@acmebank.test'],
  ['phone with spaces', 'Chief Lending Officer', 'Casey Txe CLO at Acme Community Bank, call 303 555 0100'],
  ['phone in brackets', 'Chief Lending Officer', 'Casey Txf CLO at Acme Community Bank, (303) 555-0100'],
  ['phone with no separators', 'Chief Lending Officer', 'Casey Txg CLO at Acme Community Bank, 3035550100'],
  ['home address and family', 'Chief Lending Officer', 'Casey Txh CLO at Acme Community Bank lives at 42 Elm Street, Anytown with her husband'],
  ['health and religion', 'Chief Lending Officer', 'Casey Txi CLO at Acme Community Bank returned after cancer treatment and is a devout member of Anytown Church'],
  ['email in the title', 'CLO casey@acmebank.test', 'Casey Txj CLO at Acme Community Bank'],
  ['home address after a semicolon in the title', 'Chief Lending Officer; home: 42 Elm St', 'Casey Txk CLO at Acme Community Bank'],
  ['a social address in the title', 'Chief Lending Officer instagram.com/caseytxl', 'Casey Txl CLO at Acme Community Bank'],
  ['a short social address in the quote', 'Chief Lending Officer', 'Casey Txm CLO at Acme Community Bank fb.com/caseytxm'],
];
test('a quote or title that fails the personal-life check refuses its source whole (counted, not blanked); a plain one passes; a title is cut at the semicolon and kept to twelve words', () => {
  const extra = TEXTS.map(([, title, quote], i) => F(`T${i}`, `https://news.test/t${i}`, quote, quote.split(/[ ,]/).slice(0, 2).join(' '), title));
  extra.push(F('TOK', 'https://news.test/ok', 'Casey Okay, Chief Lending Officer; Treasurer at Acme Community Bank, and a member of its loan committee', 'Casey Okay', 'Chief Lending Officer; Treasurer'));
  extra.push(F('TLONG', 'https://news.test/long', 'Dana Long holds a very long title at Acme Community Bank', 'Dana Long', 'Executive Senior Vice Chair of the Office of Credit Policy and Portfolio Review Services Group'));
  const dir = world({ extraFindings: extra, sweep: false });
  const { doc, summary } = build(dir);
  const text = doc.people.filter((p) => /^Casey Tx/.test(p.name));
  assert.deepEqual(text, [], 'every row refused whole');
  assert.ok(summary.dropped.personal + summary.dropped.blockedText >= TEXTS.length, JSON.stringify(summary.dropped));
  assert.equal(by(doc, 'Casey Okay').title, 'Chief Lending Officer', 'cut at the first semicolon');
  assert.equal(by(doc, 'Dana Long').title.split(' ').length, 12, 'twelve words at most');
  assert.equal(cleanTitle('A; B'), 'A');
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
    F('D2', 'https://news.test/d2', 'Casey Same, Teller, Acme Community Bank', 'Casey Same', 'Teller'),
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
  assert.equal(row.disagreeNote, 'Two roles on file; this may be two people.');
  assert.deepEqual(row.titles, [{ title: 'Chief Lending Officer', pageDate: '2015-01-01', host: 'acmebank.test' }, { title: 'President and Chief Executive Officer', pageDate: '2026-11-30', host: 'news.test' }]);
  assert.deepEqual(rows.find((r) => r.name === 'Casey Same').titles.map((x) => x.title), ['Chief Credit Officer', 'Teller']);
  assert.match(renderPeople(t), /Two roles on file; this may be two people\. "Chief Lending Officer" \(2015-01-01, acmebank.test\); "President and Chief Executive Officer" \(2026-11-30, news.test\)/);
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
const SEAT_TABLE = [
  ['Vice President', null], ['Senior Vice President', null], ['Executive Vice President and Chief Credit Officer', 'chief_credit_officer'], ['President', 'president_ceo'], ['President and Chief Executive Officer', 'president_ceo'],
  ['Former President', null], ['Interim President', 'president_ceo'], ['Acting Chief Credit Officer', 'chief_credit_officer'], ['Assistant Treasurer', null], ['Treasurer', 'chief_financial_officer'],
  ['Assistant Vice President, Special Assets', 'special_assets'], ['Vice President, Special Assets', 'special_assets'], ['SVP, Special Assets', 'special_assets'], ['Chief Credit Officer', 'chief_credit_officer'],
  ['Chief Executive Officer', 'president_ceo'], ['Chief Credit Officer (retired 2019)', null], ['Past President of the State Bankers Association', null], ['President of the Rotary Club', null],
  ['Vice President of Commercial Lending', 'chief_lending_officer'], ['Director of Commercial Lending', 'chief_lending_officer'], ['Senior Vice President, Commercial Lending', 'chief_lending_officer'], ['EVP & CCO', 'chief_credit_officer'],
  ['EVP/CCO', 'chief_credit_officer'], ['Executive Vice-President', null], ['Vice-President', null], ['Chief Executive Officer and President', 'president_ceo'], ['Deputy Chief Credit Officer', null], ['Associate Chief Lending Officer', null],
  ['SBA Lending Manager', 'sba_department'], ['CEO-elect', null], ['President Emeritus', null], ['Board Chair; past CEO', null], ['Formerly CFO, now President', 'president_ceo'], ['Head of Lending Operations', null],
  ['Credit Administration Assistant', null], ['Chief Credit Officer at another bank', null], ['Chief Credit Officer at Acme Community Bank', 'chief_credit_officer'], ['President, Commercial Lending', 'chief_lending_officer'],
  ['Presidential Aide', null], ['Chief Marketing Officer', null], ['', null], ['Special Assets and Workout', 'special_assets'], ['Chief Financial Officer and Treasurer', 'chief_financial_officer'],
];
test('a title is placed per segment by whole phrases: the table of titles, each with the seat it must get', () => {
  const seats = R.contacts.seats;
  for (const [title, want] of SEAT_TABLE) assert.equal(placeSeat(title, seats, R), want, `"${title}"`);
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
  assert.equal((summary.dropped.noName ?? 0) + (summary.dropped.noKey ?? 0), 1);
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
