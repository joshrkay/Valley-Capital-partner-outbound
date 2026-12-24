// The SEC EDGAR CMBS adapter (PRD E4-S2, E4-S3) against a fake EDGAR. Invented trusts, loans and people only; no network.
// The fixtures copy the real formats seen on 2026-11-13: the fixed-width form index, a filing's index.json, an EX-102 in the CMBS
// namespace (MM-DD-YYYY dates, ZIPs without leading zeros), and a distribution report whose cover splits phrases across tags.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { makeDir, PLACEHOLDER_UA } from './kit.mjs';
import { loadRules } from '../src/rules.mjs';
import { readJson, readJsonl } from '../src/store.mjs';
import { parseFormIndex, latestByCik, filingsByCik, coFiled, mergePropertyRecords, quartersFor, parseCmbsAssets, decodeEntities, metroIndex, toLoan, loanSignals, WATCH_SIGNAL_TYPES, specialServicerFromReport, runEdgar, edgarPaths, CMBS_NS, checkLoanFields } from '../src/sources/edgar.mjs';
import { getText } from '../src/sources/http.mjs';
import { fakeSec, FORM_IDX, EX102, NOT_CMBS, REPORT, idxLine } from './edgar-fake.mjs';

const rules = loadRules();
const NOW = new Date('2026-11-13T12:00:00Z');
const UA = 'Example Firm ops@example.test';
const SEC_CFG = { ...rules.config.sec, userAgent: UA, minIntervalMs: 0, knownSpecialServicers: ['Example Special Servicing LLC'] };

const run = (dir, sec, over = {}) => runEdgar({ dir, metros: rules.metros, buybox: rules.buybox, scoring: rules.scoring, sec, fetchImpl: sec.fetchImpl, now: NOW, sleep: async () => {}, ...over });

test('the form index: our forms only, the latest filing per trust in the window, and the quarters the window spans', () => {
  const e = parseFormIndex(FORM_IDX, ['ABS-EE', 'ABS-EE/A', '10-D']);
  assert.deepEqual(e.map((x) => x.form).sort(), ['10-D', 'ABS-EE', 'ABS-EE', 'ABS-EE', 'ABS-EE']);
  assert.equal(e[0].cik, '1000001'); assert.equal(e[0].accession, '0009999999-26-000101');
  const latest = latestByCik(e, ['ABS-EE', 'ABS-EE/A'], '2026-09-29');
  assert.deepEqual([...latest.keys()].sort(), ['1000001', '1000002', '1000003']);
  assert.deepEqual(quartersFor(NOW, 45), ['2026/QTR3', '2026/QTR4']);
  assert.deepEqual(quartersFor(new Date('2026-08-20T00:00:00Z'), 30), ['2026/QTR3']);
  const amended = latestByCik([...e, { form: 'ABS-EE/A', company: 'x', cik: '1000001', date: '2026-10-30', accession: '0009999999-26-000999' }], ['ABS-EE', 'ABS-EE/A'], '2026-09-29');
  assert.equal(amended.get('1000001').accession, '0009999999-26-000999', 'a later amendment replaces the original');
});

test('the EX-102 parser: namespace, one record per loan, properties nested, entities decoded, prefixes tolerated', () => {
  const p = parseCmbsAssets(EX102);
  assert.equal(p.namespace, CMBS_NS);
  assert.equal(p.assets.length, 4);
  assert.equal(p.assets[0].fields.workoutStrategyCode, '5');
  assert.equal(p.assets[0].properties[0].propertyName, 'Example Apartments & Lofts');
  assert.equal(p.assets[3].properties.length, 2);
  assert.equal(p.assets[0].fields.propertyName, undefined, 'a property field does not leak into the loan');
  const prefixed = parseCmbsAssets(`<ns1:assetData xmlns:ns1="${CMBS_NS}"><ns1:assets><ns1:assetNumber>7</ns1:assetNumber><ns1:property><ns1:propertyState>CA</ns1:propertyState></ns1:property><ns1:emptyField/></ns1:assets></ns1:assetData>`);
  assert.equal(prefixed.namespace, CMBS_NS);
  assert.deepEqual(prefixed.assets[0].fields, { assetNumber: '7', emptyField: '' });
  assert.equal(decodeEntities('A &amp; B &#39;C&#x27; &nbsp;'), "A & B 'C'  ");
  assert.equal(parseCmbsAssets(NOT_CMBS).namespace, 'http://www.sec.gov/edgar/document/absee/autoloan/assetdata');
});

