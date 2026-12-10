// The published market benchmarks on the deal page (web/lib/deals-ops.mjs marketLoad and marketOfDeal, deals-market.mjs, app/deals/[id]/market-panel.jsx) and the two links to a deal's
// opportunity review. The matching is the engine's marketEvidenceFor and nothing else; the page reads the one benchmarks document in a load of its own, never with deals/; nothing
// here changes the grade, the calculator or any stored document. Invented deals, publishers and links only; no request to anything but a fake.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakePostgrest } from '../../test/postgrest-fake.mjs';
import { platformClient, pathFilter } from '../../src/platform/client.mjs';
import { importMarketEvidence, MARKET_EVIDENCE_REL, marketEvidenceFor } from '../../src/opportunities-market.mjs';
import { newDealId } from '../../src/deals.mjs';
import { restReader } from '../lib/rest.mjs';
import * as ops from '../lib/deals-ops.mjs';
import * as W from '../lib/deals-market.mjs';

const URL_ = 'https://example-project.supabase.test';
const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const NOW = new Date('2026-12-10T12:00:00Z');
const getter = (o) => (k) => (Object.hasOwn(o, k) ? o[k] : null);
const seed = (fake, path, body) => fake.docs.set(path, { path, kind: 'json', body, text: null, version: 1 });
const body = (fake, id) => fake.docs.get(`deals/${id}.json`).body;
const loadsOf = (fake) => fake.calls.filter((c) => c.method === 'GET' && c.path === 'documents').map((c) => c.query.or);
const isMarket = (or) => or.includes('market-evidence/');

// A benchmark as a principal would import it, then stored through the engine's own importer so it is exactly what the importer writes.
const rec = (o = {}) => ({
  sector: 'multifamily', metro: '19740', scope: { kind: 'metro', code: '19740' }, metric: 'vacancy', unit: 'share', value: 0.061,
  definition: 'Invented definition: the share of rentable units not occupied.', period: { start: '2026-07-01', end: '2026-09-30' },
  source: { publisher: 'Invented Tourism Board', title: 'Invented Market Report Q3', url: 'https://example.test/reports/q3', retrievedOn: '2026-10-15', approval: { by: 'Invented Principal', on: '2026-10-16', internalUse: true, method: 'manual' } },
  ...o,
});
function storedFile(records) {
  const dir = mkdtempSync(join(tmpdir(), 'mkt-'));
  try { importMarketEvidence({ dir, records, by: 'Invented Principal', now: '2026-12-09' }); return JSON.parse(readFileSync(join(dir, MARKET_EVIDENCE_REL), 'utf8')); } finally { rmSync(dir, { recursive: true, force: true }); }
}
const RECORDS = () => [
  rec(),                                                                                                   // metro scope, current
  rec({ metric: 'asking_rent', unit: 'usd-per-unit-month', value: 1875, scope: { kind: 'zip', code: '80202' } }),             // the deal's ZIP
  rec({ metric: 'effective_rent', unit: 'usd-per-unit-month', value: 1790, scope: { kind: 'county', code: '08031' } }),          // the deal's county
  rec({ metric: 'cap_rate', unit: 'share', value: 0.057, period: { start: '2025-01-01', end: '2025-01-31' }, source: { ...rec().source, retrievedOn: '2025-02-10', approval: { by: 'Invented Principal', on: '2025-02-11', internalUse: true, method: 'manual' } } }),   // stale
  rec({ metric: 'new_supply', unit: 'units', value: 900, scope: { kind: 'zip', code: '80203' } }),                          // another ZIP: not matched
  rec({ metric: 'closed_sales', unit: 'transactions', value: 42, scope: { kind: 'named-submarket', name: 'Invented Riverside Submarket' } }),   // a named sub-market: never shown against a deal
  rec({ sector: 'retail', metric: 'vacancy', value: 0.09 }),                                                // another kind of property
];

