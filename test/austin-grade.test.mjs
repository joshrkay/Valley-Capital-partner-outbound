// The Austin facts are display only: dealgrade.json is untouched (its rule hash and its file hash are pinned), the grade code never names Austin, permits, supply or place/, no deal
// field was added for Austin, and a deal grades identically with its county and ZIP set to Austin's and with Austin's documents stored.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { makeDir, put } from './kit.mjs';
import { FIELDS } from '../src/dealfields.mjs';
import { loadGradeInputs, gradeDeal } from '../src/dealgrade.mjs';
import { underwrite, loadUnderwriting } from '../src/underwrite.mjs';
import { gradeHotel, gradeHotelComps, gradeHotelBank } from './deal-kit.mjs';
import { buildDocuments, loadAustinRules } from '../src/austin.mjs';
import { manyRows, NOW as PULL } from './austin-kit.mjs';

const NOW = '2026-12-10';

test('the grade does not move: the rule hash and the file are pinned, and the grade code names nothing of Austin', () => {
  const G = loadGradeInputs();
  assert.equal(G.rulesHash, '2ceea7ba37310cc2', 'dealgrade.json is untouched by the Austin facts');
  assert.equal(createHash('sha256').update(readFileSync(new URL('../dealgrade.json', import.meta.url))).digest('hex'), '5c8a923733c77e50547a860d584d8bffd86126fcdcf2e9e1c6dc72c3789051f3');
  const code = readFileSync(new URL('../src/dealgrade.mjs', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(code, /austin|permit|supply|place\/|streets\.mjs/i);
});

test('no deal field was added for Austin', () => {
  const paths = FIELDS.map((f) => f.path);
  assert.ok(!paths.some((p) => /austin|permit|supply|tcad/i.test(p)), paths.join());
});

test('a deal grades identically with Austin\'s county and ZIP and with Austin\'s documents in the data folder', () => {
  const G = loadGradeInputs();
  const uw = loadUnderwriting();
  const run = (deal) => gradeDeal({ deal, result: underwrite({ deal, rules: uw, now: NOW }), comps: gradeHotelComps(), compsConfirmed: false, minCount: 5, bank: gradeHotelBank(), bankError: null, area: null, rules: G.rules, buybox: G.buybox, scoring: G.scoring, now: NOW });
  const base = gradeHotel();
  const austin = JSON.parse(JSON.stringify(base));
  austin.property.county = { value: '48453', source: 'public_record', asOf: '2026-12-01' };
  austin.property.street = '4417 E Quillon Way';
  austin.property.zip = { value: '78701', source: 'public_record', asOf: '2026-12-01' };
  const dir = makeDir();
  const built = buildDocuments({ permits: manyRows(100), rules: loadAustinRules(), pullId: 'p', now: PULL });
  assert.equal(built.ok, true);
  for (const [path, doc] of Object.entries(built.docs)) put(dir, path, doc);
  assert.deepEqual(run(austin).parts, run(base).parts);
  assert.deepEqual(run(austin).overall ?? null, run(base).overall ?? null);
  assert.equal(JSON.stringify(run(austin)).includes('78701'), false);
});
