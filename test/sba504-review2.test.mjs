// The second SBA 504 review (the base and the search page): a saved search stored before the person-lender rule, the lender filter's punctuation
// bypass, names that read like a person's but are a bank's, a queued search that would replace a saved one, and a base that failed for one file.
// Invented names only (test/sba504-fake.mjs); no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeDir, put, loadJson } from './kit.mjs';
import { readJson, readJsonl, writeJson } from '../src/store.mjs';
import { runSba504, runSba504Search } from '../src/sources/sba504.mjs';
import {
  sba504Rules, resolveFilters, jobParams, lenderPolicy, lenderMatcher, searchTables, readTable, withheldSearch, readSearch, searchPath, listSearches, readSba504Loans, saveSearch,
  readBaseDoc, standingView, readSba504State, filtersFromFlags,
} from '../src/sba504.mjs';
import { PERSON_WITHHELD } from '../src/lenders.mjs';
import { fakeSba, Q1, INSTITUTIONS, row, csv } from './sba504-fake.mjs';

const PERSON = 'Zelda Quentin Marbury';
const NOW = new Date('2026-12-09T12:00:00Z');
const cfg = () => ({ ...structuredClone(loadJson('config.json').sba504), minIntervalMs: 0 });
const buybox = loadJson('buybox.json'), metros = loadJson('metros.json');
const R = sba504Rules({ config: cfg(), buybox, metros });
const personRow = (over = {}) => row({ BorrName: 'Zephyrine Person Loan LLC', BorrStreet: '31 Quillon Person Lane', ThirdPartyLender_Name: PERSON, ThirdPartyLender_City: 'Anytown', ThirdPartyLender_State: 'CO', ...over });
const withRow = (r) => { const q = Q1(); q.now = [...q.now, r]; return q; };
const common = (dir, site, extra = {}) => ({ dir, sba504: cfg(), buybox, metros, fetchImpl: site.fetchImpl, now: NOW, sleep: async () => {}, nowMs: () => 0, ...extra });
const world = (inst = INSTITUTIONS) => { const dir = makeDir(); put(dir, 'sources/fdic/institutions.json', inst); return dir; };

// A saved search as the code stored it before the person-lender rule: the person's name in a loan and in the filters.
const oldSaved = (name = 'old') => ({ name, builtAt: '2026-12-01T00:00:00.000Z', runId: 'r0', asOf: '2026-09-30', contextOnly: true, note: 'n', area: 'a', notes: [],
  filters: { given: { lender: PERSON }, standing: false, sectors: ['hospitality'], naicsPrefixes: ['7211'], place: { metros: ['19740'] }, firstMortgage: { minUsd: 1e6, maxUsd: 25e6 }, statuses: ['all'], approved: { from: null, to: null }, chargedOff: { from: null, to: null }, lender: 'zelda quentin marbury', brand: null },
  counts: { projects: 1, firstMortgageDollars: 2500000 }, perBank: [], review: [], setAside: [],
  loans: [{ id: 'sba504:x', status: 'EXEMPT', lender: { name: PERSON, city: 'Anytown', state: 'CO' }, projectState: 'CO', firstMortgageDollars: 2500000, site: { street: '1 Quillon Way' }, bank: null, lenderMatch: 'set-aside' }] });

