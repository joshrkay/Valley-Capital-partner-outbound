// Track 2: Analysis engine tests (docs/sourcing-and-analysis.md).
// Pure, offline, invented data only. Verifies separation from Track 1 sourcing,
// handoff validation refusal, deterministic valuation/exits/stress matrix, kill-switches, and agent blueprints.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  loadAnalysisPlaybooks,
  evaluatePacket,
  getAgentBlueprint,
  renderAnalysisPlaybooks,
  renderAgentBlueprint,
  renderAnalysisEvaluation,
} from '../src/analysis.mjs';

const { playbooks, metros } = loadAnalysisPlaybooks();

const sampleHotelPacket = () => ({
  schemaVersion: '1.0',
  track: 'sourcing_handoff',
  assetId: 'inv-hotel-austin-01',
  sector: 'hospitality',
  metro: '12420',
  holderKind: 'bank',
  sourcingSignoff: { by: 'Pat Example', on: '2026-12-10' },
  facts: {
    loan_balance: { value: 9000000, source: 'bank_tape', asOf: '2026-12-01', evidenceRef: 'tape.xlsx#R4' },
    total_owed_payoff: { value: 9500000, source: 'bank_tape', asOf: '2026-12-01', evidenceRef: 'payoff.pdf#p1' },
    loan_rate: { value: 0.0675, source: 'bank_tape', asOf: '2026-12-01', evidenceRef: 'note.pdf#p2' },
    lien_position: { value: 'first', source: 'public_record', asOf: '2026-12-01', evidenceRef: 'title.pdf#schedB' },
    property_size: { value: 110, source: 'public_record', asOf: '2026-12-01', evidenceRef: 'appraisal.pdf#p3' },
    year_built: { value: 2012, source: 'public_record', asOf: '2026-12-01', evidenceRef: 'appraisal.pdf#p3' },
    noi_t12: { value: 1200000, source: 'bank_tape', asOf: '2026-11-30', evidenceRef: 't12.xlsx#A22' },
    occupancy: { value: 0.71, source: 'bank_tape', asOf: '2026-11-30', evidenceRef: 'str.pdf#p1' },
  },
});

test('analysis refuses an invalid or unsourced handoff packet before running math', () => {
  const bad = { schemaVersion: '1.0', track: 'sourcing_handoff', assetId: 'x', sector: 'retail', metro: '12420', holderKind: 'bank', facts: { loan_balance: { value: 5000000 } } };
  const ev = evaluatePacket({ packet: bad, playbooks, metros });
  assert.equal(ev.ok, false);
  assert.match(renderAnalysisEvaluation(ev), /Analysis REFUSED/);
});

test('evaluatePacket computes deterministic valuation, position, 3 exits, stress matrix, and kill-switch warnings', () => {
  const ev = evaluatePacket({ packet: sampleHotelPacket(), playbooks, metros, asOfDate: '2026-12-10' });
  assert.equal(ev.ok, true);
  assert.equal(ev.track, 'analysis');
  assert.equal(ev.provisional, true, 'placeholder assumptions stay marked provisional');

  // NCF = 1,200,000 - (110 * 2,000) = 980,000; Base value = 980,000 / 0.095 = 10,315,789.47
  assert.equal(ev.baseRun.ncf, 980000);
  assert.equal(ev.baseRun.baseValueMethod, 'income');
  assert.equal(ev.baseRun.baseValue, 10315789.47);
  assert.ok(ev.baseRun.position.ltv > 0.85 && ev.baseRun.position.ltv < 0.9);
  assert.equal(ev.baseRun.exits.dpo.status, 'computed');
  assert.equal(ev.baseRun.exits.modify.status, 'computed');
  assert.equal(ev.baseRun.exits.foreclose.status, 'computed');
  assert.equal(ev.baseRun.exits.foreclose.months, 12, 'TX 4mo foreclosure + 8mo marketing');

  // Stress test downside bid must be strictly lower than base foreclose bid
  const downside = ev.stressTests.find((s) => s.id === 'combined_downside');
  assert.ok(downside && downside.forecloseMaxBid < ev.baseRun.exits.foreclose.maxBid);

  // Missing PIP and STR trigger sector warnings, not a hard stop
  assert.equal(ev.killSwitches.hasHardStop, false);
  assert.ok(ev.killSwitches.flags.some((f) => f.id === 'missing_pip'));
  assert.ok(ev.killSwitches.flags.some((f) => f.id === 'missing_str'));

  const text = renderAnalysisEvaluation(ev);
  assert.match(text, /TRACK 2: UNDERWRITING ANALYSIS/);
  assert.match(text, /Stress Matrix/);
});

