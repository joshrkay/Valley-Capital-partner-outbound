// Austin's street reading, end to end and by grammar rather than by hand list: (1) the deal page's path: only the documents dealAustinLoads names are loaded, and the match must work on those
// alone, for every road form and for ordinary streets; (2) a generated grammar of road addresses: two different numbers never match (not exact, not "one", not even loose), and the same text
// matches itself. Invented names and 9xx road numbers only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadAustinRules, buildDocuments, austinFor, readStreet, streetFor, parseAddress, ROAD_ONLY } from '../src/austin.mjs';
import { dealAustinLoads } from '../src/uow.mjs';
import { rowAttrs, NOW } from './austin-kit.mjs';

const rules = loadAustinRules();
const build = (addresses) => { const b = buildDocuments({ permits: addresses.map((a, i) => rowAttrs({ project_id: String(9500001 + i), permit_number: `9${String(i % 1000).padStart(3, '0')}-${String(i + 1).padStart(6, '0')} BP`, original_address1: a })), rules: { ...rules, maxDropShare: 100 }, pullId: 'p', now: NOW }); assert.equal(b.ok, true); return b; };
const DEAL = { county: '48453', zip: '78701' };
// What the page does: the paths dealAustinLoads names are loaded, nothing else is readable, and the match runs on those alone.
const viaPage = (b, street) => {
  const paths = dealAustinLoads({ ...DEAL, street });
  const read = (p) => (paths.includes(p) ? b.docs[p] ?? null : null);
  return austinFor({ ...DEAL, street }, read, rules, { now: NOW });
};

const ROAD_PHRASES = ['RM', 'RR', 'FM', 'RANCH ROAD', 'RANCH RD', 'RANCH TO MARKET', 'FARM TO MARKET', 'RANCH TO MARKET RD', 'FARM TO MARKET ROAD', 'HWY', 'HIGHWAY', 'COUNTY ROAD', 'CR', 'SH', 'IH', 'US HIGHWAY', 'STATE HIGHWAY', 'ROUTE', 'LOOP', 'SPUR', 'FREEWAY'];
const forms = () => {
  const out = [];
  for (const phrase of ROAD_PHRASES) for (const trail of ['', ' RD', ' ROAD']) for (const pre of ['', 'N ']) for (const unit of ['', ' STE 5']) out.push((n) => `100 ${pre}${phrase} ${n}${trail}${unit}`);
  return out;
};

test('the deal page loads the shard the match reads: for every road form and for ordinary streets, with only the loaded paths readable, the match never throws and finds the stored street', () => {
  const streets = [];
  for (const f of forms()) streets.push(f(920));
  for (const name of ['QUILLON', 'SAMPLE', 'EXAMPLE', 'ZEPHYR', 'MARIGOLD', 'TESTVILLE', 'ANYTOWN', 'BORROWDALE', 'MAIN', 'FIRST']) for (const type of ['ST', 'AVE', 'WAY', 'BLVD', '']) for (const pre of ['', 'E ']) streets.push(`${200 + streets.length % 50} ${pre}${name} ${type}`.replace(/\s+/g, ' ').trim());
  streets.push('100 RM 920 RD', '100 N RM 920', '100 RANCH ROAD 920', '100 W RM 920 RD', '100 RANCH RD 920');
  const b = build(streets);
  assert.ok(b.counts.permitsStored > 300, 'the road forms are stored, not dropped');
  assert.equal(viaPage(b, '100 N LOOP 920').permits.status, 'unreadable_street');
  const missed = streets.filter((x) => !parseAddress(x, rules).ok);
  assert.deepEqual(missed, ['100 N LOOP 920'], 'the one form the reader cannot hold: a direction straight before a street-type word and a number');
  for (const street of streets.filter((x) => !missed.includes(x))) {
    let v;
    assert.doesNotThrow(() => { v = viaPage(b, street); }, street);
    assert.ok(v.permits.sites.length >= 1 && ['one', 'several'].includes(v.permits.status), `${street}: ${v.permits.status}`);
    assert.ok(dealAustinLoads({ ...DEAL, street }).some((p) => p.startsWith('place/austin/permits/')), `${street} loads a shard`);
  }
  // A street the reader cannot read loads no shard and says so; one with no number says that.
  assert.deepEqual(dealAustinLoads({ ...DEAL, street: '100 RANCH ROAD' }), ['place/austin/state.json', 'place/austin/supply/787.json']);
  assert.equal(viaPage(b, '100 RANCH ROAD').permits.status, 'unreadable_street');
  assert.equal(viaPage(b, 'Quillon Way').permits.status, 'no_number');
  // The one function both use.
  for (const street of streets.slice(0, 40)) assert.equal(streetFor(street, rules).path, dealAustinLoads({ ...DEAL, street }).find((p) => p.includes('/permits/')));
});

