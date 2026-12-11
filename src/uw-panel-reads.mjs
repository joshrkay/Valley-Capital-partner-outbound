// The underwriting panel's two independent reads (docs/underwriting-panel.md).
//   - buildPanelBrief: ONE data block, built once from the packet and the deterministic evaluation, and hashed. Both reviewers get it.
//   - buildSponsorPrompt / buildSkepticPrompt: two separate builders. Neither takes the other reviewer's output as an argument, so there
//     is no code path by which one read can reach the other's prompt.
//   - validateRead: a reviewer argues ASSUMPTIONS by key from the table (src/uw-panel-table.mjs). An unknown key, a result stated as a
//     field, or a proposed value outside the table's bounds is refused.
//   - runReviewer: one model job (src/model.mjs callJson). Every dollar and percent figure in the reply's text must be in the allowed set;
//     otherwise the read is NOT USABLE, gets the configured number of repair attempts, then stays blocked.
import { createHash } from 'node:crypto';
import { callJson, neutralize, estimateCost, addUsage } from './model.mjs';
import { buildIcMemoPrompt, IC_MEMO_VERDICTS } from './ic-memo.mjs';
import { checkFigures, validateProposedValue, fmtMoney } from './uw-panel-table.mjs';

export const REVIEWERS = Object.freeze({
  sponsor: { job: 'uwSponsor', label: 'Sponsor case', stances: ['pursue', 'pursue_with_conditions', 'no_honest_case'] },
  skeptic: { job: 'uwSkeptic', label: 'Credit skeptic', stances: ['no_material_objection', 'proceed_only_if_cleared', 'do_not_bid'] },
});
export const ROLES = Object.freeze(Object.keys(REVIEWERS));
export const DIRECTIONS = Object.freeze(['higher', 'lower', 'unsupported']);
export const READ_STATUS = Object.freeze({ USABLE: 'usable', BLOCKED: 'blocked', FAILED: 'failed' });

// The ways a bought note gets resolved. The sponsor argues from these; the list is in the prompt so the paths are named the same way every run.
export const RESOLUTION_PATHS = Object.freeze({
  dpo: 'Discounted payoff: the borrower refinances or sells and pays the note off below the full claim.',
  note_sale: 'Note sale: resell the note, as is or after curing defects in the file, to another buyer.',
  modify_hold: 'Modify and hold: restructure, collect what the property can carry, exit at a refinance.',
  foreclosure_reo: 'Foreclose, take title (credit bid) and sell the property as REO; includes a receiver\'s sale and a third-party bid at the foreclosure sale.',
  loan_to_own: 'Loan to own: take the property by foreclosure or a deed in lieu and keep it, at a basis below what it would cost to buy outright.',
});

// How a note buyer loses money. The skeptic works through every line; each names the document that clears it.
export const SKEPTIC_CHECKLIST = Object.freeze({
  title_lien_priority: 'Title and lien priority: prior or intervening liens, mechanics\' and judgment liens, UCC filings, a break in the recorded assignments. Cleared by a title commitment with a date-down.',
  tax_liens: 'Taxes that prime the mortgage: delinquent property taxes, assessments, and for a hotel unpaid occupancy and sales taxes. Cleared by a tax certificate.',
  note_and_standing: 'Standing to enforce: the original note, endorsements or allonges, a lost-note affidavit, whether the seller actually holds what it is selling.',
  bankruptcy: 'Borrower bankruptcy: the automatic stay, single-asset real estate timing, cash-collateral fights, a plan that stretches the loan. Cleared by counsel\'s memo and a docket search.',
  receivership: 'Receivership: whether a receiver is in place or needed, what it costs, and whether receiver\'s certificates or fees rank ahead of the note.',
  foreclosure_timeline: 'Foreclosure timeline: judicial or trustee sale, redemption rights, one-action and anti-deficiency rules, contested sales. Cleared by counsel\'s foreclosure memo.',
  environmental: 'Environmental: recognised conditions on or next to the site, and lender liability on taking title. Cleared by a Phase I report.',
  capex_pip: 'Capex and PIP: deferred maintenance, down units, a brand property improvement plan triggered by a transfer. Cleared by a property condition assessment and the brand\'s PIP.',
  franchise_management: 'Franchise and management: a franchise default or termination, a comfort letter that does not pass to a note buyer, liquidated damages, a management agreement that survives foreclosure, the liquor licence.',
  tenant_rollover: 'Tenants: rollover concentration, co-tenancy and go-dark clauses, an anchor leaving, leases that foreclosure would wipe out or that lack estoppels.',
  income_quality: 'Income quality: a T-12 that does not tie to the rent roll, concessions, bad debt, one-time income, expenses the borrower stopped paying.',
  servicer_advances: 'What is really owed: default interest, protective and servicer advances, special servicing and legal fees, and which of them a buyer inherits or can collect.',
  litigation: 'Litigation: lender-liability claims and borrower defences that travel with the note, guarantor suits, code enforcement.',
  loan_documents: 'Loan documents: recourse carve-outs and the guaranty, cross-collateral, cash management, intercreditor or junior-lien notice rights, seller representations (usually none).',
  other: 'Anything else that could cost money and is specific to this asset.',
});

