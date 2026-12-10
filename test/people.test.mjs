// The people directory (docs/people-directory.md, src/people.mjs): built from the person findings in the briefs and the person facts in the
// sweep, with nothing requested and no model called. Invented names only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { makeDir, put, REPO } from './kit.mjs';
import { readJson } from '../src/store.mjs';
import { personHashes, personHashesStored } from '../src/guard.mjs';
import { withUnitOfWork, snapshotFromDir } from '../src/uow.mjs';
import {
  validatePeopleRules, loadPeopleRules, buildPeople, rejectPerson, readPeople, personState, placeSeat, seatTable, seatTableFrom, linkedInSearchUrl, renderPeople,
  personKey, storedKeys, strictForm, peopleRel, bankKeysWithAccounts, cleanDoc, peopleLoads, accountsAt,
} from '../src/people.mjs';
import { KEY, OTHER, NOW, BANK, rules, world, finding, person } from './people-kit.mjs';

const R = rules();
const build = (dir, over = {}) => buildPeople({ dir, institutionKey: KEY, rules: R, now: NOW, ...over });
const doc = (dir) => readJson(join(dir, 'people', 'fdic-99999.json'));
const by = (d, name) => d.people.find((p) => p.name === name);
const keyOf = (name, k = KEY) => personKey(name, k);   // the record key (strict form), and the rejected list holds the guard's own keys: storedKeys

