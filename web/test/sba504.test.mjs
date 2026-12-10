// The SBA 504 page (web/lib/sba504-view.mjs, the ops in web/lib/ops.mjs, the pages' source), against the repository's fake Supabase REST API and
// the engine's own functions. Invented names only; no network, no browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakePostgrest } from '../../test/postgrest-fake.mjs';
import { platformClient } from '../../src/platform/client.mjs';
import { restReader } from '../lib/rest.mjs';
import { makeDir, put, loadJson } from '../../test/kit.mjs';
import { runSba504 } from '../../src/sources/sba504.mjs';
import { snapshotFromDir } from '../../src/uow.mjs';
import { fakeSba, Q1, Q2, INSTITUTIONS, row } from '../../test/sba504-fake.mjs';
import * as ops from '../lib/ops.mjs';
import {
  readQuery, parseDollars, queryOf, plainRefusal, filtersInWords, suggestName, yearsText, bankRows, reviewRows, loanRows, paging, quarterChanges, brandRows, changeSentences, savedRows, bankBlock, statusWord,
  spFromString, valuesOfFilters, dollars, titleCase, PAGE_SIZE, statusChoices, STATUS_CHOICES,
} from '../lib/sba504-view.mjs';

const URL_ = 'https://example-project.supabase.test';
const PAT = 'user:pat@example.test';
const NOW = new Date('2026-12-09T12:00:00Z');
const cfg = () => ({ ...structuredClone(loadJson('config.json').sba504), minIntervalMs: 0 });

async function world({ quarters = [Q1()], person = false } = {}) {
  const dir = makeDir(); put(dir, 'sources/fdic/institutions.json', INSTITUTIONS);
  if (person) quarters[0].now.push(row({ BorrName: 'Zephyrine Person Loan LLC', BorrStreet: '31 Quillon Person Lane', ThirdPartyLender_Name: 'Zelda Quentin Marbury' }));
  const site = fakeSba({ quarters });
  const r = await runSba504({ dir, sba504: cfg(), buybox: loadJson('buybox.json'), metros: loadJson('metros.json'), fetchImpl: site.fetchImpl, now: NOW, sleep: async () => {}, nowMs: () => 0 });
  assert.equal(r.outcome, 'ok', JSON.stringify(r));
  const snap = snapshotFromDir(dir, ['sba504/', 'sources/fdic/institutions.json']);
  const fake = fakePostgrest({ principals: ['pat@example.test'] });
  for (const [path, body] of Object.entries(snap.docs)) fake.docs.set(path, { path, kind: 'json', body, text: null, version: 1 });
  for (const [path, ls] of Object.entries(snap.logs)) for (const line of ls) fake.lines.push({ id: fake.lines.length + 1, path, line, by: 'x' });
  fake.candidates.set('fdic:101', { key: 'fdic:101', name: 'Example Hill Country Bank', tier: 'A', score: 50, metros: [] });
  const principals = [{ email: 'pat@example.test', name: 'Pat', active: true }];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    const token = String(init.headers?.Authorization ?? '').replace(/^Bearer /, '');
    if (init.method === 'GET' && u.pathname.endsWith('/principals')) return new Response(JSON.stringify(token === PAT ? principals : []), { status: 200 });
    return fake.fetchImpl(url, init);
  };
  const client = platformClient({ url: URL_, key: 'anon-key', accessToken: PAT, fetchImpl });
  const rest = restReader({ url: URL_, key: 'anon-key', accessToken: PAT, fetchImpl });
  return { fake, client, rest, dir };
}
const pg = (client, f, o) => ops.sba504Page(client, f && f.saved ? { saved: f.saved } : { filters: f }, o);
const streets = (d) => d.result.loans.map((l) => l.site.street).sort();

// ---- The view: pure ------------------------------------------------------------------------------------------------------------------
test('the form\'s URL becomes the engine\'s filters: empty boxes are not given, the default status is not sent, dollars read as people type them, the search can be rebuilt as a link', () => {
  assert.deepEqual(readQuery({}).filters, {});
  assert.deepEqual(readQuery({ sector: '', naics: '', state: '', min: '', status: 'active', page: '3' }).filters, {}, 'an untouched form is the standing view');
  const q = readQuery({ sector: 'hospitality', metro: ['19740', '29820'], min: '$2,000,000', max: '8M', status: 'paid-in-full', approvedFrom: '2015', lender: 'fdic:12345', brand: 'Example Inns', page: '2', bogus: 'x' });
  assert.deepEqual(q.filters, { sector: 'hospitality', metro: ['19740', '29820'], min: 2000000, max: 8000000, status: 'paid-in-full', approvedFrom: '2015', lender: 'fdic:12345', brand: 'Example Inns' });
  assert.equal(q.page, 2);
  assert.equal(readQuery({ metro: '19740' }).filters.metro[0], '19740');
  assert.equal(parseDollars('750k'), 750000); assert.equal(parseDollars('2.5m'), 2500000); assert.equal(parseDollars('lots'), 'lots');
  const link = queryOf(q.values);
  assert.deepEqual(readQuery(spFromString(link)).filters, q.filters, 'the link round-trips');
  assert.equal(queryOf(readQuery({}).values), '');
  assert.deepEqual(valuesOfFilters({ state: ['CO'], county: ['Denver'], status: ['all'] }).state, 'CO');
  assert.equal(readQuery({ saved: 'denver-paid' }).saved, 'denver-paid');
});

