// What the place pulls share (src/sources/denver.mjs, src/sources/austin.mjs): the refusal and failure sentences, the pacer, one request through the polite client inside a
// grammar the caller supplies, a small CSV reader for an owner-run import, and the write of a built set (every shard first, the state document LAST). Nothing here knows about a
// deal, and nothing textual from a response is returned, printed or logged. No console output.
import { join } from 'node:path';
import { getText, pacer } from './http.mjs';
import { writeJson } from '../store.mjs';

export const refusal = (reason, message) => Object.assign(new Error(message), { reason });
export const iso = (now) => (now instanceof Date ? now : new Date(now)).toISOString();
// One plain sentence for a failure: a status and the base URL only. No body, no message, no host a redirect named.
export const failure = (e) => (e?.reason ? e.message : e?.status ? `HTTP ${Number(e.status) || 0} from ${String(e.url ?? '').split('?')[0]}` : e?.name === 'RedirectRefused' ? 'A redirect was refused, so nothing was read from it' : 'The request failed (a network error)');
export const newPace = (rules, sleep) => pacer(rules.minIntervalMs, { sleep });

// One request through the polite client, inside the grammar. `problems(rules, req)` lists what is outside the grammar; `target(rules, req)` gives { url, params }. Returns the parsed
// JSON, or throws a refusal with a fixed sentence.
export async function askPlace(rules, req, { fetchImpl, sleep, pace, tally }, { problems, target }) {
  const bad = problems(rules, req);
  if (bad.length) throw refusal('outside_grammar', `A request was outside the allowed form (${bad.join('; ')}), so it was not sent.`);
  tally.requests += 1;
  const { url, params } = target(rules, req);
  let r;
  try { r = await getText(url, params, { fetchImpl, sleep, pace, userAgent: rules.userAgent, timeoutMs: rules.timeoutMs, retries: rules.retries, allowedHosts: [rules.host], maxBytes: rules.maxBytes }); }
  catch (e) { throw refusal(e?.reason ?? 'request_failed', `${req.id}: ${failure(e)}`); }
  if (r.truncated) throw refusal('too_large', `The response to ${req.id} was larger than the allowed ${rules.maxBytes} bytes, so it was refused.`);
  try { return JSON.parse(r.text); } catch { throw refusal('not_json', `${req.id}: the response was not JSON, so it was refused.`); }
}

// Writes from memory: every shard first, the state document LAST, so an interrupted write leaves shards that carry the old or new pull id and a state that names the pull id a
// page may use. A refused build stores nothing.
export function storeShards({ dir, built, statePath, write = writeJson }) {
  if (!built.ok) return { written: 0, refused: true, problems: built.problems, counts: built.counts };
  const paths = Object.keys(built.docs).filter((p) => p !== statePath).sort();
  for (const p of paths) write(join(dir, p), built.docs[p]);
  write(join(dir, statePath), built.docs[statePath]);
  return { written: paths.length + 1, refused: false, bytes: built.bytes, counts: built.counts };
}

export function csvRows(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i += 1; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i += 1; row.push(cell); cell = ''; if (row.some((x) => x !== '')) rows.push(row); row = []; }
    else cell += c;
  }
  row.push(cell); if (row.some((x) => x !== '')) rows.push(row);
  return rows;
}
