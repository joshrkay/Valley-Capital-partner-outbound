// The Perplexity Agent API, for the disclosure sweep (src/sweep.mjs). A small HTTP client with an injectable fetch, and nothing else:
// it knows the wire format, not the bank and not the ledger. Never throws. The key comes from the caller (PERPLEXITY_API_KEY), is sent
// only as a Bearer header, and is never logged or returned.
//
// Observed live (2026-12): POST /v1/agent with { effort, input, tools, max_steps } answers { status: "completed", model, error: null,
// output: [...], usage }. output holds items of type search_results ({ queries, results: [{ id, url, title, snippet, source,
// last_updated }] }), fetch_url_results (no page text came back) and message (content: [{ type: "output_text", text, annotations }];
// the annotations were empty, citations are inline markers like [web:3] where 3 is a result id). usage.cost.total_cost is the exact
// price in USD. A call takes 13 to 69 seconds at low effort and 80 to 169 at medium; one dropped at 87 seconds with no response.
// Structured output (response_format with a JSON schema) was probed live and returns the JSON object as the message text.

export const PERPLEXITY_AGENT_URL = 'https://api.perplexity.ai/v1/agent';
export const EFFORTS = Object.freeze(['low', 'medium']);
const MAX_DOMAIN_FILTER = 20;

