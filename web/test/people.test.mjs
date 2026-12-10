// The "People at this bank" card (docs/people-directory.md): web/lib/people-view.mjs, the op in web/lib/ops.mjs and the card's source, against the
// repository's fake Supabase REST API and the engine's own functions. Invented names only; no network, no browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakePostgrest } from '../../test/postgrest-fake.mjs';
import { platformClient } from '../../src/platform/client.mjs';
import { snapshotFromDir } from '../../src/uow.mjs';
import { buildPeople, seatTableFrom, linkedInSearchUrl } from '../../src/people.mjs';
import { personHashesStored } from '../../src/guard.mjs';
import { world, rules, KEY, NOW, BANK } from '../../test/people-kit.mjs';
import { finding, person } from '../../test/people-kit.mjs';
import { put } from '../../test/kit.mjs';
import * as ops from '../lib/ops.mjs';
import { peopleCard, holderView, sourceLine, safeHref, linkedInLink, LINKEDIN_LABEL, NOBODY, PEOPLE_CONTEXT, NOT_BUILT, SUPPRESSION_LINE, DAMAGED_LINE } from '../lib/people-view.mjs';

const URL_ = 'https://example-project.supabase.test';
const PAT = 'user:pat@example.test';
const R = rules();
const TODAY = '2026-12-09';
const builtTable = () => { const dir = world(); const { doc } = buildPeople({ dir, institutionKey: KEY, rules: R, now: NOW }); return { dir, doc, table: seatTableFrom({ doc, rules: R, today: TODAY, institutionKey: KEY }) }; };
const rowOf = (card, id) => card.rows.find((r) => r.id === id);

