// Investor lenses (docs/investor-lenses.md, investor-lenses.json): a deal read through the published discipline of a few well-known
// investors. Each lens is a short list of principles and the questions they put to a deal. One model call per lens answers each
// question from the deal's file as "holds", "fails" or "cannot tell", with the document that would settle it.
//
// What keeps a lens honest, each enforced here and tested (test/investor-lenses.test.mjs):
//   1. IT IS A DISCIPLINE, NOT A PERSON. The prompt says so, and a read that names the investor is refused: nothing here speaks as
//      a real person or says what they would do.
//   2. NO MODEL ARITHMETIC. The lens sees the same code-computed file the underwriting panel sees. Every dollar figure and percentage
//      in its text is checked against the same allowed set (src/uw-panel-table.mjs); one figure outside it blocks the read.
//   3. THE LEAN IS CODE. The model answers questions; code turns the answers into "passes", "cannot tell yet" or "fails". A lens
//      never states a bid, and its lean is not a decision: a principal decides.
//   4. EACH LENS READS ALONE. Every prompt is built from one hashed data block before any model is called, and no lens sees another.
// Everything is written under the private data folder: panel/<dealId>/lenses/<date>.json and .md.
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { evaluatePacket } from './analysis.mjs';
import { REPO, insideRepo } from './paths.mjs';
import { writeJson, writeText, readJson, listFiles, audit, safeId } from './store.mjs';
import { callJson, estimateCost, addUsage } from './model.mjs';
import { panelAssumptionTable, buildPanelAllowed, checkFigures } from './uw-panel-table.mjs';
import { buildPanelBrief } from './uw-panel-reads.mjs';

export const LENSES_FILE = 'investor-lenses.json';
export const LENS_JOB = 'investorLens';
export const LENS_DIR = 'lenses';
export const FINDINGS = Object.freeze(['holds', 'fails', 'cannot_tell']);
export const LEANS = Object.freeze({ pursue: 'Passes this lens', need_more: 'Cannot tell yet', pass: 'Fails this lens' });
export const LENS_STATUS = Object.freeze({ USABLE: 'usable', BLOCKED: 'blocked', FAILED: 'failed' });
const ID = /^[a-z][a-z0-9_]{1,40}$/;
const MAX_LENSES = 8;
const MIN_ITEMS = 3;
const MAX_ITEMS = 8;
const MAX_WHY_CHARS = 700;
const MAX_SUMMARY_CHARS = 1000;
const MAX_SELLER_QUESTIONS = 8;
const PANEL_REL = 'panel';

const sha = (text) => createHash('sha256').update(text).digest('hex');
const text = (v) => typeof v === 'string' && v.trim().length > 0;
const strings = (v, min, max) => Array.isArray(v) && v.length >= min && v.length <= max && v.every(text);

