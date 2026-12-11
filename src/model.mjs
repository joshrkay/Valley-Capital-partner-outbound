// The only file that talks to the Anthropic API, through the official SDK. Everything else takes a `client`, so tests pass a fake.
// Self-contained on purpose (the website repository's news desk has a similar file).

export async function makeClient({ timeout = 180000 } = {}) {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is not set. Export it to run the model stages, or use --dry-run to see the request without sending it.');
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  return new Anthropic({ maxRetries: 3, timeout });
}

// Untrusted data goes into a prompt as JSON with "<" escaped, so it cannot close the tag that wraps it.
export const neutralize = (value) => JSON.stringify(value).replace(/</g, '\\u003c');

export function estimateCost(usage, price) {
  if (!price || !usage) return null;
  const input = (usage.input_tokens ?? 0) + 1.25 * (usage.cache_creation_input_tokens ?? 0) + 0.1 * (usage.cache_read_input_tokens ?? 0);
  return (input * price.in + (usage.output_tokens ?? 0) * price.out) / 1e6;
}

export const addUsage = (a, b) => {
  const out = { ...a };
  for (const k of ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens']) out[k] = (a?.[k] ?? 0) + (b?.[k] ?? 0);
  return out;
};

const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

// Claude Haiku has no server-side refusal fallback (a fallback list returns a 400), so fallbacks are sent only for other models.
const isHaiku = (model) => /^claude-haiku/.test(String(model ?? ''));
const useFallbacks = (cfg) => Boolean(cfg.fallbacks) && !isHaiku(cfg.model);

function request(client, params, cfg) {
  return useFallbacks(cfg)
    ? client.beta.messages.create({ ...params, betas: [FALLBACK_BETA], fallbacks: cfg.fallbacks })
    : client.messages.create(params);
}

// The web tools with dynamic filtering (_20260209) run on the Opus, Sonnet and Fable models; Haiku takes the basic versions.
export const webToolTypes = (model) => isHaiku(model)
  ? { search: 'web_search_20250305', fetch: 'web_fetch_20250910' }
  : { search: 'web_search_20260209', fetch: 'web_fetch_20260209' };

// One structured request with no tools. Never throws: returns { ok: false, reason } for an API error, a refusal, a cut-off reply, or bad JSON.
// A principal's active brief for the agent this job belongs to (src/agent-brief.mjs) goes beneath the fixed instructions, never
// in place of them. With no brief, the instructions are sent exactly as written.
export const withGuidanceText = (system, cfg) => (typeof cfg?.guidance === 'string' && cfg.guidance ? `${system}\n\n${cfg.guidance}` : system);

export async function callJson({ client, cfg, system, messages, schema }) {
  const params = {
    model: cfg.model,
    max_tokens: cfg.maxTokens,
    system: [{ type: 'text', text: withGuidanceText(system, cfg), cache_control: { type: 'ephemeral' } }],
    messages,
    output_config: { effort: cfg.effort, format: { type: 'json_schema', schema } },
  };
  let res;
  try { res = await request(client, params, cfg); }
  catch (e) { return { ok: false, reason: 'api_error', detail: `${e?.status ?? ''} ${String(e?.message ?? e).slice(0, 200)}`.trim() }; }
  const usage = res?.usage ?? {};
  if (res?.stop_reason === 'refusal') return { ok: false, reason: 'refusal', detail: res.stop_details?.category ?? '', usage };
  if (res?.stop_reason === 'max_tokens') return { ok: false, reason: 'max_tokens', usage };
  const text = (res?.content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  try { return { ok: true, data: JSON.parse(text), text, usage, model: res.model ?? cfg.model }; }
  catch { return { ok: false, reason: 'invalid_json', usage }; }
}

// ---- The source ledger ------------------------------------------------------------------------------------------------------------
// Everything the research agent actually retrieved: the queries it ran, the URLs it was given, and the text it could read.
// Claims are checked against this, never against the model's say-so. The block shapes are read defensively because the exact
// layout of server-tool results was not available to check offline: anything not recognized is simply not trusted.

export const canonUrl = (u) => {
  try {
    const x = new URL(String(u).trim());
    return `${x.hostname.toLowerCase().replace(/^www\./, '')}${x.pathname.replace(/\/+$/, '')}${x.search}`.toLowerCase();
  } catch { return String(u ?? '').trim().toLowerCase(); }
};

export function newLedger() { return { queries: [], fetches: [], sources: new Map(), pool: [], errors: [], searchRequests: 0, searchFailures: 0, blocked: [], maxPromptTokens: 0 }; }

function addSource(ledger, url, patch = {}) {
  const k = canonUrl(url);
  const s = ledger.sources.get(k) ?? { url, title: '', retrievedAt: '', pageAge: '', texts: [] };
  if (patch.title && !s.title) s.title = String(patch.title);
  if (patch.retrievedAt && !s.retrievedAt) s.retrievedAt = String(patch.retrievedAt);
  if (patch.pageAge && !s.pageAge) s.pageAge = String(patch.pageAge);
  ledger.sources.set(k, s);
  return s;
}

const TEXT_KEYS = new Set(['data', 'text', 'stdout', 'content', 'cited_text', 'snippet']);

function walk(node, url, ledger) {
  if (Array.isArray(node)) { node.forEach((n) => walk(n, url, ledger)); return; }
  if (!node || typeof node !== 'object') return;
  if (node.error_code) ledger.errors.push(String(node.error_code));
  if (node.type === 'base64') return;                                    // binary documents are not text we can quote
  let here = url;
  if (typeof node.url === 'string') here = addSource(ledger, node.url, { title: node.title, retrievedAt: node.retrieved_at, pageAge: node.page_age }).url;
  for (const [k, v] of Object.entries(node)) {
    if (k === 'url' || k === 'encrypted_content' || k === 'encrypted_index') continue;
    if (typeof v === 'string' && TEXT_KEYS.has(k)) {
      if (here) addSource(ledger, here).texts.push(v); else ledger.pool.push(v);
    } else if (v && typeof v === 'object') walk(v, here, ledger);
  }
}

export function absorb(ledger, content) {
  for (const b of content ?? []) {
    if (b?.type === 'server_tool_use') {
      const input = b.input ?? {};
      if (b.name === 'web_search' && input.query) ledger.queries.push(String(input.query));
      if (b.name === 'web_fetch' && input.url) ledger.fetches.push(String(input.url));
    } else if (typeof b?.type === 'string' && b.type.endsWith('_tool_result')) {
      walk(b.content ?? b, null, ledger);
    } else if (b?.type === 'text' && Array.isArray(b.citations)) {
      for (const c of b.citations) if (c?.url) { const s = addSource(ledger, c.url, { title: c.title }); if (c.cited_text) s.texts.push(c.cited_text); }
    }
  }
}

export const normText = (s) => String(s ?? '').toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/&amp;/g, '&').replace(/[^a-z0-9$%]+/g, ' ').replace(/\s+/g, ' ').trim();

// 'no_source': the URL was never retrieved. 'verified': the quote is in text retrieved from that URL. 'verified_pool': the quote is in
// retrieved text we could not tie to a URL. 'unchecked': the URL was retrieved but we hold none of its text. 'failed': we hold its text and the quote is not in it.
export function checkQuote(ledger, url, quote) {
  const src = ledger.sources.get(canonUrl(url));
  if (!src) return 'no_source';
  const frags = String(quote ?? '').split(/\.{3}|…/).map(normText).filter((f) => f.length >= 12);
  if (!frags.length) return 'failed';
  const inText = (hay) => frags.every((f) => hay.includes(f));
  const own = normText(src.texts.join(' '));
  if (own && inText(own)) return 'verified';
  if (inText(normText(ledger.pool.join(' ')))) return 'verified_pool';
  return own ? 'failed' : 'unchecked';
}

export function extractJson(text) {
  const t = String(text ?? '').trim();
  const tries = [t, (t.match(/```(?:json)?\s*([\s\S]*?)```/) ?? [])[1], t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1)];
  for (const c of tries) { if (!c) continue; try { const v = JSON.parse(c); if (v && typeof v === 'object') return v; } catch { /* next */ } }
  return null;
}

