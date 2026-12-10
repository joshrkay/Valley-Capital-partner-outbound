// The Deals pages (web/lib/deals-ops.mjs, deals-actions.mjs, deals-view.mjs and the pages' wording) against the repository's fake Supabase REST API.
// The engine's own functions run in a unit of work as the signed-in principal. Invented deals only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakePostgrest } from '../../test/postgrest-fake.mjs';
import { platformClient, pathFilter } from '../../src/platform/client.mjs';
import { LOADS, dealShowLoads, dealLoads, dealStartLoads } from '../../src/uow.mjs';
import * as ops from '../lib/deals-ops.mjs';
import * as actions from '../lib/deals-actions.mjs';
import { dollars, dollarsWhole, percent, typed, typedAssumption, shownAssumption, dateWords, listRow } from '../lib/deals-view.mjs';

const URL_ = 'https://example-project.supabase.test';
const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const form = (o) => { const fd = new FormData(); for (const [k, v] of Object.entries(o)) fd.set(k, v); return fd; };
const getter = (o) => (k) => (Object.hasOwn(o, k) ? o[k] : null);
const seed = (fake, path, body) => fake.docs.set(path, { path, kind: 'json', body, text: null, version: 1 });
const loadsOf = (fake) => fake.calls.filter((c) => c.method === 'GET' && c.path === 'documents').map((c) => c.query.or);

function setup() {
  const fake = fakePostgrest();
  const client = platformClient({ url: URL_, key: 'anon-key', accessToken: 'user:pat@example.test', fetchImpl: fake.fetchImpl });
  return { fake, client };
}
const NEW = { type: 'hospitality', metro: '12420', name: 'Zephyr Test Hotel', street: '100 Example Street', city: 'Testville' };
const INPUTS = (id) => ({
  id, form: 'deal', type: 'hospitality', metro: '12420', name: 'Zephyr Test Hotel', street: '100 Example Street', city: 'Testville',
  'v:property.size': '100', 's:property.size': 'broker', 'd:property.size': '2026-11-01',
  'v:loan.balance': '9,000,000', 's:loan.balance': 'bank_tape', 'd:loan.balance': '2026-11-30',
  'v:loan.owed': '9,600,000', 's:loan.owed': 'bank_tape', 'd:loan.owed': '2026-11-30',
  'v:loan.rate': '6.5', 's:loan.rate': 'bank_tape', 'd:loan.rate': '2026-11-30',
  'v:income.noi': '1,200,000', 's:income.noi': 'broker', 'd:income.noi': '2026-11-01',
  'o:currentAmortYears': '25', 'o:refiAmortYears': '25',
});

test('creating a deal from the form: stored in a unit of work that loads only deals/, the title from the name, nothing else touched', async () => {
  const { fake, client } = setup();
  const { id } = await ops.createDeal(client, { get: getter(NEW), by: 'Pat Example' });
  assert.match(id, /^deal-[0-9a-f]{10}$/);
  const stored = fake.docs.get(`deals/${id}.json`).body;
  assert.deepEqual([stored.property.type, stored.property.state, stored.property.name, stored.createdBy], ['hospitality', 'TX', 'Zephyr Test Hotel', 'Pat Example']);
  assert.deepEqual([...fake.docs.keys()], [`deals/${id}.json`]);
  assert.ok(loadsOf(fake).every((or) => or === pathFilter(LOADS.deals)));
  const l = await ops.dealsList(client, { now: new Date('2026-12-10T12:00:00Z') });
  assert.equal(l.rows.length, 1);
  assert.equal(l.rows[0].title, 'Zephyr Test Hotel, Testville');
  assert.ok(loadsOf(fake).slice(-1).every((or) => or === pathFilter(LOADS.deals)), 'the list loads deals/ and nothing else');
  assert.equal(l.metros.length, 6);
  // A refusal writes nothing and says why in plain words.
  await assert.rejects(ops.createDeal(client, { get: getter({ ...NEW, name: 'Hotel a@b.test' }), by: 'Pat Example' }), /cannot contain an @/);
  await assert.rejects(ops.createDeal(client, { get: getter(NEW), by: '' }), /Who made the change is required/);
  assert.equal(fake.docs.size, 1);
});

