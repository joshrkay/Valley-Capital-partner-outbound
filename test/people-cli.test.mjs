// The people directory's commands (`outbound people build|show|reject`), run as a person runs them, on a data folder that holds only invented
// people. Nothing here uses a network or a model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { REPO, put } from './kit.mjs';
import { readJson } from '../src/store.mjs';
import { world, KEY, OTHER } from './people-kit.mjs';

const cli = (dir, ...args) => execFileSync(process.execPath, [join(REPO, 'cli.mjs'), ...args], { env: { ...process.env, OUTBOUND_DATA_DIR: dir }, encoding: 'utf8', stdio: 'pipe' });
const fails = (dir, ...args) => { try { cli(dir, ...args); } catch (e) { return `${e.stdout}${e.stderr}`; } throw new Error(`expected ${args.join(' ')} to fail`); };

test('build makes the directory of one bank and says in plain words what it holds and what it refused', () => {
  const dir = world();
  const out = cli(dir, 'people', 'build', '--bank', KEY);
  assert.match(out, /^Acme Community Bank \(fdic:99999\): 3 people in the directory, 3 new, 1 on an account\. Refused: /);
  assert.match(out, /Refused: 1 a blocked site; 1 a finding that names another firm; 3 a press or event host nobody listed \(people\.json\)\./);
  assert.match(out, /Hosts refused \(shown once, not stored\): news\.test 2 \(a press or event host nobody listed \(people\.json\)\); events\.test 1 /);
  assert.doesNotMatch(readFileSync(join(dir, 'people/fdic-99999.json'), 'utf8'), /news\.test|events\.test/, 'the hosts are shown to the person running the build and not stored');
  assert.doesNotMatch(out, /linkedin/i);
  assert.deepEqual(readJson(join(dir, 'people/fdic-99999.json')).people.map((p) => p.name), ['Jordan Sample', 'Pat Example', 'Sam Example'], 'the press and event pages are refused until a principal lists their hosts');
  assert.match(cli(dir, 'people', 'build', '--bank', KEY), /3 people in the directory, 0 new/, 'a second run finds nothing new');
});

test('build --all builds every bank that has an account, and a bank with none is not made up', () => {
  const dir = world();
  const out = cli(dir, 'people', 'build', '--all');
  assert.match(out, /^Sample Bank \(fdic:11111\): 1 person in the directory/m);
  assert.match(out, /^Acme Community Bank \(fdic:99999\): 3 people/m);
  assert.deepEqual(readJson(join(dir, 'people/fdic-11111.json')).people.map((p) => p.name), ['Jordan Sample']);
  const none = world();
  put(none, 'accounts/acme-bank.json', { id: 'acme-bank', name: 'Acme', person: {} });
  put(none, 'accounts/other-bank.json', { id: 'other-bank', name: 'Sample', person: {} });
  assert.match(cli(none, 'people', 'build', '--all'), /No account is linked to a bank yet/);
});

