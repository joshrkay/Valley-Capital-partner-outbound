// Track 1: Sourcing engine tests (docs/sourcing-and-analysis.md).
// Pure, offline, invented data only. Verifies catalog queries, coverage matrix, gap roadmap,
// asset-specific sourcing plans, private data-dir counts-only audit, and handoff packet validation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  loadSourcingCatalog,
  querySources,
  buildCoverageMatrix,
  prioritizeSourcingGaps,
  buildSourcingPlan,
  auditSourcingDataDir,
  validateHandoffPacket,
  resolveOwnershipChain,
  renderCatalog,
  renderCoverageMatrix,
  renderSourcingGaps,
  renderSourcingPlan,
  renderSourcingAudit,
  renderOwnershipResolution,
} from '../src/sourcing.mjs';

const { catalog, metros, countyRegistry } = loadSourcingCatalog();

test('sourcing catalog loads all 5 layers, 9 domains, and valid source records with no prospect data', () => {
  assert.equal(catalog.layers.length, 5);
  assert.equal(catalog.domains.length, 9);
  assert.ok(catalog.sources.length >= 20);
  const ids = catalog.sources.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length, 'source ids are unique');
  for (const s of catalog.sources) {
    assert.ok(s.name && s.layer && s.access && s.cost && s.rightsStatus, s.id);
    assert.ok(Array.isArray(s.sectors) && s.sectors.length >= 1, s.id);
    assert.ok(Array.isArray(s.fieldsProvided) && s.fieldsProvided.length >= 1, s.id);
  }
});

test('querySources filters accurately by metro, county, sector, layer, access, and field', () => {
  const austinPermits = querySources({ catalog, metros, metro: 'Austin', county: 'Travis', sector: 'multifamily', access: 'built_switched_off' });
  assert.ok(austinPermits.some((s) => s.id === 'austin-construction-permits'));
  assert.ok(!austinPermits.some((s) => s.id === 'denver-parcels-permits'));

  const hotelSba = querySources({ catalog, metros, sector: 'hospitality', field: 'hotel_franchise_brand' });
  assert.deepEqual(hotelSba.map((s) => s.id), ['sba-504-holdings']);

  const mfSba = querySources({ catalog, metros, sector: 'multifamily', field: 'hotel_franchise_brand' });
  assert.deepEqual(mfSba, []);

  assert.throws(() => querySources({ catalog, metros, sector: 'industrial' }), /Unknown sector/);
  assert.throws(() => querySources({ catalog, metros, metro: 'Miami' }), /Unknown metro/);
});

test('buildCoverageMatrix covers all 6 metros x 3 sectors and surfaces Phoenix hospitality vs. Denver multifamily differences', () => {
  const full = buildCoverageMatrix({ catalog, metros });
  assert.equal(full.rows.length, 18);
  const phxHotel = full.rows.find((r) => r.cbsa === '38060' && r.sector === 'hospitality');
  const denMf = full.rows.find((r) => r.cbsa === '19740' && r.sector === 'multifamily');
  assert.ok(phxHotel && denMf);
  assert.equal(phxHotel.domains.lender_distress.status, 'automated_live');
  assert.equal(phxHotel.domains.parcel_physical.status, 'offline_pilot');
  assert.equal(denMf.domains.supply_pipeline.status, 'ready_to_enable');
  assert.match(renderCoverageMatrix(full), /Phoenix \(AZ, 38060\) — HOSPITALITY/);
});

test('prioritizeSourcingGaps ranks built-but-off quick wins ahead of blocked items and counts county coverage', () => {
  const report = prioritizeSourcingGaps({ catalog, metros, countyRegistry });
  assert.ok(report.totalGaps >= 5);
  assert.equal(report.gaps[0].priority, 'P0_QUICK_WIN');
  assert.ok(report.countyCoverage.tracked >= 1);
  assert.ok(report.countyCoverage.enabled >= 1);
  assert.match(renderSourcingGaps(report), /P0_QUICK_WIN/);
  assert.match(renderSourcingGaps(report), /P2_SUBMARKET_BLINDSPOT/);
});

