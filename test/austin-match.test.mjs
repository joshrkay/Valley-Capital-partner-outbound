// Austin's stored documents and the local match (src/austin.mjs, part 2): what a build stores and refuses, the per-reason drop guard, the cap, the supply summary, which deals are
// Austin deals, and the match of a deal's street to a stored site (exact, loose, none, several, ZIP, unit, refreshing, stale). Invented records only (test/austin-kit.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadAustinRules, buildDocuments, austinFor, austinEligibility, supplyFor, zipOfDeal, DOC_KEYS, STATE_PATH, permitShardPath, supplyPath, NOT_ON_LIST, UNREADABLE } from '../src/austin.mjs';
import { shardOf, parseStreet } from '../src/streets.mjs';
import { rowAttrs, groupRow, manyRows, NOW, MULTI } from './austin-kit.mjs';

const rules = loadAustinRules();
const E = '2026-12-09T13:08:58Z';
const permits = () => [
  rowAttrs(),
  rowAttrs({ project_id: '9000002', permit_number: '9025-000002 BP', work_class: 'Remodel', permit_class: 'C-1000 Commercial Remodel', issue_date: '2025-03-04T00:00:00.000', calendar_year_issued: '2025', housing_units: undefined, total_new_add_sqft: undefined, remodel_repair_sqft: '5000', total_job_valuation: undefined, certificate_of_occupancy: 'No', original_address1: '4417 E QUILLON WAY STE 200' }),
  rowAttrs({ project_id: '9000003', permit_number: '9026-000003 BP', original_address1: '88 SAMPLE ST', original_zip: '78702', permit_class: 'C- 327 Stores & Customer Services', housing_units: undefined }),
  rowAttrs({ project_id: '9000004', permit_number: '9026-000004 BP', original_address1: '4417 E QUILLON WAY', original_zip: '78702' }),   // the same number and name, in another ZIP
  rowAttrs({ project_id: '9000005', permit_number: '9026-000005 BP', original_address1: '4417 QUILLON WAY', original_zip: undefined }),     // no direction, no ZIP
  rowAttrs({ project_id: '9000006', permit_number: '9026-000006 BP', original_address1: '100 IH 917 SVRD', original_zip: '78703' }),
];
const supply = () => [groupRow('78701', 2026, MULTI, 4, 400, 380000), groupRow('78701', 2025, MULTI, 3, 250, 230000), groupRow('78701', 2025, 'C- 327 Stores & Customer Services', 2, null, 31000), groupRow('78701', 2025, 'C- 324 Office, Bank & Professional Bldgs', 1, null, 12000),
  groupRow('78701', 2025, 'C- 213 Hotels, Motels, & Tourist Cabins', 1, 120, 60000), groupRow('78702', 2024, 'R- 101 Single Family Houses', 9, 9, 18000), groupRow('78702', 2024, 'C- 328 Commercial Other Nonresident Bldg', 2, 2, 7000)];
const zipmix = () => [{ original_zip: '78701', jurisdiction: 'AUSTIN FULL PURPOSE', n: '40' }, { original_zip: '78701', jurisdiction: 'AUSTIN 2 MILE ETJ', n: '10' }, { original_zip: '78702', jurisdiction: 'AUSTIN FULL PURPOSE', n: '30' }, { original_zip: '78702', jurisdiction: 'AUSTIN LTD', n: '3' },
  { original_zip: '78703', jurisdiction: 'SOMEWHERE ELSE', n: '2' }];
const excluded = () => [{ original_zip: '78701', calendar_year_issued: '2025', n: '1' }];
const build = (o = {}) => buildDocuments({ permits: permits(), supply: supply(), excluded: excluded(), zipmix: zipmix(), rules, pullId: 'pull-1', now: NOW, edited: E, latest: '2026-12-08', ...o });
const reader = (docs) => (p) => docs[p] ?? null;
const world = (o) => { const b = build(o); assert.equal(b.ok, true, JSON.stringify(b.problems)); return b; };