function setup() {
  const fake = fakePostgrest();
  const opts = { url: URL_, key: 'anon-key', accessToken: 'user:pat@example.test', fetchImpl: fake.fetchImpl };
  return { fake, client: platformClient(opts), rest: restReader(opts) };
}
const formFor = (id, seen, { zip = '80202', county = '08031', type = 'multifamily', metro = '19740' } = {}) => ({
  id, seen, form: 'deal', type, metro, name: 'Quillon Test Apartments', city: 'Anytown',
  'v:property.size': '120', 's:property.size': 'broker', 'd:property.size': '2026-11-01', 'v:property.yearBuilt': '2004', 's:property.yearBuilt': 'public_record', 'd:property.yearBuilt': '2026-11-01',
  ...(zip ? { 'v:property.zip': zip, 's:property.zip': 'public_record', 'd:property.zip': '2026-11-01' } : {}),
  ...(county ? { 'v:property.county': county, 's:property.county': 'public_record', 'd:property.county': '2026-11-01' } : {}),
  'v:loan.balance': '9,000,000', 's:loan.balance': 'bank_tape', 'd:loan.balance': '2026-11-30', 'v:loan.owed': '9,600,000', 's:loan.owed': 'bank_tape', 'd:loan.owed': '2026-11-30',
  'v:loan.rate': '6.5', 's:loan.rate': 'bank_tape', 'd:loan.rate': '2026-11-30', 'v:loan.maturity': '2027-06-30', 's:loan.maturity': 'bank_tape', 'd:loan.maturity': '2026-11-30',
  'v:loan.paymentStatus': 'late_90_plus', 's:loan.paymentStatus': 'bank_tape', 'd:loan.paymentStatus': '2026-11-30', 'v:loan.lien': 'first', 's:loan.lien': 'bank_tape', 'd:loan.lien': '2026-11-30',
  'v:income.noi': '1,200,000', 's:income.noi': 'broker', 'd:income.noi': '2026-11-01', 'v:income.occupancy': '91', 's:income.occupancy': 'broker', 'd:income.occupancy': '2026-11-01', holderKind: 'trust', 'o:currentAmortYears': '30',
});
async function world({ market = RECORDS(), place = {}, create = { type: 'multifamily', metro: '19740' }, save = true } = {}) {
  const { fake, client, rest } = setup();
  if (market) seed(fake, MARKET_EVIDENCE_REL, Array.isArray(market) ? storedFile(market) : market);
  const { id } = await ops.createDeal(client, { get: getter(create), by: 'Pat Example' });
  if (save) await ops.saveDealInputs(client, { id, get: getter(formFor(id, body(fake, id).updatedAt, place)), by: 'Pat Example' });
  return { fake, client, rest, id };
}
const page = (w, o = {}) => ops.dealPage(w.client, w.id, { now: NOW, rest: w.rest, ...o });

test('matches: the table holds this deal\'s metro, ZIP and county figures, stale ones marked, a named sub-market and another ZIP never shown', async () => {
  const w = await world();
  const m = (await page(w)).market;
  assert.equal(m.state, 'matches');
  assert.deepEqual(m.benchmarks.map((b) => [b.metric, b.scope.kind, b.status]).sort(), [['asking_rent', 'zip', 'current'], ['cap_rate', 'metro', 'stale'], ['effective_rent', 'county', 'current'], ['vacancy', 'metro', 'current']]);
  assert.equal(m.unmatchedScopeCount, 2, 'the other ZIP and the named sub-market are counted, not shown');
  assert.ok(!JSON.stringify(m.benchmarks).includes('Invented Riverside Submarket'), 'a named sub-market value is never shown against the deal');
  assert.ok(!m.benchmarks.some((b) => b.sector === 'retail'));
  assert.deepEqual(m.missing.sort(), ['cap_rate', 'closed_sales', 'net_absorption', 'new_supply']);   // no current figure: the stale one and three never stored for this deal
  const v = m.benchmarks.find((b) => b.metric === 'vacancy');
  assert.deepEqual([v.source.publisher, v.source.title, v.source.url, v.source.retrievedOn, v.source.approval.on], ['Invented Tourism Board', 'Invented Market Report Q3', 'https://example.test/reports/q3', '2026-10-15', '2026-10-16']);
  assert.equal(v.definition, 'Invented definition: the share of rentable units not occupied.');
});

