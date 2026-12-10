// The pure area module (src/area.mjs): the request list, strict parsing, jam codes, derived figures with margins, shard paths, and the lookup. Invented
// geographies and numbers only; the worked figures are the hand arithmetic of docs/area.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadAreaRules, validateAreaRules, requestList, requestUrl, probeList, chunkVariables, readCell, acsCell, parseAcsResponse, parseCbpResponse, shardPath, buildDocuments, areaFor,
  rentalVacancy, incomeRatio, jobsPerResident, judge, proportionMargin, ratioMargin, sumMargin, scrubKey, zipState, figure, NOTICE, CAVEAT, STATE_PATH, REASONS } from '../src/area.mjs';

const rules = loadAreaRules();
const metros = JSON.parse(readFileSync(new URL('../metros.json', import.meta.url), 'utf8')).metros;
const close = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) < tol, `${a} is not ${b}`);
const M = rules.margins;

test('the request list is built from area.json and metros.json alone: the same every time, no deal in it, no ZIP or county in any request', () => {
  const list = requestList(rules, metros);
  assert.deepEqual(list, requestList(rules, metros));
  assert.equal(requestList.length, 2, 'two parameters, neither of them a deal');
  assert.equal(list.length, 1 + 5 + 5 + 25);
  assert.deepEqual(list.filter((r) => r.table === 'acs5').map((r) => [r.level, r.in]), [['zcta', null], ...['04', '06', '08', '32', '48'].map((s) => ['county', `state:${s}`])]);
  assert.deepEqual([...new Set(list.filter((r) => r.table === 'cbp').map((r) => r.predicates.NAICS2017))], ['00', '721', '722', '44-45', '71']);
  assert.ok(list.filter((r) => r.table === 'cbp').every((r) => r.predicates.LFO === '001' && r.predicates.EMPSZES === '001'));
  const urls = list.map((r) => requestUrl(rules, r, 'KEYKEYKEYKEYKEYK'));
  assert.ok(urls.every((u) => u.startsWith('https://api.census.gov/data/') && u.includes('&key=KEYKEYKEYKEYKEYK')));
  assert.ok(urls.every((u) => !/county:\d|zip code:\d|tabulation area:\d/.test(u)), 'a request names a whole level, never one place');
  // A different metros.json gives a different list.
  const fewer = requestList(rules, metros.filter((m) => m.state !== 'NV'));
  assert.equal(fewer.length, 36 - 6);
  // The probes are metadata pages of the next vintage.
  assert.deepEqual(probeList(rules).map((p) => p.url), ['https://api.census.gov/data/2025/acs/acs5/geography.json', 'https://api.census.gov/data/2024/cbp/geography.json']);
});

test('no call asks for more than 45 variables; a longer catalogue is split and nothing is lost', () => {
  const list = requestList(rules, metros);
  assert.ok(list.every((r) => r.get.length <= 45));
  assert.equal(list.find((r) => r.id === 'acs5:zcta').get.length, 28, '12 estimates, 12 margins, 2 annotations each for the two medians');
  const vars = Array.from({ length: 120 }, (_, i) => `V${i}`);
  const chunks = chunkVariables(vars, 50);
  assert.deepEqual([chunks.length, Math.max(...chunks.map((c) => c.length))], [3, 50]);
  assert.deepEqual(chunks.flat(), vars);
  const big = { ...rules, acs5: { ...rules.acs5, variables: [...rules.acs5.variables, ...Array.from({ length: 12 }, (_, i) => `B2${String(i).padStart(4, '0')}_001`)], annotated: rules.acs5.annotated } };
  const bl = requestList(big, metros).filter((r) => r.id.startsWith('acs5:zcta'));
  assert.ok(bl.length >= 2 && bl.every((r) => r.get.length <= 45));
  assert.deepEqual(bl.flatMap((r) => r.vars), big.acs5.variables, 'the same variables, split');
});