const fail = (reason, detail = '') => ({ ok: false, reason, ...(detail ? { detail } : {}) });
// A failure after the request may have reached the server: the call may have been billed, and its cost is not known.
const maybeBilled = (reason, detail = '') => ({ ...fail(reason, detail), costKnown: false });
// Connection errors that prove nothing was sent (the connection was never made), so a second attempt cannot be paid for twice.
const NOT_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'ERR_INVALID_URL']);
const clampInt = (v, lo, hi, dflt) => { const n = Math.trunc(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt; };
const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The pages the agent's searches returned, as { id, url, title, snippet, date }. Anything without a URL is not a source.
export function searchResults(output) {
  const out = [];
  for (const item of Array.isArray(output) ? output : []) {
    if (item?.type !== 'search_results' || !Array.isArray(item.results)) continue;
    for (const r of item.results) {
      if (!r || typeof r !== 'object' || typeof r.url !== 'string' || !r.url.trim()) continue;
      out.push({ id: r.id ?? null, url: r.url.trim(), title: String(r.title ?? ''), snippet: typeof r.snippet === 'string' ? r.snippet : '', date: String(r.last_updated ?? r.date ?? '') });
    }
  }
  return out;
}

// The final text: every output_text part of every message item, joined.
export function messageText(output) {
  const parts = [];
  for (const item of Array.isArray(output) ? output : []) {
    if (item?.type !== 'message') continue;
    for (const c of Array.isArray(item.content) ? item.content : []) if (c?.type === 'output_text' && typeof c.text === 'string') parts.push(c.text);
  }
  return parts.join('\n').trim();
}

// One attempt. Returns { ok: true, ... } or a failure that says whether a second attempt is worth making.
async function attempt({ body, apiKey, fetchImpl, timeoutMs }) {
  let res;
  try {
    res = await fetchImpl(PERPLEXITY_AGENT_URL, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return maybeBilled('timeout');
    const code = String(e?.cause?.code ?? e?.code ?? e?.name ?? 'error').slice(0, 60);
    return NOT_SENT.has(code) ? { ...fail('network', code), retry: true } : maybeBilled('network', code);   // only a failure that proves nothing was sent is retried
  }
  const status = res?.status;
  if (status === 401 || status === 403) return fail('auth', String(status));
  if (status === 429) return { ...fail('rate_limited', String(status)), retry: true };
  // Any 5xx may be a gateway answering for a call that ran (13 to 169 seconds) and was billed: never retried, and counted at the assumed cost.
  if (status >= 500) return maybeBilled('server_error', String(status));
  let text;
  try { text = await res.text(); } catch { return maybeBilled('network', 'body'); }   // the answer may have been billed: never retried
  let j;
  try { j = JSON.parse(text); } catch { return status >= 200 && status < 300 ? maybeBilled('invalid_json', String(status)) : fail('bad_request', String(status)); }
  if (!(status >= 200 && status < 300)) {
    const msg = typeof j?.error === 'string' ? j.error : j?.error?.message ?? '';
    return fail('bad_request', `${status} ${String(msg).slice(0, 160)}`.trim());
  }
  if (!j || typeof j !== 'object' || Array.isArray(j) || !Array.isArray(j.output)) return maybeBilled('invalid_json', 'no output array');
  const total = Number(j.usage?.cost?.total_cost);
  const costKnown = Number.isFinite(total) && total >= 0;
  const costUsd = costKnown ? total : 0;
  if (j.error || (j.status && j.status !== 'completed')) {
    const msg = typeof j.error === 'string' ? j.error : j.error?.message ?? '';
    return { ...fail('api_error', `${j.status ?? ''} ${String(msg).slice(0, 160)}`.trim()), costUsd, costKnown };
  }
  const text2 = messageText(j.output);
  if (!text2) return { ...fail('no_output', 'no message text'), costUsd, costKnown };
  return { ok: true, output: j.output, results: searchResults(j.output), text: text2, model: typeof j.model === 'string' ? j.model : '', costUsd, costKnown,
    usage: { inputTokens: j.usage?.input_tokens ?? null, outputTokens: j.usage?.output_tokens ?? null } };
}

// The request body: one builder for the real call and the dry run (src/sweep.mjs). The search tool's `search_domain_filter` is one mode
// per request: an allow list (bare hosts) OR a deny list (hosts with a leading "-"), at most 20 entries, never both. With `allowDomains`
// the request sends only those bare hosts and no deny entries; the caller's own check of every returned URL is the authority.
export function buildAgentBody({ input, effort = 'low', maxSteps = 6, schema = null, name = 'result', excludeDomains = [], allowDomains = [], model } = {}) {
  const clean = (list) => [...new Set((list ?? []).map((d) => String(d).trim().toLowerCase()).filter(Boolean))].slice(0, MAX_DOMAIN_FILTER);
  const allow = clean(allowDomains), deny = clean(excludeDomains);
  const filter = allow.length ? allow : deny.map((d) => `-${d}`);
  const search = { type: 'web_search', ...(filter.length ? { filters: { search_domain_filter: filter } } : {}) };
  return { effort, input: String(input ?? '').trim(), tools: [search, { type: 'fetch_url' }], max_steps: clampInt(maxSteps, 1, 20, 6),
    ...(model ? { model: String(model) } : {}),
    ...(schema ? { response_format: { type: 'json_schema', json_schema: { name, schema } } } : {}) };
}

// effort: "low" | "medium". schema: an optional JSON schema; sent as response_format. excludeDomains becomes the web_search tool's deny
// list (a leading "-" excludes); allowDomains, when given, is an allow list instead (buildAgentBody). One retry, only after an HTTP 429 (the call was refused, not run) or a connection error that
// proves nothing was sent (refused, DNS). A 5xx, a dropped connection, a failed body read or a timeout is NOT retried: the call may have run
// and been billed, so a retry can be paid for twice. Those failures carry costKnown: false.
export async function callAgent({ input, effort = 'low', maxSteps = 6, schema = null, name = 'result', excludeDomains = [], allowDomains = [], model, apiKey, fetchImpl = globalThis.fetch, timeoutMs = 180000, sleep = realSleep, retryDelayMs = 2000 } = {}) {
  const prompt = String(input ?? '').trim();
  if (!prompt) return fail('bad_request', 'no input');
  if (!EFFORTS.includes(effort)) return fail('bad_request', `effort must be ${EFFORTS.join(' or ')}`);
  if (!apiKey) return fail('missing_key');
  const body = buildAgentBody({ input: prompt, effort, maxSteps, schema, name, excludeDomains, allowDomains, model });
  let r = await attempt({ body, apiKey, fetchImpl, timeoutMs });
  let attempts = 1;
  if (!r.ok && r.retry) { await sleep(retryDelayMs); r = await attempt({ body, apiKey, fetchImpl, timeoutMs }); attempts = 2; }
  const { retry, ...rest } = r;
  return { ...rest, attempts };
}
