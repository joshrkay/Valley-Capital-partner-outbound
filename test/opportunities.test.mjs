import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { discoverOpportunities, readOpportunities } from '../src/opportunities.mjs';
import { LOADS, covers, withUnitOfWork } from '../src/uow.mjs';

const key = 'cmbs:1111111:3';
const loan = (over = {}) => ({
  key, cik: '1111111', assetNumber: '3', assetLevel: true, period: '2026-10-31',
  properties: [
    { name: 'Invented Hotel', metro: { cbsa: '38060' }, sector: 'hospitality', city: 'Phoenix', state: 'AZ' },
    { name: 'Invented Retail', metro: { cbsa: '38060' }, sector: 'retail', city: 'Phoenix', state: 'AZ' },
  ],
  _source: { source: 'edgar', endpoint: 'ABS-EE 0001111111-26-000001 exh_102.xml', fetchedAt: '2026-11-01T00:00:00Z' },
  borrower: 'Invented Borrower', commentary: 'Secret narrative', ...over,
});
test('discover an opportunity per loan with collateral, dated evidence and explicitly unresolved qualifications', () => {
  const result = discoverOpportunities({ loans: { [key]: loan() } });
  assert.equal(result.rows.length, 1);
  const o = result.rows[0];
  assert.equal(o.id, key);
  assert.equal(o.status, 'research-lead');
  assert.equal(o.properties.length, 2);
  assert.equal(o.properties[0].name, 'Invented Hotel');
  assert.equal(o.source.period, '2026-10-31');
  assert.equal(o.source.url, 'https://www.sec.gov/Archives/edgar/data/1111111/000111111126000001/exh_102.xml');
  assert.deepEqual(o.unknowns, ['collateral fit', 'loan fit', 'lien position', 'loan status', 'institutional route']);
  assert.doesNotMatch(JSON.stringify(o), /Invented Borrower|Secret narrative/);
});
test('read uses stored source only and repeated discovery leaves it unchanged', () => {
  const dir = mkdtempSync(join(tmpdir(), 'origination-test-'));
  try {
    const p = join(dir, 'sources/edgar/loans.json');
    mkdirSync(join(dir, 'sources/edgar'), { recursive: true });
    writeFileSync(p, JSON.stringify({ [key]: loan() }));
    const before = readFileSync(p, 'utf8');
    assert.deepEqual(readOpportunities(dir), readOpportunities(dir));
    assert.equal(readOpportunities(dir).rows.length, 1);
    assert.equal(readFileSync(p, 'utf8'), before);
    const result = JSON.parse(execFileSync(process.execPath, ['cli.mjs', 'opportunities', 'list'], {
      cwd: new URL('..', import.meta.url), env: { ...process.env, OUTBOUND_DATA_DIR: dir }, encoding: 'utf8',
    }));
    assert.deepEqual(result, readOpportunities(dir));
    assert.equal(readFileSync(p, 'utf8'), before);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('duplicate and untrusted or non-target source records cannot inflate research leads', () => {
  const result = discoverOpportunities({ loans: { [key]: loan(), duplicate: loan(),
    'cmbs:1111111:4': loan({ key: 'cmbs:1111111:4', assetNumber: '4', properties: [{ metro: { cbsa:'99999' }, sector:'office' }] }),
    'cmbs:1111111:5': loan({ key: 'cmbs:1111111:5', assetNumber: '5', assetLevel: false }),
  }});
  assert.equal(result.rows.length, 1);
  assert.equal(discoverOpportunities({ loans: null }).sourcePresent, false);
});
test('missing or malformed dates and untrusted URL fragments are left unknown', () => {
  const o = discoverOpportunities({ loans: { [key]: loan({ period: '2026-02-31', _source: { endpoint: 'https://bad.example' } }) } }).rows[0];
  assert.equal(o.source.period, null);
  assert.equal(o.source.url, null);
});
test('opportunity projection gets its own narrowly scoped, read-only unit of work', async () => {
  const path = 'sources/edgar/loans.json';
  assert.deepEqual(LOADS.opportunities, [path, 'place/maricopa-origination/snapshot.json', 'place/maricopa-origination/recorded-debt.json','place/pinal-origination/snapshot.json','place/pinal-origination/recorded-debt.json']);
  for (const action of ['research','draft','approve','callPrep','callDesk']) {
    assert.ok(!LOADS[action].some((prefix) => covers(prefix,path)));
    assert.ok(!LOADS[action].some((prefix) => covers(prefix,'opportunities/example.json')));
  }
  const { result, plan } = await withUnitOfWork({ load: async () => ({ docs: { [path]: { [key]: loan() } } }), flush: async () => assert.fail('unexpected write') }, LOADS.opportunities, (dir) => readOpportunities(dir));
  assert.equal(result.rows.length, 1);
  assert.equal(plan.docs.length, 0);
});
