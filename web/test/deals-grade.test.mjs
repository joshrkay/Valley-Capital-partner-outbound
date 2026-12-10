// The grade on the Deals pages (web/lib/deals-ops.mjs, deals-view.mjs, app/deals/[id]/grade.jsx): the deal page and the list compute it from the deal, today's
// run, the comparables and the bank row read through the principal's own reader; it is stored nowhere on the deal; a saved run shows its frozen place and
// position parts with the holder live. Invented deals only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakePostgrest } from '../../test/postgrest-fake.mjs';
import { platformClient, pathFilter } from '../../src/platform/client.mjs';
import { LOADS, dealShowLoads } from '../../src/uow.mjs';
import { restReader } from '../lib/rest.mjs';
import * as ops from '../lib/deals-ops.mjs';
import * as pages from '../lib/deals-pages.mjs';
import { partLine, coverageWords, gradeCells, componentValue, GRADE_WORDS, BAND_WORD } from '../lib/deals-view.mjs';

const URL_ = 'https://example-project.supabase.test';
const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const NOW = new Date('2026-12-10T12:00:00Z');
const getter = (o) => (k) => (Object.hasOwn(o, k) ? o[k] : null);
const seed = (fake, path, body) => fake.docs.set(path, { path, kind: 'json', body, text: null, version: 1 });

function setup() {
  const fake = fakePostgrest();
  const opts = { url: URL_, key: 'anon-key', accessToken: 'user:pat@example.test', fetchImpl: fake.fetchImpl };
  return { fake, client: platformClient(opts), rest: restReader(opts) };
}
const src = (id, o = {}) => ({ id, form: 'deal', type: 'hospitality', metro: '12420', name: 'Zephyr Test Hotel', street: '100 Example Street', city: 'Testville', holderKind: 'bank',
  'v:property.size': '100', 's:property.size': 'broker', 'd:property.size': '2026-11-01', 'v:property.yearBuilt': '1998', 's:property.yearBuilt': 'public_record', 'd:property.yearBuilt': '2026-11-01',
  'v:loan.balance': '9,000,000', 's:loan.balance': 'bank_tape', 'd:loan.balance': '2026-11-30', 'v:loan.owed': '9,600,000', 's:loan.owed': 'bank_tape', 'd:loan.owed': '2026-11-30',
  'v:loan.rate': '6.5', 's:loan.rate': 'bank_tape', 'd:loan.rate': '2026-11-30', 'v:loan.maturity': '2027-06-30', 's:loan.maturity': 'bank_tape', 'd:loan.maturity': '2026-11-30',
  'v:loan.paymentStatus': 'late_90_plus', 's:loan.paymentStatus': 'bank_tape', 'd:loan.paymentStatus': '2026-11-30', 'v:loan.lien': 'first', 's:loan.lien': 'bank_tape', 'd:loan.lien': '2026-11-30',
  'v:loan.fdicCert': '99999', 's:loan.fdicCert': 'principal_estimate', 'd:loan.fdicCert': '2026-11-30',
  'v:income.noi': '1,200,000', 's:income.noi': 'broker', 'd:income.noi': '2026-11-01', 'v:income.occupancy': '68', 's:income.occupancy': 'broker', 'd:income.occupancy': '2026-11-01',
  'o:currentAmortYears': '30', ...o });
const BANK = { key: 'fdic:99999', tier: 'B', score: 38.5, distress: 18, fit: 12, timing: 8.5, provisional: true, period: '20260930', filtered: false, name: 'Example Community Bank' };
const stale = (fake, id) => ({ seen: fake.docs.get(`deals/${id}.json`).body.updatedAt });

