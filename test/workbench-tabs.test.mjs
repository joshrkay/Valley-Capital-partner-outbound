// The workbench's Market Intel, Engagement Plan and Improvement tabs (src/workbench-market.mjs, src/workbench-engagement.mjs,
// src/workbench-improve.mjs, served by src/sourcer-workbench.mjs). Offline: invented listings, leads and verdicts in temp folders
// outside the repo; the server listens once on 127.0.0.1 port 0.
import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { makeDir, put, loadJson, REPO } from './kit.mjs';
import { readJson, readJsonl } from '../src/store.mjs';
import { LISTINGS_REL } from '../src/market-intel.mjs';
import { LEDGER_REL } from '../src/improve.mjs';
import { buildWorkbenchState, renderWorkbenchHtml, createApiHandlers, createWorkbenchServer, WORKBENCH_ROUTES, WORKBENCH_HOST } from '../src/sourcer-workbench.mjs';
import { InputError, NO_DATA_DIR, MAX_BODY_BYTES } from '../src/workbench-input.mjs';
import { CLIENT_JS } from '../src/workbench-client.mjs';
import { MAX_LISTINGS_CSV_BYTES, MARKET_IMPORT_MAX_BODY_BYTES, buildMarketIntelState, createMarketHandlers } from '../src/workbench-market.mjs';
import { MAX_LEAD_JSON_CHARS, buildEngagementState, parseLead, shellQuote, nextCommands } from '../src/workbench-engagement.mjs';
import { buildImprovementState, createImproveHandlers } from '../src/workbench-improve.mjs';

const AS_OF = '2026-12-10';
const NOW = () => new Date(`${AS_OF}T15:00:00Z`);
const metros = loadJson('metros.json').metros;
const HOSTILE = '<img src=x onerror=alert(1)>';

const csvOf = (rows) => ['Listing URL,Property Type,Asking Price,Keys,Cap Rate,Days on Market,Price Reduced,Status,Submarket', ...rows].join('\n');
const row = (n, over = {}) => {
  const r = { type: 'Hotel', price: 10_500_000 + n * 1000, keys: 100, cap: '8.5%', days: 90 + n, cut: n === 1 ? 'yes' : 'no', submarket: 'North Phoenix', ...over };
  return `https://www.crexi.com/properties/${n}/invented,${r.type},"$${r.price}",${r.keys},${r.cap},${r.days},${r.cut},Active,${r.submarket}`;
};
const CSV = csvOf([1, 2, 3, 4].map((n) => row(n)));
const IMPORT = { csv: CSV, by: 'Pat Example', source: 'crexi', metro: 'Phoenix', seenOn: '2026-12-01' };
const LEAD = {
  id: 'lead-001', label: 'Saguaro Suites Hotel', sector: 'hospitality', metro: 'Phoenix', balance: 9_500_000, size: 105, noi: 720_000, pipOrCapex: 1_800_000,
  maturityDate: '2027-02-15', holderKind: 'bank', paymentStatus: 'nonperforming',
  ownershipInput: { titleEntity: 'Saguaro Hospitality Holdings LLC', recordedLender: 'First Desert Community Bank', fdicCert: 12345 },
};
const planBody = (lead = LEAD, over = {}) => ({ leadJson: JSON.stringify(lead), ...over });
const handlers = (dir) => createApiHandlers({ dir, asOfDate: AS_OF, now: NOW });
const refuses = (fn, pattern) => assert.throws(fn, (err) => err instanceof InputError && pattern.test(err.message), String(pattern));

function snapshot(dir) {
  const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); const s = statSync(p); return s.isDirectory() ? walk(p) : [`${p}:${s.size}:${s.mtimeMs}`]; });
  return walk(dir).sort();
}

// A root that holds only a methods file with a challenger running on `element` (the improve handler reads nothing else from the root).
function rootWithChallenger(element) {
  const root = makeDir();
  const methods = loadJson('methods.json');
  put(root, 'methods.json', { ...methods, elements: { ...methods.elements, [element]: { ...methods.elements[element], challenger: 'v2', challengerShare: 0.5 } } });
  return root;
}