test('saving inputs: typed numbers are read as people write them and shown back; the page and the list work them out; one deal\'s own documents are loaded', async () => {
  const { fake, client } = setup();
  const { id } = await ops.createDeal(client, { get: getter(NEW), by: 'Pat Example' });
  const r = await ops.saveDealInputs(client, { id, get: getter(INPUTS(id)), by: 'Pat Example' });
  assert.equal(r.changed, true);
  const deal = fake.docs.get(`deals/${id}.json`).body;
  assert.deepEqual(deal.loan.rate, { value: 0.065, source: 'bank_tape', asOf: '2026-11-30', rowId: null });
  assert.equal(deal.loan.balance.value, 9000000);
  assert.equal(deal.loan.owed.value, 9600000);
  assert.equal(deal.overrides.currentAmortYears.value, 25);
  assert.equal(deal.overrides.currentAmortYears.by, 'Pat Example');
  const p = await ops.dealPage(client, id, { now: new Date('2026-12-10T12:00:00Z') });
  assert.equal(p.today, '2026-12-10');
  assert.equal(p.live.values.income.base, 10526315.79);
  assert.equal(p.live.exits.foreclose.highestBid, 7624298.47);
  assert.equal(p.live.provisional, true);
  assert.deepEqual(loadsOf(fake).slice(-1), [pathFilter(dealShowLoads(id))], 'the page loads the deal, its runs and the stored CMBS loans, nothing else');
  assert.equal(p.assumptions.find((a) => a.key === 'currentAmortYears').override.value, 25);
  assert.equal(p.assumptions.find((a) => a.key === 'capRate').ruleValue, 0.095);
  assert.equal(p.comps, null, 'no CMBS loans stored yet');
  assert.equal(p.compsMeta.hasData, false);
  // Refusals are plain, and nothing changes.
  await assert.rejects(ops.saveDealInputs(client, { id, get: getter({ id, form: 'deal', 'v:loan.rate': '6,5', 'v:loan.balance': '9M' }), by: 'Pat Example' }), /Unpaid balance: type dollars such as 9,000,000.*Interest rate: type a percentage as people write it/);
  assert.equal(fake.docs.get(`deals/${id}.json`).body.loan.rate.value, 0.065);
  await assert.rejects(ops.saveDealInputs(client, { id: 'deal-ffffffffff', get: getter({}), by: 'Pat Example' }), /no such deal/);
  await assert.rejects(ops.saveDealInputs(client, { id: '../etc', get: getter({}), by: 'Pat Example' }), /not a deal/);
  // The same inputs again change nothing.
  assert.equal((await ops.saveDealInputs(client, { id, get: getter(INPUTS(id)), by: 'Pat Example' })).changed, false);
});

test('the page shows the comparables for the deal\'s metro and type from the stored CMBS loans', async () => {
  const { fake, client } = setup();
  const { id } = await ops.createDeal(client, { get: getter(NEW), by: 'Pat Example' });
  const props = [[10000000, 1000000, 100], [8000000, 640000, 80], [12000000, 1200000, 150], [6000000, 420000, 50], [9000000, 900000, 100]].map(([valuation, noi, units], i) => ({ sector: 'hospitality', metro: { cbsa: '12420', label: 'Austin' }, units, noi, valuation, valuationDate: '2026-03-01', occupancy: 0.8, dscr: 1.2 + i / 10 }));
  seed(fake, 'sources/edgar/loans.json', Object.fromEntries(props.map((p, i) => [`cmbs:1:${i}`, { key: `cmbs:1:${i}`, properties: [p] }])));
  const p = await ops.dealPage(client, id, { now: new Date('2026-12-10T12:00:00Z') });
  assert.equal(p.comps.properties, 5);
  assert.equal(p.comps.cap.n, 5);
  assert.ok(Math.abs(p.comps.cap.median - 0.1) < 1e-9);
  assert.equal(JSON.stringify(p.comps).includes('cmbs:'), false, 'no loan is named');
});

