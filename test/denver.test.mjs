// Denver, part 1 (src/denver.mjs, denver.json): the rule file, the decision gate, the request grammar, the strict parsers and the shape checks of a response. Invented
// parcels and permits only; no number below is a real parcel number or address. No request of any kind is made.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { LICENCE } from './denver-kit.mjs';
import { loadDenverRules, validateDenverRules, denverDecision, NOT_DECIDED, whereFor, WHERE_FORMS, pageRequest, requestList, requestUrl, requestProblems, ALLOWED_PARAM_KEYS, NEVER_PATTERN,
  parseParcel, parsePermit, buildDocuments, readDate, readCoDate, looksPersonal, NOT_ON_LIST, readItemInfo, readLayerInfo, readCount, readPage, typeProblems, UNREADABLE, PARCEL_COLS, PERMIT_COLS } from '../src/denver.mjs';

const rules = loadDenverRules();
const clone = (x) => JSON.parse(JSON.stringify(x));


test('the licence text the plan quoted has the length and SHA-256 the rule file records (prefix 1f4202215cdd0c33)', () => {
  assert.equal(LICENCE.length, 1094);
  const h = createHash('sha256').update(LICENCE).digest('hex');
  assert.ok(h.startsWith('1f4202215cdd0c33'));
  assert.equal(h, rules.licence.sha256);
  assert.equal(rules.licence.length, 1094);
  assert.match(LICENCE, /^USE CONSTRAINTS/);
  assert.match(LICENCE, /NOT FOR ENGINEERING PURPOSES\.$/);
});

test('the rule file is valid, holds no people field, and a bad one is refused in plain words', () => {
  assert.doesNotThrow(() => validateDenverRules(rules));
  for (const key of ['parcels', 'permits']) {
    const L = rules.layers[key];
    assert.ok(L.fields.every((f) => !NEVER_PATTERN.test(f) && !L.neverFields.includes(f)), key);
    assert.ok(L.fields.includes('OBJECTID') && L.fields.includes('SCHEDNUM'));
  }
  assert.deepEqual(rules.layers.parcels.keepClasses, ['1220', '1225', '1250']);
  assert.ok(!rules.layers.parcels.keepClasses.includes('0200'), 'commercial vacant land is dropped');
  assert.deepEqual([rules.permitYears, rules.maxStoredBytes, rules.shards, rules.pageSize], [10, 8000000, 64, 2000]);
  assert.doesNotMatch(rules.userAgent, /valley|capital|partner|github|outbound|http/i, 'a neutral user agent names no firm, person or repository');
  const bad = (mutate, re) => { const r = clone(rules); mutate(r); assert.throws(() => validateDenverRules(r), re); };
  bad((r) => { r.layers.parcels.fields.push('OWNER_NAME'); }, /never requested/);
  bad((r) => { r.layers.permits.fields.push('CONTRACTOR_NAME'); }, /never requested/);
  bad((r) => { r.layers.permits.fields.push('APPLICANT_PHONE'); }, /never requested/);
  bad((r) => { r.layers.parcels.fields.push('LEGAL_DESC'); }, /never requested/);
  bad((r) => { r.layers.parcels.fields = ['*']; }, /field names/);
  bad((r) => { r.layers.parcels.fields = r.layers.parcels.fields.filter((f) => f !== 'SCHEDNUM'); }, /OBJECTID and SCHEDNUM/);
  bad((r) => { r.host = 'example.test'; }, /host and base/);
  bad((r) => { r.pageSize = 5000; }, /pageSize/);
  bad((r) => { r.permitYears = 0; }, /permitYears/);
  bad((r) => { r.maxStoredBytes = 0; }, /maxStoredBytes/);
  bad((r) => { r.licence.sha256 = 'abc'; }, /SHA-256/);
  bad((r) => { r.layers.parcels.keepClasses = ['12']; }, /four-digit/);
  bad((r) => { r.userAgent = ''; }, /userAgent/);
});