test('jam codes are missing, never numbers or zero; a real zero stays zero', () => {
  for (const [raw, why] of [[-666666666, 'sample'], [-999999999, 'cases'], [-888888888, 'na'], [null, 'null'], ['-666666666', 'sample'], ['abc', 'unreadable'], [-111111111, 'unreadable'], ['Varies', 'open']]) assert.deepEqual(readCell(raw, 'estimate'), { v: null, why }, String(raw));
  assert.deepEqual(readCell(-222222222, 'moe'), { v: null, why: 'moe' });
  assert.deepEqual(readCell(-333333333, 'moe'), { v: null, why: 'open' });
  assert.deepEqual(readCell(-555555555, 'moe'), { v: 0, why: null }, 'a controlled estimate has no sampling error');
  assert.deepEqual(readCell(0, 'estimate'), { v: 0, why: null });
  assert.deepEqual(readCell('1850', 'estimate'), { v: 1850, why: null });
  assert.deepEqual(readCell(-5, 'moe'), { v: null, why: 'unreadable' });
  assert.deepEqual(acsCell(0, 0), [0, 0]);
  assert.deepEqual(acsCell(-666666666, -222222222), [null, null, 'sample']);
  assert.deepEqual(acsCell(310, -222222222), [310, null, 'moe']);
  assert.deepEqual(acsCell(1000, -555555555), [1000, 0]);
  assert.ok(![acsCell(-999999999, 5), acsCell(-888888888, 5)].flat().includes(0), 'a jam is never stored as 0');
});

test('an open-ended median (median- or median+) is stored as open and not used', () => {
  assert.deepEqual(acsCell(250001, 100, 'median+'), [250001, 100, 'open']);
  assert.deepEqual(acsCell(2499, 50, 'median-'), [2499, 50, 'open']);
  assert.deepEqual(acsCell('Varies', -333333333, 'median+'), [null, null, 'open']);
  assert.equal(figure([250001, 100, 'open'], M).ok, false);
  assert.match(figure([250001, 100, 'open'], M).reason, /open end/);
  assert.equal(incomeRatio({ B19013_001: [250001, 100, 'open'] }, { B19013_001: [85000, 1200] }, M).ok, false);
});

const ACS_REQ = { id: 'acs5:zcta', table: 'acs5', level: 'zcta', vars: ['B25004_002', 'B25064_001'], get: ['B25004_002E', 'B25004_002M', 'B25064_001E', 'B25064_001M', 'B25064_001EA', 'B25064_001MA'], geoCols: ['zip code tabulation area'] };
const ACS_HEAD = ['B25004_002E', 'B25004_002M', 'B25064_001E', 'B25064_001M', 'B25064_001EA', 'B25064_001MA', 'zip code tabulation area'];
test('a response with a changed header, a ragged row, a duplicate geography or text that is not JSON is refused', () => {
  const ok = parseAcsResponse([ACS_HEAD, ['310', '130', '1850', '124', null, null, '78701']], ACS_REQ, rules);
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(ok.geos['78701'], { B25004_002: [310, 130], B25064_001: [1850, 124] });
  const bad = (json) => parseAcsResponse(json, ACS_REQ, rules).problems.length > 0;
  assert.ok(bad(ACS_HEAD.slice(1).map(String).length ? [ACS_HEAD.slice(1), ['310', '130', '1850', '124', null, null]] : null), 'a missing column');
  assert.ok(bad([['B25004_002X', ...ACS_HEAD.slice(1)], ['1', '2', '3', '4', null, null, '78701']]), 'a renamed column');
  assert.ok(bad([ACS_HEAD, ['310', '130', '1850', '124', null, '78701']]), 'a ragged row');
  assert.ok(bad([ACS_HEAD, ['1', '2', '3', '4', null, null, '78701'], ['1', '2', '3', '4', null, null, '78701']]), 'a duplicate geography');
  assert.ok(bad([ACS_HEAD, ['1', '2', '3', '4', null, null, '787']]), 'a geography that is not five digits');
  assert.ok(bad('<html>not json</html>'));
  assert.ok(bad({ error: 'x' }));
  assert.ok(bad([]));
  assert.ok(bad([ACS_HEAD, 'x']));
  const cbpReq = { level: 'county', naics: '00', get: ['ESTAB', 'EMP', 'PAYANN', 'EMP_N', 'EMP_F', 'ESTAB_F', 'PAYANN_F'], geoCols: ['state', 'county'] };
  const head = ['ESTAB', 'EMP', 'PAYANN', 'EMP_N', 'EMP_F', 'ESTAB_F', 'PAYANN_F', 'NAICS2017', 'state', 'county'];
  const c = parseCbpResponse([head, ['41200', '600000', '50000000', 'G', null, null, null, '00', '48', '453'], ['3', '0', '0', null, 'a', null, 'D', '00', '48', '021']], cbpReq);
  assert.deepEqual(c.problems, []);
  assert.deepEqual(c.geos['48453']['00'], { estab: [41200, null], emp: [600000, null], pay: [50000000, null], empNoise: 'G' });
  assert.deepEqual(c.geos['48021']['00'], { estab: [3, null], emp: [null, null, 'unreadable'], pay: [null, null, 'D'], empNoise: null }, 'a flag that is not one or two capitals is the word unreadable, never its text; a flag makes the figure missing, never a number');
  assert.ok(parseCbpResponse([head.slice(1), ['1']], cbpReq).problems.length > 0);
});