function call(port, { method = 'GET', path = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: WORKBENCH_HOST, port, method, path, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { json = null; }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}
const post = (port, path, payload, headers = {}) => call(port, { method: 'POST', path, headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}`, ...headers }, body: JSON.stringify(payload) });

// ---- No data folder ------------------------------------------------------------------------------------------------------------------

test('with no data folder each new tab says so plainly, its state builder does not throw, and its handlers refuse', () => {
  assert.deepEqual(buildMarketIntelState({ dir: null }), { available: false, reason: NO_DATA_DIR, listingCount: 0, newestSeenOn: null, submarkets: [] });
  assert.deepEqual(buildEngagementState({ dir: null }), { available: false, reason: NO_DATA_DIR });
  const improvement = buildImprovementState({ dir: null, asOfDate: AS_OF });
  assert.equal(improvement.available, false);
  assert.equal(improvement.reason, NO_DATA_DIR);
  assert.equal(improvement.report, null);
  assert.ok(improvement.elements.some((e) => e.id === 'first_touch' && e.derived), 'the methods list is reference data and still shows');

  const state = buildWorkbenchState({ dir: null, asOfDate: AS_OF });
  assert.deepEqual(state.errors, []);
  const html = renderWorkbenchHtml(state, { nonce: 'n' });
  for (const id of ['market', 'engage', 'improve']) {
    const panel = html.slice(html.indexOf(`id="panel-${id}"`)).split('</section>\n')[0];
    assert.ok(panel.includes('No private data folder is attached.'), `${id} says there is no data folder`);
  }
  for (const api of ['/api/market-brief', '/api/market-import', '/api/engagement-plan', '/api/improve-verdict']) assert.ok(!html.includes(`data-api="${api}"`), `${api} form is not offered`);
  assert.match(html, /Method versions by element/);

  const api = handlers(null);
  refuses(() => api.marketBrief({ sector: 'hospitality', metro: 'Phoenix' }), /No private data folder/);
  refuses(() => api.marketImport(IMPORT), /No private data folder/);
  refuses(() => api.engagementPlan(planBody()), /No private data folder/);
  refuses(() => api.improveVerdict({ element: 'lead', key: 'lead-001', result: 'in_box_real', by: 'Pat Example' }), /No private data folder/);
});

// ---- Market intel ----------------------------------------------------------------------------------------------------------------------

test('market intel: listings a principal pastes are stored under their name, and the state and brief are built from them', () => {
  const dir = makeDir();
  assert.deepEqual(buildMarketIntelState({ dir }), { available: true, reason: null, listingCount: 0, newestSeenOn: null, submarkets: [] });
  const api = handlers(dir);
  const stored = api.marketImport(IMPORT);
  assert.deepEqual([stored.result.status, stored.result.added, stored.result.updated, stored.result.total, stored.result.by], ['STORED', 4, 0, 4, 'Pat Example']);
  const records = readJson(join(dir, LISTINGS_REL)).records;
  assert.equal(records.length, 4);
  assert.ok(records.every((r) => r.importedBy === 'Pat Example' && r.importedOn === AS_OF && r.seenOn === '2026-12-01' && r.source === 'crexi'));
  assert.deepEqual(buildMarketIntelState({ dir }), { available: true, reason: null, listingCount: 4, newestSeenOn: '2026-12-01', submarkets: ['North Phoenix'] });
  // With no date given, the day the principal looked defaults to today.
  assert.equal(api.marketImport({ ...IMPORT, seenOn: undefined, csv: csvOf([row(9)]) }).result.seenOn, AS_OF);

  const brief = api.marketBrief({ sector: 'hospitality', metro: 'Phoenix', submarket: 'north phoenix' });
  assert.equal(brief.result.place, 'North Phoenix');
  assert.equal(brief.headline, 'HAS AN OUTREACH-SAFE LINE');
  assert.match(brief.text, /Submarket brief — hospitality, North Phoenix/);
  const headings = brief.blocks.map((b) => b.heading);
  assert.deepEqual(headings, ['On the market now in North Phoenix (seen in the last 60 days)', 'Published benchmarks', 'Talking points', 'Gaps to fill', 'Caveat']);
  const measures = Object.fromEntries(brief.blocks[0].table.rows.map(([k, v]) => [k, v]));
  assert.match(measures['Asking basis per key'], /^median \$105,0\d\d \(range /);
  assert.equal(measures['Asking cap rate'], 'median 8.5%');
  assert.match(measures['Days on market'], /^median \d+$/);
  assert.match(measures['Price-cut share'], /^\d+%$/);
  const points = brief.blocks[2].items;
  assert.deepEqual(points.map((p) => p.badge), ['OUTREACH-SAFE', 'INTERNAL ONLY', 'INTERNAL ONLY']);
  assert.ok(brief.blocks[3].items.some((g) => /No current published benchmark/.test(g.text)));
  assert.match(brief.blocks[4].note, /not closed trades/);

  const thin = api.marketBrief({ sector: 'retail', metro: 'Austin' });
  assert.equal(thin.headline, 'NO OUTREACH-SAFE LINE YET');
  assert.match(thin.blocks.find((b) => b.heading === 'Talking points').note, /not enough comps/);

  // A stored file in the wrong shape is reported on the tab, not thrown.
  const broken = makeDir();
  put(broken, LISTINGS_REL, { schema: 1, records: 'nope' });
  const state = buildMarketIntelState({ dir: broken });
  assert.equal(state.available, false);
  assert.match(state.reason, /could not be read/);
});

test('market intel: the brief and the import validate their input, and a refused import names every bad row and stores nothing', () => {
  const dir = makeDir();
  const api = handlers(dir);
  refuses(() => api.marketBrief({ sector: 'industrial', metro: 'Phoenix' }), /sector must be one of/);
  refuses(() => api.marketBrief({ sector: 'retail' }), /metro is required/);
  refuses(() => api.marketBrief({ sector: 'retail', metro: 'Boise' }), /Unknown metro "Boise"/);
  refuses(() => api.marketBrief({ sector: 'retail', metro: 'Austin', submarket: 'x'.repeat(121) }), /submarket is longer than 120/);
  refuses(() => api.marketBrief({ sector: 'retail', metro: 'Austin', submarket: 'two\nlines' }), /one line of plain text/);
  refuses(() => api.marketBrief('sector=retail'), /JSON object/);

  refuses(() => api.marketImport({ ...IMPORT, by: '  ' }), /by is required/);
  refuses(() => api.marketImport({ ...IMPORT, by: 'x'.repeat(121) }), /by is longer than 120/);
  refuses(() => api.marketImport({ ...IMPORT, source: undefined }), /source is required/);
  refuses(() => api.marketImport({ ...IMPORT, source: 'costar_scrape' }), /source must be one of/);
  refuses(() => api.marketImport({ ...IMPORT, sector: 'office' }), /sector must be one of/);
  refuses(() => api.marketImport({ ...IMPORT, seenOn: '12/01/2026' }), /seenOn must be YYYY-MM-DD/);
  refuses(() => api.marketImport({ ...IMPORT, csv: undefined }), /csv is required/);
  refuses(() => api.marketImport({ ...IMPORT, csv: 'Listing URL,Asking Price' }), /No listing rows were found/);
  // The same 2 MiB cap as `outbound market listings-import`.
  refuses(() => api.marketImport({ ...IMPORT, csv: `${CSV}\n${'x'.repeat(MAX_LISTINGS_CSV_BYTES)}` }), /longer than|larger than 2 MiB/);
  refuses(() => api.marketImport({ ...IMPORT, csv: `${CSV}\n${'é'.repeat(MAX_LISTINGS_CSV_BYTES / 2)}` }), /larger than 2 MiB/);

  const bad = csvOf([row(1), row(2, { type: 'Office' }), row(3, { price: 10, keys: 100 }), `http://insecure.example/4,Hotel,"$9000000",90,,,no,Active,${HOSTILE}`]);
  let err;
  try { api.marketImport({ ...IMPORT, csv: bad }); } catch (e) { err = e; }
  assert.ok(err instanceof InputError);
  assert.match(err.message, /3 of 4 listing row\(s\) were refused\. Nothing was stored\./);
  assert.deepEqual(err.details.rowErrors.map((e) => e.row), [2, 3, 4]);
  assert.match(err.details.rowErrors[0].message, /sector must be one of/);
  assert.match(err.details.rowErrors[1].message, /not plausible/);
  assert.match(err.details.rowErrors[2].message, /https/);
  assert.deepEqual(err.details.blocks[0].table.rows.map((r) => r[0]), ['2', '3', '4']);
  assert.equal(readJson(join(dir, LISTINGS_REL), null), null, 'nothing was stored');
  // A listing dated after today is refused: nobody has looked at it yet.
  refuses(() => api.marketImport({ ...IMPORT, seenOn: '2027-01-01' }), /4 of 4 listing row/);
  // The handler factory works on its own with a fixed clock.
  assert.equal(createMarketHandlers({ dir, asOfDate: AS_OF, metros, now: NOW }).marketImport(IMPORT).result.total, 4);
});

