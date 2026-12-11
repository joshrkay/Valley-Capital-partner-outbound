// The improvement loop (docs/improvement-loop.md): which method did the work, what happened, and whether a challenger is ahead.
//   1. methods.json names a champion version for each element of the pipeline, and optionally one challenger on a share of cases.
//   2. Every output is tagged with the version that produced it (src/engagement.mjs tags its drafts).
//   3. Outcomes are joined to the tag: first touches from the touch log, everything else from verdicts a principal records.
//   4. A report compares versions and says when a challenger is ahead on enough cases.
//
// Pure code: no model, no network. It reports; it never edits methods.json, a template or a weight. A principal promotes.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { REPO } from './paths.mjs';
import { readJson, readJsonl, writeJson, appendJsonl, listFiles, audit } from './store.mjs';

export const LEDGER_REL = 'improve/ledger.jsonl';
export const UNTAGGED = 'untagged';
export const MODEL_WRITTEN = 'model';
const FIRST_TOUCH = 'first_touch';
const YMD = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86400000;
// Which event a sent touch is credited with when several follow it: the best thing that happened.
const EVENT_RESULT = Object.freeze({ meeting: 'meeting', reply: 'replied', handoff: 'replied', opt_out: 'opt_out', bounce: 'bounce' });
const RESULT_RANK = Object.freeze(['meeting', 'replied', 'opt_out', 'bounce']);

const isDate = (x) => typeof x === 'string' && YMD.test(x) && !Number.isNaN(Date.parse(`${x}T00:00:00Z`));
const daysBetween = (from, to) => Math.round((Date.parse(`${String(to).slice(0, 10)}T00:00:00Z`) - Date.parse(`${String(from).slice(0, 10)}T00:00:00Z`)) / DAY_MS);
const plain = (x) => typeof x === 'string' && x.trim().length > 0 && !/[\u0000-\u001f\u007f]/.test(x);

// ---- 1. The registry ------------------------------------------------------------------------------------------------------------------

export function validateMethods(methods) {
  const fail = (why) => { throw new Error(`methods.json: ${why}`); };
  const r = methods?.review;
  if (!Number.isInteger(r?.minCases) || r.minCases < 1) fail('review.minCases must be a whole number of at least 1.');
  if (typeof r.minLift !== 'number' || r.minLift < 0 || r.minLift >= 1) fail('review.minLift must be a share from 0 up to 1.');
  if (!Number.isInteger(r.replyWindowDays) || r.replyWindowDays < 1) fail('review.replyWindowDays must be a whole number of days.');
  if (typeof r.minZ !== 'number' || r.minZ < 0) fail('review.minZ must be a number of 0 or more.');
  for (const [id, e] of Object.entries(methods.elements ?? {})) {
    if (!plain(e.champion)) fail(`${id} needs a champion version.`);
    if (!Array.isArray(e.results) || !e.results.length || !Array.isArray(e.good) || !e.good.length) fail(`${id} needs results and good.`);
    if (e.good.some((g) => !e.results.includes(g))) fail(`${id}: every good result must be one of its results.`);
    if (e.challenger !== null && (!plain(e.challenger) || e.challenger === e.champion)) fail(`${id}: the challenger must be a different version, or null.`);
    if (typeof e.challengerShare !== 'number' || e.challengerShare < 0 || e.challengerShare > 0.5) fail(`${id}: challengerShare must be between 0 and 0.5.`);
  }
  if (methods.elements?.[FIRST_TOUCH]?.derived !== true) fail('the first_touch element is required, and must be marked derived.');
  return methods;
}

export const loadMethods = (root = REPO) => validateMethods(JSON.parse(readFileSync(join(root, 'methods.json'), 'utf8')));

function elementOf(methods, element) {
  const e = methods.elements[element];
  if (!e) throw new Error(`Unknown element "${element}". Use one of: ${Object.keys(methods.elements).join(', ')}.`);
  return e;
}

// The version a case runs on. The same key always gets the same answer, so a retry or a redraft does not switch arms.
export function methodVersion({ methods, element, key }) {
  const e = elementOf(methods, element);
  if (!e.challenger || e.challengerShare <= 0) return e.champion;
  const draw = createHash('sha256').update(`${element}|${key}`).digest().readUInt32BE(0) / 2 ** 32;
  return draw < e.challengerShare ? e.challenger : e.champion;
}