test('a build stores one document per permit shard, the supply documents and the state; every key is on the list; nothing the City wrote is stored but codes and closed values', () => {
  const b = world();
  const names = Object.keys(b.docs);
  assert.equal(names.length, 64 + 1 + 1);
  assert.equal(b.docs[STATE_PATH].documents, 66);
  for (const [path, d] of Object.entries(b.docs)) {
    const kind = path.endsWith('state.json') ? 'state' : path.includes('/supply/') ? 'supply' : 'permits';
    assert.ok(Object.keys(d).every((k) => DOC_KEYS[kind].includes(k)), path);
    assert.equal(d.pullId, 'pull-1');
  }
  const s = b.docs[STATE_PATH];
  assert.deepEqual([s.complete, s.parts, s.dataEdited, s.latestIssue, s.fromYear, s.zips, s.supplyPrefixes], [true, { permits: true, supply: true }, E, '2026-12-08', 2016, ['78701', '78702', '78703'], ['787']]);
  assert.equal(s.bytes, b.bytes);
  assert.deepEqual([s.counts.permitsRead, s.counts.permitsStored, s.counts.sites, s.counts.zipBlank], [6, 6, 5, 1]);
  assert.deepEqual(s.counts.permitsDropped, { filter: 0, number: 0, date: 0, address: 0, window: 0, duplicate: 0 });
  assert.equal(s.counts.otherJurisdiction, 2);
  // The Quillon shard holds the sites with their permits, newest first; the address is stored as parts, not as the City's text.
  const shard = b.docs[permitShardPath(shardOf('QUILLON'))];
  assert.deepEqual(shard.siteCols, ['n', 'ns', 'pre', 'name', 'type', 'post', 'zip']);
  const site = shard.sites.find((x) => x[0] === 4417 && x[2] === 'E' && x[6] === '78701');
  assert.deepEqual(site.slice(0, 7), [4417, null, 'E', 'QUILLON', 'WAY', null, '78701']);
  assert.deepEqual(site[7].map((r) => r[0]), ['9026-000001 BP', '9025-000002 BP']);
  assert.equal(site[7][1][10], '200', 'the unit is kept with its permit');
  assert.doesNotMatch(JSON.stringify(b.docs), /QUILLON WAY|STE 200|AUSTIN FULL PURPOSE|Commercial Remodel/, 'no text of the City is stored');
  assert.equal(shardOf('QUILLON'), '31');
  // Supply: per ZIP, cells of [year, bucket, permits, amount]; the housing buckets count units and the others square feet.
  const sup = b.docs[supplyPath('787')].zips;
  assert.deepEqual(sup['78701'].c, [[2025, 'hotel', 1, 60000], [2025, 'housing3', 3, 250], [2025, 'office', 1, 12000], [2025, 'retail', 2, 31000], [2026, 'housing3', 4, 400]]);
  assert.deepEqual(sup['78701'].mix, [40, 0, 10, 0]);
  assert.deepEqual(sup['78701'].ex, [[2025, 1]]);
  assert.deepEqual(sup['78702'].c, [[2024, 'housingSmall', 9, 9], [2024, 'otherCommercial', 2, 7000]]);
  assert.deepEqual(sup['78703'], { c: [], bp: 2, mix: [0, 0, 0, 2], ex: [] });
  assert.ok(s.counts.reconcile.permitRowsNewMultifamily >= 1);
  // Building twice gives the same bytes.
  assert.equal(JSON.stringify(build().docs), JSON.stringify(b.docs));
});

test('what the City wrote that is not on a list is the fixed marker, counted per field, and never stored', () => {
  const rows = [...permits(), rowAttrs({ project_id: '9000007', permit_number: '9026-000007 BP', original_address1: '55 SAMPLE ST', permit_class: 'Jordan Sample Holdings', status_current: 'Ask for Pat Example', certificate_of_occupancy: 'Perhaps' }),
    rowAttrs({ project_id: '9000008', permit_number: '9026-000008 BP', original_address1: '56 SAMPLE ST', permit_class: 'C-1099 Something New', status_current: 'On Hold' })];
  const b = world({ permits: rows });
  const all = JSON.stringify(b.docs);
  assert.doesNotMatch(all, /Jordan|Holdings|Pat Example|Perhaps|Something New/);
  assert.deepEqual(b.counts.notOnList, { class: 1, classLabel: 1, status: 1, certificate: 1 });
  assert.ok(all.includes(NOT_ON_LIST));
  assert.ok(all.includes('"C1099"'), 'a code that fits the shape is stored as a code');
});