test('show prints the seats, each person with state, each source\'s host and date, the refused hosts, and the quotes only with --quotes', () => {
  const dir = world();
  cli(dir, 'people', 'build', '--bank', KEY);
  const out = cli(dir, 'people', 'show', '--bank', KEY);
  assert.match(out, /^People at Acme Community Bank \(fdic:99999\), built /);
  assert.match(out, /Head of special assets\n {2}Sam Example, Head of Special Assets {2}\[sourced(, stale)?\]/, 'a filing alone is sourced, not corroborated');
  assert.match(out, /Chief credit officer\n {2}Jordan Sample, Chief Credit Officer {2}\[sourced, on an account(, stale)?\]/, 'two pages of one site are one source');
  assert.match(out, /The bank's own site: acmebank.test, page dated 2026-10-01, read 2026-11-20/);
  assert.match(out, /A filing under a confirmed filer: sec.gov, page dated 2026-04-01, read 2026-12-01/);
  assert.match(out, /Chief financial officer: nobody found yet/);
  assert.match(out, /Not placed in a seat \(the title equals none of the forms listed for a seat\)\n {2}Pat Example, Vice President/);
  assert.match(out, /Refused at the last build \(counts only\):\n {2}1 {2}a blocked site\n {2}1 {2}a finding that names another firm\n {2}3 {2}a press or event host nobody listed \(people\.json\)/);
  assert.doesNotMatch(out, /news\.test|events\.test/);
  assert.match(out, /key sha256:[0-9a-f]{64}/);
  assert.doesNotMatch(out, /leads credit administration|linkedin|Jordan Sample.*\n.*news\.test/i);
  assert.doesNotMatch(out, /"/, 'no quote is stored, so none is shown');
  assert.match(cli(world(), 'people', 'show', '--bank', KEY), /No directory yet\. Build it: outbound people build --bank fdic:99999/);
});

test('reject removes the person and no later build proposes them; by is required', () => {
  const dir = world();
  cli(dir, 'people', 'build', '--bank', KEY);
  const key = readJson(join(dir, 'people/fdic-99999.json')).people.find((p) => p.name === 'Pat Example').key;
  assert.match(fails(dir, 'people', 'reject', '--bank', KEY, '--person', key), /--by is required\./);
  assert.match(fails(dir, 'people', 'reject', '--bank', KEY, '--by', 'Pat Example'), /--person is required\./);
  assert.match(fails(dir, 'people', 'reject', '--bank', KEY, '--person', 'Pat Example', '--by', 'Robin Example'), /Error: That is not a person key\./);
  assert.match(cli(dir, 'people', 'reject', '--bank', KEY, '--person', key, '--by', 'Robin Example'), /Rejected and removed from the directory for fdic:99999: Pat Example \(one record\)\. A later spelling with the same identity stays rejected/);
  assert.doesNotMatch(cli(dir, 'people', 'show', '--bank', KEY), /Pat Example/);
  assert.match(cli(dir, 'people', 'build', '--bank', KEY), /1 left out for a rejected person\./);
  assert.doesNotMatch(readFileSync(join(dir, 'people/fdic-99999.json'), 'utf8'), /Pat Example/);
});

test('a deletion request that leaves a same-name record at another bank says so, in one plain line', () => {
  const dir = world();
  cli(dir, 'people', 'build', '--all');
  const out = cli(dir, 'account', 'forget-person', '--account', 'acme-bank', '--by', 'Pat Example', '--reason', 'deletion request', '--confirm', 'Acme Community Bank');
  assert.match(out, /Look at the people directory of fdic:11111: a record there has the same name and may be the same person\. Nothing was removed there/);
  assert.doesNotMatch(readFileSync(join(dir, 'people/fdic-99999.json'), 'utf8'), /Jordan/);
});

test('errors are plain sentences, and the command is in the help once', () => {
  const dir = world();
  assert.match(fails(dir, 'people', 'build'), /Error: --bank KEY \(a bank key such as fdic:12345\) or --all is required\./);
  assert.match(fails(dir, 'people', 'show'), /Error: --bank KEY .* is required\./);
  assert.match(fails(dir, 'people', 'build', '--bank', 'acme'), /Error: "acme" is not a bank key\. Keys look like fdic:<CERT>\./);
  assert.match(fails(dir, 'people', 'build', '--bank', 'fdic:12345'), /Error: Nothing to build fdic:12345 from/);
  assert.match(fails(dir, 'people', 'frobnicate'), /Error: Use outbound people build\|show\|reject\./);
  const help = cli(dir, 'help');
  assert.equal((help.match(/outbound people build/g) ?? []).length, 1);
  assert.match(help, /outbound people show --bank KEY {17}the seats/);
  assert.match(help, /outbound people reject --bank KEY --person KEY --by NAME/);
  const src = readFileSync(join(REPO, 'cli.mjs'), 'utf8');
  assert.equal((src.match(/cmd === 'people'/g) ?? []).length, 1, 'no other command answers to "people"');
  assert.ok(OTHER);
});
