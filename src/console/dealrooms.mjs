// Deal Desk console — Deals: one record per data room (src/dataroom.mjs, docs/data-room.md) with the underwriting panel beside it
// (src/uw-panel.mjs, docs/underwriting-panel.md). Addressed as /dealrooms. It reads the data-room register, the extracted figures and
// the stored panel runs, and offers three actions, each under a principal's name: confirm a figure, settle a conflict between two
// documents, and record which document settled a panel disagreement. Registering a document, extracting a PDF and running the panel
// stay at the command line (they read files from the principal's disk, or call a model).
import { join } from 'node:path';
import { readJsonl } from '../store.mjs';
import { buildPacket, loadFigures, renderRequestList } from '../dataroom.mjs';
import { listPanelRuns, loadPanel, renderPanelMemo, FAVORED, RESOLUTIONS_REL } from '../uw-panel.mjs';
import { MAX_NAME_CHARS } from '../workbench-input.mjs';
import { listRooms, metrosOf, attempt, humanize, isSafeId, isObj } from './data.mjs';
import { esc, table, badge, field, answer, card, empty, highlights, pathBar, commands, nameField, hidden, actionForm, link, notice, usdExact } from './parts.mjs';
import { notFoundPage } from './layout.mjs';

const CLI = 'npm run outbound --';
export const FAVORED_WORDS = Object.freeze({ sponsor: 'The sponsor\'s read was right', skeptic: 'The skeptic\'s read was right', neither: 'Neither read was right' });
const DOC_STATUS = Object.freeze({ read: 'Read', awaiting_extraction: 'Waiting to be read (a PDF)', extracted: 'Read from the PDF', not_read: 'Kept for the record', unreadable: 'Could not be read' });
const CONFLICT_STATUS = Object.freeze({ unresolved: ['Needs your decision', 'hot'], resolved: ['Settled', 'good'], awaiting_confirmation: ['Waiting on a figure to be confirmed', 'neutral'] });
const RATIO = /(occupancy|rate)$/i;
const COUNT = /(size|year|units|rooms)/i;

const metroName = (ctx, cbsa) => metrosOf(ctx).find((m) => String(m.cbsa) === String(cbsa))?.label ?? String(cbsa ?? '');
function showValue(fieldName, v) {
  if (typeof v !== 'number') return typeof v === 'string' ? v : JSON.stringify(v);
  if (RATIO.test(fieldName) && Math.abs(v) <= 1) return `${(v * 100).toFixed(2)}%`;
  return COUNT.test(fieldName) ? String(v) : usdExact(v);
}

// Everything the record shows, each part read on its own so one unreadable part does not hide the rest.
export function loadRoom(ctx, room) {
  const dealId = room.dealId;
  const packet = attempt(() => buildPacket({ dir: ctx.dir, dealId, asOfDate: ctx.asOfDate, root: ctx.root }));
  const figures = attempt(() => loadFigures({ dir: ctx.dir, dealId }).figures ?? []);
  const runs = attempt(() => listPanelRuns({ dir: ctx.dir, dealId })).value ?? [];
  const panel = runs.length ? attempt(() => loadPanel({ dir: ctx.dir, dealId })) : { ok: true, value: null, error: null };
  const settled = new Map();
  for (const l of attempt(() => readJsonl(join(ctx.dir, RESOLUTIONS_REL))).value ?? []) if (l?.type === 'resolution' && l.dealId === dealId && l.run === panel.value?.run) settled.set(l.disagreementId, l);
  return { dealId, room, packet, figures: figures.value ?? [], figuresError: figures.error, runs, panel, settled };
}

export function roomPath(r) {
  const docs = r.room.documents?.length ?? 0;
  const pending = r.figures.filter((f) => !f.confirmed).length;
  const unread = (r.packet.value?.documents ?? []).filter((d) => d.status === 'awaiting_extraction').length;
  const unresolved = (r.packet.value?.conflicts ?? []).filter((c) => c.status === 'unresolved').length;
  const disagreements = r.panel.value?.synthesis?.disagreements ?? [];
  const done = [true, docs > 0, docs > 0 && r.packet.ok && !pending && !unread, docs > 0 && r.packet.ok && !unresolved, r.runs.length > 0, r.runs.length > 0 && disagreements.every((d) => r.settled.has(d.id))];
  const labels = ['Room opened', 'Documents in', 'Figures confirmed', 'Conflicts settled', 'Panel run', 'Disagreements settled'];
  const current = done.indexOf(false);
  return labels.map((label, i) => ({ id: `step-${i}`, label, status: current === -1 || i < current ? 'done' : i === current ? 'current' : 'upcoming' }));
}

