// The people directory, round three: nothing stored that is not needed (no quote, no refused host), suppression and the title and address rules
// applied again on read, dates and corroboration, sign-in pages and wrapped addresses. Invented names only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { put } from './kit.mjs';
import { readJson } from '../src/store.mjs';
import { personHashesStored } from '../src/guard.mjs';
import { buildPeople, seatTable, seatTableFrom, readPeople, personState, cleanDoc, addressProblem, signInProblem, decodeFully, renderPeople, loadPeopleRules } from '../src/people.mjs';
import { KEY, NOW, BANK, rules, world, finding, person } from './people-kit.mjs';

const R = rules();
const build = (dir, now = NOW) => buildPeople({ dir, institutionKey: KEY, rules: R, now });
const by = (d, name) => d.people.find((p) => p.name === name);
const F = (id, url, quote, name, role, over = {}) => finding(id, { source_url: url, quote, entities: [person(name, role)], ...over });
const worldWith = (findings, { domains = null } = {}) => {
  const dir = world({ research: false, sweep: false });
  put(dir, 'research/acme-bank.json', { account: 'acme-bank', date: '2026-11-20', mode: 'person', dropped: [], run: {}, findings });
  if (domains) { const a = readJson(join(dir, 'accounts/acme-bank.json')); put(dir, 'accounts/acme-bank.json', { ...a, domains: [...a.domains, ...domains.map((d) => ({ domain: d }))] }); }
  return dir;
};

// ---- Stored less ----------------------------------------------------------------------------------------------------------------------
test('no quote and no refused host is stored anywhere in people/; an older document\'s quote and refusedHosts are dropped on read without failing', () => {
  const dir = world();
  const d = build(dir).doc;
  const text = JSON.stringify(d);
  assert.doesNotMatch(text, /"quote"|refusedHosts|leads credit administration/);
  assert.ok(d.refused && Object.values(d.refused).every(Number.isInteger));
  const old = structuredClone(d);
  old.refusedHosts = [{ host: 'news.example', reason: 'notListed', count: 1 }];
  old.people[0].sources[0].quote = 'Jordan Sample, Chief Credit Officer, a sensitive older quote';
  const clean = cleanDoc(old, R);
  assert.doesNotMatch(JSON.stringify(clean), /"quote"|older|refusedHosts|news\.example/);
  assert.equal(clean.people.length, d.people.length);
  assert.doesNotMatch(renderPeople(seatTableFrom({ doc: old, rules: R, today: '2026-12-09' })), /sensitive|news\.example/);
});

// ---- Suppression and the rules, applied on read ------------------------------------------------------------------------------------------
test('a person suppressed after a build is hidden on read and counted, never named; so is a page that names them; the rules are applied again on read', () => {
  const dir = world();
  build(dir);
  const before = seatTable({ dir, institutionKey: KEY, rules: R, today: '2026-12-09' });
  assert.ok([...before.seats.flatMap((s) => s.holders), ...before.unplaced, ...before.candidates].some((h) => h.name === 'Sam Example'));
  put(dir, 'suppression.json', { entries: [{ type: 'person', hashes: personHashesStored('Sam Example', [BANK, KEY]), reason: 'deletion_request' }] });
  const t = seatTable({ dir, institutionKey: KEY, rules: R, today: '2026-12-09' });
  const rows = [...t.seats.flatMap((s) => s.holders), ...t.unplaced, ...t.candidates];
  assert.ok(!rows.some((h) => h.name === 'Sam Example'));
  assert.equal(t.hidden, 1);
  const text = renderPeople(t);
  assert.doesNotMatch(text, /Sam Example/);
  assert.match(text, /1 person or page hidden: on the suppression list\./);
  assert.ok(!readPeople({ dir, institutionKey: KEY, rules: R }).people.some((p) => p.name === 'Sam Example'));
  // A source whose address names a suppressed person is hidden too, though the record is someone else's.
  const d = readJson(join(dir, 'people/fdic-99999.json'));
  const jordan = d.people.find((p) => p.name === 'Jordan Sample');
  jordan.sources.push({ ...jordan.sources[0], url: 'https://acmebank.test/team/robin-demo-profile' });
  put(dir, 'suppression.json', { entries: [{ type: 'person', hashes: personHashesStored('Robin Demo', [BANK, KEY]), reason: 'deletion_request' }] });
  put(dir, 'people/fdic-99999.json', d);
  const t2 = seatTable({ dir, institutionKey: KEY, rules: R, today: '2026-12-09' });
  assert.ok(t2.hidden >= 1);
  assert.ok(![...t2.seats.flatMap((s) => s.holders)].flatMap((h) => h.sources).some((s) => /robin-demo/.test(s.url)));
  // A rule that tightens later hides what an earlier build stored: a departed title and a sign-in page.
  const d2 = structuredClone(d);
  const pat = d2.people.find((p) => p.name === 'Pat Example');
  pat.sources[0].title = 'Chief Credit Officer until June 2024';
  jordan.sources.push({ ...jordan.sources[0], url: 'https://acmebank.test/employees/leadership' });
  const c = cleanDoc(d2, R);
  assert.ok(!c.people.some((p) => p.name === 'Pat Example'), 'a departed title is hidden on read');
  assert.ok(!JSON.stringify(c).includes('/employees/'), 'so is a sign-in page');
});

