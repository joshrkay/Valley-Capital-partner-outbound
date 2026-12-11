// Distress signals (src/distress-signals.mjs, src/distress-signals-match.mjs, src/sources/distress.mjs). Invented rows only; temp
// folders outside the repository; no network (the adapter is given a fake fetch).
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, existsSync } from 'node:fs';
import { makeDir, put, loadJson, REPO } from './kit.mjs';
import { readJson, readJsonl } from '../src/store.mjs';
import {
  SIGNAL_TYPES, ACCESS_STATUSES, loadSignalRules, validateSignalRules, signalAccess, parseDate, parseMoney, normalizeApn, entityKey, classifyOwner,
  classifyPropertyClass, normalizeSignal, signalFreshness, parseSignalCsv, parseTaxDelinquencyCsv, parseMechanicsLienCsv, parseLisPendensCsv,
  parseTrusteeSaleCsv, parseReceivershipCsv, parseCodeViolationCsv, importDistressSignals, importDistressSignalsFile, readSignalFile, readSignals,
  renderImportReport, renderSignalAccess,
} from '../src/distress-signals.mjs';
import { matchSignalsToLeads, stackSignals, applyStacksToLeads, signalsToLeads, renderStackedLeads, renderSignalLeads, renderSignalStack } from '../src/distress-signals-match.mjs';
import { assertFetchable, assertCountyFetchable, parseTravisDelinquentCsv, fetchDistressSource, runDistressFetch, renderFetchReport, FETCH_STATE_REL } from '../src/sources/distress.mjs';
import { computeTimingTriggers, buildMorningDesk } from '../src/sourcer-desk.mjs';

const rules = loadSignalRules();
const metros = loadJson('metros.json').metros;
const methods = loadJson('methods.json');
const NOW = '2026-12-10';
const BY = 'Pat Example';
const MARICOPA = '04013', TRAVIS = '48453', CLARK = '32003';
const base = { by: BY, now: NOW, rules, metros };
const taxRow = (over = {}) => ({ apn: '123-45-678', situs: '100 Invented Blvd', owner: 'Sunrise Lodging LLC', amount: '48,250.10', date: '', propertyClass: 'Hotel/Motel', ...over });
const lienRow = (over = {}) => ({ apn: '123-45-678', owner: 'Sunrise Lodging LLC', amount: '310000', date: '2026-10-02', reference: '2026-0456789', claimant: 'Invented Roofing Inc', ...over });
const stored = (dir, fips) => readJson(join(dir, 'signals', `${fips}.json`), null)?.records ?? [];
const importTax = (dir, records, over = {}) => importDistressSignals({ dir, records, signalType: 'tax_delinquency', county: 'Maricopa', source: 'Invented treasurer list', ...base, ...over });
const importLien = (dir, records, over = {}) => importDistressSignals({ dir, records, signalType: 'mechanics_lien', county: 'Maricopa', source: 'Invented recorder export', ...base, ...over });

// ---- rules ------------------------------------------------------------------------------------------------------------------------

test('the rules file covers every signal type and every researched county with one of the four statuses', () => {
  for (const type of SIGNAL_TYPES) assert.ok(rules.signals[type].noteBuyerRead.length > 20, type);
  for (const fips of ['48453', '08031', '08005', '06037', '04013', '04021', '32003', '06073']) {
    for (const type of SIGNAL_TYPES) assert.ok(ACCESS_STATUSES.includes(signalAccess({ rules, county: fips, signalType: type }).status), `${fips} ${type}`);
  }
  assert.equal(signalAccess({ rules, county: '48491', signalType: 'tax_delinquency' }).status, 'unverified', 'a county nobody researched is unverified, never open');
  assert.throws(() => signalAccess({ rules, county: TRAVIS, signalType: 'bankruptcy' }), /Unknown signal type/);
});

test('an adapter may exist only for a verified open-data source: a rules file that points one at a paid source is refused', () => {
  const tampered = structuredClone(rules);
  tampered.adapters.maricopa_tax = { ...tampered.adapters.travis_tax_delinquent, county: MARICOPA };
  assert.throws(() => validateSignalRules(tampered), /not a verified open_data_download/);
  const unverified = structuredClone(rules);
  unverified.counties[TRAVIS].access.tax.verified = false;
  assert.throws(() => validateSignalRules(unverified), /not a verified open_data_download/);
  const badStatus = structuredClone(rules);
  badStatus.counties[CLARK].access.court.status = 'probably_fine';
  assert.throws(() => validateSignalRules(badStatus), /status must be one of/);
});

// ---- small readers ----------------------------------------------------------------------------------------------------------------

test('dates, money and parcel numbers are read in the forms exports use, and anything else is unknown', () => {
  assert.deepEqual(['2026-11-03', '11/3/2026', '11-03-2026', '20261103', '2026-11-03T08:15:00', '3 Nov 2026', '2026-02-30', ''].map(parseDate),
    ['2026-11-03', '2026-11-03', '2026-11-03', '2026-11-03', '2026-11-03', null, null, null]);
  assert.deepEqual(['$12,345.67', '12345', '(1,200.00)', 'n/a', '', '1,23'].map(parseMoney), [12345.67, 12345, -1200, null, undefined, null]);
  assert.equal(normalizeApn('123-45-678A'), '12345678A');
  assert.equal(normalizeApn('12'), null);
  assert.equal(entityKey('Sunrise Lodging, L.L.C.'), entityKey('SUNRISE LODGING LIMITED LIABILITY COMPANY'));
  assert.equal(entityKey('Alpha & Beta Partners L L C'), entityKey('ALPHA AND BETA PARTNERS LLC'));
});

