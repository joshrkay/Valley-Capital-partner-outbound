// Deal Desk console — Home and Search (docs/console.md). Home answers "what needs me today": every lead paused for a principal's
// sign-off with its question, what the Morning Desk says to act on, a few key numbers and the agents' latest work. Reads only.
import { loadDesk, loadGraph, loadThread, nodeLabels, leadRows, listAccounts, listRooms, searchAll, attempt, humanize, isObj, URGENCY, FIRST_LEAD_HELP, needsPrincipal } from './data.mjs';
import { esc, table, answer, card, empty, timeline, statusBadge, link, notice } from './parts.mjs';
import { conversationRows, awaitingResponse } from './conversations.mjs';

const MAX_WAITING_SHOWN = 25;
const MAX_ACTIVITY_THREADS = 8;    // the most recently updated leads whose activity is read for the feed
const MAX_ACTIVITY_SHOWN = 12;

function waitingCard(ts, views, labelOf) {
  if (!ts.available) return card('Waiting on you', empty(ts.reason), { id: 'waiting' });
  const waiting = ts.threads.filter((t) => needsPrincipal(t));
  if (!waiting.length) return card('Waiting on you', empty('Nothing is waiting on you. The agents stop here whenever a step needs your sign-off.'), { id: 'waiting', count: 0 });
  const items = waiting.slice(0, MAX_WAITING_SHOWN).map((t) => {
    const pending = views.get(t.threadId)?.pending;
    return `<li class="card"><h3>${link(`/leads/${encodeURIComponent(t.threadId)}`, t.label ?? t.leadId ?? t.threadId)}</h3>
      <p class="muted">${esc([humanize(t.sector), isObj(t.metro) ? t.metro.label : t.metro].filter(Boolean).join(' · '))}</p>
      <p><strong>${esc(pending?.title ?? labelOf(t.waitingOn) ?? 'Sign-off')}:</strong> ${esc(pending?.question ?? 'Your decision is needed to continue.')}</p>
      <p>${link(`/leads/${encodeURIComponent(t.threadId)}`, 'Open the lead and answer')}</p></li>`;
  }).join('');
  const more = waiting.length > MAX_WAITING_SHOWN ? `<p class="muted">and ${waiting.length - MAX_WAITING_SHOWN} more: see Leads, which lists them first.</p>` : '';
  return card('Waiting on you', `<ul class="items">${items}</ul>${more}`, { id: 'waiting', count: waiting.length });
}

function actTodayCard(desk) {
  if (!desk.available) return card('Act today', notice(desk.reason));
  const rows = (desk.desk.buckets.actToday ?? []).map((l) => `<tr><th scope="row">${esc(l.label)}</th><td>${esc(humanize(l.sector))}</td><td>${esc(l.metro?.label ?? '')}</td>
    <td>${esc(l.ownership?.currentHolder ?? 'Not known')}</td><td>${statusBadge(URGENCY, l.timing?.urgency)}</td><td>${esc(l.timing?.triggers?.[0] ?? '')}</td></tr>`);
  return card('Act today', table(['Lead', 'Sector', 'Metro', 'Who holds it', 'Urgency', 'Why now'], rows, desk.desk.counts.totalLeads ? 'Nothing needs action today.' : `No leads yet. ${FIRST_LEAD_HELP}`, 'From the morning desk: leads worth acting on today'), { count: rows.length });
}

function numbersCard({ rows, replies, rooms }) {
  const byStage = new Map();
  for (const r of rows) byStage.set(r.stage || 'Not known', (byStage.get(r.stage || 'Not known') ?? 0) + 1);
  const stat = (n, label, href) => `<div class="stat"><span class="n">${esc(n)}</span><span>${href ? link(href, label) : esc(label)}</span></div>`;
  const stages = [...byStage.entries()].map(([stage, n]) => `<tr><th scope="row">${esc(stage)}</th><td>${esc(n)}</td></tr>`);
  return card('Key numbers', `<div class="stats">${stat(rows.length, 'Leads', '/leads')}${stat(replies, 'Replies awaiting your response', '/conversations')}${stat(rooms, 'Deals in the data room', '/dealrooms')}</div>
    ${table(['Stage', 'Leads'], stages, 'No leads yet.', 'Leads by stage')}`);
}

