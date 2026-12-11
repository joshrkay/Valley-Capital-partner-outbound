// Track 1 Sourcing — Sourcer's Morning Desk, 60-Second Basis Triage & Timing Engine (docs/sourcing-and-analysis.md).
// Automates a top CRE distressed-debt sourcer's daily workflow:
//   1. 60-second back-of-the-envelope basis & buy-box triage (don't waste a week on unworkable deals)
//   2. Game-theory timing triggers (bank quarter-end Call Report pressure, maturity wall, foreclosure countdown, cadence)
//   3. Ownership-first ("Who Owns What") detective queue
//   4. Shadow-network warm-route pairing (attorneys, receivers, active brokers, advisors, servicers)
//
// Pure deterministic code: zero LLM calls, zero network calls, never sends outreach, never touches restricted folders.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO } from './paths.mjs';
import { SECTORS, resolveMetro, resolveOwnershipChain } from './sourcing.mjs';
import { buildShadowNetwork } from './shadow-network.mjs';
import { readSignals } from './distress-signals.mjs';
import { applyStacksToLeads, signalsToLeads } from './distress-signals-match.mjs';

const BUYBOX_MIN_USD = 1_000_000;
const BUYBOX_MAX_USD = 25_000_000;

// [CONFIRM] Placeholder rough replacement / per-unit basis reference bands for 60-second screening.
const BASIS_BANDS = Object.freeze({
  hospitality: { unit: 'key', low: 80_000, base: 100_000, high: 120_000, minHealthyDebtYield: 0.105 },
  multifamily: { unit: 'unit', low: 120_000, base: 150_000, high: 180_000, minHealthyDebtYield: 0.085 },
  retail: { unit: 'sqft', low: 120, base: 150, high: 180, minHealthyDebtYield: 0.095 },
});

function safeReadJson(path) {
  if (!existsSync(path)) return null;
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; }
}

