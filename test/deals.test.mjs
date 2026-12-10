// Deals (src/deals.mjs): creating one, changing its inputs, reading what a person types, starting one from a stored row (a county notice, a CMBS
// loan, an SBA 504 loan), and saving runs. Every name, street and number is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { makeDir, put, account } from './kit.mjs';
import { forgetPerson } from '../src/forget.mjs';
import { readJson } from '../src/store.mjs';
import { LOADS, withUnitOfWork, snapshotFromDir, applyPlanToDir, dealStartLoads, dealLoads, dealShowLoads } from '../src/uow.mjs';
import { createDeal, saveInputs, saveRun, readDeal, readRuns, listDeals, startFromRow, parseForm, applyPatch, summaryOf, dealPath, runPath, newDealId, rowKind } from '../src/deals.mjs';
import { validateDeal, titleOf, FIELD_BY_PATH, parseField, parseOverride } from '../src/dealfields.mjs';
import { historyProblem } from '../src/dealstages.mjs';
import { ASSUMPTIONS, loadUnderwriting } from '../src/underwrite.mjs';
import { S, TODAY } from './deal-kit.mjs';

const NOW = '2026-12-10T15:00:00.000Z';
const BY = 'Pat Example';
const rules = loadUnderwriting();
const form = (o) => (k) => (Object.hasOwn(o, k) ? o[k] : null);

const COUNTY_ID = 'example-county:2026-777001';
const countyDir = () => {
  const dir = makeDir();
  put(dir, 'loans/docs/example-county.json', { [COUNTY_ID]: {
    id: COUNTY_ID, sourceId: 'example-county', county: { fips: '48453', name: 'Example' }, state: 'TX', documentType: 'notice_of_trustee_sale',
    dates: { recorded: '2026-11-11', sale: '2026-12-01' },
    parties: [{ role: 'beneficiary', name: 'Example Hill Country Bank, N.A.' }, { role: 'grantor', name: 'Zephyrine Holdings LLC' }, { role: 'borrower', name: 'Quillon Borrower LLC' }],
    property: { address: '4417 Quillon Way, Anytown, TX 78701', apn: '0000-00-0-00-005' },
    amounts: { originalPrincipal: { value: 8765432, unit: 'dollars', basis: 'document' }, unpaidBalance: { value: 8100000, unit: 'dollars', basis: 'document', asOf: '2026-10-31' } },
  } });
  put(dir, 'loans/parcels/example-county.json', { matches: { [COUNTY_ID]: { status: 'matched', kind: 'commercial', sector: 'multifamily', checkedAt: '2026-11-20T10:00:00.000Z', parcels: [{ units: 30, codes: [{ code: '2212', value: 4000000 }] }, { units: 18, codes: [{ code: '2212', value: 2500000.5 }] }] } } });
  return dir;
};
const CMBS_KEY = 'cmbs:1234567:7';
const cmbsDir = (over = {}) => {
  const dir = makeDir();
  put(dir, 'sources/edgar/loans.json', { [CMBS_KEY]: {
    key: CMBS_KEY, cik: '1234567', assetNumber: '7', trust: 'Example 2019-X1 Mortgage Trust', period: '2026-10-31', balance: 5400000, rate: 0.0525, maturity: '2027-05-01', postModificationMaturity: null,
    paymentStatus: { code: '3', label: '90 or more days delinquent' }, primaryServicer: 'Sample Servicer Co', originator: 'Sample Originator Bank', specialServicer: 'Sample Special Servicing LLC', paidOff: false,
    properties: [{ name: 'Zephyr Test Hotel', city: 'Testville', state: 'TX', county: 'Travis', zip: '78701', metro: { cbsa: '12420', label: 'Austin' }, sector: 'hospitality', type: { code: 'LO' }, units: 120, squareFeet: null, yearBuilt: 1999, occupancy: 0.71, dscr: 0.9, noi: 610000, valuation: 7500000, valuationDate: '2024-03-01' }],
    ...over,
  } });
  return dir;
};
const SBA_ID = 'sba504:0123456789abcdef0123';
const sbaDir = () => {
  const dir = makeDir();
  put(dir, 'sba504/loans.json', { [SBA_ID]: { id: SBA_ID, sector: 'hospitality', metro: { cbsa: '19740', label: 'Denver' }, projectCounty: 'Denver', projectState: 'CO', site: { street: '9 Owner Mailing Lane', city: 'Anytown', state: 'CO', zip: '80000' },
    franchise: { name: 'Example Inns' }, lender: { name: 'Example Bank', city: 'Anytown', state: 'CO' }, firstMortgageDollars: 3200000, debentureDollars: 1800000, approvalDate: '2019-06-14', status: 'EXEMPT' } });
  return dir;
};
// Runs fn inside a unit of work loaded with exactly `prefixes`: reading or writing anything else throws.
const inUow = async (dir, prefixes, fn) => (await withUnitOfWork({ load: async (p) => snapshotFromDir(dir, p), flush: async (plan) => applyPlanToDir(plan, dir) }, prefixes, (root) => fn(root))).result;

test('creating a deal: an id of the form deal-<10 hex>, a validated record at deals/<id>.json, who and when, no person field', () => {
  const dir = makeDir();
  const { id, deal } = createDeal({ dir, by: BY, now: NOW, patch: { property: { type: 'hospitality', name: 'Zephyr Test Hotel', street: '100 Example Street', city: 'Testville', metro: '12420' },
    sourced: { 'loan.balance': { value: 9000000, source: 'bank_tape', asOf: '2026-11-30' } }, interestOnly: false } });
  assert.match(id, /^deal-[0-9a-f]{10}$/);
  const stored = readJson(dealPath(dir, id));
  assert.deepEqual(stored, deal);
  assert.equal(stored.property.state, 'TX', 'the state follows the metro');
  assert.deepEqual([stored.createdBy, stored.createdAt, stored.runCount, stored.startedFrom], [BY, NOW, 0, null]);
  assert.deepEqual(stored.loan.balance, { value: 9000000, source: 'bank_tape', asOf: '2026-11-30', rowId: null });
  assert.equal(titleOf(stored), 'Zephyr Test Hotel, Testville');
  assert.doesNotThrow(() => validateDeal(stored));
  assert.throws(() => createDeal({ dir, by: '', patch: {} }), /Who made the change is required/);
  assert.throws(() => createDeal({ dir, by: BY, now: NOW, patch: { property: { name: 'Hotel a@b.test' } } }), /cannot contain an @/);
  assert.throws(() => createDeal({ dir, by: BY, now: NOW, patch: { sourced: { 'loan.owner': { value: 1, source: 'broker', asOf: TODAY } } } }), /not a field of a deal/);
  assert.throws(() => createDeal({ dir, by: BY, now: NOW, patch: { sourced: { 'loan.balance': { value: 1, source: 'rumour', asOf: TODAY } } } }), /where each number came from/);
  assert.equal(listDeals(dir).length, 1);
});

test('a deal elsewhere is allowed: with no metro the state is typed; a metro overrides it', () => {
  const dir = makeDir();
  const { deal } = createDeal({ dir, by: BY, now: NOW, patch: { property: { type: 'retail', state: 'fl' } } });
  assert.equal(deal.property.state, 'FL');
  assert.ok(!deal.property.metro);
  assert.throws(() => createDeal({ dir, by: BY, now: NOW, patch: { property: { state: 'Florida' } } }), /two-letter code/);
  const { deal: d2 } = createDeal({ dir, by: BY, now: NOW, patch: { property: { metro: '19740', state: 'TX' } } });
  assert.equal(d2.property.state, 'CO');
});

test('changing a number: a copied number a principal changes becomes their own estimate and remembers the row; unchanged stays as copied', () => {
  const dir = cmbsDir();
  const r = startFromRow({ dir, rowId: CMBS_KEY, by: BY, now: NOW });
  const d = readDeal(dir, r.id);
  assert.equal(d.loan.balance.rowId, CMBS_KEY);
  const same = applyPatch(d, { sourced: { 'loan.balance': { value: 5400000, source: 'cmbs_filing', asOf: '2026-10-31' } } }, { by: BY, now: NOW });
  assert.deepEqual(same.loan.balance, d.loan.balance);
  const changed = applyPatch(d, { sourced: { 'loan.balance': { value: 5300000, source: 'cmbs_filing', asOf: '2026-10-31' } } }, { by: BY, now: NOW });
  assert.deepEqual(changed.loan.balance, { value: 5300000, source: 'principal_estimate', asOf: '2026-12-10', rowId: null, copiedFrom: CMBS_KEY });
  const cleared = applyPatch(d, { sourced: { 'loan.balance': null } }, { by: BY, now: NOW });
  assert.equal(cleared.loan.balance, undefined);
});

test('overrides: the principal\'s estimate with who and when; the same value keeps its original who and when; blank removes it', () => {
  const dir = makeDir();
  const { id } = createDeal({ dir, by: BY, now: NOW, patch: { property: { type: 'retail' } } });
  saveInputs({ dir, id, by: BY, now: NOW, patch: { overrides: { capRate: 0.08 } } });
  assert.deepEqual(readDeal(dir, id).overrides.capRate, { value: 0.08, source: 'principal_estimate', by: BY, at: NOW });
  const later = '2026-12-11T09:00:00.000Z';
  assert.equal(saveInputs({ dir, id, by: 'Sam Example', now: later, patch: { overrides: { capRate: 0.08 } } }).changed, false);
  assert.equal(readDeal(dir, id).overrides.capRate.by, BY);
  saveInputs({ dir, id, by: 'Sam Example', now: later, patch: { overrides: { capRate: 0.085 } } });
  assert.deepEqual([readDeal(dir, id).overrides.capRate.by, readDeal(dir, id).overrides.capRate.at], ['Sam Example', later]);
  saveInputs({ dir, id, by: BY, now: later, patch: { overrides: { capRate: null } } });
  assert.deepEqual(readDeal(dir, id).overrides, {});
  assert.throws(() => saveInputs({ dir, id, by: BY, now: NOW, patch: { overrides: { madeUp: 1 } } }), /not an assumption/);
  assert.throws(() => saveInputs({ dir, id: 'deal-ffffffffff', by: BY, now: NOW, patch: {} }), /No such deal/);
});

