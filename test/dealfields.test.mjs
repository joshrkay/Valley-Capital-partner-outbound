// What a deal record may hold and how typed numbers are read (src/dealfields.mjs). Invented values only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMoney, parsePercent, parseCount, parseDate, parseField, parseOverride, textCheck, validateDeal, titleOf, FIELD_BY_PATH, FIELDS, stateOfMetro, metroOfCounty, TYPES } from '../src/dealfields.mjs';
import { ASSUMPTIONS } from '../src/underwrite.mjs';
import { hotel, S } from './deal-kit.mjs';

test('dollars are typed with or without commas, to the cent; anything else is refused with a reason', () => {
  assert.deepEqual(parseMoney('9,000,000'), { ok: true, value: 9000000 });
  assert.deepEqual(parseMoney('9000000'), { ok: true, value: 9000000 });
  assert.deepEqual(parseMoney('$1,234.5'), { ok: true, value: 1234.5 });
  assert.deepEqual(parseMoney('1234.56'), { ok: true, value: 1234.56 });
  assert.deepEqual(parseMoney('-250,000'), { ok: true, value: -250000 });
  for (const bad of ['9,00,000', '9,000.123', '9M', '', 'nine', '1e6', '1,2', '12 000']) assert.equal(parseMoney(bad, 'Unpaid balance').ok, false, bad);
  assert.match(parseMoney('9M', 'Unpaid balance').reason, /^Unpaid balance: type dollars such as 9,000,000/);
  assert.equal(parseMoney('19.99').value, 19.99, 'whole cents, no float drift');
  assert.equal(parseMoney('0.07').value, 0.07);
});

test('a percentage is typed as people write it: 6.5 means 6.5 percent, stored as 0.065', () => {
  assert.deepEqual(parsePercent('6.5'), { ok: true, value: 0.065 });
  assert.deepEqual(parsePercent('6.5%'), { ok: true, value: 0.065 });
  assert.deepEqual(parsePercent(' 12 % '), { ok: true, value: 0.12 });
  assert.deepEqual(parsePercent('0.0625'), { ok: true, value: 0.000625 });
  assert.equal(parsePercent('6.12345').ok, false, 'four decimals at most');
  for (const bad of ['', 'six', '6,5', '-1', '1/2']) assert.equal(parsePercent(bad).ok, false, bad);
  const rate = FIELD_BY_PATH['loan.rate'];
  assert.equal(parseField(rate, '30').ok, false, 'more than 25 percent is not an interest rate here');
  assert.equal(parseField(rate, '0').ok, false);
  assert.equal(parseField(rate, '6.5').value, 0.065);
  assert.equal(parseField(FIELD_BY_PATH['income.occupancy'], '101').ok, false);
  assert.equal(parseField(FIELD_BY_PATH['income.occupancy'], '92.5').value, 0.925);
});

test('counts, dates, years, statuses and certificates', () => {
  assert.deepEqual(parseCount('85,000'), { ok: true, value: 85000 });
  assert.equal(parseCount('12.5').ok, false);
  assert.deepEqual(parseDate('2026-12-31'), { ok: true, value: '2026-12-31' });
  assert.equal(parseDate('2026-02-30').ok, false);
  assert.equal(parseDate('12/31/2026').ok, false);
  assert.equal(parseField(FIELD_BY_PATH['property.yearBuilt'], '1998', { now: '2026-12-10' }).value, 1998);
  assert.equal(parseField(FIELD_BY_PATH['property.yearBuilt'], '2050', { now: '2026-12-10' }).ok, false);
  assert.equal(parseField(FIELD_BY_PATH['loan.paymentStatus'], 'late_90_plus').ok, true);
  assert.equal(parseField(FIELD_BY_PATH['loan.paymentStatus'], 'sort of late').ok, false);
  assert.equal(parseField(FIELD_BY_PATH['loan.fdicCert'], '12345').value, '12345');
  assert.equal(parseField(FIELD_BY_PATH['loan.fdicCert'], '1234567').ok, false);
});

test('overrides are read by their unit', () => {
  assert.equal(parseOverride('percent', '9.75', 'Cap rate').value, 0.0975);
  assert.equal(parseOverride('percent', '120', 'Cap rate').ok, false);
  assert.equal(parseOverride('months', '12', 'Months').value, 12);
  assert.equal(parseOverride('months', '12.5', 'Months').ok, false);
  assert.equal(parseOverride('dollars', '40,000', 'Cost').value, 40000);
  assert.equal(parseOverride('dollars', '-5', 'Cost').ok, false);
  assert.equal(parseOverride('ratio', '1.25', 'Coverage').value, 1.25);
  assert.equal(parseOverride('ratio', '0', 'Coverage').ok, false);
  for (const [, [, unit]] of Object.entries(ASSUMPTIONS).map((e) => [e[0], e[1]])) assert.ok(['percent', 'dollars', 'dollarsPerSize', 'months', 'years', 'ratio'].includes(unit));
});