// A research run: web search and fetch run on Anthropic's servers; a long turn can pause and is sent back until it finishes.
// The model has no tool that acts in the world, so a hostile page cannot make it do anything. Never throws.
export async function callResearch({ client, cfg, system, user, ledger = newLedger() }) {
  const web = webToolTypes(cfg.model);
  const tools = [
    { type: web.search, name: 'web_search', max_uses: cfg.maxSearches },
    { type: web.fetch, name: 'web_fetch', max_uses: cfg.maxFetches, ...(cfg.fetchBlockedDomains?.length ? { blocked_domains: cfg.fetchBlockedDomains } : {}) },
  ];
  const params = { model: cfg.model, max_tokens: cfg.maxTokens, system: [{ type: 'text', text: withGuidanceText(system, cfg), cache_control: { type: 'ephemeral' } }], tools, output_config: { effort: cfg.effort } };
  const messages = [{ role: 'user', content: user }];
  let usage = {};
  for (let turn = 1; turn <= cfg.maxTurns; turn++) {
    let res;
    try { res = await request(client, { ...params, messages }, cfg); }
    catch (e) { return { ok: false, reason: 'api_error', detail: `${e?.status ?? ''} ${String(e?.message ?? e).slice(0, 200)}`.trim(), ledger, usage, turns: turn }; }
    usage = addUsage(usage, res?.usage ?? {});
    absorb(ledger, res?.content);
    if (res?.stop_reason === 'refusal') return { ok: false, reason: 'refusal', detail: res.stop_details?.category ?? '', ledger, usage, turns: turn };
    if (res?.stop_reason === 'max_tokens') return { ok: false, reason: 'max_tokens', ledger, usage, turns: turn };
    if (res?.stop_reason === 'pause_turn') { messages.push({ role: 'assistant', content: res.content }); continue; }   // resume: no extra user message
    const text = (res?.content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    return { ok: true, text, ledger, usage, turns: turn, model: res.model ?? cfg.model };
  }
  return { ok: false, reason: 'turn_limit', ledger, usage, turns: cfg.maxTurns };
}

// ---- Client-side retrieval -----------------------------------------------------------------------------------------------------
// The other way to run research: the model gets one custom tool, web_search, and THIS code runs it through an injected `search`
// function (src/retrieval/perplexity.mjs in production, a fake in tests), so this file still knows nothing of any search API's HTTP.
// Every result carries page text, which goes into the ledger so checkQuote can verify a quote against it. Results from blocked
// domains are dropped here, before the model sees them and before they become ledger sources: a code guarantee, not a prompt rule.

// Fails closed: a URL that does not parse as http or https cannot be checked against the list, so it is treated as blocked ("unparseable").
export const hostBlocked = (url, blocked = []) => {
  let u;
  try { u = new URL(String(url).trim()); } catch { return 'unparseable'; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'unparseable';
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  for (const raw of blocked) { const d = String(raw).toLowerCase().replace(/^\*?\./, ''); if (d && (host === d || host.endsWith(`.${d}`))) return d; }
  return null;
};

const SEARCH_TOOL = {
  name: 'web_search',
  description: 'Search the web. Each result has a url, title, date and the extracted text of the page. Give 1 to 5 queries in one call; the results come back merged in one list. There is no separate fetch tool: to read more of a page, search again with a more specific query.',
  input_schema: { type: 'object', additionalProperties: false, required: ['queries'], properties: { queries: { type: 'array', minItems: 1, maxItems: 5, items: { type: 'string' } } } },
};

const toolResult = (id, content, isError = false) => ({ type: 'tool_result', tool_use_id: id, content, ...(isError ? { is_error: true } : {}) });
const FATAL_SEARCH = new Set(['missing_key', 'auth']);

// Same return shape as callResearch. Caps (cfg): maxRequests (search attempts, successful and failed; default maxSearches), maxRounds
// (model turns, default 12), maxResultTokens (estimated at characters / 4 over the result text sent to the model, default 60000).
// Once any cap is reached, or on the last round, the next model call is sent with tool_choice "none" and a note to answer now, so no
// search ever runs whose results the model will not see. Never throws.
const FINAL_NOTE = 'The search budget is used up. Do not search again. Write the final answer now, from what you have already read.';
export async function callResearchWithSearch({ client, cfg, system, user, ledger = newLedger(), search }) {
  const maxRequests = cfg.maxRequests ?? cfg.maxSearches ?? 25;
  const maxRounds = cfg.maxRounds ?? 12;
  const maxResultTokens = cfg.maxResultTokens ?? 60000;
  const blocked = cfg.fetchBlockedDomains ?? [];
  const params = { model: cfg.model, max_tokens: cfg.maxTokens, system: [{ type: 'text', text: withGuidanceText(system, cfg), cache_control: { type: 'ephemeral' } }], cache_control: { type: 'ephemeral' }, tools: [SEARCH_TOOL], output_config: { effort: cfg.effort } };
  const messages = [{ role: 'user', content: user }];
  let usage = {};
  let resultTokens = 0;
  const capReached = () => ledger.searchRequests + ledger.searchFailures >= maxRequests || resultTokens >= maxResultTokens;
  for (let turn = 1; turn <= maxRounds; turn++) {
    const final = turn === maxRounds || capReached();
    let res;
    try { res = await request(client, { ...params, ...(final ? { tool_choice: { type: 'none' } } : {}), messages }, cfg); }
    catch (e) { return { ok: false, reason: 'api_error', detail: `${e?.status ?? ''} ${String(e?.message ?? e).slice(0, 200)}`.trim(), ledger, usage, turns: turn }; }
    usage = addUsage(usage, res?.usage ?? {});
    const u = res?.usage ?? {};
    ledger.maxPromptTokens = Math.max(ledger.maxPromptTokens, (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0));
    if (res?.stop_reason === 'refusal') return { ok: false, reason: 'refusal', detail: res.stop_details?.category ?? '', ledger, usage, turns: turn };
    if (res?.stop_reason === 'max_tokens') return { ok: false, reason: 'max_tokens', ledger, usage, turns: turn };
    if (res?.stop_reason === 'pause_turn') { messages.push({ role: 'assistant', content: res.content }); continue; }   // resume: no extra user message
    const calls = (res?.content ?? []).filter((b) => b?.type === 'tool_use');
    if (res?.stop_reason !== 'tool_use' || !calls.length) {
      const text = (res?.content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
      return { ok: true, text, ledger, usage, turns: turn, model: res.model ?? cfg.model };
    }
    if (final) return { ok: false, reason: 'turn_limit', ledger, usage, turns: turn };   // asked for no tool and still got one: nothing was run
    const results = [];
    for (const c of calls) {
      if (c.name !== 'web_search') { results.push(toolResult(c.id, `Unknown tool "${c.name}".`, true)); continue; }
      const qs = Array.isArray(c.input?.queries) ? c.input.queries.map((q) => String(q ?? '').trim()).filter(Boolean).slice(0, 5) : [];
      if (!qs.length) { results.push(toolResult(c.id, 'Give 1 to 5 queries as the "queries" array.', true)); continue; }
      if (capReached()) { results.push(toolResult(c.id, 'The search budget is used up. Finish with what you have.', true)); continue; }
      ledger.queries.push(...qs);
      let r;
      try { r = await search({ queries: qs }); } catch (e) { r = { ok: false, reason: 'search_error', detail: String(e?.message ?? e).slice(0, 100) }; }
      if (!r || typeof r !== 'object' || !r.ok) {
        ledger.searchFailures++;
        ledger.errors.push(String(r?.reason ?? 'search_error'));
        if (FATAL_SEARCH.has(r?.reason)) return { ok: false, reason: `search_${r.reason}`, detail: r.detail, ledger, usage, turns: turn };
        results.push(toolResult(c.id, `The search failed (${r?.reason ?? 'error'}). You may try again with a different query.`, true));
        continue;
      }
      ledger.searchRequests++;
      const retrievedAt = new Date().toISOString();
      const kept = [];
      for (const x of Array.isArray(r.results) ? r.results : []) {
        if (!x || typeof x !== 'object' || typeof x.url !== 'string') { ledger.blocked.push('unparseable'); continue; }
        const d = hostBlocked(x.url, blocked);
        if (d) { ledger.blocked.push(d); continue; }
        const text = typeof x.text === 'string' ? x.text : '';
        const src = addSource(ledger, x.url, { title: x.title, pageAge: x.date, retrievedAt });
        if (text) src.texts.push(text);
        kept.push({ url: x.url, title: String(x.title ?? ''), date: String(x.date ?? ''), text });
      }
      const content = `<results>${neutralize(kept)}</results>`;
      resultTokens += Math.ceil(content.length / 4);
      results.push(toolResult(c.id, content));
    }
    if (turn + 1 >= maxRounds || capReached()) results.push({ type: 'text', text: FINAL_NOTE });
    messages.push({ role: 'assistant', content: res.content }, { role: 'user', content: results });
  }
  return { ok: false, reason: 'turn_limit', ledger, usage, turns: maxRounds };
}
