// Source lanes (lanes.json, src/lanes.mjs): the rule file fails closed, the shipped lanes are as the owner asked, the due check, the request
// a lane sends (an allow list OR a deny list, never both) and the host check that is the authority. No network. Invented banks only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeDir, loadJson, models } from './kit.mjs';
import { validateLanes, parseLanes, loadLanes, pickLane, laneDue, fillQuestion, MAX_SITES } from '../src/lanes.mjs';
import { TOPICS, checkFacts, sweepConfig, buildSweepRequest, buildSweepPrompt, schemaFor, laneAllow } from '../src/sweep.mjs';
import { buildAgentBody } from '../src/retrieval/perplexity-agent.mjs';

const topics = [...TOPICS];
const shipped = () => loadJson('lanes.json');
const lane = (over = {}) => ({ id: 'example-lane', name: 'Example', purpose: 'One line.', topics: ['event'], question: 'Task: look between {from} and {to}.', sites: null, windowMonths: 12, cadenceDays: 30, effort: null, maxSteps: null, maxCostUsdPerRun: 0.5, enabled: false, ...over });
const file = (...extra) => ({ lanes: [shipped().lanes[0], ...extra] });
const errs = (raw) => validateLanes(raw, { topics });
const NOW = new Date('2026-12-09T12:00:00Z');
const buybox = loadJson('buybox.json');
const cfg = sweepConfig(models());
const bank = { name: 'Example Bank 201', city: 'Anytown', state: 'CO', cert: '201', site: 'www-less.example.test' };

test('the shipped lanes.json is valid: general is on and the owner\'s three lanes ship off', () => {
  assert.deepEqual(errs(shipped()), []);
  const lanes = loadLanes(undefined, { topics });
  assert.deepEqual(lanes.map((l) => [l.id, l.enabled]), [['general', true], ['disclosures', false], ['regulator-actions', false], ['mergers-capital', false]]);
  const by = Object.fromEntries(lanes.map((l) => [l.id, l]));
  assert.deepEqual(by.general.topics, topics);
  assert.deepEqual(by.disclosures.topics, ['problem_loan', 'sale', 'charge_off', 'owned_real_estate']);
  assert.deepEqual(by['regulator-actions'].topics, ['event']);
  assert.deepEqual(by['mergers-capital'].topics, ['event']);
  assert.equal(by.general.sites, null);
  assert.deepEqual(by.disclosures.sites, { bankSite: true, hosts: ['sec.gov'] });
  assert.deepEqual(by['mergers-capital'].sites, { bankSite: true, hosts: ['sec.gov'] });
  assert.equal(by['regulator-actions'].sites.bankSite, false);
  for (const l of lanes) assert.ok(l.sites === null || l.sites.hosts.length + (l.sites.bankSite ? 1 : 0) <= MAX_SITES);
});

test('the file fails closed: each kind of mistake gives a plain reason', () => {
  assert.match(errs(null)[0], /must be an object/);
  assert.ok(errs({ lanes: [], extra: 1 }).some((e) => /unknown field "extra"/.test(e)));
  assert.ok(errs({ lanes: [] }).some((e) => /non-empty list/.test(e)));
  assert.ok(errs(file(lane({ bogus: 1 }))).some((e) => /unknown field "bogus"/.test(e)));
  const { enabled, ...noEnabled } = lane();
  assert.ok(errs(file(noEnabled)).some((e) => /missing field "enabled"/.test(e)));
  assert.ok(errs(file(lane({ id: 'general' }))).some((e) => /duplicate id/.test(e)));
  for (const id of ['Bad_Id', 'two--hyphens', '-lead', 'has space', '', 7]) assert.ok(errs(file(lane({ id }))).some((e) => /kebab-case/.test(e)), String(id));
  assert.ok(errs(file(lane({ topics: ['nonsense'] }))).some((e) => /topics must be/.test(e)));
  assert.ok(errs(file(lane({ topics: [] }))).some((e) => /topics must be/.test(e)));
  assert.ok(errs(file(lane({ topics: ['event', 'event'] }))).some((e) => /topics must be/.test(e)));
  assert.ok(errs(file(lane({ question: 'Task about {borrower} between {from} and {to}.' }))).some((e) => /placeholder \{borrower\}/.test(e)));
  assert.ok(errs(file(lane({ question: 'Task { about it.' }))).some((e) => /stray brace/.test(e)));
  assert.ok(errs(file(lane({ question: '' }))).some((e) => /question must be/.test(e)));
  assert.ok(errs(file(lane({ windowMonths: 0 }))).some((e) => /windowMonths/.test(e)));
  assert.ok(errs(file(lane({ cadenceDays: 0 }))).some((e) => /cadenceDays/.test(e)));
  assert.ok(errs(file(lane({ effort: 'high' }))).some((e) => /effort must be/.test(e)));
  assert.ok(errs(file(lane({ maxSteps: 99 }))).some((e) => /maxSteps/.test(e)));
  assert.ok(errs(file(lane({ maxCostUsdPerRun: 0 }))).some((e) => /maxCostUsdPerRun/.test(e)));
  assert.ok(errs(file(lane({ enabled: 'yes' }))).some((e) => /enabled must be/.test(e)));
  assert.ok(errs({ lanes: [lane()] }).some((e) => /"general" lane is required/.test(e)));
});