// ---- The view: pure ------------------------------------------------------------------------------------------------------------------
test('one row per seat with the holder\'s name, title as written, state badges, sources with links and when last seen; an empty seat says nobody found yet', () => {
  const { table } = builtTable();
  const c = peopleCard(table);
  assert.equal(c.title, 'People at this bank');
  assert.equal(c.built, true);
  assert.deepEqual(c.rows.map((r) => r.id), R.contacts.seats.map((s) => s.id), 'every seat of contacts.json, in its order');
  const cco = rowOf(c, 'chief_credit_officer');
  assert.equal(cco.empty, false);
  const j = cco.holders[0];
  assert.deepEqual([j.name, j.title], ['Jordan Sample', 'Chief Credit Officer']);
  assert.deepEqual(j.badges.map((b) => b.label), ['Corroborated', 'On an account']);
  assert.ok(j.badges.every((b) => b.help.length > 10), 'each badge says what it means');
  assert.equal(j.sourceLine, '3 sources: the bank\'s own site and a press article or another page');
  assert.deepEqual(j.sources.map((s) => [s.href, s.host, s.date]), [
    ['https://acmebank.test/leadership', 'acmebank.test', 'page dated 2026-10-01'],
    ['https://www.acmebank.test/team/jordan', 'acmebank.test', 'page dated 2026-09'],
    ['https://news.test/acme-names-credit-chief', 'news.test', 'page dated 2026-11-02']]);
  assert.equal(j.lastSeen, 'Last seen December 1, 2026');
  const cfo = rowOf(c, 'chief_financial_officer');
  assert.equal(cfo.empty, true);
  assert.equal(cfo.nobody, NOBODY);
  assert.equal(NOBODY, 'Nobody found yet');
  assert.deepEqual(c.unplaced.map((h) => h.name), ['Pat Example'], 'then the unplaced people');
  assert.deepEqual(c.candidates.map((h) => [h.name, h.seatLabel, h.linkedIn]), [['Robin Lee', 'President or chief executive (small bank)', null]], 'a candidate is shown apart, under its own heading, with no LinkedIn link');
  assert.ok(!rowOf(c, 'president_ceo').holders.length && rowOf(c, 'president_ceo').empty, 'and is never the person in the seat');
  assert.match(c.candidatesNote, /not shown as the person in a seat/);
  assert.equal(c.unplaced[0].title, 'Vice President', 'the title as the source writes it');
  assert.match(c.context, /for the firm's principals only/);
  assert.equal(c.context, PEOPLE_CONTEXT);
  assert.match(c.builtLine, /^Directory built December 9, 2026\.$/);
  assert.equal(c.count, 4);
  assert.deepEqual(c.legend.map((l) => l.label), ['Candidate', 'Sourced', 'Corroborated', 'On an account', 'Roles disagree', 'Stale'], 'the badges are explained on the card, not on hover');
});

test('a person with no title is said to have none, a stale person says so, and a candidate is not shown as sourced', () => {
  const { doc } = builtTable();
  const robin = doc.people.find((p) => p.name === 'Robin Lee');
  robin.title = '';
  robin.sources.forEach((x) => { x.title = ''; });
  const t = seatTableFrom({ doc, rules: R, today: '2027-06-01', institutionKey: KEY });
  const h = holderView([...t.seats.flatMap((s) => s.holders), ...t.unplaced, ...t.candidates].find((x) => x.name === 'Robin Lee'));
  assert.equal(h.title, 'No title given');
  assert.equal(h.titleKnown, false);
  assert.deepEqual(h.badges.map((b) => b.id), ['candidate', 'stale']);
  assert.match(h.badges[1].help, /Not seen again recently/);
  assert.equal(sourceLine({ sourceCount: 1, kinds: ['event'] }), '1 source: an event page');
  assert.equal(sourceLine({ sourceCount: 2, kinds: ['own_site', 'filing'] }), '2 sources: the bank\'s own site and a filing');
  assert.equal(sourceLine({ sourceCount: 3, kinds: ['own_site', 'filing', 'press'] }), '3 sources: the bank\'s own site, a filing and a press article or another page');
});

test('the LinkedIn link is the engine\'s own search address, only for a person with a source, and opens in a new tab with no referrer', () => {
  const { table } = builtTable();
  const c = peopleCard(table);
  const all = [...c.rows.flatMap((r) => r.holders), ...c.unplaced];
  assert.ok(all.length === 3 && all.every((h) => h.linkedIn), 'offered for sourced or better');
  for (const h of all) {
    assert.equal(h.linkedIn.label, 'Search LinkedIn (opens in your browser; nothing comes back to this tool)');
    assert.equal(h.linkedIn.label, LINKEDIN_LABEL);
    assert.equal(h.linkedIn.target, '_blank');
    assert.equal(h.linkedIn.rel, 'noreferrer noopener');
    assert.ok(h.linkedIn.href.startsWith('https://www.linkedin.com/search/results/people/?keywords='));
  }
  assert.equal(all.find((h) => h.name === 'Jordan Sample').linkedIn.href, linkedInSearchUrl({ name: 'Jordan Sample', sources: [{ url: 'https://acmebank.test/x' }] }, BANK));
  // No source, no link; and a value that is not the engine's address is never a link.
  assert.equal(holderView({ key: 'k', name: 'No Source', badges: [], sourceCount: 0, sources: [], linkedInUrl: 'https://www.linkedin.com/search/results/people/?keywords=No%20Source%20Bank' }).linkedIn, null);
  assert.equal(linkedInLink('https://www.linkedin.com/in/someone'), null);
  assert.equal(linkedInLink('javascript:alert(1)'), null);
  assert.equal(linkedInLink('https://evil.test/https://www.linkedin.com/search/results/people/?keywords=x'), null);
  assert.equal(linkedInLink(null), null);
});

test('a stored address is a link only when it is plain http or https with no credentials', () => {
  assert.equal(safeHref('https://acmebank.test/leadership'), 'https://acmebank.test/leadership');
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'https://user:pw@acmebank.test/', 'not a url', '', null]) assert.equal(safeHref(bad), null, String(bad));
  const h = holderView({ key: 'k', name: 'Pat Example', badges: ['sourced'], sourceCount: 2, kinds: ['own_site'], sources: [{ url: 'javascript:alert(1)', host: 'x', kind: 'own_site' }, { url: 'https://acmebank.test/a', host: 'acmebank.test', kind: 'own_site', pageDate: '' }] });
  assert.deepEqual(h.sources.map((s) => [s.href, s.date]), [['https://acmebank.test/a', 'page undated']]);
});

test('with no directory built, every seat says nobody found yet and the card says how it is built, in plain words; with no table, no card', () => {
  const t = seatTableFrom({ doc: null, rules: R, today: TODAY, institutionKey: KEY });
  const c = peopleCard(t);
  assert.equal(c.built, false);
  assert.ok(c.rows.every((r) => r.empty && r.nobody === 'Nobody found yet'));
  assert.deepEqual(c.unplaced, []);
  assert.equal(c.builtLine, `${NOT_BUILT} fdic:99999`);
  assert.equal(peopleCard(null), null);
  assert.equal(peopleCard({}), null);
});

