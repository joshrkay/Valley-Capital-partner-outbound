// Denver, part 2 (src/denver.mjs): what is stored (the filters, permits inside their parcel's shard, the cap, whole replace), and the local match on stored documents
// (zero, one and several candidates, a unit, condominiums, a typed parcel number, a corner-lot permit), and the cross-check lines. Invented records only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadDenverRules, buildDocuments, denverFor, denverCrossChecks, DOC_KEYS, STATE_PATH, parcelShardPath, indexShardPath, decodeParcel, PARCEL_COLS } from '../src/denver.mjs';
import { shardOf } from '../src/streets.mjs';
import { parcelAttrs, permitAttrs, manyParcels, manyPermits, NOW } from './denver-kit.mjs';

const rules = loadDenverRules();
const build = (parcels, permits = [], o = {}) => { const r = buildDocuments({ parcels, permits, rules, pullId: 'pull-1', now: NOW, edited: { parcels: Date.UTC(2026, 11, 9), permits: Date.UTC(2026, 11, 9) }, ...o }); assert.equal(r.ok, true, JSON.stringify(r.problems)); return r; };
const reader = (docs) => (p) => docs[p] ?? null;
const at = (docs, deal, o = {}) => denverFor(deal, reader(docs), rules, { now: '2026-12-13', ...o });

test('what is stored: only the kept classes, only permits linked to a kept parcel and issued within the window, permits inside their parcel\'s shard, every shard written', () => {
  const parcels = [parcelAttrs({ OBJECTID: 1, SCHEDNUM: '9000000000001' }), parcelAttrs({ OBJECTID: 2, SCHEDNUM: '9000000000002', PROP_CLASS: '2212', SITUS_ADDR_NBR: '10', SITUS_STR_NAME: 'SAMPLE' }),
    parcelAttrs({ OBJECTID: 3, SCHEDNUM: '9000000000003', PROP_CLASS: '0200' }), parcelAttrs({ OBJECTID: 4, SCHEDNUM: '9000000000004', PROP_CLASS: '1215' }), parcelAttrs({ OBJECTID: 5, SCHEDNUM: '9000000000005', PROP_CLASS: '1230' }),
    parcelAttrs({ OBJECTID: 6, SCHEDNUM: '9000000000006', PROP_CLASS: '1250', SITUS_ADDR_NBR: '20', SITUS_STR_NAME: 'EXAMPLE' }), parcelAttrs({ OBJECTID: 7, SCHEDNUM: '9000000000007', PROP_CLASS: '2245', SITUS_ADDR_NBR: '30', SITUS_STR_NAME: 'ZEPHYR' }),
    parcelAttrs({ OBJECTID: 8, SCHEDNUM: '9000000000001' }), parcelAttrs({ OBJECTID: 9, SCHEDNUM: '12' })];
  const permits = [permitAttrs({ OBJECTID: 1, PERMIT_NUM: 'A-1' }), permitAttrs({ OBJECTID: 2, PERMIT_NUM: 'A-2', DATE_ISSUED: Date.UTC(2010, 0, 1) }), permitAttrs({ OBJECTID: 3, PERMIT_NUM: 'A-3', SCHEDNUM: '9000000000003' }),
    permitAttrs({ OBJECTID: 4, PERMIT_NUM: 'A-4', SCHEDNUM: null, ADDRESS_NUMBER: '10', ADDRESS_STREETNAME: 'SAMPLE' }), permitAttrs({ OBJECTID: 5, PERMIT_NUM: 'A-5', SCHEDNUM: null, ADDRESS_NUMBER: '999', ADDRESS_STREETNAME: 'CORNER' }),
    permitAttrs({ OBJECTID: 6, PERMIT_NUM: null }), permitAttrs({ OBJECTID: 7, PERMIT_NUM: 'A-7', DATE_ISSUED: null }), permitAttrs({ OBJECTID: 8, PERMIT_NUM: 'A-8', DATE_ISSUED: Date.UTC(2026, 10, 30) })];
  const { docs, counts } = build(parcels, permits, { rules: { ...rules, maxDropShare: 20 } });
  assert.deepEqual([counts.parcelsKept, counts.parcelsDropped], [4, { schedule: 1, class: 3, duplicate: 1 }]);
  assert.deepEqual(counts.permitsDropped, { number: 1, date: 1, window: 1, unlinked: 1, ambiguous: 0, duplicate: 0 });
  assert.equal(counts.permitsStored, 4, 'A-1 and A-8 by schedule number, A-4 and A-3 (its schedule number is not a kept parcel) by their address');
  // Every shard of both families is written, empty ones too, each with the pull id; the state last-named.
  const paths = Object.keys(docs);
  assert.equal(paths.length, 64 + 64 + 1);
  assert.ok(paths.includes(STATE_PATH));
  assert.ok(Object.entries(docs).filter(([p]) => p !== STATE_PATH).every(([, d]) => d.pullId === 'pull-1' && d.schema === 1));
  const all = [];
  for (let i = 0; i < 64; i += 1) for (const [row, pm] of docs[parcelShardPath(String(i).padStart(2, '0'))].parcels) all.push([decodeParcel(row), pm]);
  assert.deepEqual(all.map(([p]) => p.class).sort(), ['1225', '1250', '2212', '2245']);
  const first = all.find(([p]) => p.s === '9000000000001');
  assert.deepEqual(first[1].map((r) => r[0]), ['A-8', 'A-1', 'A-3'], "a parcel's permits sit inside its own shard, newest first");
  assert.deepEqual(all.find(([p]) => p.s === '9000000000002')[1].map((r) => r[0]), ['A-4']);
  // The index maps a schedule number to its street shard.
  const idx = docs[indexShardPath(String(shardOf('9000000000001', 64)).padStart(2, '0'))];
  assert.equal(idx.map['9000000000001'], String(shardOf('QUILLON', 64)).padStart(2, '0'));
  assert.deepEqual(docs[STATE_PATH].layers, { parcels: { edited: '2026-12-09', read: 9, kept: 4 }, permits: { edited: '2026-12-09', read: 8, stored: 4 } });
  assert.equal(docs[STATE_PATH].documents, 129);
});

