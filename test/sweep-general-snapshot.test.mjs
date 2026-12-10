// The `general` lane must ask exactly what the sweep asked before lanes existed: the same prompt, byte for byte, and the same request body
// sent to the Agent API. The fixture was generated from the code BEFORE lanes were added. Invented banks only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO, models, loadJson } from './kit.mjs';
import { buildSweepPrompt, buildSweepRequest, sweepConfig, SWEEP_SCHEMA } from '../src/sweep.mjs';
import { callAgent } from '../src/retrieval/perplexity-agent.mjs';

const SNAP = JSON.parse(readFileSync(join(REPO, 'test/fixtures/sweep-general-snapshot.json'), 'utf8'));
const NOW = new Date('2026-12-09T12:00:00Z');
const buybox = loadJson('buybox.json');
const cfg = sweepConfig(models());
const CANDS = { plain: { name: 'Zephyr Test Bank 101', city: 'Anytown', state: 'CO', cert: '101' }, ciks: { name: 'Zephyr Test Bank 102', city: 'Anytown', state: 'CO', cert: '102', ciks: ['0000000001', '2'] }, nocity: { name: 'Zephyr Test Bank 103', cert: '103' } };

for (const [k, c] of Object.entries(CANDS)) {
  test(`general lane snapshot (${k}): prompt, request and the body sent are unchanged`, async () => {
    const prompt = buildSweepPrompt({ candidate: c, now: NOW, buybox });
    assert.equal(prompt, SNAP[k].prompt);
    assert.deepEqual(buildSweepRequest({ candidate: c, effort: 'low', cfg, buybox, now: NOW }), SNAP[k].request);
    let body;
    await callAgent({ input: prompt, effort: 'low', maxSteps: cfg.maxSteps, schema: SWEEP_SCHEMA, name: 'sweep', excludeDomains: cfg.blocked, apiKey: 'k', fetchImpl: async (u, i) => { body = JSON.parse(i.body); return { status: 500, text: async () => '' }; } });
    assert.deepEqual(body, SNAP[k].body);
  });
}