async function world() {
  const { fake, client, rest } = setup();
  const props = [0.7, 0.72, 0.74, 0.76, 0.78].map((occupancy) => ({ sector: 'hospitality', metro: { cbsa: '12420', label: 'Austin' }, units: 100, noi: 1000000, valuation: 10000000, valuationDate: '2026-03-01', occupancy, dscr: 1.2 }));
  seed(fake, 'sources/edgar/loans.json', Object.fromEntries(props.map((p, i) => [`cmbs:1:${i}`, { key: `cmbs:1:${i}`, properties: [p] }])));
  fake.candidates.set(BANK.key, { ...BANK, metros: ['12420'], sectors: [], item: {}, card: null, run_id: 'r', updated_at: 'x' });
  const { id } = await ops.createDeal(client, { get: getter({ type: 'hospitality', metro: '12420' }), by: 'Pat Example' });
  await ops.saveDealInputs(client, { id, get: getter({ ...src(id), ...stale(fake, id) }), by: 'Pat Example' });
  return { fake, client, rest, id };
}

test('the deal page computes the grade from the deal, today\'s run, the comparables and the bank row read through the principal\'s own reader', async () => {
  const { fake, client, rest, id } = await world();
  const p = await ops.dealPage(client, id, { now: NOW, rest });
  const g = p.grade;
  assert.equal(p.gradeLive, true);
  assert.deepEqual(['place', 'position', 'holder'].map((k) => g.parts[k].status), ['ok', 'ok', 'ok']);
  const mo = g.parts.place.components.find((c) => c.id === 'marketOccupancy');
  assert.equal(mo.status, 'scored');
  assert.ok(Math.abs(mo.value - 0.74) < 1e-9, 'the median of the five comparables');
  assert.equal(g.parts.holder.bank.name, 'Example Community Bank', 'the name comes with the deal page only');
  assert.equal(g.parts.holder.bank.tier, 'B');
  assert.deepEqual([g.parts.holder.points, g.parts.holder.band], [68.9, 'fair']);
  assert.equal(g.overall.status, 'ok');
  assert.equal(g.provisional, true);
  assert.equal(p.rulesHash.length, 16);
  assert.ok(partLine(g.parts.place).startsWith('Fair 54.3') || partLine(g.parts.place).startsWith('Strong'), partLine(g.parts.place));
  // The same through the pages' own loader, which hands over the principal's reader.
  const r = await pages.dealData({ denied: false, client, rest, principal: { name: 'Pat Example' } }, id, undefined);
  assert.equal(r.kind, 'ok');
  assert.equal(r.d.grade.parts.holder.bank.key, 'fdic:99999');
  void fake;
});

test('the bank read selects only the score\'s own columns, filters by certificate, and sends nothing from the deal but the certificate; candidates are never loaded in a deals unit of work', async () => {
  const { fake, client, rest, id } = await world();
  fake.calls.length = 0;
  await ops.dealPage(client, id, { now: NOW, rest });
  const reads = fake.calls.filter((c) => c.method === 'GET' && c.path === 'candidates');
  assert.equal(reads.length, 1);
  assert.equal(reads[0].query.select, 'key,tier,score,distress,fit,timing,provisional,period,filtered,name');
  assert.equal(reads[0].query.key, 'in.(fdic:99999)');
  assert.deepEqual(Object.keys(reads[0].query).sort(), ['key', 'select']);
  await ops.dealsList(client, { now: NOW, rest });
  const list = fake.calls.filter((c) => c.method === 'GET' && c.path === 'candidates').at(-1);
  assert.equal(list.query.select, 'key,tier,score,distress,fit,timing,provisional,period,filtered', 'no name on the list');
  // Documents loaded: only the deal lists. Nothing under candidates/.
  const loads = fake.calls.filter((c) => c.method === 'GET' && c.path === 'documents').map((c) => c.query.or);
  assert.ok(loads.every((or) => or === pathFilter(dealShowLoads(id)) || or === pathFilter(LOADS.dealShow) || or === pathFilter(LOADS.deals)), loads.join(' | '));
  assert.ok(loads.every((or) => !/candidates/.test(or)));
  // A bad or absent certificate sends no request at all.
  fake.calls.length = 0;
  assert.deepEqual([...(await ops.bankRows(rest, [null, 'x', '12345678', undefined])).rows.keys()], []);
  assert.equal(fake.calls.filter((c) => c.path === 'candidates').length, 0);
  const many = await ops.bankRows(rest, ['99999', '99999', '11111']);
  assert.equal(fake.calls.filter((c) => c.path === 'candidates').at(-1).query.key, 'in.(fdic:99999,fdic:11111)');
  assert.equal(many.rows.size, 1);
});