test('the one matching is the engine\'s: the page\'s figures equal marketEvidenceFor run on the deal\'s own row, and the ZIP and county are the ones the area panel reads', async () => {
  const w = await world();
  const p = await page(w);
  const direct = marketEvidenceFor({ row: { properties: [{ metro: '19740', sector: 'multifamily', zip: p.deal.property.zip.value, countyFips: p.deal.property.county.value }] }, stored: w.fake.docs.get(MARKET_EVIDENCE_REL).body, now: '2026-12-10' });
  assert.deepEqual(p.market.benchmarks, direct.properties[0].benchmarks);
  assert.equal(p.market.unmatchedScopeCount, direct.properties[0].unmatchedScopeCount);
  assert.deepEqual(p.market.missing, direct.properties[0].missing);
  assert.deepEqual(ops.placeOf(p.deal), { zip: '80202', county: '08031' });
  // A deal with a different ZIP and county reads different figures: only the metro-wide ones remain.
  const other = await world({ place: { zip: '80203', county: '08001' } });
  const q = (await page(other)).market;
  assert.deepEqual(q.benchmarks.map((b) => b.metric).sort(), ['cap_rate', 'new_supply', 'vacancy']);
  assert.equal(q.unmatchedScopeCount, 3);
  // A deal with no ZIP and no county is matched on its metro alone.
  const bare = await world({ place: { zip: '', county: '' } });
  assert.deepEqual((await page(bare)).market.benchmarks.map((b) => b.metric).sort(), ['cap_rate', 'vacancy']);
});

test('state 1: a deal with no kind of property or no metro is told to choose them, and the benchmarks are not even read', async () => {
  const w = await world({ create: { type: 'multifamily' }, save: false });
  w.fake.calls.length = 0;
  const p = await page(w);
  assert.equal(p.market.state, 'choose');
  assert.ok(!loadsOf(w.fake).some(isMarket));
  assert.match(W.CHOOSE, /Choose a kind of property and one of the six metros/);
});

test('state 2: no benchmarks file stored says none have been imported and that a principal imports them by hand', async () => {
  const w = await world({ market: null });
  const p = await page(w);
  assert.equal(p.market.state, 'none');
  assert.deepEqual(p.market.benchmarks, []);
  assert.equal(W.NONE_STORED, 'No approved market benchmarks have been imported yet, so no published market figures are shown. A principal imports them by hand.');
});

test('state 3: a stored file that does not validate says so in one sentence, with no error text, path or stack, and the rest of the page is unaffected', async () => {
  const w = await world({ market: null });
  const base = await page(w);
  for (const bad of [{ schema: 2, records: [] }, { schema: 1, records: 'nope' }, { schema: 1, records: [{ id: 'x', sector: 'multifamily', metro: '19740', metric: 'vacancy', value: 7 }] }, 'garbage']) {
    seed(w.fake, MARKET_EVIDENCE_REL, bad);
    const p = await page(w);
    assert.equal(p.market.state, 'unreadable', JSON.stringify(bad));
    assert.deepEqual(Object.keys(p.market), ['state']);
    assert.ok(!/invalid|Nothing was stored|market-evidence|benchmarks\.json|\bat \w+/.test(JSON.stringify(p.market)));
    assert.deepEqual(p.grade, base.grade, 'the grade is unaffected');
    assert.deepEqual(p.shown, base.shown, 'the calculator is unaffected');
  }
  // A record dated after today does not validate either.
  seed(w.fake, MARKET_EVIDENCE_REL, { schema: 1, records: storedFile([rec()]).records.map((r) => ({ ...r, period: { start: '2027-01-01', end: '2027-02-01' } })) });
  assert.equal((await page(w)).market.state, 'unreadable');
  assert.match(W.UNREADABLE, /could not be read.*market figures are unknown.*rest of the page is unaffected/);
});

