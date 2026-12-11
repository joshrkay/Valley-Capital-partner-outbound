// The City of Austin's permit facts on the Deals page (web/lib/deals-ops.mjs, deals-austin.mjs, app/deals/[id]/austin-panel.jsx): the page reads exactly the documents dealAustinLoads
// names, in a load of its own, after reading the deal's county and metro in a load of deals/ alone, and none for a deal that is not an Austin deal; a failed read or a damaged rule file
// leaves the page working; the words are pinned and true of the code. Invented deals, streets and permits only; no request to anything but a fake.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, cpSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakePostgrest } from '../../test/postgrest-fake.mjs';
import { platformClient, pathFilter } from '../../src/platform/client.mjs';
import { dealAustinLoads } from '../../src/uow.mjs';
import { loadAustinRules, buildDocuments } from '../../src/austin.mjs';
import { rowAttrs, groupRow, NOW as PULL, MULTI } from '../../test/austin-kit.mjs';
import { restReader } from '../lib/rest.mjs';
import * as ops from '../lib/deals-ops.mjs';
import * as W from '../lib/deals-austin.mjs';

const URL_ = 'https://example-project.supabase.test';
const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const NOW = new Date('2026-12-13T12:00:00Z');
const getter = (o) => (k) => (Object.hasOwn(o, k) ? o[k] : null);
const seed = (fake, path, body) => fake.docs.set(path, { path, kind: 'json', body, text: null, version: 1 });
const body = (fake, id) => fake.docs.get(`deals/${id}.json`).body;
const loadsOf = (fake) => fake.calls.filter((c) => c.method === 'GET' && c.path === 'documents').map((c) => c.query.or);
const isPlace = (or) => /place\/austin\//.test(or);
const rules = loadAustinRules();

const permits = () => [rowAttrs(), rowAttrs({ project_id: '9000002', permit_number: '9025-000002 BP', work_class: 'Remodel', permit_class: 'C-1000 Commercial Remodel', issue_date: '2025-03-04T00:00:00.000', calendar_year_issued: '2025', housing_units: undefined, total_new_add_sqft: undefined, remodel_repair_sqft: '5000', total_job_valuation: undefined, certificate_of_occupancy: 'No' }),
  rowAttrs({ project_id: '9000003', permit_number: '9026-000003 BP', original_address1: '88 SAMPLE ST', original_zip: '78702', permit_class: 'C- 327 Stores & Customer Services', housing_units: undefined })];
const supply = () => [groupRow('78701', 2026, MULTI, 4, 400, 380000), groupRow('78701', 2025, MULTI, 3, 250, 230000), groupRow('78701', 2025, 'C- 213 Hotels, Motels, & Tourist Cabins', 1, 120, 60000)];
const mix = () => [{ original_zip: '78701', jurisdiction: 'AUSTIN FULL PURPOSE', n: '40' }, { original_zip: '78701', jurisdiction: 'AUSTIN 2 MILE ETJ', n: '10' }];

async function world({ county = '48453', metro = '12420', street = '4417 E Quillon Way', zip = '78701', withTables = true } = {}) {
  const fake = fakePostgrest();
  const opts = { url: URL_, key: 'anon-key', accessToken: 'user:pat@example.test', fetchImpl: fake.fetchImpl };
  const client = platformClient(opts), rest = restReader(opts);
  if (withTables) {
    const built = buildDocuments({ permits: permits(), supply: supply(), excluded: [], zipmix: mix(), rules, pullId: 'pull-1', now: PULL, edited: '2026-12-09T13:08:58Z', latest: '2026-12-08' });
    assert.equal(built.ok, true);
    for (const [path, doc] of Object.entries(built.docs)) seed(fake, path, doc);
  }
  const { id } = await ops.createDeal(client, { get: getter({ type: 'multifamily', ...(metro ? { metro } : {}) }), by: 'Pat Example' });
  const form = { id, seen: body(fake, id).updatedAt, form: 'deal', type: 'multifamily', ...(metro ? { metro } : {}), street, ...(county ? { 'v:property.county': county, 's:property.county': 'public_record', 'd:property.county': '2026-11-01' } : {}),
    ...(zip ? { 'v:property.zip': zip, 's:property.zip': 'public_record', 'd:property.zip': '2026-11-01' } : {}) };
  await ops.saveDealInputs(client, { id, get: getter(form), by: 'Pat Example' });
  return { fake, client, rest, id };
}

