import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { REPO, makeDir, put } from './kit.mjs';
import { loadRules } from '../src/rules.mjs';
import { resolveOwnershipChain, validateHandoffPacket } from '../src/sourcing.mjs';
import { buildMorningDesk, screenBasis60s } from '../src/sourcer-desk.mjs';
import {
  SYNC_SOURCES, runSourcingSync, parseCsvRows, ingestLoanTapeCsv, renderSyncReport, renderTapeIngestReport,
} from '../src/sourcing-sync.mjs';

const now = new Date('2026-12-10T14:00:00Z');
const asOfDate = '2026-12-10';
const sources = ['fdic', 'score', 'edgar', 'enforcement', 'occorders', 'mergerapps', 'fdicsales', 'sba504', 'notices', 'sales'];

function privateDir(t) {
  const dir = makeDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const snapshot = (dir, name) => JSON.parse(readFileSync(join(dir, 'sourcing', name), 'utf8'));

test('sync runs selected adapters in canonical order, isolates thrown and returned failures, and writes counts-only summary plus private snapshots', async (t) => {
  const dir = join(privateDir(t), 'new-private-data');
  const calls = [];
  const rules = { test: true };
  const runners = {
    fdic: async (ctx) => {
      calls.push('fdic');
      assert.equal(ctx.dir, dir);
      assert.equal(ctx.rules, rules);
      assert.equal(ctx.now, now);
      assert.equal(ctx.asOfDate, asOfDate);
      assert.ok(existsSync(dir));
      return { outcome: 'ok', banks: 2, notes: ['Fictional secret borrower'] };
    },
    score: () => { calls.push('score'); throw new Error('Fictional secret borrower scoring unavailable'); },
    edgar: (ctx) => {
      calls.push('edgar');
      // Invented records written outside the repository, using the actual reader's shape.
      put(ctx.dir, 'sources/edgar/loans.json', {
        loans: [{
          key: 'fictional-loan', propertyName: 'Fictional secret property', sectors: ['hospitality'], metros: ['12420'],
          balance: 7000000, keys: 100, maturity: '2026-12-31', specialServicer: 'Fictional secret servicer',
          trust: 'Fictional trust', cik: '0000000123', period: '2026-11-30', signals: [{ type: 'special_servicing' }],
        }],
      });
      return { outcome: 'ok', loansKept: 1, summary: { 'Fictional secret property': 123, property: 'Fictional secret property' } };
    },
    enforcement: () => { calls.push('enforcement'); return { outcome: 'failed', errors: ['Fictional secret property'] }; },
    occorders: () => { calls.push('occorders'); return { outcome: 'suspect', rowsRead: 0 }; },
    mergerapps: () => { calls.push('mergerapps'); return { outcome: 'ok', applications: 4 }; },
    fdicsales: () => { calls.push('fdicsales'); return { status: 'skipped', reason: 'Fictional secret borrower' }; },
    sba504: () => { calls.push('sba504'); return { outcome: 'ok', items: [{ borrower: 'Fictional secret borrower' }] }; },
    // notices intentionally unconfigured; there must be no fallback to a network adapter.
    sales: () => { calls.push('sales'); return { outcome: 'ok', counts: { events: 3 }, events: [{ seller: 'Fictional secret property' }] }; },
  };
  const report = await runSourcingSync({ dir, rules, only: [...sources].reverse(), runners, now });
  assert.deepEqual(SYNC_SOURCES, sources);
  assert.deepEqual(calls, sources.filter((id) => id !== 'notices'));
  assert.deepEqual(report.plannedSteps, sources);
  assert.deepEqual(report.steps.map((s) => s.id), sources);
  assert.deepEqual(report.steps.map((s) => s.status), ['ok', 'failed', 'ok', 'failed', 'failed', 'ok', 'skipped', 'ok', 'skipped', 'ok']);
  assert.deepEqual(report.counts, { total: 10, ok: 5, failed: 3, skipped: 2 });
  for (const s of report.steps) {
    assert.ok(Number.isFinite(s.durationMs) && s.durationMs >= 0);
    assert.equal(s.status === 'ok', s.error === null);
  }
  assert.deepEqual(report.steps[0].summary, { banks: 2 });
  assert.deepEqual(report.steps[2].summary, { loansKept: 1 });
  assert.deepEqual(report.steps[7].summary, { items: 1 });
  assert.deepEqual(report.steps[9].summary, { events: 3 });
  assert.equal(report.asOfDate, asOfDate);
  assert.equal(report.deskCounts.totalLeads, 1);
  assert.equal(report.shadowCounts.totalFirms, 1);
  assert.deepEqual(snapshot(dir, 'last-sync.json'), report);
  const desk = snapshot(dir, 'latest-desk.json');
  const shadow = snapshot(dir, 'latest-shadow.json');
  assert.equal(desk.asOfDate, asOfDate);
  assert.equal(shadow.asOfDate, asOfDate);
  assert.deepEqual(desk.counts, report.deskCounts);
  assert.equal(desk.buckets.actToday[0].label, 'Fictional secret property');
  assert.equal(shadow.firms[0].firmName, 'Fictional secret servicer');
  const rendered = renderSyncReport(report);
  assert.match(rendered, /Failed: 3/);
  assert.match(rendered, /score: failed/);
  assert.match(rendered, /Desk: 1 leads/);
  assert.doesNotMatch(JSON.stringify(report) + rendered, /Fictional|fictional-loan/);
});

test('dry run plans a deduplicated subset in order without invoking runners or creating directories or overwriting snapshots', async (t) => {
  const parent = privateDir(t);
  const dir = join(parent, 'not-created');
  let calls = 0;
  const runners = Object.fromEntries(sources.map((id) => [id, () => { calls++; throw new Error('not expected'); }]));
  const report = await runSourcingSync({ dir, only: 'sales, fdic, FDIC', dryRun: true, now, runners });
  assert.deepEqual(report.plannedSteps, ['fdic', 'sales']);
  assert.deepEqual(report.steps.map((s) => s.status), ['skipped', 'skipped']);
  assert.equal(report.dryRun, true);
  assert.equal(report.deskCounts, null);
  assert.equal(report.shadowCounts, null);
  assert.equal(calls, 0);
  assert.equal(existsSync(dir), false);
  assert.match(renderSyncReport(report), /dry run; no network or writes/);
  assert.match(renderSyncReport(report), /fdic: planned/);
  put(dir, 'sourcing/last-sync.json', { old: true });
  await runSourcingSync({ dir, dryRun: true, now, runners });
  assert.deepEqual(snapshot(dir, 'last-sync.json'), { old: true });
  assert.equal(existsSync(join(dir, 'sourcing/latest-desk.json')), false);
  assert.equal(calls, 0);
});

test('injected Map runners handle blocked and unconfigured sources and support refreshing previous snapshots', async (t) => {
  const dir = privateDir(t);
  put(dir, 'sourcing/latest-desk.json', { stale: true });
  put(dir, 'sourcing/latest-shadow.json', { stale: true });
  const runners = new Map([
    ['fdic', () => ({ blocked: true, error: 'Fictional private block reason' })],
    ['edgar', () => ({ status: 'unconfigured' })],
    ['sales', () => ({ outcome: 'ok', events: 0 })],
  ]);
  const report = await runSourcingSync({ dir, only: ['fdic', 'edgar', 'sales'], now, runners });
  assert.deepEqual(report.steps.map((s) => s.status), ['failed', 'skipped', 'ok']);
  assert.equal(report.steps[2].summary.events, 0);
  assert.equal(snapshot(dir, 'latest-desk.json').stale, undefined);
  assert.equal(snapshot(dir, 'latest-shadow.json').stale, undefined);
  assert.deepEqual(snapshot(dir, 'last-sync.json'), report);
  assert.doesNotMatch(JSON.stringify(report), /Fictional private block/);
});

test('sync rejects repository paths, external links into the repository, and unknown steps before invoking adapters', async (t) => {
  const dir = privateDir(t);
  const link = join(dir, 'repo-link');
  symlinkSync(REPO, link, 'dir');
  let calls = 0;
  const runners = { fdic: () => { calls++; } };
  const privateType = /outside|inside the repository/;
  for (const d of [REPO, join(REPO, 'never-created'), link, join(link, 'never-created')]) {
    await assert.rejects(runSourcingSync({ dir: d, only: ['fdic'], runners, now }), privateType);
    await assert.rejects(runSourcingSync({ dir: d, dryRun: true, now }), privateType);
  }
  await assert.rejects(runSourcingSync({ dir: join(dir, 'not-created'), only: ['fdic', 'nonsense'], runners, now }), /Unknown sourcing sync step/);
  assert.equal(existsSync(join(dir, 'not-created')), false);
  const redirected = join(dir, 'redirected');
  mkdirSync(redirected);
  symlinkSync(REPO, join(redirected, 'sourcing'), 'dir');
  await assert.rejects(runSourcingSync({ dir: redirected, only: ['fdic'], runners, now }), privateType);
  assert.equal(calls, 0);
  const temporaryLink = join(dir, 'temporary-link');
  mkdirSync(join(temporaryLink, 'sourcing'), { recursive: true });
  symlinkSync(join(REPO, 'never-created.json'), join(temporaryLink, 'sourcing', `last-sync.json.tmp-${process.pid}`));
  await assert.rejects(runSourcingSync({ dir: temporaryLink, only: ['fdic'], runners, now }), privateType);
  assert.equal(calls, 0);
});

test('default local and configuration-gated adapters run offline; failure or refusal does not block later adapters', async (t) => {
  const dir = privateDir(t);
  const rules = loadRules();
  rules.config.sec.userAgent = '[CONFIRM]';
  rules.config.counties.watch = [];
  rules.config.counties.sources = {};
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('Network must not be called in this test'); });
  const report = await runSourcingSync({ dir, rules, only: ['sales', 'score', 'edgar', 'notices'], now });
  assert.deepEqual(report.steps.map(({ id, status }) => [id, status]), [
    ['score', 'failed'], ['edgar', 'failed'], ['notices', 'skipped'], ['sales', 'ok'],
  ]);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(report.deskCounts.totalLeads, 0);
  assert.equal(report.shadowCounts.totalFirms, 0);
  assert.ok(existsSync(join(dir, 'sales', 'ledger.json')));
  assert.deepEqual(snapshot(dir, 'last-sync.json'), report);
});