test('saving a run: a new version each time, earlier ones readable by number, none holding the deal\'s text; the list row carries the latest', async () => {
  const { fake, client } = setup();
  const { id } = await ops.createDeal(client, { get: getter(NEW), by: 'Pat Example' });
  await ops.saveDealInputs(client, { id, get: getter(INPUTS(id)), by: 'Pat Example' });
  const one = await ops.saveDealRun(client, { id, by: 'Pat Example' });
  assert.deepEqual([one.n, one.provisional], [1, true]);
  await ops.saveDealInputs(client, { id, get: getter({ id, 'o:capRate': '10' }), by: 'Sam Example' });
  const two = await ops.saveDealRun(client, { id, by: 'Sam Example' });
  assert.equal(two.n, 2);
  const run1 = fake.docs.get(`deals/${id}/run-0001.json`).body;
  assert.deepEqual([run1.dealId, run1.n, run1.by], [id, 1, 'Pat Example']);
  const text = JSON.stringify([...fake.docs.entries()].filter(([k]) => k.includes('/run-')));
  for (const leak of ['Zephyr', '100 Example Street', 'Testville']) assert.ok(!text.includes(leak), `a saved run holds "${leak}"`);
  const p = await ops.dealPage(client, id, { run: '1', now: new Date('2026-12-10T12:00:00Z') });
  assert.equal(p.chosen.n, 1);
  assert.equal(p.shown, p.chosen.result, 'a saved run shows as it was');
  assert.equal(p.shown.assumptions.find((a) => a.key === 'capRate').override, null);
  assert.equal(p.live.assumptions.find((a) => a.key === 'capRate').override.value, 0.1);
  assert.deepEqual(p.saved.map((r) => [r.n, r.by]), [[1, 'Pat Example'], [2, 'Sam Example']]);
  assert.equal((await ops.dealPage(client, id, { run: '9' })).chosen, null);
  const l = await ops.dealsList(client, { now: new Date('2026-12-10T12:00:00Z') });
  const row = listRow(l.rows[0].deal, l.rows[0].summary, () => l.rows[0].title);
  assert.deepEqual([row.runs, row.provisional, row.ranOn === '2026-12-10' || /^\d{4}-/.test(row.ranOn)], [2, true, true]);
  assert.ok(row.bidLow > 0 && row.bidHigh >= row.bidLow);
  assert.equal(row.baseValue, 10526315.79 && l.rows[0].summary.baseValue);
  // A run needs the property type at least.
  const empty = await ops.createDeal(client, { get: getter({}), by: 'Pat Example' });
  await assert.rejects(ops.saveDealRun(client, { id: empty.id, by: 'Pat Example' }), /Nothing to save: cannot be worked out: the property type/);
});

test('starting from a county notice, a CMBS loan and an SBA 504 loan loads only that row\'s own documents, and the same row opens the same deal', async () => {
  const { fake, client } = setup();
  seed(fake, 'loans/docs/example-county.json', { 'example-county:2026-777001': { id: 'example-county:2026-777001', county: { fips: '48453' }, state: 'TX', dates: { recorded: '2026-11-11' },
    parties: [{ role: 'grantor', name: 'Zephyrine Holdings LLC' }], property: { address: '4417 Quillon Way, Anytown, TX 78701' }, amounts: { unpaidBalance: { value: 8100000, basis: 'document' } } } });
  seed(fake, 'loans/parcels/example-county.json', { matches: {} });
  seed(fake, 'sources/edgar/loans.json', { 'cmbs:1:7': { key: 'cmbs:1:7', period: '2026-10-31', balance: 5400000, rate: 0.0525, paymentStatus: { code: '0' }, properties: [{ sector: 'hospitality', metro: { cbsa: '12420', label: 'Austin' }, state: 'TX', units: 120, name: 'Zephyr Test Hotel' }] } });
  seed(fake, 'sba504/loans.json', { 'sba504:0123456789abcdef0123': { id: 'sba504:0123456789abcdef0123', sector: 'hospitality', metro: { cbsa: '19740' }, firstMortgageDollars: 3200000, approvalDate: '2019-06-14', site: { street: '9 Owner Mailing Lane' } } });
  for (const row of ['example-county:2026-777001', 'cmbs:1:7', 'sba504:0123456789abcdef0123']) {
    const r = await ops.startFromRow(client, { rowId: row, by: 'Pat Example' });
    assert.equal(r.created, true, row);
    assert.deepEqual(loadsOf(fake).slice(-1), [pathFilter(dealStartLoads(row))], row);
    const again = await ops.startFromRow(client, { rowId: row, by: 'Sam Example' });
    assert.deepEqual([again.id, again.existing], [r.id, true]);
  }
  const all = JSON.stringify([...fake.docs.entries()].filter(([k]) => /^deals\/deal-[0-9a-f]{10}\.json$/.test(k)));
  for (const leak of ['Zephyrine', 'Owner Mailing']) assert.ok(!all.includes(leak), leak);
  await assert.rejects(ops.startFromRow(client, { rowId: 'not a row', by: 'Pat Example' }), /not a row id/);
  await assert.rejects(ops.startFromRow(client, { rowId: 'cmbs:9:9', by: 'Pat Example' }), /not among the stored loans/);
});