test('a generated grammar of road addresses: road word(s) x RD or ROAD x number x direction x unit, stored against typed and typed against stored: different numbers never match, the same text matches itself', () => {
  let n = 0;
  for (const f of forms()) {
    const a = f(920), b = f(921), c = f(977);
    if (!parseAddress(a, rules).ok) { assert.equal(a, '100 N LOOP 920'); continue; }
    for (const [stored, typed] of [[a, b], [b, a], [a, c], [c, a]]) {
      const v = viaPage(build([stored]), typed);
      assert.equal(v.permits.status, 'no_match', `stored "${stored}", typed "${typed}": ${v.permits.status}`);
      assert.equal(v.permits.sites.length, 0);
      n += 1;
    }
    const same = viaPage(build([a]), a);
    assert.deepEqual([same.permits.status, same.permits.sites[0]?.tier], ['one', 'exact'], `the same text "${a}"`);
  }
  assert.ok(n > 1000);
});

test('the forms the reviewer used: RANCH RD, RR, a name with RM after it, a road with no number, and the road-only safety net', () => {
  const pairs = [['100 RANCH RD 920', '100 RANCH RD 921'], ['100 RR 920', '100 RR 921'], ['100 QUILLON RM 920', '100 QUILLON RM 921'], ['100 FM-920', '100 FM-921'], ['100 FM920', '100 FM921'], ['100 R M 920', '100 R M 921'], ['100 RM 920N', '100 RM 920S']];
  for (const [a, b] of pairs) for (const [s, t] of [[a, b], [b, a]]) { const v = viaPage(build([s]), t).permits; assert.ok(!['one'].includes(v.status) && !v.sites.some((x) => x.tier === 'exact'), `${s} / ${t}: ${v.status}`); }
  // A name that is only road words, with no number, is never read and a stored row at it is dropped as an address.
  for (const bad of ['100 RANCH ROAD', '100 RM', '100 E RM', '100 FARM TO MARKET', '100 HIGHWAY', '100 N COUNTY ROAD']) {
    assert.equal(readStreet(bad, rules).ok, false, bad);
    assert.equal(readStreet(bad, rules).reason, ROAD_ONLY);
    assert.equal(parseAddress(bad, rules).ok, false, bad);
    assert.equal(viaPage(build([rowAttrs().original_address1]), bad).permits.status, 'unreadable_street', bad);
  }
  // A number the reader took for a unit belongs to the name.
  assert.deepEqual([readStreet('100 RANCH RD 920', rules).core, readStreet('100 RANCH RD 920', rules).unit], ['RANCH-920', null]);
  assert.deepEqual([readStreet('100 QUILLON RM 920', rules).core], ['QUILLON RM-920']);
  assert.equal(readStreet('100 QUILLON ST RM 915', rules).unit, '915', 'a room after a street type is still a unit');
  assert.equal(readStreet('100 QUILLON WAY', rules).core, 'QUILLON');
});