test('a refused filter is a plain sentence, never a flag or a file name', () => {
  for (const [msg, want] of [['Filter min must be a dollar amount from 0 to 10,000,000,000.', /^The smallest first mortgage must be a dollar amount/], ['A county needs exactly one state: --state XX --county NAME.', /A county needs exactly one state\. Give one state/],
    ['"x" is not a sector in the rule file (config.json sba504.sectors: hospitality).', /^"x" is not a sector in the rule file\.$/], ['The minimum first mortgage (5, the buy box\'s) is above the maximum (3). Give both when you leave the buy box\'s range.', /smallest first mortgage/],
    ['Unknown filter "colour". The filters are: sector, naics.', /asked for something this page does not offer/]]) {
    const s = plainRefusal(msg);
    assert.match(s, want, s);
    assert.doesNotMatch(s, /--|config\.json|Filter \w+/);
  }
});

test('filters in words, a name to suggest, the years a bank\'s projects span, the status words', () => {
  const f = { sectors: ['hospitality'], naicsPrefixes: ['7211'], place: { metros: ['19740', '29820'] }, firstMortgage: { minUsd: 1e6, maxUsd: 25e6 }, statuses: ['paid-in-full'], approved: { from: '2015', to: null }, chargedOff: {}, lender: 'fdic:12345', brand: null };
  assert.equal(filtersInWords(f, { metroLabel: (c) => ({ 19740: 'Denver', 29820: 'Las Vegas' })[c] }), 'Hotels and lodging · Denver and Las Vegas · first mortgage $1.0M to $25.0M · paid in full · approved from 2015 · lender: the bank fdic:12345');
  assert.match(filtersInWords({ ...f, sectors: ['NAICS 7225'], naicsPrefixes: ['7225'], place: { state: 'CO', counties: ['CLEAR CREEK'] } }), /^Industry codes 7225 · Clear Creek County, CO/);
  assert.equal(suggestName(readQuery({ state: 'ut', status: 'all', approvedFrom: '2015' }).values), 'ut-all-from-2015');
  assert.match(suggestName(readQuery({ brand: 'Example Inns & Suites!!' }).values), /^[a-z0-9-]+$/);
  assert.equal(suggestName({}), 'my-search');
  assert.deepEqual(yearsText({ 2015: { projects: 2 }, 2022: { projects: 1 } }), { range: '2015 to 2022', detail: '2015: 2, 2022: 1' });
  assert.equal(yearsText({}).range, 'Not stated');
  assert.deepEqual(['EXEMPT', 'COMMIT', 'PIF', 'CHGOFF', 'CANCLD', 'NOT FUNDED', null].map(statusWord), ['Active (disbursed)', 'Approved, not yet disbursed', 'Paid in full', 'Charged off', 'Cancelled', 'Never funded', 'Not stated']);
  assert.equal(titleCase('LOS ANGELES'), 'Los Angeles'); assert.equal(titleCase('McKinney'), 'McKinney'); assert.equal(dollars(2500000), '$2,500,000'); assert.equal(dollars(null), '–');
});

test('paging shows every row: the first 50, then the next, with the total; a page past the end is the last', () => {
  assert.deepEqual(paging(120, 1), { page: 1, pages: 3, size: PAGE_SIZE, from: 0, to: 50, total: 120, hasPrev: false, hasNext: true });
  assert.deepEqual([paging(120, 3).from, paging(120, 3).to, paging(120, 99).page], [100, 120, 3]);
  assert.deepEqual([paging(0, 1).pages, paging(0, 1).to], [1, 0]);
  const seen = new Set();
  for (let p = 1; p <= paging(120, 1).pages; p++) { const g = paging(120, p); for (let i = g.from; i < g.to; i++) seen.add(i); }
  assert.equal(seen.size, 120, 'no row is dropped');
});