const MAX_CHALLENGES = 12;
const MAX_RISKS = 14;
const MAX_QUESTIONS = 10;
const MAX_PATHS = 5;
const MAX_TEXT = 1500;      // characters in one text field
const MIN_PROMPT_KEYS = 1;

const sha = (s) => createHash('sha256').update(String(s)).digest('hex');
const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);

// ---- The shared brief ------------------------------------------------------------------------------------------------------------------------
// Labels and code-computed figures only. No title entity, holder name, asset id or free-text sourcing notes: the reviewers argue the
// economics and the risks, and never need to know who the borrower or the seller is.
export function buildPanelBrief({ evaluation, packet, table, playbooks }) {
  if (!evaluation?.ok) throw new Error('A panel brief needs a valid evaluation: the Sourcing Handoff Packet failed validation.');
  if (!Array.isArray(table) || table.length < MIN_PROMPT_KEYS) throw new Error('A panel brief needs the assumption table.');
  const memoPrompt = buildIcMemoPrompt({ evaluation, packet });
  const b = evaluation.baseRun;
  const exits = Object.fromEntries(Object.entries(b.exits).map(([k, x]) => [k, { status: x.status, months: x.months ?? null, maxBid: fmtMoney(x.maxBid), reason: x.reason ?? null }]));
  const data = {
    context: {
      sector: evaluation.sector, metro: evaluation.metro?.label ?? null, state: evaluation.metro?.state ?? null, holderKind: evaluation.holderKind,
      capitalStructure: evaluation.ownershipContext?.capitalStructure ?? null, holderChainVerification: evaluation.ownershipContext?.verificationStatus ?? null,
      structureImplication: evaluation.ownershipContext?.analysisImplication ?? null,
      provisional: Boolean(evaluation.provisional), hardStop: Boolean(evaluation.killSwitches?.hasHardStop),
    },
    allowedNumbers: memoPrompt.allowedNumbers,
    citedFacts: memoPrompt.citedFacts,
    assumptionTable: table.map((r) => ({ key: r.key, label: r.label, kind: r.kind, value: r.display, confirmed: r.confirmed, evidenceRef: r.evidenceRef })),
    baseRun: { baseValue: fmtMoney(b.baseValue), baseValueMethod: b.baseValueMethod, claimBasis: b.claimBasis, exits, bidRange: b.bidRange ? { low: fmtMoney(b.bidRange.low), high: fmtMoney(b.bidRange.high) } : null },
    stressTests: evaluation.stressTests.map((s) => ({ label: s.label, baseValue: fmtMoney(s.baseValue), dpoBid: fmtMoney(s.dpoMaxBid), modifyBid: fmtMoney(s.modifyMaxBid), forecloseBid: fmtMoney(s.forecloseMaxBid), forecloseMonths: s.forecloseMonths })),
    killSwitches: evaluation.killSwitches.flags.map((f) => ({ id: f.id, severity: f.severity, description: f.description })),
    readiness: { completenessPct: evaluation.readiness.completenessPct, missingRequired: evaluation.readiness.missingRequired, missingCriticalSector: evaluation.readiness.missingCriticalSector, staleFacts: evaluation.readiness.staleFacts.map((s) => s.field), estimateFacts: evaluation.readiness.estimateFacts },
    valueDrivers: playbooks?.sectorPlaybooks?.[evaluation.sector]?.valueDrivers ?? [],
    diligenceQuestions: evaluation.diligenceQuestions ?? [],
  };
  const dataBlock = `<packet_and_evaluation>${neutralize(data)}</packet_and_evaluation>`;
  return Object.freeze({ dataBlock, inputHash: sha(dataBlock), tableKeys: Object.freeze(table.map((r) => r.key)) });
}

