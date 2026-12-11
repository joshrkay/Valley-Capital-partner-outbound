// The underwriting half of the pipeline graph (docs/agent-graph.md): the data-room reader's cited packet, then the panel as four
// nodes: a brief (code), the sponsor and the credit skeptic as two PARALLEL model nodes that never see each other's output, and the
// chair (code). The reviewer nodes are handed a cut of the state that holds no read at all, their prompts come from one hashed
// brief, and the chair checks what was really sent to each against what the other really wrote before it uses either.
import { randomUUID } from 'node:crypto';
import { readJson, writeJson, audit } from '../store.mjs';
import { evaluatePacket } from '../analysis.mjs';
import { buildPacket } from '../dataroom.mjs';
import { REVIEWERS, ROLES, READ_STATUS, runReviewer } from '../uw-panel-reads.mjs';
import { fmtMoney } from '../uw-panel-table.mjs';
import { preparePanel, storedRead, finishPanel } from './panel-steps.mjs';
import { clientFor } from './deps.mjs';
import { workPath } from './nodes-sourcing.mjs';

const MAX_LISTED = 8;
const words = (s) => String(s ?? '').replaceAll('_', ' ');
const READ_CHANNEL = Object.freeze({ sponsor: 'sponsorRead', skeptic: 'skepticRead' });

// ---- Data-room reader: the cited packet, and whether underwriting may stand on it (code; PDFs are extracted and confirmed by a principal) --
export async function dataRoom(state, t) {
  const { dealId } = state;
  const playbooks = t.deps.playbooks();
  const packet = buildPacket({ dir: t.dir, dealId, asOfDate: t.day, playbooks, methods: t.deps.methods });
  const evaluation = evaluatePacket({ packet, playbooks, metros: t.deps.metros(), asOfDate: t.day });
  const conflicts = { unresolved: 0, awaiting_confirmation: 0, resolved: 0 };
  for (const c of packet.conflicts) conflicts[c.status] = (conflicts[c.status] ?? 0) + 1;
  const flags = { block: packet.flags.filter((f) => f.severity === 'block').length, warn: packet.flags.filter((f) => f.severity === 'warn').length };
  const missingRequired = evaluation.ok ? evaluation.readiness.missingRequired : [];
  const blockers = [
    ...(evaluation.ok ? [] : [`The analysis engine refuses the packet: ${evaluation.reason}`]),
    ...(packet.documents.length ? [] : ['No document is registered in the data room.']),
    ...(missingRequired.length ? [`Required figures are missing: ${missingRequired.join(', ')}.`] : []),
    ...(conflicts.unresolved ? [`${conflicts.unresolved} conflict(s) between documents are unresolved; the packet carries neither value.`] : []),
    ...(flags.block ? [`${flags.block} document flag(s) block a figure: ${packet.flags.filter((f) => f.severity === 'block').map((f) => f.code).join(', ')}.`] : []),
  ];
  const path = workPath(t.dir, t.threadId, 'packet.json');
  writeJson(path, packet);
  const usable = blockers.length === 0;
  return {
    update: {
      packet: {
        dealId, asOfDate: t.day, path, usable, blockers, evaluationOk: evaluation.ok, missingRequired,
        documents: packet.documents.length, facts: Object.keys(packet.facts).length, excluded: packet.excluded.length, conflicts, flags,
        gaps: packet.gaps.slice(0, MAX_LISTED).map((g) => (g.type === 'document' ? `${g.priority} document: ${g.id}` : `${g.priority} figure: ${g.field} (${words(g.state)})`)),
        nextSteps: packet.nextSteps.slice(0, MAX_LISTED), method: packet.method,
      },
    },
    event: usable ? 'ran' : 'blocked',
    summary: usable
      ? `Packet built for ${dealId}: ${packet.documents.length} document(s), ${Object.keys(packet.facts).length} cited figure(s), ${packet.gaps.length} gap(s). Provisional: no sourcing sign-off is recorded.`
      : `The packet for ${dealId} is NOT usable for underwriting: ${blockers.join(' ')}`,
  };
}