test('state 4: a failed load has its own sentence, nothing of the error reaches the page, and the rest of the page is unaffected', async () => {
  const w = await world();
  const ok = await page(w);
  const broken = { ...w.client, load: async (prefixes) => { if (prefixes.some((x) => x.startsWith('market-evidence/'))) throw new Error('boom: private detail'); return w.client.load(prefixes); } };
  const q = await page({ ...w, client: broken });
  assert.deepEqual(q.market, { state: 'loadFailed' });
  assert.ok(!JSON.stringify(q.market).includes('private detail'));
  assert.deepEqual(q.grade, ok.grade);
  assert.deepEqual(q.shown, ok.shown);
  assert.match(W.LOAD_FAILED, /could not be loaded.*rest of the page is unaffected/);
  assert.notEqual(W.LOAD_FAILED, W.UNREADABLE);
});

test('state 5: benchmarks stored but none for this deal\'s metro and kind says so, and still counts what was not matched', async () => {
  const w = await world({ market: [rec({ sector: 'retail', metric: 'vacancy', value: 0.09 }), rec({ metro: '12420', scope: { kind: 'metro', code: '12420' } })] });
  const m = (await page(w)).market;
  assert.equal(m.state, 'noMatch');
  assert.deepEqual(m.benchmarks, []);
  assert.equal(m.unmatchedScopeCount, 0);
  assert.match(W.NO_MATCH, /none matches this deal's metro and kind of property/);
});

test('stale versus current: the engine\'s review window decides, and the words say which', async () => {
  const w = await world({ market: [rec({ period: { start: '2025-11-01', end: '2025-12-09' }, source: { ...rec().source, retrievedOn: '2025-12-10', approval: { by: 'Invented Principal', on: '2025-12-11', internalUse: true, method: 'manual' } } }), rec({ metric: 'cap_rate', period: { start: '2025-11-01', end: '2025-12-10' }, source: { ...rec().source, retrievedOn: '2025-12-10', approval: { by: 'Invented Principal', on: '2025-12-11', internalUse: true, method: 'manual' } } })] });
  const m = (await page(w)).market;
  assert.deepEqual(m.benchmarks.map((b) => [b.metric, b.status]).sort(), [['cap_rate', 'current'], ['vacancy', 'stale']]);
  assert.ok(m.missing.includes('vacancy'), 'a stale figure is not a current one');
  assert.notEqual(W.STALE_WORDS, W.CURRENT_WORDS);
});

test('display only: the grade, the calculator, the assumptions and every stored document are identical with and without a stored benchmarks file, and a read writes nothing', async () => {
  const w = await world();
  const stored = w.fake.docs.get(MARKET_EVIDENCE_REL);
  const a = await page(w);
  w.fake.docs.delete(MARKET_EVIDENCE_REL);
  const b = await page(w);
  w.fake.docs.set(MARKET_EVIDENCE_REL, stored);
  const same = ['grade', 'shown', 'live', 'assumptions', 'comps', 'compsMeta', 'area', 'denver', 'austin', 'stage', 'moveOptions', 'saved', 'gradeLive', 'rulesHash', 'deal', 'chosen'];
  for (const k of same) assert.deepEqual(a[k], b[k], k);
  assert.notEqual(a.market.state, b.market.state);
  // A read writes nothing: every request is a GET, and no stored document changes.
  const before = JSON.stringify([...w.fake.docs.entries()]);
  const n0 = w.fake.calls.length;
  await page(w);
  assert.ok(w.fake.calls.slice(n0).every((c) => c.method === 'GET'), 'only reads');
  assert.equal(JSON.stringify([...w.fake.docs.entries()]), before, 'reading the page changes no document');
  // A saved run holds no benchmark, whether or not the file is stored.
  await ops.saveDealRun(w.client, { id: w.id, by: 'Pat Example' });
  const runs = [...w.fake.docs.entries()].filter(([p]) => p.startsWith(`deals/${w.id}/run-`));
  assert.equal(runs.length, 1);
  assert.ok(!JSON.stringify(runs).match(/Invented Tourism Board|reports\/q3|Invented Market Report|benchmark/i), 'no benchmark in a saved run');
  assert.ok(!JSON.stringify(w.fake.docs.get(`deals/${w.id}.json`).body).match(/Invented Tourism Board|reports\/q3/), 'none in the deal');
  assert.deepEqual(w.fake.docs.get(MARKET_EVIDENCE_REL), stored, 'the benchmarks file is untouched');
});

test('the benchmarks are read in a load of their own: that one path, never in the same call as deals/, and the deal and the other loads never name it', async () => {
  const w = await world();
  w.fake.calls.length = 0;
  await page(w);
  const loads = loadsOf(w.fake);
  assert.ok(loads.includes(pathFilter([MARKET_EVIDENCE_REL])), 'the one benchmarks path is requested alone');
  assert.equal(loads.filter(isMarket).length, 1);
  assert.ok(loads.every((or) => !(isMarket(or) && /deals\//.test(or))), 'no call holds both');
  assert.ok(loads.filter((or) => /deals\//.test(or)).every((or) => !isMarket(or)));
  assert.equal(MARKET_EVIDENCE_REL, 'market-evidence/benchmarks.json');
  // No load list of a unit of work that writes or that a model-facing step uses names the folder.
  const uow = readFileSync(join(WEB, '..', 'src/uow.mjs'), 'utf8');
  assert.ok(!uow.includes('market-evidence'));
});

test('the panel and its words: server code, every state worded, a value shown in its own unit, never a dash alone or a zero for what is unknown', async () => {
  const panel = readFileSync(join(WEB, 'app/deals/[id]/market-panel.jsx'), 'utf8');
  for (const w of ['CHOOSE', 'NONE_STORED', 'UNREADABLE', 'LOAD_FAILED', 'NO_MATCH', 'STALE_WORDS', 'CURRENT_WORDS', 'unmatchedWords', 'missingWords', 'm.caveat', 'b.source.url', 'b.source.publisher', 'b.source.approval.on', 'b.definition']) assert.match(panel, new RegExp(w.replace('.', '\\.')), w);
  assert.doesNotMatch(panel, /['"]use client['"]|useState|useEffect|onClick|<form|<input|<button/);
  const pageSrc = readFileSync(join(WEB, 'app/deals/[id]/page.jsx'), 'utf8');
  assert.match(pageSrc, /<MarketPanel d=\{d\} \/>/);
  const todayView = pageSrc.slice(pageSrc.indexOf('d.chosen ? ('), pageSrc.indexOf('<StagePanel'));
  assert.match(todayView, /<MarketPanel/, 'in the today view, with the other panels');
  assert.match(todayView, /<AreaPanel/);
  assert.equal(W.valueOf({ unit: 'share', value: 0.061 }), '6.1%');
  assert.equal(W.valueOf({ unit: 'usd-per-unit-month', value: 1875 }), '$1,875');
  assert.equal(W.valueOf({ unit: 'units', value: 900 }), '900');
  assert.equal(W.scopeOf({ kind: 'zip', code: '80202' }), 'ZIP 80202');
  assert.equal(W.unmatchedWords(2), '2 stored values were not geographically matched to this deal and are not shown. No named submarket is assigned to this deal.');
  assert.equal(W.missingWords(['new_supply', 'closed_sales']), 'No current figure for: new supply, closed sales.');
  for (const s of [W.CHOOSE, W.NONE_STORED, W.UNREADABLE, W.LOAD_FAILED, W.NO_MATCH]) assert.ok(s.length > 40 && !/[–—]/.test(s));
  const lib = readFileSync(join(WEB, 'lib/deals-market.mjs'), 'utf8');
  assert.doesNotMatch(lib, /^import /m, 'pure');
  // Nothing in the engine's grade, calculator or comparables reads the benchmarks.
  for (const f of ['dealgrade.mjs', 'underwrite.mjs', 'comps.mjs']) assert.doesNotMatch(readFileSync(join(WEB, '..', 'src', f), 'utf8'), /opportunities-market|market-evidence|marketEvidence/, f);
});

// ---- The link to the deal's opportunity review -------------------------------------------------------------------------------------------------------
const KEY = 'cmbs:1111111:3';
const loanOf = (key, o = {}) => ({ key, cik: key.split(':')[1], assetNumber: key.split(':')[2], assetLevel: true, period: '2026-11-01', properties: [{ name: 'Invented Hotel', sector: 'hospitality', city: 'Denver', state: 'CO', county: 'Denver', zip: '80202', metro: { cbsa: '19740' }, yearBuilt: 2002, units: 120 }], ...o });
async function cmbsWorld(loans = { [KEY]: loanOf(KEY) }) {
  const { fake, client, rest } = setup();
  seed(fake, 'sources/edgar/loans.json', loans);
  const { id } = await ops.startFromRow(client, { rowId: KEY, by: 'Pat Example' });
  return { fake, client, rest, id };
}

test('B: a deal started from a CMBS row whose opportunity is in the stored loans shows both links, to its own id', async () => {
  const w = await cmbsWorld();
  assert.equal(w.id, newDealId(KEY));
  const p = await page(w);
  assert.deepEqual(p.opportunityLink, { reviewHref: `/opportunities?review=${w.id}`, qualifyHref: `/opportunities/qualify/${w.id}` });
  const src = readFileSync(join(WEB, 'app/deals/[id]/page.jsx'), 'utf8');
  assert.match(src, /Collateral review/);
  assert.match(src, /Qualification and route/);
  // The lookup used only the loans the page already loaded: no read other than the deal's own load list and the area, benchmarks and (if any) place loads.
  w.fake.calls.length = 0;
  await page(w);
  assert.ok(loadsOf(w.fake).every((or) => !/accounts\/|candidates\/|assessor|recorded|origination/.test(or)));
});

test('B: no link for a hand-started deal, when the loan is out of the queue, when the ids differ, or when the lookup fails; the page still renders', async () => {
  const hand = await world({ market: null });
  assert.equal((await page(hand)).opportunityLink, null);
  // The loan is no longer in the queue (paid off): the deal is still there, no link.
  const out = await cmbsWorld();
  seed(out.fake, 'sources/edgar/loans.json', { [KEY]: loanOf(KEY, { paidOff: true }) });
  assert.equal((await page(out)).opportunityLink, null);
  // The loans are absent.
  const gone = await cmbsWorld();
  gone.fake.docs.delete('sources/edgar/loans.json');
  assert.equal((await page(gone)).opportunityLink, null);
  // The ids differ: the deal says it came from another row that is in the queue, but that row's review is not this deal.
  const other = 'cmbs:2222222:4';
  const diff = await cmbsWorld({ [KEY]: loanOf(KEY), [other]: loanOf(other) });
  const d = body(diff.fake, diff.id);
  seed(diff.fake, `deals/${diff.id}.json`, { ...d, startedFrom: { kind: 'cmbs', rowId: other } });
  assert.equal((await page(diff)).opportunityLink, null);
  // A deal started from a county notice never gets the link.
  const county = await cmbsWorld();
  seed(county.fake, `deals/${county.id}.json`, { ...body(county.fake, county.id), startedFrom: { kind: 'county', rowId: 'maricopa:1' } });
  assert.equal((await page(county)).opportunityLink, null);
  // The lookup fails (the stored loans are not a map): no link, no sentence, and the page's data is intact.
  const broken = await cmbsWorld();
  const base = await page(broken);
  seed(broken.fake, 'sources/edgar/loans.json', [1, 2, 3]);
  const q = await page(broken);
  assert.equal(q.opportunityLink, null);
  assert.deepEqual(q.shown, base.shown);
  assert.ok(q.deal && q.market);
});

test('B: the links sit near the top of the today view only, and nothing is said when there is no link', async () => {
  const src = readFileSync(join(WEB, 'app/deals/[id]/page.jsx'), 'utf8');
  const todayView = src.slice(src.indexOf('d.chosen ? ('), src.indexOf('<StagePanel'));
  assert.ok(todayView.indexOf('opportunityLink') > -1 && todayView.indexOf('opportunityLink') < todayView.indexOf('<InputsForm'));
  assert.match(todayView, /d\.opportunityLink \? .* : null/);
  const ops_ = readFileSync(join(WEB, 'lib/deals-ops.mjs'), 'utf8');
  assert.doesNotMatch(ops_, /readOpportunities/);
});