test('rental vacancy, income ratio and jobs per resident match the hand figures, margins included', () => {
  const rv = rentalVacancy({ B25004_002: [310, 130], B25004_003: [60, 41], B25003_003: [6200, 410] }, M);
  close(rv.value, 310 / 6570); close(rv.value, 0.047184, 1e-6); close(rv.margin, 0.019542, 1e-6); close(rv.rel, 0.4142, 1e-4);
  assert.deepEqual([rv.ok, rv.wide], [true, true]);
  close(sumMargin([130, 41, 410]), 432.07, 0.01);
  const ir = incomeRatio({ B19013_001: [72000, 9000] }, { B19013_001: [85000, 1200] }, M);
  close(ir.value, 0.847059); close(ir.margin, 0.106556, 1e-6); close(ir.rel, 0.1258, 1e-4);
  assert.deepEqual([ir.ok, ir.wide], [true, false]);
  const hotel = jobsPerResident({ B01003_001: [1330000, 0] }, { '00': { estab: [41200, null], emp: [600000, null], pay: [1, null], empNoise: 'G' } }, M);
  close(hotel.value, 0.451128); close(hotel.rel, 0.02, 1e-9); assert.equal(hotel.wide, false);
  close(jobsPerResident({ B01003_001: [715000, 0] }, { '00': { emp: [360000, null], empNoise: 'G' } }, M).value, 0.503497);
  // A proportion's radicand that would go negative takes a plus; a ratio takes a plus.
  close(proportionMargin(50, 1, 100, 100), Math.sqrt(1 + 0.25 * 10000) / 100);
  close(proportionMargin(10, 100, 100, 5), Math.sqrt(10000 - 0.01 * 25) / 100);
  close(ratioMargin(10, 1, 100, 1), Math.sqrt(1 + 0.01 * 1) / 100);
});