// The agents' latest work across the most recently updated leads, newest first.
function activityFeed(threads, views) {
  const items = threads.flatMap((t) => (Array.isArray(views.get(t.threadId)?.activity) ? views.get(t.threadId).activity : []).filter(isObj).map((a) => ({
    at: a.at, who: humanize(a.agent ?? a.node ?? 'Agent'), text: a.summary ?? humanize(a.event ?? ''), detail: `Lead: ${t.label ?? t.leadId ?? t.threadId}`,
  })));
  return items.sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? ''))).slice(0, MAX_ACTIVITY_SHOWN);
}

export async function pageHome(ctx, req) {
  const ts = req.threadsState;
  const desk = loadDesk(ctx);
  const labelOf = nodeLabels(loadGraph(ctx).graph);
  const waiting = ts.threads.filter((t) => needsPrincipal(t));
  const recent = [...ts.threads].sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? ''))).slice(0, MAX_ACTIVITY_THREADS);
  const wanted = [...new Map([...waiting.slice(0, MAX_WAITING_SHOWN), ...recent].map((t) => [t.threadId, t])).values()];
  const loaded = await Promise.all(wanted.map(async (t) => [t.threadId, (await loadThread(ctx, t.threadId)).thread]));
  const views = new Map(loaded.filter(([, v]) => v));
  const rows = leadRows({ threads: ts.threads, deskLeads: desk.leads, labelOf });
  const replies = awaitingResponse(attempt(() => conversationRows(ctx)).value ?? []).length;
  const rooms = (attempt(() => listRooms(ctx)).value ?? []).length;
  const act = desk.desk?.counts.actToday ?? 0;
  const lead = waiting.length ? [`${waiting.length} lead(s) are waiting on your sign-off.`, 'Answer the first one below.']
    : replies ? [`Nothing is waiting on a sign-off. ${replies} lender repl${replies === 1 ? 'y needs' : 'ies need'} your response.`, 'Open Conversations and preview the coaching card.']
      : act ? [`Nothing is waiting on you. ${act} lead(s) are worth acting on today.`, 'Start the agents on the first lead under "Act today" (Leads, New lead).']
        : rows.length ? ['Nothing is waiting on you today.', 'Check back when the agents reach a sign-off, or add a lead.'] : ['No leads yet.', FIRST_LEAD_HELP];
  return {
    title: 'Home', tab: 'home',
    html: `<h1>Home</h1>${answer(lead[0], lead[1])}
      <div class="cols"><div>${waitingCard(ts, views, labelOf)}${actTodayCard(desk)}</div>
      <div>${numbersCard({ rows, replies, rooms })}${card('Recent agent activity', timeline(activityFeed(recent, views), ts.available ? 'The agents have not done anything yet.' : ts.reason))}</div></div>`,
  };
}

export async function pageSearch(ctx, req) {
  const q = (req.query.get('q') ?? '').trim().slice(0, 120);
  const desk = loadDesk(ctx);
  const rows = leadRows({ threads: req.threadsState.threads, deskLeads: desk.leads, labelOf: nodeLabels(loadGraph(ctx).graph) });
  const found = searchAll({ q, rows, accounts: listAccounts(ctx).accounts, rooms: attempt(() => listRooms(ctx)).value ?? [] });
  const total = found.groups.reduce((n, g) => n + g.items.length, 0);
  const lead = !q ? ['Type a name or an id in the search box.', 'Search covers leads, accounts and deals.']
    : total ? [`${total} match(es) for "${q}".`, 'Open the one you meant.'] : [`Nothing matches "${q}".`, 'Try part of the name, or browse Leads, Accounts or Deals.'];
  const groups = found.groups.map((g) => card(g.object, g.items.length ? `<ul class="items">${g.items.map((it) => `<li>${link(it.href, it.label)} <span class="muted">${esc(it.detail)}</span></li>`).join('')}</ul>` : empty(`No ${g.object.toLowerCase()} match.`), { count: g.items.length })).join('');
  return { title: 'Search', tab: null, q, html: `<h1>Search</h1>${answer(lead[0], lead[1])}${q ? groups : ''}` };
}
