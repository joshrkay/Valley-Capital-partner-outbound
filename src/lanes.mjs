// Source lanes for the disclosure sweep (src/sweep.mjs). A lane is one kind of public information with its own fixed question, its own
// subset of the sweep's topics, its own site list, look-back window, schedule (cadenceDays) and per-run budget. The lanes are a rule file,
// lanes.json: adding a source a principal thinks matters is a new entry there, not new code. A new lane ships `enabled: false`; a
// principal turns it on.
//
// The file fails closed: a malformed file, an unknown field, a duplicate id, a placeholder that is not one of the allowed few, a site
// list over 20 entries or a bad value stops a sweep with a plain reason before any paid call. Nothing here fetches anything and
// nothing here reads a store.
//
// What the file holds is the TASK wording of the question. The sweep's code adds, around it: the bank line (name, city and state,
// certificate number), the same-name warning, the confirmed SEC filer sentence, the definitions of the lane's topics and the closing
// "professional information only..." rules sentence. The question may carry placeholders only for the bank's name {bank}, its city and
// state {where}, its certificate number {cert}, and the window's two dates {from} and {to}. No person, borrower, property or address
// ever reaches a question.
import { readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EFFORTS } from './retrieval/perplexity-agent.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const GENERAL = 'general';
export const MAX_SITES = 20;
export const PLACEHOLDERS = Object.freeze(['bank', 'where', 'cert', 'from', 'to']);
const LANE_FIELDS = ['id', 'name', 'purpose', 'topics', 'question', 'sites', 'windowMonths', 'cadenceDays', 'effort', 'maxSteps', 'maxCostUsdPerRun', 'enabled', 'skipPhrases', 'hold'];
const OPTIONAL = ['skipPhrases', 'hold'];
const TOP_FIELDS = ['_note', 'lanes'];
const SITE_FIELDS = ['bankSite', 'hosts'];
const ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const HOST = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const DAY_MS = 86400000;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;

// The reasons the file is refused, as plain sentences. An empty list means the file is usable.
export function validateLanes(raw, { topics = [], blocked = [] } = {}) {
  const errors = [];
  if (!isObj(raw)) return ['lanes.json must be an object with a "lanes" list.'];
  for (const k of Object.keys(raw)) if (!TOP_FIELDS.includes(k)) errors.push(`lanes.json: unknown field "${k}".`);
  if (!Array.isArray(raw.lanes) || !raw.lanes.length) return [...errors, 'lanes.json: "lanes" must be a non-empty list.'];
  if (raw.lanes.length > 30) errors.push('lanes.json: more than 30 lanes.');
  const seen = new Set();
  raw.lanes.forEach((l, i) => {
    const at = isObj(l) && typeof l.id === 'string' && ID.test(l.id) ? `lane "${l.id}"` : `lane #${i + 1}`;
    const bad = (m) => errors.push(`${at}: ${m}`);
    if (!isObj(l)) return bad('must be an object.');
    for (const k of Object.keys(l)) if (!LANE_FIELDS.includes(k)) bad(`unknown field "${k}".`);
    for (const k of LANE_FIELDS) if (!(k in l) && !OPTIONAL.includes(k)) bad(`missing field "${k}".`);
    if (typeof l.id !== 'string' || !ID.test(l.id) || l.id.length > 40) bad('id must be kebab-case (lower-case letters, digits and single hyphens, at most 40 characters).');
    else if (seen.has(l.id)) bad('duplicate id.'); else seen.add(l.id);
    if (typeof l.name !== 'string' || !l.name.trim() || l.name.length > 60 || /[\r\n]/.test(l.name)) bad('name must be one line of 1 to 60 characters.');
    if (typeof l.purpose !== 'string' || !l.purpose.trim() || l.purpose.length > 200 || /[\r\n]/.test(l.purpose)) bad('purpose must be one line of 1 to 200 characters.');
    if (!Array.isArray(l.topics) || !l.topics.length || new Set(l.topics).size !== l.topics.length || l.topics.some((t) => !topics.includes(t))) bad(`topics must be a non-empty list of distinct topics from: ${topics.join(', ')}.`);
    if (typeof l.question !== 'string' || !l.question.trim() || l.question.length > 2000) bad('question must be text of 1 to 2000 characters.');
    else {
      for (const m of l.question.matchAll(/\{([^{}]*)\}/g)) if (!PLACEHOLDERS.includes(m[1])) bad(`question has the placeholder {${m[1]}}; only ${PLACEHOLDERS.map((p) => `{${p}}`).join(', ')} are allowed.`);
      if (/[{}]/.test(l.question.replace(/\{(?:bank|where|cert|from|to)\}/g, ''))) bad('question has a stray brace.');
      if (/[\r\n]/.test(l.question)) bad('question must not have a line break.');
      const word = /e-?mail|phone|linkedin|borrower|home\s+address/i.exec(l.question);
      if (word) bad(`question must not mention "${word[0].toLowerCase()}" (the standing rules stay in code, and nothing here may ask for a person, a borrower or contact details).`);
    }
    if (l.sites !== null) {
      if (!isObj(l.sites)) bad('sites must be null (no site list: the blocked list applies) or { bankSite, hosts }.');
      else {
        for (const k of Object.keys(l.sites)) if (!SITE_FIELDS.includes(k)) bad(`sites has an unknown field "${k}".`);
        if (typeof l.sites.bankSite !== 'boolean') bad('sites.bankSite must be true or false.');
        if (!Array.isArray(l.sites.hosts)) bad('sites.hosts must be a list of host names.');
        else {
          for (const h of l.sites.hosts) if (typeof h === 'string' && HOST.test(h) && !/^\d+$/.test(h.split('.').at(-1)) && blocked.some((d) => h === d || h.endsWith(`.${d}`))) bad(`sites.hosts entry "${h}" is on the blocked lists (models.json).`);
          for (const h of l.sites.hosts) if (typeof h !== 'string' || !HOST.test(h) || h !== h.toLowerCase() || /^\d+$/.test(h.split('.').at(-1))) bad(`sites.hosts entry ${JSON.stringify(String(h)).slice(0, 60)} is not a bare lower-case host name (no scheme, path, port or wildcard).`);
          if (new Set(l.sites.hosts).size !== l.sites.hosts.length) bad('sites.hosts has a duplicate.');
          const n = l.sites.hosts.length + (l.sites.bankSite === true ? 1 : 0);
          if (n > MAX_SITES) bad(`the site list has ${n} entries; at most ${MAX_SITES} (the bank's own site counts as one).`);
          if (n === 0) bad('the site list is empty; use null for no site list.');
        }
      }
    }
    if (!isInt(l.windowMonths, 1, 60)) bad('windowMonths must be a whole number from 1 to 60.');
    if (!isInt(l.cadenceDays, 1, 365)) bad('cadenceDays must be a whole number from 1 to 365.');
    if (l.effort !== null && !EFFORTS.includes(l.effort)) bad(`effort must be ${EFFORTS.join(' or ')}, or null for the models.json sweep value.`);
    if (l.maxSteps !== null && !isInt(l.maxSteps, 1, 20)) bad('maxSteps must be a whole number from 1 to 20, or null for the models.json sweep value.');
    if (l.maxCostUsdPerRun !== null && (typeof l.maxCostUsdPerRun !== 'number' || !Number.isFinite(l.maxCostUsdPerRun) || l.maxCostUsdPerRun <= 0 || l.maxCostUsdPerRun > 100)) bad('maxCostUsdPerRun must be a number above 0 and at most 100, or null for the models.json sweep.maxCostUsd.');
    if (typeof l.enabled !== 'boolean') bad('enabled must be true or false.');
    if ('skipPhrases' in l) {
      const p = l.skipPhrases;
      if (!Array.isArray(p) || p.length > 50 || new Set(p).size !== p.length || p.some((x) => typeof x !== 'string' || !x.trim() || x.length > 60 || x !== x.toLowerCase() || /[\r\n]/.test(x))) bad('skipPhrases must be a list of at most 50 distinct plain lower-case phrases of 1 to 60 characters, each on one line.');
    }
    if ('hold' in l) {
      if (typeof l.hold !== 'string' || !l.hold.trim() || l.hold.length > 200 || /[\r\n]/.test(l.hold)) bad('hold must be a one-line plain reason of 1 to 200 characters.');
      else if (l.enabled === true) bad(`this lane is on hold (${l.hold.trim()}) and cannot be enabled. Remove the hold first, when its reason no longer applies.`);
    }
    if (l.id === GENERAL) {
      if (l.enabled !== true) bad(`the "${GENERAL}" lane must stay on (a sweep with no lane named runs it).`);
      if (l.sites !== null) bad(`the "${GENERAL}" lane must have no site list (it is today's single question, with the blocked list as a deny list).`);
    }
  });
  if (!seen.has(GENERAL)) errors.push(`lanes.json: the "${GENERAL}" lane is required (a sweep with no lane named runs it).`);
  return errors;
}

