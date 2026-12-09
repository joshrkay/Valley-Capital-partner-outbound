// A lender named as a person is counted and never named (docs/sba-504.md): withheld in the loans, a saved search, the base and the command
// line's output, and refused as a filter. Invented names only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO, makeDir, put, loadJson } from './kit.mjs';
import { runSba504, runSba504Search } from '../src/sources/sba504.mjs';
import { readSba504Loans, sba504Paths, readBaseDoc, resolveFilters, sba504Rules, parseFilters, searchBase, standingView, readSba504State, isPersonLender } from '../src/sba504.mjs';
import { PERSON_WITHHELD } from '../src/lenders.mjs';
import { fakeSba, Q1, INSTITUTIONS, row } from './sba504-fake.mjs';

const PERSON = 'Zelda Quentin Marbury';
const NOW = new Date('2026-12-09T12:00:00Z');
const cfg = () => ({ ...structuredClone(loadJson('config.json').sba504), minIntervalMs: 0 });
const buybox = loadJson('buybox.json'), metros = loadJson('metros.json');
const R = sba504Rules({ config: cfg(), buybox, metros });
const withPerson = () => { const q = Q1(); q.now = [...q.now, row({ BorrName: 'Zephyrine Person Loan LLC', BorrStreet: '31 Quillon Person Lane', ThirdPartyLender_Name: PERSON, ThirdPartyLender_City: 'Anytown', ThirdPartyLender_State: 'CO' })]; return q; };

test('a person named as lender is stored as the withheld marker in the loans, a saved search and the base, and still counts', async () => {
  const dir = makeDir(); put(dir, 'sources/fdic/institutions.json', INSTITUTIONS);
  const site = fakeSba({ quarters: [withPerson()] });
  const common = { dir, sba504: cfg(), buybox, metros, fetchImpl: site.fetchImpl, now: NOW, sleep: async () => {}, nowMs: () => 0 };
  assert.equal(isPersonLender(PERSON), true);
  assert.equal(isPersonLender('Example Hill Country Bank'), false);
  const r = await runSba504(common);
  assert.equal(r.outcome, 'ok', JSON.stringify(r));
  const s = await runSba504Search({ ...common, filters: { state: 'CO', status: 'all' }, name: 'colorado' });
  assert.equal(s.saved.stored, true);
  const files = [sba504Paths(dir).loans, join(dir, 'sba504', 'searches', 'colorado.json'), sba504Paths(dir).baseDoc('19740'), sba504Paths(dir).review, sba504Paths(dir).state];
  for (const f of files) assert.ok(!readFileSync(f, 'utf8').includes(PERSON), `${f} names the person`);
  const loan = Object.values(readSba504Loans(dir)).find((l) => l.site.street.includes('Person Lane'));
  assert.equal(loan.lender.name, PERSON_WITHHELD, 'the loan still counts, with the marker');
  assert.equal(readBaseDoc({ dir, cbsa: '19740' }).loans.find((l) => l.site.street.includes('Person Lane')).lender.name, PERSON_WITHHELD);
  const saved = JSON.parse(readFileSync(files[1], 'utf8')).loans.find((l) => l.site.street.includes('Person Lane'));
  assert.equal(saved.lender.name, PERSON_WITHHELD);
  assert.equal(saved.lenderMatch, 'set-aside');
  const st = standingView({ loans: readSba504Loans(dir), state: readSba504State(dir), rules: R, institutions: INSTITUTIONS });
  assert.equal(st.totals.setAside, 1, 'counted as set aside, not as an unmatched lender');
  assert.equal(st.review.some((e) => e.name === PERSON_WITHHELD), false, 'and not in the review list');
  const docs = { 19740: readBaseDoc({ dir, cbsa: '19740' }) };
  assert.equal(searchBase({ docs, input: { metro: 'Denver' }, rules: R, institutions: INSTITUTIONS }).totals.setAside, 1);
  // The command line's printed list.
  const cli = (...a) => execFileSync(process.execPath, [join(REPO, 'cli.mjs'), ...a], { env: { ...process.env, OUTBOUND_DATA_DIR: dir }, encoding: 'utf8' });
  assert.ok(!cli('sba504', 'loans', '--metro', 'Denver').includes(PERSON));
  assert.ok(cli('sba504', 'loans', '--metro', 'Denver').includes(PERSON_WITHHELD));
  assert.ok(!cli('sba504', 'searches', '--name', 'colorado', '--principals').includes(PERSON));
});

test('a stored loan from before the rule is withheld on the way out, and a lender filter that reads as a person is refused everywhere', () => {
  const old = { id: 'sba504:x', status: 'EXEMPT', lastSeenAsOf: '2026-09-30', projectState: 'CO', projectCounty: 'DENVER', naics: { code: '721110' }, lender: { name: PERSON, city: 'Anytown', state: 'CO' }, firstMortgageDollars: 2e6 };
  const v = standingView({ loans: { x: old }, state: { asOf: '2026-09-30' }, rules: R, institutions: INSTITUTIONS });
  assert.equal(v.loans[0].lender.name, PERSON_WITHHELD);
  assert.throws(() => resolveFilters({ lender: PERSON }, R), /reads as a person/);
  assert.doesNotThrow(() => resolveFilters({ lender: 'fdic:101' }, R));
  assert.doesNotThrow(() => resolveFilters({ lender: 'Example Hill Country Bank' }, R));
  assert.doesNotThrow(() => parseFilters({ lender: PERSON }), 'parseFilters checks the form; the person test is in resolveFilters, which every caller runs');
});