// ---- The reply's shape ----------------------------------------------------------------------------------------------------------------------
const STR = { type: 'string' };
const listOf = (required, properties) => ({ type: 'array', items: { type: 'object', additionalProperties: false, required, properties } });

export function readSchema(role, tableKeys) {
  const properties = {
    stance: { type: 'string', enum: REVIEWERS[role].stances },
    summary: STR,
    challenges: listOf(['assumption', 'direction', 'proposedValue', 'reason', 'evidenceNeeded'], {
      assumption: { type: 'string', enum: [...tableKeys] }, direction: { type: 'string', enum: [...DIRECTIONS] },
      proposedValue: { anyOf: [{ type: 'number' }, { type: 'null' }] }, reason: STR, evidenceNeeded: STR,
    }),
    risks: listOf(['category', 'risk', 'evidenceNeeded'], { category: { type: 'string', enum: Object.keys(SKEPTIC_CHECKLIST) }, risk: STR, evidenceNeeded: STR }),
    questions: { type: 'array', items: STR },
    ...(role === 'sponsor' ? { paths: listOf(['path', 'case', 'dependsOn'], { path: { type: 'string', enum: Object.keys(RESOLUTION_PATHS) }, case: STR, dependsOn: STR }) } : {}),
  };
  return { type: 'object', additionalProperties: false, required: Object.keys(properties), properties };
}

// ---- The two prompt builders ------------------------------------------------------------------------------------------------------------------
const NO_ARITHMETIC = [
  'You have NO tools: no browsing, no code, no calculator.',
  'You do NO arithmetic. You never state a bid, a value, a return or any other result. You argue ASSUMPTIONS: which value in the assumption table is wrong, in which direction, why, and which document would prove it.',
  'A challenge names one key from assumptionTable. direction is "higher" (the true value is above the table\'s), "lower", or "unsupported" (you cannot say which way, but nothing in the file supports the table\'s value).',
  'If you can name a better value, put it in proposedValue as a plain number: a share as a decimal (0.105 for ten and a half percent), months and years as whole numbers, dollars without symbols. Otherwise proposedValue is null. Code re-runs the arithmetic with your value and reports the bid; you never do. Rows whose kind is "condition" take no proposedValue.',
  'Do NOT repeat a proposedValue, or any other number you came up with, in your text. Every dollar figure and every percentage in your text is machine-checked against allowedNumbers, citedFacts and assumptionTable. One figure that is not there makes your whole read NOT USABLE and it is discarded.',
  'Cite the evidenceRef of a fact you rely on. If something you need is not in the file, say it is not provided; do not supply it from memory.',
  'Never name a borrower, guarantor, or any person. Never propose contacting a borrower. This is an internal read for the firm\'s principals, who decide.',
  'You work alone. A second reviewer reads the same file separately. You will not see their read, and you must not guess at it or answer it.',
  'At most one challenge per assumption key. Reply with the JSON object only.',
].join('\n');

const checklistLines = (obj) => Object.entries(obj).map(([k, v]) => `- ${k}: ${v}`).join('\n');
const finishPrompt = (role, system, user, brief) => Object.freeze({
  role, job: REVIEWERS[role].job, system, user, schema: readSchema(role, brief.tableKeys), inputHash: brief.inputHash, promptHash: sha(`${system}\n\n${user}`),
});