test('a parse reason over its share refuses the build with counts and stores nothing; drops by design never refuse; a blank date counts as unreadable', () => {
  const many = manyRows(200);
  const ok = buildDocuments({ permits: many, rules, pullId: 'p', now: NOW, edited: E });
  assert.equal(ok.ok, true);
  assert.equal(ok.counts.permitsStored, 200);
  const with5 = (n, f) => many.map((r, i) => (i < n ? f(r) : r));
  for (const [reason, f, word] of [['number', (r) => ({ ...r, permit_number: 'garbled' }), 'permit number'], ['date', (r) => ({ ...r, issue_date: undefined }), 'date'], ['address', (r) => ({ ...r, original_address1: 'no number here' }), 'address'], ['filter', (r) => ({ ...r, permittype: 'EP' }), 'type or class']]) {
    const small = buildDocuments({ permits: with5(4, f), rules, pullId: 'p', now: NOW, edited: E });
    assert.equal(small.ok, true, `${reason}: 2 percent is allowed`);
    assert.equal(small.counts.permitsDropped[reason], 4);
    const big = buildDocuments({ permits: with5(5, f), rules, pullId: 'p', now: NOW, edited: E });
    assert.equal(big.ok, false, reason);
    assert.equal(big.problems[0], `5 of 200 permits (2.5 percent) were dropped for an unreadable ${word}, over the limit of 2 percent`);
    assert.equal(big.counts.permitsDropped[reason], 5);
    assert.equal(big.docs, undefined, 'nothing to store');
  }
  // By design: a repeat of a permit number, and permits before the first year kept, are counted and never refuse.
  const dup = many.map((r, i) => (i < 60 ? { ...r, permit_number: many[0].permit_number } : r));
  const d = buildDocuments({ permits: dup, rules, pullId: 'p', now: NOW, edited: E });
  assert.deepEqual([d.ok, d.counts.permitsDropped.duplicate, d.counts.permitsStored], [true, 59, 141]);
  const old = many.map((r, i) => (i < 100 ? { ...r, issue_date: '2005-01-02T00:00:00.000', calendar_year_issued: '2005' } : r));
  const o = buildDocuments({ permits: old, rules, pullId: 'p', now: NOW, edited: E });
  assert.deepEqual([o.ok, o.counts.permitsDropped.window, o.counts.permitsStored], [true, 100, 100]);
  // No permit at all, or an empty result, is refused; neither part given is refused.
  assert.deepEqual(buildDocuments({ permits: [], rules, pullId: 'p', now: NOW }).problems, ['no permit was stored']);
  assert.equal(buildDocuments({ rules, pullId: 'p', now: NOW }).ok, false);
  // The same guard for the grouped supply rows.
  const g = supply();
  const bad = g.map((x, i) => (i === 0 ? { ...x, n: 'many' } : x));
  const r = buildDocuments({ supply: bad, excluded: [], zipmix: [], rules, pullId: 'p', now: NOW });
  assert.equal(r.ok, false);
  assert.match(r.problems[0], /^1 of 7 supply groups \(14\.3 percent\) were dropped for an unreadable number/);
});

test('a hostile response: people and free-text fields on every row, a phone for an address and an email for a permit number are never stored', () => {
  const dirty = manyRows(100).map((r, i) => ({ ...r, contractor_full_name: 'JORDAN SAMPLE', applicant_org: 'SAMPLE HOLDINGS', description: 'tenant PAT EXAMPLE', legal_description: 'LOT 5 JORDAN', permit_location: 'PAT EXAMPLE CAFE', tcad_id: '9000012', latitude: '30.12', longitude: '-97.1', location: 'x', link: 'https://example.test/x',
    ...(i === 3 ? { original_address1: 'CALL 512-555-0100 NOW' } : {}), ...(i === 4 ? { permit_number: 'pat@example.test' } : {}) }));
  const b = buildDocuments({ permits: dirty, rules, pullId: 'p', now: NOW, edited: E });
  assert.equal(b.ok, true);
  assert.deepEqual([b.counts.permitsDropped.address, b.counts.permitsDropped.number], [1, 1]);
  assert.doesNotMatch(JSON.stringify(b), /JORDAN|HOLDINGS|PAT|tenant|LOT 5|9000012|30\.12|512-555|example\.test|CAFE/);
  // The permit number that looks like ten digits is stored.
  assert.ok(JSON.stringify(b.docs).includes('"9000-000001 BP"'));
});