test('every key of every stored document is in the document allow-list, and nothing of a hostile row reaches a document', () => {
  const hostile = parcelAttrs({ OWNER_NAME: 'JORDAN SAMPLE', OWNER_ADDRESS_LINE1: '1 OWNER WAY', OWNER_CITY: 'ANYTOWN', LEGAL_DESC: 'LOT 5 BLOCK 2 JORDAN SAMPLE' });
  const permit = permitAttrs({ CONTRACTOR_NAME: 'SAMPLE BUILDERS LLC', BID_AUTHNAME: 'PAT EXAMPLE', LOCATION: 'free text with a name' });
  const { docs } = build([hostile], [permit]);
  for (const [path, d] of Object.entries(docs)) {
    const kind = path === STATE_PATH ? 'state' : path.includes('/index/') ? 'index' : 'parcels';
    assert.ok(Object.keys(d).every((k) => DOC_KEYS[kind].includes(k)), `${path}: ${Object.keys(d)}`);
  }
  const text = JSON.stringify(docs);
  assert.doesNotMatch(text, /JORDAN|OWNER|LEGAL|BUILDERS|PAT EXAMPLE|free text|CONTRACTOR|BID_AUTH/);
});

test('the cap and the guards: a build that would store more than maxStoredBytes, or that shrinks, or keeps nothing, is refused with counts and stores nothing', () => {
  const parcels = manyParcels(300);
  const ok = build(parcels, manyPermits(600, parcels));
  assert.ok(ok.bytes > 100000 && ok.bytes < rules.maxStoredBytes);
  assert.equal(ok.docs[STATE_PATH].bytes, ok.bytes);
  const small = { ...rules, maxStoredBytes: Math.floor(ok.bytes / 2) };
  const refused = buildDocuments({ parcels, permits: manyPermits(600, parcels), rules: small, pullId: 'p', now: NOW });
  assert.equal(refused.ok, false);
  assert.match(refused.problems[0], /would store \d+ bytes, over the cap of \d+/);
  assert.ok(refused.counts.wouldStoreBytes > small.maxStoredBytes && refused.counts.parcelsKept === 300);
  assert.equal(refused.docs, undefined, 'nothing to store');
  const shrunk = buildDocuments({ parcels: parcels.slice(0, 100), permits: [], rules, pullId: 'p', now: NOW, previous: ok.docs[STATE_PATH] });
  assert.match(shrunk.problems[0], /shrank from 300 to 100/);
  assert.match(buildDocuments({ parcels: [parcelAttrs({ PROP_CLASS: '9100' })], permits: [], rules, pullId: 'p', now: NOW }).problems[0], /no parcel was kept/);
  // An import's filters are the pull's: classes are filtered again whatever the source.
  const mixed = build(manyParcels(80, { mixed: true }));
  assert.equal(mixed.counts.parcelsKept, 40, '1225, 2212, 2215 and 1250 of each eight');
});