test('the form: percentages as people write them, dollars with commas, shown back as stored; every refusal is a plain reason', () => {
  const dir = makeDir();
  const { deal } = createDeal({ dir, by: BY, now: NOW, patch: { property: { type: 'hospitality' } } });
  const { patch, errors } = parseForm(form({
    form: 'deal', type: 'hospitality', name: 'Zephyr Test Hotel', street: '100-120 Example Street, Suite 4', city: 'Testville', metro: '12420', interestOnly: 'on',
    'v:loan.balance': '9,000,000', 's:loan.balance': 'bank_tape', 'd:loan.balance': '2026-11-30',
    'v:loan.rate': '6.5', 's:loan.rate': 'bank_tape', 'd:loan.rate': '2026-11-30',
    'v:income.occupancy': '71.5%', 'v:property.size': '120', 'v:loan.paymentStatus': 'late_90_plus',
    'o:capRate': '9.75', 'o:fcStateMonths': '5', 'o:fcStateLegal': '45,000', 'o:refiMinDscr': '1.5', 'o:targetReturn': '',
  }), deal, { now: NOW });
  assert.deepEqual(errors, []);
  assert.equal(patch.sourced['loan.balance'].value, 9000000);
  assert.equal(patch.sourced['loan.rate'].value, 0.065);
  assert.equal(patch.sourced['income.occupancy'].value, 0.715);
  assert.equal(patch.sourced['income.occupancy'].source, 'principal_estimate', 'no source chosen: the principal\'s own estimate');
  assert.equal(patch.sourced['income.occupancy'].asOf, '2026-12-10');
  assert.deepEqual(patch.overrides, { capRate: 0.0975, fcStateMonths: 5, fcStateLegal: 45000, refiMinDscr: 1.5, targetReturn: null });
  assert.equal(patch.interestOnly, true);
  const saved = applyPatch(deal, patch, { by: BY, now: NOW });
  assert.equal(saved.property.street, '100-120 Example Street, Suite 4');
  // Refusals.
  const bad = parseForm(form({ 'v:loan.balance': '9M', 'v:loan.rate': '6,5', 'v:income.noi': 'a lot', 'v:loan.maturity': '12/31/2027', 'o:capRate': '150', 'o:fcStateMonths': '2.5', name: 'Pat <script>', 'd:loan.balance': 'x' }), deal, { now: NOW });
  assert.equal(bad.errors.length, 7);
  assert.ok(bad.errors.every((e) => /^[A-Z]/.test(e) && e.length > 20));
  assert.match(bad.errors.join(' | '), /Unpaid balance: type dollars such as 9,000,000/);
  assert.match(bad.errors.join(' | '), /Interest rate: type a percentage as people write it, such as 6.5/);
  // A blank number clears it; a field the form does not carry is left alone.
  const withBal = applyPatch(deal, { sourced: { 'loan.balance': { value: 5, source: 'broker', asOf: TODAY } } }, { by: BY, now: NOW });
  assert.deepEqual(parseForm(form({ 'v:loan.balance': '  ' }), withBal, { now: NOW }).patch.sourced, { 'loan.balance': null });
  assert.deepEqual(parseForm(form({}), withBal, { now: NOW }).patch, { property: {}, sourced: {}, overrides: {}, seen: null });
  // The unchecked box turns "interest only" off, only on the whole form.
  assert.equal(parseForm(form({ form: 'deal' }), withBal, { now: NOW }).patch.interestOnly, false);
  assert.ok(!('interestOnly' in parseForm(form({}), withBal, { now: NOW }).patch));
  for (const k of Object.keys(ASSUMPTIONS)) assert.equal(parseForm(form({ [`o:${k}`]: '' }), withBal, { now: NOW }).patch.overrides[k], null);
});