// The ledger holds a case key, a version and a result: no free text, so no name or address can land in it (as outcomes.jsonl).
// ---- 2. Verdicts a principal records --------------------------------------------------------------------------------------------------

export function recordVerdict({ dir, methods, element, key, result, version = null, by, now = new Date() }) {
  const e = elementOf(methods, element);
  if (e.derived) throw new Error(`"${element}" is worked out from the touch log. It takes no verdict by hand.`);
  if (!e.results.includes(result)) throw new Error(`"${result}" is not a result for ${element}. Use one of: ${e.results.join(', ')}.`);
  if (!plain(key)) throw new Error('--key is required: the lead, account or deal the verdict is about.');
  if (!plain(by)) throw new Error('--by NAME is required: the principal recording the verdict.');
  // A verdict credited to the wrong version corrupts the comparison, so the version is never guessed while a challenger runs.
  const versions = [e.champion, e.challenger].filter(Boolean);
  if (version === null && e.challenger) throw new Error(`${element} has a challenger running. Say which version did this case with --version ${versions.join(' or ')}.`);
  if (version !== null && !versions.includes(version)) throw new Error(`"${version}" is not a version of ${element}. Use ${versions.join(' or ')}.`);
  const rec = {
    type: 'verdict', element, key: key.trim(), version: version ?? e.champion, result,
    date: now.toISOString().slice(0, 10), by: by.trim(), recordedAt: now.toISOString(),
  };
  appendJsonl(join(dir, LEDGER_REL), rec);
  audit(dir, { type: 'improve_verdict', element, result, version: rec.version, by: rec.by });
  return rec;
}

// The last verdict on a case stands: a principal who learns more records again.
export function latestVerdicts(lines) {
  const latest = new Map();
  for (const l of lines) if (l?.type === 'verdict') latest.set(`${l.element}|${l.key}`, l);
  return [...latest.values()];
}

// ---- 3. First touches, from the drafts and the touch log --------------------------------------------------------------------------------

export function draftRecords(dir) {
  const records = [];
  for (const file of listFiles(join(dir, 'accounts'), '.json')) {
    const accountId = file.replace(/\.json$/, '');
    for (const f of listFiles(join(dir, 'drafts', accountId), '.json')) {
      let rec;
      try { rec = readJson(join(dir, 'drafts', accountId, f), null); } catch (err) { throw new Error(`Unreadable draft record drafts/${accountId}/${f}: ${err.message}`); }
      if (rec && ['email', 'letter'].includes(rec.channel) && Number.isInteger(rec.step)) records.push({ ...rec, account: accountId });
    }
  }
  return records;
}

// One row per touch that actually went out: the version that wrote it, and the best thing that followed before the next touch.
export function firstTouchCases({ drafts, touches, asOfDate, replyWindowDays }) {
  const cases = [];
  const byAccount = Map.groupBy(touches.filter((t) => t?.accountId && t.date), (t) => t.accountId);
  for (const rec of drafts) {
    const log = [...(byAccount.get(rec.account) ?? [])].sort((a, b) => String(a.date).localeCompare(String(b.date)));
    const send = log.find((t) => t.type === 'touch' && t.step === rec.step && t.channel === rec.channel);
    if (!send) continue;
    const nextSend = log.find((t) => t.type === 'touch' && t.date > send.date);
    // Every case is judged on the same window. An event counts only inside it, and a case is undecided until the window has closed
    // or the next touch has gone out: counting quick replies before the silent sends have matured would flatter whatever is newest.
    const followed = log
      .filter((t) => EVENT_RESULT[t.type] && t.date >= send.date && daysBetween(send.date, t.date) <= replyWindowDays && (!nextSend || t.date < nextSend.date))
      .map((t) => EVENT_RESULT[t.type]);
    const settled = !!nextSend || daysBetween(send.date, asOfDate) >= replyWindowDays;
    const best = RESULT_RANK.find((r) => followed.includes(r)) ?? 'sent_no_reply';
    cases.push({
      key: `${rec.account}:${rec.step}`, date: String(send.date).slice(0, 10),
      version: rec.method?.version ?? (rec.model ? MODEL_WRITTEN : UNTAGGED),
      seat: rec.method?.seat ?? rec.seat ?? 'unknown', sector: rec.method?.sector ?? 'unknown', channel: rec.channel, step: rec.step,
      result: settled ? best : null,
    });
  }
  return cases;
}

