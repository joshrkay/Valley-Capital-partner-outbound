// Track 2: Underwriting Analysis engine (docs/sourcing-and-analysis.md).
// Strictly separate from Track 1 sourcing and from all outreach/model-facing code.
// Pure deterministic math + playbook readiness/kill-switch checks + agent blueprints.
// Consumes ONLY a validated Sourcing Handoff Packet (schemaVersion "1.0"); never touches private data folders directly or calls any model.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO } from './paths.mjs';
import { SECTORS, validateHandoffPacket } from './sourcing.mjs';

export function loadAnalysisPlaybooks(root = REPO) {
  const playbooks = JSON.parse(readFileSync(join(root, 'analysis-playbooks.json'), 'utf8'));
  const metrosDoc = JSON.parse(readFileSync(join(root, 'metros.json'), 'utf8'));
  if (!playbooks.assumptions || !playbooks.sectorPlaybooks || !playbooks.agentArchitecture) {
    throw new Error('analysis-playbooks.json is missing required assumptions, sectorPlaybooks, or agentArchitecture.');
  }
  return { playbooks, metros: metrosDoc.metros ?? [] };
}

const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const round6 = (n) => Math.round((n + Number.EPSILON) * 1e6) / 1e6;

function factVal(facts, key) {
  const f = facts?.[key];
  return f ? f.value : null;
}

