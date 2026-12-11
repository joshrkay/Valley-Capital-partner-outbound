// Track 2 Analysis — Code-Verified Investment Committee Memo (docs/sourcing-and-analysis.md).
// Turns a Track 2 evaluation (src/analysis.mjs evaluatePacket) plus its Sourcing Handoff Packet into a 10-year CRE veteran IC memo.
//   1. generateDeterministicIcMemo: the memo written by code alone; every dollar and percent in it comes from the evaluation or a cited fact.
//   2. buildIcMemoPrompt: a strict no-tools prompt for a downstream Red-Team model that hands it only the allowed numbers and cited facts.
//   3. verifyIcMemoNumbers: a hard verifier that rejects any memo (from code or a model) quoting a dollar or percent figure it cannot trace.
//
// Pure deterministic code: no network, no model calls, no file reads or writes, never sends outreach.

export const IC_MEMO_DISCLAIMER = 'Highest bid meeting target unlevered return under explicit assumptions. Not investment advice.';
export const IC_MEMO_VERDICTS = Object.freeze({ USABLE: 'USABLE', NOT_USABLE: 'NOT USABLE' });

const DOLLAR_TOLERANCE = 1;          // ±$1 on a figure written in full
const PERCENT_TOLERANCE = 0.1;       // ±0.1 percentage points
const DIVERGENCE_RATIO = 1.33;       // income vs per-unit value spread that counts as a contradiction
const WIDE_EXIT_SPREAD_RATIO = 2;    // highest exit bid more than twice the lowest

const MONEY_FACTS = new Set(['loan_balance', 'total_owed_payoff', 'noi_t12', 'pip_estimate', 'deferred_capex', 'annual_debt_service', 'appraised_value', 'tax_delinquency']);
const RATIO_FACTS = new Set(['loan_rate', 'occupancy', 'cap_rate']);

const STRUCTURE_LEVERAGE = Object.freeze({
  bank_whole_loan: {
    label: 'Bank Whole Loan (balance-sheet first lien)',
    sellerLeverage: 'Bank special assets controls the sale; motivation tracks non-accrual, reserve build and the quarter-end Call Report.',
    pricingCeiling: 'Bid is capped by the total payoff owed: a buyer of the note can never collect more than the claim.',
    decisionPath: 'Special Assets Officer, then Chief Credit Officer / loan committee; loan-sale advisor if the bank runs a process.',
  },
  sba_504_first_lien: {
    label: 'SBA 504 First Lien (bank first + CDC/SBA second)',
    sellerLeverage: 'Bank holds the first lien but the CDC/SBA second lien has notice and intercreditor rights that shape timing.',
    pricingCeiling: 'Original senior leverage is low, but the current first-lien balance must be proven from the payoff, not the FOIA original amount.',
    decisionPath: 'Bank Special Assets plus CDC liquidation officer; SBA consent and intercreditor terms decide what can close.',
  },
  cmbs_trust: {
    label: 'CMBS Trust (special-servicer controlled)',
    sellerLeverage: 'Special servicer resolves under the PSA and REMIC rules; appraisal reductions and controlling-class consent drive the clock.',
    pricingCeiling: 'Note sales follow servicing-standard value tests; modifications are constrained and slow.',
    decisionPath: 'Special Servicer asset manager, controlling-class (B-piece) representative, note-sale broker.',
  },
  debt_fund_bridge_clo: {
    label: 'Debt Fund / Bridge / CRE CLO',
    sellerLeverage: 'Rate-cap burn, maturity and warehouse or repo line pressure can force a discounted payoff or note sale.',
    pricingCeiling: 'Bid is capped by the total payoff owed; floating-rate carry erodes the borrower position monthly.',
    decisionPath: 'Fund asset manager and investment committee; warehouse lender may hold practical veto.',
  },
  fdic_receivership: {
    label: 'FDIC Receivership',
    sellerLeverage: 'Formal sealed-bid or pool sale through the FDIC advisor; no negotiation outside the process.',
    pricingCeiling: 'Bid is capped by the claim; bidder qualification and the process calendar are fixed.',
    decisionPath: 'FDIC Division of Resolutions and Receiverships via the retained loan-sale advisor.',
  },
  oreo_fee_simple: {
    label: 'OREO / REO Fee Simple (lender already owns title)',
    sellerLeverage: 'Lender carries the asset on its books as OREO; holding cost, examiner pressure and write-down tolerance drive pricing.',
    pricingCeiling: 'No loan-balance cap and no foreclosure delay: this is a direct property purchase net of carry, capex and title clearance.',
    decisionPath: 'OREO / Special Assets manager, listing broker if marketed; title company on junior-lien and redemption clearance.',
  },
  unknown_or_unverified: {
    label: 'Unknown / Unverified Holder Chain',
    sellerLeverage: 'Not knowable until Sourcing proves who owns title and who holds the debt.',
    pricingCeiling: 'Treat every output as preliminary: the claim cap and the decision seat are both unproven.',
    decisionPath: 'Resolve the chain first: county recorder, title O&E, FDIC merger history, EDGAR CMBS filings.',
  },
});