test('what changed since the previous quarter: counts from the change log; the first read is a baseline, not news', () => {
  const lines = [{ asOf: '2026-12-31', kind: 'new', id: 'a' }, { asOf: '2026-12-31', kind: 'new', id: 'b' }, { asOf: '2026-12-31', kind: 'changed', id: 'c', field: 'status', old: 'EXEMPT', new: 'PIF' },
    { asOf: '2026-12-31', kind: 'changed', id: 'd', field: 'status', old: 'EXEMPT', new: 'PIF' }, { asOf: '2026-12-31', kind: 'changed', id: 'e', field: 'lender', old: 'x', new: 'x' }, { asOf: '2026-12-31', kind: 'unlisted', id: 'f' }, { asOf: '2026-09-30', kind: 'new', id: 'z' }];
  const c = quarterChanges(lines, '2026-12-31');
  assert.deepEqual([c.added, c.statusChanges, c.otherChanges, c.unlisted], [2, [{ from: 'Active (disbursed)', to: 'Paid in full', n: 2 }], 1, 1]);
  assert.match(changeSentences(c).join(' '), /2 new loans.*2 from active \(disbursed\) to paid in full.*1 loan is no longer in the SBA file/);
  const b = quarterChanges([{ asOf: '2026-09-30', kind: 'baseline', loans: 106 }], '2026-09-30');
  assert.match(changeSentences(b)[0], /first SBA file read: 106 loans are the starting list/);
  assert.match(changeSentences(quarterChanges([], '2026-09-30'))[0], /nothing for this file yet/);
});

test('the bank block: counts and dollars as approved, the notes, a link to the search filtered to that lender; nothing when the bank has none', () => {
  const file = { key: 'fdic:101', asOf: '2026-09-30', area: 'A holdings census.', notes: ['Amounts are as approved, not current balances.'], counts: { projects: 3, firstMortgageDollars: 7500000, largestFirstMortgage: 5000000, byMetro: { Denver: { projects: 2 }, Phoenix: { projects: 1 } }, byApprovalYear: { 2017: { projects: 2 }, 2020: { projects: 1 } } } };
  const b = bankBlock(file, 'fdic:101');
  assert.deepEqual([b.projects, b.dollars, b.largest, b.metros, b.years, b.href], [3, '$7,500,000', '$5,000,000', 'Denver (2), Phoenix (1)', '2017 to 2020', '/sba504?lender=fdic%3A101']);
  assert.deepEqual(b.notes, file.notes);
  assert.equal(bankBlock(null, 'fdic:1'), null);
  assert.equal(bankBlock({ counts: { projects: 0 } }, 'fdic:1'), null);
});

test('rows: a lender is shown as the file names it with how it matched; an unmatched or ambiguous lender is labelled as such; a person is never named', () => {
  const known = new Set(['fdic:101']);
  const rows = loanRows([{ id: 'a', site: { street: '1 Example Way', city: 'ANYTOWN', state: 'CO' }, projectCounty: 'DENVER', projectState: 'CO', metro: { label: 'Denver' }, franchise: { name: 'Example Inns' }, naics: { description: 'Hotels' }, firstMortgageDollars: 2500000, debentureDollars: 1500000,
    approvalDate: '2017-03-15', firstDisbursementDate: null, status: 'PIF', paidInFullDate: '2025-02-02', lender: { name: 'Example Hill Country Bank', city: 'Anytown', state: 'CO' }, lenderMatch: 'matched', bank: 'fdic:101' },
  { id: 'b', site: {}, status: 'EXEMPT', lender: { name: 'Sample Mesa Bank' }, lenderMatch: 'ambiguous', bank: null, firstSeenAsOf: '2026-12-31' }], { known, asOf: '2026-12-31' });
  assert.deepEqual([rows[0].city, rows[0].county, rows[0].first, rows[0].second, rows[0].disbursed, rows[0].status, rows[0].closed, rows[0].href], ['Anytown', 'Denver, CO', '$2,500,000', '$1,500,000', 'Not yet', 'Paid in full', 'Paid Feb 2, 2025', '/candidates/fdic%3A101']);
  assert.deepEqual([rows[1].match, rows[1].href, rows[1].newThisQuarter], ['Several banks have this name', null, true]);
  const rv = reviewRows([{ name: 'Sample Mesa Bank', city: 'Anytown', state: 'CO', status: 'ambiguous', projects: 1, firstMortgageDollars: 5e6, metros: ['Denver'], candidates: [{ name: 'Sample Mesa Bank', city: 'Anytown', state: 'CO' }] }, { name: 'Example Credit Union', status: 'unmatched', projects: 2, firstMortgageDollars: 1e6, metros: [] }]);
  assert.deepEqual(rv.map((x) => x.status), ['Several banks have this name', 'No bank in our list has this name']);
  const banks = bankRows([{ key: 'fdic:101', bank: { name: 'Example Hill Country Bank', city: 'Anytown', state: 'CO' }, projects: 2, firstMortgageDollars: 5e6, byMetro: { Denver: { projects: 2 } }, byApprovalYear: { 2017: { projects: 2 } } }], known);
  assert.deepEqual([banks[0].href, banks[0].years, banks[0].filterHref], ['/candidates/fdic%3A101', '2017', '/sba504?lender=fdic%3A101']);
  const saved = savedRows([{ path: 'sba504/searches/utah.json', name: 'utah', asOf: '2026-09-30', builtAt: '2026-12-09T10:00:00Z', filters: { sectors: ['hospitality'], place: { states: ['UT'] }, statuses: ['all'] }, counts: { projects: 4, firstMortgageDollars: 9e6 } }]);
  assert.deepEqual([saved[0].name, saved[0].href, saved[0].loans, saved[0].dollars, saved[0].asOf], ['utah', '/sba504?saved=utah', 4, '$9,000,000', 'September 30, 2026']);
});