function numVal(facts, key) {
  const v = factVal(facts, key);
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function daysBetween(olderYmd, newerYmd) {
  const a = Date.parse(`${olderYmd}T00:00:00Z`);
  const b = Date.parse(`${newerYmd}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.floor((b - a) / 86400000);
}

function annualDebtConstant(rate, amortYears) {
  const r = rate / 12;
  const n = amortYears * 12;
  if (r <= 0 || n <= 0) return 0;
  const monthly = r / (1 - Math.pow(1 + r, -n));
  return monthly * 12;
}

function pvCashFlows(flows, annualReturn) {
  let sum = 0;
  for (const { month, amount } of flows) {
    sum += amount * Math.pow(1 + annualReturn, -month / 12);
  }
  return sum;
}

const OWNERSHIP_ANALYSIS_NOTES = Object.freeze({
  bank_whole_loan: 'Bank whole first-lien loan: bid capped at total payoff owed; seller motivation tracks non-accrual/reserve pressure and quarterly Call Report timing.',
  sba_504_first_lien: 'SBA 504 structure (~50% bank 1st lien + ~40% CDC/SBA 2nd lien): low original senior LTV but verify current 1st-lien UPB and SBA/CDC notice & intercreditor terms.',
  cmbs_trust: 'Securitized CMBS trust: Special Servicer controls resolution subject to PSA/REMIC rules, Appraisal Reduction Amounts (ARA), and B-piece consent; modifications are constrained.',
  debt_fund_bridge_clo: 'Debt fund / bridge / CRE CLO lender: floating-rate maturity/rate-cap burn and warehouse/repo line pressure can accelerate DPO or note-sale timing.',
  fdic_receivership: 'FDIC receivership: formal sealed-bid / pool sale via retained advisor with strict bidder qualification and no borrower contact.',
  oreo_fee_simple: 'Lender-owned OREO/REO (Fee-Simple Real Estate): NO loan balance cap and NO foreclosure delay — underwrite as a direct property purchase net of carry, capex/PIP, and title clearance.',
  unknown_or_unverified: 'Ownership & current holder chain NOT verified — treat all outputs as preliminary until Sourcing proves who owns title and who holds the debt.',
});

function computeScenario({
  sector,
  state,
  size,
  noi,
  balance,
  owed,
  rate,
  interestOnly,
  isOreo = false,
  assumptions,
  capRateDelta = 0,
  noiMultiplier = 1.0,
  extraForeclosureMonths = 0,
}) {
  const secCfg = assumptions.sectors[sector];
  const targetR = assumptions.targetUnleveredReturn;
  const capBase = secCfg.capRateBase + capRateDelta;
  const capLow = capBase + secCfg.capRateSpread;
  const capHigh = capBase - secCfg.capRateSpread;

  const adjNoi = noi !== null ? noi * noiMultiplier : null;
  const reserves = size !== null ? size * secCfg.annualReservePerUnit : null;
  const ncf = adjNoi !== null && reserves !== null ? adjNoi - reserves : null;

  const incomeValue = (ncf !== null && ncf > 0 && capHigh > 0)
    ? { low: round2(ncf / capLow), base: round2(ncf / capBase), high: round2(ncf / capHigh) }
    : null;

  const perUnitValue = size !== null
    ? { low: round2(size * secCfg.perUnitLow), base: round2(size * secCfg.perUnitBase), high: round2(size * secCfg.perUnitHigh) }
    : null;

  const baseValue = incomeValue ? incomeValue.base : (perUnitValue ? perUnitValue.base : null);
  const baseValueMethod = incomeValue ? 'income' : (perUnitValue ? 'per_unit_fallback' : null);
  const claimCap = owed !== null ? owed : balance;
  const claimBasis = owed !== null ? 'total_owed_payoff' : (balance !== null ? 'loan_balance_only' : null);

  // Position metrics
  const ltv = (balance !== null && baseValue && baseValue > 0) ? round6(balance / baseValue) : null;
  const debtYield = (ncf !== null && balance && balance > 0) ? round6(ncf / balance) : null;
  const annualDebtService = (balance !== null && rate !== null)
    ? round2(interestOnly ? balance * rate : balance * annualDebtConstant(rate, assumptions.currentLoanAmortYears))
    : null;
  const dscr = (ncf !== null && annualDebtService && annualDebtService > 0) ? round6(ncf / annualDebtService) : null;

  // Refinancing test
  let refi = { status: 'missing_inputs', reason: 'Requires NCF, base value, and loan balance/payoff.' };
  if (ncf !== null && baseValue !== null && claimCap !== null) {
    const refiConst = annualDebtConstant(assumptions.refiRate, assumptions.refiAmortYears);
    const maxByDscr = ncf > 0 ? ncf / (secCfg.refiMinDscr * refiConst) : 0;
    const maxByLtv = assumptions.refiMaxLtv * baseValue;
    const maxNewLoan = Math.max(0, Math.min(maxByDscr, maxByLtv));
    const shortfall = Math.max(0, claimCap - maxNewLoan);
    refi = {
      status: 'computed',
      maxNewLoan: round2(maxNewLoan),
      bindingConstraint: maxByDscr <= maxByLtv ? 'dscr' : 'ltv',
      claimTested: round2(claimCap),
      shortfall: round2(shortfall),
    };
  }

  // Exit 1: Discounted Payoff (DPO)
  let dpo = { status: 'missing_inputs', reason: 'Requires base value and loan balance/payoff.' };
  if (baseValue !== null && claimCap !== null) {
    const cfg = assumptions.exits.dpo;
    const grossPayoff = Math.min(claimCap, cfg.payoffPctOfBase * baseValue);
    const netAtExit = grossPayoff * (1 - cfg.costPct);
    const bid = pvCashFlows([
      { month: 0, amount: -cfg.fixedCost },
      { month: cfg.months, amount: netAtExit },
    ], targetR);
    dpo = {
      status: bid > 0 ? 'computed' : 'no_viable_bid',
      months: cfg.months,
      grossProceeds: round2(grossPayoff),
      cappedAtClaim: grossPayoff === claimCap,
      maxBid: bid > 0 ? round2(bid) : null,
      pctOfBalance: bid > 0 && balance ? round6(bid / balance) : null,
      pctOfBaseValue: bid > 0 && baseValue ? round6(bid / baseValue) : null,
    };
  }

  // Exit 2: Modify & Hold
  let modify = { status: 'missing_inputs', reason: 'Requires NCF, base value, and loan balance/payoff.' };
  if (ncf !== null && baseValue !== null && claimCap !== null && balance !== null) {
    const cfg = assumptions.exits.modify;
    const monthlyInterestTarget = (balance * cfg.rate) / 12;
    const monthlyPropertyCap = Math.max(0, ncf / 12);
    const monthlyCollected = Math.min(monthlyInterestTarget, monthlyPropertyCap);
    const monthlyServicing = (balance * cfg.servicingPctPerYear) / 12;
    const refiCap = refi.status === 'computed' ? refi.maxNewLoan : 0;
    const exitPayoff = Math.min(claimCap, refiCap);
    const flows = [{ month: 0, amount: -cfg.fixedCost }];
    for (let m = 1; m <= cfg.holdMonths; m++) {
      flows.push({ month: m, amount: monthlyCollected - monthlyServicing + (m === cfg.holdMonths ? exitPayoff : 0) });
    }
    const bid = pvCashFlows(flows, targetR);
    modify = {
      status: bid > 0 ? 'computed' : 'no_viable_bid',
      months: cfg.holdMonths,
      monthlyNetCarry: round2(monthlyCollected - monthlyServicing),
      exitPayoff: round2(exitPayoff),
      maxBid: bid > 0 ? round2(bid) : null,
      pctOfBalance: bid > 0 && balance ? round6(bid / balance) : null,
      pctOfBaseValue: bid > 0 && baseValue ? round6(bid / baseValue) : null,
    };
  }

  // Exit 3: Foreclose, Take Title & Sell (REO)
  const stCfg = state ? assumptions.states[state] : null;
  let foreclose = { status: 'missing_inputs', reason: !stCfg ? `State foreclosure timeline/legal cost unavailable for "${state ?? 'unknown'}".` : 'Requires base value and loan balance/payoff.' };
  if (stCfg && baseValue !== null && claimCap !== null) {
    const cfg = assumptions.exits.foreclose;
    const totalMonths = stCfg.foreclosureMonths + extraForeclosureMonths + cfg.marketingMonths;
    const monthlyCarry = (baseValue * cfg.carryPctPerYear) / 12;
    const grossSale = cfg.salePctOfBase * baseValue;
    const netProceeds = Math.min(claimCap, grossSale * (1 - cfg.sellPct));
    const flows = [{ month: 0, amount: -stCfg.legalCost }];
    for (let m = 1; m <= totalMonths; m++) {
      flows.push({ month: m, amount: -monthlyCarry + (m === totalMonths ? netProceeds : 0) });
    }
    const bid = pvCashFlows(flows, targetR);
    foreclose = {
      status: bid > 0 ? 'computed' : 'no_viable_bid',
      months: totalMonths,
      legalCost: stCfg.legalCost,
      netProceeds: round2(netProceeds),
      cappedAtClaim: netProceeds === claimCap,
      maxBid: bid > 0 ? round2(bid) : null,
      pctOfBalance: bid > 0 && balance ? round6(bid / balance) : null,
      pctOfBaseValue: bid > 0 && baseValue ? round6(bid / baseValue) : null,
    };
  }

  // Exit 4 (when lender already took title — OREO/REO fee-simple purchase): no foreclosure delay, no loan-balance cap
  let oreoDirect = null;
  if (isOreo) {
    if (baseValue !== null) {
      const cfg = assumptions.exits.foreclose;
      const totalMonths = cfg.marketingMonths + extraForeclosureMonths;
      const monthlyCarry = (baseValue * cfg.carryPctPerYear) / 12;
      const netProceeds = cfg.salePctOfBase * baseValue * (1 - cfg.sellPct);
      const flows = [];
      for (let m = 1; m <= totalMonths; m++) {
        flows.push({ month: m, amount: -monthlyCarry + (m === totalMonths ? netProceeds : 0) });
      }
      const bid = pvCashFlows(flows, targetR);
      oreoDirect = {
        status: bid > 0 ? 'computed' : 'no_viable_bid',
        months: totalMonths,
        netProceeds: round2(netProceeds),
        maxBid: bid > 0 ? round2(bid) : null,
        pctOfBaseValue: bid > 0 && baseValue ? round6(bid / baseValue) : null,
      };
    } else {
      oreoDirect = { status: 'missing_inputs', reason: 'Requires base value (NOI or property size).' };
    }
  }

  const viableBids = (isOreo ? [oreoDirect?.maxBid] : [dpo.maxBid, modify.maxBid, foreclose.maxBid]).filter((x) => typeof x === 'number' && x > 0);
  return {
    capRateBase: round6(capBase),
    ncf: ncf !== null ? round2(ncf) : null,
    reserves: reserves !== null ? round2(reserves) : null,
    incomeValue,
    perUnitValue,
    baseValue,
    baseValueMethod,
    claimCap: isOreo ? null : (claimCap !== null ? round2(claimCap) : null),
    claimBasis: isOreo ? 'oreo_no_loan_cap' : claimBasis,
    position: { ltv, dscr, debtYield, annualDebtService, refi },
    exits: isOreo
      ? { oreoDirect, dpo: { status: 'not_applicable', reason: 'Asset is already OREO/REO fee-simple.' }, modify: { status: 'not_applicable', reason: 'Asset is already OREO/REO fee-simple.' }, foreclose: { status: 'not_applicable', reason: 'Foreclosure already completed (OREO/REO).' } }
      : { dpo, modify, foreclose },
    bidRange: viableBids.length ? { low: Math.min(...viableBids), high: Math.max(...viableBids) } : null,
  };
}

export function evaluatePacket({ packet, playbooks, metros = [], asOfDate = '2026-12-10' }) {
  const validation = validateHandoffPacket(packet);
  if (!validation.ok) {
    return {
      ok: false,
      track: 'analysis',
      validation,
      reason: 'Sourcing Handoff Packet failed validation; analysis refused before running math.',
    };
  }

  const sector = packet.sector;
  const playbook = playbooks.sectorPlaybooks[sector];
  const assumptions = playbooks.assumptions;
  const metroObj = metros.find((m) => String(m.cbsa) === String(packet.metro)) ?? null;
  const state = packet.state ?? metroObj?.state ?? null;
  const facts = packet.facts;

  // 1. Sourcing readiness audit (before trusting numbers)
  const missingRequired = playbook.requiredFacts.filter((k) => !(k in facts));
  const missingCriticalSector = playbook.criticalSectorFacts.filter((k) => !(k in facts));
  const staleFacts = [];
  const estimateFacts = [];
  for (const [k, f] of Object.entries(facts)) {
    const age = daysBetween(f.asOf, asOfDate);
    if (age !== null && age > playbooks.stalenessDays) staleFacts.push({ field: k, asOf: f.asOf, ageDays: age });
    if (f.source === 'principal_estimate') estimateFacts.push(k);
  }
  const totalTracked = playbook.requiredFacts.length + playbook.criticalSectorFacts.length;
  const presentTracked = totalTracked - missingRequired.length - missingCriticalSector.length;
  const completenessPct = Math.round((presentTracked / totalTracked) * 100);

  // 2. Ownership & holder context from Track 1 Sourcing
  const ownership = packet.ownership ?? null;
  const capitalStructure = ownership?.capitalStructure ?? 'unknown_or_unverified';
  const isOreo = capitalStructure === 'oreo_fee_simple';
  const ownershipContext = {
    capitalStructure,
    verificationStatus: ownership?.verificationStatus ?? 'unknown',
    titleEntity: ownership?.titleEntity ?? 'unknown',
    currentHolder: ownership?.currentHolder ?? 'unknown',
    primaryDecisionSeats: ownership?.primaryDecisionSeats ?? [],
    analysisImplication: OWNERSHIP_ANALYSIS_NOTES[capitalStructure] ?? OWNERSHIP_ANALYSIS_NOTES.unknown_or_unverified,
  };

  // 3. Deterministic base scenario
  const baseInputs = {
    sector,
    state,
    size: numVal(facts, 'property_size'),
    noi: numVal(facts, 'noi_t12'),
    balance: numVal(facts, 'loan_balance'),
    owed: numVal(facts, 'total_owed_payoff'),
    rate: numVal(facts, 'loan_rate'),
    interestOnly: Boolean(factVal(facts, 'interest_only')),
    isOreo,
    assumptions,
  };
  const baseRun = computeScenario(baseInputs);

  // 4. Stress test matrix
  const stressTests = assumptions.stressScenarios.map((sc) => {
    const run = computeScenario({
      ...baseInputs,
      capRateDelta: sc.capRateDelta,
      noiMultiplier: sc.noiMultiplier,
      extraForeclosureMonths: sc.extraForeclosureMonths,
    });
    return {
      id: sc.id,
      label: sc.label,
      baseValue: run.baseValue,
      dpoMaxBid: run.exits.dpo.maxBid ?? null,
      modifyMaxBid: run.exits.modify.maxBid ?? null,
      forecloseMaxBid: isOreo ? (run.exits.oreoDirect?.maxBid ?? null) : (run.exits.foreclose.maxBid ?? null),
      forecloseMonths: isOreo ? (run.exits.oreoDirect?.months ?? null) : (run.exits.foreclose.months ?? null),
    };
  });

  // 5. Credit kill-switches (including ownership verification gate)
  const triggeredFlags = [];
  if (!ownership || ownership.verificationStatus !== 'verified_current') {
    triggeredFlags.push({
      id: 'unverified_holder_chain',
      severity: 'warn',
      description: `Ownership/holder chain is "${ownership?.verificationStatus ?? 'missing'}" — confirm who owns title and who holds the note in Track 1 Sourcing before any live bid.`,
    });
  }
  const lienVal = factVal(facts, 'lien_position');
  for (const ks of playbook.killSwitches) {
    if (ks.check === 'lien_not_first' && !isOreo && lienVal && String(lienVal).toLowerCase() !== 'first') {
      triggeredFlags.push({ id: ks.id, severity: ks.severity, description: ks.description });
    } else if (ks.check === 'ncf_non_positive' && baseRun.ncf !== null && baseRun.ncf <= 0) {
      triggeredFlags.push({ id: ks.id, severity: ks.severity, description: ks.description });
    } else if (ks.check === 'missing_field' && !(ks.field in facts)) {
      triggeredFlags.push({ id: ks.id, severity: ks.severity, description: ks.description });
    }
  }
  const hasHardStop = triggeredFlags.some((f) => f.severity === 'hard');
  const provisional = (assumptions.confirmed ?? []).length === 0 || !packet.sourcingSignoff || ownershipContext.verificationStatus !== 'verified_current';

  // 5. Allowed-number registry for code-verifying any downstream Red-Team / IC Memo agent
  const allowedNumbers = {
    loan_balance: baseInputs.balance,
    total_owed_payoff: baseInputs.owed,
    noi_t12: baseInputs.noi,
    property_size: baseInputs.size,
    ncf: baseRun.ncf,
    base_value: baseRun.baseValue,
    ltv: baseRun.position.ltv,
    dscr: baseRun.position.dscr,
    debt_yield: baseRun.position.debtYield,
    dpo_max_bid: baseRun.exits.dpo.maxBid,
    modify_max_bid: baseRun.exits.modify.maxBid,
    foreclose_max_bid: baseRun.exits.foreclose.maxBid,
  };

  return {
    ok: true,
    track: 'analysis',
    assetId: packet.assetId,
    sector,
    metro: metroObj ? { cbsa: metroObj.cbsa, label: metroObj.label, state: metroObj.state } : { cbsa: packet.metro, label: packet.metro, state },
    holderKind: packet.holderKind,
    ownershipContext,
    provisional,
    disclaimer: 'Highest bid meeting target unlevered return under explicit assumptions. Not investment advice or a bid recommendation.',
    readiness: {
      completenessPct,
      missingRequired,
      missingCriticalSector,
      staleFacts,
      estimateFacts,
      validationWarnings: validation.warnings,
      sourcingSignedOff: Boolean(packet.sourcingSignoff),
    },
    killSwitches: {
      hasHardStop,
      flags: triggeredFlags,
    },
    baseRun,
    stressTests,
    diligenceQuestions: playbook.diligenceQuestions,
    downstreamAgentContract: {
      agentId: 'analysis-redteam-ic-memo',
      allowedNumbers,
      mustNotComputeOwnMath: true,
      mustCiteFactEvidenceRefs: Object.keys(facts),
    },
  };
}

export function getAgentBlueprint({ playbooks, sector = null }) {
  if (sector && !SECTORS.includes(sector)) throw new Error(`Unknown sector "${sector}". Use one of: ${SECTORS.join(', ')}.`);
  const pb = sector ? { [sector]: playbooks.sectorPlaybooks[sector] } : playbooks.sectorPlaybooks;
  return {
    separationPrinciple: playbooks.agentArchitecture.separationPrinciple,
    tracks: playbooks.agentArchitecture.tracks,
    sectorPlaybooks: pb,
  };
}

// ---- Plain-text CLI renderers ----------------------------------------------------------------------------------------------------

const fmtMoney = (n) => (typeof n === 'number' ? `$${n.toLocaleString('en-US', { maximumFractionDigits: 0 })}` : 'n/a');
const fmtPct = (n) => (typeof n === 'number' ? `${(n * 100).toFixed(1)}%` : 'n/a');

export function renderAnalysisPlaybooks(playbooks, sector = null) {
  const keys = sector ? [sector] : SECTORS;
  const lines = ['=== TRACK 2: UNDERWRITING ANALYSIS PLAYBOOKS ===', ''];
  for (const k of keys) {
    const p = playbooks.sectorPlaybooks[k];
    if (!p) continue;
    lines.push(`${p.title} (${k})`);
    lines.push(`  Required inputs: ${p.requiredFacts.join(', ')}`);
    lines.push(`  Critical sector inputs: ${p.criticalSectorFacts.join(', ')}`);
    lines.push('  Value drivers:');
    for (const v of p.valueDrivers) lines.push(`    - ${v}`);
    lines.push('  Kill switches:');
    for (const ks of p.killSwitches) lines.push(`    - [${ks.severity.toUpperCase()}] ${ks.id}: ${ks.description}`);
    lines.push('  Core diligence questions:');
    for (const q of p.diligenceQuestions) lines.push(`    - ${q}`);
    lines.push('');
  }
  return lines.join('\n').trimEnd();
}

export function renderAgentBlueprint(bp) {
  const lines = [
    '=== TWO-TRACK AGENT ARCHITECTURE (SOURCING vs. ANALYSIS) ===',
    bp.separationPrinciple,
    '',
  ];
  for (const t of bp.tracks) {
    lines.push(`TRACK ${t.priority}: ${t.track.toUpperCase()}`);
    for (const a of t.agents) {
      lines.push(`  - ${a.name} (${a.id} | ${a.type})`);
      lines.push(`    Owns: ${a.owns}`);
      lines.push(`    Guardrails: ${a.neverDoes.join('; ')}`);
      lines.push(`    Outputs: ${a.outputs}`);
    }
    lines.push('');
  }
  return lines.join('\n').trimEnd();
}

export function renderAnalysisEvaluation(ev) {
  if (!ev.ok) {
    return `Analysis REFUSED (invalid Sourcing Handoff Packet):\n${ev.validation.errors.map((e) => `- ${e}`).join('\n')}`;
  }
  const b = ev.baseRun;
  const lines = [
    `=== TRACK 2: UNDERWRITING ANALYSIS (${ev.assetId}) ===`,
    `${ev.sector.toUpperCase()} | ${ev.metro.label}, ${ev.metro.state ?? 'n/a'} | Holder: ${ev.holderKind}${ev.provisional ? ' | PROVISIONAL (placeholder assumptions or unsigned handoff)' : ''}`,
    ev.disclaimer,
    '',
    `Sourcing ownership context: ${ev.ownershipContext.capitalStructure} (${ev.ownershipContext.verificationStatus}) | Title: ${ev.ownershipContext.titleEntity} | Holder: ${ev.ownershipContext.currentHolder}`,
    `  Implication: ${ev.ownershipContext.analysisImplication}`,
    '',
    `Sourcing readiness: ${ev.readiness.completenessPct}% of tracked facts present`,
    `  Missing required: ${ev.readiness.missingRequired.join(', ') || 'none'}`,
    `  Missing sector-critical: ${ev.readiness.missingCriticalSector.join(', ') || 'none'}`,
    `  Stale (>365d): ${ev.readiness.staleFacts.map((s) => `${s.field} (${s.asOf})`).join(', ') || 'none'}`,
    '',
    `Kill-switch flags (${ev.killSwitches.flags.length}${ev.killSwitches.hasHardStop ? ' — HARD STOP PRESENT' : ''}):`,
    ...(ev.killSwitches.flags.length
      ? ev.killSwitches.flags.map((f) => `  - [${f.severity.toUpperCase()}] ${f.description}`)
      : ['  - None triggered.']),
    '',
    `Valuation & Position (Base):`,
    `  NCF (after reserves): ${fmtMoney(b.ncf)} | Base value (${b.baseValueMethod ?? 'n/a'}): ${fmtMoney(b.baseValue)} | Claim cap (${b.claimBasis ?? 'n/a'}): ${fmtMoney(b.claimCap)}`,
    `  LTV: ${fmtPct(b.position.ltv)} | DSCR: ${b.position.dscr !== null ? `${b.position.dscr.toFixed(2)}x` : 'n/a'} | Debt yield: ${fmtPct(b.position.debtYield)}`,
    b.position.refi.status === 'computed'
      ? `  Refi test: max new loan ${fmtMoney(b.position.refi.maxNewLoan)} (${b.position.refi.bindingConstraint} bound), shortfall ${fmtMoney(b.position.refi.shortfall)}`
      : `  Refi test: ${b.position.refi.reason}`,
    '',
    `Exits (highest bid meeting target unlevered return):`,
    ...(b.exits.oreoDirect
      ? [`  - Direct OREO/REO Purchase (${b.exits.oreoDirect.months ?? '?'} mo hold/sell): ${b.exits.oreoDirect.maxBid ? `${fmtMoney(b.exits.oreoDirect.maxBid)} (${fmtPct(b.exits.oreoDirect.pctOfBaseValue)} of base value)` : b.exits.oreoDirect.status}`]
      : [
          `  - DPO (${b.exits.dpo.months ?? '?'} mo): ${b.exits.dpo.maxBid ? `${fmtMoney(b.exits.dpo.maxBid)} (${fmtPct(b.exits.dpo.pctOfBalance)} of balance)` : b.exits.dpo.status}`,
          `  - Modify (${b.exits.modify.months ?? '?'} mo): ${b.exits.modify.maxBid ? `${fmtMoney(b.exits.modify.maxBid)} (${fmtPct(b.exits.modify.pctOfBalance)} of balance)` : b.exits.modify.status}`,
          `  - Foreclose/REO (${b.exits.foreclose.months ?? '?'} mo): ${b.exits.foreclose.maxBid ? `${fmtMoney(b.exits.foreclose.maxBid)} (${fmtPct(b.exits.foreclose.pctOfBalance)} of balance)` : b.exits.foreclose.status}`,
        ]),
    '',
    `Stress Matrix (Foreclose/REO max bid):`,
    ...ev.stressTests.map((st) => `  - ${st.label.padEnd(56)} Val ${fmtMoney(st.baseValue).padStart(12)} | Foreclose bid ${fmtMoney(st.forecloseMaxBid).padStart(12)}`),
    '',
    `Key Diligence Questions (${ev.sector}):`,
    ...ev.diligenceQuestions.map((q) => `  - ${q}`),
  ];
  return lines.join('\n');
}
