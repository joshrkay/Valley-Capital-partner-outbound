// The deal's Denver parcel field (property.parcel): how it is typed, validated and stored, that a deletion request blanks it with the name or street, and that
// the grade does not move (dealgrade.json untouched: its rule hash is pinned, and a deal's grade is the same with and without the field and Denver's documents).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeDir, put, account } from './kit.mjs';
import { FIELD_BY_PATH, parseField, validateDeal, typed } from '../src/dealfields.mjs';
import { createDeal, saveInputs, readDeal, parseForm, formDefaults, rowKind, startFromRow } from '../src/deals.mjs';
import { forgetPerson } from '../src/forget.mjs';
import { loadGradeInputs, gradeDeal } from '../src/dealgrade.mjs';
import { underwrite, loadUnderwriting } from '../src/underwrite.mjs';
import { gradeHotel, gradeHotelComps, gradeHotelBank } from './deal-kit.mjs';

const NOW = '2026-12-10';
const BY = 'Pat Example';
const at = '2026-12-09T10:00:00.000Z';
const F = FIELD_BY_PATH.get ? FIELD_BY_PATH.get('property.parcel') : FIELD_BY_PATH['property.parcel'];

test('the parcel field: thirteen digits, spaces and dashes read, anything else refused in words; stored as a sourced value and shown as typed', () => {
  assert.deepEqual([F.kind, F.group], ['parcel', 'property']);
  assert.deepEqual(parseField(F, '9000-000-000001', { now: NOW }), { ok: true, value: '9000000000001' });
  assert.deepEqual(parseField(F, ' 9000000000001 ', { now: NOW }), { ok: true, value: '9000000000001' });
  for (const bad of ['900000000000', '90000000000012', 'abc', '9000000000001x', '']) { const r = parseField(F, bad, { now: NOW }); assert.equal(r.ok, false, bad); assert.match(r.reason, /13 digits/); }
  assert.equal(typed('parcel', '9000000000001'), '9000000000001');
  const dir = makeDir();
  const { id } = createDeal({ dir, by: BY, now: at, patch: { property: { type: 'multifamily' }, sourced: { 'property.parcel': { value: '9000000000001', source: 'public_record', asOf: '2026-12-01' } } } });
  const d = readDeal(dir, id);
  assert.equal(d.property.parcel.value, '9000000000001');
  assert.equal(formDefaults(d)['v:property.parcel'], '9000000000001');
  // The form path: a typed number is saved; an unchanged box keeps the row id; blank clears.
  const withRow = { ...d, property: { ...d.property, parcel: { ...d.property.parcel, rowId: 'denver:9000000000001' } } };
  assert.doesNotThrow(() => validateDeal(withRow));
  const form = (o) => (k) => (k in o ? o[k] : null);
  const same = parseForm(form({ ...formDefaults(withRow) }), withRow, { now: at });
  assert.deepEqual(same.errors, []);
  assert.equal(parseForm(form({ 'v:property.parcel': '12' }), d, { now: at }).errors.length, 1);
  assert.equal(parseForm(form({ 'v:property.parcel': '' }), d, { now: at }).patch.sourced['property.parcel'], null);
});

test('a stored parcel is validated: 13 digits, and a row id only in the form denver:<the same 13 digits>', () => {
  const dir = makeDir();
  const { id } = createDeal({ dir, by: BY, now: at, patch: { property: { type: 'multifamily' }, sourced: { 'property.parcel': { value: '9000000000001', source: 'public_record', asOf: '2026-12-01' } } } });
  const d = readDeal(dir, id);
  const withRow = (rowId, value = '9000000000001') => ({ ...d, property: { ...d.property, parcel: { ...d.property.parcel, value, rowId } } });
  assert.doesNotThrow(() => validateDeal(withRow('denver:9000000000001')));
  assert.doesNotThrow(() => validateDeal(withRow(null)));
  assert.throws(() => validateDeal(withRow('denver:9000000000002')), /row id that is not denver/);
  assert.throws(() => validateDeal(withRow('denver:9000000000001', '900000000001')), /13-digit/);
  assert.throws(() => validateDeal({ ...d, property: { ...d.property, parcel: { ...d.property.parcel, extra: 1 } } }), /does not hold/);
  assert.equal(rowKind('denver:9000000000001'), null, 'a Denver row id is not a notice to start a deal from');
  assert.throws(() => startFromRow({ dir, rowId: 'denver:9000000000001', by: BY, now: at }));
});