// ---- List -----------------------------------------------------------------------------------------------------------------------------

const HOW_TO_OPEN = [
  ['Open a data room for a loan', `${CLI} dataroom open --deal ID --sector SECTOR --metro METRO --by NAME`],
  ['Register a document the seller sent (from where you saved it, outside this repository)', `${CLI} dataroom add --deal ID --file PATH --kind KIND --by NAME`],
];

export async function pageRooms(ctx) {
  const rooms = attempt(() => listRooms(ctx)).value ?? [];
  const rows = rooms.map((r) => {
    const runs = attempt(() => listPanelRuns({ dir: ctx.dir, dealId: r.dealId })).value ?? [];
    return `<tr><th scope="row">${link(`/dealrooms/${r.dealId}`, r.dealId)}</th><td>${esc(humanize(r.sector))}</td><td>${esc(metroName(ctx, r.metro))}</td><td>${esc(humanize(r.holderKind))}</td>
      <td>${esc(r.documents?.length ?? 0)}</td><td>${esc(String(r.openedAt ?? '').slice(0, 10))}</td><td>${esc(runs.length ? `${runs.length} (latest ${runs.at(-1)})` : 'Not run')}</td></tr>`;
  });
  const lead = rooms.length ? [`${rooms.length} deal(s) in the data room.`, 'Open one to confirm figures, settle conflicts and read the panel memo.']
    : ['No deal is in the data room yet.', 'Open a data room at the command line once a seller has sent documents under a confidentiality agreement.'];
  return {
    title: 'Deals', tab: 'dealrooms',
    html: `<h1>Deals</h1>${answer(lead[0], lead[1])}
      ${card('Data rooms', table(['Deal', 'Sector', 'Metro', 'Holder', 'Documents', 'Opened', 'Panel runs'], rows, 'No data room is open yet.', 'Deals with a data room'), { count: rooms.length })}
      ${card('How a deal gets here', commands(HOW_TO_OPEN))}`,
  };
}

// ---- Record -------------------------------------------------------------------------------------------------------------------------------

function documentsCard(r) {
  const read = new Map((r.packet.value?.documents ?? []).map((d) => [d.id, d]));
  const rows = (r.room.documents ?? []).map((d) => `<tr><th scope="row">${esc(d.originalName ?? d.id)}</th><td>${esc(humanize(d.kind))}</td><td>${esc(d.asOf ?? 'No date given')}</td>
    <td>${esc(DOC_STATUS[read.get(d.id)?.status] ?? 'Registered')}</td><td>${esc(read.get(d.id)?.summary ?? '')}</td></tr>`);
  return card('Documents', table(['Document', 'Kind', 'Speaks to', 'Status', 'What was read'], rows, 'No document is registered yet.', 'Documents the seller sent'), { count: rows.length });
}

function figuresCard(r) {
  const pending = r.figures.filter((f) => !f.confirmed);
  if (r.figuresError) return card('Figures waiting for you to confirm', notice(`The extracted figures could not be read: ${r.figuresError}`));
  const name = (f) => humanize(f.field ?? f.fact ?? 'figure');
  const rows = pending.map((f) => `<tr><th scope="row">${esc(name(f))}</th><td>${esc(showValue(String(f.field ?? f.fact ?? ''), f.value))}</td><td>${esc(f.period ?? '')}</td><td>page ${esc(f.page ?? '?')}</td>
    <td>${esc(f.quote ?? '')}${f.quoteCheck === 'value_not_in_quote' ? ` ${badge('The quote does not show this number: it cannot be confirmed', 'hot')}` : ''}</td></tr>`);
  const confirmable = pending.filter((f) => f.quoteCheck !== 'value_not_in_quote' && typeof f.id === 'string');
  const form = confirmable.length ? actionForm({ api: '/api/figure-confirm', out: 'figure-out', submit: 'Confirm this figure', body: `${hidden('dealId', r.dealId)}
    ${field('The figure you have checked against its page', `<select name="figureId" required><option value="">(choose)</option>${confirmable.map((f) => `<option value="${esc(f.id)}">${esc(`${name(f)}: ${showValue(String(f.field ?? f.fact ?? ''), f.value)} (page ${f.page ?? '?'})`)}</option>`).join('')}</select>`)}
    ${nameField('Your name (you have looked at the page)')}` }) : '';
  return card('Figures waiting for you to confirm', `<p class="muted">A figure read from a PDF by a model is not used until a principal has opened the document at the cited page and confirmed it.</p>
    ${table(['Figure', 'Value', 'Covers', 'Where', 'The line quoted'], rows, 'No figure is waiting to be confirmed.', 'Figures read by a model and not yet confirmed')}${form}`, { count: pending.length });
}