// ---- CSV parsers ------------------------------------------------------------------------------------------------------------------

test('a tax-delinquency export is read through a title block, messy headers, split street columns and money text', () => {
  const csv = [
    'Invented County Treasurer,,,,,',
    'Delinquent Real Property as of 12/01/2026,,,,,',
    '',
    ' Parcel No. ,OWNER NAME,Street Number,Street Name,Property Zip,Total Due,Delinquent Total,1st Year Delinquent,Land Use',
    '123-45-678,"SUNRISE LODGING, LLC",100,INVENTED BLVD,85001,"$60,000.00","$48,250.10",2025,Hotel/Motel',
    '999-00-111,DOE JANE Q,7,EXAMPLE CT,85002,"$2,100.00","$1,900.00",2026,Single Family Residential',
  ].join('\r\n');
  const rows = parseTaxDelinquencyCsv(csv);
  assert.equal(rows.length, 2);
  assert.deepEqual([rows[0].apn, rows[0].owner, rows[0].situs, rows[0].amount, rows[0].firstDelinquentYear, rows[0].propertyClass],
    ['123-45-678', 'SUNRISE LODGING, LLC', '100 INVENTED BLVD, 85001', '$48,250.10', '2025', 'Hotel/Motel']);
  assert.equal(rows[0].date, '', 'a roll with no date column leaves the date to the importer (the roll date)');
});

test('a mechanics\'-lien export maps instrument, recording date, grantor as owner and grantee as claimant', () => {
  const csv = 'Instrument #,Recording Date,Grantor,Grantee,Lien Amount,APN,Property Address\n2026-0456789,10/02/2026,Sunrise Lodging LLC,Invented Roofing Inc,"$310,000",123-45-678,100 Invented Blvd\n';
  assert.deepEqual(parseMechanicsLienCsv(csv), [{
    apn: '123-45-678', situs: '100 Invented Blvd', owner: 'Sunrise Lodging LLC', amount: '$310,000', date: '10/02/2026', reference: '2026-0456789',
    claimant: 'Invented Roofing Inc', receiver: '', propertyClass: '', saleDate: '', firstDelinquentYear: '',
  }]);
});

test('receivership, lis pendens, trustee-sale and code-case exports each read their own party and date columns', () => {
  const rec = parseReceivershipCsv('Case No.,Date Filed,Plaintiff,Defendant,Receiver,Parcel\nCV2026-000123,2026-09-15,Invented Community Bank,Sunrise Lodging LLC,Example Receivers LLC,123-45-678\n')[0];
  assert.deepEqual([rec.reference, rec.date, rec.claimant, rec.owner, rec.receiver, rec.apn], ['CV2026-000123', '2026-09-15', 'Invented Community Bank', 'Sunrise Lodging LLC', 'Example Receivers LLC', '123-45-678']);
  const lp = parseLisPendensCsv('DOC NUMBER;x\n'.replace(';x', ',FILED DATE,PLAINTIFF,DEFENDANT') + '20260777001,11/01/2026,Invented Community Bank,Harbor Retail Partners LP\n')[0];
  assert.deepEqual([lp.reference, lp.date, lp.claimant, lp.owner], ['20260777001', '11/01/2026', 'Invented Community Bank', 'Harbor Retail Partners LP']);
  const ts = parseTrusteeSaleCsv('Recording Number,Recorded Date,Trustor,Beneficiary,Original Principal,Sale Date,APN\n20260888002,11/05/2026,Mesa Apartments LLC,Invented Community Bank,"7,500,000",02/10/2027,555-11-222\n')[0];
  assert.deepEqual([ts.reference, ts.owner, ts.claimant, ts.amount, ts.saleDate], ['20260888002', 'Mesa Apartments LLC', 'Invented Community Bank', '7,500,000', '02/10/2027']);
  const code = parseCodeViolationCsv('Case Number,Date Case Generated,PIN,Address,Land Use\nCE-2026-9,2026-08-01,4444-555-66,9 Sample Ave,Retail Store\n')[0];
  assert.deepEqual([code.reference, code.date, code.apn, code.owner, code.propertyClass], ['CE-2026-9', '2026-08-01', '4444-555-66', '', 'Retail Store']);
  assert.throws(() => parseSignalCsv('Colour,Shape\nred,round\n', 'mechanics_lien'), /No header row found/);
  assert.throws(() => parseSignalCsv('a,b\n1,2\n', 'bankruptcy'), /Unknown signal type/);
});

// ---- people -----------------------------------------------------------------------------------------------------------------------

test('an owner is an entity only when its name says so; persons, family trusts and estates are not', () => {
  const kind = (name) => classifyOwner(name, rules);
  for (const name of ['Sunrise Lodging LLC', 'SUNRISE LODGING, L.L.C.', 'Harbor Retail Partners LP', 'Mesa Apartments Limited Partnership', 'Invented Hospitality Group', 'Example Real Estate Holdings', 'Smith Family Holdings LLC', 'Invented Community Bank']) assert.equal(kind(name), 'entity', name);
  for (const name of ['DOE JANE Q', 'Doe, John & Mary', 'DOE JOHN L P', 'Smith Family Trust', 'DOE JANE REVOCABLE LIVING TRUST', 'Estate of John Doe', 'DOE JOHN CO-TRUSTEE', 'Church Mary A', 'Doe Family Partnership']) assert.equal(kind(name), 'person', name);
  assert.equal(kind(''), 'none');
  assert.equal(kind('Doe John Trust'), 'entity', 'a bare trust is kept while keepBareTrusts is true [CONFIRM]');
  assert.equal(classifyOwner('Doe John Trust', { ...rules, keepBareTrusts: false }), 'person');
});

