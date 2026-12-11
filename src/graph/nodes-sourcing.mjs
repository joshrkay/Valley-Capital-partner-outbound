// The sourcing half of the pipeline graph (docs/agent-graph.md): Scout -> Detective and Market analyst in parallel -> Screen.
// Each node wraps an existing agent module with its real signature and stores a summary plus the path of what the agent wrote.
// A node returns { update, summary, event?, costUsd?, usage? }; the wrapper in src/graph/build.mjs turns that into state, the
// activity line and the cost, and turns a throw into a failed step. Nothing here contacts anyone.
import { join } from 'node:path';
import { writeJson, safeId } from '../store.mjs';
import { SECTORS, HOLDER_KINDS, resolveMetro } from '../sourcing.mjs';
import { readSignals } from '../distress-signals.mjs';
import { applyStacksToLeads } from '../distress-signals-match.mjs';
import { deriveOpenQuestions, runDetective, readDetective } from '../detective.mjs';
import { buildMacroBrief, composeMarketView } from '../macro.mjs';
import { buildSubmarketBrief } from '../market-intel.mjs';
import { latestPack } from '../market.mjs';
import { evaluateLead } from '../engagement.mjs';
import { methodVersion } from '../improve.mjs';
import { clientFor } from './deps.mjs';

export const WORK_REL = 'graph/work';
const MAX_POINTS_SHOWN = 3;
const words = (s) => String(s ?? '').replaceAll('_', ' ');
const tag = (methods, element, key) => (methods?.elements?.[element] ? { element, version: methodVersion({ methods, element, key }) } : null);
export const workPath = (dir, threadId, name) => join(dir, WORK_REL, safeId(threadId), name);
// A step that failed after spending on a model: the cost travels with the failure, so it is still counted.
export const failure = (message, { costUsd = 0, usage = {} } = {}) => Object.assign(new Error(message), { costUsd, usage });

// ---- Scout: the lead as the desk reads it, with the distress signals on record stacked onto it -------------------------------------
function checkedLead(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('A lead must be one JSON object (the shape `outbound sourcing desk --leads` reads).');
  safeId(raw.id);
  const holderKind = raw.holderKind ?? 'bank';
  if (!HOLDER_KINDS.includes(holderKind)) throw new Error(`Unknown holderKind "${holderKind}". Use ${HOLDER_KINDS.join(', ')}.`);
  return { ...raw, holderKind };
}

export async function scout(state, t) {
  const lead = checkedLead(state.lead);
  const metros = t.deps.metros();
  const needs = [
    ...(SECTORS.includes(lead.sector) ? [] : ['a sector in the buy box']),
    ...(resolveMetro(metros, lead.metro) ? [] : ['a target metro']),
    ...(typeof lead.balance === 'number' ? [] : ['a loan balance']),
  ];
  const rules = t.deps.signalRules();
  const signals = readSignals({ dir: t.dir, asOfDate: t.day, rules, metros });
  const stacked = applyStacksToLeads({ leads: [lead], signals, asOfDate: t.day, rules, metros, methods: t.deps.methods });
  // The matched signal rows stay in signals/; the lead carries the stack the desk reads and nothing bulkier.
  const { signalMatches, ...withStack } = stacked.leads[0];
  const stack = withStack.signalStack ?? null;
  const method = tag(t.deps.methods, 'lead', lead.id);
  const summary = stack
    ? { tier: stack.tier, score: stack.score, types: stack.distinctTypes, reasons: stack.reasons, filled: withStack.signalFilled ?? [], signals: (signalMatches ?? []).length }
    : null;
  return {
    update: { lead: { ...withStack, ...(method ? { method } : {}), ...(needs.length ? { needs } : {}) }, signalStack: summary },
    summary: `Lead ${lead.id} taken in${stack ? `; distress signals stack ${stack.tier} (${stack.score}): ${stack.reasons.join(' ')}` : `; no distress signal on record matches it (${signals.length} current signal(s) checked)`}${needs.length ? `. It still lacks ${needs.join(', ')}.` : '.'}`,
  };
}

// ---- Detective: who holds the debt today, from public records, every finding quote-checked (model-backed) ---------------------------
export async function detective(state, t) {
  const { lead } = state;
  const { chain, questions } = deriveOpenQuestions({ lead });
  const researchable = questions.filter((q) => q.researchable).length;
  if (t.deps.dryRun) {
    return {
      update: { ownership: { dryRun: true, holder: null, capitalStructure: chain.capitalStructure, verification: chain.verificationStatus, openQuestions: questions.length, researchable } },
      summary: `Dry run: the Detective would research ${researchable} of ${questions.length} open question(s). No model was called.`,
      costUsd: 0, usage: {},
    };
  }
  const models = t.deps.rules().models;
  const client = researchable ? clientFor(t.deps, 'detective', 'the Detective') : null;
  const r = await runDetective({ client, dir: t.dir, lead, models, methods: t.deps.methods, now: t.now, institutionDomains: t.deps.institutionDomains, primaryDomains: t.deps.primaryDomains });
  if (!r.ok) throw failure(`The Detective did not finish (${words(r.reason)}). Nothing was written about who holds the debt.`, { costUsd: r.costUsd ?? 0, usage: r.usage ?? {} });
  const record = readDetective({ dir: t.dir, leadId: lead.id });
  const proposed = Object.keys(record?.verdict?.proposedOwnershipInput ?? {});
  return {
    update: {
      ownership: {
        holder: r.holder, holderKind: r.holderKind, seat: r.seat, verification: r.verification, confidence: r.confidence,
        contradictions: r.contradictions, openQuestions: r.openQuestions, contacts: r.contacts, usable: r.usable, unusable: r.unusable,
        modelCalled: r.modelCalled, auditRan: r.auditRan, proposedChange: proposed, methodVersion: r.methodVersion,
        path: r.path, recordPath: join(t.dir, 'detective', `${lead.id}.json`),
      },
    },
    summary: `${r.holder ? `Holder today: ${r.holder}` : 'No holder identified'} (${words(r.verification)}, confidence ${r.confidence}); ${r.usable} verified finding(s), ${r.unusable} not usable, ${r.contradictions} contradiction(s), ${r.openQuestions} question(s) left for a principal.${r.contacts ? ` ${r.contacts} published contact(s), all unconfirmed.` : ''}${proposed.length ? ' It proposes a change to the lead; the change is not applied.' : ''}`,
    costUsd: r.costUsd ?? 0, usage: r.usage ?? {},
  };
}