const STRUCTURE_DILIGENCE = Object.freeze({
  bank_whole_loan: ['Obtain the payoff statement and endorsed note or allonge to prove standing and the current claim.', 'Ask whether the loan is on non-accrual and when the bank next reports, to time the indication.'],
  sba_504_first_lien: ['Confirm the current first-lien balance from the bank payoff, not the SBA FOIA original amount.', 'Review the CDC/SBA intercreditor and notice terms before pricing a note purchase.'],
  cmbs_trust: ['Pull the latest servicer remittance and appraisal reduction from the trust filings.', 'Confirm whether the controlling-class representative must consent to a note sale or modification.'],
  debt_fund_bridge_clo: ['Confirm the rate-cap expiry and any extension tests the borrower has failed.', 'Ask whether the loan sits on a warehouse or repo line with a margin call or sale deadline.'],
  fdic_receivership: ['Register with the FDIC loan-sale advisor and confirm bidder qualification before the bid date.', 'Read the sale agreement for as-is, no-recourse and file-review limits.'],
  oreo_fee_simple: ['Confirm the trustee or sheriff deed extinguished junior liens and check any statutory redemption right.', 'Order a current title commitment and check delinquent property and occupancy tax liens.'],
  unknown_or_unverified: ['Identify the current fee title owner from the vesting deed or title O&E.', 'Identify the current note holder from recorded assignments, FDIC merger history or CMBS filings.'],
});

// ---- Formatting --------------------------------------------------------------------------------------------------------------------

const isNum = (n) => typeof n === 'number' && Number.isFinite(n);
const fmtMoney = (n) => (isNum(n) ? `$${Math.round(n).toLocaleString('en-US')}` : 'n/a');
const fmtPct = (n, digits = 1) => (isNum(n) ? `${(n * 100).toFixed(digits)}%` : 'n/a');
const fmtMultiple = (n) => (isNum(n) ? `${n.toFixed(2)}x` : 'n/a');
const cell = (s) => String(s ?? 'n/a').replace(/\|/g, '/').replace(/\r?\n/g, ' ');
const mdTable = (headers, rows) => [
  `| ${headers.map(cell).join(' | ')} |`,
  `| ${headers.map(() => '---').join(' | ')} |`,
  ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`),
].join('\n');

function fmtFactValue(key, value) {
  if (isNum(value) && MONEY_FACTS.has(key)) return fmtMoney(value);
  if (isNum(value) && RATIO_FACTS.has(key) && Math.abs(value) <= 1.5) return fmtPct(value, 2);
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (value && typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function refusal(reason) {
  return { ok: false, refused: true, reason, sections: [], markdown: `# Investment Committee Memo — REFUSED\n\n${reason}\n` };
}

// ---- Section builders ----------------------------------------------------------------------------------------------------------------

function bannerFor(ev) {
  if (ev.killSwitches.hasHardStop) return { level: 'HARD_STOP', text: 'A credit kill-switch fired. Do not indicate a price until it is cleared.' };
  if (ev.provisional) return { level: 'PROVISIONAL', text: 'Placeholder assumptions, unsigned handoff, or unverified holder chain. Indicative only.' };
  return { level: 'ACTIONABLE', text: 'Assumptions confirmed, handoff signed off, holder chain verified.' };
}