test('natural persons on a roll are dropped and leave no trace in the store, the audit line or the report', () => {
  const dir = makeDir();
  const result = importTax(dir, [taxRow(), taxRow({ apn: '999-00-111', owner: 'DOE JANE Q', situs: '7 Example Ct', propertyClass: '' }), taxRow({ apn: '999-00-222', owner: 'Smith Family Trust', propertyClass: '' })]);
  assert.deepEqual([result.read, result.kept, result.added, result.dropped.natural_person], [3, 1, 1, 2]);
  const everything = JSON.stringify(stored(dir, MARICOPA)) + readFileSync(join(dir, 'audit.jsonl'), 'utf8') + renderImportReport(result);
  for (const word of ['DOE', 'JANE', 'Smith', 'Example Ct', '99900111']) assert.ok(!everything.includes(word), word);
  assert.match(renderImportReport(result), /2: owner is a person, not an entity \(never stored\)/);
  assert.equal(readJsonl(join(dir, 'audit.jsonl'))[0].by, BY);
});

test('a lien claimant, plaintiff or receiver who is a person is blanked while the entity-owned record is kept', () => {
  const dir = makeDir();
  importLien(dir, [lienRow({ claimant: 'Doe John' })]);
  assert.equal(stored(dir, MARICOPA)[0].claimant, null);
  importDistressSignals({ dir, records: [{ owner: 'Sunrise Lodging LLC', date: '2026-09-15', reference: 'CV2026-000123', claimant: 'Invented Community Bank', receiver: 'Roe Richard', apn: '123-45-678' }], signalType: 'receivership', county: MARICOPA, source: 'Invented docket notes', ...base });
  const rec = stored(dir, MARICOPA).find((r) => r.signalType === 'receivership');
  assert.deepEqual([rec.claimant, rec.receiver], ['Invented Community Bank', null]);
  assert.ok(!JSON.stringify(stored(dir, MARICOPA)).includes('Roe'));
});

// ---- commercial filter, plausibility, dedupe ---------------------------------------------------------------------------------------

test('the commercial filter drops a class that is not commercial, even when an entity owns it, and infers the sector when the class says', () => {
  assert.deepEqual(['Hotel/Motel', 'Multi-Family Residential', 'Single Family Residential', 'CONDO', 'R', ''].map((c) => classifyPropertyClass(c, rules)),
    ['commercial', 'commercial', 'not_commercial', 'not_commercial', 'unknown', 'unknown']);
  const dir = makeDir();
  const result = importTax(dir, [taxRow(), taxRow({ apn: '222-00-001', owner: 'Invented Rentals LLC', propertyClass: 'Single Family Residential' }), taxRow({ apn: '222-00-002', owner: 'Mesa Apartments LLC', propertyClass: 'Apartments 50+ units' }), taxRow({ apn: '222-00-003', owner: 'Harbor Retail Partners LP', propertyClass: 'R' })]);
  assert.deepEqual([result.kept, result.dropped.not_commercial], [3, 1]);
  const bySector = Object.fromEntries(stored(dir, MARICOPA).map((r) => [r.apn, [r.sector, r.commercial]]));
  assert.deepEqual(bySector, { 12345678: ['hospitality', 'yes'], 22200002: ['multifamily', 'yes'], 22200003: [null, 'unknown'] });
  const strict = importTax(makeDir(), [taxRow(), taxRow({ apn: '222-00-003', owner: 'Harbor Retail Partners LP', propertyClass: 'R' })], { requireCommercialClass: true });
  assert.deepEqual([strict.kept, strict.dropped.class_unknown], [1, 1]);
});

test('a row with no owner (a city code case) is kept only when its class is commercial', () => {
  const dir = makeDir();
  const result = importDistressSignals({ dir, records: [{ apn: '4444-555-66', date: '2026-08-01', reference: 'CE-2026-9', propertyClass: 'Retail Store' }, { apn: '4444-555-77', date: '2026-08-02', reference: 'CE-2026-10', propertyClass: '' }], signalType: 'code_violation', county: 'Los Angeles', source: 'Invented city export', ...base });
  assert.deepEqual([result.kept, result.dropped.no_owner_entity], [1, 1]);
  assert.equal(stored(dir, '06037')[0].ownerEntity, null);
});

test('amounts outside the plausible range, missing where required, and unreadable or future dates are dropped with the reason', () => {
  const dir = makeDir();
  const tax = importTax(dir, [taxRow(), taxRow({ apn: '300-00-001', amount: '$120.00' }), taxRow({ apn: '300-00-002', amount: '9,000,000' }), taxRow({ apn: '300-00-003', amount: '' }), taxRow({ apn: '300-00-004', amount: 'see note' }), taxRow({ apn: '300-00-005', date: 'last spring' }), taxRow({ apn: '', owner: '', propertyClass: 'Hotel' })]);
  assert.deepEqual(tax.dropped, { implausible_amount: 3, missing_amount: 1, bad_date: 1, no_identifier: 1 });
  assert.equal(tax.kept, 1);
  const lien = importLien(dir, [lienRow({ amount: '' }), lienRow({ reference: 'B', amount: '40' }), lienRow({ reference: 'C', date: '2027-01-15' }), lienRow({ reference: 'D', date: '' })]);
  assert.deepEqual([lien.kept, lien.dropped], [1, { implausible_amount: 1, future_date: 1, bad_date: 1 }]);
  assert.equal(stored(dir, MARICOPA).find((r) => r.signalType === 'mechanics_lien').amount, null, 'a recorder index often has no amount: optional for a lien');
});

