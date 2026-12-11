// Track 1 Sourcing — Local Interactive Sourcer & Veteran Outreach Workbench (docs/sourcing-and-analysis.md).
// A single-user dashboard served by node:http on 127.0.0.1 only:
//   Morning Desk | Shadow Network | 60-Sec Basis Screener | Who Owns What Resolver | LinkedIn Veteran Drafter & Tourist Detector | Sourcing Coverage & Gaps
//
// Read-only on OUTBOUND_DATA_DIR. Zero dependencies, zero external CDN/font/script requests, zero send buttons, zero LinkedIn automation:
// every draft is copied and sent by a human principal from their own account.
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

export const WORKBENCH_HOST = '127.0.0.1';
export const WORKBENCH_DEFAULT_PORT = 3847;
const MAX_BODY_BYTES = 64 * 1024;
const MAX_TEXT_CHARS = 5000;
const MAX_NAME_CHARS = 200;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// ---- State (read-only) ------------------------------------------------------------------------------------------------------------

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
  };
}

// ---- Input validation --------------------------------------------------------------------------------------------------------------

class InputError extends Error {}

const SPECS = Object.freeze({
  screen: {
    sector: { type: 'enum', values: SECTORS, required: true },
    metro: { type: 'string', required: true },
    balance: { type: 'number' }, size: { type: 'number' }, noi: { type: 'number' }, occupancy: { type: 'number' }, pipOrCapex: { type: 'number' },
    lien: { type: 'enum', values: ['first', 'second', 'mezzanine'] },
    capitalStructure: { type: 'enum', values: CAPITAL_STRUCTURES },
    maturityDate: { type: 'date' }, foreclosureSaleDate: { type: 'date' },
    paymentStatus: { type: 'string' },
    holderKind: { type: 'enum', values: HOLDER_KINDS },
  },
  ownership: {
    assetId: { type: 'string' }, titleEntity: { type: 'string' }, titleEvidence: { type: 'string' }, recordedLender: { type: 'string' },
    currentHolder: { type: 'string' }, holderKind: { type: 'enum', values: HOLDER_KINDS }, fdicCert: { type: 'string' }, mergedInto: { type: 'string' },
    cmbsTrustCik: { type: 'string' }, specialServicer: { type: 'string' }, asOf: { type: 'date' },
    foreclosedToLender: { type: 'boolean' }, sba504FirstLien: { type: 'boolean' }, fdicReceivership: { type: 'boolean' },
    hasPayoffOrNoteEndorsement: { type: 'boolean' }, hasAssignmentChainVerified: { type: 'boolean' }, hasTitleUpdate: { type: 'boolean' },
  },
  linkedin: {
    seat: { type: 'enum', values: VETERAN_SEATS, required: true },
    stage: { type: 'enum', values: LINKEDIN_STAGES },
    metro: { type: 'string', required: true },
    sector: { type: 'enum', values: [...SECTORS, 'all'] },
    targetFirstName: { type: 'string' },
    specialty: { type: 'string' },
  },
  lint: {
    text: { type: 'text', required: true },
    seat: { type: 'enum', values: VETERAN_SEATS },
    stage: { type: 'enum', values: LINKEDIN_STAGES },
  },
});

function checkField(name, rule, v) {
  if (rule.type === 'number') {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new InputError(`${name} must be a non-negative number.`);
    return v;
  }
  if (rule.type === 'boolean') {
    if (typeof v !== 'boolean') throw new InputError(`${name} must be true or false.`);
    return v;
  }
  if (typeof v !== 'string') throw new InputError(`${name} must be a string.`);
  const s = v.trim();
  const max = rule.type === 'text' ? MAX_TEXT_CHARS : MAX_NAME_CHARS;
  if (s.length > max) throw new InputError(`${name} is longer than ${max} characters.`);
  if (rule.type === 'enum' && !rule.values.includes(s)) throw new InputError(`${name} must be one of: ${rule.values.join(', ')}.`);
  if (rule.type === 'date' && !DATE_RE.test(s)) throw new InputError(`${name} must be YYYY-MM-DD.`);
  return s;
}

export function validateInput(kind, body) {
  const spec = SPECS[kind];
  if (!spec) throw new InputError(`Unknown request kind "${kind}".`);
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new InputError('Request body must be a JSON object.');
  const out = {};
  for (const [name, rule] of Object.entries(spec)) {
    const v = body[name];
    const empty = v === undefined || v === null || (typeof v === 'string' && !v.trim());
    if (empty) {
      if (rule.required) throw new InputError(`${name} is required.`);
      continue;
    }
    out[name] = checkField(name, rule, v);
  }
  return out;
}

