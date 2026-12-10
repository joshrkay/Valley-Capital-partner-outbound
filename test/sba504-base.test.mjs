// The SBA 504 base (docs/sba-504.md, "The base"): every 504 loan in the six metros, stored at each standing pull so the web app can run the
// one search over it at any time. Invented names only (test/sba504-fake.mjs); no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeDir, put, loadJson } from './kit.mjs';
import { readJson } from '../src/store.mjs';
import {
  sba504Rules, validateSba504Config, readTable, searchTables, createBase, baseDocuments, writeBase, readBaseDoc, baseRecords, baseNeeds, baseStatusCover, searchBase, standingView, withBanks,
  resolveFilters, closedSince, sba504Paths, sba504BaseRel, readSba504State, readSba504Loans, countsAsActive,
} from '../src/sba504.mjs';
import { runSba504, runSba504Base } from '../src/sources/sba504.mjs';
import { csv, fakeSba, Q1, Q2, ROWS_OLD, ROWS_NOW, INSTITUTIONS, row } from './sba504-fake.mjs';

const config = () => structuredClone(loadJson('config.json').sba504);
const buybox = loadJson('buybox.json');
const metros = loadJson('metros.json');
const rulesWith = (base = {}) => sba504Rules({ config: { ...config(), base: { ...config().base, ...base } }, buybox, metros });
const R = rulesWith();
const NOW = new Date('2026-12-09T12:00:00Z');
const ASOF = '2026-09-30';
const tables = () => [readTable(csv([...ROWS_OLD(), ...ROWS_NOW()]))];
const built = (rules = R) => { const b = createBase(rules, { asOf: ASOF }); for (const t of tables()) b.addTable(t); return b.finish(); };
const docsOf = (rules = R) => baseDocuments(built(rules), { rules, asOf: ASOF, runId: 'r1', now: NOW });
const byCbsa = (docs) => Object.fromEntries(docs.map((d) => [d.cbsa, d]));
const streets = (loans) => loans.map((l) => l.site.street).sort();
const S = { R1: '4417 Quillon Way', R2: '77 Mesa Drive', R3: '5 Quillon Beach Road', R4: '8 Quillon Pass', R5: '3 Quillon Plaza', R6: '12 Quillon Ridge', R7: '1 Quillon Strip', R8: '2 Quillon Harbor',
  R9: '6 Quillon Mesa', R10: '14 Quillon Brand Way', R11: '4 Quillon Salt Road', R12: '16 Quillon Café Row', OLD1: '9 Old Road', OLD2: '10 Old Road' };
const found = (loans) => loans.map((l) => Object.entries(S).find(([, v]) => v === l.site.street)?.[0]).sort();
const DEN = '19740', LA = '31080', AUS = '12420', LV = '29820', PHX = '38060', SD = '41740';

test('the rule file: the base settings are sound as shipped, and an unsound one is refused with every reason', () => {
  assert.deepEqual(validateSba504Config(config()), []);
  assert.deepEqual(config().base.keep, ['active', 'paid-in-full', 'charged-off'], 'active, paid in full and charged off; never cancelled or not funded');
  assert.equal(config().base.closedWithinYears, 5);
  const bad = validateSba504Config({ ...config(), base: { keep: ['nonsense'], closedWithinYears: 0, maxLoansPerDocument: 'x' } });
  assert.equal(bad.length, 3, bad.join('; '));
  assert.match(validateSba504Config({ ...config(), base: undefined }).join(' '), /sba504\.base is required/);
  assert.deepEqual(R.base, { keep: ['active', 'paid-in-full', 'charged-off'], closedWithinYears: 5, maxLoansPerDocument: config().base.maxLoansPerDocument });
  assert.equal(closedSince('2026-09-30', 5), '2021-09-30');
});