// ---- Addresses --------------------------------------------------------------------------------------------------------------------------
test('percent-decoding runs until the string stops, and an address still changing after five passes is refused', () => {
  const enc = (s, n) => { let u = s; for (let i = 0; i < n; i++) u = encodeURIComponent(u); return u; };
  assert.deepEqual(decodeFully(enc('a/b', 3)), { value: 'a/b', stable: true });
  assert.equal(decodeFully(enc('a b', 7)).stable, false);
  assert.equal(addressProblem(`https://news.test/r?u=${enc('https://www.linkedin.com/in/x', 4)}`), 'blockedInPath', 'four layers are decoded');
  assert.equal(addressProblem(`https://news.test/r?u=${enc('https://www.linkedin.com/in/x', 8)}`), 'undecodable');
});
test('an address that holds another address in its path or query is refused: "://", "www.", a host-like token, encoded or in base64; an unknown people-search site inside a listed host too', () => {
  for (const u of ['https://news.test/r?u=https://peoplefinder-demo.com/p', 'https://news.test/r?u=https%3A%2F%2Fpeoplefinder-demo.com%2Fp', 'https://news.test/r?u=HTTPS%3a%2f%2fpeoplefinder-demo.com', 'https://news.test/go/www.peoplefinder-demo.com',
    'https://news.test/r?to=peoplefinder-demo.com/jordan', 'https://news.test/out/' + Buffer.from('https://peoplefinder-demo.com/p').toString('base64'), 'https://news.test/a/b/people.example.io', 'https://news.test/r?u=%2568ttps%253A%252F%252Fpeoplefinder-demo.com']) {
    assert.ok(addressProblem(u), u);
  }
  for (const u of ['https://news.test/2026/leadership-update', 'https://news.test/about/team.html', 'https://news.test/files/report.pdf?page=2&sort=date', 'https://news.test/a/b/c-d_e']) assert.equal(addressProblem(u), null, u);
});
const SIGNIN = loadPeopleRules().signInWords;
test('sign-in and private areas are refused on host labels and whole path segments (a file extension allowed); ordinary pages pass', () => {
  const refuse = ['https://acmebank.test/LOGIN.aspx', 'https://acmebank.test/wp-login.php', 'https://acmebank.test/user/sign_in', 'https://acmebank.test/online-banking/signon', 'https://acmebank.test/auth/', 'https://acmebank.test/team;login',
    'https://employees.acmebank.test/x', 'https://mail2.acmebank.test/x', 'https://mail.acmebank.test/x', 'https://webmail.acmebank.test/', 'https://owa.acmebank.test/', 'https://portal.acmebank.test/p', 'https://acmebank.test/Employees/',
    'https://acmebank.test/secure/team', 'https://acmebank.test/my-account/x', 'https://acmebank.test/x?next=/login', 'https://acmebank.test/%6Cogin/x', 'https://acmebank.test/oauth/authorize', 'https://acmebank.test/logon.html',
    'https://acmebank.test/login-help.aspx', 'https://acmebank.test/sso/start', 'https://acmebank.test/wp-admin/x', 'https://acmebank.test/accounts/list', 'https://acmebank.test/a/intranet'];
  for (const u of refuse) assert.equal(signInProblem(u, SIGNIN), true, u);
  const pass = ['https://acmebank.test/about/leadership', 'https://acmebank.test/staff/', 'https://acmebank.test/about/staff', 'https://acmebank.test/news/staffing-update', 'https://acmebank.test/about/our-staff', 'https://acmebank.test/team/jordan-sample', 'https://acmebank.test/authors/jordan', 'https://acmebank.test/securely-banking',
    'https://acmebank.test/mailing-address', 'https://acmebank.test/accountability/report', 'https://acmebank.test/portal-news', 'https://staffing.acmebank.test/x'];
  for (const u of pass) assert.equal(signInProblem(u, SIGNIN), false, u);
});
test('a sign-in page is refused as a source of any kind and counted as signin', () => {
  const dir = worldWith([F('A1', 'https://acmebank.test/employees/leadership', 'Avery Demo, Chief Credit Officer', 'Avery Demo', 'Chief Credit Officer'), F('A2', 'https://acmebank.test/about/our-staff', 'Blake Demo, Chief Lending Officer', 'Blake Demo', 'Chief Lending Officer')]);
  const r = build(dir);
  assert.deepEqual(r.doc.people.map((p) => p.name), ['Blake Demo']);
  assert.equal(r.doc.refused.signin, 1);
});

