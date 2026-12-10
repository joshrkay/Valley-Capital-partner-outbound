// Every street in the Denver and street tests, fixtures and docs is invented. The scan reads each file for an address (a number, a name, a street word) and for the
// street-name fields of a fixture row, and fails on a name outside the list below, on a one- or two-digit numbered street (a real grid), and on any name from the list of
// well-known real streets, and on a highway, route, county-road, state-highway, interstate, FM or CR number that is not a made-up three-digit number starting with 9. A new
// invented name is added to the list on purpose. The scan reads itself too, so its own negative examples are built from pieces at run time: no line here holds a whole
// street number and real street name.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const INVENTED = new Set(['QUILLON', 'SAMPLE', 'EXAMPLE', 'ZEPHYR', 'MARIGOLD', 'TESTVILLE', 'ANYTOWN', 'BORROWDALE', 'OWNER', 'QUILLAN', 'CORNER', 'CALL', 'NOW', 'TEST', 'SCRIPT', 'UNRELATED', 'INVENTED', 'ELSEWHERE', 'MAIN', 'MAINE', 'OSAMPLE', 'O',
  'FIRST', 'TWELFTH', 'SAINT', 'ST', 'MOUNT', 'MT', 'WEST', 'NORTH', 'SOUTH', 'EAST', 'N', 'S', 'E', 'W', 'NE', 'NW', 'SE', 'SW', 'US', 'HIGHWAY', 'HWY', 'COUNTY', 'ROAD', 'STATE', 'SH', 'CR', 'ROUTE', 'RTE',
  'INTERSTATE', 'IH', 'FM', 'I', 'RM', 'RR', 'RANCH', 'HOLDINGS', 'BLDG', 'CO', 'FARM', 'MARKET', 'TO', 'LOT', 'FLOOR', 'SPACE', 'CENTER', 'PARK', 'PAUL', 'VERNON', 'UNIT', 'SUITE', 'CAFE', 'CAFÉ', 'THE', 'AND', 'OF', 'A', 'AN']);
const REAL = ['BROADWAY', 'COLFAX', 'LARIMER', 'BLAKE', 'WAZEE', 'WYNKOOP', 'SPEER', 'SANTA FE', 'PEORIA', 'MONACO', 'HAMPDEN', 'ALAMEDA', 'DOWNING', 'CHERRY CREEK'];
// Well-known Austin street names, names only (no numbers): none may appear beside a street number, with or without a direction. They are not checked on their own, since some are
// ordinary words; beside a number they read as an address.
const AUSTIN_REAL = ['CONGRESS', 'LAMAR', 'GUADALUPE', 'RIVERSIDE', 'BURNET', 'MANOR', 'AIRPORT', 'OLTORF', 'SLAUGHTER', 'PARMER', 'ANDERSON', 'KOENIG', 'ENFIELD', 'BARTON SPRINGS', 'RED RIVER', 'SAN JACINTO', 'TRINITY', 'BRAZOS', 'COLORADO', 'LAVACA', 'NUECES',
  'RIO GRANDE', 'SAN ANTONIO', 'CESAR CHAVEZ', 'MOPAC', 'CAPITAL OF TEXAS', 'BEE CAVES', 'RESEARCH', 'WILLIAM CANNON', 'BEN WHITE', 'MONTOPOLIS', 'RUTLAND', 'BRAKER', 'CAMERON', 'ROSEWOOD', 'SPRINGDALE', 'WEST LYNN', 'DEAN KEETON', 'PLEASANT VALLEY', 'WELLS BRANCH', 'BURLESON'];
const AUSTIN_BESIDE = new RegExp(`\\b\\d{1,6}[A-Za-z]?\\s+(?:(?:N|S|E|W|NE|NW|SE|SW|NORTH|SOUTH|EAST|WEST)\\.?\\s+)?(?:${AUSTIN_REAL.join('|')})\\b`, 'i');
const STREET_WORD = '(?:St|Street|Ave|Avenue|Way|Blvd|Boulevard|Rd|Road|Dr|Drive|Pkwy|Parkway|Ct|Court|Pl|Place|Ln|Lane|Hwy|Highway|Cir|Circle|Ter|Terrace|Plaza|Trl|Trail)';
const ADDRESS = new RegExp(`\\b\\d{1,6}[A-Za-z]?(?:-\\d{1,6})?(?: 1/2)?\\s+((?:[A-Za-z0-9.'\\u00c0-\\u017f]+\\s+){0,4}?)${STREET_WORD}\\b`, 'gi');
const FIELD = /(?:SITUS_STR_NAME|ADDRESS_STREETNAME)\s*:\s*(?:'([^']*)'|`([^`]*)`)/g;

