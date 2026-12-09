// The SBA 504 commands (`outbound sba504 ...`), run as a person runs them, on a data folder the pull filled from the fake site. The reading
// commands use no network. Invented names only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { REPO, makeDir, put, loadJson } from './kit.mjs';
import { runSba504 } from '../src/sources/sba504.mjs';
import { fakeSba, Q1, Q2, INSTITUTIONS, csv } from './sba504-fake.mjs';

const NOW = new Date('2026-12-09T12:00:00Z');
async function world() {
  const dir = makeDir();
  put(dir, 'sources/fdic/institutions.json', INSTITUTIONS);
  const site = fakeSba({ quarters: [Q1(), Q2()] });
  await runSba504({ dir, sba504: { ...loadJson('config.json').sba504, minIntervalMs: 0 }, buybox: loadJson('buybox.json'), metros: loadJson('metros.json'), fetchImpl: site.fetchImpl, now: NOW, sleep: async () => {}, nowMs: () => 0 });
  site.state.q = 1;
  await runSba504({ dir, sba504: { ...loadJson('config.json').sba504, minIntervalMs: 0 }, buybox: loadJson('buybox.json'), metros: loadJson('metros.json'), fetchImpl: site.fetchImpl, now: new Date('2027-01-20T12:00:00Z'), sleep: async () => {}, nowMs: () => 0 });
  return dir;
}
const cli = (dir, ...args) => execFileSync(process.execPath, [join(REPO, 'cli.mjs'), ...args], { env: { ...process.env, OUTBOUND_DATA_DIR: dir }, encoding: 'utf8', stdio: 'pipe' });
const fails = (dir, ...args) => { try { cli(dir, ...args); } catch (e) { return `${e.stdout}${e.stderr}`; } throw new Error(`expected ${args.join(' ')} to fail`); };