test('a loan is kept only with a property in a buy-box metro and a buy-box sector, with codes in words and ZIPs repaired', () => {
  const idx = metroIndex(rules.metros);
  const sectors = rules.buybox.sectors.include;
  const src = { source: 'edgar' };
  const [mf, office, hotelBoston, retailDenver] = parseCmbsAssets(EX102).assets.map((asset) => toLoan({ asset, trust: { cik: '1000001', name: 'T' }, idx, sectors, src }));
  assert.equal(office, null, 'office is not a buy-box sector');
  assert.equal(hotelBoston, null, 'Boston is not a buy-box metro');
  assert.equal(mf.key, 'cmbs:1000001:1');
  assert.deepEqual(mf.metros, ['31080']); assert.deepEqual(mf.sectors, ['multifamily']);
  assert.deepEqual([mf.paymentStatus.label, mf.workout.label], ['90 or more days delinquent', 'Note sale']);
  assert.equal(mf.maturity, '2027-11-06');
  assert.equal(mf.assetLevel, true);
  assert.deepEqual(retailDenver.metros, ['19740'], 'a multi-property loan is kept when one property is in the market');
  assert.equal(retailDenver.properties.find((p) => p.city === 'Boston').zip, '02110');
});

test('signals: note sale, special servicing until the loan goes back to the master servicer, maturity window, nothing for a paid-off loan', () => {
  const idx = metroIndex(rules.metros);
  const [mf, , , retail] = parseCmbsAssets(EX102).assets.map((asset) => toLoan({ asset, trust: { cik: '1', name: 'T' }, idx, sectors: rules.buybox.sectors.include, src: {} }));
  const types = (l, o) => loanSignals(l, { now: NOW, ...o }).map((s) => s.type);
  // The fixture's properties report 0.92x coverage (an early warning) and 81% occupancy (not one).
  assert.deepEqual(types(mf), ['special_servicing', 'note_sale', 'delinquent', 'maturing', 'low_dscr']);
  assert.deepEqual(types(retail), ['maturing', 'low_dscr'], 'returned to the master servicer after its transfer, so not in special servicing');
  assert.deepEqual(types(mf, { maturityMonths: 6 }).includes('maturing'), false);
  assert.deepEqual(types({ ...mf, paidOff: true }), []);
});

