// Deal Desk console — the HTTP server (docs/console.md). A single-user console for the firm's principals, laid out like the CRM they
// know: objects with list views and record pages, a stage Path, related lists, an activity timeline and an agent panel.
// Same footing as the Sourcer Workbench (src/sourcer-workbench.mjs): node:http bound to 127.0.0.1 only, a Host allow-list, a
// Content-Security-Policy with a per-response nonce, JSON-only POSTs with a body cap, and an Origin REQUIRED on every route that stores
// something. Loading any page only READS. The routes that write are listed in CONSOLE_ROUTES, each with what it writes; none approves a
// draft, creates a mailbox draft, sends, or records a touch.
//   createConsoleServer({ dir, asOfDate, pipeline, team, now })
//     pipeline = { describeGraph, startThread, listThreads, getThread, resumeThread }   (src/graph/pipeline.mjs, injected; may be null)
//     team     = { loadAgentTeam }                                                       (src/agent-team.mjs, injected; may be null)
import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { randomBytes } from 'node:crypto';
import { REPO } from '../paths.mjs';
import { InputError, MAX_BODY_BYTES } from '../workbench-input.mjs';
import { MARKET_IMPORT_MAX_BODY_BYTES } from '../workbench-market.mjs';
import { createConsoleContext, loadThreads, needsPrincipal } from './data.mjs';
import { renderPage, notFoundPage } from './layout.mjs';
import { createConsoleHandlers } from './actions.mjs';
import { pageHome, pageSearch } from './home.mjs';
import { pageLeads } from './leads.mjs';
import { pageLead } from './lead-record.mjs';
import { pageAccounts, pageAccount } from './accounts.mjs';
import { pageConversations, pageConversation } from './conversations.mjs';
import { pageRooms, pageRoom } from './dealrooms.mjs';
import { pageMarket } from './market.mjs';
import { pageAgents } from './agents.mjs';
import { pageAgentBuilder } from './agent-builder.mjs';
import { pageReports } from './reports.mjs';

export const CONSOLE_HOST = '127.0.0.1';
export const CONSOLE_DEFAULT_PORT = 3848;
const MAX_URL_CHARS = 2000;

// Every route besides the pages and /healthz. `writes` says what the route stores in the data folder (null: nothing; it only reads).
export const CONSOLE_ROUTES = Object.freeze({
  '/api/lead-start': { handler: 'leadStart', maxBodyBytes: MAX_BODY_BYTES, writes: 'a new pipeline thread for the lead (the pipeline\'s own store)' },
  '/api/thread-resume': { handler: 'threadResume', maxBodyBytes: MAX_BODY_BYTES, writes: 'the principal\'s answer to the pending sign-off, and whatever the agents store next' },
  '/api/conversation-preview': { handler: 'conversationPreview', maxBodyBytes: MAX_BODY_BYTES, writes: null },
  '/api/conversation-card-save': { handler: 'conversationCardSave', maxBodyBytes: MAX_BODY_BYTES, writes: 'conversations/<account>/<date>-<n>.json and .md' },
  '/api/conversation-stage': { handler: 'conversationStage', maxBodyBytes: MAX_BODY_BYTES, writes: 'conversations/<account>/stages.jsonl' },
  '/api/figure-confirm': { handler: 'figureConfirm', maxBodyBytes: MAX_BODY_BYTES, writes: 'dataroom/<id>/figures.json' },
  '/api/conflict-resolve': { handler: 'conflictResolve', maxBodyBytes: MAX_BODY_BYTES, writes: 'dataroom/<id>/register.json' },
  '/api/panel-resolution': { handler: 'panelResolution', maxBodyBytes: MAX_BODY_BYTES, writes: 'panel/resolutions.jsonl' },
  '/api/market-view': { handler: 'marketView', maxBodyBytes: MAX_BODY_BYTES, writes: null },
  '/api/market-brief': { handler: 'marketBrief', maxBodyBytes: MAX_BODY_BYTES, writes: null },
  '/api/market-import': { handler: 'marketImport', maxBodyBytes: MARKET_IMPORT_MAX_BODY_BYTES, writes: 'market-evidence/listings.json' },
  '/api/agent-brief-preview': { handler: 'agentBriefPreview', maxBodyBytes: MAX_BODY_BYTES, writes: null },
  '/api/agent-brief-activate': { handler: 'agentBriefActivate', maxBodyBytes: MAX_BODY_BYTES, writes: 'agent-briefs/<agent>.json (a new brief version, made the active one)' },
  '/api/agent-brief-retire': { handler: 'agentBriefRetire', maxBodyBytes: MAX_BODY_BYTES, writes: 'agent-briefs/<agent>.json (the active brief switched off)' },
  '/api/improve-verdict': { handler: 'improveVerdict', maxBodyBytes: MAX_BODY_BYTES, writes: 'improve/ledger.jsonl' },
});

