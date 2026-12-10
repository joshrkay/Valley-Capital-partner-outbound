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
  const loads = fake.calls.filter((c) => c.method === 'GET' && c.path === 'documents').map((c) => c.query.or).filter((or) => !/^\(path\.eq\."(?:area|place\/austin|market-evidence)\//.test(or));   // the area, Austin and market-benchmark documents are each a separate load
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
  assert.match(p.grade.parts.holder.reason, /^The bank score could not be read\.$/);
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

// ---- Fix round 1 ---------------------------------------------------------------------------------------------------------------------------------------------
import { gradeStanding, GRADE_UNAVAILABLE } from '../lib/deals-view.mjs';

const makeDeal = async (client, fake, over = {}) => {
  const { id } = await ops.createDeal(client, { get: getter({ type: 'hospitality', metro: '12420' }), by: 'Pat Example' });
  await ops.saveDealInputs(client, { id, get: getter({ ...src(id, over), ...stale(fake, id) }), by: 'Pat Example' });
  return id;
};
const bank = (cert, over = {}) => ({ ...BANK, key: `fdic:${cert}`, name: `Example Bank ${cert}`, metros: ['12420'], sectors: [], item: {}, card: null, run_id: 'r', updated_at: 'x', ...over });

test('two deals with two banks: each gets its own bank on the list and on the deal page, and a row for another bank is ignored; a certificate typed with a leading zero is the same bank', async () => {
  const { fake, client, rest } = await world();
  fake.candidates.set('fdic:11111', bank('11111', { distress: 0, timing: 0, tier: 'A', score: 80 }));
  const second = await makeDeal(client, fake, { 'v:loan.fdicCert': '011111' });
  assert.equal(fake.docs.get(`deals/${second}.json`).body.loan.fdicCert.value, '11111', 'stored as a number');
  const l = await ops.dealsList(client, { now: NOW, rest });
  const byCert = Object.fromEntries(l.rows.map((r) => [r.deal.loan.fdicCert.value, r.grade.parts.holder]));
  assert.equal(byCert['99999'].bank.key, 'fdic:99999');
  assert.equal(byCert['11111'].bank.key, 'fdic:11111');
  assert.equal(byCert['99999'].points, 68.9);
  assert.notEqual(byCert['11111'].points, 68.9);
  const last = fake.calls.filter((c) => c.path === 'candidates').at(-1).query.key;
  assert.deepEqual(last.slice(4, -1).split(',').sort(), ['fdic:11111', 'fdic:99999'], 'one request for both');
  const p2 = await ops.dealPage(client, second, { now: NOW, rest });
  assert.equal(p2.grade.parts.holder.bank.name, 'Example Bank 11111');
  // A reader that hands back the wrong bank's row (or a longer number) gives no row.
  const wrong = { get: async () => [bank('99999'), bank('111110')] };
  assert.equal((await ops.dealPage(client, second, { now: NOW, rest: wrong })).grade.parts.holder.status, 'not_enough_data');
  const l2 = await ops.dealsList(client, { now: NOW, rest: wrong });
  const h = Object.fromEntries(l2.rows.map((r) => [r.deal.loan.fdicCert.value, r.grade.parts.holder.status]));
  assert.deepEqual(h, { 99999: 'ok', 11111: 'not_enough_data' });
});

test('a failed bank read says it failed on the list and on the deal page, apart from a bank with no row, and the overall still shows its coverage', async () => {
  const { fake, client, rest, id } = await world();
  const broken = { get: async () => { throw new Error('down'); } };
  const l = await ops.dealsList(client, { now: NOW, rest: broken });
  const cells = gradeCells(l.rows[0].grade);
  assert.equal(cells.parts[2].text, 'Not enough data (the bank score could not be read)');
  assert.match(cells.overall, /^Overall (strong|fair|weak) \d+\.\d, on 75% of inputs, beside the three parts$/);
  const p = await ops.dealPage(client, id, { now: NOW, rest: broken });
  assert.equal(p.grade.parts.holder.reason, 'The bank score could not be read.');
  // A bank with no row says something else.
  fake.candidates.delete('fdic:99999');
  const none = await ops.dealPage(client, id, { now: NOW, rest });
  assert.match(none.grade.parts.holder.reason, /No stored bank score was found/);
  assert.equal(gradeCells((await ops.dealsList(client, { now: NOW, rest })).rows[0].grade).parts[2].text, 'Not enough data');
});

test('a bad dealgrade.json does not stop the calculator: the list and the deal page render with "Grade unavailable", and a run still saves without a frozen grade', async () => {
  const { fake, client, rest, id } = await world();
  const bad = () => { throw new Error('SHOULD NOT APPEAR: the file said { "secret": 1 }'); };
  const l = await ops.dealsList(client, { now: NOW, rest, loadGrade: bad });
  assert.equal(l.rows.length, 1);
  assert.deepEqual(l.rows[0].grade, ops.GRADE_UNAVAILABLE);
  assert.equal(l.rows[0].grade.text, 'Grade unavailable: the grade rules could not be read');
  assert.equal(gradeCells(l.rows[0].grade), null);
  assert.ok(l.rows[0].summary.baseValue > 0, 'the calculator\'s own figures are unaffected');
  const p = await ops.dealPage(client, id, { now: NOW, rest, loadGrade: bad });
  assert.equal(p.grade.unavailable, true);
  assert.ok(p.live.exits.foreclose.ok, 'and so are the outputs');
  assert.doesNotMatch(JSON.stringify(p.grade), /SHOULD NOT APPEAR|secret/);
  const r = await pages.dealData({ denied: false, client, rest, principal: { name: 'Pat Example' } }, id, undefined);
  assert.equal(r.kind, 'ok');
  // Saving a run still works, with the short marker.
  const saved = await ops.saveDealRun(client, { id, by: 'Pat Example', loadGrade: bad });
  assert.equal(saved.n, 1);
  const run = fake.docs.get(`deals/${id}/run-0001.json`).body;
  assert.equal(run.grade, undefined);
  assert.equal(run.gradeUnavailable, 'The grade rules could not be read when this run was saved.');
  assert.doesNotMatch(JSON.stringify(run), /SHOULD NOT APPEAR|secret/);
  assert.ok(run.result.exits.foreclose.ok);
  const view = await ops.dealPage(client, id, { now: NOW, rest, run: '1' });
  assert.equal(view.grade.unavailable, true);
  assert.match(view.grade.text, /could not be read when this run was saved/);
  // The unit of work that saved it wrote the deal and its run file and nothing else.
  assert.deepEqual([...fake.docs.keys()].filter((k) => !k.startsWith('deals/') && k !== 'sources/edgar/loans.json'), []);
  assert.equal(fake.docs.get('sources/edgar/loans.json').version, 1, 'the stored CMBS loans were loaded, not written');
});

test('the sparse deal says nothing could be graded, never that it rests on confirmed values; the confirmed sentence needs a graded part and every used path confirmed', async () => {
  const { client, rest } = setup();
  const { id } = await ops.createDeal(client, { get: getter({ type: 'retail', metro: '38060' }), by: 'Pat Example' });
  const p = await ops.dealPage(client, id, { now: NOW, rest });
  assert.equal(p.grade.graded, false);
  assert.deepEqual(p.grade.provisionalBecause, ['minShare']);
  const s = gradeStanding(p.grade);
  assert.equal(s.kind, 'none');
  assert.equal(s.text, 'Nothing could be graded yet. The minimum share of inputs a part needs is itself a placeholder value until a principal confirms it.');
  assert.equal(s.showReasons, true, 'the reasons are shown, so the Provisional chip and the text agree');
  assert.doesNotMatch(s.text, /confirmed values|too little data|no rule value to confirm/);
  // Confirming minShare does not turn "nothing graded" into "rests on confirmed values".
  assert.equal(gradeStanding({ graded: false, provisional: false, provisionalBecause: [] }).kind, 'none');
  assert.deepEqual(gradeStanding({ graded: true, provisional: false, provisionalBecause: [] }), { kind: 'confirmed', showReasons: false, text: 'This grade rests only on confirmed values.' });
  assert.equal(gradeStanding({ graded: false, provisional: false, provisionalBecause: [] }).text, 'Nothing could be graded yet.', 'no placeholder sentence once the minimum share is confirmed');
  assert.equal(gradeStanding({ graded: true, provisional: true, provisionalBecause: ['bands', 'minShare'] }).text, 'Why this grade is provisional (2)');
  assert.equal(gradeStanding({ unavailable: true }).text, GRADE_UNAVAILABLE);
  // The page file shows the confirmed sentence only through gradeStanding, and the neutral words when nothing was graded.
  const jsx = readFileSync(join(WEB, 'app/deals/[id]/grade.jsx'), 'utf8');
  assert.match(jsx, /standing\.kind === 'confirmed'/);
  assert.match(jsx, /standing\.kind === 'none'/);
  assert.doesNotMatch(jsx, /rests only on confirmed values/, 'the sentence lives in one place, behind the check');
  assert.match(jsx, /standing\.showReasons \? \(/, 'the reason list is shown whenever the Provisional chip is');
  assert.doesNotMatch(jsx + readFileSync(join(WEB, 'lib/deals-view.mjs'), 'utf8'), /every part has too little data/);
});

test('a saved run read under changed grade rules shows the frozen parts and a notice, and no overall; under the same rules, as before', async () => {
  const { client, rest, id } = await world();
  await ops.saveDealRun(client, { id, by: 'Pat Example' });
  const same = await ops.dealPage(client, id, { now: NOW, rest, run: '1' });
  assert.equal(same.grade.rulesChanged, false);
  assert.equal(same.grade.overall.status, 'ok');
  const real = (await import('../../src/dealgrade.mjs')).loadGradeInputs();
  const changed = await ops.dealPage(client, id, { now: NOW, rest, run: '1', loadGrade: () => ({ ...real, rulesHash: '0123456789abcdef', rules: { ...real.rules, bands: { ...real.rules.bands, fairFrom: 55, strongFrom: 60 } } }) });
  assert.equal(changed.grade.rulesChanged, true);
  assert.equal(changed.grade.overall, null);
  assert.deepEqual([changed.grade.parts.place.band, changed.grade.parts.position.band], [same.grade.parts.place.band, same.grade.parts.position.band], 'the bands they had then');
  const jsx = readFileSync(join(WEB, 'app/deals/[id]/grade.jsx'), 'utf8');
  assert.match(jsx, /The grade rules have changed since this run was saved\./);
  assert.match(jsx, /No overall for this saved run, because the grade rules have changed since it was saved\./);
  assert.match(jsx, /part\.status === 'ok' \? <p className="small muted">Live:/, 'the live note is only for a holder that has a grade');
});

test('a holder that is not a bank says why, and says the typed certificate is not used', async () => {
  const { fake, client, rest } = setup();
  const id = await makeDeal(client, fake, { holderKind: 'other' });
  const p = await ops.dealPage(client, id, { now: NOW, rest });
  assert.equal(p.grade.parts.holder.reason, 'The bank score covers banks only, so a holder that is not a bank cannot be graded on it.');
  assert.equal(p.grade.parts.holder.note, 'The FDIC certificate on the deal is not used, because the holder is not a bank.');
  assert.match(readFileSync(join(WEB, 'app/deals/[id]/grade.jsx'), 'utf8'), /\{part\.note \? /);
});

test('a sparse deal held by a trust, with a certificate typed, does not say every part has too little data: the holder reads "not applicable" on its own row, and the reasons are shown', async () => {
  const { fake, client, rest } = setup();
  const { id } = await ops.createDeal(client, { get: getter({ type: 'retail', metro: '38060' }), by: 'Pat Example' });
  await ops.saveDealInputs(client, { id, get: getter({ id, form: 'deal', holderKind: 'trust', 'v:loan.fdicCert': '99999', 's:loan.fdicCert': 'principal_estimate', 'd:loan.fdicCert': '2026-11-30', ...stale(fake, id) }), by: 'Pat Example' });
  const p = await ops.dealPage(client, id, { now: NOW, rest });
  assert.deepEqual(['place', 'position', 'holder'].map((k) => p.grade.parts[k].status), ['not_enough_data', 'not_enough_data', 'not_applicable']);
  assert.equal(p.grade.graded, false);
  assert.equal(p.grade.provisional, true);
  assert.deepEqual(p.grade.provisionalBecause, ['minShare']);
  const st = gradeStanding(p.grade);
  assert.equal(st.kind, 'none');
  assert.match(st.text, /^Nothing could be graded yet\./);
  assert.doesNotMatch(st.text, /every part|too little data|no part has enough inputs/, 'each part\'s own row says why, including a holder that is not applicable');
  assert.equal(st.showReasons, true);
  assert.equal(st.title, 'Why this is provisional (1)');
  assert.match(p.grade.parts.holder.note, /certificate on the deal is not used/);
});

test('each deal shows its own bank whatever order the rows come back in, and a first row that belongs to another bank is not taken', async () => {
  const { fake, client } = await world();
  fake.candidates.set('fdic:11111', bank('11111', { distress: 0, timing: 0, tier: 'A', score: 80 }));
  const second = await makeDeal(client, fake, { 'v:loan.fdicCert': '11111' });
  const first = [...fake.docs.keys()].find((k) => /^deals\/deal-[0-9a-f]{10}\.json$/.test(k) && k !== `deals/${second}.json`).slice(6, -5);
  const a = bank('99999'), b = bank('11111', { distress: 0, timing: 0, tier: 'A', score: 80 }), stranger = bank('55555', { distress: 22, timing: 12, tier: 'A' });
  for (const [name, rows] of [['in the deals\' order', [a, b]], ['reversed', [b, a]], ['a stranger first', [stranger, b, a]], ['a stranger first, reversed', [stranger, a, b]]]) {
    const rest = { get: async () => rows };
    const l = await ops.dealsList(client, { now: NOW, rest });
    const byCert = Object.fromEntries(l.rows.map((r) => [r.deal.loan.fdicCert.value, r.grade.parts.holder]));
    assert.equal(byCert['99999'].bank.key, 'fdic:99999', name);
    assert.equal(byCert['99999'].points, 68.9, name);
    assert.equal(byCert['11111'].bank.key, 'fdic:11111', name);
    assert.equal(byCert['11111'].points, 25 * 1, `${name}: tier A only (distress and timing 0)`);
    for (const [id, cert, points] of [[first, '99999', 68.9], [second, '11111', 25]]) {
      const p = await ops.dealPage(client, id, { now: NOW, rest });
      assert.equal(p.grade.parts.holder.bank.key, `fdic:${cert}`, `${name}: page`);
      assert.equal(p.grade.parts.holder.points, points, `${name}: page`);
    }
  }
});

test('the list runs the calculator once per deal, however many places use its result', async () => {
  const { fake, client, rest } = await world();
  fake.candidates.set('fdic:11111', bank('11111'));
  await makeDeal(client, fake, { 'v:loan.fdicCert': '11111' });
  await makeDeal(client, fake, { 'v:loan.fdicCert': '11111' });
  let calls = 0;
  const { underwrite, loadUnderwriting } = await import('../../src/underwrite.mjs');
  const l = await ops.dealsList(client, { now: NOW, rest, calculate: (args) => { calls += 1; return underwrite(args); } });
  assert.equal(l.rows.length, 3);
  assert.equal(calls, 3, 'one calculation per deal');
  assert.ok(l.rows.every((r) => r.summary.baseValue > 0 && r.grade.parts.position.status === 'ok'));
  void loadUnderwriting;
});
