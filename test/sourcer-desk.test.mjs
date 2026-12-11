// Track 1 Sourcing — Sourcer's Morning Desk, 60-Second Basis Triage & Timing Engine tests (src/sourcer-desk.mjs).
// Pure, offline, invented data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  nextQuarterEnd,
  computeTimingTriggers,
  screenBasis60s,
  buildMorningDesk,
  renderBasisScreen,
  renderMorningDesk,
} from '../src/sourcer-desk.mjs';
import { extractFromCustomRecords } from '../src/shadow-network.mjs';

test('computeTimingTriggers identifies bank quarter-end pressure windows, maturity cliffs, auction countdowns, and follow-up cadence', () => {
  assert.equal(nextQuarterEnd('2026-12-10'), '2026-12-31');
  assert.equal(nextQuarterEnd('2026-04-02'), '2026-06-30');

  // 21 days before Dec 31 -> inside prime bank quarter-end Call Report pressure window
  const qEndHit = computeTimingTriggers({
    asOfDate: '2026-12-10',
    holderKind: 'bank',
    maturityDate: '2027-02-01',
    lastTouchDate: '2026-11-20',
  });
  assert.equal(qEndHit.inBankQuarterEndWindow, true);
  assert.equal(qEndHit.urgency, 'urgent', 'maturity in 53 days triggers urgent');
  assert.equal(qEndHit.followUpCadenceDays, 14);
  assert.equal(qEndHit.followUpDueNow, true, '20 days since last touch > 14-day urgent cadence');

  // Foreclosure sale in 30 days -> urgent
  const saleSoon = computeTimingTriggers({
    asOfDate: '2026-12-10',
    holderKind: 'bank',
    foreclosureSaleDate: '2027-01-09',
  });
  assert.equal(saleSoon.urgency, 'urgent');
  assert.ok(saleSoon.triggers.some((t) => /Foreclosure sale in 30 days/.test(t)));

  // Early April (80+ days to June 30) -> NOT inside bank quarter-end window
  const quiet = computeTimingTriggers({
    asOfDate: '2026-04-05',
    holderKind: 'bank',
    maturityDate: '2027-02-01',
    lastTouchDate: '2026-04-01',
  });
  assert.equal(quiet.inBankQuarterEndWindow, false);
  assert.equal(quiet.urgency, 'normal');
  assert.equal(quiet.followUpCadenceDays, 45);
  assert.equal(quiet.followUpDueNow, false);
});

test('screenBasis60s rejects out-of-box leads and computes all-in basis + going-in debt yield for in-box leads', () => {
  const outOfBox = screenBasis60s({
    sector: 'industrial',
    metro: 'Miami',
    balance: 40_000_000,
    lien: 'second',
  });
  assert.equal(outOfBox.verdict, 'PASS_OUT_OF_BOX');
  assert.equal(outOfBox.inBuyBox, false);
  assert.equal(outOfBox.failReasons.length, 4);

  // Phoenix 105-key hotel, $9.5M balance + $1.8M PIP = $107,619/key, NOI $720k (7.6% DY -> acute refi gap), maturing in 67 days
  const chase = screenBasis60s({
    sector: 'hospitality',
    metro: 'Phoenix',
    balance: 9_500_000,
    size: 105,
    noi: 720_000,
    occupancy: 0.64,
    pipOrCapex: 1_800_000,
    maturityDate: '2027-02-15',
    holderKind: 'bank',
    asOfDate: '2026-12-10',
  });
  assert.equal(chase.verdict, 'PRIORITY_CHASE');
  assert.equal(chase.inBuyBox, true);
  assert.equal(chase.metrics.debtPerUnit, 90476);
  assert.equal(chase.metrics.allInBasisPerUnit, 107619);
  assert.ok(chase.metrics.goingInDebtYield < 0.08);
  assert.ok(chase.observations.some((o) => /refi proceeds gap/.test(o)));
  assert.match(renderBasisScreen(chase), /PRIORITY_CHASE/);
});

test('buildMorningDesk buckets Act Today, Ownership Detective Queue, Shadow Warm Routes, Watchlist, and Out-of-Box cleanly', () => {
  const leads = [
    {
      id: 'lead-verified-urgent',
      label: 'Sonoran Inn (Verified Bank Loan)',
      sector: 'hospitality',
      metro: '38060',
      balance: 9_500_000,
      size: 105,
      noi: 720_000,
      maturityDate: '2027-02-15',
      holderKind: 'bank',
      ownershipInput: {
        titleEntity: 'Sonoran Inn SPE LLC',
        recordedLender: 'Desert Valley Bank',
        currentHolder: 'Desert Valley Bank',
        hasPayoffOrNoteEndorsement: true,
        hasAssignmentChainVerified: true,
        hasTitleUpdate: true,
      },
    },
    {
      id: 'lead-unverified-detective',
      label: 'Barton Creek Retail (Recorded Lender Only)',
      sector: 'retail',
      metro: '12420',
      balance: 6_200_000,
      size: 42_000,
      foreclosureSaleDate: '2027-01-18',
      holderKind: 'bank',
      ownershipInput: {
        titleEntity: 'Barton Plaza SPE LLC',
        recordedLender: 'Hill Country Bank',
      },
    },
    {
      id: 'lead-out-of-box',
      label: 'Oversized $40M Tower',
      sector: 'multifamily',
      metro: '19740',
      balance: 40_000_000,
      size: 200,
      holderKind: 'bank',
    },
  ];

  const shadowObs = extractFromCustomRecords([
    { firmName: 'Cactus Creditors Counsel LLP', kind: 'counsel', metro: '38060', sector: 'hospitality', date: '2026-12-02', balance: 15_000_000, lender: 'Desert Valley Bank', ref: 'f-1' },
  ]);

  const desk = buildMorningDesk({ leads, shadowObservations: shadowObs, asOfDate: '2026-12-10' });
  assert.equal(desk.counts.totalLeads, 3);
  assert.equal(desk.calendar.bankQuarterEndWindowActive, true);
  assert.equal(desk.counts.ownershipDetectiveQueue, 1, 'recorded-only lead enters Ownership Detective Queue');
  assert.equal(desk.counts.passedOutOfBox, 1, '$40M lead passes out of box');
  assert.equal(desk.counts.actToday, 2);

  // Verified Phoenix lead should pair automatically with Desert Valley Bank's counsel in shadowMatches
  const sonoran = desk.buckets.actToday.find((x) => x.id === 'lead-verified-urgent');
  assert.ok(sonoran.shadowMatches.some((m) => m.firmName === 'Cactus Creditors Counsel LLP'));

  const text = renderMorningDesk(desk);
  assert.match(text, /SOURCER'S MORNING DESK/);
  assert.match(text, /PRIME BANK QUARTER-END WINDOW ACTIVE/);
  assert.match(text, /Cactus Creditors Counsel LLP/);
  assert.match(text, /OWNERSHIP DETECTIVE QUEUE/);
});