test('the match: zero candidates is no match, never a nearby number or a similar street', () => {
  const { docs } = build([parcelAttrs()]);
  for (const street of ['4419 E Quillon Way', '4417 E Quillon Court', '4417 W Quillon Way', '4417 E Quillan Way']) {
    const r = at(docs, { county: '08031', street });
    assert.equal(r.status, 'no_match', street);
    assert.deepEqual(r.candidates, []);
  }
});

test('the match: exactly one exact candidate, with the tier, the permits and the loose count; a loose-only match says so', () => {
  const parcels = [parcelAttrs(), parcelAttrs({ OBJECTID: 2, SCHEDNUM: '9000000000002', SITUS_STR_NAME_PRE_DIR: 'W', SITUS_STR_NAME_POST_TYPE: 'WAY' }), parcelAttrs({ OBJECTID: 3, SCHEDNUM: '9000000000003', SITUS_STR_NAME_PRE_DIR: null, SITUS_STR_NAME_POST_TYPE: null })];
  const { docs } = build(parcels, [permitAttrs({ SCHEDNUM: '9000000000001' })]);
  const r = at(docs, { county: '08031', street: '4417 East Quillon Way' });
  assert.deepEqual([r.status, r.candidates.length, r.candidates[0].tier, r.candidates[0].parcel.s, r.looseAlso], ['one', 1, 'exact', '9000000000001', 1]);
  assert.equal(r.candidates[0].permits.length, 1);
  assert.equal(r.candidates[0].permits[0].class, 'Alteration/Tenant Finish');
  const bare = at(docs, { county: '08031', street: '4417 Quillon' });
  assert.deepEqual([bare.status, bare.candidates[0].parcel.s, bare.candidates[0].tier, bare.looseAlso], ['one', '9000000000003', 'exact', 2], 'the one parcel with no direction and no suffix is the exact match; the two others are loose');
  const loose = at(build(parcels.slice(0, 2)).docs, { county: '08031', street: '4417 Quillon' });
  assert.equal(loose.status, 'several', 'with no direction and no suffix typed, both are loose candidates');
  assert.ok(loose.candidates.every((c) => c.tier === 'loose'));
  assert.equal(at(docs, { county: '08031', street: '4417 Quillon Way South' }).candidates[0].tier, 'loose', 'a direction missing on the record is loose, not a contradiction');
  assert.equal(at(build(parcels.slice(0, 2)).docs, { county: '08031', street: '4417 N Quillon Way' }).status, 'no_match', 'a direction that contradicts every parcel that has one');
});

