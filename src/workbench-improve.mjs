// Sourcer Workbench — Improvement tab (src/improve.mjs, docs/improvement-loop.md).
// The scoreboard (which method version did the work and what happened), the methods list, and one small form to record a
// principal's verdict. It reports; it never edits methods.json and never promotes a challenger. A principal decides.
import { join } from 'node:path';
import { readJson, readJsonl, listFiles } from './store.mjs';
import { LEDGER_REL, loadMethods, buildImprovementReport, latestVerdicts, firstTouchCases, renderMethods, recordVerdict } from './improve.mjs';
import { InputError, MAX_PRINCIPAL_NAME_CHARS, NO_DATA_DIR, validateFields, requireDataDir, asInputError } from './workbench-input.mjs';
import { esc, table, badge, field, txt, resultBox, notice } from './workbench-html.mjs';

const MAX_VERSION_CHARS = 60;
const REPORTS_ONLY = 'This tab reports. It never edits methods.json and never promotes a challenger: a principal decides, in a reviewed change.';
const STATUS_TONE = Object.freeze({ CHALLENGER_AHEAD: 'hot', CHAMPION_HOLDS: 'good', NO_CLEAR_DIFFERENCE: 'neutral', TOO_FEW: 'neutral', NO_CHALLENGER: 'neutral' });

// ---- State (read-only) ------------------------------------------------------------------------------------------------------------

// The sent drafts the first-touch scoreboard is built from. src/improve.mjs reads the same files inside runImprovementReport,
// but that also writes a report file and an audit line; loading a page must write nothing, so the read is repeated here.
function draftRecords(dir) {
  return listFiles(join(dir, 'accounts'), '.json').flatMap((file) => {
    const accountId = file.replace(/\.json$/, '');
    return listFiles(join(dir, 'drafts', accountId), '.json')
      .map((f) => readJson(join(dir, 'drafts', accountId, f), null))
      .filter((rec) => rec && ['email', 'letter'].includes(rec.channel) && Number.isInteger(rec.step))
      .map((rec) => ({ ...rec, account: accountId }));
  });
}

const describeElement = ([id, e]) => ({
  id, label: e.label, derived: e.derived === true, champion: e.champion, challenger: e.challenger ?? null, challengerShare: e.challengerShare,
  results: [...e.results], good: [...e.good], truth: e.truth, versions: [e.champion, e.challenger].filter(Boolean),
});

export function buildImprovementState({ dir = null, asOfDate, root } = {}) {
  let methods;
  try {
    methods = loadMethods(root);
  } catch (err) {
    return { available: false, reason: `The methods file could not be read: ${err.message}`, elements: [], methodsText: '', report: null };
  }
  const base = { elements: Object.entries(methods.elements).map(describeElement), methodsText: renderMethods(methods) };
  if (!dir) return { ...base, available: false, reason: NO_DATA_DIR, report: null };
  try {
    const report = buildImprovementReport({
      methods, asOfDate,
      verdicts: latestVerdicts(readJsonl(join(dir, LEDGER_REL))),
      firstTouches: firstTouchCases({ drafts: draftRecords(dir), touches: readJsonl(join(dir, 'touches.jsonl')), asOfDate, replyWindowDays: methods.review.replyWindowDays }),
    });
    return { ...base, available: true, reason: null, report };
  } catch (err) {
    return { ...base, available: false, reason: `The scoreboard could not be built from the data folder: ${err.message}`, report: null };
  }
}

// ---- API handler -------------------------------------------------------------------------------------------------------------------

const VERDICT_SPEC = Object.freeze({
  element: { type: 'string', required: true },
  key: { type: 'string', required: true },
  result: { type: 'string', required: true },
  version: { type: 'string', max: MAX_VERSION_CHARS },
  by: { type: 'string', required: true, max: MAX_PRINCIPAL_NAME_CHARS },
});

export function createImproveHandlers({ dir = null, root, now = () => new Date() }) {
  return {
    // Appends one line to improve/ledger.jsonl (and the audit log) in the data folder, under the principal's name.
    improveVerdict(body) {
      const input = validateFields(VERDICT_SPEC, body);
      requireDataDir(dir);
      const methods = asInputError(() => loadMethods(root));   // read each time: a principal may have changed the file since the workbench started
      const ids = Object.keys(methods.elements);
      if (!ids.includes(input.element)) throw new InputError(`element must be one of: ${ids.join(', ')}.`);
      const e = describeElement([input.element, methods.elements[input.element]]);
      if (e.derived) throw new InputError(`"${e.id}" is worked out from the touch log. It takes no verdict by hand.`);
      if (!e.results.includes(input.result)) throw new InputError(`result must be one of: ${e.results.join(', ')}.`);
      // A verdict credited to the wrong version corrupts the comparison, so the version is never guessed while a challenger runs.
      if (e.challenger && !input.version) throw new InputError(`${e.id} has a challenger running. version is required: ${e.versions.join(' or ')}.`);
      if (input.version && !e.versions.includes(input.version)) throw new InputError(`version must be one of: ${e.versions.join(', ')}.`);
      const rec = asInputError(() => recordVerdict({ dir, methods, element: e.id, key: input.key, result: input.result, version: input.version ?? null, by: input.by, now: now() }));
      return {
        result: rec, headline: 'RECORDED',
        text: `Recorded: ${rec.element} ${rec.key} = ${rec.result} (method ${rec.version}), by ${rec.by}.\nThe last verdict on a case stands. Reload the page to see it in the scoreboard.`,
      };
    },
  };
}

