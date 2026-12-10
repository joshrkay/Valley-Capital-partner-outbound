// The deal's ZIP code and county (src/dealfields.mjs, src/deals.mjs): two optional sourced fields under `property`, for the area facts (docs/area.md). Five
// digits only; a county is one of the six metros' counties and the deal's own metro's; row starts copy them only where the row says them truly.
// Invented properties only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { makeDir, put, account } from './kit.mjs';
import { createDeal, saveInputs, startFromRow, readDeal, applyPatch } from '../src/deals.mjs';
import { parseField, FIELD_BY_PATH, validateDeal, countyList, countyFips, countyName } from '../src/dealfields.mjs';
import { dealStartLoads, withUnitOfWork, snapshotFromDir, applyPlanToDir } from '../src/uow.mjs';
import { forgetPerson } from '../src/forget.mjs';
import { ASSUMPTIONS } from '../src/underwrite.mjs';

const BY = 'Pat Example';
const NOW = '2026-12-10T15:00:00.000Z';
const inUow = async (dir, prefixes, fn) => (await withUnitOfWork({ load: async (p) => snapshotFromDir(dir, p), flush: async (plan) => applyPlanToDir(plan, dir) }, prefixes, (root) => fn(root))).result;
const sourced = (value, source = 'broker') => ({ value, source, asOf: '2026-12-01' });
const ZIP = FIELD_BY_PATH['property.zip'], COUNTY = FIELD_BY_PATH['property.county'];

test('a ZIP is five digits only: ZIP+4 and anything else is refused with its own sentence; a county is one of the six metros\' counties', () => {
  assert.deepEqual(parseField(ZIP, ' 78701 '), { ok: true, value: '78701' });
  assert.deepEqual(parseField(ZIP, '02134'), { ok: true, value: '02134' }, 'a leading zero stays');
  assert.match(parseField(ZIP, '78701-1234').reason, /type the five digits only/);
  for (const bad of ['7870', '787011', 'abcde', '', '78 701']) assert.match(parseField(ZIP, bad).reason, /type the five digits, such as 78701/, bad);
  assert.deepEqual(parseField(COUNTY, '48453'), { ok: true, value: '48453' });
  for (const bad of ['Travis', '48999', '4845', '']) assert.equal(parseField(COUNTY, bad).ok, false, bad);
  assert.equal(countyList().length, 21, 'the six metros have 21 counties');
  assert.equal(countyName('48453'), 'Travis');
  assert.equal(countyFips('TX', 'TRAVIS COUNTY'), '48453');
  assert.equal(countyFips('TX', 'Denver'), null, 'a county in another state is never matched');
  assert.equal(countyFips('TX', 'Trav'), null);
  assert.equal(countyFips('TX', ''), null);
});

