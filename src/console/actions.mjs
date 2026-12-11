// Deal Desk console — the actions a page can ask for (docs/console.md). Every one is a JSON POST checked here before any module or
// the pipeline sees it: known fields only, typed, bounded. Every action that stores something needs the principal's name and goes
// through the same module the command line uses. There is deliberately NO action here that approves a draft, creates a mailbox draft,
// sends anything or records a touch: those stay at the command line (test/console-server.test.mjs holds that line).
import { randomBytes } from 'node:crypto';
import { basename } from 'node:path';
import { loadRules } from '../rules.mjs';
import { loadContext } from '../guard.mjs';
import { CATEGORIES } from '../mailbox.mjs';
import { loadCreKnowledge } from '../cre-veteran.mjs';
import { loadMethods } from '../improve.mjs';
import { SECTORS, HOLDER_KINDS } from '../sourcing.mjs';
import { STAGES, planResponse, writeResponseDraft, recordStage, SUGGESTION_NOTICE } from '../conversations.mjs';
import { buildPacket, confirmFigure, resolveConflict } from '../dataroom.mjs';
import { recordResolution, FAVORED } from '../uw-panel.mjs';
import { parseLead, MAX_LEAD_JSON_CHARS } from '../workbench-engagement.mjs';
import { createMarketHandlers } from '../workbench-market.mjs';
import { createImproveHandlers } from '../workbench-improve.mjs';
import { builderActions } from './agent-builder.mjs';
import { InputError, MAX_PRINCIPAL_NAME_CHARS, MAX_NAME_CHARS, validateFields, checkField, requireDataDir, asInputError } from '../workbench-input.mjs';
import { NO_PIPELINE, RECORD_ID, rawDeskLeads, loadAccount, gateProblems, metrosOf, isObj, isSafeId, humanize, THREAD_STATUS, statusWords, needsPrincipal } from './data.mjs';
import { conversationPlaybook, CATEGORY_WORDS, MAX_SNIPPET_CHARS } from './conversations.mjs';
import { stageWords } from './accounts.mjs';
import { FAVORED_WORDS } from './dealrooms.mjs';
import { createMarketViewHandler } from './market.mjs';

const BY = Object.freeze({ type: 'string', required: true, max: MAX_PRINCIPAL_NAME_CHARS });
const MAX_ID_CHARS = 128;
const MAX_SLUG_CHARS = 40;
const ID_SUFFIX_BYTES = 3;
const ACTION_HEADLINE = Object.freeze({ closed: ['Closed: no message', 'neutral'], wait: ['Wait: no message now', 'neutral'], revisit: ['Come back on a date', 'neutral'], respond: ['Reply', 'good'], read: ['Read it yourself', 'neutral'] });

// The modules and the pipeline refuse bad input with a plain Error a principal can act on (a 400); a fault passes through (a 500).
async function asInputErrorAsync(fn) {
  try {
    return await fn();
  } catch (err) {
    const fault = !(err instanceof Error) || err instanceof TypeError || err instanceof RangeError || err instanceof ReferenceError || err instanceof SyntaxError || err.code;
    if (fault || err instanceof InputError) throw err;
    throw new InputError(err.message);
  }
}

function needPipeline(ctx) {
  if (!ctx.pipeline) throw new InputError(NO_PIPELINE);
  return { pipeline: ctx.pipeline, dir: requireDataDir(ctx.dir) };
}
const needId = (value, what) => { if (!isSafeId(value)) throw new InputError(`${what} is not a valid id.`); return value; };

// ---- Leads: start the agents, answer a sign-off -------------------------------------------------------------------------------------------

const START_SPEC = Object.freeze({
  deskLeadId: { type: 'string', max: MAX_ID_CHARS }, leadJson: { type: 'text', max: MAX_LEAD_JSON_CHARS },
  label: { type: 'string' }, sector: { type: 'enum', values: SECTORS }, metro: { type: 'string' }, holderKind: { type: 'enum', values: HOLDER_KINDS },
  recordedLender: { type: 'string' }, balance: { type: 'number' }, maturityDate: { type: 'date' }, by: BY,
});
const FIELD_KEYS = Object.freeze(['label', 'sector', 'metro', 'holderKind', 'recordedLender', 'balance', 'maturityDate']);
const newLeadId = (label) => `lead-${String(label).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, MAX_SLUG_CHARS) || 'new'}-${randomBytes(ID_SUFFIX_BYTES).toString('hex')}`;

