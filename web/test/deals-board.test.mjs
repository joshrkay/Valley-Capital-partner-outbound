// The board (web/lib/deals-board.mjs, deals-ops.mjs boardPage and moveDealStage, deals-actions.mjs move, app/deals/board.jsx and move-forms.jsx): stages in order
// with the closed ones apart, sort and filter as codes in the address, three parts on every card, a move that writes only stage and moves as the signed-in
// principal, and the races. Invented deals only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakePostgrest } from '../../test/postgrest-fake.mjs';
import { platformClient, pathFilter } from '../../src/platform/client.mjs';
import { LOADS, dealShowLoads, dealLoads } from '../../src/uow.mjs';
import { restReader } from '../lib/rest.mjs';
import * as ops from '../lib/deals-ops.mjs';
import * as actions from '../lib/deals-actions.mjs';
import * as pages from '../lib/deals-pages.mjs';
import { readBoardQuery, queryOfBoard, paramsOf, filterCards, sortCards, groupByStage, cardHref, SORTS } from '../lib/deals-board.mjs';

const URL_ = 'https://example-project.supabase.test';
const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const NOW = new Date('2026-12-10T12:00:00Z');
const getter = (o) => (k) => (Object.hasOwn(o, k) ? o[k] : null);
const seed = (fake, path, body) => fake.docs.set(path, { path, kind: 'json', body, text: null, version: 1 });
const form = (o) => { const fd = new FormData(); for (const [k, v] of Object.entries(o)) fd.set(k, v); return fd; };
const body = (fake, id) => fake.docs.get(`deals/${id}.json`).body;

function setup() {
  const fake = fakePostgrest();
  const opts = { url: URL_, key: 'anon-key', accessToken: 'user:pat@example.test', fetchImpl: fake.fetchImpl };
  return { fake, client: platformClient(opts), rest: restReader(opts) };
}
const src = (o = {}) => ({ type: 'hospitality', metro: '12420', name: 'Zephyr Test Hotel', street: '100 Example Street', city: 'Testville', holderKind: 'bank',
  'v:property.size': '100', 's:property.size': 'broker', 'd:property.size': '2026-11-01', 'v:property.yearBuilt': '1998', 's:property.yearBuilt': 'public_record', 'd:property.yearBuilt': '2026-11-01',
  'v:loan.balance': '9,000,000', 's:loan.balance': 'bank_tape', 'd:loan.balance': '2026-11-30', 'v:loan.owed': '9,600,000', 's:loan.owed': 'bank_tape', 'd:loan.owed': '2026-11-30',
  'v:loan.rate': '6.5', 's:loan.rate': 'bank_tape', 'd:loan.rate': '2026-11-30', 'v:loan.maturity': '2027-06-30', 's:loan.maturity': 'bank_tape', 'd:loan.maturity': '2026-11-30',
  'v:loan.paymentStatus': 'late_90_plus', 's:loan.paymentStatus': 'bank_tape', 'd:loan.paymentStatus': '2026-11-30', 'v:loan.lien': 'first', 's:loan.lien': 'bank_tape', 'd:loan.lien': '2026-11-30',
  'v:loan.fdicCert': '99999', 's:loan.fdicCert': 'principal_estimate', 'd:loan.fdicCert': '2026-11-30',
  'v:income.noi': '1,200,000', 's:income.noi': 'broker', 'd:income.noi': '2026-11-01', 'v:income.occupancy': '68', 's:income.occupancy': 'broker', 'd:income.occupancy': '2026-11-01',
  'o:currentAmortYears': '30', ...o });
const BANK = { key: 'fdic:99999', tier: 'B', score: 38.5, distress: 18, fit: 12, timing: 8.5, provisional: true, period: '20260930', filtered: false, name: 'Example Community Bank' };
const PAT = { name: 'Pat Example' };