test('a missing input makes the derived figure missing, a tiny denominator too, and a zero denominator never divides', () => {
  const full = { B25004_002: [310, 130], B25004_003: [60, 41], B25003_003: [6200, 410] };
  for (const k of Object.keys(full)) assert.equal(rentalVacancy({ ...full, [k]: [null, null, 'sample'] }, M).ok, false, k);
  assert.match(rentalVacancy({ ...full, B25004_003: [null, null, 'sample'] }, M).reason, /too few survey responses/);
  assert.equal(rentalVacancy({ ...full, B25004_003: [60, null, 'moe'] }, M).reason, 'the Census could not compute a margin of error for this figure');
  assert.equal(rentalVacancy({ B25004_002: [10, 5], B25004_003: [5, 3], B25003_003: [60, 9] }, M).reason, REASONS.fewRentals, 'under 100 rental homes');
  assert.equal(rentalVacancy({ B25004_002: [0, 0], B25004_003: [0, 0], B25003_003: [0, 0] }, M).ok, false, 'a zero denominator');
  assert.equal(incomeRatio({ B19013_001: [72000, 9000] }, { B19013_001: [0, 0] }, M).ok, false);
  assert.equal(incomeRatio({ B19013_001: [72000, 9000] }, null, M).ok, false);
  assert.equal(jobsPerResident({ B01003_001: [0, 0] }, { '00': { emp: [5, null], empNoise: 'G' } }, M).ok, false);
  assert.equal(jobsPerResident({ B01003_001: [100, 0] }, { '00': { emp: [null, null, 'D'], empNoise: 'G' } }, M).ok, false, 'a withheld job count');
  assert.equal(jobsPerResident({ B01003_001: [100, 0] }, { '00': { emp: [5, null], empNoise: null } }, M).reason, REASONS.noNoise);
  assert.equal(jobsPerResident({ B01003_001: [100, 0] }, {}, M).reason, REASONS.noJobsFigure);
});

test('the margin rule at its edges: 0.30 is normal, just above is wide, 1.00 and above is not used; zero is zero only with a zero margin', () => {
  assert.deepEqual(judge(10, 3, M), { ok: true, value: 10, margin: 3, rel: 0.3, wide: false });
  assert.equal(judge(10, 3.0001, M).wide, true);
  assert.equal(judge(10, 9.99, M).ok, true);
  assert.equal(judge(10, 10, M).ok, false);
  assert.equal(judge(10, 12, M).reason, REASONS.marginAsLarge);
  assert.equal(judge(0, 0, M).ok, true);
  assert.equal(judge(0, 1, M).ok, false);
  assert.equal(judge(NaN, 1, M).ok, false);
  assert.equal(judge(5, -1, M).ok, false);
});

test('shard paths pass the documents path rule and keep a leading zero; only the stored states\' ZIP prefixes are stored', () => {
  const rule = /^[A-Za-z0-9_][A-Za-z0-9_./-]*$/;
  for (const [t, l, g, want] of [['acs5', 'zcta', '07030', 'area/acs/zcta/070.json'], ['acs5', 'zcta', '78701', 'area/acs/zcta/787.json'], ['acs5', 'county', '48453', 'area/acs/county/48.json'], ['cbp', 'zip', '02134', 'area/cbp/zip/021.json'], ['cbp', 'county', '08031', 'area/cbp/county/08.json']]) {
    assert.equal(shardPath(t, l, g), want); assert.match(shardPath(t, l, g), rule);
  }
  for (const bad of ['7870', '787011', '../../x', 'abcde', '']) assert.throws(() => shardPath('acs5', 'zcta', bad), /not an area geography/);
  assert.throws(() => shardPath('acs5', 'tract', '48453'));
  assert.deepEqual(['85001', '90210', '80202', '89101', '75001', '88510', '10001', '99501', '78701', '7870'].map((z) => zipState(z, rules)), ['AZ', 'CA', 'CO', 'NV', 'TX', 'TX', null, null, 'TX', null]);
  assert.throws(() => validateAreaRules({ ...rules, maxVariablesPerCall: 51 }, metros), /1 to 50/);
  assert.throws(() => validateAreaRules({ ...rules, margins: { ...M, wideFrom: 1, unusableFrom: 0.5 } }, metros), /wideFrom/);
  assert.throws(() => validateAreaRules({ ...rules, endpoint: 'https://example.test/data' }, metros), /endpoint/);
});