// ---- Engagement plan -------------------------------------------------------------------------------------------------------------------

test('engagement plan: a pasted lead becomes a read-only plan with the next commands, and nothing in the data folder changes', () => {
  const dir = makeDir();
  const api = handlers(dir);
  api.marketImport(IMPORT);
  const before = snapshot(dir);

  const plan = api.engagementPlan(planBody({ ...LEAD, borrower: 'Invented Borrower LLC' }, { submarket: 'North Phoenix' }));
  assert.equal(plan.headline, 'WORTH A TOUCH');
  assert.equal(plan.result.track, 'engagement_plan');
  assert.equal(plan.result.evaluation.whoToContact.currentHolder, 'First Desert Community Bank');
  assert.match(plan.text, /Engagement plan — hospitality, Phoenix/);
  assert.deepEqual(plan.ignoredFields, ['borrower']);
  assert.deepEqual(plan.blocks.map((b) => b.heading.slice(0, 2)), ['1.', '2.', '3.', '4.', '5.', 'Fi']);
  const [who, worth, market, preview, next] = plan.blocks;
  assert.deepEqual(who.table.rows[0], ['Current holder', 'First Desert Community Bank']);
  assert.equal(who.table.rows[2][1], 'special assets');
  assert.equal(worth.items[0].badge, 'WORTH A TOUCH');
  assert.equal(market.items[0].badge, 'OUTREACH-SAFE');
  const body = preview.items.find((i) => i.pre).pre;
  assert.match(body, /asking a median of about \$105,000 a key/);
  for (const secret of ['Saguaro', 'First Desert', 'lead-001', '9500000', '9,500,000', 'Invented Borrower']) assert.ok(!`${preview.items[0].text} ${body}`.includes(secret), secret);
  assert.deepEqual(plan.commands, [
    "npm run outbound -- engage draft --account ACCOUNT_ID --lead-file PATH_TO_LEAD_JSON --submarket 'North Phoenix'",
    'npm run outbound -- draft approve --account ACCOUNT_ID --channel email --step STEP --by NAME',
    'npm run outbound -- mailbox draft --account ACCOUNT_ID --step STEP --by NAME',
    'npm run outbound -- mailbox sync',
  ]);
  assert.deepEqual(next.items.map((i) => i.copy), plan.commands);

  // A lead that is out of the box is held: no preview and no draft command.
  const held = api.engagementPlan(planBody({ ...LEAD, balance: 400_000 }));
  assert.equal(held.headline, 'HELD');
  assert.equal(held.result.preview, null);
  assert.ok(held.blocks[1].items.some((i) => i.badge === 'HOLD OUT_OF_BOX'));
  assert.match(held.blocks[3].note, /No preview/);
  assert.ok(held.commands.every((c) => !/engage draft|draft approve|mailbox/.test(c)), held.commands.join(' | '));
  // With no comps for the place, the first command is the import that would give the message a figure.
  const noComps = api.engagementPlan(planBody({ ...LEAD, metro: 'Austin' }, { seat: 'broker' }));
  assert.match(noComps.commands[0], /^npm run outbound -- market listings-import --from-file PATH_TO_LISTINGS_CSV --by NAME --source SOURCE --sector hospitality --metro 'Austin'$/);
  assert.match(noComps.commands[1], /engage draft .* --seat broker$/);

  assert.deepEqual(snapshot(dir), before, 'the plan stores nothing: no draft, no report, no audit line');
  assert.ok(!existsSync(join(dir, 'drafts')));
});