test('a document is one record however many times it is seen, and a roll row is replaced by the newer roll', () => {
  const dir = makeDir();
  const first = importLien(dir, [lienRow(), lienRow({ reference: '2026 0456789' }), lienRow({ reference: '2026-0456790' })]);
  assert.deepEqual([first.read, first.kept, first.added, first.dropped.duplicate_in_file], [3, 2, 2, 1]);
  const again = importLien(dir, [lienRow()], { now: '2026-12-11' });
  assert.deepEqual([again.added, again.updated, again.total], [0, 1, 2]);

  importTax(dir, [taxRow()], { rollDate: '2026-11-01' });
  const newer = importTax(dir, [taxRow({ apn: '12345678', amount: '51,000' })], { rollDate: '2026-12-01' });
  assert.deepEqual([newer.added, newer.updated], [0, 1]);
  const older = importTax(dir, [taxRow({ amount: '40,000' })], { rollDate: '2026-10-01' });
  assert.deepEqual([older.updated, older.unchanged], [0, 1]);
  const taxes = stored(dir, MARICOPA).filter((r) => r.signalType === 'tax_delinquency');
  assert.deepEqual([taxes.length, taxes[0].amount, taxes[0].eventDate], [1, 51000, '2026-12-01']);
});

test('the importer refuses a bad call before reading a row', () => {
  const dir = makeDir();
  assert.throws(() => importTax(dir, [taxRow()], { by: '' }), /--by NAME/);
  assert.throws(() => importTax(dir, [taxRow()], { source: '' }), /--source/);
  assert.throws(() => importTax(dir, [taxRow()], { county: 'Cook' }), /not a county in one of the target metros/);
  assert.throws(() => importTax(dir, [], {}), /between 1 and/);
  assert.throws(() => importTax(dir, [taxRow()], { rollDate: '2027-06-01' }), /--roll-date/);
  assert.throws(() => importDistressSignals({ dir, records: [taxRow()], signalType: 'gossip', county: 'Maricopa', source: 'x', ...base }), /--type must be one of/);
  assert.throws(() => importTax(join(REPO, 'tmp-signals'), [taxRow()]), /inside the repository/);
  assert.equal(existsSync(join(dir, 'signals')), false);
});

test('a file path inside the repository is refused; one outside is parsed and imported', () => {
  assert.throws(() => readSignalFile(join(REPO, 'package.json'), rules), /inside the repository.*nothing was read/);
  assert.throws(() => importDistressSignalsFile({ dir: makeDir(), file: join(REPO, 'metros.json'), signalType: 'tax_delinquency', county: 'Clark', source: 'x', ...base }), /inside the repository/);
  const outside = makeDir();
  put(outside, 'clark.csv', 'Parcel Number,Owner of Record,Amount Due\n162-01-000-001,Desert Suites Holdings LLC,"$22,400.00"\n162-01-000-002,ROE RICHARD,"$9,100.00"\n');
  const dir = makeDir();
  const result = importDistressSignalsFile({ dir, file: join(outside, 'clark.csv'), signalType: 'tax_delinquency', county: 'Clark', source: 'Invented notice FY2026', rollDate: '2026-05-06', ...base });
  assert.deepEqual([result.kept, result.dropped.natural_person, result.access], [1, 1, 'manual_export']);
  assert.deepEqual([stored(dir, CLARK)[0].eventDate, stored(dir, CLARK)[0].metro, stored(dir, CLARK)[0].state], ['2026-05-06', '29820', 'NV']);
  assert.throws(() => readSignalFile(join(outside, 'missing.csv'), rules), /Cannot read/);
});

// ---- freshness --------------------------------------------------------------------------------------------------------------------

test('a signal expires: an old roll, an old lien, and a trustee sale past its date plus the grace period', () => {
  const dir = makeDir();
  importTax(dir, [taxRow()], { rollDate: '2026-12-01' });
  importLien(dir, [lienRow({ date: '2025-06-01', reference: 'OLD-1' }), lienRow()]);
  importDistressSignals({ dir, records: [{ apn: '555-11-222', owner: 'Mesa Apartments LLC', date: '2026-07-01', reference: 'NS-1', saleDate: '2026-10-15', claimant: 'Invented Community Bank' }, { apn: '555-11-333', owner: 'Mesa Apartments LLC', date: '2026-11-05', reference: 'NS-2', saleDate: '2027-02-10' }], signalType: 'trustee_sale_notice', county: 'Maricopa', source: 'Invented recorder export', ...base });
  const fresh = readSignals({ dir, county: 'Maricopa', asOfDate: NOW, rules, metros });
  assert.deepEqual(fresh.map((s) => s.reference ?? s.signalType).sort(), ['2026-0456789', 'NS-2', 'tax_delinquency']);
  assert.equal(readSignals({ dir, asOfDate: NOW, includeExpired: true, rules, metros }).length, 5);
  assert.deepEqual(readSignals({ dir, county: 'Maricopa', asOfDate: '2027-06-01', rules, metros }).map((x) => x.signalType), ['mechanics_lien'], 'six months on the roll and the notice are stale (pull the roll again); the lien is still inside its year');
  const notice = { signalType: 'trustee_sale_notice', eventDate: '2026-07-01', saleDate: '2026-10-15' };
  assert.equal(signalFreshness(notice, '2026-11-10', rules).fresh, true);
  assert.equal(signalFreshness(notice, '2026-11-20', rules).fresh, false);
  assert.equal(signalFreshness({ ...notice, saleDate: null }, '2026-12-20', rules).fresh, true, 'with no sale date the recording date and freshDays decide');
});

