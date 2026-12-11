// The underwriting panel, cut into the steps the graph runs as separate nodes (docs/agent-graph.md, docs/underwriting-panel.md).
// runPanel (src/uw-panel.mjs) does all of this in one call; here the two reads are two graph nodes, so the same steps are exposed
// one at a time, built from the panel's own pieces. Nothing the panel guarantees is dropped:
//   preparePanel   the deterministic evaluation (a refused packet reaches no model), the assumption table, ONE hashed data block and
//                  BOTH prompts, the per-reviewer jobs, the allowed numbers and the method tag: everything fixed before any model call.
//   storedRead     what is kept of a read: hashes of what was sent and received, never the prompts or the raw replies.
//   finishPanel    the independence check over what was really sent and received, the fail-closed block on a leak, the code chair,
//                  the record and memo under panel/<dealId>/ (the same files `outbound panel show|resolve` read), and the audit line.
// These mirror runPanel line for line and test/graph-underwriting.test.mjs holds the two to the same record. The clean fix is for
// src/uw-panel.mjs to export these three and have runPanel call them; that file is not this module's to edit.
import { join } from 'node:path';
import { evaluatePacket } from '../analysis.mjs';
import { methodVersion } from '../improve.mjs';
import { insideRepo } from '../paths.mjs';
import { writeJson, writeText, listFiles, audit, safeId } from '../store.mjs';
import { panelAssumptionTable, makeRerun, buildPanelAllowed } from '../uw-panel-table.mjs';
import { REVIEWERS, ROLES, READ_STATUS, buildPanelBrief, buildReviewerPrompt } from '../uw-panel-reads.mjs';
import { CHAIR_JOB, chairSynthesis, synthesisFigures, renderPanelMemo, runChairProse } from '../uw-panel-chair.mjs';
import { PANEL_ELEMENT, PANEL_DIR, checkIndependence } from '../uw-panel.mjs';

const MAX_RUNS_PER_DAY = 99;
const COST_DECIMALS = 10000;
const cents4 = (n) => Math.round(n * COST_DECIMALS) / COST_DECIMALS;

function panelJobs(models) {
  if (!models || typeof models !== 'object') throw new Error('The panel needs the model configuration (models.json).');
  return Object.fromEntries(ROLES.map((role) => {
    const cfg = models[REVIEWERS[role].job];
    if (!cfg?.model || !Number.isInteger(cfg.maxTokens)) throw new Error(`models.json has no usable "${REVIEWERS[role].job}" job (model, effort, maxTokens). The ${REVIEWERS[role].label.toLowerCase()} runs on its own job so a principal can point it at a different model.`);
    return [role, cfg];
  }));
}

// Everything that must exist, frozen, before either reviewer is called. Deterministic: the same packet, rules and date give the same
// hashes, which is how each reviewer node proves it is reading the brief the panel was opened with.
export function preparePanel({ dir, dealId, packet, models, playbooks, metros = [], methods = null, asOfDate }) {
  safeId(dealId);
  if (typeof dir !== 'string' || !dir.trim()) throw new Error('The panel needs the private data folder (dir).');
  if (insideRepo(dir)) throw new Error('The data folder is inside the repository. Panel memos hold asset detail and must be written outside it.');
  if (!playbooks?.assumptions || !playbooks?.sectorPlaybooks) throw new Error('The panel needs the analysis playbooks (analysis-playbooks.json).');
  const jobs = panelJobs(models);
  const evaluation = evaluatePacket({ packet, playbooks, metros, asOfDate });
  // Fail closed: no model sees a packet the deterministic engine refused.
  if (!evaluation.ok) return { ok: false, reason: evaluation.reason, errors: evaluation.validation?.errors ?? [] };
  const table = panelAssumptionTable({ packet, playbooks, evaluation });
  const brief = buildPanelBrief({ evaluation, packet, table, playbooks });
  const prompts = Object.fromEntries(ROLES.map((role) => [role, buildReviewerPrompt(role, { brief })]));
  return {
    ok: true, evaluation, table, brief, prompts, jobs,
    method: methods ? { element: PANEL_ELEMENT, version: methodVersion({ methods, element: PANEL_ELEMENT, key: dealId }) } : null,
    allowed: buildPanelAllowed({ evaluation, packet, table }),
    maxRepairs: models.maxRepairs ?? 1, prices: models.prices ?? {},
  };
}

export const storedRead = ({ sent, outputs, ...rest }) => rest;
const blockForLeak = (r) => ({ ...r, status: READ_STATUS.BLOCKED, verdict: 'NOT USABLE', read: null, errors: [...r.errors, { code: 'INDEPENDENCE', message: 'The independence check failed, so neither read is used.' }] });

function nextStem(dir, dealId, date) {
  const taken = new Set(listFiles(join(dir, PANEL_DIR, dealId), '.json').map((f) => f.replace(/\.json$/, '')));
  if (!taken.has(date)) return date;
  for (let n = 2; n <= MAX_RUNS_PER_DAY; n++) { const stem = `${date}-${String(n).padStart(2, '0')}`; if (!taken.has(stem)) return stem; }
  throw new Error(`More than ${MAX_RUNS_PER_DAY} panel runs for ${dealId} on ${date}.`);
}

// raw: { sponsor, skeptic } exactly as runReviewer returned them, WITH `sent` and `outputs` (the texts the independence check reads).
// chairClient is optional: the chair is code, and the prose pass is dropped if it fails its number check.
export async function finishPanel({ dir, dealId, packet, prepared, raw, models, playbooks, metros = [], asOfDate, chairClient = null, now = new Date() }) {
  const { evaluation, table, method, prices, maxRepairs } = prepared;
  const independence = checkIndependence(raw);
  const reads = Object.fromEntries(ROLES.map((role) => [role, storedRead(independence.ok ? raw[role] : blockForLeak(raw[role]))]));
  const rerun = makeRerun({ packet, playbooks, metros, asOfDate, evaluation, table });
  const synthesis = chairSynthesis({ evaluation, table, reads, rerun });

  let chair = null;
  if (chairClient && models[CHAIR_JOB]?.model) {
    chair = await runChairProse({ client: chairClient, cfg: models[CHAIR_JOB], prices, maxRepairs, synthesis, allowed: buildPanelAllowed({ evaluation, packet, table, ...synthesisFigures(synthesis) }) });
  }

  const stem = nextStem(dir, dealId, asOfDate);
  const record = {
    track: 'underwriting_panel', dealId, assetId: evaluation.assetId, date: asOfDate, run: stem, createdAt: now.toISOString(), method,
    evaluation, table, reads, independence, synthesis, chair,
    costUsd: cents4(ROLES.reduce((sum, role) => sum + reads[role].costUsd, 0) + (chair?.costUsd ?? 0)),
  };
  const memo = renderPanelMemo(record);
  const base = join(dir, PANEL_DIR, dealId, stem);
  writeJson(`${base}.json`, record);
  writeText(`${base}.md`, memo);
  audit(dir, {
    type: 'uw_panel', dealId, run: stem, status: synthesis.status, usable: synthesis.usable, disagreements: synthesis.disagreements.length,
    independent: independence.ok, inputHash: independence.inputHash, promptHashes: Object.fromEntries(ROLES.map((role) => [role, reads[role].promptHash])),
    method: method?.version ?? null, costUsd: record.costUsd,
  });
  return { record, memo, path: `${base}.json`, memoPath: `${base}.md` };
}