test('hard kill-switches fire on non-first lien or negative NCF, and stale facts are flagged', () => {
  const p = sampleHotelPacket();
  p.facts.lien_position.value = 'second';
  p.facts.noi_t12 = { value: 150000, source: 'bank_tape', asOf: '2024-01-15', evidenceRef: 'old-t12.pdf#p1' };
  const ev = evaluatePacket({ packet: p, playbooks, metros, asOfDate: '2026-12-10' });
  assert.equal(ev.ok, true);
  assert.equal(ev.killSwitches.hasHardStop, true);
  assert.ok(ev.killSwitches.flags.some((f) => f.id === 'non_first_lien' && f.severity === 'hard'));
  assert.ok(ev.killSwitches.flags.some((f) => f.id === 'negative_ncf' && f.severity === 'hard'));
  assert.equal(ev.baseRun.baseValueMethod, 'per_unit_fallback', 'falls back to per-unit value when NCF <= 0');
  assert.ok(ev.readiness.staleFacts.some((s) => s.field === 'noi_t12'));
});

test('two-track agent blueprint clearly separates Sourcing (priority 1) and Analysis (priority 2)', () => {
  const bp = getAgentBlueprint({ playbooks, sector: 'multifamily' });
  assert.equal(bp.tracks.length, 2);
  assert.equal(bp.tracks[0].track, 'sourcing');
  assert.equal(bp.tracks[0].priority, 1);
  assert.equal(bp.tracks[1].track, 'analysis');
  assert.equal(bp.tracks[1].priority, 2);
  assert.match(renderAgentBlueprint(bp), /TRACK 1: SOURCING/);
  assert.match(renderAgentBlueprint(bp), /TRACK 2: ANALYSIS/);
  assert.match(renderAnalysisPlaybooks(playbooks, 'retail'), /Retail Distressed Debt Underwriting/);
});

test('analysis flags unverified ownership chain and switches to direct OREO purchase math when capitalStructure is oreo_fee_simple', () => {
  // Missing ownership block -> warns unverified_holder_chain
  const noOwner = evaluatePacket({ packet: sampleHotelPacket(), playbooks, metros, asOfDate: '2026-12-10' });
  assert.ok(noOwner.killSwitches.flags.some((f) => f.id === 'unverified_holder_chain'));

  // Verified OREO fee-simple -> direct equity purchase (no loan balance cap, no foreclosure delay)
  const oreoPacket = sampleHotelPacket();
  oreoPacket.ownership = {
    capitalStructure: 'oreo_fee_simple',
    verificationStatus: 'verified_current',
    titleEntity: 'Example Bank OREO LLC',
    currentHolder: 'Example Bank OREO LLC',
    primaryDecisionSeats: ['special_assets (Bank OREO Manager)'],
  };
  const ev = evaluatePacket({ packet: oreoPacket, playbooks, metros, asOfDate: '2026-12-10' });
  assert.equal(ev.ok, true);
  assert.ok(!ev.killSwitches.flags.some((f) => f.id === 'unverified_holder_chain'));
  assert.equal(ev.baseRun.claimBasis, 'oreo_no_loan_cap');
  assert.equal(ev.baseRun.exits.oreoDirect.status, 'computed');
  assert.equal(ev.baseRun.exits.oreoDirect.months, 8, 'marketing months only — no TX foreclosure delay');
  assert.equal(ev.baseRun.exits.dpo.status, 'not_applicable');
  assert.match(renderAnalysisEvaluation(ev), /Direct OREO\/REO Purchase/);
});
