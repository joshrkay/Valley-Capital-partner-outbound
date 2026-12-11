// Track 1 Sourcing — Local Interactive Sourcer & Veteran Outreach Workbench (docs/sourcing-and-analysis.md).
// A single-user dashboard served by node:http on 127.0.0.1 only:
//   Morning Desk | Shadow Network | 60-Sec Basis Screener | Who Owns What Resolver | LinkedIn Veteran Drafter & Tourist Detector |
//   Sourcing Coverage & Gaps | Market Intel | Engagement Plan | Improvement
//
// This file is the shell: state, routes, the HTTP server and the page frame. Each newer tab lives in its own src/workbench-*.mjs.
// Loading the page and every original tab only READ OUTBOUND_DATA_DIR. Exactly two forms write to it, each under a named principal
// and each through the module the command line uses: the listings form (importListingComps in src/market-intel.mjs) and the
// verdict form (recordVerdict in src/improve.mjs). Zero dependencies, zero external CDN/font/script requests, zero send buttons, zero LinkedIn
// automation; no route writes a draft, approves one or touches Gmail. Every message is copied and sent by a human principal.
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO, insideRepo } from './paths.mjs';
import {
  SECTORS, HOLDER_KINDS, CAPITAL_STRUCTURES, loadSourcingCatalog, buildCoverageMatrix, prioritizeSourcingGaps,
  resolveOwnershipChain, renderOwnershipResolution,
} from './sourcing.mjs';
import { buildMorningDesk, screenBasis60s, renderBasisScreen } from './sourcer-desk.mjs';
import { SHADOW_KINDS, buildShadowNetwork } from './shadow-network.mjs';
import {
  VETERAN_SEATS, LINKEDIN_STAGES, loadCreKnowledge, draftLinkedinOutreach, lintVeteranVoice, getObjectionPlaybook,
  renderLinkedinDraft, renderVeteranLint,
} from './cre-veteran.mjs';
import { InputError, MAX_BODY_BYTES, MAX_TEXT_CHARS, DATE_RE, LIENS, validateInput } from './workbench-input.mjs';
import { esc, usd, opts, table, badge, field, num, txt, date, sel, check, resultBox } from './workbench-html.mjs';
import { CSS, CLIENT_JS } from './workbench-client.mjs';
import { MARKET_IMPORT_MAX_BODY_BYTES, buildMarketIntelState, createMarketHandlers, panelMarket } from './workbench-market.mjs';
import { buildEngagementState, createEngagementHandlers, panelEngagement } from './workbench-engagement.mjs';
import { buildImprovementState, createImproveHandlers, panelImprove } from './workbench-improve.mjs';

export { validateInput };
export const WORKBENCH_HOST = '127.0.0.1';
export const WORKBENCH_DEFAULT_PORT = 3847;

// ---- State -------------------------------------------------------------------------------------------------------------------------

function attempt(errors, label, fn, fallback) {
  try {
    return fn();
  } catch (err) {
    errors.push(`${label}: ${err.message}`);
    return fallback;
  }
}

function resolveDataDir(dir, root) {
  if (!dir) return { dir: null, status: 'not_set' };
  if (insideRepo(dir, root)) throw new Error('OUTBOUND_DATA_DIR is inside the repository. Prospect data must live outside it.');
  if (!existsSync(dir)) return { dir: null, status: 'missing' };
  return { dir, status: 'readable' };
}

// The two tabs whose content changes when a form on the page writes. They are rebuilt for every page load, so a reload shows
// the listings just imported and the verdict just recorded. Each carries its own `available` / `reason` instead of throwing.
function buildLiveTabState({ dir, asOfDate, root }) {
  return { marketIntel: buildMarketIntelState({ dir }), improvement: buildImprovementState({ dir, asOfDate, root }) };
}