test('W1: a saved search stored before the rule is withheld on every read, and a standing pull rewrites it without the name', async () => {
  const dir = world(), site = fakeSba({ quarters: [Q1()] });
  writeJson(searchPath(dir, 'old'), oldSaved());
  const lenders = lenderPolicy({ institutions: INSTITUTIONS });
  const shown = withheldSearch(readSearch({ dir, name: 'old' }), lenders);
  assert.equal(shown.loans[0].lender.name, PERSON_WITHHELD);
  assert.ok(!JSON.stringify(shown).includes('Marbury'), 'no name in the loans or the filters');
  assert.equal(shown.filters.given.lender, PERSON_WITHHELD, 'the description still says a lender filter was given (N3: the value is replaced by the marker, not deleted)');
  assert.equal(shown.filters.lender, PERSON_WITHHELD);
  assert.ok(JSON.stringify(readSearch({ dir, name: 'old' })).includes('Marbury'), 'the helper does not touch the stored file');
  const r = await runSba504(common(dir, site));
  assert.equal(r.outcome, 'ok');
  assert.ok(!readFileSync(searchPath(dir, 'old'), 'utf8').includes('Marbury'), 'after a pull the stored document holds none');
  assert.match(r.notes.join(' '), /1 saved search\(es\) held a person's name/);
  // The same on an unchanged refresh.
  writeJson(searchPath(dir, 'old'), oldSaved());
  const again = await runSba504(common(dir, site));
  assert.equal(again.action, 'unchanged');
  assert.ok(!readFileSync(searchPath(dir, 'old'), 'utf8').includes('Marbury'));
  // The command line.
  const cliOut = (await import('node:child_process')).execFileSync(process.execPath, [join(process.cwd(), 'cli.mjs'), 'sba504', 'searches', '--name', 'old', '--principals'], { env: { ...process.env, OUTBOUND_DATA_DIR: dir }, encoding: 'utf8' });
  assert.ok(!cliOut.includes('Marbury'));
});

test('W2: the lender filter\'s refusal cannot be bypassed by punctuation, and a refusal logs, queues and stores nothing', async () => {
  const forms = ['Zelda Quentin (Marbury)', 'ZELDA/QUENTIN MARBURY', 'Zelda Quentin Marbury:', 'zelda  quentin, marbury', PERSON];
  for (const f of forms) assert.throws(() => resolveFilters({ lender: f }, R), /reads as a person/, f);
  assert.throws(() => jobParams({ filters: { lender: forms[0] }, name: 'x' }, R), /reads as a person/);
  const dir = world(), site = fakeSba({ quarters: [withRow(personRow())] });
  for (const f of forms) await assert.rejects(() => runSba504Search(common(dir, site, { filters: { lender: f }, name: 'bypass' })), /reads as a person/);
  assert.deepEqual([site.state.calls.length, existsSync(join(dir, 'sources', 'runs.jsonl')), listSearches(dir)], [0, false, []], 'nothing requested, logged or stored');
  // And a person's loan never matches a name filter, whatever the filter says.
  const t = readTable(csv([personRow()]));
  const res = searchTables([t], { lender: 'Example Hill Country Bank', status: 'all', state: 'CO' }, { rules: R, institutions: INSTITUTIONS });
  assert.equal(res.loans.length, 0);
  const all = searchTables([t], { status: 'all', state: 'CO' }, { rules: R, institutions: INSTITUTIONS });
  assert.equal(all.loans[0].lender.name, PERSON_WITHHELD);
});

// Banks whose names read like a person's.
const BANKS = { ...INSTITUTIONS, 301: { NAME: 'Zelda Marbury', CITY: 'Anytown', STALP: 'CO' }, 302: { NAME: 'Quentin Harbor', CITY: 'Bayville', STALP: 'AZ' }, 303: { NAME: 'Quentin Harbor', CITY: 'Bayville', STALP: 'AZ' } };
const bankRow = (name, city, state, street) => row({ BorrName: `Zephyrine ${street} LLC`, BorrStreet: street, ThirdPartyLender_Name: name, ThirdPartyLender_City: city, ThirdPartyLender_State: state });

test('W3: a person-looking name that is exactly one bank under the engine\'s rule is a bank; one that fails the state, is ambiguous, or has no bank stays withheld; an alias wins first', () => {
  const rows = [
    bankRow('ZELDA MARBURY', 'Anytown', 'CO', '1 Quillon Agree'),      // one bank, state and city agree: recovered
    bankRow('ZELDA MARBURY', 'Anytown', 'TX', '2 Quillon Wrong'),      // the state rules the bank out: withheld
    bankRow('QUENTIN HARBOR', 'Bayville', 'AZ', '3 Quillon Twin'),     // two banks of that name: ambiguous, withheld
    bankRow('PAT NOBODY EXAMPLE', 'Anytown', 'CO', '4 Quillon None'),  // no bank: withheld
    bankRow('PAT ALIASED EXAMPLE', 'Anytown', 'CO', '5 Quillon Alias'), // an alias: wins
  ];
  const aliases = { 'fdic:101': ['Pat Aliased Example'] };
  const t = readTable(csv(rows));
  const res = searchTables([t], { status: 'all', state: 'CO,TX,AZ' }, { rules: R, institutions: BANKS, aliases });
  const by = Object.fromEntries(res.loans.map((l) => [l.site.street, l]));
  assert.equal(by['1 Quillon Agree'].lender.name, 'ZELDA MARBURY', 'recovered: stored under its own name');
  for (const s of ['2 Quillon Wrong', '3 Quillon Twin', '4 Quillon None']) assert.equal(by[s].lender.name, PERSON_WITHHELD, s);
  assert.equal(by['5 Quillon Alias'].lender.name, 'PAT ALIASED EXAMPLE', 'an alias wins');
  assert.equal(res.perBank.get('fdic:301').projects, 1, 'filed under the bank');
  assert.equal(res.perBank.get('fdic:101').projects, 1, 'and the aliased one under its bank');
  assert.equal(res.totals.setAside, 3);
  // The filter refusal follows the same rule.
  assert.doesNotThrow(() => resolveFilters({ lender: 'Zelda Marbury' }, R, { lenders: lenderMatcher({ institutions: BANKS }).policy }));
  assert.throws(() => resolveFilters({ lender: 'Zelda Marbury' }, R), /reads as a person/, 'with no institution list the name is a person\'s');
  assert.throws(() => resolveFilters({ lender: 'Pat Nobody Example' }, R, { lenders: lenderMatcher({ institutions: BANKS, aliases }).policy }), /reads as a person/);
  assert.doesNotThrow(() => resolveFilters({ lender: 'Pat Aliased Example' }, R, { lenders: lenderMatcher({ institutions: BANKS, aliases }).policy }));
  // A stored loan holding the real name is shown as the bank's once the policy knows the bank; the marker, once stored, stays.
  const p = lenderPolicy({ institutions: BANKS });
  assert.equal(p.shown('ZELDA MARBURY', 'Anytown', 'CO'), 'ZELDA MARBURY');
  assert.equal(p.shown('ZELDA MARBURY', 'Anytown', 'TX'), PERSON_WITHHELD);
  assert.equal(p.shown(PERSON_WITHHELD, 'Anytown', 'CO'), PERSON_WITHHELD);
});

test('W3: through a standing pull the recovered bank is stored under its name, in the loans and the base, and its bank file counts it', async () => {
  const dir = world(BANKS), site = fakeSba({ quarters: [withRow(bankRow('ZELDA MARBURY', 'Anytown', 'CO', '1 Quillon Agree'))] });
  const r = await runSba504(common(dir, site));
  assert.equal(r.outcome, 'ok');
  const stored = Object.values(readSba504Loans(dir)).find((l) => l.site.street === '1 Quillon Agree');
  assert.equal(stored.lender.name, 'ZELDA MARBURY');
  assert.ok(readBaseDoc({ dir, cbsa: '19740' }).loans.some((l) => l.lender.name === 'ZELDA MARBURY'));
  assert.equal(readJson(join(dir, 'sba504', 'banks', 'fdic-301.json'), null)?.counts.projects, 1);
});

test('W4: a saved search is never replaced by accident: the search, the saver and a queued job refuse a taken name; --overwrite replaces', async () => {
  const dir = world(), site = fakeSba({ quarters: [Q1()] });
  const first = await runSba504Search(common(dir, site, { filters: { state: 'UT' }, name: 'utah' }));
  assert.equal(first.saved.stored, true);
  const calls = site.state.calls.length;
  const second = await runSba504Search(common(dir, site, { filters: { state: 'UT' }, name: 'utah' }));
  assert.equal(second.outcome, 'failed');
  assert.match(second.errors[0], /A saved search named "utah" already exists\. Nothing was read or stored/);
  assert.equal(site.state.calls.length, calls, 'refused before any request');
  assert.equal(readSearch({ dir, name: 'utah' }).runId, first.runId, 'the stored search is untouched');
  const direct = saveSearch({ dir, name: 'utah', result: { loans: [], filters: first.result.filters, counts: {}, totals: {}, perBank: new Map(), review: [], setAside: [] }, asOf: 'x', runId: 'z', now: NOW, rules: R, match: () => ({}) });
  assert.deepEqual([direct.stored, direct.kind], [false, 'exists']);
  const over = await runSba504Search(common(dir, site, { filters: { state: 'UT' }, name: 'utah', overwrite: true }));
  assert.equal(over.saved.stored, true);
  assert.notEqual(readSearch({ dir, name: 'utah' }).runId, first.runId);
  assert.doesNotThrow(() => filtersFromFlags({ state: 'UT', save: 'utah', overwrite: true }));
});

test('W9: a base that failed for this as-of date is not downloaded again by a refresh; force tries again', async () => {
  const dir = world(), site = fakeSba({ quarters: [Q1()] });
  const small = { base: { ...cfg().base, maxLoansPerDocument: 5 } };
  const r = await runSba504(common(dir, site, { sba504: { ...cfg(), ...small } }));
  assert.equal(r.outcome, 'failed');
  const downloads = site.downloads();
  const next = await runSba504(common(dir, site, { sba504: { ...cfg(), ...small } }));
  assert.deepEqual([next.action, next.baseFailedForThisFile, site.downloads()], ['unchanged', true, downloads]);
  assert.match(next.baseError, /Denver \(6\)/);
  const forced = await runSba504(common(dir, site, { force: true }));
  assert.equal(forced.action, 'pulled');
  assert.equal(readSba504State(dir).base.error, null);
});