function parseYmd(s) {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(String(s).slice(0, 10))) return null;
  const d = new Date(`${String(s).slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

function formatYmd(d) {
  return d.toISOString().slice(0, 10);
}

function addDays(ymd, days) {
  const d = parseYmd(ymd);
  if (!d) return null;
  d.setUTCDate(d.getUTCDate() + days);
  return formatYmd(d);
}

function diffDays(fromYmd, toYmd) {
  const a = parseYmd(fromYmd);
  const b = parseYmd(toYmd);
  if (!a || !b) return null;
  return Math.round((b.getTime() - a.getTime()) / 86400000);
}

// Compute the next calendar quarter-end (Mar 31, Jun 30, Sep 30, Dec 31) on or after asOfDate.
export function nextQuarterEnd(asOfDate) {
  const d = parseYmd(asOfDate);
  if (!d) return null;
  const y = d.getUTCFullYear();
  const candidates = [`${y}-03-31`, `${y}-06-30`, `${y}-09-30`, `${y}-12-31`, `${y + 1}-03-31`];
  for (const c of candidates) {
    if (diffDays(asOfDate, c) >= 0) return c;
  }
  return `${y + 1}-03-31`;
}

// ---- 1. Timing & Game-Theory Engine ---------------------------------------------------------------------------------------------

export function computeTimingTriggers({
  asOfDate = '2026-12-10',
  maturityDate = null,
  foreclosureSaleDate = null,
  lastTouchDate = null,
  holderKind = 'bank',
  paymentStatus = null,
  signalStack = null,
}) {
  const qEnd = nextQuarterEnd(asOfDate);
  const daysToQuarterEnd = qEnd ? diffDays(asOfDate, qEnd) : null;
  // Prime bank quarter-end pressure window: 10 to 38 days before quarter-end (Call Report / non-accrual cleanup window)
  const inBankQuarterEndWindow = holderKind === 'bank' && daysToQuarterEnd !== null && daysToQuarterEnd >= 10 && daysToQuarterEnd <= 38;
  const nextBankWindowOpens = qEnd ? addDays(qEnd, -38) : null;

  const daysToMaturity = maturityDate ? diffDays(asOfDate, maturityDate) : null;
  const daysToSale = foreclosureSaleDate ? diffDays(asOfDate, foreclosureSaleDate) : null;

  let urgency = 'normal';
  const triggers = [];

  if (daysToSale !== null) {
    if (daysToSale <= 0) {
      urgency = 'urgent';
      triggers.push(`Foreclosure sale date (${foreclosureSaleDate}) reached/passed — check immediately whether asset reverted to OREO/REO.`);
    } else if (daysToSale <= 45) {
      urgency = 'urgent';
      triggers.push(`Foreclosure sale in ${daysToSale} days (${foreclosureSaleDate}) — imminent resolution window.`);
    } else if (daysToSale <= 120) {
      urgency = urgency === 'urgent' ? 'urgent' : 'high';
      triggers.push(`Foreclosure sale in ${daysToSale} days (${foreclosureSaleDate}) — active pre-sale workout window.`);
    }
  }

  if (daysToMaturity !== null) {
    if (daysToMaturity <= 0) {
      urgency = 'urgent';
      triggers.push(`Loan matured ${Math.abs(daysToMaturity)} days ago (${maturityDate}) — active maturity default / refi wall.`);
    } else if (daysToMaturity <= 90) {
      urgency = 'urgent';
      triggers.push(`Maturity cliff in ${daysToMaturity} days (${maturityDate}) — acute refi proceeds gap window.`);
    } else if (daysToMaturity <= 180) {
      urgency = urgency === 'urgent' ? 'urgent' : 'high';
      triggers.push(`Maturing in ${daysToMaturity} days (${maturityDate}) — prime pre-default outreach window.`);
    } else if (daysToMaturity <= 365) {
      triggers.push(`Maturing in ${daysToMaturity} days (${maturityDate}) — add to 6-to-12-month maturity watchlist.`);
    }
  }

  if (inBankQuarterEndWindow) {
    urgency = urgency === 'normal' ? 'high' : urgency;
    triggers.push(`Inside bank quarter-end pressure window (${daysToQuarterEnd} days to ${qEnd} Call Report cutoff).`);
  }

  const statusLower = String(paymentStatus ?? '').toLowerCase();
  if (['nonperforming', 'non-performing', 'in_foreclosure', 'late_90_plus', 'matured_nonperforming', 'reo', 'oreo'].includes(statusLower)) {
    urgency = urgency === 'normal' ? 'high' : urgency;
    triggers.push(`Active distress status: ${paymentStatus}.`);
  }

  // Recorded distress signals on the property (src/distress-signals-match.mjs stackSignals): a strong stack is a reason to move now.
  if (signalStack && signalStack.tier && signalStack.tier !== 'none') {
    if (signalStack.tier === 'strong' && urgency === 'normal') urgency = 'high';
    triggers.push(...(signalStack.desk?.signalTriggers ?? []));
  }

  // Game-theory cadence: never spam weekly; scale follow-up frequency with real deadline proximity
  const followUpCadenceDays = urgency === 'urgent' ? 14 : urgency === 'high' ? 30 : 45;
  const nextFollowUpDate = lastTouchDate ? addDays(lastTouchDate, followUpCadenceDays) : asOfDate;
  const daysUntilFollowUp = nextFollowUpDate ? diffDays(asOfDate, nextFollowUpDate) : 0;
  const followUpDueNow = daysUntilFollowUp !== null && daysUntilFollowUp <= 0;

  return {
    asOfDate,
    urgency,
    nextQuarterEnd: qEnd,
    daysToQuarterEnd,
    inBankQuarterEndWindow,
    nextBankWindowOpens,
    daysToMaturity,
    daysToSale,
    followUpCadenceDays,
    lastTouchDate,
    nextFollowUpDate,
    followUpDueNow,
    triggers,
  };
}

// ---- 2. 60-Second Back-of-the-Envelope Basis Triage -----------------------------------------------------------------------------

export function screenBasis60s({
  sector,
  metro,
  balance = null,
  size = null,
  noi = null,
  occupancy = null,
  pipOrCapex = 0,
  lien = 'first',
  capitalStructure = null,
  maturityDate = null,
  foreclosureSaleDate = null,
  paymentStatus = null,
  holderKind = 'bank',
  signalStack = null,
  asOfDate = '2026-12-10',
  metros = null,
  root = REPO,
}) {
  const metroList = metros ?? (safeReadJson(join(root, 'metros.json'))?.metros ?? []);
  const metroObj = metro ? resolveMetro(metroList, metro) : null;
  const isOreo = capitalStructure === 'oreo_fee_simple';
  const failReasons = [];
  const observations = [];

  if (!SECTORS.includes(sector)) failReasons.push(`Sector "${sector ?? 'unknown'}" is outside buy box (hospitality, multifamily, retail).`);
  if (!metroObj) failReasons.push(`Metro "${metro ?? 'unknown'}" is outside the 6 target metros.`);
  if (!isOreo && lien && String(lien).toLowerCase() !== 'first') failReasons.push(`Lien position "${lien}" is not first lien.`);

  const balNum = typeof balance === 'number' && Number.isFinite(balance) ? balance : null;
  const sizeNum = typeof size === 'number' && Number.isFinite(size) && size > 0 ? size : null;
  const noiNum = typeof noi === 'number' && Number.isFinite(noi) ? noi : null;
  const capexNum = typeof pipOrCapex === 'number' && Number.isFinite(pipOrCapex) && pipOrCapex > 0 ? pipOrCapex : 0;

  if (balNum !== null) {
    if (balNum < BUYBOX_MIN_USD) failReasons.push(`Balance $${balNum.toLocaleString('en-US')} is below $1M minimum buy box.`);
    if (balNum > BUYBOX_MAX_USD) failReasons.push(`Balance $${balNum.toLocaleString('en-US')} exceeds $25M maximum buy box.`);
  } else {
    observations.push('Balance not yet known — confirm UPB/price is within $1M–$25M.');
  }

  const band = BASIS_BANDS[sector] ?? null;
  const debtPerUnit = (balNum !== null && sizeNum !== null) ? Math.round(balNum / sizeNum) : null;
  const allInBasisPerUnit = (balNum !== null && sizeNum !== null) ? Math.round((balNum + capexNum) / sizeNum) : null;
  const goingInDebtYield = (noiNum !== null && balNum && balNum > 0) ? Math.round((noiNum / balNum) * 10000) / 10000 : null;

  let basisAssessment = 'unknown';
  let score = 50;

  if (band && allInBasisPerUnit !== null) {
    if (allInBasisPerUnit <= band.low) {
      basisAssessment = 'attractive_low_basis';
      score += 20;
      observations.push(`All-in basis $${allInBasisPerUnit.toLocaleString('en-US')}/${band.unit} sits at or below low reference band ($${band.low.toLocaleString('en-US')}/${band.unit}) — strong collateral cushion.`);
    } else if (allInBasisPerUnit <= band.high) {
      basisAssessment = 'in_band';
      score += 10;
      observations.push(`All-in basis $${allInBasisPerUnit.toLocaleString('en-US')}/${band.unit} is inside rough reference band ($${band.low.toLocaleString('en-US')}–$${band.high.toLocaleString('en-US')}/${band.unit}).`);
    } else {
      basisAssessment = 'heavy_over_leveraged';
      score += 5;
      observations.push(`Over-leveraged at par: $${allInBasisPerUnit.toLocaleString('en-US')}/${band.unit} exceeds high reference band ($${band.high.toLocaleString('en-US')}/${band.unit}) — requires a meaningful discount to UPB.`);
    }
    if (capexNum > 0 && debtPerUnit !== null) {
      observations.push(`Capex/PIP adds $${(allInBasisPerUnit - debtPerUnit).toLocaleString('en-US')}/${band.unit} on top of par debt basis ($${debtPerUnit.toLocaleString('en-US')}/${band.unit}).`);
    }
  }

  if (band && goingInDebtYield !== null) {
    if (goingInDebtYield <= 0) {
      score -= 10;
      observations.push(`Non-positive going-in debt yield (${(goingInDebtYield * 100).toFixed(1)}%) — severe operational distress or turnaround required.`);
    } else if (goingInDebtYield < band.minHealthyDebtYield) {
      score += 15;
      observations.push(`Low going-in debt yield (${(goingInDebtYield * 100).toFixed(1)}% vs. ${(band.minHealthyDebtYield * 100).toFixed(1)}% refi threshold) — strong refi proceeds gap / seller motivation.`);
    } else {
      observations.push(`Healthy going-in debt yield (${(goingInDebtYield * 100).toFixed(1)}%) — asset may still qualify for conventional refi unless maturity/capex blocks it.`);
    }
  }

  if (typeof occupancy === 'number' && Number.isFinite(occupancy)) {
    if (occupancy < 0.7) observations.push(`Depressed occupancy (${(occupancy * 100).toFixed(0)}%) — check whether distress is operational or submarket-wide.`);
  }

  const timing = computeTimingTriggers({ asOfDate, maturityDate, foreclosureSaleDate, holderKind, paymentStatus, signalStack });
  if (timing.urgency === 'urgent') score += 20;
  else if (timing.urgency === 'high') score += 10;

  score = Math.max(0, Math.min(100, score));

  let verdict = 'WATCH_TIMING';
  if (failReasons.length > 0) {
    verdict = 'PASS_OUT_OF_BOX';
    score = 0;
  } else if (timing.urgency === 'urgent' || (timing.urgency === 'high' && score >= 70)) {
    verdict = 'PRIORITY_CHASE';
  } else if (score >= 60) {
    verdict = 'WORK_NEXT';
  }

  return {
    verdict,
    screenScore: score,
    inBuyBox: failReasons.length === 0,
    failReasons,
    metro: metroObj ? { cbsa: metroObj.cbsa, label: metroObj.label, state: metroObj.state } : null,
    sector: sector ?? null,
    metrics: {
      balance: balNum,
      size: sizeNum,
      unit: band?.unit ?? null,
      debtPerUnit,
      allInBasisPerUnit,
      goingInDebtYield,
      basisAssessment,
    },
    timing,
    observations,
  };
}

// ---- 3. Auto-Collect Leads From OUTBOUND_DATA_DIR (Read-Only, Principal Context) ------------------------------------------------

export function collectLeadsFromDir(dir) {
  if (!dir || !existsSync(dir)) return [];
  const leads = [];

  // 1. EDGAR CMBS distressed / maturing loans
  const edgarDoc = safeReadJson(join(dir, 'sources', 'edgar', 'loans.json'));
  const cmbsList = Array.isArray(edgarDoc?.loans ?? edgarDoc) ? (edgarDoc?.loans ?? edgarDoc) : Object.values(edgarDoc?.loans ?? edgarDoc ?? {});
  for (const l of cmbsList) {
    if (!l || typeof l !== 'object') continue;
    const metro = Array.isArray(l.metros) ? l.metros[0] : l.metro;
    const sector = Array.isArray(l.sectors) ? l.sectors[0] : l.sector;
    if (!metro || !SECTORS.includes(sector)) continue;
    leads.push({
      id: String(l.key ?? `cmbs-${l.cik ?? 'x'}`),
      label: l.propertyName ?? l.trust ?? `CMBS Loan ${l.key ?? ''}`.trim(),
      sourceKind: 'edgar_cmbs',
      sector,
      metro: String(metro),
      balance: Number(l.balance) || null,
      size: Number(l.units ?? l.keys ?? l.sqft ?? l.size) || null,
      noi: Number(l.noi) || null,
      occupancy: typeof l.occupancy === 'number' ? l.occupancy : null,
      maturityDate: l.maturity ?? l.maturityDate ?? null,
      paymentStatus: l.status ?? ((l.signals ?? []).some((s) => (s.type ?? s) === 'special_servicing') ? 'nonperforming' : null),
      holderKind: 'trust',
      ownershipInput: {
        assetId: String(l.key ?? 'cmbs-lead'),
        holderKind: 'trust',
        cmbsTrustCik: l.cik ?? null,
        specialServicer: l.specialServicer ?? null,
        asOf: l.period ?? null,
      },
    });
  }

  // 2. County commercial foreclosure leads (loans/docs/*.json)
  const countyDir = join(dir, 'loans', 'docs');
  if (existsSync(countyDir)) {
    for (const f of readdirSync(countyDir).filter((x) => x.endsWith('.json'))) {
      const payload = safeReadJson(join(countyDir, f));
      const docs = Array.isArray(payload) ? payload : Object.values(payload?.documents ?? payload?.docs ?? {});
      for (const d of docs) {
        if (!d || d.scope?.lead !== true) continue;
        const sector = d.scope?.sector ?? d.property?.sector ?? d.sector;
        const metro = d.cbsa ?? d.property?.cbsa ?? d.metro;
        if (!SECTORS.includes(sector) || !metro) continue;
        leads.push({
          id: String(d.id ?? d.number ?? 'county-lead'),
          label: `County Foreclosure ${d.number ?? d.id ?? ''}`.trim(),
          sourceKind: 'county_notice',
          county: d.county ?? d.fips ?? d.property?.county ?? null,   // carried so a recorded signal can match by parcel, not only by owner name
          apn: d.apn ?? d.parcel ?? d.property?.apn ?? d.property?.parcel ?? null,
          sector,
          metro: String(metro),
          balance: Number(d.outstanding ?? d.amount ?? d.loan?.outstanding ?? d.loan?.amount) || null,
          size: Number(d.property?.units ?? d.property?.sqft ?? d.size) || null,
          foreclosureSaleDate: d.saleDate ?? d.foreclosure?.saleDate ?? null,
          paymentStatus: 'in_foreclosure',
          holderKind: 'bank',
          ownershipInput: {
            assetId: String(d.id ?? d.number ?? 'county-lead'),
            titleEntity: d.grantor ?? d.borrower ?? null,
            recordedLender: d.holder ?? d.beneficiary ?? d.lender ?? null,
            holderKind: 'bank',
          },
        });
      }
    }
  }

  return leads;
}

// ---- 4. Sourcer's Morning Desk --------------------------------------------------------------------------------------------------

export function buildMorningDesk({
  dir = null,
  leads = [],
  shadowObservations = [],
  asOfDate = '2026-12-10',
  metro = null,
  sector = null,
  limit = 20,
  root = REPO,
}) {
  const metros = safeReadJson(join(root, 'metros.json'))?.metros ?? [];
  const metroObj = metro ? resolveMetro(metros, metro) : null;
  if (metro && !metroObj) throw new Error(`Unknown metro "${metro}".`);
  if (sector && !SECTORS.includes(sector)) throw new Error(`Unknown sector "${sector}". Use hospitality, multifamily, or retail.`);

  const collected = [
    ...(dir ? collectLeadsFromDir(dir) : []),
    ...leads,
  ];
  // Recorded distress signals (tax delinquency, liens, receiverships, sale notices) are stacked onto the leads they match, and a
  // property with a strong stack that is not yet a lead enters as one, holder unknown, for the ownership queue.
  const signals = dir ? readSignals({ dir, asOfDate, metros }) : [];
  const allLeads = signals.length
    ? [...applyStacksToLeads({ leads: collected, signals, asOfDate, metros }).leads, ...signalsToLeads({ signals, leads: collected, asOfDate, metros }).leads]
    : collected;

  // Build Shadow Network in parallel so we can pair warm attorney/receiver/broker routes to today's leads
  const shadow = buildShadowNetwork({
    observations: shadowObservations,
    dir,
    metros,
    metro,
    sector,
    asOfDate,
    root,
  });

  const evaluated = [];
  for (const raw of allLeads) {
    if (!raw || typeof raw !== 'object') continue;
    const resolvedMetro = raw.metro ? resolveMetro(metros, raw.metro) : null;
    if (metroObj && (!resolvedMetro || resolvedMetro.cbsa !== metroObj.cbsa)) continue;
    if (sector && raw.sector !== sector) continue;

    const ownership = resolveOwnershipChain({
      assetId: raw.id ?? raw.label ?? 'lead',
      holderKind: raw.holderKind ?? 'bank',
      ...(raw.ownershipInput ?? {}),
    });

    const screen = screenBasis60s({
      sector: raw.sector,
      metro: raw.metro,
      balance: raw.balance ?? null,
      size: raw.size ?? null,
      noi: raw.noi ?? null,
      occupancy: raw.occupancy ?? null,
      pipOrCapex: raw.pipOrCapex ?? 0,
      lien: raw.lien ?? 'first',
      capitalStructure: ownership.capitalStructure,
      maturityDate: raw.maturityDate ?? null,
      foreclosureSaleDate: raw.foreclosureSaleDate ?? null,
      paymentStatus: raw.paymentStatus ?? null,
      holderKind: raw.holderKind ?? 'bank',
      signalStack: raw.signalStack ?? null,
      asOfDate,
      metros,
      root,
    });

    const timing = computeTimingTriggers({
      asOfDate,
      maturityDate: raw.maturityDate ?? null,
      foreclosureSaleDate: raw.foreclosureSaleDate ?? null,
      lastTouchDate: raw.lastTouchDate ?? null,
      holderKind: raw.holderKind ?? 'bank',
      paymentStatus: raw.paymentStatus ?? null,
      signalStack: raw.signalStack ?? null,
    });

    // Match any shadow-network firms connected to this lead's lender or metro+sector
    const holderName = String(ownership.handoffBlock.currentHolder ?? '').toLowerCase();
    const matchedShadow = shadow.firms.filter((f) =>
      (holderName && holderName !== 'unknown' && f.lendersSeen.some((l) => holderName.includes(l.toLowerCase()) || l.toLowerCase().includes(holderName)))
      || (resolvedMetro && f.metroCodes.includes(resolvedMetro.cbsa) && (!raw.sector || f.sectors.includes(raw.sector)))
    ).slice(0, 3);

    const recommendedSeat = ownership.capitalStructure === 'cmbs_trust'
      ? 'servicer'
      : ownership.capitalStructure === 'fdic_receivership'
        ? 'advisor'
        : 'special_assets';

    evaluated.push({
      id: raw.id ?? raw.label ?? 'lead',
      label: raw.label ?? raw.id ?? 'Unnamed Lead',
      sourceKind: raw.sourceKind ?? 'manual',
      sector: raw.sector,
      metro: resolvedMetro ? { cbsa: resolvedMetro.cbsa, label: resolvedMetro.label, state: resolvedMetro.state } : { cbsa: raw.metro, label: raw.metro, state: null },
      ownership: {
        capitalStructure: ownership.capitalStructure,
        verificationStatus: ownership.verificationStatus,
        currentHolder: ownership.handoffBlock.currentHolder,
        titleEntity: ownership.handoffBlock.titleEntity,
        primaryDecisionSeats: ownership.handoffBlock.primaryDecisionSeats,
        verificationGaps: ownership.verificationGaps,
      },
      screen,
      timing,
      signalStack: raw.signalStack ?? null,
      shadowMatches: matchedShadow.map((f) => ({ key: f.key, firmName: f.firmName, kind: f.kind, score: f.score })),
      recommendedOutreach: {
        seat: recommendedSeat,
        command: `npm run outbound -- veteran linkedin --seat ${recommendedSeat} --metro "${resolvedMetro?.label ?? 'Austin'}" --sector ${SECTORS.includes(raw.sector) ? raw.sector : 'all'} --stage connect`,
      },
    });
  }

  evaluated.sort((a, b) => b.screen.screenScore - a.screen.screenScore || a.id.localeCompare(b.id));

  // Split into the 4 actionable Morning Desk buckets
  const actToday = [];
  const ownershipDetectiveQueue = [];
  const watchlist = [];
  const passedOutOfBox = [];

  for (const item of evaluated) {
    if (item.sourceKind === 'distress_signal' && !SECTORS.includes(item.sector)) {
      // A property known only from recorded signals: the sector is the first thing to find out, so it is work, not a pass.
      ownershipDetectiveQueue.push(item);
    } else if (!item.screen.inBuyBox) {
      passedOutOfBox.push(item);
    } else if (item.ownership.verificationStatus !== 'verified_current') {
      ownershipDetectiveQueue.push(item);
      if (item.screen.verdict === 'PRIORITY_CHASE' || item.timing.followUpDueNow) actToday.push(item);
    } else if (item.screen.verdict === 'PRIORITY_CHASE' || item.timing.followUpDueNow || item.screen.verdict === 'WORK_NEXT') {
      actToday.push(item);
    } else {
      watchlist.push(item);
    }
  }

  const qEnd = nextQuarterEnd(asOfDate);
  const daysToQ = qEnd ? diffDays(asOfDate, qEnd) : null;

  return {
    track: 'sourcing_morning_desk',
    asOfDate,
    calendar: {
      nextQuarterEnd: qEnd,
      daysToQuarterEnd: daysToQ,
      bankQuarterEndWindowActive: daysToQ !== null && daysToQ >= 10 && daysToQ <= 38,
    },
    counts: {
      totalLeads: evaluated.length,
      actToday: actToday.length,
      ownershipDetectiveQueue: ownershipDetectiveQueue.length,
      shadowWarmRoutes: shadow.firms.length,
      watchlist: watchlist.length,
      passedOutOfBox: passedOutOfBox.length,
    },
    buckets: {
      actToday: actToday.slice(0, limit),
      ownershipDetectiveQueue: ownershipDetectiveQueue.slice(0, limit),
      shadowWarmRoutes: shadow.firms.slice(0, limit),
      watchlist: watchlist.slice(0, limit),
      passedOutOfBox: passedOutOfBox.slice(0, limit),
    },
  };
}

// ---- Plain-text CLI renderers ----------------------------------------------------------------------------------------------------

const fmtUsd = (n) => (typeof n === 'number' ? `$${n.toLocaleString('en-US', { maximumFractionDigits: 0 })}` : 'n/a');

export function renderBasisScreen(s) {
  const lines = [
    `=== 60-SECOND BASIS TRIAGE: ${s.verdict} (Score ${s.screenScore}/100) ===`,
    `Target: ${(s.sector ?? 'unknown').toUpperCase()} | ${s.metro ? `${s.metro.label}, ${s.metro.state}` : 'out-of-metro'} | Buy box: ${s.inBuyBox ? 'PASS' : 'FAIL'}`,
  ];
  if (s.failReasons.length) {
    lines.push('Out-of-box reasons:');
    for (const r of s.failReasons) lines.push(`  - ${r}`);
  }
  lines.push(
    `Metrics: Balance ${fmtUsd(s.metrics.balance)} | Debt basis ${s.metrics.debtPerUnit ? `${fmtUsd(s.metrics.debtPerUnit)}/${s.metrics.unit}` : 'n/a'} | All-in basis ${s.metrics.allInBasisPerUnit ? `${fmtUsd(s.metrics.allInBasisPerUnit)}/${s.metrics.unit}` : 'n/a'} | Going-in DY ${s.metrics.goingInDebtYield !== null ? `${(s.metrics.goingInDebtYield * 100).toFixed(1)}%` : 'n/a'}`,
    `Timing: Urgency ${s.timing.urgency.toUpperCase()} | Next quarter-end ${s.timing.nextQuarterEnd} (${s.timing.daysToQuarterEnd}d) | Cadence ${s.timing.followUpCadenceDays}d`,
  );
  if (s.timing.triggers.length) {
    lines.push('Timing triggers:');
    for (const t of s.timing.triggers) lines.push(`  - ${t}`);
  }
  if (s.observations.length) {
    lines.push('Veteran notes:');
    for (const o of s.observations) lines.push(`  - ${o}`);
  }
  return lines.join('\n');
}

export function renderMorningDesk(desk) {
  const lines = [
    `=== TRACK 1 SOURCING: SOURCER'S MORNING DESK (${desk.asOfDate}) ===`,
    `Calendar: Next quarter-end ${desk.calendar.nextQuarterEnd} (${desk.calendar.daysToQuarterEnd}d)${desk.calendar.bankQuarterEndWindowActive ? ' — PRIME BANK QUARTER-END WINDOW ACTIVE' : ''}`,
    `Summary: ${desk.counts.totalLeads} lead(s) | Act Today: ${desk.counts.actToday} | Ownership Detective: ${desk.counts.ownershipDetectiveQueue} | Shadow Routes: ${desk.counts.shadowWarmRoutes} | Watchlist: ${desk.counts.watchlist} | Out-of-Box: ${desk.counts.passedOutOfBox}`,
    '',
  ];

  lines.push(`1. ACT TODAY (${desk.buckets.actToday.length}):`);
  if (!desk.buckets.actToday.length) lines.push('   - No urgent leads in queue.');
  for (const i of desk.buckets.actToday) {
    lines.push(`   - [${i.screen.verdict} | ${i.timing.urgency.toUpperCase()}] ${i.label} (${i.sector}, ${i.metro.label}) — ${fmtUsd(i.screen.metrics.balance)}`);
    lines.push(`     Holder: ${i.ownership.currentHolder} (${i.ownership.capitalStructure} | ${i.ownership.verificationStatus})`);
    if (i.timing.triggers.length) lines.push(`     Why now: ${i.timing.triggers[0]}`);
    if (i.shadowMatches.length) lines.push(`     Warm shadow route: ${i.shadowMatches.map((s) => `${s.firmName} (${s.kind})`).join(', ')}`);
    lines.push(`     Touch prep: ${i.recommendedOutreach.command}`);
  }

  lines.push('', `2. OWNERSHIP DETECTIVE QUEUE — PROVE WHO OWNS WHAT BEFORE ANALYSIS (${desk.buckets.ownershipDetectiveQueue.length}):`);
  if (!desk.buckets.ownershipDetectiveQueue.length) lines.push('   - All in-box leads have verified current holders.');
  for (const i of desk.buckets.ownershipDetectiveQueue) {
    lines.push(`   - ${i.label} (${i.metro.label}, ${i.sector}) — status: ${i.ownership.verificationStatus}`);
    lines.push(`     Next check: ${i.ownership.verificationGaps[0] ?? 'Verify current holder and title.'}`);
  }

  lines.push('', `3. SHADOW NETWORK — TOP ATTORNEYS, RECEIVERS, BROKERS & ADVISORS TO CALL (${desk.buckets.shadowWarmRoutes.length}):`);
  if (!desk.buckets.shadowWarmRoutes.length) lines.push('   - No shadow-network firms extracted yet.');
  for (const f of desk.buckets.shadowWarmRoutes.slice(0, 8)) {
    lines.push(`   - [${f.priority}] ${f.firmName} (${f.kindLabel}, score ${f.score}) — ${f.observationsCount} record(s), ${f.uniqueLendersCount} lender link(s)`);
    lines.push(`     Angle: ${f.veteranAngle}`);
  }

  if (desk.buckets.watchlist.length) {
    lines.push('', `4. WATCHLIST / FUTURE CADENCE (${desk.buckets.watchlist.length}):`);
    for (const i of desk.buckets.watchlist) {
      lines.push(`   - ${i.label} (${i.metro.label}, ${i.sector}) — next follow-up ${i.timing.nextFollowUpDate} (every ${i.timing.followUpCadenceDays}d)`);
    }
  }

  if (desk.buckets.passedOutOfBox.length) {
    lines.push('', `5. PASSED — OUT OF BUY BOX (${desk.buckets.passedOutOfBox.length}):`);
    for (const i of desk.buckets.passedOutOfBox) {
      lines.push(`   - ${i.label}: ${i.screen.failReasons.join(' ')}`);
    }
  }

  return lines.join('\n');
}