export function buildWorkbenchState({ dir = null, asOfDate = '2026-12-10', root = REPO } = {}) {
  if (!DATE_RE.test(String(asOfDate))) throw new Error(`asOfDate must be YYYY-MM-DD, got "${asOfDate}".`);
  const data = resolveDataDir(dir, root);
  const errors = [];
  const metros = attempt(errors, 'metros.json', () => JSON.parse(readFileSync(join(root, 'metros.json'), 'utf8')).metros ?? [], []);
  const desk = attempt(errors, 'Morning Desk', () => buildMorningDesk({ dir: data.dir, asOfDate, root }), null);
  const shadow = attempt(errors, 'Shadow Network', () => buildShadowNetwork({ dir: data.dir, metros, asOfDate, root }), null);
  const sourcing = attempt(errors, 'Sourcing catalog', () => loadSourcingCatalog(root), null);
  const coverage = sourcing ? attempt(errors, 'Coverage matrix', () => buildCoverageMatrix({ catalog: sourcing.catalog, metros: sourcing.metros }), null) : null;
  const gaps = sourcing ? attempt(errors, 'Gap roadmap', () => prioritizeSourcingGaps({ catalog: sourcing.catalog, metros: sourcing.metros, countyRegistry: sourcing.countyRegistry }), null) : null;
  const cre = attempt(errors, 'CRE knowledge', () => loadCreKnowledge(root), null);
  return {
    asOfDate,
    dataDir: { status: data.status },
    errors,
    metros: metros.map((m) => ({ cbsa: m.cbsa, label: m.label, state: m.state })),
    sectors: [...SECTORS],
    holderKinds: [...HOLDER_KINDS],
    capitalStructures: [...CAPITAL_STRUCTURES],
    seats: [...VETERAN_SEATS],
    stages: [...LINKEDIN_STAGES],
    shadowKinds: [...SHADOW_KINDS],
    desk,
    shadow,
    coverage,
    gaps,
    objections: cre ? getObjectionPlaybook({ knowledge: cre.knowledge }) : [],
    engagement: buildEngagementState({ dir: data.dir }),
    ...buildLiveTabState({ dir: data.dir, asOfDate, root }),
  };
}

// ---- API handlers (input -> envelope data) ---------------------------------------------------------------------------------------------

// `dir` is the data folder already checked by resolveDataDir (null when none is attached). `now` is injected so a test can fix the clock.
export function createApiHandlers({ asOfDate = '2026-12-10', root = REPO, dir = null, now = () => new Date() } = {}) {
  const cre = loadCreKnowledge(root);
  const base = { knowledge: cre.knowledge, terminology: cre.terminology };
  return {
    screen(body) {
      const input = validateInput('screen', body);
      const result = screenBasis60s({ ...input, asOfDate, metros: cre.metros, root });
      return { result, text: renderBasisScreen(result) };
    },
    ownership(body) {
      const input = validateInput('ownership', body);
      const result = resolveOwnershipChain(input);
      return { result, text: renderOwnershipResolution(result) };
    },
    linkedin(body) {
      const input = validateInput('linkedin', body);
      const result = draftLinkedinOutreach({ ...base, metros: cre.metros, ...input });
      return { result, text: renderLinkedinDraft(result) };
    },
    lint(body) {
      const input = validateInput('lint', body);
      const result = lintVeteranVoice({ ...base, ...input });
      return { result, text: renderVeteranLint(result) };
    },
    ...createMarketHandlers({ dir, asOfDate, metros: cre.metros, now }),
    ...createEngagementHandlers({ dir, asOfDate, root, knowledge: cre.knowledge }),
    ...createImproveHandlers({ dir, root, now }),
  };
}