// Exactly one way in: a lead already in the data folder, a pasted lead, or the fields.
export function leadFromInput(ctx, input) {
  const typed = FIELD_KEYS.filter((k) => input[k] !== undefined);
  const ways = [input.deskLeadId ? 'desk' : null, input.leadJson ? 'json' : null, typed.length ? 'fields' : null].filter(Boolean);
  if (ways.length !== 1) throw new InputError(ways.length ? 'Choose one way to give the lead: pick one from your data folder, fill in the fields, or paste it. More than one was given.' : 'Give the lead: pick one from your data folder, fill in the fields, or paste it.');
  if (ways[0] === 'desk') {
    const lead = asInputError(() => rawDeskLeads(ctx)).find((l) => String(l?.id) === input.deskLeadId);
    if (!lead) throw new InputError('That lead is no longer in your data folder. Reload the page and choose again.');
    return lead;
  }
  if (ways[0] === 'json') {
    const { lead } = parseLead(input.leadJson);
    return lead.id ? lead : { ...lead, id: newLeadId(lead.label ?? 'lead') };
  }
  for (const k of ['label', 'sector', 'metro']) if (input[k] === undefined) throw new InputError(`${k} is required when you describe a new lead.`);
  const { recordedLender, ...rest } = Object.fromEntries(typed.map((k) => [k, input[k]]));
  return parseLead(JSON.stringify({ id: newLeadId(input.label), ...rest, ...(recordedLender ? { ownershipInput: { recordedLender } } : {}) })).lead;
}

const RESUME_SPEC = Object.freeze({ threadId: { type: 'string', required: true, max: MAX_ID_CHARS }, gate: { type: 'string', required: true }, by: BY });
const GATE_RULE = Object.freeze({ text: { type: 'text' }, date: { type: 'date' }, boolean: { type: 'boolean' }, id: { type: 'string', max: MAX_ID_CHARS } });

// The answer, checked against the pending step's own field list. A key that is not one of its questions is refused, not dropped.
export function validateGateAnswer(fields, answer) {
  if (!isObj(answer)) throw new InputError('The answer must be a JSON object.');
  const names = fields.map((f) => f.name);
  const stray = Object.keys(answer).find((k) => !names.includes(k));
  if (stray !== undefined) throw new InputError(`"${stray.slice(0, 60)}" is not a question at this step. Reload the page and answer again.`);
  const out = {};
  for (const f of fields) {
    const v = answer[f.name];
    const label = f.label ?? humanize(f.name);
    if (v === undefined || v === null || (typeof v === 'string' && !v.trim())) {
      if (f.required) throw new InputError(`${label} is required.`);
      continue;
    }
    const rule = f.type === 'choice' ? { type: 'enum', values: f.options.map((o) => o.value) } : GATE_RULE[f.type];
    const checked = checkField(label, rule, v);
    if (f.type === 'id' && !RECORD_ID.test(checked)) throw new InputError(`${label} must be an id (letters, digits, hyphens, underscores).`);
    if (f.type === 'date' && Number.isNaN(Date.parse(`${checked}T00:00:00Z`))) throw new InputError(`${label} must be a real date.`);
    out[f.name] = checked;
  }
  return out;
}

