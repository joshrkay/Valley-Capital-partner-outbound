// Austin's rule file, decision gate, request grammar, strict parsers and response readers (src/austin.mjs, part 1: pure). Invented values only (test/austin-kit.mjs); no request to any
// service. The fields a request names are listed here in full, so a change to them is a change to this test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  loadAustinRules, validateAustinRules, austinDecision, NOT_DECIDED, NEVER_PATTERN, ALLOWED_PARAM_KEYS, KINDS, buildRequest, pageRequest, requestList, requestProblems, requestUrl, yearFrom, bucketClasses,
  readIssueDate, numStr, readPermitNumber, readClassCode, parseAddress, parsePermit, readMeta, readCount, readLatest, readClasses, readGrouped, readPage, UNREADABLE, NOT_ON_LIST,
} from '../src/austin.mjs';
import { rowAttrs, NOW, LICENCE_DESCRIPTION, MULTI } from './austin-kit.mjs';

const rules = loadAustinRules();
const Y = yearFrom(rules, NOW);
const clone = (o) => JSON.parse(JSON.stringify(o));
const COLUMNS = (over = {}) => Object.entries(rules.fieldTypes).map(([fieldName, dataTypeName]) => ({ fieldName, dataTypeName: over[fieldName] ?? dataTypeName, cachedContents: { top: [{ item: 'JORDAN PLANTED', count: '9' }] } }));
const META = (o = {}) => ({ id: '3syk-w9eu', licenseId: 'USGOV_WORKS', license: { name: 'Public Domain U.S. Government', termsLink: 'https://www.usa.gov/government-works' }, attribution: 'City of Austin, Texas - data.austintexas.gov', description: LICENCE_DESCRIPTION,
  rowsUpdatedAt: 1796821738, columns: COLUMNS(), ...o });

test('the shipped rule file is valid, switched to the City of Austin, and the fixed values are what the metadata showed', () => {
  assert.equal(rules.datasetId, '3syk-w9eu');
  assert.equal(rules.userAgent, 'Public-data research client');
  assert.deepEqual(rules.eligibleCounties, ['48453', '48491', '48209']);
  assert.equal(rules.metroCbsa, '12420');
  assert.equal(rules.licence.licenseId, 'USGOV_WORKS');
  assert.equal(yearFrom(rules, NOW), 2016, 'permitYears of 10 and a pull in 2026');
  assert.equal(bucketClasses(rules).length, 15);
  assert.ok(Array.isArray(rules.unconfirmed) && rules.unconfirmed.length >= 5);
  // A damaged rule file is refused with a plain error.
  for (const [name, mutate] of Object.entries({ 'another host': (r) => { r.host = 'example.test'; }, 'a star in the fields': (r) => { r.fields.push('*'); }, 'a never field in the fields': (r) => { r.fields.push('contractor_full_name'); r.fieldTypes.contractor_full_name = 'text'; },
    'a field that matches the never pattern': (r) => { r.fields.push('owner_name'); r.fieldTypes.owner_name = 'text'; }, 'a missing type': (r) => { delete r.fieldTypes.jurisdiction; }, 'a quote in a class': (r) => { r.permits.workClasses.push("New' OR 1=1 --"); },
    'a class in two buckets': (r) => { r.supply.buckets.retail.classes.push(r.supply.buckets.office.classes[0]); }, 'a bad class shape': (r) => { r.supply.buckets.retail.classes[0] = 'Stores'; }, 'pageFields outside the fields': (r) => { r.pageFields.push('tcad_id'); },
    'no licence hash': (r) => { r.licence.descriptionSha256 = 'x'; }, 'a window that is not one': (r) => { r.rowCountWindow = { min: 5, max: 5 }; } })) {
    const r = clone(rules); mutate(r);
    assert.throws(() => validateAustinRules(r), /austin\.json is not valid/, name);
  }
  assert.throws(() => validateAustinRules(null), /not an object/);
});