// ---- Market analyst: macro, then metro, then submarket, in one view (code; every figure is a stored observation) ---------------------
export async function marketAnalyst(state, t) {
  const { lead } = state;
  const metros = t.deps.metros();
  const metro = resolveMetro(metros, lead.metro);
  if (!SECTORS.includes(lead.sector) || !metro) {
    const reason = `No market view: the lead names ${SECTORS.includes(lead.sector) ? 'no target metro' : 'no sector in the buy box'}.`;
    return { update: { market: { available: false, reason } }, summary: reason };
  }
  const { methods } = t.deps;
  const macroBrief = buildMacroBrief({ dir: t.dir, asOfDate: t.day, sector: lead.sector, series: t.deps.macroSeries(), methods });
  const submarketBrief = buildSubmarketBrief({ dir: t.dir, sector: lead.sector, metro: metro.cbsa, submarket: lead.submarket ?? null, asOfDate: t.day, metros });
  const view = composeMarketView({ macroBrief, submarketBrief, marketPack: latestPack(t.dir), methods });
  const path = t.deps.dryRun ? null : workPath(t.dir, t.threadId, 'market-view.json');
  if (path) writeJson(path, view);
  return {
    update: {
      market: {
        available: true, place: view.place, sector: view.sector, metro: view.metro, submarket: view.submarket, asOfDate: view.asOfDate,
        talkingPoints: view.talkingPoints.length, outreachSafe: view.outreachSafe.length, gaps: view.gaps.length,
        points: view.talkingPoints.slice(0, MAX_POINTS_SHOWN).map((p) => ({ level: p.level, use: p.use, text: p.text })),
        method: view.method ?? null, path,
      },
    },
    summary: `Market view for ${view.sector} in ${view.place}: ${view.talkingPoints.length} talking point(s), ${view.outreachSafe.length} usable in a message, ${view.gaps.length} gap(s) to fill.`,
  };
}

// ---- Screen: worth a touch, or held and why (code: evaluateLead) ----------------------------------------------------------------------
export async function screen(state, t) {
  const { lead } = state;
  const method = tag(t.deps.methods, 'screen', lead.id);
  let evaluation;
  try { evaluation = evaluateLead({ lead, asOfDate: t.day }); }
  catch (error) {
    // A lead the desk cannot evaluate is held with the reason, which is the screen's own answer; it is not passed and not hidden.
    const hold = { code: 'CANNOT_EVALUATE', message: error.message };
    return { update: { screening: { worthATouch: false, verdict: null, screenScore: null, holds: [hold], notes: [], method }, status: 'held' }, event: 'held', summary: `Held: ${hold.message}` };
  }
  const w = evaluation.whoToContact;
  const screening = {
    worthATouch: evaluation.worthATouch, verdict: evaluation.verdict, screenScore: evaluation.screenScore, holds: evaluation.holds, notes: evaluation.notes,
    sector: evaluation.sector, metro: evaluation.metro, seat: w.seat, audience: w.audience, capitalStructure: w.capitalStructure, currentHolder: w.currentHolder,
    decisionSeats: w.decisionSeats, openOwnershipChecks: w.openOwnershipChecks,
    // The private relationship network stays where it is: the thread records only that a warm route exists.
    warmRoutes: (w.warmRoutes ?? []).length, timing: evaluation.timing, method,
  };
  if (!evaluation.worthATouch) {
    const proposal = (state.ownership?.proposedChange ?? []).length ? ' The Detective proposes a change to the lead; a principal applies it to the lead file and starts a new thread.' : '';
    return { update: { screening, status: 'held' }, event: 'held', summary: `Held: ${evaluation.holds.map((h) => h.message).join(' ')}${proposal}` };
  }
  const end = t.deps.dryRun ? ' Dry run: the thread stops here, before a principal is asked anything.' : '';
  return { update: { screening }, summary: `Worth a touch: the screen says ${words(evaluation.verdict)} (score ${evaluation.screenScore}). Write to the ${words(w.seat)} seat.${evaluation.notes.length ? ` ${evaluation.notes.join(' ')}` : ''}${end}` };
}