test('what the base holds: every industry and size in the metros, active loans and recent paid or charged-off ones; no cancelled loan, nothing old, nothing outside, no borrower name', () => {
  const docs = docsOf();
  assert.deepEqual(docs.map((d) => d.cbsa).sort(), [AUS, DEN, LA, LV, PHX, SD].sort(), 'one document per metro, named by its CBSA code');
  const all = docs.flatMap(baseRecords);
  // R5 (not a hotel), R4 (below $1M) and R7 (above $25M) are in: the base is wider than the standing view. R3 was paid in 2025 (inside five years).
  assert.deepEqual(found(all), ['OLD2', 'R1', 'R10', 'R12', 'R2', 'R3', 'R4', 'R5', 'R7', 'R9'], 'R6 (Boulder), R11 (Utah) outside; OLD1 paid in 2019 and R8 charged off in 2021-05 are older than the window');
  assert.deepEqual(byCbsa(docs)[DEN].counts, { loans: 6, byStatus: { EXEMPT: 6 } });
  assert.equal(byCbsa(docs)[LA].counts.byStatus.PIF, 1);
  const json = JSON.stringify(docs);
  for (const name of ['Zephyrine', 'Quillon Old', 'BorrName']) assert.ok(!json.includes(name), `the base holds no borrower name ("${name}")`);
  const rec = baseRecords(byCbsa(docs)[DEN]).find((l) => l.site.street === S.R1);
  assert.deepEqual(rec.metro, { cbsa: DEN, label: 'Denver' });
  assert.match(rec.id, /^sba504:[0-9a-f]{20}$/);
  assert.equal(rec.site.street, S.R1, 'the site fields are kept, as the standing view keeps them');
  assert.ok(!('contentHash' in rec) && !('firstSeenAsOf' in rec));
  for (const d of docs) { assert.equal(d.contextOnly, true); assert.match(d.note, /principals only/i); assert.equal(d.asOf, ASOF); assert.equal(d.keep.closedSince, '2021-09-30'); }
});

test('the years and the statuses are the rule file\'s: a longer window keeps the older charge-off, a shorter one drops the recent payoff, and a group left out is left out', () => {
  assert.ok(found(docsOf(rulesWith({ closedWithinYears: 6 })).flatMap(baseRecords)).includes('R8'), 'charged off 2021-05-01 is inside six years');
  assert.ok(!found(docsOf(rulesWith({ closedWithinYears: 1 })).flatMap(baseRecords)).includes('R3'), 'paid 2025-02-02 is outside one year');
  const activeOnly = found(docsOf(rulesWith({ keep: ['active'] })).flatMap(baseRecords));
  assert.ok(!activeOnly.includes('R3') && !activeOnly.includes('R8') && activeOnly.includes('R1'));
  const cancelled = sba504Rules({ config: { ...config(), base: { ...config().base, keep: ['active', 'cancelled'] } }, buybox, metros });
  const t = [readTable(csv([row({ BorrStreet: 'C1 Road', LoanStatus: 'CANCLD' }), row({ BorrStreet: 'C2 Road', LoanStatus: 'NOT FUNDED', BorrName: 'Other' }), row({ BorrStreet: 'A1 Road', BorrName: 'Third' })]))];
  const b = createBase(cancelled, { asOf: ASOF }); t.forEach((x) => b.addTable(x));
  assert.equal(b.finish().counts.kept, 3, 'a group the rule file lists is kept whole, with no date test');
  const none = createBase(R, { asOf: ASOF }); t.forEach((x) => none.addTable(x));
  assert.equal(none.finish().counts.kept, 1, 'and without it, cancelled and not funded are never kept');
  const undated = createBase(R, { asOf: ASOF }); undated.addTable(readTable(csv([row({ LoanStatus: 'PIF', PaidInFullDate: '' })])));
  assert.deepEqual([undated.finish().counts.undated], [1], 'a paid loan with no paid date is counted, not kept');
});