// ---- matching ---------------------------------------------------------------------------------------------------------------------

const sig = (over = {}) => normalizeSignal({ ...lienRow(), ...over.raw }, { signalType: over.type ?? 'mechanics_lien', county: { fips: over.fips ?? MARICOPA, name: 'Maricopa', metro: metros.find((m) => m.cbsa === (over.cbsa ?? '38060')) }, rules, now: NOW, source: 'Invented', by: BY }).record;
const lead = (over = {}) => ({ id: 'lead-1', label: 'Invented hotel loan', sector: 'hospitality', metro: '38060', balance: 9_000_000, maturityDate: '2027-06-30', holderKind: 'bank', ownershipInput: { titleEntity: 'Sunrise Lodging, L.L.C.' }, ...over });

test('signals match a lead by parcel number first, whatever the punctuation, and a different parcel is a different property', () => {
  const s = sig();
  const byApn = matchSignalsToLeads({ signals: [s], leads: [lead({ apn: '123 45 678', county: 'Maricopa' }), lead({ id: 'lead-2', apn: '999-99-999', county: 'Maricopa' })], metros });
  assert.deepEqual(byApn.matches, [{ leadId: 'lead-1', signalId: s.id, by: 'apn', confidence: 'high', area: 'county' }]);
  assert.equal(matchSignalsToLeads({ signals: [s], leads: [lead({ apn: '999-99-999' })], metros }).unmatched.length, 1, 'same owner, another parcel: no match');
});

test('with no parcel number on one side, a signal matches by normalized owner entity in the same county, or more weakly in the same metro', () => {
  const s = sig({ raw: { apn: '' } });
  const county = matchSignalsToLeads({ signals: [s], leads: [lead({ county: '04013' })], metros });
  assert.deepEqual([county.matches[0].by, county.matches[0].confidence, county.byLead['lead-1'].length], ['entity', 'medium', 1]);
  assert.deepEqual(matchSignalsToLeads({ signals: [s], leads: [lead()], metros }).matches.map((m) => [m.by, m.confidence, m.area]), [['entity', 'low', 'metro']]);
  assert.equal(matchSignalsToLeads({ signals: [s], leads: [lead({ county: 'Pinal' })], metros }).matches.length, 0, 'the same entity in another county is not this property');
  assert.equal(matchSignalsToLeads({ signals: [s], leads: [lead({ metro: 'Denver' })], metros }).matches.length, 0);
  assert.equal(matchSignalsToLeads({ signals: [s], leads: [lead({ ownershipInput: { titleEntity: 'Another Owner LLC' } })], metros }).unmatched.length, 1);
  assert.throws(() => matchSignalsToLeads({ signals: null, leads: [] }), /must be lists/);
});

// ---- stacking ---------------------------------------------------------------------------------------------------------------------

const taxSig = (over = {}) => sig({ type: 'tax_delinquency', raw: { reference: '', claimant: '', amount: '48250', date: '2026-12-01', ...over } });

test('the classic stack scores strong: unpaid tax + a mechanics\' lien + a maturity inside twelve months', () => {
  const st = rules.stack, w = (t) => rules.signals[t].weight;
  const stack = stackSignals({ signals: [taxSig(), sig()], maturityDate: '2027-06-30', asOfDate: NOW, rules, methods, key: 'lead-1' });
  assert.equal(stack.score, w('tax_delinquency') + w('mechanics_lien') + st.maturityWeight + st.classicBonus);
  assert.deepEqual([stack.tier, stack.classicStack, stack.maturityInWindow, stack.distinctTypes], ['strong', true, true, ['tax_delinquency', 'mechanics_lien']]);
  assert.deepEqual(stack.method, { element: 'lead', version: 'v1' });
  assert.match(stack.reasons.join('\n'), /lender must|motivated seller/);
  assert.match(renderSignalStack(stack), /STRONG/);
  const noMaturity = stackSignals({ signals: [taxSig(), sig()], asOfDate: NOW, rules });
  assert.deepEqual([noMaturity.score, noMaturity.tier, noMaturity.classicStack, 'method' in noMaturity], [w('tax_delinquency') + w('mechanics_lien'), 'elevated', false, false]);
  assert.equal(stackSignals({ signals: [taxSig()], maturityDate: '2029-01-01', asOfDate: NOW, rules }).tier, 'watch');
});

test('distinct types raise the score, a repeat of one type adds little, expired signals add nothing, and the score is capped', () => {
  const st = rules.stack, w = (t) => rules.signals[t].weight;
  const twoLiens = stackSignals({ signals: [sig(), sig({ raw: { reference: 'ML-2' } })], asOfDate: NOW, rules });
  assert.equal(twoLiens.score, w('mechanics_lien') + st.repeatWeight);
  assert.equal(twoLiens.components[0].count, 2);
  const withExpired = stackSignals({ signals: [sig(), sig({ raw: { reference: 'OLD', date: '2024-01-01' } })], asOfDate: NOW, rules });
  assert.deepEqual([withExpired.score, withExpired.freshCount, withExpired.expiredCount], [w('mechanics_lien'), 1, 1]);
  const everything = stackSignals({ signals: [taxSig(), sig(), sig({ type: 'receivership', raw: { reference: 'CV-1', date: '2026-09-15' } }), sig({ type: 'trustee_sale_notice', raw: { reference: 'NS-9', date: '2026-11-05', saleDate: '2027-02-10', amount: '7500000' } }), sig({ type: 'lis_pendens', raw: { reference: 'LP-1', amount: '' } })], maturityDate: '2026-09-30', asOfDate: NOW, rules });
  assert.equal(everything.score, st.maxScore);
  assert.match(everything.reasons.join('\n'), /Loan matured 71 days ago/);
  assert.deepEqual(stackSignals({ signals: [], maturityDate: '2027-01-01', asOfDate: NOW, rules }).tier, 'none', 'a maturity alone is not a signal stack');
});

