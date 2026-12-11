// The underwriting panel (docs/underwriting-panel.md): two independent model reads of one Sourcing Handoff Packet and a code chair.
//   runPanel            evaluate the packet (code), run the sponsor and the credit skeptic separately, synthesise, persist, audit.
//   recordResolution    a principal records which document settled a disagreement and whom it favoured.
//   tallyResolutions    whose objections proved right, for the improvement loop (docs/improvement-loop.md).
//
// The three conditions the panel exists to keep, each enforced in code and tested (test/uw-panel.test.mjs):
//   1. INDEPENDENCE. Both prompts are built, from one hashed data block, before either model is called. Each reviewer has its own prompt
//      builder, its own models.json job and its own injected client. After the run, everything this code sent to one reviewer is checked
//      for the other's output; a hit blocks BOTH reads.
//   2. NO MODEL ARITHMETIC. Reviewers argue assumptions by key. A figure in their text that is not in the allowed set blocks the read.
//      When a reviewer proposes a value, code re-runs the Track 2 engine and reports the bid.
//   3. THE CHAIR DOES NOT AVERAGE. Disagreements are listed with both positions, the code-computed bid under each and the document that
//      settles it. The output is a range and a list of decisions for a principal. One usable read gives no range at all.
//
// Data: everything is written under the private data folder `dir` (panel/<dealId>/<date>.json and .md, panel/resolutions.jsonl). Nothing
// here contacts anyone, and nothing here reads the outreach side (accounts, drafts, touches).
import { join } from 'node:path';
import { evaluatePacket } from './analysis.mjs';
import { methodVersion } from './improve.mjs';
import { insideRepo } from './paths.mjs';
import { readJson, writeJson, writeText, readJsonl, appendJsonl, listFiles, audit, safeId } from './store.mjs';
import { panelAssumptionTable, makeRerun, buildPanelAllowed } from './uw-panel-table.mjs';
import { REVIEWERS, ROLES, READ_STATUS, buildPanelBrief, buildReviewerPrompt, runReviewer } from './uw-panel-reads.mjs';
import { CHAIR_JOB, chairSynthesis, synthesisFigures, renderPanelMemo, runChairProse } from './uw-panel-chair.mjs';

export { PANEL_ASSUMPTIONS, panelAssumptionTable, makeRerun, checkFigures, buildPanelAllowed } from './uw-panel-table.mjs';
export { REVIEWERS, RESOLUTION_PATHS, SKEPTIC_CHECKLIST, buildPanelBrief, buildSponsorPrompt, buildSkepticPrompt, validateRead, runReviewer } from './uw-panel-reads.mjs';
export { chairSynthesis, renderPanelMemo, buildChairPrompt } from './uw-panel-chair.mjs';

export const PANEL_ELEMENT = 'underwriting';
export const PANEL_DIR = 'panel';
export const RESOLUTIONS_REL = 'panel/resolutions.jsonl';
export const FAVORED = Object.freeze(['sponsor', 'skeptic', 'neither']);
const MIN_LEAK_LENGTH = 40;      // an output shorter than this could sit inside a prompt by chance ("{}"); it is not evidence of a leak
const MAX_RUNS_PER_DAY = 99;
const MAX_SETTLED_BY = 200;
const YMD = /^\d{4}-\d{2}-\d{2}$/;
const plain = (x) => typeof x === 'string' && x.trim().length > 0 && !/[\u0000-\u001f\u007f]/.test(x);
const cents4 = (n) => Math.round(n * 10000) / 10000;

function panelJobs(models) {
  if (!models || typeof models !== 'object') throw new Error('The panel needs the model configuration (models.json).');
  const jobs = {};
  for (const role of ROLES) {
    const cfg = models[REVIEWERS[role].job];
    if (!cfg?.model || !Number.isInteger(cfg.maxTokens)) throw new Error(`models.json has no usable "${REVIEWERS[role].job}" job (model, effort, maxTokens). The ${REVIEWERS[role].label.toLowerCase()} runs on its own job so a principal can point it at a different model.`);
    jobs[role] = cfg;
  }
  return jobs;
}

