// The Perplexity Search API as a retrieval layer for the briefer. A small HTTP client with an injectable fetch, and nothing else:
// it knows the wire format, not the model and not the ledger. Never throws. The key comes from the caller (PERPLEXITY_API_KEY), is
// sent only as a Bearer header, and is never logged or returned.
//
// Observed live (see docs/research-agenda.md section 2.5): the response is { id, results: [{ title, url, snippet, date, last_updated }] }.
// With an array of queries the results come back as ONE flat, merged list (max_results caps the whole list), so a result cannot be
// tied to the query that found it. `snippet` is the extracted page text, sized by max_tokens_per_page. date and last_updated can be null.

export const PERPLEXITY_URL = 'https://api.perplexity.ai/search';
export const MAX_QUERIES = 5;
const MAX_DOMAIN_FILTER = 20;

const fail = (reason, detail = '') => ({ ok: false, reason, ...(detail ? { detail } : {}) });
const clampInt = (v, lo, hi, dflt) => { const n = Math.trunc(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt; };

// The results as { url, title, text, date }. A flat list is what the API returns today; a list of lists is read too, with the query
// index kept, in case that changes. Anything without a URL is not a source and is skipped.
export function normalizeResults(results, queries = []) {
  const out = [];
  const take = (r, qi) => {
    if (!r || typeof r !== 'object' || typeof r.url !== 'string' || !r.url.trim()) return;
    out.push({ url: r.url.trim(), title: String(r.title ?? ''), text: typeof r.snippet === 'string' ? r.snippet : '', date: String(r.date ?? r.last_updated ?? ''), ...(qi != null && queries.length > 1 ? { query: queries[qi] } : {}) });
  };
  if (!Array.isArray(results)) return out;
  results.forEach((r, i) => { if (Array.isArray(r)) r.forEach((x) => take(x, i)); else take(r, null); });
  return out;
}

export async function searchPerplexity({ queries, maxResults = 8, maxTokensPerPage = 2048, recency = null, excludeDomains = [], apiKey, fetchImpl = globalThis.fetch, timeoutMs = 30000 } = {}) {
  const qs = (Array.isArray(queries) ? queries : [queries]).map((q) => String(q ?? '').trim()).filter(Boolean);
  if (!qs.length) return fail('bad_request', 'no query');
  if (qs.length > MAX_QUERIES) return fail('bad_request', `at most ${MAX_QUERIES} queries per request`);
  if (!apiKey) return fail('missing_key');
  const body = { query: qs.length === 1 ? qs[0] : qs, max_results: clampInt(maxResults, 1, 20, 8), max_tokens_per_page: clampInt(maxTokensPerPage, 1, 100000, 2048) };
  if (recency) body.search_recency_filter = String(recency);
  const deny = [...new Set((excludeDomains ?? []).map((d) => String(d).trim().toLowerCase()).filter(Boolean))].slice(0, MAX_DOMAIN_FILTER);
  if (deny.length) body.search_domain_filter = deny.map((d) => `-${d}`);   // a leading "-" makes it a deny list (verified live)

  let res;
  try {
    res = await fetchImpl(PERPLEXITY_URL, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    return e?.name === 'TimeoutError' || e?.name === 'AbortError' ? fail('timeout') : fail('network', String(e?.cause?.code ?? e?.code ?? e?.name ?? 'error').slice(0, 60));
  }
  const status = res?.status;
  if (status === 401 || status === 403) return fail('auth', String(status));
  if (status === 429) return fail('rate_limited', String(status));
  if (status >= 500) return fail('server_error', String(status));
  let text;
  try { text = await res.text(); } catch { return fail('network', 'body'); }
  let j;
  try { j = JSON.parse(text); } catch { return fail(status >= 200 && status < 300 ? 'invalid_json' : 'bad_request', String(status)); }
  if (!(status >= 200 && status < 300)) {
    const msg = typeof j?.error === 'string' ? j.error : j?.error?.message ?? '';
    return fail('bad_request', `${status} ${String(msg).slice(0, 160)}`.trim());
  }
  if (!Array.isArray(j?.results)) return fail('invalid_json', 'no results array');
  return { ok: true, results: normalizeResults(j.results, qs), requestId: typeof j.id === 'string' ? j.id : '' };
}
