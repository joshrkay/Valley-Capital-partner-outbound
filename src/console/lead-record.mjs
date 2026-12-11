// Deal Desk console — the lead record page (docs/console.md): highlights, the stage Path from the pipeline, tabs for Details /
// Related / Activity, and the agent panel where a principal answers the step the agents are waiting on.
// The sign-off form is GENERATED from the pending step's own field list; the answer is checked again on the server before it reaches
// the pipeline (src/console/actions.mjs). Approving a draft and sending are not here: the commands for those are shown instead.
import { MAX_TEXT_CHARS, MAX_NAME_CHARS } from '../workbench-input.mjs';
import { loadThread, loadTeam, leadFacts, gateProblems, isObj, isSafeId, humanize, balanceBand, THREAD_STATUS, URGENCY, RECORD_ID, needsPrincipal } from './data.mjs';
import { esc, answer, card, empty, highlights, pathBar, tabset, timeline, summaryCard, fieldList, statusBadge, commands, nameField, hidden, actionForm, link, cost, notice } from './parts.mjs';
import { notFoundPage } from './layout.mjs';

const MAX_RADIO_OPTIONS = 4;     // a longer choice becomes a drop-down
const CLI = 'npm run outbound --';

// ---- The sign-off form, generated from pending.fields ----------------------------------------------------------------------------------

function gateControl(f) {
  const name = esc(f.name);
  const req = f.required ? ' required' : '';
  const label = `${f.label ?? humanize(f.name)}${f.required ? '' : ' (optional)'}`;
  if (f.type === 'choice') {
    if (f.options.length <= MAX_RADIO_OPTIONS) {
      return `<fieldset class="wide"><legend>${esc(label)}</legend>${f.options.map((o) => `<label class="radio"><input type="radio" name="${name}" value="${esc(o.value)}" data-group="answer"${req}> <span>${esc(o.label ?? humanize(o.value))}</span></label>`).join('')}</fieldset>`;
    }
    return `<label class="wide"><span>${esc(label)}</span><select name="${name}" data-group="answer"${req}><option value="">(choose)</option>${f.options.map((o) => `<option value="${esc(o.value)}">${esc(o.label ?? humanize(o.value))}</option>`).join('')}</select></label>`;
  }
  if (f.type === 'boolean') return `<label class="check wide"><input type="checkbox" name="${name}" data-type="boolean" data-group="answer"> <span>${esc(f.label ?? humanize(f.name))}</span></label>`;
  if (f.type === 'date') return `<label class="wide"><span>${esc(label)}</span><input type="date" name="${name}" data-group="answer"${req}></label>`;
  if (f.type === 'id') return `<label class="wide"><span>${esc(label)}</span><input type="text" name="${name}" data-group="answer" maxlength="${MAX_NAME_CHARS}" autocomplete="off" spellcheck="false"${req}></label>`;
  return `<label class="wide"><span>${esc(label)}</span><textarea name="${name}" data-group="answer" rows="3" maxlength="${MAX_TEXT_CHARS}"${req}></textarea></label>`;
}

export function gateForm(thread) {
  const p = thread.pending;
  const problems = gateProblems(p);
  if (problems.length) return `<p class="notice errors">This sign-off cannot be shown safely here (${esc(problems.join('; '))}). Nothing was recorded. Use the command line for this step.</p>`;
  const context = Array.isArray(p.context) && p.context.length ? fieldList(p.context.filter(isObj).map((c) => [c.label ?? '', typeof c.value === 'string' || typeof c.value === 'number' ? c.value : JSON.stringify(c.value ?? null)]), 'kv') : '';
  return `${context ? `<h3>What the agents found</h3>${context}` : ''}
    <p class="question">${esc(p.question ?? 'Your decision is needed to continue.')}</p>
    ${actionForm({ api: '/api/thread-resume', out: 'gate-out', submit: 'Record my decision and continue', cls: 'stack', body: `${hidden('threadId', thread.threadId)}${hidden('gate', p.gate)}${p.fields.map(gateControl).join('')}${nameField()}` })}
    <p class="muted">Your answer is recorded under your name and the agents carry on to the next step. Nothing is sent to anyone.</p>`;
}