test('a record whose pages disagree says so and shows each title with its page date; refused pages are counted for a principal', () => {
  const { doc } = builtTable();
  const pat = doc.people.find((p) => p.name === 'Pat Example');
  pat.sources[0].title = 'Chief Credit Officer';
  pat.sources.push({ ...pat.sources[0], url: 'https://acmebank.test/other', title: 'Treasurer', pageDate: '2025-02-01' });
  doc.refused = { unlisted: 2, signin: 1 };
  const c = peopleCard(seatTableFrom({ doc, rules: R, today: TODAY, institutionKey: KEY }));
  const h = rowOf(c, 'chief_credit_officer').holders.find((x) => x.name === 'Pat Example');
  assert.deepEqual(h.badges.map((b) => b.label), ['Sourced', 'Roles disagree']);
  assert.equal(h.disagreeNote, 'Sources name different roles.');
  assert.deepEqual(h.titles, ['Chief Credit Officer (page dated 2026-10-01, acmebank.test)', 'Treasurer (page dated 2025-02-01, acmebank.test)']);
  assert.equal(c.refusedLine, 'Refused at the last build (counts only): 2 press or event pages on hosts nobody listed; 1 sign-in, members-only or attendee pages.');
  assert.equal(peopleCard(seatTableFrom({ doc: { ...doc, refused: {} }, rules: R, today: TODAY })).refusedLine, '');
});

// ---- The page's data path ------------------------------------------------------------------------------------------------------------------
async function pageWorld({ build = true } = {}) {
  const dir = world();
  if (build) buildPeople({ dir, institutionKey: KEY, rules: R, now: NOW });
  const snap = snapshotFromDir(dir, ['people/']);
  const fake = fakePostgrest({ principals: ['pat@example.test'] });
  for (const [path, body] of Object.entries(snap.docs)) fake.docs.set(path, { path, kind: 'json', body, text: null, version: 1 });
  fake.docs.set('candidates/latest.json', { path: 'candidates/latest.json', kind: 'json', body: { runId: 'score-1', items: [] }, text: null, version: 1 });
  fake.candidates.set(KEY, { key: KEY, cert: '99999', name: BANK, tier: 'A', score: 50, metros: [], item: { key: KEY, name: BANK, tier: 'A', score: 50, signals: [], metros: [] } });
  fake.candidates.set('fdic:11111', { key: 'fdic:11111', cert: '11111', name: 'Sample Bank', tier: 'A', score: 40, metros: [], item: { key: 'fdic:11111', name: 'Sample Bank', tier: 'A', score: 40, signals: [], metros: [] } });
  const principals = [{ email: 'pat@example.test', name: 'Pat', active: true }];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    const token = String(init.headers?.Authorization ?? '').replace(/^Bearer /, '');
    if (init.method === 'GET' && u.pathname.endsWith('/principals')) return new Response(JSON.stringify(token === PAT ? principals : []), { status: 200 });
    return fake.fetchImpl(url, init);
  };
  const client = platformClient({ url: URL_, key: 'anon-key', accessToken: PAT, fetchImpl });
  return { client, fake, dir };
}

test('the bank page reads that bank\'s directory as the signed-in principal, and only that one document', async () => {
  const { client } = await pageWorld();
  const d = await ops.candidateDetail(client, KEY);
  assert.ok(d, 'the page loads');
  assert.equal(d.people.built, true);
  assert.equal(d.people.bankName, BANK);
  assert.equal(peopleCard(d.people).count, 3, 'read with the rules as shipped (no press or event host listed): Robin Lee\'s only page, an event page, no longer counts');
  const asked = [];
  const spy = { ...client, load: async (paths, ...rest) => { asked.push(paths); return client.load(paths, ...rest); } };
  const t = await ops.peopleDetail(spy, KEY);
  assert.deepEqual(asked, [['people/fdic-99999.json', 'suppression.json']], 'the one document and the suppression list, not the folder');
  assert.equal(t.built, true);
});