test('engagement plan: the pasted lead is validated, and what the browser typed is quoted before it reaches a command', () => {
  const api = handlers(makeDir());
  refuses(() => api.engagementPlan({}), /leadJson is required/);
  refuses(() => api.engagementPlan({ leadJson: '{nope' }), /not valid JSON/);
  refuses(() => api.engagementPlan({ leadJson: '"just a string"' }), /The lead must be a JSON object/);
  refuses(() => api.engagementPlan({ leadJson: '[]' }), /The lead must be a JSON object/);
  refuses(() => api.engagementPlan(planBody({ ...LEAD, sector: 'office' })), /sector must be one of/);
  refuses(() => api.engagementPlan(planBody({ ...LEAD, metro: undefined })), /metro is required/);
  refuses(() => api.engagementPlan(planBody({ ...LEAD, metro: 'Boise' })), /Unknown metro "Boise"/);
  refuses(() => api.engagementPlan(planBody({ ...LEAD, balance: '9.5M' })), /balance must be a non-negative number/);
  refuses(() => api.engagementPlan(planBody({ ...LEAD, maturityDate: '02/15/2027' })), /maturityDate must be YYYY-MM-DD/);
  refuses(() => api.engagementPlan(planBody({ ...LEAD, ownershipInput: 'First Desert' })), /ownershipInput must be a JSON object/);
  refuses(() => api.engagementPlan(planBody({ ...LEAD, ownershipInput: { foreclosedToLender: 'yes' } })), /true or false/);
  refuses(() => api.engagementPlan(planBody(LEAD, { seat: 'wholesaler' })), /seat must be one of/);
  refuses(() => api.engagementPlan({ leadJson: `{"pad":"${'x'.repeat(MAX_LEAD_JSON_CHARS)}"}` }), /leadJson is longer than 20000/);

  // A lead file may be a list (the first is planned), and reference numbers typed as numbers are kept as text.
  const parsed = parseLead(JSON.stringify([{ ...LEAD, id: 42 }]));
  assert.equal(parsed.lead.id, '42');
  assert.equal(parsed.lead.ownershipInput.fdicCert, '12345');
  assert.deepEqual(parsed.ignoredFields, []);

  assert.equal(shellQuote("it's"), `'it'\\''s'`);
  const nasty = "x'; rm -rf ~; echo '";
  const plan = api.engagementPlan(planBody(LEAD, { submarket: nasty }));
  for (const c of plan.commands.filter((x) => x.includes('--submarket'))) {
    assert.ok(c.includes(`--submarket 'x'\\''; rm -rf ~; echo '\\'''`), c);
  }
  assert.ok(plan.commands.some((c) => c.includes('--submarket')));
  const cmds = nextCommands({ plan: plan.result, submarket: '$(whoami) `id`', seat: 'broker' }).commands;
  assert.ok(cmds.every((c) => !c.includes('--submarket') || c.includes("--submarket '$(whoami) `id`'")), cmds.join(' | '));
});

// ---- Improvement -----------------------------------------------------------------------------------------------------------------------

