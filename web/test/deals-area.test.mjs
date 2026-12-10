// The area facts on the Deals pages (web/lib/deals-ops.mjs, deals-area.mjs, app/deals/[id]/area-panel.jsx): the page reads exactly the documents it needs, in a
// separate read-only load that is never joined to deals/; the panel shows the notice and caveat word for word and every figure with its margin and source; a
// failed area read leaves the page and the board working; a read changes nothing. Invented deals and Census figures only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakePostgrest } from '../../test/postgrest-fake.mjs';
import { platformClient, pathFilter } from '../../src/platform/client.mjs';
import { dealAreaLoads, areaLoadsFor } from '../../src/uow.mjs';
import { restReader } from '../lib/rest.mjs';
import * as ops from '../lib/deals-ops.mjs';
import { AREA_NOTICE, AREA_CAVEAT, NO_ZIP, NO_COUNTY, NOT_ZCTA, OUTSIDE_STATES, NOT_LOADED, UNREADABLE, SAVED_RUN_LINE, shown, measureShown, cbpRows, locationWords } from '../lib/deals-area.mjs';

const URL_ = 'https://example-project.supabase.test';
const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const NOW = new Date('2026-12-10T12:00:00Z');
const getter = (o) => (k) => (Object.hasOwn(o, k) ? o[k] : null);
const seed = (fake, path, body) => fake.docs.set(path, { path, kind: 'json', body, text: null, version: 1 });
const body = (fake, id) => fake.docs.get(`deals/${id}.json`).body;
const isArea = (or) => /^\(path\.eq\."area\//.test(or);

function setup() {
  const fake = fakePostgrest();
  const opts = { url: URL_, key: 'anon-key', accessToken: 'user:pat@example.test', fetchImpl: fake.fetchImpl };
  return { fake, client: platformClient(opts), rest: restReader(opts) };
}
async function world({ withArea = true } = {}) {
  const { fake, client, rest } = setup();
  const props = [0.7, 0.72, 0.74, 0.76, 0.78].map((occupancy) => ({ sector: 'multifamily', metro: { cbsa: '19740', label: 'Denver' }, units: 100, noi: 1000000, valuation: 10000000, valuationDate: '2026-03-01', occupancy, dscr: 1.2 }));
  seed(fake, 'sources/edgar/loans.json', Object.fromEntries(props.map((p, i) => [`cmbs:1:${i}`, { key: `cmbs:1:${i}`, properties: [p] }])));
  if (withArea) {
    seed(fake, 'area/state.json', { schema: 1, acs5: { vintage: 2024, period: '2020-2024', complete: true, pulledOn: '2026-12-12' }, cbp: { vintage: 2023, complete: true, pulledOn: '2026-12-12' } });
    seed(fake, 'area/acs/zcta/802.json', { vintage: 2024, geos: { '80202': { B25004_002: [310, 130], B25004_003: [60, 41], B25003_003: [6200, 410], B19013_001: [72000, 9000], B25064_001: [1850, 124], B01003_001: [12400, 610], B25001_001: [9800, 540], B25003_001: [6900, 450], B25002_001: [9800, 540], B25002_003: [600, 200] } } });
    seed(fake, 'area/acs/county/08.json', { vintage: 2024, geos: { '08031': { B19013_001: [85000, 1200], B01003_001: [715000, 0], B25064_001: [1700, 20], B25001_001: [300000, 900], B25003_001: [200000, 800], B25002_001: [300000, 900], B25002_003: [20000, 500] } } });
    seed(fake, 'area/cbp/county/08.json', { vintage: 2023, geos: { '08031': { '00': { estab: [20000, null], emp: [360000, null], pay: [31000000, null], empNoise: 'G' }, '721': { estab: [300, null], emp: [null, null, 'D'], pay: [null, null, 'D'], empNoise: null } } } });
  }
  const { id } = await ops.createDeal(client, { get: getter({ type: 'multifamily', metro: '19740' }), by: 'Pat Example' });
  const form = { id, seen: body(fake, id).updatedAt, form: 'deal', type: 'multifamily', metro: '19740', name: 'Quillon Test Apartments', city: 'Anytown',
    'v:property.size': '120', 's:property.size': 'broker', 'd:property.size': '2026-11-01', 'v:property.yearBuilt': '2004', 's:property.yearBuilt': 'public_record', 'd:property.yearBuilt': '2026-11-01',
    'v:property.zip': '80202', 's:property.zip': 'public_record', 'd:property.zip': '2026-11-01', 'v:property.county': '08031', 's:property.county': 'public_record', 'd:property.county': '2026-11-01',
    'v:loan.balance': '9,000,000', 's:loan.balance': 'bank_tape', 'd:loan.balance': '2026-11-30', 'v:loan.owed': '9,600,000', 's:loan.owed': 'bank_tape', 'd:loan.owed': '2026-11-30',
    'v:loan.rate': '6.5', 's:loan.rate': 'bank_tape', 'd:loan.rate': '2026-11-30', 'v:loan.maturity': '2027-06-30', 's:loan.maturity': 'bank_tape', 'd:loan.maturity': '2026-11-30',
    'v:loan.paymentStatus': 'late_90_plus', 's:loan.paymentStatus': 'bank_tape', 'd:loan.paymentStatus': '2026-11-30', 'v:loan.lien': 'first', 's:loan.lien': 'bank_tape', 'd:loan.lien': '2026-11-30',
    'v:income.noi': '1,200,000', 's:income.noi': 'broker', 'd:income.noi': '2026-11-01', 'v:income.occupancy': '91', 's:income.occupancy': 'broker', 'd:income.occupancy': '2026-11-01', holderKind: 'trust', 'o:currentAmortYears': '30' };
  await ops.saveDealInputs(client, { id, get: getter(form), by: 'Pat Example' });
  return { fake, client, rest, id };
}
const loadsOf = (fake) => fake.calls.filter((c) => c.method === 'GET' && c.path === 'documents').map((c) => c.query.or);

test('the page reads exactly the area documents dealAreaLoads names, in a load of its own, and none but the state document when the deal has no ZIP and no county', async () => {
  const w = await world();
  w.fake.calls.length = 0;
  const p = await ops.dealPage(w.client, w.id, { now: NOW, rest: w.rest });
  const area = loadsOf(w.fake).filter(isArea);
  assert.deepEqual(area, [pathFilter(dealAreaLoads({ zip: '80202', county: '08031' }))]);
  assert.deepEqual(dealAreaLoads({ zip: '80202', county: '08031' }), ['area/state.json', 'area/acs/zcta/802.json', 'area/cbp/zip/802.json', 'area/acs/county/08.json', 'area/cbp/county/08.json']);
  assert.ok(loadsOf(w.fake).every((or) => isArea(or) ? !/deals\//.test(or) : !/area\//.test(or)), 'no load holds both deals/ and area/');
  assert.equal(p.area.loaded, true);
  assert.deepEqual(['rentalVacancy', 'incomeRatio', 'jobsPerResident'].map((k) => p.area.measures[k].ok), [true, true, true]);
  // No ZIP, no county: only the state document is read.
  const { id: bare } = await ops.createDeal(w.client, { get: getter({ type: 'multifamily', metro: '19740' }), by: 'Pat Example' });
  w.fake.calls.length = 0;
  const q = await ops.dealPage(w.client, bare, { now: NOW, rest: w.rest });
  assert.deepEqual(loadsOf(w.fake).filter(isArea), [pathFilter(['area/state.json'])]);
  assert.equal(q.area.measures.rentalVacancy.reason, 'no ZIP code recorded for this deal');
});

test('the grade on the page uses the area; a saved run\'s place is frozen without it and the page says so; the board grades every deal with one area load for the whole list', async () => {
  const w = await world();
  const p = await ops.dealPage(w.client, w.id, { now: NOW, rest: w.rest });
  assert.equal(p.grade.parts.place.components.find((c) => c.id === 'areaRentalTightness').status, 'scored');
  assert.equal(p.grade.parts.place.components.find((c) => c.id === 'areaRentalTightness').basis, 'imprecise');
  await ops.saveDealRun(w.client, { id: w.id, by: 'Pat Example' });
  const saved = await ops.dealPage(w.client, w.id, { run: '1', now: NOW, rest: w.rest });
  assert.equal(saved.chosen.grade.area, 'not_included');
  assert.equal(saved.grade.parts.place.components.find((c) => c.id === 'areaJobBase').status, 'not_applicable');
  assert.match(readFileSync(join(WEB, 'app/deals/[id]/grade.jsx'), 'utf8'), /SAVED_RUN_LINE/);
  assert.equal(SAVED_RUN_LINE, 'A saved run\'s place grade does not include area facts, so it can differ from the live grade.');
  // The board: one separate area load for the list, exact paths for the distinct prefixes, and the cards carry the grade with area.
  await ops.createDeal(w.client, { get: getter({ type: 'multifamily', metro: '19740' }), by: 'Pat Example' });
  w.fake.calls.length = 0;
  const b = await ops.boardPage(w.client, { params: {}, now: NOW, rest: w.rest });
  const area = loadsOf(w.fake).filter(isArea);
  assert.deepEqual(area, [pathFilter(areaLoadsFor([{ zip: '80202', county: '08031' }, { zip: null, county: null }]))]);
  const card = b.groups.open[0].cards.find((c) => c.id === w.id);
  assert.equal(card.grade.parts.place.components.find((c) => c.id === 'areaJobBase').status, 'scored');
  assert.equal(b.areaFailed, false);
  // A move computes "incomplete grade" with the same area.
  const moved = await ops.moveDealStage(w.client, { id: w.id, to: 'screened', expectFrom: 'found', seen: body(w.fake, w.id).updatedAt, by: 'Pat Example', now: NOW, rest: w.rest });
  assert.equal(moved.moved, true);
});

test('with no area tables stored, or a failed area read, the page and the board render, the three components do not apply, and the panel says so', async () => {
  const empty = await world({ withArea: false });
  const p = await ops.dealPage(empty.client, empty.id, { now: NOW, rest: empty.rest });
  assert.equal(p.area, null);
  assert.equal(p.areaFailed, false);
  assert.equal(p.grade.parts.place.components.find((c) => c.id === 'areaJobBase').reason, 'Area facts are not loaded.');
  const b = await ops.boardPage(empty.client, { params: {}, now: NOW, rest: empty.rest });
  assert.equal(b.groups.open[0].cards[0].grade.parts.place.components.find((c) => c.id === 'areaIncome').status, 'not_applicable');
  // A failed read.
  const w = await world();
  const broken = { ...w.client, load: async (prefixes) => { if (prefixes.some((x) => x.startsWith('area/'))) throw new Error('boom: private detail'); return w.client.load(prefixes); } };
  const q = await ops.dealPage(broken, w.id, { now: NOW, rest: w.rest });
  assert.deepEqual([q.area, q.areaFailed], [null, true]);
  assert.equal(q.grade.parts.place.components.find((c) => c.id === 'areaJobBase').status, 'not_applicable');
  assert.ok(q.grade.parts.place.points > 0, 'the grade is still worked out');
  const qb = await ops.boardPage(broken, { params: {}, now: NOW, rest: w.rest });
  assert.equal(qb.areaFailed, true);
  assert.match(readFileSync(join(WEB, 'app/deals/board.jsx'), 'utf8'), /The area facts could not be read/);
  assert.ok(!JSON.stringify(q).includes('private detail'), 'nothing of the error reaches the page');
  // A move still works with the area read failing.
  assert.equal((await ops.moveDealStage(broken, { id: w.id, to: 'screened', expectFrom: 'found', seen: body(w.fake, w.id).updatedAt, by: 'Pat Example', now: NOW, rest: w.rest })).moved, true);
});

test('the panel: the notice and the caveat word for word, every figure with its margin, period and table, a wide margin chip, a missing figure with its reason (never 0)', async () => {
  assert.equal(AREA_NOTICE, 'This product uses the Census Bureau Data API but is not endorsed or certified by the Census Bureau.');
  assert.equal(AREA_CAVEAT, 'These are survey estimates for the whole ZIP area or county, not this building\'s rent, income or occupancy. A ZIP code tabulation area is the Census Bureau\'s approximation of a postal ZIP and can differ from it.');
  const panel = readFileSync(join(WEB, 'app/deals/[id]/area-panel.jsx'), 'utf8');
  for (const w of ['AREA_NOTICE', 'AREA_CAVEAT', 'MIXED_PERIODS', 'WIDE', 'NOT_LOADED', 'UNREADABLE', 'vintageWords']) assert.match(panel, new RegExp(w), w);
  assert.doesNotMatch(panel, /['"]use client['"]|useState|useEffect|onClick/);
  assert.match(readFileSync(join(WEB, 'app/deals/[id]/page.jsx'), 'utf8'), /<AreaPanel d=\{d\} \/>/);
  const w = await world();
  const p = await ops.dealPage(w.client, w.id, { now: NOW, rest: w.rest });
  const rent = shown(p.area.facts.zip[0]);
  assert.deepEqual([rent.value, rent.margin, rent.wide], ['$1,850', '± $124', false]);
  assert.equal(p.area.facts.zip[0].table, 'B25064');
  const vac = measureShown('rentalVacancy', p.area.measures.rentalVacancy);
  assert.deepEqual([vac.value, vac.margin, vac.wide], ['4.7%', '± 2.0 points', true]);
  assert.match(vac.rel, /41 percent of the figure/);
  const jobs = measureShown('jobsPerResident', p.area.measures.jobsPerResident);
  assert.equal(jobs.value, '0.50 jobs per resident');
  const share = shown(p.area.facts.zip.find((f) => f.id === 'renterShare'));
  assert.ok(share.value && /points$/.test(share.margin));
  // A missing figure has its reason and no number.
  const miss = shown({ ok: false, reason: 'the Census published no figure for this area (too few survey responses)' });
  assert.deepEqual([miss.value, miss.why], [null, 'the Census published no figure for this area (too few survey responses)']);
  assert.equal(shown({ ok: true, value: 5, margin: null, unit: 'count' }).margin, 'margin of error not published');
  const rows = cbpRows(p.area.county.cbp);
  assert.deepEqual([rows[0].jobs.text, rows[1].jobs.text, rows[2].listed], ['360,000', 'Withheld (flag D)', false]);
  assert.equal(rows[2].estab.text, 'Not listed');
  // The sentences for each way a place can have no figures.
  assert.equal(locationWords({ zip: null, status: 'none' }), NO_ZIP);
  assert.equal(locationWords({ fips: null, status: 'none' }), NO_COUNTY);
  assert.equal(locationWords({ zip: '78702', status: 'not_zcta' }), NOT_ZCTA);
  assert.equal(locationWords({ zip: '10001', status: 'outside' }), OUTSIDE_STATES);
  assert.match(NOT_LOADED, /Area facts are not loaded/);
  assert.match(UNREADABLE, /could not be read/);
});

test('reading the deal page and the board changes no document, and the area panel and its library are server code with no advice words', async () => {
  const w = await world();
  const before = JSON.stringify([...w.fake.docs.entries()].map(([k, d]) => [k, d.version, d.body]));
  await ops.dealPage(w.client, w.id, { now: NOW, rest: w.rest });
  await ops.dealPage(w.client, w.id, { run: '1', now: NOW, rest: w.rest });
  await ops.boardPage(w.client, { params: {}, now: NOW, rest: w.rest });
  assert.equal(JSON.stringify([...w.fake.docs.entries()].map(([k, d]) => [k, d.version, d.body])), before);
  for (const f of ['lib/deals-area.mjs', 'app/deals/[id]/area-panel.jsx']) {
    const text = readFileSync(join(WEB, f), 'utf8').replace(/\/\/.*$/gm, '');
    assert.doesNotMatch(text, /\b(you should|we recommend|recommended bid|buy now|good deal)\b/i, f);
    assert.doesNotMatch(text, /\bfetch\b|api\.census\.gov|CENSUS_API_KEY/, `${f} reaches out or names the key`);
  }
});

test('an area rule file that cannot be read says so on the page and the board, and nothing else says it; any other failure of the figures has its own line; neither repeats an error message', async () => {
  const { RULES_UNREADABLE, FIGURES_UNREADABLE } = await import('../lib/deals-area.mjs');
  const w = await world();
  const panel = readFileSync(join(WEB, 'app/deals/[id]/area-panel.jsx'), 'utf8');
  assert.match(panel, /d\.areaRulesFailed \? <p className="muted">\{RULES_UNREADABLE\}<\/p> : d\.areaFiguresFailed \? <p className="muted">\{FIGURES_UNREADABLE\}<\/p>/);
  // The rule file is not valid, or is not JSON: loadAreaRules throws, with a message that must not appear anywhere.
  for (const loader of [() => { throw new Error('area.json is not valid: SECRET-MARKER-ONE'); }, () => JSON.parse('{ not json SECRET-MARKER-ONE')]) {
    const p = await ops.dealPage(w.client, w.id, { now: NOW, rest: w.rest, loadAreaRules: loader });
    assert.deepEqual([p.area, p.areaRulesFailed, p.areaFiguresFailed, p.areaFailed], [null, true, false, false]);
    assert.equal(p.grade.parts.place.components.find((c) => c.id === 'areaJobBase').reason, 'Area facts are not loaded.');
    const b = await ops.boardPage(w.client, { params: {}, now: NOW, rest: w.rest, loadAreaRules: loader });
    assert.equal(b.areaFailed, true);
    assert.ok(!JSON.stringify([p, b]).includes('SECRET-MARKER-ONE'), 'no error message is repeated');
  }
  // The rules load but the figures fail (reading a stored document throws): its own line, not the rules line.
  const broken = { ...w.client, load: async (prefixes) => { const snap = await w.client.load(prefixes); return prefixes.some((x) => x.startsWith('area/')) ? { ...snap, docs: new Proxy({}, { get() { throw new Error('SECRET-MARKER-TWO'); } }) } : snap; } };
  const q = await ops.dealPage(broken, w.id, { now: NOW, rest: w.rest });
  assert.deepEqual([q.area, q.areaRulesFailed, q.areaFiguresFailed], [null, false, true]);
  assert.equal(FIGURES_UNREADABLE, 'The area figures could not be read.');
  assert.notEqual(FIGURES_UNREADABLE, RULES_UNREADABLE);
  assert.ok(!JSON.stringify(q).includes('SECRET-MARKER-TWO'));
  assert.equal((await ops.boardPage(broken, { params: {}, now: NOW, rest: w.rest })).areaFailed, true);
});

test('the panel wording for an unusable figure that still has a value: the value, its margin and the reason, never a bare dash', async () => {
  const { judge } = await import('../../src/area.mjs');
  const unusable = judge(0.05, 0.2, { wideFrom: 0.3, unusableFrom: 1 }, 0.06);
  assert.equal(unusable.ok, false);
  const x = measureShown('rentalVacancy', unusable);
  assert.deepEqual([x.value, x.margin], ['5.0%', '± 20.0 points']);
  assert.match(x.why, /^The margin of error is 400 percent of the figure and 333 percent of the component's scale/);
  const panel = readFileSync(join(WEB, 'app/deals/[id]/area-panel.jsx'), 'utf8');
  assert.match(panel, /x\.why && !x\.value \? .* : x\.why \? <><td className="num">\{x\.value\}<\/td><td>\{x\.margin\}\. <span className="muted">\{x\.why\}<\/span><\/td><\/>/);
  const none = measureShown('rentalVacancy', { ok: false, reason: 'no ZIP code recorded for this deal' });
  assert.deepEqual([none.value, none.why], [null, 'No ZIP code recorded for this deal.']);
});