test('a stack hands the desk what it already reads: the sale date reaches computeTimingTriggers, and nothing a lead already has is overwritten', () => {
  const notice = sig({ type: 'trustee_sale_notice', raw: { reference: 'NS-9', date: '2026-11-05', saleDate: '2027-01-15', amount: '7500000', claimant: 'Invented Community Bank' } });
  const leads = [lead({ apn: '123-45-678' }), lead({ id: 'lead-2', apn: '123-45-678', foreclosureSaleDate: '2027-03-01', paymentStatus: 'late_90_plus' }), lead({ id: 'lead-3', apn: '000-00-000' })];
  const frozen = JSON.stringify(leads);
  const out = applyStacksToLeads({ leads, signals: [notice, taxSig()], asOfDate: NOW, rules, metros, methods });
  assert.equal(JSON.stringify(leads), frozen, 'inputs are not mutated');
  const [a, b, c] = out.leads;
  assert.deepEqual([a.foreclosureSaleDate, a.paymentStatus, a.signalFilled], ['2027-01-15', 'in_foreclosure', ['foreclosureSaleDate', 'paymentStatus']]);
  assert.deepEqual([b.foreclosureSaleDate, b.paymentStatus, b.signalFilled], ['2027-03-01', 'late_90_plus', []]);
  assert.deepEqual([c.signalStack, c === leads[2]], [undefined, true]);
  assert.equal(a.signalStack.method.element, 'lead');
  const timing = computeTimingTriggers({ asOfDate: NOW, maturityDate: a.maturityDate, foreclosureSaleDate: a.foreclosureSaleDate, paymentStatus: a.paymentStatus, holderKind: a.holderKind });
  assert.equal(timing.urgency, 'urgent');
  assert.match(timing.triggers.join('\n'), /Foreclosure sale in 36 days/);
  assert.match(renderStackedLeads(out), /matched by apn \(high\)[\s\S]*Filled from a signal: foreclosureSaleDate, paymentStatus/);
});

// ---- signals that are not leads yet ------------------------------------------------------------------------------------------------

test('a strong stack on a property that is not a lead enters as one, holder unknown, and lands in the desk\'s ownership queue', () => {
  const signals = [
    taxSig({ propertyClass: 'Hotel/Motel', situs: '100 Invented Blvd' }),
    sig({ type: 'trustee_sale_notice', raw: { reference: 'NS-9', date: '2026-11-05', saleDate: '2027-02-10', amount: '7500000', claimant: 'Invented Community Bank' } }),
    sig({ raw: { apn: '', reference: 'ML-7' } }),                                                   // no parcel number: joins the owner's only parcel
    taxSig({ apn: '777-00-001', owner: 'Harbor Retail Partners LP' }),                              // one weak signal: below the threshold
    sig({ raw: { apn: '888-00-001', owner: 'Mesa Apartments LLC', reference: 'ML-8' } }),            // already a lead
  ];
  const existing = [lead({ id: 'known', apn: '888-00-001', ownershipInput: { titleEntity: 'Mesa Apartments LLC' } })];
  const result = signalsToLeads({ signals, leads: existing, asOfDate: NOW, rules, metros, methods });
  assert.deepEqual([result.leads.length, result.considered, result.belowThreshold], [1, 2, 1]);
  const made = result.leads[0];
  assert.deepEqual([made.id, made.sourceKind, made.sector, made.metro, made.county, made.holderKnown, made.balance], ['signal-04013-12345678', 'distress_signal', 'hospitality', '38060', MARICOPA, false, null]);
  assert.deepEqual(made.signalStack.distinctTypes, ['tax_delinquency', 'mechanics_lien', 'trustee_sale_notice']);
  assert.deepEqual([made.foreclosureSaleDate, made.ownershipInput.titleEntity, made.ownershipInput.recordedLender], ['2027-02-10', 'Sunrise Lodging LLC', 'Invented Community Bank']);
  assert.deepEqual([made.needs, made.method], [['holder', 'balance'], { element: 'lead', version: 'v1' }]);
  assert.match(renderSignalLeads(result), /Holder unknown[\s\S]*to verify, not the confirmed holder\): Invented Community Bank[\s\S]*Still needed: holder, balance/);

  const desk = buildMorningDesk({ leads: result.leads, asOfDate: NOW });
  assert.equal(desk.buckets.ownershipDetectiveQueue.length, 1);
  assert.equal(desk.buckets.ownershipDetectiveQueue[0].ownership.verificationStatus, 'recorded_only');
  assert.equal(signalsToLeads({ signals, leads: existing, asOfDate: NOW, rules, metros, minScore: 200 }).leads.length, 0);
});

test('an owner with two parcels keeps an unplaced signal apart rather than guess which property it is on', () => {
  const signals = [taxSig(), taxSig({ apn: '123-45-999' }), sig({ raw: { apn: '', reference: 'LP-5' }, type: 'lis_pendens' })];
  const result = signalsToLeads({ signals, asOfDate: NOW, rules, metros, minScore: 1 });
  assert.equal(result.considered, 3);
  const ownerOnly = result.leads.find((l) => l.apn === null);
  assert.deepEqual([ownerOnly.needs.includes('parcel'), ownerOnly.sector], [true, null]);
});

// ---- fetch path -------------------------------------------------------------------------------------------------------------------

