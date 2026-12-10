// A deletion request reaches deals (src/forget.mjs): a deal holds no person field, but its property name and street are typed text, so one that
// names the person (their full name, or their address or phone) is blanked. A saved run holds no deal text, so the deal record is all there is
// to rewrite. Counts only come back. Invented people and properties.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { makeDir, put, account } from './kit.mjs';
import { readJson } from '../src/store.mjs';
import { LOADS, covers } from '../src/uow.mjs';
import { forgetPerson, forgetInFolder } from '../src/forget.mjs';
import { createDeal, saveRun, readDeal, readRuns } from '../src/deals.mjs';

const NOW = new Date('2026-12-10T12:00:00Z');
const CONFIRM = 'Acme Community Bank';
const BY = 'Pat Example';
const at = '2026-12-09T10:00:00.000Z';
const SIZE = { 'property.size': { value: 100, source: 'broker', asOf: '2026-12-01' }, 'loan.balance': { value: 9000000, source: 'bank_tape', asOf: '2026-12-01' }, 'loan.rate': { value: 0.065, source: 'bank_tape', asOf: '2026-12-01' }, 'income.noi': { value: 1200000, source: 'broker', asOf: '2026-12-01' } };

function seed() {
  const dir = makeDir();
  put(dir, 'accounts/acme-bank.json', account({ institutionKey: 'fdic:99999' }));
  put(dir, 'suppression.json', { entries: [] });
  const mk = (property) => createDeal({ dir, by: BY, now: at, patch: { property: { type: 'hospitality', metro: '12420', ...property }, sourced: SIZE } }).id;
  const ids = {
    byName: mk({ name: 'Jordan Sample Plaza', street: '1 Unrelated Way', city: 'Testville' }),
    byStreet: mk({ name: 'Zephyr Test Hotel', street: '10 Main St, Anytown', city: 'Testville' }),
    surname: mk({ name: 'Sample Court Hotel', street: '2 Elsewhere Road', city: 'Testville' }),
    clean: mk({ name: 'Marigold Test Plaza', street: '300 Invented Road', city: 'Testville' }),
    noText: mk({}),
  };
  for (const id of Object.values(ids)) saveRun({ dir, id, by: BY, now: '2026-12-09T11:00:00.000Z' });
  return { dir, ids };
}

test('LOADS.forget covers deals/, and a request blanks a property name or street that names the person, counting what it blanked', () => {
  assert.ok(LOADS.forget.some((p) => covers(p, 'deals/deal-0a1b2c3d4e.json')));
  const { dir, ids } = seed();
  const before = Object.fromEntries(Object.entries(ids).map(([k, id]) => [k, readDeal(dir, id)]));
  const runsBefore = Object.fromEntries(Object.values(ids).map((id) => [id, JSON.stringify(readRuns(dir, id))]));
  const r = forgetPerson({ dir, id: 'acme-bank', by: BY, reason: 'Jordan Sample asked by email to be removed.', confirm: CONFIRM, now: NOW });
  assert.equal(r.counts.deals, 2, 'the two deals that held their name and their street');
  const after = (k) => readDeal(dir, ids[k]);
  assert.equal(after('byName').property.name, null);
  assert.equal(after('byName').property.street, '1 Unrelated Way', 'only the field that names them is blanked');
  assert.equal(after('byStreet').property.street, null);
  assert.equal(after('byStreet').property.name, 'Zephyr Test Hotel');
  // Everything else about those deals is kept: the numbers, their sources, the assumptions, the run count.
  for (const k of ['byName', 'byStreet']) assert.deepEqual({ ...after(k), property: { ...after(k).property, name: 0, street: 0 } }, { ...before[k], property: { ...before[k].property, name: 0, street: 0 } });
  // A surname alone, a clean deal and a deal with no text are untouched (a deal belongs to no institution).
  for (const k of ['surname', 'clean', 'noText']) assert.deepEqual(after(k), before[k], k);
  // Saved runs hold no deal text, so none is rewritten.
  for (const id of Object.values(ids)) assert.equal(JSON.stringify(readRuns(dir, id)), runsBefore[id]);
  // The result and the audit line hold counts only: no deal id, name or street.
  const text = JSON.stringify(r) + JSON.stringify(readJson(join(dir, 'audit.jsonl'), null) ?? '');
  for (const leak of ['Jordan Sample Plaza', '1 Unrelated Way', '10 Main St', ...Object.values(ids)]) assert.ok(!text.includes(leak), `the result names "${leak}"`);
});

test('the request run as a unit of work loads deals/ with the rest of LOADS.forget and writes the blanked deals', async () => {
  const { dir, ids } = seed();
  const r = await forgetInFolder({ dir, id: 'acme-bank', by: BY, reason: 'Jordan Sample asked by email to be removed.', confirm: CONFIRM, now: NOW });
  assert.equal(r.counts.deals, 2);
  assert.equal(readDeal(dir, ids.byName).property.name, null);
  assert.equal(readDeal(dir, ids.byStreet).property.street, null);
  assert.equal(readDeal(dir, ids.clean).property.name, 'Marigold Test Plaza');
});

test('with no deals the request is unchanged: no deals count, and an unreadable deal never stops it', () => {
  const dir = makeDir();
  put(dir, 'accounts/acme-bank.json', account({ institutionKey: 'fdic:99999' }));
  put(dir, 'suppression.json', { entries: [] });
  const r = forgetPerson({ dir, id: 'acme-bank', by: BY, reason: 'asked', confirm: CONFIRM, now: NOW });
  assert.equal('deals' in r.counts, false);
  put(dir, 'deals/deal-ffffffffff.json', '{ not json');
  put(dir, 'deals/deal-eeeeeeeeee.json', { id: 'deal-eeeeeeeeee' });
  const r2 = forgetPerson({ dir, id: 'acme-bank', by: BY, reason: 'asked again', confirm: CONFIRM, name: 'Jordan Sample', now: NOW });
  assert.equal('deals' in r2.counts, false);
});