// A stored world (round test figures, not Census figures): one ZIP shard, one county shard, one CBP county shard, and a state document.
const world = () => {
  const docs = new Map();
  docs.set(STATE_PATH, { schema: 1, acs5: { vintage: 2024, period: '2020-2024', pulledOn: '2026-12-12', complete: true }, cbp: { vintage: 2023, pulledOn: '2026-12-12', complete: true } });
  docs.set('area/acs/zcta/787.json', { vintage: 2024, pulledOn: '2026-12-12', geos: { '78701': { B25004_002: [310, 130], B25004_003: [60, 41], B25003_003: [6200, 410], B19013_001: [72000, 9000], B25064_001: [1850, 124], B01003_001: [12400, 610], B25001_001: [9800, 540], B25003_001: [6900, 450], B25002_001: [9800, 540], B25002_003: [600, 200] }, '78799': { B25004_002: [null, null, 'sample'], B25004_003: [null, null, 'sample'], B25003_003: [null, null, 'sample'], B19013_001: [null, null, 'cases'] } } });
  docs.set('area/acs/county/48.json', { vintage: 2024, pulledOn: '2026-12-12', geos: { '48453': { B19013_001: [85000, 1200], B01003_001: [1330000, 0] } } });
  docs.set('area/cbp/county/48.json', { vintage: 2023, pulledOn: '2026-12-12', geos: { '48453': { '00': { estab: [41200, null], emp: [600000, null], pay: [1, null], empNoise: 'G' } } } });
  return docs;
};
test('areaFor says what is missing and why, never a nearest ZIP, and nothing when no tables are stored', () => {
  const docs = world();
  const read = (p) => docs.get(p) ?? null;
  const at = (loc) => areaFor(loc, read, rules, metros, { now: '2026-12-10' });
  assert.equal(areaFor({ zip: '78701', county: '48453' }, () => null, rules, metros), null, 'no state document: not loaded');
  const a = at({ zip: '78701', county: '48453' });
  close(a.measures.rentalVacancy.value, 0.047184); close(a.measures.incomeRatio.value, 0.847059); close(a.measures.jobsPerResident.value, 0.451128);
  assert.equal(a.stale, false);
  assert.deepEqual(a.facts.zip.map((f) => f.id), ['B25064_001', 'B19013_001', 'B01003_001', 'B25001_001', 'renterShare', 'vacantShare']);
  assert.equal(a.facts.zip[0].value, 1850);
  assert.equal(at({ zip: null, county: '48453' }).measures.rentalVacancy.reason, REASONS.noZip);
  assert.equal(at({ zip: '78701', county: null }).measures.jobsPerResident.reason, REASONS.noCounty);
  assert.equal(at({ zip: '78701', county: null }).measures.incomeRatio.reason, REASONS.noCounty);
  assert.equal(at({ zip: '10001', county: '48453' }).measures.rentalVacancy.reason, 'ZIP areas are stored only for AZ, CA, CO, NV and TX');
  assert.equal(at({ zip: '78702', county: '48453' }).measures.rentalVacancy.reason, REASONS.notZcta, 'a ZIP that is not a ZCTA: no nearby ZIP is used');
  assert.equal(at({ zip: '85001', county: '48453' }).measures.rentalVacancy.reason, REASONS.notStored, 'a stored state whose shard is not there');
  assert.match(at({ zip: '78799', county: '48453' }).measures.rentalVacancy.reason, /too few survey responses/);
  assert.equal(at({ zip: '78701', county: '06037' }).measures.jobsPerResident.reason, REASONS.notStored);
  assert.equal(at({ zip: '78701', county: '12345' }).measures.jobsPerResident.reason, REASONS.noCountyArea);
  assert.equal(areaFor({ zip: '78701', county: '48453' }, read, rules, metros, { now: '2026-12-31' }).stale, false);
  assert.equal(areaFor({ zip: '78701', county: '48453' }, read, rules, metros, { now: '2027-06-01' }).stale, true, 'three years after the vintage the page warns');
  // A shard from another vintage than the state document is marked as being refreshed.
  docs.get('area/acs/zcta/787.json').vintage = 2023;
  assert.equal(at({ zip: '78701', county: '48453' }).refreshing, true);
});