function sectionExecutive(ev, banner) {
  const b = ev.baseRun;
  const range = b.bidRange ? `${fmtMoney(b.bidRange.low)} to ${fmtMoney(b.bidRange.high)}` : 'no viable bid under current inputs';
  const lines = [
    `> **${banner.level}** — ${banner.text}`,
    `> ${IC_MEMO_DISCLAIMER}`,
    '',
    `- **Asset:** ${ev.assetId} | ${ev.sector} | ${ev.metro.label}${ev.metro.state ? `, ${ev.metro.state}` : ''} | holder kind: ${ev.holderKind}`,
    `- **Capital structure:** ${ev.ownershipContext.capitalStructure} (${ev.ownershipContext.verificationStatus})`,
    `- **Base value:** ${fmtMoney(b.baseValue)} (${b.baseValueMethod ?? 'n/a'}) | **Exit bid range:** ${range}`,
    `- **Sourcing readiness:** ${ev.readiness.completenessPct}% of tracked facts present | sign-off: ${ev.readiness.sourcingSignedOff ? 'yes' : 'no'}`,
    `- **Kill-switches:** ${ev.killSwitches.flags.length} flagged${ev.killSwitches.hasHardStop ? ' (HARD STOP present)' : ''}`,
  ];
  return { id: 'executive_summary', title: 'Executive Summary & Provisional/Hard-Stop Banner', lines, data: { banner, bidRange: b.bidRange ?? null } };
}

function sectionOwnership(ev, packet) {
  const oc = ev.ownershipContext;
  const lev = STRUCTURE_LEVERAGE[oc.capitalStructure] ?? STRUCTURE_LEVERAGE.unknown_or_unverified;
  const seats = oc.primaryDecisionSeats?.length ? oc.primaryDecisionSeats.join(', ') : 'not documented';
  const compare = ['oreo_fee_simple', 'sba_504_first_lien', 'cmbs_trust', 'bank_whole_loan'].map((k) => [
    k === oc.capitalStructure ? `**${STRUCTURE_LEVERAGE[k].label} (this asset)**` : STRUCTURE_LEVERAGE[k].label,
    STRUCTURE_LEVERAGE[k].pricingCeiling,
    STRUCTURE_LEVERAGE[k].decisionPath,
  ]);
  const lines = [
    `- **Title entity:** ${oc.titleEntity}`,
    `- **Current debt holder:** ${oc.currentHolder}`,
    `- **Capital structure:** ${lev.label} — verification: ${oc.verificationStatus}`,
    `- **Primary decision seats:** ${seats}`,
    `- **Seller leverage:** ${lev.sellerLeverage}`,
    `- **Pricing ceiling:** ${lev.pricingCeiling}`,
    `- **Analysis implication:** ${oc.analysisImplication}`,
    ...(packet?.ownership?.notes ? [`- **Sourcing notes:** ${packet.ownership.notes}`] : []),
    '',
    'Structure implications (OREO/REO vs. SBA 504 vs. CMBS vs. Bank Whole Loan):',
    '',
    mdTable(['Structure', 'Pricing ceiling', 'Decision path'], compare),
  ];
  return { id: 'ownership_seller_leverage', title: 'Ownership & Seller Leverage ("Who Owns What")', lines, data: { ...oc, leverage: lev } };
}