test('the actions check the principal, run the engine\'s function, flash one plain message and go back; a refusal or a conflict is plain words', async () => {
  const { fake, client } = setup();
  const seen = { flash: [], redirect: [] };
  const redirect = (to) => { seen.redirect.push(to); throw new Error(`NEXT_REDIRECT ${to}`); };
  const deps = (ctx) => ({ requirePrincipal: async () => ctx, flash: async (k, t) => seen.flash.push([k, t]), redirect });
  const ctx = { denied: false, client, principal: { name: 'Pat Example' } };
  // Not an active principal: to the sign-in page, nothing written.
  await assert.rejects(actions.create(form(NEW), deps({ denied: true, email: 'x@example.test' })), /NEXT_REDIRECT \/login/);
  assert.equal(fake.docs.size, 0);
  // Create goes to the new deal.
  await assert.rejects(actions.create(form(NEW), deps(ctx)), /NEXT_REDIRECT/);
  const id = [...fake.docs.keys()][0].replace(/^deals\//, '').replace(/\.json$/, '');
  assert.equal(seen.redirect.at(-1), `/deals/${id}`);
  assert.deepEqual(seen.flash.at(-1)[0], 'ok');
  assert.equal(fake.docs.get(`deals/${id}.json`).body.createdBy, 'Pat Example');
  // Save inputs: goes back to the deal; the message does not repeat any number or name.
  await assert.rejects(actions.saveInputs(form(INPUTS(id)), deps(ctx)), /NEXT_REDIRECT/);
  assert.equal(seen.redirect.at(-1), `/deals/${id}`);
  assert.match(seen.flash.at(-1)[1], /^Saved\./);
  await assert.rejects(actions.saveInputs(form(INPUTS(id)), deps(ctx)), /NEXT_REDIRECT/);
  assert.equal(seen.flash.at(-1)[1], 'Nothing changed.');
  // A refusal is a plain flash, not an error page.
  await assert.rejects(actions.saveInputs(form({ ...INPUTS(id), 'v:loan.rate': 'six' }), deps(ctx)), /NEXT_REDIRECT/);
  assert.deepEqual([seen.flash.at(-1)[0], /^Interest rate: type a percentage/.test(seen.flash.at(-1)[1])], ['error', true]);
  // Save a run.
  await assert.rejects(actions.saveRun(form({ id }), deps(ctx)), /NEXT_REDIRECT/);
  assert.match(seen.flash.at(-1)[1], /^Saved this run\. Earlier runs stay readable under "Saved runs"\. This is run 1, marked provisional/);
  assert.ok(fake.docs.has(`deals/${id}/run-0001.json`));
  // A conflict reads as plain words, not a database message.
  const conflicting = { saveDealRun: async () => { throw Object.assign(new Error('Conflict: deals/deal-x.json changed since it was loaded.'), {}); } };
  await assert.rejects(actions.saveRun(form({ id }), deps(ctx), conflicting), /NEXT_REDIRECT/);
  assert.equal(seen.flash.at(-1)[1], 'Someone else changed this deal while you were working. Reload the page and try again.');
  // A bad id goes back to the list.
  await assert.rejects(actions.saveRun(form({ id: '../x' }), deps(ctx)), /NEXT_REDIRECT \/deals$/);
  // Start from a row.
  await assert.rejects(actions.start(form({ rowId: 'cmbs:9:9' }), deps(ctx)), /NEXT_REDIRECT \/deals$/);
  assert.match(seen.flash.at(-1)[1], /not among the stored loans/);
});

test('how numbers are shown: dollars to the cent, rates as percentages with their unit, typed back the way people write them', () => {
  assert.equal(dollars(7624298.47), '$7,624,298.47');
  assert.equal(dollars(-1234.5), '−$1,234.50');
  assert.equal(dollarsWhole(9000000), '$9,000,000');
  assert.equal(percent(0.065), '6.50%');
  assert.equal(percent(0.855, 1), '85.5%');
  assert.equal(percent(null), '–');
  assert.equal(typed('percent', 0.065), '6.5');
  assert.equal(typed('percent', 0.0975), '9.75');
  assert.equal(typed('money', 9000000), '9,000,000');
  assert.equal(typed('money', 1234.5), '1,234.50');
  assert.equal(typed('count', 85000), '85,000');
  assert.equal(typed('year', 1998), '1998');
  assert.equal(typedAssumption('percent', 0.07), '7');
  assert.equal(typedAssumption('months', 12), '12');
  assert.equal(shownAssumption('percent', 0.095), '9.50%');
  assert.equal(shownAssumption('months', 1), '1 month');
  assert.equal(shownAssumption('dollarsPerSize', 0.25), '$0.25');
  assert.equal(shownAssumption('ratio', 1.45), '1.45x');
  assert.equal(dateWords('2026-12-10'), 'Dec 10, 2026');
});

// ---- The pages' own words --------------------------------------------------------------------------------------------------------------
const files = (dir) => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? files(p) : [p]; });
const PAGES = files(join(WEB, 'app', 'deals')).filter((f) => /\.(jsx|js)$/.test(f));
const pageText = PAGES.map((f) => readFileSync(f, 'utf8')).join('\n');

