// Track 1 Sourcing — Shadow-Network Extractor tests (src/shadow-network.mjs).
// Pure, offline, invented data only. Verifies extraction from county foreclosure docs (commercial only),
// CMBS loans, sales ledger, custom broker/receiver records, firm-name normalization, ranking, and rendering.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  normalizeFirmKey,
  extractFromCountyDocs,
  extractFromCmbsLoans,
  extractFromCustomRecords,
  buildShadowNetwork,
  renderShadowNetwork,
} from '../src/shadow-network.mjs';

test('normalizeFirmKey collapses LLP/PLLC/LLC/& punctuation cleanly', () => {
  assert.equal(normalizeFirmKey('Sample & Example, LLP'), 'sample-and-example');
  assert.equal(normalizeFirmKey('Sample and Example PLLC'), 'sample-and-example');
  assert.equal(normalizeFirmKey('Rialto Capital Advisors, LLC'), 'rialto-capital-advisors');
});

test('extractFromCountyDocs keeps commercial leads only and skips residential homes', () => {
  const docs = [
    {
      id: 'ex:1',
      scope: { lead: true, sector: 'hospitality' },
      cbsa: '12420',
      recorded: '2026-11-20',
      outstanding: 8500000,
      holder: 'Example Hill Country Bank',
      attorneyFirm: 'Sample & Example, LLP',
      receiverFirm: 'Apex Commercial Receivers LLC',
    },
    {
      id: 'ex:home',
      scope: { lead: false },
      commercial: false,
      cbsa: '12420',
      recorded: '2026-11-21',
      outstanding: 420000,
      holder: 'Residential Mortgage Co',
      attorneyFirm: 'Home Foreclosure Mill LLP',
    },
  ];
  const obs = extractFromCountyDocs(docs);
  assert.equal(obs.length, 2, 'extracts counsel + receiver from commercial filing only');
  assert.ok(obs.some((o) => o.kind === 'counsel' && o.firmName === 'Sample & Example, LLP'));
  assert.ok(obs.some((o) => o.kind === 'receiver' && o.firmName === 'Apex Commercial Receivers LLC'));
  assert.ok(!obs.some((o) => /Home Foreclosure/.test(o.firmName)), 'residential filing ignored');
});

test('buildShadowNetwork ranks multi-lender active counsel, receivers, brokers, and CMBS servicers from dir + custom records', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vc-shadow-'));
  try {
    mkdirSync(join(dir, 'loans', 'docs'), { recursive: true });
    mkdirSync(join(dir, 'sources', 'edgar'), { recursive: true });
    mkdirSync(join(dir, 'sales'), { recursive: true });

    // Two commercial filings by the same law firm (different spelling) representing two different banks
    writeFileSync(join(dir, 'loans', 'docs', 'caldwell.json'), JSON.stringify([
      { id: 'c:1', scope: { lead: true, sector: 'hospitality' }, cbsa: '12420', recorded: '2026-12-01', outstanding: 11000000, holder: 'First Example Bank', attorneyFirm: 'Meridian & Crest, LLP' },
      { id: 'c:2', scope: { lead: true, sector: 'retail' }, cbsa: '12420', recorded: '2026-11-15', outstanding: 7500000, holder: 'Second Example Bank', attorneyFirm: 'Meridian and Crest PLLC' },
    ]));

    // CMBS special servicer on a Phoenix hotel loan
    writeFileSync(join(dir, 'sources', 'edgar', 'loans.json'), JSON.stringify({
      loans: {
        'cmbs:1:1': { key: 'cmbs:1:1', cik: '0001', trust: 'INV-2021-C1', specialServicer: 'Example Special Servicing LLC', signals: [{ type: 'special_servicing' }], metros: ['38060'], sectors: ['hospitality'], balance: 14000000, period: '2026-11-30' },
      },
    }));

    // FDIC loan-sale advisor in sales ledger
    writeFileSync(join(dir, 'sales', 'ledger.json'), JSON.stringify({
      events: [
        { id: 'fdic:1', kind: 'fdic_sale_announced', date: '2026-11-10', sale: { advisor: 'Example Debt Advisors LLC' }, seller: { name: 'FDIC as Receiver' }, asset: { metro: '38060', sector: 'multifamily', balance: 20000000 } },
      ],
    }));

    // Custom active debt/investment-sales broker records
    const custom = extractFromCustomRecords([
      { firmName: 'Sunbelt Hotel Capital Markets', kind: 'broker', metro: '38060', sector: 'hospitality', date: '2026-12-05', balance: 16000000, lender: 'Desert Valley Bank', ref: 'comp-1' },
    ]);

    const report = buildShadowNetwork({ dir, observations: custom, asOfDate: '2026-12-10' });
    assert.equal(report.totalFirms, 4);
    assert.equal(report.byKindCounts.counsel, 1);
    assert.equal(report.byKindCounts.broker, 1);
    assert.equal(report.byKindCounts.servicer, 1);
    assert.equal(report.byKindCounts.advisor, 1);

    // Meridian & Crest merged into 1 firm with 2 observations and 2 unique lenders
    const counsel = report.firms.find((f) => f.kind === 'counsel');
    assert.equal(counsel.observationsCount, 2);
    assert.equal(counsel.uniqueLendersCount, 2);
    assert.deepEqual(counsel.lendersSeen, ['First Example Bank', 'Second Example Bank']);
    assert.match(counsel.veteranAngle, /retain your firm/);

    // Metro filter works cleanly
    const phxOnly = buildShadowNetwork({ dir, observations: custom, metro: 'Phoenix', asOfDate: '2026-12-10' });
    assert.equal(phxOnly.totalFirms, 3);
    assert.ok(!phxOnly.firms.some((f) => f.kind === 'counsel'));

    const text = renderShadowNetwork(report);
    assert.match(text, /SHADOW-NETWORK RANKING/);
    assert.match(text, /Meridian & Crest, LLP/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('extractFromCmbsLoans skips Unknown servicers and non-distressed loans when signals are present', () => {
  const obs = extractFromCmbsLoans([
    { key: '1', specialServicer: 'Unknown', signals: [{ type: 'special_servicing' }], metros: ['12420'], sectors: ['retail'], balance: 5000000 },
    { key: '2', specialServicer: 'Real Servicer', signals: [{ type: 'performing' }], metros: ['12420'], sectors: ['retail'], balance: 5000000 },
    { key: '3', specialServicer: 'Real Servicer', signals: [{ type: 'note_sale' }], metros: ['12420'], sectors: ['retail'], balance: 8000000, period: '2026-12-01' },
  ]);
  assert.equal(obs.length, 1);
  assert.equal(obs[0].ref, '3');
  // An early warning is a watch list: it neither excludes a loan nor counts as distress.
  const watch = extractFromCmbsLoans([
    { key: '4', specialServicer: 'Real Servicer', signals: [{ type: 'low_dscr' }], metros: ['12420'], sectors: ['retail'], balance: 5000000 },
    { key: '5', specialServicer: 'Real Servicer', signals: [{ type: 'maturing' }, { type: 'low_occupancy' }], metros: ['12420'], sectors: ['retail'], balance: 5000000 },
  ]);
  assert.deepEqual(watch.map((o) => o.ref), ['4'], 'as if it had no signal at all');
});