test('ordinary streets whose name is one road word and an ordinary street type are read, stored, loaded through the page path and found as exact; a road type or no type still needs a number', () => {
  // Built from pieces: a road word and an ordinary street type, written as an address only at run time.
  const ordinary = [['MARKET', 'ST'], ['STATE', 'ST'], ['W STATE', 'ST'], ['TEXAS', 'AVE'], ['FARM', 'ST'], ['LOOP', 'DR'], ['I', 'ST'], ['US', 'ST'], ['ROUTE', 'ST'], ['COUNTY LINE', 'RD'], ['OLD RANCH', 'RD']].map(([name, type]) => ['100', name, type].join(' '));
  const b = build(ordinary);
  assert.equal(b.counts.permitsStored, ordinary.length, 'every one is stored, none dropped');
  for (const street of ordinary) {
    assert.equal(parseAddress(street, rules).ok, true, street);
    const v = viaPage(b, street).permits;
    assert.deepEqual([v.status, v.sites[0]?.tier], ['one', 'exact'], street);
  }
  for (const bad of ['100 RANCH RD', '100 LOOP', '100 STATE HWY', '100 TO', '100 FARM TO MARKET']) assert.equal(parseAddress(bad, rules).ok, false, `${bad} still needs a number`);
});

test('a number after a unit marker is a unit, never a road number: with a road-only name and only such a unit the street is unreadable, both ways', () => {
  for (const marker of ['STE', 'SUITE', 'UNIT', 'APT', '#', 'BLDG']) {
    for (const base of ['100 RANCH RD', '100 FARM TO MARKET RD', '100 N RANCH ROAD']) {
      const a = `${base} ${marker} 920`, b = `${base} ${marker} 921`;
      assert.equal(readStreet(a, rules).ok, false, a);
      assert.equal(parseAddress(a, rules).ok, false, `${a} is dropped as an address`);
      assert.equal(viaPage(build(['100 QUILLON WAY']), a).permits.status, 'unreadable_street', a);
      assert.equal(viaPage(build(['100 QUILLON WAY']), b).permits.status, 'unreadable_street', b);
    }
  }
  // A road number is still a road number with no marker, and a suite after it is still a suite.
  assert.equal(readStreet('100 RANCH RD 920', rules).core, 'RANCH-920');
  assert.deepEqual([readStreet('100 RM 920 STE 4', rules).core, readStreet('100 RM 920 STE 4', rules).unit], ['RM-920', '4']);
  const stored = build(['100 RANCH RD 920']);
  assert.equal(viaPage(stored, '100 RANCH RD STE 920').permits.status, 'unreadable_street');
  assert.equal(viaPage(stored, '100 RANCH RD 920').permits.status, 'one');
  assert.equal(viaPage(stored, '100 RANCH RD 921').permits.status, 'no_match');
});

test('the street reader needs the rules: with none it throws a plain error and loads nothing behind the caller', () => {
  assert.throws(() => readStreet('100 QUILLON WAY'), /^Error: The Austin rules are needed to read a street\.$/);
  assert.throws(() => parseAddress('100 QUILLON WAY'), /rules are needed/);
  assert.throws(() => readStreet('100 QUILLON WAY', {}), /rules are needed/);
  assert.throws(() => streetFor('100 QUILLON WAY'), /./);
});

test('the hyphen form of a unit marker\'s number is a unit too: a marker followed by "-920" (and "#-920") never makes a road number, with a road-only name', () => {
  for (const marker of ['STE', 'SUITE', 'UNIT', 'APT', '#', 'BLDG']) {
    for (const base of ['100 RANCH RD', '100 N RANCH ROAD']) {
      for (const a of marker === '#' ? [`${base} # -920`, `${base} #-920`] : [`${base} ${marker} -920`]) {
        assert.equal(readStreet(a, rules).ok, false, a);
        assert.equal(readStreet(a, rules).reason, ROAD_ONLY, a);
        assert.equal(parseAddress(a, rules).ok, false, `${a} is dropped as an address`);
      }
    }
  }
  assert.equal(readStreet('100 RANCH RD 920', rules).core, 'RANCH-920', 'with no marker it is still a road number');
});