test('improvement: a verdict is recorded under a principal\'s name and shows on the scoreboard; building the scoreboard writes nothing', () => {
  const dir = makeDir();
  const api = handlers(dir);
  const empty = buildImprovementState({ dir, asOfDate: AS_OF });
  assert.equal(empty.available, true);
  assert.equal(empty.report.elements.length, empty.elements.length);
  assert.ok(empty.report.unmeasured.includes('lead'));

  const rec = api.improveVerdict({ element: 'lead', key: ' lead-001 ', result: 'in_box_real', by: 'Pat Example', extra: 'dropped' });
  assert.equal(rec.headline, 'RECORDED');
  assert.deepEqual([rec.result.element, rec.result.key, rec.result.result, rec.result.version, rec.result.by, rec.result.date], ['lead', 'lead-001', 'in_box_real', 'v1', 'Pat Example', AS_OF]);
  api.improveVerdict({ element: 'lead', key: 'lead-002', result: 'out_of_box', by: 'Pat Example' });
  assert.equal(readJsonl(join(dir, LEDGER_REL)).length, 2);

  const before = snapshot(dir);
  const state = buildImprovementState({ dir, asOfDate: AS_OF });
  const lead = state.report.elements.find((e) => e.id === 'lead');
  assert.deepEqual([lead.overall.cases, lead.overall.good, lead.overall.rate, lead.overall.pending], [2, 1, 0.5, 0]);
  assert.equal(lead.comparison.status, 'NO_CHALLENGER');
  const html = renderWorkbenchHtml(buildWorkbenchState({ dir, asOfDate: AS_OF }), { nonce: 'n' });
  assert.deepEqual(snapshot(dir), before, 'no report file and no audit line is written by loading the page');
  assert.ok(!existsSync(join(dir, 'reports')));

  const panel = html.slice(html.indexOf('id="panel-improve"'));
  assert.match(panel, /<caption>Finding properties: results by method version<\/caption>/);
  assert.match(panel, /<th scope="row">v1 <span class="muted">champion<\/span><\/th><td>2<\/td><td>1<\/td><td>50%<\/td><td>0<\/td>/);
  assert.match(panel, /NO CHALLENGER<\/span> No challenger is running/);
  assert.match(panel, /For a principal to decide:<\/strong> nothing today/);
  assert.match(panel, /No cases yet\. Truth comes from: /);
  assert.match(panel, /data-api="\/api\/improve-verdict"/);
  // Derived elements show no form: first_touch is not an option, and the page says why.
  assert.ok(!/<option value="first_touch"/.test(panel));
  assert.match(panel, /First touch \(first_touch\) takes no verdict by hand/);
  assert.match(panel, /<option value="lead" data-results="\[&quot;in_box_real&quot;,&quot;out_of_box&quot;,&quot;not_real&quot;,&quot;duplicate&quot;\]" data-versions="\[\]">/);
});

test('improvement: the verdict form refuses an unknown element or result, a derived element, a missing name or key, and a guessed version', () => {
  const dir = makeDir();
  const api = handlers(dir);
  const ok = { element: 'ownership', key: 'lead-001', result: 'right', by: 'Pat Example' };
  refuses(() => api.improveVerdict({ ...ok, element: 'vibes' }), /element must be one of: lead, ownership/);
  refuses(() => api.improveVerdict({ ...ok, element: '__proto__' }), /element must be one of/);
  refuses(() => api.improveVerdict({ ...ok, result: 'in_box_real' }), /result must be one of: right, wrong_holder, wrong_seat, sold_or_paid_off/);
  refuses(() => api.improveVerdict({ ...ok, element: 'first_touch', result: 'replied' }), /worked out from the touch log\. It takes no verdict by hand/);
  refuses(() => api.improveVerdict({ ...ok, by: '' }), /by is required/);
  refuses(() => api.improveVerdict({ ...ok, by: 'x'.repeat(121) }), /by is longer than 120/);
  refuses(() => api.improveVerdict({ ...ok, key: undefined }), /key is required/);
  refuses(() => api.improveVerdict({ ...ok, key: 'two\nlines' }), /one line of plain text/);
  refuses(() => api.improveVerdict({ ...ok, version: 'v9' }), /version must be one of: v1/);
  refuses(() => api.improveVerdict({ ...ok, result: 7 }), /result must be a string/);
  assert.deepEqual(readJsonl(join(dir, LEDGER_REL)), [], 'a refused verdict leaves the ledger untouched');

  // While a challenger runs the version is never guessed.
  const root = rootWithChallenger('ownership');
  const racing = createImproveHandlers({ dir, root, now: NOW });
  refuses(() => racing.improveVerdict(ok), /ownership has a challenger running\. version is required: v1 or v2/);
  refuses(() => racing.improveVerdict({ ...ok, version: 'v3' }), /version must be one of: v1, v2/);
  assert.equal(racing.improveVerdict({ ...ok, version: 'v2' }).result.version, 'v2');
  const state = buildImprovementState({ dir, asOfDate: AS_OF, root });
  const ownership = state.report.elements.find((e) => e.id === 'ownership');
  assert.equal(ownership.comparison.status, 'TOO_FEW');
  assert.deepEqual(state.elements.find((e) => e.id === 'ownership').versions, ['v1', 'v2']);
  const html = renderWorkbenchHtml({ ...buildWorkbenchState({ dir, asOfDate: AS_OF }), improvement: state }, { nonce: 'n' });
  assert.match(html, /<th scope="row">v2 <span class="muted">challenger<\/span><\/th><td>1<\/td><td>1<\/td><td>100%<\/td>/);
  assert.match(html, /data-versions="\[&quot;v1&quot;,&quot;v2&quot;\]"/);
  assert.match(html, /v2 on 50% of cases/);

  // A methods file that does not validate is reported on the tab, not thrown.
  const badRoot = makeDir();
  put(badRoot, 'methods.json', { review: {}, elements: {} });
  const brokenState = buildImprovementState({ dir, asOfDate: AS_OF, root: badRoot });
  assert.equal(brokenState.available, false);
  assert.match(brokenState.reason, /methods file could not be read/);
});