function sectionCollateral(packet) {
  const facts = Object.entries(packet?.facts ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const rows = facts.map(([k, f]) => [k, fmtFactValue(k, f.value), f.source, f.asOf, f.evidenceRef]);
  const lines = rows.length
    ? [mdTable(['Fact', 'Value', 'Source', 'As of', 'Evidence'], rows)]
    : ['No sourced facts in the handoff packet.'];
  return { id: 'collateral_financial_snapshot', title: 'Collateral & Financial Snapshot (every fact cited)', lines, data: { facts: Object.fromEntries(facts) } };
}

function sectionValuation(ev) {
  const b = ev.baseRun;
  const p = b.position;
  const iv = b.incomeValue;
  const pu = b.perUnitValue;
  const refi = p.refi;
  const isOreo = b.claimBasis === 'oreo_no_loan_cap';
  const lines = [
    `- **NCF after reserves:** ${fmtMoney(b.ncf)} (reserves ${fmtMoney(b.reserves)}) | base cap rate ${fmtPct(b.capRateBase)}`,
    `- **Income value (low / base / high):** ${iv ? `${fmtMoney(iv.low)} / ${fmtMoney(iv.base)} / ${fmtMoney(iv.high)}` : 'n/a (no positive NCF)'}`,
    `- **Per-unit value (low / base / high):** ${pu ? `${fmtMoney(pu.low)} / ${fmtMoney(pu.base)} / ${fmtMoney(pu.high)}` : 'n/a (no property size)'}`,
    `- **Base value used:** ${fmtMoney(b.baseValue)} via ${b.baseValueMethod ?? 'n/a'}`,
    isOreo
      ? '- **Claim cap:** none — lender already owns title (OREO/REO); price as a direct property purchase.'
      : `- **Claim cap:** ${fmtMoney(b.claimCap)} (${b.claimBasis ?? 'n/a'})`,
    `- **Position:** LTV ${fmtPct(p.ltv)} | DSCR ${fmtMultiple(p.dscr)} | debt yield ${fmtPct(p.debtYield)} | annual debt service ${fmtMoney(p.annualDebtService)}`,
    refi.status === 'computed'
      ? `- **Refi gap:** max new loan ${fmtMoney(refi.maxNewLoan)} (${refi.bindingConstraint}-bound) against ${fmtMoney(refi.claimTested)} tested claim — shortfall ${fmtMoney(refi.shortfall)}.`
      : `- **Refi gap:** not computed — ${refi.reason}`,
  ];
  if (refi.status === 'computed') {
    lines.push(refi.shortfall > 0
      ? '- **Read:** the borrower cannot refinance at par; the shortfall is the seller-motivation wedge for a discounted payoff or loan sale.'
      : '- **Read:** a conventional refi clears the claim; seller motivation must come from timing or maturity, not a proceeds gap.');
  }
  return { id: 'valuation_position_refi', title: 'Valuation, Position & Refi Gap Analysis', lines, data: { baseValue: b.baseValue, position: p } };
}

function exitRow(name, x, isOreo) {
  if (!x) return [name, 'n/a', 'n/a', 'n/a', 'n/a', 'n/a'];
  if (x.status === 'not_applicable' || x.status === 'missing_inputs') return [name, x.status, 'n/a', 'n/a', 'n/a', x.reason ?? ''];
  return [name, x.status, x.months ?? 'n/a', fmtMoney(x.maxBid), isOreo ? 'n/a' : fmtPct(x.pctOfBalance), fmtPct(x.pctOfBaseValue)];
}

function sectionExits(ev) {
  const b = ev.baseRun;
  const isOreo = Boolean(b.exits.oreoDirect);
  const rows = isOreo
    ? [exitRow('Direct OREO/REO Purchase', b.exits.oreoDirect, true), exitRow('DPO', b.exits.dpo, true), exitRow('Modify & Hold', b.exits.modify, true), exitRow('Foreclose & Sell', b.exits.foreclose, true)]
    : [exitRow('DPO (discounted payoff)', b.exits.dpo, false), exitRow('Modify & Hold', b.exits.modify, false), exitRow('Foreclose & Sell (REO)', b.exits.foreclose, false)];
  const resolveLabel = isOreo ? 'OREO direct bid' : 'Foreclose bid';
  const stressRows = ev.stressTests.map((s) => [s.label, fmtMoney(s.baseValue), isOreo ? 'n/a' : fmtMoney(s.dpoMaxBid), isOreo ? 'n/a' : fmtMoney(s.modifyMaxBid), fmtMoney(s.forecloseMaxBid), s.forecloseMonths ?? 'n/a']);
  const lines = [
    mdTable(['Exit', 'Status', 'Months', 'Max bid', '% of balance', '% of base value'], rows),
    '',
    `Bid range across viable exits: ${b.bidRange ? `${fmtMoney(b.bidRange.low)} to ${fmtMoney(b.bidRange.high)}` : 'none'}.`,
    '',
    'Downside stress matrix:',
    '',
    mdTable(['Scenario', 'Base value', 'DPO bid', 'Modify bid', resolveLabel, 'Months'], stressRows),
  ];
  return { id: 'exit_bids_stress', title: 'Exit Bid Table & Downside Stress Matrix', lines, data: { exits: b.exits, stressTests: ev.stressTests } };
}

function contradictionChecks(ev, packet) {
  const b = ev.baseRun;
  const facts = packet?.facts ?? {};
  const out = [];
  const iv = b.incomeValue?.base;
  const pu = b.perUnitValue?.base;
  if (isNum(iv) && isNum(pu) && iv > 0 && pu > 0 && Math.max(iv, pu) / Math.min(iv, pu) > DIVERGENCE_RATIO) {
    out.push({ id: 'income_vs_replacement_divergence', text: `Income value ${fmtMoney(iv)} and per-unit value ${fmtMoney(pu)} disagree materially — check NOI quality or the per-unit band before trusting either.` });
  }
  if (b.baseValueMethod === 'per_unit_fallback') out.push({ id: 'no_income_support', text: 'Value rests on the per-unit fallback; there is no income support behind the number.' });
  if (isNum(b.claimCap) && isNum(b.baseValue) && b.claimCap > b.baseValue) {
    out.push({ id: 'claim_exceeds_value', text: `Claim ${fmtMoney(b.claimCap)} exceeds base value ${fmtMoney(b.baseValue)}: price the collateral, not the paper.` });
  }
  const status = String(facts.payment_status?.value ?? '').toLowerCase();
  if (isNum(b.position.dscr) && b.position.dscr < 1 && /^(current|performing)/.test(status)) {
    out.push({ id: 'performing_below_breakeven', text: `Loan is reported "${facts.payment_status.value}" yet DSCR is ${fmtMultiple(b.position.dscr)}: someone is feeding the debt service — ask who and for how long.` });
  }
  if (b.claimBasis === 'oreo_no_loan_cap' && (facts.loan_balance || facts.lien_position)) {
    out.push({ id: 'loan_facts_on_oreo', text: 'Loan facts are present on an OREO/REO asset — confirm the loan was extinguished at the trustee or sheriff sale.' });
  }
  if (ev.holderKind === 'trust' && ev.ownershipContext.capitalStructure !== 'cmbs_trust') {
    out.push({ id: 'holder_kind_mismatch', text: `Holder kind is "trust" but capital structure is "${ev.ownershipContext.capitalStructure}".` });
  }
  if (ev.readiness.sourcingSignedOff && ev.ownershipContext.verificationStatus !== 'verified_current') {
    out.push({ id: 'signed_off_unverified', text: 'Sourcing signed off the handoff while the holder chain is still unverified.' });
  }
  const bids = [b.exits.dpo?.maxBid, b.exits.modify?.maxBid, b.exits.foreclose?.maxBid].filter((x) => isNum(x) && x > 0);
  if (bids.length >= 2 && Math.max(...bids) / Math.min(...bids) > WIDE_EXIT_SPREAD_RATIO) {
    out.push({ id: 'wide_exit_spread', text: `Exit bids span ${fmtMoney(Math.min(...bids))} to ${fmtMoney(Math.max(...bids))}: the resolution path, not the asset, sets the price.` });
  }
  if (ev.readiness.estimateFacts.length) out.push({ id: 'estimate_inputs', text: `Inputs resting on principal estimates: ${ev.readiness.estimateFacts.join(', ')}.` });
  if (ev.readiness.staleFacts.length) out.push({ id: 'stale_inputs', text: `Stale inputs: ${ev.readiness.staleFacts.map((s) => `${s.field} (${s.asOf})`).join(', ')}.` });
  return out;
}

function sectionRedTeam(ev, packet) {
  const flags = ev.killSwitches.flags;
  const checks = contradictionChecks(ev, packet);
  const lines = [
    `Kill-switches (${flags.length}${ev.killSwitches.hasHardStop ? ', HARD STOP' : ''}):`,
    ...(flags.length ? flags.map((f) => `- [${f.severity.toUpperCase()}] ${f.id}: ${f.description}`) : ['- None triggered.']),
    '',
    `Red-team contradiction checks (${checks.length}):`,
    ...(checks.length ? checks.map((c) => `- ${c.id}: ${c.text}`) : ['- No internal contradictions found in the evaluation or cited facts.']),
  ];
  return { id: 'kill_switches_red_team', title: 'Triggered Kill-Switches & Red-Team Contradiction Checks', lines, data: { flags, contradictions: checks } };
}

function sectionDiligence(ev) {
  const qs = [];
  const add = (priority, text) => { if (!qs.some((q) => q.text === text)) qs.push({ priority, text }); };
  for (const f of ev.killSwitches.flags.filter((x) => x.severity === 'hard')) add('P0', `Clear hard stop ${f.id}: ${f.description}`);
  if (ev.ownershipContext.verificationStatus !== 'verified_current') add('P0', 'Prove the holder chain: who owns title today and who holds the note (payoff, endorsement, assignments).');
  for (const k of ev.readiness.missingRequired) add('P0', `Source required fact "${k}" with source, as-of date and evidence reference.`);
  for (const q of STRUCTURE_DILIGENCE[ev.ownershipContext.capitalStructure] ?? STRUCTURE_DILIGENCE.unknown_or_unverified) add('P1', q);
  for (const k of ev.readiness.missingCriticalSector) add('P1', `Source sector-critical fact "${k}".`);
  for (const q of ev.diligenceQuestions ?? []) add('P1', q);
  for (const s of ev.readiness.staleFacts) add('P2', `Refresh stale fact "${s.field}" (as of ${s.asOf}).`);
  for (const k of ev.readiness.estimateFacts) add('P2', `Replace principal estimate "${k}" with a primary document.`);
  const lines = qs.map((q, i) => `${i + 1}. [${q.priority}] ${q.text}`);
  return { id: 'diligence_questions', title: `Prioritized Diligence Questions (${ev.sector})`, lines: lines.length ? lines : ['No open diligence items.'], data: { questions: qs } };
}

// ---- 1. Deterministic memo ---------------------------------------------------------------------------------------------------------------

export function generateDeterministicIcMemo({ evaluation, packet } = {}) {
  if (!evaluation?.ok) {
    const why = evaluation?.validation?.errors?.length ? ` Errors: ${evaluation.validation.errors.join('; ')}` : '';
    return refusal(`Analysis evaluation is missing or failed; an IC memo is refused until a valid Sourcing Handoff Packet is evaluated.${why}`);
  }
  const ev = evaluation;
  const banner = bannerFor(ev);
  const built = [
    sectionExecutive(ev, banner),
    sectionOwnership(ev, packet),
    sectionCollateral(packet),
    sectionValuation(ev),
    sectionExits(ev),
    sectionRedTeam(ev, packet),
    sectionDiligence(ev),
  ];
  const sections = built.map((s, i) => ({ number: i + 1, id: s.id, title: s.title, markdown: s.lines.join('\n'), data: s.data }));
  const markdown = [
    `# Investment Committee Memo — ${ev.assetId}`,
    '',
    `_${IC_MEMO_DISCLAIMER} Generated by code from the Track 2 evaluation; every figure traces to the evaluation or a cited fact._`,
    '',
    ...sections.flatMap((s) => [`## ${s.number}. ${s.title}`, '', s.markdown, '']),
  ].join('\n');
  return { ok: true, assetId: ev.assetId, banner, disclaimer: IC_MEMO_DISCLAIMER, sections, markdown };
}

// ---- 2. Red-Team prompt (no tools, no math) ---------------------------------------------------------------------------------------------

const RATIO_ALLOWED_KEYS = new Set(['ltv', 'debt_yield']);

function displayAllowed(key, value) {
  if (!isNum(value)) return null;
  if (RATIO_ALLOWED_KEYS.has(key)) return fmtPct(value);
  if (key === 'dscr') return fmtMultiple(value);
  if (key === 'property_size') return String(value);
  return fmtMoney(value);
}

export function buildIcMemoPrompt({ evaluation, packet } = {}) {
  if (!evaluation?.ok) return { ok: false, reason: 'Analysis evaluation is missing or failed; no prompt is built for an invalid handoff.' };
  const contract = evaluation.downstreamAgentContract ?? {};
  const allowedNumbers = Object.fromEntries(Object.entries(contract.allowedNumbers ?? {})
    .filter(([, v]) => isNum(v))
    .map(([k, v]) => [k, { value: v, display: displayAllowed(k, v) }]));
  const citeKeys = contract.mustCiteFactEvidenceRefs ?? [];
  const citedFacts = Object.fromEntries(citeKeys
    .filter((k) => packet?.facts?.[k])
    .map((k) => {
      const f = packet.facts[k];
      return [k, { value: f.value, source: f.source, asOf: f.asOf, evidenceRef: f.evidenceRef }];
    }));
  const context = {
    assetId: evaluation.assetId,
    sector: evaluation.sector,
    metro: evaluation.metro?.label ?? null,
    capitalStructure: evaluation.ownershipContext?.capitalStructure ?? null,
    verificationStatus: evaluation.ownershipContext?.verificationStatus ?? null,
    provisional: Boolean(evaluation.provisional),
    hardStop: Boolean(evaluation.killSwitches?.hasHardStop),
    killSwitchIds: (evaluation.killSwitches?.flags ?? []).map((f) => `${f.severity}:${f.id}`),
  };
  const system = [
    'You are the Red-Team reviewer for a distressed CRE debt Investment Committee. You have NO tools: no browsing, no code, no calculator, no retrieval.',
    'You must NOT compute, derive, round differently, average, or estimate any number. Every dollar figure and percentage you write must be copied verbatim from ALLOWED_NUMBERS (use the "display" form) or CITED_FACTS.',
    'Every number in your memo is machine-verified against those two lists. A single figure that is not on them makes the whole memo NOT USABLE and it is discarded.',
    'Cite the evidenceRef of every fact you rely on. If a number you want is not provided, write "not provided" instead of inventing it.',
    'Never name or contact a borrower, never recommend a bid, and state plainly that this is not investment advice.',
  ].join('\n');
  const user = [
    `Write a 7-section IC memo red-team for asset ${evaluation.assetId}: 1) Executive summary and banner (provisional: ${context.provisional}, hard stop: ${context.hardStop}); 2) Ownership and seller leverage; 3) Collateral snapshot with citations; 4) Valuation, position and refi gap; 5) Exit bids and downside; 6) Kill-switches and contradictions; 7) Prioritized diligence questions.`,
    '',
    'CONTEXT (labels only, no numbers to reuse):',
    JSON.stringify(context, null, 2),
    '',
    'ALLOWED_NUMBERS (copy the display form verbatim):',
    JSON.stringify(allowedNumbers, null, 2),
    '',
    'CITED_FACTS (cite evidenceRef):',
    JSON.stringify(citedFacts, null, 2),
  ].join('\n');
  return { ok: true, agentId: contract.agentId ?? 'analysis-redteam-ic-memo', tools: [], toolChoice: 'none', system, user, allowedNumbers, citedFacts };
}

// ---- 3. Hard number verifier -------------------------------------------------------------------------------------------------------------

const SUFFIX_MULTIPLIER = Object.freeze({ k: 1e3, thousand: 1e3, m: 1e6, mm: 1e6, million: 1e6, b: 1e9, bn: 1e9, billion: 1e9 });
// Letter suffixes must touch the number ($9.5M); spelled-out ones may follow a space ($1.2 million). "$1,234,567 B" is not a billion.
const DOLLAR_RE = /\$\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(?:(MM|mm|M|m|K|k|B|bn)\b|\s?(million|thousand|billion)\b)?/g;
const PERCENT_RE = /(\d+(?:\.\d+)?)\s?%/g;

export function extractDollarFigures(text) {
  const out = [];
  for (const m of String(text ?? '').matchAll(DOLLAR_RE)) {
    const decimals = m[2] ?? '';
    const base = Number(`${m[1].replace(/,/g, '')}${decimals ? `.${decimals}` : ''}`);
    const suffix = (m[3] ?? m[4])?.toLowerCase() ?? null;
    const mult = suffix ? SUFFIX_MULTIPLIER[suffix] : 1;
    const tolerance = suffix ? Math.max(DOLLAR_TOLERANCE, 0.5 * mult * Math.pow(10, -decimals.length)) : DOLLAR_TOLERANCE;
    out.push({ raw: m[0].trim(), value: base * mult, tolerance });
  }
  return out;
}

export function extractPercentFigures(text) {
  const out = [];
  for (const m of String(text ?? '').matchAll(PERCENT_RE)) {
    const decimals = (m[1].split('.')[1] ?? '').length;
    out.push({ raw: m[0].trim(), value: Number(m[1]), tolerance: Math.max(PERCENT_TOLERANCE, 0.5 * Math.pow(10, -decimals)) + 1e-9 });
  }
  return out;
}

// Walk a value: finite numbers are computed figures (ratios become percents; only keys ending in "Pct" are already in percent points);
// dollar and percent tokens inside strings are reference figures the evaluation itself quotes.
const PERCENT_POINT_KEY = /Pct$/;

function collectAllowed(node, acc, key = '') {
  if (isNum(node)) {
    acc.dollars.push(Math.abs(node));
    acc.percents.push(Math.abs(PERCENT_POINT_KEY.test(key) ? node : node * 100));
  } else if (typeof node === 'string') {
    for (const d of extractDollarFigures(node)) acc.dollars.push(d.value);
    for (const p of extractPercentFigures(node)) acc.percents.push(p.value);
  } else if (Array.isArray(node)) {
    for (const x of node) collectAllowed(x, acc, key);
  } else if (node && typeof node === 'object') {
    for (const [k, x] of Object.entries(node)) collectAllowed(x, acc, k);
  }
  return acc;
}

export function buildAllowedNumberSet({ evaluation, packet } = {}) {
  const acc = { dollars: [], percents: [] };
  if (!evaluation?.ok) return acc;
  collectAllowed(evaluation.baseRun, acc);
  collectAllowed(evaluation.stressTests, acc);
  collectAllowed(evaluation.readiness, acc);
  collectAllowed(evaluation.downstreamAgentContract?.allowedNumbers, acc);
  collectAllowed([evaluation.disclaimer, evaluation.ownershipContext, evaluation.killSwitches, evaluation.diligenceQuestions], acc);
  collectAllowed(packet?.facts, acc);
  return acc;
}

export function verifyIcMemoNumbers({ memoText, evaluation, packet } = {}) {
  if (typeof memoText !== 'string') {
    return { usable: false, unverifiedNumbers: [], checkedCount: 0, verdict: IC_MEMO_VERDICTS.NOT_USABLE, reason: 'memoText must be a string.' };
  }
  if (!evaluation?.ok) {
    return { usable: false, unverifiedNumbers: [], checkedCount: 0, verdict: IC_MEMO_VERDICTS.NOT_USABLE, reason: 'No valid evaluation to verify against.' };
  }
  const allowed = buildAllowedNumberSet({ evaluation, packet });
  const near = (list, fig) => list.some((n) => Math.abs(n - fig.value) <= fig.tolerance);
  const dollars = extractDollarFigures(memoText);
  const percents = extractPercentFigures(memoText);
  const unverifiedNumbers = [
    ...dollars.filter((d) => !near(allowed.dollars, d)).map((d) => d.raw),
    ...percents.filter((p) => !near(allowed.percents, p)).map((p) => p.raw),
  ];
  const usable = unverifiedNumbers.length === 0;
  return {
    usable,
    unverifiedNumbers,
    checkedCount: dollars.length + percents.length,
    verdict: usable ? IC_MEMO_VERDICTS.USABLE : IC_MEMO_VERDICTS.NOT_USABLE,
  };
}