function leadActions(ctx) {
  return {
    async leadStart(body) {
      const input = validateFields(START_SPEC, body);
      const { pipeline, dir } = needPipeline(ctx);
      const lead = leadFromInput(ctx, input);
      const thread = await asInputErrorAsync(() => pipeline.startThread({ dir, lead, by: input.by, deps: ctx.deps }));
      const threadId = RECORD_ID.test(String(thread?.threadId ?? '')) ? thread.threadId : null;
      const name = thread?.label ?? lead.label ?? lead.id;
      return {
        result: { threadId, status: thread?.status ?? null }, headline: 'Started',
        text: `The agents have started on "${name}", under ${input.by}. ${needsPrincipal(thread) ? 'They have stopped for your sign-off.' : `Status: ${statusWords(THREAD_STATUS, thread?.status)[0].toLowerCase()}.`}`,
        ...(threadId ? { redirect: `/leads/${encodeURIComponent(threadId)}` } : {}),
      };
    },
    async threadResume(body) {
      const input = validateFields(RESUME_SPEC, body);
      const { pipeline, dir } = needPipeline(ctx);
      if (!RECORD_ID.test(input.threadId)) throw new InputError('threadId is not a valid id.');
      const thread = await asInputErrorAsync(() => pipeline.getThread({ dir, threadId: input.threadId }));
      if (!isObj(thread)) throw new InputError('No lead by that name is being worked by the agents.');
      if (!needsPrincipal(thread) || !isObj(thread.pending)) throw new InputError('This lead is not waiting on a sign-off; it may have been answered already. Reload the page.');
      if (thread.pending.gate !== input.gate) throw new InputError('The question has changed since this page was loaded. Reload the page and answer the current one.');
      const problems = gateProblems(thread.pending);
      if (problems.length) throw new InputError(`This sign-off cannot be answered here (${problems.join('; ')}). Nothing was recorded.`);
      const answer = validateGateAnswer(thread.pending.fields, body.answer ?? {});
      const after = await asInputErrorAsync(() => pipeline.resumeThread({ dir, threadId: input.threadId, gate: input.gate, answer, by: input.by, deps: ctx.deps }));
      return { result: { threadId: input.threadId, status: after?.status ?? null }, headline: 'Recorded', text: `Your decision is recorded under ${input.by}. Now: ${statusWords(THREAD_STATUS, after?.status)[0].toLowerCase()}.` };
    },
  };
}

// ---- Conversations: preview the card (a read), save it, record a stage ----------------------------------------------------------------------

const PLAN_SPEC = Object.freeze({
  accountId: { type: 'string', required: true }, category: { type: 'enum', values: CATEGORIES, required: true }, replyDate: { type: 'date', required: true },
  objection: { type: 'string' }, senderId: { type: 'string' }, returnDate: { type: 'date' }, snippet: { type: 'text', max: MAX_SNIPPET_CHARS },
  by: { type: 'string', max: MAX_PRINCIPAL_NAME_CHARS },
});
const STAGE_SPEC = Object.freeze({ accountId: { type: 'string', required: true }, stage: { type: 'enum', values: STAGES, required: true }, date: { type: 'date' }, by: BY });
const need = (r, what) => { if (!r.ok) throw new InputError(`${what} could not be read: ${r.error}`); return r.value; };

function planArgs(ctx, input) {
  const dir = requireDataDir(ctx.dir);
  const account = asInputError(() => loadAccount(ctx, needId(input.accountId, 'accountId')));
  if (!account) throw new InputError('No account by that name.');
  const rules = need(ctx.reference('rules', () => loadRules(ctx.root)), 'The house rules');
  const playbook = need(conversationPlaybook(ctx), 'The conversation playbook');
  const knowledge = need(ctx.reference('knowledge', () => loadCreKnowledge(ctx.root).knowledge), 'The seat knowledge');
  const guard = asInputError(() => loadContext({ dir, config: rules.config }));
  return {
    dir, account, playbook, rules, knowledge, ctx: guard, methods: asInputError(() => loadMethods(ctx.root)), now: ctx.now(),
    senderId: input.senderId ?? guard.senders[0]?.id ?? null,
    reply: { category: input.category, date: input.replyDate, subject: '', snippet: input.snippet ?? '', ...(input.objection ? { objection: input.objection, objectionSource: 'principal' } : {}), ...(input.returnDate ? { returnDate: input.returnDate } : {}) },
  };
}