test('a bank row that cannot be read gives "not enough data" for the holder and the page still renders', async () => {
  const { client, id } = await world();
  const broken = { get: async () => { throw new Error('the database is down'); } };
  const p = await ops.dealPage(client, id, { now: NOW, rest: broken });
  assert.equal(p.grade.parts.holder.status, 'not_enough_data');
  assert.match(p.grade.parts.holder.reason, /could not be read just now/);
  assert.equal(p.grade.parts.place.status, 'ok');
  assert.equal(p.grade.overall.status, 'ok');
  assert.deepEqual(p.grade.overall.basis, ['place', 'position']);
  const none = await ops.dealPage(client, id, { now: NOW });   // no reader at all
  assert.equal(none.grade.parts.holder.status, 'not_enough_data');
  const l = await ops.dealsList(client, { now: NOW, rest: broken });
  assert.equal(l.rows[0].grade.parts.holder.status, 'not_enough_data');
});

test('the grade is worked out on every read and written nowhere: after reads, no document changed and the deal holds no grade', async () => {
  const { fake, client, rest, id } = await world();
  const before = JSON.stringify([...fake.docs.entries()].map(([k, v]) => [k, v.version, v.body]));
  await ops.dealPage(client, id, { now: NOW, rest });
  await ops.dealsList(client, { now: NOW, rest });
  await pages.listData({ denied: false, client, rest }, undefined);
  assert.equal(JSON.stringify([...fake.docs.entries()].map(([k, v]) => [k, v.version, v.body])), before);
  assert.doesNotMatch(JSON.stringify(fake.docs.get(`deals/${id}.json`).body), /"grade"|"band"|"parts"|"overall"/);
  // The grade follows the bank score as it changes, because nothing was stored.
  const a = (await ops.dealPage(client, id, { now: NOW, rest })).grade.parts.holder.points;
  fake.candidates.set(BANK.key, { ...fake.candidates.get(BANK.key), distress: 0, timing: 0, tier: null });
  const b = (await ops.dealPage(client, id, { now: NOW, rest })).grade.parts.holder.points;
  assert.deepEqual([a, b], [68.9, 0]);
});

test('a saved run shows its frozen place and position, read as they were, with the holder live; the run holds no deal text', async () => {
  const { fake, client, rest, id } = await world();
  await ops.saveDealRun(client, { id, by: 'Pat Example' });
  const run = fake.docs.get(`deals/${id}/run-0001.json`).body;
  assert.equal(run.grade.holder, 'live');
  const text = JSON.stringify(run.grade);
  for (const leak of ['Zephyr', '100 Example Street', 'Testville', 'Example Community Bank']) assert.ok(!text.includes(leak), leak);
  assert.equal(run.grade.place.components.find((c) => c.id === 'marketOccupancy').status, 'scored', 'the stored CMBS loans were loaded for the run');
  const frozenPoints = [run.grade.place.points, run.grade.position.points];
  // Change the deal after the run: today's grade moves, the run's does not.
  await ops.saveDealInputs(client, { id, get: getter({ id, form: 'deal', 'v:income.occupancy': '90', ...stale(fake, id) }), by: 'Pat Example' });
  const p = await ops.dealPage(client, id, { now: NOW, rest, run: '1' });
  assert.equal(p.gradeLive, false);
  assert.equal(p.grade.fromRun, true);
  assert.deepEqual([p.grade.parts.place.points, p.grade.parts.position.points], frozenPoints);
  assert.notEqual((await ops.dealPage(client, id, { now: NOW, rest })).grade.parts.place.points, frozenPoints[0]);
  assert.equal(p.grade.parts.holder.points, 68.9, 'the holder is read live');
  assert.equal(p.grade.rulesHash, run.grade.rulesHash);
  assert.equal(p.grade.overall.status, 'ok');
  // The page says the holder is live and the frozen parts belong to the run.
  const gradeJsx = readFileSync(join(WEB, 'app/deals/[id]/grade.jsx'), 'utf8');
  assert.match(gradeJsx, /Place and position are frozen with saved run/);
  assert.match(gradeJsx, /The holder part is live\./);
  assert.match(gradeJsx, /Live: read from the bank score as it is now/);
});