// ---- The lens file ------------------------------------------------------------------------------------------------------------------------
export function lensProblems(doc) {
  const problems = [];
  if (!doc || typeof doc !== 'object' || !Number.isInteger(doc.version)) return ['The lens file needs a whole-number version.'];
  if (!Array.isArray(doc.lenses) || !doc.lenses.length || doc.lenses.length > MAX_LENSES) return [`The lens file needs 1 to ${MAX_LENSES} lenses.`];
  const seen = new Set();
  for (const lens of doc.lenses) {
    const who = `Lens "${lens?.id}"`;
    if (!ID.test(String(lens?.id ?? ''))) { problems.push('A lens id must be lower-case letters, digits and underscores.'); continue; }
    if (seen.has(lens.id)) problems.push(`${who} is listed twice.`);
    seen.add(lens.id);
    if (!text(lens.name) || !text(lens.after) || !/^[A-Za-z][A-Za-z .'-]*$/.test(String(lens.after))) problems.push(`${who} needs a name and the investor it is drawn from.`);
    if (!strings(lens.sources, 1, MAX_ITEMS)) problems.push(`${who} needs at least one published source a principal can read.`);
    if (!strings(lens.principles, MIN_ITEMS, MAX_ITEMS)) problems.push(`${who} needs ${MIN_ITEMS} to ${MAX_ITEMS} principles.`);
    const questions = Array.isArray(lens.questions) ? lens.questions : [];
    if (questions.length < MIN_ITEMS || questions.length > MAX_ITEMS || !questions.every((q) => ID.test(String(q?.id ?? '')) && text(q?.ask))) problems.push(`${who} needs ${MIN_ITEMS} to ${MAX_ITEMS} questions, each with an id and what it asks.`);
    if (new Set(questions.map((q) => q?.id)).size !== questions.length) problems.push(`${who} repeats a question id.`);
  }
  return problems;
}

export function loadLenses(root = REPO) {
  const doc = JSON.parse(readFileSync(join(root, LENSES_FILE), 'utf8'));
  const problems = lensProblems(doc);
  if (problems.length) throw new Error(`${LENSES_FILE} is not usable:\n${problems.map((p) => `- ${p}`).join('\n')}`);
  return doc;
}

export function pickLenses(doc, only = null) {
  if (!only?.length) return doc.lenses;
  const unknown = only.filter((id) => !doc.lenses.some((l) => l.id === id));
  if (unknown.length) throw new Error(`No lens "${unknown.join('", "')}". The lenses are: ${doc.lenses.map((l) => l.id).join(', ')}.`);
  return doc.lenses.filter((l) => only.includes(l.id));
}

// ---- The prompt and the reply's shape ------------------------------------------------------------------------------------------------------
const STR = { type: 'string' };
export function lensSchema(lens) {
  const test = { type: 'object', additionalProperties: false, required: ['question', 'finding', 'why', 'evidenceNeeded'], properties: { question: { type: 'string', enum: lens.questions.map((q) => q.id) }, finding: { type: 'string', enum: [...FINDINGS] }, why: STR, evidenceNeeded: STR } };
  return { type: 'object', additionalProperties: false, required: ['tests', 'questionsForSeller', 'summary'], properties: { tests: { type: 'array', items: test }, questionsForSeller: { type: 'array', items: STR }, summary: STR } };
}

const RULES = [
  'You have NO tools: no browsing, no code, no calculator.',
  'You do NO arithmetic. You never state a bid, a value, a return or any other result of your own. Every dollar figure and every percentage in your text is machine-checked against allowedNumbers, citedFacts and assumptionTable; one figure that is not there makes your whole read unusable. Write a figure only with a $ or a % sign, copied from the file.',
  'Answer from the file only. If something a question needs is not in the file, the finding is "cannot_tell" and evidenceNeeded names the document that would settle it. Never supply a fact from memory, and never guess.',
  'Never name a borrower, a guarantor or any person. This is an internal read for the firm\'s principals, who decide.',
  'You work alone. Other reviewers read the same file separately. You will not see their reads and must not guess at them.',
  'Reply with the JSON object only.',
].join('\n');

export function buildLensPrompt({ lens, brief }) {
  const system = [
    'You review one purchase for a firm that buys distressed first-lien commercial real estate NOTES from lenders (bank special assets, servicers, receivers). It buys the paper, not the building.',
    `You apply ONE discipline to this file: "${lens.name}". It is drawn from what ${lens.after} has published. You are not ${lens.after}. Do not speak as them, do not quote them, do not mention them, and do not say what they would do. Apply these principles:`,
    ...lens.principles.map((p) => `- ${p}`),
    RULES,
  ].join('\n');
  const user = [
    'Answer every question below exactly once, in tests.',
    'finding: "holds" when the file shows the deal passes this test, "fails" when the file shows it does not, "cannot_tell" when the file is silent or too thin to say.',
    'why: one to three sentences, citing the evidenceRef of each fact you rely on.',
    'evidenceNeeded: the one document that would settle a "cannot_tell", or would confirm a finding that rests on an unconfirmed value. An empty string when nothing more is needed.',
    'questionsForSeller: what this discipline would ask the seller before any price is indicated.',
    'summary: what this discipline makes of the deal, in a short paragraph, without a verdict.',
    '',
    'The questions:',
    ...lens.questions.map((q) => `- ${q.id}: ${q.ask}`),
    '',
    brief.dataBlock,
  ].join('\n');
  return Object.freeze({ lensId: lens.id, system, user, schema: lensSchema(lens), inputHash: brief.inputHash, promptHash: sha(`${system}\n\n${user}`) });
}

const readText = (data) => [data?.summary, ...(data?.questionsForSeller ?? []), ...(data?.tests ?? []).flatMap((t) => [t?.why, t?.evidenceNeeded])].filter((s) => typeof s === 'string').join('\n');

// Any mention of the investor: the full name in any case, or any part of the name written as a name ("Zell", "Sam", "Per Buffett").
// The capital letter is what separates the name from the ordinary word: "the file marks the roof as open" is not a mention.
const MIN_NAME_PART_CHARS = 3;
const escapeRe = (word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function speaksForPerson(lens, body) {
  const parts = String(lens.after).trim().split(/\s+/).map(escapeRe);
  const names = parts.filter((part) => part.length >= MIN_NAME_PART_CHARS);
  if (new RegExp(`\\b${parts.join('\\s+')}\\b`, 'i').test(body)) return true;
  return names.length > 0 && new RegExp(`\\b(?:${names.join('|')})\\b`).test(body);
}

// A figure written so the shared check cannot read it ("USD 9,000,000", "9.5 pct"). The prompt allows only $ and %.
const UNSIGNED_FIGURE = /\bUSD\s?\d[\d,]*(?:\.\d+)?|\d[\d,]*(?:\.\d+)?\s?pct\b/gi;
const unsignedFigures = (body) => [...String(body ?? '').matchAll(UNSIGNED_FIGURE)].map((m) => m[0].trim());

export function validateLensRead({ lens, data }) {
  const errors = [];
  const add = (code, message) => errors.push({ code, message });
  const tests = Array.isArray(data?.tests) ? data.tests : [];
  for (const q of lens.questions) {
    const n = tests.filter((t) => t?.question === q.id).length;
    if (n !== 1) add('QUESTION_COUNT', `Answer "${q.id}" exactly once; it was answered ${n} time(s).`);
  }
  for (const t of tests) {
    if (!lens.questions.some((q) => q.id === t?.question)) add('UNKNOWN_QUESTION', 'A test names a question that is not one of this lens\'s questions. Use only the question ids given.');
    if (!FINDINGS.includes(t?.finding)) add('BAD_FINDING', `A finding is one of: ${FINDINGS.join(', ')}.`);
    if (!text(t?.why) || t.why.length > MAX_WHY_CHARS) add('BAD_WHY', `Each "why" is one to three sentences, at most ${MAX_WHY_CHARS} characters.`);
    if (typeof t?.evidenceNeeded !== 'string') add('BAD_EVIDENCE', 'evidenceNeeded is a string (empty when nothing more is needed).');
    if (t?.finding === 'cannot_tell' && !text(t?.evidenceNeeded)) add('NO_EVIDENCE_NAMED', 'Every "cannot_tell" needs evidenceNeeded to name the document that would settle it.');
  }
  if (!text(data?.summary) || data.summary.length > MAX_SUMMARY_CHARS) add('BAD_SUMMARY', `The summary is a short paragraph, at most ${MAX_SUMMARY_CHARS} characters.`);
  if (!Array.isArray(data?.questionsForSeller) || data.questionsForSeller.length > MAX_SELLER_QUESTIONS || !data.questionsForSeller.every(text)) add('BAD_SELLER_QUESTIONS', `questionsForSeller is a list of at most ${MAX_SELLER_QUESTIONS} questions.`);
  if (speaksForPerson(lens, readText(data))) add('SPEAKS_FOR_A_PERSON', 'Do not mention the investor this discipline is drawn from. Apply the principles; do not speak for anyone.');
  return { ok: errors.length === 0, errors };
}

// The lean is code: any test that fails is a fail; otherwise any test that cannot be told is "cannot tell yet"; otherwise it passes.
export function leanOf(tests) {
  if (tests.some((t) => t.finding === 'fails')) return 'pass';
  return tests.some((t) => t.finding === 'cannot_tell') ? 'need_more' : 'pursue';
}

export async function runLens({ lens, client, cfg, prices = {}, maxRepairs = 1, prompt, allowed }) {
  const messages = [{ role: 'user', content: prompt.user }];
  let usage = {};
  let costUsd = 0;
  let repairs = 0;
  const base = () => ({ lensId: lens.id, name: lens.name, after: lens.after, model: cfg.model, repairs, usage, costUsd: Math.round(costUsd * 10000) / 10000, inputHash: prompt.inputHash, promptHash: prompt.promptHash });
  for (;;) {
    const r = await callJson({ client, cfg, system: prompt.system, messages, schema: prompt.schema });
    usage = addUsage(usage, r.usage ?? {});
    costUsd += estimateCost(r.usage, prices[cfg.model]) ?? 0;
    if (!r.ok) return { ...base(), status: LENS_STATUS.FAILED, lean: null, read: null, errors: [{ code: 'MODEL_CALL', message: `The model call failed: ${r.reason}${r.detail ? ` (${r.detail})` : ''}` }] };
    const checked = validateLensRead({ lens, data: r.data });
    const body = readText(r.data);
    const figures = [...checkFigures({ text: body, allowed }).unverifiedNumbers, ...unsignedFigures(body)];
    const errors = [...checked.errors, ...figures.map((raw) => ({ code: 'FIGURE_NOT_ALLOWED', message: `The figure "${raw}" is not in allowedNumbers, citedFacts or assumptionTable. Remove it.` }))];
    if (!errors.length) {
      // Only the checked fields are kept: anything else the reply carried was never scanned.
      const tests = lens.questions.map((q) => { const t = r.data.tests.find((x) => x.question === q.id); return { question: q.id, finding: t.finding, why: t.why, evidenceNeeded: t.evidenceNeeded, ask: q.ask }; });
      return { ...base(), status: LENS_STATUS.USABLE, lean: leanOf(tests), read: { tests, questionsForSeller: r.data.questionsForSeller, summary: r.data.summary }, errors: [] };
    }
    // A read that broke a rule is never shown: its text is not kept, only why it was refused.
    if (repairs >= maxRepairs) return { ...base(), status: LENS_STATUS.BLOCKED, lean: null, read: null, errors };
    repairs++;
    messages.push({ role: 'assistant', content: r.text }, { role: 'user', content: `Your reply was refused:\n${errors.map((e) => `- ${e.message}`).join('\n')}\nSend the whole JSON object again with those fixed.` });
  }
}

// ---- One deal through the lenses -----------------------------------------------------------------------------------------------------------
// A run is named <date>, then <date>-2, <date>-3. Order and the next name go by the number, so ten runs in a day still sort
// and a deleted run's name is never handed out again while a later one exists.
const RUN_NAME = /^(\d{4}-\d{2}-\d{2})(?:-(\d+))?$/;
const runKey = (name) => { const m = RUN_NAME.exec(name); return m ? { date: m[1], n: m[2] ? Number(m[2]) : 1 } : { date: '', n: 0 }; };
const byRun = (a, b) => { const x = runKey(a); const y = runKey(b); return x.date === y.date ? x.n - y.n : x.date < y.date ? -1 : 1; };
const storedRuns = (dir, dealId) => listFiles(join(dir, PANEL_REL, dealId, LENS_DIR), '.json').map((f) => f.replace(/\.json$/, '')).sort(byRun);
const stem = (dir, dealId, date) => {
  const sameDay = storedRuns(dir, dealId).map(runKey).filter((k) => k.date === date);
  return sameDay.length ? `${date}-${Math.max(...sameDay.map((k) => k.n)) + 1}` : date;
};

export async function runLenses({ dir, dealId, packet, client = null, models, playbooks, metros = [], lenses = null, only = null, now = new Date(), dryRun = false }) {
  safeId(dealId);
  if (typeof dir !== 'string' || !dir) throw new Error('The lenses need the private data folder (dir).');
  if (insideRepo(dir)) throw new Error('The data folder is inside the repository. Lens reads hold asset detail and must be written outside it.');
  if (!playbooks?.assumptions || !playbooks?.sectorPlaybooks) throw new Error('The lenses need the analysis playbooks (analysis-playbooks.json).');
  const cfg = models?.[LENS_JOB];
  if (!cfg?.model || !Number.isInteger(cfg.maxTokens)) throw new Error(`models.json has no usable "${LENS_JOB}" job (model, effort, maxTokens).`);
  const doc = lenses ?? loadLenses();
  const problems = lensProblems(doc);
  if (problems.length) throw new Error(`The lenses are not usable:\n${problems.map((p) => `- ${p}`).join('\n')}`);
  const chosen = pickLenses(doc, only);
  const date = now.toISOString().slice(0, 10);
  const evaluation = evaluatePacket({ packet, playbooks, metros, asOfDate: date });
  if (!evaluation.ok) {
    // Fail closed: no model sees a packet the deterministic engine refused.
    if (!dryRun) audit(dir, { type: 'investor_lenses_refused', dealId, errors: evaluation.validation?.errors?.length ?? 0 });
    return { ok: false, refused: true, reason: evaluation.reason, errors: evaluation.validation?.errors ?? [] };
  }
  const table = panelAssumptionTable({ packet, playbooks, evaluation });
  const brief = buildPanelBrief({ evaluation, packet, table, playbooks });
  // Every prompt exists, frozen, before any model is called.
  const prompts = chosen.map((lens) => buildLensPrompt({ lens, brief }));
  if (dryRun) return { ok: true, dryRun: true, dealId, date, inputHash: brief.inputHash, prompts: prompts.map((p) => ({ lensId: p.lensId, model: cfg.model, system: p.system, user: p.user, schema: p.schema })) };
  if (!client) throw new Error('A model client is required. Use dryRun to see the prompts without calling a model.');

  const allowed = buildPanelAllowed({ evaluation, packet, table });
  const reads = await Promise.all(chosen.map((lens, i) => runLens({ lens, client, cfg, prices: models.prices ?? {}, maxRepairs: models.maxRepairs ?? 1, prompt: prompts[i], allowed })));
  const usable = reads.filter((r) => r.status === LENS_STATUS.USABLE);
  const leans = Object.fromEntries(reads.map((r) => [r.lensId, r.lean]));
  const evidence = [...new Set(usable.flatMap((r) => r.read.tests.map((t) => t.evidenceNeeded.trim()).filter(Boolean)))];
  const record = {
    dealId, date, at: now.toISOString(), inputHash: brief.inputHash, sector: evaluation.sector, lenses: reads, leans,
    agree: usable.length === reads.length && new Set(usable.map((r) => r.lean)).size === 1,
    evidenceToGet: evidence,
    costUsd: Math.round(reads.reduce((sum, r) => sum + r.costUsd, 0) * 10000) / 10000,
    note: 'A lean is what one discipline makes of the file. It is not a decision and not a bid: a principal decides.',
  };
  const name = stem(dir, dealId, date);
  const path = join(dir, PANEL_REL, dealId, LENS_DIR, `${name}.json`);
  writeJson(path, record);
  writeText(path.replace(/\.json$/, '.md'), renderLenses(record));
  audit(dir, { type: 'investor_lenses', dealId, run: name, leans, costUsd: record.costUsd });
  return { ok: true, ...record, run: name, path };
}

export function loadLensRun({ dir, dealId, run = null }) {
  const runs = storedRuns(dir, safeId(dealId));
  if (!runs.length) throw new Error(`No lens read has been run for ${dealId}.`);
  const name = run ?? runs.at(-1);
  if (!runs.includes(name)) throw new Error(`No lens run "${name}" for ${dealId}. Stored runs: ${runs.join(', ')}.`);
  return readJson(join(dir, PANEL_REL, dealId, LENS_DIR, `${name}.json`), null);
}

// ---- Words ----------------------------------------------------------------------------------------------------------------------------------
const FINDING_WORDS = Object.freeze({ holds: 'HOLDS', fails: 'FAILS', cannot_tell: 'CANNOT TELL' });
export function renderLenses(record) {
  const L = [`# Investor lenses: ${record.dealId} (${record.date})`, '', record.note, ''];
  L.push(record.agree ? `All ${record.lenses.length} lenses lean the same way: ${LEANS[record.lenses[0].lean]}.` : 'The lenses do not all lean the same way, or one could not be used. Read each one.', '');
  for (const r of record.lenses) {
    L.push(`## ${r.name} (a discipline drawn from ${r.after})`, '');
    if (r.status !== LENS_STATUS.USABLE) { L.push(`NOT USABLE (${r.status}): ${r.errors.map((e) => e.message).join(' ')}`, ''); continue; }
    L.push(`**${LEANS[r.lean]}**`, '', r.read.summary, '');
    for (const t of r.read.tests) L.push(`- **${FINDING_WORDS[t.finding]}** ${t.ask}`, `  - ${t.why}`, ...(t.evidenceNeeded.trim() ? [`  - Get: ${t.evidenceNeeded}`] : []));
    if (r.read.questionsForSeller.length) L.push('', 'Ask the seller:', ...r.read.questionsForSeller.map((q) => `- ${q}`));
    L.push('');
  }
  if (record.evidenceToGet.length) L.push('## Documents that would settle what is open', '', ...record.evidenceToGet.map((e) => `- ${e}`), '');
  L.push(`Cost: $${record.costUsd.toFixed(4)} (estimate, tokens only).`);
  return L.join('\n');
}

export function renderLensList(doc) {
  return doc.lenses.map((l) => [`${l.id}: ${l.name} (drawn from ${l.after})`, ...l.principles.map((p) => `  - ${p}`), `  Asks: ${l.questions.map((q) => q.id).join(', ')}`, `  Read: ${l.sources.join('; ')}`].join('\n')).join('\n\n');
}
