// The macro layer (src/macro.mjs, src/macro-rules.mjs, src/sources/macro.mjs): hand import, the public-endpoint sync, the brief and
// the composed market view. Invented observations, a fake fetch, temp folders outside the repository; nothing here touches the network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { makeDir, loadJson, REPO } from './kit.mjs';
import { readJson } from '../src/store.mjs';
import { importListingComps, buildSubmarketBrief } from '../src/market-intel.mjs';
import {
  MACRO_REL, loadMacroSeries, validateMacroSeries, seriesDef, normalizeObservation, parseMacroCsv, importMacroObservations, syncMacro,
  parseTreasuryYieldXml, parseNyFedSofr, parseFdicAggregate, parseFedDelinquencyHtml, parseFredObservations,
  buildMacroBrief, renderMacroBrief, composeMarketView, renderMarketView, formatMacroValue, roundTo, decimalDifference,
} from '../src/macro.mjs';

const RULES = loadMacroSeries();
const NOW = '2026-12-10';
const BY = 'Pat Example';
const UA = 'Example Firm (public-data research; https://example.test)';
const obs = (seriesId, date, value, over = {}) => ({ seriesId, date, value, sourceUrl: 'https://example.test/release', ...over });
const stored = (dir) => readJson(join(dir, MACRO_REL)).observations;
const point = (brief, id) => brief.talkingPoints.find((p) => p.id === id);
const longDate = (ymd) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', day: 'numeric', year: 'numeric' });

// ---- Fixtures that mirror the documented formats (checked against the live endpoints on 2026-12-10; the numbers are invented) --------------

const treasuryEntry = (date, y2, y5, y10) => `<entry>
<id>https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml-item?data=daily_treasury_yield_curve&amp;id=1</id>
<title type="text"></title><updated>${date}T20:44:54Z</updated><author><name /></author>
<content type="application/xml">
<m:properties>
<d:Id m:type="Edm.Int32">1</d:Id>
<d:NEW_DATE m:type="Edm.DateTime">${date}T00:00:00</d:NEW_DATE>
<d:BC_1MONTH m:type="Edm.Double">4.30</d:BC_1MONTH>
${y2 === null ? '<d:BC_2YEAR m:type="Edm.Double" m:null="true" />' : `<d:BC_2YEAR m:type="Edm.Double">${y2}</d:BC_2YEAR>`}
<d:BC_5YEAR m:type="Edm.Double">${y5}</d:BC_5YEAR>
<d:BC_10YEAR m:type="Edm.Double">${y10}</d:BC_10YEAR>
<d:BC_30YEARDISPLAY m:type="Edm.Double">5.41</d:BC_30YEARDISPLAY>
</m:properties>
</content>
</entry>`;
const treasuryFeed = (entries) => `<?xml version="1.0" encoding="utf-8" standalone="yes" ?>
<feed xml:base="https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml" xmlns:d="http://schemas.microsoft.com/ado/2007/08/dataservices" xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata" xmlns="http://www.w3.org/2005/Atom">
<title type="text">DailyTreasuryYieldCurveRateData</title>
${entries.join('')}</feed>`;
const TREASURY = {
  2025: treasuryFeed([treasuryEntry('2025-12-09', '4.60', '4.40', '4.50')]),
  2026: treasuryFeed([treasuryEntry('2026-09-08', '4.48', '4.55', '4.58'), treasuryEntry('2026-09-09', '4.50', '4.56', '4.60'), treasuryEntry('2026-12-08', null, '4.85', '5.01'), treasuryEntry('2026-12-09', '4.78', '4.78', '4.92')]),
};
const sofrRow = (date, rate) => ({ effectiveDate: date, type: 'SOFR', percentRate: rate, percentPercentile1: rate - 0.05, percentPercentile25: rate - 0.02, percentPercentile75: rate + 0.05, percentPercentile99: rate + 0.08, volumeInBillions: 3255, revisionIndicator: '' });
const NYFED = JSON.stringify({ refRates: [sofrRow('2026-12-09', 3.91), sofrRow('2026-09-09', 4.3), sofrRow('2025-12-09', 3.93)] });
const fdicRow = (rep, count, nc, ln) => ({ data: { REPDTE: rep, count, sum_LNRECONS: ln, sum_LNREMULT: ln, sum_LNRENRES: 2 * ln, sum_NCRECONS: nc, sum_NCREMULT: 2 * nc, sum_NCRENRES: 3 * nc, sum_LNRENROT: ln, sum_LNCOMRE: ln / 4, sum_RBCT1J: 2 * ln, sum_LNATRES: ln / 2 } });
const FDIC = JSON.stringify({
  meta: { total: 3, parameters: { aggsMetaData: { by: 'REPDTE' } }, index: { name: 'risview_invented' } },
  data: [fdicRow('20250930', 4452, 4_000_000, 400_000_000), fdicRow('20260630', 4314, 4_400_000, 400_000_000), fdicRow('20260930', 4284, 5_000_000, 400_000_000), fdicRow('20261231', 310, 900_000, 30_000_000)],
});
const fedRow = (n, quarter, reci) => `<tr>
<th id="date${n}">${quarter}</th><td align="right" headers="RE REALL date${n}">1.63&nbsp;</td><td align="right" headers="RE DOMESTIC RERES date${n}">1.81&nbsp;</td><td align="right" headers="RE DOMESTIC RECI date${n}">${reci}&nbsp;</td><td align="right" headers="RE DOMESTIC REFARM date${n}">1.41&nbsp;</td><td align="right" headers=" TOTAL date${n}">1.39&nbsp;</td>
</tr>`;
const FED = `<html><head><title>FRB: Charge-Off and Delinquency Rates on Loans and Leases at Commercial Banks</title></head><body><table><thead>
<tr><th rowspan="3">&nbsp;</th><th class="subhead1" colspan="4" id="RE">Real estate loans</th><th rowspan="3" id="TOTAL">Total loans and leases</th></tr>
<tr><th rowspan="2" id="REALL" header="RE">All</th><th class="subhead2" colspan="3" id="DOMESTIC" header="RE">Booked in domestic offices</th></tr>
<tr><th id="RERES" header="RE DOMESTIC">Residential&nbsp;<a href="#fn1"><sup>1</sup></a></th><th id="RECI" header="RE DOMESTIC">Commercial&nbsp;<a href="#fn2"><sup>2</sup></a>
</th><th id="REFARM" header="RE DOMESTIC">Farmland</th></tr>
</thead><tbody>${fedRow(1, '2026:3', '1.48')}${fedRow(2, '2026:2', '1.52')}${fedRow(3, '2025:3', '1.57')}${fedRow(10, '2024:2', '1.42')}</tbody></table></body></html>`;
const FRED = JSON.stringify({ realtime_start: '2026-12-10', realtime_end: '2026-12-10', observation_start: '2025-11-05', observation_end: '9999-12-31', units: 'lin', output_type: 1, file_type: 'json', order_by: 'observation_date', sort_order: 'asc', count: 3, offset: 0, limit: 100000,
  observations: [{ realtime_start: '2026-12-10', realtime_end: '2026-12-10', date: '2026-07-01', value: '.' }, { realtime_start: '2026-12-10', realtime_end: '2026-12-10', date: '2026-10-01', value: '8.8' }, { realtime_start: '2026-12-10', realtime_end: '2026-12-10', date: '2026-01-01', value: '-3.2' }] });