// Every route the server answers besides the page and /healthz. `writes` names what a route stores in the data folder (null: nothing).
export const WORKBENCH_ROUTES = Object.freeze({
  '/api/screen': { handler: 'screen', maxBodyBytes: MAX_BODY_BYTES, writes: null },
  '/api/ownership': { handler: 'ownership', maxBodyBytes: MAX_BODY_BYTES, writes: null },
  '/api/linkedin': { handler: 'linkedin', maxBodyBytes: MAX_BODY_BYTES, writes: null },
  '/api/lint': { handler: 'lint', maxBodyBytes: MAX_BODY_BYTES, writes: null },
  '/api/market-brief': { handler: 'marketBrief', maxBodyBytes: MAX_BODY_BYTES, writes: null },
  '/api/market-import': { handler: 'marketImport', maxBodyBytes: MARKET_IMPORT_MAX_BODY_BYTES, writes: 'market-evidence/listings.json' },
  '/api/engagement-plan': { handler: 'engagementPlan', maxBodyBytes: MAX_BODY_BYTES, writes: null },
  '/api/improve-verdict': { handler: 'improveVerdict', maxBodyBytes: MAX_BODY_BYTES, writes: 'improve/ledger.jsonl' },
});

// ---- HTTP server ------------------------------------------------------------------------------------------------------------------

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

function sendJson(res, status, payload) {
  send(res, status, JSON.stringify(payload), { 'Content-Type': 'application/json; charset=utf-8' });
}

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
function isLocalHost(hostHeader, port) {
  return [`127.0.0.1:${port}`, `localhost:${port}`].includes(String(hostHeader ?? '').toLowerCase());
}

// A route that writes to the data folder must come from the page itself: a browser sends Origin on its POST, so a request with none
// (another local process) is refused there. Read-only routes keep accepting it.
function originAllowed(origin, port, writes = false) {
  if (!origin) return !writes;
  return [`http://127.0.0.1:${port}`, `http://localhost:${port}`].includes(String(origin).toLowerCase());
}

async function handleApi(req, res, { handler, maxBodyBytes, writes = false }, port) {
  if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Use POST.', data: null });
  if (!originAllowed(req.headers.origin, port, writes)) return sendJson(res, 403, { ok: false, error: 'Cross-origin request refused.', data: null });
  if (!/^application\/json\b/i.test(String(req.headers['content-type'] ?? ''))) {
    return sendJson(res, 415, { ok: false, error: 'Content-Type must be application/json.', data: null });
  }
  try {
    const raw = await readBody(req, maxBodyBytes);
    let body;
    try { body = JSON.parse(raw || '{}'); } catch { throw new InputError('Request body is not valid JSON.'); }
    return sendJson(res, 200, { ok: true, error: null, data: handler(body) });
  } catch (err) {
    // An InputError may carry details the person needs to fix their input (the rows an import refused).
    if (err instanceof InputError) return sendJson(res, 400, { ok: false, error: err.message, data: err.details ?? null });
    // Module-level refusals (unknown metro, unknown seat) are user-correctable input problems too.
    if (err instanceof Error && /^Unknown |must be/.test(err.message)) return sendJson(res, 400, { ok: false, error: err.message, data: null });
    process.stderr.write(`[sourcer-workbench] ${req.url} failed: ${err?.stack ?? err}\n`);
    return sendJson(res, 500, { ok: false, error: 'Internal error; see the terminal running the workbench.', data: null });
  }
}

