// Submarket market intel (src/market-intel.mjs): hand-imported listing comps and the brief built from them. Invented listings; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { makeDir, put, loadJson, REPO } from './kit.mjs';
import { readJson } from '../src/store.mjs';
import {
  LISTINGS_REL, BENCHMARKS_REL, MIN_COMPS_TO_SPEAK, normalizeListing, parseListingsCsv, importListingComps, buildSubmarketBrief, renderSubmarketBrief,
} from '../src/market-intel.mjs';

const metros = loadJson('metros.json').metros;
const NOW = '2026-12-10';
const listing = (n, over = {}) => ({
  sector: 'hospitality', metro: 'Phoenix', submarket: 'North Phoenix', source: 'crexi', url: `https://www.crexi.com/properties/${n}/invented`,
  status: 'active', seenOn: '2026-12-01', askingPrice: 10_000_000, size: 100, capRate: 0.085, daysOnMarket: 90, priceReduced: false, ...over,
});

test('a listing is stored with its link and numbers only: no property name survives, and the metro becomes its code', () => {
  const stored = normalizeListing({ ...listing(1), name: 'Invented Suites', address: '1 Example Rd' }, { metros, now: NOW });
  assert.equal(stored.metro, metros.find((m) => m.label === 'Phoenix').cbsa);
  assert.ok(!('name' in stored) && !('address' in stored));
  assert.equal(stored.id.length, 24);
});

test('a bad listing is refused with the reason', () => {
  const bad = (over, pattern) => assert.throws(() => normalizeListing(listing(1, over), { metros, now: NOW }), pattern);
  bad({ sector: 'office' }, /sector/);
  bad({ metro: 'Miami' }, /target metros/);
  bad({ source: 'costar_scrape' }, /source/);
  bad({ url: 'http://www.crexi.com/x' }, /https/);
  bad({ seenOn: '2027-01-01' }, /seenOn/);
  bad({ capRate: 8.5 }, /capRate/);
  bad({ askingPrice: -1 }, /askingPrice/);
});

test('a CSV export is read: money, percent cap rates, status words and the sector column', () => {
  const csv = [
    'Listing URL,Property Type,Asking Price,Keys,Cap Rate,Days on Market,Price Reduced,Status',
    'https://www.crexi.com/properties/1/a,Hotel,"$9,800,000",98,8.5%,140,yes,Active',
    'https://www.crexi.com/properties/2/b,Motel,"$6,300,000",63,,210,no,Under Contract',
    'https://www.crexi.com/properties/3/c,Apartments,,40,0.06,12,no,Sold',
  ].join('\n');
  const rows = parseListingsCsv(csv, { metro: 'Phoenix', source: 'crexi', seenOn: '2026-12-01' });
  assert.equal(rows.length, 3);
  assert.deepEqual([rows[0].askingPrice, rows[0].size, rows[0].capRate, rows[0].daysOnMarket, rows[0].priceReduced, rows[0].status], [9_800_000, 98, 0.085, 140, true, 'active']);
  assert.deepEqual([rows[1].sector, rows[1].status, rows[1].capRate], ['hospitality', 'under_contract', null]);
  assert.deepEqual([rows[2].sector, rows[2].status, rows[2].askingPrice, rows[2].capRate], ['multifamily', 'sold', null, 0.06]);
  assert.equal(rows[0].source, 'crexi');
});