test('the list shows the three parts side by side with the overall only beside them; "on N% of inputs" stands beside any band with less than full coverage', async () => {
  const { client, rest } = await world();
  const l = await ops.dealsList(client, { now: NOW, rest });
  const cells = gradeCells(l.rows[0].grade);
  assert.deepEqual(cells.parts.map((p) => p.title), ['Place', 'Position', 'Holder']);
  assert.ok(cells.parts.every((p) => /^(Strong|Fair|Weak) \d+\.\d$/.test(p.text)), JSON.stringify(cells.parts));
  assert.match(cells.overall, /^Overall (strong|fair|weak) \d+\.\d, beside the three parts$/);
  assert.equal(cells.provisional, true);
  // Words for each status, and the coverage words.
  const apt = { status: 'ok', band: 'strong', points: 90.758, coveragePercent: 75 };
  assert.equal(partLine(apt), 'Strong 90.8, on 75% of inputs');
  assert.equal(coverageWords({ coveragePercent: 100 }), '');
  assert.equal(coverageWords(apt), 'on 75% of inputs');
  assert.equal(partLine({ status: 'not_enough_data' }), 'Not enough data');
  assert.equal(partLine({ status: 'not_applicable' }), 'Not applicable');
  assert.equal(gradeCells({ parts: { place: apt, position: { ...apt, coveragePercent: 100 }, holder: { status: 'not_applicable' } }, overall: { status: 'ok', band: 'strong', points: 87.467, coveragePercent: 90 }, provisional: false }).overall,
    'Overall strong 87.5, on 90% of inputs, beside the three parts');
  assert.equal(gradeCells({ parts: { place: apt, position: apt, holder: apt }, overall: { status: 'not_enough_data' }, provisional: true }).overall, 'Overall: not enough data');
  assert.deepEqual(Object.values(BAND_WORD), ['Strong', 'Fair', 'Weak']);
  assert.equal(componentValue({ id: 'tier', value: 'B' }), 'Worth a look');
  assert.equal(componentValue({ id: 'tier', value: 'A' }), 'Call first');
  assert.equal(componentValue({ id: 'occupancy', value: 0.68 }), '68.0%');
  assert.equal(componentValue({ id: 'maturity', value: -9 }), 'Matured 9 months ago');
});

const PAGES = ['app/deals/page.jsx', 'app/deals/[id]/page.jsx', 'app/deals/[id]/grade.jsx', 'app/deals/[id]/inputs-form.jsx'].map((f) => readFileSync(join(WEB, f), 'utf8')).join('\n');

test('the pages say "Grade under these assumptions. Not advice.", show the coverage beside every band, use no advice words and no letter grades, and ask who holds the loan', () => {
  assert.equal(GRADE_WORDS, 'Grade under these assumptions. Not advice.');
  assert.match(PAGES, /GRADE_WORDS/);
  assert.match(PAGES, /coverageWords\(part\)/);
  assert.match(PAGES, /coverageWords\(o\)/);
  assert.match(PAGES, /The overall figure is never shown without them/);
  assert.match(PAGES, /name="holderKind"/);
  assert.doesNotMatch(PAGES.replace(/does not recommend a bid|not a recommendation/g, ''), /recommend|should bid|good deal|bid on this|\bbuy (it|this|now)\b/i);
  assert.doesNotMatch(PAGES, /Grade [A-F]\b|>[A-F]<\/Chip>/);
  const view = readFileSync(join(WEB, 'lib/deals-view.mjs'), 'utf8');
  assert.match(view, /Strong[^\n]*Fair[^\n]*Weak/);
  assert.doesNotMatch(view.slice(view.indexOf('The grade (src/dealgrade.mjs)')), /recommend|should bid|good deal/i);
});