const ROAD_NUMBER = /\b(?:US[-\s]+(?:Highway|Hwy)|State[-\s]+(?:Highway|Hwy)|Highway|Hwy|SH|County\s+Road|CR|Route|Rte|Interstate|IH|FM|US|Loop|Spur)[-\s]+(\d+)\b|\bI-(\d+)\b|\b(?:RM|R\.\s?M\.|RR|FM|Ranch[-\s]+(?:Road|Rd)|(?:Ranch|Farm)[-\s]+to[-\s]+Market(?:[-\s]+(?:Road|Rd))?)[-\s]?(\d+)\b/gi;
// Every file the Denver slice wrote or changed that can hold an address, an example or a sentence: [path, only the lines that match, when the file is mixed with other things].
const files = () => {
  const t = readdirSync(join(ROOT, 'test')).filter((f) => /^(streets\.test|denver[a-z-]*\.test|denver-kit|denver-fake|denver-cli-preload|austin[a-z-]*\.test|austin-kit|austin-fake|austin-cli-preload|place\.test)\.(mjs)$/.test(f)).map((f) => [join(ROOT, 'test', f), null]);
  const more = ['denver.json', 'src/denver.mjs', 'src/streets.mjs', 'src/sources/denver.mjs', 'web/lib/deals-denver.mjs', 'web/app/deals/[id]/denver-panel.jsx', 'web/lib/deals-actions.mjs', 'web/test/denver-damaged-child.mjs',
    'web/test/deals-denver.test.mjs', 'test/deals-handoff.test.mjs', 'docs/denver.md', 'docs/underwriting.md', 'docs/property-file-sources.md',
    'austin.json', 'src/austin.mjs', 'src/sources/austin.mjs', 'src/place.mjs', 'src/sources/place.mjs', 'web/lib/deals-austin.mjs', 'web/app/deals/[id]/austin-panel.jsx', 'web/lib/deals-ops.mjs', 'web/test/deals-austin.test.mjs', 'web/test/austin-damaged-child.mjs', 'docs/austin.md'].map((f) => [join(ROOT, f), null]);
  return [...t, ...more, [join(ROOT, 'cli.mjs'), /denver|austin/i]];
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
  for (const m of text.matchAll(ROAD_NUMBER)) { const n = m[1] ?? m[2] ?? m[3]; if (!/^9\d\d$/.test(n)) found.push(`${m[0]}: a road number must be a made-up three-digit number starting with 9`); }
  for (const line of text.split('\n')) if (AUSTIN_BESIDE.test(line)) found.push(`a well-known Austin street name beside a number: ${AUSTIN_BESIDE.exec(line)[0]}`);
  for (const r of REAL) if (new RegExp(`\\b${r}\\b`, 'i').test(text.replace(/^.*(?:REAL)\b.*$/gm, ''))) found.push(`a well-known real street name: ${r}`);
  return found;
};

test('every address in the Denver and street tests, fixtures and docs is on the invented list', () => {
  for (const [f, only] of files()) {
    const text = readFileSync(f, 'utf8').split('\n').filter((l) => !/^const REAL\b|^const INVENTED\b|^const AUSTIN_REAL\b|^const AUSTIN_BESIDE\b/.test(l) && (!only || only.test(l))).join('\n');
    assert.deepEqual(problemsIn(text), [], f);
  }
});

test('the scan can fail: a numbered grid street, a name not on the list, a real name, a field with a real name and a real-looking road number are all caught; the invented ones pass', () => {
  const at = (...parts) => parts.join(' ');   // street number 0 cannot exist; every negative is built from pieces
  assert.ok(problemsIn(at(0, 'E', `${1}${7}th`, 'Ave')).length, 'a one- or two-digit numbered street');
  assert.ok(problemsIn(at(0, 'Pluvial', 'Street')).length, 'a name not on the list');
  assert.ok(problemsIn(at(0, REAL[0], 'Street')).length, 'a well-known real name');
  assert.ok(problemsIn(['SITUS_STR_NAME', ": '", REAL[2], "'"].join('')).length, 'a field with a real name');
  for (const [word, n] of [['US Highway', `${8}${5}`], ['Interstate', '5'], ['County Road', '7'], ['State Highway', '1'], ['Route', '6'], ['FM', '12'], ['CR', '5'], ['SH', '9'], ['Hwy', '36'], ['IH', '10']]) assert.ok(problemsIn(at(0, word, n)).length, `${word} ${n}`);
  assert.ok(problemsIn(['I', `${2}${5}`].join('-')).length, 'an interstate written with a dash');
  for (const [word, n] of [['RM', '80001'], ['RR', '80002'], ['FM', '80003'], ['Ranch Road', '80004'], ['Ranch Rd', '80005'], ['Ranch to Market', '80006'], ['Farm to Market Road', '80007'], ['Farm to Market', '80008']]) assert.ok(problemsIn(at(0, word, n)).length, `${word} ${n}`);
  for (const bad of [['FM', '80009'].join('-'), ['FM', '80010'].join(''), ['RM', '80011'].join(' ')]) assert.ok(problemsIn(`100 ${bad}`).length, bad);
  for (const [word, n] of [['Loop', '80012'], ['Spur', '80013'], ['SH', '80014'], ['US', '80015'], ['R.M.', '80016'], ['Farm-to-Market', '80017'], ['Ranch-to-Market Road', '80018']]) for (const sep of [' ', '-']) if (sep === ' ' || /^(?:SH|US)$/.test(word)) assert.ok(problemsIn(at(0, [word, n].join(sep))).length, `${word}${sep}${n}`);
  assert.deepEqual(problemsIn('100 RM 920, 100 RR 977 RD, 100 Ranch Road 931, 100 FM-940, 100 FM940, 100 Farm to Market Road 915'), []);
  assert.ok(problemsIn(at(0, 'US Highway', '9017')).length, 'four digits is not the made-up shape');
  for (const n of ['Congress', 'Lamar', 'Red River', 'Guadalupe', 'Burnet']) assert.ok(problemsIn(at(0, 'S', n)).length || problemsIn(at(0, n)).length, `a well-known Austin name beside a number: ${n}`);
  assert.ok(problemsIn(`${[1, 2, 3].join('')} ${['Cesar', 'Chavez'].join(' ')}`).length, 'a two-word Austin name');
  assert.deepEqual(problemsIn('the Lamar word without a number, and 100 Quillon Way'), []);
  assert.deepEqual(problemsIn('"4417 E Quillon Way", "100 E 117th Quillon Ave", SITUS_STR_NAME: \'SAMPLE\', "88 Sample St", "100 US Highway 917", "100 County Road 913", "100 I-917"'), []);
});