// ---- Dates and corroboration --------------------------------------------------------------------------------------------------------------
test('a page date in the future is no date; a dated page is as old as its date; an undated own-site page with a checked quote is as fresh as its read; any other undated page is as old as the first sighting', () => {
  const dir = worldWith([F('D1', 'https://acmebank.test/future', 'Cory Demo, Chief Credit Officer', 'Cory Demo', 'Chief Credit Officer', { published: '2031-05-01' })]);
  const d = build(dir).doc;
  assert.equal(by(d, 'Cory Demo').sources[0].pageDate, '', 'a date in the future is not stored');
  const st = (p, today, over = {}) => personState({ ...p, ...over }, { today, rules: R });
  const own = { sources: [{ kind: 'own_site', host: 'a.test', pageDate: '', retrievedAt: '2026-12-01', quoteChecked: true }], firstSeen: '2026-01-01', lastSeen: '2026-12-01' };
  assert.equal(st(own, '2027-02-01').stale, false, 'undated own site: as fresh as its read');
  assert.equal(st(own, '2027-03-05').stale, true);
  const press = { sources: [{ kind: 'press', host: 'n.test', pageDate: '', retrievedAt: '2026-12-01', quoteChecked: true }], firstSeen: '2026-01-01', lastSeen: '2026-12-01' };
  assert.equal(st(press, '2026-12-02').stale, true, 'an undated press page is as old as the first sighting, however lately it was read');
  const future = { sources: [{ kind: 'own_site', host: 'a.test', pageDate: '2031-05-01', retrievedAt: '2025-01-01', quoteChecked: true }], firstSeen: '2025-01-01', lastSeen: '2025-01-01' };
  assert.equal(st(future, '2026-12-09').stale, true, 'a page dated 2031 is never fresher than its read');
  const dated = { sources: [{ kind: 'own_site', host: 'a.test', pageDate: '2026-06', retrievedAt: '2026-12-01', quoteChecked: true }], lastSeen: '2026-12-01' };
  assert.equal(st(dated, '2026-12-09').stale, true, 'dated June: older than 90 days');
});
test('corroboration needs two sources of different kinds that name the same seat: two own-site pages, on one domain or two, are one voice', () => {
  const dir = worldWith([
    F('K1', 'https://acmebank.test/a', 'Dana Demo, Chief Financial Officer', 'Dana Demo', 'Chief Financial Officer'), F('K2', 'https://acmebank-online.test/b', 'Dana Demo, Chief Financial Officer', 'Dana Demo', 'Chief Financial Officer'),
    F('K3', 'https://acmebank.test/c', 'Eli Demo, Chief Financial Officer', 'Eli Demo', 'Chief Financial Officer'), F('K4', 'https://news.test/d', 'Eli Demo, Chief Financial Officer', 'Eli Demo', 'Chief Financial Officer'),
    F('K5', 'https://acmebank.test/e', 'Fay Demo, Chief Financial Officer', 'Fay Demo', 'Chief Financial Officer'), F('K6', 'https://news.test/f', 'Fay Demo, President', 'Fay Demo', 'President'),
  ], { domains: ['acmebank-online.test'] });
  const d = build(dir).doc;
  const st = (n) => personState(by(d, n), { today: '2026-12-09', rules: R }).state;
  assert.equal(st('Dana Demo'), 'sourced', 'two own-site pages on two domains are one voice');
  assert.equal(st('Eli Demo'), 'corroborated');
  assert.equal(st('Fay Demo'), 'sourced', 'sources that disagree about the seat do not corroborate');
});
