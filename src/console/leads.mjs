// Deal Desk console — Leads: the list view and the "New lead" form (docs/console.md). The record page is src/console/lead-record.mjs.
// The list is every lead the agents are working (a pipeline thread) plus every lead the Morning Desk reads from the data folder that
// they have not been started on. Sorting and filtering happen here, on the server, from the page address.
import { SECTORS, HOLDER_KINDS } from '../sourcing.mjs';
import { MAX_LEAD_JSON_CHARS } from '../workbench-engagement.mjs';
import { NO_DATA_DIR } from '../workbench-input.mjs';
import { loadDesk, loadGraph, nodeLabels, leadRows, metrosOf, humanize, THREAD_STATUS, URGENCY, FIRST_LEAD_HELP, needsPrincipal } from './data.mjs';
import { esc, badge, field, txt, date, sel, opts, answer, card, empty, statusBadge, nameField, actionForm, link } from './parts.mjs';
import { MAX_QUERY_CHARS } from './layout.mjs';

const SORTS = Object.freeze(['name', 'sector', 'metro', 'holder', 'stage', 'urgency', 'waiting']);
const STATUS_FILTERS = Object.freeze([...Object.keys(THREAD_STATUS), 'not_started']);
const URGENCY_RANK = Object.freeze({ urgent: 0, high: 1, medium: 2, normal: 3, low: 4 });
const UNRANKED = 9;
const COLUMNS = Object.freeze([['name', 'Name'], ['sector', 'Sector'], ['metro', 'Metro'], ['holder', 'Who holds it'], ['stage', 'Stage'], ['urgency', 'Urgency'], ['waiting', 'Waiting on']]);
const STATUS_LABEL = (s) => (s === 'not_started' ? 'Not started' : THREAD_STATUS[s][0]);

// What the address asks for, checked: an unknown value is dropped and said so on the page, never passed on.
export function parseLeadQuery(query) {
  const problems = [];
  const one = (name, allowed) => {
    const v = (query.get(name) ?? '').trim();
    if (!v) return null;
    if (allowed.includes(v)) return v;
    problems.push(`The ${name} filter "${v.slice(0, 40)}" is not one this list knows, so it was ignored.`);
    return null;
  };
  return {
    q: (query.get('q') ?? '').trim().slice(0, MAX_QUERY_CHARS), sector: one('sector', SECTORS), status: one('status', STATUS_FILTERS),
    sort: one('sort', SORTS), dir: one('dir', ['asc', 'desc']) ?? 'asc', problems,
  };
}

const sortKey = {
  name: (r) => r.name.toLowerCase(), sector: (r) => r.sector, metro: (r) => r.metro.toLowerCase(), holder: (r) => r.holder.toLowerCase(), stage: (r) => r.stage.toLowerCase(),
  urgency: (r) => URGENCY_RANK[r.urgency] ?? UNRANKED, waiting: (r) => (needsPrincipal(r) ? 0 : 1),
};
// Default order: what is waiting on a principal first, then the most urgent, then by name.
const defaultOrder = (a, b) => sortKey.waiting(a) - sortKey.waiting(b) || sortKey.urgency(a) - sortKey.urgency(b) || a.name.localeCompare(b.name);

export function filterAndSort(rows, f) {
  const needle = f.q.toLowerCase();
  const kept = rows.filter((r) => (!needle || [r.name, r.key, r.holder, r.metro].some((t) => String(t).toLowerCase().includes(needle)))
    && (!f.sector || r.sector === f.sector) && (!f.status || r.status === f.status));
  if (!f.sort) return [...kept].sort(defaultOrder);
  const key = sortKey[f.sort];
  const sign = f.dir === 'desc' ? -1 : 1;
  return [...kept].sort((a, b) => { const x = key(a); const y = key(b); return sign * (x < y ? -1 : x > y ? 1 : 0) || a.name.localeCompare(b.name); });
}

const address = (f, over) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries({ q: f.q, sector: f.sector, status: f.status, sort: f.sort, dir: f.sort ? f.dir : null, ...over })) if (v) p.set(k, v);
  const s = p.toString();
  return s ? `/leads?${s}` : '/leads';
};