test('early warnings: occupancy under 80% and coverage under 1.00x, from a recent statement, labelled with the figures and never above the limit', () => {
  const P = (occ, dscr, to, noi = null) => ({ reportedFinancials: { physicalOccupancyFraction: occ, dscrNcf: dscr, dscrNoi: noi, statementTo: to } });
  const sig = (props, o) => loanSignals({ period: '2026-11-17', properties: props }, { now: NOW, ...o });
  assert.deepEqual(sig([P(0.64, 0.78, '2026-06-30')]), [
    { type: 'low_occupancy', label: 'Occupancy 64%, under 80%' },
    { type: 'low_dscr', label: 'Debt coverage 0.78x, under 1.00x (statement to 2026-06-30)' },
  ]);
  assert.deepEqual(sig([P(0.8, 1, '2026-06-30')]), [], 'at the limit is not under it');
  assert.deepEqual(sig([P(0.7999, 0.999, null)]).map((s) => s.label), ['Occupancy 79.9%, under 80%', 'Debt coverage 0.99x, under 1.00x (statement period not given)'], 'rounded down, never printed as the limit');
  assert.deepEqual(sig([P(null, null, '2026-06-30', 0.9)]).map((s) => s.type), ['low_dscr'], 'NOI coverage when net cash flow is absent');
  assert.deepEqual(sig([P(0.95, 0.5, '2023-12-31')]), [], 'a statement more than 24 months before the reporting period is too old to count');
  assert.deepEqual(sig([P(0.95, 0.5, '2023-12-31')], { statementMonths: 48 }).map((s) => s.type), ['low_dscr'], 'the window is a setting');
  assert.deepEqual(sig([P(0.9, 1.4, '2026-06-30'), P(0.7, 0.85, '2026-03-31'), P(null, null, null)]).map((s) => s.label), [
    'Occupancy under 80% at 1 of 3 properties (lowest 70%)',
    'Debt coverage under 1.00x at 1 of 3 properties (lowest 0.85x, statement to 2026-03-31)',
  ]);
  assert.deepEqual(sig([P(1.25, -0.2, '2026-06-30')]).map((s) => s.type), ['low_dscr'], 'an occupancy above 100% is not a fraction and is ignored; negative coverage is real');
  assert.deepEqual(sig([P(0.85, 1.1, '2026-06-30')], { occupancyBelow: 0.9, dscrBelow: 1.25 }).map((s) => s.type), ['low_occupancy', 'low_dscr'], 'both limits are settings');
  assert.deepEqual(loanSignals({ period: '2026-11-17', paidOff: true, properties: [P(0.1, 0.1, '2026-06-30')] }, { now: NOW }), [], 'nothing for a paid-off loan');
  assert.deepEqual(WATCH_SIGNAL_TYPES, ['low_occupancy', 'low_dscr']);
});

test('a repeated workout code is kept whole, every listed code signals, and the new fields are optional with a format check', () => {
  const xml = EX102.replace('<workoutStrategyCode>5</workoutStrategyCode>', '<workoutStrategyCode>2</workoutStrategyCode><workoutStrategyCode>5</workoutStrategyCode>');
  const [a] = parseCmbsAssets(xml).assets;
  assert.deepEqual(a.lists.workoutStrategyCode, ['2', '5']);
  assert.equal(a.fields.workoutStrategyCode, '5', 'the flat fields keep the last one, as before');
  const loan = toLoan({ asset: a, trust: { cik: '1', name: 'T' }, idx: metroIndex(rules.metros), sectors: rules.buybox.sectors.include, src: {} });
  assert.deepEqual(loan.workouts.map((w) => w.code), ['2', '5']);
  assert.deepEqual([loan.liquidationPrepayment, loan.liquidationPrepaymentDate, loan.realizedLossToTrust, loan.originator, loan.originalTermMonths], [null, null, null, null, null], 'absent: null, never a guess');
  const types = loanSignals({ ...loan, workout: { code: '2', label: 'Foreclosure' } }, { now: NOW }).map((s) => s.type);
  assert.ok(types.includes('note_sale') && types.includes('foreclosure'), types.join());
  assert.deepEqual(checkLoanFields({ fields: { liquidationPrepaymentCode: '42', liquidationPrepaymentDate: '2026-10-01', realizedLossToTrustAmount: 'n/a' }, lists: { workoutStrategyCode: ['77'] } }).issues.map((i) => `${i.field}: ${i.problem}`),
    ['liquidationPrepaymentCode: unknown code', 'workoutStrategyCode: unknown code', 'liquidationPrepaymentDate: not MM-DD-YYYY', 'realizedLossToTrustAmount: not a number']);
  assert.equal(checkLoanFields({ fields: {}, lists: {} }).issues.length, 0, 'absent is allowed');
});