test('the pages say "highest bid that still meets the target return under these assumptions", never a recommended bid, and say they are unlevered', () => {
  assert.match(pageText, /Highest bid that still meets the target return under these assumptions/);
  assert.doesNotMatch(pageText.replace(/does not recommend a bid|not a recommendation/g, ''), /recommended bid|recommend a bid|we recommend|you should bid|suggested bid/i);
  assert.match(pageText, /[Uu]nlevered/);
  assert.match(pageText, /capped at what is owed/);
  assert.match(pageText, /Provisional/);
  assert.match(pageText, /Save this run/);
  assert.match(pageText, /never a person&apos;s or an owner&apos;s/);
});

test('the pages are server components that check the principal, hold no client script, and name no borrower, owner or guarantor field', () => {
  assert.ok(PAGES.some((f) => f.endsWith(join('deals', 'page.jsx'))) && PAGES.some((f) => f.endsWith(join('[id]', 'page.jsx'))));
  assert.ok(PAGES.every((f) => !/^\s*['"]use client['"]/m.test(readFileSync(f, 'utf8'))));
  for (const f of PAGES.filter((x) => x.endsWith('page.jsx'))) assert.match(readFileSync(f, 'utf8'), /requirePrincipal/);
  assert.match(readFileSync(join(WEB, 'app/deals/actions.js'), 'utf8'), /^'use server';/);
  assert.doesNotMatch(pageText, /name="(borrower|owner|guarantor|sponsor|notes)"/);
});

test('the pages need no migration: the documents table\'s path rule accepts every deals path', () => {
  const rule = /^[A-Za-z0-9_][A-Za-z0-9_./-]*$/;
  for (const p of ['deals/deal-0a1b2c3d4e.json', 'deals/deal-0a1b2c3d4e/run-0001.json']) assert.ok(rule.test(p) && !p.includes('..') && !p.endsWith('.jsonl'), p);
  const migration = readFileSync(join(WEB, '..', 'supabase/migrations/20261113180000_platform_foundation.sql'), 'utf8');
  assert.ok(migration.includes("path ~ '^[A-Za-z0-9_][A-Za-z0-9_./-]*$' and path !~ '\\.\\.' and path !~ '\\.jsonl$'"));
  assert.ok(migration.includes('create policy documents_read on public.documents for select to authenticated using (public.is_principal());'));
});