test('the match: several candidates are all shown, nothing is picked, a unit narrows only when exactly one has it, condominiums are not summed, more than 12 are cut with a count', () => {
  const unitParcels = ['1', '2', '3'].map((u, i) => parcelAttrs({ OBJECTID: i + 1, SCHEDNUM: `900000000010${i}`, SITUS_UNIT_TYPE: 'UNIT', SITUS_UNIT_IDENT: u, PROP_CLASS: '2245' }));
  const { docs } = build(unitParcels);
  const many = at(docs, { county: '08031', street: '4417 E Quillon Way' });
  assert.deepEqual([many.status, many.candidates.length, many.notes], ['several', 3, ['condominium']]);
  const narrowed = at(docs, { county: '08031', street: '4417 E Quillon Way Unit 2' });
  assert.deepEqual([narrowed.status, narrowed.candidates[0].parcel.unit, narrowed.notes], ['one', '2', []]);
  const missing = at(docs, { county: '08031', street: '4417 E Quillon Way Unit 9' });
  assert.deepEqual([missing.status, missing.candidates.length, missing.notes], ['several', 3, ['unit_not_found', 'condominium']]);
  const crowd = build(Array.from({ length: 15 }, (_, i) => parcelAttrs({ OBJECTID: i + 1, SCHEDNUM: `90000000002${String(i).padStart(2, '0')}`, SITUS_UNIT_IDENT: `${i + 1}` })));
  const big = at(crowd.docs, { county: '08031', street: '4417 E Quillon Way' });
  assert.deepEqual([big.status, big.candidates.length, big.hidden], ['several', 12, 3]);
});

test('the match: a typed parcel number wins over the street, is looked up through the index, and the not-found and address-differs cases are said', () => {
  const parcels = [parcelAttrs(), parcelAttrs({ OBJECTID: 2, SCHEDNUM: '9000000000002', SITUS_ADDR_NBR: '10', SITUS_STR_NAME: 'SAMPLE' })];
  const { docs } = build(parcels);
  const byNumber = at(docs, { county: '08031', parcel: '9000-0000-00002' });
  assert.deepEqual([byNumber.status, byNumber.by, byNumber.candidates[0].tier, byNumber.candidates[0].parcel.s, byNumber.notes], ['one', 'parcel', 'parcel', '9000000000002', []]);
  const differs = at(docs, { county: '08031', parcel: '9000000000002', street: '4417 E Quillon Way' });
  assert.deepEqual([differs.status, differs.candidates[0].parcel.s, differs.notes], ['one', '9000000000002', ['address_differs']]);
  assert.equal(at(docs, { county: '08031', parcel: '9000000000099' }).status, 'parcel_not_found');
  const short = at(docs, { county: '08031', parcel: '12345', street: '4417 E Quillon Way' });
  assert.deepEqual([short.by, short.notes, short.candidates[0].parcel.s], ['street', ['parcel_not_13_digits'], '9000000000001'], 'a number that is not 13 digits is not used');
});

test('the match: not Denver, no county, no input, no street number, nothing stored, a pull in progress and a stale pull', () => {
  const { docs } = build([parcelAttrs()]);
  assert.equal(denverFor({ county: '08031', street: '4417 E Quillon Way' }, () => null, rules), null, 'nothing stored: not loaded');
  assert.equal(at(docs, { county: '48453', street: '4417 E Quillon Way' }).status, 'not_denver');
  assert.equal(at(docs, { county: null, street: '4417 E Quillon Way' }).status, 'no_county');
  assert.equal(at(docs, { county: '08031' }).status, 'no_input');
  assert.equal(at(docs, { county: '08031', street: 'Quillon Way' }).status, 'no_number');
  const mid = { ...docs, [STATE_PATH]: { ...docs[STATE_PATH], pullId: 'pull-2' } };
  const r = at(mid, { county: '08031', street: '4417 E Quillon Way' });
  assert.deepEqual([r.status, r.refreshing], ['refreshing', true]);
  assert.equal(at(docs, { county: '08031', street: '4417 E Quillon Way' }, { now: '2027-02-01' }).stale, true);
  assert.equal(at(docs, { county: '08031', street: '4417 E Quillon Way' }, { now: '2026-12-20' }).stale, false);
  assert.equal(at({ ...docs, [STATE_PATH]: { ...docs[STATE_PATH], complete: false } }, { county: '08031' }), null);
});