test('the notice and the caveat are word for word, and the key is scrubbed from any text', () => {
  assert.equal(NOTICE, 'This product uses the Census Bureau Data API but is not endorsed or certified by the Census Bureau.');
  assert.equal(CAVEAT, 'These are survey estimates for the whole ZIP area or county, not this building\'s rent, income or occupancy. A ZIP code tabulation area is the Census Bureau\'s approximation of a postal ZIP and can differ from it.');
  const key = 'PLANTEDKEY0123456789abcdef0123456789abcd';
  const text = `GET https://api.census.gov/data/2024/acs/acs5?get=x&key=${key} failed; again ?key=${key}&for=y; ${encodeURIComponent(key)}`;
  const out = scrubKey(text, key);
  assert.ok(!out.includes(key) && !/key=[A-Za-z0-9]{6}/.test(out), out);
  assert.equal(scrubKey(undefined, key), '');
});

test('buildDocuments keeps only the stored states\' ZIP areas and the six metros\' counties, refuses a short or mostly suppressed table, and loses nothing else', () => {
  const zreq = { request: { level: 'zcta', state: null }, geos: {} };
  for (let i = 0; i < 40; i += 1) zreq.geos[String(78700 + i)] = { B25064_001: [1000 + i, 10] };
  zreq.geos['10001'] = { B25064_001: [2000, 10] };
  zreq.geos['07030'] = { B25064_001: [2000, 10] };
  const county = (state, ids) => ({ request: { level: 'county', state }, geos: Object.fromEntries(ids.map((id) => [id, { B25064_001: [1500, 20] }])) });
  const parts = [zreq, county('48', ['48453', '48021', '48055', '48209', '48491', '48001']), county('08', ['08001', '08005', '08014', '08019', '08031', '08035', '08039', '08047', '08059', '08093', '08999']), county('06', ['06037', '06059', '06073']), county('04', ['04013', '04021']), county('32', ['32003'])];
  const r = buildDocuments({ table: 'acs5', parts, rules, metros, now: '2026-12-12T10:00:00.000Z' });
  assert.deepEqual(r.problems, []);
  assert.deepEqual(Object.keys(r.docs).sort(), ['area/acs/county/04.json', 'area/acs/county/06.json', 'area/acs/county/08.json', 'area/acs/county/32.json', 'area/acs/county/48.json', 'area/acs/zcta/787.json']);
  assert.equal(Object.keys(r.docs['area/acs/zcta/787.json'].geos).length, 40, 'New York and New Jersey ZIPs are not stored');
  assert.deepEqual(Object.keys(r.docs['area/acs/county/48.json'].geos).sort(), ['48021', '48055', '48209', '48453', '48491'], 'only the metros\' counties');
  assert.deepEqual([r.rows.zcta, r.rows.county, r.stored.zcta, r.stored.county], [42, 6 + 11 + 3 + 2 + 1, 40, 21]);
  assert.ok(JSON.stringify(r.docs).indexOf('?') === -1 && !JSON.stringify(r.docs).includes('key='), 'no query string in anything stored');
  assert.equal(r.docs['area/acs/zcta/787.json'].source, 'https://api.census.gov/data/2024/acs/acs5');
  // A metro county missing, a shrinking table, a mostly suppressed one.
  assert.match(buildDocuments({ table: 'acs5', parts: parts.map((p, i) => (i === 5 ? county('32', []) : p)), rules, metros, now: '2026-12-12' }).problems.join(), /county 32003 is missing/);
  assert.match(buildDocuments({ table: 'acs5', parts, rules, metros, previous: { rows: { zcta: 500, county: 21 } }, now: '2026-12-12' }).problems.join(), /shrank/);
  const sup = { ...zreq, geos: Object.fromEntries(Object.keys(zreq.geos).map((k) => [k, { B25064_001: [null, null, 'sample'] }])) };
  assert.match(buildDocuments({ table: 'acs5', parts: [sup, ...parts.slice(1)], rules, metros, now: '2026-12-12' }).problems.join(), /mostly suppressed/);
  assert.deepEqual(buildDocuments({ table: 'acs5', parts: [sup, ...parts.slice(1)], rules, metros, now: '2026-12-12' }).docs, {}, 'nothing is stored from a refused table');
});