// ---- API handlers (pure: input -> envelope data) -----------------------------------------------------------------------------------

export function createApiHandlers({ asOfDate = '2026-12-10', root = REPO } = {}) {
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
  };
}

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

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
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

function originAllowed(origin, port) {
  if (!origin) return true;
  return [`http://127.0.0.1:${port}`, `http://localhost:${port}`].includes(String(origin).toLowerCase());
}

async function handleApi(req, res, handler, port) {
  if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'Use POST.', data: null });
  if (!originAllowed(req.headers.origin, port)) return sendJson(res, 403, { ok: false, error: 'Cross-origin request refused.', data: null });
  if (!/^application\/json\b/i.test(String(req.headers['content-type'] ?? ''))) {
    return sendJson(res, 415, { ok: false, error: 'Content-Type must be application/json.', data: null });
  }
  try {
    const raw = await readBody(req);
    let body;
    try { body = JSON.parse(raw || '{}'); } catch { throw new InputError('Request body is not valid JSON.'); }
    return sendJson(res, 200, { ok: true, error: null, data: handler(body) });
  } catch (err) {
    if (err instanceof InputError) return sendJson(res, 400, { ok: false, error: err.message, data: null });
    // Module-level refusals (unknown metro, unknown seat) are user-correctable input problems too.
    if (err instanceof Error && /^Unknown |must be/.test(err.message)) return sendJson(res, 400, { ok: false, error: err.message, data: null });
    process.stderr.write(`[sourcer-workbench] ${req.url} failed: ${err?.stack ?? err}\n`);
    return sendJson(res, 500, { ok: false, error: 'Internal error; see the terminal running the workbench.', data: null });
  }
}