test('cross-check lines: the plan\'s worked examples, only when both sides exist', () => {
  const parcel = decodeParcel(build([parcelAttrs()]).docs[parcelShardPath(String(shardOf('QUILLON', 64)).padStart(2, '0'))].parcels[0][0]);
  const facts = { type: 'multifamily', yearBuilt: { value: 1988, source: 'broker', asOf: '2026-11-02' }, size: { value: 120, source: 'broker', asOf: '2026-11-02' }, assessorValue: { value: 9000000, source: 'broker', asOf: '2026-11-02' }, zip: { value: '80299', source: 'broker', asOf: '2026-11-02' } };
  const lines = denverCrossChecks(parcel, facts, rules, { broker: 'Broker' });
  assert.equal(lines[0], 'The assessor has 1998; the deal says 1988 (Broker, as of 2026-11-02). They differ by 10 years.');
  assert.match(lines[1], /^The assessor counts 118 units; the deal says 120 \(Broker, as of 2026-11-02\)\. Within 10 percent \(1\.7 percent apart\)\.$/);
  assert.equal(lines[2], "Denver's appraised total is $7,650,000; the deal's assessor's value is $9,000,000 (Broker, as of 2026-11-02). They differ by 15 percent.");
  assert.equal(lines[3], "Denver's situs ZIP 80299 matches the deal's.");
  assert.deepEqual(denverCrossChecks(parcel, { type: 'multifamily' }, rules), [], 'no deal figures, no lines');
  assert.match(denverCrossChecks(parcel, { ...facts, yearBuilt: { value: 1998, source: 'broker', asOf: '2026-11-02' } }, rules)[0], /They agree within 1 year\.$/);
  assert.match(denverCrossChecks(parcel, { type: 'hospitality' }, rules)[0], /Denver holds no room count, so only the building area is shown: 80,000 net, 90,000 gross square feet\./);
  assert.match(denverCrossChecks({ ...parcel, comNet: 40000, comGross: 45000 }, { type: 'retail', size: { value: 50000, source: 'broker', asOf: '2026-11-02' } }, rules)[0], /40,000 net square feet \(45,000 gross\); the deal says 50,000 .* They differ by 20 percent\.$/);
  assert.equal(PARCEL_COLS.length, 28);
});

test('a single doubtful match is never the deal\'s parcel on its own: it is listed to be picked (status several), and the page words say one parcel may match', () => {
  const parcels = [parcelAttrs()];
  const { docs } = build(parcels);
  const loose = at(docs, { county: '08031', street: '4417 Quillon Way South' });
  assert.deepEqual([loose.status, loose.candidates.length, loose.candidates[0].tier], ['several', 1, 'loose']);
  for (const street of ['4417A E Quillon Way', '4400-4500 E Quillon Way', '4417 1/2 E Quillon Way']) {
    const r = at(docs, { county: '08031', street });
    assert.deepEqual([r.status, r.candidates[0].tier], ['several', 'loose'], street);
  }
  assert.equal(at(docs, { county: '08031', street: '4417 E Quillon Way' }).status, 'one');
  // A typed or stored parcel number is its own exact look-up.
  assert.equal(at(docs, { county: '08031', parcel: '9000000000001' }).status, 'one');
});