test('the cap: a metro over it fails the base step with its name and count, nothing is cut short, and nothing is written', () => {
  const small = rulesWith({ maxLoansPerDocument: 5 });
  assert.throws(() => docsOf(small), (e) => /Denver \(6\)/.test(e.message) && /maxLoansPerDocument \(5\)/.test(e.message) && !/Zephyrine|Quillon/.test(e.message));
  const dir = makeDir();
  assert.throws(() => docsOf(small));
  assert.equal(readBaseDoc({ dir, cbsa: DEN }), null);
  assert.equal(docsOf(rulesWith({ maxLoansPerDocument: 6 })).length, 6, 'at the cap is fine');
});

test('writing: a re-read of the same file rewrites nothing; the database path rule accepts every base path', () => {
  const dir = makeDir();
  const docs = docsOf();
  assert.equal(writeBase(dir, docs).written, 6);
  assert.equal(writeBase(dir, docsOf()).written, 0, 'same content, only the stamp differs');
  assert.deepEqual(readBaseDoc({ dir, cbsa: DEN }), docs.find((d) => d.cbsa === DEN));
  const rule = /^[A-Za-z0-9_][A-Za-z0-9_./-]*$/;   // supabase/migrations/20261113180000_platform_foundation.sql, documents.path
  for (const m of metros.metros) { const p = sba504BaseRel(m.cbsa); assert.ok(rule.test(p) && !/\.\./.test(p) && !/\.jsonl$/.test(p), p); }
  assert.equal(sba504BaseRel(DEN), 'sba504/base/19740.json');
  assert.equal(sba504Paths(dir).baseDoc(DEN), join(dir, 'sba504', 'base', '19740.json'));
  assert.throws(() => sba504BaseRel('../x'), /not a CBSA/);
});

// ---- Searching over the base ---------------------------------------------------------------------------------------------------------
const docMap = () => byCbsa(docsOf());
const over = (input, extra = {}) => searchBase({ docs: docMap(), input, rules: R, institutions: INSTITUTIONS, ...extra });
const raw = (input) => searchTables(tables(), input, { rules: R, institutions: INSTITUTIONS });
const SAME = ['loans', 'perBank', 'review', 'setAside', 'totals'];
const byId = (r) => ({ ...r, loans: [...r.loans].sort((a, b) => (a.id < b.id ? -1 : 1)) });
const stagesFrom = (c) => ({ status: c.status, size: c.size, approved: c.approved, chargedOff: c.chargedOff, brand: c.brand, lender: c.lender });

test('the search over the base returns the same result as over the raw rows: loans, per-bank summary, review list, totals and the stage counts from status on', () => {
  for (const input of [{}, { brand: 'Example Inns' }, { min: 500000, max: 10000000 }, { approvedFrom: 2018, approvedTo: 2019 }, { lender: 'fdic:101' }, { lender: 'Sample Mesa Bank' }, { naics: '445', min: 0, max: 5000000 },
    { metro: 'denver,las vegas', min: 0, max: 99000000 }, { state: 'CO', county: 'Denver' }, { state: 'TX', county: 'Travis', min: 0 }, { sector: 'hospitality', min: 0, max: 99000000 }]) {
    const a = byId(over(input)), b = byId(raw(input));
    assert.equal(a.status, 'ok', JSON.stringify(input));
    for (const k of SAME) assert.deepEqual(a[k], b[k], `${k} for ${JSON.stringify(input)}`);
    assert.deepEqual(stagesFrom(a.counts), stagesFrom(b.counts), `stages for ${JSON.stringify(input)}`);
    assert.deepEqual(a.filters, b.filters);
  }
});

