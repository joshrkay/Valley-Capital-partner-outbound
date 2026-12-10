// Denver's parcel and permit facts on the Deals page (web/lib/deals-ops.mjs, deals-denver.mjs, app/deals/[id]/denver-panel.jsx): the page reads exactly the
// documents dealDenverLoads names, in a load of its own, and none unless the deal's county is Denver's; a failed read leaves the page working; the pick and clear
// actions save only a stored parcel; the words are pinned. Invented deals, streets and parcel numbers only; no request to anything but a fake.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakePostgrest } from '../../test/postgrest-fake.mjs';
import { platformClient, pathFilter } from '../../src/platform/client.mjs';
import { dealDenverLoads } from '../../src/uow.mjs';
import { loadDenverRules, buildDocuments } from '../../src/denver.mjs';
import { parcelAttrs, permitAttrs, NOW as PULL } from '../../test/denver-kit.mjs';
import { restReader } from '../lib/rest.mjs';
import * as ops from '../lib/deals-ops.mjs';
import * as actions from '../lib/deals-actions.mjs';
import * as W from '../lib/deals-denver.mjs';

const URL_ = 'https://example-project.supabase.test';
const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const NOW = new Date('2026-12-13T12:00:00Z');
const getter = (o) => (k) => (Object.hasOwn(o, k) ? o[k] : null);
const seed = (fake, path, body) => fake.docs.set(path, { path, kind: 'json', body, text: null, version: 1 });
const body = (fake, id) => fake.docs.get(`deals/${id}.json`).body;
const loadsOf = (fake) => fake.calls.filter((c) => c.method === 'GET' && c.path === 'documents').map((c) => c.query.or);
const isPlace = (or) => /place\/denver\//.test(or);
const rules = loadDenverRules();

function world({ county = '08031', street = '4417 E Quillon Way', parcel = null, withTables = true } = {}) {
  const fake = fakePostgrest();
  const opts = { url: URL_, key: 'anon-key', accessToken: 'user:pat@example.test', fetchImpl: fake.fetchImpl };
  const client = platformClient(opts), rest = restReader(opts);
  if (withTables) {
    const parcels = [parcelAttrs(), parcelAttrs({ OBJECTID: 2, SCHEDNUM: '9000000000002', SITUS_ADDR_NBR: '4417', SITUS_STR_NAME_PRE_DIR: 'E', SITUS_UNIT_IDENT: 'B' }), parcelAttrs({ OBJECTID: 3, SCHEDNUM: '9000000000003', SITUS_ADDR_NBR: '88', SITUS_STR_NAME: 'SAMPLE', SITUS_STR_NAME_PRE_DIR: null, SITUS_STR_NAME_POST_TYPE: 'ST' })];
    const built = buildDocuments({ parcels, permits: [permitAttrs({ SCHEDNUM: '9000000000001' }), permitAttrs({ OBJECTID: 2, PERMIT_NUM: '2026-COMMCON-0002', SCHEDNUM: '9000000000003' })], rules, pullId: 'pull-1', now: PULL, edited: { parcels: Date.UTC(2026, 11, 9), permits: Date.UTC(2026, 11, 9) } });
    assert.equal(built.ok, true);
    for (const [path, doc] of Object.entries(built.docs)) seed(fake, path, doc);
  }
  return (async () => {
    const { id } = await ops.createDeal(client, { get: getter({ type: 'multifamily', metro: county === '48453' ? '12420' : '19740' }), by: 'Pat Example' });
    const form = { id, seen: body(fake, id).updatedAt, form: 'deal', type: 'multifamily', metro: county === '48453' ? '12420' : '19740', street, 'v:property.size': '120', 's:property.size': 'broker', 'd:property.size': '2026-11-01',
      'v:property.yearBuilt': '1988', 's:property.yearBuilt': 'broker', 'd:property.yearBuilt': '2026-11-02', ...(county ? { 'v:property.county': county, 's:property.county': 'public_record', 'd:property.county': '2026-11-01' } : {}),
      ...(parcel ? { 'v:property.parcel': parcel, 's:property.parcel': 'principal_estimate', 'd:property.parcel': '2026-11-01' } : {}) };
    await ops.saveDealInputs(client, { id, get: getter(form), by: 'Pat Example' });
    return { fake, client, rest, id };
  })();
}