test('the decision gate: a network pull may run only with place.denver enabled AND a principal\'s decision text; absent, false, or enabled without the text all refuse', () => {
  const yes = { place: { denver: { enabled: true, decided: "A principal's decision of 2027-01-05: Denver's open-data terms allow an internal, stored, weekly pull." } } };
  assert.deepEqual(denverDecision(yes), { allowed: true, reason: null });
  for (const config of [undefined, null, {}, { place: {} }, { place: { denver: {} } }, { place: { denver: { enabled: false } } }, { place: { denver: { enabled: true } } }, { place: { denver: { enabled: true, decided: '' } } }, { place: { denver: { enabled: true, decided: 'yes' } } },
    { place: { denver: { enabled: true, decided: "A principal decided on 2027-01-05" } } }, { place: { denver: { enabled: 'true', decided: yes.place.denver.decided } } }, { place: { denver: { enabled: false, decided: yes.place.denver.decided } } },
    { place: { denver: { enabled: true, decided: 7 } } }, { place: { denver: { enabled: true, decided: "A principal's decision of 27-1-5: x" } } }]) {
    assert.deepEqual(denverDecision(config), { allowed: false, reason: NOT_DECIDED }, JSON.stringify(config));
  }
  assert.equal(NOT_DECIDED, "A principal has not recorded a decision on Denver's terms, so nothing was requested.");
  // The shipped config.json records no decision.
  assert.equal(denverDecision(JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8'))).allowed, false);
});

test('the request list is a function of denver.json alone, every request is inside the grammar, and the where text is one of two fixed forms', () => {
  const list = requestList(rules);
  assert.deepEqual(list, requestList(rules));
  assert.equal(requestList.length, 1, 'one parameter, the rule file');
  assert.deepEqual(list.map((r) => r.id), ['parcels:item', 'parcels:layer', 'parcels:count', 'permits:item', 'permits:layer', 'permits:count']);
  for (const req of [...list, pageRequest(rules, 'parcels', 0), pageRequest(rules, 'parcels', 123456), pageRequest(rules, 'permits', 0), pageRequest(rules, 'permits', 999)]) {
    assert.deepEqual(requestProblems(rules, req), [], req.id);
    assert.ok(Object.keys(req.params).every((k) => ALLOWED_PARAM_KEYS.includes(k)));
    assert.ok(requestUrl(rules, req).startsWith('https://services1.arcgis.com/zdB7qR0BtYrg0Xpl/ArcGIS/rest/services/'));
  }
  assert.equal(whereFor(rules, 'parcels', 42), "(PROP_CLASS IN ('1220','1225','1250') OR PROP_CLASS LIKE '2%') AND OBJECTID > 42");
  assert.equal(whereFor(rules, 'permits', 7), '1=1 AND OBJECTID > 7');
  for (const w of [whereFor(rules, 'parcels', 0), whereFor(rules, 'permits', 0)]) assert.equal(WHERE_FORMS.filter((re) => re.test(w)).length, 1, w);
  for (const bad of [-1, 1.5, '5', null, NaN]) assert.throws(() => whereFor(rules, 'permits', bad), /whole object number/);
  assert.throws(() => whereFor(rules, 'owners', 0), /not a layer/);
  // Anything outside the grammar is a problem.
  const page = pageRequest(rules, 'parcels', 0);
  for (const [mutate, re] of [[(r) => { r.params.where = "PROP_CLASS = '1225' OR 1=1"; }, /fixed forms/], [(r) => { r.params.where = "SCHEDNUM = '0000000000000'"; }, /fixed forms/], [(r) => { r.params.outFields = '*'; }, /allow-list/],
    [(r) => { r.params.outFields += ',OWNER_NAME'; }, /allow-list/], [(r) => { r.params.outFields = 'SCHEDNUM'; }, null], [(r) => { r.params.returnGeometry2 = 'x'; }, /not allowed/], [(r) => { r.path = '../x'; }, /service path/]]) {
    const r = clone(page); mutate(r);
    const problems = requestProblems(rules, r);
    if (re) assert.match(problems.join(), re); else assert.deepEqual(problems, []);
  }
  assert.ok(!/OWNER|CONTRACTOR|BID_AUTH|LEGAL|LOCATION/.test(page.params.outFields));
  assert.equal(page.params.returnGeometry, 'false');
  assert.equal(page.params.orderByFields, 'OBJECTID ASC');
  // No request holds anything about a deal: a deal's street is never an input, and none of the fixed forms can hold text.
  assert.doesNotMatch(JSON.stringify([...list, page]), /QUILLON|STREET|1234567890123/i);
});

test('the item guard reads the id and the licence text; the layer guard reads the edit date, the fields and the count', () => {
  const L = rules.layers.parcels;
  assert.deepEqual(readItemInfo({ id: L.itemId, licenseInfo: LICENCE }, L), { ok: true, text: LICENCE, length: 1094 });
  assert.equal(readItemInfo({ id: 'f'.repeat(32), licenseInfo: LICENCE }, L).problem, 'the item id changed');
  assert.equal(readItemInfo({ id: L.itemId }, L).problem, 'the item has no licence text');
  assert.equal(readItemInfo({ error: { message: 'x' } }, L).ok, false);
  assert.equal(readItemInfo('<html>', L).ok, false);
  const fields = L.fields.map((name) => ({ name, type: name === 'OBJECTID' ? 'esriFieldTypeOID' : 'esriFieldTypeString' }));
  assert.deepEqual([readLayerInfo({ id: 245, editingInfo: { dataLastEditDate: 1790000000000 }, fields }, L).ok, readLayerInfo({ id: 245, editingInfo: { dataLastEditDate: 1790000000000 }, fields }, L).edited], [true, 1790000000000]);
  assert.equal(readLayerInfo({ id: 245, dataLastEditDate: 1790000000000, fields }, L).ok, true);
  assert.equal(readLayerInfo({ id: 245, fields }, L).problem, 'the layer has no readable last edit date');
  assert.equal(readLayerInfo({ id: 246, dataLastEditDate: 1, fields }, L).problem, 'the layer number changed');
  assert.match(readLayerInfo({ id: 245, dataLastEditDate: 1, fields: fields.slice(1) }, L).problem, /lacks 1 requested field/);
  assert.deepEqual(readCount({ count: 14825 }), { ok: true, count: 14825 });
  for (const bad of [{ count: '5' }, { count: -1 }, { error: {} }, null, []]) assert.equal(readCount(bad).ok, false);
  assert.deepEqual(typeProblems(L, Object.fromEntries(L.fields.map((f) => [f, f === 'OBJECTID' ? 'esriFieldTypeOID' : /VALUE|AREA|YEAR|UNITS|PRICE/.test(f) ? 'esriFieldTypeDouble' : /DATE/.test(f) ? 'esriFieldTypeDate' : 'esriFieldTypeString']))), []);
  assert.equal(typeProblems(L, { ...Object.fromEntries(L.fields.map((f) => [f, 'esriFieldTypeString'])) }).length, 1, 'retyped fields are refused');
});

const attrs = (o = {}) => ({ OBJECTID: 1, SCHEDNUM: '0123456789012', SITUS_ADDR_NBR: '4417', SITUS_ADDR_NBR_SUFFIX: null, SITUS_STR_NAME_PRE_DIR: 'E', SITUS_STR_NAME: 'QUILLON', SITUS_STR_NAME_POST_TYPE: 'WAY', SITUS_STR_NAME_POST_DIR: null,
  SITUS_UNIT_TYPE: null, SITUS_UNIT_IDENT: null, SITUS_ZIP: '80299', PROP_CLASS: '1225', D_CLASS: 'MF5P', ZONE_10: 'G-MU-5', APPRAISED_LAND_VALUE: 1000000, APPRAISED_IMP_VALUE: 6000000,
  APPRAISED_TOTAL_VALUE: 7000000, ASSESSED_TOTAL_VALUE_LOCAL: 500000, ASSESSED_TOTAL_VALUE_SCH: 480000, LAND_AREA: 20000, RES_ORIG_YEAR_BUILT: 0, RES_ABOVE_GRADE_AREA: 0, COM_ORIG_YEAR_BUILT: 1988, COM_GROSS_AREA: 90000, COM_NET_AREA: 80000,
  COM_STRUCTURE_TYPE: 'Apartment', TOT_UNITS: 118, SALE_DATE: 1500000000000, SALE_PRICE: 5000000, ...o });

test('a parcel is parsed strictly: each value by its pattern, zero years as none, hostile text as the word unreadable, and a bad schedule number refuses the row', () => {
  const r = parseParcel(attrs());
  assert.equal(r.ok, true);
  const get = (name) => r.row[PARCEL_COLS.indexOf(name)];
  assert.deepEqual([get('s'), get('n'), get('pre'), get('name'), get('type'), get('zip'), get('class'), get('dclass'), get('zone')], ['0123456789012', 4417, 'E', 'QUILLON', 'WAY', '80299', '1225', 'MF5P', 'G-MU-5']);
  assert.deepEqual([get('resYear'), get('comYear'), get('units'), get('total'), get('saleDate'), get('salePrice')], [null, 1988, 118, 7000000, '2017-07-14', 5000000]);
  assert.equal(r.row.length, PARCEL_COLS.length);
  const h = (o) => parseParcel(attrs(o)).row[PARCEL_COLS.indexOf(Object.keys(o)[0] === 'SITUS_STR_NAME' ? 'name' : Object.keys(o)[0] === 'D_CLASS' ? 'dclass' : Object.keys(o)[0] === 'PROP_CLASS' ? 'class' : Object.keys(o)[0] === 'SITUS_ZIP' ? 'zip' : 'struct')];
  assert.equal(h({ SITUS_STR_NAME: 'CALL 303-555-0100 NOW' }), UNREADABLE, 'a phone number');
  assert.equal(h({ SITUS_STR_NAME: 'SAMPLE@EXAMPLE.TEST' }), UNREADABLE, 'an email address');
  assert.equal(h({ SITUS_STR_NAME: 'QUILLON<script>' }), UNREADABLE, 'markup');
  assert.equal(h({ D_CLASS: '<b>Apartments</b>' }), UNREADABLE);
  assert.equal(h({ D_CLASS: 'Jordan Sample 303 555 0100' }), UNREADABLE);
  assert.equal(h({ D_CLASS: 'Owned by Pat Smith' }), UNREADABLE, 'the class code is a short code, not a sentence');
  assert.equal(h({ PROP_CLASS: 'ABCD' }), UNREADABLE);
  assert.equal(h({ SITUS_ZIP: 'x' }), UNREADABLE);
  assert.equal(h({ COM_STRUCTURE_TYPE: 'a'.repeat(100) }), NOT_ON_LIST);
  assert.equal(h({ COM_STRUCTURE_TYPE: 'Owned by Pat Smith' }), NOT_ON_LIST, 'free text is never stored: it is not on the list');
  assert.equal(h({ COM_STRUCTURE_TYPE: 'apartment' }), 'Apartment', 'an entry of the list, in the list\'s own spelling');
  assert.equal(parseParcel(attrs({ APPRAISED_TOTAL_VALUE: '7000000' })).row[PARCEL_COLS.indexOf('total')], UNREADABLE, 'a number that arrives as text');
  assert.equal(parseParcel(attrs({ TOT_UNITS: -3 })).row[PARCEL_COLS.indexOf('units')], UNREADABLE);
  assert.equal(parseParcel(attrs({ SALE_DATE: 'not a date' })).row[PARCEL_COLS.indexOf('saleDate')], UNREADABLE);
  for (const bad of [{ SCHEDNUM: '123' }, { SCHEDNUM: null }, { SCHEDNUM: 123456789012 }, { SCHEDNUM: '01234567890AB' }]) assert.deepEqual(parseParcel(attrs(bad)), { ok: false, reason: 'schedule' });
  // A hostile row carrying people fields: none of it is read, and none reaches the row.
  const hostile = attrs({ OWNER_NAME: 'JORDAN SAMPLE', OWNER_ADDRESS_LINE1: '1 OWNER WAY', LEGAL_DESC: 'LOT 5 JORDAN SAMPLE' });
  assert.ok(!JSON.stringify(parseParcel(hostile).row).match(/JORDAN|OWNER|LOT 5/));
});

test('a permit is parsed strictly: the date text in two strict patterns or unreadable, no contractor field, a number that is not a permit number refuses the row', () => {
  const a = { OBJECTID: 5, PERMIT_NUM: '2026-COMMCON-0001', DATE_ISSUED: 1790000000000, CLASS: 'New Building', UNITS: 12, VALUATION: 2500000, FINAL_DATE: null, CANCEL: 'No', DATE_CO_ISSUED: null, SCHEDNUM: '0123456789012',
    ADDRESS_NUMBER: '4417', ADDRESS_STREETDIR: 'E', ADDRESS_STREETNAME: 'QUILLON', ADDRESS_STREETTYPE: 'WAY', ADDRESS_UNITTYPE: null, ADDRESS_UNIT: null, CONTRACTOR_NAME: 'SAMPLE BUILDERS LLC', BID_AUTHNAME: 'X', LOCATION: 'free text' };
  const r = parsePermit(a);
  assert.equal(r.ok, true);
  assert.equal(r.schedule, '0123456789012');
  assert.deepEqual(r.address, { n: 4417, dir: 'E', name: 'QUILLON', type: 'WAY' });
  assert.equal(r.row.length, PERMIT_COLS.length);
  assert.ok(!JSON.stringify(r).match(/BUILDERS|free text/), 'the never-list fields are not read');
  assert.deepEqual([readCoDate('2026-03-14 00:00:00.000'), readCoDate('2026-03-14T08:30:00Z'), readCoDate('3/4/2026'), readCoDate('03/14/2026 8:30 AM'), readCoDate(null), readCoDate('  ')], ['2026-03-14', '2026-03-14', '2026-03-04', '2026-03-14', null, null]);
  for (const bad of ['2026-13-40 00:00:00', 'March 14, 2026', '20260314', 'x'.repeat(22), 12345, '2026-02-30 00:00:00', '1800-01-01 00:00:00']) assert.equal(readCoDate(bad), UNREADABLE, String(bad));
  assert.deepEqual([readDate(1790000000000), readDate('2026-03-14'), readDate(null), readDate('2026-3-14'), readDate(-9e15), readDate('x')], ['2026-09-21', '2026-03-14', null, UNREADABLE, UNREADABLE, UNREADABLE]);
  assert.equal(parsePermit({ ...a, PERMIT_NUM: null }).ok, false);
  assert.equal(parsePermit({ ...a, PERMIT_NUM: 'a b c' }).ok, false);
  // Permit numbers: letters, digits and dashes, one digit at least, no @, up to 24 characters; long digit runs are fine (a permit number is not a phone number).
  for (const good of ['2019-COMMCON-0001234', '2020-123456', 'BLD2020-00012345', '202012345678', 'A-1', '2026-COMMCON-0001']) assert.equal(parsePermit({ ...a, PERMIT_NUM: good }).row[0], good, good);
  for (const bad of ['a@b1', 'ABCDEF', '-', '2019 COMMCON 1', '1'.repeat(25), '', 12345, '303.555.0100']) assert.equal(parsePermit({ ...a, PERMIT_NUM: bad }).ok, false, String(bad));
  assert.equal(parsePermit({ ...a, SCHEDNUM: null }).schedule, null);
  assert.equal(parsePermit({ ...a, CLASS: 'Move <b>' }).row[PERMIT_COLS.indexOf('class')], NOT_ON_LIST);
  assert.equal(parsePermit({ ...a, CLASS: 'Call 303.555.0100' }).row[PERMIT_COLS.indexOf('class')], NOT_ON_LIST);
  for (const [field, col, bad] of [['CLASS', 'class', 'Owned by Pat Smith'], ['CLASS', 'class', 'Call Jane Doe now'], ['CANCEL', 'cancel', 'Smith'], ['CANCEL', 'cancel', 'Jordan Q Sample']]) {
    assert.equal(parsePermit({ ...a, [field]: bad }).row[PERMIT_COLS.indexOf(col)], NOT_ON_LIST, bad);
  }
  assert.equal(parsePermit({ ...a, CLASS: 'new building' }).row[PERMIT_COLS.indexOf('class')], 'New Building');
  assert.equal(parsePermit({ ...a, CANCEL: 'no' }).row[PERMIT_COLS.indexOf('cancel')], 'No');
  assert.equal(parsePermit({ ...a, CLASS: null }).row[PERMIT_COLS.indexOf('class')], null);
  assert.equal(parsePermit({ ...a, CLASS: 7 }).row[PERMIT_COLS.indexOf('class')], UNREADABLE);
  assert.deepEqual(['a@b.test', 'x 303-555-0100', '(303) 555 0100', '3035550100', 'Quillon Way', '17', 'A-1'].map(looksPersonal), [true, true, true, true, false, false, false]);
});

test('a page is read strictly: an error object in a 200, a missing or retyped field, a repeated object id and a non-list are all refused', () => {
  const L = rules.layers.parcels;
  const good = { features: [{ attributes: attrs({ OBJECTID: 1 }) }, { attributes: attrs({ OBJECTID: 5 }) }], exceededTransferLimit: true };
  const r = readPage(good, L);
  assert.deepEqual([r.ok, r.features.length, r.more, r.lastId], [true, 2, true, 5]);
  assert.deepEqual(readPage({ features: [] }, L), { ok: true, features: [], more: false, lastId: null });
  for (const bad of [{ error: { code: 400 } }, { features: 'x' }, null, [], { features: [{ attributes: attrs({ OBJECTID: 1 }) }, { attributes: attrs({ OBJECTID: 1 }) }] }, { features: [{ attributes: { ...attrs(), OBJECTID: 'a' } }] }, { features: [{ attributes: (({ SALE_PRICE, ...x }) => x)(attrs()) }] }, { features: [{}] }]) {
    assert.equal(readPage(bad, L).ok, false, JSON.stringify(bad).slice(0, 60));
  }
  assert.ok(!readPage({ error: { message: 'SECRET MARKER' } }, L).problem.includes('SECRET'), 'no text from the response is repeated');
});

test('a plain word is never stored as a class code or a zoning code: it is the fixed marker, counted per field; code-shaped values are stored', () => {
  const get = (o, name) => parseParcel(attrs(o)).row[PARCEL_COLS.indexOf(name)];
  for (const word of ['SAMPLE', 'Sample', 'sample', 'SAMPLE-EXAMPLE', 'Marigold-Zephyr', 'ZEPHYR']) {
    const d = get({ D_CLASS: word }, 'dclass'), z = get({ ZONE_10: word }, 'zone');
    assert.ok([NOT_ON_LIST, UNREADABLE].includes(d), `D_CLASS ${word}`);
    assert.ok([NOT_ON_LIST, UNREADABLE].includes(z), `ZONE_10 ${word}`);
    assert.ok(!JSON.stringify(parseParcel(attrs({ D_CLASS: word, ZONE_10: word })).row).match(/sample|marigold|zephyr/i), `${word} is not stored`);
  }
  assert.equal(get({ D_CLASS: 'Sample' }, 'dclass'), NOT_ON_LIST);
  assert.equal(get({ ZONE_10: 'sample-zeph' }, 'zone'), NOT_ON_LIST, 'a hyphen does not make a word a code: no run of more than four letters');
  for (const code of ['MF5P', '1225', 'R2', 'a1']) assert.equal(get({ D_CLASS: code }, 'dclass'), code.toUpperCase(), code);
  for (const code of ['G-MU-5', 'C-MX-8', 'U-SU-A1', 'OS-A', 'i-a1', 'R4', 'PUD']) assert.equal(get({ ZONE_10: code }, 'zone'), code.toUpperCase(), code);
  assert.equal(get({ ZONE_10: 'pud' }, 'zone'), 'PUD', 'a word on lists.zoneWords');
  assert.equal(get({ ZONE_10: 'OPEN' }, 'zone'), NOT_ON_LIST, 'a word that is not on lists.zoneWords');
  assert.equal(get({ ZONE_10: null }, 'zone'), null);
  assert.equal(get({ D_CLASS: 'a@b1' }, 'dclass'), UNREADABLE, 'an address is unreadable, not a code');
  const built = buildDocuments({ parcels: [attrs({ OBJECTID: 1, D_CLASS: 'Sample', ZONE_10: 'ZEPHYR' }), attrs({ OBJECTID: 2, SCHEDNUM: '0123456789013', D_CLASS: 'MF5P', ZONE_10: 'G-MU-5' })], permits: [], rules: loadDenverRules(), pullId: 'p', now: new Date('2026-12-12T10:00:00Z') });
  assert.equal(built.ok, true);
  assert.deepEqual([built.counts.notOnList.classCode, built.counts.notOnList.zone], [1, 1], 'counted per field in the state');
  assert.equal(built.docs['place/denver/state.json'].counts.notOnList.zone, 1);
  assert.doesNotMatch(JSON.stringify(built.docs), /Sample|ZEPHYR/);
});