const adapter = rules.adapters.travis_tax_delinquent;
const DECIDED = { enabled: true, decided: 'A principal\'s decision of 2026-12-10: read the Tax Office page and county disclaimer; daily pull approved.' };
const COLUMNS = adapter.header.split(',');
const travisLine = (values) => COLUMNS.map((c) => { const v = String(values[c.trim()] ?? ''); return /[",]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; }).join(',');
const travisFixture = (rows) => `﻿${adapter.header}\r\n${rows.map(travisLine).join('\r\n')}\r\n`;
const FIXTURE = travisFixture([
  { 'Account #': '01234567890000', 'Property Type Code': 'R', 'Delinquent Total': '38412.55', 'Total Due': '76000.10', '1st Year Delinquent': '2025', 'Cause #': 'D-1-GN-26-000001', 'Owner Name': 'CAPITOL INN HOSPITALITY LLC', 'Address 1': 'PO BOX 1', City: 'ANYTOWN', 'Street Number': '500', 'Street Name': 'INVENTED LN', 'Property Zip': '78701' },
  { 'Account #': '09876543210000', 'Property Type Code': 'R', 'Delinquent Total': '2140.07', 'Total Due': '4000.00', '1st Year Delinquent': '2026', 'Owner Name': 'DOE JANE Q & JOHN', 'Address 1': '7 EXAMPLE CT', 'Street Number': '7', 'Street Name': 'EXAMPLE CT', 'Property Zip': '78702' },
  { 'Account #': '05555555550000', 'Property Type Code': 'R', 'Delinquent Total': '9100.00', 'Total Due': '9100.00', '1st Year Delinquent': '2024', 'Owner Name': 'ROE RICHARD', 'Street Number': '9', 'Street Name': 'SAMPLE ST', 'Property Zip': '78703' },
  { 'Account #': '07777777770000', 'Property Type Code': 'R', 'Delinquent Total': '310.00', 'Total Due': '310.00', '1st Year Delinquent': '2026', 'Owner Name': 'TINY LOT HOLDINGS LLC', 'Street Number': '1', 'Street Name': 'SMALL RD', 'Property Zip': '78704' },
]);
function fakeFetch(reply) {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url: String(url), headers: init?.headers }); return typeof reply === 'function' ? reply(calls.length) : reply; };
  return { calls, fetchImpl };
}
const ok = (text) => new Response(text, { status: 200, headers: { 'content-type': 'text/csv' } });
const noSleep = async () => {};

test('paid, manual and unverified sources refuse the fetch path before any request, with the steps to pull them by hand', async () => {
  for (const [county, type, pattern] of [[MARICOPA, 'tax_delinquency', /Maricopa County is paid_only.*no automated fetch/], [CLARK, 'tax_delinquency', /Clark County is manual_export/], ['06037', 'mechanics_lien', /Los Angeles County is paid_only/], [TRAVIS, 'receivership', /Travis County is unverified/], ['48491', 'tax_delinquency', /is unverified/]]) {
    assert.throws(() => assertCountyFetchable({ rules, county, signalType: type }), (e) => e.reason === 'not_open_data' && pattern.test(e.message), `${county} ${type}`);
  }
  assert.equal(assertCountyFetchable({ rules, county: TRAVIS, signalType: 'tax_delinquency' }).adapter.url, adapter.url);
  assert.throws(() => assertFetchable({ rules, sourceId: 'clark_tax' }), (e) => e.reason === 'no_adapter');
  const downgraded = structuredClone(rules);
  downgraded.counties[TRAVIS].access.tax.status = 'manual_export';
  assert.throws(() => assertFetchable({ rules: downgraded, sourceId: 'travis_tax_delinquent' }), (e) => e.reason === 'not_open_data');

  const dir = makeDir();
  const net = fakeFetch(() => ok(FIXTURE));
  const refused = await fetchDistressSource({ dir, sourceId: 'clark_tax', decision: DECIDED, rules, metros, fetchImpl: net.fetchImpl, sleep: noSleep, now: new Date('2026-12-10T15:00:00Z') });
  assert.deepEqual([refused.outcome, refused.reason], ['refused', 'no_adapter']);
  for (const decision of [null, { enabled: false, decided: DECIDED.decided }, { enabled: true, decided: 'yes' }]) {
    const r = await fetchDistressSource({ dir, sourceId: 'travis_tax_delinquent', decision, rules, metros, fetchImpl: net.fetchImpl, sleep: noSleep, now: new Date('2026-12-10T15:00:00Z') });
    assert.deepEqual([r.outcome, r.reason], ['refused', 'no_decision']);
  }
  assert.equal(net.calls.length, 0, 'no request was made');
  assert.equal(existsSync(join(dir, 'signals')), false);
});