// Condition 1, checked after the fact: the same data went to both, and nothing sent to one reviewer contains the other's output.
export function checkIndependence(results) {
  const leaks = [];
  for (const [reader, other] of [['sponsor', 'skeptic'], ['skeptic', 'sponsor']]) {
    const hit = results[other].outputs.some((out) => out.length >= MIN_LEAK_LENGTH && results[reader].sent.some((s) => s.includes(out)));
    if (hit) leaks.push(`text sent to the ${reader} contains the ${other}'s output`);
  }
  const sameInput = results.sponsor.inputHash === results.skeptic.inputHash;
  if (!sameInput) leaks.push('the two reviewers were given different inputs');
  return { ok: leaks.length === 0, sameInput, inputHash: results.sponsor.inputHash, leaks };
}

const blockForLeak = (r) => ({ ...r, status: READ_STATUS.BLOCKED, verdict: 'NOT USABLE', read: null, errors: [...r.errors, { code: 'INDEPENDENCE', message: 'The independence check failed, so neither read is used.' }] });
// What is kept of a read: hashes of what was sent and received, never the prompts or raw replies.
const stored = ({ sent, outputs, ...rest }) => rest;

function nextStem(dir, dealId, date) {
  const taken = new Set(listFiles(join(dir, PANEL_DIR, dealId), '.json').map((f) => f.replace(/\.json$/, '')));
  if (!taken.has(date)) return date;
  for (let n = 2; n <= MAX_RUNS_PER_DAY; n++) { const stem = `${date}-${String(n).padStart(2, '0')}`; if (!taken.has(stem)) return stem; }
  throw new Error(`More than ${MAX_RUNS_PER_DAY} panel runs for ${dealId} on ${date}.`);
}

