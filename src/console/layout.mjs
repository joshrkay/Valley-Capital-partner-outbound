// Deal Desk console — the page frame (docs/console.md): a global header (name, search across objects, the "waiting on you"
// counter), the object tab bar, and the main landmark. Server-rendered; the stylesheet and the one script carry the response's nonce.
import { esc } from '../workbench-html.mjs';
import { CSS } from './styles.mjs';
import { CLIENT_JS } from './client.mjs';

export const APP_NAME = 'Deal Desk';
export const MAX_QUERY_CHARS = 120;
// [tab id, label, address]. The data-room object is addressed as /dealrooms and shown to a principal as "Deals".
export const NAV = Object.freeze([
  ['home', 'Home', '/'], ['leads', 'Leads', '/leads'], ['accounts', 'Accounts', '/accounts'], ['conversations', 'Conversations', '/conversations'],
  ['dealrooms', 'Deals', '/dealrooms'], ['market', 'Market', '/market'], ['agents', 'Agents', '/agents'], ['reports', 'Reports', '/reports'],
]);

const DATA_NOTES = Object.freeze({
  readable: 'Your data folder is attached.',
  missing: 'The data folder was not found. Check OUTBOUND_DATA_DIR and restart.',
  not_set: 'No data folder is attached. Set OUTBOUND_DATA_DIR to your private folder (outside this repository) and restart.',
});

function waitingLink(waiting) {
  if (waiting === null) return '<span class="waiting none">Sign-offs: not available yet</span>';
  const words = waiting === 0 ? 'Nothing is waiting on you' : `${waiting} waiting on you`;
  return `<a class="waiting${waiting ? ' some' : ' none'}" href="/#waiting">${esc(words)}</a>`;
}

// page: { title, tab, html, breadcrumb? }. `waiting` is the number of leads paused for a principal (null: pipeline not available).
export function renderPage(page, { nonce = '', waiting = null, dataStatus = 'not_set', asOfDate = '', q = '', problems = [] } = {}) {
  const n = nonce ? ` nonce="${esc(nonce)}"` : '';
  const nav = NAV.map(([id, label, href]) => `<li><a href="${href}"${id === page.tab ? ' aria-current="page"' : ''}>${esc(label)}</a></li>`).join('');
  const crumbs = page.breadcrumb?.length
    ? `<nav class="crumbs" aria-label="Breadcrumb"><ol>${page.breadcrumb.map(([label, href]) => `<li>${href ? `<a href="${esc(href)}">${esc(label)}</a>` : `<span aria-current="page">${esc(label)}</span>`}</li>`).join('')}</ol></nav>`
    : '';
  const errors = problems.length ? `<div class="notice errors" role="alert">${problems.map((e) => `<div>${esc(e)}</div>`).join('')}</div>` : '';
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer"><title>${esc(page.title)} · ${APP_NAME}</title><style${n}>${CSS}</style></head>
<body><a class="skip" href="#main">Skip to the page content</a>
<header class="global" role="banner"><a class="brand" href="/">${APP_NAME}</a>
<form class="search" role="search" method="get" action="/search"><label class="sr" for="global-q">Search leads, accounts and deals</label>
<input id="global-q" name="q" type="search" maxlength="${MAX_QUERY_CHARS}" placeholder="Search leads, accounts and deals" value="${esc(q)}"><button type="submit" class="secondary">Search</button></form>
${waitingLink(waiting)}</header>
<nav class="objects" aria-label="Objects"><ul>${nav}</ul></nav>
<main id="main" tabindex="-1">${crumbs}<div id="flash" class="flash" role="status" aria-live="polite"></div>${errors}
${page.html}
</main>
<footer class="foot"><span>As of ${esc(asOfDate)}</span><span>${esc(DATA_NOTES[dataStatus] ?? '')}</span><span>This console runs on this computer only. Nothing here sends a message, approves a draft or touches a mailbox.</span></footer>
<script${n}>${CLIENT_JS}</script></body></html>`;
}

// A page for "nothing by that name", with the way back.
export const notFoundPage = (tab, what, backHref, backLabel) => ({
  status: 404, title: 'Not found', tab,
  html: `<h1>Not found</h1><div class="lead-in"><p class="answer">${esc(what)}</p><p class="next"><strong>What next:</strong> <a href="${esc(backHref)}">${esc(backLabel)}</a></p></div>`,
});