test('buildSourcingPlan tailors steps, seller data-room checklist, and missing fields by sector, metro, county, and holder', () => {
  const plan = buildSourcingPlan({
    catalog,
    metros,
    sector: 'hospitality',
    metro: '12420',
    county: '48453',
    holderKind: 'bank',
    knownFields: ['loan_balance', 'loan_rate'],
  });
  assert.equal(plan.track, 'sourcing');
  assert.equal(plan.target.metro.label, 'Austin');
  assert.equal(plan.target.county.name, 'Travis');
  assert.equal(plan.readiness.knownFieldCount, 2);
  assert.equal(plan.readiness.readyForAnalysisHandoff, false);
  assert.ok(plan.steps.step1_runAutomatedAdapters.some((s) => s.id === 'sba-504-holdings'));
  assert.ok(plan.steps.step2_enableOrImportLocalSources.some((s) => s.id === 'austin-construction-permits'));
  assert.ok(plan.steps.step4_requestSellerDataRoom.checklist.some((c) => c.id === 'dr-str'));
  assert.ok(!plan.steps.step4_requestSellerDataRoom.checklist.some((c) => c.id === 'dr-rentroll'));

  const text = renderSourcingPlan(plan);
  assert.match(text, /TRACK 1: SOURCING PLAN/);
  assert.match(text, /STR report/);
  assert.match(renderCatalog(querySources({ catalog, metros, layer: 'seller_dataroom' })), /seller-loan-tape-and-payoff/);
});

test('auditSourcingDataDir reports counts and file presence without reading or leaking prospect names', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vc-sourcing-audit-'));
  try {
    mkdirSync(join(dir, 'sources', 'fdic'), { recursive: true });
    writeFileSync(join(dir, 'sources', 'fdic', 'financials.json'), JSON.stringify({ secretBank: 'DoNotLeak Bank' }));
    const audit = auditSourcingDataDir({ dir, catalog });
    assert.equal(audit.dataDirExists, true);
    assert.equal(audit.presentDatasets, 1);
    assert.equal(audit.missingDatasets, audit.trackedDatasets - 1);
    const rendered = renderSourcingAudit(audit);
    assert.match(rendered, /Present: 1\//);
    assert.ok(!rendered.includes('DoNotLeak'), 'audit output never leaks file contents');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('validateHandoffPacket enforces explicit sourcing provenance on every fact', () => {
  const valid = {
    schemaVersion: '1.0',
    track: 'sourcing_handoff',
    assetId: 'inv-hotel-01',
    sector: 'hospitality',
    metro: '12420',
    holderKind: 'bank',
    sourcingSignoff: { by: 'Pat Example', on: '2026-12-10' },
    facts: {
      loan_balance: { value: 9000000, source: 'bank_tape', asOf: '2026-12-01', evidenceRef: 'tape.xlsx#R12' },
    },
  };
  assert.equal(validateHandoffPacket(valid).ok, true);

  const bad = {
    schemaVersion: '1.0',
    track: 'sourcing_handoff',
    assetId: 'inv-hotel-02',
    sector: 'hospitality',
    metro: '12420',
    holderKind: 'bank',
    facts: {
      loan_balance: { value: 9000000, source: 'bank_tape', asOf: '12/01/2026' },   // bad date & missing evidenceRef
    },
  };
  const res = validateHandoffPacket(bad);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => /asOf/.test(e)));
  assert.ok(res.errors.some((e) => /evidenceRef/.test(e)));
});

test('resolveOwnershipChain distinguishes recorded beneficiary from verified current holder, SBA 504, CMBS, and OREO', () => {
  // Recorded bank only -> NOT verified_current
  const recOnly = resolveOwnershipChain({
    assetId: 'inv-bank-01',
    titleEntity: 'Example Hospitality SPE LLC',
    recordedLender: 'Example Regional Bank',
    holderKind: 'bank',
    fdicCert: '99001',
  });
  assert.equal(recOnly.capitalStructure, 'bank_whole_loan');
  assert.equal(recOnly.verificationStatus, 'recorded_only');
  assert.equal(recOnly.readyForActionableAnalysis, false);
  assert.ok(recOnly.verificationGaps.some((g) => /Recorded beneficiary alone does NOT prove/.test(g)));

  // SBA 504 with verified payoff + assignment chain + title update
  const sba = resolveOwnershipChain({
    assetId: 'inv-sba-01',
    titleEntity: 'Example Inn SPE LLC',
    recordedLender: 'Example Community Bank',
    currentHolder: 'Example Community Bank',
    holderKind: 'bank',
    sba504FirstLien: true,
    hasPayoffOrNoteEndorsement: true,
    hasAssignmentChainVerified: true,
    hasTitleUpdate: true,
  });
  assert.equal(sba.capitalStructure, 'sba_504_first_lien');
  assert.equal(sba.verificationStatus, 'verified_current');
  assert.equal(sba.readyForActionableAnalysis, true);
  assert.match(renderOwnershipResolution(sba), /SBA 504/);

  // Foreclosed OREO -> equity purchase, no loan holder
  const oreo = resolveOwnershipChain({
    assetId: 'inv-oreo-01',
    titleEntity: 'Example Bank OREO Holdings LLC',
    foreclosedToLender: true,
    hasTitleUpdate: true,
  });
  assert.equal(oreo.capitalStructure, 'oreo_fee_simple');
  assert.equal(oreo.verificationStatus, 'verified_current');
  assert.match(renderOwnershipResolution(oreo), /Equity Purchase, Not a Loan/);
});