export function createWorkbenchServer({ dir = null, asOfDate = '2026-12-10', root = REPO, now = () => new Date() } = {}) {
  const state = buildWorkbenchState({ dir, asOfDate, root });
  const dataDir = resolveDataDir(dir, root).dir;
  const api = createApiHandlers({ asOfDate, root, dir: dataDir, now });
  const routes = Object.fromEntries(Object.entries(WORKBENCH_ROUTES).map(([path, r]) => [path, { handler: api[r.handler], maxBodyBytes: r.maxBodyBytes, writes: !!r.writes }]));

  const server = createServer((req, res) => {
    const port = server.address()?.port;
    if (!isLocalHost(req.headers.host, port)) return send(res, 421, 'Misdirected request: the workbench answers only on 127.0.0.1.', { 'Content-Type': 'text/plain; charset=utf-8' });
    const path = String(req.url ?? '/').split('?')[0];
    if (Object.hasOwn(routes, path)) return void handleApi(req, res, routes[path], port);
    if (path === '/' && (req.method === 'GET' || req.method === 'HEAD')) {
      const nonce = randomBytes(16).toString('base64');
      const csp = `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
      const html = req.method === 'HEAD' ? '' : renderWorkbenchHtml({ ...state, ...buildLiveTabState({ dir: dataDir, asOfDate, root }) }, { nonce });
      return send(res, 200, html, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': csp });
    }
    if (path === '/healthz' && req.method === 'GET') return sendJson(res, 200, { ok: true, error: null, data: { asOfDate: state.asOfDate } });
    return sendJson(res, 404, { ok: false, error: 'Not found.', data: null });
  });

  // Whatever the caller passes, the server binds to the loopback address only.
  const listen = server.listen.bind(server);
  server.listen = (port = WORKBENCH_DEFAULT_PORT, ...rest) => {
    const cb = rest.find((x) => typeof x === 'function');
    return cb ? listen(port, WORKBENCH_HOST, cb) : listen(port, WORKBENCH_HOST);
  };
  server.workbenchState = state;
  return server;
}

// ---- HTML (server-rendered; inline CSS and JS carry a per-response nonce; no external requests) ----------------------------------------

const VERDICT_TONE = { PRIORITY_CHASE: 'hot', WORK_NEXT: 'good', WATCH_TIMING: 'neutral', PASS_OUT_OF_BOX: 'bad', TIER_1_CALL_FIRST: 'hot', TIER_2_CULTIVATE: 'good', TIER_3_MONITOR: 'neutral' };
const NO_DATA = 'No leads yet. Point OUTBOUND_DATA_DIR at your private data folder (outside this repository) and restart the workbench.';

function leadRows(items) {
  return items.map((l) => `<tr>
    <td><strong>${esc(l.label)}</strong><div class="muted">${esc(l.sourceKind)}</div></td>
    <td>${esc(l.sector)}</td><td>${esc(l.metro?.label)}</td>
    <td>${badge(l.screen.verdict, VERDICT_TONE[l.screen.verdict])} <span class="muted">${esc(l.screen.screenScore)}/100</span></td>
    <td>${esc(l.ownership.capitalStructure)}<div class="muted">${esc(l.ownership.verificationStatus)}</div></td>
    <td>${badge(l.timing.urgency, l.timing.urgency === 'urgent' ? 'hot' : l.timing.urgency === 'high' ? 'good' : 'neutral')}<div class="muted">${esc(l.timing.triggers[0] ?? '')}</div></td>
    <td>${esc(l.recommendedOutreach.seat)}</td></tr>`);
}

function panelDesk(state) {
  const d = state.desk;
  if (!d) return '<p class="empty">The Morning Desk could not be built; see the errors above.</p>';
  const cal = d.calendar;
  const windowBadge = cal.bankQuarterEndWindowActive
    ? badge(`Bank quarter-end window OPEN — ${cal.daysToQuarterEnd} days to ${cal.nextQuarterEnd}`, 'hot')
    : badge(`Quarter-end ${cal.nextQuarterEnd} in ${cal.daysToQuarterEnd} days — window closed`, 'neutral');
  const counts = Object.entries(d.counts).map(([k, v]) => `<div class="stat"><span class="n">${esc(v)}</span><span>${esc(k.replace(/([A-Z])/g, ' $1').toLowerCase())}</span></div>`).join('');
  const heads = ['Lead', 'Sector', 'Metro', 'Screen', 'Who owns it', 'Timing', 'Seat'];
  return `<div class="row">${windowBadge}</div><div class="stats">${counts}</div>
    <h3>Act Today</h3>${table(heads, leadRows(d.buckets.actToday), d.counts.totalLeads ? 'Nothing to act on today.' : NO_DATA)}
    <h3>Ownership Detective Queue</h3>${table(heads, leadRows(d.buckets.ownershipDetectiveQueue), 'Every in-box lead has a verified holder chain.')}
    <h3>Watchlist</h3>${table(heads, leadRows(d.buckets.watchlist), 'Watchlist is empty.')}`;
}

function panelShadow(state) {
  const s = state.shadow;
  if (!s) return '<p class="empty">The Shadow Network could not be built; see the errors above.</p>';
  const rows = s.firms.map((f) => `<tr data-kind="${esc(f.kind)}" data-priority="${esc(f.priority)}" data-text="${esc(`${f.firmName} ${f.metros.join(' ')} ${f.lendersSeen.join(' ')}`.toLowerCase())}">
    <td><strong>${esc(f.firmName)}</strong><div class="muted">${esc(f.kindLabel)}</div></td>
    <td>${badge(f.priority, VERDICT_TONE[f.priority])} <span class="muted">${esc(f.score)}</span></td>
    <td>${esc(f.metros.join(', ') || '—')}</td><td>${esc(f.sectors.join(', ') || '—')}</td>
    <td>${esc(f.lendersSeen.join(', ') || '—')}</td><td>${esc(f.observationsCount)} / ${usd(f.totalBalance)}</td>
    <td><span class="muted">seat: ${esc(f.veteranSeat)}</span><div>${esc(f.veteranAngle)}</div></td></tr>`);
  return `<div class="filters">
      <input id="shadow-q" type="search" placeholder="Filter firm, metro or lender" aria-label="Filter shadow network">
      <select id="shadow-kind" aria-label="Kind">${opts(state.shadowKinds, null, 'All kinds')}</select>
      <select id="shadow-priority" aria-label="Priority">${opts(['TIER_1_CALL_FIRST', 'TIER_2_CULTIVATE', 'TIER_3_MONITOR'], null, 'All tiers')}</select>
    </div>
    ${table(['Firm', 'Rank', 'Metros', 'Sectors', 'Lenders linked', 'Obs / $ seen', 'Veteran outreach angle'], rows, 'No attorneys, receivers, brokers, advisors or servicers observed yet. They come from county notices, CMBS filings and sales records in OUTBOUND_DATA_DIR.')}`;
}

function panelScreen(state) {
  const metros = state.metros.map((m) => m.label);
  return `<form class="grid" data-api="/api/screen" data-out="screen-out" data-verdict="verdict">
    ${field('Sector', sel('sector', state.sectors, 'hospitality'))}${field('Metro', sel('metro', metros, metros[0]))}
    ${field('Balance / UPB ($)', num('balance', '9000000'))}${field('Size (keys / units / sqft)', num('size', '110'))}
    ${field('NOI T-12 ($)', num('noi', '1200000'))}${field('Occupancy (0–1)', num('occupancy', '0.71'))}
    ${field('PIP / capex ($)', num('pipOrCapex'))}${field('Lien', sel('lien', LIENS, 'first'))}
    ${field('Capital structure', sel('capitalStructure', state.capitalStructures, null, '(unknown)'))}${field('Holder kind', sel('holderKind', state.holderKinds, 'bank'))}
    ${field('Maturity date', date('maturityDate'))}${field('Foreclosure sale date', date('foreclosureSaleDate'))}
    ${field('Payment status', txt('paymentStatus', 'nonperforming'))}
    <div class="actions"><button type="submit">Screen in 60 seconds</button></div></form>${resultBox('screen-out')}`;
}

function panelOwnership(state) {
  return `<form class="grid" data-api="/api/ownership" data-out="own-out" data-verdict="verificationStatus">
    ${field('Asset id', txt('assetId', 'inv-asset-01'))}${field('Holder kind', sel('holderKind', state.holderKinds, 'bank'))}
    ${field('Title entity (vesting)', txt('titleEntity'))}${field('Title evidence', txt('titleEvidence', 'vesting deed / O&E'))}
    ${field('Recorded lender (DOT beneficiary)', txt('recordedLender'))}${field('Current holder', txt('currentHolder'))}
    ${field('Merged into (successor bank)', txt('mergedInto'))}${field('FDIC cert', txt('fdicCert'))}
    ${field('CMBS trust CIK', txt('cmbsTrustCik'))}${field('Special servicer', txt('specialServicer'))}${field('As of', date('asOf'))}
    <fieldset class="checks">${check('foreclosedToLender', 'Foreclosed to lender (OREO/REO)')}${check('sba504FirstLien', 'SBA 504 first lien')}${check('fdicReceivership', 'FDIC receivership')}
    ${check('hasPayoffOrNoteEndorsement', 'Payoff / note endorsement in hand')}${check('hasAssignmentChainVerified', 'Assignment chain verified')}${check('hasTitleUpdate', 'Current title update')}</fieldset>
    <div class="actions"><button type="submit">Resolve who owns what</button></div></form>${resultBox('own-out')}`;
}

function panelLinkedin(state) {
  const metros = state.metros.map((m) => m.label);
  const objections = state.objections.map((o) => `<details data-text="${esc(`${o.id} ${o.question} ${o.whatTheyAreTesting} ${o.veteranResponse}`.toLowerCase())}">
    <summary>${esc(o.question)}</summary><p><strong>Testing:</strong> ${esc(o.whatTheyAreTesting)}</p><p><strong>Veteran response:</strong> ${esc(o.veteranResponse)}</p>
    <p class="muted"><strong>Never say:</strong> ${esc((o.neverSay ?? []).join(' | '))}</p></details>`).join('');
  return `<p class="notice">Drafts only. Nothing here sends or automates LinkedIn: copy the text and send it yourself from your own profile, after checking the suppression list.</p>
    <div class="two">
    <section><h3>Veteran Drafter</h3><form class="grid" data-api="/api/linkedin" data-out="li-out" data-verdict="lint.verdict" data-draft="li-draft">
      ${field('Seat', sel('seat', state.seats, 'special_assets'))}${field('Stage', sel('stage', state.stages, 'connect'))}
      ${field('Metro', sel('metro', metros, metros[0]))}${field('Sector', sel('sector', [...state.sectors, 'all'], 'all'))}
      ${field('First name', txt('targetFirstName', '[First Name]'))}${field('Specialty', txt('specialty'))}
      <div class="actions"><button type="submit">Draft</button></div></form>
      <textarea id="li-draft" readonly rows="6" aria-label="Draft text to copy"></textarea>
      <div class="actions"><button type="button" class="secondary" data-copy="li-draft">Copy draft (you send it)</button></div>${resultBox('li-out')}</section>
    <section><h3>Tourist Detector</h3><form data-api="/api/lint" data-out="lint-out" data-verdict="verdict">
      <label><span>Text to check</span><textarea name="text" rows="6" maxlength="${MAX_TEXT_CHARS}" required></textarea></label>
      <div class="grid">${field('Seat', sel('seat', state.seats, 'broker'))}${field('Stage', sel('stage', state.stages, 'dm'))}</div>
      <div class="actions"><button type="submit">Check voice</button></div></form>${resultBox('lint-out')}</section></div>
    <h3>Objection Playbook</h3><input id="obj-q" type="search" placeholder="Search objections (UPB, proof of funds, borrower…)" aria-label="Search objections">
    <div id="obj-list">${objections || '<p class="empty">No objection playbook loaded.</p>'}</div>`;
}

function panelCoverage(state) {
  const c = state.coverage;
  const g = state.gaps;
  if (!c || !g) return '<p class="empty">Coverage could not be built; see the errors above.</p>';
  const rows = c.rows.map((r) => `<tr><th scope="row">${esc(r.metro)} <span class="muted">${esc(r.sector)}</span></th>${c.domains.map((d) => {
    const cellData = r.domains[d.id];
    return cellData ? `<td class="st ${esc(cellData.status)}" title="${esc(cellData.bestSources.map((s) => s.id).join(', '))}">${esc(cellData.status.replace(/_/g, ' '))}</td>` : '<td class="st na">—</td>';
  }).join('')}</tr>`);
  const groups = ['P0', 'P1', 'P2'].map((p) => {
    const items = g.gaps.filter((x) => x.priority.startsWith(p));
    return `<h3>${p} (${items.length})</h3>${items.length ? `<ol class="gaps">${items.map((x) => `<li><strong>${esc(x.title)}</strong> ${badge(x.priority, p === 'P0' ? 'hot' : p === 'P1' ? 'good' : 'neutral')}
      <div class="muted">${esc(x.metrosAffected.join(', '))} · ${esc(x.sectors.join(', '))} · effort ${esc(x.effort)} · cost ${esc(x.cost)}</div>
      <div>${esc(x.action)}</div>${x.command ? `<code>${esc(x.command)}</code>` : ''}</li>`).join('')}</ol>` : '<p class="empty">None.</p>'}`;
  }).join('');
  const summary = Object.entries(c.summaryCounts).map(([k, v]) => `<div class="stat"><span class="n">${esc(v)}</span><span>${esc(k.replace(/_/g, ' '))}</span></div>`).join('');
  return `<div class="stats">${summary}</div>
    ${table(['Metro × sector', ...c.domains.map((d) => d.label)], rows, 'No coverage rows.')}
    <p class="muted">County foreclosure coverage: ${esc(g.countyCoverage.enabled)} of ${esc(g.countyCoverage.tracked)} tracked counties enabled.</p>${groups}`;
}

const TABS = [
  ['desk', 'Morning Desk', panelDesk], ['shadow', 'Shadow Network', panelShadow], ['screen', '60-Sec Basis Screener', panelScreen],
  ['owner', 'Who Owns What', panelOwnership], ['linkedin', 'LinkedIn Drafter & Tourist Detector', panelLinkedin], ['coverage', 'Sourcing Coverage & Gaps', panelCoverage],
  ['market', 'Market Intel', panelMarket], ['engage', 'Engagement Plan', panelEngagement], ['improve', 'Improvement', panelImprove],
];

const DATA_NOTES = Object.freeze({
  readable: 'OUTBOUND_DATA_DIR: attached (read-only, except the listing import and verdict forms)',
  missing: 'OUTBOUND_DATA_DIR: folder not found',
  not_set: 'OUTBOUND_DATA_DIR: not set (reference data only)',
});

export function renderWorkbenchHtml(state, { nonce = '' } = {}) {
  const n = nonce ? ` nonce="${esc(nonce)}"` : '';
  const dataNote = DATA_NOTES[state.dataDir?.status] ?? 'OUTBOUND_DATA_DIR: unknown';
  const errors = state.errors?.length ? `<div class="notice errors">${state.errors.map((e) => `<div>${esc(e)}</div>`).join('')}</div>` : '';
  const nav = TABS.map(([id, label]) => `<button type="button" role="tab" id="tab-${id}" data-tab="${id}" aria-controls="panel-${id}" aria-selected="false">${esc(label)}</button>`).join('');
  const panels = TABS.map(([id, label, render]) => `<section role="tabpanel" id="panel-${id}" aria-labelledby="tab-${id}" hidden><h2 class="muted">${esc(label)}</h2>${render(state)}</section>`).join('\n');
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer"><title>Sourcer Workbench</title><style${n}>${CSS}</style></head>
<body><header><h1>Valley Capital Partners — Sourcer &amp; Veteran Outreach Workbench</h1>
<span class="muted">As of ${esc(state.asOfDate)} · ${esc(dataNote)} · local only (127.0.0.1) · nothing here sends</span></header>
<nav role="tablist" aria-label="Workbench sections">${nav}</nav>
<main>${errors}
${panels}
</main><script${n}>${CLIENT_JS}</script></body></html>`;
}