// ---- The ops, against the fake API -----------------------------------------------------------------------------------------------------
test('no parameters: the standing list from the stored loans, with the quarter\'s change; the banks the app has a page for are known', async () => {
  const { client, rest } = await world();
  const d = await pg(client, {}, { rest });
  assert.equal(d.kind, 'standing');
  assert.equal(d.asOf, '2026-09-30');
  assert.deepEqual(streets(d), ['14 Quillon Brand Way', '16 Quillon Café Row', '4417 Quillon Way', '6 Quillon Mesa', '77 Mesa Drive'].sort());
  assert.deepEqual(d.result.totals.projects, 5);
  assert.ok(d.known.has('fdic:101'));
  assert.ok(d.notes.length === 5 && d.notes[0].includes('not current balances'));
  const c = quarterChanges(d.changeLines, d.asOf);
  assert.equal(c.baseline, true);
  assert.deepEqual(d.metros.map((m) => m.label).sort(), ['Austin', 'Denver', 'Las Vegas', 'Los Angeles', 'Phoenix', 'San Diego']);
});

test('the standing view carries the hotel brands roll-up (names whole, counts, matched banks, no address); a search has none; a long name is shortened with the whole name kept', async () => {
  const { client, rest } = await world();
  const d = await pg(client, {}, { rest });
  assert.ok(d.brands && d.brands.rows.length >= 1, 'the standing view has a brands roll-up');
  const t = brandRows(d.brands);
  const inns = t.rows.find((r) => r.name === 'Example Inns');
  assert.ok(inns && inns.projects >= 1 && inns.banks >= 1 && inns.family === null, 'an invented brand, not covered by any confirmed family');
  assert.equal(t.uncovered, t.rows.length, 'the shipped placeholders cover nothing');
  assert.ok(!JSON.stringify(d.brands).match(/Quillon|Zephyrine|sba504:/), 'counts and names only');
  const long = brandRows({ rows: [{ name: `Invented Lodge / ${'Invented Lodge Express - '.repeat(8)}`, projects: 1, firstMortgageDollars: 5, banks: 1, family: null }], families: [], noFranchise: { projects: 0, firstMortgageDollars: 0 }, uncovered: 1, withFranchise: 1 }).rows[0];
  assert.ok(long.long && long.short.length <= 80 && long.name.length > 80 && long.short.endsWith('…'));
  const search = await pg(client, { state: 'CO' }, { rest });
  assert.equal(search.brands, undefined, 'only the default (standing) view has the table');
});

test('a change of search is answered at once from the base, with the same engine search; the loans come back with their matched bank', async () => {
  const { client, rest } = await world();
  const d = await pg(client, readQuery({ metro: '19740', min: '0', max: '99M' }).filters, { rest });
  assert.equal(d.kind, 'results');
  assert.deepEqual(streets(d), ['14 Quillon Brand Way', '16 Quillon Café Row', '4417 Quillon Way', '6 Quillon Mesa'].sort());
  const r1 = d.result.loans.find((l) => l.site.street === '4417 Quillon Way');
  assert.deepEqual([r1.bank, r1.lenderMatch], ['fdic:101', 'matched']);
  assert.equal(d.result.coverage.complete, true);
  const brand = await pg(client, { brand: 'Example Inns' }, { rest });
  assert.deepEqual(streets(brand), ['14 Quillon Brand Way']);
  const paid = await pg(client, { status: 'paid-in-full', min: 0 }, { rest });
  assert.equal(paid.result.coverage.complete, false, 'only recent payoffs are stored, and it says so');
});