test('the page reads the deal first, then exactly the paths dealAustinLoads names in a load of its own, and shows the permits at the street and the ZIP\'s supply; the grade does not move', async () => {
  const w = await world();
  w.fake.calls.length = 0;
  const p = await ops.dealPage(w.client, w.id, { now: NOW, rest: w.rest });
  const all = loadsOf(w.fake);
  const mine = all.filter(isPlace);
  assert.deepEqual(mine, [pathFilter(dealAustinLoads({ county: '48453', metro: '12420', street: '4417 E Quillon Way', zip: '78701' }))]);
  assert.ok(all.every((or) => (isPlace(or) ? !/deals\//.test(or) : !/place\//.test(or))), 'no load holds both deals/ and place/');
  assert.ok(all.findIndex((or) => /deals\//.test(or)) < all.findIndex((or) => isPlace(or)), 'the deal is read before any Austin document');
  const ax = p.austin;
  assert.deepEqual([ax.applicable, ax.failed, ax.rulesFailed, ax.figuresFailed, ax.view.permits.status, ax.view.permits.sites.length], [true, false, false, false, 'one', 1]);
  assert.deepEqual(ax.view.permits.sites[0].permits.map((q) => q.no), ['9026-000001 BP', '9025-000002 BP']);
  assert.equal(ax.view.supply.status, 'ok');
  assert.deepEqual(ax.view.supply.years[0].cells.housing3, { permits: 4, amount: 400, noFigure: 0 });
  const bare = await world({ withTables: false });
  const r = await ops.dealPage(bare.client, bare.id, { now: NOW, rest: bare.rest });
  assert.deepEqual(p.grade.parts, r.grade.parts, 'the grade is the same with and without the Austin tables');
  assert.deepEqual([r.austin.applicable, r.austin.view, r.austin.failed], [true, null, false]);
});

test('a deal that is not an Austin deal loads nothing from place/: another county, Bastrop in the Austin metro, no county and another metro, no county and no metro; one with no county and the Austin metro does', async () => {
  for (const [name, o, expectLoad] of [['denver', { county: '08031', metro: '19740' }, false], ['bastrop', { county: '48021', metro: '12420' }, false], ['no county, another metro', { county: null, metro: '19740' }, false], ['no county, no metro', { county: null, metro: null }, false],
    ['no county, the Austin metro', { county: null, metro: '12420' }, true], ['Williamson', { county: '48491', metro: '12420' }, true], ['Hays', { county: '48209', metro: '12420' }, true]]) {
    const w = await world(o);
    w.fake.calls.length = 0;
    const p = await ops.dealPage(w.client, w.id, { now: NOW, rest: w.rest });
    assert.equal(loadsOf(w.fake).some(isPlace), expectLoad, name);
    assert.equal(p.austin.applicable, expectLoad, name);
    assert.equal(p.austin.view !== null, expectLoad, name);
  }
});

test('no tables stored, a failed read, a damaged rule file and unreadable figures: the page renders, the grade is worked out, and nothing of the error reaches the page', async () => {
  const w = await world();
  const broken = { ...w.client, load: async (prefixes) => { if (prefixes.some((x) => x.startsWith('place/'))) throw new Error('boom: private detail'); return w.client.load(prefixes); } };
  const q = await ops.dealPage(broken, w.id, { now: NOW, rest: w.rest });
  assert.deepEqual([q.austin.failed, q.austin.view], [true, null]);
  assert.ok(q.grade && !q.grade.unavailable, 'the grade is still worked out');
  assert.ok(!JSON.stringify(q.austin).includes('private detail'));
  const bad = await ops.dealPage(w.client, w.id, { now: NOW, rest: w.rest, loadAustinRules: () => { throw new Error('boom'); } });
  assert.equal(bad.austin.rulesFailed, true);
  assert.ok(!JSON.stringify(bad.austin).includes('boom'));
  // A state document of the wrong kind of thing is "not loaded"; a shard that is junk is "no match", and neither crashes.
  const junk = await world();
  seed(junk.fake, 'place/austin/state.json', 'text');
  const j = await ops.dealPage(junk.client, junk.id, { now: NOW, rest: junk.rest });
  assert.equal(j.austin.view, null);
});

test('a damaged, missing or wrongly typed austin.json never crashes a page: its own sentence, no error text and no path, with nothing stubbed (a child process on a damaged copy of the engine)', () => {
  const copy = (damage) => {
    const root = mkdtempSync(join(tmpdir(), 'austin-engine-'));
    cpSync(join(WEB, '..'), root, { recursive: true, filter: (src) => !/[\\/](node_modules|\.git|\.claude|\.next|web|test|docs|supabase|scripts)([\\/]|$)/.test(src.slice(join(WEB, '..').length)) });
    damage(join(root, 'austin.json'));
    return root;
  };
  const damages = { 'not JSON': (f) => writeFileSync(f, '{ not json'), missing: (f) => rmSync(f), 'wrong types': (f) => writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(join(WEB, '..', 'austin.json'), 'utf8')), shards: 'many', maxDropShare: 'x' })) };
  for (const [name, damage] of Object.entries(damages)) {
    const root = copy(damage);
    let out;
    try { out = execFileSync(process.execPath, [join(WEB, 'test/austin-damaged-child.mjs')], { env: { PATH: process.env.PATH, ENGINE_ROOT: root }, encoding: 'utf8', stdio: 'pipe' }); } finally { rmSync(root, { recursive: true, force: true }); }
    const r = JSON.parse(out);
    for (const k of ['austin', 'denver', 'bastrop']) assert.equal(r[k].page, 'renders', `${name} ${k}`);
    assert.deepEqual([r.austin.austin.applicable, r.austin.austin.rulesFailed, r.austin.austin.line, r.austin.austin.view], [false, true, true, null], name);
    assert.deepEqual([r.denver.austin.rulesFailed, r.denver.austin.line], [true, false], `${name}: a Denver deal shows no Austin line`);
    assert.doesNotMatch(out, /austin-engine|Unexpected token|ENOENT|JSON|\/tmp\//, `${name}: no error text or path`);
  }
});

test('the panel: a server component; a deal that is not an Austin deal draws one line or nothing, never a section; the sections use the pinned words', () => {
  const panel = readFileSync(join(WEB, 'app/deals/[id]/austin-panel.jsx'), 'utf8');
  assert.doesNotMatch(panel, /['"]use client['"]|useState|useEffect|onClick|<form|action=/, 'display only: no form, no action, nothing saved');
  assert.match(panel, /if \(!ax\.applicable\) \{[\s\S]*?return <p className="muted small">/, 'a deal that is not an Austin deal draws a line, not a section');
  assert.ok(panel.indexOf('if (!ax.applicable)') < panel.indexOf('<h2 id="h-austin">Austin permits and new supply <Chip'));
  assert.ok(panel.indexOf('if (!ax.applicable)') < panel.indexOf('W.CITY_WORDS'));
  assert.match(panel, /ax\.rulesFailed\) return ax\.line \? <p[^\n]*W\.RULES_UNREADABLE/);
  for (const w of ['CITY_WORDS', 'NOT_GRADED', 'NOT_LOADED', 'FAILED', 'FIGURES_UNREADABLE', 'sourceLine', 'severalWords', 'noMatchWords', 'COVERAGE', 'SUPPLY_NOTE', 'SUPPLY_UNITS_NOTE', 'PERMITS_NOTE', 'NOT_ON_LIST_LINE', 'mixWarning', 'implausible', 'staleWords', 'REFRESHING', 'zipAbsent']) assert.match(panel, new RegExp(`W\\.${w}`), w);
  assert.equal((panel.match(/W\.NOT_ON_LIST_LINE/g) ?? []).length, 1);
  assert.match(panel, /p\.state === 'TX'|ax\.line/);
  const ops_ = readFileSync(join(WEB, 'lib/deals-ops.mjs'), 'utf8');
  assert.match(ops_, /p\.state === 'TX' \|\| p\.metro === '12420'/, 'only a deal that may be in Austin gets even a line');
});

test('the words are pinned, and each is true of the code', () => {
  assert.equal(W.CITY_WORDS, 'The City says: "The data provided are for informational use only and may differ from official department data."');
  assert.equal(W.NOT_GRADED, 'These facts are shown for checking only. They are not part of the grade.');
  assert.equal(W.NOT_LOADED, 'Austin permit facts are not loaded: the City\'s tables have not been pulled into this tool yet, so nothing is shown.');
  assert.equal(W.NOT_APPLICABLE('Bastrop County'), 'These facts exist only for properties in Travis, Williamson or Hays county, where the City of Austin lies. This deal\'s county is Bastrop County.');
  assert.equal(W.NO_COUNTY_LINE, 'Add the county under Inputs. Nothing is guessed from the city or street.');
  assert.equal(W.NO_STREET, 'This deal has no street address. Type one under Inputs.');
  assert.equal(W.NO_NUMBER, 'The street has no number, so no permit was searched.');
  assert.equal(W.noMatchWords(2016, true), 'No stored permit matches this street and number in this ZIP. Only building permits in the City\'s commercial classes (which include buildings of three or more housing units), for new construction, additions, shells and remodels since 2016, are stored. A typo, a different spelling of the street or a property outside the City of Austin reads the same. The City writes highway addresses its own way (for example with IH and SVRD); a different spelling will not match.');
  assert.doesNotMatch(W.noMatchWords(2016, false), /in this ZIP/, 'without a ZIP on the deal the sentence does not say "in this ZIP"');
  assert.equal(W.severalWords(3, 'exact'), '3 addresses match. Nothing is picked for you.');
  assert.equal(W.severalWords(1, 'loose'), '1 address may match (a direction, street type or ZIP is missing on one side). Nothing is picked for you.');
  assert.equal(W.staleWords(31), 'The Austin tables were pulled 31 days ago or more. A newer pull may exist.');
  assert.equal(W.FAILED, 'The Austin facts could not be read just now, so nothing about Austin is shown. The rest of the page is unaffected.');
  assert.equal(W.supplyHeading('78701'), 'New building permits issued by the City of Austin in ZIP 78701, by year issued. New construction only; additions and remodels are left out.');
  assert.equal(W.SUPPLY_UNITS_NOTE, 'Housing units are the permit\'s own count. Square feet are the permit\'s new additional square feet and may include parking, balconies and common areas. Hotel rooms are not shown.');
  assert.equal(W.zipAbsent('78799', 2016), 'The City\'s permit file has no building permits for ZIP 78799 since 2016. It may lie wholly outside the City.');
  assert.equal(W.mixWarning(80, 2016), 'Only 80 percent of the City\'s building permits in this ZIP since 2016 were in its full-purpose or limited-purpose area; the rest were in its extraterritorial area or another area.');
  assert.equal(W.sourceLine('2026-12-12', '2026-12-09T13:08:58Z', '2026-12-08'), 'Source: City of Austin, Texas, Issued Construction Permits (data.austintexas.gov, dataset 3syk-w9eu), licence Public Domain U.S. Government, pulled Dec 12, 2026, rows last updated by the City Dec 9, 2026, permits issued through Dec 8, 2026. City of Austin, Texas - data.austintexas.gov.');
  assert.match(W.sourceLine('2026-12-12', null), /rows last updated by the City not known\./.source ? /rows last updated by the City not known/ : /x/, 'an import has no update time, and the line says so');
  // Every claim in a sentence matches the rule file: the left-out list and the caps are the rule file's, not typed twice.
  assert.equal(W.implausible(2, rules.supply.maxUnitsPerPermit, rules.supply.maxSqftPerPermit), '2 new permits in the years shown with an implausible figure (over 1,500 units or 3,000,000 square feet) were left out of these sums.');
  assert.match(W.SUPPLY_NOTE, /expired ones are counted/);
  assert.deepEqual(rules.supply.excludeStatuses.concat(rules.supply.excludeStatusPrefixes), ['VOID', 'Withdrawn', 'Aborted', 'Cancelled']);
  assert.match(W.HOTEL_NOTE, /not shown as rooms/);
});

test('the cells: a figure the City did not record is "not recorded", never 0; zero is zero only as a count of permits or an amount of supply; valuation is per permit and nothing is summed', () => {
  const rv = { classLabels: rules.permits.classLabels, statusLabels: rules.permits.statusLabels };
  const rows = W.permitRows([{ no: '9026-000001 BP', issued: '2026-06-01', class: 'C105', work: 'New', status: 'F', units: 118, newSqft: 90000, remSqft: null, valuation: 7000000, co: 'Yes', unit: null },
    { no: '9025-000002 BP', issued: '2025-03-04', class: 'C1099', work: 'Remodel', status: 'not on the list', units: 0, newSqft: 0, remSqft: 5000, valuation: 'unreadable', co: 'not on the list', unit: '200' }], rv);
  assert.deepEqual(rows[0].cells, ['9026-000001 BP', 'Jun 1, 2026', 'C105, Five or more family buildings', 'New', 'Final', '118', '90,000 sq ft', 'not recorded', '$7,000,000', 'Yes', 'not recorded']);
  assert.deepEqual(rows[1].cells, ['9025-000002 BP', 'Mar 4, 2025', 'C1099', 'Remodel', 'not on the list', 'not recorded', 'not recorded', '5,000 sq ft', 'unreadable', 'not on the list', '200']);
  assert.ok(W.marksNotOnList([{ permits: [{ status: 'not on the list' }] }]));
  assert.ok(!W.marksNotOnList([{ permits: [{ status: 'F', class: 'C105' }] }], rv));
  assert.equal(W.cell(0, 'money'), 'not recorded');
  const sup = { years: [{ year: 2026, partYear: true, cells: { a: { permits: 0, amount: 0 }, b: { permits: 1, amount: 1 } } }], totals: { a: { permits: 0, amount: 0 }, b: { permits: 1, amount: 1 } } };
  const sr = W.supplyRows(sup, [{ key: 'a', label: 'A', amount: 'units' }, { key: 'b', label: 'B', amount: 'sqft' }], { fromYear: 2016 });
  assert.deepEqual(sr[0].cells, ['2026 (part year)', '0 permits, 0 units', '1 permit, 1 sq ft']);
  assert.deepEqual(sr[1].cells, ['Since 2016', '0 permits, 0 units', '1 permit, 1 sq ft']);
  const lib = readFileSync(join(WEB, 'lib/deals-austin.mjs'), 'utf8');
  assert.doesNotMatch(lib.replace(/\/\/.*$/gm, '').replace(/'[^'\n]*rooms[^'\n]*'/g, ''), /\brooms\b/i, 'hotel units are never shown as rooms');
  assert.doesNotMatch(lib, /valuation[^\n]*(sum|total of)/i.source ? /reduce\([^)]*valuation/ : /x/);
});

test('a deal outside Texas and outside the Austin metro gets nothing; a Texas deal in another county gets one line; a damaged state record or a missing shard reads as unreadable figures', async () => {
  const den = await world({ county: '08031', metro: '19740' });
  const d = await ops.dealPage(den.client, den.id, { now: NOW, rest: den.rest });
  assert.deepEqual([d.austin.applicable, d.austin.line, d.austin.view, d.austin.failed, d.austin.rulesFailed], [false, false, null, false, false]);
  const bas = await world({ county: '48021', metro: '12420' });
  const b = await ops.dealPage(bas.client, bas.id, { now: NOW, rest: bas.rest });
  assert.deepEqual([b.austin.applicable, b.austin.line, b.austin.reason], [false, true, 'not_applicable']);
  const w = await world();
  const stateDoc = w.fake.docs.get('place/austin/state.json');
  const saved = { ...stateDoc.body };
  stateDoc.body = { ...saved, fromYear: undefined };
  const p = await ops.dealPage(w.client, w.id, { now: NOW, rest: w.rest });
  assert.deepEqual([p.austin.figuresFailed, p.austin.view], [true, null], 'no first year: unreadable figures, not "since undefined"');
  stateDoc.body = saved;
  w.fake.docs.delete('place/austin/permits/31.json');
  const q = await ops.dealPage(w.client, w.id, { now: NOW, rest: w.rest });
  assert.deepEqual([q.austin.figuresFailed, q.austin.view], [true, null], 'a missing shard is unreadable figures, not no match');
  assert.ok(q.grade && !q.grade.unavailable);
});

test('the panel labels a loose match "(may match)", maps an unreadable street, and shows a group with no figure as "figure not recorded"', () => {
  const panel = readFileSync(join(WEB, 'app/deals/[id]/austin-panel.jsx'), 'utf8');
  assert.match(panel, /s\.tier === 'exact' \? '' : ' \(may match\)'/);
  assert.match(panel, /unreadable_street: W\.UNREADABLE_STREET/);
  assert.equal(W.UNREADABLE_STREET, 'The street could not be read as a street number and a name, so no permit was searched.');
  const sup = { years: [{ year: 2026, partYear: false, cells: { a: { permits: 4, amount: 0, noFigure: 4 }, b: { permits: 3, amount: 30, noFigure: 1 }, c: { permits: 0, amount: 0, noFigure: 0 } } }], totals: { a: { permits: 4, amount: 0, noFigure: 4 }, b: { permits: 3, amount: 30, noFigure: 1 }, c: { permits: 0, amount: 0, noFigure: 0 } } };
  const r = W.supplyRows(sup, [{ key: 'a', label: 'A', amount: 'units' }, { key: 'b', label: 'B', amount: 'units' }, { key: 'c', label: 'C', amount: 'sqft' }], { fromYear: 2016 });
  assert.deepEqual(r[0].cells, ['2026', '4 permits, figure not recorded', '3 permits, 30 units, 1 with no figure', '0 permits, 0 sq ft']);
  const mixed = { years: [{ year: 2026, partYear: false, cells: { a: { permits: 2, amount: 118, noFigure: 1 } } }], totals: { a: { permits: 2, amount: 118, noFigure: 1 } } };
  assert.deepEqual(W.supplyRows(mixed, [{ key: 'a', label: 'A', amount: 'units' }], { fromYear: 2016 })[0].cells, ['2026', '2 permits, 118 units, 1 with no figure']);
  assert.equal(W.commercialLine(1000, 2), 'Commercial floor area since the first year kept (retail, office, hotel and other commercial added together): 1,000 sq ft. 2 permits had no floor-area figure and add nothing.');
});