// ---- The agent panel ----------------------------------------------------------------------------------------------------------------------

function workingLine(thread, team) {
  const current = (thread.path ?? []).find((s) => isObj(s) && s.status === 'current');
  const last = (thread.activity ?? []).filter(isObj).at(-1) ?? null;
  const agent = team.agents.find((a) => a.id === last?.agent || a.node === last?.node);
  const lastBy = last ? ` Last step by ${agent?.name ?? humanize(last.agent ?? last.node ?? 'an agent')}.` : '';
  if (needsPrincipal(thread)) return `Waiting on you: ${thread.pending?.title ?? 'a sign-off'}.`;
  if (thread.status === 'running') return `The agents are working${current ? ` on "${current.label ?? humanize(current.id)}"` : ''}.${lastBy}`;
  if (thread.status === 'held') return `On hold${current ? ` at "${current.label ?? humanize(current.id)}"` : ''}.${lastBy}`;
  if (thread.status === 'failed') return `The agents stopped and need a look.${lastBy}`;
  return `The agents have finished this lead.${lastBy}`;
}

function agentPanel(thread, team) {
  const body = needsPrincipal(thread) && thread.pending
    ? gateForm(thread)
    : `<p class="muted">${thread.status === 'running' ? 'Nothing for you to do yet. Reload the page to see progress.' : thread.status === 'failed' ? 'See the Activity tab for the last step and its message.' : 'No sign-off is waiting on this lead.'}</p>`;
  return `<aside class="card agent-panel" aria-label="Agent panel"><h2>Agent panel</h2><p class="who">${esc(workingLine(thread, team))}</p>${body}
    ${fieldList([['Cost of agent work so far', cost(thread.costUsd)], ['Last updated', thread.updatedAt ? thread.updatedAt.slice(0, 16).replace('T', ' ') : 'Not known']], 'kv')}</aside>`;
}

// ---- The tabs -----------------------------------------------------------------------------------------------------------------------------

function detailsTab(rec) {
  return [
    summaryCard('Who holds the debt', rec.ownership, 'The ownership agent has not reported yet.', { level: 3 }),
    summaryCard('Market view', rec.market, 'The market agent has not reported yet.', { level: 3 }),
    summaryCard('Screen result', rec.screen, 'The lead has not been screened yet.', { level: 3 }),
    summaryCard('The lead as it came in', rec.lead, 'No lead detail is stored.', { level: 3 }),
    ...(rec.decision ? [summaryCard('Decision', rec.decision, '', { level: 3 })] : []),
  ].join('');
}

function relatedTab(rec) {
  const accountId = isSafeId(rec.accountId) ? rec.accountId : null;
  const dealId = isSafeId(rec.dealId) ? rec.dealId : null;
  const account = accountId ? `<p>${link(`/accounts/${accountId}`, 'Open the account')} <span class="muted">(the lender: contact status, touches, drafts)</span></p>` : empty('No account is linked to this lead yet.');
  // The channel and step come from the stored draft when it names them; otherwise the command keeps its placeholders.
  const channel = /^[a-z_]{1,20}$/.test(String(rec.draft?.channel ?? '')) ? rec.draft.channel : 'CHANNEL';
  const step = Number.isInteger(rec.draft?.step) ? rec.draft.step : 'N';
  const draftCmds = accountId ? `<p class="muted">Approving a draft and putting it in your mailbox are done at the command line, by you:</p>${commands([
    ['Read the draft', `${CLI} draft show --account ${accountId} --channel ${channel} --step ${step}`],
    ['Approve it under your name', `${CLI} draft approve --account ${accountId} --channel ${channel} --step ${step} --by NAME`],
  ])}` : '';
  return [
    card('Account', account, { level: 3 }),
    card('Draft', `${rec.draft ? summaryCard('What the drafting agent wrote', rec.draft, '', { level: 4 }) : empty('No draft has been written for this lead.')}${draftCmds}`, { level: 3 }),
    card('Conversation', `${rec.reply || rec.conversation ? `${rec.reply ? summaryCard('Their reply', rec.reply, '', { level: 4 }) : ''}${rec.conversation ? summaryCard('Coaching card', rec.conversation, '', { level: 4 }) : ''}` : empty('No reply is on record for this lead.')}${accountId ? `<p>${link(`/conversations/${accountId}`, 'Open the conversation')}</p>` : ''}`, { level: 3 }),
    card('Data room documents', `${rec.packet ? summaryCard('What the documents show', rec.packet, '', { level: 4 }) : empty('No data room is open for this lead.')}${dealId ? `<p>${link(`/dealrooms/${dealId}`, 'Open the deal')}</p>` : ''}`, { level: 3 }),
    card('Underwriting panel', rec.panel ? summaryCard('Latest panel', rec.panel, '', { level: 4 }) : empty('The underwriting panel has not run for this lead.'), { level: 3 }),
  ].join('');
}