test('the cap: a build over maxStoredBytes is refused with counts, a sentence that names the remedy, and nothing is stored', () => {
  const b = buildDocuments({ permits: manyRows(300), rules: { ...rules, maxStoredBytes: 20000 }, pullId: 'p', now: NOW, edited: E });
  assert.equal(b.ok, false);
  assert.match(b.problems[0], /^this would store \d+ bytes, over the cap of 20000; if this is a first pull, raise maxStoredBytes in austin\.json or set permits\.remodelMinSqft above 0$/);
  assert.ok(b.counts.wouldStoreBytes > 20000);
  assert.equal(b.docs, undefined);
});

test('a stored count that shrinks by more than the share is refused; a build of one part says which part it holds', () => {
  const first = world({ permits: manyRows(200), supply: null, excluded: null, zipmix: null });
  assert.deepEqual(first.docs[STATE_PATH].parts, { permits: true, supply: false });
  assert.equal(Object.keys(first.docs).length, 65, 'no supply document when the supply part is not loaded');
  const shrunk = buildDocuments({ permits: manyRows(150), rules, pullId: 'p2', now: NOW, previous: first.docs[STATE_PATH] });
  assert.equal(shrunk.ok, false);
  assert.match(shrunk.problems[0], /the permit table shrank from 200 to 150/);
  assert.equal(buildDocuments({ permits: manyRows(199), rules, pullId: 'p2', now: NOW, previous: first.docs[STATE_PATH] }).ok, true, 'one in two hundred is within two percent');
  const only = world({ permits: null });
  assert.deepEqual(only.docs[STATE_PATH].parts, { permits: false, supply: true });
  assert.equal(Object.keys(only.docs).length, 2);
});

test('which deals are Austin deals: by county, or by metro when there is no county; the city text is never used', () => {
  const el = (c, m) => austinEligibility({ county: c, metro: m }, rules);
  for (const c of ['48453', '48491', '48209']) assert.deepEqual(el(c, null), { eligible: true, by: 'county', reason: null }, c);
  assert.deepEqual(el(null, '12420'), { eligible: true, by: 'metro', reason: null });
  assert.deepEqual(el('', '12420'), { eligible: true, by: 'metro', reason: null });
  assert.deepEqual(el('48021', '12420'), { eligible: false, by: null, reason: 'not_applicable' }, 'Bastrop lies in the metro and is not in the list');
  assert.deepEqual(el('48055', '12420').reason, 'not_applicable');
  assert.deepEqual(el('08031', null).reason, 'not_applicable');
  assert.deepEqual(el(null, '19740').reason, 'no_county');
  assert.deepEqual(el(null, null).reason, 'no_county');
  assert.deepEqual(el(48453, null).reason, 'no_county', 'a number is not a county code');
  assert.equal(austinFor({ county: '08031', street: '4417 E Quillon Way' }, () => { throw new Error('read'); }, rules).status, 'not_applicable', 'an ineligible deal reads nothing');
  assert.equal(zipOfDeal('78701-1234'), '78701');
  assert.equal(zipOfDeal('7870'), null);
});