export function buildSponsorPrompt({ brief }) {
  const system = [
    'You are the SPONSOR on an underwriting panel at a firm that buys distressed first-lien commercial real estate NOTES from lenders (bank special assets, servicers, receivers). It buys the paper, not the building.',
    'Your job is the strongest HONEST case for buying this note: how it gets resolved, and what makes the basis safe if the first plan fails. Advocacy that ignores a fact in the file is worthless to the principals; if there is no honest case, say so with stance "no_honest_case".',
    NO_ARITHMETIC,
  ].join('\n');
  const user = [
    'Write the sponsor case for the asset below.',
    '',
    'paths: for each resolution path you would actually rely on, the case for it and what it depends on. The paths:',
    checklistLines(RESOLUTION_PATHS),
    '',
    'challenges: table values you think are too conservative or too generous for this asset, or unsupported. Be specific about the document that would prove you right.',
    'risks: what would break your own case (use the category that fits). An honest sponsor lists them.',
    'questions: what you would ask the seller before pricing.',
    'summary: the case in a short paragraph. What protects the basis: the claim against the value, the path that still works in the downside rows of stressTests, the collateral itself.',
    '',
    brief.dataBlock,
  ].join('\n');
  return finishPrompt('sponsor', system, user, brief);
}

export function buildSkepticPrompt({ brief }) {
  const system = [
    'You are the CREDIT SKEPTIC on an underwriting panel at a firm that buys distressed first-lien commercial real estate NOTES from lenders (bank special assets, servicers, receivers). It buys the paper, not the building, usually as is and without seller representations.',
    'Your job is to find how the firm loses money on this note. You are not balanced and you do not offset a risk with an upside. A risk you cannot rule out from the file stays on the list with the document that would clear it. If the file gives you nothing to object to, say so with stance "no_material_objection"; do not invent a problem.',
    NO_ARITHMETIC,
  ].join('\n');
  const user = [
    'Write the credit skeptic\'s read of the asset below.',
    '',
    'risks: work through every line of this checklist. List a risk when the file shows it OR when the file is silent and the risk is live for this asset type and capital structure. Skip a line only when the file affirmatively clears it.',
    checklistLines(SKEPTIC_CHECKLIST),
    '',
    'challenges: table values that flatter the bid for this asset (income that will not hold, a cap rate below where distressed assets trade, a timeline that ignores a bankruptcy filing or a contested foreclosure, a claim that ignores advances, costs set too low), or that nothing in the file supports.',
    'questions: what the seller must answer before any price is indicated.',
    'summary: the two or three ways this note most plausibly loses money, in a short paragraph.',
    '',
    brief.dataBlock,
  ].join('\n');
  return finishPrompt('skeptic', system, user, brief);
}

const PROMPT_BUILDERS = Object.freeze({ sponsor: buildSponsorPrompt, skeptic: buildSkepticPrompt });
export const buildReviewerPrompt = (role, args) => PROMPT_BUILDERS[role](args);

// ---- Checking a reply --------------------------------------------------------------------------------------------------------------------------
const CHALLENGE_FIELDS = ['assumption', 'direction', 'proposedValue', 'reason', 'evidenceNeeded'];
const RISK_FIELDS = ['category', 'risk', 'evidenceNeeded'];
const PATH_FIELDS = ['path', 'case', 'dependsOn'];