// ---- Escaping and what the workbench can and cannot do --------------------------------------------------------------------------------------

test('hostile strings from a listing, a lead or the methods file never reach the page as markup', () => {
  const dir = makeDir();
  const listing = { id: 'a'.repeat(24), sector: 'hospitality', metro: '38060', submarket: HOSTILE, source: 'crexi', url: 'https://www.crexi.com/properties/1/x', status: 'active', seenOn: '2026-12-01', askingPrice: 10_000_000, size: 100, capRate: null, daysOnMarket: null, priceReduced: false };
  put(dir, LISTINGS_REL, { schema: 1, records: [listing, { ...listing, id: 'b'.repeat(24), submarket: '"><script>alert(1)</script>' }] });
  const state = buildWorkbenchState({ dir, asOfDate: AS_OF });
  assert.ok(state.marketIntel.submarkets.includes(HOSTILE));
  const evilElement = { ...state.improvement.elements[0], id: 'x"><script>alert(2)</script>', label: HOSTILE, truth: '</td><script>alert(3)</script>', results: ['<b>r</b>'], good: ['<b>r</b>'] };
  const evilReport = { ...state.improvement.report, toDecide: ['lead'], elements: state.improvement.report.elements.map((e) => (e.id === 'lead' ? { ...e, label: HOSTILE, comparison: { status: 'CHALLENGER_AHEAD', message: '<script>alert(4)</script>' } } : e)) };
  const html = renderWorkbenchHtml({ ...state, improvement: { ...state.improvement, elements: [evilElement, ...state.improvement.elements], methodsText: '</pre><script>alert(5)</script>', report: evilReport } }, { nonce: 'n' });
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(!html.includes('<img src=x'));
  assert.equal((html.match(/<script/g) ?? []).length, 1, 'the only script element is the nonce\'d one');
  assert.ok(!/<b>r<\/b>/.test(html));

  // A lead is never rendered by the server; its strings come back as JSON data and the browser script writes them as text only.
  const plan = handlers(dir).engagementPlan(planBody({ ...LEAD, label: HOSTILE, ownershipInput: { recordedLender: '<script>alert(6)</script> Bank' } }));
  assert.equal(plan.result.evaluation.whoToContact.currentHolder, '<script>alert(6)</script> Bank');
  assert.doesNotMatch(CLIENT_JS, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function|DOMParser|srcdoc/);
  assert.match(CLIENT_JS, /textContent/);
});