// The card as blocks the page lays out. It holds the playbook's words and the house wording, never a word of the lender's reply.
export function cardBlocks(card) {
  const messages = (list) => list.map((e) => ({ badge: 'Fix first', tone: 'hot', text: e.message }));
  const d = card.draft;
  return [
    { heading: 'What they said', note: card.theySaid }, { heading: 'What it likely means', note: card.likelyMeans }, { heading: 'The goal', note: card.goal },
    { heading: 'Do this', note: `${card.recommendedAction}${card.revisitOn ? ` Come back on ${card.revisitOn}.` : ''}` },
    ...(card.closed ? [{ heading: 'Closed', note: `${card.closedBecause} ${card.status}` }] : []),
    ...(card.candidates.length ? [{ heading: 'It could be one of these', note: 'Name one in the form; the system does not pick.', items: card.candidates.map((c) => ({ text: humanize(c) })) }] : []),
    ...(card.nextStep ? [{ heading: 'Ask for next', note: card.nextStep.label }] : []),
    ...(card.documentChecklist.length ? [{ heading: 'Documents to request, in order', items: card.documentChecklist.map((x) => ({ text: x })) }] : []),
    ...(card.blocked.length ? [{ heading: 'No wording could be suggested', items: messages(card.blocked) }] : []),
    ...(d ? [{ heading: d.errors.length ? 'Suggested wording: blocked, do not use as written' : 'Suggested wording for your own reply', note: d.errors.length ? null : SUGGESTION_NOTICE, items: [...messages(d.errors), { pre: d.text }] }] : []),
    ...(card.proposedVerdict ? [{ heading: 'For the improvement loop (you record it)', items: [{ copy: card.proposedVerdict.command }] }] : []),
    { heading: 'Never say', items: card.hardStops.map((x) => ({ text: x })) },
  ];
}

function conversationActions(ctx) {
  const headline = (card) => ACTION_HEADLINE[card.action] ?? [humanize(card.action), 'neutral'];
  return {
    // Stores nothing: planResponse reads the account, the touch log and the playbook, and returns the card.
    conversationPreview(body) {
      const card = asInputError(() => planResponse(planArgs(ctx, validateFields(PLAN_SPEC, body))));
      return { result: { action: card.action, category: card.category }, headline: `${CATEGORY_WORDS[card.category] ?? humanize(card.category)}: ${headline(card)[0]}`, tone: headline(card)[1], blocks: cardBlocks(card) };
    },
    // Writes conversations/<account>/<date>-<n>.json and .md, and an audit line. Never in drafts/, so approval and sending cannot pick it up.
    conversationCardSave(body) {
      const input = validateFields(PLAN_SPEC, body);
      if (!input.by) throw new InputError('by is required: the principal saving the card.');
      const r = asInputError(() => writeResponseDraft(planArgs(ctx, input)));
      const blocks = cardBlocks(r.card);
      return { result: { action: r.action, status: r.status }, headline: 'Saved', tone: 'good', blocks: [{ heading: 'Saved to your data folder', note: `conversations/${r.card.account}/${basename(r.path)}, by ${input.by}. It is a suggestion for your own reply; nothing was sent. Reload the page to see it in the list.` }, ...blocks] };
    },
    // Appends one line to conversations/<account>/stages.jsonl and an audit line.
    conversationStage(body) {
      const input = validateFields(STAGE_SPEC, body);
      const dir = requireDataDir(ctx.dir);
      if (!asInputError(() => loadAccount(ctx, needId(input.accountId, 'accountId')))) throw new InputError('No account by that name.');
      const rec = asInputError(() => recordStage({ dir, accountId: input.accountId, stage: input.stage, by: input.by, date: input.date ?? null, now: ctx.now() }));
      return { result: rec, headline: 'Recorded', text: `Recorded: ${stageWords(rec.stage)} on ${rec.date}, by ${rec.by}.` };
    },
  };
}

// ---- Deals: confirm a figure, settle a conflict, record what settled a panel disagreement ---------------------------------------------------