test('a site list over 20 entries is refused (the bank\'s own site counts as one); hosts must be bare', () => {
  const hosts = (n) => Array.from({ length: n }, (_, i) => `site${i}.example.test`);
  assert.deepEqual(errs(file(lane({ sites: { bankSite: false, hosts: hosts(20) } }))), []);
  assert.deepEqual(errs(file(lane({ sites: { bankSite: true, hosts: hosts(19) } }))), []);
  assert.ok(errs(file(lane({ sites: { bankSite: false, hosts: hosts(21) } }))).some((e) => /21 entries/.test(e)));
  assert.ok(errs(file(lane({ sites: { bankSite: true, hosts: hosts(20) } }))).some((e) => /21 entries/.test(e)));
  for (const h of ['https://sec.gov', 'sec.gov/path', '*.sec.gov', 'SEC.gov', 'sec.gov:443', '-sec.gov', 'localhost', '']) assert.ok(errs(file(lane({ sites: { bankSite: false, hosts: [h] } }))).some((e) => /bare lower-case host/.test(e)), h);
  assert.ok(errs(file(lane({ sites: { bankSite: false, hosts: ['sec.gov', 'sec.gov'] } }))).some((e) => /duplicate/.test(e)));
  assert.ok(errs(file(lane({ sites: { bankSite: false, hosts: [] } }))).some((e) => /empty/.test(e)));
  assert.ok(errs(file(lane({ sites: { bankSite: false, hosts: ['sec.gov'], deny: [] } }))).some((e) => /unknown field "deny"/.test(e)));
  assert.ok(errs(file(lane({ sites: 'sec.gov' }))).some((e) => /sites must be/.test(e)));
});

test('loadLanes reads a file and throws one plain sentence for a bad one; parseLanes returns a copy', () => {
  const dir = makeDir();
  assert.throws(() => loadLanes(dir, { topics }), /cannot be read as JSON/);
  writeFileSync(join(dir, 'lanes.json'), '{ not json');
  assert.throws(() => loadLanes(dir, { topics }), /cannot be read as JSON/);
  writeFileSync(join(dir, 'lanes.json'), JSON.stringify({ lanes: [lane({ id: 'general' }), lane({ id: 'general' })] }));
  assert.throws(() => loadLanes(dir, { topics }), /not usable.*duplicate id/);
  const raw = file();
  const a = parseLanes(raw, { topics }); a[0].name = 'changed';
  assert.notEqual(raw.lanes[0].name, 'changed');
});

test('pickLane: no lane named means general; an unknown or a disabled lane is refused with a plain reason', () => {
  const lanes = loadLanes(undefined, { topics });
  assert.equal(pickLane(lanes, undefined).lane.id, 'general');
  assert.deepEqual([pickLane(lanes, 'nope').ok, pickLane(lanes, 'nope').reason], [false, 'unknown_lane']);
  const off = pickLane(lanes, 'disclosures');
  assert.deepEqual([off.ok, off.reason], [false, 'lane_disabled']);
  assert.match(off.detail, /turns it on/);
  assert.equal(pickLane(lanes.map((l) => ({ ...l, enabled: true })), 'disclosures').ok, true);
});

test('laneDue: never asked, before and after askedAt + cadenceDays', () => {
  const l = { cadenceDays: 30 };
  const at = '2026-11-09T12:00:00.000Z';
  assert.equal(laneDue(undefined, l, NOW), true);
  assert.equal(laneDue({ askedAt: 'garbage' }, l, NOW), true);
  assert.equal(laneDue({ askedAt: at }, l, new Date('2026-12-09T11:59:59Z')), false);
  assert.equal(laneDue({ askedAt: at }, l, new Date('2026-12-09T12:00:00Z')), true);
  assert.equal(laneDue({ askedAt: at }, l, new Date('2027-01-01T00:00:00Z')), true);
  assert.equal(laneDue({ askedAt: '2026-12-08T12:00:00.000Z' }, l, NOW), false);
});

test('a question holds only the allowed placeholders and they are filled', () => {
  assert.equal(fillQuestion('{bank} {where} {cert} {from} {to}', { bank: 'B', where: 'W', cert: '1', from: 'F', to: 'T' }), 'B W 1 F T');
});