// ---- 4. The scoreboard ----------------------------------------------------------------------------------------------------------------

function tally(cases, good) {
  const decided = cases.filter((c) => c.result !== null);
  const wins = decided.filter((c) => good.includes(c.result)).length;
  const results = {};
  for (const c of decided) results[c.result] = (results[c.result] ?? 0) + 1;
  return { cases: decided.length, pending: cases.length - decided.length, good: wins, rate: decided.length ? wins / decided.length : null, results };
}

const groupTally = (cases, field, good) => Object.fromEntries(
  [...Map.groupBy(cases, (c) => c[field])].sort(([a], [b]) => String(a).localeCompare(String(b))).map(([k, list]) => [k, tally(list, good)]),
);

// The comparison a principal reads. It can say a challenger is ahead; it cannot promote one.
export function compareVersions({ element, byVersion, review }) {
  if (!element.challenger) return { status: 'NO_CHALLENGER', message: 'No challenger is running. Add one in methods.json to test a new method.' };
  const champion = byVersion[element.champion];
  const challenger = byVersion[element.challenger];
  const short = [[element.champion, champion], [element.challenger, challenger]].filter(([, t]) => (t?.cases ?? 0) < review.minCases);
  if (short.length) {
    return { status: 'TOO_FEW', message: `Too few decided cases to compare (${short.map(([v, t]) => `${v}: ${t?.cases ?? 0}`).join(', ')}; ${review.minCases} needed each).` };
  }
  const lift = challenger.rate - champion.rate;
  // A two-proportion z-score: with small counts two equal methods often sit several points apart by chance.
  const pooled = (champion.good + challenger.good) / (champion.cases + challenger.cases);
  const spread = Math.sqrt(pooled * (1 - pooled) * (1 / champion.cases + 1 / challenger.cases));
  const z = spread > 0 ? lift / spread : 0;
  if (Math.abs(z) < review.minZ) return { status: 'NO_CLEAR_DIFFERENCE', lift, z, message: `A gap of ${(Math.abs(lift) * 100).toFixed(1)} points on this many cases could be chance. Keep both running.` };
  if (lift >= review.minLift) return { status: 'CHALLENGER_AHEAD', lift, message: `${element.challenger} is ahead of ${element.champion} by ${(lift * 100).toFixed(1)} points. A principal decides whether to promote it.` };
  if (-lift >= review.minLift) return { status: 'CHAMPION_HOLDS', lift, message: `${element.champion} is ahead by ${(-lift * 100).toFixed(1)} points. Retire the challenger or try another.` };
  return { status: 'NO_CLEAR_DIFFERENCE', lift, message: `The two are within ${(review.minLift * 100).toFixed(0)} points of each other.` };
}

export function buildImprovementReport({ methods, verdicts, firstTouches, since = null, asOfDate }) {
  if (!isDate(asOfDate)) throw new Error('asOfDate must be YYYY-MM-DD.');
  if (since !== null && !isDate(since)) throw new Error('--since must be YYYY-MM-DD.');
  const inWindow = (c) => !since || c.date >= since;
  const elements = Object.entries(methods.elements).map(([id, element]) => {
    const cases = (id === FIRST_TOUCH ? firstTouches : verdicts.filter((v) => v.element === id)).filter(inWindow);
    const byVersion = groupTally(cases, 'version', element.good);
    // A challenger template may exist for some seats only. Compare the two versions where both wrote, or seat mix decides the result.
    const ran = (version) => new Set(cases.filter((c) => c.version === version).map((c) => c.seat));
    const shared = id === FIRST_TOUCH && element.challenger ? [...ran(element.champion)].filter((s) => ran(element.challenger).has(s)) : null;
    const compared = shared ? groupTally(cases.filter((c) => shared.includes(c.seat)), 'version', element.good) : byVersion;
    return {
      id, label: element.label, champion: element.champion, challenger: element.challenger, truth: element.truth,
      overall: tally(cases, element.good), byVersion,
      ...(id === FIRST_TOUCH ? { bySeat: groupTally(cases, 'seat', element.good), bySector: groupTally(cases, 'sector', element.good), byStep: groupTally(cases, 'step', element.good) } : {}),
      ...(shared ? { comparedSeats: shared } : {}),
      comparison: compareVersions({ element, byVersion: compared, review: methods.review }),
    };
  });
  return {
    track: 'improvement_report', asOfDate, since, review: { minCases: methods.review.minCases, minLift: methods.review.minLift, minZ: methods.review.minZ, replyWindowDays: methods.review.replyWindowDays },
    elements,
    unmeasured: elements.filter((e) => e.overall.cases === 0).map((e) => e.id),
    toDecide: elements.filter((e) => e.comparison.status === 'CHALLENGER_AHEAD').map((e) => e.id),
  };
}