test('a bank with no directory gets a table of empty seats; a key that is not a bank, or a failed read, hides the card and nothing else', async () => {
  const { client } = await pageWorld();
  const other = await ops.candidateDetail(client, 'fdic:11111');
  assert.equal(other.people.built, false);
  assert.ok(peopleCard(other.people).rows.every((r) => r.empty));
  assert.equal(await ops.peopleDetail(client, 'not-a-bank'), null);
  const broken = { ...client, load: async () => { throw new Error('the database is down'); } };
  assert.equal(await ops.peopleDetail(broken, KEY), null);
});

test('a person suppressed after the build is hidden on the bank page, counted and never named; the card shows no quote and counts by reason', async () => {
  const { client, fake } = await pageWorld();
  const shown = (t) => [...t.seats.flatMap((x) => x.holders), ...t.unplaced, ...t.candidates].map((h) => h.name);
  assert.ok(shown(await ops.peopleDetail(client, KEY)).includes('Sam Example'));
  fake.docs.set('suppression.json', { path: 'suppression.json', kind: 'json', body: { entries: [{ type: 'person', hashes: personHashesStored('Sam Example', [BANK, KEY]), reason: 'deletion_request' }] }, text: null, version: 1 });
  const t = await ops.peopleDetail(client, KEY);
  assert.ok(!shown(t).includes('Sam Example'));
  const c = peopleCard(t);
  assert.equal(c.hiddenLine, '1 person or page hidden: on the suppression list.');
  assert.doesNotMatch(JSON.stringify(c), /Sam Example|"quote"/);
});

test('fail closed on the bank page: a suppression list that is not a list, or a directory document that is damaged, shows nobody and says why; a missing list is no suppressions', async () => {
  const { client, fake } = await pageWorld();
  const shown = (t) => [...t.seats.flatMap((x) => x.holders), ...t.unplaced, ...t.candidates].length;
  assert.ok(shown(await ops.peopleDetail(client, KEY)) > 0, 'no suppression document: nobody is suppressed');
  fake.docs.set('suppression.json', { path: 'suppression.json', kind: 'json', body: { entries: 'nope' }, text: null, version: 1 });
  const t = await ops.peopleDetail(client, KEY);
  const c = peopleCard(t);
  assert.deepEqual([t.suppressionUnreadable, shown(t), c.rows.length, c.unplaced.length, c.candidates.length], [true, 0, 0, 0, 0]);
  assert.equal(c.blocked, SUPPRESSION_LINE);
  fake.docs.set('suppression.json', { path: 'suppression.json', kind: 'json', body: { entries: [] }, text: null, version: 1 });
  for (const body of [{ people: 'x' }, { institutionKey: KEY, people: [], rejected: 'nope' }, [1]]) {
    fake.docs.set('people/fdic-99999.json', { path: 'people/fdic-99999.json', kind: 'json', body, text: null, version: 1 });
    const d = await ops.peopleDetail(client, KEY);
    assert.equal(d.damaged, true);
    assert.equal(peopleCard(d).blocked, DAMAGED_LINE);
    assert.equal(shown(d), 0);
  }
  const marked = seatTableFrom({ doc: { institutionKey: KEY, people: [], rejected: [], damaged: '2026-12-09' }, rules: R, today: TODAY, institutionKey: KEY });
  assert.match(peopleCard(marked).blocked, /could not be read on 2026-12-09 and was emptied during a deletion request/);
});