export function createWorkbenchServer({ dir = null, asOfDate = '2026-12-10', root = REPO } = {}) {
  const state = buildWorkbenchState({ dir, asOfDate, root });
  const api = createApiHandlers({ asOfDate, root });
  const routes = { '/api/screen': api.screen, '/api/ownership': api.ownership, '/api/linkedin': api.linkedin, '/api/lint': api.lint };

  const server = createServer((req, res) => {
    const port = server.address()?.port;
    if (!isLocalHost(req.headers.host, port)) return send(res, 421, 'Misdirected request: the workbench answers only on 127.0.0.1.', { 'Content-Type': 'text/plain; charset=utf-8' });
    const path = String(req.url ?? '/').split('?')[0];
    if (routes[path]) return void handleApi(req, res, routes[path], port);
    if (path === '/' && (req.method === 'GET' || req.method === 'HEAD')) {
      const nonce = randomBytes(16).toString('base64');
      const csp = `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
      return send(res, 200, req.method === 'HEAD' ? '' : renderWorkbenchHtml(state, { nonce }), { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': csp });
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

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const usd = (n) => (typeof n === 'number' && Number.isFinite(n) ? `$${Math.round(n).toLocaleString('en-US')}` : '—');
const opts = (values, selected = null, blank = null) => [
  ...(blank !== null ? [`<option value="">${esc(blank)}</option>`] : []),
  ...values.map((v) => `<option value="${esc(v)}"${v === selected ? ' selected' : ''}>${esc(v)}</option>`),
].join('');
const table = (headers, rows, empty) => (rows.length
  ? `<div class="scroll"><table><thead><tr>${headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`
  : `<p class="empty">${esc(empty)}</p>`);
const badge = (text, tone = 'neutral') => `<span class="badge ${esc(tone)}">${esc(text)}</span>`;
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

const field = (label, control) => `<label><span>${esc(label)}</span>${control}</label>`;
const num = (name, ph = '') => `<input name="${name}" type="number" step="any" min="0" data-type="number" placeholder="${esc(ph)}">`;
const txt = (name, ph = '') => `<input name="${name}" type="text" maxlength="${MAX_NAME_CHARS}" placeholder="${esc(ph)}">`;
const date = (name) => `<input name="${name}" type="date">`;
const sel = (name, values, selected = null, blank = null) => `<select name="${name}">${opts(values, selected, blank)}</select>`;
const check = (name, label) => `<label class="check"><input name="${name}" type="checkbox" data-type="boolean"> ${esc(label)}</label>`;
const resultBox = (id) => `<div class="result" id="${id}" aria-live="polite"></div>`;

function panelScreen(state) {
  const metros = state.metros.map((m) => m.label);
  return `<form class="grid" data-api="/api/screen" data-out="screen-out" data-verdict="verdict">
    ${field('Sector', sel('sector', state.sectors, 'hospitality'))}${field('Metro', sel('metro', metros, metros[0]))}
    ${field('Balance / UPB ($)', num('balance', '9000000'))}${field('Size (keys / units / sqft)', num('size', '110'))}
    ${field('NOI T-12 ($)', num('noi', '1200000'))}${field('Occupancy (0–1)', num('occupancy', '0.71'))}
    ${field('PIP / capex ($)', num('pipOrCapex'))}${field('Lien', sel('lien', ['first', 'second', 'mezzanine'], 'first'))}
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
];

const CSS = `
:root{--bg:#f7f7f5;--panel:#fff;--ink:#1c1d1f;--muted:#62666d;--line:#e2e2de;--accent:#1d5fd0;--hot:#b4261d;--good:#1d7a46;--chip:#eef0f3;
--live:#d9f2e3;--ready:#e3ecfb;--pilot:#efe7fb;--manual:#fbf3dc;--seller:#fde9dc;--paid:#f6e0e0;--gap:#f3d6d6}
@media (prefers-color-scheme:dark){:root{--bg:#121417;--panel:#1a1d21;--ink:#e8e9eb;--muted:#9aa0a8;--line:#2c3037;--accent:#7aa7ff;--hot:#ff7b72;--good:#56d38a;--chip:#252a31;
--live:#173a27;--ready:#1b2b45;--pilot:#2b2140;--manual:#3a3218;--seller:#3d2618;--paid:#3a1d1d;--gap:#4a1e1e}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
header{padding:16px 20px;border-bottom:1px solid var(--line);background:var(--panel);display:flex;flex-wrap:wrap;gap:8px 16px;align-items:baseline}
header h1{font-size:17px;margin:0}header .muted{font-size:12px}
nav{display:flex;gap:4px;overflow-x:auto;padding:8px 16px;border-bottom:1px solid var(--line);background:var(--panel)}
nav button{border:0;background:none;color:var(--muted);padding:8px 12px;border-radius:6px;font:inherit;cursor:pointer;white-space:nowrap}
nav button[aria-selected=true]{background:var(--chip);color:var(--ink);font-weight:600}
main{padding:16px 20px;max-width:1400px;margin:0 auto}section[role=tabpanel][hidden]{display:none}
h3{font-size:14px;margin:20px 0 8px}.muted{color:var(--muted);font-size:12px}.empty{color:var(--muted);padding:12px;border:1px dashed var(--line);border-radius:8px}
.notice{padding:10px 12px;border-left:3px solid var(--accent);background:var(--panel);border-radius:4px}.errors{color:var(--hot)}
.badge{display:inline-block;padding:2px 8px;border-radius:999px;background:var(--chip);font-size:11px;font-weight:600;letter-spacing:.02em}
.badge.hot{color:var(--hot)}.badge.good{color:var(--good)}.badge.bad{color:var(--muted);text-decoration:line-through}
.stats{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0}.stat{background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:8px 12px;min-width:110px}
.stat .n{display:block;font-size:20px;font-weight:700}.row{margin:4px 0}
.scroll{overflow-x:auto;border:1px solid var(--line);border-radius:8px;background:var(--panel)}
table{border-collapse:collapse;width:100%}th,td{padding:8px 10px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
thead th{font-size:12px;color:var(--muted);font-weight:600;position:sticky;top:0;background:var(--panel)}
td.st{font-size:11px;white-space:nowrap}.st.automated_live{background:var(--live)}.st.ready_to_enable{background:var(--ready)}.st.offline_pilot{background:var(--pilot)}
.st.manual_free{background:var(--manual)}.st.seller_only{background:var(--seller)}.st.paid_only{background:var(--paid)}.st.gap{background:var(--gap)}.st.na{color:var(--muted)}
.filters{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:10px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:10px}.two{display:grid;grid-template-columns:repeat(auto-fit,minmax(340px,1fr));gap:20px}
label span{display:block;font-size:12px;color:var(--muted);margin-bottom:3px}label.check{display:flex;gap:6px;align-items:center;font-size:13px}
fieldset.checks{grid-column:1/-1;border:1px solid var(--line);border-radius:8px;display:flex;flex-wrap:wrap;gap:8px 18px}
input,select,textarea{width:100%;padding:7px 9px;border:1px solid var(--line);border-radius:6px;background:var(--panel);color:var(--ink);font:inherit}
input[type=checkbox]{width:auto}textarea{resize:vertical;margin-top:8px}
.actions{grid-column:1/-1;margin-top:6px}button[type=submit],button.secondary{padding:8px 14px;border-radius:6px;border:1px solid var(--accent);background:var(--accent);color:#fff;font:inherit;font-weight:600;cursor:pointer}
button.secondary{background:none;color:var(--accent)}.result{margin-top:12px}.result pre{white-space:pre-wrap;background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:12px;font:12px/1.5 ui-monospace,Menlo,monospace}
details{background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:8px 12px;margin:6px 0}summary{cursor:pointer;font-weight:600}
ol.gaps li{margin:8px 0}code{font:12px ui-monospace,Menlo,monospace;background:var(--chip);padding:2px 6px;border-radius:4px;display:inline-block;margin-top:4px}
@media (max-width:640px){main,header{padding:12px 16px}nav{padding:8px}}`;

const CLIENT_JS = `(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const tabs = $$('nav [role=tab]');
  const show = (id) => {
    for (const t of tabs) { const on = t.dataset.tab === id; t.setAttribute('aria-selected', String(on)); $('#panel-' + t.dataset.tab).hidden = !on; }
    try { history.replaceState(null, '', '#' + id); } catch (e) { /* history unavailable; the tab still switches */ }
  };
  for (const t of tabs) t.addEventListener('click', () => show(t.dataset.tab));
  const start = location.hash.slice(1);
  show(tabs.some((t) => t.dataset.tab === start) ? start : 'desk');

  const filterShadow = () => {
    const q = ($('#shadow-q')?.value || '').toLowerCase(); const k = $('#shadow-kind')?.value || ''; const p = $('#shadow-priority')?.value || '';
    for (const r of $$('#panel-shadow tbody tr')) r.hidden = !((!q || r.dataset.text.includes(q)) && (!k || r.dataset.kind === k) && (!p || r.dataset.priority === p));
  };
  for (const id of ['#shadow-q', '#shadow-kind', '#shadow-priority']) $(id)?.addEventListener('input', filterShadow);
  $('#obj-q')?.addEventListener('input', (e) => { const q = e.target.value.toLowerCase(); for (const d of $$('#obj-list details')) d.hidden = q && !d.dataset.text.includes(q); });

  const pick = (obj, path) => path.split('.').reduce((o, k) => (o == null ? o : o[k]), obj);
  const collect = (form) => {
    const body = {};
    for (const el of form.elements) {
      if (!el.name) continue;
      if (el.dataset.type === 'boolean') { body[el.name] = el.checked; continue; }
      if (el.value === '') continue;
      body[el.name] = el.dataset.type === 'number' ? Number(el.value) : el.value;
    }
    return body;
  };
  const render = (box, verdict, text, isError) => {
    box.textContent = '';
    if (verdict) { const b = document.createElement('span'); b.className = 'badge ' + (isError ? 'hot' : 'good'); b.textContent = verdict; box.appendChild(b); }
    const pre = document.createElement('pre'); pre.textContent = text; box.appendChild(pre);
  };
  for (const form of $$('form[data-api]')) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const box = document.getElementById(form.dataset.out);
      render(box, '', 'Working…', false);
      try {
        const res = await fetch(form.dataset.api, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(collect(form)) });
        const env = await res.json();
        if (!env.ok) { render(box, 'ERROR', env.error || 'Request failed.', true); return; }
        render(box, String(pick(env.data.result, form.dataset.verdict) ?? ''), env.data.text, false);
        if (form.dataset.draft) document.getElementById(form.dataset.draft).value = env.data.result.draftText;
      } catch (err) { render(box, 'ERROR', 'Could not reach the local workbench: ' + err.message, true); }
    });
  }
  for (const btn of $$('[data-copy]')) {
    btn.addEventListener('click', async () => {
      const ta = document.getElementById(btn.dataset.copy);
      try { await navigator.clipboard.writeText(ta.value); btn.textContent = 'Copied — now send it yourself'; }
      catch (e) { ta.select(); btn.textContent = 'Press Cmd/Ctrl+C to copy'; }
    });
  }
})();`;

export function renderWorkbenchHtml(state, { nonce = '' } = {}) {
  const n = nonce ? ` nonce="${esc(nonce)}"` : '';
  const dataNote = { readable: 'OUTBOUND_DATA_DIR: read-only', missing: 'OUTBOUND_DATA_DIR: folder not found', not_set: 'OUTBOUND_DATA_DIR: not set (reference data only)' }[state.dataDir?.status] ?? 'OUTBOUND_DATA_DIR: unknown';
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
