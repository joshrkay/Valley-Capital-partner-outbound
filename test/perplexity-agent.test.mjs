// The Perplexity Agent API client (src/retrieval/perplexity-agent.mjs). No network: a fake fetch. All names are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { callAgent, searchResults, messageText } from '../src/retrieval/perplexity-agent.mjs';

const res = (status, body) => ({ status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
const OK = (over = {}) => ({ status: 'completed', model: 'vendor/model-x', error: null, usage: { cost: { total_cost: 0.01042 }, input_tokens: 10, output_tokens: 5 },
  output: [{ type: 'search_results', queries: ['q'], results: [{ id: 1, url: 'https://acmebank.test/a', title: 'A', snippet: 'text a', last_updated: '2026-10-01' }, { id: 2, title: 'no url' }] },
    { type: 'fetch_url_results', results: [] }, { type: 'message', content: [{ type: 'output_text', text: '{"facts":[]}', annotations: [] }] }], ...over });
const script = (...steps) => { const seen = []; const f = async (url, init) => { seen.push({ url, init }); const s = steps[Math.min(seen.length - 1, steps.length - 1)]; if (s instanceof Error) throw s; return s; }; f.seen = seen; return f; };
const base = { input: 'a question', apiKey: 'secret-key-value', sleep: async () => {} };

test('success: request shape, results, text, model and the exact cost', async () => {
  const f = script(res(200, OK()));
  const r = await callAgent({ ...base, effort: 'low', maxSteps: 4, excludeDomains: ['LinkedIn.com', 'x.test'], schema: { type: 'object' }, fetchImpl: f });
  assert.equal(r.ok, true);
  assert.deepEqual(r.results, [{ id: 1, url: 'https://acmebank.test/a', title: 'A', snippet: 'text a', date: '2026-10-01' }]);
  assert.equal(r.text, '{"facts":[]}');
  assert.equal(r.model, 'vendor/model-x');
  assert.equal(r.costUsd, 0.01042);
  assert.equal(r.attempts, 1);
  const body = JSON.parse(f.seen[0].init.body);
  assert.deepEqual(body.tools, [{ type: 'web_search', filters: { search_domain_filter: ['-linkedin.com', '-x.test'] } }, { type: 'fetch_url' }]);
  assert.equal(body.effort, 'low'); assert.equal(body.max_steps, 4); assert.equal(body.input, 'a question');
  assert.equal(body.response_format.type, 'json_schema');
  assert.equal(f.seen[0].url, 'https://api.perplexity.ai/v1/agent');
  assert.equal(f.seen[0].init.headers.authorization, 'Bearer secret-key-value');
});

test('errors map to reasons, nothing throws, and the key is never echoed', async () => {
  const run = (x) => callAgent({ ...base, fetchImpl: script(x) });
  assert.equal((await run(res(401, {}))).reason, 'auth');
  assert.equal((await run(res(403, {}))).reason, 'auth');
  assert.equal((await run(res(429, {}))).reason, 'rate_limited');
  assert.equal((await run(res(400, { error: 'bad effort' }))).reason, 'bad_request');
  assert.equal((await run(res(200, 'not json'))).reason, 'invalid_json');
  assert.equal((await run(res(200, { status: 'completed' }))).reason, 'invalid_json');
  assert.equal((await run(Object.assign(new Error('t'), { name: 'TimeoutError' }))).reason, 'timeout');
  const failed = await run(res(200, OK({ status: 'failed', error: { message: 'boom' }, output: [] })));
  assert.equal(failed.reason, 'api_error'); assert.equal(failed.costUsd, 0.01042);
  const empty = await run(res(200, OK({ output: [{ type: 'search_results', results: [] }] })));
  assert.equal(empty.reason, 'no_output');
  assert.equal((await callAgent({ ...base, apiKey: '', fetchImpl: script(res(200, OK())) })).reason, 'missing_key');
  assert.equal((await callAgent({ ...base, effort: 'high', fetchImpl: script(res(200, OK())) })).reason, 'bad_request');
  assert.equal((await callAgent({ ...base, input: ' ', fetchImpl: script(res(200, OK())) })).reason, 'bad_request');
  for (const x of [res(401, {}), res(503, 'down'), new Error('x')]) assert.doesNotMatch(JSON.stringify(await run(x)), /secret-key-value/);
});

test('one retry only after a 429 or a connection error that proves nothing was sent; a drop, a body failure or a timeout is never retried', async () => {
  const refused = Object.assign(new Error('refused'), { cause: { code: 'ECONNREFUSED' } });
  const dns = Object.assign(new Error('dns'), { cause: { code: 'ENOTFOUND' } });
  const drop = Object.assign(new Error('closed'), { cause: { code: 'UND_ERR_SOCKET' } });
  for (const first of [res(429, {}), refused, dns]) {
    const f = script(first, res(200, OK()));
    const r = await callAgent({ ...base, fetchImpl: f });
    assert.deepEqual([r.ok, r.attempts, f.seen.length], [true, 2, 2]);
  }
  let f = script(refused, refused, res(200, OK()));
  let r = await callAgent({ ...base, fetchImpl: f });
  assert.deepEqual([r.ok, r.reason, r.detail, f.seen.length, r.attempts], [false, 'network', 'ECONNREFUSED', 2, 2]);
  assert.notEqual(r.costKnown, false, 'a connection that was never made cost nothing');
  // Any 5xx may be a gateway answering for a call that ran and was billed: never retried, cost unknown.
  for (const code of [500, 502, 503, 504]) {
    f = script(res(code, 'x'), res(200, OK()));
    r = await callAgent({ ...base, fetchImpl: f });
    assert.deepEqual([r.reason, r.costKnown, f.seen.length], ['server_error', false, 1], String(code));
  }
  f = script(res(429, {}), res(429, {}), res(200, OK()));
  r = await callAgent({ ...base, fetchImpl: f });
  assert.deepEqual([r.reason, f.seen.length], ['rate_limited', 2]);
  // Never retried: the request may have run and been billed.
  f = script(drop, res(200, OK()));
  r = await callAgent({ ...base, fetchImpl: f });
  assert.deepEqual([r.reason, r.costKnown, f.seen.length], ['network', false, 1]);
  const bodyFail = { status: 200, text: async () => { throw new Error('reset'); } };
  f = script(bodyFail, res(200, OK()));
  r = await callAgent({ ...base, fetchImpl: f });
  assert.deepEqual([r.reason, r.costKnown, f.seen.length], ['network', false, 1]);
  f = script(Object.assign(new Error('t'), { name: 'TimeoutError' }), res(200, OK()));
  r = await callAgent({ ...base, fetchImpl: f });
  assert.deepEqual([r.reason, r.costKnown, f.seen.length], ['timeout', false, 1]);
  for (const x of [res(401, {}), res(400, {})]) { f = script(x, res(200, OK())); r = await callAgent({ ...base, fetchImpl: f }); assert.deepEqual([f.seen.length, r.costKnown], [1, undefined]); }
});

test('cost passthrough: an absent cost is reported as unknown, not guessed', async () => {
  const r = await callAgent({ ...base, fetchImpl: script(res(200, OK({ usage: {} }))) });
  assert.deepEqual([r.ok, r.costUsd, r.costKnown], [true, 0, false]);
  assert.deepEqual(searchResults(undefined), []);
  assert.equal(messageText([{ type: 'message', content: [{ type: 'output_text', text: 'a' }, { type: 'output_text', text: 'b' }] }]), 'a\nb');
});