test('the page reads exactly the paths dealDenverLoads names, in a load of its own, matches the street, and shows the parcel, its permits and the cross-check lines', async () => {
  const w = await world();
  w.fake.calls.length = 0;
  const p = await ops.dealPage(w.client, w.id, { now: NOW, rest: w.rest });
  const mine = loadsOf(w.fake).filter(isPlace);
  assert.deepEqual(mine, [pathFilter(dealDenverLoads({ county: '08031', street: '4417 E Quillon Way', parcel: null }))]);
  assert.ok(loadsOf(w.fake).every((or) => (isPlace(or) ? !/deals\//.test(or) : !/place\//.test(or))), 'no load holds both deals/ and place/');
  const dn = p.denver;
  assert.deepEqual([dn.applicable, dn.failed, dn.view.status], [true, false, 'several']);   // 4417 E Quillon Way matches the main parcel and a unit B at the same address
  assert.deepEqual(dn.view.candidates.map((c) => c.parcel.s).sort(), ['9000000000001', '9000000000002']);
  const one = await world({ street: '88 Sample St' });
  const q = await ops.dealPage(one.client, one.id, { now: NOW, rest: one.rest });
  assert.equal(q.denver.view.status, 'one');
  assert.equal(q.denver.view.candidates[0].permits.length, 1);
  assert.equal(q.denver.view.candidates[0].permits[0].no, '2026-COMMCON-0002');
  assert.ok(q.denver.lines.some((l) => /The assessor has 1998; the deal says 1988 \(Broker, as of 2026-11-02\)\. They differ by 10 years\./.test(l)), q.denver.lines.join('|'));
  assert.ok(q.denver.lines.some((l) => /118 units; the deal says 120/.test(l)));
  const bare = await world({ street: '88 Sample St', withTables: false });
  const r = await ops.dealPage(bare.client, bare.id, { now: NOW, rest: bare.rest });
  assert.deepEqual(q.grade.parts, r.grade.parts, 'the grade is the same with and without the Denver tables');
});

test('a typed parcel number with no street loads the index, then the one shard it names; a parcel on the deal wins over the street', async () => {
  const w = await world({ street: null, parcel: '9000000000003' });
  w.fake.calls.length = 0;
  const p = await ops.dealPage(w.client, w.id, { now: NOW, rest: w.rest });
  const mine = loadsOf(w.fake).filter(isPlace);
  assert.equal(mine.length, 2, 'the state and index, then the shard');
  assert.ok(mine.every((or) => !/deals\//.test(or)));
  assert.equal(p.denver.view.status, 'one');
  assert.equal(p.denver.view.candidates[0].parcel.s, '9000000000003');
  assert.equal(p.denver.view.by, 'parcel');
});

test('a deal outside Denver, or with no county, loads nothing from place/ and says where the facts exist', async () => {
  for (const county of ['48453', null]) {
    const w = await world({ county, street: county ? '4417 E Quillon Way' : '4417 E Quillon Way' });
    w.fake.calls.length = 0;
    const p = await ops.dealPage(w.client, w.id, { now: NOW, rest: w.rest });
    assert.deepEqual(loadsOf(w.fake).filter(isPlace), [], String(county));
    assert.deepEqual([p.denver.applicable, p.denver.view], [false, null]);
  }
  assert.equal(W.notDenver('Travis'), 'These facts exist only for properties in the City and County of Denver. This deal\'s county is Travis.');
});

test('no tables stored, or a failed read: the page renders, the grade is worked out, and nothing of the error reaches the page', async () => {
  const empty = await world({ withTables: false });
  const p = await ops.dealPage(empty.client, empty.id, { now: NOW, rest: empty.rest });
  assert.deepEqual([p.denver.applicable, p.denver.view, p.denver.failed], [true, null, false]);
  const w = await world();
  const broken = { ...w.client, load: async (prefixes) => { if (prefixes.some((x) => x.startsWith('place/'))) throw new Error('boom: private detail'); return w.client.load(prefixes); } };
  const q = await ops.dealPage(broken, w.id, { now: NOW, rest: w.rest });
  assert.deepEqual([q.denver.failed, q.denver.view], [true, null]);
  assert.ok(q.grade && !q.grade.unavailable, 'the grade is still worked out');
  assert.ok(!JSON.stringify(q.denver).includes('private detail'));
  const bad = await ops.dealPage(w.client, w.id, { now: NOW, rest: w.rest, loadDenverRules: () => { throw new Error('boom'); } });
  assert.equal(bad.denver.rulesFailed, true);
});

test('picking a stored parcel saves it as a public-record value naming its row; a parcel that is not stored, a county that is not Denver and a stale page are refused; clearing removes it', async () => {
  const w = await world();
  const seen = body(w.fake, w.id).updatedAt;
  await assert.rejects(ops.pickDenverParcel(w.client, { id: w.id, parcel: '9000000000099', seen, by: 'Pat Example' }), /not in the stored Denver tables/);
  await assert.rejects(ops.pickDenverParcel(w.client, { id: w.id, parcel: '12', seen, by: 'Pat Example' }), /13 digits/);
  assert.equal(body(w.fake, w.id).property.parcel, undefined);
  await ops.pickDenverParcel(w.client, { id: w.id, parcel: '9000000000002', seen, by: 'Pat Example' });
  const p = body(w.fake, w.id).property.parcel;
  assert.deepEqual(p, { value: '9000000000002', source: 'public_record', asOf: '2026-12-12', rowId: 'denver:9000000000002' });
  await assert.rejects(ops.pickDenverParcel(w.client, { id: w.id, parcel: '9000000000001', seen, by: 'Pat Example' }), /someone changed|Someone changed|changed this deal/i);
  const page = await ops.dealPage(w.client, w.id, { now: NOW, rest: w.rest });
  assert.equal(page.denver.view.status, 'one');
  assert.equal(page.denver.view.candidates[0].parcel.s, '9000000000002');
  await ops.clearDenverParcel(w.client, { id: w.id, seen: body(w.fake, w.id).updatedAt, by: 'Pat Example' });
  assert.equal(body(w.fake, w.id).property.parcel ?? null, null);
  const other = await world({ county: '48453' });
  await assert.rejects(ops.pickDenverParcel(other.client, { id: other.id, parcel: '9000000000002', by: 'Pat Example' }), /City and County of Denver/);
});

test('the actions check the principal, say what happened in one line, and go back to the deal', async () => {
  const w = await world();
  const seen = body(w.fake, w.id).updatedAt;
  const flashes = [], redirects = [];
  const deps = { requirePrincipal: async () => ({ denied: false, client: w.client, principal: { name: 'Pat Example' } }), flash: async (k, t) => flashes.push([k, t]), redirect: (to) => { redirects.push(to); return to; } };
  const fd = (o) => new Map(Object.entries(o));
  await actions.pickParcel(fd({ id: w.id, parcel: '9000000000002', seen }), deps);
  assert.deepEqual([flashes[0][0], redirects[0]], ['ok', `/deals/${w.id}`]);
  await actions.pickParcel(fd({ id: w.id, parcel: '9000000000077' }), deps);
  assert.equal(flashes[1][0], 'error');
  assert.match(flashes[1][1], /not in the stored Denver tables/);
  const denied = await actions.clearParcel(fd({ id: w.id }), { ...deps, requirePrincipal: async () => ({ denied: true }) });
  assert.equal(denied, '/login');
});

test('the words: the City\'s and the credit lines, the caveats and the no-figure sentences are pinned, the panel uses them, and it is a server component', () => {
  assert.equal(W.NOT_LOADED, 'Denver parcel and permit facts are not loaded: the City\'s tables have not been pulled into this tool yet, so nothing is shown.');
  assert.equal(W.NO_INPUT, 'This deal has no street address and no parcel number. Type either under Inputs.');
  assert.equal(W.NO_NUMBER, 'The street has no number, so no parcel was searched.');
  assert.equal(W.NO_PERMITS, 'No stored commercial construction permits at this parcel. Only permits of type COMMCON are listed, and permits without a usable address are not linked.');
  assert.equal(W.severalWords(3), '3 parcels match. Choose one; nothing is picked for you.');
  assert.match(W.CITY_WORDS, /PROVIDED AS IS WITHOUT WARRANTY OF ANY KIND.*NOT FOR ENGINEERING PURPOSES/);
  assert.match(W.VALUE_CAVEAT, /not a market value/);
  assert.equal(W.sourceLine('2026-12-12', '2026-12-09'), 'Source: Denver parcel layer, pulled Dec 12, 2026, layer last edited Dec 9, 2026');
  assert.deepEqual([W.cell(null), W.cell(undefined, 'money'), W.cell('unreadable', 'year'), W.cell(0, 'count'), W.cell(7650000, 'money')], ['not recorded', 'not recorded', 'unreadable', '0', '$7,650,000']);
  const panel = readFileSync(join(WEB, 'app/deals/[id]/denver-panel.jsx'), 'utf8');
  for (const w of ['CITY_WORDS', 'CREDIT_PARCELS', 'CREDIT_PERMITS', 'VALUE_CAVEAT', 'NOT_GRADED', 'NOT_LOADED', 'UNREADABLE', 'sourceLine', 'severalWords']) assert.match(panel, new RegExp(w), w);
  assert.doesNotMatch(panel, /['"]use client['"]|useState|useEffect|onClick/);
  assert.match(readFileSync(join(WEB, 'app/deals/[id]/page.jsx'), 'utf8'), /<DenverPanel d=\{d\} id=\{id\} \/>/);
  const text = readFileSync(join(WEB, 'lib/deals-denver.mjs'), 'utf8');
  assert.doesNotMatch(text, /^import /m, 'the words module imports nothing');
});