test('starting from a county notice: the property\'s address, the stated balance, the parcel record\'s type, units and assessor value; never a party\'s name', async () => {
  const dir = countyDir();
  const r = await inUow(dir, dealStartLoads(COUNTY_ID), (root) => startFromRow({ dir: root, rowId: COUNTY_ID, by: BY, now: NOW }));
  assert.equal(r.created, true);
  assert.equal(r.id, newDealId(COUNTY_ID));
  const d = readDeal(dir, r.id);
  assert.deepEqual(d.startedFrom, { kind: 'county', rowId: COUNTY_ID });
  assert.deepEqual([d.property.type, d.property.street, d.property.city, d.property.state, d.property.metro], ['multifamily', '4417 Quillon Way', 'Anytown', 'TX', '12420']);
  assert.deepEqual(d.loan.balance, { value: 8100000, source: 'public_record', asOf: '2026-10-31', rowId: COUNTY_ID });
  assert.deepEqual(d.property.size, { value: 48, source: 'public_record', asOf: '2026-11-20', rowId: COUNTY_ID });
  assert.deepEqual(d.income.assessorValue, { value: 6500000.5, source: 'public_record', asOf: '2026-11-20', rowId: COUNTY_ID });
  assert.equal(d.loan.rate, undefined);
  const text = JSON.stringify(d);
  for (const leak of ['Zephyrine', 'Quillon Borrower', 'Example Hill Country', 'party', 'borrower', 'grantor', '0000-00-0-00-005', '8765432']) assert.ok(!text.includes(leak), `the deal holds "${leak}"`);
  assert.ok(r.notCopied.some((x) => /No party's name is copied/.test(x)));
  // The same row again opens the same deal and changes nothing.
  const again = await inUow(dir, dealStartLoads(COUNTY_ID), (root) => startFromRow({ dir: root, rowId: COUNTY_ID, by: 'Sam Example', now: '2026-12-12T00:00:00.000Z' }));
  assert.deepEqual([again.id, again.existing, again.created], [r.id, true, false]);
  assert.equal(readDeal(dir, r.id).createdBy, BY);
  await assert.rejects(inUow(dir, dealStartLoads('example-county:nope'), (root) => startFromRow({ dir: root, rowId: 'example-county:nope', by: BY, now: NOW })), /not among the stored documents/);
});

test('a county notice with no confirmed property type leaves the type blank and says why', async () => {
  const dir = countyDir();
  put(dir, 'loans/parcels/example-county.json', { matches: {} });
  const r = await inUow(dir, dealStartLoads(COUNTY_ID), (root) => startFromRow({ dir: root, rowId: COUNTY_ID, by: BY, now: NOW }));
  assert.equal(readDeal(dir, r.id).property.type, undefined);
  assert.ok(r.notCopied.some((x) => /parcel record does not confirm/.test(x)));
});

test('starting from a CMBS loan: balance, rate, maturity, status, the property\'s name and size, income and valuation, each from the filing with its date and the loan\'s key', async () => {
  const dir = cmbsDir();
  const r = await inUow(dir, dealStartLoads(CMBS_KEY), (root) => startFromRow({ dir: root, rowId: CMBS_KEY, by: BY, now: NOW }));
  const d = readDeal(dir, r.id);
  assert.deepEqual([d.property.type, d.property.name, d.property.city, d.property.metro, d.property.state], ['hospitality', 'Zephyr Test Hotel', 'Testville', '12420', 'TX']);
  assert.deepEqual(d.property.size, { value: 120, source: 'cmbs_filing', asOf: '2026-10-31', rowId: CMBS_KEY });
  assert.deepEqual(d.loan.balance, { value: 5400000, source: 'cmbs_filing', asOf: '2026-10-31', rowId: CMBS_KEY });
  assert.equal(d.loan.rate.value, 0.0525);
  assert.equal(d.loan.maturity.value, '2027-05-01');
  assert.equal(d.loan.paymentStatus.value, 'late_90_plus');
  assert.deepEqual(d.income.cmbsValuation, { value: 7500000, source: 'cmbs_filing', asOf: '2024-03-01', rowId: CMBS_KEY });
  assert.equal(d.income.occupancy.value, 0.71);
  assert.equal(d.income.noi.value, 610000);
  assert.equal(d.property.street, undefined);
  const text = JSON.stringify(d);
  for (const leak of ['Sample Servicer', 'Sample Originator', 'Sample Special Servicing', 'Example 2019-X1']) assert.ok(!text.includes(leak), `the deal holds "${leak}"`);
  assert.ok(r.notCopied.some((x) => /may not be a full year/.test(x)));
  // A rate written as a percent in the filing (5.25) is read as 5.25 percent; one that cannot be a rate is not copied.
  const dir2 = cmbsDir({ rate: 5.25 });
  const r2 = startFromRow({ dir: dir2, rowId: CMBS_KEY, by: BY, now: NOW });
  assert.equal(readDeal(dir2, r2.id).loan.rate.value, 0.0525);
  const dir3 = cmbsDir({ rate: 77 });
  assert.equal(readDeal(dir3, startFromRow({ dir: dir3, rowId: CMBS_KEY, by: BY, now: NOW }).id).loan.rate, undefined);
  // A mixed-use property gives no type.
  const dir4 = cmbsDir(); const f = readJson(join(dir4, 'sources/edgar/loans.json')); f[CMBS_KEY].properties[0].sector = 'mixed (may include retail)'; put(dir4, 'sources/edgar/loans.json', f);
  assert.equal(readDeal(dir4, startFromRow({ dir: dir4, rowId: CMBS_KEY, by: BY, now: NOW }).id).property.type, undefined);
});

test('starting from an SBA 504 loan: the first mortgage as approved and the metro; the street is never copied, and the page is told the balance is not today\'s', async () => {
  const dir = sbaDir();
  const r = await inUow(dir, dealStartLoads(SBA_ID), (root) => startFromRow({ dir: root, rowId: SBA_ID, by: BY, now: NOW }));
  const d = readDeal(dir, r.id);
  assert.deepEqual([d.property.type, d.property.metro, d.property.state], ['hospitality', '19740', 'CO']);
  assert.deepEqual(d.loan.balance, { value: 3200000, source: 'sba_504', asOf: '2019-06-14', rowId: SBA_ID });
  assert.equal(d.property.street, undefined);
  assert.equal(d.property.city, undefined);
  const text = JSON.stringify(d);
  for (const leak of ['Owner Mailing', 'Example Inns', 'Example Bank', '1800000']) assert.ok(!text.includes(leak), `the deal holds "${leak}"`);
  assert.ok(r.notCopied.some((x) => /not today's balance/.test(x)));
  assert.ok(r.notCopied.some((x) => /street, the ZIP code and the county are not copied/.test(x)));
});

test('row ids: only the three kinds, and each start loads only its own document', () => {
  assert.deepEqual(['cmbs:1:2', 'sba504:abc', 'example-county:2026-1', 'nonsense', ''].map(rowKind), ['cmbs', 'sba504', 'county', null, null]);
  assert.deepEqual(dealStartLoads('cmbs:1:2'), ['deals/', 'sources/edgar/loans.json']);
  assert.deepEqual(dealStartLoads('sba504:abc'), ['deals/', 'sba504/loans.json']);
  assert.deepEqual(dealStartLoads('example-county:2026-1'), ['deals/', 'loans/docs/example-county.json', 'loans/parcels/example-county.json', 'loans/events.json']);
  assert.throws(() => dealStartLoads('nonsense'), /not a row id/);
  assert.throws(() => dealStartLoads('../etc:x'), /not a row id/);
  assert.throws(() => startFromRow({ dir: makeDir(), rowId: 'nonsense', by: BY, now: NOW }), /not a row id/);
  assert.deepEqual(dealLoads('deal-0a1b2c3d4e'), ['deals/deal-0a1b2c3d4e.json', 'deals/deal-0a1b2c3d4e/']);
  assert.deepEqual(dealShowLoads('deal-0a1b2c3d4e').slice(2), ['sources/edgar/loans.json']);
  assert.throws(() => dealLoads('deal-../x'), /not a deal id/);
});

test('saving a run: versions in order, earlier ones stay readable and unchanged, the list row carries the latest run, and a run holds none of the deal\'s text', async () => {
  const dir = makeDir();
  const { id } = createDeal({ dir, by: BY, now: NOW, patch: { property: { type: 'hospitality', name: 'Zephyr Test Hotel', street: '100 Example Street', city: 'Testville', metro: '12420' },
    sourced: { 'property.size': { value: 100, source: 'broker', asOf: '2026-11-01' }, 'loan.balance': { value: 9000000, source: 'bank_tape', asOf: '2026-11-30' }, 'loan.rate': { value: 0.065, source: 'bank_tape', asOf: '2026-11-30' }, 'income.noi': { value: 1200000, source: 'broker', asOf: '2026-11-01' } } } });
  const one = await inUow(dir, dealLoads(id), (root) => saveRun({ dir: root, id, by: BY, now: NOW, rules }));
  assert.deepEqual([one.n, one.provisional], [1, true]);
  const first = readJson(runPath(dir, id, 1));
  assert.deepEqual([first.dealId, first.n, first.ranOn, first.by, first.at], [id, 1, '2026-12-10', BY, NOW]);
  const text = JSON.stringify(first);
  for (const leak of ['Zephyr Test Hotel', '100 Example Street', 'Testville']) assert.ok(!text.includes(leak), `the run holds "${leak}"`);
  assert.ok(first.result.inputs.length && first.result.assumptions.length && first.result.exits.foreclose.highestBid > 0);
  // Change an input and an assumption; a second run is a new version.
  saveInputs({ dir, id, by: 'Sam Example', now: '2026-12-11T09:00:00.000Z', patch: { overrides: { capRate: 0.1 } } });
  const two = await inUow(dir, dealLoads(id), (root) => saveRun({ dir: root, id, by: 'Sam Example', now: '2026-12-11T10:00:00.000Z', rules }));
  assert.equal(two.n, 2);
  const runs = readRuns(dir, id);
  assert.deepEqual(runs.map((r) => [r.n, r.by]), [[1, BY], [2, 'Sam Example']]);
  assert.deepEqual(readJson(runPath(dir, id, 1)), first, 'the first run is untouched');
  assert.equal(runs[1].result.assumptions.find((a) => a.key === 'capRate').override.value, 0.1);
  assert.equal(runs[0].result.assumptions.find((a) => a.key === 'capRate').override, null);
  const deal = readDeal(dir, id);
  assert.equal(deal.runCount, 2);
  assert.deepEqual([deal.latest.n, deal.latest.ranOn, deal.latest.provisional], [2, '2026-12-11', true]);
  const bids = Object.values(runs[1].result.exits).filter((e) => e.ok).map((e) => e.highestBid);
  assert.deepEqual([deal.latest.bidLow, deal.latest.bidHigh], [Math.min(...bids), Math.max(...bids)]);
  // The list row: live base value and loan-to-value, the latest saved run's bids.
  const row = summaryOf(deal, { rules, now: '2026-12-11' });
  assert.deepEqual([row.type, row.metro, row.balance, row.baseValue, row.latest.n], ['hospitality', 'Austin', 9000000, 10000000, 2]);
  assert.equal(row.ltv, 0.9);
  // A run number that is taken is refused, and a deal that cannot be worked out at all is not saved.
  saveRun({ dir, id, by: BY, now: NOW, rules });
  saveRun({ dir, id, by: BY, now: NOW, rules });
  assert.equal(readDeal(dir, id).runCount, 4);
  put(dir, `deals/${id}/run-0005.json`, { stray: true });
  assert.throws(() => saveRun({ dir, id, by: BY, now: NOW, rules }), /already taken/);
  const empty = createDeal({ dir, by: BY, now: NOW, patch: {} }).id;
  assert.throws(() => saveRun({ dir, id: empty, by: BY, now: NOW, rules }), /Nothing to save: cannot be worked out: the property type/);
  assert.throws(() => saveRun({ dir, id, by: '', now: NOW, rules }), /Who saved the run is required/);
});

test('a unit of work with only dealLoads(id) can edit and save one deal, and cannot read another or anything else', async () => {
  const dir = makeDir();
  put(dir, 'accounts/acme-bank.json', { id: 'acme-bank' });
  const a = createDeal({ dir, by: BY, now: NOW, patch: { property: { type: 'retail' } } }).id;
  const b = createDeal({ dir, by: BY, now: NOW, patch: { property: { type: 'retail' } } }).id;
  await inUow(dir, dealLoads(a), (root) => saveInputs({ dir: root, id: a, by: BY, now: NOW, patch: { property: { city: 'Testville' } } }));
  assert.equal(readDeal(dir, a).property.city, 'Testville');
  await assert.rejects(inUow(dir, dealLoads(a), (root) => readDeal(root, b)), /was not loaded/);
  await assert.rejects(inUow(dir, dealLoads(a), (root) => readJson(join(root, 'accounts/acme-bank.json'), null)), /was not loaded/);
});

test('every deal field named in the record is a number with a source, an enumeration, or one of four short property fields: nothing else can be stored', () => {
  const dir = makeDir();
  const { deal } = createDeal({ dir, by: BY, now: NOW, patch: { property: { type: 'retail', name: 'Marigold Test Plaza', street: '300 Invented Road', city: 'Sampleton', metro: '38060' } } });
  assert.deepEqual(Object.keys(deal.property).sort(), ['city', 'metro', 'name', 'state', 'street', 'type']);
  for (const extra of [['property', 'owner'], ['loan', 'borrower'], ['loan', 'guarantor'], ['income', 'tenants']]) {
    const d = structuredClone(deal); d[extra[0]] = { ...d[extra[0]], [extra[1]]: 'x' };
    assert.throws(() => validateDeal(d), new RegExp(`"${extra[1]}"`));
  }
  assert.throws(() => validateDeal({ ...deal, notes: 'free text' }), /"notes"/);
  assert.throws(() => validateDeal({ ...deal, comment: 'x' }), /"comment"/);
  void S;
});

// ---- An unchanged save changes nothing ---------------------------------------------------------------------------------------------------
import { formDefaults, STALE_WORDS, nextStamp } from '../src/deals.mjs';

const unchangedSave = (dir, id, edits = {}) => {
  const deal = readDeal(dir, id);
  const f = { ...formDefaults(deal), ...edits };
  const { patch, errors } = parseForm((k) => (Object.hasOwn(f, k) ? f[k] : null), deal, { now: NOW });
  assert.deepEqual(errors, []);
  return { out: saveInputs({ dir, id, patch, by: 'Sam Example', now: '2026-12-12T00:00:00.000Z' }), before: deal, after: readDeal(dir, id) };
};

test('pressing Save inputs with nothing changed changes nothing, for a deal started from each kind of row, with awkward decimals', () => {
  const awkward = cmbsDir();
  const f = readJson(join(awkward, 'sources/edgar/loans.json'));
  Object.assign(f[CMBS_KEY], { rate: 0.05123457, balance: 5400000.55 });
  Object.assign(f[CMBS_KEY].properties[0], { occupancy: 0.876543, noi: 610000.55, valuation: 7500000.5 });
  put(awkward, 'sources/edgar/loans.json', f);
  const county = countyDir();
  const pf = readJson(join(county, 'loans/parcels/example-county.json'));
  pf.matches[COUNTY_ID].parcels[0].codes[0].value = 4000000.25;
  put(county, 'loans/parcels/example-county.json', pf);
  for (const [name, dir, row] of [['CMBS', awkward, CMBS_KEY], ['county', county, COUNTY_ID], ['SBA 504', sbaDir(), SBA_ID]]) {
    const { id } = startFromRow({ dir, rowId: row, by: BY, now: NOW });
    const { out, before, after } = unchangedSave(dir, id);
    assert.equal(out.changed, false, name);
    assert.deepEqual(after, before, `${name}: every value, source, asOf, rowId and copiedFrom exactly as stored`);
    assert.ok(Object.values(after.loan).some((v) => v?.rowId === row) || Object.values(after.property).some((v) => v?.rowId === row), `${name}: the row id is still there`);
  }
  const d = readDeal(awkward, newDealId(CMBS_KEY));
  assert.equal(d.loan.rate.value, 0.05123457, 'a rate the box shows as 5.1235 is kept at the stored eight decimals');
  assert.equal(d.income.occupancy.value, 0.876543);
  // A deal made by hand, with overrides and interest only, is the same.
  const dir = makeDir();
  const { id } = createDeal({ dir, by: BY, now: NOW, patch: { property: { type: 'retail', state: 'fl', name: 'Marigold Test Plaza' }, overrides: { capRate: 0.0875, fcStateMonths: 9, fcStateLegal: 70000.5 }, interestOnly: true,
    sourced: { 'loan.rate': { value: 0.0612345, source: 'bank_tape', asOf: '2026-12-01' }, 'loan.paymentStatus': { value: 'late_30', source: 'bank_tape', asOf: '2026-12-01' } } } });
  const r = unchangedSave(dir, id);
  assert.equal(r.out.changed, false);
  assert.deepEqual(r.after, r.before);
  // Changing one box changes only that one: the others keep their rows.
  const row = readDeal(awkward, newDealId(CMBS_KEY));
  const c = unchangedSave(awkward, row.id, { 'v:loan.balance': '5,300,000' });
  assert.equal(c.out.changed, true);
  assert.deepEqual(c.after.loan.balance, { value: 5300000, source: 'principal_estimate', asOf: '2026-12-12', rowId: null, copiedFrom: CMBS_KEY });
  assert.deepEqual(c.after.loan.rate, c.before.loan.rate);
  assert.deepEqual(c.after.income.cmbsValuation, c.before.income.cmbsValuation);
});

test('a save from an out-of-date page is refused whole: the first save is kept, the second is refused in one plain sentence, and a fresh page works', () => {
  const dir = makeDir();
  const { id } = createDeal({ dir, by: 'A', now: '2026-12-10T10:00:00.000Z', patch: { property: { type: 'hospitality', metro: '12420' },
    sourced: { 'income.noi': { value: 1000000, source: 'broker', asOf: '2026-11-01' }, 'loan.rate': { value: 0.065, source: 'bank_tape', asOf: '2026-11-01' } } } });
  const pageA = formDefaults(readDeal(dir, id)), pageB = formDefaults(readDeal(dir, id));   // both principals load the page
  const submit = (page, edits, by, at) => { const f = { ...page, ...edits }; const deal = readDeal(dir, id); const { patch, errors } = parseForm((k) => (Object.hasOwn(f, k) ? f[k] : null), deal, { now: at }); assert.deepEqual(errors, []); return saveInputs({ dir, id, patch, by, now: at }); };
  assert.equal(submit(pageA, { 'v:income.noi': '1,400,000' }, 'A', '2026-12-10T11:00:00.000Z').changed, true);
  assert.throws(() => submit(pageB, { 'v:loan.rate': '7' }, 'B', '2026-12-10T11:05:00.000Z'), (e) => e.message === 'Someone changed this deal while you were looking. Reload and try again.' && e.message === STALE_WORDS);
  assert.throws(() => submit(pageB, { 'o:capRate': '9' }, 'B', '2026-12-10T11:06:00.000Z'), /Someone changed this deal while you were looking/, 'an override is refused the same way');
  const end = readDeal(dir, id);
  assert.deepEqual([end.income.noi.value, end.loan.rate.value, end.overrides.capRate, end.updatedBy], [1400000, 0.065, undefined, 'A']);
  // B reloads and saves.
  assert.equal(submit(formDefaults(readDeal(dir, id)), { 'v:loan.rate': '7' }, 'B', '2026-12-10T11:10:00.000Z').changed, true);
  assert.equal(readDeal(dir, id).loan.rate.value, 0.07);
  assert.equal(readDeal(dir, id).income.noi.value, 1400000, 'and A\'s change is still there');
  // A form with no updatedAt at all is refused too.
  const f = { ...formDefaults(readDeal(dir, id)) }; delete f.seen;
  assert.throws(() => { const deal = readDeal(dir, id); const { patch } = parseForm((k) => (Object.hasOwn(f, k) ? f[k] : null), deal, { now: NOW }); saveInputs({ dir, id, patch, by: 'B', now: NOW }); }, /Someone changed this deal/);
});

test('a decimal typed into a percentage box is refused with how to type it; the same box with 15 is accepted', () => {
  const dir = makeDir();
  const { id } = createDeal({ dir, by: BY, now: NOW, patch: { property: { type: 'hospitality' } } });
  const deal = readDeal(dir, id);
  const bad = parseForm(form({ 'o:targetReturn': '0.15', 'o:refiMaxLtv': '0.65', 'o:capRate': '0.095', 'v:loan.rate': '0.065', 'o:dpoCostPct': '0.5' }), deal, { now: NOW });
  assert.equal(bad.errors.length, 4);
  assert.match(bad.errors.join(' '), /Target annual return \(unlevered\): 0\.15 percent is below 1 percent.* Type 15 for 15 percent\./);
  assert.match(bad.errors.join(' '), /Interest rate: 0\.065 percent is below 1 percent.* Type 6\.5 for 6\.5 percent\./);
  assert.equal(bad.patch.overrides.dpoCostPct, 0.005, 'a cost percentage under 1 is real and is accepted');
  const good = parseForm(form({ 'o:targetReturn': '15', 'o:refiMaxLtv': '65', 'v:loan.rate': '6.5' }), deal, { now: NOW });
  assert.deepEqual(good.errors, []);
  assert.deepEqual([good.patch.overrides.targetReturn, good.patch.overrides.refiMaxLtv, good.patch.sourced['loan.rate'].value], [0.15, 0.65, 0.065]);
});

test('the latest run in the list holds only real bids: a bid at or below zero is left out, and with none the list says so', () => {
  const dir = makeDir();
  const sourced = { 'property.size': { value: 100, source: 'broker', asOf: '2026-11-01' }, 'loan.balance': { value: 9000000, source: 'bank_tape', asOf: '2026-11-01' }, 'loan.rate': { value: 0.065, source: 'bank_tape', asOf: '2026-11-01' }, 'income.noi': { value: 1200000, source: 'broker', asOf: '2026-11-01' } };
  const mk = (overrides) => createDeal({ dir, by: BY, now: NOW, patch: { property: { type: 'hospitality', metro: '12420' }, sourced, overrides } }).id;
  const one = mk({ fcStateLegal: 8500000 });   // the foreclosure exit is worth less than nothing at the target return
  const r1 = saveRun({ dir, id: one, by: BY, now: NOW, rules });
  const run1 = readRuns(dir, one)[0].result;
  assert.equal(run1.exits.foreclose.noBidMeetsTarget, true);
  const l1 = readDeal(dir, one).latest;
  assert.deepEqual([l1.bidLow, l1.bidHigh], [Math.min(run1.exits.dpo.highestBid, run1.exits.modify.highestBid), Math.max(run1.exits.dpo.highestBid, run1.exits.modify.highestBid)]);
  assert.ok(l1.bidLow > 0);
  assert.equal(l1.at, readDeal(dir, one).updatedAt, 'latest.at is the deal\'s own updatedAt after the run: the run is current while they are equal');
  assert.equal(r1.n, 1);
  const two = mk({ fcStateLegal: 50000000, dpoFixedCost: 50000000, modFixedCost: 50000000 });
  saveRun({ dir, id: two, by: BY, now: NOW, rules });
  const l2 = readDeal(dir, two).latest;
  assert.deepEqual([l2.bidLow, l2.bidHigh], [null, null]);
  assert.deepEqual(Object.keys(l2).sort(), ['at', 'bidHigh', 'bidLow', 'exitsWorked', 'n', 'provisional', 'ranOn']);
  assert.doesNotThrow(() => validateDeal(readDeal(dir, two)));
});

test('the record closes startedFrom and latest like every other level', () => {
  const dir = cmbsDir();
  const { id } = startFromRow({ dir, rowId: CMBS_KEY, by: BY, now: NOW });
  const d = readDeal(dir, id);
  assert.doesNotThrow(() => validateDeal(d));
  assert.throws(() => validateDeal({ ...d, startedFrom: { ...d.startedFrom, party: 'x' } }), /startedFrom has a field "party"/);
  assert.throws(() => validateDeal({ ...d, startedFrom: { kind: 'rumour', rowId: 'x:1' } }), /unknown kind of row/);
  assert.throws(() => validateDeal({ ...d, startedFrom: { kind: 'cmbs', rowId: 'has spaces' } }), /row id that is not valid/);
  const latest = { n: 1, ranOn: '2026-12-10', at: NOW, provisional: true, exitsWorked: 3, bidLow: 5, bidHigh: 6 };
  assert.doesNotThrow(() => validateDeal({ ...d, latest }));
  assert.throws(() => validateDeal({ ...d, latest: { ...latest, owner: 'x' } }), /latest has a field "owner"/);
  assert.throws(() => validateDeal({ ...d, latest: { ...latest, bidLow: -5 } }), /bid above zero or empty/);
  assert.throws(() => validateDeal({ ...d, latest: { ...latest, provisional: 'yes' } }), /whether the run was provisional/);
  assert.throws(() => validateDeal({ ...d, latest: { ...latest, at: 'noon' } }), /no valid save time/);
  assert.throws(() => validateDeal({ ...d, latest: { ...latest, n: 0 } }), /no run number/);
});

test('the deal\'s updatedAt changes on every write, even two in one millisecond, so a stale page can always be told', () => {
  assert.equal(nextStamp('2026-12-10T10:00:00.000Z', '2026-12-10T10:00:00.000Z'), '2026-12-10T10:00:00.001Z');
  assert.equal(nextStamp('2026-12-10T10:00:00.000Z', '2026-12-10T09:59:59.000Z'), '2026-12-10T10:00:00.001Z', 'a clock set back');
  assert.equal(nextStamp('2026-12-10T10:00:00.000Z', '2026-12-10T10:00:00.002Z'), '2026-12-10T10:00:00.002Z');
  const dir = makeDir();
  const { id } = createDeal({ dir, by: BY, now: NOW, patch: { property: { type: 'retail' } } });
  const stamps = new Set([readDeal(dir, id).updatedAt]);
  for (const city of ['Aton', 'Beton', 'Ceton']) { saveInputs({ dir, id, by: BY, now: NOW, patch: { property: { city } } }); stamps.add(readDeal(dir, id).updatedAt); }
  assert.equal(stamps.size, 4);
});

test('a run where no way out could be worked out is saved as a true record, and says how many exits were worked out: none', () => {
  const dir = makeDir();
  const { id } = createDeal({ dir, by: BY, now: NOW, patch: { property: { type: 'hospitality', metro: '12420' } } });
  const r = saveRun({ dir, id, by: BY, now: NOW, rules });
  assert.equal(r.n, 1);
  const run = readRuns(dir, id)[0].result;
  assert.equal(run.exitsWorked, 0);
  assert.ok(Object.values(run.exits).every((e) => e.ok === false));
  const l = readDeal(dir, id).latest;
  assert.deepEqual([l.exitsWorked, l.bidLow, l.bidHigh], [0, null, null]);
  // A deal that can be worked out says three; one with a negative exit still counts it as worked out.
  const full = createDeal({ dir, by: BY, now: NOW, patch: { property: { type: 'hospitality', metro: '12420' }, overrides: { fcStateLegal: 8500000 },
    sourced: { 'property.size': { value: 100, source: 'broker', asOf: '2026-11-01' }, 'loan.balance': { value: 9000000, source: 'bank_tape', asOf: '2026-11-01' }, 'loan.rate': { value: 0.065, source: 'bank_tape', asOf: '2026-11-01' }, 'income.noi': { value: 1200000, source: 'broker', asOf: '2026-11-01' } } } }).id;
  saveRun({ dir, id: full, by: BY, now: NOW, rules });
  assert.equal(readDeal(dir, full).latest.exitsWorked, 3);
  assert.throws(() => validateDeal({ ...readDeal(dir, full), latest: { ...readDeal(dir, full).latest, exitsWorked: 4 } }), /how many ways out/);
});

test('a rate below 1 percent that the field could not take at 100 times as much gets no hint, only the plain refusal', () => {
  const rate = FIELD_BY_PATH['loan.rate'];
  assert.equal(parseField(rate, '0.5').reason, 'Interest rate: a rate below 1 percent is not accepted in this field.');
  assert.equal(parseField(rate, '0.065').reason, 'Interest rate: 0.065 percent is below 1 percent, which is almost always a decimal typed by mistake. Type 6.5 for 6.5 percent.');
  assert.equal(parseField(rate, '0.25').reason, 'Interest rate: 0.25 percent is below 1 percent, which is almost always a decimal typed by mistake. Type 25 for 25 percent.', '25 percent is the field\'s own highest');
  assert.match(parseField(rate, '0.2501').reason, /^Interest rate: a rate below 1 percent is not accepted in this field\.$/);
  assert.equal(parseField(rate, '0').reason, 'Interest rate: a rate below 1 percent is not accepted in this field.');
  // An assumption's own maximum is 100 percent, so its hint stays up to 1.
  assert.match(parseOverride('percent', '0.9', 'Target', { minPct: 0.01 }).reason, /Type 90 for 90 percent\.$/);
});

test('a copied number whose source is changed by hand is no longer the row\'s: the row id is cleared and kept as copiedFrom', () => {
  const dir = cmbsDir();
  const { id } = startFromRow({ dir, rowId: CMBS_KEY, by: BY, now: NOW });
  const before = readDeal(dir, id);
  assert.equal(before.loan.balance.rowId, CMBS_KEY);
  const c = unchangedSave(dir, id, { 's:loan.balance': 'broker' });
  assert.equal(c.out.changed, true);
  assert.deepEqual(c.after.loan.balance, { value: 5400000, source: 'broker', asOf: '2026-10-31', rowId: null, copiedFrom: CMBS_KEY });
  assert.deepEqual(c.after.loan.rate, before.loan.rate, 'the other numbers are untouched');
  // Changing only the date keeps the row (same source, same value); a second hand change keeps the first row's id as copiedFrom.
  const d = unchangedSave(dir, id, { 'd:loan.rate': '2026-11-15' });
  assert.deepEqual(d.after.loan.rate, { ...before.loan.rate, asOf: '2026-11-15' });
  const e = unchangedSave(dir, id, { 's:loan.balance': 'bank_tape' });
  assert.deepEqual(e.after.loan.balance, { value: 5400000, source: 'bank_tape', asOf: '2026-10-31', rowId: null, copiedFrom: CMBS_KEY });
});

// ---- Who holds the loan, and the grade frozen into a run (U2a) ------------------------------------------------------------------------------------------
import { HOLDER_KINDS, holderKindOf } from '../src/dealfields.mjs';

test('who holds the loan is a closed choice: a bank, a securitised trust or someone else; a CMBS start is a trust; none stored is derived from where the deal began', () => {
  assert.deepEqual(Object.keys(HOLDER_KINDS), ['bank', 'trust', 'other']);
  const dir = cmbsDir();
  const { id } = startFromRow({ dir, rowId: CMBS_KEY, by: BY, now: NOW });
  assert.equal(readDeal(dir, id).loan.holderKind, 'trust');
  const cdir = countyDir();
  const c = startFromRow({ dir: cdir, rowId: COUNTY_ID, by: BY, now: NOW });
  assert.equal(readDeal(cdir, c.id).loan.holderKind, undefined, 'a county start is not assumed to be a trust');
  assert.equal(holderKindOf({ loan: {}, startedFrom: { kind: 'cmbs' } }), 'trust');
  assert.equal(holderKindOf({ loan: {}, startedFrom: { kind: 'county' } }), null);
  assert.equal(holderKindOf({ loan: { holderKind: 'bank' }, startedFrom: { kind: 'cmbs' } }), 'bank');
  assert.equal(holderKindOf({ loan: {}, startedFrom: null }), null);
  const d = readDeal(dir, id);
  assert.throws(() => validateDeal({ ...d, loan: { ...d.loan, holderKind: 'servicer' } }), /not a bank, a securitised trust or someone else/);
  assert.throws(() => applyPatch(d, { holderKind: 'servicer' }, { by: BY, now: NOW }), /a bank, a securitised trust or someone else/);
  assert.equal(parseForm(form({ holderKind: 'bank' }), d, { now: NOW }).patch.holderKind, 'bank');
  assert.equal(parseForm(form({ holderKind: '' }), d, { now: NOW }).patch.holderKind, null);
  assert.match(parseForm(form({ holderKind: 'servicer' }), d, { now: NOW }).errors.join(' '), /Who holds the loan: choose a bank/);
  assert.ok(!('holderKind' in parseForm(form({}), d, { now: NOW }).patch), 'a form without the field leaves it alone');
});

test('who holds the loan follows the unchanged-save and stale-page rules: an unchanged form changes nothing, a change is one write, an old page is refused', () => {
  const dir = cmbsDir();
  const { id } = startFromRow({ dir, rowId: CMBS_KEY, by: BY, now: NOW });
  const same = unchangedSave(dir, id);
  assert.equal(same.out.changed, false);
  assert.deepEqual(same.after, same.before);
  const stale = formDefaults(readDeal(dir, id));
  assert.equal(stale.holderKind, 'trust');
  const one = unchangedSave(dir, id, { holderKind: 'bank' });
  assert.equal(one.out.changed, true);
  assert.deepEqual([one.after.loan.holderKind, one.after.updatedAt > one.before.updatedAt], ['bank', true]);
  // Back to "not stated" removes the key, and an unchanged save after that changes nothing again.
  const none = unchangedSave(dir, id, { holderKind: '' });
  assert.equal('holderKind' in none.after.loan, false);
  assert.equal(unchangedSave(dir, id).out.changed, false);
  // A page drawn before is refused.
  const f = { ...stale, holderKind: 'other' };
  const { patch } = parseForm((k) => (Object.hasOwn(f, k) ? f[k] : null), readDeal(dir, id), { now: NOW });
  assert.throws(() => saveInputs({ dir, id, patch, by: BY, now: '2026-12-13T00:00:00.000Z' }), (e) => e.message === STALE_WORDS);
  assert.equal(readDeal(dir, id).loan.holderKind, undefined);
});

test('a saved run freezes the place and position grade with the rule file\'s hash: no name, street or city in it, the holder is marked live, and the deal holds no grade', () => {
  const dir = makeDir();
  const sourced = { 'property.size': { value: 100, source: 'broker', asOf: '2026-11-01' }, 'property.yearBuilt': { value: 1998, source: 'public_record', asOf: '2026-11-01' }, 'loan.balance': { value: 9000000, source: 'bank_tape', asOf: '2026-11-01' }, 'loan.rate': { value: 0.065, source: 'bank_tape', asOf: '2026-11-01' },
    'income.noi': { value: 1200000, source: 'broker', asOf: '2026-11-01' }, 'income.occupancy': { value: 0.68, source: 'broker', asOf: '2026-11-01' }, 'loan.fdicCert': { value: '71829', source: 'principal_estimate', asOf: '2026-11-01' } };
  const { id } = createDeal({ dir, by: BY, now: NOW, patch: { property: { type: 'hospitality', name: 'Zephyr Test Hotel', street: '100 Example Street', city: 'Testville', metro: '12420' }, sourced, holderKind: 'bank' } });
  const loans = { 'cmbs:1:1': { key: 'cmbs:1:1', properties: [1, 2, 3, 4, 5].map((n) => ({ sector: 'hospitality', metro: { cbsa: '12420', label: 'Austin' }, units: 100, noi: 1000000, valuation: 10000000, valuationDate: '2026-03-01', occupancy: 0.7 + n / 100, dscr: 1.2 })) } };
  saveRun({ dir, id, by: BY, now: NOW, rules, loans });
  const run = readRuns(dir, id)[0];
  assert.equal(run.grade.rulesHash, readJson(join(dir, 'deals', id, 'run-0001.json')).grade.rulesHash);
  assert.match(run.grade.rulesHash, /^[0-9a-f]{16}$/);
  assert.equal(run.grade.holder, 'live');
  assert.equal(run.grade.provisional, true);
  assert.equal(run.grade.place.status, 'ok');
  const mo = run.grade.place.components.find((c) => c.id === 'marketOccupancy');
  assert.equal(mo.status, 'scored', 'the comparables the unit of work loaded were read');
  assert.ok(Math.abs(mo.value - 0.73) < 1e-9);
  assert.ok(run.grade.position.points > 0);
  const text = JSON.stringify(run.grade);
  for (const leak of ['Zephyr Test Hotel', '100 Example Street', 'Testville', 'Zephyr', 'Example Street', '71829', 'fdic']) assert.ok(!text.includes(leak), `the frozen grade holds "${leak}"`);
  // Without the loans the comparables are missing, and the grade says so.
  const dir2 = makeDir();
  const two = createDeal({ dir: dir2, by: BY, now: NOW, patch: { property: { type: 'hospitality', metro: '12420' }, sourced } }).id;
  saveRun({ dir: dir2, id: two, by: BY, now: NOW, rules });
  assert.equal(readRuns(dir2, two)[0].grade.place.components.find((c) => c.id === 'marketOccupancy').status, 'missing');
  // The grade is stored nowhere on the deal: no key of the record names it.
  assert.doesNotMatch(JSON.stringify(readDeal(dir, id)), /"grade"|"band"|"parts"|strong|fair|weak/);
});

// ---- Fix round 1 ---------------------------------------------------------------------------------------------------------------------------------------------
import { loadGradeInputs } from '../src/dealgrade.mjs';
import { GRADE_UNAVAILABLE_MARKER } from '../src/deals.mjs';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { underwrite } from '../src/underwrite.mjs';
import { tmpdir } from 'node:os';

const gradedDeal = (dir) => createDeal({ dir, by: BY, now: NOW, patch: { property: { type: 'hospitality', metro: '12420', name: 'Zephyr Test Hotel', street: '100 Example Street', city: 'Testville' },
  sourced: { 'property.size': { value: 100, source: 'broker', asOf: '2026-11-01' }, 'loan.balance': { value: 9000000, source: 'bank_tape', asOf: '2026-11-01' }, 'loan.rate': { value: 0.065, source: 'bank_tape', asOf: '2026-11-01' }, 'income.noi': { value: 1200000, source: 'broker', asOf: '2026-11-01' } } } }).id;

test('a certificate is a number: typed with a leading zero it is stored without it, and an unchanged save changes nothing', () => {
  const cert = FIELD_BY_PATH['loan.fdicCert'];
  assert.equal(parseField(cert, '012345').value, '12345');
  assert.equal(parseField(cert, '12345').value, '12345');
  assert.equal(parseField(cert, '0').ok, false);
  assert.equal(parseField(cert, '1234567').ok, false);
  assert.equal(parseField(cert, '00099').value, '99');
  const dir = makeDir();
  const { id } = createDeal({ dir, by: BY, now: NOW, patch: { property: { type: 'retail' }, sourced: { 'loan.fdicCert': { value: parseField(cert, '012345').value, source: 'principal_estimate', asOf: '2026-12-01' } } } });
  assert.equal(readDeal(dir, id).loan.fdicCert.value, '12345');
  assert.equal(parseForm(form({ 'v:loan.fdicCert': '012345' }), readDeal(dir, id), { now: NOW }).patch.sourced['loan.fdicCert'].value, '12345');
});

test('the list\'s summary can be built from a result already worked out, and gives the same answer', () => {
  const dir = makeDir();
  const id = gradedDeal(dir);
  const deal = readDeal(dir, id);
  const result = underwrite({ deal, rules, now: '2026-12-10' });
  assert.deepEqual(summaryOf(deal, { rules, now: '2026-12-10', result }), summaryOf(deal, { rules, now: '2026-12-10' }));
  const poisoned = { ...result, values: { baseValue: { ok: true, base: 123 } }, position: { ltv: { ok: true, ltv: 0.5 } } };
  assert.deepEqual([summaryOf(deal, { rules, now: '2026-12-10', result: poisoned }).baseValue, summaryOf(deal, { rules, now: '2026-12-10', result: poisoned }).ltv], [123, 0.5], 'the given result is the one used');
});

test('if the grade rules cannot be read or are not valid, a run is still saved: the calculator is unaffected, no frozen grade, and a short marker with no detail', () => {
  const dir = makeDir();
  const id = gradedDeal(dir);
  const broken = mkdtempSync(join(tmpdir(), 'grade-rules-'));
  writeFileSync(join(broken, 'dealgrade.json'), '{ "secret-looking": "SHOULD NOT APPEAR", ');
  for (const [name, loader] of [['not valid JSON', () => loadGradeInputs(broken)], ['a loader that throws', () => { throw new Error('boom with file contents SHOULD NOT APPEAR'); }]]) {
    const r = saveRun({ dir, id, by: BY, now: NOW, rules, loadGrade: loader });
    const run = readRuns(dir, id).at(-1);
    assert.equal(r.n, run.n, name);
    assert.equal(run.grade, undefined, name);
    assert.equal(run.gradeUnavailable, GRADE_UNAVAILABLE_MARKER);
    assert.doesNotMatch(JSON.stringify(run), /SHOULD NOT APPEAR|secret-looking/, 'no detail of the file or the error');
    assert.deepEqual(run.result, underwrite({ deal: readDeal(dir, id), rules, now: '2026-12-10' }), 'the calculator\'s own output is the same');
  }
  // A rule file that parses but fails validation is the same.
  const invalid = mkdtempSync(join(tmpdir(), 'grade-rules-'));
  const text = JSON.parse(readFileSync(new URL('../dealgrade.json', import.meta.url), 'utf8')); text.place.components.occupancy.weight = 99;
  writeFileSync(join(invalid, 'dealgrade.json'), JSON.stringify(text));
  saveRun({ dir, id, by: BY, now: NOW, rules, loadGrade: () => loadGradeInputs(invalid) });
  assert.equal(readRuns(dir, id).at(-1).gradeUnavailable, GRADE_UNAVAILABLE_MARKER);
  assert.equal(readDeal(dir, id).latest.exitsWorked, 3, 'the deal\'s own summary is unaffected');
  // And with the real rules the run has its grade and no marker.
  saveRun({ dir, id, by: BY, now: NOW, rules });
  const ok = readRuns(dir, id).at(-1);
  assert.equal(ok.gradeUnavailable, undefined);
  assert.equal(ok.grade.holder, 'live');
});

test('the unit of work that saves a run writes only the deal and its run file: nothing under loans or sources, though it loaded the stored CMBS loans', async () => {
  const dir = makeDir();
  const id = gradedDeal(dir);
  put(dir, 'sources/edgar/loans.json', { 'cmbs:1:1': { key: 'cmbs:1:1', properties: [] } });
  put(dir, 'loans/docs/example-county.json', { x: 1 });
  const { plan } = await withUnitOfWork({ load: async (p) => snapshotFromDir(dir, p), flush: async () => {} }, dealShowLoads(id), (root) => saveRun({ dir: root, id, by: BY, now: NOW, rules, loans: readJson(join(root, 'sources', 'edgar', 'loans.json'), null) }));
  assert.deepEqual(plan.docs.map((d) => d.path).sort(), [`deals/${id}.json`, `deals/${id}/run-0001.json`].sort());
  assert.deepEqual(plan.lines, []);
  assert.ok(plan.docs.every((d) => d.path.startsWith('deals/')));
});

// ---- The board: moving a deal between stages (U2b) ------------------------------------------------------------------------------------------------------------
import { moveDeal, stageOf } from '../src/deals.mjs';
import { MAX_MOVES } from '../src/dealstages.mjs';

const T1 = '2026-12-11T09:00:00.000Z', T2 = '2026-12-11T10:00:00.000Z';
const moveArgs = (dir, id, to, o = {}) => ({ dir, id, to, expectFrom: stageOf(readDeal(dir, id)), seen: readDeal(dir, id).updatedAt, by: 'Pat Example', now: T1, ...o });

test('a move writes only deals/<id>.json, changes only stage and moves, and does not move updatedAt or updatedBy', async () => {
  const dir = makeDir();
  const id = gradedDeal(dir);
  put(dir, 'sources/edgar/loans.json', { x: 1 });
  const before = readDeal(dir, id);
  const { result, plan } = await withUnitOfWork({ load: async (p) => snapshotFromDir(dir, p), flush: async (pl) => applyPlanToDir(pl, dir) }, dealShowLoads(id), (root) => moveDeal(moveArgs(root, id, 'screened', { expectFrom: 'found', seen: before.updatedAt })));
  assert.deepEqual(result, { id, moved: true, from: 'found', to: 'screened' });
  assert.deepEqual(plan.docs.map((d) => d.path), [`deals/${id}.json`], 'one document, nothing under loans or sources');
  const after = readDeal(dir, id);
  assert.equal(after.stage, 'screened');
  assert.deepEqual(after.moves, [{ at: T1, by: 'Pat Example', from: 'found', to: 'screened', reason: null, run: null, flags: [] }]);
  assert.deepEqual({ ...after, stage: before.stage, moves: before.moves }, before, 'nothing else changed, updatedAt and updatedBy included');
  assert.deepEqual([after.updatedAt, after.updatedBy], [before.updatedAt, before.updatedBy]);
  // A move makes no saved run stale.
  saveRun({ dir, id, by: BY, now: '2026-12-12T00:00:00.000Z', rules });
  const run = readDeal(dir, id);
  moveDeal(moveArgs(dir, id, 'researching', { now: T2 }));
  const moved = readDeal(dir, id);
  assert.equal(moved.updatedAt, run.updatedAt);
  assert.equal(moved.updatedAt, moved.latest.at, 'the run is still current');
  assert.deepEqual(moved.moves.map((m) => m.to), ['screened', 'researching']);
  assert.equal(moved.moves.at(-1).by, 'Pat Example');
});

test('saving inputs and saving a run keep the stage and the moves exactly as they were', () => {
  const dir = makeDir();
  const id = gradedDeal(dir);
  moveDeal(moveArgs(dir, id, 'screened'));
  const moves = readDeal(dir, id).moves;
  saveInputs({ dir, id, by: BY, now: '2026-12-12T00:00:00.000Z', patch: { property: { city: 'Elsewhere' } } });
  saveRun({ dir, id, by: BY, now: '2026-12-12T01:00:00.000Z', rules });
  const d = readDeal(dir, id);
  assert.equal(d.stage, 'screened');
  assert.deepEqual(d.moves, moves);
  // A move of a deal whose inputs changed since the page was drawn is refused, and one for a saved run records its number.
  assert.throws(() => moveDeal({ ...moveArgs(dir, id, 'researching'), seen: '2026-12-01T00:00:00.000Z' }), (e) => e.message === STALE_WORDS);
  moveDeal(moveArgs(dir, id, 'researching'));
  assert.equal(readDeal(dir, id).moves.at(-1).run, 1);
});

test('a repeat move to the stage it is already in writes nothing and says who moved it and when', () => {
  const dir = makeDir();
  const id = gradedDeal(dir);
  moveDeal(moveArgs(dir, id, 'screened'));
  const stored = JSON.stringify(readDeal(dir, id));
  const again = moveDeal({ ...moveArgs(dir, id, 'screened', { by: 'Sam Example', now: T2 }), expectFrom: 'found' });   // the second principal's page still said "found"
  assert.deepEqual(again, { id, moved: false, already: true, to: 'screened', by: 'Pat Example', at: T1 });
  assert.equal(JSON.stringify(readDeal(dir, id)), stored, 'nothing written');
  assert.equal(moveDeal({ dir, id: gradedDeal(dir), to: 'found', expectFrom: 'found', seen: 'x', by: BY }).already, true, 'a new deal is already at found, and has no mover');
});

test('the order of checks: already there, then the stage seen, then the inputs seen, then the rules of the move', () => {
  const dir = makeDir();
  const id = gradedDeal(dir);
  const d = readDeal(dir, id);
  // A stale stage beats a stale updatedAt, and both beat a move the rules refuse.
  assert.throws(() => moveDeal({ dir, id, to: 'bid', expectFrom: 'screened', seen: 'stale', by: BY }), (e) => e.message === 'Someone moved this deal to Found while you were looking. Reload and try again.');
  assert.throws(() => moveDeal({ dir, id, to: 'bid', expectFrom: 'found', seen: 'stale', by: BY }), (e) => e.message === STALE_WORDS);
  assert.throws(() => moveDeal({ dir, id, to: 'bid', expectFrom: 'found', seen: d.updatedAt, by: BY }), /A deal cannot move from Found to Bid\.$/);
  // Already there beats a stale stage and stale inputs.
  assert.equal(moveDeal({ dir, id, to: 'found', expectFrom: 'bid', seen: 'stale', by: BY }).already, true);
  assert.throws(() => moveDeal({ dir, id, to: 'screened', expectFrom: 'found', seen: d.updatedAt, by: '' }), /Who moved the deal is required/);
  assert.throws(() => moveDeal({ dir, id, to: 'hot', expectFrom: 'found', seen: d.updatedAt, by: BY }), /not a stage/);
  assert.equal(readDeal(dir, id).moves.length, 0, 'none of the refusals wrote');
});

test('a deal with no stage reads as found and its first move records from found; the 201st move is refused', () => {
  const dir = makeDir();
  const id = gradedDeal(dir);
  const old = readDeal(dir, id); delete old.stage; delete old.moves;
  put(dir, `deals/${id}.json`, old);
  assert.equal(stageOf(readDeal(dir, id)), 'found');
  moveDeal(moveArgs(dir, id, 'screened'));
  assert.equal(readDeal(dir, id).moves[0].from, 'found');
  // Fill the history to the cap by moving back and forth, then refuse the next.
  const d = readDeal(dir, id);
  const pad = Array.from({ length: MAX_MOVES - 1 }, () => ({ at: T1, by: BY, from: 'screened', to: 'found', reason: null, run: null, flags: [] }));
  put(dir, `deals/${id}.json`, { ...d, moves: [...d.moves, ...pad], stage: 'screened' });
  assert.equal(readDeal(dir, id).moves.length, MAX_MOVES);
  assert.throws(() => moveDeal(moveArgs(dir, id, 'researching')), /A deal can hold at most 200 moves\. This one is full\./);
  assert.equal(readDeal(dir, id).moves.length, MAX_MOVES);
});

test('a move records the warnings ticked, the latest run\'s number and the fixed reason; the principal\'s name is the caller\'s, nothing else is a field', () => {
  const dir = makeDir();
  const id = gradedDeal(dir);
  saveRun({ dir, id, by: BY, now: '2026-12-12T00:00:00.000Z', rules });
  for (const to of ['screened', 'researching', 'underwritten']) moveDeal(moveArgs(dir, id, to, { now: T1 }));
  assert.throws(() => moveDeal(moveArgs(dir, id, 'bid', { now: T2 })), /The latest saved run is provisional.*Tick the box/);
  assert.throws(() => moveDeal(moveArgs(dir, id, 'bid', { now: T2, flags: ['provisional_run'], gradeIncomplete: true })), /The grade is incomplete.*Tick the box/);
  assert.equal(readDeal(dir, id).stage, 'underwritten', 'a refusal writes nothing');
  moveDeal(moveArgs(dir, id, 'bid', { now: T2, by: 'Sam Example', flags: ['provisional_run', 'incomplete_grade'], gradeIncomplete: true }));
  const bid = readDeal(dir, id).moves.at(-1);
  assert.deepEqual(bid, { at: T2, by: 'Sam Example', from: 'underwritten', to: 'bid', reason: null, run: 1, flags: ['provisional_run', 'incomplete_grade'] });
  moveDeal(moveArgs(dir, id, 'lost', { now: T2, reason: 'outbid' }));
  assert.equal(readDeal(dir, id).moves.at(-1).reason, 'outbid');
  assert.throws(() => moveDeal(moveArgs(dir, id, 'researching', { now: T2, reason: 'because we felt like it' })), /That reason is not one of the reasons/);
  moveDeal(moveArgs(dir, id, 'researching', { now: T2, reason: 'reopened' }));
  assert.equal(readDeal(dir, id).stage, 'researching');
  assert.ok(readDeal(dir, id).moves.every((m) => Object.keys(m).sort().join() === 'at,by,flags,from,reason,run,to'));
  // The checks come from the rule file's board section: with the provisional-run warning off, the tick is not needed.
  const dir2 = makeDir();
  const id2 = gradedDeal(dir2);
  saveRun({ dir: dir2, id: id2, by: BY, now: '2026-12-12T00:00:00.000Z', rules });
  for (const to of ['screened', 'researching', 'underwritten']) moveDeal(moveArgs(dir2, id2, to, { now: T1 }));
  moveDeal(moveArgs(dir2, id2, 'bid', { now: T2, checks: { underwrittenNeedsRun: 'hard', wonLostFromBidOnly: 'hard', bidOnProvisionalRun: 'off', bidWithIncompleteGrade: 'off', underwrittenStale: 'off' } }));
  assert.deepEqual(readDeal(dir2, id2).moves.at(-1).flags, []);
});

test('a deal started from a county notice takes the one bank the county index matched to it as the lender on the record; none or several, nothing', async () => {
  const bankEvent = (n, key, rel = 'current') => ({ id: `ev${n}`, kind: 'event', type: 'county_document', key, documentId: COUNTY_ID, relation: rel, date: '2026-11-11', label: 'A notice in Example County' });
  const run = async (events) => {
    const dir = countyDir();
    if (events) put(dir, 'loans/events.json', Object.fromEntries(events.map((e) => [e.id, e])));
    const r = await inUow(dir, dealStartLoads(COUNTY_ID), (root) => startFromRow({ dir: root, rowId: COUNTY_ID, by: BY, now: NOW }));
    return { r, d: readDeal(dir, r.id) };
  };
  // One current event with a bank key: the certificate is copied with the row's id, and the holder is a bank.
  const one = await run([bankEvent(1, 'fdic:012345'), bankEvent(2, 'fdic:99999', 'originated')]);
  assert.deepEqual(one.d.loan.fdicCert, { value: '12345', source: 'public_record', asOf: '2026-11-11', rowId: COUNTY_ID });
  assert.equal(one.d.loan.holderKind, 'bank');
  assert.ok(one.r.copied.includes('loan.fdicCert'));
  assert.ok(one.r.notCopied.includes('The bank is the lender on the record, not confirmed as today\'s holder.'));
  assert.ok(!JSON.stringify(one.d).includes('Example County'), 'the event\'s label is not copied');
  assert.doesNotThrow(() => validateDeal(one.d));
  // None: no events file, an events file with other documents, or only a bank that originated the loan.
  for (const events of [null, [{ ...bankEvent(1, 'fdic:12345'), documentId: 'example-county:OTHER' }], [bankEvent(1, 'fdic:12345', 'originated')], []]) {
    const none = await run(events);
    assert.equal(none.d.loan.fdicCert, undefined);
    assert.equal(none.d.loan.holderKind, undefined);
    assert.ok(none.r.notCopied.includes('No single bank is matched to this notice, so no bank is copied.'));
  }
  // Several current events (two banks, or the same bank twice): nothing is copied.
  for (const events of [[bankEvent(1, 'fdic:12345'), bankEvent(2, 'fdic:22222')], [bankEvent(1, 'fdic:12345'), bankEvent(2, 'fdic:12345')]]) {
    const many = await run(events);
    assert.equal(many.d.loan.fdicCert, undefined);
    assert.equal(many.d.loan.holderKind, undefined);
  }
  // A key that is not a bank certificate is not copied.
  assert.equal((await run([bankEvent(1, 'sba:ABC')])).d.loan.fdicCert, undefined);
  assert.equal((await run([bankEvent(1, 'fdic:0')])).d.loan.fdicCert, undefined);
  // The one widening of the county start list is that one document.
  assert.deepEqual(dealStartLoads(COUNTY_ID), ['deals/', 'loans/docs/example-county.json', 'loans/parcels/example-county.json', 'loans/events.json']);
});

test('a single matched event whose key is not an FDIC bank says so exactly, and copies nothing; a county start stamps the new deal', async () => {
  const dir = countyDir();
  put(dir, 'loans/events.json', { ev1: { id: 'ev1', kind: 'event', type: 'county_document', key: 'sba:example-lender', documentId: COUNTY_ID, relation: 'current', date: '2026-11-11', label: 'A notice' } });
  const r = await inUow(dir, dealStartLoads(COUNTY_ID), (root) => startFromRow({ dir: root, rowId: COUNTY_ID, by: BY, now: NOW }));
  const d = readDeal(dir, r.id);
  assert.equal(d.loan.fdicCert, undefined);
  assert.ok(r.notCopied.includes('The lender on the record is not matched to an FDIC bank, so no bank is copied.'));
  assert.ok(!r.notCopied.some((n) => /No single bank/.test(n)));
  assert.deepEqual([d.updatedAt, d.updatedBy], [NOW, BY], 'the start goes through the one write helper with a stamp');
});

test('a stored deal whose stage or history is damaged is never repaired: it cannot be moved, nothing is written, and the words are plain', () => {
  const MOVE = { at: '2026-12-10T10:00:00.000Z', by: BY, from: 'found', to: 'screened', reason: null, run: null, flags: [] };
  const damage = {
    'a null move': { stage: 'screened', moves: [null] },
    'a string move': { stage: 'screened', moves: ['moved'] },
    'a move with a missing key': { stage: 'screened', moves: [{ ...MOVE, flags: undefined }] },
    'a move to an unknown stage': { stage: 'screened', moves: [{ ...MOVE, to: 'closed' }] },
    'moves that are not a list': { stage: 'screened', moves: { 0: MOVE } },
    'moves as text': { stage: 'screened', moves: 'none' },
    'an unknown stage': { stage: 'closed', moves: [] },
    'a stage that is not text': { stage: 7, moves: [] },
  };
  for (const [name, patch] of Object.entries(damage)) {
    const dir = makeDir();
    const id = gradedDeal(dir);
    const p = dealPath(dir, id);
    writeFileSync(p, JSON.stringify({ ...JSON.parse(readFileSync(p, 'utf8')), ...patch }));
    const bytes = readFileSync(p, 'utf8');
    assert.equal(historyProblem(JSON.parse(bytes)), 'The stage history of this deal could not be read.', name);
    assert.throws(() => moveDeal({ dir, id, to: 'researching', expectFrom: 'screened', seen: readDeal(dir, id).updatedAt, by: BY, now: NOW }), (e) => e.message === 'The stage history of this deal could not be read. It cannot be moved, and nothing was changed.', name);
    assert.equal(readFileSync(p, 'utf8'), bytes, `${name}: nothing was written`);
  }
  // A deal with no stage and no moves (stored before the board) is fine and reads as found.
  assert.equal(historyProblem({ id: 'deal-0a1b2c3d4e' }), null);
  assert.equal(historyProblem([]), 'The stage history of this deal could not be read.', 'a document that is a list');
  assert.equal(historyProblem(null), 'The stage history of this deal could not be read.');
});

test('a stored deal whose own id is another deal\'s is refused by every writer before anything is written: the other deal\'s file is byte for byte unchanged', () => {
  const SENTENCE = "This deal's record could not be read. Nothing was changed.";
  const dir = makeDir();
  const a = gradedDeal(dir);
  const b = createDeal({ dir, by: BY, now: NOW, patch: { property: { type: 'retail', name: 'Marigold Test Plaza' } } }).id;
  const pa = dealPath(dir, a), pb = dealPath(dir, b);
  writeFileSync(pa, JSON.stringify({ ...JSON.parse(readFileSync(pa, 'utf8')), id: b }));
  const bytesA = readFileSync(pa, 'utf8'), bytesB = readFileSync(pb, 'utf8');
  const files = () => readdirSync(join(dir, 'deals')).sort().join();
  const before = files();
  const tries = {
    move: () => moveDeal({ dir, id: a, to: 'screened', expectFrom: 'found', seen: JSON.parse(bytesA).updatedAt, by: BY, now: NOW }),
    saveInputs: () => saveInputs({ dir, id: a, patch: { property: { city: 'Elsewhere' } }, by: BY, now: '2026-12-11T00:00:00.000Z' }),
    saveRun: () => saveRun({ dir, id: a, by: BY, now: NOW }),
  };
  for (const [name, fn] of Object.entries(tries)) {
    assert.throws(fn, (e) => e.message === SENTENCE, name);
    assert.equal(readFileSync(pb, 'utf8'), bytesB, `${name}: the other deal's file is unchanged`);
    assert.equal(readFileSync(pa, 'utf8'), bytesA, `${name}: and so is this one`);
    assert.equal(files(), before, `${name}: no file was added (no run file either)`);
  }
  assert.ok(!SENTENCE.includes(b));
});

test('a deal file that holds a bare string, a number, true, null, a list or text that is not JSON is never changed by a writer: the plain sentence, nothing written', () => {
  const SENTENCE = "This deal's record could not be read. Nothing was changed.";
  for (const raw of ['"just some text"', '7', 'true', 'null', '[]', '[{"id":"deal-0a1b2c3d4e"}]', '{ not json']) {
    const dir = makeDir();
    const id = gradedDeal(dir);
    const p = dealPath(dir, id);
    writeFileSync(p, raw);
    const before = readdirSync(join(dir, 'deals')).sort().join();
    const tries = {
      move: () => moveDeal({ dir, id, to: 'screened', expectFrom: 'found', seen: NOW, by: BY, now: NOW }),
      saveInputs: () => saveInputs({ dir, id, patch: { property: { city: 'Elsewhere' } }, by: BY, now: '2026-12-11T00:00:00.000Z' }),
      saveRun: () => saveRun({ dir, id, by: BY, now: NOW }),
    };
    for (const [name, fn] of Object.entries(tries)) {
      assert.throws(fn, (e) => e.message === SENTENCE, `${name} on ${raw}`);
      assert.equal(readFileSync(p, 'utf8'), raw, `${name} on ${raw}: nothing was written`);
      assert.equal(readdirSync(join(dir, 'deals')).sort().join(), before, `${name} on ${raw}: no run file was added`);
    }
  }
});

test('a deletion request leaves a deal file that is not a record exactly as it is, counts it, says so in the same words, and still blanks the others', () => {
  const dir = makeDir();
  put(dir, 'accounts/acme-bank.json', account({ institutionKey: 'fdic:99999' }));
  put(dir, 'suppression.json', { entries: [] });
  const mk = (name) => createDeal({ dir, by: BY, now: NOW, patch: { property: { type: 'hospitality', metro: '12420', name } } }).id;
  const named = mk('Jordan Sample Plaza');
  const files = ['"a bare string"', '7', 'true', 'null', '[]'].map((raw, i) => { const f = join(dir, 'deals', `deal-00000000a${i}.json`); writeFileSync(f, raw); return [f, raw]; });
  const r = forgetPerson({ dir, id: 'acme-bank', by: BY, reason: 'Jordan Sample asked by email to be removed.', confirm: 'Acme Community Bank', now: new Date('2026-12-10T12:00:00Z') });
  assert.equal(readDeal(dir, named).property.name, null, 'the others are still blanked');
  assert.equal(r.counts.deals, 1);
  assert.deepEqual(r.dealsUnreadable, { count: 5, words: "This deal's record could not be read. Nothing was changed." });
  for (const [f, raw] of files) assert.equal(readFileSync(f, 'utf8'), raw, `${raw} is left as it was`);
});