async function world() {
  const { fake, client, rest } = setup();
  const props = [0.7, 0.72, 0.74, 0.76, 0.78].map((occupancy) => ({ sector: 'hospitality', metro: { cbsa: '12420', label: 'Austin' }, units: 100, noi: 1000000, valuation: 10000000, valuationDate: '2026-03-01', occupancy, dscr: 1.2 }));
  seed(fake, 'sources/edgar/loans.json', Object.fromEntries(props.map((p, i) => [`cmbs:1:${i}`, { key: `cmbs:1:${i}`, properties: [p] }])));
  fake.candidates.set(BANK.key, { ...BANK, metros: ['12420'], sectors: [], item: {}, card: null, run_id: 'r', updated_at: 'x' });
  const full = (await ops.createDeal(client, { get: getter({ type: 'hospitality', metro: '12420' }), by: 'Pat Example' })).id;
  await ops.saveDealInputs(client, { id: full, get: getter({ ...src(), id: full, seen: body(fake, full).updatedAt }), by: 'Pat Example' });
  const thin = (await ops.createDeal(client, { get: getter({ type: 'multifamily', metro: '' , state: 'TX' }), by: 'Pat Example' })).id;
  return { fake, client, rest, full, thin };
}
// A move as the page would send it: the stage and updatedAt as drawn now.
const mv = (w, id, to, extra = {}) => ops.moveDealStage(w.client, { id, to, expectFrom: body(w.fake, id).stage, seen: body(w.fake, id).updatedAt, by: 'Pat Example', now: NOW, rest: w.rest, ...extra });
const deps = (ctx, seen = { flash: [], redirect: [] }) => ({ seen, requirePrincipal: async () => ctx, flash: async (k, t) => seen.flash.push([k, t]), redirect: (to) => { seen.redirect.push(to); throw new Error(`NEXT_REDIRECT ${to}`); } });
const KNOWN = { stages: ['found', 'screened', 'researching', 'underwritten', 'bid', 'won', 'lost', 'passed'], metros: ['12420', '19100'], types: ['hospitality', 'multifamily'] };

test('the address holds codes only: unknown values are ignored with a note that does not echo them, defaults are left out, and it round-trips', () => {
  const q = readBoardQuery(paramsOf('?stage=found&stage=bid&metro=12420&type=hospitality&grade=fair&sort=balance&dir=asc'), KNOWN);
  assert.deepEqual({ ...q, notes: [] }, { stages: ['found', 'bid'], metro: '12420', type: 'hospitality', grade: 'fair', sort: 'balance', dir: 'asc', notes: [] });
  assert.equal(queryOfBoard(q), '?stage=found&stage=bid&metro=12420&type=hospitality&grade=fair&sort=balance&dir=asc');
  assert.deepEqual(readBoardQuery(paramsOf(queryOfBoard(q)), KNOWN), q, 'a round trip');
  assert.equal(queryOfBoard(readBoardQuery({}, KNOWN)), '', 'the plain board has no query');
  assert.equal(queryOfBoard({ stages: [], metro: null, type: null, grade: null, sort: 'grade', dir: 'desc' }), '');
  const bad = readBoardQuery({ stage: ['found', 'Zephyr Test Hotel'], metro: '100 Example Street', type: 'deal-0123456789', grade: 'excellent', sort: 'name', dir: 'sideways' }, KNOWN);
  assert.deepEqual([bad.stages, bad.metro, bad.type, bad.grade, bad.sort, bad.dir], [['found'], null, null, null, 'grade', 'desc']);
  assert.equal(bad.notes.length, 6, 'one note for each thing ignored');
  assert.ok(bad.notes.every((n) => !/Zephyr|Example Street|deal-/.test(n)), 'nothing typed into the address is echoed back');
  assert.equal(queryOfBoard(bad), '?stage=found');
  assert.equal(queryOfBoard(readBoardQuery({ metro: 'elsewhere' }, KNOWN)), '?metro=elsewhere');
  // Never a name, address or id, whatever is asked for.
  assert.doesNotMatch(queryOfBoard(readBoardQuery({ stage: 'Zephyr Test Hotel', metro: 'deal-0123456789' }, KNOWN)), /Zephyr|deal-/);
});