test('the special servicer: the reviewed name when it matches, otherwise only the first cell, never a person or their details', () => {
  assert.deepEqual(specialServicerFromReport(REPORT('Example Special Servicing LLC'), ['Example Special Servicing LLC']), { name: 'Example Special Servicing LLC', matched: true, all: ['Example Special Servicing LLC'] });
  const unknown = specialServicerFromReport(REPORT('Other Asset Management LLC'), ['Example Special Servicing LLC']);
  assert.deepEqual(unknown, { name: 'Other Asset Management LLC', matched: false, all: ['Other Asset Management LLC'] });
  assert.doesNotMatch(JSON.stringify(unknown), /Pat Person|555|@/);
  assert.equal(specialServicerFromReport('<p>No such label here</p>').name, null);
  // A cell split before its suffix ("Other Asset Management," | "LLC") leaves no trailing comma on the name.
  assert.equal(specialServicerFromReport('<table><tr><td>Special Servicer</td><td>Other Asset Management,</td><td>LLC</td></tr></table>').name, 'Other Asset Management');
});

test('a full run: CMBS trusts only, metro loans only, servicer named, every request identified, big non-CMBS files never fetched', async () => {
  const dir = makeDir();
  const sec = { ...SEC_CFG, ...fakeSec() };
  const r = await run(dir, sec);
  assert.equal(r.outcome, 'ok', JSON.stringify(r));
  assert.deepEqual([r.filings, r.cmbsTrusts, r.notCmbsSized, r.notCmbs, r.loansRead, r.loansKept, r.reports], [3, 1, 1, 1, 4, 2, 1]);
  assert.ok(sec.calls.every((c) => c.ua === UA), 'every request names the firm, as the SEC asks');
  assert.ok(!sec.calls.some((c) => c.url.endsWith('ex102auto.xml')), 'the 126 MB auto-loan file was skipped by its size, never downloaded');
  const p = edgarPaths(dir);
  const loans = readJson(p.loans);
  assert.deepEqual(Object.keys(loans).sort(), ['cmbs:1000001:1', 'cmbs:1000001:4']);
  assert.equal(loans['cmbs:1000001:1'].specialServicer, 'Example Special Servicing LLC');
  assert.equal(loans['cmbs:1000001:1']._source.endpoint, 'ABS-EE 0009999999-26-000102 exh_102.xml');
  const s = readJson(p.servicers)['Example Special Servicing LLC'];
  assert.deepEqual([s.loans, s.specialServicing, s.noteSale, s.delinquent, s.balance], [2, 1, 1, 1, 48200000]);
  assert.deepEqual(s.metros, ['19740', '31080']);
  assert.equal(readJson(p.trusts)['1000001'].loansInMarket, 2);
  assert.doesNotMatch(JSON.stringify(readJson(p.trusts)), /Pat Person|555-?010|pat\.person/, 'no contact from the report is stored');
  assert.equal(readJsonl(join(dir, 'sources', 'runs.jsonl')).at(-1).source, 'edgar');
});

test('an unrecognized special servicer is flagged in the run notes for review', async () => {
  const dir = makeDir();
  const r = await run(dir, { ...SEC_CFG, ...fakeSec({ firm: 'Other Asset Management LLC' }) });
  assert.equal(r.notes, 1);
  assert.match(readJsonl(join(dir, 'sources', 'runs.jsonl')).at(-1).notes[0], /"Other Asset Management LLC" is not on the reviewed list/);
});

test('a change in a loan\'s status between runs is logged with the old and new value', async () => {
  const dir = makeDir();
  await run(dir, { ...SEC_CFG, ...fakeSec() });
  await run(dir, { ...SEC_CFG, ...fakeSec({ ex102: EX102.replace('<paymentStatusLoanCode>3</paymentStatusLoanCode>', '<paymentStatusLoanCode>5</paymentStatusLoanCode>') }) });
  const ch = readJsonl(join(dir, 'sources', 'changes.jsonl')).filter((c) => c.key === 'cmbs:1000001:1' && c.field === 'paymentStatus');
  assert.equal(ch.length, 1);
  assert.deepEqual([ch[0].old.code, ch[0].new.code], ['3', '5']);
});