test('summary prints every bank, or one, from the stored files, with the honest labels and the context note', async () => {
  const dir = await world();
  const all = cli(dir, 'sba504', 'summary');
  assert.match(all, /SBA 504 first mortgages, file as of 2026-12-31: 2 bank\(s\)/);
  assert.match(all, /fdic:101  Example Hill Country Bank, Anytown, CO\n\s+2 project\(s\), \$7,500,000 of first mortgages as approved/);
  assert.match(all, /Context for the firm's principals only: never in a message, never given to a model, never scored\./);
  for (const label of ['not current balances', 'may since have sold the loan', 'TermInMonths is the term of the SBA debenture', 'rate and maturity are not in the file']) assert.ok(all.includes(label), label);
  assert.doesNotMatch(all, /Zephyrine|Quillon|Way\b/, 'no borrower, no address');
  const one = cli(dir, 'sba504', 'summary', '--key', 'fdic:101');
  assert.match(one, /Last quarter \(2026-12-31\): 1 new; status changes EXEMPT > PIF \d?/);
  assert.match(one, /No longer active: PIF 1/);
  assert.match(cli(dir, 'sba504', 'summary', '--key', 'fdic:999'), /no SBA 504 first mortgage .* is stored for this bank/);
});

test('the loan list is for principals only: behind an explicit command, labelled with the context note, with the site fields and no borrower name', async () => {
  const dir = await world();
  const list = cli(dir, 'sba504', 'loans', '--key', 'fdic:101');
  assert.match(list, /^Context for the firm's principals only/);
  assert.match(list, /Principals only/);
  assert.match(list, /site: 14 Quillon Brand Way, Anytown, CO, 80000/);
  assert.match(list, /brand Example Inns/);
  assert.doesNotMatch(list, /Zephyrine/, 'the borrower\'s name is not stored, so it cannot be printed');
  assert.match(cli(dir, 'sba504', 'loans', '--metro', 'denver'), /3 active project\(s\)/);
  assert.match(fails(dir, 'sba504', 'loans'), /Usage: outbound sba504 loans/);
  assert.doesNotMatch(cli(dir, 'sba504', 'summary'), /site:/, 'the summary never prints the list');
});

test('status, changes and review print from the stored files', async () => {
  const dir = await world();
  assert.match(cli(dir, 'sba504', 'status'), /"asOf": "2026-12-31"/);
  const ch = cli(dir, 'sba504', 'changes');
  assert.match(ch, /file as of 2026-12-31/);
  assert.match(ch, /changed   sba504:[0-9a-f]{20}  status: EXEMPT > PIF/);
  assert.match(ch, /new   sba504:[0-9a-f]{20}/);
  assert.doesNotMatch(ch, /Zephyrine|Quillon|2500000/);
  assert.match(cli(dir, 'sba504', 'review'), /Sample Mesa Bank, Anytown, CO {2}\(ambiguous; 1 project/);
  assert.match(cli(dir, 'sba504', 'match'), /Matched again from the stored loans \(no network\)/);
});

test('search: an unknown flag, a bad value and a misuse are refused before anything is read; the standing flags are the documented ones', async () => {
  const dir = await world();
  assert.match(fails(dir, 'sba504', 'search', '--colour', 'red'), /Unknown option --colour/);
  assert.match(fails(dir, 'sba504', 'search', '--min', 'lots'), /Filter min must be a dollar amount/);
  assert.match(fails(dir, 'sba504', 'search', '--metro', 'Atlantis'), /not a metro in metros.json/);
  assert.match(fails(dir, 'sba504', 'search', '--state'), /--state needs a value/);
  assert.match(fails(dir, 'sba504', 'search', '--offline'), /No cached file/);
  assert.match(fails(dir, 'sba504', 'nonsense'), /Usage: outbound sba504 summary/);
  const help = cli(dir, 'help');
  for (const flag of ['--sector', '--naics', '--metro', '--state', '--county', '--min', '--max', '--status', '--approved-from', '--approved-to', '--charged-off-from', '--charged-off-to', '--lender', '--brand', '--save', '--principals', '--force', '--offline'])
    assert.ok(help.includes(flag), `help names ${flag}`);
});

test('saved searches are listed and read from the stored files; their loans only behind --principals', async () => {
  const dir = await world();
  put(dir, 'sba504/searches/demo.json', {
    name: 'demo', builtAt: '2026-12-09T12:00:00Z', asOf: '2026-12-31', contextOnly: true, note: 'Context for the firm\'s principals only: never in a message, never given to a model, never scored.', notes: ['a note'],
    filters: { given: { state: ['UT'] } }, counts: { firstMortgageDollars: 2000000, projects: 1 }, perBank: [{ key: 'fdic:101', bank: { name: 'Example Hill Country Bank', city: 'Anytown', state: 'CO' }, projects: 1, firstMortgageDollars: 2000000, largestFirstMortgage: 2000000, byStatus: { EXEMPT: 1 }, byMetro: {}, byApprovalYear: { 2015: { projects: 1, firstMortgageDollars: 2000000 } } }],
    review: [], setAside: [], loans: [{ id: 'sba504:abc', metro: { label: null }, projectState: 'UT', firstMortgageDollars: 2000000, debentureDollars: 1500000, approvalDate: '2015-05-05', status: 'EXEMPT', naics: { code: '721110' }, site: { street: '4 Quillon Salt Road', city: 'Exampleton', state: 'UT', zip: '84101' }, lender: { name: 'Example Hill Country Bank', city: 'Anytown', state: 'CO' }, bank: 'fdic:101' }],
  });
  assert.match(cli(dir, 'sba504', 'searches'), /demo {2}file as of 2026-12-31, 1 loan\(s\), \$2,000,000/);
  const plain = cli(dir, 'sba504', 'searches', '--name', 'demo');
  assert.doesNotMatch(plain, /Quillon/);
  assert.match(plain, /add --principals/);
  assert.match(cli(dir, 'sba504', 'searches', '--name', 'demo', '--principals'), /site: 4 Quillon Salt Road, Exampleton, UT, 84101/);
  assert.match(fails(dir, 'sba504', 'searches', '--name', 'missing'), /No saved search "missing"/);
});

test('base rebuilds the stored base from the cached raw files with no network, and prints counts and sizes only', async () => {
  const dir = await world();
  assert.match(fails(dir, 'sba504', 'base'), /No cached file/);
  const q = Q2();
  mkdirSync(join(dir, 'cache', 'sba504', '2026-12-31'), { recursive: true });
  writeFileSync(join(dir, 'cache', 'sba504', '2026-12-31', 'FOIA_504_FY1991_FY2009_asof_261231.csv'), csv(q.old));
  writeFileSync(join(dir, 'cache', 'sba504', '2026-12-31', 'FOIA_504_FY2010_Present_asof_261231.csv'), csv(q.now));
  const out = cli(dir, 'sba504', 'base');
  assert.match(out, /Base rebuilt from the cached files of 2026-12-31 \(no network\)/);
  assert.match(out, /Denver: \d+ loans, 0\.\d\d MB/);
  assert.doesNotMatch(out, /Zephyrine|Quillon|Way\b/, 'counts and sizes only');
});

test('brands prints each whole franchise string once, with hotels, dollars, matched banks and whether a confirmed family covers it; --json says the same; no network, no address', async () => {
  const dir = await world();
  const text = cli(dir, 'sba504', 'brands');
  assert.match(text, /^Hotel brands on the standing list, SBA file as of 2026-12-31: \d+ project\(s\), \$[\d,]+ of first mortgages as approved; \d+ carry a franchise name \(\d+ distinct name\(s\), \d+ not covered by a confirmed family\)/);
  assert.match(text, /"Example Inns"\n    \d+ hotel\(s\), \$[\d,]+ of first mortgages as approved, \d+ matched bank\(s\); NOT COVERED: add this whole string to a family in brands.json/);
  assert.match(text, /brands.json: 0 confirmed families, \d+ placeholder\(s\) that cover nothing until a principal confirms them/);
  assert.match(text, /franchise is as the SBA's file records it/);
  assert.doesNotMatch(text, /Zephyrine|Quillon|Way\b|site:/);
  const j = JSON.parse(cli(dir, 'sba504', 'brands', '--json'));
  assert.equal(j.asOf, '2026-12-31');
  assert.deepEqual(j.brands.filter((b) => b.name === 'Example Inns').map((b) => [b.covered, b.family]), [[false, null]]);
  assert.equal(j.projects, j.withFranchiseName + j.withoutFranchiseName.projects);
  assert.ok(j.matchedBanksWithABrand <= j.matchedBanks);
  assert.equal(new Set(j.brands.map((b) => b.name)).size, j.brands.length, 'each whole string once');
  assert.ok(!JSON.stringify(j).match(/Zephyrine|Quillon|sba504:/));
});

test('a store whose bank files were written before brand counts is rebuilt by a refresh that finds the SBA file unchanged, from the stored loans, with no download', async () => {
  const dir = await world();
  const { readJson, writeJson } = await import('../src/store.mjs');
  const { sba504Paths } = await import('../src/sba504.mjs');
  const P = sba504Paths(dir);
  const before = readJson(P.bank('fdic:101'));
  assert.ok(before.brands.byFranchise.length >= 0);
  const { brands, ...old } = before;
  writeJson(P.bank('fdic:101'), old);
  const site = fakeSba({ quarters: [Q1(), Q2()] });
  site.state.q = 1;
  const r = await runSba504({ dir, sba504: { ...loadJson('config.json').sba504, minIntervalMs: 0 }, buybox: loadJson('buybox.json'), metros: loadJson('metros.json'), fetchImpl: site.fetchImpl, now: new Date('2027-02-01T12:00:00Z'), sleep: async () => {}, nowMs: () => 0 });
  assert.equal(r.action, 'unchanged');
  assert.match(r.notes.join(' '), /rebuilt from the stored loans \(1 written\); nothing was downloaded/);
  assert.deepEqual(readJson(P.bank('fdic:101')).brands, before.brands);
  const again = await runSba504({ dir, sba504: { ...loadJson('config.json').sba504, minIntervalMs: 0 }, buybox: loadJson('buybox.json'), metros: loadJson('metros.json'), fetchImpl: site.fetchImpl, now: new Date('2027-02-02T12:00:00Z'), sleep: async () => {}, nowMs: () => 0 });
  assert.doesNotMatch(again.notes.join(' '), /rebuilt from the stored loans/, 'once rebuilt, an unchanged refresh touches nothing');
});
