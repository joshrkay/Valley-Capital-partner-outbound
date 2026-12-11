// Deal Desk console, the pages (src/console/*.mjs): every page renders with data, with an empty folder and with none; the Path, the
// generated sign-off form, the graph drawing and search; nothing stored reaches the page as markup; loading a page writes nothing.
// A FAKE pipeline and roster stand in for src/graph/pipeline.mjs and src/agent-team.mjs (test/console-kit.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeDir } from './kit.mjs';
import { DAY, NOW, HOSTILE, EXACT_BALANCE, GRAPH, waitingThread, runningThread, fakePipeline, fakeTeam, seedDir, snapshot } from './console-kit.mjs';
import { createConsoleContext, balanceBand, humanize, gateProblems, leadRows, searchAll, NO_PIPELINE } from '../src/console/data.mjs';
import { renderConsolePage } from '../src/console/server.mjs';
import { layoutGraph, renderGraphSvg } from '../src/console/graph-svg.mjs';
import { countsByNode } from '../src/console/agents.mjs';
import { filterAndSort, parseLeadQuery } from '../src/console/leads.mjs';
import { gateForm } from '../src/console/lead-record.mjs';
import { conversationPath, sequenceState } from '../src/console/accounts.mjs';
import { summary, pathBar } from '../src/console/parts.mjs';
import { NAV } from '../src/console/layout.mjs';