test('the run refuses a placeholder User-Agent, because the SEC asks for a real contact', async () => {
  const sec = fakeSec();
  await assert.rejects(run(makeDir(), { ...SEC_CFG, userAgent: PLACEHOLDER_UA.sec, ...sec }), /sec\.userAgent is a placeholder/);
  await assert.rejects(run(makeDir(), { ...SEC_CFG, userAgent: '', ...sec }), /sec\.userAgent is a placeholder/, 'an empty contact is no contact');
  assert.equal(sec.calls.length, 0, 'nothing was requested');
});

test('a capped text read stops downloading once it has enough', async () => {
  let pulled = 0;
  const big = new ReadableStream({ pull(c) { pulled++; if (pulled > 1000) { c.close(); return; } c.enqueue(new Uint8Array(1024).fill(65)); } });
  const r = await getText('https://example.test/big', {}, { fetchImpl: async () => new Response(big, { status: 200 }), maxBytes: 4096 });
  assert.equal(r.truncated, true);
  assert.equal(r.text.length, 4096);
  assert.ok(pulled < 20, `read ${pulled} chunks of a 1000-chunk body`);
});

test('the namespace is read by name, whatever order the root tag lists its attributes in', () => {
  const xsi = 'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"';
  for (const root of [`<assetData ${xsi} xmlns="${CMBS_NS}">`, `<assetData xmlns="${CMBS_NS}" ${xsi} >`, `<p:assetData ${xsi} xmlns:p="${CMBS_NS}">`]) {
    assert.equal(parseCmbsAssets(`<?xml version="1.0"?>${root}</assetData>`).namespace, CMBS_NS, root);
  }
  assert.equal(parseCmbsAssets(`<assetData ${xsi}></assetData>`).namespace, null, 'a schema-instance namespace is never mistaken for the document\'s');
});

test('a filing listed under both the trust and its depositor is kept once, under the trust', () => {
  const e = parseFormIndex([FORM_IDX, idxLine('ABS-EE', 'Example Mortgage Securities Corp', 900, '2026-10-28', '0009999999-26-000102')].join('\n'), ['ABS-EE']);
  const by = filingsByCik(e, ['ABS-EE'], '2026-09-29');
  assert.equal(by.has('900'), false, 'the depositor does not get its own copy');
  assert.equal(by.get('1000001')[0].accession, '0009999999-26-000102');
  assert.equal(coFiled(e, ['ABS-EE'], '2026-09-29').length, 1);
});

test('a full run counts a co-filed filing once, and falls back from an amendment that has no EX-102', async () => {
  const dir = makeDir();
  const sec = { ...SEC_CFG, ...fakeSec({
    extraLines: [
      idxLine('ABS-EE', 'Example Mortgage Securities Corp', 900, '2026-10-28', '0009999999-26-000102'),          // the depositor co-files the trust's filing
      idxLine('ABS-EE/A', 'Example Commercial Mortgage Trust 2021-C1', 1000001, '2026-11-02', '0009999999-26-000199'),   // a later amendment, cover only
    ],
    extraFiles: { 'https://www.sec.gov/Archives/edgar/data/1000001/000999999926000199/index.json': JSON.stringify({ directory: { item: [{ name: 'absee-a.htm', size: '5000' }] } }) },
  }) };
  const r = await run(dir, sec);
  assert.equal(r.outcome, 'ok', JSON.stringify(r));
  assert.equal(r.cmbsTrusts, 1); assert.equal(r.coFiled, 1);
  const loans = readJson(edgarPaths(dir).loans);
  assert.deepEqual(Object.keys(loans).sort(), ['cmbs:1000001:1', 'cmbs:1000001:4'], 'no loan is keyed under the depositor');
  const o = readJson(edgarPaths(dir).state).outcomes.find((x) => x.cik === '1000001');
  assert.deepEqual([o.outcome, o.accession, o.fellBackFrom], ['cmbs', '0009999999-26-000102', ['0009999999-26-000199']]);
  assert.ok(!sec.calls.some((c) => c.url.includes('/data/900/')), 'the depositor\'s copy is never fetched');
});

