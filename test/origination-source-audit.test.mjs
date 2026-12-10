import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const metro = JSON.parse(read('../metros.json'));
const rows = () => read('../docs/origination-source-audit.md').split('\n').filter((line) => /^\| \d{5} \|/.test(line)).map((line) => line.split('|').slice(1,-1).map((cell) => cell.trim()));

test('source audit contains exactly one entry per currently targeted county with evidence, field scope, cost, history, rights and blocker', () => {
  const expected = metro.metros.flatMap((m) => Object.keys(m.counties)).sort();
  const register = rows();
  assert.deepEqual(register.map(([fips]) => fips).sort(), expected);
  for (const row of register) {
    assert.equal(row.length, 8, `${row[0]} must have all eight columns`);
    assert.ok(row.every(Boolean), `${row[0]}: blank column`);
    assert.match(row[2], /https:\/\//, `${row[0]}: official assessor/custodian citation`);
    assert.match(row[7], /BLOCKED|EXISTING ONLY/, `${row[0]}: no unapproved activation`);
  }
});