test('a search the stored data cannot answer says so, names what is outside, and offers the queue; a refused filter is reported, not thrown', async () => {
  const { client, rest, fake } = await world();
  const o = await pg(client, { state: 'UT' }, { rest });
  assert.equal(o.kind, 'outside');
  assert.match(o.message, /full file/);
  assert.deepEqual(o.reasons.map((r) => r.what), ['UT']);
  assert.equal(o.result, undefined, 'no partial list');
  const county = await pg(client, { state: 'CO', county: 'Boulder' }, { rest });
  assert.equal(county.kind, 'outside');
  const refused = await pg(client, { min: 'lots' }, { rest });
  assert.equal(refused.kind, 'refused');
  assert.match(plainRefusal(refused.message), /smallest first mortgage/);
  const missing = await pg(client, {}, { rest, });
  assert.equal(missing.kind, 'standing');
  // Queued under a name: the job the worker already runs.
  await ops.queueSba504(client, { filters: { state: 'UT' }, name: 'utah-hotels' });
  assert.deepEqual(fake.jobs.map((j) => [j.kind, j.params]), [['sources.sba504', { filters: { state: ['UT'] }, name: 'utah-hotels' }]]);
});

test('an empty store says no file has been read; a missing saved search is a sentence', async () => {
  const fake = fakePostgrest({ principals: ['pat@example.test'] });
  const client = platformClient({ url: URL_, key: 'anon-key', accessToken: PAT, fetchImpl: fake.fetchImpl });
  assert.equal((await pg(client, {})).kind, 'none');
  assert.equal((await pg(client, { saved: 'nothing-here' })).kind, 'savedMissing');
  assert.equal((await pg(client, { saved: 'Bad Name!' })).kind, 'savedMissing');
});

test('saving a search the base can answer is a quick action in a unit of work, using the engine\'s own save; it then lists and opens', async () => {
  const { client, rest, fake } = await world();
  const r = await ops.saveSba504Search(client, { name: 'denver-all-sizes', filters: { metro: '19740', min: 0, max: 99e6 } });
  assert.equal(r.stored, true);
  assert.equal(r.found, 4);
  const doc = fake.docs.get('sba504/searches/denver-all-sizes.json').body;
  assert.equal(doc.asOf, '2026-09-30'); assert.equal(doc.loans.length, 4); assert.equal(doc.contextOnly, true);
  assert.ok(!JSON.stringify(doc).includes('Zephyrine'), 'no borrower name');
  const list = await ops.sba504SavedList(rest);
  assert.deepEqual(list.map((x) => [x.name, x.asOf, x.counts.projects]), [['denver-all-sizes', '2026-09-30', 4]]);
  assert.ok(!('loans' in list[0]), 'the list does not carry the loans');
  const open = await pg(client, { saved: 'denver-all-sizes' }, { rest });
  assert.equal(open.kind, 'saved'); assert.equal(open.result.loans.length, 4);
  assert.equal(open.savedList.length, 1);
  assert.match(filtersInWords(open.saved.filters, { metroLabel: () => 'Denver' }), /Denver · first mortgage \$0 to \$99\.0M · active/);
  // The name is taken; a state search needs the full file; a partial search is not saved as if whole; a bad name or filter is a plain error.
  await assert.rejects(ops.saveSba504Search(client, { name: 'denver-all-sizes', filters: { metro: '19740' } }), /already exists/);
  const out = await ops.saveSba504Search(client, { name: 'utah', filters: { state: 'UT' } });
  assert.deepEqual([out.stored, out.kind], [false, 'outside']);
  const partial = await ops.saveSba504Search(client, { name: 'old-paid', filters: { metro: '19740', status: 'paid-in-full', min: 0 } });
  assert.deepEqual([partial.stored, partial.kind], [false, 'partial']);
  assert.match(partial.reason, /Queue the search instead/);
  await assert.rejects(ops.saveSba504Search(client, { name: 'Bad Name', filters: { metro: '19740' } }), /Invalid id/);
  await assert.rejects(ops.saveSba504Search(client, { name: 'bad-filter', filters: { min: 'lots' } }), /dollar amount/);
  await assert.rejects(ops.saveSba504Search(client, { name: 'nothing', filters: {} }), /standing view/);
  assert.equal(fake.docs.has('sba504/searches/utah.json'), false);
});

test('a lender that is a person is never shown: the page\'s loans carry the withheld marker, and a person\'s name is refused as a filter', async () => {
  const { client, rest } = await world({ person: true });
  const d = await pg(client, { metro: '19740', min: 0, max: 99e6 }, { rest });
  const p = d.result.loans.find((l) => l.site.street.includes('Person Lane'));
  assert.equal(p.lender.name, '(a person named as lender: name withheld)');
  assert.ok(!JSON.stringify(d.result).includes('Marbury'));
  assert.equal((await pg(client, { lender: 'Zelda Quentin Marbury' }, { rest })).kind, 'refused');
});