// clients: { sponsor, skeptic, chair? }. Two clients on purpose: one may be a different provider later. Passing the same client twice is
// allowed; independence rests on the prompts, not on the transport. `models` is models.json (or rules.models); `metros` the metros list
// (or rules.metros.metros); `methods` null leaves the run untagged, as writeEngagementDraft does.
export async function runPanel({ dir, dealId, packet, clients = {}, models = null, playbooks, metros = null, rules = null, methods = null, now = new Date(), dryRun = false }) {
  safeId(dealId);
  if (!plain(dir)) throw new Error('The panel needs the private data folder (dir).');
  if (insideRepo(dir)) throw new Error('The data folder is inside the repository. Panel memos hold asset detail and must be written outside it.');
  if (!playbooks?.assumptions || !playbooks?.sectorPlaybooks) throw new Error('The panel needs the analysis playbooks (analysis-playbooks.json).');
  const modelCfg = models ?? rules?.models ?? null;
  const jobs = panelJobs(modelCfg);
  const date = now.toISOString().slice(0, 10);
  const metroList = metros ?? rules?.metros?.metros ?? [];
  const evaluation = evaluatePacket({ packet, playbooks, metros: metroList, asOfDate: date });
  if (!evaluation.ok) {
    // Fail closed: no model sees a packet the deterministic engine refused.
    if (!dryRun) audit(dir, { type: 'uw_panel_refused', dealId, errors: evaluation.validation?.errors?.length ?? 0 });
    return { ok: false, refused: true, reason: evaluation.reason, errors: evaluation.validation?.errors ?? [] };
  }
  const table = panelAssumptionTable({ packet, playbooks, evaluation });
  const brief = buildPanelBrief({ evaluation, packet, table, playbooks });
  // Both prompts exist, frozen, before any model is called.
  const prompts = Object.fromEntries(ROLES.map((role) => [role, buildReviewerPrompt(role, { brief })]));
  const method = methods ? { element: PANEL_ELEMENT, version: methodVersion({ methods, element: PANEL_ELEMENT, key: dealId }) } : null;
  if (dryRun) {
    return { ok: true, dryRun: true, dealId, date, method, table, inputHash: brief.inputHash, prompts: Object.fromEntries(ROLES.map((role) => [role, { job: prompts[role].job, model: jobs[role].model, system: prompts[role].system, user: prompts[role].user, schema: prompts[role].schema, inputHash: prompts[role].inputHash, promptHash: prompts[role].promptHash }])) };
  }
  for (const role of ROLES) if (!clients?.[role]) throw new Error(`clients.${role} is required: the ${REVIEWERS[role].label.toLowerCase()} runs on its own model client. Use dryRun to see the prompts without calling a model.`);

  const maxRepairs = modelCfg.maxRepairs ?? 1;
  const prices = modelCfg.prices ?? {};
  const allowed = buildPanelAllowed({ evaluation, packet, table });
  const ran = await Promise.all(ROLES.map((role) => runReviewer({ role, client: clients[role], cfg: jobs[role], prices, maxRepairs, prompt: prompts[role], table, allowed })));
  const raw = Object.fromEntries(ROLES.map((role, i) => [role, ran[i]]));
  const independence = checkIndependence(raw);
  const reads = Object.fromEntries(ROLES.map((role) => [role, stored(independence.ok ? raw[role] : blockForLeak(raw[role]))]));

  const rerun = makeRerun({ packet, playbooks, metros: metroList, asOfDate: date, evaluation, table });
  const synthesis = chairSynthesis({ evaluation, table, reads, rerun });

  let chair = null;
  if (clients.chair && modelCfg[CHAIR_JOB]?.model) {
    chair = await runChairProse({ client: clients.chair, cfg: modelCfg[CHAIR_JOB], prices, maxRepairs, synthesis, allowed: buildPanelAllowed({ evaluation, packet, table, ...synthesisFigures(synthesis) }) });
  }

  const stem = nextStem(dir, dealId, date);
  const record = {
    track: 'underwriting_panel', dealId, assetId: evaluation.assetId, date, run: stem, createdAt: now.toISOString(), method,
    evaluation, table, reads, independence, synthesis, chair,
    costUsd: cents4(ROLES.reduce((s, role) => s + reads[role].costUsd, 0) + (chair?.costUsd ?? 0)),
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
  return { ok: true, dealId, date, run: stem, path: `${base}.json`, memoPath: `${base}.md`, record, memo };
}

// ---- Reading a stored panel ---------------------------------------------------------------------------------------------------------------------
export function listPanelRuns({ dir, dealId }) {
  return listFiles(join(dir, PANEL_DIR, safeId(dealId)), '.json').map((f) => f.replace(/\.json$/, '')).sort();
}

// `run` is a stored run's name (the date, or the date and a counter for a second run that day). Default: the latest.
export function loadPanel({ dir, dealId, run = null }) {
  const runs = listPanelRuns({ dir, dealId });
  if (!runs.length) throw new Error(`No panel has been run for ${dealId}.`);
  const stem = run ?? runs.at(-1);
  if (!runs.includes(stem)) throw new Error(`No panel run "${stem}" for ${dealId}. Stored runs: ${runs.join(', ')}.`);
  return readJson(join(dir, PANEL_DIR, dealId, `${stem}.json`), null);
}

// ---- Scoring the reviewers ---------------------------------------------------------------------------------------------------------------------
// A principal records what settled a disagreement once the document is in hand. settledBy names the document ("appraisal dated ..."),
// not a person. The last record for a disagreement stands, as with improvement-loop verdicts.
export function recordResolution({ dir, dealId, disagreementId, settledBy, favored, by, run = null, now = new Date() }) {
  if (!FAVORED.includes(favored)) throw new Error(`favored must be one of: ${FAVORED.join(', ')}.`);
  if (!plain(by)) throw new Error('--by NAME is required: the principal recording the resolution.');
  if (!plain(settledBy) || settledBy.length > MAX_SETTLED_BY) throw new Error(`--settled-by is required: the document that settled it, in ${MAX_SETTLED_BY} characters or fewer.`);
  const panel = loadPanel({ dir, dealId, run });
  const d = panel.synthesis.disagreements.find((x) => x.id === disagreementId);
  if (!d) throw new Error(`"${disagreementId}" is not a disagreement in panel ${dealId}/${panel.run}. Use one of: ${panel.synthesis.disagreements.map((x) => x.id).join(', ') || '(this panel has none)'}.`);
  const rec = {
    type: 'resolution', dealId, run: panel.run, disagreementId, assumption: d.assumption, kind: d.kind, raisedBy: d.raisedBy,
    sector: panel.evaluation.sector, method: panel.method?.version ?? null, models: Object.fromEntries(ROLES.map((role) => [role, panel.reads[role]?.model ?? null])),
    settledBy: settledBy.trim(), favored, by: by.trim(), date: now.toISOString().slice(0, 10), recordedAt: now.toISOString(),
  };
  appendJsonl(join(dir, RESOLUTIONS_REL), rec);
  audit(dir, { type: 'uw_panel_resolution', dealId, run: panel.run, disagreementId, favored, by: rec.by });
  return rec;
}

const emptyScore = () => ({ raised: 0, upheld: 0, overruled: 0, neither: 0, rate: null });

// Whose objections proved right. A reviewer "raised" a disagreement when it challenged the table value; it is upheld when the document
// favoured it, overruled when the document favoured the other reviewer. `since` (YYYY-MM-DD) limits the window.
export function tallyResolutions({ dir, since = null }) {
  if (since !== null && !YMD.test(String(since))) throw new Error('--since must be YYYY-MM-DD.');
  const latest = new Map();
  for (const l of readJsonl(join(dir, RESOLUTIONS_REL))) if (l?.type === 'resolution') latest.set(`${l.dealId}|${l.run}|${l.disagreementId}`, l);
  const rows = [...latest.values()].filter((l) => !since || l.date >= since);
  const favored = Object.fromEntries(FAVORED.map((f) => [f, rows.filter((l) => l.favored === f).length]));
  const reviewers = Object.fromEntries(ROLES.map((role) => [role, emptyScore()]));
  const byAssumption = {};
  for (const l of rows) {
    const slot = byAssumption[l.assumption] ?? Object.fromEntries(FAVORED.map((f) => [f, 0]));
    byAssumption[l.assumption] = { ...slot, [l.favored]: slot[l.favored] + 1 };
    for (const role of l.raisedBy ?? []) {
      const s = reviewers[role];
      const outcome = l.favored === role ? 'upheld' : l.favored === 'neither' ? 'neither' : 'overruled';
      reviewers[role] = { ...s, raised: s.raised + 1, [outcome]: s[outcome] + 1 };
    }
  }
  for (const role of ROLES) { const s = reviewers[role]; const decided = s.upheld + s.overruled; reviewers[role] = { ...s, rate: decided ? s.upheld / decided : null }; }
  return { track: 'underwriting_panel_scores', since, total: rows.length, favored, reviewers, byAssumption };
}

export function renderResolutionTally(t) {
  const pct = (r) => (r === null ? 'n/a' : `${(r * 100).toFixed(0)}%`);
  const lines = [
    `Underwriting panel: whose objections proved right${t.since ? ` (since ${t.since})` : ''}`,
    `${t.total} disagreement(s) settled by a document: sponsor favoured ${t.favored.sponsor}, skeptic favoured ${t.favored.skeptic}, neither ${t.favored.neither}.`,
    ...ROLES.map((role) => { const s = t.reviewers[role]; return `  ${REVIEWERS[role].label.padEnd(15)} raised ${String(s.raised).padStart(3)}  upheld ${String(s.upheld).padStart(3)}  overruled ${String(s.overruled).padStart(3)}  neither ${String(s.neither).padStart(3)}  upheld rate ${pct(s.rate)}`; }),
  ];
  const keys = Object.keys(t.byAssumption).sort();
  if (keys.length) lines.push('By assumption:', ...keys.map((k) => `  ${k.padEnd(20)} sponsor ${t.byAssumption[k].sponsor}  skeptic ${t.byAssumption[k].skeptic}  neither ${t.byAssumption[k].neither}`));
  if (!t.total) lines.push('Nothing recorded yet. Record one with: outbound panel resolve --deal ID --disagreement d-KEY --settled-by "DOCUMENT" --favored sponsor|skeptic|neither --by NAME');
  return lines.join('\n');
}