function conflictsCard(r) {
  const conflicts = r.packet.value?.conflicts ?? [];
  if (!conflicts.length) return card('Conflicts between documents', empty('No two documents disagree.'), { count: 0 });
  const body = conflicts.map((c, i) => {
    const [words, tone] = CONFLICT_STATUS[c.status] ?? [humanize(c.status), 'neutral'];
    const rows = c.values.map((v) => `<tr><th scope="row">${esc(showValue(c.field, v.value))}</th><td>${esc(humanize(v.kind))} (${esc(v.docId)})</td><td>${esc(v.locator)}</td><td>${esc(v.confirmed ? 'Confirmed' : 'Not confirmed yet')}</td></tr>`);
    const docs = [...new Set(c.values.filter((v) => v.confirmed).map((v) => v.docId))];
    const form = c.status === 'unresolved' ? actionForm({ api: '/api/conflict-resolve', out: `conflict-out-${i}`, submit: 'Use this document\'s figure', body: `${hidden('dealId', r.dealId)}${hidden('field', c.field)}
      <fieldset class="wide"><legend>Which document's figure to use</legend>${docs.map((d) => `<label class="radio"><input type="radio" name="docId" value="${esc(d)}" required> <span>${esc(`${humanize(c.values.find((v) => v.docId === d).kind)} (${d}): ${showValue(c.field, c.values.find((v) => v.docId === d).value)}`)}</span></label>`).join('')}</fieldset>
      ${field('Why this one', `<input name="reason" type="text" maxlength="${MAX_NAME_CHARS}" required>`)}${nameField()}` }) : '';
    const settled = c.resolution ? `<p class="muted">${esc(c.resolution.by)} chose ${esc(c.resolution.docId)}: ${esc(c.resolution.reason)}</p>` : '';
    return `<section class="card" aria-label="${esc(humanize(c.field))}"><h3>${esc(humanize(c.field))} ${badge(words, tone)}</h3>
      ${table(['Value', 'Document', 'Where', 'State'], rows, '', `${humanize(c.field)}: what each document says`)}${settled}${form}</section>`;
  }).join('');
  return card('Conflicts between documents', `<p class="muted">When two confirmed documents disagree, the packet carries neither value until a principal chooses.</p>${body}`, { count: conflicts.length });
}

function requestCard(r) {
  if (!r.packet.ok) return card('What to ask the seller for', notice(`The request list could not be built: ${r.packet.error}`));
  return card('What to ask the seller for', `<pre>${esc(renderRequestList(r.packet.value))}</pre><p class="muted">A draft for you to review and send yourself. Nothing is sent from here.</p>`, { count: r.packet.value.gaps.length });
}