test('default filters over the base reproduce the standing view exactly: the same loans, the same banks, the same review list', async () => {
  const dir = makeDir(); put(dir, 'sources/fdic/institutions.json', INSTITUTIONS);
  const site = fakeSba({ quarters: [Q1()] });
  const r = await runSba504({ dir, sba504: { ...config(), minIntervalMs: 0 }, buybox, metros, fetchImpl: site.fetchImpl, now: NOW, sleep: async () => {}, nowMs: () => 0 });
  assert.equal(r.outcome, 'ok', JSON.stringify(r));
  const docs = Object.fromEntries(metros.metros.map((m) => [m.cbsa, readBaseDoc({ dir, cbsa: m.cbsa })]));
  assert.ok(Object.values(docs).every(Boolean), 'the standing pull stored every metro\'s base');
  const stored = readSba504Loans(dir), state = readSba504State(dir);
  const standing = standingView({ loans: stored, state, rules: R, institutions: INSTITUTIONS });
  const viaBase = searchBase({ docs, input: {}, rules: R, institutions: INSTITUTIONS });
  assert.equal(viaBase.status, 'ok');
  assert.deepEqual(viaBase.loans.map((l) => l.id).sort(), standing.loans.map((l) => l.id).sort());
  assert.deepEqual(found(viaBase.loans), ['R1', 'R10', 'R12', 'R2', 'R9'], 'hotels, $1M to $25M, active, in the six metros');
  const strip = (l) => { const { contentHash, contextOnly, _source, firstSeenAsOf, firstRunId, lastSeenAsOf, updatedAsOf, previousStatus, statusChangedAsOf, ...rest } = l; return rest; };
  assert.deepEqual([...viaBase.loans].sort((a, b) => (a.id < b.id ? -1 : 1)), [...standing.loans].map(strip).sort((a, b) => (a.id < b.id ? -1 : 1)), 'the same records, field for field');
  assert.deepEqual(viaBase.perBank, standing.perBank);
  assert.deepEqual(viaBase.review, standing.review);
  assert.deepEqual(viaBase.totals, standing.totals);
  assert.deepEqual(standing.loans.map((l) => l.firstMortgageDollars), [...standing.loans.map((l) => l.firstMortgageDollars)].sort((a, b) => b - a), 'the standing view lists the largest first mortgage first');
  assert.ok(standing.loans.every((l) => countsAsActive(l, R, state.asOf)));
  assert.equal(viaBase.coverage.complete, true);
});

test('a search whose place reaches outside the stored metros is not answered: a typed result names what is outside, never a partial list', () => {
  const state = over({ state: 'CO' });
  assert.equal(state.status, 'outside');
  assert.deepEqual(state.reasons.map((r) => [r.kind, r.what]), [['place', 'CO']]);
  assert.match(state.message, /full file/);
  assert.ok(!('loans' in state), 'no loans at all, not even the part the base holds');
  const county = over({ state: 'CO', county: 'Denver,Boulder,Weld' });
  assert.equal(county.status, 'outside');
  assert.deepEqual(county.reasons.map((r) => r.what), ['Boulder, CO', 'Weld, CO'], 'names the counties outside, not Denver');
  assert.match(county.reasons[0].text, /Boulder County, CO is not in one of the six metros/);
  assert.equal(over({ state: 'UT' }).status, 'outside');
  assert.equal(over({ state: 'CO', county: 'Denver,Jefferson' }).status, 'ok', 'counties inside a metro are answered');
  assert.deepEqual(baseNeeds(resolveFilters({ state: 'CO', county: 'Denver,Jefferson' }, R), R), { cbsas: [DEN], outside: [] });
  assert.deepEqual(baseNeeds(resolveFilters({ metro: 'Denver,31080' }, R), R).cbsas.sort(), [DEN, LA].sort());
});

test('a metro whose document is missing is outside too, by name; a refused filter is still a plain error', () => {
  const docs = docMap(); delete docs[DEN];
  const r = searchBase({ docs, input: { metro: 'Denver,Las Vegas' }, rules: R, institutions: INSTITUTIONS });
  assert.equal(r.status, 'outside');
  assert.deepEqual(r.reasons.map((x) => [x.kind, x.what]), [['missing', 'Denver']]);
  assert.throws(() => over({ metro: 'Atlantis' }), /not a metro in metros\.json/);
  assert.throws(() => over({ min: 'lots' }), /dollar amount/);
  assert.throws(() => over({ bogus: 1 }), /Unknown filter/);
});