test('a permit with no kept schedule number is linked by address only when exactly one kept parcel is an exact match, direction and street type included; several is ambiguous, none is unlinked', () => {
  const P = (n, sched, o = {}) => parcelAttrs({ OBJECTID: n, SCHEDNUM: sched, SITUS_ADDR_NBR: '100', SITUS_STR_NAME_PRE_DIR: 'E', SITUS_STR_NAME: 'ZEPHYR', SITUS_STR_NAME_POST_TYPE: 'AVE', ...o });
  const at100 = (n, o = {}) => permitAttrs({ OBJECTID: n, PERMIT_NUM: `A-${n}`, SCHEDNUM: null, ADDRESS_NUMBER: '100', ADDRESS_STREETDIR: 'E', ADDRESS_STREETNAME: 'ZEPHYR', ADDRESS_STREETTYPE: 'AVE', ...o });
  const filler = Array.from({ length: 20 }, (_, i) => at100(100 + i, { PERMIT_NUM: `F-${i}`, SCHEDNUM: '9000000000001' }));
  const r = build([P(1, '9000000000001')], [at100(1), at100(2, { ADDRESS_STREETDIR: 'W' }), at100(3, { ADDRESS_STREETTYPE: 'ST' }), at100(4, { ADDRESS_STREETDIR: null }), at100(5, { ADDRESS_NUMBER: '102' }), ...filler], { rules: { ...rules, maxDropShare: 50 } });
  assert.deepEqual([r.counts.permitsStored, r.counts.permitsDropped.unlinked, r.counts.permitsDropped.ambiguous], [21, 4, 0], 'only the exact address links: a west one, a street one, one with no direction and another number are not on this parcel');
  const all = Object.values(r.docs).flatMap((d) => d.parcels ?? []);
  assert.equal(all[0][1].map((x) => x[0]).includes('A-1'), true);
  // Two kept parcels (two units at one address) are both exact: ambiguous, dropped and counted, never the first.
  const two = build([P(1, '9000000000001'), P(2, '9000000000002', { SITUS_UNIT_IDENT: 'B' }), P(3, '9000000000003', { SITUS_ADDR_NBR: '200' })], [at100(1), ...filler.map((f) => ({ ...f, SCHEDNUM: '9000000000003' }))], { rules: { ...rules, maxDropShare: 50 } });
  assert.deepEqual([two.counts.permitsDropped.ambiguous, two.counts.permitsDropped.unlinked, two.counts.permitsStored], [1, 0, 20]);
});

test('the permit parse guard: a parse reason that drops more than maxDropShare percent of the permits refuses the build with counts; drops by design never do', () => {
  const parcels = [parcelAttrs()];
  const ok = (i, o = {}) => permitAttrs({ OBJECTID: i, PERMIT_NUM: `2020-${100000 + i}`, ...o });
  const hundred = (bad, make) => Array.from({ length: 100 }, (_, i) => (i < bad ? make(i + 1) : ok(i + 1)));
  const bs = (list) => buildDocuments({ parcels, permits: list, rules, pullId: 'p', now: NOW });
  assert.equal(bs(hundred(5, (i) => ok(i, { PERMIT_NUM: null }))).ok, true, 'exactly 5 percent is allowed');
  const r1 = bs(hundred(6, (i) => ok(i, { PERMIT_NUM: 'a@b' })));
  assert.equal(r1.ok, false);
  assert.match(r1.problems[0], /6 of 100 permits \(6 percent\) were dropped for an unreadable number, over the limit of 5 percent/);
  assert.equal(r1.counts.permitsDropped.number, 6);
  assert.equal(r1.docs, undefined);
  assert.match(bs(hundred(6, (i) => ok(i, { DATE_ISSUED: 'garbage' }))).problems[0], /unreadable date/);
  // By design: all older than the window, all unlinked: counted, never refused.
  const old = Array.from({ length: 100 }, (_, i) => ok(i + 1, { DATE_ISSUED: Date.UTC(2001, 0, 1) }));
  assert.equal(bs(old).ok, true);
  assert.equal(bs(old).counts.permitsDropped.window, 100);
  const unlinked = Array.from({ length: 100 }, (_, i) => ok(i + 1, { SCHEDNUM: null, ADDRESS_NUMBER: '999', ADDRESS_STREETNAME: 'CORNER' }));
  assert.equal(bs(unlinked).ok, true);
  assert.equal(bs(unlinked).counts.permitsDropped.unlinked, 100);
  // The shapes the reviewer found dropped are kept.
  const shapes = ['2019-COMMCON-0001234', '2020-123456', 'BLD2020-00012345', '202012345678'].map((n, i) => ok(i + 1, { PERMIT_NUM: n }));
  assert.equal(bs(shapes).counts.permitsStored, 4);
});