export function validateRead({ role, data, table }) {
  const errors = [];
  const err = (code, message) => { errors.push({ code, message }); };
  if (!isObj(data)) return { errors: [{ code: 'BAD_SHAPE', message: 'The reply must be one JSON object.' }], read: null };
  const rows = new Map(table.map((r) => [r.key, r]));
  const topFields = ['stance', 'summary', 'challenges', 'risks', 'questions', ...(role === 'sponsor' ? ['paths'] : [])];
  const text = (v, where) => {
    if (typeof v !== 'string' || !v.trim()) { err('BAD_SHAPE', `${where} must be a non-empty string.`); return ''; }
    if (v.length > MAX_TEXT) err('TOO_LONG', `${where} is longer than ${MAX_TEXT} characters.`);
    return v.trim();
  };
  const items = (v, where, max, fields) => {
    if (!Array.isArray(v)) { err('BAD_SHAPE', `${where} must be a list.`); return []; }
    if (v.length > max) err('TOO_LONG', `${where} has more than ${max} entries.`);
    return v.filter((x, i) => {
      if (!isObj(x)) { err('BAD_SHAPE', `${where}[${i}] must be an object.`); return false; }
      // A field the shape does not have is how a result would be smuggled in ("resultingBid"): refuse it rather than drop it quietly.
      const extra = Object.keys(x).filter((k) => !fields.includes(k));
      if (extra.length) err('BAD_SHAPE', `${where}[${i}] has fields that are not allowed (${extra.join(', ')}). A reviewer never states a result.`);
      return true;
    });
  };
  const extraTop = Object.keys(data).filter((k) => !topFields.includes(k));
  if (extraTop.length) err('BAD_SHAPE', `The reply has fields that are not allowed (${extraTop.join(', ')}).`);
  if (!REVIEWERS[role].stances.includes(data.stance)) err('BAD_STANCE', `stance must be one of: ${REVIEWERS[role].stances.join(', ')}.`);
  const summary = text(data.summary, 'summary');

  const seen = new Set();
  const challenges = items(data.challenges, 'challenges', MAX_CHALLENGES, CHALLENGE_FIELDS).map((c, i) => {
    const where = `challenges[${i}]`;
    const row = rows.get(c.assumption);
    if (!row) err('UNKNOWN_ASSUMPTION', `${where}.assumption "${c.assumption}" is not a key in the assumption table. Use one of: ${[...rows.keys()].join(', ')}.`);
    else if (seen.has(row.key)) err('DUPLICATE_ASSUMPTION', `${where}: "${row.key}" is challenged more than once. Give one challenge per key.`);
    if (row) seen.add(row.key);
    if (!DIRECTIONS.includes(c.direction)) err('BAD_DIRECTION', `${where}.direction must be one of: ${DIRECTIONS.join(', ')}.`);
    const proposedValue = c.proposedValue ?? null;
    if (row && proposedValue !== null) {
      const why = validateProposedValue(row, proposedValue);
      if (why) err('BAD_VALUE', `${where}: ${why}`);
      else if (c.direction === 'unsupported') err('DIRECTION_MISMATCH', `${where}: a proposedValue needs a direction of "higher" or "lower".`);
      else if ((proposedValue > row.value) !== (c.direction === 'higher')) err('DIRECTION_MISMATCH', `${where}: direction is "${c.direction}" but the proposedValue is ${proposedValue > row.value ? 'above' : 'below'} the table's value.`);
    }
    return { assumption: c.assumption, direction: c.direction, proposedValue, reason: text(c.reason, `${where}.reason`), evidenceNeeded: text(c.evidenceNeeded, `${where}.evidenceNeeded`) };
  });
  const risks = items(data.risks, 'risks', MAX_RISKS, RISK_FIELDS).map((r, i) => {
    if (!(r.category in SKEPTIC_CHECKLIST)) err('BAD_CATEGORY', `risks[${i}].category must be one of: ${Object.keys(SKEPTIC_CHECKLIST).join(', ')}.`);
    return { category: r.category, risk: text(r.risk, `risks[${i}].risk`), evidenceNeeded: text(r.evidenceNeeded, `risks[${i}].evidenceNeeded`) };
  });
  if (!Array.isArray(data.questions)) err('BAD_SHAPE', 'questions must be a list.');
  else if (data.questions.length > MAX_QUESTIONS) err('TOO_LONG', `questions has more than ${MAX_QUESTIONS} entries.`);
  const questions = (Array.isArray(data.questions) ? data.questions : []).map((q, i) => text(q, `questions[${i}]`));
  const paths = role !== 'sponsor' ? null : items(data.paths, 'paths', MAX_PATHS, PATH_FIELDS).map((p, i) => {
    if (!(p.path in RESOLUTION_PATHS)) err('BAD_PATH', `paths[${i}].path must be one of: ${Object.keys(RESOLUTION_PATHS).join(', ')}.`);
    return { path: p.path, case: text(p.case, `paths[${i}].case`), dependsOn: text(p.dependsOn, `paths[${i}].dependsOn`) };
  });
  const read = { stance: data.stance, summary, challenges, risks, questions, ...(paths ? { paths } : {}) };
  return { errors, read: errors.length ? null : read };
}