export function runImprovementReport({ dir, methods, since = null, now = new Date() }) {
  const asOfDate = now.toISOString().slice(0, 10);
  const report = buildImprovementReport({
    methods, since, asOfDate,
    verdicts: latestVerdicts(readJsonl(join(dir, LEDGER_REL))),
    firstTouches: firstTouchCases({ drafts: draftRecords(dir), touches: readJsonl(join(dir, 'touches.jsonl')), asOfDate, replyWindowDays: methods.review.replyWindowDays }),
  });
  const path = join(dir, 'reports', `improvement-${asOfDate}${since ? `-since-${since}` : ''}.json`);
  writeJson(path, report);
  audit(dir, { type: 'improvement_report', toDecide: report.toDecide, unmeasured: report.unmeasured.length });
  return { report, path };
}

// ---- Plain-text renderers --------------------------------------------------------------------------------------------------------------

const pct = (rate) => (rate === null ? 'n/a' : `${(rate * 100).toFixed(0)}%`);
const tallyLine = (name, t) => `${String(name).padEnd(18)} ${String(t.cases).padStart(4)} decided  ${String(t.good).padStart(4)} good  ${pct(t.rate).padStart(4)}${t.pending ? `  (${t.pending} still waiting)` : ''}`;

export function renderImprovementReport(report) {
  const lines = [`Improvement report — as of ${report.asOfDate}${report.since ? `, since ${report.since}` : ''}`, `A version needs ${report.review.minCases} decided cases before it is compared.`];
  for (const e of report.elements) {
    lines.push('', `${e.label} (${e.id}) — champion ${e.champion}${e.challenger ? `, challenger ${e.challenger}` : ''}`);
    if (!e.overall.cases && !e.overall.pending) { lines.push(`  No cases yet. Truth comes from: ${e.truth}`); continue; }
    for (const [version, t] of Object.entries(e.byVersion)) lines.push(`  ${tallyLine(version, t)}`);
    for (const [title, group] of [['By seat', e.bySeat], ['By sector', e.bySector], ['By step', e.byStep]]) {
      if (group && Object.keys(group).length > 1) lines.push(`  ${title}:`, ...Object.entries(group).map(([k, t]) => `    ${tallyLine(k, t)}`));
    }
    if (e.comparedSeats) lines.push(`  Compared on the seats both versions wrote for: ${e.comparedSeats.join(', ') || 'none yet'}.`);
    lines.push(`  ${e.comparison.status}: ${e.comparison.message}`);
  }
  if (report.toDecide.length) lines.push('', `For a principal to decide: ${report.toDecide.join(', ')}.`);
  return lines.join('\n');
}

export function renderMethods(methods) {
  return Object.entries(methods.elements).map(([id, e]) => [
    `${e.label} (${id})`,
    `  champion ${e.champion}${e.challenger ? `; challenger ${e.challenger} on ${(e.challengerShare * 100).toFixed(0)}% of cases` : '; no challenger'}`,
    `  results: ${e.results.map((r) => (e.good.includes(r) ? `${r}*` : r)).join(', ')}   (* counts as good)`,
    `  truth: ${e.truth}`,
  ].join('\n')).join('\n\n');
}