test('every filer gets an outcome, so a verification can account for each one', async () => {
  const dir = makeDir();
  await run(dir, { ...SEC_CFG, ...fakeSec() });
  const outcomes = readJson(edgarPaths(dir).state).outcomes;
  assert.deepEqual(outcomes.map((o) => [o.cik, o.outcome]).sort(), [['1000001', 'cmbs'], ['1000002', 'too_large'], ['1000003', 'not_cmbs']]);
});

test('servicer names match without case or punctuation, past a table of contents, and a trust can name two', () => {
  const known = ['Example Partners', 'Example Cooperative Bank'];
  const cover = (...cells) => `<table>${cells.map((c) => `<tr><td>Special Servicer</td><td>${c}</td><td>Attention: Jo Example (555) 010-0100</td></tr>`).join('')}</table>`;
  assert.equal(specialServicerFromReport(cover('Example Partners,LLC'), known).name, 'Example Partners');
  assert.equal(specialServicerFromReport(cover('EXAMPLE PARTNERS, Inc.'), known).name, 'Example Partners');
  // a table of contents uses the label first, before the parties box
  const toc = `<p><span>Special Servicer</span> Mortgage Loan Detail (Part 1) 14-16</p>${cover('Example Partners, LLC')}`;
  assert.deepEqual(specialServicerFromReport(toc, known), { name: 'Example Partners', matched: true, all: ['Example Partners'] });
  assert.deepEqual(specialServicerFromReport(cover('Example Partners, LLC', 'Example Cooperative Bank, N.A.'), known).all, ['Example Partners', 'Example Cooperative Bank']);
  // unknown, after a heading: the heading is skipped, the firm is taken, the contact never is
  const r = specialServicerFromReport(`<p><span>Special Servicer</span> Mortgage Loan Detail 14</p>${cover('Unlisted Loan Services, LLC')}`, known);
  assert.deepEqual([r.name, r.matched], ['Unlisted Loan Services, LLC', false]);
});

test('property-only records are folded into their parent loan, so a portfolio is one loan with all its properties', () => {
  const rec = (n, fields, props) => ({ fields: { assetNumber: n, reportingPeriodEndDate: '10-13-2026', ...fields }, properties: props.map((c) => ({ propertyCounty: c, propertyState: 'CA' })) });
  const raw = [
    rec('10', { originalLoanAmount: '50000000', maturityDate: '01-01-2028', reportPeriodEndActualBalanceAmount: '48000000' }, []),
    rec('10-001', {}, ['Los Angeles']), rec('10-002', {}, ['San Diego']),
    rec('11', { originalLoanAmount: '1', maturityDate: '01-01-2030' }, ['Orange']),
    rec('99-001', {}, ['Kern']),   // no parent in the file: kept as it is
  ];
  const { assets, merged } = mergePropertyRecords(raw);
  assert.equal(merged, 2);
  assert.deepEqual(assets.map((a) => a.fields.assetNumber), ['10', '11', '99-001']);
  assert.deepEqual(assets[0].properties.map((p) => p.propertyCounty), ['Los Angeles', 'San Diego']);
  const idx = metroIndex(rules.metros);
  const loan = toLoan({ asset: assets[0], trust: { cik: '1', name: 'T' }, idx, sectors: ['multifamily'], src: {} });
  assert.equal(loan, null, 'no property type in this fixture, so no sector: dropped, as any loan outside the buy box is');
});