const res = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, headers: { get: () => null }, text: async () => body });
// Routes by a fragment of the URL; anything unmatched (robots.txt included) answers 404. Records every call.
function fakeFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), userAgent: init?.headers?.['user-agent'] });
    const hit = Object.entries(routes).find(([fragment]) => String(url).includes(fragment));
    if (!hit) return res('not found', 404);
    return typeof hit[1] === 'function' ? hit[1](new URL(url)) : hit[1];
  };
  return Object.assign(fetchImpl, { calls });
}
const ROUTES = () => ({
  '/pages/xml': (u) => res(TREASURY[u.searchParams.get('field_tdr_date_value')] ?? treasuryFeed([])),
  '/sofr/search.json': res(NYFED),
  '/banks/financials': res(FDIC),
  '/delallsa.htm': res(FED),
  '/fred/series/observations': res(FRED),
});
const sync = (dir, over = {}) => syncMacro({ dir, series: RULES, env: {}, now: new Date(`${NOW}T12:00:00Z`), userAgent: UA, sleep: async () => {}, ...over });

// ---- The rules file ---------------------------------------------------------------------------------------------------------------

test('the shipped rules cover rates, bank stress, credit conditions and the maturity wall, and mark the proprietary sources', () => {
  assert.deepEqual([...new Set(RULES.series.map((d) => d.group))].sort(), ['bank_stress', 'credit_conditions', 'maturity_wall', 'rates']);
  for (const id of ['sofr', 'ust_5y', 'ust_10y', 'curve_10y_2y', 'bank_cre_noncurrent_rate', 'bank_cre_delinquency_rate', 'bank_cre_concentration', 'sloos_cre_tightening_nonfarm_nonres', 'problem_bank_count', 'cmbs_delinquency_lodging', 'cmbs_delinquency_multifamily', 'cmbs_delinquency_retail', 'cmbs_special_servicing_overall', 'cre_maturities_share']) assert.ok(seriesDef(RULES, id), id);
  const proprietary = RULES.series.filter((d) => RULES.sources[d.source].proprietary);
  assert.ok(proprietary.length >= 8);
  assert.ok(proprietary.every((d) => !d.fetch && d.use === 'internal_only'), 'a vendor figure has no adapter and is never message-safe');
  assert.deepEqual(RULES.sources.cmbs_vendor.publishers, ['Trepp', 'CRED iQ', "Moody's"]);
  assert.equal(RULES.sources.fred.enabled, false, 'FRED ships switched off until its terms are decided');
});

test('a rules file that would fetch a proprietary series, or quote one in a message, is refused', () => {
  const edit = (fn) => { const r = structuredClone(RULES); fn(r); return r; };
  assert.throws(() => validateMacroSeries(edit((r) => { seriesDef(r, 'cmbs_delinquency_lodging').fetch = { adapter: 'fred', seriesId: 'INVENTED' }; })), /proprietary.*hand-imported/);
  assert.throws(() => validateMacroSeries(edit((r) => { r.sources.cmbs_vendor.access = 'fetch'; })), /proprietary.*may not be fetched/);
  assert.throws(() => validateMacroSeries(edit((r) => { seriesDef(r, 'cre_maturities_share').use = 'outreach_safe'; })), /internal_only/);
  assert.throws(() => validateMacroSeries(edit((r) => { seriesDef(r, 'ust_10y').point = 'The 10-year is {value}.'; })), /\{date\} and \{source\}/);
  assert.throws(() => validateMacroSeries(edit((r) => { r.sectorLens.retail[0].text = 'SOFR is {sofr.value}.'; })), /series in uses/);
});

// ---- Hand import --------------------------------------------------------------------------------------------------------------------