// The pages. Each renderer returns { title, tab, html, status?, breadcrumb?, problems?, q? } and only reads.
export const CONSOLE_PAGES = Object.freeze([
  [/^\/$/, pageHome], [/^\/search$/, pageSearch],
  [/^\/leads$/, pageLeads], [/^\/leads\/([^/]+)$/, pageLead],
  [/^\/accounts$/, pageAccounts], [/^\/accounts\/([^/]+)$/, pageAccount],
  [/^\/conversations$/, pageConversations], [/^\/conversations\/([^/]+)$/, pageConversation],
  [/^\/dealrooms$/, pageRooms], [/^\/dealrooms\/([^/]+)$/, pageRoom],
  [/^\/market$/, pageMarket], [/^\/agents$/, pageAgents], [/^\/agents\/([^/]+)\/brief$/, pageAgentBuilder], [/^\/reports$/, pageReports],
]);

const BASE_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
});

function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...BASE_HEADERS, ...headers });
  res.end(body);
}
const sendJson = (res, status, payload) => send(res, status, JSON.stringify(payload), { 'Content-Type': 'application/json; charset=utf-8' });
const sendText = (res, status, text) => send(res, status, text, { 'Content-Type': 'text/plain; charset=utf-8' });

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBytes) {
        reject(new InputError('Request body is too large.'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// Only this machine, addressed as itself: blocks DNS-rebinding pages and cross-site form posts.
const isLocalHost = (hostHeader, port) => [`127.0.0.1:${port}`, `localhost:${port}`].includes(String(hostHeader ?? '').toLowerCase());

// A route that stores something must come from the page itself: a browser sends Origin on its POST, so a request with none (another
// local process) is refused there. Read-only routes keep accepting it.
function originAllowed(origin, port, writes) {
  if (!origin) return !writes;
  return [`http://127.0.0.1:${port}`, `http://localhost:${port}`].includes(String(origin).toLowerCase());
}

async function handleApi(req, res, { handler, maxBodyBytes, writes }, port) {
  if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Use POST.', data: null });
  if (!originAllowed(req.headers.origin, port, writes)) return sendJson(res, 403, { ok: false, error: 'Cross-origin request refused.', data: null });
  if (!/^application\/json\b/i.test(String(req.headers['content-type'] ?? ''))) return sendJson(res, 415, { ok: false, error: 'Content-Type must be application/json.', data: null });
  try {
    const raw = await readBody(req, maxBodyBytes);
    let body;
    try { body = JSON.parse(raw || '{}'); } catch { throw new InputError('Request body is not valid JSON.'); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new InputError('Request body must be a JSON object.');
    return sendJson(res, 200, { ok: true, error: null, data: await handler(body) });
  } catch (err) {
    // An InputError may carry details the person needs to fix their input (the rows an import refused).
    if (err instanceof InputError) return sendJson(res, 400, { ok: false, error: err.message, data: err.details ?? null });
    // Module-level refusals (unknown metro, unknown seat) are user-correctable input problems too.
    if (err instanceof Error && /^Unknown |must be/.test(err.message)) return sendJson(res, 400, { ok: false, error: err.message, data: null });
    process.stderr.write(`[console] ${String(req.url).split('?')[0]} failed: ${err?.stack ?? err}\n`);
    return sendJson(res, 500, { ok: false, error: 'Internal error; see the terminal running the console.', data: null });
  }
}

function matchPage(path) {
  for (const [pattern, render] of CONSOLE_PAGES) {
    const m = pattern.exec(path);
    if (!m) continue;
    try { return { render, params: m.slice(1).map((p) => decodeURIComponent(p)) }; } catch { return null; }   // a malformed %-escape is no page
  }
  return null;
}

const NO_PAGE = Object.freeze({ render: async () => notFoundPage(null, 'There is no page at that address.', '/', 'Go to Home'), params: [] });
const FAILED_PAGE = Object.freeze({ status: 500, title: 'Something went wrong', tab: null, html: '<h1>This page could not be built</h1><div class="lead-in"><p class="answer">Something in the data folder could not be read. Nothing was changed.</p><p class="next"><strong>What next:</strong> look at the terminal running the console for the reason, then reload.</p></div>' });

// The launch key. Host and Origin checks stop a web page from reaching the console; they do not stop another program or another user
// on this computer, which can send any header it likes. So the launcher makes a random key each time it starts and prints one link
// that carries it. Opening the link stores the key as a cookie this browser sends back; a request without it gets nothing.
const KEY_COOKIE = 'deal_desk_key';
const KEY_PARAM = 'k';
const MIN_KEY_CHARS = 32;
const sameKey = (a, b) => { const x = Buffer.from(String(a ?? '')), y = Buffer.from(String(b ?? '')); return x.length === y.length && timingSafeEqual(x, y); };
const cookieKey = (header) => String(header ?? '').split(';').map((c) => c.trim().split('=')).find(([name]) => name === KEY_COOKIE)?.[1] ?? '';

// Returns true when the request may go on. Otherwise it has already been answered: a redirect that stores the key, or a refusal.
function keyAccepted(req, res, key, path, query) {
  if (key === null || sameKey(cookieKey(req.headers.cookie), key)) return true;
  if (req.method === 'GET' && sameKey(query.get(KEY_PARAM), key)) {
    res.writeHead(303, { Location: path, 'Set-Cookie': `${KEY_COOKIE}=${key}; HttpOnly; SameSite=Strict; Path=/`, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    res.end();
    return false;
  }
  sendText(res, 401, 'This console opens only from the link printed in the terminal that started it. Copy that link into this browser.');
  return false;
}

// One page, start to finish: the leads the agents hold are read once (for the header's counter and for the page), then the renderer runs.
async function buildPage(ctx, { render, params }, query, nonce) {
  const threadsState = await loadThreads(ctx);
  let page;
  try {
    page = await render(ctx, { params, query, threadsState });
  } catch (err) {
    process.stderr.write(`[console] a page failed: ${err?.stack ?? err}\n`);
    page = FAILED_PAGE;
  }
  const waiting = threadsState.available ? threadsState.threads.filter((t) => needsPrincipal(t)).length : null;
  return { status: page.status ?? 200, page, html: renderPage(page, { nonce, dataStatus: ctx.dataStatus, asOfDate: ctx.asOfDate, waiting, q: page.q ?? '', problems: page.problems ?? [] }) };
}

async function handlePage(req, res, ctx, match, query) {
  const nonce = randomBytes(16).toString('base64');
  // form-action 'self' (the workbench has 'none'): the search box and the list filters are plain GET forms back to this console.
  const csp = `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`;
  const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': csp };
  if (req.method === 'HEAD') return send(res, 200, '', headers);
  const built = await buildPage(ctx, match, query, nonce);
  return send(res, built.status, built.html, headers);
}

export function createConsoleServer({ dir = null, asOfDate = '2026-12-10', root = REPO, pipeline = null, team = null, now = () => new Date(), deps = undefined, key = null } = {}) {
  if (key !== null && !(typeof key === 'string' && /^[A-Za-z0-9_-]+$/.test(key) && key.length >= MIN_KEY_CHARS)) throw new Error(`A console key must be at least ${MIN_KEY_CHARS} letters, digits, - or _.`);
  const ctx = createConsoleContext({ dir, asOfDate, root, pipeline, team, now, deps });
  const api = createConsoleHandlers(ctx);
  const routes = Object.fromEntries(Object.entries(CONSOLE_ROUTES).map(([path, r]) => [path, { handler: api[r.handler], maxBodyBytes: r.maxBodyBytes, writes: !!r.writes }]));

  const server = createServer((req, res) => {
    const port = server.address()?.port;
    if (!isLocalHost(req.headers.host, port)) return sendText(res, 421, 'Misdirected request: the console answers only on 127.0.0.1.');
    const url = String(req.url ?? '/');
    if (url.length > MAX_URL_CHARS) return sendText(res, 414, 'The address is too long.');
    const [path, search = ''] = url.split('?');
    if (!keyAccepted(req, res, key, path, new URLSearchParams(search))) return undefined;
    if (Object.hasOwn(routes, path)) return void handleApi(req, res, routes[path], port);
    if (path === '/healthz' && req.method === 'GET') return sendJson(res, 200, { ok: true, error: null, data: { asOfDate: ctx.asOfDate, dataDir: ctx.dataStatus, pipeline: !!ctx.pipeline, team: !!ctx.team } });
    if (path === '/favicon.ico' && req.method === 'GET') return send(res, 204, '');   // no icon; a browser asks anyway
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { ok: false, error: 'Pages are read with GET.', data: null });
    const match = matchPage(path) ?? NO_PAGE;
    return void handlePage(req, res, ctx, match, new URLSearchParams(search)).catch((err) => {
      process.stderr.write(`[console] ${path} failed: ${err?.stack ?? err}\n`);
      if (!res.headersSent) sendText(res, 500, 'Internal error; see the terminal running the console.');
    });
  });

  // Whatever the caller passes, the server binds to the loopback address only.
  const listen = server.listen.bind(server);
  server.listen = (port = CONSOLE_DEFAULT_PORT, ...rest) => {
    const cb = rest.find((x) => typeof x === 'function');
    return cb ? listen(port, CONSOLE_HOST, cb) : listen(port, CONSOLE_HOST);
  };
  server.consoleContext = ctx;
  return server;
}

// For tests and for anything that wants one page without a socket: the same renderers the server uses.
export const renderConsolePage = (ctx, path, { query = '', nonce = 'test-nonce' } = {}) => buildPage(ctx, matchPage(path) ?? NO_PAGE, new URLSearchParams(query), nonce);
