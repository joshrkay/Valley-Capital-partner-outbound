// Deal Desk console — the building blocks every page is made of (docs/console.md): the answer line, cards, the highlights panel,
// the stage Path, tabs, the activity timeline, command lists and a plain rendering of whatever summary an agent stored.
// Every value that reaches the page goes through esc(); nothing here takes HTML from data.
import { esc, table, badge, field, txt, date, sel, opts, resultBox, notice } from '../workbench-html.mjs';
import { MAX_PRINCIPAL_NAME_CHARS } from '../workbench-input.mjs';
import { isObj, humanize, PATH_STATUS, statusWords } from './data.mjs';

export { esc, table, badge, field, txt, date, sel, opts, resultBox, notice };

const MAX_SUMMARY_DEPTH = 3;
const MAX_SUMMARY_ITEMS = 40;
const MAX_SUMMARY_CHARS = 1200;
const CODE_LIKE = /^[A-Za-z0-9]+(?:_[A-Za-z0-9]+)+$/;
const MONEY_KEY =/(balance|amount|usd|noi|bid|price|payoff|basis|egi|opex)$/i;

export const empty = (text) => `<p class="empty">${esc(text)}</p>`;
export const usdExact = (n) => (typeof n === 'number' && Number.isFinite(n) ? `$${Math.round(n).toLocaleString('en-US')}` : 'Not known');
export const cost = (n) => (typeof n === 'number' && Number.isFinite(n) ? `$${n.toFixed(n < 1 ? 4 : 2)}` : '$0.00');
// "2026-12-10T15:04:05.000Z" -> "2026-12-10 15:04 UTC"; anything else is shown as it is.
export const when = (iso) => { const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(String(iso ?? '')); return m ? `${m[1]} ${m[2]} UTC` : String(iso ?? ''); };
export const link = (href, text) => `<a href="${esc(href)}">${esc(text)}</a>`;
export const statusBadge = (tableOf, code) => { const [words, tone] = statusWords(tableOf, code); return badge(words, tone); };

// The first thing on every page: the answer, then the single next step.
export const answer = (text, next = null) => `<div class="lead-in"><p class="answer">${esc(text)}</p>${next ? `<p class="next"><strong>What next:</strong> ${esc(next)}</p>` : ''}</div>`;

export function card(title, bodyHtml, { level = 2, count = null, cls = '', id = null } = {}) {
  const heading = `<h${level}>${esc(title)}${count === null ? '' : ` <span class="count">(${esc(count)})</span>`}</h${level}>`;
  return `<section class="card ${esc(cls)}"${id ? ` id="${esc(id)}"` : ''} aria-label="${esc(title)}">${heading}${bodyHtml}</section>`;
}

// Label and value pairs. `value` is escaped here; pass `{ html }` for a value already built from escaped parts (a badge, a link).
const valueHtml = (v) => (isObj(v) && typeof v.html === 'string' ? v.html : esc(v === null || v === undefined || v === '' ? 'Not known' : v));
export const fieldList = (pairs, cls = 'fields') => `<dl class="${cls}">${pairs.map(([label, value]) => `<div><dt>${esc(label)}</dt><dd>${valueHtml(value)}</dd></div>`).join('')}</dl>`;

// The record header: object type, the record's name as the page's one h1, and its key fields.
export function highlights({ object, name, pairs, chips = '' }) {
  return `<header class="highlights"><p class="object">${esc(object)}</p><h1>${esc(name)}</h1>${chips ? `<p class="chips">${chips}</p>` : ''}${fieldList(pairs)}</header>`;
}

// The stage Path: one chevron per stage, in order. The state is written in words and carried by aria-current, never by colour alone.
export function pathBar(steps, label = 'Stage path') {
  const known = (Array.isArray(steps) ? steps : []).filter(isObj);
  if (!known.length) return '';
  const items = known.map((s) => {
    const status = Object.hasOwn(PATH_STATUS, s.status) ? s.status : 'upcoming';
    return `<li class="${status}"${status === 'current' ? ' aria-current="step"' : ''}><span class="path-label">${esc(s.label ?? humanize(s.id))}</span> <span class="path-state">${esc(PATH_STATUS[status])}</span></li>`;
  });
  return `<nav class="path-wrap" aria-label="${esc(label)}"><ol class="path">${items.join('')}</ol></nav>`;
}