// ---- The rule file -------------------------------------------------------------------------------------------------------------------
test('people.json ships valid, with placeholder values and a note that says so', () => {
  const r = loadPeopleRules();
  assert.deepEqual(validatePeopleRules(r), []);
  assert.match(r._note, /PLACEHOLDER/);
  assert.equal(r.refreshDays, 90);
  assert.equal(r.maxQuoteWords, undefined, 'the directory stores no quote');
  assert.deepEqual(Object.keys(r.sourceKinds), ['own_site', 'filing', 'regulator', 'press', 'event']);
  const ranks = Object.values(r.sourceKinds).map((k) => k.rank);
  assert.deepEqual([...ranks].sort((a, b) => a - b), ranks, 'the order in the file is the trust order');
  assert.ok(r.sourceKinds.regulator.hosts.length);
  assert.deepEqual([r.pressHosts, r.eventHosts], [[], []], 'press and event hosts ship empty: no press or event page is a source until a principal lists hosts');
  assert.match(r._note, /\[CONFIRM/);
});

test('a typo in people.json is named in plain words, and stops only the directory', () => {
  const ok = loadPeopleRules();
  const bad = (f) => { const c = structuredClone(ok); f(c); return validatePeopleRules(c); };
  assert.match(bad((c) => { c.refreshDays = 'ninety'; }).join(), /refreshDays must be a whole number/);
  assert.match(bad((c) => { c.maxQuoteWords = 40; }).join(), /maxQuoteWords is gone/);
  assert.match(bad((c) => { delete c.sourceKinds.event; }).join(), /sourceKinds.event is required/);
  assert.match(bad((c) => { c.sourceKinds.colour = { rank: 9, label: 'x' }; }).join(), /colour is not a kind/);
  assert.match(bad((c) => { c.sourceKinds.press.rank = 1; }).join(), /repeats another kind's rank/);
  assert.match(bad((c) => { c.sourceKinds.own_site.rank = 9; }).join(), /own_site must outrank press/);
  assert.match(bad((c) => { c.sourceKinds.regulator.hosts = ['sec.gov']; }).join(), /sec.gov is a filing/);
  assert.match(bad((c) => { c.sourceKinds.press.hosts = ['x.test']; }).join(), /only regulator does/);
  assert.match(bad((c) => { delete c.seatTitles; }).join(), /seatTitles is required/);
  assert.match(bad((c) => { c.seatTitles.special_assets = [7]; }).join(), /seatTitles.special_assets must be a list of title forms/);
  assert.match(bad((c) => { c.titleRules.departedWords = ['Former']; }).join(), /titleRules.departedWords must be a list of lower-case words/);
  assert.match(bad((c) => { delete c.titleRules; }).join(), /titleRules is required/);
  assert.match(bad((c) => { c.signInWords = []; }).join(), /signInWords must be a list/);
  assert.match(bad((c) => { c.rankPrefixes = ['Vice President']; }).join(), /rankPrefixes must be a list of lower-case phrases/);
  assert.match(bad((c) => { c.pressHosts = ['not a host']; }).join(), /pressHosts must be a list of host names/);
  assert.match(bad((c) => { c.eventHosts = ['linkedin.com']; }).join(), /eventHosts lists linkedin.com, a blocked site/, 'a blocked site cannot be listed');
  assert.match(bad((c) => { c.pressHosts = ['www.linkedin.cn']; }).join(), /pressHosts lists www.linkedin.cn, a blocked site/, 'LinkedIn under any suffix');
  assert.match(bad((c) => { c.pressHosts = ['xing.de', 'archive.today']; }).join(), /xing.de, a blocked site[\s\S]*archive.today, a blocked site/);
  assert.match(bad((c) => { delete c.titleVocabulary; }).join(), /titleVocabulary must be a list/);
  assert.match(bad((c) => { c.signInPrefixes = ['Login']; }).join(), /signInPrefixes must be a list/);
  assert.match(bad((c) => { delete c.pressHosts; }).join(), /pressHosts must be a list/);
  assert.match(bad((c) => { c._note = ''; }).join(), /_note is required/);
  assert.deepEqual(validatePeopleRules(null), ['people.json is not an object']);
  // Read where it is used: a broken file stops the directory's own functions, with the errors named, and loadRules() never reads it.
  const root = makeDir();
  writeFileSync(join(root, 'people.json'), JSON.stringify({ ...ok, refreshDays: 0 }));
  assert.throws(() => loadPeopleRules(root), /people.json has errors:\n  refreshDays must be a whole number/);
  assert.throws(() => loadPeopleRules(join(root, 'nowhere')), /people.json could not be read/);
  assert.throws(() => personState({ sources: [] }, { today: '2026-12-09', rules: { people: { ...ok, refreshDays: 0 } } }), /people.json has errors/);
  assert.equal(Object.hasOwn(R, 'people') && Object.hasOwn(R, 'config'), true);
});

// ---- Building ------------------------------------------------------------------------------------------------------------------------
test('the directory holds a name, a title, a seat and its sources, with the guard\'s own hash as the key, and nothing more', () => {
  const dir = world();
  const { doc: d, summary } = build(dir);
  assert.deepEqual(Object.keys(d), ['institutionKey', 'bankName', 'bankNames', 'bankHosts', 'builtAt', 'people', 'rejected', 'refused']);
  assert.deepEqual(d.bankHosts, ['acmebank.test'], 'the hosts that make a page the bank\'s own, hosts only');
  assert.deepEqual(d.bankNames, ['Acme Bancorp', 'Acme Community Bank'], 'the bank\'s own names (a title may end with one)');
  assert.equal(d.institutionKey, KEY);
  assert.equal(d.bankName, BANK);
  assert.deepEqual(d.rejected, []);
  assert.deepEqual(readJson(join(dir, peopleRel(KEY))), d, 'written as returned');
  for (const p of d.people) {
    assert.deepEqual(Object.keys(p), ['key', 'name', 'title', 'seat', 'seats', 'marker', 'disagree', 'sources', 'firstSeen', 'lastSeen', 'accountId']);
    assert.equal(p.key, personHashesStored(strictForm(p.name), [KEY])[0], 'the guard\'s hash scheme over the strict name, never the lookup input');
    assert.match(p.key, /^sha256:[0-9a-f]{64}$/);
    for (const s of p.sources) assert.deepEqual(Object.keys(s), ['url', 'host', 'kind', 'name', 'title', 'seats', 'pageDate', 'retrievedAt', 'quoteChecked', 'from', 'ref']);
  }
  assert.deepEqual(d.people.map((p) => p.name), ['Jordan Sample', 'Pat Example', 'Robin Lee', 'Sam Example']);
  assert.equal(summary.people, 4);
  assert.equal(summary.added, 4);
  const text = JSON.stringify(d);
  assert.doesNotMatch(text, /linkedin|@|Taylor Placeholder|Morgan Director|Riley Elsewhere|Quinn Unchecked/i);
});

test('findings and sweep facts merge by person key: one record, every source, the best source\'s title', () => {
  const dir = world();
  const d = build(dir).doc;
  const j = by(d, 'Jordan Sample');
  assert.equal(j.title, 'Chief Credit Officer', 'as the bank\'s own page writes it, not the press\'s lower case');
  assert.deepEqual(j.sources.map((s) => [s.kind, s.from, s.host]), [['own_site', 'brief', 'acmebank.test'], ['own_site', 'sweep', 'acmebank.test'], ['press', 'brief', 'news.test']]);
  assert.deepEqual(j.sources.map((s) => s.ref), ['acme-bank:F1', 'fdic:99999:F1', 'acme-bank:F2']);
  assert.equal(j.seat, 'chief_credit_officer');
  assert.equal(j.accountId, 'acme-bank', 'the account at this bank whose person this is');
  assert.equal(j.firstSeen, '2026-11-20');
  assert.equal(j.lastSeen, '2026-12-01');
  assert.ok(j.sources.every((s) => s.quoteChecked === true));
  assert.equal(j.sources[1].pageDate, '2026-09');
  const s = by(d, 'Sam Example');
  assert.deepEqual(s.sources.map((x) => [x.kind, x.host]), [['filing', 'sec.gov'], ['press', 'news.test']], 'a sec.gov page under a confirmed filer is a filing');
  assert.equal(s.seat, 'special_assets');
  assert.equal(s.accountId, null);
  assert.equal(by(d, 'Robin Lee').sources[0].kind, 'event', 'a page from the forum event list');
});

test('only a verified quote counts: an unchecked finding or fact, a board finding, and a person who works for another firm are left out', () => {
  const d = build(world()).doc;
  const names = d.people.map((p) => p.name);
  for (const left of ['Taylor Placeholder', 'Morgan Director', 'Riley Elsewhere', 'Quinn Unchecked']) assert.ok(!names.includes(left), left);
});

test('a filing under a filer nobody confirmed is refused, and counted, not classed as press', () => {
  const dir = world({ research: false });
  put(dir, 'sources/edgar/filers.json', {});
  const r = build(dir);
  assert.equal(r.summary.dropped.filerNotConfirmed, 1);
  assert.ok(!by(r.doc, 'Sam Example'), 'the only page for Sam Example was that filing');
  assert.deepEqual(r.summary.refusedHosts, [{ host: 'sec.gov', reason: 'filerNotConfirmed', count: 1 }], 'returned to the person running the build');
  assert.deepEqual(r.doc.refused, { filerNotConfirmed: 1 }, 'the document keeps a count by reason and no host');
  assert.doesNotMatch(JSON.stringify(r.doc), /sec\.gov/);
});

test('the same name at another bank is another key, and a directory never holds another bank\'s people', () => {
  const dir = world();
  build(dir);
  const other = buildPeople({ dir, institutionKey: OTHER, rules: R, now: NOW }).doc;
  assert.deepEqual(other.people.map((p) => p.name), ['Jordan Sample']);
  assert.notEqual(other.people[0].key, by(doc(dir), 'Jordan Sample').key);
  assert.equal(other.people[0].key, keyOf('Jordan Sample', OTHER));
  assert.equal(other.people[0].seat, 'president_ceo');
  assert.equal(other.people[0].accountId, 'other-bank');
  assert.deepEqual(other.people[0].sources.map((s) => s.host), ['samplebank.test']);
});

test('no quote is stored, so a quote with an email address or a number leaves nothing behind; a title with one refuses its source whole', () => {
  const dir = world();
  const r = readJson(join(dir, 'research/acme-bank.json'));
  r.findings[3].quote = 'Pat Example, Vice President, pat@acmebank.test, 303-555-0142';
  put(dir, 'research/acme-bank.json', r);
  const first = build(dir);
  assert.ok(by(first.doc, 'Pat Example'), 'the page still names them');
  assert.doesNotMatch(JSON.stringify(first.doc), /@|555-0142|"quote"/);
  r.findings[3].entities[0].role = 'Vice President, pat@acmebank.test';
  put(dir, 'research/acme-bank.json', r);
  const out = build(dir);
  assert.equal(out.summary.dropped.personal, 1);
  assert.doesNotMatch(JSON.stringify(out.doc), /@/);
});

// ---- State, computed on read ---------------------------------------------------------------------------------------------------------
test('state is computed on read and never stored: candidate, sourced, corroborated, on an account, stale', () => {
  const d = build(world()).doc;
  const st = (n, today = '2026-12-09') => personState(by(d, n), { today, rules: R });
  assert.equal(st('Sam Example').state, 'corroborated', 'a filing and a press page on different hosts');
  assert.equal(st('Jordan Sample').state, 'corroborated');
  assert.deepEqual(st('Jordan Sample').badges, ['corroborated', 'on an account']);
  assert.equal(st('Jordan Sample').badge, 'on an account');
  assert.equal(st('Pat Example').state, 'sourced', 'one own-site page');
  assert.equal(st('Robin Lee').state, 'candidate', 'an event page only');
  const one = { sources: [{ kind: 'press', host: 'a.test' }, { kind: 'press', host: 'b.test' }], lastSeen: '2026-12-01', accountId: null };
  assert.equal(personState(one, { today: '2026-12-09', rules: R }).state, 'candidate', 'two hosts are not enough without an own-site page or a filing');
  const twoSame = { sources: [{ kind: 'own_site', host: 'a.test' }, { kind: 'own_site', host: 'a.test' }], lastSeen: '2026-12-01' };
  assert.equal(personState(twoSame, { today: '2026-12-09', rules: R }).state, 'sourced', 'two pages on one host are one host');
  assert.equal(personState({ sources: [{ kind: 'regulator', host: 'fdic.gov' }], lastSeen: '2026-12-01' }, { today: '2026-12-09', rules: R }).state, 'sourced', 'a regulator\'s page makes a person sourced');
  // Stale: the newest page's own date (else the day it was read) is more than refreshDays old. Pat Example's page is dated 2026-10-01.
  assert.equal(st('Pat Example', '2026-12-30').stale, false, '90 days after 2026-10-01');
  const late = st('Pat Example', '2026-12-31');
  assert.equal(late.stale, true);
  assert.equal(late.badge, 'stale');
  assert.deepEqual(late.badges, ['sourced', 'stale']);
  const undated = { sources: [{ kind: 'own_site', host: 'a.test', pageDate: '', retrievedAt: '2026-11-20' }] };
  assert.equal(personState(undated, { today: '2027-02-17', rules: R }).stale, false, 'no page date: from the day it was read');
  assert.equal(personState(undated, { today: '2027-02-19', rules: R }).stale, true);
  assert.equal(personState({ sources: [{ kind: 'own_site', host: 'a.test', pageDate: '2020-05', retrievedAt: '2026-12-01' }] }, { today: '2026-12-09', rules: R }).stale, true, 'a page dated years ago is stale though read lately');
  assert.doesNotMatch(JSON.stringify(d), /"state"|"stale"|corroborated/, 'nothing computed is stored');
});

// ---- Rejected, suppressed, blocked -------------------------------------------------------------------------------------------------
test('a rejected person is removed, kept as a hash, and not proposed again; by is required', () => {
  const dir = world();
  const d = build(dir).doc;
  const k = by(d, 'Robin Lee').key;
  assert.throws(() => rejectPerson({ dir, institutionKey: KEY, key: k, by: '' }), /who rejected the person/);
  assert.throws(() => rejectPerson({ dir, institutionKey: KEY, key: 'Robin Lee', by: 'Pat Example' }), /not a person key/);
  assert.throws(() => rejectPerson({ dir, institutionKey: KEY, key: keyOf('Nobody Here'), by: 'Pat Example' }), /No person with that key/);
  rejectPerson({ dir, institutionKey: KEY, key: k, by: 'Pat Example' });
  const after = doc(dir);
  assert.ok(!after.people.some((p) => p.key === k));
  assert.deepEqual(after.rejected, [...new Set([k, ...storedKeys('Robin Lee', KEY)])].sort(), 'the rejected list holds the record key and the guard\'s keys for the name');
  assert.doesNotMatch(JSON.stringify(after), /Robin Lee/);
  assert.throws(() => rejectPerson({ dir, institutionKey: KEY, key: k, by: 'Pat Example' }), /already rejected/);
  const again = build(dir);
  assert.ok(!again.doc.people.some((p) => p.key === k), 'a later build does not propose them');
  assert.deepEqual(again.doc.rejected, [...new Set([k, ...storedKeys('Robin Lee', KEY)])].sort(), 'the rejected list survives a rebuild');
  assert.equal(again.summary.dropped.rejected, 1);
  const log = readFileSync(join(dir, 'audit.jsonl'), 'utf8');
  assert.match(log, /"type":"people_rejected"/);
  assert.doesNotMatch(log, /Robin|sha256/, 'the audit line holds no name and no hash');
  assert.throws(() => rejectPerson({ dir: makeDir(), institutionKey: KEY, key: k, by: 'Pat Example' }), /no directory for fdic:99999 yet/);
});

test('a suppressed person is never written, and is taken out of a directory that already held them', () => {
  const dir = world();
  build(dir);
  assert.ok(by(doc(dir), 'Sam Example'));
  put(dir, 'suppression.json', { entries: [{ type: 'person', hashes: personHashes('Sam Example', [BANK, KEY]), reason: 'deletion_request', added: '2026-12-09' }] });
  const d = build(dir);
  assert.ok(!d.doc.people.some((p) => /Sam Example/.test(p.name)));
  assert.ok(d.summary.dropped.suppressed >= 2);
  assert.doesNotMatch(JSON.stringify(doc(dir)), /Sam Example/);
  assert.ok(by(d.doc, 'Jordan Sample'), 'others are untouched');
  // A plain entry (the name) is caught the same way.
  const dir2 = world();
  put(dir2, 'suppression.json', { entries: [{ type: 'person', value: 'Jordan Sample', reason: 'asked' }] });
  const d2 = build(dir2).doc;
  assert.ok(!d2.people.some((p) => p.name === 'Jordan Sample'));
  assert.doesNotMatch(JSON.stringify(d2), /Jordan/);
});

const viaPage = (id, url, quote, name, role) => finding(id, { source_url: url, quote, published: '2026-11-01', entities: [person(name, role)] });

test('a source on LinkedIn, a social site or a data broker is refused, even in a stored finding or a stored directory, and a LinkedIn address is never stored', () => {
  const sam = (id, url) => viaPage(id, url, 'Sam Example, Head of Special Assets, Acme Community Bank', 'Sam Example', 'Head of Special Assets');
  const dir = world({ extraFindings: [
    sam('F20', 'https://uk.linkedin.com/in/sam-example'),
    sam('F21', 'https://www.zoominfo.com/p/sam-example'),
    sam('F22', 'https://x.com/sam'),
    viaPage('F23', 'https://news.test/a-page', 'Lee Newcomer, Chief Financial Officer, Acme Community Bank. Profile: https://www.linkedin.com/in/lee-newcomer', 'Lee Newcomer', 'Chief Financial Officer'),
    viaPage('F24', 'https://news.test/alex', 'Alex Fine, Treasurer, Acme Community Bank, see alex.com for more', 'Alex Fine', 'Treasurer'),
  ] });
  const r = build(dir);
  assert.doesNotMatch(JSON.stringify(r.doc), /linkedin|zoominfo|x\.com\/sam|lnkd/i);
  assert.equal(r.summary.dropped.blockedHost, 4, 'the profile, the broker, the social page and the one in the brief (F5)');
  assert.equal(r.summary.dropped.blockedText, 1, 'the quote that carries a profile address');
  assert.deepEqual(r.summary.refusedHosts, [], 'a blocked site is counted, never written into the document');
  assert.ok(!r.doc.people.some((p) => p.name === 'Lee Newcomer'), 'a page whose quote carries a LinkedIn address is refused whole');
  assert.ok(r.doc.people.some((p) => p.name === 'Alex Fine'), '"alex.com" is not "x.com"');
  assert.deepEqual(by(r.doc, 'Sam Example').sources.map((s) => s.host), ['sec.gov', 'news.test']);
  // A directory edited by hand, or built before a site was blocked, is cleaned on the next build and on every read.
  const d = doc(dir);
  d.people[0].sources.push({ ...d.people[0].sources[0], url: 'https://www.linkedin.com/in/hand-edited', host: 'linkedin.com', kind: 'press' });
  d.people.push({ key: keyOf('Only Linkedin'), name: 'Only Linkedin', title: 'CEO', seat: null, sources: [{ ...d.people[0].sources[0], url: 'https://linkedin.com/in/only', host: 'linkedin.com' }], firstSeen: '2026-11-01', lastSeen: '2026-11-01', accountId: null });
  put(dir, 'people/fdic-99999.json', d);
  const read = readPeople({ dir, institutionKey: KEY, rules: R });
  assert.doesNotMatch(JSON.stringify(read), /linkedin/i, 'a read leaves it out');
  assert.ok(!read.people.some((p) => p.name === 'Only Linkedin'));
  assert.doesNotMatch(JSON.stringify(seatTable({ dir, institutionKey: KEY, rules: R, today: '2026-12-09' }).seats), /hand-edited/);
  build(dir);
  assert.doesNotMatch(readFileSync(join(dir, 'people/fdic-99999.json'), 'utf8'), /linkedin/i, 'a build rewrites it clean');
  // The floor holds even if models.json lost its list.
  const bare = { ...R, models: { research: { fetchBlockedDomains: [] } } };
  assert.doesNotMatch(JSON.stringify(buildPeople({ dir, institutionKey: KEY, rules: bare, now: NOW }).doc), /linkedin/i);
  assert.equal(cleanDoc({ people: [{ key: 'k', sources: [{ url: 'https://www.facebook.com/x', quote: '' }] }] }, R).people.length, 0, 'a social site is blocked by models.json');
});

// ---- Idempotence, staleness, the data it needs --------------------------------------------------------------------------------------
test('rebuilding is idempotent, keeps firstSeen and the rejected list, and never deletes a person only because the brief no longer names them', () => {
  const dir = world();
  const first = build(dir).doc;
  assert.deepEqual(build(dir).doc, first, 'the same inputs and the same time give the same document');
  const later = build(dir, { now: new Date('2027-03-20T12:00:00Z') }).doc;
  assert.deepEqual({ ...later, builtAt: first.builtAt }, first, 'a later build changes only builtAt');
  rejectPerson({ dir, institutionKey: KEY, key: by(first, 'Robin Lee').key, by: 'Pat Example' });
  // The brief is re-run and no longer names Sam Example or Jordan Sample; the sweep is gone too.
  const r = readJson(join(dir, 'research/acme-bank.json'));
  r.date = '2027-02-01';
  r.findings = r.findings.filter((f) => !/Sam Example|Jordan Sample/.test(f.quote));
  put(dir, 'research/acme-bank.json', r);
  rmSync(join(dir, 'sweeps', 'fdic-99999.json'));
  const after = build(dir, { now: new Date('2027-03-20T12:00:00Z') }).doc;
  for (const n of ['Jordan Sample', 'Sam Example']) assert.deepEqual(by(after, n), by(first, n), `${n} is kept as it was`);
  assert.ok(storedKeys('Robin Lee', KEY).every((h) => after.rejected.includes(h)));
  assert.equal(by(after, 'Pat Example').lastSeen, '2027-02-01', 'a person the new brief still names is seen again');
  assert.equal(by(after, 'Pat Example').firstSeen, '2026-11-20', 'and keeps the date they were first seen');
  const t = seatTable({ dir, institutionKey: KEY, rules: R, today: '2027-03-20' });
  const sam = t.seats.find((s) => s.id === 'special_assets').holders[0];
  assert.equal(sam.stale, true, 'they go stale instead');
  assert.equal(t.seats.find((s) => s.id === 'chief_credit_officer').holders[0].badge, 'stale');
});

test('a bank with no account, no sweep and no directory has nothing to build from, in plain words; a sweep alone is enough', () => {
  const dir = makeDir();
  put(dir, 'suppression.json', { entries: [] });
  assert.throws(() => build(dir), /Nothing to build fdic:99999 from/);
  assert.throws(() => peopleRel('acme'), /not a bank key/);
  const dir2 = world({ research: false });
  rmSync(join(dir2, 'accounts/acme-bank.json'));
  const d = build(dir2).doc;
  assert.deepEqual(d.people.map((p) => p.name), ['Jordan Sample', 'Sam Example']);
  assert.ok(d.people.every((p) => p.accountId === null));
  assert.deepEqual(bankKeysWithAccounts(world()), [OTHER, KEY].sort());
});

test('a unit of work with exactly the narrowed load list can build, and one document short fails loudly', async () => {
  const dir = world();
  const snap = snapshotFromDir(dir);
  const ids = accountsAt(dir, KEY).map((a) => a.id);
  assert.deepEqual(ids, ['acme-bank']);
  const loads = peopleLoads('build', KEY, ids);
  assert.ok(loads.includes('research/acme-bank.json') && loads.includes('sweeps/fdic-99999.json') && loads.includes('people/fdic-99999.json') && loads.includes('accounts/acme-bank.json'));
  assert.ok(!loads.includes('research/other-bank.json') && !loads.includes('accounts/other-bank.json'), 'one bank only');
  const run = (list) => withUnitOfWork({ load: async () => snap, flush: async () => {} }, list, (root) => buildPeople({ dir: root, institutionKey: KEY, rules: R, now: NOW, accountIds: ids }));
  const { result, plan } = await run(loads);
  assert.equal(result.summary.people, 4);
  assert.deepEqual(plan.docs.map((d) => d.path), ['people/fdic-99999.json']);
  await assert.rejects(() => run(loads.filter((p) => !p.startsWith('sweeps/'))), /was not loaded/);
  assert.deepEqual(peopleLoads('show', KEY), ['people/fdic-99999.json', 'suppression.json'], 'the directory and the suppression list: a person suppressed after a build is hidden on read');
  assert.throws(() => peopleLoads('nothing', KEY), /Unknown people action/);
});

// ---- The seat table ------------------------------------------------------------------------------------------------------------------
test('the seat table has one row per seat, holders with state and sources, "nobody found yet", and the unplaced people', () => {
  const dir = world();
  build(dir);
  const t = seatTable({ dir, institutionKey: KEY, rules: R, today: '2026-12-09' });
  assert.deepEqual(t.seats.map((s) => s.id), R.contacts.seats.map((s) => s.id));
  assert.equal(t.bankName, BANK);
  assert.equal(t.built, true);
  const cco = t.seats.find((s) => s.id === 'chief_credit_officer');
  assert.equal(cco.holders.length, 1);
  assert.deepEqual([cco.holders[0].name, cco.holders[0].title, cco.holders[0].state, cco.holders[0].sourceCount, cco.holders[0].kinds, cco.holders[0].lastSeen], ['Jordan Sample', 'Chief Credit Officer', 'corroborated', 3, ['own_site', 'press'], '2026-12-01']);
  assert.equal(cco.nobody, false);
  assert.equal(t.seats.find((s) => s.id === 'chief_financial_officer').nobody, true);
  assert.deepEqual(t.unplaced.map((u) => u.name), ['Pat Example']);
  assert.equal(t.seats.find((s) => s.id === 'president_ceo').nobody, true, 'a name seen only on an event page is not the holder of the seat');
  assert.deepEqual(t.candidates.map((c) => [c.name, c.seatLabel, c.linkedInUrl]), [['Robin Lee', 'President or chief executive (small bank)', null]], 'a candidate is shown apart, and gets no LinkedIn link');
  const text = renderPeople(t);
  assert.match(text, /Chief financial officer: nobody found yet/);
  assert.match(text, /Jordan Sample, Chief Credit Officer {2}\[corroborated, on an account\]/);
  assert.match(text, /The bank's own site: acmebank.test, page dated 2026-10-01, read 2026-11-20/);
  assert.doesNotMatch(text, /leads credit administration|"/, 'no quote is stored, so none is shown');
  assert.match(text, /Not placed in a seat \(the title equals none of the forms listed for a seat\)\n {2}Pat Example, Vice President/);
  assert.match(text, /Candidates \(seen only on pages that do not make them the holder of a seat; not offered a LinkedIn search\)\n {2}Seat by title: President or chief executive \(small bank\)\n {2}Robin Lee, Chief Executive Officer {2}\[candidate\]/);
  // No directory yet: every seat says nobody found yet, and the page says how to build one.
  const none = seatTable({ dir: makeDir(), institutionKey: KEY, rules: R, today: '2026-12-09' });
  assert.equal(none.built, false);
  assert.ok(none.seats.every((s) => s.nobody) && !none.unplaced.length);
  assert.match(renderPeople(none), /No directory yet. Build it: outbound people build --bank fdic:99999/);
  assert.equal(seatTableFrom({ doc: null, rules: R, institutionKey: KEY }).built, false);
});

test('holders are ordered by how well they are sourced, then by how lately they were seen', () => {
  const d = build(world()).doc;
  const pat = by(d, 'Pat Example');
  Object.assign(pat, { seat: 'president_ceo', title: 'President' });
  pat.sources.forEach((x) => Object.assign(x, { title: 'President', seat: 'president_ceo' }));
  const more = (name, lastSeen) => ({ ...structuredClone(pat), key: keyOf(name), name, lastSeen, sources: pat.sources.map((x) => ({ ...x, name })) });
  d.people.push(more('Lee Example', '2026-12-05'), more('Kim Example', '2026-12-08'));
  const t = seatTableFrom({ doc: d, rules: R, today: '2026-12-09' });
  assert.deepEqual(t.seats.find((x) => x.id === 'president_ceo').holders.map((h) => h.name), ['Kim Example', 'Lee Example', 'Pat Example']);
});

// ---- The LinkedIn link: by hand only -------------------------------------------------------------------------------------------------
test('the LinkedIn search link is built only for a record with a public source, URL-encoded, and is never stored', () => {
  const p = { name: 'Jordan Sample', sources: [{ url: 'https://acmebank.test/leadership' }] };
  assert.equal(linkedInSearchUrl(p, BANK), 'https://www.linkedin.com/search/results/people/?keywords=Jordan%20Sample%20Acme%20Community%20Bank');
  assert.equal(new URL(linkedInSearchUrl({ name: 'Dana O\'Neil & Co', sources: p.sources }, 'Bank & Trust, N.A.')).searchParams.get('keywords'), 'Dana O\'Neil & Co Bank & Trust, N.A.');
  assert.equal(linkedInSearchUrl({ name: 'Jordan Sample', sources: [] }, BANK), null, 'nothing for a person with no source');
  assert.equal(linkedInSearchUrl({ name: 'Jordan Sample' }, BANK), null);
  assert.equal(linkedInSearchUrl({ name: 'Jordan Sample', sources: [{ url: 'https://www.linkedin.com/in/x' }] }, BANK), null, 'a LinkedIn page is not a public source');
  assert.equal(linkedInSearchUrl({ name: 'Jordan Sample', sources: [{ url: 'not a url' }] }, BANK), null);
  assert.equal(linkedInSearchUrl(p, ''), null);
  assert.equal(linkedInSearchUrl({ sources: p.sources }, BANK), null);
  const dir = world();
  build(dir);
  assert.doesNotMatch(readFileSync(join(dir, 'people/fdic-99999.json'), 'utf8'), /linkedin|keywords/i);
  const t = seatTable({ dir, institutionKey: KEY, rules: R, today: '2026-12-09' });
  const rows = [...t.seats.flatMap((s) => s.holders), ...t.unplaced];
  assert.ok(rows.length && rows.every((r) => r.linkedInUrl?.startsWith('https://www.linkedin.com/search/results/people/?keywords=')), 'computed when the table is made');
  assert.ok(rows.every((r) => r.sourceCount > 0), 'and only for a person who has a source');
});

test('no code path requests a page: the module has no network call, and building and reading with the network closed still work', () => {
  const src = readFileSync(join(REPO, 'src/people.mjs'), 'utf8');
  assert.doesNotMatch(src, /\bfetch\b|node:https?|node:net|XMLHttpRequest|undici|WebSocket|child_process/);
  assert.doesNotMatch(src, /from '\.\/(model|research|draft|retrieval|sources)\//, 'it imports no module that asks a model or the network, except the host check');
  assert.doesNotMatch(src, /callJson|callResearch|callAgent|searchPerplexity/);
  const real = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = () => { calls++; throw new Error('the network is closed'); };
  try {
    const dir = world();
    build(dir);
    seatTable({ dir, institutionKey: KEY, rules: R, today: '2026-12-09' });
    linkedInSearchUrl({ name: 'Jordan Sample', sources: [{ url: 'https://acmebank.test/x' }] }, BANK);
    rejectPerson({ dir, institutionKey: KEY, key: by(doc(dir), 'Robin Lee').key, by: 'Pat Example' });
  } finally { globalThis.fetch = real; }
  assert.equal(calls, 0);
});

test('personKey is the guard\'s hash scheme over the strict form, and differs by bank', () => {
  assert.equal(personKey('Jordan Sample', KEY), personHashesStored('jordan sample', [KEY])[0]);
  assert.equal(personKey('Sample, Jordan', KEY), personKey('Jordan Sample', KEY), 'one comma, both sides only name words, a short left side: right then left');
  assert.notEqual(personKey('Sample Jordan', KEY), personKey('Jordan Sample', KEY), 'without a comma the written order is kept');
  assert.equal(personKey('Dr. Jordan Sample', KEY), personKey('jordan sample', KEY), 'an honorific does not make another person');
  assert.notEqual(personKey('Jordan A. Sample', KEY), personKey('Jordan B. Sample', KEY), 'an initial is kept: two initials, two people');
  assert.notEqual(personKey('Li Wei', KEY), personKey('Wei Li', KEY), 'the written order is kept');
  assert.notEqual(personKey('Jordan Sample MBA', KEY), personKey('Jordan Sample', KEY), 'a trailing credential is not dropped here: it is its own strict name');
  assert.notEqual(personKey('Jordan Sample Jr.', KEY), personKey('Jordan Sample', KEY), 'a generational suffix is kept');
  assert.notEqual(personKey('Jordan Sample', KEY), personKey('Jordan Sample', OTHER));
  assert.equal(personKey('', KEY), null);
});