test('CSV parser handles BOM, quoted commas, doubled quotes, embedded newlines, CRLF/LF, empty fields and terminal newlines', () => {
  const csv = '\uFEFFLoan ID,Property Name,Notes,Empty\r\n"0007","Example, Hotel","A ""quoted"" detail\r\nsecond line",\r\n8,,x,\n';
  assert.deepEqual(parseCsvRows(csv), [
    ['Loan ID', 'Property Name', 'Notes', 'Empty'],
    ['0007', 'Example, Hotel', 'A "quoted" detail\r\nsecond line', ''],
    ['8', '', 'x', ''],
  ]);
  assert.deepEqual(parseCsvRows('a,b,\n\n""\n'), [['a', 'b', ''], [''], ['']]);
  assert.deepEqual(parseCsvRows('a," b ",c'), [['a', ' b ', 'c']]);
  assert.deepEqual(parseCsvRows('a,b\rc,d'), [['a', 'b'], ['c', 'd']]);
  assert.deepEqual(parseCsvRows('\uFEFF'), []);
});

test('malformed quoting is rejected with a row number, without echoing confidential cell text', () => {
  for (const csv of ['a,b\n1,"Fictional secret text', 'a,b\n1,Fictional"secret', 'a,b\n1,"x"Fictional secret text']) {
    assert.throws(() => parseCsvRows(csv), (e) => /CSV quote.*row 2/i.test(e.message) && !/Fictional/.test(e.message));
  }
  assert.throws(() => parseCsvRows(null), /CSV text must be a string/);
});