const card = (o) => ({ ok: true, stage: 'found', cbsa: '12420', type: 'hospitality', band: 'fair', order: 0, keys: { grade: 70, place: 60, position: 50, holder: 40, balance: 1000, days: 3, updated: 5 }, ...o });
test('filtering, sorting and grouping: each alone and together; not enough data goes last either way; closed stages are apart; an unreadable deal is never filtered away', () => {
  const cards = [
    card({ id: 'a', order: 0, stage: 'found', keys: { grade: 70, place: 10, position: 90, holder: null, balance: 5, days: 9, updated: 1 } }),
    card({ id: 'b', order: 1, stage: 'found', band: 'strong', keys: { grade: 90, place: 20, position: 80, holder: 50, balance: null, days: 1, updated: 2 } }),
    card({ id: 'c', order: 2, stage: 'found', band: 'none', keys: { grade: null, place: null, position: null, holder: null, balance: 7, days: 4, updated: 3 } }),
    card({ id: 'd', order: 3, stage: 'bid', cbsa: null, type: 'multifamily', band: 'weak', keys: { grade: 30, place: 5, position: 5, holder: 5, balance: 1, days: 0, updated: 4 } }),
    card({ id: 'e', order: 4, stage: 'won' }), card({ id: 'f', order: 5, stage: 'passed' }), { ok: false, id: 'g', title: 'Unreadable', order: 6 },
  ];
  const q = (o = {}) => ({ stages: [], metro: null, type: null, grade: null, sort: 'grade', dir: 'desc', ...o });
  const ids = (xs) => xs.map((c) => c.id).join('');
  const found = (o) => ids(groupByStage(cards, q(o), { open: ['found', 'screened', 'researching', 'underwritten', 'bid'], closed: ['won', 'lost', 'passed'] }).open[0].cards);
  assert.equal(found(), 'bac', 'grade, highest first, nothing to grade by last');
  assert.equal(found({ dir: 'asc' }), 'abc', 'lowest first, still last');
  for (const s of SORTS) assert.equal(found({ sort: s }).length, 3);
  assert.equal(found({ sort: 'balance' }), 'cab', 'a missing balance goes last');
  assert.equal(found({ sort: 'days', dir: 'asc' }), 'bca');
  assert.equal(found({ grade: 'strong' }), 'b');
  assert.equal(found({ grade: 'none' }), 'c');
  const all = groupByStage(cards, q(), { open: ['found', 'screened', 'researching', 'underwritten', 'bid'], closed: ['won', 'lost', 'passed'] });
  assert.deepEqual(all.open.map((g) => g.stage), ['found', 'screened', 'researching', 'underwritten', 'bid']);
  assert.deepEqual([all.closed.stages.map((g) => g.stage), all.closed.count], [['won', 'lost', 'passed'], 2], 'the closed stages are one section');
  assert.deepEqual(all.unreadable.map((c) => c.id), ['g']);
  assert.equal(ids(filterCards(cards, q({ metro: 'elsewhere' })).filter((c) => c.ok)), 'd', 'elsewhere: not in a listed metro');
  assert.equal(ids(filterCards(cards, q({ type: 'multifamily', stages: ['bid'] }))), 'dg', 'filters together; the unreadable row stays');
  assert.equal(ids(sortCards(cards.filter((c) => c.ok && c.stage === 'found'), q({ sort: 'updated', dir: 'asc' }))), 'abc');
  const onlyBid = groupByStage(cards, q({ stages: ['bid'] }), { open: ['found', 'screened', 'researching', 'underwritten', 'bid'], closed: ['won', 'lost', 'passed'] });
  assert.deepEqual([onlyBid.open.map((g) => g.stage), onlyBid.closed.count], [['bid'], 0]);
});