test('import validates everything before it writes, names who looked, and a second sighting replaces the first', () => {
  const dir = makeDir();
  assert.throws(() => importListingComps({ dir, records: [listing(1), listing(2, { sector: 'office' })], by: 'Pat Example', metros, now: NOW }), /Row 2.*Nothing was stored/);
  assert.equal(readJson(join(dir, LISTINGS_REL), null), null);
  assert.throws(() => importListingComps({ dir, records: [listing(1)], by: '', metros, now: NOW }), /--by/);

  assert.deepEqual(importListingComps({ dir, records: [listing(1), listing(2)], by: 'Pat Example', metros, now: NOW }), { added: 2, updated: 0, total: 2 });
  assert.deepEqual(importListingComps({ dir, records: [listing(1, { seenOn: '2026-12-09', askingPrice: 9_000_000, priceReduced: true })], by: 'Pat Example', metros, now: NOW }), { added: 0, updated: 1, total: 2 });
  const stored = readJson(join(dir, LISTINGS_REL)).records;
  assert.equal(stored.find((r) => r.askingPrice === 9_000_000).importedBy, 'Pat Example');
  // An older sighting never overwrites a newer one.
  importListingComps({ dir, records: [listing(1, { seenOn: '2026-11-01', askingPrice: 12_000_000 })], by: 'Pat Example', metros, now: NOW });
  assert.ok(!readJson(join(dir, LISTINGS_REL)).records.some((r) => r.askingPrice === 12_000_000));
});

test('the brief speaks only with enough comps, rounds the basis, and marks only the aggregate ask as safe for a message', () => {
  const dir = makeDir();
  importListingComps({ dir, records: [listing(1), listing(2, { askingPrice: 10_050_000 })], by: 'Pat Example', metros, now: NOW });
  const thin =buildSubmarketBrief({ dir, sector: 'hospitality', metro: 'Phoenix', submarket: 'North Phoenix', asOfDate: NOW, metros });
  assert.equal(thin.talkingPoints.length, 0, `fewer than ${MIN_COMPS_TO_SPEAK} comps says nothing`);
  assert.match(thin.gaps.join(' '), /Look up at least 3/);

  importListingComps({ dir, records: [
    listing(3, { askingPrice: 10_330_600, priceReduced: true }), listing(4, { askingPrice: 11_250_000, priceReduced: true }),
    listing(5, { submarket: 'Tempe' }), listing(6, { sector: 'retail', size: 40_000 }), listing(7, { seenOn: '2026-08-01' }), listing(8, { status: 'sold', askingPrice: 8_000_000 }),
  ], by: 'Pat Example', metros, now: NOW });
  const brief = buildSubmarketBrief({ dir, sector: 'hospitality', metro: 'Phoenix', submarket: 'north phoenix', asOfDate: NOW, metros });
  assert.equal(brief.asks.count, 4, 'another submarket, another sector, a stale sighting and a sold listing are left out of the asks');
  assert.equal(brief.trades.count, 1);
  const safe = brief.talkingPoints.filter((p) => p.use === 'outreach_safe');
  assert.equal(safe.length, 1);
  assert.equal(safe[0].text, 'The 4 hotel listings we track in North Phoenix are asking a median of about $100,000 a key, and about half have cut price.');
  assert.ok(!/crexi\.com|properties\/\d/.test(JSON.stringify(brief.talkingPoints)), 'no listing is identifiable in a talking point');
  assert.match(brief.gaps.join(' '), /older than 60 days/);
  assert.match(renderSubmarketBrief(brief), /\[OK in a message\]/);
});

test('one property cannot pass as three comps: link variants and a second site count once', () => {
  const dir = makeDir();
  const same = { askingPrice: 9_800_000, size: 98 };
  importListingComps({ dir, records: [
    listing(1, { ...same, url: 'https://www.crexi.com/properties/1/invented' }),
    listing(1, { ...same, url: 'https://WWW.crexi.com/properties/1/invented/?utm_source=email#photos' }),
    listing(1, { ...same, source: 'loopnet', url: 'https://www.loopnet.com/Listing/invented/1' }),
  ], by: 'Pat Example', metros, now: NOW });
  assert.equal(readJson(join(dir, LISTINGS_REL)).records.length, 2, 'the two Crexi links are one record');
  const brief = buildSubmarketBrief({ dir, sector: 'hospitality', metro: 'Phoenix', submarket: 'North Phoenix', asOfDate: NOW, metros });
  assert.equal(brief.asks.count, 1, 'the LoopNet copy of the same property is the same comp');
  assert.equal(brief.talkingPoints.length, 0);
});