// ---- Panel -------------------------------------------------------------------------------------------------------------------------

const pct = (rate) => (typeof rate === 'number' ? `${(rate * 100).toFixed(0)}%` : 'n/a');
const tallyCells = (t) => `<td>${esc(t.cases)}</td><td>${esc(t.good)}</td><td>${esc(pct(t.rate))}</td><td>${esc(t.pending)}</td>`;

function scoreboardElement(e) {
  const role = (version) => (version === e.champion ? 'champion' : version === e.challenger ? 'challenger' : 'not a current version');
  const rows = Object.entries(e.byVersion).map(([version, t]) => `<tr><th scope="row">${esc(version)} <span class="muted">${esc(role(version))}</span></th>${tallyCells(t)}</tr>`);
  const versions = `champion ${e.champion}${e.challenger ? `, challenger ${e.challenger}` : ', no challenger'}`;
  return `<section class="card" aria-label="${esc(e.label)}"><h4>${esc(e.label)} <span class="muted">${esc(e.id)} · ${esc(versions)}</span></h4>
    ${table(['Version', 'Decided', 'Good', 'Rate', 'Still waiting'], rows, `No cases yet. Truth comes from: ${e.truth}`, `${e.label}: results by method version`)}
    ${e.comparedSeats ? `<p class="muted">Compared on the seats both versions wrote for: ${esc(e.comparedSeats.join(', ') || 'none yet')}.</p>` : ''}
    <p>${badge(e.comparison.status.replaceAll('_', ' '), STATUS_TONE[e.comparison.status] ?? 'neutral')} ${esc(e.comparison.message)}</p></section>`;
}

function scoreboard(report) {
  const labelOf = (id) => report.elements.find((e) => e.id === id)?.label ?? id;
  const toDecide = report.toDecide.length
    ? `<p class="notice"><strong>For a principal to decide:</strong> ${esc(report.toDecide.map(labelOf).join(', '))}. A challenger is ahead there; promoting it is your call.</p>`
    : '<p class="muted"><strong>For a principal to decide:</strong> nothing today. No challenger is ahead on enough cases.</p>';
  return `<p class="muted">As of ${esc(report.asOfDate)}. A version needs ${esc(report.review.minCases)} decided cases before it is compared; a sent touch is judged over ${esc(report.review.replyWindowDays)} days.</p>
    ${toDecide}${report.elements.map(scoreboardElement).join('')}`;
}

function methodsList(s) {
  const rows = s.elements.map((e) => `<tr><th scope="row">${esc(e.label)} <span class="muted">${esc(e.id)}</span></th>
    <td>${esc(e.champion)}</td><td>${esc(e.challenger ? `${e.challenger} on ${(e.challengerShare * 100).toFixed(0)}% of cases` : 'none')}</td>
    <td>${e.results.map((r) => (e.good.includes(r) ? `<strong>${esc(r)}</strong>` : esc(r))).join(', ')}</td><td>${esc(e.truth)}</td></tr>`);
  return `${table(['Element', 'Champion', 'Challenger', 'Results (bold counts as good)', 'Where the truth comes from'], rows, 'No methods are defined.', 'Method versions by element')}
    <details><summary>As plain text (what the improve methods command prints)</summary><pre>${esc(s.methodsText)}</pre></details>`;
}

function verdictForm(s) {
  const byHand = s.elements.filter((e) => !e.derived);
  const derived = s.elements.filter((e) => e.derived);
  const options = byHand.map((e) => `<option value="${esc(e.id)}" data-results="${esc(JSON.stringify(e.results))}" data-versions="${esc(JSON.stringify(e.challenger ? e.versions : []))}">${esc(e.label)} (${esc(e.id)})</option>`).join('');
  return `<form class="grid" id="verdict-form" data-api="/api/improve-verdict" data-out="verdict-out">
      ${field('Element', `<select name="element" required>${options}</select>`)}
      ${field('Case key (the lead, account or deal id; an id, not a name or address)', txt('key', '', { required: true }))}
      ${field('Result', '<select name="result" required></select>')}
      ${field('Version (asked only while a challenger runs)', '<select name="version" disabled></select>')}
      ${field('Your name (the principal recording it)', txt('by', '', { required: true, max: MAX_PRINCIPAL_NAME_CHARS }))}
      <div class="actions"><button type="submit">Record the verdict in the data folder</button></div></form>${resultBox('verdict-out')}
    ${derived.map((e) => `<p class="muted">${esc(e.label)} (${esc(e.id)}) takes no verdict by hand: it is worked out from the touch log.</p>`).join('')}`;
}

export function panelImprove(state) {
  const s = state.improvement;
  const intro = notice(REPORTS_ONLY);
  if (!s) return `${intro}<p class="empty">${esc(NO_DATA_DIR)}</p>`;
  const live = s.available && s.report;
  return `${intro}
    <h3>Scoreboard</h3>${live ? scoreboard(s.report) : `<p class="empty">${esc(s.reason ?? NO_DATA_DIR)}</p>`}
    <h3>Methods</h3>${s.elements.length ? methodsList(s) : '<p class="empty">The methods list is not available.</p>'}
    <h3>Record a verdict</h3>${live ? verdictForm(s) : `<p class="empty">${esc(s.reason ?? NO_DATA_DIR)}</p>`}`;
}
