// A polite client for public data sources (PRD E2-S5), for JSON and for text. Every adapter calls the network through here, so timeouts,
// retries and pacing are decided once. `fetchImpl` and `sleep` are injectable so tests never touch the network or wait.
// Retries only what a retry can fix: 429 (rate limited), 5xx and network errors. Any other 4xx is our mistake and fails at once.

export class HttpError extends Error {
  constructor(message, { status, url, attempts }) { super(message); this.name = 'HttpError'; this.status = status; this.url = url; this.attempts = attempts; }
}

// A redirect to a host the caller did not allow (opts.allowedHosts). Never retried.
export class RedirectRefused extends HttpError {}

export const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RETRYABLE = (status) => status === 429 || status >= 500;

export function buildUrl(url, params = {}) {
  const u = new URL(url);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v));
  return u.toString();
}

// Retry-After may be seconds or an HTTP date; anything unreadable falls back to our own backoff.
function retryAfterMs(res, now = Date.now()) {
  const h = res?.headers?.get?.('retry-after');
  if (!h) return null;
  if (/^\d+$/.test(h.trim())) return Number(h) * 1000;
  const t = Date.parse(h);
  return Number.isNaN(t) ? null : Math.max(0, t - now);
}

// Reads at most maxBytes of a body, then stops the download. A source that ignores HTTP range requests (SEC EDGAR does) still costs
// only what is read: the rest of the file is never transferred.
async function readCappedBytes(res, maxBytes) {
  if (!maxBytes || !res.body?.getReader) return { bytes: Buffer.from(await res.arrayBuffer()), truncated: false };
  const reader = res.body.getReader();
  const chunks = []; let n = 0, truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); n += value.length;
    if (n >= maxBytes) { truncated = true; await reader.cancel().catch(() => {}); break; }
  }
  const buf = Buffer.concat(chunks.map((c) => Buffer.from(c)));
  return { bytes: buf.subarray(0, Math.min(buf.length, maxBytes || buf.length)), truncated };
}
async function readCapped(res, maxBytes) {
  if (!maxBytes || !res.body?.getReader) return { text: await res.text(), truncated: false };
  const { bytes, truncated } = await readCappedBytes(res, maxBytes);
  return { text: bytes.toString('utf8'), truncated };
}

// The server's validators, for a conditional request next time, and the body's type.
const validators = (res) => ({ etag: res?.headers?.get?.('etag') ?? null, lastModified: res?.headers?.get?.('last-modified') ?? null, contentType: res?.headers?.get?.('content-type') ?? null });

// `conditional: { etag, lastModified }` (text, bytes and file only) sends a conditional GET: a server with nothing newer answers 304,
// and this returns { notModified: true } with no body, so an unchanged page or file costs no download.
// `allowedHosts` (optional; a list of hosts, port included when not the default): redirects are then followed by hand, at most MAX_HOPS, and a hop to
// a host not on the list (or to a URL that is not https) is refused with a RedirectRefused. Without it, fetch follows redirects as it always did.
// `pace` (optional; an async function): awaited before every request after the first one of a call (a retry, or a redirect hop), so a caller that
// spaces its requests spaces these too. Without it, only the backoff spaces a retry.
const MAX_HOPS = 5;
async function fetchChecked(full, init, { fetchImpl, allowedHosts, pace }) {
  if (!allowedHosts?.length) return fetchImpl(full, init);
  const hosts = new Set(allowedHosts);
  let url = full;
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    if (hop > 0 && pace) await pace();
    const res = await fetchImpl(url, { ...init, redirect: 'manual' });
    if (res.status < 300 || res.status > 399 || res.status === 304) return res;
    const loc = res.headers?.get?.('location');
    if (!loc) return res;
    let next;
    try { next = new URL(loc, url); } catch { throw new RedirectRefused(`A redirect from ${new URL(url).host} gave an unreadable address.`, { status: res.status, url, attempts: 1 }); }
    if (next.protocol !== 'https:' || !hosts.has(next.host)) throw new RedirectRefused(`${new URL(url).host} redirected to ${next.host}, which is not a host this source may read; nothing was read from it.`, { status: res.status, url, attempts: 1 });
    url = next.toString();
  }
  throw new RedirectRefused(`${new URL(full).host} redirected more than ${MAX_HOPS} times.`, { status: 0, url: full, attempts: 1 });
}

