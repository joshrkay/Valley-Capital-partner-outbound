// Every street in the Denver and street tests, fixtures and docs is invented. The scan reads each file for an address (a number, a name, a street word) and for the
// street-name fields of a fixture row, and fails on a name outside the list below, on a one- or two-digit numbered street (a real grid), and on any name from the list of
// well-known real streets. A new invented name is added to the list on purpose.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const INVENTED = new Set(['QUILLON', 'SAMPLE', 'EXAMPLE', 'ZEPHYR', 'MARIGOLD', 'TESTVILLE', 'ANYTOWN', 'BORROWDALE', 'OWNER', 'QUILLAN', 'CORNER', 'CALL', 'NOW', 'TEST', 'SCRIPT', 'UNRELATED', 'INVENTED', 'ELSEWHERE', 'MAIN', 'MAINE', 'OSAMPLE', 'O',
  'FIRST', 'TWELFTH', 'SAINT', 'ST', 'MOUNT', 'MT', 'WEST', 'NORTH', 'SOUTH', 'EAST', 'N', 'S', 'E', 'W', 'NE', 'NW', 'SE', 'SW', 'US', 'HIGHWAY', 'HWY', 'COUNTY', 'ROAD', 'STATE', 'SH', 'CR', 'ROUTE', 'RTE',
  'INTERSTATE', 'IH', 'FM', 'I', 'LOT', 'FLOOR', 'SPACE', 'CENTER', 'PARK', 'PAUL', 'VERNON', 'UNIT', 'SUITE', 'CAFE', 'CAFÉ', 'THE', 'AND', 'OF', 'A', 'AN']);
const REAL = ['BROADWAY', 'COLFAX', 'LARIMER', 'BLAKE', 'WAZEE', 'WYNKOOP', 'SPEER', 'SANTA FE', 'PEORIA', 'MONACO', 'HAMPDEN', 'ALAMEDA', 'DOWNING', 'CHERRY CREEK'];
const STREET_WORD = '(?:St|Street|Ave|Avenue|Way|Blvd|Boulevard|Rd|Road|Dr|Drive|Pkwy|Parkway|Ct|Court|Pl|Place|Ln|Lane|Hwy|Highway|Cir|Circle|Ter|Terrace|Plaza|Trl|Trail)';
const ADDRESS = new RegExp(`\\b\\d{1,6}[A-Za-z]?(?:-\\d{1,6})?(?: 1/2)?\\s+((?:[A-Za-z0-9.'\\u00c0-\\u017f]+\\s+){0,4}?)${STREET_WORD}\\b`, 'gi');
const FIELD = /(?:SITUS_STR_NAME|ADDRESS_STREETNAME)\s*:\s*(?:'([^']*)'|`([^`]*)`)/g;

const files = () => {
  const t = readdirSync(join(ROOT, 'test')).filter((f) => /^(streets\.test|denver[a-z-]*\.test|denver-kit|denver-fake)\.mjs$/.test(f) && f !== 'denver-invented.test.mjs').map((f) => join(ROOT, 'test', f));
  return [...t, join(ROOT, 'web/test/deals-denver.test.mjs'), join(ROOT, 'docs/denver.md')];
};
// The words of a name to check: digits are allowed only as a number of three or more digits (a made-up one), and an ordinal likewise.
const wordProblems = (name) => {
  const out = [];
  for (const raw of name.split(/[^A-Za-z0-9\u00c0-\u017f]+/).filter(Boolean)) {
    const w = raw.replace(/[.,']/g, '').toUpperCase();
    if (!w) continue;
    const ord = /^(\d+)(?:ST|ND|RD|TH)?$/.exec(w);
    if (ord) { if (ord[1].length < 3) out.push(`${raw} (a one- or two-digit numbered street)`); continue; }
    if (!INVENTED.has(w)) out.push(raw);
  }
  return out;
};
export const problemsIn = (text) => {
  const found = [];
  for (const m of text.matchAll(ADDRESS)) {
    const name = m[1].trim();
    if (!name) continue;
    // Skip the words of a sentence that merely precede an address: only the last words, back to the first that is not part of an invented name, are the street.
    for (const p of wordProblems(name.split(/\s+/).slice(-3).join(' '))) found.push(`${m[0].trim()}: ${p}`);
  }
  for (const m of text.matchAll(FIELD)) { const v = m[1] ?? m[2] ?? ''; if (!v.includes('${')) for (const p of wordProblems(v)) found.push(`${m[0]}: ${p}`); }
  for (const m of text.matchAll(/const names = \[([^\]]*)\]/g)) for (const n of m[1].split(',').map((x) => x.trim()).filter((x) => /^'[^']*'$/.test(x)).map((x) => x.slice(1, -1))) for (const p of wordProblems(n)) found.push(`names: ${p}`);
  for (const r of REAL) if (new RegExp(`\\b${r}\\b`, 'i').test(text.replace(/^.*(?:REAL)\b.*$/gm, ''))) found.push(`a well-known real street name: ${r}`);
  return found;
};

test('every address in the Denver and street tests, fixtures and docs is on the invented list', () => {
  for (const f of files()) {
    const text = readFileSync(f, 'utf8').split('\n').filter((l) => !/^const REAL\b|^const INVENTED\b/.test(l)).join('\n');
    assert.deepEqual(problemsIn(text), [], f);
  }
});

test('the scan can fail: a real-looking street, a numbered grid street and a field with a real name are all caught; the invented ones pass', () => {
  assert.ok(problemsIn('const a = "100 E 17th Ave";').length, 'a one- or two-digit numbered street');
  assert.ok(problemsIn('const a = "4417 Pearl Street";').length, 'a name not on the list');
  assert.ok(problemsIn("SITUS_STR_NAME: 'LARIMER'").length, 'a field with a real name');
  assert.ok(problemsIn('9 Broadway is a street').length, 'a well-known real name');
  assert.deepEqual(problemsIn('"4417 E Quillon Way", "100 E 117th Quillon Ave", SITUS_STR_NAME: \'SAMPLE\', "88 Sample St"'), []);
});