test('the property\'s name, street and city: limited characters, no @, no phone number, no more than their length', () => {
  assert.deepEqual(textCheck('name', 'Zephyr Test Hotel & Suites'), { ok: true, value: 'Zephyr Test Hotel & Suites' });
  assert.equal(textCheck('name', '').value, null);
  assert.equal(textCheck('name', 'x'.repeat(81)).ok, false);
  assert.equal(textCheck('name', 'x'.repeat(80)).ok, true);
  assert.equal(textCheck('name', 'Hotel pat@example.test').ok, false);
  assert.equal(textCheck('name', 'Hotel (call 555-123-4567)').ok, false);
  assert.equal(textCheck('name', 'Hotel 5551234567').ok, false);
  assert.equal(textCheck('name', 'Hotel <b>').ok, false);
  assert.equal(textCheck('name', 'Route 66 Motel').ok, true);
  assert.equal(textCheck('street', '100-120 Example Street, Suite 4').value, '100-120 Example Street, Suite 4');
  assert.equal(textCheck('street', 'x'.repeat(121)).ok, false);
  assert.equal(textCheck('street', '100 Example Street; DROP').ok, false);
  assert.equal(textCheck('city', 'St. Testville').ok, true);
  assert.equal(textCheck('city', 'Test 5').ok, false);
});

test('the record holds a closed set of fields: an unknown field, a bad source or a person-shaped field is refused', () => {
  assert.doesNotThrow(() => validateDeal(hotel()));
  assert.throws(() => validateDeal({ ...hotel(), borrower: 'Someone' }), /a field "borrower" that a deal does not hold/);
  const d = hotel(); d.property.owner = 'Someone';
  assert.throws(() => validateDeal(d), /property has a field "owner"/);
  const n = hotel(); n.notes = 'free text';
  assert.throws(() => validateDeal(n), /"notes"/);
  const g = hotel(); g.loan.guarantor = 'x';
  assert.throws(() => validateDeal(g), /"guarantor"/);
  const s = hotel(); s.loan.balance = { ...S(9000000), source: 'a friend' };
  assert.throws(() => validateDeal(s), /no known source/);
  const t = hotel(); t.loan.balance = { ...S(9000000), asOf: '2026-13-01' };
  assert.throws(() => validateDeal(t), /"as of" date/);
  const x = hotel(); x.loan.balance = { ...S(9000000), extra: 1 };
  assert.throws(() => validateDeal(x), /"extra"/);
  const m = hotel(); m.loan.balance = S(12.345);
  assert.throws(() => validateDeal(m), /not to the cent/);
  const r = hotel(); r.loan.rate = S(0.3);
  assert.throws(() => validateDeal(r), /above its highest/);
  const nm = hotel(); nm.property.name = 'Owner a@b.test';
  assert.throws(() => validateDeal(nm), /cannot contain an @/);
  const ov = hotel(); ov.overrides.capRate = { value: 0.1, source: 'bank_tape', by: 'x', at: '2026-12-01T00:00:00Z' };
  assert.throws(() => validateDeal(ov), /principal's estimate/);
  assert.throws(() => validateDeal(hotel(), { catalogue: {} }), /not an assumption/);
  assert.throws(() => validateDeal({ ...hotel(), id: 'x' }), /id is not in the form/);
  // No field of the sourced list names a person.
  assert.ok(!FIELDS.some((f) => /name|owner|borrower|guarantor|sponsor|person/i.test(f.path)));
});

test('the title uses the property\'s name when there is one; the state follows the metro; counties find their metro', () => {
  assert.equal(titleOf(hotel()), 'Zephyr Test Hotel, Testville');
  const d = hotel(); d.property.name = null;
  assert.equal(titleOf(d), 'Hotel, Testville');
  d.property.city = null;
  assert.equal(titleOf(d), 'Hotel');
  assert.equal(stateOfMetro('12420'), 'TX');
  assert.equal(stateOfMetro('41740'), 'CA');
  assert.equal(stateOfMetro('99999'), null);
  assert.equal(metroOfCounty('48453').cbsa, '12420');
  assert.equal(metroOfCounty('99001'), null);
  assert.deepEqual(Object.keys(TYPES), ['hospitality', 'multifamily', 'retail']);
});

test('the loan\'s own rate refuses a decimal with how to type it, and an occupancy under 1 percent is left alone', () => {
  const rate = FIELD_BY_PATH['loan.rate'];
  const r = parseField(rate, '0.065');
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'Interest rate: 0.065 percent is below 1 percent, which is almost always a decimal typed by mistake. Type 6.5 for 6.5 percent.');
  assert.equal(parseField(rate, '1').value, 0.01, '1 percent is the lowest accepted');
  assert.equal(parseField(rate, '6.5').value, 0.065);
  assert.equal(parseField(FIELD_BY_PATH['income.occupancy'], '0.5').value, 0.005);
});