test('the match: exact, loose, none, several, ZIP, unit; nothing is picked and a nearby number or a similar name is never a match', () => {
  const docs = world().docs;
  const read = reader(docs);
  const deal = (o = {}) => austinFor({ county: '48453', street: '4417 E Quillon Way', zip: '78701', ...o }, read, rules, { now: NOW });
  const one = deal();
  assert.deepEqual([one.eligible, one.permits.status, one.permits.sites.length, one.permits.sites[0].tier], [true, 'one', 1, 'exact']);
  assert.deepEqual(one.permits.sites[0].permits.map((p) => p.no), ['9026-000001 BP', '9025-000002 BP']);
  assert.deepEqual(one.permits.sites[0].byWork, { New: 1, Remodel: 1 });
  assert.deepEqual([one.permits.otherZip, one.permits.looseAlso], [1, 1], 'one permit at the same address in another ZIP; one loose site (no direction, no ZIP) is not shown');
  // A direction missing on the deal's side is loose, never exact; several candidates are listed to be chosen and none is picked.
  const loose = deal({ street: '4417 Quillon Way' });
  assert.equal(loose.permits.status, 'several', 'a loose match is listed as may match, never as the deal\'s own');
  assert.ok(loose.permits.sites.length >= 1 && loose.permits.sites.every((s) => s.tier === 'loose'));
  const none = deal({ street: '4418 E Quillon Way' });
  assert.equal(none.permits.status, 'no_match', 'a nearby number is not a match');
  assert.equal(deal({ street: '4417 E Quillon Pkwy' }).permits.status, 'no_match', 'another street type');
  assert.equal(deal({ street: '4417 E Quillan Way' }).permits.status, 'no_match', 'a similar name');
  assert.equal(deal({ street: '100 IH 918 SVRD', zip: '78703' }).permits.status, 'no_match', 'different highway numbers are different streets');
  assert.equal(deal({ street: '100 IH 917 SVRD', zip: '78703' }).permits.status, 'one');
  assert.equal(deal({ street: 'Quillon Way' }).permits.status, 'no_number');
  assert.equal(deal({ street: null }).permits.status, 'no_street');
  assert.equal(deal({ street: '   ' }).permits.status, 'no_street');
  // ZIP: another ZIP is hidden and counted; no ZIP on the deal shows any ZIP and says so; a site with no ZIP is loose when the deal has one.
  const other = deal({ zip: '78702' });
  assert.deepEqual([other.permits.sites.length, other.permits.sites[0].site.zip, other.permits.otherZip], [1, '78702', 2]);
  const anyZip = deal({ zip: null });
  assert.ok(anyZip.permits.notes.includes('no_deal_zip'));
  assert.equal(anyZip.permits.sites.length, 2, 'both ZIPs of the exact address');
  assert.equal(deal({ zip: 'not a zip' }).permits.notes.includes('no_deal_zip'), true);
  // A unit or suite never narrows silently: every permit at the address is listed and the page is told.
  const unit = deal({ street: '4417 E Quillon Way Suite 200' });
  assert.ok(unit.permits.notes.includes('unit_listed'));
  assert.equal(unit.permits.sites[0].permits.length, 2);
  assert.equal(deal({ county: null, metro: '12420' }).by, 'metro');
});

test('long lists are cut and counted: the newest rows first, "more" for the rest, and sites beyond the limit are counted', () => {
  const rows = Array.from({ length: 130 }, (_, i) => rowAttrs({ project_id: String(9100000 + i), permit_number: `9${String(i).padStart(3, '0')}-${String(i + 1).padStart(6, '0')} BP`, issue_date: `${2016 + (i % 11)}-0${1 + (i % 9)}-1${i % 9}T00:00:00.000`, calendar_year_issued: String(2016 + (i % 11)), work_class: 'Remodel', permit_class: 'C-1000 Commercial Remodel', housing_units: undefined, total_new_add_sqft: undefined }));
  const d = world({ permits: rows, supply: null, excluded: null, zipmix: null }).docs;
  const v = austinFor({ county: '48453', street: '4417 E Quillon Way', zip: '78701' }, reader(d), rules, { now: NOW });
  const s = v.permits.sites[0];
  assert.deepEqual([s.total, s.permits.length, s.more], [130, 100, 30]);
  assert.ok(s.permits.every((p, i) => i === 0 || s.permits[i - 1].issued >= p.issued), 'newest first');
  assert.equal(v.supply.status, 'not_loaded');
  // More sites than the limit.
  const many = Array.from({ length: 15 }, (_, i) => rowAttrs({ project_id: String(9200000 + i), permit_number: `9${String(i).padStart(3, '0')}-${String(i + 1).padStart(6, '0')} BP`, original_address1: '4417 E QUILLON WAY', original_zip: String(78700 + i + 1).padStart(5, '0') }));
  const d2 = world({ permits: many, supply: null, excluded: null, zipmix: null }).docs;
  const v2 = austinFor({ county: '48453', street: '4417 E Quillon Way', zip: null }, reader(d2), rules, { now: NOW });
  assert.deepEqual([v2.permits.sites.length, v2.permits.hidden, v2.permits.status], [12, 3, 'several']);
});

