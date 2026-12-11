// Sourcer Workbench — Engagement plan tab (src/engagement.mjs planEngagement, docs/engagement-pipeline.md).
// One pasted lead -> who holds the debt, the seat, worth a touch or held and why, the market line, a message preview.
// Read-only: this tab stores nothing, writes no draft, approves nothing and never touches Gmail. It ends in the exact
// commands a principal runs next on the command line, where the house gates and the approval live.
import { SECTORS, HOLDER_KINDS } from './sourcing.mjs';
import { VETERAN_SEATS } from './cre-veteran.mjs';
import { loadRules } from './rules.mjs';
import { planEngagement, renderEngagementPlan } from './engagement.mjs';
import { InputError, LIENS, NO_DATA_DIR, SPECS, validateFields, requireDataDir, asInputError } from './workbench-input.mjs';
import { esc, field, sel, resultBox, notice } from './workbench-html.mjs';

export const MAX_LEAD_JSON_CHARS = 20_000;
const MAX_SUBMARKET_CHARS = 120;
const CLI = 'npm run outbound --';
const READ_ONLY = 'Read-only preview. The workbench never writes a draft, approves one, or touches Gmail. It shows the plan and the commands you run next, where the house gates and your approval live.';
const SAMPLE_LEAD = '{ "id": "lead-001", "label": "Example Hotel", "sector": "hospitality", "metro": "Phoenix", "balance": 9500000, "size": 105, "noi": 720000, "maturityDate": "2027-02-15", "holderKind": "bank", "paymentStatus": "nonperforming", "ownershipInput": { "recordedLender": "Example Community Bank" } }';

// The lead shape the Morning Desk reads (src/sourcer-desk.mjs buildMorningDesk). `ownershipInput` is checked as the Who Owns What form is.
const LEAD_SPEC = Object.freeze({
  id: { type: 'ref' }, label: { type: 'string' }, sourceKind: { type: 'string' },
  sector: { type: 'enum', values: SECTORS, required: true },
  metro: { type: 'ref', required: true },
  balance: { type: 'number' }, size: { type: 'number' }, noi: { type: 'number' }, occupancy: { type: 'number' }, pipOrCapex: { type: 'number' },
  lien: { type: 'enum', values: LIENS },
  maturityDate: { type: 'date' }, foreclosureSaleDate: { type: 'date' }, lastTouchDate: { type: 'date' },
  paymentStatus: { type: 'string' },
  holderKind: { type: 'enum', values: HOLDER_KINDS },
});
const PLAN_SPEC = Object.freeze({
  leadJson: { type: 'text', required: true, max: MAX_LEAD_JSON_CHARS },
  submarket: { type: 'string', max: MAX_SUBMARKET_CHARS },
  seat: { type: 'enum', values: VETERAN_SEATS },
});

// ---- State (read-only) ------------------------------------------------------------------------------------------------------------

export function buildEngagementState({ dir = null } = {}) {
  return dir ? { available: true, reason: null } : { available: false, reason: NO_DATA_DIR };
}

// ---- The pasted lead ---------------------------------------------------------------------------------------------------------------

export function parseLead(leadJson) {
  let raw;
  try { raw = JSON.parse(leadJson); } catch { throw new InputError('The lead is not valid JSON. Paste one lead object, as `outbound sourcing desk --leads` reads it.'); }
  if (Array.isArray(raw)) raw = raw[0];   // a lead file may be a list; the plan is for the first, as `outbound engage plan` does
  const lead = validateFields(LEAD_SPEC, raw, 'The lead');
  const ownershipInput = raw.ownershipInput == null ? null : validateFields(SPECS.ownership, raw.ownershipInput, 'ownershipInput');
  const known = new Set([...Object.keys(LEAD_SPEC), 'ownershipInput']);
  return {
    lead: { ...lead, ...(ownershipInput ? { ownershipInput } : {}) },
    ignoredFields: Object.keys(raw).filter((k) => !known.has(k)).slice(0, 50).map((k) => k.slice(0, 60)),
  };
}