test('a permit dated after the pull is an unreadable date; a permit number is stored once per parcel (the first by object id); the closed-list fields never store service text', () => {
  const parcels = [parcelAttrs()];
  const permits = [permitAttrs({ OBJECTID: 9, PERMIT_NUM: 'A-1', VALUATION: 900 }), permitAttrs({ OBJECTID: 2, PERMIT_NUM: 'A-1', VALUATION: 200 }), permitAttrs({ OBJECTID: 3, PERMIT_NUM: 'A-2', DATE_ISSUED: Date.UTC(2099, 0, 1) }),
    permitAttrs({ OBJECTID: 4, PERMIT_NUM: 'A-3', CLASS: 'Owned by Pat Smith', CANCEL: 'Smith' })];
  const r = buildDocuments({ parcels, permits, rules: { ...rules, maxDropShare: 50 }, pullId: 'p', now: NOW });
  assert.equal(r.ok, true);
  assert.deepEqual([r.counts.permitsStored, r.counts.permitsDropped.duplicate, r.counts.permitsDropped.date], [2, 1, 1]);
  const stored = Object.values(r.docs).flatMap((d) => d.parcels ?? []).flatMap((e) => e[1]);
  assert.equal(stored.find((x) => x[0] === 'A-1')[4], 200, 'the first by object id');
  assert.deepEqual([r.counts.notOnList.permitClass, r.counts.notOnList.cancel], [1, 1]);
  assert.doesNotMatch(JSON.stringify(r.docs), /Pat Smith|Smith/);
  assert.ok(JSON.stringify(r.docs).includes('not on the list'));
  assert.equal(r.docs[STATE_PATH].counts.notOnList.permitClass, 1, 'counted per field in the state');
  // A parcel whose structure type or class code is not on a list: the marker, counted, and no text.
  const hostile = buildDocuments({ parcels: [parcelAttrs({ COM_STRUCTURE_TYPE: 'Jordan Q Sample', PROP_CLASS: '2299', D_CLASS: 'Call Jane Doe' })], permits: [], rules, pullId: 'p', now: NOW });
  assert.equal(hostile.ok, true);
  assert.deepEqual([hostile.counts.notOnList.structure, hostile.counts.notOnList.classLabel], [1, 1]);
  assert.doesNotMatch(JSON.stringify(hostile.docs), /Jordan|Jane|Sample/);
});

test('a permit with no issue date counts as an unreadable date: over the allowed share the build is refused with the counts', () => {
  const ok = (i, o = {}) => permitAttrs({ OBJECTID: i, PERMIT_NUM: `2020-${100000 + i}`, ...o });
  const list = (blank) => Array.from({ length: 100 }, (_, i) => (i < blank ? ok(i + 1, { DATE_ISSUED: null }) : ok(i + 1)));
  const bs = (permits) => buildDocuments({ parcels: [parcelAttrs()], permits, rules, pullId: 'p', now: NOW });
  assert.equal(bs(list(5)).ok, true);
  const r = bs(list(6));
  assert.equal(r.ok, false);
  assert.match(r.problems[0], /6 of 100 permits \(6 percent\) were dropped for an unreadable date/);
  assert.equal(r.counts.permitsDropped.date, 6);
});