test('loan tapes normalize common headers, currencies, dates, percentages, lien and payment status; every fact has explicit provenance', () => {
  const csvText = [
    '\uFEFFLoan-ID,Property Name,Property Type,City,UPB ($),Total Owed/Payoff,Keys,Units,Sq. Ft.,T-12 NOI,Occupancy %,Interest Rate (%),Maturity Date,Payment Status,Lien Position,PIP,Deferred Capex,Lender/Holder,Title/Borrower Entity',
    '000001,"Invented, Hotel",Hotel,"Austin, TX","$8,000,000","$8,100,000",100,5,20000,"$620,000",68%,6.75,12/31/2026,Non-accrual,1st lien,"$200,000",,Invented Lender,Invented Hotel LLC',
    '000002,Invented Apartments,MF,Denver,6000000,6500000,,70,35000,"(15,000)",0.82,6.75%,2027-02-01,90 DPD,First,,125000,Invented Lender,Invented Apartments LLC',
    '000003,Invented Center,Strip Mall,38060,5000000,5500000,,2,40000,400000,92,0.0675,2027-01-15,Current,2nd,,0,Invented Lender,Invented Center LLC',
  ].join('\r\n');
  const sourceName = 'invented_seller_tape';
  const result = ingestLoanTapeCsv({ csvText, sourceName, asOfDate });
  assert.deepEqual([result.totalRows, result.parsedRows, result.skippedRows], [3, 3, 0]);
  assert.equal(result.warnings.length, 0);
  const [hotel, mf, retail] = result.leads;
  assert.deepEqual(result.leads.map((l) => l.sector), ['hospitality', 'multifamily', 'retail']);
  assert.deepEqual(result.leads.map((l) => l.metro), ['12420', '19740', '38060']);
  assert.deepEqual(result.leads.map((l) => l.rate), [0.0675, 0.0675, 0.0675]);
  assert.deepEqual(result.leads.map((l) => l.occupancy), [0.68, 0.82, 0.92]);
  assert.deepEqual(result.leads.map((l) => l.size), [100, 70, 40000]);
  assert.deepEqual(result.leads.map((l) => l.pipOrCapex), [200000, 125000, 0]);
  assert.deepEqual(result.leads.map((l) => l.maturityDate), ['2026-12-31', '2027-02-01', '2027-01-15']);
  assert.deepEqual(result.leads.map((l) => l.paymentStatus), ['nonperforming', 'late_90_plus', 'performing']);
  assert.deepEqual(result.leads.map((l) => l.lien), ['first', 'first', 'second']);
  assert.equal(hotel.id, '000001');
  assert.equal(hotel.label, 'Invented, Hotel');
  assert.equal(hotel.balance, 8000000);
  assert.equal(hotel.owed, 8100000);
  assert.equal(hotel.noi, 620000);
  assert.equal(mf.noi, -15000);
  assert.equal(retail.ownershipInput.recordedLender, 'Invented Lender');

  for (const [i, { handoffPacket, packetValidation }] of result.packets.entries()) {
    assert.equal(handoffPacket.schemaVersion, '1.0');
    assert.equal(handoffPacket.track, 'sourcing_handoff');
    assert.equal(handoffPacket.assetId, result.leads[i].id);
    assert.equal(handoffPacket.ownership.verificationStatus, 'recorded_only');
    assert.equal(handoffPacket.ownership.currentHolder, 'Invented Lender');
    assert.deepEqual(handoffPacket.ownership, resolveOwnershipChain(result.leads[i].ownershipInput).handoffBlock);
    assert.equal(handoffPacket.sourcingSignoff, undefined);
    assert.equal(packetValidation.ok, true);
    assert.deepEqual(packetValidation, validateHandoffPacket(handoffPacket));
    for (const fact of Object.values(handoffPacket.facts)) {
      assert.equal(fact.source, sourceName);
      assert.equal(fact.asOf, asOfDate);
      assert.equal(fact.evidenceRef, `${sourceName}#row${i + 2}`);
      assert.notEqual(fact.value, null);
    }
  }
  const facts = result.packets[0].handoffPacket.facts;
  assert.equal(facts.loan_balance.value, 8000000);
  assert.equal(facts.total_owed_payoff.value, 8100000);
  assert.equal(facts.loan_rate.value, 0.0675);
  assert.equal(facts.loan_maturity.value, '2026-12-31');
  assert.equal(facts.payment_status.value, 'nonperforming');
  assert.equal(facts.lien_position.value, 'first');
  assert.equal(facts.property_size.value, 100);
  assert.equal(facts.noi_t12.value, 620000);
  assert.equal(facts.occupancy.value, 0.68);
  assert.equal(facts.pip_estimate.value, 200000);
  assert.equal(facts.current_holder.value, 'Invented Lender');
  assert.equal(facts.borrower_entity.value, 'Invented Hotel LLC');
  assert.equal(result.packets[1].handoffPacket.facts.deferred_capex.value, 125000);
  assert.equal(result.packets[2].handoffPacket.facts.deferred_capex.value, 0);
  const screen = screenBasis60s({ ...hotel, asOfDate });
  assert.equal(screen.inBuyBox, true);
  assert.equal(screen.metrics.debtPerUnit, 80000);
  const desk = buildMorningDesk({ leads: result.leads, asOfDate });
  assert.equal(desk.counts.totalLeads, 3);
  assert.equal(desk.counts.passedOutOfBox, 1);
  assert.equal(desk.counts.ownershipDetectiveQueue, 2);
  assert.match(renderTapeIngestReport(result), /Handoff packets: 3 \| Valid: 3/);
  assert.doesNotMatch(renderTapeIngestReport(result), /Invented|invented_seller_tape/);
});