test('a lane with sites sends bare hosts only (no "-" entries, at most 20); a lane with none sends today\'s deny list', () => {
  const lanes = loadLanes(undefined, { topics }).map((l) => ({ ...l, enabled: true }));
  const by = Object.fromEntries(lanes.map((l) => [l.id, l]));
  const d = buildSweepRequest({ candidate: bank, effort: 'low', cfg, buybox, now: NOW, lane: by.disclosures });
  assert.deepEqual(d.tools[0].filters.search_domain_filter, ['www-less.example.test', 'sec.gov']);
  assert.deepEqual(d.response_format.json_schema.schema, schemaFor(by.disclosures.topics));
  const r = buildSweepRequest({ candidate: bank, effort: 'low', cfg, buybox, now: NOW, lane: by['regulator-actions'] });
  assert.deepEqual(r.tools[0].filters.search_domain_filter, ['federalreserve.gov', 'fdic.gov', 'occ.gov', 'occ.treas.gov']);
  const g = buildSweepRequest({ candidate: bank, effort: 'low', cfg, buybox, now: NOW, lane: by.general });
  assert.ok(g.tools[0].filters.search_domain_filter.every((x) => x.startsWith('-')));
  for (const body of [d, r, g]) { const f = body.tools[0].filters.search_domain_filter; assert.ok(f.length <= 20); assert.ok(f.every((x) => x.startsWith('-')) || f.every((x) => !x.startsWith('-')), 'one mode per request'); }
  assert.equal(laneAllow(by.general, bank), null);
  assert.deepEqual(laneAllow(by.disclosures, { ...bank, site: null }), ['sec.gov']);
  const wide = buildAgentBody({ input: 'x', allowDomains: Array.from({ length: 30 }, (_, i) => `s${i}.example.test`), excludeDomains: ['linkedin.com'] });
  assert.equal(wide.tools[0].filters.search_domain_filter.length, 20);
  assert.ok(wide.tools[0].filters.search_domain_filter.every((x) => !x.startsWith('-')));
});

test('a lane\'s prompt lists only its topics, keeps the code\'s identity, filer and closing sentences, and uses its window', () => {
  const lanes = loadLanes(undefined, { topics });
  const l = lanes.find((x) => x.id === 'disclosures');
  const p = buildSweepPrompt({ candidate: { ...bank, ciks: ['5'] }, now: NOW, buybox, lane: { ...l, windowMonths: 6 } });
  assert.match(p, /Example Bank 201, Anytown, CO\. FDIC certificate number 201\./);
  assert.match(p, /SEC filings are filed under CIK 5/);
  assert.match(p, /between 2026-06-09 and 2026-12-09/);
  for (const t of ['problem_loan', 'sale', 'charge_off', 'owned_real_estate']) assert.match(p, new RegExp(`^- ${t}:`, 'm'));
  for (const t of ['person', 'event']) assert.doesNotMatch(p, new RegExp(`^- ${t}:`, 'm'));
  assert.match(p, /Rules: professional information only\./);
  assert.ok(p.endsWith('A figure in a fact must be a figure printed in the source.'));
  const e = buildSweepPrompt({ candidate: bank, now: NOW, buybox, lane: lanes.find((x) => x.id === 'mergers-capital') });
  assert.match(e, /dividend/); assert.match(e, /^- event:/m); assert.doesNotMatch(e, /^- problem_loan:/m);
});

test('the host check is the authority: a host equals an allowed one or is a subdomain on a label boundary; the blocked list still applies', () => {
  const SNIP = 'Zephyr Test Bank 201 entered a consent order.';
  const urls = ['https://www.sec.gov/a', 'https://sec.gov/b', 'https://notsec.gov/c', 'https://sec.gov.evil.example.test/d', 'https://www.fdic.gov/e', 'https://www.linkedin.com/f', 'https://www.www-less.example.test/g'];
  const results = urls.map((url) => ({ url, snippet: SNIP, title: 't' }));
  const f = (sourceUrl) => ({ topic: 'event', scope: 'category', statement: 'An order.', sourceUrl, sourceDate: '2026-08-01', quote: 'entered a consent order' });
  const out = checkFacts({ facts: urls.map(f), results, cfg, now: NOW, tie: { cert: '201', names: ['Zephyr Test Bank 201'], ciks: [] }, topics: ['event'], allow: ['sec.gov', 'linkedin.com'], windowMonths: 12 });
  assert.deepEqual(out.kept.map((k) => k.sourceUrl).sort(), ['https://sec.gov/b', 'https://www.sec.gov/a']);
  assert.equal(out.dropped.notAllowedSite, 4, 'notsec.gov, a longer host, fdic.gov and the bank host are not on the list');
  assert.equal(out.dropped.blocked, 1, 'linkedin.com is allowed by the lane but blocked in code');
  const open = checkFacts({ facts: [f(urls[2])], results, cfg, now: NOW, tie: { cert: '201', names: ['Zephyr Test Bank 201'], ciks: [] }, topics: ['event'] });
  assert.equal(open.dropped.notAllowedSite, undefined, 'a lane with no site list adds no such count');
});

test('a fact outside the lane\'s topics is dropped as malformed', () => {
  const results = [{ url: 'https://sec.gov/a', snippet: 'x', title: 't' }];
  const o = (topic) => ({ topic, scope: 'category', statement: 's', sourceUrl: 'https://sec.gov/a', sourceDate: '2026-08-01', quote: 'q' });
  const out = checkFacts({ facts: [o('event'), o('person'), o('sale')], results, cfg, now: NOW, tie: { cert: '1', names: [], ciks: [] }, topics: ['event'] });
  assert.deepEqual([out.kept.length, out.dropped.malformed], [1, 2]);
});
