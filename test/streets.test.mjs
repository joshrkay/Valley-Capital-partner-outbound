// src/streets.mjs: a typed street to its parts. Invented streets and numbers only; none of these is a real Denver address.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseStreet, shardOf, compareParsed, SUFFIX_FORMS, NO_NUMBER } from '../src/streets.mjs';
import { streetKey } from '../src/parcels.mjs';

const P = (s) => parseStreet(s);

test('a street is cut into number, direction, name, suffix, direction and unit; the name is normalised', () => {
  assert.deepEqual(P('4417 Quillon Way'), { ok: true, number: 4417, numberSuffix: null, rangeEnd: null, pre: null, core: 'QUILLON', suffix: 'WAY', post: null, unit: null });
  assert.deepEqual(P('9100 E. 17th Avenue'), { ok: true, number: 9100, numberSuffix: null, rangeEnd: null, pre: 'E', core: '17', suffix: 'AVE', post: null, unit: null });
  assert.deepEqual(P('300 NORTH Sample Boulevard S'), { ok: true, number: 300, numberSuffix: null, rangeEnd: null, pre: 'N', core: 'SAMPLE', suffix: 'BLVD', post: 'S', unit: null });
  assert.equal(P('12 First Street').core, '1');
  assert.equal(P('12 Twelfth St').core, '12');
  assert.equal(P('55 Saint Example Ave').core, 'ST EXAMPLE');
  assert.equal(P('55 Mount Example Rd').core, 'MT EXAMPLE');
  assert.equal(P('55 Example Saint').core, 'EXAMPLE SAINT', 'saint is changed only when it is not last');
  assert.equal(P('7 Broadway').suffix, null);
  assert.equal(P('7 Broadway').core, 'BROADWAY');
  assert.equal(P('7 West Way').core, 'WEST', 'a direction word that is the name stays the name');
  assert.deepEqual([P("1 O'Sample St").core, P('1  Sample   St.').core], ['OSAMPLE', 'SAMPLE']);
  assert.equal(P('9 Café Plaza').ok, true);
});

test('a unit is cut off and kept apart: markers, a number sign, and a bare unit after a suffix', () => {
  for (const [text, unit] of [['100 Main St Unit 4B', '4B'], ['100 Main St, Suite 200', '200'], ['100 Main St #12', '12'], ['100 Main St Apt 3', '3'], ['100 Main St Bldg C', 'C'], ['100 Main St 5B', '5B'], ['100 Main St Fl 2', '2']]) {
    const r = P(text);
    assert.deepEqual([r.core, r.suffix, r.unit], ['MAIN', 'ST', unit], text);
  }
  assert.equal(P('100 Main St').unit, null);
  assert.equal(P('100 17th St').unit, null, 'an ordinal is a name, not a unit');
  assert.equal(P('100 E 17th Ave').core, '17');
});

test('the number: a number with a letter or 1/2, a range, else there is no street and nothing is guessed', () => {
  assert.deepEqual([P('100A Main St').number, P('100A Main St').numberSuffix], [100, 'A']);
  assert.equal(P('100 1/2 Main St').numberSuffix, '1/2');
  const r = P('100-110 Main St');
  assert.deepEqual([r.number, r.rangeEnd], [100, 110]);
  for (const bad of ['Main St', 'Unit 4 Main St', '', null, undefined, '110-100 Main St', '1234567 Main St', 'One Main St']) assert.deepEqual(P(bad), { ok: false, reason: NO_NUMBER }, String(bad));
  assert.deepEqual(P('100'), { ok: false, reason: 'The street has no name.' });
});

test('parity with src/parcels.mjs: the same suffix table and the same parts on a shared table of streets', () => {
  for (const [abbr, ...forms] of SUFFIX_FORMS) for (const f of [abbr, ...forms]) {
    assert.equal(streetKey(`SAMPLE ${f}`).tokens.at(-1), abbr, `parcels.mjs: ${f}`);
    assert.equal(P(`1 SAMPLE ${f}`).suffix, abbr, `streets.mjs: ${f}`);
  }
  for (const street of ['Quillon Way', 'E 17th Ave', 'North Sample Boulevard', 'Quillon Way South', 'W Example Pkwy', '12th St', 'Sample Terrace NE', 'Broadway']) {
    const k = streetKey(street), p = P(`1 ${street}`);
    assert.deepEqual([p.pre, p.post], [k.pre, k.post], street);
    assert.deepEqual([...p.core.split(' '), ...(p.suffix ? [p.suffix] : [])], k.tokens, street);
  }
});

test('matching: exact when every part is equal, loose when a direction or suffix is missing on one side, never a nearby number or a similar name', () => {
  const dep = (a, b) => compareParsed(P(a), P(b));
  assert.equal(dep('100 E 17th Ave', '100 East 17 Avenue'), 'exact');
  assert.equal(dep('100 17th', '100 E 17th Ave'), 'loose');
  assert.equal(dep('100 E 17th Ave', '100 W 17th Ave'), null, 'two different directions');
  assert.equal(dep('100 17th Ave', '100 17th St'), null, 'two different suffixes');
  assert.equal(dep('100 Main St', '102 Main St'), null);
  assert.equal(dep('100 Main St', '100 Maine St'), null);
  assert.equal(dep('100 Main St', '100A Main St'), 'exact', 'a letter on one side only does not contradict');
  assert.equal(dep('100A Main St', '100B Main St'), null);
  assert.equal(dep('100-110 Main St', '104 Main St'), 'exact', 'a typed range matches any number inside it');
  assert.equal(dep('100-110 Main St', '111 Main St'), null);
  assert.equal(compareParsed(P('Main St'), P('100 Main St')), null);
  assert.equal(compareParsed(null, P('100 Main St')), null);
});

test('the shard of a street is stable, two digits, and depends on the name only', () => {
  assert.deepEqual(['QUILLON', 'SAMPLE', '17', 'BROADWAY', 'ST EXAMPLE'].map((c) => shardOf(c)), ['31', '14', '15', '08', '10']);
  assert.equal(shardOf(P('100 Quillon Way').core), shardOf(P('9999 N Quillon Ave').core));
  for (const c of ['A', 'B', 'QUILLON', '99']) assert.match(shardOf(c), /^[0-5]\d$|^6[0-3]$/);
  const seen = new Set(Array.from({ length: 400 }, (_, i) => shardOf(`NAME${i}`)));
  assert.ok(seen.size > 50, 'the hash spreads names over the 64 shards');
  assert.equal(shardOf('QUILLON', 10).length, 2);
});