function activityTab(thread, team) {
  const nameOf = (a) => team.agents.find((x) => x.id === a.agent || x.node === a.node)?.name ?? humanize(a.agent ?? a.node ?? 'Agent');
  const items = (Array.isArray(thread.activity) ? thread.activity : []).filter(isObj).slice().reverse()
    .map((a) => ({ at: a.at, who: nameOf(a), text: a.summary ?? humanize(a.event ?? ''), detail: typeof a.costUsd === 'number' ? `Cost of this step: ${cost(a.costUsd)}` : null }));
  return timeline(items, 'Nothing has happened on this lead yet.');
}

// ---- The page -----------------------------------------------------------------------------------------------------------------------------

function whatNext(thread) {
  if (needsPrincipal(thread)) return [`This lead is waiting on you: ${thread.pending?.title ?? 'a sign-off'}.`, 'Answer the question in the agent panel.'];
  if (thread.status === 'running') return ['The agents are working on this lead.', 'Nothing yet. Reload in a moment, or go back to Home for what is waiting on you.'];
  if (thread.status === 'held') return ['This lead is on hold.', 'Read the Activity tab for why; start it again as a new lead if things have changed.'];
  if (thread.status === 'failed') return ['The agents stopped on this lead and need a look.', 'Read the last entry on the Activity tab.'];
  return ['The agents have finished this lead.', 'Read the decision on the Details tab.'];
}

export async function pageLead(ctx, req) {
  const threadId = req.params[0];
  if (!RECORD_ID.test(threadId)) return notFoundPage('leads', 'That is not a lead address.', '/leads', 'Back to all leads');
  const state = await loadThread(ctx, threadId);
  if (!state.available) return { title: 'Lead', tab: 'leads', breadcrumb: [['Leads', '/leads'], ['Lead', null]], html: `<h1>Lead</h1>${answer('This lead cannot be shown right now.', 'Go back to all leads.')}${notice(state.reason)}` };
  const thread = state.thread;
  if (!thread) return notFoundPage('leads', 'No lead by that name is being worked by the agents.', '/leads', 'Back to all leads');
  const team = loadTeam(ctx);
  const rec = isObj(thread.record) ? thread.record : {};
  const facts = leadFacts(thread);
  const name = thread.label ?? thread.leadId ?? thread.threadId;
  const [line, next] = whatNext(thread);
  return {
    title: String(name), tab: 'leads', breadcrumb: [['Leads', '/leads'], [String(name), null]],
    html: `${highlights({ object: 'Lead', name, chips: statusBadge(THREAD_STATUS, thread.status), pairs: [
      ['Sector', humanize(facts.sector)], ['Metro', facts.metro], ['Balance', balanceBand(facts.balance)], ['Who holds it', facts.holder],
      ['Seat to approach', humanize(facts.seat)], ['Urgency', facts.urgency ? { html: statusBadge(URGENCY, facts.urgency) } : ''],
    ] })}
      ${pathBar(thread.path, 'Where this lead stands')}${answer(line, next)}
      <div class="record"><div>${tabset('lead', [
    { id: 'details', label: 'Details', html: detailsTab(rec) },
    { id: 'related', label: 'Related', html: relatedTab(rec) },
    { id: 'activity', label: 'Activity', html: activityTab(thread, team) },
  ])}</div>${agentPanel(thread, team)}</div>`,
  };
}