test('the workbench has no handler that writes a draft, approves or reaches Gmail, and exactly two routes write to the data folder', () => {
  const api = handlers(makeDir());
  assert.deepEqual(Object.keys(api).sort(), ['engagementPlan', 'improveVerdict', 'linkedin', 'lint', 'marketBrief', 'marketImport', 'ownership', 'screen']);
  assert.deepEqual(Object.values(WORKBENCH_ROUTES).map((r) => r.handler).sort(), Object.keys(api).sort(), 'every handler is routed and every route has a handler');
  for (const [path, r] of Object.entries(WORKBENCH_ROUTES)) {
    assert.equal(typeof api[r.handler], 'function', path);
    assert.doesNotMatch(`${path} ${r.handler}`, /draft|approv|gmail|mailbox|send|sweep|guard/i, path);
  }
  assert.deepEqual(Object.entries(WORKBENCH_ROUTES).filter(([, r]) => r.writes).map(([path, r]) => [path, r.writes]), [['/api/market-import', LISTINGS_REL], ['/api/improve-verdict', LEDGER_REL]]);
  assert.ok(Object.entries(WORKBENCH_ROUTES).every(([path, r]) => r.maxBodyBytes === (path === '/api/market-import' ? MARKET_IMPORT_MAX_BODY_BYTES : MAX_BODY_BYTES)));

  // The modules behind the tabs import only what they show. src/engagement.mjs also exports the draft writer; it is never imported here.
  const ALLOWED = {
    'src/workbench-input.mjs': ['./sourcing.mjs', './cre-veteran.mjs'],
    'src/workbench-html.mjs': ['./workbench-input.mjs'],
    'src/workbench-client.mjs': [],
    'src/workbench-market.mjs': ['node:path', './store.mjs', './sourcing.mjs', './market-intel.mjs', './workbench-input.mjs', './workbench-html.mjs'],
    'src/workbench-engagement.mjs': ['./sourcing.mjs', './cre-veteran.mjs', './rules.mjs', './engagement.mjs', './workbench-input.mjs', './workbench-html.mjs'],
    'src/workbench-improve.mjs': ['node:path', './store.mjs', './improve.mjs', './workbench-input.mjs', './workbench-html.mjs'],
  };
  const importsOf = (text) => [...text.matchAll(/^import\s+(?:\{([^}]*)\}\s+from\s+)?'([^']+)';/gms)].map((m) => ({ names: (m[1] ?? '').split(',').map((s) => s.trim()).filter(Boolean), from: m[2] }));
  for (const [rel, allowed] of Object.entries(ALLOWED)) {
    const text = readFileSync(join(REPO, rel), 'utf8');
    const imports = importsOf(text);
    assert.deepEqual(imports.map((i) => i.from), allowed, rel);
    assert.equal((text.match(/^import\b/gm) ?? []).length, allowed.length, `${rel}: every import statement was read`);
    assert.doesNotMatch(text, /\bimport\s*\(|\brequire\s*\(/, `${rel}: no dynamic loading`);
    assert.doesNotMatch(text, /writeFileSync|appendFileSync|mkdirSync|renameSync|rmSync|unlinkSync|node:https?|node:net|node:child_process/, `${rel}: no direct file write, network or process`);
    // The only fetch anywhere is the browser script posting a form to its own same-origin route.
    assert.deepEqual(text.match(/\bfetch\([^,)]*/g) ?? [], rel === 'src/workbench-client.mjs' ? ['fetch(form.dataset.api'] : [], `${rel}: fetch`);
    const names = imports.flatMap((i) => i.names);
    assert.ok(names.every((n) => !/writeEngagementDraft|approveDraft|runDrafter|createGmailDraft|writeJson|writeText|appendJsonl|audit\b|runImprovementReport/.test(n)), `${rel}: ${names.join(', ')}`);
  }
  const engagement = importsOf(readFileSync(join(REPO, 'src/workbench-engagement.mjs'), 'utf8')).find((i) => i.from === './engagement.mjs');
  assert.deepEqual(engagement.names, ['planEngagement', 'renderEngagementPlan']);
  const shell = importsOf(readFileSync(join(REPO, 'src/sourcer-workbench.mjs'), 'utf8')).map((i) => i.from);
  assert.ok(shell.every((from) => !/(?:engagement|improve|market-intel|draft|mailbox|gmailsend|sendgate|guard|store)\.mjs$/.test(from) || from.startsWith('./workbench-')), shell.join(', '));
});

// ---- Over HTTP, once -------------------------------------------------------------------------------------------------------------------

test('over HTTP: the three tabs are served, their routes answer, and the writing routes keep the same origin, host, method and size checks', async () => {
  const dir = makeDir();
  const server = createWorkbenchServer({ dir, asOfDate: AS_OF, now: NOW });
  await new Promise((r) => server.listen(0, r));
  const port = server.address().port;
  try {
    assert.equal(server.address().address, '127.0.0.1');
    const page = await call(port);
    assert.equal(page.status, 200);
    for (const label of ['Market Intel', 'Engagement Plan', 'Improvement']) assert.ok(page.text.includes(`>${label}</button>`), label);
    for (const api of ['/api/market-brief', '/api/market-import', '/api/engagement-plan', '/api/improve-verdict']) assert.ok(page.text.includes(`data-api="${api}"`), api);
    assert.match(page.text, /Nothing on this tab is fetched from Crexi, LoopNet, CoStar or any other listing site/);
    assert.match(page.text, /The workbench never writes a draft, approves one, or touches Gmail/);
    assert.match(page.text, /never edits methods\.json and never promotes a challenger/);
    assert.doesNotMatch(page.text, /https?:\/\//);
    const nonce = /script-src 'nonce-([^']+)'/.exec(page.headers['content-security-policy'])[1];
    assert.equal((page.text.match(/<script/g) ?? []).length, 1);
    assert.ok(page.text.includes(`<script nonce="${nonce}">`));

    // The writing routes refuse what the read-only ones refuse.
    for (const path of ['/api/market-import', '/api/improve-verdict', '/api/market-brief', '/api/engagement-plan']) {
      assert.equal((await post(port, path, IMPORT, { Origin: 'https://evil.example' })).status, 403, `${path} cross-origin`);
      assert.equal((await call(port, { method: 'POST', path, headers: { 'Content-Type': 'text/plain', Origin: `http://127.0.0.1:${port}` }, body: JSON.stringify(IMPORT) })).status, 415, `${path} not JSON`);
      assert.equal((await call(port, { path })).status, 405, `${path} GET`);
      assert.equal((await call(port, { method: 'POST', path, headers: { Host: `evil.example:${port}`, 'Content-Type': 'application/json' }, body: '{}' })).status, 421, `${path} other host`);
    }
    // A request with no Origin (another local process, not the page) may read but may not write.
    const bare = (path) => call(port, { method: 'POST', path, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(IMPORT) });
    for (const path of ['/api/market-import', '/api/improve-verdict']) assert.equal((await bare(path)).status, 403, `${path} with no Origin`);
    for (const path of ['/api/market-brief', '/api/engagement-plan']) assert.notEqual((await bare(path)).status, 403, `${path} with no Origin`);
    assert.equal(readJson(join(dir, LISTINGS_REL), null), null);

    const refused = await post(port, '/api/market-import', { ...IMPORT, csv: csvOf([row(1), row(2, { type: 'Office' })]) });
    assert.equal(refused.status, 400);
    assert.equal(refused.json.ok, false);
    assert.match(refused.json.error, /1 of 2 listing row\(s\) were refused/);
    assert.deepEqual(refused.json.data.rowErrors.map((e) => e.row), [2]);
    assert.equal((await post(port, '/api/market-import', { ...IMPORT, by: '' })).json.error, 'by is required.');

    // Body size: the import route takes a pasted sheet larger than the 64 KiB the other routes allow, up to its own cap.
    const big = csvOf(Array.from({ length: 900 }, (_, i) => row(i + 1)));
    assert.ok(Buffer.byteLength(JSON.stringify({ ...IMPORT, csv: big })) > MAX_BODY_BYTES);
    const stored = await post(port, '/api/market-import', { ...IMPORT, csv: big });
    assert.equal(stored.status, 200);
    assert.equal(stored.json.data.result.total, 900);
    const tooBigForBrief = await post(port, '/api/market-brief', { sector: 'hospitality', metro: 'Phoenix', pad: 'x'.repeat(MAX_BODY_BYTES) }).catch((e) => ({ status: 'reset', error: e }));
    assert.ok(tooBigForBrief.status === 400 || tooBigForBrief.status === 'reset', `oversize brief body refused (${tooBigForBrief.status})`);
    const tooBigForImport = await post(port, '/api/market-import', { ...IMPORT, csv: 'x'.repeat(MARKET_IMPORT_MAX_BODY_BYTES) }).catch((e) => ({ status: 'reset', error: e }));
    assert.ok(tooBigForImport.status === 400 || tooBigForImport.status === 'reset', `oversize import body refused (${tooBigForImport.status})`);
    assert.equal(readJson(join(dir, LISTINGS_REL)).records.length, 900);

    const brief = await post(port, '/api/market-brief', { sector: 'hospitality', metro: 'Phoenix', submarket: 'North Phoenix' });
    assert.equal(brief.status, 200);
    assert.equal(brief.json.data.headline, 'HAS AN OUTREACH-SAFE LINE');
    assert.equal((await post(port, '/api/market-brief', { sector: 'industrial', metro: 'Phoenix' })).status, 400);

    const plan = await post(port, '/api/engagement-plan', planBody({ ...LEAD, label: HOSTILE }, { submarket: 'North Phoenix' }));
    assert.equal(plan.status, 200);
    assert.match(plan.headers['content-type'], /^application\/json/);
    assert.equal(plan.headers['x-content-type-options'], 'nosniff');
    assert.equal(plan.json.data.headline, 'WORTH A TOUCH');
    assert.equal((await post(port, '/api/engagement-plan', { leadJson: '{nope' })).status, 400);
    assert.ok(!existsSync(join(dir, 'drafts')), 'no draft was written');

    const verdict = await post(port, '/api/improve-verdict', { element: 'lead', key: 'lead-001', result: 'in_box_real', by: 'Pat Example' });
    assert.equal(verdict.status, 200);
    assert.equal(verdict.json.data.result.version, 'v1');
    const derived = await post(port, '/api/improve-verdict', { element: 'first_touch', key: 'acme-bank:2', result: 'replied', by: 'Pat Example' });
    assert.equal(derived.status, 400);
    assert.match(derived.json.error, /takes no verdict by hand/);
    assert.equal((await post(port, '/api/improve-verdict', { element: 'lead', key: 'lead-001', result: 'meeting', by: 'Pat Example' })).status, 400);

    // A reload shows what the forms just wrote: the page's live tabs are rebuilt per request.
    const reloaded = await call(port);
    assert.match(reloaded.text, /900 listing\(s\) on file, newest seen 2026-12-01\./);
    assert.match(reloaded.text, /<th scope="row">v1 <span class="muted">champion<\/span><\/th><td>1<\/td><td>1<\/td><td>100%<\/td><td>0<\/td>/);
    assert.ok(!reloaded.text.includes('<img src=x'));
    assert.deepEqual(readdirSync(dir).sort(), ['audit.jsonl', 'improve', 'market-evidence'], 'only the listings store, the verdict ledger and the audit log were written');
  } finally {
    await new Promise((r) => server.close(r));
  }
});