function listTable(rows, f) {
  if (!rows.length) return null;
  const head = COLUMNS.map(([id, label]) => {
    const active = f.sort === id;
    const nextDir = active && f.dir === 'asc' ? 'desc' : 'asc';
    return `<th scope="col"${active ? ` aria-sort="${f.dir === 'desc' ? 'descending' : 'ascending'}"` : ''}><a href="${esc(address(f, { sort: id, dir: nextDir }))}">${esc(label)}${active ? ` <span class="sr">(sorted ${f.dir === 'desc' ? 'Z to A' : 'A to Z'})</span><span aria-hidden="true">${f.dir === 'desc' ? '▼' : '▲'}</span>` : ''}</a></th>`;
  }).join('');
  const body = rows.map((r) => `<tr>
    <th scope="row">${r.href ? link(r.href, r.name) : esc(r.name)}</th><td>${esc(humanize(r.sector) || 'Not known')}</td><td>${esc(r.metro || 'Not known')}</td><td>${esc(r.holder || 'Not known')}</td>
    <td>${esc(r.stage)} ${r.started ? statusBadge(THREAD_STATUS, r.status) : badge('Not started', 'neutral')}</td>
    <td>${r.urgency ? statusBadge(URGENCY, r.urgency) : '<span class="muted">Not known</span>'}</td>
    <td>${needsPrincipal(r) ? `${esc(r.waitingOn)} — ${link(r.href, 'Open to sign off')}` : r.started ? '<span class="muted">Nothing</span>' : link('#new', 'Start the agents (New lead)')}</td></tr>`).join('');
  return `<div class="scroll"><table><caption>${rows.length} lead(s). Balances are not shown in lists; open a lead for its detail.</caption><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

function filterForm(f) {
  return `<form class="filters" method="get" action="/leads" aria-label="Filter the list">
    ${field('Search this list', `<input name="q" type="search" maxlength="${MAX_QUERY_CHARS}" value="${esc(f.q)}">`)}
    ${field('Sector', `<select name="sector">${opts(SECTORS, f.sector, 'All sectors')}</select>`)}
    ${field('Status', `<select name="status"><option value="">Any status</option>${STATUS_FILTERS.map((s) => `<option value="${s}"${f.status === s ? ' selected' : ''}>${esc(STATUS_LABEL(s))}</option>`).join('')}</select>`)}
    ${f.sort ? `<input type="hidden" name="sort" value="${esc(f.sort)}"><input type="hidden" name="dir" value="${esc(f.dir)}">` : ''}
    <button type="submit" class="secondary">Apply</button> <a href="/leads">Clear</a></form>`;
}

function newLeadForm(ctx, unstarted, pipelineReason) {
  if (pipelineReason) return empty(pipelineReason);
  const metros = metrosOf(ctx).map((m) => m.label);
  const sample = '{ "id": "lead-001", "label": "Example Hotel", "sector": "hospitality", "metro": "Phoenix", "balance": 9500000, "holderKind": "bank", "ownershipInput": { "recordedLender": "Example Community Bank" } }';
  const desk = unstarted.length
    ? field('A lead already in your data folder', `<select name="deskLeadId"><option value="">(none: describe a new one below)</option>${unstarted.map((r) => `<option value="${esc(r.key)}">${esc(r.name)}${r.metro ? ` — ${esc(r.metro)}` : ''}</option>`).join('')}</select>`)
    : '';
  return `<p class="muted">Choose one way: pick a lead from your data folder, fill in the fields, or paste the lead as JSON. Starting a lead runs the agents until the first step that needs your sign-off. Nothing is sent to anyone.</p>
    ${actionForm({ api: '/api/lead-start', out: 'lead-start-out', submit: 'Start the agents on this lead', reload: false, body: `
      ${desk}
      ${field('Name for the lead', txt('label'))}${field('Sector', sel('sector', SECTORS, null, '(choose)'))}${field('Metro', sel('metro', metros, null, '(choose)'))}
      ${field('Who holds the loan (kind)', sel('holderKind', HOLDER_KINDS, null, '(not known)'))}${field('Lender on the recorded deed of trust', txt('recordedLender'))}
      ${field('Loan balance ($)', '<input name="balance" type="number" step="any" min="0" data-type="number">')}${field('Maturity date', date('maturityDate'))}
      <label class="wide"><span>Or paste the lead as JSON (the shape the Morning Desk reads)</span><textarea name="leadJson" rows="4" maxlength="${MAX_LEAD_JSON_CHARS}" spellcheck="false" placeholder="${esc(sample)}"></textarea></label>
      ${nameField('Your name (the principal starting it)')}` })}`;
}

export async function pageLeads(ctx, req) {
  const ts = req.threadsState;
  const desk = loadDesk(ctx);
  const labelOf = nodeLabels(loadGraph(ctx).graph);
  const f = parseLeadQuery(req.query);
  const all = leadRows({ threads: ts.threads, deskLeads: desk.leads, labelOf });
  const rows = filterAndSort(all, f);
  const waiting = all.filter((r) => needsPrincipal(r)).length;
  const unstarted = all.filter((r) => !r.started);
  const lead = !all.length ? ['No leads yet.', FIRST_LEAD_HELP]
    : waiting ? [`${all.length} lead(s); ${waiting} waiting on your sign-off.`, 'Open the first lead in the list: the ones waiting on you are at the top.']
      : unstarted.length ? [`${all.length} lead(s); nothing is waiting on you. ${unstarted.length} from your data folder have not been started.`, 'Start the agents on the most urgent one with "New lead" below.']
        : [`${all.length} lead(s); nothing is waiting on you.`, 'Add a lead with "New lead" below, or check back when the agents reach a sign-off.'];
  const filtered = f.q || f.sector || f.status;
  const notes = [...f.problems, ...(!ts.available && ctx.pipeline ? [ts.reason] : []), ...(!desk.available ? [desk.reason] : [])];
  const pipelineReason = !ctx.pipeline ? ts.reason : !ctx.dir ? NO_DATA_DIR : null;
  return {
    title: 'Leads', tab: 'leads',
    html: `<h1>Leads</h1>${answer(lead[0], lead[1])}
      ${notes.map((n) => `<p class="notice">${esc(n)}</p>`).join('')}
      ${card('All leads', `${filterForm(f)}${listTable(rows, f) ?? empty(filtered ? 'No lead matches these filters. Clear them to see every lead.' : `No leads yet. ${FIRST_LEAD_HELP}`)}`, { count: rows.length })}
      ${card('New lead', newLeadForm(ctx, unstarted, pipelineReason), { id: 'new' })}`,
  };
}