// ---- The commands a principal runs next ----------------------------------------------------------------------------------------------

// Values that came from the browser are single-quoted for the shell, so a pasted command cannot run anything but itself.
export const shellQuote = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`;

export function nextCommands({ plan, submarket = null, seat = null }) {
  const e = plan.evaluation;
  const where = `${submarket ? ` --submarket ${shellQuote(submarket)}` : ''}${seat ? ` --seat ${seat}` : ''}`;
  const replan = `${CLI} engage plan --lead-file PATH_TO_LEAD_JSON${where}`;
  const importComps = `${CLI} market listings-import --from-file PATH_TO_LISTINGS_CSV --by NAME --source SOURCE --sector ${e.sector} --metro ${shellQuote(e.metro.label)}${submarket ? ` --submarket ${shellQuote(submarket)}` : ''}`;
  const needsComps = !plan.brief.talkingPoints.some((p) => p.use === 'outreach_safe');
  if (!e.worthATouch || plan.preview?.errors.length) {
    return { ready: false, commands: [...(needsComps ? [importComps] : []), replan] };
  }
  return {
    ready: true,
    commands: [
      ...(needsComps ? [importComps] : []),
      `${CLI} engage draft --account ACCOUNT_ID --lead-file PATH_TO_LEAD_JSON${where}`,
      `${CLI} draft approve --account ACCOUNT_ID --channel email --step STEP --by NAME`,
      `${CLI} mailbox draft --account ACCOUNT_ID --step STEP --by NAME`,
      `${CLI} mailbox sync`,
    ],
  };
}

// ---- The plan, as blocks the page lays out -------------------------------------------------------------------------------------------

const words = (s) => String(s ?? '').replaceAll('_', ' ');
const USE_LABEL = Object.freeze({ outreach_safe: ['OUTREACH-SAFE', 'good'], internal_only: ['INTERNAL ONLY', 'hot'] });

export function planBlocks({ plan, next, ignoredFields = [] }) {
  const e = plan.evaluation;
  const w = e.whoToContact;
  const p = plan.preview;
  return [
    {
      heading: '1. Who holds the debt, and which seat decides',
      table: { headers: ['Question', 'Answer'], rows: [
        ['Current holder', String(w.currentHolder ?? 'unknown')], ['Capital structure', words(w.capitalStructure)],
        ['Seat to write to', words(p?.seat ?? w.seat)], ['Who decides', (w.decisionSeats ?? []).join('; ') || '—'],
        ['Warm routes', (w.warmRoutes ?? []).map((r) => `${r.firmName} (${r.kind})`).join(', ') || 'none on file'],
      ] },
      items: (w.openOwnershipChecks ?? []).map((g) => ({ badge: 'TO VERIFY', tone: 'neutral', text: g })),
    },
    {
      heading: '2. Worth a touch, or held',
      items: [
        { badge: e.worthATouch ? 'WORTH A TOUCH' : 'HELD', tone: e.worthATouch ? 'good' : 'hot', text: `The 60-second screen says ${e.verdict} (score ${e.screenScore}).` },
        ...e.holds.map((h) => ({ badge: `HOLD ${h.code}`, tone: 'hot', text: h.message })),
        ...e.notes.map((n) => ({ badge: 'NOTE', tone: 'neutral', text: n })),
      ],
    },
    {
      heading: `3. The market line (${plan.brief.place})`,
      note: 'A message may carry the OUTREACH-SAFE line only. With none on file the message uses a general sector line and no figure.',
      items: [
        ...plan.brief.talkingPoints.map((t) => ({ badge: USE_LABEL[t.use]?.[0] ?? 'INTERNAL ONLY', tone: USE_LABEL[t.use]?.[1] ?? 'hot', text: t.text })),
        ...plan.brief.gaps.map((g) => ({ badge: 'TO FILL IN', tone: 'neutral', text: g })),
      ],
    },
    p
      ? {
        heading: `4. Message preview (${p.words} words; a preview, not a draft: nothing is stored)`,
        items: [
          { badge: 'SUBJECT', tone: 'neutral', text: p.subject }, { pre: p.body },
          ...p.errors.map((x) => ({ badge: `WOULD BE BLOCKED ${x.code}`, tone: 'hot', text: x.message })),
          ...p.warnings.map((x) => ({ badge: `WARNING ${x.code}`, tone: 'neutral', text: x.message })),
        ],
      }
      : { heading: '4. Message preview', note: 'No preview: the lead is held, so no message is written.' },
    {
      heading: '5. Next, on the command line',
      note: next.ready
        ? 'Copy each command and replace ACCOUNT_ID, PATH_TO_LEAD_JSON (a file outside the repository), STEP (engage draft prints it) and NAME. You press Send yourself, in Gmail.'
        : 'This lead is not ready for a draft. Clear what is holding it, then build the plan again. Replace the PATH placeholders, NAME and SOURCE (crexi, loopnet, broker_om, auction or other).',
      items: next.commands.map((c) => ({ copy: c })),
    },
    ...(ignoredFields.length ? [{ heading: 'Fields in the lead that were ignored', note: `${ignoredFields.join(', ')}. Only the fields the Morning Desk reads are used.` }] : []),
  ];
}

// ---- API handler -------------------------------------------------------------------------------------------------------------------

export function createEngagementHandlers({ dir = null, asOfDate, root, knowledge }) {
  let rules = null;   // read on first use: the rule files are not needed to serve the other tabs
  return {
    engagementPlan(body) {
      const input = validateFields(PLAN_SPEC, body);
      requireDataDir(dir);
      const { lead, ignoredFields } = parseLead(input.leadJson);
      rules ??= loadRules(root);
      const submarket = input.submarket ?? null;
      const seat = input.seat ?? null;
      const plan = asInputError(() => planEngagement({ lead, submarket, seat, dir, asOfDate, rules, knowledge, root }));
      const next = nextCommands({ plan, submarket, seat });
      const headline = !plan.evaluation.worthATouch ? 'HELD' : plan.preview?.errors.length ? 'WORTH A TOUCH — MESSAGE WOULD BE BLOCKED' : 'WORTH A TOUCH';
      return { result: plan, headline, tone: next.ready ? 'good' : 'hot', commands: next.commands, ignoredFields, text: renderEngagementPlan(plan), blocks: planBlocks({ plan, next, ignoredFields }) };
    },
  };
}

// ---- Panel -------------------------------------------------------------------------------------------------------------------------

export function panelEngagement(state) {
  const s = state.engagement;
  const intro = notice(READ_ONLY);
  if (!s?.available) return `${intro}<p class="empty">${esc(s?.reason ?? NO_DATA_DIR)}</p>`;
  return `${intro}
    <form class="grid" data-api="/api/engagement-plan" data-out="engage-out">
      <label class="wide"><span>Lead (one JSON object, the shape the Morning Desk reads: sector, metro, balance, size, noi, maturityDate, holderKind, paymentStatus, ownershipInput)</span>
        <textarea name="leadJson" rows="9" required spellcheck="false" maxlength="${MAX_LEAD_JSON_CHARS}" placeholder="${esc(SAMPLE_LEAD)}"></textarea></label>
      ${field('Submarket (optional)', `<input name="submarket" type="text" maxlength="${MAX_SUBMARKET_CHARS}" list="market-submarkets" placeholder="whole metro">`)}
      ${field('Seat (optional)', sel('seat', state.seats, null, '(the seat the lead resolves to)'))}
      <div class="actions"><button type="submit">Build the plan (stores nothing)</button></div></form>${resultBox('engage-out')}`;
}