// The packet the brief was built from, and the panel's deterministic preparation of it. Each panel node rebuilds this from the same
// file and date and checks the hashes, so the state carries a path and two hashes instead of the prompts.
function prepared(state, t) {
  const { uw } = state;
  const packet = readJson(uw.packetPath, null);
  if (!packet) throw new Error(`The packet file for this panel is gone (${uw.packetPath}). Build the packet again.`);
  const prep = preparePanel({ dir: t.dir, dealId: uw.dealId, packet, models: t.deps.rules().models, playbooks: t.deps.playbooks(), metros: t.deps.metros(), methods: t.deps.methods, asOfDate: uw.asOfDate });
  if (!prep.ok || prep.brief.inputHash !== uw.inputHash || ROLES.some((role) => prep.prompts[role].promptHash !== uw.promptHashes[role])) {
    throw new Error('The packet or the rules changed after the panel brief was written, so the reads would not be of the same input. Run the panel again from the brief.');
  }
  return { packet, prep };
}

// ---- Panel brief (code): one hashed data block and both prompts fixed before any model is called ---------------------------------------
export async function uwBrief(state, t) {
  const { dealId } = state;
  const packetPath = state.packet.path;
  const packet = readJson(packetPath, null);
  if (!packet) throw new Error(`The packet file is gone (${packetPath}). Build the packet again.`);
  const prep = preparePanel({ dir: t.dir, dealId, packet, models: t.deps.rules().models, playbooks: t.deps.playbooks(), metros: t.deps.metros(), methods: t.deps.methods, asOfDate: t.day });
  if (!prep.ok) {
    audit(t.dir, { type: 'uw_panel_refused', dealId, errors: prep.errors.length });
    throw new Error(`The panel refused the packet, so no reviewer saw it: ${prep.reason}`);
  }
  // Both clients are checked here, so a missing one stops the panel before either reviewer has been called.
  for (const role of ROLES) clientFor(t.deps, role, `the ${REVIEWERS[role].label.toLowerCase()}`);
  return {
    update: {
      uw: { dealId, packetPath, asOfDate: t.day, runKey: randomUUID(), inputHash: prep.brief.inputHash, promptHashes: Object.fromEntries(ROLES.map((role) => [role, prep.prompts[role].promptHash])), method: prep.method },
      sponsorRead: null, skepticRead: null, panel: null,
    },
    summary: `Panel brief written for ${dealId}: one data block (hash ${prep.brief.inputHash.slice(0, 12)}) and both reviewers' prompts, fixed before either model is called.`,
  };
}

// ---- The two reviewers (model-backed). `state` here is the cut the graph hands a reviewer: the brief, and no read of any kind. ---------
const reviewer = (role) => async function review(state, t) {
  const { uw } = state;
  const { prep } = prepared(state, t);
  const raw = await runReviewer({ role, client: clientFor(t.deps, role, `the ${REVIEWERS[role].label.toLowerCase()}`), cfg: prep.jobs[role], prices: prep.prices, maxRepairs: prep.maxRepairs, prompt: prep.prompts[role], table: prep.table, allowed: prep.allowed });
  // What was sent and received stays in this process for the chair's independence check; only hashes are written anywhere.
  t.transient.set(`${uw.runKey}|${role}`, { sent: raw.sent, outputs: raw.outputs });
  const kept = storedRead(raw);
  const path = workPath(t.dir, t.threadId, `read-${role}.json`);
  writeJson(path, { runKey: uw.runKey, ...kept });
  const usable = raw.status === READ_STATUS.USABLE;
  return {
    update: {
      [READ_CHANNEL[role]]: {
        role, runKey: uw.runKey, status: raw.status, verdict: raw.verdict, stance: raw.read?.stance ?? null, challenges: raw.read?.challenges.length ?? 0, risks: raw.read?.risks.length ?? 0,
        repairs: raw.repairs, model: raw.model, costUsd: raw.costUsd, errors: raw.errors.map((e) => e.code), inputHash: raw.inputHash, promptHash: raw.promptHash, path,
      },
    },
    event: usable ? 'ran' : 'blocked',
    summary: usable
      ? `${REVIEWERS[role].label}: a usable read (${words(raw.read.stance)}), ${raw.read.challenges.length} assumption(s) challenged, ${raw.read.risks.length} risk(s), written without sight of the other read.`
      : `${REVIEWERS[role].label}: NOT USABLE (${raw.status}: ${[...new Set(raw.errors.map((e) => e.code))].join(', ')}). Nothing it said is used.`,
    costUsd: raw.costUsd, usage: raw.usage,
  };
};
export const uwSponsor = reviewer('sponsor');
export const uwSkeptic = reviewer('skeptic');