// Tabs inside a record. Without the script every panel is simply shown one under the other; the script turns them into tabs.
export function tabset(id, panels) {
  const tabs = panels.map((p, i) => `<button type="button" role="tab" id="${id}-tab-${p.id}" aria-controls="${id}-panel-${p.id}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${esc(p.label)}</button>`).join('');
  const bodies = panels.map((p) => `<section role="tabpanel" id="${id}-panel-${p.id}" aria-labelledby="${id}-tab-${p.id}" tabindex="0"><h2 class="panel-title">${esc(p.label)}</h2>${p.html}</section>`).join('');
  return `<div class="tabset" data-tabset><div role="tablist" aria-label="Record sections">${tabs}</div>${bodies}</div>`;
}

// items: [{ at, who, text, detail? }], shown in the order given (callers put the newest first).
export function timeline(items, emptyText) {
  if (!items.length) return empty(emptyText);
  return `<ol class="timeline">${items.map((it) => `<li><div class="t-head"><strong>${esc(it.who || 'Recorded')}</strong> <time>${esc(when(it.at))}</time></div><div>${esc(it.text)}</div>${it.detail ? `<div class="muted">${esc(it.detail)}</div>` : ''}</li>`).join('')}</ol>`;
}

// Commands a principal runs in the terminal for what the console deliberately does not do. Copied, never run from here.
export function commands(list) {
  return `<ul class="cmds">${list.map(([what, cmd]) => `<li><span>${esc(what)}</span><code>${esc(cmd)}</code><button type="button" class="secondary small" data-copy-text="${esc(cmd)}">Copy command</button></li>`).join('')}</ul>`;
}

export const nameField = (label = 'Your name (the principal deciding)', { required = true } = {}) => field(label, txt('by', '', { required, max: MAX_PRINCIPAL_NAME_CHARS }));
export const hidden = (name, value) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`;
// A form the page script posts as JSON. `reload` asks the page to load again after success so it shows the new state.
export function actionForm({ api, out, body, submit, reload = true, cls = 'grid' }) {
  return `<form class="${cls}" data-api="${esc(api)}" data-out="${esc(out)}"${reload ? ' data-reload' : ''}>${body}<div class="actions"><button type="submit">${esc(submit)}</button></div></form>${resultBox(out)}`;
}

// ---- Whatever an agent stored, in plain words ------------------------------------------------------------------------------------------
// A record summary's shape belongs to the agent that wrote it. Keys become labels, lists become lists, and nothing is parsed as HTML.

function scalar(key, v) {
  if (v === null || v === undefined || v === '') return 'Not known';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (typeof v === 'number') return MONEY_KEY.test(key) && Math.abs(v) >= 1000 ? usdExact(v) : v.toLocaleString('en-US', { maximumFractionDigits: 4 });
  const s = CODE_LIKE.test(String(v)) ? humanize(v) : String(v);   // a stored code ("verified_current") is shown as words
  return s.length > MAX_SUMMARY_CHARS ? `${s.slice(0, MAX_SUMMARY_CHARS - 1)}…` : s;
}

export function summary(value, { key = '', depth = 0 } = {}) {
  if (Array.isArray(value)) {
    if (!value.length) return '<span class="muted">None</span>';
    const shown = value.slice(0, MAX_SUMMARY_ITEMS);
    const more = value.length > shown.length ? `<li class="muted">and ${value.length - shown.length} more</li>` : '';
    return `<ul class="plain">${shown.map((v) => `<li>${summary(v, { key, depth: depth + 1 })}</li>`).join('')}${more}</ul>`;
  }
  if (isObj(value)) {
    if (depth >= MAX_SUMMARY_DEPTH) return esc(scalar(key, JSON.stringify(value)));
    const entries = Object.entries(value).filter(([, v]) => v !== undefined).slice(0, MAX_SUMMARY_ITEMS);
    if (!entries.length) return '<span class="muted">Nothing recorded</span>';
    return `<dl class="kv">${entries.map(([k, v]) => `<div><dt>${esc(humanize(k))}</dt><dd>${summary(v, { key: k, depth: depth + 1 })}</dd></div>`).join('')}</dl>`;
  }
  return esc(scalar(key, value));
}

// A summary card, or a line saying which agent has not run yet.
export const summaryCard = (title, value, notYet, opts = {}) => card(title, value === null || value === undefined ? empty(notYet) : summary(value), opts);
