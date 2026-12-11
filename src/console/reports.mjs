// Deal Desk console — Reports: is the work getting better? (docs/improvement-loop.md, docs/underwriting-panel.md, docs/conversations.md)
// Three reads: the improvement scoreboard and its verdict form (the workbench's own panel and handler, reused), whose objections the
// documents proved right on the underwriting panel, and how conversations ended. It reports; it never changes a method or a weight.
import { loadMethods } from '../improve.mjs';
import { conversationResult } from '../conversation-stages.mjs';
import { tallyResolutions } from '../uw-panel.mjs';
import { buildImprovementState, panelImprove } from '../workbench-improve.mjs';
import { NO_DATA_DIR } from '../workbench-input.mjs';
import { attempt } from './data.mjs';
import { esc, table, answer, card, empty, notice } from './parts.mjs';
import { conversationRows } from './conversations.mjs';

const REVIEWER_WORDS = Object.freeze({ sponsor: 'Sponsor (the case for)', skeptic: 'Credit skeptic (the case against)' });
const RESULT_WORDS = Object.freeze({ nda_or_data_room: 'Reached an NDA or the data room', stalled: 'Went quiet', declined: 'Declined' });
const OPEN = 'Still open';
const pct = (rate) => (typeof rate === 'number' ? `${(rate * 100).toFixed(0)}%` : 'Too few to say');

function reviewerCard(ctx) {
  if (!ctx.dir) return card('Underwriting panel: whose objections proved right', empty(NO_DATA_DIR));
  const r = attempt(() => tallyResolutions({ dir: ctx.dir }));
  if (!r.ok) return card('Underwriting panel: whose objections proved right', notice(`The panel scores could not be read: ${r.error}`));
  const t = r.value;
  const rows = Object.entries(t.reviewers).map(([role, s]) => `<tr><th scope="row">${esc(REVIEWER_WORDS[role] ?? role)}</th><td>${esc(s.raised)}</td><td>${esc(s.upheld)}</td><td>${esc(s.overruled)}</td><td>${esc(s.neither)}</td><td>${esc(pct(s.rate))}</td></tr>`);
  return card('Underwriting panel: whose objections proved right', `<p class="muted">${esc(t.total)} disagreement(s) settled by a document so far. A reviewer is upheld when the document favoured it.</p>
    ${t.total ? table(['Reviewer', 'Objections raised', 'Upheld', 'Overruled', 'Neither', 'Upheld rate'], rows, '', 'Reviewer scores') : empty('Nothing settled yet. Record what settled a disagreement on the deal\'s page.')}`);
}

export function conversationOutcomes(ctx) {
  const methods = attempt(() => loadMethods(ctx.root));
  if (!methods.ok) return { ok: false, error: methods.error, counts: {}, total: 0 };
  const counts = {};
  const rows = conversationRows(ctx);
  for (const r of rows) {
    const res = attempt(() => conversationResult({ history: r.status?.history ?? [], methods: methods.value, accountId: r.account.id }));
    const words = res.ok ? RESULT_WORDS[res.value.result] ?? OPEN : OPEN;
    counts[words] = (counts[words] ?? 0) + 1;
  }
  return { ok: true, error: null, counts, total: rows.length };
}

function outcomesCard(ctx) {
  const o = conversationOutcomes(ctx);
  if (!o.ok) return card('How conversations ended', notice(`The outcomes could not be worked out: ${o.error}`));
  const rows = [...Object.values(RESULT_WORDS), OPEN].map((w) => `<tr><th scope="row">${esc(w)}</th><td>${esc(o.counts[w] ?? 0)}</td></tr>`);
  return card('How conversations ended', o.total ? table(['Outcome', 'Conversations'], rows, '', 'Conversation outcomes, from the stages a principal recorded') : empty('No conversation yet. Outcomes appear once a lender has replied and a stage is recorded.'));
}

export async function pageReports(ctx) {
  const improvement = buildImprovementState({ dir: ctx.dir, asOfDate: ctx.asOfDate, root: ctx.root });
  const toDecide = improvement.report?.toDecide?.length ?? 0;
  const lead = !ctx.dir ? ['No results to report without your data folder.', 'Attach it (OUTBOUND_DATA_DIR) and restart the console.']
    : toDecide ? [`A newer method is ahead on ${toDecide} part(s) of the work.`, 'Read the scoreboard below; switching to it is your decision, made in a reviewed change.']
      : ['Nothing needs a decision from you today.', 'Record a verdict below when a case is decided, so the scoreboard stays true.'];
  return {
    title: 'Reports', tab: 'reports',
    html: `<h1>Reports</h1>${answer(lead[0], lead[1])}
      <div class="cols"><div>${reviewerCard(ctx)}</div><div>${outcomesCard(ctx)}</div></div>
      ${card('Is each part of the work getting better?', panelImprove({ improvement }))}`,
  };
}