test('the board: every deal on a card with the three parts, the shares and the Provisional chip, days in stage and who moved it last, in the right stage', async () => {
  const w = await world();
  await mv(w, w.full, 'screened');
  const b = await ops.boardPage(w.client, { params: {}, now: NOW, rest: w.rest });
  assert.deepEqual(b.groups.open.map((g) => [g.stage, g.cards.length]), [['found', 1], ['screened', 1], ['researching', 0], ['underwritten', 0], ['bid', 0]]);
  assert.equal(b.groups.closed.count, 0);
  const c = b.groups.open[1].cards[0];
  assert.deepEqual([c.title.includes('Zephyr'), c.stage, c.lastMove.by, c.days], [true, 'screened', 'Pat Example', 0]);
  assert.deepEqual(['place', 'position', 'holder'].map((p) => c.grade.parts[p].status), ['ok', 'ok', 'ok']);
  assert.equal(c.grade.provisional, true);
  assert.ok(c.grade.parts.place.confidence && c.grade.parts.holder.confidence, 'the confidence shares are on the card data');
  assert.deepEqual(c.options.map((o) => o.to), ['found', 'researching', 'passed']);
  const thin = b.groups.open[0].cards[0];
  assert.deepEqual([thin.band, thin.lastMove, thin.keys.grade], ['none', null, null], 'not enough data, never moved');
  // The same card is one request: no more than one read of the bank scores, with no name, and nothing from candidates/ in the document loads.
  w.fake.calls.length = 0;
  await ops.boardPage(w.client, { params: {}, now: NOW, rest: w.rest });
  const reads = w.fake.calls.filter((c2) => c2.method === 'GET' && c2.path === 'candidates');
  assert.equal(reads.length, 1);
  assert.equal(reads[0].query.key, 'in.(fdic:99999)');
  assert.doesNotMatch(reads[0].query.select, /name/);
  const loads = w.fake.calls.filter((c2) => c2.method === 'GET' && c2.path === 'documents').map((c2) => c2.query.or).filter((or) => !/^\(path\.eq\."(?:area|place\/austin)\//.test(or));   // the area documents are a separate load
  assert.ok(loads.every((or) => or === pathFilter(LOADS.dealShow)), 'one load: the deals, their runs and the stored CMBS loans');
  assert.ok(!/loans\/|candidates/.test(loads.join('|')) || /sources\/edgar\/loans/.test(loads.join('|')));
  // Filter and sort through the page's own loader; a stage filter keeps only that stage.
  const r = await pages.boardData({ denied: false, client: w.client, rest: w.rest, principal: PAT }, { stage: 'screened', sort: 'nonsense' });
  assert.equal(r.kind, 'ok');
  assert.deepEqual([r.d.groups.open.map((g) => g.stage), r.d.notes.length, r.d.query.sort], [['screened'], 1, 'grade']);
});

test('a move changes only the stage and the history, as the signed-in principal, and does not move updatedAt', async () => {
  const w = await world();
  const before = structuredClone(body(w.fake, w.full));
  const ctx = { denied: false, client: w.client, rest: w.rest, principal: PAT };
  const d = deps(ctx);
  const fd = form({ id: w.full, to: 'screened', expectFrom: 'found', seen: before.updatedAt, q: '?stage=found&sort=Zephyr', by: 'Somebody Else' });
  await assert.rejects(actions.move(fd, d), /NEXT_REDIRECT \/deals\?stage=found$/, 'back to the board with the same query, cleaned');
  const after = body(w.fake, w.full);
  assert.deepEqual([after.stage, after.updatedAt, after.updatedBy], ['screened', before.updatedAt, before.updatedBy]);
  assert.equal(after.moves.length, 1);
  assert.equal(after.moves[0].by, 'Pat Example', 'the signed-in principal, not a form value');
  assert.deepEqual({ ...after, stage: 'found', moves: [] }, { ...before, stage: 'found', moves: [] }, 'nothing else changed');
  assert.deepEqual(d.seen.flash, [['ok', 'Moved to Screened.']]);
  // The same move again: one plain sentence, nothing written.
  const v = w.fake.docs.get(`deals/${w.full}.json`).version;
  const d2 = deps(ctx);
  await assert.rejects(actions.move(form({ id: w.full, to: 'screened', expectFrom: 'found', seen: before.updatedAt }), d2), /NEXT_REDIRECT \/deals$/);
  assert.match(d2.seen.flash[0][1], /^Already at Screened, moved by Pat Example at Dec \d+, 2026, \d\d:\d\d UTC\.$/);
  assert.equal(w.fake.docs.get(`deals/${w.full}.json`).version, v);
  // From the deal's own page it goes back to the deal.
  const d3 = deps(ctx);
  await assert.rejects(actions.move(form({ id: w.full, to: 'researching', expectFrom: 'screened', seen: before.updatedAt, back: 'deal' }), d3), new RegExp(`NEXT_REDIRECT /deals/${w.full}$`));
  // A denied principal: to sign-in, nothing run, nothing written.
  const d4 = deps({ denied: true, email: 'x@example.test' });
  const calls = [];
  const spy = new Proxy(ops, { get: (t, k) => (typeof t[k] === 'function' ? (...a) => { calls.push(k); return t[k](...a); } : t[k]) });
  await assert.rejects(actions.move(form({ id: w.full, to: 'passed', expectFrom: 'researching', seen: before.updatedAt }), d4, spy), /NEXT_REDIRECT \/login/);
  assert.deepEqual(calls, []);
  assert.equal(body(w.fake, w.full).stage, 'researching');
});

test('two principals: a second move from a page drawn before the first is refused in plain words and one move is stored; the same move twice stores one', async () => {
  const w = await world();
  const seen = body(w.fake, w.full).updatedAt;
  // The first principal's write is held at the flush while the second's goes in (a conflict, then a reload that sees the new stage).
  w.fake.hooks.beforeFlush = () => {
    const cur = w.fake.docs.get(`deals/${w.full}.json`);
    cur.body = { ...cur.body, stage: 'screened', moves: [{ at: '2026-12-10T11:00:00.000Z', by: 'Sam Other', from: 'found', to: 'screened', reason: null, run: null, flags: [] }] };
    cur.version += 1;
  };
  await assert.rejects(ops.moveDealStage(w.client, { id: w.full, to: 'passed', reason: 'price_gap', expectFrom: 'found', seen, by: 'Pat Example', now: NOW, rest: w.rest }), /^Error: Someone moved this deal to Screened while you were looking\. Reload and try again\.$/);
  assert.deepEqual(body(w.fake, w.full).moves.map((m) => m.by), ['Sam Other'], 'one move stored');
  // The second principal makes the same move as the first: already there, no second move.
  const r = await ops.moveDealStage(w.client, { id: w.full, to: 'screened', expectFrom: 'found', seen, by: 'Pat Example', now: NOW, rest: w.rest });
  assert.deepEqual([r.moved ?? false, r.already, r.by, r.toLabel], [false, true, 'Sam Other', 'Screened']);
  assert.equal(body(w.fake, w.full).moves.length, 1);
  // The same stage but the deal's inputs changed since the page was drawn (the grade on the card may be different): refused.
  await ops.saveDealInputs(w.client, { id: w.full, get: getter({ ...src({ 'v:income.occupancy': '70' }), id: w.full, seen: body(w.fake, w.full).updatedAt }), by: 'Sam Other' });
  await assert.rejects(ops.moveDealStage(w.client, { id: w.full, to: 'researching', expectFrom: 'screened', seen, by: 'Pat Example', now: NOW, rest: w.rest }), /^Error: Someone changed this deal while you were looking\. Reload and try again\.$/);
  assert.equal(body(w.fake, w.full).moves.length, 1);
});

test('hard checks are refused in a sentence; a warning needs its tick box and the tick is recorded; with the grade rules unreadable the board and the moves still work', async () => {
  const w = await world();
  const broken = () => { throw new Error('nope'); };
  await assert.rejects(mv(w, w.full, 'underwritten'), /cannot move from Found to Underwritten/);
  await mv(w, w.full, 'screened'); await mv(w, w.full, 'researching');
  await assert.rejects(mv(w, w.full, 'underwritten'), /^Error: A deal needs a saved run before it is marked underwritten\.$/);
  await ops.saveDealRun(w.client, { id: w.full, by: 'Pat Example' });
  await mv(w, w.full, 'underwritten');
  await assert.rejects(mv(w, w.full, 'won'), /A deal cannot move from Underwritten to Won|never bid/);
  // The grade rules cannot be read: the board still draws, saying so, and a move to Bid counts as an incomplete grade (a warning with its own box).
  const b = await ops.boardPage(w.client, { params: {}, now: NOW, rest: w.rest, loadGrade: broken });
  assert.equal(b.gradeUnavailable, true);
  const card1 = b.groups.open[3].cards[0];
  assert.equal(card1.grade.unavailable, true);
  const opt = card1.options.find((o) => o.to === 'bid');
  assert.deepEqual(opt.warnings.map((x) => x.flag).sort(), ['incomplete_grade', 'provisional_run']);
  await assert.rejects(mv(w, w.full, 'bid', { loadGrade: broken }), /Tick the box to say you have seen this\.$/);
  await assert.rejects(mv(w, w.full, 'bid', { loadGrade: broken, flags: ['incomplete_grade'] }), /provisional/);
  assert.equal(body(w.fake, w.full).stage, 'underwritten', 'a refused move wrote nothing');
  await mv(w, w.full, 'bid', { loadGrade: broken, flags: ['incomplete_grade', 'provisional_run'] });
  const last = body(w.fake, w.full).moves.at(-1);
  assert.deepEqual([last.to, last.run], ['bid', 1]);
  assert.deepEqual([...last.flags].sort(), ['incomplete_grade', 'provisional_run']);
  // A tick for a warning that does not apply is not recorded; the form cannot invent a flag.
  await assert.rejects(mv(w, w.full, 'won', { flags: ['made_up'] }), /not a warning this board knows/);
  await mv(w, w.full, 'won');
  assert.equal(body(w.fake, w.full).stage, 'won');
  // Closed deals sit apart on the board, and can be reopened only with the reason.
  const b2 = await ops.boardPage(w.client, { params: {}, now: NOW, rest: w.rest });
  assert.deepEqual([b2.groups.closed.count, b2.groups.closed.stages.find((g) => g.stage === 'won').cards.length], [1, 1]);
  await assert.rejects(mv(w, w.full, 'researching'), /needs the reason "reopened"/);
  await mv(w, w.full, 'researching', { reason: 'reopened' });
  assert.equal(body(w.fake, w.full).stage, 'researching');
});

test('a move writes one document, and a move from the board loads the deal and its runs, never anything under loans/', async () => {
  const w = await world();
  w.fake.calls.length = 0;
  const v = w.fake.docs.get(`deals/${w.full}.json`).version;
  const others = [...w.fake.docs.entries()].filter(([p]) => p !== `deals/${w.full}.json`).map(([p, d]) => [p, d.version]);
  await mv(w, w.full, 'screened');
  assert.equal(w.fake.docs.get(`deals/${w.full}.json`).version, v + 1);
  assert.deepEqual([...w.fake.docs.entries()].filter(([p]) => p !== `deals/${w.full}.json`).map(([p, d]) => [p, d.version]), others, 'nothing else written');
  const loads = w.fake.calls.filter((c) => c.method === 'GET' && c.path === 'documents').map((c) => c.query.or).filter((or) => !/^\(path\.eq\."(?:area|place\/austin)\//.test(or));
  assert.ok(loads.every((or) => or === pathFilter(dealLoads(w.full)) || or === pathFilter(dealShowLoads(w.full))), loads.join(' | '));
  assert.ok(loads.every((or) => !/loans\/(docs|parcels|events)|candidates\//.test(or)));
});

test('the board pages are server components with no script, no advice words, and no borrower, owner or guarantor field', () => {
  for (const f of ['app/deals/page.jsx', 'app/deals/board.jsx', 'app/deals/move-forms.jsx', 'app/deals/[id]/stage-panel.jsx']) {
    const text = readFileSync(join(WEB, f), 'utf8');
    assert.doesNotMatch(text, /['"]use client['"]|useState|useEffect|onClick|onChange|<script/, f);
    assert.doesNotMatch(text.replace(/\/\/.*$/gm, ''), /\b(you should bid|we recommend|recommended bid|buy now|good deal)\b/i, f);
    assert.doesNotMatch(text, /name="(borrower|owner|guarantor|sponsor)/i, f);
  }
  assert.match(readFileSync(join(WEB, 'app/deals/actions.js'), 'utf8'), /^'use server';/);
  const mf = readFileSync(join(WEB, 'app/deals/move-forms.jsx'), 'utf8');
  assert.match(mf, /name="expectFrom"/); assert.match(mf, /name="seen"/);
  assert.doesNotMatch(mf, /name="by"/, 'who moved it is never a form field');
  assert.doesNotMatch(mf, /<input[^>]*type="text"|<textarea/, 'no free text');
  assert.match(readFileSync(join(WEB, 'app/deals/board.jsx'), 'utf8'), /<details/, 'the closed stages are one collapsed section');
});

test('an unknown setting in the address is ignored with a note that repeats neither its name nor its value', () => {
  const q = readBoardQuery({ id: 'deal-0123456789', name: 'Zephyr Test Hotel', stage: 'bid' }, KNOWN);
  assert.deepEqual(q.notes, ['Ignored: an unknown setting in the address.']);
  assert.equal(queryOfBoard(q), '?stage=bid');
  assert.deepEqual(readBoardQuery({ stage: 'bid' }, KNOWN).notes, []);
});

test('the markup: the filter form and the sort carry only the code parameters, a card links to exactly /deals/<id>, and a move form has no way to say who moved it', () => {
  const board = readFileSync(join(WEB, 'app/deals/board.jsx'), 'utf8');
  const filters = board.slice(board.indexOf('function Filters'), board.indexOf('function Grade'));
  assert.deepEqual([...new Set([...filters.matchAll(/\bname="([^"]+)"/g)].map((m) => m[1]))].sort(), ['dir', 'grade', 'metro', 'sort', 'stage', 'type']);
  assert.match(filters, /<form method="get" action="\/deals"/);
  assert.deepEqual([...board.matchAll(/\bhref=(\{[^}]*\}|"[^"]*")/g)].map((m) => m[1]).sort(), ['"/deals"', '{cardHref(card.id)}']);
  assert.equal(cardHref('deal-0a1b2c3d4e'), '/deals/deal-0a1b2c3d4e');
  assert.ok(!cardHref('deal-0a1b2c3d4e').includes('?'));
  // Every option's value is a code the board knows, never text from a deal.
  assert.doesNotMatch(filters, /value=\{[^}]*(title|name|street|city|id)\b/);
  const mf = readFileSync(join(WEB, 'app/deals/move-forms.jsx'), 'utf8');
  assert.deepEqual([...new Set([...mf.matchAll(/\bname=(?:"([^"]+)"|\{`([^`]+)`\})/g)].map((m) => m[1] ?? m[2].replace('${w.flag}', '*')))].sort(), ['back', 'expectFrom', 'flag:*', 'id', 'q', 'reason', 'seen', 'to']);
});

test('a deal whose stage history or record is damaged is a "could not be read" row, the deal page says so, and a move writes nothing and says why in plain words', async () => {
  const w = await world();
  const key = (id) => `deals/${id}.json`;
  const damage = { 'a null move': { ...body(w.fake, w.full), stage: 'screened', moves: [null] }, 'moves that are not a list': { ...body(w.fake, w.full), moves: 'none' }, 'an unknown stage': { ...body(w.fake, w.full), stage: 'closed' } };
  for (const [name, doc] of Object.entries(damage)) {
    const keep = w.fake.docs.get(key(w.full)).body;
    w.fake.docs.get(key(w.full)).body = doc;
    const version = w.fake.docs.get(key(w.full)).version;
    const b = await ops.boardPage(w.client, { params: {}, now: NOW, rest: w.rest });
    assert.deepEqual(b.groups.unreadable.map((c) => c.id), [w.full], name);
    assert.ok(b.groups.open.flatMap((g) => g.cards).every((c) => c.id !== w.full), `${name}: not on a stage`);
    assert.equal(b.groups.open[0].cards.length, 1, `${name}: the other deal is still there`);
    const p = await ops.dealPage(w.client, w.full, { now: NOW, rest: w.rest });
    assert.deepEqual([p.historyUnreadable, p.moves, p.moveOptions, p.stageLabel], ['The stage history of this deal could not be read.', [], [], null], name);
    assert.ok(p.shown, `${name}: the rest of the deal is shown`);
    await assert.rejects(ops.moveDealStage(w.client, { id: w.full, to: 'passed', expectFrom: 'found', seen: doc.updatedAt, by: 'Pat Example', now: NOW, rest: w.rest }), /^Error: The stage history of this deal could not be read\. It cannot be moved, and nothing was changed\.$/, name);
    assert.equal(w.fake.docs.get(key(w.full)).version, version, `${name}: nothing written`);
    w.fake.docs.get(key(w.full)).body = keep;
  }
  // A document stored as a list shows as a row under its own file's id, never "undefined", and its page cannot be opened as a deal.
  w.fake.docs.get(key(w.thin)).body = [];
  const b2 = await ops.boardPage(w.client, { params: {}, now: NOW, rest: w.rest });
  assert.deepEqual(b2.groups.unreadable.map((c) => c.id), [w.thin]);
  assert.ok(b2.groups.unreadable.every((c) => c.id !== undefined && c.title));
  await assert.rejects(ops.dealPage(w.client, w.thin, { now: NOW, rest: w.rest }), /could not be read/);
  // A record whose own id is another deal's is not shown as that deal.
  w.fake.docs.get(key(w.thin)).body = { ...body(w.fake, w.full), id: w.full };
  const b3 = await ops.boardPage(w.client, { params: {}, now: NOW, rest: w.rest });
  assert.deepEqual(b3.groups.unreadable.map((c) => c.id), [w.thin]);
});

test('a bad board section: the grade still works, the board uses the defaults and says so in one line; unreadable grade rules say the same', async () => {
  const w = await world();
  const real = (await import('../../src/dealgrade.mjs')).loadGradeInputs();
  const bad = () => ({ ...real, rules: { ...real.rules, board: { checks: { ...real.rules.board.checks, underwrittenNeedsRun: 'warn' } } } });
  const ok = await ops.boardPage(w.client, { params: {}, now: NOW, rest: w.rest });
  assert.deepEqual([ok.boardDefaults, ok.gradeUnavailable], [false, false]);
  const b = await ops.boardPage(w.client, { params: {}, now: NOW, rest: w.rest, loadGrade: bad });
  assert.deepEqual([b.boardDefaults, b.gradeUnavailable], [true, false], 'the board section is bad; the grade is not');
  assert.equal(b.groups.open[0].cards.find((c) => c.id === w.full).grade.parts.place.status, 'ok');
  const broken = await ops.boardPage(w.client, { params: {}, now: NOW, rest: w.rest, loadGrade: () => { throw new Error('nope'); } });
  assert.deepEqual([broken.boardDefaults, broken.gradeUnavailable], [true, true]);
  // The board component says so in one plain line.
  assert.match(readFileSync(join(WEB, 'app/deals/board.jsx'), 'utf8'), /The stage rules could not be read, so the built-in defaults are in use\./);
  // A move with the bad section still works, under the defaults (a run is needed for underwritten: the default is hard).
  await mv(w, w.full, 'screened', { loadGrade: bad }); await mv(w, w.full, 'researching', { loadGrade: bad });
  await assert.rejects(mv(w, w.full, 'underwritten', { loadGrade: bad }), /needs a saved run/);
});

test('a deal document that is empty, or whose own id is another deal\'s, is a "could not be read" row; its page cannot be opened; every action says one plain sentence that names no other deal', async () => {
  const w = await world();
  const key = (id) => `deals/${id}.json`;
  const SENTENCE = "This deal's record could not be read. Nothing was changed.";
  // An empty (null) document is on the board, under its file's id, and the other deal is still there.
  const keep = w.fake.docs.get(key(w.thin)).body;
  w.fake.docs.get(key(w.thin)).body = null;
  const b = await ops.boardPage(w.client, { params: {}, now: NOW, rest: w.rest });
  assert.deepEqual(b.groups.unreadable.map((c) => c.id), [w.thin]);
  assert.equal(b.groups.open.flatMap((g) => g.cards).length, 1);
  assert.equal(b.total, 2);
  w.fake.docs.get(key(w.thin)).body = keep;
  // A mismatched id: the deal page refuses (the id check on the page), and each action shows the plain sentence, never the unit of work's text.
  const mismatched = { ...body(w.fake, w.full), id: w.thin };
  w.fake.docs.get(key(w.full)).body = mismatched;
  await assert.rejects(ops.dealPage(w.client, w.full, { now: NOW, rest: w.rest }), /^Error: This deal's record could not be read\. Nothing was changed\.$/);
  const ctx = { denied: false, client: w.client, rest: w.rest, principal: PAT };
  const seen = mismatched.updatedAt;
  const before = JSON.stringify([...w.fake.docs.entries()].map(([p, d]) => [p, d.version]));
  const forms = [
    ['move', actions.move, { id: w.full, to: 'screened', expectFrom: 'found', seen }],
    ['saveInputs', actions.saveInputs, { id: w.full, seen, city: 'Elsewhere' }],
    ['saveRun', actions.saveRun, { id: w.full }],
  ];
  for (const [name, act, fields] of forms) {
    const d = deps(ctx);
    await assert.rejects(act(form(fields), d), /NEXT_REDIRECT/);
    assert.deepEqual(d.seen.flash, [['error', SENTENCE]], name);
    assert.ok(!d.seen.flash[0][1].includes(w.thin) && !/Unit of work|load list/.test(d.seen.flash[0][1]), name);
  }
  assert.equal(JSON.stringify([...w.fake.docs.entries()].map(([p, d]) => [p, d.version])), before, 'nothing was written');
});

test('a deal stored as a bare string, a number, true, null or a list: a "could not be read" row, the page and every action say one plain sentence, and nothing is written', async () => {
  const SENTENCE = "This deal's record could not be read. Nothing was changed.";
  const w = await world();
  const key = `deals/${w.thin}.json`;
  const ctx = { denied: false, client: w.client, rest: w.rest, principal: PAT };
  const kinds = { string: 'just some text', number: 7, true: true, null: null, array: [] };
  for (const [name, value] of Object.entries(kinds)) {
    w.fake.docs.get(key).body = value;
    const version = w.fake.docs.get(key).version;
    const b = await ops.boardPage(w.client, { params: {}, now: NOW, rest: w.rest });
    assert.deepEqual(b.groups.unreadable.map((c) => c.id), [w.thin], `${name}: a row of its own`);
    assert.equal(b.total, 2, `${name}: the other deal is still there`);
    await assert.rejects(ops.dealPage(w.client, w.thin, { now: NOW, rest: w.rest }), (e) => e.message === SENTENCE, name);
    const r = await pages.dealData({ denied: false, client: w.client, rest: w.rest, principal: PAT }, w.thin, undefined);
    assert.deepEqual([r.kind, r.text], ['error', SENTENCE], `${name}: the page says the sentence, no prefix, no raw error`);
    if (name === 'string' || name === 'array') {
      for (const [what, act, fields] of [['move', actions.move, { id: w.thin, to: 'screened', expectFrom: 'found', seen: 'x' }], ['saveInputs', actions.saveInputs, { id: w.thin, seen: 'x', city: 'Elsewhere' }], ['saveRun', actions.saveRun, { id: w.thin }]]) {
        const d = deps(ctx);
        await assert.rejects(act(form(fields), d), /NEXT_REDIRECT/);
        assert.deepEqual(d.seen.flash, [['error', SENTENCE]], `${name} ${what}`);
      }
    }
    assert.equal(w.fake.docs.get(key).version, version, `${name}: nothing was written`);
  }
});