export function parseLanes(raw, opts = {}) {
  const errors = validateLanes(raw, opts);
  if (errors.length) throw new Error(`lanes.json is not usable (${errors.length} problem${errors.length === 1 ? '' : 's'}): ${errors.slice(0, 5).join(' ')}${errors.length > 5 ? ' ...' : ''}`);
  return structuredClone(raw.lanes);
}

export function loadLanes(root = ROOT, opts = {}) {
  let raw;
  try { raw = JSON.parse(readFileSync(join(root, 'lanes.json'), 'utf8')); } catch (e) { throw new Error(`lanes.json cannot be read as JSON (${e?.code ?? 'parse error'}).`); }
  return parseLanes(raw, opts);
}

// A lane by id, or a plain reason it cannot run. `id` defaults to the general lane.
export function pickLane(lanes, id) {
  const want = id ?? GENERAL;
  const lane = lanes.find((l) => l.id === want);
  if (!lane) return { ok: false, reason: 'unknown_lane', detail: `There is no lane "${want}". Lanes: ${lanes.map((l) => l.id).join(', ')}. Nothing was requested.` };
  if (!lane.enabled) return { ok: false, reason: 'lane_disabled', detail: `The lane "${want}" is not turned on. A principal turns it on by setting "enabled": true in lanes.json. Nothing was requested.` };
  return { ok: true, lane };
}

// The question with its placeholders filled.
export function fillQuestion(question, { bank = '', where = '', cert = '', from = '', to = '' } = {}) {
  const v = { bank, where, cert, from, to };
  return String(question).replace(/\{(bank|where|cert|from|to)\}/g, (_, k) => v[k]);
}

// Is a lane due for a bank? `section` is that lane's stored section (or undefined). Never asked, or askedAt + cadenceDays has passed.
export function laneDue(section, lane, now = new Date()) {
  const at = Date.parse(section?.askedAt ?? '');
  const t = new Date(now).getTime();
  if (!Number.isFinite(at) || at > t) return true;   // never asked, or a stamp in the future (never trusted)
  return t >= at + lane.cadenceDays * DAY_MS;
}