// ---- IC chair (code; an optional number-checked prose pass): independence, the synthesis, the record, the memo, the audit -------------
export async function icChair(state, t) {
  const { uw } = state;
  const { packet, prep } = prepared(state, t);
  const raw = {};
  for (const role of ROLES) {
    const summary = state[READ_CHANNEL[role]];
    const kept = summary?.runKey === uw.runKey ? readJson(summary.path, null) : null;
    const texts = t.transient.get(`${uw.runKey}|${role}`);
    // Without the texts the independence check cannot be made, and a read that cannot be shown independent is not used.
    if (!kept || kept.runKey !== uw.runKey || !texts) throw new Error(`The ${REVIEWERS[role].label.toLowerCase()}'s read from this run is not at hand, so its independence cannot be checked. The panel is run again from the brief.`);
    const { runKey, ...read } = kept;
    raw[role] = { ...read, ...texts };
  }
  const models = t.deps.rules().models;
  const done = await finishPanel({ dir: t.dir, dealId: uw.dealId, packet, prepared: prep, raw, models, playbooks: t.deps.playbooks(), metros: t.deps.metros(), asOfDate: uw.asOfDate, chairClient: t.deps.clients.chair ?? null, now: t.now });
  for (const role of ROLES) t.transient.delete(`${uw.runKey}|${role}`);
  const { record } = done;
  const s = record.synthesis;
  const range = s.bidRange ? { low: fmtMoney(s.bidRange.low.bid), high: fmtMoney(s.bidRange.high.bid), lowFrom: s.bidRange.low.scenario, highFrom: s.bidRange.high.scenario } : null;
  return {
    update: {
      panel: {
        dealId: uw.dealId, run: record.run, path: done.path, memoPath: done.memoPath, status: s.status, usable: s.usable,
        missing: s.missing.map((m) => ({ role: m.role, label: REVIEWERS[m.role].label, status: m.status })),
        independent: record.independence.ok, sameInput: record.independence.sameInput,
        agreements: s.agreements.length, disagreements: s.disagreements.length, unopposed: s.unopposed.length, forPrincipal: s.forPrincipal.length,
        bidRange: range, bidRangeWithheld: s.bidRangeWithheld, recommendation: null, chairProse: record.chair?.status ?? 'not_requested',
        costUsd: record.costUsd, method: record.method,
      },
    },
    event: range ? 'ran' : 'blocked',
    summary: range
      ? `Chair: both reads usable and independent; ${s.disagreements.length} disagreement(s), ${s.agreements.length} agreement(s). Code re-runs give a bid range of ${range.low} to ${range.high}: a range, not a recommendation.`
      : `Chair: NO bid range. ${s.bidRangeWithheld}${record.independence.ok ? '' : ' The independence check failed, so neither read is used.'}`,
    costUsd: record.chair?.costUsd ?? 0, usage: record.chair?.usage ?? {},
  };
}