const PAGES = ['/', '/search', '/leads', '/accounts', '/conversations', '/dealrooms', '/market', '/agents', '/reports'];
const RECORDS = ['/leads/th-1', '/leads/th-2', '/accounts/acme-bank', '/conversations/acme-bank', '/dealrooms/deal-1'];
const ctxFor = (dir, over = {}) => createConsoleContext({ dir, asOfDate: DAY, pipeline: fakePipeline(), team: fakeTeam(), now: NOW, ...over });
const page = async (ctx, path, query = '') => renderConsolePage(ctx, path, { query });
const count = (html, re) => (html.match(re) ?? []).length;
// What a browser would treat as markup from the hostile string: its tag, or an attribute broken out of.
const assertEscaped = (html, where) => {
  assert.ok(!html.includes('<img src=x'), `${where}: a stored string reached the page as a tag`);
  assert.ok(!/onerror=alert\(1\)>"/.test(html), `${where}: a stored quote reached the page unescaped`);
};

test('every page renders with seeded data: one h1, landmarks, the answer first and one "what next"', async () => {
  const { dir } = seedDir();
  const ctx = ctxFor(dir);
  for (const path of [...PAGES, ...RECORDS]) {
    const r = await page(ctx, path, path === '/search' ? 'q=acme' : '');
    assert.equal(r.status, 200, path);
    assert.equal(count(r.html, /<h1[ >]/g), 1, `${path}: exactly one h1`);
    assert.equal(count(r.html, /<main /g), 1, path);
    assert.match(r.html, /<header class="global" role="banner">/, path);
    assert.match(r.html, /<nav class="objects" aria-label="Objects">/, path);
    assert.match(r.html, /class="skip" href="#main"/, path);
    assert.equal(count(r.html, /<p class="answer">/g), 1, `${path}: one answer line`);
    assert.equal(count(r.html, /<strong>What next:<\/strong>/g), 1, `${path}: one what-next`);
    assert.ok(r.html.indexOf('<p class="answer">') < r.html.indexOf('class="card'), `${path}: the answer comes before the detail`);
    assert.match(r.html, /nonce="test-nonce"/, path);
    assert.ok(!/ style="/.test(r.html), `${path}: no inline style attribute (the CSP would block it)`);
    // A source address may be shown as plain text (where to read a figure); nothing may be fetched or linked off this machine.
    assert.ok(!/<script[^>]*\ssrc=|<link[ >]|<img[ >]|<iframe|@import|url\((?!#)|(?:href|src|action)="(?:https?:)?\/\//.test(r.html), `${path}: nothing is loaded from the network`);
    assertEscaped(r.html, path);
  }
});

test('with no data folder, or an empty one, every page still renders and says how to get the first lead in', async () => {
  for (const [name, ctx] of [['no folder', ctxFor(null)], ['empty folder', ctxFor(makeDir())], ['no pipeline, no roster', createConsoleContext({ dir: makeDir(), asOfDate: DAY, now: NOW })], ['nothing at all', createConsoleContext({ asOfDate: DAY })]]) {
    for (const path of [...PAGES, '/leads/th-1']) {
      const r = await page(ctx, path);
      assert.equal(r.status, 200, `${name} ${path}`);
      assert.equal(count(r.html, /<h1[ >]/g), 1, `${name} ${path}`);
    }
    for (const path of ['/accounts/acme-bank', '/conversations/acme-bank', '/dealrooms/deal-1', '/nowhere', '/leads/%E0%A4%A']) assert.equal((await page(ctx, path)).status, 404, `${name} ${path}`);
  }
  const empty = ctxFor(makeDir(), { pipeline: fakePipeline([]) });
  assert.match((await page(empty, '/')).html, /No leads yet\./);
  assert.match((await page(empty, '/leads')).html, /To get the first lead in: open Leads and use &quot;New lead&quot;/);
  assert.match((await page(empty, '/dealrooms')).html, /dataroom open --deal ID/);
  const bare = createConsoleContext({ dir: makeDir(), asOfDate: DAY });
  assert.ok((await page(bare, '/leads')).html.includes(NO_PIPELINE), 'the leads page says the pipeline is not available yet');
  assert.match((await page(bare, '/agents')).html, /The agent team is not available yet\./);
  assert.match((await page(bare, '/')).html, /Sign-offs: not available yet/);
  assert.throws(() => createConsoleContext({ dir: new URL('..', import.meta.url).pathname }), /inside the repository/);
  assert.throws(() => createConsoleContext({ asOfDate: 'today' }), /YYYY-MM-DD/);
});

test('a pipeline or roster that throws is reported on the page, and the other pages carry on', async () => {
  const broken = { describeGraph: () => { throw new Error('graph exploded'); }, listThreads: async () => { throw new Error('store unreadable'); }, getThread: async () => { throw new Error('store unreadable'); } };
  const ctx = createConsoleContext({ dir: seedDir().dir, asOfDate: DAY, pipeline: broken, team: { loadAgentTeam: () => { throw new Error('roster missing'); } }, now: NOW });
  for (const path of PAGES) assert.equal((await page(ctx, path)).status, 200, path);
  assert.match((await page(ctx, '/')).html, /could not be read: store unreadable/);
  assert.match((await page(ctx, '/agents')).html, /graph exploded/);
  assert.match((await page(ctx, '/agents')).html, /roster missing/);
  assert.match((await page(ctx, '/leads/th-1')).html, /This lead cannot be shown right now\./);
  assert.match((await page(ctx, '/accounts')).html, /Acme Community Bank/, 'accounts do not depend on the pipeline');
});

test('the header counts what is waiting on a principal and marks the current object; Home lists each waiting lead with its question', async () => {
  const ctx = ctxFor(seedDir().dir);
  const home = (await page(ctx, '/')).html;
  assert.match(home, /<a class="waiting some" href="\/#waiting">1 waiting on you<\/a>/);
  assert.match(home, /1 lead\(s\) are waiting on your sign-off\./);
  assert.match(home, /Confirm the holder:<\/strong> Is this the holder of the debt\?/);
  assert.match(home, /href="\/leads\/th-1">Open the lead and answer<\/a>/);
  assert.match(home, /Act today/);
  assert.match(home, /Replies awaiting your response/);
  assert.match(home, /Deals in the data room/);
  assert.match(home, /LATER: found the holder/, 'recent agent activity');
  for (const [id, label, href] of NAV) {
    const html = (await page(ctx, href)).html;
    assert.equal(count(html, /aria-current="page"/g) >= 1, true, id);
    assert.ok(html.includes(`<a href="${href}" aria-current="page">${label}</a>`), `${id} is marked current on its own page`);
  }
  assert.deepEqual(NAV.map((n) => n[1]), ['Home', 'Leads', 'Accounts', 'Conversations', 'Deals', 'Market', 'Agents', 'Reports']);
  const none = (await page(ctxFor(seedDir().dir, { pipeline: fakePipeline([runningThread()]) }), '/')).html;
  assert.match(none, /Nothing is waiting on you/);
});

test('Leads: threads and data-folder leads in one list, filtered and sorted from the address, with no exact balance', async () => {
  const ctx = ctxFor(seedDir().dir);
  const html = (await page(ctx, '/leads')).html;
  for (const h of ['Name', 'Sector', 'Metro', 'Who holds it', 'Stage', 'Urgency', 'Waiting on']) assert.match(html, new RegExp(`<th scope="col"[^>]*><a href="[^"]*">${h}`), h);
  assert.match(html, /<th scope="row"><a href="\/leads\/th-1">Desert Inn/);
  assert.match(html, /Canyon Suites/, 'a lead from the data folder the agents have not started');
  assert.match(html, /Not started/);
  assert.match(html, /Confirm the holder — <a href="\/leads\/th-1">Open to sign off<\/a>/, 'the gate is named in words, not by its id');
  assert.ok(!html.includes('ownership_gate'), 'no raw gate id in the list');
  for (const exact of [String(EXACT_BALANCE), EXACT_BALANCE.toLocaleString('en-US')]) {
    assert.ok(!html.includes(exact), 'no exact balance in the list');
    assert.ok(!(await page(ctx, '/')).html.includes(exact), 'no exact balance on Home');
  }
  assert.ok(html.indexOf('Desert Inn') < html.indexOf('Canyon Suites'), 'what is waiting on a principal is listed first');
  const sorted = (await page(ctx, '/leads', 'sort=name&dir=desc')).html;
  assert.match(sorted, /aria-sort="descending"/);
  assert.ok(sorted.indexOf('>Mesa Apartments<') < sorted.indexOf('>Canyon Suites<'));
  const filtered = (await page(ctx, '/leads', 'status=running')).html;
  assert.ok(filtered.includes('Mesa Apartments') && !filtered.includes('<th scope="row">Canyon Suites'));
  assert.match((await page(ctx, '/leads', 'q=zzzz')).html, /No lead matches these filters/);
  const bad = (await page(ctx, '/leads', `sort=${encodeURIComponent(HOSTILE)}&status=nope`)).html;
  assert.match(bad, /is not one this list knows, so it was ignored/);
  assertEscaped(bad, 'a hostile filter value');
  // The pure pieces.
  const f = parseLeadQuery(new URLSearchParams('sector=retail&sort=bogus&dir=sideways'));
  assert.deepEqual([f.sector, f.sort, f.dir, f.problems.length], ['retail', null, 'asc', 2]);
  const rows = leadRows({ threads: [], deskLeads: [{ id: 'a', label: 'B', sector: 'retail', timing: { urgency: 'high' } }, { id: 'b', label: 'A', sector: 'retail', timing: { urgency: 'urgent' } }], labelOf: humanize });
  assert.deepEqual(filterAndSort(rows, parseLeadQuery(new URLSearchParams(''))).map((r) => r.name), ['A', 'B'], 'most urgent first by default');
  assert.deepEqual(filterAndSort(rows, parseLeadQuery(new URLSearchParams('sort=name&dir=desc'))).map((r) => r.name), ['B', 'A']);
  assert.match(html, /data-api="\/api\/lead-start"/);
  assert.match(html, /<option value="cmbs-002">Canyon Suites/, 'the New lead form offers the unstarted data-folder lead');
});

test('the lead record: highlights with a balance BAND, the Path from thread.path, tabs, activity newest first and the cost', async () => {
  const ctx = ctxFor(seedDir().dir);
  const html = (await page(ctx, '/leads/th-1')).html;
  const head = html.slice(html.indexOf('<header class="highlights">'), html.indexOf('</header>', html.indexOf('<header class="highlights">')));
  assert.match(head, /<dt>Balance<\/dt><dd>\$5M to \$10M<\/dd>/);
  assert.ok(!head.includes(EXACT_BALANCE.toLocaleString('en-US')), 'the header never carries the exact balance');
  assert.match(head, /<dt>Sector<\/dt><dd>Hospitality<\/dd>/);
  assert.match(head, /<dt>Who holds it<\/dt><dd>Acme Community Bank<\/dd>/);
  assert.match(head, /<dt>Seat to approach<\/dt><dd>Special assets<\/dd>/);
  assert.match(head, /Urgent/);
  assert.ok(html.includes(`$${EXACT_BALANCE.toLocaleString('en-US')}`), 'the exact balance is in the body of the record');
  // The Path: one step per entry of thread.path, in order, each with its state in words; only the current one carries aria-current.
  const path = html.slice(html.indexOf('<ol class="path">'), html.indexOf('</ol>', html.indexOf('<ol class="path">')));
  assert.deepEqual([...path.matchAll(/<li class="(\w+)"/g)].map((m) => m[1]), waitingThread().path.map((s) => s.status));
  assert.deepEqual([...path.matchAll(/class="path-state">([^<]+)</g)].map((m) => m[1]), ['Done', 'Now', 'To come', 'On hold', 'Skipped']);
  assert.equal(count(path, /aria-current="step"/g), 1);
  assert.match(path, /<li class="current" aria-current="step"><span class="path-label">Who owns it /);
  // Tabs, keyboard-operable: one tablist, three tabs wired to three panels, only the selected one in the tab order.
  assert.equal(count(html, /role="tablist"/g), 1);
  assert.deepEqual([...html.matchAll(/role="tab" id="lead-tab-(\w+)" aria-controls="lead-panel-\1" aria-selected="(\w+)" tabindex="(-?\d)"/g)].map((m) => m.slice(1)), [['details', 'true', '0'], ['related', 'false', '-1'], ['activity', 'false', '-1']]);
  assert.equal(count(html, /role="tabpanel"/g), 3);
  assert.match(html, /Verified current/, 'a stored code is shown as words');
  assert.ok(!html.includes('verified_current'));
  assert.match(html, /href="\/accounts\/acme-bank">Open the account/);
  assert.match(html, /href="\/dealrooms\/deal-1">Open the deal/);
  assert.ok(html.indexOf('LATER: found the holder') < html.indexOf('EARLIER: the lead was taken in.'), 'activity is newest first');
  assert.match(html, /<strong>Ownership Detective [^<]*<\/strong> <time>2026-12-09 11:00 UTC<\/time>/, 'each entry names its agent and its time');
  assert.match(html, /Cost of agent work so far<\/dt><dd>\$0\.4567/);
  assert.match(html, /Waiting on you: Confirm the holder\./);
  // A lead the agents are still working shows no form.
  const running = (await page(ctx, '/leads/th-2')).html;
  assert.ok(!running.includes('/api/thread-resume'));
  assert.match(running, /The agents are working/);
  assert.equal((await page(ctx, '/leads/th-404')).status, 404);
});

test('the sign-off form is generated from pending.fields: one control per field, by type, plus the principal\'s name', () => {
  const html = gateForm(waitingThread());
  assert.match(html, /data-api="\/api\/thread-resume" data-out="gate-out" data-reload/);
  assert.match(html, /<input type="hidden" name="threadId" value="th-1"><input type="hidden" name="gate" value="ownership_gate">/);
  assert.equal(count(html, /<input type="radio" name="decision" value="(confirm|reject)" data-group="answer" required>/g), 2, 'a short choice is radio buttons');
  assert.match(html, /<fieldset class="wide"><legend>Decision /);
  assert.match(html, /<select name="seat" data-group="answer"><option value="">\(choose\)<\/option><option value="special_assets">/, 'a long choice is a drop-down');
  assert.match(html, /<textarea name="note" data-group="answer"/);
  assert.match(html, /<input type="date" name="checkedOn" data-group="answer">/);
  assert.match(html, /<input type="checkbox" name="sawNote" data-type="boolean" data-group="answer">/);
  assert.match(html, /<input type="text" name="accountId" data-group="answer"/);
  assert.match(html, /<input name="by" type="text" maxlength="120" placeholder="" required>/, 'the name is required');
  assert.ok(html.indexOf('What the agents found') < html.indexOf('class="question"') && html.indexOf('class="question"') < html.indexOf('<form'), 'context, then the question, then the form');
  assert.match(html, /aria-live="polite"/);
  assertEscaped(html, 'the gate form');
  assert.equal(count(html, /<label|<legend/g) >= 7, true, 'every control is labelled');
  // A gate the console cannot render safely is refused, never guessed at.
  for (const fields of [[{ name: 'x y', type: 'text' }], [{ name: 'ok', type: 'upload' }], [{ name: 'pick', type: 'choice', options: [] }], 'nope']) {
    const bad = waitingThread({ pending: { ...waitingThread().pending, fields } });
    assert.ok(gateProblems(bad.pending).length > 0);
    assert.ok(!gateForm(bad).includes('<form'), 'no form is shown for a malformed gate');
  }
  assert.deepEqual(gateProblems(waitingThread().pending), []);
});

test('hostile strings are escaped in every data-derived position', async () => {
  const ctx = ctxFor(seedDir().dir);
  const seen = {};
  for (const path of [...PAGES, ...RECORDS]) { seen[path] = (await page(ctx, path, path === '/search' ? `q=${encodeURIComponent('desert')}` : '')).html; assertEscaped(seen[path], path); }
  const escaped = '&lt;img src=x onerror=alert(1)&gt;&quot;&#39;&amp;';
  const expected = {
    '/leads': 'the lead label', '/leads/th-1': 'the lead label, the gate question, the activity summary', '/accounts': 'the account name', '/accounts/acme-bank': 'the account name',
    '/agents': 'the agent instructions and the graph labels', '/dealrooms/deal-1': 'a figure quote and a disagreement label', '/': 'the gate question', '/search': 'the lead label',
  };
  for (const [path, what] of Object.entries(expected)) assert.ok(seen[path].includes(escaped), `${path} shows ${what}, escaped`);
  assert.ok(seen['/leads/th-1'].includes(`Is this the holder of the debt? ${escaped}`), 'the gate question');
  assert.ok(seen['/leads/th-1'].includes(`LATER: found the holder ${escaped}`), 'the activity summary');
  assert.ok(seen['/agents'].includes(`Never contact a borrower ${escaped}`), 'the agent instructions');
  assert.ok(seen['/accounts/acme-bank'].includes(`<h1>Acme Community Bank ${escaped}</h1>`), 'the account name');
  assertEscaped((await page(ctx, '/search', `q=${encodeURIComponent(HOSTILE)}`)).html, 'the search box echo');
  assert.equal(summary({ note: HOSTILE, list: [HOSTILE, { deep: { deeper: { deepest: { x: HOSTILE } } } }] }).includes('<img'), false, 'the generic summary escapes at every depth');
  assert.equal(pathBar([{ id: 'a', label: HOSTILE, status: `x" onmouseover="y` }]).includes('onmouseover="y'), false, 'an unknown path status never becomes a class');
});

test('loading pages writes nothing: the data folder is byte-identical before and after every GET', async () => {
  const { dir } = seedDir();
  const ctx = ctxFor(dir);
  const before = snapshot(dir);
  for (const path of [...PAGES, ...RECORDS, '/leads/nope', '/accounts/nope']) await page(ctx, path, 'q=acme&sort=name');
  assert.deepEqual(snapshot(dir), before);
  const empty = makeDir();
  for (const path of PAGES) await page(ctxFor(empty), path);
  assert.deepEqual(snapshot(empty), {}, 'an empty folder stays empty');
});

test('the graph: one drawn node per describeGraph node, layered left to right, gates distinct, with a text key and counts', async () => {
  const layout = layoutGraph(GRAPH);
  const at = Object.fromEntries(layout.nodes.map((n) => [n.id, n]));
  for (const e of GRAPH.edges.filter((x) => !(x.from === 'ownership_gate' && x.to === 'detective'))) assert.ok(at[e.from].x < at[e.to].x, `${e.from} is left of ${e.to}`);
  assert.equal(at.detective.x, at.market.x, 'the two parallel agents share a column');
  assert.notEqual(at.detective.y, at.market.y);
  assert.equal(layout.edges.filter((e) => e.back).length, 1, 'the "look again" edge is the one loop back');
  const svg = renderGraphSvg(GRAPH, new Map([['ownership_gate', 2]]));
  const drawn = [...svg.matchAll(/<g class="g-node (\w+)" data-node="([^"]+)"/g)].map((m) => [m[2], m[1]]);
  for (const n of GRAPH.nodes) assert.deepEqual(drawn.filter(([id]) => id === n.id), [[n.id, n.kind]], `${n.id} is drawn once, as a ${n.kind}`);
  assert.equal(drawn.length, GRAPH.nodes.length + 2, 'plus the start and end markers the edges name');
  assert.equal(count(svg, /<polygon class="g-shape"/g), 1, 'the gate has its own shape');
  assert.match(svg, /Your sign-off/);
  assert.match(svg, /<g class="g-count">[\s\S]*?>2<\/text>/);
  assert.match(svg, /role="img" aria-label="The pipeline, left to right/);
  assert.ok(!svg.includes('<img src=x') && !/ style="/.test(svg));
  assert.equal(renderGraphSvg({ nodes: [], edges: [] }), '');
  assert.deepEqual([...countsByNode([{ status: 'waiting', waitingOn: 'ownership_gate', stage: 'x' }, { status: 'running', stage: 'market' }, { status: 'done', stage: 'outreach' }])], [['ownership_gate', 1], ['market', 1]]);
  // A cycle with no entry point still lays out (it does not loop for ever).
  assert.equal(layoutGraph({ nodes: [{ id: 'a', kind: 'code' }, { id: 'b', kind: 'code' }], edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }] }).nodes.length, 2);
  const html = (await page(ctxFor(seedDir().dir), '/agents')).html;
  assert.match(html, /<ul class="legend" aria-label="Key to the drawing">/);
  assert.match(html, /Your sign-off: pointed ends and a dashed outline/);
  assert.match(html, /The same steps as a table/);
  assert.match(html, /<g class="g-count">/, 'the page counts the lead waiting at the gate');
  for (const part of ['Topics', 'Instructions', 'Actions it may take', 'Guardrails', 'Who signs off its work', 'Runs as']) assert.ok(html.includes(part), part);
  assert.match(html, /A principal confirms the holder/);
  assert.match(html, /2 agent\(s\) on the team; 1 step\(s\) stop for your sign-off\./);
});

test('search finds across objects by label or id', async () => {
  const ctx = ctxFor(seedDir().dir);
  const acme = (await page(ctx, '/search', 'q=ACME')).html;
  assert.match(acme, /href="\/accounts\/acme-bank"/);
  const desert = (await page(ctx, '/search', 'q=desert')).html;
  assert.match(desert, /href="\/leads\/th-1"/);
  const deal = (await page(ctx, '/search', 'q=deal-1')).html;
  assert.match(deal, /href="\/dealrooms\/deal-1"/);
  const all = (await page(ctx, '/search', 'q=a')).html;
  for (const object of ['Leads', 'Accounts', 'Deals']) assert.match(all, new RegExp(`aria-label="${object}"`), object);
  assert.match((await page(ctx, '/search', 'q=zzzzzz')).html, /Nothing matches/);
  assert.match((await page(ctx, '/search')).html, /Type a name or an id/);
  assert.match(acme, /<input id="global-q" name="q" type="search" maxlength="120" placeholder="[^"]*" value="ACME">/);
  const found = searchAll({ q: 'th-9', rows: [{ key: 'th-9', name: 'Other', href: '/leads/th-9', sector: '', metro: '', stage: '' }], accounts: [], rooms: [] });
  assert.deepEqual(found.groups.map((g) => g.items.length), [1, 0, 0], 'a lead is found by its id as well as its label');
});

test('Accounts, Conversations, Deals, Market and Reports show what is stored, in words, with the commands for what the console does not do', async () => {
  const ctx = ctxFor(seedDir().dir);
  const account = (await page(ctx, '/accounts/acme-bank')).html;
  assert.match(account, /replied on 2026-12-08\. The automated sequence is over\./);
  assert.match(account, /Written; waiting for your approval/);
  assert.match(account, /draft approve --account acme-bank --channel email --step 2 --by NAME/);
  assert.match(account, /mailbox draft --account acme-bank --step 2 --by NAME/);
  assert.match(account, /guard record --account acme-bank --channel email --step 2 --sender ID --by NAME/);
  assert.match(account, /This console cannot approve a draft, create a mailbox draft, send, or record a touch\./);
  assert.ok(!/<form[^>]*data-api/.test(account), 'the account record has no action at all');
  assert.match(account, /Email sent \(step 2\)/);
  assert.match(account, /They replied/);
  assert.match((await page(ctx, '/accounts')).html, /Over: they replied on 2026-12-08/);
  const convo = (await page(ctx, '/conversations/acme-bank')).html;
  assert.match(convo, /data-api="\/api\/conversation-preview"/);
  assert.match(convo, /data-api="\/api\/conversation-card-save">Save this card to the data folder/);
  assert.match(convo, /data-api="\/api\/conversation-stage"/);
  assert.match(convo, /<option value="replied">Replied<\/option>/, 'only the stages that may come next are offered');
  assert.ok(!convo.includes('<option value="nda_signed">'));
  assert.match((await page(ctx, '/conversations')).html, /1 conversation\(s\); 1 still need your reply or a stage\./);
  const deal = (await page(ctx, '/dealrooms/deal-1')).html;
  assert.match(deal, /2 figure\(s\) are waiting for you to confirm\./);
  assert.match(deal, /<option value="fig-noi">NOI T-12: \$720,000 \(page 3\)<\/option>/);
  assert.ok(!deal.includes('<option value="fig-bad">'), 'a figure whose quote does not show the number cannot be confirmed');
  assert.match(deal, /The quote does not show this number/);
  assert.match(deal, /Needs your decision/);
  assert.match(deal, /data-api="\/api\/conflict-resolve"/);
  assert.match(deal, /Outstanding document and information request/, 'the gaps as the seller request list');
  assert.match(deal, /data-api="\/api\/panel-resolution"/);
  assert.match(deal, /Underwriting panel, run 2026-12-09/);
  const path = deal.slice(deal.indexOf('<ol class="path">'), deal.indexOf('</ol>', deal.indexOf('<ol class="path">')));
  assert.deepEqual([...path.matchAll(/<li class="(\w+)"/g)].map((m) => m[1]), ['done', 'done', 'current', 'upcoming', 'upcoming', 'upcoming']);
  const market = (await page(ctx, '/market')).html;
  for (const api of ['/api/market-view', '/api/market-brief', '/api/market-import']) assert.ok(market.includes(`data-api="${api}"`), api);
  const reports = (await page(ctx, '/reports')).html;
  for (const part of ['Underwriting panel: whose objections proved right', 'How conversations ended', 'Scoreboard', 'data-api="/api/improve-verdict"', 'Still open']) assert.ok(reports.includes(part), part);
});

test('the small pure helpers: balance bands, words for codes, the sequence and the conversation path', () => {
  assert.deepEqual([null, 0, 999_999, 1_000_000, 4_999_999, 9_000_000, 24_999_999, 25_000_000, 'x'].map(balanceBand), ['Not known', 'Not known', 'Under $1M', '$1M to $5M', '$1M to $5M', '$5M to $10M', '$10M to $25M', 'Over $25M', 'Not known']);
  assert.deepEqual(['nda_signed', 'currentHolder', 'cmbs_trust', '', null].map(humanize), ['NDA signed', 'Current holder', 'CMBS trust', '', '']);
  const config = { sequence: [{ step: 1, channel: 'letter' }, { step: 2, channel: 'email' }], stopEvents: ['reply'] };
  const t = (type, extra = {}) => ({ type, accountId: 'a', date: '2026-12-01', ...extra });
  assert.equal(sequenceState('a', [], config).words, 'Not started');
  assert.equal(sequenceState('a', [t('touch')], config).words, '1 of 2 sent; next is the email');
  assert.equal(sequenceState('a', [t('touch'), t('touch')], config).words, 'Every step has been sent');
  assert.match(sequenceState('a', [t('touch'), t('reply')], config).words, /^Over: they replied/);
  assert.match(sequenceState('a', [t('touch'), t('opt_out')], config).words, /^Closed: they opted out/);
  assert.equal(sequenceState('a', [t('touch', { accountId: 'b' })], config).words, 'Not started', 'another account\'s touches do not count');
  const status = (stages) => ({ stage: stages.at(-1), furthest: stages.filter((s) => !['stalled', 'declined'].includes(s)).at(-1), history: stages.map((stage) => ({ stage })) });
  assert.deepEqual(conversationPath({ stage: null }), []);
  assert.deepEqual(conversationPath(status(['replied', 'nda_sent'])).map((s) => s.status), ['done', 'current', 'upcoming', 'upcoming', 'upcoming']);
  assert.deepEqual(conversationPath(status(['replied', 'nda_sent', 'nda_signed', 'documents_received'])).map((s) => s.status), ['done', 'done', 'done', 'skipped', 'current']);
  assert.deepEqual(conversationPath(status(['replied', 'stalled'])).map((s) => [s.label, s.status]).filter(([, st]) => st !== 'upcoming'), [['Replied', 'held'], ['Gone quiet', 'current']]);
});