test('a deletion request that blanks a deal\'s name or street blanks its Denver parcel too, and leaves a deal it did not touch alone', () => {
  const dir = makeDir();
  put(dir, 'accounts/acme-bank.json', account({ institutionKey: 'fdic:99999' }));
  put(dir, 'suppression.json', { entries: [] });
  const P = { 'property.parcel': { value: '9000000000001', source: 'public_record', asOf: '2026-12-01' } };
  const mk = (property) => createDeal({ dir, by: BY, now: at, patch: { property: { type: 'multifamily', ...property }, sourced: P } }).id;
  const byName = mk({ name: 'Jordan Sample Plaza', street: '1 Unrelated Way' });
  const byStreet = mk({ name: 'Zephyr Test Court', street: '10 Main St, Anytown' });
  const clean = mk({ name: 'Marigold Test Plaza', street: '300 Invented Road' });
  forgetPerson({ dir, id: 'acme-bank', by: BY, reason: 'Jordan Sample asked by email to be removed.', confirm: 'Acme Community Bank', now: new Date('2026-12-10T12:00:00Z') });
  for (const id of [byName, byStreet]) assert.equal(readDeal(dir, id).property.parcel ?? null, null, 'the parcel went with the name or street');
  assert.equal(readDeal(dir, clean).property.parcel.value, '9000000000001', 'an untouched deal keeps its parcel');
  assert.equal(readDeal(dir, byName).property.name, null);
});

test('the grade does not move: the rule hash is pinned, and a deal grades identically with or without a parcel and Denver documents', () => {
  const G = loadGradeInputs();
  assert.equal(G.rulesHash, '2ceea7ba37310cc2', 'dealgrade.json is untouched by the Denver facts');
  assert.doesNotMatch(readFileSync(new URL('../src/dealgrade.mjs', import.meta.url), 'utf8').replace(/\/\/.*$/gm, ''), /denver|parcel|streets\.mjs/i);
  const uw = loadUnderwriting();
  const run = (deal) => gradeDeal({ deal, result: underwrite({ deal, rules: uw, now: NOW }), comps: gradeHotelComps(), compsConfirmed: false, minCount: 5, bank: gradeHotelBank(), bankError: null, area: null, rules: G.rules, buybox: G.buybox, scoring: G.scoring, now: NOW });
  const base = gradeHotel();
  const withParcel = JSON.parse(JSON.stringify(base)); withParcel.property.parcel = { value: '9000000000001', source: 'public_record', asOf: '2026-12-01', rowId: 'denver:9000000000001' }; withParcel.property.county = { value: '08031', source: 'public_record', asOf: '2026-12-01' };
  assert.deepEqual(run(withParcel).parts, run(base).parts);
  assert.equal(JSON.stringify(run(withParcel)).includes('9000000000001'), false);
});

test('a deletion that blanks neither the name nor the street leaves the parcel: a deal with a parcel and no name or street, and one with other text, keep it', () => {
  const dir = makeDir();
  put(dir, 'accounts/acme-bank.json', account({ institutionKey: 'fdic:99999' }));
  put(dir, 'suppression.json', { entries: [] });
  const P = { 'property.parcel': { value: '9000000000001', source: 'public_record', asOf: '2026-12-01' } };
  const mk = (property) => createDeal({ dir, by: BY, now: at, patch: { property: { type: 'multifamily', ...property }, sourced: P } }).id;
  const bare = mk({}), other = mk({ name: 'Marigold Test Plaza', street: '300 Invented Road' }), touched = mk({ name: 'Jordan Sample Plaza' });
  forgetPerson({ dir, id: 'acme-bank', by: BY, reason: 'Jordan Sample asked by email to be removed.', confirm: 'Acme Community Bank', now: new Date('2026-12-10T12:00:00Z') });
  assert.equal(readDeal(dir, bare).property.parcel.value, '9000000000001');
  assert.equal(readDeal(dir, other).property.parcel.value, '9000000000001');
  assert.equal(readDeal(dir, touched).property.parcel ?? null, null);
  assert.equal(readDeal(dir, touched).property.name, null);
});