async function request(url, params, { as, maxBytes, accept, fetchImpl = globalThis.fetch, timeoutMs = 60000, retries = 3, backoffMs = 1000, maxBackoffMs = 30000, userAgent, sleep = realSleep, conditional = null, allowedHosts = null, pace = null } = {}) {
  const full = buildUrl(url, params);
  const headers = { accept };
  if (userAgent) headers['user-agent'] = userAgent;
  const ask = as !== 'json' && conditional && (conditional.etag || conditional.lastModified);
  if (ask && conditional.etag) headers['if-none-match'] = String(conditional.etag);
  if (ask && conditional.lastModified) headers['if-modified-since'] = String(conditional.lastModified);
  let lastErr;
  for (let attempt = 1; attempt <= retries + 1; attempt++) {
    let res;
    if (attempt > 1 && pace) await pace();
    try {
      res = await fetchChecked(full, { headers, signal: AbortSignal.timeout(timeoutMs) }, { fetchImpl, allowedHosts, pace });
    } catch (e) {
      if (e instanceof RedirectRefused) throw e;
      // Network failure or timeout: retryable.
      lastErr = new HttpError(`Network error calling ${url}: ${e.message}`, { status: 0, url, attempts: attempt });
      if (attempt > retries) throw lastErr;
      await sleep(Math.min(backoffMs * 2 ** (attempt - 1), maxBackoffMs));
      continue;
    }
    if (ask && res.status === 304) return { status: 304, notModified: true, text: '', bytes: null, truncated: false, ...validators(res) };
    if (res.ok) {
      if (as === 'text') return { status: res.status, notModified: false, ...(await readCapped(res, maxBytes)), ...validators(res) };
      if (as === 'bytes' || as === 'file') return { status: res.status, notModified: false, ...(await readCappedBytes(res, maxBytes)), ...validators(res) };
      try { return await res.json(); } catch (e) { throw new HttpError(`Response from ${url} was not JSON: ${e.message}`, { status: res.status, url, attempts: attempt }); }
    }
    lastErr = new HttpError(`HTTP ${res.status} from ${url}`, { status: res.status, url, attempts: attempt });
    if (!RETRYABLE(res.status) || attempt > retries) throw lastErr;
    const wait = retryAfterMs(res) ?? backoffMs * 2 ** (attempt - 1);
    await sleep(Math.min(wait, maxBackoffMs));
  }
  throw lastErr;
}

export const getJson = (url, params = {}, opts = {}) => request(url, params, { ...opts, as: 'json', accept: 'application/json' });

// Text (XML, HTML, an index file). Returns { text, truncated, status, notModified, etag, lastModified, contentType }. With maxBytes,
// stops reading once that much has arrived.
export const getText = (url, params = {}, opts = {}) => request(url, params, { ...opts, as: 'text', accept: opts.accept ?? '*/*' });

// Raw bytes (a PDF). Returns { bytes: Buffer, truncated, status, notModified, etag, lastModified, contentType }. With maxBytes, stops
// reading once that much has arrived.
export const getBytes = (url, params = {}, opts = {}) => request(url, params, { ...opts, as: 'bytes', accept: opts.accept ?? '*/*' });

// A file whose version matters (a report re-posted under the same name each week): its bytes with the server's ETag and Last-Modified.
// With `conditional: { etag, lastModified }` from an earlier read, a server that has nothing newer answers 304, and this returns
// { notModified: true, bytes: null } without a body. Returns { status, notModified, bytes, truncated, etag, lastModified, contentType }.
export const getFile = (url, opts = {}) => request(url, {}, { ...opts, as: 'file', accept: opts.accept ?? '*/*' });

// Spaces calls at least `minIntervalMs` apart. Sources are read sequentially, so this is the whole rate limit.
export function pacer(minIntervalMs = 0, { sleep = realSleep, now = () => Date.now() } = {}) {
  let last = -Infinity;
  return async () => {
    const wait = last + minIntervalMs - now();
    if (wait > 0) await sleep(wait);
    last = now();
  };
}