test('statuses: the base answers active; paid or charged off only for the stored years, and says so; cancelled it does not hold', () => {
  const pif = over({ status: 'paid-in-full', min: 0 });
  assert.equal(pif.status, 'ok');
  assert.deepEqual(found(pif.loans), ['R3'], 'OLD1, paid in 2019, is older than the stored window and is not here');
  assert.equal(pif.coverage.complete, false);
  assert.match(pif.coverage.limits[0], /Only loans paid in full since 2021-09-30 are stored/);
  assert.equal(over({ status: 'paid-in-full', min: 0, approvedFrom: 2022 }).coverage.complete, true, 'a loan cannot be paid before it is approved: from 2022 the window covers it');
  assert.equal(over({ status: 'charged-off', min: 0, chargedOffFrom: 2022 }).coverage.complete, true);
  assert.equal(over({ status: 'charged-off', min: 0 }).coverage.complete, false);
  assert.equal(over({ metro: 'Denver' }).coverage.complete, true, 'active is always complete');
  const cancelled = over({ status: 'cancelled' });
  assert.equal(cancelled.status, 'outside');
  assert.deepEqual(cancelled.reasons.map((r) => [r.kind, r.what]), [['status', 'cancelled']]);
  const all = over({ status: 'all', min: 0, max: 9e9 });
  assert.equal(all.status, 'ok');
  assert.equal(all.coverage.complete, false);
  assert.match(all.coverage.limits[0], /Cancelled and unfunded loans/);
  assert.deepEqual(baseStatusCover(resolveFilters({}, R), { groups: ['active'], closedSince: '2021-09-30' }), { outside: [], limits: [], complete: true });
});

test('withBanks adds each loan\'s matched bank and match status for display', () => {
  const r = over({});
  const w = withBanks(r.loans, { institutions: INSTITUTIONS });
  const byStreet = Object.fromEntries(w.map((l) => [l.site.street, [l.bank, l.lenderMatch]]));
  assert.deepEqual(byStreet[S.R1], ['fdic:101', 'matched']);
  assert.deepEqual(byStreet[S.R9], [null, 'ambiguous']);
});

// ---- The pull stores it; the cache rebuilds it -------------------------------------------------------------------------------------
const pull = (dir, site, extra = {}) => runSba504({ dir, sba504: { ...config(), minIntervalMs: 0, ...(extra.cfg ?? {}) }, buybox, metros, fetchImpl: site.fetchImpl, now: NOW, sleep: async () => {}, nowMs: () => 0, ...extra });
const world = () => { const dir = makeDir(); put(dir, 'sources/fdic/institutions.json', INSTITUTIONS); return dir; };

test('a standing pull stores the base beside the standing view and records it in the state; the next pull of the same file does nothing; a store from before the base is pulled once more', async () => {
  const dir = world(); const site = fakeSba({ quarters: [Q1()] });
  const r = await pull(dir, site);
  assert.equal(r.outcome, 'ok');
  assert.equal(r.base.loans, 10);
  assert.equal(site.downloads(), 2);
  const st = readSba504State(dir);
  assert.equal(st.base.asOf, ASOF);
  assert.deepEqual(st.base.metros.map((m) => m.cbsa).sort(), [AUS, DEN, LA, LV, PHX, SD].sort());
  assert.ok(st.base.metros.every((m) => m.bytes > 0));
  assert.equal(st.base.error, null);
  assert.equal(st.base.rows.kept, 10);
  assert.equal((await pull(dir, site)).action, 'unchanged');
  assert.equal(site.downloads(), 2, 'nothing was downloaded');
  // A store pulled before the base existed: same as-of date, no base in the state.
  const { base: _gone, ...old } = readSba504State(dir);
  put(dir, 'sba504/state.json', old);
  const again = await pull(dir, site);
  assert.equal(again.action, 'pulled', 'the base is missing, so the files are read once more');
  assert.equal(site.downloads(), 4);
  assert.ok(readSba504State(dir).base.asOf);
  assert.equal(again.added, 0, 'the standing view had nothing new');
});