test('not loaded, refreshing, stale and unreadable documents are told apart and never crash the match', () => {
  assert.equal(austinFor({ county: '48453', street: '4417 E Quillon Way' }, () => null, rules), null, 'no state: not loaded');
  assert.equal(austinFor({ county: '48453', street: '4417 E Quillon Way' }, () => 'junk', rules), null);
  assert.equal(austinFor({ county: '48453', street: '4417 E Quillon Way' }, () => ({ complete: false }), rules), null);
  const docs = world().docs;
  // A shard from another pull than the state's: refreshing.
  const stale = { ...docs, [permitShardPath('31')]: { ...docs[permitShardPath('31')], pullId: 'older' } };
  const r = austinFor({ county: '48453', street: '4417 E Quillon Way', zip: '78701' }, reader(stale), rules, { now: NOW });
  assert.deepEqual([r.permits.status, r.refreshing], ['refreshing', true]);
  const sup = { ...docs, [supplyPath('787')]: { ...docs[supplyPath('787')], pullId: 'older' } };
  assert.equal(austinFor({ county: '48453', street: '4417 E Quillon Way', zip: '78701' }, reader(sup), rules, { now: NOW }).supply.status, 'refreshing');
  const gone = { ...docs }; delete gone[supplyPath('787')];
  assert.equal(austinFor({ county: '48453', street: '4417 E Quillon Way', zip: '78701' }, reader(gone), rules, { now: NOW }).supply.status, 'missing');
  // Junk in a shard.
  const junk = { ...docs, [permitShardPath('31')]: { pullId: 'pull-1', sites: 'no' } };
  assert.equal(austinFor({ county: '48453', street: '4417 E Quillon Way' }, reader(junk), rules, { now: NOW }).permits.status, 'no_match');
  // Stale: pulled more than staleDays before today.
  assert.equal(austinFor({ county: '48453', street: '4417 E Quillon Way' }, reader(docs), rules, { now: new Date('2027-02-01T00:00:00Z') }).stale, true);
  assert.equal(austinFor({ county: '48453', street: '4417 E Quillon Way' }, reader(docs), rules, { now: new Date('2026-12-20T00:00:00Z') }).stale, false);
  assert.equal(parseStreet('4417 E Quillon Way').ok, true);
});

test('the supply figures: years newest first, a real zero for a year with no permit, the part-year marked, the City\'s share, and the implausible permits counted', () => {
  const docs = world().docs;
  const v = austinFor({ county: '48453', street: null, zip: '78701' }, reader(docs), rules, { now: NOW }).supply;
  assert.equal(v.status, 'ok');
  assert.deepEqual(v.years.map((y) => y.year), [2026, 2025, 2024, 2023, 2022, 2021]);
  assert.deepEqual(v.years[0].cells.housing3, { permits: 4, amount: 400 });
  assert.equal(v.years[0].partYear, true, 'the latest year ends at the latest issue date');
  assert.equal(v.years[1].partYear, false);
  assert.deepEqual(v.years[1].cells.retail, { permits: 2, amount: 31000 });
  assert.deepEqual(v.years[2].cells.housing3, { permits: 0, amount: 0 }, 'no permit in a year of a ZIP that has permits is a real zero');
  assert.deepEqual(v.totals.housing3, { permits: 7, amount: 650 });
  assert.equal(v.commercialSqft, 31000 + 12000 + 60000);
  assert.equal(v.years[1].excluded, 1);
  assert.equal(v.excludedShown, 1);
  assert.deepEqual([v.bp, v.mix, v.sharePercent, v.lowShare], [50, [40, 0, 10, 0], 80, true]);
  const full = austinFor({ county: '48453', zip: '78702' }, reader(docs), rules, { now: NOW }).supply;
  assert.deepEqual([full.sharePercent, full.lowShare], [100, false]);
  assert.equal(austinFor({ county: '48453', zip: '78799' }, reader(docs), rules, { now: NOW }).supply.status, 'zip_absent');
  assert.equal(austinFor({ county: '48453', zip: null }, reader(docs), rules, { now: NOW }).supply.status, 'no_zip');
  assert.equal(austinFor({ county: '48453', zip: '78703' }, reader(docs), rules, { now: NOW }).supply.share, 0);
  assert.equal(supplyFor({ zip: '78701' }, () => null, { parts: { supply: false } }, rules).status, 'not_loaded');
  assert.ok(![UNREADABLE].includes('x'));
});