test('a hand import is validated row by row, with plausibility bounds, and nothing is stored when one row is bad', () => {
  const bad = (raw, pattern) => assert.throws(() => normalizeObservation(raw, { rules: RULES, now: NOW }), pattern);
  bad(obs('ust_30y', NOW, 5), /not a series/);
  bad(obs('ust_10y', '2026-12-11', 5), /not in the future/);
  bad(obs('ust_10y', '2026-02-30', 5), /date/);
  bad(obs('ust_10y', NOW, 492), /outside the plausible range 0 to 15/);
  bad(obs('ust_10y', NOW, '4.92'), /must be a number/);
  bad(obs('problem_bank_count', '2026-09-30', 39.5), /whole number/);
  bad(obs('sloos_cre_tightening_multifamily', '2026-10-01', 140), /outside the plausible range/);
  bad(obs('ust_10y', NOW, 4.92, { sourceUrl: 'http://example.test/x' }), /https/);
  bad(obs('cmbs_delinquency_lodging', '2026-11-30', 7.1), /publisher must be one of Trepp, CRED iQ, Moody's/);
  bad(obs('cmbs_delinquency_lodging', '2026-11-30', 7.1, { publisher: 'Invented Analytics' }), /publisher must be one of/);
  assert.equal(normalizeObservation(obs('cmbs_delinquency_lodging', '2026-11-30', 7.1, { publisher: 'trepp' }), { rules: RULES, now: NOW }).publisher, 'Trepp');
  assert.equal(normalizeObservation(obs('ust_10y', NOW, 4.92, { publisher: 'Someone Else' }), { rules: RULES, now: NOW }).publisher, 'U.S. Treasury', 'a public series carries its own publisher');

  const dir = makeDir();
  assert.throws(() => importMacroObservations({ dir, records: [obs('ust_10y', NOW, 4.92), obs('ust_10y', NOW, 492)], by: BY, now: NOW, series: RULES }), /Row 2.*Nothing was stored/);
  assert.equal(readJson(join(dir, MACRO_REL), null), null);
  assert.throws(() => importMacroObservations({ dir, records: [obs('ust_10y', NOW, 4.92)], by: '', now: NOW, series: RULES }), /--by/);
  assert.throws(() => importMacroObservations({ dir, records: [], by: BY, now: NOW, series: RULES }), /between 1 and/);
});

test('a newer import of the same date replaces the older one and is reported as a revision; history is kept', () => {
  const dir = makeDir();
  assert.deepEqual(importMacroObservations({ dir, records: [obs('problem_bank_count', '2026-06-30', 47), obs('problem_bank_count', '2026-09-30', 40)], by: BY, now: '2026-12-01', series: RULES }), { added: 2, updated: 0, unchanged: 0, revised: [], total: 2 });
  const second = importMacroObservations({ dir, records: [obs('problem_bank_count', '2026-09-30', 39)], by: 'Sam Example', now: NOW, series: RULES });
  assert.deepEqual([second.added, second.updated, second.revised], [0, 1, [{ seriesId: 'problem_bank_count', date: '2026-09-30', from: 40, to: 39 }]]);
  const rows = stored(dir);
  assert.deepEqual(rows.map((r) => [r.date, r.value, r.importedBy, r.via]), [['2026-06-30', 47, BY, 'hand'], ['2026-09-30', 39, 'Sam Example', 'hand']]);
  // An import dated before the stored one never overwrites it, and the same figure again changes nothing.
  assert.equal(importMacroObservations({ dir, records: [obs('problem_bank_count', '2026-09-30', 55)], by: BY, now: '2026-11-01', series: RULES }).unchanged, 1);
  assert.equal(importMacroObservations({ dir, records: [obs('problem_bank_count', '2026-09-30', 39)], by: BY, now: NOW, series: RULES }).unchanged, 1);
  assert.equal(stored(dir).find((r) => r.date === '2026-09-30').value, 39);
});

test('a typed sheet is read: percent signs, dollar signs and the publisher column', () => {
  const rows = parseMacroCsv(['Series,Date,Value,Source URL,Publisher', 'cmbs_delinquency_retail,2026-11-30,6.45%,https://example.test/report,CRED iQ', 'cre_maturities_usd_bn,2026-02-09,"$875",https://example.test/survey,Mortgage Bankers Association', 'ust_10y,2026-12-09,n/a,https://example.test/x,'].join('\n'));
  assert.deepEqual(rows.slice(0, 2).map((r) => [r.seriesId, r.date, r.value, r.publisher]), [['cmbs_delinquency_retail', '2026-11-30', 6.45, 'CRED iQ'], ['cre_maturities_usd_bn', '2026-02-09', 875, 'Mortgage Bankers Association']]);
  assert.throws(() => normalizeObservation(rows[2], { rules: RULES, now: NOW }), /must be a number/, 'unreadable text is refused, not read as zero');
});

// ---- The brief: changes, staleness, gaps, figures ------------------------------------------------------------------------------------------

test('change over 3 and 12 months is computed in code from stored observations, and is null with a reason when history is missing', () => {
  const dir = makeDir();
  importMacroObservations({ dir, records: [
    obs('ust_10y', '2026-12-09', 4.93), obs('ust_10y', '2026-09-10', 4.51), obs('ust_10y', '2025-12-08', 5.2),
    obs('ust_5y', '2026-12-09', 4.78), obs('ust_5y', '2026-07-01', 4.1),
  ], by: BY, now: NOW, series: RULES });
  const brief = buildMacroBrief({ dir, asOfDate: NOW, series: RULES });
  const ten = brief.series.find((s) => s.id === 'ust_10y');
  assert.deepEqual([ten.status, ten.latest.value, ten.ageDays], ['current', 4.93, 1]);
  assert.deepEqual([ten.change3.value, ten.change3.from.date, ten.change3.words], [0.42, '2026-09-10', 'up 0.42 points from three months earlier']);
  assert.deepEqual([ten.change12.value, ten.change12.from.date, ten.change12.words], [-0.27, '2025-12-08', 'down 0.27 points from a year earlier']);
  const five = brief.series.find((s) => s.id === 'ust_5y');
  assert.equal(five.change3.value, null, 'an observation five months back is not a three-month anchor');
  assert.match(five.change3.reason, /within 7 days of 2026-09-09/);
  assert.equal(five.change12.value, null);
  assert.equal(point(brief, 'macro_ust_10y').text, 'The 10-year Treasury is 4.93% (U.S. Treasury, December 9, 2026), down 0.27 points from a year earlier.');
  assert.equal(point(brief, 'macro_ust_5y').text, 'The 5-year Treasury is 4.78% (U.S. Treasury, December 9, 2026).', 'with no history the clause is left out, never guessed');
  assert.equal(point(brief, 'macro_ust_10y').observations.length, 2, 'the point names the latest observation and the one it is compared with');
});

test('a stale or missing series is listed in gaps and never spoken; an observation after the as-of date is not used', () => {
  const dir = makeDir();
  importMacroObservations({ dir, records: [
    obs('ust_10y', '2026-11-20', 4.8), obs('ust_5y', '2026-12-09', 4.78),
    obs('problem_bank_count', '2026-03-31', 54), obs('cmbs_delinquency_overall', '2026-11-30', 7.3, { publisher: 'Trepp' }),
  ], by: BY, now: NOW, series: RULES });
  const brief = buildMacroBrief({ dir, asOfDate: NOW, series: RULES });
  const status = Object.fromEntries(brief.series.map((s) => [s.id, s.status]));
  assert.deepEqual([status.ust_10y, status.ust_5y, status.problem_bank_count, status.sofr, status.cmbs_delinquency_overall], ['stale', 'current', 'stale', 'missing', 'current']);
  assert.ok(!point(brief, 'macro_ust_10y') && !point(brief, 'macro_problem_bank_count') && !point(brief, 'macro_sofr'));
  assert.ok(!/4\.80%|\b54\b/.test(JSON.stringify(brief.talkingPoints)), 'a stale figure appears in no talking point');
  const gaps = brief.gaps.join('\n');
  assert.match(gaps, /10-year Treasury yield is 20 days old \(dated 2026-11-20; the limit is 10 days\), so it is left out\. Run outbound macro sync/);
  assert.match(gaps, /No SOFR on file\. Run outbound macro sync/);
  assert.match(gaps, /No CMBS delinquency rate, all property types|Banks on the FDIC Problem Bank List is 254 days old/);
  assert.match(gaps, /No Net share of banks tightening standards on construction.*automatic route is switched off/);
  assert.match(gaps, /No Share of outstanding commercial and multifamily mortgage balances.*Read the current release from Mortgage Bankers Association.*Never copy it by software/);
  assert.equal(point(brief, 'macro_cmbs_delinquency_overall').use, 'internal_only');
  assert.match(renderMacroBrief(brief), /STALE, 20 days old/);
  // As of an earlier date the December figure does not exist yet.
  const earlier = buildMacroBrief({ dir, asOfDate: '2026-11-25', series: RULES });
  assert.equal(earlier.series.find((s) => s.id === 'ust_5y').status, 'missing');
  assert.equal(earlier.series.find((s) => s.id === 'ust_10y').status, 'current');
  assert.throws(() => buildMacroBrief({ dir, asOfDate: '2026-13-01', series: RULES }), /asOfDate/);
  assert.throws(() => buildMacroBrief({ dir, asOfDate: NOW, sector: 'office', series: RULES }), /Unknown sector/);
});

test('every figure in a talking point is a stored value shown by the stated rounding rule, with its source and date', () => {
  const dir = makeDir();
  const records = [
    obs('sofr', '2026-12-09', 3.91), obs('sofr', '2025-12-09', 4.555),
    obs('ust_2y', '2026-12-09', 4.78), obs('ust_5y', '2026-12-09', 4.78), obs('ust_10y', '2026-12-09', 4.925), obs('ust_10y', '2025-12-09', 4.5),
    obs('curve_10y_2y', '2026-12-09', -0.145), obs('curve_10y_2y', '2025-12-09', -0.145),
    obs('bank_cre_noncurrent_rate', '2026-09-30', 1.1894), obs('bank_cre_noncurrent_rate', '2025-09-30', 1.2012),
    obs('bank_nonfarm_nonres_noncurrent_rate', '2026-09-30', 1.1478), obs('bank_cre_delinquency_rate', '2026-09-30', 1.48),
    obs('bank_cre_concentration', '2026-09-30', 105.62), obs('sloos_cre_tightening_nonfarm_nonres', '2026-10-01', 8.8), obs('sloos_cre_tightening_construction', '2026-10-01', -3.25),
    obs('problem_bank_count', '2026-09-30', 1039), obs('problem_bank_count', '2025-09-30', 1047),
    obs('cmbs_delinquency_overall', '2026-11-30', 7.3, { publisher: 'Trepp' }), obs('cmbs_delinquency_lodging', '2026-11-30', 6.02, { publisher: 'Trepp' }),
    obs('cmbs_special_servicing_overall', '2026-11-30', 10.4, { publisher: "Moody's" }), obs('cmbs_special_servicing_lodging', '2026-11-30', 9.75, { publisher: 'CRED iQ' }),
    obs('cre_maturities_share', '2026-02-09', 17, { publisher: 'Mortgage Bankers Association' }), obs('cre_maturities_usd_bn', '2026-02-09', 875, { publisher: 'Mortgage Bankers Association' }),
  ];
  importMacroObservations({ dir, records, by: BY, now: NOW, series: RULES });
  const brief = buildMacroBrief({ dir, asOfDate: NOW, sector: 'hospitality', series: RULES });
  assert.ok(brief.talkingPoints.length >= 18 && brief.gaps.length === 0, brief.gaps.join('\n'));
  const byKey = new Map(stored(dir).map((r) => [`${r.seriesId}|${r.date}`, r]));
  for (const p of brief.talkingPoints) {
    assert.ok(p.observations.length >= 1, `${p.id} is tied to its observations`);
    const allowed = new Set();
    for (const o of p.observations) {
      const row = byKey.get(`${o.seriesId}|${o.date}`);
      assert.ok(row && row.value === o.value && row.sourceUrl === o.sourceUrl, `${p.id} cites a stored observation unchanged`);
      const def = seriesDef(RULES, o.seriesId);
      allowed.add(formatMacroValue(def, row.value)).add(formatMacroValue(def, Math.abs(row.value))).add(longDate(row.date));
      assert.ok(p.text.includes(row.publisher), `${p.id} names its source`);
      for (const other of p.observations.filter((x) => x.seriesId === o.seriesId && x.date < o.date)) {
        const delta = Math.abs(roundTo(decimalDifference(row.value, other.value), def.decimals));
        allowed.add(def.unit === 'count' ? delta.toLocaleString('en-US') : `${delta.toFixed(def.decimals)} points`);
      }
    }
    assert.ok(p.figures.length && p.figures.every((f) => allowed.has(f)), `${p.id}: ${p.figures.join(' | ')} not all in ${[...allowed].join(' | ')}`);
    const rest = [...p.figures].sort((a, b) => b.length - a.length).reduce((text, f) => text.split(f).join(''), p.text).replace(/\b\d+-year\b/g, '');
    assert.ok(!/\d/.test(rest), `${p.id} states a number that is not one of its figures: "${rest}"`);
    assert.ok(['outreach_safe', 'internal_only'].includes(p.use));
  }
  assert.equal(point(brief, 'macro_ust_10y').text, 'The 10-year Treasury is 4.93% (U.S. Treasury, December 9, 2026), up 0.43 points from a year earlier.', '4.925 shows as 4.93; the change is rounded after subtracting');
  assert.equal(point(brief, 'macro_sofr').text, 'SOFR is 3.91% (Federal Reserve Bank of New York, December 9, 2026), down 0.65 points from a year earlier.');
  assert.equal(point(brief, 'macro_curve_10y_2y').text, 'The 10-year Treasury yields 0.15 points below the 2-year (U.S. Treasury, December 9, 2026), unchanged from a year earlier.');
  assert.equal(point(brief, 'macro_problem_bank_count').text, 'The FDIC had 1,039 banks on its problem list at September 30, 2026 (FDIC), down 8 from a year earlier.');
  assert.match(point(brief, 'macro_sloos_cre_tightening_construction').text, /A net 3\.3% of banks told the Federal Reserve they eased standards/);
  assert.match(point(brief, 'macro_cre_maturities_usd_bn').text, /at \$875 billion \(February 9, 2026\)/);
  assert.equal(brief.rounding, RULES.rounding.statement);
});

test('the sector lens comes from the rules: a hotel, an apartment and a retail note read the same numbers differently', () => {
  const dir = makeDir();
  importMacroObservations({ dir, records: [
    obs('sofr', '2026-12-09', 3.91), obs('ust_5y', '2026-12-09', 4.78), obs('ust_10y', '2026-12-09', 4.92),
    obs('bank_nonfarm_nonres_noncurrent_rate', '2026-09-30', 1.15), obs('bank_nonfarm_nonres_noncurrent_rate', '2025-09-30', 1.32),
    obs('bank_multifamily_noncurrent_rate', '2026-09-30', 1.44), obs('bank_multifamily_noncurrent_rate', '2025-09-30', 1.09),
  ], by: BY, now: NOW, series: RULES });
  const lens = (sector, rules = RULES) => buildMacroBrief({ dir, asOfDate: NOW, sector, series: rules }).talkingPoints.filter((p) => p.kind === 'lens');
  const hotel = lens('hospitality');
  assert.deepEqual(hotel.map((p) => p.id), ['lens_hotel_floating_rate_carry', 'lens_hotel_bank_book_not_rising'], 'the falling-stress wording fires, the rising one does not, and the CMBS rule waits for its figures');
  assert.equal(hotel[0].use, 'internal_only');
  assert.match(hotel[1].text, /was 1\.15% noncurrent at September 30, 2026 \(FDIC\), down 0\.17 points from a year earlier\. Do not lead with a rising-stress story/);
  const apartments = lens('multifamily');
  assert.deepEqual(apartments.map((p) => [p.id, p.use]), [['lens_apartment_refinance_gap', 'outreach_safe'], ['lens_apartment_bank_book_rising', 'outreach_safe']]);
  assert.match(apartments[0].text, /5-year Treasury at 4\.78% and the 10-year at 4\.92% \(U\.S\. Treasury, December 9, 2026\)/);
  assert.deepEqual(lens('retail').map((p) => p.id), ['lens_retail_cap_rate_spread', 'lens_retail_bank_book']);
  assert.deepEqual(lens(null), [], 'with no sector, and no figures for the all-sector rules, there is no lens');

  // The words and the test are rules, not code: change the rule and the brief changes.
  const edited = structuredClone(RULES);
  edited.sectorLens.hospitality = [{ id: 'invented', use: 'outreach_safe', uses: ['sofr', 'ust_10y'], when: { series: 'sofr', field: 'value', op: 'lt', threshold: 4 }, text: 'Invented reading: SOFR {sofr.value}, 10-year {ust_10y.value} ({ust_10y.source}, {ust_10y.date}).' }];
  const [custom] = lens('hospitality', validateMacroSeries(edited));
  assert.equal(custom.text, 'Invented reading: SOFR 3.91%, 10-year 4.92% (U.S. Treasury, December 9, 2026).');
  assert.equal(custom.use, 'internal_only', 'a message-safe rule is downgraded when one of its figures (SOFR) is internal only');
  edited.sectorLens.hospitality[0].when.threshold = 3;
  assert.deepEqual(lens('hospitality', edited), [], 'a rule whose test fails says nothing');
});

// ---- The sync -------------------------------------------------------------------------------------------------------------------------

test('each real endpoint format is parsed: Treasury XML, New York Fed JSON, FDIC aggregate JSON, the Fed table, FRED JSON', () => {
  const t = parseTreasuryYieldXml(TREASURY[2026]);
  assert.deepEqual(t.map((r) => r.date), ['2026-09-08', '2026-09-09', '2026-12-08', '2026-12-09']);
  assert.deepEqual(t[3].fields, { BC_1MONTH: 4.3, BC_2YEAR: 4.78, BC_5YEAR: 4.78, BC_10YEAR: 4.92, BC_30YEARDISPLAY: 5.41 });
  assert.ok(!('BC_2YEAR' in t[2].fields), 'a null property is absent, not zero');
  assert.deepEqual(parseTreasuryYieldXml(treasuryFeed([])), [], 'a year with no business day yet is an empty feed');
  assert.throws(() => parseTreasuryYieldXml('<html>Service Unavailable</html>'), /not in the documented form/);

  assert.deepEqual(parseNyFedSofr(JSON.parse(NYFED))[0], { date: '2026-12-09', value: 3.91 });
  assert.throws(() => parseNyFedSofr({ refRates: [{ effectiveDate: '2026-12-09', type: 'SOFR', percentRate: '3.91' }] }), /lacks effectiveDate or percentRate/);
  assert.throws(() => parseNyFedSofr({ rates: [] }), /no refRates/);

  const f = parseFdicAggregate(JSON.parse(FDIC), ['NCREMULT', 'LNREMULT'], { minCountShare: 0.9 });
  assert.deepEqual(f.quarters.map((q) => [q.date, q.count, q.sums.NCREMULT]), [['2025-09-30', 4452, 8_000_000], ['2026-06-30', 4314, 8_800_000], ['2026-09-30', 4284, 10_000_000]]);
  assert.deepEqual(f.partial, ['2026-12-31'], 'a quarter with a fraction of the banks is still being filed and is left out');
  assert.throws(() => parseFdicAggregate(JSON.parse(FDIC), ['NCREMULT', 'INVENTED'], {}), /lacks INVENTED/, 'the API drops an unknown field silently; the parser does not');

  assert.deepEqual(parseFedDelinquencyHtml(FED, 'RECI'), [{ date: '2026-09-30', value: 1.48 }, { date: '2026-06-30', value: 1.52 }, { date: '2025-09-30', value: 1.57 }, { date: '2024-06-30', value: 1.42 }]);
  assert.throws(() => parseFedDelinquencyHtml(FED.replace('id="RECI"', 'id="RECX"'), 'RECI'), /no "RECI"/);

  assert.deepEqual(parseFredObservations(JSON.parse(FRED)), [{ date: '2026-10-01', value: 8.8 }, { date: '2026-01-01', value: -3.2 }], 'a missing value (".") is skipped');
  assert.throws(() => parseFredObservations({ error_code: 400, error_message: 'Bad Request.' }), /no observations/);
});

test('a sync reads the confirmed endpoints politely, computes the derived series and stores them through the same checks', async () => {
  const dir = makeDir();
  const fetchImpl = fakeFetch(ROUTES());
  const out = await sync(dir, { fetchImpl });
  assert.equal(out.outcome, 'partial', 'FRED is switched off, so its series are refused; the rest are stored');
  const ok = Object.entries(out.series).filter(([, r]) => r.outcome === 'ok').map(([id]) => id).sort();
  assert.deepEqual(ok, ['bank_cre_concentration', 'bank_cre_delinquency_rate', 'bank_cre_noncurrent_rate', 'bank_multifamily_noncurrent_rate', 'bank_nonfarm_nonres_noncurrent_rate', 'curve_10y_2y', 'sofr', 'ust_10y', 'ust_2y', 'ust_5y']);
  assert.deepEqual(out.series.ust_10y.latest, { date: '2026-12-09', value: 4.92 });
  assert.deepEqual(out.series.curve_10y_2y.latest, { date: '2026-12-09', value: 0.14 }, 'the spread is computed in code, only on days with both yields');
  assert.deepEqual([out.series.ust_10y.observations, out.series.curve_10y_2y.observations], [5, 4], 'the day with no 2-year yield has no spread');
  assert.deepEqual(out.series.bank_cre_noncurrent_rate.latest, { date: '2026-09-30', value: 1.875 }, '(5 + 10 + 15) / (400 + 400 + 800), as a percent; the half-filed December quarter is not used');
  assert.deepEqual(out.series.bank_cre_concentration.latest, { date: '2026-09-30', value: 130 });
  assert.equal(out.series.sloos_cre_tightening_multifamily.outcome, 'refused');
  assert.match(out.series.sloos_cre_tightening_multifamily.error, /FRED is switched off.*Nothing was requested/);
  assert.equal(out.series.problem_bank_count.outcome, 'hand_import');
  assert.equal(out.series.cmbs_delinquency_lodging.outcome, 'hand_import');

  const hosts = fetchImpl.calls.map((c) => new URL(c.url).host);
  assert.ok(!hosts.includes('api.stlouisfed.org'), 'no request went to FRED');
  assert.ok(hosts.every((h) => ['home.treasury.gov', 'markets.newyorkfed.org', 'api.fdic.gov', 'www.federalreserve.gov'].includes(h)));
  assert.equal(fetchImpl.calls.filter((c) => c.url.endsWith('/robots.txt')).length, 4, 'robots.txt is read once per host');
  assert.ok(fetchImpl.calls.every((c) => c.userAgent === UA));
  assert.equal(out.requests, fetchImpl.calls.length);
  assert.match(fetchImpl.calls.find((c) => c.url.includes('/pages/xml')).url, /\?data=daily_treasury_yield_curve&field_tdr_date_value=2025$/);

  const rows = stored(dir);
  assert.ok(rows.every((r) => r.via === 'fetch' && r.importedBy === 'sync' && r.sourceUrl.startsWith('https://')));
  assert.deepEqual(rows.filter((r) => r.seriesId === 'ust_10y').map((r) => r.date), ['2025-12-09', '2026-09-09', '2026-12-08', '2026-12-09'], 'old daily figures are thinned to the last of each week');
  const brief = buildMacroBrief({ dir, asOfDate: NOW, sector: 'multifamily', series: RULES });
  assert.equal(point(brief, 'macro_ust_10y').text, 'The 10-year Treasury is 4.92% (U.S. Treasury, December 9, 2026), up 0.42 points from a year earlier.');
  assert.equal(point(brief, 'macro_bank_cre_delinquency_rate').text, "Commercial banks' delinquency rate on commercial real estate loans was 1.48% for the quarter ending September 30, 2026 (Federal Reserve), down 0.09 points from a year earlier.");
  // A second run with nothing new stores nothing.
  const again = await sync(dir, { fetchImpl: fakeFetch(ROUTES()) });
  assert.deepEqual([again.stored.added, again.stored.updated], [0, 0]);
});

test('one adapter failing is reported under its own series and does not stop the others', async () => {
  const dir = makeDir();
  const fetchImpl = fakeFetch({ ...ROUTES(), '/pages/xml': res('Service Unavailable', 503), '/delallsa.htm': res('<html><body>moved</body></html>') });
  const out = await sync(dir, { fetchImpl, only: ['ust_10y', 'curve_10y_2y', 'sofr', 'bank_cre_delinquency_rate', 'bank_cre_noncurrent_rate'] });
  assert.equal(out.outcome, 'partial');
  assert.deepEqual(Object.fromEntries(Object.entries(out.series).map(([id, r]) => [id, r.outcome])), { ust_10y: 'failed', curve_10y_2y: 'failed', sofr: 'ok', bank_cre_delinquency_rate: 'failed', bank_cre_noncurrent_rate: 'ok' });
  assert.match(out.series.ust_10y.error, /HTTP 503 from https:\/\/home\.treasury\.gov/);
  assert.match(out.series.bank_cre_delinquency_rate.error, /no "RECI" \(commercial real estate\) column/);
  assert.equal(out.errors.length, 3);
  assert.deepEqual([...new Set(stored(dir).map((r) => r.seriesId))].sort(), ['bank_cre_noncurrent_rate', 'sofr']);
  const brief = buildMacroBrief({ dir, asOfDate: NOW, series: RULES });
  assert.match(brief.gaps.join('\n'), /No 10-year Treasury yield on file/, 'the failed series is a gap, not a silent hole');
  const log = readFileSync(join(dir, 'sources', 'runs.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(log.map((l) => [l.source, l.outcome]), [['macro.treasury', 'failed'], ['macro.nyfed', 'ok'], ['macro.fdic', 'ok'], ['macro.fed_chargeoff', 'failed']]);
});

test('a figure outside its bounds fails that series only, and nothing of it is stored', async () => {
  const dir = makeDir();
  const wild = JSON.stringify({ refRates: [sofrRow('2026-12-09', 391)] });
  const out = await sync(dir, { fetchImpl: fakeFetch({ ...ROUTES(), '/sofr/search.json': res(wild) }), only: ['sofr', 'ust_5y'] });
  assert.equal(out.series.sofr.outcome, 'failed');
  assert.match(out.series.sofr.error, /outside the plausible range.*Nothing was stored for this series/);
  assert.equal(out.series.ust_5y.outcome, 'ok');
  assert.ok(stored(dir).every((r) => r.seriesId === 'ust_5y'));
});

test('a proprietary series refuses the fetch path, and a hand-only series is not fetched', async () => {
  const dir = makeDir();
  const fetchImpl = fakeFetch(ROUTES());
  const out = await sync(dir, { fetchImpl, only: ['cmbs_delinquency_lodging', 'cre_maturities_share', 'problem_bank_count'] });
  assert.equal(fetchImpl.calls.length, 0, 'not one request');
  assert.equal(out.outcome, 'failed');
  assert.equal(out.series.cmbs_delinquency_lodging.outcome, 'refused');
  assert.match(out.series.cmbs_delinquency_lodging.error, /proprietary \(Trepp, CRED iQ, Moody's\): it is never fetched or scraped/);
  assert.equal(out.series.cre_maturities_share.outcome, 'refused');
  assert.equal(out.series.problem_bank_count.outcome, 'hand_import');
  assert.equal(readJson(join(dir, MACRO_REL), null), null);
  assert.throws(() => normalizeObservation(obs('cmbs_delinquency_lodging', '2026-11-30', 7.1, { publisher: 'Trepp' }), { rules: RULES, now: NOW, via: 'fetch' }), /never fetched/);
  await assert.rejects(sync(dir, { fetchImpl, only: ['ust_30y'] }), /Unknown series: ust_30y/);
});

test('the sync refuses before any request while the User-Agent is a placeholder, and obeys robots.txt', async () => {
  const dir = makeDir();
  const fetchImpl = fakeFetch(ROUTES());
  const out = await sync(dir, { fetchImpl, userAgent: null, only: ['sofr'] });
  assert.match(RULES.http.userAgent, /\[CONFIRM/);
  assert.equal(fetchImpl.calls.length, 0);
  assert.deepEqual([out.outcome, out.series.sofr.outcome], ['failed', 'refused']);
  assert.match(out.series.sofr.error, /userAgent is a placeholder/);

  const barred = fakeFetch({ ...ROUTES(), 'markets.newyorkfed.org/robots.txt': res('User-agent: *\nDisallow: /api/\n') });
  const second = await sync(dir, { fetchImpl: barred, only: ['sofr'] });
  assert.match(second.series.sofr.error, /robots\.txt on markets\.newyorkfed\.org disallows \/api\/rates\/secured\/sofr\/search\.json; nothing was read/);
  assert.equal(barred.calls.length, 1, 'only robots.txt was read');
});

test('FRED runs only when switched on with a key from the environment, and the key is never stored or reported', async () => {
  const KEY = 'abcdefabcdefabcdefabcdefabcdef12';
  const on = structuredClone(RULES);
  on.sources.fred.enabled = true;
  const sloos = ['sloos_cre_tightening_nonfarm_nonres', 'sloos_cre_tightening_multifamily'];

  const noKey = fakeFetch(ROUTES());
  const refused = await sync(makeDir(), { series: on, fetchImpl: noKey, only: sloos, env: { FRED_API_KEY: 'not-a-key' } });
  assert.equal(noKey.calls.length, 0);
  assert.match(refused.series[sloos[0]].error, /No usable FRED key is set \(FRED_API_KEY/);

  const dir = makeDir();
  const fetchImpl = fakeFetch({ ...ROUTES(), '/fred/series/observations': (u) => (u.searchParams.get('series_id') === 'SUBLPDRCSM' ? res(`denied for api_key=${KEY}`, 403) : res(FRED)) });
  const out = await sync(dir, { series: on, fetchImpl, only: sloos, env: { FRED_API_KEY: KEY } });
  assert.deepEqual(sloos.map((id) => out.series[id].outcome), ['ok', 'failed'], 'one FRED series failing does not stop the next');
  assert.deepEqual(out.series[sloos[0]].latest, { date: '2026-10-01', value: 8.8 });
  assert.ok(fetchImpl.calls.some((c) => c.url.includes(`api_key=${KEY}`)), 'the key rides on the request');
  const everything = JSON.stringify(out) + readFileSync(join(dir, MACRO_REL), 'utf8') + readFileSync(join(dir, 'sources', 'runs.jsonl'), 'utf8');
  assert.ok(!everything.includes(KEY), 'and nowhere else: not in the report, the store or the run log');
  assert.equal(stored(dir)[0].sourceUrl, 'https://www.federalreserve.gov/data/sloos.htm');
});

// ---- Composition ----------------------------------------------------------------------------------------------------------------------

test('one market view runs macro, metro, submarket, keeps every use flag and gap, and carries the method tag', () => {
  const dir = makeDir();
  const metros = loadJson('metros.json').metros;
  const methods = loadJson('methods.json');
  const cbsa = metros.find((m) => m.label === 'Phoenix').cbsa;
  const listing = (n, askingPrice) => ({ sector: 'hospitality', metro: 'Phoenix', submarket: 'North Phoenix', source: 'crexi', url: `https://www.crexi.com/properties/${n}/invented`, status: 'active', seenOn: '2026-12-01', askingPrice, size: 100, priceReduced: false });
  importListingComps({ dir, records: [listing(1, 10_000_000), listing(2, 10_050_000), listing(3, 10_330_600)], by: BY, metros, now: NOW });
  importMacroObservations({ dir, records: [obs('ust_10y', '2026-12-09', 4.92), obs('sofr', '2026-12-09', 3.91), obs('cmbs_delinquency_lodging', '2026-11-30', 6.02, { publisher: 'Trepp' })], by: BY, now: NOW, series: RULES });
  const macroBrief = buildMacroBrief({ dir, asOfDate: NOW, sector: 'hospitality', series: RULES, methods });
  assert.deepEqual(macroBrief.method, { element: 'market_brief', version: methods.elements.market_brief.champion });
  assert.ok(!('method' in buildMacroBrief({ dir, asOfDate: NOW, sector: 'hospitality', series: RULES })), 'untagged when no methods are passed');
  const submarketBrief = buildSubmarketBrief({ dir, sector: 'hospitality', metro: 'Phoenix', submarket: 'North Phoenix', asOfDate: NOW, metros });
  const marketPack = { kind: 'market-pack', quarter: '2026-09-30',
    fdic: { cells: { [cbsa]: { nonfarmNonresidential: { banks: 12, noncurrentRatio: 0.0123, noncurrentChangeYoY: 0.002 }, multifamily: { banks: 12, noncurrentRatio: 0.5 } } } },
    cmbs: { asOf: '2026-11-30', inSpecialServicing: { [cbsa]: { hospitality: { suppressed: true, reasons: ['fewer than 10 loans'] } } } } };

  const view = composeMarketView({ macroBrief, submarketBrief, marketPack });
  assert.deepEqual(view.levels.map((l) => [l.level, l.title]), [['macro', 'National'], ['metro', 'Phoenix'], ['submarket', 'North Phoenix']]);
  assert.deepEqual(view.method, macroBrief.method);
  assert.equal(view.talkingPoints.length, macroBrief.talkingPoints.length + submarketBrief.talkingPoints.length + 1);
  for (const p of [...macroBrief.talkingPoints, ...submarketBrief.talkingPoints]) assert.equal(view.talkingPoints.find((v) => v.id === p.id).use, p.use, `${p.id} keeps its use flag`);
  assert.deepEqual(view.outreachSafe.map((p) => [p.level, p.id]), [['macro', 'macro_ust_10y'], ['submarket', 'asking_basis']]);
  const metro = view.levels[1];
  assert.deepEqual(metro.points.map((p) => [p.id, p.use]), [['pack_bank_noncurrent_nonfarmNonresidential', 'internal_only']], 'only the Call Report category that can hold hotel loans, and never the multifamily one');
  assert.match(metro.points[0].text, /Banks with deposits in Phoenix carry 1\.23% of their commercial property loans as noncurrent \(quarter ending 2026-09-30, 12 banks, up 0\.20 points from a year earlier\)/);
  assert.match(metro.notes.join(' '), /CMBS loans in special servicing: not shown/, 'a suppressed cell stays unsaid');
  const gapText = view.gaps.map((g) => `${g.level}: ${g.text}`).join('\n');
  for (const g of macroBrief.gaps) assert.ok(gapText.includes(`macro: ${g}`));
  for (const g of submarketBrief.gaps) assert.ok(gapText.includes(`submarket: ${g}`));
  assert.ok(macroBrief.gaps.length > 0 && submarketBrief.gaps.length > 0);
  assert.deepEqual(view.caveats, [macroBrief.caveat, submarketBrief.caveat]);

  const full = renderMarketView(view);
  assert.match(full, /\nNational\n(?: {2}\[.*\n)*? {2}\[OK in a message\] The 10-year Treasury is 4\.92%/);
  assert.match(full, /\nMetro: Phoenix\n {2}\[call prep only\] Banks with deposits in Phoenix/);
  assert.match(full, /\nSubmarket: North Phoenix\n {2}\[OK in a message\] The 3 hotel listings we track in North Phoenix/);
  assert.match(full, /- \[macro\] No /);
  const safe = renderMarketView(view, { use: 'outreach_safe' });
  assert.match(safe, /\[OK in a message\] The 10-year Treasury/);
  for (const internal of view.talkingPoints.filter((p) => p.use === 'internal_only')) assert.ok(!safe.includes(internal.text), `the message-safe rendering holds an internal-only line: ${internal.id}`);
  assert.ok(!safe.includes('[call prep only]'));

  // With no submarket named, the brief's points and gaps sit at the metro level; an old pack is a gap, not a figure.
  const metroOnly = composeMarketView({ macroBrief, submarketBrief: buildSubmarketBrief({ dir, sector: 'hospitality', metro: 'Phoenix', asOfDate: NOW, metros }), marketPack: { ...marketPack, quarter: '2025-12-31' }, methods });
  assert.ok(metroOnly.levels[1].points.some((p) => p.id === 'asking_basis') && metroOnly.levels[2].points.length === 0);
  assert.match(metroOnly.gaps.find((g) => g.level === 'metro').text, /market data pack is for the quarter ending 2025-12-31/);
  assert.equal(metroOnly.method.element, 'market_brief');

  assert.throws(() => composeMarketView({ macroBrief: buildMacroBrief({ dir, asOfDate: NOW, sector: 'retail', series: RULES }), submarketBrief }), /same sector/);
  assert.throws(() => composeMarketView({ macroBrief: buildMacroBrief({ dir, asOfDate: '2026-12-09', sector: 'hospitality', series: RULES }), submarketBrief }), /same date/);
  assert.throws(() => composeMarketView({ macroBrief: submarketBrief, submarketBrief }), /buildMacroBrief/);
});

// ---- No network outside the injected fetch -----------------------------------------------------------------------------------------------

test('nothing reaches the network except through the injected fetch, and the brief modules have no network code at all', () => {
  const read = (rel) => readFileSync(join(REPO, rel), 'utf8');
  const direct = /\bfetch\s*\(|node:https?|node:net|node:child_process|playwright|puppeteer|XMLHttpRequest|WebSocket/;
  for (const rel of ['src/macro.mjs', 'src/macro-rules.mjs', 'src/sources/macro.mjs']) assert.ok(!direct.test(read(rel)), `${rel} calls the network directly`);
  for (const rel of ['src/macro.mjs', 'src/macro-rules.mjs']) assert.ok(!/http\.mjs|fetchImpl|globalThis\.fetch/.test(read(rel).replace(/^export \{[^}]*\} from '\.\/sources\/macro\.mjs';$/m, '')), `${rel} has network code`);
  assert.ok(!/trepp|crediq|cred-iq|moodys|mba\.org/i.test(read('src/sources/macro.mjs').replace(/^\/\/.*$/gm, '')), 'no adapter names a proprietary publisher');
});