test('a base over the cap fails the base step loudly: the standing view is still written, the run is marked failed, and the state says the base is not of this file', async () => {
  const dir = world(); const site = fakeSba({ quarters: [Q1()] });
  const r = await pull(dir, site, { cfg: { base: { ...config().base, maxLoansPerDocument: 5 } } });
  assert.equal(r.outcome, 'failed');
  assert.match(r.errors.join(' '), /Denver \(6\).*maxLoansPerDocument/);
  assert.ok(Object.keys(readSba504Loans(dir)).length > 0, 'the standing view was written');
  const st = readSba504State(dir);
  assert.equal(st.asOf, ASOF);
  assert.match(st.base.error, /Denver \(6\)/);
  assert.equal(st.base.failedAsOf, ASOF);
  assert.equal(readBaseDoc({ dir, cbsa: DEN }), null, 'no partial base');
  const next = await pull(dir, site, { cfg: { base: { ...config().base, maxLoansPerDocument: 5 } } });
  assert.equal(next.action, 'unchanged', 'a base that failed for this same as-of date is not downloaded again by a refresh (it would fail the same way)');
  assert.equal(next.baseFailedForThisFile, true);
  assert.match(next.notes.join(' '), /failed for this same file.*force the pull/);
  assert.equal(site.downloads(), 2, 'nothing was downloaded');
  const forced = await pull(dir, site, { force: true });
  assert.equal(forced.action, 'pulled', 'forced, it tries again');
});

test('the second quarter: loans that were paid off stay in the base with their new status; a loan the file no longer lists leaves it', async () => {
  const dir = world(); const site = fakeSba({ quarters: [Q1(), Q2()] });
  await pull(dir, site);
  site.state.q = 1;
  const r = await pull(dir, site, { now: new Date('2027-01-20T12:00:00Z') });
  assert.equal(r.outcome, 'ok', JSON.stringify(r));
  const den = baseRecords(readBaseDoc({ dir, cbsa: DEN }));
  assert.equal(den.find((l) => l.site.street === S.R1).status, 'PIF', 'R1 was paid off in the new file');
  assert.ok(!den.some((l) => l.site.street === S.R12), 'R12 is not in the new file');
  assert.ok(den.some((l) => l.site.street === '99 Quillon Newtown'));
  assert.equal(readBaseDoc({ dir, cbsa: DEN }).asOf, '2026-12-31');
});

test('the base is rebuilt from the cached raw files with no request at all, and touches nothing else', () => {
  const dir = world();
  const cache = join(makeDir(), 'cache', 'sba504'); mkdirSync(join(cache, ASOF), { recursive: true });
  const q = Q1();
  writeFileSync(join(cache, ASOF, 'FOIA_504_FY1991_FY2009_asof_260930.csv'), csv(q.old));
  writeFileSync(join(cache, ASOF, 'FOIA_504_FY2010_Present_asof_260930.csv'), csv(q.now));
  put(dir, 'sba504/state.json', { asOf: ASOF, baselineAsOf: ASOF, lastPull: { rows: 1 } });
  const r = runSba504Base({ dir, sba504: config(), buybox, metros, cacheDir: cache, now: NOW });
  assert.equal(r.asOf, ASOF); assert.equal(r.written, 6); assert.equal(r.counts.kept, 10);
  const st = readSba504State(dir);
  assert.deepEqual([st.asOf, st.lastPull.rows, st.base.asOf], [ASOF, 1, ASOF], 'the standing view\'s own state is kept');
  assert.equal(readSba504Loans(dir) && Object.keys(readSba504Loans(dir)).length, 0, 'the standing loans are not written');
  assert.deepEqual(found(baseRecords(readJson(sba504Paths(dir).baseDoc(DEN)))), ['OLD2', 'R1', 'R10', 'R12', 'R5', 'R9']);
  assert.throws(() => runSba504Base({ dir, sba504: config(), buybox, metros, cacheDir: join(dir, 'nowhere') }), /No cached file/);
});
