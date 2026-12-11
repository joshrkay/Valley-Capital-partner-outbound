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
import { loadRules } from '../../src/rules.mjs';
import { importMarketEvidence, MARKET_EVIDENCE_REL, marketEvidenceFor, METRICS } from '../../src/opportunities-market.mjs';
import { newDealId } from '../../src/deals.mjs';
import { discoverOpportunities } from '../../src/opportunities.mjs';
import { collateralReview } from '../../src/opportunities-collateral.mjs';
import { renderHtml } from './render-jsx.mjs';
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

const HOTEL_RECORDS = () => [
  rec({ sector: 'hospitality', metric: 'occupancy', value: 0.71 }),
  rec({ sector: 'hospitality', metric: 'adr', unit: 'usd-per-occupied-room-night', value: 189.5, scope: { kind: 'zip', code: '80202' } }),
  rec({ sector: 'hospitality', metric: 'revpar', unit: 'usd-per-available-room-night', value: 134, scope: { kind: 'county', code: '08031' } }),
  rec({ sector: 'hospitality', metric: 'new_supply', unit: 'rooms', value: 640, scope: { kind: 'zip', code: '80203' } }),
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
  assert.deepEqual(m.missing.sort(), ['cap_rate', 'closed_sales', 'net_absorption', 'new_supply', 'sale_price_per_unit']);   // no current figure: the stale one and four never stored for this deal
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

test('state 5: nothing stored for this metro and kind; or figures stored for it but none metro-wide or for this county or ZIP; or a file with no records; or a null document', async () => {
  const w = await world({ market: [rec({ sector: 'retail', metric: 'vacancy', value: 0.09 }), rec({ metro: '12420', scope: { kind: 'metro', code: '12420' } })] });
  const m = (await page(w)).market;
  assert.equal(m.state, 'noneForKind');
  assert.deepEqual(m.benchmarks, []);
  assert.equal(m.unmatchedScopeCount, 0);
  assert.match(W.NONE_FOR_KIND, /none is for this deal's metro and kind of property/);
  // Figures for this metro and kind, but only for another ZIP, another county or a named sub-market.
  const far = await world({ market: [rec({ scope: { kind: 'zip', code: '80203' } }), rec({ metric: 'asking_rent', unit: 'usd-per-unit-month', value: 1800, scope: { kind: 'county', code: '08001' } }), rec({ metric: 'closed_sales', unit: 'transactions', value: 5, scope: { kind: 'named-submarket', name: 'Invented Riverside Submarket' } })] });
  const f = (await page(far)).market;
  assert.equal(f.state, 'noScopeMatch');
  assert.equal(f.unmatchedScopeCount, 3);
  assert.match(W.NO_SCOPE_MATCH, /stored for this deal's metro and kind of property, but none is metro-wide or for this deal's county or ZIP/);
  // A file with zero records holds no figures: that is not "stored, but none matches".
  const empty = await world({ market: { schema: 1, records: [] } });
  assert.equal((await page(empty)).market.state, 'empty');
  assert.match(W.EMPTY_FILE, /holds no figures/);
  // A document whose body is JSON null reads as nothing imported.
  const nul = await world({ market: null });
  nul.fake.docs.set(MARKET_EVIDENCE_REL, { path: MARKET_EVIDENCE_REL, kind: 'json', body: null, text: null, version: 1 });
  assert.equal((await page(nul)).market.state, 'none');
});

test('state 3b: a rule file that cannot be read has its own sentence, apart from a stored file that does not validate, and the rest of the page is unaffected', async () => {
  const w = await world();
  const ok = await page(w);
  const q = await page(w, { loadMarketRules: () => { throw new Error('boom: private detail'); } });
  assert.deepEqual(q.market, { state: 'rulesUnreadable' });
  assert.ok(!JSON.stringify(q).includes('private detail'));
  assert.deepEqual(q.grade, ok.grade);
  assert.match(W.RULES_UNREADABLE, /rules .* could not be read.*market figures are unknown.*rest of the page is unaffected/);
  assert.notEqual(W.RULES_UNREADABLE, W.UNREADABLE);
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
  // The area documents are stored, so the area figures (which the grade reads) are present in both runs.
  seed(w.fake, 'area/state.json', { schema: 1, acs5: { vintage: 2024, period: '2020-2024', complete: true, pulledOn: '2026-12-12' }, cbp: { vintage: 2023, complete: true, pulledOn: '2026-12-12' } });
  seed(w.fake, 'area/acs/zcta/802.json', { vintage: 2024, geos: { '80202': { B25004_002: [310, 130], B25004_003: [60, 41], B25003_003: [6200, 410], B19013_001: [72000, 9000], B25064_001: [1850, 124], B01003_001: [12400, 610], B25001_001: [9800, 540], B25003_001: [6900, 450], B25002_001: [9800, 540], B25002_003: [600, 200] } } });
  seed(w.fake, 'area/acs/county/08.json', { vintage: 2024, geos: { '08031': { B19013_001: [85000, 1200], B01003_001: [715000, 0], B25064_001: [1700, 20], B25001_001: [300000, 900], B25003_001: [200000, 800], B25002_001: [300000, 900], B25002_003: [20000, 500] } } });
  seed(w.fake, 'area/cbp/county/08.json', { vintage: 2023, geos: { '08031': { '00': { estab: [20000, null], emp: [360000, null], pay: [31000000, null], empNoise: 'G' } } } });
  const stored = w.fake.docs.get(MARKET_EVIDENCE_REL);
  const a = await page(w);
  assert.ok(a.area && a.area.zip, 'the area figures are present');
  assert.ok(a.grade.parts.place.components.find((c) => c.id === 'areaIncome').status !== 'not_applicable', 'and the grade reads them');
  w.fake.docs.delete(MARKET_EVIDENCE_REL);
  const b = await page(w);
  w.fake.docs.set(MARKET_EVIDENCE_REL, stored);
  const same = ['grade', 'shown', 'live', 'assumptions', 'comps', 'compsMeta', 'area', 'denver', 'austin', 'stage', 'moveOptions', 'saved', 'gradeLive', 'rulesHash', 'deal', 'chosen'];
  for (const k of [...same, 'grade']) assert.deepEqual(a[k], b[k], k);
  assert.deepEqual(a.grade, b.grade, 'the grade is identical with and without a benchmarks file');
  assert.deepEqual(a.shown, b.shown, 'and so are the outputs');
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
  for (const w of ['CHOOSE', 'NONE_STORED', 'EMPTY_FILE', 'UNREADABLE', 'RULES_UNREADABLE', 'LOAD_FAILED', 'NONE_FOR_KIND', 'NO_SCOPE_MATCH', 'STALE_WORDS', 'CURRENT_WORDS', 'unmatchedWords', 'missingWords', 'm.caveat', 'b.source.url', 'b.source.publisher', 'b.source.approval.on', 'b.definition']) assert.match(panel, new RegExp(w.replace('.', '\\.')), w);
  assert.doesNotMatch(panel, /['"]use client['"]|useState|useEffect|onClick/);   // the recorded sub-market forms (U5) are plain forms handed their actions by the page
  const pageSrc = readFileSync(join(WEB, 'app/deals/[id]/page.jsx'), 'utf8');
  assert.match(pageSrc, /<MarketPanel d=\{d\} actions=/);
  const todayView = pageSrc.slice(pageSrc.indexOf('d.chosen ? ('), pageSrc.indexOf('<StagePanel'));
  assert.match(todayView, /<MarketPanel/, 'in the today view, with the other panels');
  assert.match(todayView, /<AreaPanel/);
  assert.equal(W.valueOf({ unit: 'share', value: 0.061 }), '6.1%');
  assert.equal(W.valueOf({ unit: 'usd-per-unit-month', value: 1875 }), '$1,875');
  assert.equal(W.valueOf({ unit: 'units', value: 900 }), '900');
  assert.equal(W.valueOf({ unit: 'usd-per-unit-month', value: 189.5 }), '$189.50');
  assert.equal(W.valueOf({ unit: 'share', value: 0.0003 }), '0.03%');
  assert.equal(W.valueOf({ unit: 'share', value: 0 }), '0.0%');
  // A share's unit is true for every metric that uses it: occupancy, vacancy and cap rate are each a percentage, none "of the total".
  for (const metric of ['occupancy', 'vacancy', 'cap_rate']) assert.equal(W.unitOf({ metric, unit: 'share', value: 0.05 }), 'percent', metric);
  assert.doesNotMatch(readFileSync(join(WEB, 'lib/deals-market.mjs'), 'utf8'), /share of the total/);
  const lists = { metros: [{ cbsa: '19740', label: 'Denver' }], counties: [{ fips: '08031', name: 'Denver' }] };
  assert.equal(W.scopeOf({ kind: 'metro', code: '19740' }, lists), 'Whole metro: Denver (19740)');
  assert.equal(W.scopeOf({ kind: 'county', code: '08031' }, lists), 'County: Denver (08031)');
  assert.equal(W.scopeOf({ kind: 'county', code: '99999' }, lists), 'County 99999');
  assert.equal(W.scopeOf({ kind: 'metro', code: '11111' }, lists), 'Whole metro 11111');
  assert.equal(W.scopeOf({ kind: 'zip', code: '80202' }), 'ZIP 80202');
  assert.equal(W.unmatchedWords(2), '2 stored values were not geographically matched to this deal and are not shown. No named sub-market is assigned to this deal.');
  assert.equal(W.missingWords(['new_supply', 'closed_sales']), 'No current figure for: new supply, closed sales.');
  for (const s of [W.CHOOSE, W.NONE_STORED, W.EMPTY_FILE, W.UNREADABLE, W.RULES_UNREADABLE, W.LOAD_FAILED, W.NONE_FOR_KIND, W.NO_SCOPE_MATCH]) assert.ok(s.length > 40 && !/[–—]/.test(s));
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
  assert.equal(p.opportunityLink.reviewHref, `/opportunities?review=${w.id}`);
  assert.equal(p.opportunityLink.qualifyHref, `/opportunities/qualify/${w.id}`);
  const html = await renderHtml('app/deals/[id]/opportunity-links.jsx', { link: p.opportunityLink });
  assert.match(html, /<nav [^>]*aria-label="This deal&#x27;s opportunity review"/);
  assert.match(html, new RegExp(`<a href="/opportunities\\?review=${w.id}">Collateral review</a>`));
  assert.match(html, new RegExp(`<a href="/opportunities/qualify/${w.id}">Qualification and route</a>`));
  assert.match(readFileSync(join(WEB, 'app/deals/[id]/page.jsx'), 'utf8'), /<OpportunityLinks link=\{d\.opportunityLink\} \/>/);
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
  assert.ok(todayView.indexOf('<OpportunityLinks') > -1 && todayView.indexOf('<OpportunityLinks') < todayView.indexOf('<InputsForm'));
  assert.equal(await renderHtml('app/deals/[id]/opportunity-links.jsx', { link: null }), '', 'no link, no sentence, nothing');
  const ops_ = readFileSync(join(WEB, 'lib/deals-ops.mjs'), 'utf8');
  assert.doesNotMatch(ops_, /readOpportunities/);
});

// The collateral review reads the loan's own reported kind and place; this deal reads its own. When they differ, one sentence says so, naming what differs.
const setProperty = (w, f) => { const d = body(w.fake, w.id); seed(w.fake, `deals/${w.id}.json`, { ...d, property: f(d.property ?? {}) }); };
const cell = (value) => ({ value, source: 'public_record', asOf: '2026-11-01' });
const alike = (p) => ({ ...p, type: 'hospitality', metro: '19740', zip: cell('80202'), county: cell('08031') });   // the loan's own: hospitality, Denver, 80202, county 08031
const linkOf = async (w) => (await page(w)).opportunityLink;
test('B: the sentence beside the links appears only when the deal differs from the loan\'s one property, and names what differs; equal gives none', async () => {
  const w = await cmbsWorld();
  setProperty(w, alike);
  const same = await linkOf(w);
  assert.deepEqual([same.several, same.differs], [false, []]);
  assert.equal(W.collateralNote(same), null);
  assert.ok(!(await renderHtml('app/deals/[id]/opportunity-links.jsx', { link: same })).includes('<p'), 'no sentence when all four are equal');
  const cases = [
    ['ZIP corrected', (p) => ({ ...alike(p), zip: cell('80203') }), ['ZIP']],
    ['ZIP missing on the deal', (p) => { const a = alike(p); delete a.zip; return a; }, ['ZIP']],
    ['county missing on the deal', (p) => { const a = alike(p); delete a.county; return a; }, ['county']],
    ['county changed', (p) => ({ ...alike(p), county: cell('08001') }), ['county']],
    ['kind changed', (p) => ({ ...alike(p), type: 'multifamily' }), ['kind']],
    ['no kind of property on the deal, one on the loan', (p) => { const a = alike(p); delete a.type; return a; }, ['kind']],
    ['metro changed', (p) => ({ ...alike(p), metro: '12420' }), ['metro']],
    ['all four', (p) => ({ ...alike(p), type: 'retail', metro: '12420', zip: cell('78701'), county: cell('48453') }), ['metro', 'kind', 'ZIP', 'county']],
  ];
  for (const [name, f, expected] of cases) {
    setProperty(w, f);
    const l = await linkOf(w);
    assert.deepEqual(l.differs, expected, name);
    const html = await renderHtml('app/deals/[id]/opportunity-links.jsx', { link: l });
    assert.match(html, /<p class="muted small">The collateral review works out the location and kind of property for its benchmarks its own way, from the loan&#x27;s filing together with this deal&#x27;s recorded values\. The loan and this deal differ in: /, name);
    const words = { metro: 'metro', kind: 'kind of property', ZIP: 'ZIP code', county: 'county' };
    for (const k of expected) assert.ok(html.includes(words[k]), `${name}: names ${k}`);
    for (const k of Object.keys(words).filter((x) => !expected.includes(x))) assert.ok(!html.slice(html.indexOf('differ in:')).includes(words[k]), `${name}: does not name ${k}`);
    assert.ok(html.includes('So the two pages can show different figures.'));
    assert.doesNotMatch(html, /own reported|not on this deal/, `${name}: claims nothing untrue`);
  }
  // A loan with several properties: the sentence says so (and does not name fields).
  const two = { [KEY]: loanOf(KEY, { properties: [loanOf(KEY).properties[0], { ...loanOf(KEY).properties[0], name: 'Invented Second Hotel', zip: '80203' }] }) };
  const sev = await cmbsWorld(two);
  const s = await linkOf(sev);
  assert.equal(s.several, true);
  const html = await renderHtml('app/deals/[id]/opportunity-links.jsx', { link: s });
  assert.match(html, /This loan has several properties\. The collateral review works out their locations and kinds of property from the loan&#x27;s filing, not from this deal, so the two pages can show different figures\./);
});

test('B: the loan reports no ZIP and the deal has a sourced one: the sentence is shown, names the ZIP, and claims nothing untrue', async () => {
  const noZip = loanOf(KEY); delete noZip.properties[0].zip;
  const w = await cmbsWorld({ [KEY]: noZip });
  setProperty(w, alike);
  const l = await linkOf(w);
  assert.deepEqual(l.differs, ['ZIP']);
  const html = await renderHtml('app/deals/[id]/opportunity-links.jsx', { link: l });
  assert.ok(html.includes('differ in: ZIP code.'));
  assert.ok(html.includes('together with this deal&#x27;s recorded values'), 'the review does use the deal\'s sourced ZIP');
  assert.doesNotMatch(html, /own reported|not on this deal|matches market benchmarks on/);
});

test('B: for equal inputs the deal page\'s benchmark ids are the ids the engine\'s collateralReview returns for the same stored data', async () => {
  const w = await cmbsWorld();
  seed(w.fake, MARKET_EVIDENCE_REL, storedFile(HOTEL_RECORDS()));
  setProperty(w, alike);
  const p = await page(w);
  assert.deepEqual(p.opportunityLink.differs, []);
  const loans = w.fake.docs.get('sources/edgar/loans.json').body;
  const row = discoverOpportunities({ loans }).rows.find((r) => r.reviewId === w.id);
  const review = await collateralReview({ row, load: (paths) => w.client.load(paths), now: '2026-12-10' });
  const ids = (list) => list.map((b) => b.id).sort();
  assert.ok(p.market.benchmarks.length > 0);
  assert.deepEqual(ids(p.market.benchmarks), ids(review.benchmarks.properties[0].benchmarks));
  // ... and the page says so for a deal that differs, where they can part.
  setProperty(w, (q) => ({ ...alike(q), zip: cell('80203') }));
  const q = await page(w);
  assert.notDeepEqual(ids(q.market.benchmarks), ids(review.benchmarks.properties[0].benchmarks));
  assert.deepEqual(q.opportunityLink.differs, ['ZIP']);
});

// ---- Other kinds of property in other metros -------------------------------------------------------------------------------------------------------
const metroOnly = (sector, metro, metric, unit, value) => rec({ sector, metro, scope: { kind: 'metro', code: metro }, metric, unit, value });
test('a hotel deal in Austin and a retail deal in Phoenix read their own kind and metro, never the multifamily Denver figures', async () => {
  const market = [
    ...RECORDS(), ...HOTEL_RECORDS(),
    metroOnly('hospitality', '12420', 'occupancy', 'share', 0.66),
    rec({ sector: 'hospitality', metro: '12420', scope: { kind: 'zip', code: '78701' }, metric: 'adr', unit: 'usd-per-occupied-room-night', value: 201.25 }),
    rec({ sector: 'hospitality', metro: '12420', scope: { kind: 'county', code: '48453' }, metric: 'revpar', unit: 'usd-per-available-room-night', value: 120 }),
    metroOnly('retail', '38060', 'vacancy', 'share', 0.052),
    rec({ sector: 'retail', metro: '38060', scope: { kind: 'zip', code: '85004' }, metric: 'asking_rent', unit: 'usd-per-sf-year', value: 28.5 }),
    rec({ sector: 'retail', metro: '38060', scope: { kind: 'county', code: '04013' }, metric: 'cap_rate', unit: 'share', value: 0.067 }),
  ];
  const hotel = await world({ market, create: { type: 'hospitality', metro: '12420' }, place: { type: 'hospitality', metro: '12420', zip: '78701', county: '48453' } });
  const h = await page(hotel);
  assert.equal(h.market.state, 'matches');
  assert.deepEqual(h.market.benchmarks.map((b) => [b.sector, b.metro, b.metric]).sort(), [['hospitality', '12420', 'adr'], ['hospitality', '12420', 'occupancy'], ['hospitality', '12420', 'revpar']]);
  assert.deepEqual([...h.market.missing].sort(), ['new_supply', 'sale_price_per_key']);
  const retail = await world({ market, create: { type: 'retail', metro: '38060' }, place: { type: 'retail', metro: '38060', zip: '85004', county: '04013' } });
  const r = await page(retail);
  assert.deepEqual(r.market.benchmarks.map((b) => [b.sector, b.metro, b.metric]).sort(), [['retail', '38060', 'asking_rent'], ['retail', '38060', 'cap_rate'], ['retail', '38060', 'vacancy']]);
  // The same file read for a multifamily deal in Denver is different again (a hotel deal passed as multifamily would show these).
  const mf = await world({ market });
  assert.ok((await page(mf)).market.benchmarks.every((b) => b.sector === 'multifamily' && b.metro === '19740'));
  // The panel names the metro and the county, with their codes.
  const html = await renderHtml('app/deals/[id]/market-panel.jsx', { d: h });
  assert.ok(html.includes('Whole metro: Austin (12420)'));
  assert.ok(html.includes('County: Travis (48453)'));
  assert.ok(html.includes('ZIP 78701'));
  assert.ok(html.includes('$201.25'));
});

// ---- The panel, rendered ---------------------------------------------------------------------------------------------------------------------------
const esc = (s) => s.replace(/&/g, '&amp;').replace(/'/g, '&#x27;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const PANEL = 'app/deals/[id]/market-panel.jsx';
const noJunk = (html, name) => {
  assert.ok(!/undefined|\bnull\b|NaN/.test(html), `${name}: no undefined, null or NaN`);
  assert.ok(!/>\s*[-–—]\s*</.test(html), `${name}: no bare dash`);
};
test('the panel, rendered for every state: each sentence, stale versus current, the missing and unmatched lines, exact links, a captioned table with column headers, nothing unknown shown as a dash or zero', async () => {
  const w = await world();
  const p = await page(w);
  const sentences = { choose: W.CHOOSE, loadFailed: W.LOAD_FAILED, rulesUnreadable: W.RULES_UNREADABLE, unreadable: W.UNREADABLE, none: W.NONE_STORED, empty: W.EMPTY_FILE };
  for (const [state, text] of Object.entries(sentences)) {
    const html = await renderHtml(PANEL, { d: { market: { state }, metros: p.metros, counties: p.counties } });
    assert.ok(html.includes(`<p class="muted">${esc(text)}</p>`), state);
    assert.ok(!html.includes('<table'), state);
    noJunk(html, state);
  }
  for (const [state, text] of [['noneForKind', W.NONE_FOR_KIND], ['noScopeMatch', W.NO_SCOPE_MATCH]]) {
    const m = { ...p.market, state, benchmarks: [], unmatchedScopeCount: state === 'noScopeMatch' ? 3 : 0, missing: ['vacancy', 'cap_rate'] };
    const html = await renderHtml(PANEL, { d: { ...p, market: m } });
    assert.ok(html.includes(esc(text)), state);
    assert.ok(!html.includes('<table'), state);
    assert.ok(html.includes(esc(W.missingWords(['vacancy', 'cap_rate']))), state);
    assert.equal(html.includes(esc(W.unmatchedWords(3))), state === 'noScopeMatch', state);
    noJunk(html, state);
  }
  // The table.
  const html = await renderHtml(PANEL, { d: p });
  noJunk(html, 'matches');
  assert.equal(p.market.state, 'matches');
  assert.ok(html.includes(`<caption class="sr">${esc(W.CAPTION)}</caption>`));
  assert.equal((html.match(/<th scope="col"/g) ?? []).length, 6, 'six column headers, each with scope="col"');
  assert.ok(html.includes('Published aggregate value'));
  assert.ok(!html.includes('Reported value'));
  assert.equal((html.match(/<th scope="row">/g) ?? []).length, p.market.benchmarks.length);
  assert.ok(html.includes('<th scope="row">asking rent</th>'), 'the row header is the metric alone');
  assert.ok(html.includes(esc('Invented definition: the share of rentable units not occupied.')));
  // Stale versus current: the one stale row (cap rate) is marked, the three others are current.
  assert.equal(html.split(esc(W.STALE_WORDS)).length - 1, 1);
  assert.equal(html.split(esc(W.CURRENT_WORDS)).length - 1, 3);
  const staleRow = html.split('<tr>').find((r) => r.includes('cap rate'));
  assert.ok(staleRow.includes(esc(W.STALE_WORDS)) && !staleRow.includes(esc(W.CURRENT_WORDS)));
  // The lines under the table.
  assert.ok(html.includes(esc(W.missingWords(p.market.missing))));
  assert.ok(html.includes(esc(W.unmatchedWords(p.market.unmatchedScopeCount, W.leftOutMode(p.submarkets)))));
  assert.ok(html.includes(esc(p.market.caveat)));
  // Every source link: its exact href, its title, a note that it opens a new tab, and the publisher and dates beside it.
  assert.equal((html.match(/<a href="https:\/\/example\.test\/reports\/q3" target="_blank" rel="noreferrer">Invented Market Report Q3<span class="sr"> \(opens in a new tab\)<\/span><\/a>/g) ?? []).length, 4);
  assert.ok(html.includes('Invented Tourism Board, retrieved Oct 15, 2026'));
  assert.ok(html.includes('Approved for internal use Oct 16, 2026'));
  // Values in their own unit; the scope in words with its code.
  assert.ok(html.includes('6.1%') && html.includes('$1,875') && html.includes('$1,790'));
  assert.ok(html.includes('Whole metro: Denver (19740)') && html.includes('County: Denver (08031)') && html.includes('ZIP 80202'));
  assert.ok(html.includes('percent'));
  // A link with another address keeps that exact address.
  const other = { ...p, market: { ...p.market, benchmarks: p.market.benchmarks.map((b, i) => (i === 0 ? { ...b, source: { ...b.source, url: 'https://example.test/other/page-2' } } : b)) } };
  assert.ok((await renderHtml(PANEL, { d: other })).includes('<a href="https://example.test/other/page-2" target="_blank"'));
});

test('rows are keyed by position as well as id, so two stored records with the same id cannot share a key; the panel uses that key', async () => {
  const b = { id: 'same-id' };
  assert.notEqual(W.rowKey(b, 0), W.rowKey(b, 1));
  assert.equal(new Set([b, b, { id: 'other' }].map((x, i) => W.rowKey(x, i))).size, 3);
  assert.match(readFileSync(join(WEB, 'app/deals/[id]/market-panel.jsx'), 'utf8'), /key=\{rowKey\(b, i\)\}/);
  const w = await world();
  const p = await page(w);
  const dup = { ...p, market: { ...p.market, benchmarks: [p.market.benchmarks[0], p.market.benchmarks[0]] } };
  assert.equal(((await renderHtml(PANEL, { d: dup })).match(/<tr>/g) ?? []).length, 3, 'both rows are drawn');
});

test('a stored file with exactly one record is not "no figures"; the rules the page loads are the ones the engine is given', async () => {
  const w = await world({ market: [rec()] });
  const m = (await page(w)).market;
  assert.equal(m.state, 'matches');
  assert.equal(m.benchmarks.length, 1);
  // Rules whose buy box leaves out the stored record's metro: the engine refuses the stored record, so the state follows the rules it was given.
  const real = loadRules();
  const narrow = { ...real, buybox: { ...real.buybox, metros: real.buybox.metros.filter((c) => c !== '19740') } };
  assert.equal((await page(w, { loadMarketRules: () => narrow })).market.state, 'unreadable');
  assert.equal((await page(w, { loadMarketRules: () => real })).market.state, 'matches');
});

test('every unit the engine defines is worded plainly, a share is percent, and an unknown unit falls back to its stored words', async () => {
  const units = new Set(Object.values(METRICS).flatMap((m) => Object.values(m).map((v) => v[0])));
  assert.ok(units.size >= 12);
  const plain = { 'usd-per-key': 'dollars per key', 'usd-per-unit': 'dollars per unit', 'usd-per-sf': 'dollars per square foot', 'usd-per-unit-month': 'dollars per unit per month', 'usd-per-sf-year': 'dollars per square foot per year', 'usd-per-occupied-room-night': 'dollars per occupied room night', 'usd-per-available-room-night': 'dollars per available room night', rooms: 'rooms', units: 'units', 'square-feet': 'square feet', transactions: 'transactions', share: 'percent' };
  for (const u of units) { assert.ok(Object.hasOwn(W.UNIT_WORDS, u), `${u} has a plain wording`); assert.equal(W.unitOf({ unit: u }), plain[u], u); assert.ok(!/usd|-/.test(W.unitOf({ unit: u })), u); }
  assert.equal(W.unitOf({ unit: 'new-unit' }), 'new unit');
});

// ======================================================================================================================================================
// Recorded sub-markets (U5): a principal says which publisher's named area a deal sits in; the stored figures for exactly that area then show for that deal.
// ======================================================================================================================================================
import * as S from '../lib/deals-submarket.mjs';
import * as A from '../lib/deals-actions.mjs';
import { dealData } from '../lib/deals-pages.mjs';
import { validateDeal, MAX_SUBMARKETS, submarketsProblem } from '../../src/dealfields.mjs';
import { applyPatch } from '../../src/deals.mjs';

const PUB = 'Invented Research Co', NORTH = 'Invented North Corridor', SOUTH = 'Invented South Corridor', OTHER_PUB = 'Invented Analytics Ltd';
const staleSource = (pub) => ({ ...rec().source, publisher: pub, retrievedOn: '2025-02-10', approval: { by: 'Invented Principal', on: '2025-02-11', internalUse: true, method: 'manual' } });
const SUB = (o = {}) => rec({ scope: { kind: 'named-submarket', name: NORTH }, ...o, source: { ...rec().source, publisher: PUB, ...(o.source ?? {}) } });
const SUBS = () => [
  SUB({ metric: 'vacancy', value: 0.04 }),
  SUB({ metric: 'asking_rent', unit: 'usd-per-unit-month', value: 2100, period: { start: '2025-01-01', end: '2025-01-31' }, source: staleSource(PUB) }),   // stale
  SUB({ metric: 'new_supply', unit: 'units', value: 250 }),
  SUB({ scope: { kind: 'named-submarket', name: SOUTH }, metric: 'cap_rate', value: 0.055 }),
  SUB({ metric: 'closed_sales', unit: 'transactions', value: 9, source: { publisher: OTHER_PUB } }),                                          // another publisher's area of the same name
  SUB({ sector: 'retail', metric: 'vacancy', value: 0.08 }),                                                                                 // another kind of property
];
const ALL = () => [...RECORDS(), ...SUBS()];
const record = (w, o = {}) => ops.recordSubmarket(w.client, { id: w.id, seen: body(w.fake, w.id).updatedAt, metro: '19740', type: 'multifamily', pair: JSON.stringify([PUB, NORTH]), source: 'principal_estimate', asOf: '2026-12-01', by: 'Pat Example', now: NOW, ...o });
const entriesOf = (w) => body(w.fake, w.id).property.submarkets;

test('U5 rule: a stored record is shaped exactly as the engine shapes its own row (a metro-wide record gives the engine\'s row, stale and current)', () => {
  const stored = storedFile([rec(), rec({ metric: 'cap_rate', period: { start: '2025-01-01', end: '2025-01-31' }, source: { ...rec().source, retrievedOn: '2025-02-10', approval: { by: 'Invented Principal', on: '2025-02-11', internalUse: true, method: 'manual' } } })]);
  const engine = marketEvidenceFor({ row: { properties: [{ metro: '19740', sector: 'multifamily' }] }, stored, now: '2026-12-10' });
  const mine = stored.records.map((r) => S.shapeRow(r, { now: '2026-12-10', staleAfterDays: engine.staleAfterDays })).sort(S.byEngineOrder);
  assert.deepEqual(mine, engine.properties[0].benchmarks);
  assert.deepEqual(engine.properties[0].benchmarks.map((b) => b.status).sort(), ['current', 'stale']);
  assert.ok(!JSON.stringify(mine).includes('Invented Principal'), 'no approver name');
  assert.ok(!JSON.stringify(mine).includes('importedBy'));
});

test('U5 rule: matching is exact (case, spaces, publisher), bound to the metro and kind recorded, and an entry that matches nothing is "not used" with its reason', () => {
  const records = storedFile(ALL()).records;
  const base = { records, metro: '19740', type: 'multifamily', now: '2026-12-10', staleAfterDays: 365 };
  const E = (o = {}) => ({ metro: '19740', type: 'multifamily', publisher: PUB, name: NORTH, source: 'principal_estimate', asOf: '2026-12-01', ...o });
  const v = S.submarketView({ ...base, entries: [E()] });
  assert.deepEqual(v.rows.map((r) => r.metric).sort(), ['asking_rent', 'new_supply', 'vacancy']);
  assert.ok(v.rows.every((r) => r.scope.name === NORTH && r.source.publisher === PUB && r.sector === 'multifamily' && r.metro === '19740' && r.recorded.source === 'principal_estimate'));
  for (const bad of [{ name: NORTH.toLowerCase() }, { name: `${NORTH} ` }, { publisher: `${PUB} ` }, { publisher: PUB.toUpperCase() }, { name: 'Invented North' }]) {
    const x = S.submarketView({ ...base, entries: [E(bad)] });
    assert.deepEqual([x.rows.length, x.list[0].used, x.list[0].reason], [0, false, S.REASON_NO_FIGURE], JSON.stringify(bad));
  }
  // The same name from another publisher is another area.
  const o = S.submarketView({ ...base, entries: [E({ publisher: OTHER_PUB })] });
  assert.deepEqual(o.rows.map((r) => r.metric), ['closed_sales']);
  // Bound to the metro and kind: an entry for another metro or kind never matches, whatever is stored.
  for (const bad of [{ metro: '12420' }, { type: 'retail' }]) {
    const x = S.submarketView({ ...base, entries: [E(bad)] });
    assert.deepEqual([x.rows.length, x.list[0].used, x.list[0].reason], [0, false, S.REASON_CHANGED], JSON.stringify(bad));
  }
  const gone = S.submarketView({ ...base, entries: [E()], available: false });
  assert.deepEqual([gone.rows.length, gone.list[0].reason], [0, S.REASON_UNAVAILABLE]);
  assert.deepEqual(S.pairsFor(records, '19740', 'multifamily').map((x) => [x.publisher, x.name]), [[OTHER_PUB, NORTH], [PUB, NORTH], [PUB, SOUTH], ['Invented Tourism Board', 'Invented Riverside Submarket']]);
  assert.ok(S.hasPair(S.pairsFor(records, '19740', 'multifamily'), PUB, NORTH) && !S.hasPair(S.pairsFor(records, '19740', 'multifamily'), PUB, 'invented north corridor'));
});

test('U5 rule: the record is closed, capped and one per publisher for a metro and kind; an old deal with no list is valid and unchanged', () => {
  const base = { id: 'deal-0123456789', schema: 1, property: {}, loan: {}, income: {}, overrides: {}, moves: [], stage: 'found' };
  const E = (o = {}) => ({ metro: '19740', type: 'multifamily', publisher: PUB, name: NORTH, source: 'principal_estimate', asOf: '2026-12-01', ...o });
  const ok = (list) => validateDeal({ ...base, property: { submarkets: list } });
  assert.doesNotThrow(() => validateDeal(base));
  assert.doesNotThrow(() => ok([E()]));
  assert.ok(!('submarkets' in applyPatch(base, { property: { name: 'Quillon Test Apartments' } }, { by: 'Pat', now: '2026-12-10T00:00:00.000Z' }).property), 'an old deal is not rewritten with an empty list');
  const refused = [['not a list', 'x'], ['an extra field', [{ ...E(), note: 'free text' }]], ['a bad metro', [E({ metro: '99999' })]], ['a bad kind', [E({ type: 'castle' })]], ['no name', [E({ name: '' })]], ['spaces around', [E({ name: ' x' })]],
    ['a long name', [E({ name: 'x'.repeat(121) })]], ['a bad source', [E({ source: 'rumour' })]], ['a bad date', [E({ asOf: '2026-02-31' })]], ['twice for one publisher', [E(), E({ name: SOUTH })]]];
  for (const [what, list] of refused) assert.throws(() => ok(list), /The deal record is not valid/, what);
  assert.doesNotThrow(() => ok([E(), E({ metro: '12420' }), E({ type: 'retail' }), E({ publisher: OTHER_PUB })]), 'the same publisher for another metro, kind or other publisher is fine');
  const many = Array.from({ length: MAX_SUBMARKETS + 1 }, (_, i) => E({ publisher: `Invented Publisher ${i}` }));
  assert.equal(MAX_SUBMARKETS, 6);
  assert.doesNotThrow(() => ok(many.slice(0, MAX_SUBMARKETS)));
  assert.throws(() => ok(many), /at most 6 recorded sub-markets/);
});

test('U5 rule: the engine\'s applyPatch records, replaces one entry per publisher, caps the list, refuses a future date or a changed metro or kind, and stamps updatedBy and updatedAt', () => {
  const deal = { id: 'deal-0123456789', schema: 1, createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z', updatedBy: 'Old', property: { type: 'multifamily', metro: '19740', state: 'CO' }, loan: {}, income: {}, overrides: {}, moves: [], stage: 'found' };
  const at = '2026-12-10T10:00:00.000Z';
  const add = (d, o = {}) => applyPatch(d, { submarket: { op: 'add', metro: '19740', type: 'multifamily', publisher: PUB, name: NORTH, source: 'principal_estimate', asOf: '2026-12-01', ...o } }, { by: 'Pat Example', now: at });
  const one = add(deal);
  assert.deepEqual(one.property.submarkets, [{ metro: '19740', type: 'multifamily', publisher: PUB, name: NORTH, source: 'principal_estimate', asOf: '2026-12-01' }]);
  assert.deepEqual([one.updatedBy, one.updatedAt > deal.updatedAt], ['Pat Example', true]);
  const again = add(one, { name: SOUTH, source: 'broker', asOf: '2026-12-05' });
  assert.deepEqual(again.property.submarkets.map((e) => [e.publisher, e.name, e.source]), [[PUB, SOUTH, 'broker']], 'recording again replaces the publisher\'s entry');
  const two = add(one, { publisher: OTHER_PUB });
  assert.equal(two.property.submarkets.length, 2);
  let full = deal;
  for (let i = 0; i < MAX_SUBMARKETS; i++) full = add(full, { publisher: `Invented Publisher ${i}` });
  assert.equal(full.property.submarkets.length, MAX_SUBMARKETS);
  assert.throws(() => add(full, { publisher: 'Invented Publisher 99' }), /at most 6 recorded sub-markets\. Remove one first\./);
  assert.doesNotThrow(() => add(full, { publisher: 'Invented Publisher 0', name: SOUTH }), 'replacing at the cap is fine');
  assert.throws(() => add(deal, { asOf: '2026-12-11' }), /cannot be in the future/);
  assert.throws(() => add(deal, { asOf: '2026-1-1' }), /year-month-day/);
  assert.throws(() => add(deal, { source: 'rumour' }), /choose where you learned/);
  assert.throws(() => add(deal, { metro: '12420' }), /metro or kind of property changed/);
  assert.throws(() => add(deal, { type: 'retail' }), /metro or kind of property changed/);
  assert.throws(() => add({ ...deal, property: { metro: '19740' } }), /Choose a kind of property and a metro/);
  assert.throws(() => add(deal, { publisher: ' x' }), /Choose one of the listed sub-markets/);
  // Removal.
  const rm = (d, o = {}) => applyPatch(d, { submarket: { op: 'remove', metro: '19740', type: 'multifamily', publisher: PUB, ...o } }, { by: 'Pat Example', now: at });
  assert.ok(!('submarkets' in rm(two, { publisher: OTHER_PUB }).property) === false, 'one left');
  assert.deepEqual(rm(two).property.submarkets.map((e) => e.publisher), [OTHER_PUB]);
  assert.ok(!('submarkets' in rm(one).property), 'the last removal leaves no list');
  assert.deepEqual(rm(one, { metro: '12420' }).property.submarkets.length, 1, 'removal needs the entry\'s own metro');
  // A patch that records nothing changes nothing about the entries.
  assert.throws(() => applyPatch(deal, { submarket: { op: 'wipe' } }, { by: 'Pat', now: at }), /not a sub-market change/);
});

test('U5: recording through the page: only a stored pair is accepted, the stale-page guard holds, one entry per publisher, and the grade, calculator and every other field are untouched', async () => {
  const w = await world({ market: ALL() });
  const before = await page(w);
  const dealBefore = body(w.fake, w.id);
  // Not a stored pair, however it is spelled, and not a malformed choice.
  for (const pair of [JSON.stringify([PUB, 'Invented Typed Corridor']), JSON.stringify([PUB, NORTH.toLowerCase()]), JSON.stringify([PUB, `${NORTH} `]), JSON.stringify([OTHER_PUB, SOUTH]), 'free text', JSON.stringify([PUB]), JSON.stringify([1, 2])]) {
    await assert.rejects(record(w, { pair }), /not among the stored benchmarks|Choose one of the listed/, pair);
  }
  assert.deepEqual(body(w.fake, w.id), dealBefore, 'a refusal changes nothing');
  // A pair that is stored for another kind of property is not available for this deal.
  await assert.rejects(record(w, { pair: JSON.stringify([PUB, 'Invented Retail Only']) }), /not among the stored benchmarks/);
  // The stale-page guard.
  await assert.rejects(record(w, { seen: '2020-01-01T00:00:00.000Z' }), /Someone changed this deal/);
  await assert.rejects(record(w, { seen: null }), /Someone changed this deal/);
  // The deal's metro or kind is not what the form was drawn for.
  await assert.rejects(record(w, { type: 'retail', pair: JSON.stringify([PUB, NORTH]) }), /not among the stored benchmarks|metro or kind/);
  // Good.
  const r = await record(w);
  assert.equal(r.changed, true);
  const after = body(w.fake, w.id);
  assert.deepEqual(entriesOf(w), [{ metro: '19740', type: 'multifamily', publisher: PUB, name: NORTH, source: 'principal_estimate', asOf: '2026-12-01' }]);
  assert.equal(after.updatedBy, 'Pat Example');
  assert.ok(after.updatedAt > dealBefore.updatedAt);
  const strip = (d) => { const { updatedAt, updatedBy, ...rest } = d; return { ...rest, property: Object.fromEntries(Object.entries(rest.property).filter(([k]) => k !== 'submarkets')) }; };
  assert.deepEqual(strip(after), strip(dealBefore), 'only the list changed');
  // Recording another area of the same publisher replaces it.
  await record(w, { seen: after.updatedAt, pair: JSON.stringify([PUB, SOUTH]), source: 'broker', asOf: '2026-12-02' });
  assert.deepEqual(entriesOf(w).map((e) => [e.publisher, e.name, e.source, e.asOf]), [[PUB, SOUTH, 'broker', '2026-12-02']]);
  // Display only: the grade and the calculator are exactly what they were.
  const later = await page(w);
  for (const k of ['grade', 'shown', 'live', 'assumptions', 'comps', 'area', 'stage', 'saved']) assert.deepEqual(later[k], before[k], k);
  // A saved run holds nothing of it.
  await ops.saveDealRun(w.client, { id: w.id, by: 'Pat Example' });
  const run = [...w.fake.docs.entries()].filter(([p]) => p.startsWith(`deals/${w.id}/run-`));
  assert.ok(!JSON.stringify(run).match(/Invented Research Co|Invented South Corridor|"submarkets"/));
});

test('U5: a stored file that does not validate refuses a recording, and the market file is only ever read alone', async () => {
  const w = await world({ market: ALL() });
  seed(w.fake, MARKET_EVIDENCE_REL, { schema: 1, records: [{ id: 'x' }] });
  await assert.rejects(record(w), /could not be read, so nothing was recorded/);
  seed(w.fake, MARKET_EVIDENCE_REL, storedFile(ALL()));
  w.fake.calls.length = 0;
  await record(w);
  await ops.removeSubmarket(w.client, { id: w.id, seen: body(w.fake, w.id).updatedAt, metro: '19740', type: 'multifamily', publisher: PUB, by: 'Pat Example', now: NOW });
  await page(w);
  const loads = loadsOf(w.fake);
  assert.ok(loads.some(isMarket));
  assert.ok(loads.every((or) => !(isMarket(or) && /deals\/|candidates\//.test(or))), 'never in the same load as deals/ or candidates/');
  assert.ok(!readFileSync(join(WEB, '..', 'src/uow.mjs'), 'utf8').includes('market-evidence'));
});

test('U5: the figures show for exactly the recorded area; the left-out count goes down by the rows shown and the missing metrics are worked out again over everything shown', async () => {
  const w = await world({ market: ALL() });
  const p0 = await page(w);
  assert.equal(p0.market.benchmarks.some((b) => b.recorded), false);
  assert.equal(p0.market.unmatchedScopeCount, 2 + 5, 'the other ZIP, the riverside area and five records of the publishers\' areas');
  assert.deepEqual([...p0.market.missing].sort(), ['cap_rate', 'closed_sales', 'net_absorption', 'new_supply', 'sale_price_per_unit']);
  await record(w);
  const p1 = await page(w);
  const rec1 = p1.market.benchmarks.filter((b) => b.recorded);
  assert.deepEqual(rec1.map((b) => b.metric).sort(), ['asking_rent', 'new_supply', 'vacancy']);
  assert.ok(rec1.every((b) => b.scope.kind === 'named-submarket' && b.scope.name === NORTH && b.source.publisher === PUB && b.recorded.source === 'principal_estimate' && b.recorded.asOf === '2026-12-01'));
  assert.equal(p1.market.unmatchedScopeCount, p0.market.unmatchedScopeCount - 3);
  assert.deepEqual([...p1.market.missing].sort(), ['cap_rate', 'closed_sales', 'net_absorption', 'sale_price_per_unit'], 'the new current new_supply figure is counted; the stale rent is not');
  assert.equal(rec1.find((b) => b.metric === 'asking_rent').status, 'stale');
  assert.equal(rec1.find((b) => b.metric === 'vacancy').status, 'current');
  assert.deepEqual(p1.market.benchmarks.map((b) => b.id), [...p1.market.benchmarks].sort((a, b) => b.period.end.localeCompare(a.period.end) || a.id.localeCompare(b.id)).map((b) => b.id), 'engine order');
  // The same publisher's other area, and another publisher's area of the same name, never show.
  assert.ok(!p1.market.benchmarks.some((b) => b.scope.name === SOUTH || b.source.publisher === OTHER_PUB));
  // The engine's own rows are untouched: everything but the recorded rows equals what was shown before.
  assert.deepEqual(p1.market.benchmarks.filter((b) => !b.recorded), p0.market.benchmarks);
  assert.equal(p1.submarkets.rowsShown, 3);
  assert.ok(p1.submarkets.recorded[0].used);
  // Removing it takes the rows and the counts back.
  await ops.removeSubmarket(w.client, { id: w.id, seen: body(w.fake, w.id).updatedAt, metro: '19740', type: 'multifamily', publisher: PUB, by: 'Pat Example', now: NOW });
  const p2 = await page(w);
  assert.deepEqual([p2.market.benchmarks, p2.market.unmatchedScopeCount, p2.market.missing], [p0.market.benchmarks, p0.market.unmatchedScopeCount, p0.market.missing]);
  assert.equal(entriesOf(w), undefined);
});

test('U5: a recorded entry that matches nothing now, or whose metro or kind is no longer the deal\'s, is listed as not used with its reason and never matches', async () => {
  const w = await world({ market: ALL() });
  await record(w);
  // The deal's kind changes to retail: the entry stays, for apartments, and does not match the retail record of the same name.
  const retail = await world({ market: ALL() });
  await record(retail);
  const d = body(retail.fake, retail.id);
  seed(retail.fake, `deals/${retail.id}.json`, { ...d, property: { ...d.property, type: 'retail' } });
  const pr = await page(retail);
  assert.equal(pr.submarkets.recorded[0].used, false);
  assert.equal(pr.submarkets.recorded[0].reason, S.REASON_CHANGED);
  assert.ok(!pr.market.benchmarks.some((b) => b.recorded), 'the retail record named like it is not matched');
  // The metro changes: likewise.
  const moved = await world({ market: ALL() });
  await record(moved);
  const d2 = body(moved.fake, moved.id);
  seed(moved.fake, `deals/${moved.id}.json`, { ...d2, property: { ...d2.property, metro: '12420', state: 'TX', county: undefined } });
  const pm = await page(moved);
  assert.equal(pm.submarkets.recorded[0].reason, S.REASON_CHANGED);
  // The stored figures for the area go away: no figure.
  seed(w.fake, MARKET_EVIDENCE_REL, storedFile(RECORDS()));
  const pn = await page(w);
  assert.deepEqual([pn.submarkets.recorded[0].used, pn.submarkets.recorded[0].reason], [false, S.REASON_NO_FIGURE]);
  // The store cannot be read: listed, not used, and the page says the benchmarks are unreadable.
  seed(w.fake, MARKET_EVIDENCE_REL, { schema: 9, records: [] });
  const pu = await page(w);
  assert.deepEqual([pu.market.state, pu.submarkets.recorded[0].reason], ['unreadable', S.REASON_UNAVAILABLE]);
  // No kind of property: the panel's choose state, and the entry is still listed so it can be removed.
  const bare = await world({ market: ALL() });
  await record(bare);
  const d3 = body(bare.fake, bare.id);
  seed(bare.fake, `deals/${bare.id}.json`, { ...d3, property: { ...d3.property, type: null } });
  const pb = await page(bare);
  assert.equal(pb.market.state, 'choose');
  assert.equal(pb.submarkets.recorded[0].reason, S.REASON_CHANGED);
  // Even then the engine's list is not rewritten by reading.
  assert.equal(body(bare.fake, bare.id).property.submarkets.length, 1);
});

test('U5: the panel, rendered: the recorded rows say where they apply and who recorded them, differ from metro, county and ZIP rows, and the form, the empty sentence and the remove buttons are there', async () => {
  const w = await world({ market: ALL() });
  const actions = { record: '/test-record', remove: '/test-remove' };   // strings: a function action makes React add a script to the markup
  const p0 = await page(w);
  const h0 = await renderHtml(PANEL, { d: p0, actions });
  assert.ok(h0.includes('Record the publisher&#x27;s sub-market this deal sits in'));
  assert.ok(h0.includes(`<optgroup label="${PUB}">`) && h0.includes(`<optgroup label="${OTHER_PUB}">`));
  assert.ok(h0.includes(esc(JSON.stringify([PUB, NORTH]))) || h0.includes(JSON.stringify([PUB, NORTH]).replace(/"/g, '&quot;')));
  assert.ok(h0.includes('name="seen"') && h0.includes('name="metro"') && h0.includes('name="asOf"') && h0.includes('name="source"'));
  assert.ok(!h0.includes('Recorded sub-markets'), 'no list until one is recorded');
  assert.ok(!/undefined|\bnull\b|NaN/.test(h0), h0.match(/.{40}(undefined|\bnull\b|NaN).{40}/)?.[0]);
  await record(w);
  const p1 = await page(w);
  const h1 = await renderHtml(PANEL, { d: p1, actions });
  assert.ok(h1.includes(`Recorded sub-market: ${NORTH}`));
  assert.ok(h1.includes(esc(`${NORTH}, an area drawn by ${PUB}. A principal recorded this deal as sitting in it (${p1.sources.principal_estimate}, as of Dec 1, 2026).`)));
  assert.equal((h1.match(/<tr class="recorded">/g) ?? []).length, 3, 'the recorded rows carry their own class');
  assert.equal((h1.match(/<tr>/g) ?? []).length, p1.market.benchmarks.length - 3 + 1, 'the others are plain rows (and the header row)');
  assert.ok(h1.includes('<h3>Recorded sub-markets</h3>') && h1.includes('>Remove<span class="sr"> '));
  assert.ok(!h1.includes('Recorded, not used'));
  assert.ok(h1.includes(esc(W.unmatchedWords(p1.market.unmatchedScopeCount, W.leftOutMode(p1.submarkets)))));
  noJunk(h1, 'recorded');
  // Not used: listed with the reason and a Remove button.
  const d = body(w.fake, w.id);
  seed(w.fake, `deals/${w.id}.json`, { ...d, property: { ...d.property, type: 'retail' } });
  const h2 = await renderHtml(PANEL, { d: await page(w), actions });
  assert.ok(h2.includes('Recorded, not used: ') && h2.includes(esc(S.REASON_CHANGED)) && h2.includes('>Remove<span class="sr"> '));
  // Nothing stored for a named sub-market: one plain sentence instead of the form.
  const plain = await world({ market: RECORDS().filter((r) => r.scope.kind !== 'named-submarket') });
  const h3 = await renderHtml(PANEL, { d: await page(plain), actions });
  assert.ok(h3.includes(esc(S.NO_SUBMARKETS)) && !h3.includes('<select'));
  // No kind or no metro: no form at all.
  const none = await world({ market: ALL(), create: { type: 'multifamily' }, save: false });
  const h4 = await renderHtml(PANEL, { d: await page(none), actions });
  assert.ok(!h4.includes('<form') && h4.includes(esc(W.CHOOSE)));
  // The form posts to the page's actions.
  assert.match(readFileSync(join(WEB, 'app/deals/[id]/page.jsx'), 'utf8'), /<MarketPanel d=\{d\} actions=\{\{ record: recordSubmarketAction, remove: removeSubmarketAction \}\} \/>/);
});

test('U5: beside the links, one true sentence says the collateral review does not use the recorded sub-market, only while this page shows its figures; the existing sentence is unchanged', async () => {
  const w = await cmbsWorld();
  setProperty(w, alike);
  seed(w.fake, MARKET_EVIDENCE_REL, storedFile(HOTEL_SUBS()));
  const l0 = await linkOf(w);
  const h0 = await renderHtml('app/deals/[id]/opportunity-links.jsx', { link: l0 });
  assert.ok(!h0.includes('recorded'), 'nothing before one is recorded');
  await ops.recordSubmarket(w.client, { id: w.id, seen: body(w.fake, w.id).updatedAt, metro: '19740', type: 'hospitality', pair: JSON.stringify([PUB, NORTH]), source: 'broker', asOf: '2026-12-01', by: 'Pat Example', now: NOW });
  const l1 = await linkOf(w);
  assert.equal(l1.submarketRows, 2);
  const h1 = await renderHtml('app/deals/[id]/opportunity-links.jsx', { link: l1 });
  assert.ok(h1.includes(esc(W.submarketNote(l1))));
  assert.match(W.submarketNote(l1), /The collateral review does not use a recorded sub-market, so it does not show those figures\./);
  assert.deepEqual([l1.several, l1.differs], [l0.several, l0.differs], 'when the existing sentence shows is unchanged');
  const cn = W.collateralNote(l1);
  if (cn) assert.ok(h1.includes(esc(cn))); else assert.ok(!h1.includes('differ in'));
  // The entry matches nothing now: the sentence goes.
  seed(w.fake, MARKET_EVIDENCE_REL, storedFile(RECORDS()));
  assert.equal(W.submarketNote(await linkOf(w)), null);
  // No links, no sentence.
  assert.equal(await renderHtml('app/deals/[id]/opportunity-links.jsx', { link: null }), '');
});
const HOTEL_SUBS = () => [
  rec({ sector: 'hospitality', metric: 'occupancy', value: 0.7, scope: { kind: 'named-submarket', name: NORTH }, source: { ...rec().source, publisher: PUB } }),
  rec({ sector: 'hospitality', metric: 'adr', unit: 'usd-per-occupied-room-night', value: 170, scope: { kind: 'named-submarket', name: NORTH }, source: { ...rec().source, publisher: PUB } }),
];

test('U5: the collateral review gives the same result for a deal with and without a recorded sub-market', async () => {
  const w = await cmbsWorld();
  setProperty(w, alike);
  seed(w.fake, MARKET_EVIDENCE_REL, storedFile([...HOTEL_RECORDS(), ...HOTEL_SUBS()]));
  const loans = w.fake.docs.get('sources/edgar/loans.json').body;
  const row = discoverOpportunities({ loans }).rows.find((r) => r.reviewId === w.id);
  const review = () => collateralReview({ row, load: (paths) => w.client.load(paths), now: '2026-12-10' });
  const without = await review();
  await ops.recordSubmarket(w.client, { id: w.id, seen: body(w.fake, w.id).updatedAt, metro: '19740', type: 'hospitality', pair: JSON.stringify([PUB, NORTH]), source: 'broker', asOf: '2026-12-01', by: 'Pat Example', now: NOW });
  assert.equal(entriesOf(w).length, 1);
  assert.ok((await page(w)).market.benchmarks.some((b) => b.recorded), 'the deal page shows them');
  const withIt = await review();
  assert.deepEqual(withIt, without);
  assert.ok(!JSON.stringify(withIt).includes(NORTH), 'and the review never shows them');
});

test('U5: nothing model-facing reads the list: it is only in the deal and its unit of work loads deals/ alone', () => {
  const src = readFileSync(join(WEB, 'lib/deals-ops.mjs'), 'utf8');
  const fn = src.slice(src.indexOf('export async function recordSubmarket'), src.indexOf('export async function clearDenverParcel'));
  assert.ok(fn.includes('uow.dealLoads(id)'));
  assert.ok(!/MARKET_EVIDENCE_REL|market-evidence/.test(fn.slice(fn.indexOf('client.unitOfWork'))), 'the unit of work never names the benchmarks');
});

// ======================================================================================================================================================
// U5 review round: a malformed stored list, the qualification basis note, row shaping, and the faults the first tests missed.
// ======================================================================================================================================================
const setList = (w, list) => { const d = body(w.fake, w.id); seed(w.fake, `deals/${w.id}.json`, { ...d, property: { ...d.property, submarkets: list } }); };
const GOOD = { metro: '19740', type: 'multifamily', publisher: PUB, name: NORTH, source: 'principal_estimate', asOf: '2026-12-01' };
const formsOf = (html) => [...html.matchAll(/<form[^>]*>(.*?)<\/form>/gs)].map((m) => ({ names: [...m[1].matchAll(/<(?:input|select)[^>]*name="([^"]+)"/g)].map((x) => x[1]).sort(), html: m[1] }));
const fieldsOf = (formHtml) => Object.fromEntries([...formHtml.matchAll(/<input[^>]*type="hidden"[^>]*name="([^"]+)"[^>]*value="([^"]*)"/g)].map((m) => [m[1], m[2].replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, '&')]));
const fdOf = (o) => ({ has: (k) => Object.hasOwn(o, k), get: (k) => o[k] });
const depsFor = (w) => ({ requirePrincipal: async () => ({ denied: false, client: w.client, principal: { name: 'Pat Example' } }), flash: async () => {}, redirect: (to) => to });

test('U5 M1: a malformed list stored on a deal is not used: the page loads, shows one sentence, no rows, no form, no error text, no undefined, no negative count', async () => {
  const cases = { 'null entry': [null], 'a number': [1], 'two identical entries': [GOOD, GOOD], 'no publisher': [{ ...GOOD, publisher: undefined }],
    'a proto source and a garbage date': [{ ...GOOD, source: '__proto__', asOf: 'garbage' }], 'not a list': 'x', 'an extra field': [{ ...GOOD, note: 'free text' }], 'too many': Array.from({ length: 7 }, (_, i) => ({ ...GOOD, publisher: `Invented Publisher ${i}` })) };
  for (const [name, list] of Object.entries(cases)) {
    const w = await world({ market: ALL() });
    setList(w, list);
    const r = await dealData({ denied: false, client: w.client, rest: w.rest }, w.id, undefined);
    assert.equal(r.kind, 'ok', name);
    assert.deepEqual([r.d.submarkets.listUnreadable, r.d.submarkets.recorded, r.d.submarkets.rowsShown, r.d.submarkets.pairs], [true, [], 0, null], name);
    assert.ok(!r.d.market.benchmarks.some((b) => b.recorded), name);
    assert.ok(r.d.market.unmatchedScopeCount >= 0, name);
    const html = await renderHtml(PANEL, { d: r.d, actions: { record: '/r', remove: '/x' } });
    assert.ok(html.includes(esc(S.LIST_UNREADABLE)), name);
    assert.ok(!html.includes('<form') && !html.includes('Record the publisher') && !html.includes(esc(S.NO_SUBMARKETS)), `${name}: no form, and nothing offered`);   // the record form too: it is not drawn while the stored list is unusable
    assert.ok(!/undefined|\bnull\b|NaN|\[object|Cannot read|-\d+ stored/.test(html), `${name}: ${html.match(/.{30}(undefined|\bnull\b|NaN|\[object|Cannot read).{30}/)?.[0]}`);
    // The figures are the same as for a deal with no list at all.
    const none = await world({ market: ALL() });
    assert.deepEqual(r.d.market.benchmarks.length, (await page(none)).market.benchmarks.length, name);
  }
  // The rule is the deal record's own: one shared function, and a valid list is read.
  const w = await world({ market: ALL() });
  setList(w, [GOOD]);
  assert.equal((await page(w)).submarkets.listUnreadable, false);
  assert.equal(await submarketsProblem([GOOD]), null);
  for (const list of Object.values(cases)) assert.throws(() => validateDeal({ id: 'deal-0123456789', schema: 1, property: { submarkets: list } }), /The deal record is not valid/);
});

test('U5 S1: beside the form, while the links are shown, one sentence says a save changes the basis of the opportunity\'s qualification review; never without links', async () => {
  const w = await cmbsWorld();
  setProperty(w, alike);
  seed(w.fake, MARKET_EVIDENCE_REL, storedFile([...HOTEL_RECORDS(), ...HOTEL_SUBS()]));
  const withLinks = await page(w);
  assert.ok(withLinks.opportunityLink);
  const h = await renderHtml(PANEL, { d: withLinks, actions: { record: '/r', remove: '/x' } });
  assert.ok(h.includes('<form') && h.includes(esc(S.BASIS_NOTE)));
  assert.match(S.BASIS_NOTE, /saves this deal.*basis.*no longer qualified until a principal reviews it again/);
  // The qualification code: a changed linked-deal basis adds the reason that stops a review being "qualified".
  const q = readFileSync(join(WEB, '..', 'src/opportunities-qualification.mjs'), 'utf8');
  assert.ok(q.includes("linkedDeal:deal?{id:deal.id,updatedAt:deal.updatedAt") && q.includes("add('review-basis-changed')") && q.includes("reasons.length?RESEARCH_LEAD:'qualified'"));
  const hand = await world({ market: HOTEL_RECORDS().concat(HOTEL_SUBS()), create: { type: 'hospitality', metro: '19740' }, place: { type: 'hospitality' } });
  const ph = await page(hand);
  assert.equal(ph.opportunityLink, null);
  const h2 = await renderHtml(PANEL, { d: ph, actions: { record: '/r', remove: '/x' } });
  assert.ok(h2.includes('<form') && !h2.includes(esc(S.BASIS_NOTE)), 'no links, no sentence');
});

test('U5 S2: a stored scope or period with extra keys never reaches a row; a metro-wide record is still the engine\'s row', async () => {
  const file = storedFile([...RECORDS(), ...SUBS()]);
  const dirty = { ...file, records: file.records.map((r) => ({ ...r, scope: { ...r.scope, note: 'extra scope' }, period: { ...r.period, extra: 'extra period' } })) };
  const w = await world({ market: dirty });
  await record(w);
  const p = await page(w);
  assert.ok(p.market.benchmarks.some((b) => b.recorded));
  assert.ok(!JSON.stringify(p.market.benchmarks).match(/extra scope|extra period/), 'nothing extra reaches a row');
  const eng = marketEvidenceFor({ row: { properties: [{ metro: '19740', sector: 'multifamily', zip: '80202', countyFips: '08031' }] }, stored: dirty, now: '2026-12-10' });
  assert.deepEqual(p.market.benchmarks.filter((b) => !b.recorded), eng.properties[0].benchmarks);
  const r = dirty.records.find((x) => x.scope.kind === 'metro' && x.metric === 'vacancy' && x.sector === 'multifamily');
  assert.deepEqual(S.shapeRow(r, { now: '2026-12-10', staleAfterDays: 365 }), eng.properties[0].benchmarks.find((b) => b.id === r.id));
});

test('U5 S3: removing needs the stale-page guard, and a real remove and a real record work from the rendered forms\' own fields', async () => {
  const w = await world({ market: ALL() });
  await record(w);
  const rm = { id: w.id, metro: '19740', type: 'multifamily', publisher: PUB, by: 'Pat Example', now: NOW };
  await assert.rejects(ops.removeSubmarket(w.client, { ...rm, seen: '2020-01-01T00:00:00.000Z' }), /Someone changed this deal/);
  await assert.rejects(ops.removeSubmarket(w.client, { ...rm, seen: null }), /Someone changed this deal/);
  assert.equal(entriesOf(w).length, 1);
  // Remove, driven by exactly the fields the rendered Remove form carries.
  const html = await renderHtml(PANEL, { d: await page(w), actions: { record: '/r', remove: '/x' } });
  const remove = formsOf(html).find((f) => f.names.includes('publisher'));
  assert.deepEqual(remove.names, ['id', 'metro', 'publisher', 'seen', 'type']);
  await A.removeSubmarket(fdOf(fieldsOf(remove.html)), depsFor(w));
  assert.equal(entriesOf(w), undefined, 'the form\'s own fields removed it');
  // Record, driven by the rendered form's own hidden fields plus the choices a person makes.
  const html2 = await renderHtml(PANEL, { d: await page(w), actions: { record: '/r', remove: '/x' } });
  const form = formsOf(html2).find((f) => f.names.includes('pair'));
  await A.recordSubmarket(fdOf({ ...fieldsOf(form.html), pair: JSON.stringify([PUB, NORTH]), source: 'broker', asOf: '2026-12-02' }), depsFor(w));
  assert.deepEqual(entriesOf(w).map((e) => [e.publisher, e.name, e.source]), [[PUB, NORTH, 'broker']]);
});

test('U5 S3: the sentence about the review needs at least one recorded figure shown; the form is offered only when the store was read', async () => {
  const link = { reviewHref: '/a', qualifyHref: '/b', several: false, differs: [] };
  assert.equal(W.submarketNote(link), null);
  assert.equal(W.submarketNote({ ...link, submarketRows: 0 }), null);
  assert.ok(!(await renderHtml('app/deals/[id]/opportunity-links.jsx', { link })).includes('recorded'));
  assert.ok((await renderHtml('app/deals/[id]/opportunity-links.jsx', { link: { ...link, submarketRows: 2 } })).includes('does not use a recorded sub-market'));
  const w = await world({ market: ALL() });
  const actions = { record: '/r', remove: '/x' };
  const broken = { ...w.client, load: async (paths) => { if (paths.some((x) => x.startsWith('market-evidence/'))) throw new Error('boom'); return w.client.load(paths); } };
  const states = { loadFailed: await page({ ...w, client: broken }), rulesUnreadable: await page(w, { loadMarketRules: () => { throw new Error('x'); } }) };
  seed(w.fake, MARKET_EVIDENCE_REL, { schema: 1, records: [{ id: 'x' }] });
  states.unreadable = await page(w);
  seed(w.fake, MARKET_EVIDENCE_REL, { schema: 1, records: [] });
  states.empty = await page(w);
  w.fake.docs.delete(MARKET_EVIDENCE_REL);
  states.none = await page(w);
  for (const [name, d] of Object.entries(states)) { assert.equal(d.market.state, name, name); const hh = await renderHtml(PANEL, { d, actions }); assert.ok(!hh.includes('<form') && !hh.includes(esc(S.NO_SUBMARKETS)) && !hh.includes('Record the publisher'), `${name}: nothing to record`); }
  seed(w.fake, MARKET_EVIDENCE_REL, storedFile(ALL()));
  assert.ok((await renderHtml(PANEL, { d: await page(w), actions })).includes('<form'));
});

test('U5 S3: a pair stored only for another metro is neither offered nor accepted', async () => {
  const austin = SUB({ metro: '12420', scope: { kind: 'named-submarket', name: 'Invented Austin Strip' } });
  assert.deepEqual(S.pairsFor(storedFile([austin]).records, '19740', 'multifamily'), []);
  assert.deepEqual(S.pairsFor(storedFile([austin]).records, '12420', 'multifamily').map((x) => x.name), ['Invented Austin Strip']);
  const w = await world({ market: [...ALL(), austin] });
  assert.ok(!(await renderHtml(PANEL, { d: await page(w), actions: { record: '/r', remove: '/x' } })).includes('Invented Austin Strip'));
  await assert.rejects(record(w, { pair: JSON.stringify([PUB, 'Invented Austin Strip']) }), /not among the stored benchmarks/);
});

test('U5 S3: a deal whose only shown figures are recorded ones shows the table, not the "none is metro-wide" sentence', async () => {
  const w = await world({ market: SUBS() });
  const before = await page(w);
  assert.equal(before.market.state, 'noScopeMatch');
  await record(w);
  const after = await page(w);
  assert.equal(after.market.state, 'matches');
  const html = await renderHtml(PANEL, { d: after, actions: { record: '/r', remove: '/x' } });
  assert.ok(html.includes('<table') && !html.includes(esc(W.NO_SCOPE_MATCH)));
});

test('U5 S3: a record right at the 365-day boundary is current, one day older is stale, for the engine\'s rows and for recorded rows alike', async () => {
  const at = (end) => ({ period: { start: '2025-06-01', end }, source: { ...rec().source, retrievedOn: end, approval: { by: 'Invented Principal', on: end, internalUse: true, method: 'manual' } } });
  const market = [rec({ metric: 'vacancy', ...at('2025-12-10') }), rec({ metric: 'cap_rate', ...at('2025-12-09') }),
    SUB({ metric: 'asking_rent', unit: 'usd-per-unit-month', value: 2000, ...at('2025-12-10'), source: { ...at('2025-12-10').source, publisher: PUB } }),
    SUB({ metric: 'new_supply', unit: 'units', value: 5, ...at('2025-12-09'), source: { ...at('2025-12-09').source, publisher: PUB } })];
  const w = await world({ market });
  await record(w);
  const b = (await page(w)).market.benchmarks;
  const st = (metric) => b.find((x) => x.metric === metric).status;
  assert.deepEqual([st('vacancy'), st('cap_rate'), st('asking_rent'), st('new_supply')], ['current', 'stale', 'current', 'stale']);
});

test('U5 S4: every form the panel draws is one of the two sub-market forms, with exactly their fields, and no field carries a benchmark figure', async () => {
  const w = await world({ market: ALL() });
  await record(w);
  const p = await page(w);
  const html = await renderHtml(PANEL, { d: p, actions: { record: '/r', remove: '/x' } });
  const forms = formsOf(html);
  assert.equal(forms.length, 2);
  const sets = { record: ['asOf', 'id', 'metro', 'pair', 'seen', 'source', 'type'], remove: ['id', 'metro', 'publisher', 'seen', 'type'] };
  for (const f of forms) assert.ok([sets.record, sets.remove].some((s) => JSON.stringify(s) === JSON.stringify(f.names)), JSON.stringify(f.names));
  const values = [...html.matchAll(/<(?:input|option)[^>]*value="([^"]*)"/g)].map((m) => m[1]);
  for (const b of p.market.benchmarks) assert.ok(!values.some((v) => v === String(b.value)), `no field carries ${b.value}`);
  assert.ok(!/name="(v:|value|figure|benchmark)/.test(html));
});

test('U5 nice: each Remove button names its area and publisher for a screen reader', async () => {
  const w = await world({ market: ALL() });
  await record(w);
  const html = await renderHtml(PANEL, { d: await page(w), actions: { record: '/r', remove: '/x' } });
  assert.ok(html.includes(`>Remove<span class="sr"> ${NORTH}, ${PUB}</span></button>`));
});

test('U5 closing: a hand-made request against a damaged list gets the plain record sentence and writes nothing; what else is refused or not', async () => {
  for (const [name, list] of [['the string x', 'x'], ['[null]', [null]], ['a duplicated entry', [GOOD, GOOD]]]) {
    const w = await world({ market: ALL() });
    setList(w, list);
    const before = JSON.stringify([...w.fake.docs.entries()]);
    const plainSentence = /The deal record is not valid: /;
    for (const [what, run] of [['record', () => record(w)], ['remove', () => ops.removeSubmarket(w.client, { id: w.id, seen: body(w.fake, w.id).updatedAt, metro: '19740', type: 'multifamily', publisher: PUB, by: 'Pat Example', now: NOW })]]) {
      await assert.rejects(run(), (e) => plainSentence.test(e.message) && !/filter|Cannot read|not a function|undefined/.test(e.message), `${name}: ${what}`);
    }
    assert.equal(JSON.stringify([...w.fake.docs.entries()]), before, `${name}: nothing was written`);
    // The other saves of the deal.
    await assert.rejects(ops.saveDealInputs(w.client, { id: w.id, get: getter({ form: 'deal', seen: body(w.fake, w.id).updatedAt, name: 'Quillon Test Apartments' }), by: 'Pat Example' }), plainSentence, `${name}: saving inputs`);
    await assert.rejects(ops.moveDealStage(w.client, { id: w.id, to: 'screened', expectFrom: 'found', seen: body(w.fake, w.id).updatedAt, by: 'Pat Example', now: NOW, rest: w.rest }), plainSentence, `${name}: a stage move`);
    const run = await ops.saveDealRun(w.client, { id: w.id, by: 'Pat Example' });
    assert.ok(run.n >= 1, `${name}: saving a run is not refused`);
  }
});

test('U5 closing: recording what is already recorded writes nothing, and the record form is not drawn while the list is unusable', async () => {
  const w = await world({ market: ALL() });
  await record(w);
  const at = body(w.fake, w.id).updatedAt;
  const again = await record(w, { seen: at });
  assert.equal(again.changed, false);
  assert.equal(body(w.fake, w.id).updatedAt, at, 'an unchanged recording does not stamp the deal');
  setList(w, [GOOD, GOOD]);
  const html = await renderHtml(PANEL, { d: await page(w), actions: { record: '/r', remove: '/x' } });
  assert.ok(!html.includes('<form') && !html.includes('Record the publisher'));
});

test('U5 left-out sentence: true in each of the four cases (nothing recorded; a recorded sub-market shown; recorded but none used; the recorded list unreadable), as rendered', async () => {
  const actions = { record: '/r', remove: '/x' };
  const leftOut = async (w) => { const d = await page(w); return { d, html: await renderHtml(PANEL, { d, actions }) }; };
  const phrase = (d, mode) => esc(W.unmatchedWords(d.market.unmatchedScopeCount, mode));
  const NONE = /No named sub-market is assigned to this deal/;
  // (a) nothing recorded.
  const w = await world({ market: ALL() });
  const a = await leftOut(w);
  assert.equal(W.leftOutMode(a.d.submarkets), 'none');
  assert.ok(a.html.includes(phrase(a.d, 'none')) && NONE.test(a.html));
  // (b) a recorded sub-market whose figures are shown: other values are still left out, and the page does not say no sub-market is assigned.
  await record(w);
  const b = await leftOut(w);
  assert.equal(W.leftOutMode(b.d.submarkets), 'shown');
  assert.ok(b.d.market.unmatchedScopeCount > 0 && b.html.includes('Recorded sub-market: '));
  assert.ok(b.html.includes(phrase(b.d, 'shown')) && !NONE.test(b.html));
  assert.match(W.unmatchedWords(1, 'shown'), /^1 stored value was not geographically matched to this deal and is not for a sub-market recorded on this deal, so is not shown\.$/);
  // (c) recorded, but none used: the kind of property changed, so the entry applies to nothing.
  const d0 = body(w.fake, w.id);
  seed(w.fake, `deals/${w.id}.json`, { ...d0, property: { ...d0.property, type: 'retail' } });
  const c = await leftOut(w);
  assert.equal(W.leftOutMode(c.d.submarkets), 'unused');
  assert.ok(c.d.market.unmatchedScopeCount > 0 && c.html.includes(phrase(c.d, 'unused')) && !NONE.test(c.html));
  assert.ok(!c.html.includes('Recorded sub-market: '), 'no recorded rows in this case');
  // (d) the recorded list cannot be read.
  seed(w.fake, `deals/${w.id}.json`, { ...d0, property: { ...d0.property, submarkets: [null] } });
  const dd = await leftOut(w);
  assert.equal(W.leftOutMode(dd.d.submarkets), 'unreadable');
  assert.ok(dd.d.market.unmatchedScopeCount > 0 && dd.html.includes(phrase(dd.d, 'unreadable')) && !NONE.test(dd.html));
  // Each sentence is its own, singular and plural, with the hyphen.
  for (const n of [1, 3]) assert.equal(new Set(W.LEFT_OUT_MODES.map((m) => W.unmatchedWords(n, m))).size, 4);
  for (const m of W.LEFT_OUT_MODES) assert.ok(!/submarket/.test(W.unmatchedWords(2, m)) && !/\s-\d/.test(W.unmatchedWords(2, m)));
});

test('the sale-price benchmarks: each kind shows its own metro-scope figure with the right metric and unit, in dollars and plain unit words, and the metric leaves the missing list', async () => {
  const cases = [
    { kind: 'hospitality', metro: '12420', place: { zip: '78701', county: '48453' }, metric: 'sale_price_per_key', unit: 'usd-per-key', value: 185000, dollars: '$185,000', words: 'dollars per key', missing: 'sale price per key' },
    { kind: 'multifamily', metro: '19740', place: {}, metric: 'sale_price_per_unit', unit: 'usd-per-unit', value: 212.5, dollars: '$212.50', words: 'dollars per unit', missing: 'sale price per unit' },
    { kind: 'retail', metro: '38060', place: { zip: '85004', county: '04013' }, metric: 'sale_price_per_sf', unit: 'usd-per-sf', value: 240, dollars: '$240', words: 'dollars per square foot', missing: 'sale price per sf' },
  ];
  for (const c of cases) {
    const make = (records) => world({ market: records, create: { type: c.kind, metro: c.metro }, place: { type: c.kind, metro: c.metro, ...c.place } });
    const without = await page(await make({ schema: 1, records: [] }));
    assert.ok(without.market.missing.includes(c.metric), `${c.kind}: missing before`);
    const w = await make([metroOnly(c.kind, c.metro, c.metric, c.unit, c.value)]);
    const p = await page(w);
    assert.equal(p.market.state, 'matches', c.kind);
    assert.deepEqual(p.market.benchmarks.map((b) => [b.metric, b.unit, b.value]), [[c.metric, c.unit, c.value]], c.kind);
    assert.ok(!p.market.missing.includes(c.metric), `${c.kind}: no longer missing`);
    assert.equal(W.valueOf(p.market.benchmarks[0]), c.dollars);
    assert.equal(W.unitOf(p.market.benchmarks[0]), c.words);
    const html = await renderHtml(PANEL, { d: p });
    assert.ok(html.includes(`<th scope="row">${c.metric.replace(/_/g, ' ')}</th>`), c.kind);
    assert.ok(html.includes(`${c.dollars}<div class="small muted">${c.words}</div>`), `${c.kind}: dollar value and plain unit in the row`);
    assert.ok(!html.includes('usd per'), `${c.kind}: no raw unit words`);
    noJunk(html, c.kind);
    assert.equal(W.missingWords([c.metric]), `No current figure for: ${c.missing}.`);
  }
  assert.equal(W.missingWords(['sale_price_per_key']), 'No current figure for: sale price per key.');
});