const FIGURE_SPEC = Object.freeze({ dealId: { type: 'string', required: true }, figureId: { type: 'string', required: true, max: MAX_ID_CHARS }, by: BY });
const CONFLICT_SPEC = Object.freeze({ dealId: { type: 'string', required: true }, field: { type: 'string', required: true, max: MAX_ID_CHARS }, docId: { type: 'string', required: true, max: MAX_ID_CHARS }, reason: { type: 'string', required: true }, by: BY });
const RESOLUTION_SPEC = Object.freeze({
  dealId: { type: 'string', required: true }, disagreementId: { type: 'string', required: true, max: MAX_ID_CHARS }, run: { type: 'string', max: MAX_ID_CHARS },
  settledBy: { type: 'string', required: true, max: MAX_NAME_CHARS }, favored: { type: 'enum', values: FAVORED, required: true }, by: BY,
});

function roomActions(ctx) {
  return {
    // Rewrites dataroom/<id>/figures.json with the figure marked confirmed, and an audit line.
    figureConfirm(body) {
      const input = validateFields(FIGURE_SPEC, body);
      const dir = requireDataDir(ctx.dir);
      const fig = asInputError(() => confirmFigure({ dir, dealId: needId(input.dealId, 'dealId'), figureId: input.figureId, by: input.by, now: ctx.now() }));
      return { result: { figureId: fig.id, confirmed: fig.confirmed }, headline: 'Confirmed', text: `Confirmed ${humanize(fig.field ?? fig.fact ?? 'the figure')} (page ${fig.page ?? '?'}), by ${fig.confirmedBy ?? input.by}.` };
    },
    // Rewrites dataroom/<id>/register.json with the chosen document for the field, and an audit line. Only a live conflict can be settled.
    conflictResolve(body) {
      const input = validateFields(CONFLICT_SPEC, body);
      const dir = requireDataDir(ctx.dir);
      const dealId = needId(input.dealId, 'dealId');
      const packet = asInputError(() => buildPacket({ dir, dealId, asOfDate: ctx.asOfDate, root: ctx.root }));
      const conflict = packet.conflicts.find((c) => c.field === input.field && c.status !== 'awaiting_confirmation');
      if (!conflict) throw new InputError('No two confirmed documents disagree on that field. Reload the page.');
      if (!conflict.values.some((v) => v.confirmed && v.docId === input.docId)) throw new InputError('That document does not state a confirmed value for this field.');
      const res = asInputError(() => resolveConflict({ dir, dealId, field: input.field, docId: input.docId, by: input.by, reason: input.reason, now: ctx.now() }));
      return { result: res, headline: 'Settled', text: `Settled ${humanize(input.field)}: using ${res.docId}, by ${res.by}.` };
    },
    // Appends one line to panel/resolutions.jsonl and an audit line.
    panelResolution(body) {
      const input = validateFields(RESOLUTION_SPEC, body);
      const dir = requireDataDir(ctx.dir);
      const rec = asInputError(() => recordResolution({ dir, dealId: needId(input.dealId, 'dealId'), disagreementId: input.disagreementId, settledBy: input.settledBy, favored: input.favored, by: input.by, run: input.run ?? null, now: ctx.now() }));
      return { result: rec, headline: 'Recorded', text: `Recorded: ${FAVORED_WORDS[rec.favored] ?? humanize(rec.favored)}, settled by ${rec.settledBy}, by ${rec.by}.` };
    },
  };
}

// Every handler the route table names (src/console/server.mjs CONSOLE_ROUTES). Market and the verdict form are the workbench's own.
export function createConsoleHandlers(ctx) {
  const market = createMarketHandlers({ dir: ctx.dir, asOfDate: ctx.asOfDate, metros: metrosOf(ctx), now: ctx.now });
  const improve = createImproveHandlers({ dir: ctx.dir, root: ctx.root, now: ctx.now });
  return {
    ...leadActions(ctx), ...conversationActions(ctx), ...roomActions(ctx), ...builderActions(ctx),
    marketView: createMarketViewHandler(ctx), marketBrief: market.marketBrief, marketImport: market.marketImport, improveVerdict: improve.improveVerdict,
  };
}