function panelCard(r) {
  if (!r.panel.ok) return card('Underwriting panel', notice(`The stored panel could not be read: ${r.panel.error}`));
  const p = r.panel.value;
  if (!p) return card('Underwriting panel', `${empty('The panel has not run for this deal.')}${commands([['Run the two independent reads and the chair\'s memo (calls a model; costs money)', `${CLI} panel run --deal ${r.dealId}`]])}`);
  const disagreements = p.synthesis?.disagreements ?? [];
  const items = disagreements.map((d, i) => {
    const done = r.settled.get(d.id);
    const form = actionForm({ api: '/api/panel-resolution', out: `resolution-out-${i}`, submit: done ? 'Record again (the last record stands)' : 'Record what settled it', body: `${hidden('dealId', r.dealId)}${hidden('disagreementId', d.id)}${hidden('run', p.run)}
      ${field('The document that settled it (for example "appraisal dated 2026-11-02")', `<input name="settledBy" type="text" maxlength="${MAX_NAME_CHARS}" required>`)}
      ${field('Whose read it favoured', `<select name="favored" required><option value="">(choose)</option>${FAVORED.map((f) => `<option value="${f}">${esc(FAVORED_WORDS[f] ?? humanize(f))}</option>`).join('')}</select>`)}${nameField()}` });
    return `<section class="card" aria-label="${esc(d.label ?? d.id)}"><h3>${esc(d.label ?? humanize(d.assumption))} ${done ? badge(`Settled: ${FAVORED_WORDS[done.favored] ?? humanize(done.favored)}`, 'good') : badge('Open', 'hot')}</h3>
      <p>The table says ${esc(d.tableValue)}. ${esc(d.kind === 'opposed' ? 'The two reads pull in different directions.' : `Raised by the ${(d.raisedBy ?? []).join(' and ')} only.`)}</p>
      <p><strong>Settled by:</strong> ${esc(d.settledBy)}</p>${done ? `<p class="muted">${esc(done.by)} recorded on ${esc(done.date)}: ${esc(done.settledBy)}</p>` : ''}${form}</section>`;
  }).join('');
  return card(`Underwriting panel, run ${p.run}`, `<p class="muted">Two independent reads and a chair that does not average them. A range and a list of decisions, never a recommendation.</p>
    <h3>Disagreements for you to settle (${disagreements.length})</h3>${items || empty('The two reads do not disagree on any table value.')}
    <details><summary>The full panel memo</summary><pre>${esc(attempt(() => renderPanelMemo(p)).value ?? 'The memo could not be rendered from the stored run.')}</pre></details>`);
}

function nextStep(r, path) {
  const at = path.find((s) => s.status === 'current')?.label ?? null;
  const pending = r.figures.filter((f) => !f.confirmed).length;
  const unresolved = (r.packet.value?.conflicts ?? []).filter((c) => c.status === 'unresolved').length;
  if (!r.packet.ok) return ['This deal\'s documents could not all be read.', 'Fix what the message below says (a file moved or changed), then reload.'];
  if (at === 'Documents in') return ['The room is open and no document is registered.', 'Register the seller\'s documents at the command line.'];
  if (at === 'Figures confirmed') return [pending ? `${pending} figure(s) are waiting for you to confirm.` : 'A PDF is registered and has not been read yet.', pending ? 'Check each against its page and confirm it below.' : 'Have it read at the command line (dataroom extract), then confirm its figures here.'];
  if (at === 'Conflicts settled') return [`${unresolved} conflict(s) between documents need your decision.`, 'Choose which document to use for each, below.'];
  if (at === 'Panel run') return ['The figures are in; the underwriting panel has not run.', 'Run the panel at the command line.'];
  if (at === 'Disagreements settled') return ['The panel has run and its reads disagree.', 'Get the document that settles each disagreement, then record it below.'];
  return ['Nothing is outstanding on this deal here.', 'Read the panel memo; the bid decision is yours.'];
}

export async function pageRoom(ctx, req) {
  const id = req.params[0];
  const room = isSafeId(id) ? (attempt(() => listRooms(ctx)).value ?? []).find((x) => x.dealId === id) : null;
  if (!room || !isObj(room)) return notFoundPage('dealrooms', 'No deal by that name is in the data room.', '/dealrooms', 'Back to all deals');
  const r = loadRoom(ctx, room);
  const path = roomPath(r);
  const [line, next] = nextStep(r, path);
  return {
    title: `Deal ${r.dealId}`, tab: 'dealrooms', breadcrumb: [['Deals', '/dealrooms'], [r.dealId, null]],
    html: `${highlights({ object: 'Deal', name: r.dealId, pairs: [
      ['Sector', humanize(room.sector)], ['Metro', metroName(ctx, room.metro)], ['Holder', humanize(room.holderKind)], ['Documents', room.documents?.length ?? 0],
      ['Opened by', room.openedBy], ['Panel runs', r.runs.length],
    ] })}${pathBar(path, 'Where this deal stands')}${answer(line, next)}
      ${r.packet.ok ? '' : notice(r.packet.error)}
      <div class="record"><div>${documentsCard(r)}${figuresCard(r)}${conflictsCard(r)}${requestCard(r)}</div><div>${panelCard(r)}</div></div>`,
  };
}