test('loan-tape defaults and missing facts preserve provisional evidence, zeros, invalid rows, and row references', () => {
  const csvText = [
    'Asset ID,Asset Class,Metro,Loan Balance,Size,NOI,Occ,Rate,Maturity,Lien,Holder Type,Title Owner,Other',
    'x,,,1500000,10,0,0%,0,2027-02-29,,CMBS,Invented Title LLC,',
    '', // blank logical row, retained in evidence numbering
    'y,Office,Elsewhere,not-a-number,0,abc,160%,bad,not-a-date,,unknown-holder,,',
    'z,Apartment,Phoenix,-100,10,-123,25%,7.5,2028-02-29,first,bank,Invented Title LLC,',
    'extra,fields,will,not,be,read,as,shifted,values,,,,,unexpected',
    ',,,,,,,,,,,,unmapped value',
    ',Motel,,1000000,9,100000,66%,7,2027-01-01,first,,,',
  ].join('\n');
  const result = ingestLoanTapeCsv({ csvText, defaultMetro: 'Austin', defaultSector: 'lodging', defaultHolderKind: 'other', sourceName: 'invented', asOfDate });
  assert.deepEqual([result.totalRows, result.parsedRows, result.skippedRows], [7, 4, 3]);
  const [first, invalid, negative, generated] = result.leads;
  assert.equal(first.sector, 'hospitality');
  assert.equal(first.metro, '12420');
  assert.equal(first.holderKind, 'trust');
  assert.equal(first.noi, 0);
  assert.equal(first.occupancy, 0);
  assert.equal(first.rate, 0);
  assert.equal(first.maturityDate, null);
  assert.equal(first.lien, 'unknown');
  assert.equal(screenBasis60s({ ...first, asOfDate }).inBuyBox, false);
  const firstPacket = result.packets[0].handoffPacket;
  assert.equal(firstPacket.facts.noi_t12.value, 0);
  assert.equal(firstPacket.facts.loan_rate.value, 0);
  assert.equal(firstPacket.facts.lien_position, undefined);
  assert.equal(firstPacket.facts.loan_maturity, undefined);
  assert.equal(firstPacket.facts.title_entity.value, 'Invented Title LLC');
  assert.equal(firstPacket.ownership.capitalStructure, 'cmbs_trust');
  assert.equal(invalid.balance, null);
  assert.equal(invalid.size, null);
  assert.equal(invalid.noi, null);
  assert.equal(invalid.occupancy, null);
  assert.equal(invalid.rate, null);
  assert.equal(invalid.maturityDate, null);
  assert.equal(result.packets[1].packetValidation.ok, false);
  assert.equal(result.packets[2].handoffPacket.facts.noi_t12.evidenceRef, 'invented#row5');
  assert.equal(negative.balance, null);
  assert.equal(negative.noi, -123);
  assert.equal(negative.maturityDate, '2028-02-29');
  assert.equal(generated.id, 'invented#row8');
  assert.equal(generated.sector, 'hospitality');
  assert.equal(generated.holderKind, 'other');
  assert.equal(result.packets[3].handoffPacket.facts.loan_balance.evidenceRef, 'invented#row8');
  assert.ok(result.warnings.some((w) => /Row 3: blank row/.test(w)));
  assert.ok(result.warnings.some((w) => /Row 4: invalid balance/.test(w)));
  assert.ok(result.warnings.some((w) => /Row 6: more fields/.test(w)));
  assert.ok(result.warnings.some((w) => /Row 7: no recognized/.test(w)));
  assert.doesNotMatch(renderTapeIngestReport(result), /Invented Title|Elsewhere|unknown-holder/);
});