test('the Travis adapter reads a file in the documented layout, stores entity-owned rows only, and logs one run', async () => {
  const parsed = parseTravisDelinquentCsv(FIXTURE, adapter);
  assert.deepEqual([parsed.length, parsed[0].apn, parsed[0].owner, parsed[0].amount, parsed[0].situs, parsed[0].propertyClass, parsed[0].firstDelinquentYear, parsed[0].reference],
    [4, '01234567890000', 'CAPITOL INN HOSPITALITY LLC', '38412.55', '500 INVENTED LN, 78701', 'R', '2025', 'D-1-GN-26-000001']);
  assert.ok(!JSON.stringify(parsed).includes('PO BOX'), 'the owner\'s mailing address is never read');

  const dir = makeDir();
  const net = fakeFetch(() => ok(FIXTURE));
  const now = new Date('2026-12-10T15:00:00Z');
  const r = await fetchDistressSource({ dir, sourceId: 'travis_tax_delinquent', decision: DECIDED, rules, metros, fetchImpl: net.fetchImpl, sleep: noSleep, now });
  assert.deepEqual([r.outcome, r.read, r.kept, r.added, r.dropped], ['ok', 4, 1, 1, { natural_person: 2, implausible_amount: 1 }]);
  assert.deepEqual([net.calls.length, net.calls[0].url, net.calls[0].headers['user-agent']], [1, adapter.url, adapter.userAgent]);
  const rows = stored(dir, TRAVIS);
  assert.deepEqual([rows.length, rows[0].ownerEntity, rows[0].amount, rows[0].eventDate, rows[0].importedBy, rows[0].commercial], [1, 'CAPITOL INN HOSPITALITY LLC', 38412.55, '2026-12-10', 'adapter:travis_tax_delinquent', 'unknown']);
  const onDisk = readFileSync(join(dir, 'signals', `${TRAVIS}.json`), 'utf8') + readFileSync(join(dir, 'sources', 'runs.jsonl'), 'utf8') + JSON.stringify(readJson(join(dir, FETCH_STATE_REL)));
  for (const word of ['DOE', 'ROE', 'EXAMPLE CT', 'SAMPLE ST']) assert.ok(!onDisk.includes(word), word);
  const run = readJsonl(join(dir, 'sources', 'runs.jsonl'))[0];
  assert.deepEqual([run.source, run.outcome, run.rowsRead, run.rowsWritten], ['distress:travis_tax_delinquent', 'ok', 4, 1]);

  const soon = await fetchDistressSource({ dir, sourceId: 'travis_tax_delinquent', decision: DECIDED, rules, metros, fetchImpl: net.fetchImpl, sleep: noSleep, now: new Date('2026-12-10T18:00:00Z') });
  assert.deepEqual([soon.outcome, soon.reason, net.calls.length], ['refused', 'too_soon', 1]);
  const nextDay = await fetchDistressSource({ dir, sourceId: 'travis_tax_delinquent', decision: DECIDED, rules, metros, fetchImpl: net.fetchImpl, sleep: noSleep, now: new Date('2026-12-11T15:00:00Z') });
  assert.deepEqual([nextDay.outcome, nextDay.added, nextDay.updated], ['ok', 0, 1]);
});

test('a changed layout, an oversized file and a failing server each fail that source in one sentence, store nothing, and do not stop the next source', async () => {
  const now = new Date('2026-12-10T15:00:00Z');
  const args = (dir, net) => ({ dir, decisions: { travis_tax_delinquent: DECIDED }, rules, metros, fetchImpl: net.fetchImpl, sleep: noSleep, now });
  assert.throws(() => parseTravisDelinquentCsv(FIXTURE.replace('Delinquent Total', 'Delq Amt'), adapter), (e) => e.reason === 'layout_changed' && /Delinquent Total/.test(e.message));

  const changed = makeDir();
  const r1 = await runDistressFetch({ ...args(changed, fakeFetch(() => ok(FIXTURE.replace('Owner Name', 'Taxpayer')))), only: 'clark_tax,travis_tax_delinquent' });
  assert.deepEqual(r1.counts, { total: 2, ok: 0, refused: 1, failed: 1 });
  assert.deepEqual([r1.results[0].reason, r1.results[1].reason], ['no_adapter', 'layout_changed']);
  assert.equal(existsSync(join(changed, 'signals', `${TRAVIS}.json`)), false);
  assert.equal(readJsonl(join(changed, 'sources', 'runs.jsonl'))[0].outcome, 'failed');
  assert.match(renderFetchReport(r1), /Refused: 1 \| Failed: 1[\s\S]*clark_tax: refused[\s\S]*travis_tax_delinquent: failed — The file's header row no longer has: Owner Name/);

  const small = structuredClone(rules);
  small.adapters.travis_tax_delinquent.maxBytes = 400;
  const big = await fetchDistressSource({ dir: makeDir(), sourceId: 'travis_tax_delinquent', decision: DECIDED, rules: small, metros, fetchImpl: fakeFetch(() => ok(FIXTURE)).fetchImpl, sleep: noSleep, now });
  assert.deepEqual([big.outcome, big.reason], ['failed', 'too_large']);

  const down = makeDir();
  const net = fakeFetch(() => new Response('<html>secret-looking body</html>', { status: 503 }));
  const r2 = await runDistressFetch(args(down, net));
  assert.deepEqual([r2.results[0].outcome, r2.results[0].message, net.calls.length], ['failed', `HTTP 503 from ${adapter.url}`, adapter.retries + 1]);
  assert.ok(!JSON.stringify(r2).includes('secret-looking'));
  await assert.rejects(fetchDistressSource({ dir: join(REPO, 'x'), sourceId: 'travis_tax_delinquent', decision: DECIDED, rules, metros }), /outside the repository/);
});

// ---- renderers --------------------------------------------------------------------------------------------------------------------

test('the access table names every county and says how to pull what code may not fetch', () => {
  const text = renderSignalAccess({ rules });
  for (const name of ['Travis', 'Denver', 'Arapahoe', 'Los Angeles', 'Maricopa', 'Pinal', 'Clark', 'San Diego']) assert.match(text, new RegExp(`${name} County`));
  assert.match(text, /Property-tax delinquency: open_data_download — Travis County Tax Office/);
  assert.match(text, /Property-tax delinquency: paid_only \(not verified by reading the source\) — Maricopa County Treasurer/);
  assert.match(text, /Federal courts: unverified/);
  assert.ok(!renderSignalAccess({ rules, county: CLARK }).includes('Travis County,'));
});