test('a sheet cannot mislead the arithmetic: wrong size column, an unbought property type, a sub-1% cap rate, a bad date', () => {
  const sheet = (rows) => ['URL,Property Type,Asking Price,Sq Ft,Units,Cap Rate', ...rows].join('\n');
  const [mf] = parseListingsCsv(sheet(['https://www.crexi.com/properties/1/a,Apartments,"$9,000,000",60000,60,0.9%']), { metro: 'Phoenix', source: 'crexi', seenOn: '2026-12-01' });
  assert.deepEqual([mf.size, mf.capRate], [60, 0.009], 'multifamily reads Units, not Sq Ft; 0.9% is 0.009');
  const [office] = parseListingsCsv(sheet(['https://www.crexi.com/properties/2/b,Office,"$9,000,000",60000,,']), { sector: 'multifamily', metro: 'Phoenix', source: 'crexi', seenOn: '2026-12-01' });
  assert.throws(() => normalizeListing(office, { metros, now: NOW }), /sector/, 'an office row is refused, not relabelled as the default sector');
  assert.throws(() => normalizeListing(listing(1, { sector: 'multifamily', askingPrice: 9_000_000, size: 60_000 }), { metros, now: NOW }), /not plausible/);
  assert.throws(() => buildSubmarketBrief({ dir: makeDir(), sector: 'hospitality', metro: 'Phoenix', asOfDate: '2026-13-45', metros }), /asOfDate/);
});

test('days on market needs its own three comps', () => {
  const dir = makeDir();
  importListingComps({ dir, records: [listing(1, { askingPrice: 10_100_000 }), listing(2, { askingPrice: 10_200_000, daysOnMarket: null }), listing(3, { askingPrice: 10_300_000, daysOnMarket: null })], by: 'Pat Example', metros, now: NOW });
  const brief = buildSubmarketBrief({ dir, sector: 'hospitality', metro: 'Phoenix', submarket: 'North Phoenix', asOfDate: NOW, metros });
  assert.ok(brief.talkingPoints.some((p) => p.id === 'asking_basis'));
  assert.ok(!brief.talkingPoints.some((p) => p.id === 'days_on_market'), 'one listing\'s days on market is not a median');
});

test('stored published benchmarks join the brief as call prep only, and a stale one is not a talking point', () => {
  const dir = makeDir();
  const cbsa = metros.find((m) => m.label === 'Phoenix').cbsa;
  const bench = (metric, value, end) => ({ id: `${metric}-${end}`, sector: 'hospitality', metro: cbsa, scope: { kind: 'metro', code: cbsa }, metric, unit: 'share', value, period: { start: '2026-01-01', end }, source: { publisher: 'Invented Tourism Board' } });
  put(dir, BENCHMARKS_REL, { schema: 1, records: [bench('occupancy', 0.64, '2026-09-30'), bench('occupancy', 0.7, '2025-09-30'), bench('revpar', 0.5, '2024-06-30')] });
  const brief = buildSubmarketBrief({ dir, sector: 'hospitality', metro: 'Phoenix', asOfDate: NOW, metros });
  assert.deepEqual(brief.benchmarks.map((b) => [b.metric, b.value, b.status]), [['occupancy', 0.64, 'current'], ['revpar', 0.5, 'stale']]);
  assert.deepEqual(brief.talkingPoints.map((p) => [p.id, p.use]), [['benchmark_occupancy', 'internal_only']]);
});

test('the module never reaches a listing site: no fetch, no http client, no browser', () => {
  const src = readFileSync(join(REPO, 'src', 'market-intel.mjs'), 'utf8');
  assert.ok(!/\bfetch\s*\(|node:https?|playwright|puppeteer|XMLHttpRequest/.test(src));
});