test('the key lists stay closed: ZIP and county are the only new property keys, and the record validates them', () => {
  const base = { property: { type: 'hospitality', metro: '12420', zip: sourced('78701'), county: sourced('48453') } };
  const { deal } = createDeal({ dir: makeDir(), by: BY, now: NOW, patch: { property: { type: 'hospitality', metro: '12420' }, sourced: { 'property.zip': sourced('78701'), 'property.county': sourced('48453') } } });
  assert.deepEqual([deal.property.zip.value, deal.property.county.value], ['78701', '48453']);
  assert.doesNotThrow(() => validateDeal(deal, { catalogue: ASSUMPTIONS }));
  assert.throws(() => validateDeal({ ...deal, property: { ...deal.property, owner: 'x' } }, { catalogue: ASSUMPTIONS }), /a field "owner"/);
  assert.throws(() => validateDeal({ ...deal, property: { ...deal.property, zip: sourced('7870') } }, { catalogue: ASSUMPTIONS }), /five-digit ZIP/);
  assert.throws(() => validateDeal({ ...deal, property: { ...deal.property, county: sourced('48999') } }, { catalogue: ASSUMPTIONS }), /six metros' counties/);
  assert.throws(() => validateDeal({ ...deal, property: { ...deal.property, county: sourced('08031') } }, { catalogue: ASSUMPTIONS }), /not in the metro chosen|deal's state is TX/);
  void base;
});

test('a metro change that strands the county is refused in plain words; clearing the county first works', () => {
  const dir = makeDir();
  const { id, deal } = createDeal({ dir, by: BY, now: NOW, patch: { property: { type: 'hospitality', metro: '12420' }, sourced: { 'property.county': sourced('48453') } } });
  assert.throws(() => saveInputs({ dir, id, by: BY, now: '2026-12-11T00:00:00.000Z', patch: { property: { metro: '19740' }, seen: deal.updatedAt } }), /^Error: County: the county is not in the metro chosen\. Change or clear the county first\.$/);
  assert.equal(readDeal(dir, id).property.metro, '12420', 'nothing was written');
  const next = applyPatch(deal, { property: { metro: '19740' }, sourced: { 'property.county': null } }, { by: BY, now: '2026-12-11T00:00:00.000Z' });
  assert.deepEqual([next.property.metro, next.property.county], ['19740', undefined]);
});

const COUNTY_ID = 'example-county:2026-777001';
const countyDir = (address = '4417 Quillon Way, Anytown, TX 78701-4321') => {
  const dir = makeDir();
  put(dir, 'loans/docs/example-county.json', { [COUNTY_ID]: { id: COUNTY_ID, sourceId: 'example-county', county: { fips: '48453', name: 'Example' }, state: 'TX', documentType: 'notice_of_trustee_sale', dates: { recorded: '2026-11-11' },
    parties: [], property: { address }, amounts: { unpaidBalance: { value: 8100000, unit: 'dollars', basis: 'document', asOf: '2026-10-31' } } } });
  return dir;
};
const CMBS_KEY = 'cmbs:1234567:7';
const cmbsDir = (prop = {}) => {
  const dir = makeDir();
  put(dir, 'sources/edgar/loans.json', { [CMBS_KEY]: { key: CMBS_KEY, period: '2026-10-31', balance: 5400000, properties: [{ name: 'Zephyr Test Hotel', city: 'Testville', state: 'TX', county: 'Travis', zip: '78701', metro: { cbsa: '12420', label: 'Austin' }, sector: 'hospitality', units: 120, yearBuilt: 1998, ...prop }] } });
  return dir;
};

test('row starts: a county notice copies the five-digit ZIP and the county FIPS; a CMBS loan copies them as the filing\'s; an SBA 504 loan copies neither', async () => {
  const c = countyDir();
  const rc = await inUow(c, dealStartLoads(COUNTY_ID), (root) => startFromRow({ dir: root, rowId: COUNTY_ID, by: BY, now: NOW }));
  const dc = readDeal(c, rc.id);
  assert.deepEqual([dc.property.zip.value, dc.property.zip.source, dc.property.zip.rowId], ['78701', 'public_record', COUNTY_ID], 'the four after the dash are dropped');
  assert.deepEqual([dc.property.county.value, dc.property.county.source, dc.property.county.rowId], ['48453', 'public_record', COUNTY_ID]);
  assert.doesNotThrow(() => validateDeal(dc, { catalogue: ASSUMPTIONS }));
  // No ZIP in the address: none is copied.
  const c2 = countyDir('4417 Quillon Way, Anytown, TX');
  const r2 = await inUow(c2, dealStartLoads(COUNTY_ID), (root) => startFromRow({ dir: root, rowId: COUNTY_ID, by: BY, now: NOW }));
  assert.equal(readDeal(c2, r2.id).property.zip, undefined);
  // CMBS.
  const m = cmbsDir();
  const rm = await inUow(m, dealStartLoads(CMBS_KEY), (root) => startFromRow({ dir: root, rowId: CMBS_KEY, by: BY, now: NOW }));
  const dm = readDeal(m, rm.id);
  assert.deepEqual([dm.property.zip.value, dm.property.zip.source, dm.property.zip.asOf], ['78701', 'cmbs_filing', '2026-10-31']);
  assert.deepEqual([dm.property.county.value, dm.property.county.source], ['48453', 'cmbs_filing']);
  assert.ok(rm.copied.includes('property.zip') && rm.copied.includes('property.county'));
  // A county name that is not exactly one of the metro's counties, or a ZIP that is not five digits: nothing is copied, nothing is guessed.
  for (const bad of [{ county: 'Trav' }, { county: 'Denver' }, { county: null }, { zip: '7870' }, { zip: null }]) {
    const dir = cmbsDir(bad);
    const r = await inUow(dir, dealStartLoads(CMBS_KEY), (root) => startFromRow({ dir: root, rowId: CMBS_KEY, by: BY, now: NOW }));
    const d = readDeal(dir, r.id);
    if ('county' in bad) assert.equal(d.property.county, undefined, JSON.stringify(bad));
    if ('zip' in bad) assert.equal(d.property.zip, undefined, JSON.stringify(bad));
  }
  // SBA 504: the file's ZIP can be the owner's mailing address, so neither is copied.
  const SBA_ID = 'sba504:0123456789abcdef0123';
  const s = makeDir();
  put(s, 'sba504/loans.json', { [SBA_ID]: { id: SBA_ID, sector: 'hospitality', metro: { cbsa: '19740', label: 'Denver' }, projectCounty: 'Denver', projectState: 'CO', site: { street: '9 Owner Mailing Lane', city: 'Anytown', state: 'CO', zip: '80000' }, firstMortgageDollars: 3200000, approvalDate: '2019-06-14' } });
  const rs = await inUow(s, dealStartLoads(SBA_ID), (root) => startFromRow({ dir: root, rowId: SBA_ID, by: BY, now: NOW }));
  const ds = readDeal(s, rs.id);
  assert.deepEqual([ds.property.zip, ds.property.county], [undefined, undefined]);
  assert.ok(rs.notCopied.some((x) => /ZIP code and the county are not copied/.test(x)));
});

test('a deletion request leaves the ZIP and the county: they are places, not names', () => {
  const dir = makeDir();
  put(dir, 'accounts/acme-bank.json', account({ institutionKey: 'fdic:99999' }));
  put(dir, 'suppression.json', { entries: [] });
  const { id } = createDeal({ dir, by: BY, now: NOW, patch: { property: { type: 'hospitality', metro: '12420', name: 'Jordan Sample Plaza' }, sourced: { 'property.zip': sourced('78701'), 'property.county': sourced('48453') } } });
  forgetPerson({ dir, id: 'acme-bank', by: BY, reason: 'Jordan Sample asked by email to be removed.', confirm: 'Acme Community Bank', now: new Date('2026-12-10T12:00:00Z') });
  const d = readDeal(dir, id);
  assert.equal(d.property.name, null);
  assert.deepEqual([d.property.zip.value, d.property.county.value], ['78701', '48453']);
  void join;
});

test('starting from a row over a deal file that is not a record is refused in the plain sentence and leaves the file exactly as it was; only "no file" creates', async () => {
  const { writeFileSync, readFileSync, mkdirSync } = await import('node:fs');
  const { newDealId, dealPath } = await import('../src/deals.mjs');
  const SENTENCE = "This deal's record could not be read. Nothing was changed.";
  const VALUES = { string: '"just text"', number: '42', zero: '0', false: 'false', true: 'true', null: 'null', array: '[1,2]', notJson: '{oops', emptyFile: '', otherRecord: JSON.stringify({ id: 'deal-ffffffffff' }), noId: '{}' };
  const rows = { cmbs: [CMBS_KEY, cmbsDir], county: [COUNTY_ID, countyDir] };
  for (const [kind, [rowId, mk]] of Object.entries(rows)) {
    for (const [name, text] of Object.entries(VALUES)) {
      const dir = mk();
      mkdirSync(join(dir, 'deals'), { recursive: true });
      const p = dealPath(dir, newDealId(rowId));
      writeFileSync(p, text);
      assert.throws(() => startFromRow({ dir, rowId, by: BY, now: NOW }), (e) => e.message === SENTENCE, `${kind} over ${name}`);
      assert.equal(readFileSync(p, 'utf8'), text, `${kind} over ${name}: the file is as it was`);
      // The same through a unit of work (a string body arrives as text there). A folder whose file is not even JSON cannot be loaded into one by the test's own
      // snapshot, and the platform's documents are JSON by construction, so those two are checked directly only.
      if (['notJson', 'emptyFile'].includes(name)) continue;
      await assert.rejects(inUow(dir, dealStartLoads(rowId), (root) => startFromRow({ dir: root, rowId, by: BY, now: NOW })), (e) => e.message === SENTENCE, `${kind} over ${name} in a unit of work`);
      assert.equal(readFileSync(p, 'utf8'), text);
    }
    // No file: it creates; the same row again says "existing" and writes nothing.
    const dir = mk();
    const r = startFromRow({ dir, rowId, by: BY, now: NOW });
    const bytes = readFileSync(dealPath(dir, r.id), 'utf8');
    assert.deepEqual([startFromRow({ dir, rowId, by: BY, now: NOW }).existing, readFileSync(dealPath(dir, r.id), 'utf8') === bytes], [true, true]);
  }
});