// Every string a reviewer wrote, for the figure check. Read from the raw reply, so a figure hidden in a field the shape refuses is still caught.
export function readText(data) {
  const out = [];
  const walk = (x) => { if (typeof x === 'string') out.push(x); else if (Array.isArray(x)) x.forEach(walk); else if (isObj(x)) Object.values(x).forEach(walk); };
  walk(data);
  return out.join('\n');
}

// ---- One reviewer ------------------------------------------------------------------------------------------------------------------------------
const repairText = (errors) => [
  'Your read failed these checks, so it is NOT USABLE as it stands. Fix every one and return the whole JSON object again, changing as little else as possible.',
  'Remember: no figure of your own in the text. A value you propose goes in proposedValue only, and you never state what it does to the bid.',
  ...errors.map((e) => `- ${e.code}: ${e.message}`),
].join('\n');

// Never throws for a model failure. `sent` is every piece of text THIS code wrote to the model (the system prompt, the user prompt, each
// repair request); the panel checks it against the other reviewer's output, and persists only hashes of it.
export async function runReviewer({ role, client, cfg, prices = {}, maxRepairs = 1, prompt, table, allowed }) {
  const messages = [{ role: 'user', content: prompt.user }];
  const sent = [prompt.system, prompt.user];
  const outputs = [];
  let usage = {};
  let costUsd = 0;
  let repairs = 0;
  const base = () => ({
    role, job: REVIEWERS[role].job, model: cfg.model, effort: cfg.effort ?? null, repairs, usage, costUsd: Math.round(costUsd * 10000) / 10000,
    inputHash: prompt.inputHash, promptHash: prompt.promptHash, repairPromptHashes: sent.slice(2).map(sha), outputHashes: outputs.map(sha), sent, outputs,
  });
  for (;;) {
    const r = await callJson({ client, cfg, system: prompt.system, messages, schema: prompt.schema });
    usage = addUsage(usage, r.usage ?? {});
    costUsd += estimateCost(r.usage, prices[cfg.model]) ?? 0;
    if (!r.ok) {
      return { ...base(), status: READ_STATUS.FAILED, verdict: IC_MEMO_VERDICTS.NOT_USABLE, read: null, errors: [{ code: 'MODEL_CALL', message: `The model call failed: ${r.reason}${r.detail ? ` (${r.detail})` : ''}` }] };
    }
    outputs.push(r.text);
    const checked = validateRead({ role, data: r.data, table });
    const figures = checkFigures({ text: readText(r.data), allowed });
    const errors = [...checked.errors, ...figures.unverifiedNumbers.map((raw) => ({ code: 'FIGURE_NOT_ALLOWED', message: `The figure "${raw}" is not in allowedNumbers, citedFacts or assumptionTable. Remove it.` }))];
    if (!errors.length) return { ...base(), status: READ_STATUS.USABLE, verdict: IC_MEMO_VERDICTS.USABLE, read: checked.read, errors: [], figuresChecked: figures.checkedCount };
    if (repairs >= maxRepairs) return { ...base(), status: READ_STATUS.BLOCKED, verdict: IC_MEMO_VERDICTS.NOT_USABLE, read: null, errors, figuresChecked: figures.checkedCount };
    repairs += 1;
    const repair = repairText(errors);
    sent.push(repair);
    messages.push({ role: 'assistant', content: r.text }, { role: 'user', content: repair });
  }
}