test('empty tapes are empty results and unsupported metadata is rejected', () => {
  for (const csvText of ['', '\uFEFF', 'Loan ID,Property\r\n']) {
    assert.deepEqual(ingestLoanTapeCsv({ csvText }), { totalRows: 0, parsedRows: 0, skippedRows: 0, warnings: [], leads: [], packets: [] });
  }
  assert.throws(() => ingestLoanTapeCsv({ csvText: '', asOfDate: '2026-02-30' }), /valid YYYY-MM-DD/);
  assert.throws(() => ingestLoanTapeCsv({ csvText: '', sourceName: '' }), /sourceName/);
  assert.throws(() => ingestLoanTapeCsv({ csvText: '', defaultHolderKind: 'invalid' }), /defaultHolderKind/);
});

test('sector synonyms and combined header labels resolve consistently', () => {
  const names = ['Hotel', 'Motel', 'Lodging', 'STR', 'Apartment', 'MF', 'Multi-Family', 'Retail', 'Shopping', 'Strip'];
  const result = ingestLoanTapeCsv({
    csvText: 'Loan/Asset ID,Sector/Property Type,Metro/City/CBSA,Unpaid Balance,Units/Keys/Sqft/Size,Interest Rate\n'
      + names.map((name, i) => `row${i},${name},41740,2000000,100,6.75%`).join('\n'),
  });
  assert.deepEqual(result.leads.map((l) => l.sector), [
    'hospitality', 'hospitality', 'hospitality', 'hospitality', 'multifamily', 'multifamily', 'multifamily', 'retail', 'retail', 'retail',
  ]);
  assert.ok(result.leads.every((l) => l.balance === 2000000 && l.rate === 0.0675 && l.size === 100));
  assert.equal(result.parsedRows, 10);
  assert.equal(result.packets.filter((p) => p.packetValidation.ok).length, 10);
});