test('the bank page reads that bank\'s 504 file; a bank with none gets nothing', async () => {
  const { client, fake } = await world();
  fake.docs.set('candidates/latest.json', { path: 'candidates/latest.json', kind: 'json', body: { runId: 'score-1', items: [] }, text: null, version: 1 });
  const key = 'fdic:101';
  fake.candidates.set(key, { key, cert: '101', name: 'Example Hill Country Bank', tier: 'A', score: 50, metros: [], item: { key, name: 'Example Hill Country Bank', tier: 'A', score: 50, signals: [], metros: [] } });
  const d = await ops.candidateDetail(client, key);   // no catch: a throw fails the test
  assert.ok(d, 'the bank page loads');
  assert.ok(d.sba504?.counts?.projects >= 1);
  assert.equal(bankBlock(d.sba504, key).href, '/sba504?lender=fdic%3A101');
  const none = await ops.candidateDetail(client, 'fdic:999');
  assert.equal(none?.sba504 ?? null, null);
});

// ---- The pages' source ---------------------------------------------------------------------------------------------------------------------
const WEB = fileURLToPath(new URL('..', import.meta.url));
const files = (dir) => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? files(p) : [p]; });
const src = (f) => readFileSync(join(WEB, f), 'utf8');

test('the page and every action check the principal; labels are plain words; every control has a label; no script, font or analytics; nothing exports', () => {
  assert.match(src('app/sba504/page.jsx'), /await requirePrincipal\(\)[\s\S]*ctx\.denied\) return <NotAuthorized/);
  assert.match(src('app/sba504/actions.js'), /^'use server';/);
  const actions = src('app/sba504/actions.js');
  assert.equal((actions.match(/requirePrincipal\(\)/g) ?? []).length, 1, 'one shared path: every action goes through back()');
  assert.equal((actions.match(/await back\(fd|=> back\(fd/g) ?? []).length, 3, 'refresh, queue and save all go through it');
  const all = files(join(WEB, 'app', 'sba504')).map((f) => readFileSync(f, 'utf8')).join('\n');
  assert.doesNotMatch(all, /<script|<link|https?:\/\/|font-face|analytics|dangerouslySetInnerHTML/i);
  assert.doesNotMatch(all, /\.csv|Export |Download (the|this) (loan|list|result)/, 'the loan list is not exported or downloaded');
  const form = src('app/sba504/form.jsx');
  const controls = (form.match(/<(?:input|select)\b/g) ?? []).length - (form.match(/type="checkbox"/g) ?? []).length;
  assert.ok((form.match(/<label\b/g) ?? []).length >= controls, 'a label for every box and menu');
  assert.equal((form.match(/htmlFor=/g) ?? []).length, (form.match(/<label\b/g) ?? []).length, 'each label names its control');
  assert.match(form, /method="get"/);
  assert.doesNotMatch(form, /NAICS code|nonfarm|distress/i);
  assert.match(form, /<Term id="naics">/, 'industry codes say what the codes are');
});

test('the glossary has the entries the page links to, and the bank page card shows nothing when there is no file', () => {
  const g = readFileSync(join(WEB, 'lib', 'glossary.mjs'), 'utf8');
  assert.match(g, /E\('sba-504'/); assert.match(g, /E\('naics'/);
  assert.match(src('app/candidates/[key]/sba504.jsx'), /if \(!b\) return null;/);
});

test('the form\'s status choices follow the rule file\'s status groups, and CLOSED is words and a group of its own', async () => {
  const rules = loadJson('config.json').sba504;
  assert.deepEqual(statusChoices(Object.keys(rules.statusGroups)).map(([k]) => k), ['active', ...Object.keys(rules.statusGroups), 'all']);
  assert.deepEqual(STATUS_CHOICES.map(([k]) => k), ['active', 'paid-in-full', 'charged-off', 'cancelled', 'closed', 'all']);
  assert.deepEqual(statusChoices(['paid-in-full', 'on-hold']).map(([k, v]) => [k, v]), [['active', 'Active'], ['paid-in-full', 'Paid in full'], ['on-hold', 'On hold'], ['all', 'Any status']], 'a group added to the rule file appears with no change here');
  assert.equal(statusWord('CLOSED'), 'Closed for another reason');
});

// ---- The second review: saved searches from before the person-lender rule, the lender filter, names taken, the form, the actions, the card -------------------
import * as actions from '../lib/sba504-actions.mjs';
import { back } from '../lib/sba504-actions.mjs';
const PERSON_NAME = 'Zelda Quentin Marbury';
const oldSavedDoc = () => ({ name: 'old', builtAt: '2026-12-01T00:00:00.000Z', runId: 'r0', asOf: '2026-09-30', contextOnly: true, note: 'n', area: 'a', notes: [],
  filters: { given: { lender: PERSON_NAME }, standing: false, sectors: ['hospitality'], naicsPrefixes: ['7211'], place: { metros: ['19740'] }, firstMortgage: { minUsd: 1e6, maxUsd: 25e6 }, statuses: ['all'], approved: { from: null, to: null }, chargedOff: { from: null, to: null }, lender: 'zelda quentin marbury', brand: null },
  counts: { projects: 1, firstMortgageDollars: 2500000 }, perBank: [], review: [], setAside: [],
  loans: [{ id: 'sba504:x', status: 'EXEMPT', lender: { name: PERSON_NAME, city: 'Anytown', state: 'CO' }, projectState: 'CO', firstMortgageDollars: 2500000, site: { street: '1 Quillon Way', city: 'Anytown', state: 'CO' }, bank: null, lenderMatch: 'set-aside' }] });

test('W1: a saved search stored before the rule shows no person\'s name on the page, in its rows or its filters, or in the list of saved searches', async () => {
  const { client, rest, fake } = await world();
  fake.docs.set('sba504/searches/old.json', { path: 'sba504/searches/old.json', kind: 'json', body: oldSavedDoc(), text: null, version: 1 });
  const d = await pg(client, { saved: 'old' }, { rest });
  assert.equal(d.kind, 'saved');
  const rows = loanRows(d.result.loans);
  assert.equal(rows[0].lender, '(a person named as lender: name withheld)');
  assert.ok(!JSON.stringify(d).includes('Marbury'), 'nothing in the page data, including the filters and the list');
  assert.ok(!filtersInWords(d.saved.filters).includes('Marbury'));
});

test('W2/W4: the queue path refuses a person\'s name in any punctuation, and a name that is taken; nothing is queued', async () => {
  const { client, fake } = await world();
  for (const lender of ['Zelda Quentin Marbury', 'Zelda Quentin (Marbury)', 'ZELDA/QUENTIN MARBURY', 'Zelda Quentin Marbury:']) await assert.rejects(ops.queueSba504(client, { filters: { state: 'UT', lender }, name: 'person-search' }), /reads as a person/, lender);
  fake.docs.set('sba504/searches/taken.json', { path: 'sba504/searches/taken.json', kind: 'json', body: { name: 'taken' }, text: null, version: 1 });
  await assert.rejects(ops.queueSba504(client, { filters: { state: 'UT' }, name: 'taken' }), /"taken" already exists/);
  assert.equal(fake.jobs.length, 0, 'nothing was queued');
  await ops.queueSba504(client, { filters: { state: 'UT' }, name: 'free-name' });
  assert.equal(fake.jobs.length, 1);
});

test('W5: every status and the charge-off range travel through the URL and back into the form; the saved search runs as saved', () => {
  const given = { sector: ['hospitality'], metro: ['19740'], status: ['paid-in-full', 'charged-off'], chargedOffFrom: '2020', chargedOffTo: '2022', approvedFrom: '2015' };
  const link = queryOf(valuesOfFilters(given));
  const again = readQuery(spFromString(link));
  assert.deepEqual(again.filters.status, 'paid-in-full,charged-off');
  assert.deepEqual([again.filters.chargedOffFrom, again.filters.chargedOffTo, again.filters.approvedFrom], ['2020', '2022', '2015']);
  assert.deepEqual(readQuery({ status: ['paid-in-full', 'charged-off'] }).filters.status, 'paid-in-full,charged-off', 'the form\'s repeated status boxes');
  assert.equal(readQuery({}).values.status, 'active');
});

test('W6: a comma in a dollar amount is a thousands separator only', () => {
  assert.equal(parseDollars('1,5M'), '1,5M');
  assert.equal(parseDollars('1,500k'), 1500000);
  assert.equal(parseDollars('$1,500,000'), 1500000);
  assert.equal(parseDollars('1,50'), '1,50');
  assert.equal(parseDollars('2.5M'), 2500000);
  assert.match(plainRefusal('Filter min must be a dollar amount from 0 to 10,000,000,000.'), /^The smallest first mortgage must be a dollar amount/);
});

test('W10: the actions check the principal, validate, flash and redirect to the same search', async () => {
  const seen = { flash: [], redirect: [] };
  const redirect = (to) => { seen.redirect.push(to); throw new Error(`NEXT_REDIRECT ${to}`); };
  const deps = (ctx) => ({ requirePrincipal: async () => ctx, flash: async (k, t) => seen.flash.push([k, t]), redirect });
  const fd = (o) => ({ get: (k) => o[k] ?? null });
  const queued = [];
  const fakeOps = { queueSba504: async (c, p) => { queued.push(p); if (p.name === 'taken') throw new Error('A saved search named "taken" already exists. Choose another name.'); return 1; }, saveSba504Search: async (c, p) => ({ stored: p.name === 'ok', found: 3, reason: 'The search found 9000 loans, more than the 3000 a stored search may hold.' }) };
  const q = 'state=UT&status=all';
  const want = `/sba504${queryOf(readQuery(spFromString(q)).values)}`;
  // Not a principal: back to the sign-in page, nothing run.
  await assert.rejects(back(fd({ q }), actions.refresh(fd({}), fakeOps), deps({ denied: true })), /NEXT_REDIRECT \/login/);
  assert.deepEqual([queued.length, seen.flash.length], [0, 0]);
  // Refresh: queued, the same search shown again with a message.
  await assert.rejects(back(fd({ q }), actions.refresh(fd({ force: 'on' }), fakeOps), deps({ client: {} })), /NEXT_REDIRECT/);
  assert.deepEqual(queued.at(-1), { force: true });
  assert.equal(seen.flash.at(-1)[0], 'ok');
  assert.equal(seen.redirect.at(-1), want);
  // Queue: the form's copy of the search is re-read and its filters passed; a refusal is a plain flash, and the redirect is the same search.
  await assert.rejects(back(fd({ q, name: 'utah-all' }), actions.queueSearch(fd({ q, name: 'utah-all' }), fakeOps), deps({ client: {} })), /NEXT_REDIRECT/);
  assert.deepEqual(queued.at(-1), { filters: { state: 'UT', status: 'all' }, name: 'utah-all' });
  assert.equal(seen.flash.at(-1)[0], 'ok');
  await assert.rejects(back(fd({ q, name: 'taken' }), actions.queueSearch(fd({ q, name: 'taken' }), fakeOps), deps({ client: {} })), /NEXT_REDIRECT/);
  assert.deepEqual([seen.flash.at(-1)[0], /already exists/.test(seen.flash.at(-1)[1])], ['error', true]);
  assert.equal(seen.redirect.at(-1), want);
  // Save: stored, or the engine's reason in words.
  await assert.rejects(back(fd({ q, name: 'ok' }), actions.saveSearch(fd({ q, name: 'ok' }), fakeOps), deps({ client: {} })), /NEXT_REDIRECT/);
  assert.deepEqual(seen.flash.at(-1), ['ok', 'Saved as "ok": 3 loans.']);
  await assert.rejects(back(fd({ q, name: 'big' }), actions.saveSearch(fd({ q, name: 'big' }), fakeOps), deps({ client: {} })), /NEXT_REDIRECT/);
  assert.equal(seen.flash.at(-1)[0], 'error');
  // The page's own file wires the real ones through one shared path.
  assert.match(src('app/sba504/actions.js'), /A\.back\(fd, fn, \{ requirePrincipal: \(\) => requirePrincipal\(\), flash, redirect \}\)/);
});

test('W10: the bank page\'s card shows that bank\'s counts, labels and a link, and nothing when the bank has none', async () => {
  const { client } = await world();
  const file = (await client.load(['sba504/banks/fdic-101.json'])).docs['sba504/banks/fdic-101.json'];
  const b = bankBlock(file, 'fdic:101');
  assert.ok(b.projects >= 1);
  assert.match(b.dollars, /^\$[\d,]+$/);
  assert.equal(b.href, '/sba504?lender=fdic%3A101');
  assert.ok(b.notes.length === 5 && b.notes.every((n) => typeof n === 'string'), 'the four honest labels and the franchise label travel with the card');
  assert.match(b.context, /principals only/i);
  assert.equal(bankBlock(null, 'fdic:101'), null);
  assert.equal(bankBlock({ counts: { projects: 0 } }, 'fdic:101'), null);
  const card = src('app/candidates/[key]/sba504.jsx');
  assert.match(card, /if \(!b\) return null;/);
  for (const part of ['b.projects', 'b.dollars', 'b.largest', 'b.metros', 'b.years', 'b.asOf', 'b.context', 'href={b.href}', 'b.notes.map']) assert.ok(card.includes(part), part);
  assert.doesNotMatch(card, /BorrName|street|lender\.name/i, 'no borrower and no address on the card');
});

test('W7 check: a search loads only the base documents of the metros its filters name (and none for a search the base cannot answer)', async () => {
  const { client, rest } = await world();
  const loaded = [];
  const spy = { ...client, load: async (rels, ...r) => { loaded.push(...rels); return client.load(rels, ...r); }, unitOfWork: client.unitOfWork };
  await pg(spy, { metro: '19740', min: 0, max: 99e6 }, { rest });
  assert.deepEqual(loaded.filter((r) => r.startsWith('sba504/base/')), ['sba504/base/19740.json']);
  loaded.length = 0;
  await pg(spy, { metro: ['19740', '29820'] }, { rest });
  assert.deepEqual(loaded.filter((r) => r.startsWith('sba504/base/')).sort(), ['sba504/base/19740.json', 'sba504/base/29820.json']);
  loaded.length = 0;
  await pg(spy, { state: 'UT' }, { rest });
  assert.deepEqual(loaded.filter((r) => r.startsWith('sba504/base/')), [], 'a state search needs the full file: no base document is read');
});