test('the card shows the marker beside the holder, a person placed in several seats once under each with a note, a candidate seat as "No confirmed holder", and the split-record note', () => {
  const dir = world({ research: false, sweep: false });
  put(dir, 'research/acme-bank.json', { account: 'acme-bank', date: '2026-11-20', mode: 'person', dropped: [], run: {}, findings: [
    finding('A', { source_url: 'https://acmebank.test/a', quote: 'q', entities: [person('Gale Demo', 'Interim Chief Credit Officer')] }),
    finding('B', { source_url: 'https://acmebank.test/b', quote: 'q', entities: [person('Hal Demo', 'Chief Credit Officer and Chief Lending Officer')] }),
    finding('C', { source_url: 'https://acmebank.test/c', quote: 'q', entities: [person('Kim A. Demo', 'President')] }), finding('D', { source_url: 'https://acmebank.test/d', quote: 'q', entities: [person('Kim B. Demo', 'President')] }),
    finding('E', { source_url: 'https://news.test/e', quote: 'q', entities: [person('Ivy Demo', 'Chief Financial Officer')] }),
  ] });
  const { doc } = buildPeople({ dir, institutionKey: KEY, rules: R, now: NOW });
  const c = peopleCard(seatTableFrom({ doc, rules: R, today: TODAY, institutionKey: KEY }));
  const cco = rowOf(c, 'chief_credit_officer'), clo = rowOf(c, 'chief_lending_officer'), cfo = rowOf(c, 'chief_financial_officer'), pres = rowOf(c, 'president_ceo');
  assert.equal(cco.holders.find((h) => h.name === 'Gale Demo').marker, 'interim');
  assert.deepEqual([cco, clo].map((r) => r.holders.some((h) => h.name === 'Hal Demo')), [true, true]);
  assert.equal(cco.holders.find((h) => h.name === 'Hal Demo').multiSeatNote, 'Listed under each seat its title names.');
  assert.deepEqual([cfo.empty, cfo.nobody], [true, 'No confirmed holder; 1 candidate below'], 'a seat with only a candidate never says nobody found');
  assert.equal(rowOf(c, 'sba_department').nobody, 'Nobody found yet');
  assert.deepEqual(pres.holders.map((h) => [h.name, h.sameAs]), [['Kim A. Demo', ['may be the same person as Kim B. Demo']], ['Kim B. Demo', ['may be the same person as Kim A. Demo']]]);
  assert.doesNotMatch(JSON.stringify(c), /"quote"/);
});

// ---- The card's source ---------------------------------------------------------------------------------------------------------------------
const WEB = fileURLToPath(new URL('..', import.meta.url));
const src = (f) => readFileSync(join(WEB, f), 'utf8');

test('the card is plain: one form (the rebuild button), no script, no request of its own; its links open safely', () => {
  const card = src('app/candidates/[key]/people.jsx');
  assert.doesNotMatch(card, /title=|<select|<textarea|onClick|onSubmit|'use server'|use client|dangerouslySetInnerHTML|<script|fetch\(|useEffect/);
  assert.deepEqual([card.match(/<form/g).length, card.match(/<button/g).length, card.match(/<input/g).length, card.match(/action=/g).length], [1, 1, 1, 1], 'exactly the rebuild form');
  assert.match(card, /if \(!c\) return null;/);
  assert.match(card, /target=\{h\.linkedIn\.target\} rel=\{h\.linkedIn\.rel\}/);
  assert.match(card, /target="_blank" rel="noreferrer noopener nofollow"/);
  assert.match(card, /<h2 id="h-people">/);
  assert.match(card, /aria-labelledby="h-people"/);
  const view = src('lib/people-view.mjs');
  assert.doesNotMatch(view, /fetch\(|\bimport\(|XMLHttpRequest|localStorage|document\./);
  assert.match(view, /target: '_blank', rel: 'noreferrer noopener'/);
  const record = src('app/candidates/[key]/bank-record.jsx');
  assert.match(record, /<PeopleCard table=\{people\} bankKey=\{item\.key\} job=\{peopleJob\} \/>/);
  assert.match(src('app/candidates/[key]/page.jsx'), /people=\{d\.people\}/);
  assert.match(src('app/candidates/[key]/page.jsx'), /await requirePrincipal\(\)[\s\S]*ctx\.denied\) return <NotAuthorized/, 'the page still checks the principal first');
  const ops_ = src('lib/ops.mjs');
  assert.match(ops_, /pe\.peopleLoads\('show', key\)/, 'the card reads exactly the one-document show list');
  assert.doesNotMatch(ops_.slice(ops_.indexOf('export async function peopleDetail'), ops_.indexOf('// The county rows')), /unitOfWork|writeJson|\.put\(|\.post\(/, 'and writes nothing');
});

test('the card has plain words for every refusal code, and a raw code never reaches the page', async () => {
  const { REFUSED_WORDS } = await import('../lib/people-view.mjs');
  for (const c of ['name', 'mixedScript', 'ipHost', 'unchecked', 'address', 'noKey', 'signin', 'departed']) assert.ok(REFUSED_WORDS[c], c);
  assert.ok(Object.values(REFUSED_WORDS).every((w) => !/^[a-z]+[A-Z]/.test(w)));
});