test('the decision gate: only enabled true with a real date and some text after the colon opens it; the shipped config does not; no environment variable does', () => {
  const shipped = JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
  assert.equal(shipped.place.austin.enabled, false);
  assert.match(shipped.place.austin.waitingOn, /^A principal's decision on the terms of the City of Austin's open data/);
  assert.equal(austinDecision(shipped).allowed, false);
  assert.equal(NOT_DECIDED, "A principal has not recorded a decision on Austin's terms, so nothing was requested.");
  const D = (decided, enabled = true) => ({ place: { austin: { enabled, decided } } });
  assert.deepEqual(austinDecision(D("A principal's decision of 2027-01-05: the City's licence allows a stored weekly pull (a test fixture).")), { allowed: true, reason: null });
  for (const bad of [undefined, {}, { place: {} }, { place: { denver: D('x').place.austin } }, D("A principal's decision of 2027-01-05: ok", false), D(undefined), D('yes'), D("A principal's decision of 2027-01-05"), D("A principal's decision of 2027-01-05:"), D("A principal's decision of 2027-01-05:    "),
    D("A principal's decision of 2027-02-30: ok"), D("A principal's decision of 2027-13-01: ok"), D("a principal's decision of 2027-01-05: ok"), D("A principal's decision of 27-01-05: ok"), { place: { austin: { enabled: 'true', decided: "A principal's decision of 2027-01-05: ok" } } }]) {
    assert.deepEqual(austinDecision(bad), { allowed: false, reason: NOT_DECIDED }, JSON.stringify(bad));
  }
  const saved = { a: process.env.AUSTIN_ENABLED, b: process.env.PLACE_AUSTIN_ENABLED, c: process.env.AUSTIN_DECIDED };
  Object.assign(process.env, { AUSTIN_ENABLED: 'true', PLACE_AUSTIN_ENABLED: 'true', AUSTIN_DECIDED: "A principal's decision of 2027-01-05: ok" });
  try { assert.equal(austinDecision({}).allowed, false); assert.equal(austinDecision(shipped).allowed, false); } finally { for (const [k, v] of [['AUSTIN_ENABLED', saved.a], ['PLACE_AUSTIN_ENABLED', saved.b], ['AUSTIN_DECIDED', saved.c]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
});

test('the request list is a function of the rule file and the year: the exact fields requested, only the five parameter keys, one host, and no never-field anywhere', () => {
  const list = [...requestList(rules, Y), pageRequest(rules, Y, 0), pageRequest(rules, Y, 123456)];
  assert.deepEqual(list.map((r) => r.id), ['meta', 'count:all', 'count:permits', 'latest', 'classes', 'supply', 'excluded', 'zipmix', 'page:0', 'page:123456']);
  assert.deepEqual(KINDS.slice().sort(), [...new Set(list.map((r) => r.kind))].sort());
  // The allow-list of fields, written out here.
  assert.deepEqual(rules.fields, ['permittype', 'permit_class_mapped', 'permit_class', 'work_class', 'status_current', 'issue_date', 'calendar_year_issued', 'permit_number', 'housing_units', 'total_new_add_sqft', 'remodel_repair_sqft', 'total_job_valuation', 'certificate_of_occupancy', 'original_address1', 'original_zip', 'jurisdiction', 'project_id']);
  assert.deepEqual(rules.pageFields, ['project_id', 'permit_number', 'issue_date', 'calendar_year_issued', 'permittype', 'permit_class_mapped', 'permit_class', 'work_class', 'status_current', 'housing_units', 'total_new_add_sqft', 'remodel_repair_sqft', 'total_job_valuation', 'certificate_of_occupancy', 'original_address1', 'original_zip']);
  const selects = Object.fromEntries(list.map((r) => [r.id, r.params.$select]));
  assert.deepEqual(selects, { meta: undefined, 'count:all': 'count(*)', 'count:permits': 'count(*)', latest: 'max(issue_date) as latest', classes: 'permit_class,count(*) as n',
    supply: 'original_zip,calendar_year_issued,permit_class,count(*) as n,sum(housing_units) as u,count(housing_units) as uc,sum(total_new_add_sqft) as s,count(total_new_add_sqft) as sc', excluded: 'original_zip,calendar_year_issued,count(*) as n', zipmix: 'original_zip,jurisdiction,count(*) as n',
    'page:0': rules.pageFields.join(','), 'page:123456': rules.pageFields.join(',') });
  for (const r of list) {
    assert.deepEqual(requestProblems(rules, r), [], r.id);
    assert.ok(Object.keys(r.params).every((k) => ALLOWED_PARAM_KEYS.includes(k)), r.id);
    for (const v of Object.values(r.params)) { assert.doesNotMatch(v, NEVER_PATTERN, r.id); for (const f of rules.neverFields) assert.ok(!new RegExp(`\\b${f}\\b`, 'i').test(v), `${r.id} names ${f}`); assert.ok(!/\*/.test(v.replace(/count\(\*\)/g, '')), r.id); }
    assert.ok(requestUrl(rules, r).startsWith('https://data.austintexas.gov/'), r.id);
    assert.ok(!/ /.test(requestUrl(rules, r)) && !/\+/.test(requestUrl(rules, r)), 'spaces are written %20 and nothing is a plus');
  }
  // The where texts, written out.
  const byId = Object.fromEntries(list.map((r) => [r.id, r.params]));
  assert.equal(byId['count:permits'].$where, `permittype='BP' AND permit_class_mapped='Commercial' AND calendar_year_issued >= ${Y} AND work_class in('New','Addition','Addition and Remodel','Remodel','Shell')`);
  assert.equal(byId['page:123456'].$where, `${byId['count:permits'].$where} AND project_id > 123456`);
  assert.equal(byId['page:0'].$order, 'project_id ASC');
  assert.equal(byId['page:0'].$limit, '5000');
  assert.match(byId.supply.$where, /^permittype='BP' AND work_class='New' AND calendar_year_issued >= 2016 AND permit_class in\('C- 105 Five or More Family Bldgs',.*\) AND \(housing_units IS NULL OR housing_units <= 1500\) AND \(total_new_add_sqft IS NULL OR total_new_add_sqft <= 3000000\) AND \(status_current IS NULL OR \(status_current not in\('VOID','Withdrawn','Aborted'\) AND status_current not like 'Cancelled%'\)\)$/);
  assert.match(byId.excluded.$where, /\(housing_units > 1500 OR total_new_add_sqft > 3000000\)/);
  assert.equal(byId.zipmix.$where, `permittype='BP' AND calendar_year_issued >= ${Y}`);
  assert.equal(list[0].path, 'api/views/3syk-w9eu.json');
  assert.ok(list.slice(1).every((r) => r.path === 'resource/3syk-w9eu.json'));
  // A remodel floor changes the where text, still inside the grammar.
  const floored = { ...rules, permits: { ...rules.permits, remodelMinSqft: 2000 } };
  assert.match(buildRequest(floored, 'count:permits', { year: Y }).params.$where, /AND \(work_class != 'Remodel' OR remodel_repair_sqft >= 2000\)$/);
  assert.deepEqual(requestProblems(floored, buildRequest(floored, 'page', { year: Y, after: 5 })), []);
  // The year is the clock's, and a page starts after a whole number.
  assert.equal(yearFrom(rules, new Date('2027-01-01T00:00:00Z')), 2017);
  assert.throws(() => pageRequest(rules, Y, -1), /whole project id/);
  assert.throws(() => pageRequest(rules, Y, 1.5), /whole project id/);
  assert.throws(() => pageRequest(rules, Y, '5'), /whole project id/);
});

test('the grammar refuses what is not exactly a fixed form: another key, another field, a star, a never field, a changed where, a year that is not a year', () => {
  const page = pageRequest(rules, Y, 0);
  const tamper = (f) => { const r = clone(page); f(r); return requestProblems(rules, r); };
  assert.ok(tamper((r) => { r.params.$q = 'x'; }).length, 'an extra key');
  assert.ok(tamper((r) => { r.params.$select = '*'; }).length, 'a star');
  assert.ok(tamper((r) => { r.params.$select += ',contractor_full_name'; }).length, 'a people field');
  assert.ok(tamper((r) => { r.params.$select += ',description'; }).length, 'free text');
  assert.ok(tamper((r) => { r.params.$select += ',tcad_id'; }).length, 'a parcel number');
  assert.ok(tamper((r) => { r.params.$select += ',latitude'; }).length, 'a coordinate');
  assert.ok(tamper((r) => { r.params.$select += ',jurisdiction'; }).length, 'a field outside the page fields');
  assert.ok(tamper((r) => { r.params.$where += " OR permit_location like '%QUILLON%'"; }).length, 'a where that names a never field');
  assert.ok(tamper((r) => { r.params.$where = r.params.$where.replace('Commercial', 'Residential'); }).length, 'a changed where');
  assert.ok(tamper((r) => { r.params.$where += ' AND original_address1 = \'4417 E QUILLON WAY\''; }).length, 'a deal\'s street in a where');
  assert.ok(tamper((r) => { r.params.$limit = '50000'; }).length, 'a changed limit');
  assert.ok(tamper((r) => { r.year = '2016'; }).length, 'a year that is text');
  assert.ok(tamper((r) => { r.year = 1066; }).length, 'a year out of range');
  assert.ok(tamper((r) => { r.after = -4; }).length, 'a negative after');
  assert.ok(tamper((r) => { r.path = 'resource/other-data.json'; }).length, 'another dataset');
  assert.ok(requestProblems(rules, { kind: 'rows', params: {} }).length, 'a kind that is not fixed');
  assert.ok(requestProblems(rules, buildRequest(rules, 'count:permits', { year: Y }) && { ...buildRequest(rules, 'count:permits', { year: Y }), params: { $select: 'count(*)', $where: "permit_number='9026-000001 BP'" } }).length);
});

test('dates, numbers, permit numbers, class codes and addresses are read strictly; a permit number is not mistaken for a phone number', () => {
  assert.equal(readIssueDate('2026-12-08T00:00:00.000'), '2026-12-08');
  assert.equal(readIssueDate('2026-12-08T00:00:00'), '2026-12-08');
  for (const bad of ['2026-12-08', '2026-12-08T10:00:00.000', '2026-12-08T00:00:00Z', '2026-02-30T00:00:00.000', '1066-01-01T00:00:00.000', 1796821738, 'soon', '12/08/2026']) assert.equal(readIssueDate(bad), UNREADABLE, String(bad));
  assert.equal(readIssueDate(null), null);
  assert.equal(readIssueDate('  '), null);
  assert.equal(numStr('118'), 118);
  assert.equal(numStr('90000.5'), 90000.5);
  assert.equal(numStr('0', { zeroIsNone: true }), null);
  assert.equal(numStr(null), null);
  for (const bad of ['-5', '+5', '1e3', 'ten', '1,000', '$5', '5 ', 'NaN', {}, true]) assert.ok(numStr(bad) === UNREADABLE || (bad === '5 ' && numStr(bad) === 5), String(bad));
  assert.equal(numStr('1501', { max: 1500, int: true }), UNREADABLE, 'over the bound');
  assert.equal(numStr('4.5', { max: 1500, int: true }), UNREADABLE, 'not whole');
  assert.equal(numStr('6000000000', { max: rules.permits.limits.maxValuation }), UNREADABLE, 'a valuation over five billion');
  // The trap: the ten digits of a permit number are not a phone number.
  assert.equal(readPermitNumber('9000-000001 BP'), '9000-000001 BP');
  assert.equal(readPermitNumber(' 9026-123456 BP '), '9026-123456 BP');
  for (const bad of ['9000-000001', '9000-00001 BP', '9000-000001 EP', 'x@example.test', '9000-000001 BP; DROP', '', undefined]) assert.ok(readPermitNumber(bad) === null || readPermitNumber(bad) === UNREADABLE, String(bad));
  assert.equal(readPermitNumber('9000-000001 BPX'), UNREADABLE);
  assert.equal(readClassCode('C- 105 Five or More Family Bldgs'), 'C105');
  assert.equal(readClassCode('C-1000 Commercial Remodel'), 'C1000');
  assert.equal(readClassCode('R- 101 Single Family Houses'), 'R101');
  assert.equal(readClassCode('Jordan Sample'), NOT_ON_LIST, 'a name is not a class code');
  assert.equal(readClassCode('C-12'), NOT_ON_LIST);
  assert.equal(readClassCode(''), null);
  assert.equal(readClassCode(5), UNREADABLE);
  const a = parseAddress('4417 E QUILLON WAY STE 200', rules);
  assert.deepEqual(a, { ok: true, parts: { n: 4417, ns: null, pre: 'E', name: 'QUILLON', type: 'WAY', post: null, unit: '200' } });
  assert.equal(parseAddress('88 Sample St', rules).parts.name, 'SAMPLE');
  assert.equal(parseAddress('100 IH 917 SVRD', rules).ok, true);
  for (const [bad, reason] of [['CALL 512-555-0100 NOW', 'unreadable'], ['4417 E QUILLON WAY me@example.test', 'unreadable'], ['MAIN STREET', 'no_number'], ['', 'blank'], [null, 'blank'], [5, 'unreadable'], ['9'.repeat(200), 'unreadable'], ['100 ' + 'A'.repeat(60) + ' ST', 'unreadable']]) {
    assert.deepEqual(parseAddress(bad, rules), { ok: false, reason }, String(bad));
  }
});

const GOOD = (o = {}) => parsePermit(rowAttrs(o), rules, { year: Y, today: '2026-12-12' });
test('a permit row is read strictly: its row, its site, and the reason for every refusal; nothing outside the requested fields is read', () => {
  const p = GOOD({ certificate_of_occupancy: 'Yes', status_current: 'Final' });
  assert.equal(p.ok, true);
  assert.deepEqual(p.site, [4417, null, 'E', 'QUILLON', 'WAY', null, '78701']);
  assert.deepEqual(p.row, ['9026-000001 BP', '2026-06-01', 'C105', 'New', 'F', 118, 90000, null, 7000000, 'Yes', null]);
  // A value the City writes that is not on a closed list, or not a code, is the fixed marker and never the City's words.
  const odd = GOOD({ permit_class: 'Jordan Sample Holdings', status_current: 'Ask for Pat', certificate_of_occupancy: 'Maybe, ask Pat Example' });
  assert.deepEqual([odd.row[2], odd.row[4], odd.row[9]], [NOT_ON_LIST, NOT_ON_LIST, NOT_ON_LIST]);
  assert.doesNotMatch(JSON.stringify(odd), /Jordan|Pat|Maybe/);
  assert.equal(GOOD({ status_current: 'void' }).row[4], 'V', 'a status is matched without regard to case');
  // Zero means not recorded; out of range and negative are unreadable.
  assert.deepEqual(GOOD({ housing_units: '0', total_new_add_sqft: '0', total_job_valuation: '0' }).row.slice(5, 9), [null, null, null, null]);
  assert.deepEqual(GOOD({ housing_units: '1501', total_new_add_sqft: '3000001', total_job_valuation: '-4' }).row.slice(5, 9), [UNREADABLE, UNREADABLE, null, UNREADABLE]);
  const reasons = (o) => GOOD(o).reason;
  assert.equal(reasons({ permittype: 'EP' }), 'filter');
  assert.equal(reasons({ permit_class_mapped: 'Residential' }), 'filter');
  assert.equal(reasons({ work_class: 'Demolition' }), 'filter');
  assert.equal(reasons({ permit_number: '9026-000001 EP' }), 'number');
  assert.equal(reasons({ permit_number: undefined }), 'number');
  assert.equal(reasons({ issue_date: undefined }), 'date', 'a blank date is unreadable');
  assert.equal(reasons({ issue_date: '2026-06-01' }), 'date');
  assert.equal(reasons({ issue_date: '2027-06-01T00:00:00.000', calendar_year_issued: '2027' }), 'date', 'after the pull');
  assert.equal(reasons({ calendar_year_issued: '2025' }), 'date', 'the year does not match the date');
  assert.equal(reasons({ issue_date: '2012-06-01T00:00:00.000', calendar_year_issued: '2012' }), 'window');
  assert.equal(reasons({ original_address1: 'CALL 512-555-0100' }), 'address');
  assert.equal(reasons({ original_address1: 'NO NUMBER ROAD' }), 'address');
  assert.equal(reasons({ original_address1: undefined }), 'address');
  // A ZIP that is blank or unreadable gives a site with no ZIP, and is counted.
  assert.deepEqual([GOOD({ original_zip: undefined }).site[6], GOOD({ original_zip: undefined }).zipBlank], [null, true]);
  assert.deepEqual([GOOD({ original_zip: '7870' }).site[6], GOOD({ original_zip: '7870' }).zipUnreadable], [null, true]);
  // Keys that are not requested are never read.
  const hostile = GOOD({ contractor_full_name: 'JORDAN SAMPLE', applicant_org: 'SAMPLE HOLDINGS', description: 'tenant PAT EXAMPLE', tcad_id: '9999', latitude: '30.1', location: 'x' });
  assert.doesNotMatch(JSON.stringify(hostile), /JORDAN|SAMPLE HOLDINGS|PAT|9999|30\.1/);
});

test('the metadata reader reads only whitelisted keys, never returns the body, and stops on a changed licence, id or type', () => {
  const ok = readMeta(META(), rules);
  assert.deepEqual(ok, { ok: true, edited: '2026-12-09T13:08:58Z' });
  assert.doesNotMatch(JSON.stringify(ok), /JORDAN|PLANTED|cachedContents|Disclaimer/);
  const hostile = META({ cachedContents: { top: [{ item: 'JORDAN PLANTED', count: '5' }] }, metadata: { custom: { name: 'PAT EXAMPLE' } }, owner: { displayName: 'PAT EXAMPLE', email: 'pat@example.test' } });
  assert.doesNotMatch(JSON.stringify(readMeta(hostile, rules)), /JORDAN|PAT|example\.test/);
  assert.equal(readMeta(META({ id: 'abcd-efgh' }), rules).terms, true);
  assert.equal(readMeta(META({ description: `${LICENCE_DESCRIPTION} ` }), rules).terms, true);
  assert.equal(readMeta(META({ description: LICENCE_DESCRIPTION.replace('informational', 'official') }), rules).terms, true);
  assert.equal(readMeta(META({ licenseId: 'CC_BY' }), rules).terms, true);
  assert.equal(readMeta(META({ attribution: 'Someone else' }), rules).terms, true);
  assert.equal(readMeta(META({ license: { name: 'Public Domain U.S. Government', termsLink: 'https://example.test/terms' } }), rules).terms, true);
  assert.equal(readMeta(META({ columns: COLUMNS({ total_job_valuation: 'text' }) }), rules).ok, false);
  assert.match(readMeta(META({ columns: COLUMNS({ total_job_valuation: 'text' }) }), rules).problem, /^1 requested field\(s\) are missing or have a type/);
  assert.equal(readMeta(META({ columns: COLUMNS().filter((c) => c.fieldName !== 'jurisdiction') }), rules).ok, false);
  for (const bad of [null, [], 'x', { error: true }, META({ rowsUpdatedAt: 'now' }), META({ rowsUpdatedAt: -1 }), META({ columns: 'none' })]) assert.equal(readMeta(bad, rules).ok, false);
});

test('the answers are read strictly: a count, the latest date, the class list, a grouped answer, and a page', () => {
  assert.deepEqual(readCount([{ count: '45220' }]), { ok: true, count: 45220 });
  for (const bad of [[{ count: 'many' }], [{ count: 45220 }], [], {}, [{ count: '1' }, { count: '2' }], null]) assert.equal(readCount(bad).ok, false);
  assert.deepEqual(readLatest([{ latest: '2026-12-08T00:00:00.000' }]), { ok: true, latest: '2026-12-08' });
  for (const bad of [[{ latest: 'Tuesday' }], [{}], [], null]) assert.equal(readLatest(bad).ok, false);
  const classes = bucketClasses(rules).map((permit_class) => ({ permit_class, n: '5' }));
  assert.equal(readClasses(classes, rules).ok, true);
  assert.equal(readClasses([...classes, { permit_class: 'Other', n: '1' }], rules).ok, true);
  const missing = readClasses(classes.slice(1), rules);
  assert.deepEqual([missing.ok, missing.problem], [false, '1 permit class(es) the supply figures count were not found, so the City may have renamed them']);
  assert.equal(readClasses(Array.from({ length: 200 }, (_, i) => ({ permit_class: `x${i}` })), rules).ok, false, 'as long as its limit');
  const g = readGrouped([{ original_zip: '78701', n: '3', extra: 'JORDAN' }], 50, ['original_zip', 'n', 'u']);
  assert.deepEqual(g, { ok: true, rows: [{ original_zip: '78701', n: '3', u: null }] });
  assert.equal(readGrouped([{ a: 1 }, { a: 2 }], 2, ['a']).ok, false, 'a grouped answer as long as its limit');
  assert.equal(readGrouped({ error: 'x' }, 10, ['a']).ok, false);
  const page = (ids, extra = {}) => ids.map((id) => ({ ...rowAttrs({ project_id: String(id) }), ...extra }));
  const r = readPage(page([5, 9, 12], { contractor_full_name: 'JORDAN SAMPLE', applicant_org: 'SAMPLE HOLDINGS', tcad_id: '99', description: 'x', location: 'y' }), rules);
  assert.deepEqual([r.ok, r.rows.length, r.more, r.lastId], [true, 3, false, 12]);
  assert.doesNotMatch(JSON.stringify(r), /JORDAN|HOLDINGS|tcad|contractor|applicant|description|location/);
  assert.deepEqual(Object.keys(r.rows[0]), rules.pageFields);
  assert.equal(readPage(page(Array.from({ length: 5000 }, (_, i) => i + 1)), rules).more, true, 'a full page may have another');
  for (const bad of [page([5, 5]), page([9, 5]), page([0]), [{ ...rowAttrs(), project_id: 'abc' }], { error: 'x' }, [1, 2], page([5]).map((x) => ({ ...x, project_id: undefined }))]) assert.equal(readPage(bad, rules).ok, false);
  assert.equal(MULTI.startsWith('C- 105'), true);
});

test('a page must start above the previous page\'s last id; a year sent as a number is read', () => {
  const page = (ids) => ids.map((id) => rowAttrs({ project_id: String(id) }));
  assert.equal(readPage(page([10, 11]), rules, 9).ok, true);
  assert.equal(readPage(page([9, 11]), rules, 9).ok, false, 'the first id of a page must be higher than the previous last');
  assert.equal(readPage(page([5, 11]), rules, 9).ok, false);
  assert.equal(GOOD({ calendar_year_issued: 2026 }).ok, true, 'a number is read like its text');
  assert.equal(GOOD({ calendar_year_issued: 2025 }).reason, 'date');
});
