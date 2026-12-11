// The underwriting panel (src/uw-panel.mjs): two independent reads and a code chair.
// Invented asset, fake model clients, a throwaway data folder outside the repository. No network, no live model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeDir, models as shippedModels, fakeClient, textReply, loadJson, REPO } from './kit.mjs';
import { readJson, readJsonl, listFiles } from '../src/store.mjs';
import { loadAnalysisPlaybooks, evaluatePacket } from '../src/analysis.mjs';
import {
  runPanel, loadPanel, listPanelRuns, recordResolution, tallyResolutions, renderResolutionTally, checkIndependence,
  panelAssumptionTable, makeRerun, validateRead, chairSynthesis, PANEL_ASSUMPTIONS,
} from '../src/uw-panel.mjs';

const { playbooks, metros } = loadAnalysisPlaybooks();
const methods = loadJson('methods.json');
const NOW = new Date('2026-12-10T15:00:00Z');
const DAY = '2026-12-10';
const DEAL = 'panel-hotel-01';
const SPONSOR_MARK = 'SPONSOR-ONLY-PHRASE the claim sits above the collateral value so the collateral sets the price';
const SKEPTIC_MARK = 'SKEPTIC-ONLY-PHRASE the income will not hold through a contested foreclosure';
const MODEL_STATED = '$5,000,000';   // a result a model must never be allowed to put on the page

// models.json as shipped, plus the three jobs this module proposes (the owner adds them; see docs/underwriting-panel.md).
const models = () => ({
  ...shippedModels(),
  uwSponsor: { model: 'claude-haiku-5-5', effort: 'high', maxTokens: 6000 },
  uwSkeptic: { model: 'claude-sonnet-5-5', effort: 'high', maxTokens: 6000 },
  uwChair: { model: 'claude-haiku-5-5', effort: 'low', maxTokens: 1500 },
});

const fact = (value, evidenceRef, source = 'bank_tape', asOf = '2026-12-01') => ({ value, source, asOf, evidenceRef });
const packet = (over = {}) => ({
  schemaVersion: '1.0', track: 'sourcing_handoff', assetId: 'inv-hotel-austin-01', sector: 'hospitality', metro: '12420', holderKind: 'bank',
  sourcingSignoff: { by: 'Pat Example', on: DAY },
  ownership: { capitalStructure: 'bank_whole_loan', verificationStatus: 'recorded_only', titleEntity: 'Example Hotel SPE LLC', currentHolder: 'Example Community Bank', primaryDecisionSeats: ['Special Assets Officer'] },
  facts: {
    loan_balance: fact(9000000, 'tape.xlsx#R4'), total_owed_payoff: fact(9500000, 'payoff.pdf#p1'), loan_rate: fact(0.0675, 'note.pdf#p2'),
    lien_position: fact('first', 'title.pdf#schedB', 'public_record'), property_size: fact(110, 'appraisal.pdf#p3', 'public_record'),
    noi_t12: fact(1200000, 't12.xlsx#A22', 'bank_tape', '2026-11-30'), occupancy: fact(0.71, 'str.pdf#p1', 'bank_tape', '2026-11-30'),
  },
  ...over,
});

const challenge = (assumption, direction, proposedValue, reason = 'The file does not support the table value.') => ({ assumption, direction, proposedValue, reason, evidenceNeeded: 'The document that settles it.' });
const sponsorRead = (over = {}) => ({
  stance: 'pursue_with_conditions', summary: SPONSOR_MARK, challenges: [],
  risks: [{ category: 'franchise_management', risk: 'A flag loss on transfer would break the payoff case.', evidenceNeeded: 'The franchise agreement and comfort letter.' }],
  questions: ['Is the loan on non-accrual?'],
  paths: [{ path: 'dpo', case: 'The borrower has a refinance gap and a reason to pay off at a discount.', dependsOn: 'A refinance term sheet in hand.' }],
  ...over,
});
const skepticRead = (over = {}) => ({
  stance: 'proceed_only_if_cleared', summary: SKEPTIC_MARK,
  challenges: [challenge('capRate', 'higher', 0.11, 'Distressed limited-service hotels trade wider than the table cap rate.')],
  risks: [{ category: 'tax_liens', risk: 'Unpaid occupancy and property taxes would prime the mortgage.', evidenceNeeded: 'A tax certificate.' }],
  questions: ['Are property and occupancy taxes current?'],
  ...over,
});

const world = (sponsorReplies, skepticReplies, chairReplies = null) => ({
  dir: makeDir(),
  clients: { sponsor: fakeClient(sponsorReplies.map((r) => (r instanceof Error ? r : textReply(r)))), skeptic: fakeClient(skepticReplies.map((r) => (r instanceof Error ? r : textReply(r)))), ...(chairReplies ? { chair: fakeClient(chairReplies.map((r) => textReply(r))) } : {}) },
});
const run = (w, over = {}) => runPanel({ dir: w.dir, dealId: DEAL, packet: packet(), clients: w.clients, models: models(), playbooks, metros, methods, now: NOW, ...over });
const sentTo = (client) => JSON.stringify(client.calls.map((c) => c.params));
const money = (n) => `$${Math.round(n).toLocaleString('en-US')}`;
// The bid the Track 2 engine gives with one playbook value changed: worked out here, independently of the panel's re-run code.
const bidsWith = (mutate) => {
  const pb = structuredClone(playbooks);
  mutate(pb.assumptions);
  return evaluatePacket({ packet: packet(), playbooks: pb, metros, asOfDate: DAY }).baseRun.exits;
};

test('independence: neither prompt ever contains the other read, both get the same hashed input, and the hashes are recorded', async () => {
  // The sponsor needs a repair, so it is called again AFTER the skeptic's output exists: the repair must not carry it either.
  const w = world([sponsorRead({ summary: `${SPONSOR_MARK} worth ${MODEL_STATED}` }), sponsorRead()], [skepticRead()]);
  const out = await run(w);
  assert.equal(out.ok, true);
  assert.equal(w.clients.sponsor.calls.length, 2);
  assert.equal(w.clients.skeptic.calls.length, 1);
  assert.ok(!sentTo(w.clients.sponsor).includes('SKEPTIC-ONLY-PHRASE'), 'the sponsor was sent the skeptic\'s read');
  assert.ok(!sentTo(w.clients.skeptic).includes('SPONSOR-ONLY-PHRASE'), 'the skeptic was sent the sponsor\'s read');

  const { reads, independence } = out.record;
  assert.equal(independence.ok, true);
  assert.equal(independence.sameInput, true);
  assert.equal(reads.sponsor.inputHash, reads.skeptic.inputHash);
  assert.equal(reads.sponsor.inputHash, independence.inputHash);
  assert.notEqual(reads.sponsor.promptHash, reads.skeptic.promptHash);
  assert.equal(reads.sponsor.repairPromptHashes.length, 1);
  assert.notEqual(reads.sponsor.job, reads.skeptic.job);
  assert.notEqual(reads.sponsor.model, reads.skeptic.model);

  // The recorded hashes are the hashes of what was actually sent: the same data block in both first prompts, and each whole prompt.
  const first = (client) => ({ system: client.calls[0].params.system[0].text, user: client.calls[0].params.messages[0].content });
  const block = (user) => user.match(/<packet_and_evaluation>[\s\S]*<\/packet_and_evaluation>/)[0];
  const sha = (s) => createHash('sha256').update(s).digest('hex');
  const s = first(w.clients.sponsor);
  const k = first(w.clients.skeptic);
  assert.equal(block(s.user), block(k.user));
  assert.equal(sha(block(s.user)), independence.inputHash);
  assert.equal(sha(`${s.system}\n\n${s.user}`), reads.sponsor.promptHash);
  assert.equal(sha(`${k.system}\n\n${k.user}`), reads.skeptic.promptHash);
  assert.notEqual(s.system, k.system);

  // Neither the borrower's entity nor the seller's name is in a prompt, and the stored record keeps hashes, not prompts or raw replies.
  for (const client of [w.clients.sponsor, w.clients.skeptic]) for (const name of ['Example Hotel SPE LLC', 'Example Community Bank']) assert.ok(!sentTo(client).includes(name));
  assert.equal(reads.sponsor.sent, undefined);
  assert.equal(reads.sponsor.outputs, undefined);
  const logged = readJsonl(join(w.dir, 'audit.jsonl')).find((l) => l.type === 'uw_panel');
  assert.equal(logged.inputHash, independence.inputHash);
  assert.deepEqual(logged.promptHashes, { sponsor: reads.sponsor.promptHash, skeptic: reads.skeptic.promptHash });
});

test('independence check: text sent to one reviewer that contains the other\'s output, or different inputs, is caught', () => {
  const out = 'x'.repeat(60);
  const clean = { sponsor: { inputHash: 'a', sent: ['sys', 'user'], outputs: ['sponsor says ' + out] }, skeptic: { inputHash: 'a', sent: ['sys', 'user'], outputs: ['skeptic says ' + out] } };
  assert.equal(checkIndependence(clean).ok, true);
  const leaked = { ...clean, sponsor: { ...clean.sponsor, sent: ['sys', `user plus skeptic says ${out}`] } };
  assert.equal(checkIndependence(leaked).ok, false);
  assert.match(checkIndependence(leaked).leaks[0], /sent to the sponsor contains the skeptic/);
  const differing = { ...clean, skeptic: { ...clean.skeptic, inputHash: 'b' } };
  assert.equal(checkIndependence(differing).sameInput, false);
  assert.equal(checkIndependence(differing).ok, false);
});

test('a read with an off-list figure is NOT USABLE, gets one repair, then stays blocked; nothing it said reaches the memo', async () => {
  const bad = skepticRead({ summary: `${SKEPTIC_MARK}; the bid falls to ${MODEL_STATED} and value drops 37%.` });
  const w = world([sponsorRead()], [bad, bad, bad]);
  const out = await run(w);
  const r = out.record.reads.skeptic;
  assert.equal(w.clients.skeptic.calls.length, 2, 'one call and exactly one repair (maxRepairs in models.json)');
  assert.equal(r.status, 'blocked');
  assert.equal(r.verdict, 'NOT USABLE');
  assert.equal(r.repairs, 1);
  assert.equal(r.read, null);
  assert.deepEqual(r.errors.map((e) => e.code), ['FIGURE_NOT_ALLOWED', 'FIGURE_NOT_ALLOWED']);
  const repair = w.clients.skeptic.calls[1].params.messages.at(-1).content;
  assert.match(repair, /NOT USABLE/);
  assert.ok(repair.includes(MODEL_STATED) && repair.includes('37%'));
  assert.ok(!out.memo.includes(MODEL_STATED));
  assert.ok(!out.memo.includes('SKEPTIC-ONLY-PHRASE'));
  assert.match(out.memo, /Credit skeptic: MISSING — NOT USABLE \(blocked\)/);
  assert.equal(out.record.synthesis.bidRange, null);

  // maxRepairs 0: no second chance at all.
  const w0 = world([sponsorRead()], [bad]);
  const out0 = await run(w0, { models: { ...models(), maxRepairs: 0 } });
  assert.equal(w0.clients.skeptic.calls.length, 1);
  assert.equal(out0.record.reads.skeptic.status, 'blocked');
});

test('a proposed assumption triggers a CODE re-run whose bid is in the memo, while the number the model stated is not', async () => {
  const stated = skepticRead({ challenges: [challenge('capRate', 'higher', 0.11, `At that cap rate the bid falls to ${MODEL_STATED}.`)] });
  const w = world([sponsorRead()], [stated, skepticRead()]);
  const out = await run(w);
  const r = out.record.reads.skeptic;
  assert.equal(r.status, 'usable');
  assert.equal(r.repairs, 1);

  const expected = bidsWith((a) => { a.sectors.hospitality.capRateBase = 0.11; });
  const table = bidsWith(() => {});
  const d = out.record.synthesis.disagreements.find((x) => x.assumption === 'capRate');
  assert.equal(d.id, 'd-capRate');
  assert.equal(d.kind, 'one_sided');
  assert.deepEqual(d.raisedBy, ['skeptic']);
  assert.equal(d.positions.skeptic.run.exits.foreclose.maxBid, expected.foreclose.maxBid);
  assert.equal(d.positions.skeptic.run.exits.dpo.maxBid, expected.dpo.maxBid);
  assert.equal(d.positions.sponsor.holds, 'table');
  assert.equal(d.positions.sponsor.run.exits.foreclose.maxBid, table.foreclose.maxBid);
  assert.ok(expected.foreclose.maxBid < table.foreclose.maxBid);
  assert.ok(out.memo.includes(money(expected.foreclose.maxBid)), 'the code-computed bid is in the memo');
  assert.ok(out.memo.includes(money(expected.dpo.maxBid)));
  assert.ok(!out.memo.includes(MODEL_STATED), 'the model-stated number is not in the memo');
  assert.match(out.memo, /proposes 11% \(a proposed input, not a result\)/);

  // Code also answers what paying the table's bid would earn if the skeptic is right: below the hurdle, and never from the model.
  const ret = d.positions.skeptic.run.returnAtTableBid.foreclose;
  assert.equal(ret.status, 'computed');
  assert.ok(ret.value < playbooks.assumptions.targetUnleveredReturn);
  assert.match(out.memo, /code computes an annual unlevered return of/);
});

test('the re-run changes one value on copies and leaves the packet and playbooks untouched', () => {
  const p = packet();
  const before = JSON.stringify([p, playbooks]);
  const evaluation = evaluatePacket({ packet: p, playbooks, metros, asOfDate: DAY });
  const table = panelAssumptionTable({ packet: p, playbooks, evaluation });
  assert.deepEqual(table.map((r) => r.key), Object.keys(PANEL_ASSUMPTIONS));
  assert.equal(table.find((r) => r.key === 'capRate').value, 0.095);
  assert.equal(table.find((r) => r.key === 'fcStateMonths').value, 4);
  assert.equal(table.find((r) => r.key === 'noi').value, 1200000);
  const rerun = makeRerun({ packet: p, playbooks, metros, asOfDate: DAY, evaluation, table });
  assert.deepEqual(rerun([]).exits.dpo.maxBid, evaluation.baseRun.exits.dpo.maxBid);
  const lowerNoi = rerun([{ key: 'noi', value: 1000000 }]);
  assert.ok(lowerNoi.baseValue < evaluation.baseRun.baseValue);
  const longer = rerun([{ key: 'fcStateMonths', value: 14 }]);
  assert.equal(longer.exits.foreclose.months, evaluation.baseRun.exits.foreclose.months + 10);
  assert.ok(longer.exits.foreclose.maxBid < evaluation.baseRun.exits.foreclose.maxBid);
  assert.equal(rerun([{ key: 'targetReturn', value: 0.2 }]).returnAtTableBid, null);
  assert.throws(() => rerun([{ key: 'madeUp', value: 1 }]), /not in the assumption table/);
  assert.throws(() => rerun([{ key: 'capRate', value: 9.5 }]), /decimal/);
  assert.throws(() => rerun([{ key: 'lienPosition', value: 2 }]), /condition, not a number/);
  assert.equal(JSON.stringify([p, playbooks]), before);
});

test('an unknown assumption key is rejected, as are a stated result, a mismatched direction and a mistyped value', async () => {
  const p = packet();
  const evaluation = evaluatePacket({ packet: p, playbooks, metros, asOfDate: DAY });
  const table = panelAssumptionTable({ packet: p, playbooks, evaluation });
  const codes = (data, role = 'skeptic') => validateRead({ role, data, table }).errors.map((e) => e.code);
  assert.deepEqual(codes(skepticRead()), []);
  assert.deepEqual(codes(sponsorRead(), 'sponsor'), []);
  assert.deepEqual(codes(skepticRead({ challenges: [challenge('exitCapRate', 'higher', 0.11)] })), ['UNKNOWN_ASSUMPTION']);
  assert.deepEqual(codes(skepticRead({ challenges: [{ ...challenge('capRate', 'higher', 0.11), resultingBid: 5000000 }] })), ['BAD_SHAPE']);
  assert.deepEqual(codes(skepticRead({ challenges: [challenge('capRate', 'lower', 0.11)] })), ['DIRECTION_MISMATCH']);
  assert.deepEqual(codes(skepticRead({ challenges: [challenge('capRate', 'unsupported', 0.11)] })), ['DIRECTION_MISMATCH']);
  assert.deepEqual(codes(skepticRead({ challenges: [challenge('capRate', 'higher', 11)] })), ['BAD_VALUE']);
  assert.deepEqual(codes(skepticRead({ challenges: [challenge('lienPosition', 'higher', 2)] })), ['BAD_VALUE']);
  assert.deepEqual(codes(skepticRead({ challenges: [challenge('capRate', 'higher', 0.11), challenge('capRate', 'higher', 0.12)] })), ['DUPLICATE_ASSUMPTION']);
  assert.deepEqual(codes(skepticRead({ stance: 'pursue' })), ['BAD_STANCE']);
  assert.deepEqual(codes(skepticRead({ risks: [{ category: 'vibes', risk: 'x', evidenceNeeded: 'y' }] })), ['BAD_CATEGORY']);
  assert.deepEqual(codes({ ...skepticRead(), bid: 1 }), ['BAD_SHAPE']);
  assert.equal(validateRead({ role: 'skeptic', data: skepticRead({ challenges: [challenge('exitCapRate', 'higher', 0.11)] }), table }).read, null);

  // Through the panel: the read is refused, repaired once, and stays blocked. No re-run happens for a key the table does not have.
  const unknown = skepticRead({ challenges: [challenge('exitCapRate', 'higher', 0.11)] });
  const w = world([sponsorRead()], [unknown]);
  const out = await run(w);
  assert.equal(w.clients.skeptic.calls.length, 2);
  assert.equal(out.record.reads.skeptic.status, 'blocked');
  assert.deepEqual(out.record.reads.skeptic.errors.map((e) => e.code), ['UNKNOWN_ASSUMPTION']);
  assert.match(w.clients.skeptic.calls[1].params.messages.at(-1).content, /exitCapRate.*not a key in the assumption table/);
  assert.deepEqual(out.record.synthesis.disagreements, []);
});

test('the chair lists each disagreement with both positions and the settling document, and gives a range, never an average', async () => {
  const sponsor = sponsorRead({ challenges: [challenge('capRate', 'lower', 0.085), challenge('noi', 'lower', null)] });
  const skeptic = skepticRead({ challenges: [challenge('capRate', 'higher', 0.11), challenge('noi', 'lower', 1000000), challenge('fcStateMonths', 'higher', 10), challenge('lienPosition', 'unsupported', null)] });
  const w = world([sponsor], [skeptic]);
  const out = await run(w);
  const s = out.record.synthesis;
  assert.equal(s.status, 'both_reads');
  assert.equal(s.recommendation, null);

  // Aligned by assumption key.
  assert.deepEqual(s.disagreements.map((d) => [d.id, d.kind]), [['d-capRate', 'opposed'], ['d-fcStateMonths', 'one_sided'], ['d-lienPosition', 'one_sided']]);
  assert.deepEqual(s.agreements.map((a) => [a.assumption, a.direction, a.valuesDiffer]), [['noi', 'lower', false]]);
  assert.ok(s.unchallenged.includes('targetReturn') && !s.unchallenged.includes('capRate'));

  // Each disagreement names the document that would settle it.
  const by = Object.fromEntries([...s.disagreements, ...s.agreements].map((d) => [d.assumption, d.settledBy]));
  assert.match(by.capRate, /appraisal.*sales comps/i);
  assert.match(by.noi, /T-12.*rent roll/i);
  assert.match(by.fcStateMonths, /Counsel's foreclosure memo/);
  assert.match(by.lienPosition, /title commitment/i);
  for (const d of s.disagreements) assert.ok(out.memo.includes(d.settledBy), `${d.id} settling document is in the memo`);

  // Both positions on the cap rate carry the bid code computed under each.
  const cap = s.disagreements[0];
  const low = bidsWith((a) => { a.sectors.hospitality.capRateBase = 0.11; });
  const high = bidsWith((a) => { a.sectors.hospitality.capRateBase = 0.085; });
  assert.equal(cap.positions.skeptic.run.exits.dpo.maxBid, low.dpo.maxBid);
  assert.equal(cap.positions.sponsor.run.exits.dpo.maxBid, high.dpo.maxBid);
  assert.ok(out.memo.includes(money(low.dpo.maxBid)) && out.memo.includes(money(high.dpo.maxBid)));
  // A condition has no number to re-run: the document settles it.
  assert.equal(s.disagreements[2].positions.skeptic.run, null);

  // A RANGE whose two ends are code re-runs, each labelled with the scenario it came from. No midpoint anywhere.
  assert.ok(s.bidRange.low.bid < s.bidRange.high.bid);
  const allBids = s.bidRange.scenarios.flatMap((x) => Object.values(x.exits)).filter((n) => typeof n === 'number');
  assert.equal(s.bidRange.low.bid, Math.min(...allBids));
  assert.equal(s.bidRange.high.bid, Math.max(...allBids));
  assert.match(s.bidRange.high.scenario, /Sponsor case/);
  assert.match(s.bidRange.low.scenario, /Credit skeptic/);
  assert.ok(s.bidRange.scenarios.some((x) => /all of its proposed values together/.test(x.label)));
  assert.match(out.memo, /This is a range, not a recommendation, and no point inside it is the panel's answer\./);
  const midpoints = [(s.bidRange.low.bid + s.bidRange.high.bid) / 2, (low.dpo.maxBid + high.dpo.maxBid) / 2, (low.foreclose.maxBid + high.foreclose.maxBid) / 2];
  for (const m of midpoints) assert.ok(!out.memo.includes(money(m)), 'a blended midpoint must not appear');
  assert.ok(!/midpoint|average|blended/i.test(JSON.stringify(Object.keys(s))));
  assert.ok(!/\b(midpoint|average|blend)/i.test(out.memo.replace(/never .*$/gm, '')));

  // The decisions are listed for a principal, one per disagreement, plus the value both reads doubt.
  const kinds = s.forPrincipal.map((p) => p.kind);
  assert.equal(kinds.filter((k) => k === 'disagreement').length, 3);
  assert.ok(kinds.includes('table_value') && kinds.includes('holder_chain') && kinds.includes('provisional'));
  assert.match(out.memo, /## 6\. For a principal to decide/);
  assert.deepEqual(s.risksToClear.map((r) => r.raisedBy), ['sponsor', 'skeptic']);
});

test('fails closed: one reviewer failing still yields a memo, which says a read is missing and gives no bid range', async () => {
  const w = world([sponsorRead({ challenges: [challenge('capRate', 'lower', 0.085)] })], [new Error('upstream down')]);
  const out = await run(w);
  assert.equal(out.ok, true);
  const s = out.record.synthesis;
  assert.equal(out.record.reads.skeptic.status, 'failed');
  assert.equal(out.record.reads.skeptic.errors[0].code, 'MODEL_CALL');
  assert.equal(s.status, 'one_read');
  assert.deepEqual(s.missing.map((m) => m.role), ['skeptic']);
  assert.equal(s.bidRange, null);
  assert.equal(s.recommendation, null);
  assert.match(s.bidRangeWithheld, /no bid range from one read/);
  assert.deepEqual(s.disagreements, []);
  assert.deepEqual(s.agreements, []);
  assert.equal(s.unopposed.length, 1);
  assert.equal(s.forPrincipal.find((p) => p.kind === 'missing_read').text.includes('credit skeptic'), true);
  assert.match(out.memo, /A READ IS MISSING/);
  assert.match(out.memo, /\*\*No bid range\.\*\*/);
  assert.match(out.memo, /Credit skeptic: MISSING/);
  assert.ok(existsSync(out.memoPath));

  // Both failing: still a memo, still no range.
  const w2 = world([new Error('down')], [new Error('down')]);
  const out2 = await run(w2);
  assert.equal(out2.record.synthesis.status, 'no_reads');
  assert.equal(out2.record.synthesis.bidRange, null);

  // The chair alone, handed one usable read, behaves the same.
  const p = packet();
  const evaluation = evaluatePacket({ packet: p, playbooks, metros, asOfDate: DAY });
  const table = panelAssumptionTable({ packet: p, playbooks, evaluation });
  const rerun = makeRerun({ packet: p, playbooks, metros, asOfDate: DAY, evaluation, table });
  const alone = chairSynthesis({ evaluation, table, reads: { skeptic: { status: 'usable', read: validateRead({ role: 'skeptic', data: skepticRead(), table }).read } }, rerun });
  assert.equal(alone.bidRange, null);
  assert.deepEqual(alone.missing, [{ role: 'sponsor', status: 'not_run', why: [] }]);
});

test('a hard stop withholds the range even with two usable reads; an invalid packet is refused before any model is called', async () => {
  const second = packet({ facts: { ...packet().facts, lien_position: fact('second', 'title.pdf#schedB', 'public_record') } });
  const w = world([sponsorRead()], [skepticRead()]);
  const out = await run(w, { packet: second });
  assert.equal(out.record.synthesis.status, 'both_reads');
  assert.equal(out.record.synthesis.bidRange, null);
  assert.match(out.record.synthesis.bidRangeWithheld, /kill-switch/);
  assert.equal(out.record.synthesis.forPrincipal[0].kind, 'hard_stop');

  const w2 = world([sponsorRead()], [skepticRead()]);
  const refused = await run(w2, { packet: { ...packet(), schemaVersion: '0.9' } });
  assert.equal(refused.ok, false);
  assert.equal(refused.refused, true);
  assert.equal(w2.clients.sponsor.calls.length + w2.clients.skeptic.calls.length, 0);
  assert.deepEqual(listFiles(join(w2.dir, 'panel', DEAL), '.json'), []);
});

test('dryRun returns both prompts and calls no model, writes nothing', async () => {
  const w = world([sponsorRead()], [skepticRead()]);
  const out = await run(w, { dryRun: true });
  assert.equal(out.ok, true);
  assert.equal(out.dryRun, true);
  assert.equal(w.clients.sponsor.calls.length + w.clients.skeptic.calls.length, 0);
  assert.match(out.prompts.sponsor.system, /SPONSOR/);
  assert.match(out.prompts.skeptic.system, /CREDIT SKEPTIC/);
  assert.match(out.prompts.skeptic.user, /tax_liens/);
  assert.match(out.prompts.sponsor.user, /loan_to_own/);
  assert.equal(out.prompts.sponsor.inputHash, out.prompts.skeptic.inputHash);
  assert.deepEqual(out.prompts.sponsor.schema.properties.challenges.items.properties.assumption.enum, Object.keys(PANEL_ASSUMPTIONS));
  assert.equal(out.prompts.skeptic.model, 'claude-sonnet-5-5');
  assert.equal(existsSync(join(w.dir, 'panel')), false);
  assert.equal(existsSync(join(w.dir, 'audit.jsonl')), false);
  // A dry run needs no client at all; a real run without one says which is missing.
  assert.equal((await run({ dir: w.dir, clients: {} }, { dryRun: true })).ok, true);
  await assert.rejects(run({ dir: w.dir, clients: { sponsor: w.clients.sponsor } }), /clients\.skeptic is required/);
  // The dry run's prompt hash is the one a real run records.
  const real = await run(w);
  assert.equal(real.record.reads.sponsor.promptHash, out.prompts.sponsor.promptHash);
});

test('persists the record and a readable memo, tags the method, records usage and cost per reviewer, and audits', async () => {
  const w = world([sponsorRead()], [skepticRead()]);
  const out = await run(w);
  assert.equal(out.path, join(w.dir, 'panel', DEAL, `${DAY}.json`));
  assert.equal(out.memoPath, join(w.dir, 'panel', DEAL, `${DAY}.md`));
  const rec = readJson(out.path, null);
  assert.equal(rec.track, 'underwriting_panel');
  assert.deepEqual(rec.method, { element: 'underwriting', version: methods.elements.underwriting.champion });
  assert.equal(rec.assetId, 'inv-hotel-austin-01');
  for (const role of ['sponsor', 'skeptic']) {
    assert.equal(rec.reads[role].usage.input_tokens, 1000);
    assert.equal(rec.reads[role].usage.output_tokens, 500);
    assert.ok(rec.reads[role].costUsd > 0);
  }
  assert.ok(rec.reads.skeptic.costUsd > rec.reads.sponsor.costUsd, 'each reviewer is priced on its own job\'s model');
  assert.equal(rec.costUsd, Math.round((rec.reads.sponsor.costUsd + rec.reads.skeptic.costUsd) * 10000) / 10000);
  assert.equal(rec.chair, null);
  const memo = readFileSync(out.memoPath, 'utf8');
  assert.equal(memo, out.memo);
  for (const heading of ['## 1. The deterministic base', '## 2. The two reads', '## 3. Where the reads agree', '## 4. Where the reads disagree', '## 5. Bid range from the code re-runs', '## 6. For a principal to decide', '## Audit']) assert.ok(memo.includes(heading), heading);
  assert.match(memo, /Method: underwriting v1\./);
  assert.match(memo, /Chair prose: not requested \(the chair is code\)/);
  const logged = readJsonl(join(w.dir, 'audit.jsonl')).filter((l) => l.type === 'uw_panel');
  assert.equal(logged.length, 1);
  assert.equal(logged[0].dealId, DEAL);
  assert.equal(logged[0].method, 'v1');
  assert.ok(!JSON.stringify(logged[0]).includes('ONLY-PHRASE'), 'the audit log holds no model text');

  // A second run the same day is kept beside the first, never over it. Without `methods` the run is untagged.
  const again = await run(w, { methods: null });
  assert.equal(again.run, `${DAY}-02`);
  assert.equal(again.record.method, null);
  assert.deepEqual(listPanelRuns({ dir: w.dir, dealId: DEAL }), [DAY, `${DAY}-02`]);
  assert.equal(loadPanel({ dir: w.dir, dealId: DEAL }).run, `${DAY}-02`);
  assert.equal(loadPanel({ dir: w.dir, dealId: DEAL, run: DAY }).method.version, 'v1');

  // Refusals a principal can act on.
  await assert.rejects(run(w, { dir: join(REPO, 'tmp-panel') }), /inside the repository/);
  await assert.rejects(run(w, { dealId: '../escape' }), /Invalid id/);
  await assert.rejects(run(w, { models: { ...shippedModels(), uwSponsor: undefined } }), /no usable "uwSponsor" job/);
  assert.throws(() => loadPanel({ dir: w.dir, dealId: 'never-run' }), /No panel has been run/);
});

test('the optional chair prose is number-checked and dropped when it fails; the memo is complete without it', async () => {
  const good = { narrative: 'The cap rate is the disagreement that moves the bid most; obtain the appraisal and closed sales comps first.' };
  const w = world([sponsorRead()], [skepticRead()], [good]);
  const out = await run(w);
  assert.equal(out.record.chair.status, 'used');
  assert.match(out.memo, /## 8\. Chair's connecting note/);
  assert.ok(out.memo.includes(good.narrative));
  const chairPrompt = w.clients.chair.calls[0].params;
  assert.match(chairPrompt.system[0].text, /no average, midpoint/);
  assert.ok(chairPrompt.messages[0].content.includes('d-capRate'));

  // It may quote a code re-run figure, but not one of its own (here: a split-the-difference number).
  const d = out.record.synthesis.disagreements[0];
  const quoted = { narrative: `Under the skeptic's cap rate the foreclosure bid is ${money(d.positions.skeptic.run.exits.foreclose.maxBid)}.` };
  const w2 = world([sponsorRead()], [skepticRead()], [quoted]);
  assert.equal((await run(w2)).record.chair.status, 'used');

  const blended = { narrative: `Splitting the difference suggests a bid near ${MODEL_STATED}.` };
  const w3 = world([sponsorRead()], [skepticRead()], [blended]);
  const out3 = await run(w3);
  assert.equal(w3.clients.chair.calls.length, 2);
  assert.equal(out3.record.chair.status, 'dropped');
  assert.equal(out3.record.chair.narrative, null);
  assert.ok(!out3.memo.includes(MODEL_STATED));
  assert.ok(!out3.memo.includes('## 8.'));
  assert.match(out3.memo, /Chair prose: dropped/);
  assert.ok(out3.record.synthesis.bidRange, 'the synthesis does not depend on the prose');
});

test('resolutions: a principal records what settled a disagreement, and the tally shows whose objections proved right', async () => {
  const sponsor = sponsorRead({ challenges: [challenge('capRate', 'lower', 0.085), challenge('dpoMonths', 'lower', 4)] });
  const skeptic = skepticRead({ challenges: [challenge('capRate', 'higher', 0.11), challenge('fcStateMonths', 'higher', 10), challenge('noi', 'lower', 1000000)] });
  const w = world([sponsor], [skeptic]);
  await run(w);
  const rec = recordResolution({ dir: w.dir, dealId: DEAL, disagreementId: 'd-capRate', settledBy: 'Appraisal dated 2027-01-15', favored: 'skeptic', by: 'Pat Example', now: NOW });
  assert.deepEqual([rec.assumption, rec.kind, rec.raisedBy, rec.run, rec.method, rec.sector], ['capRate', 'opposed', ['sponsor', 'skeptic'], DAY, 'v1', 'hospitality']);
  assert.deepEqual(rec.models, { sponsor: 'claude-haiku-5-5', skeptic: 'claude-sonnet-5-5' });
  recordResolution({ dir: w.dir, dealId: DEAL, disagreementId: 'd-fcStateMonths', settledBy: 'Counsel foreclosure memo', favored: 'skeptic', by: 'Pat Example', now: NOW });
  recordResolution({ dir: w.dir, dealId: DEAL, disagreementId: 'd-noi', settledBy: 'T-12 and rent roll', favored: 'neither', by: 'Pat Example', now: NOW });
  // A principal who learns more records again: the last record stands.
  recordResolution({ dir: w.dir, dealId: DEAL, disagreementId: 'd-dpoMonths', settledBy: 'Borrower term sheet', favored: 'skeptic', by: 'Pat Example', now: NOW });
  recordResolution({ dir: w.dir, dealId: DEAL, disagreementId: 'd-dpoMonths', settledBy: 'Signed refinance commitment', favored: 'sponsor', by: 'Pat Example', now: NOW });

  const t = tallyResolutions({ dir: w.dir });
  assert.equal(t.total, 4);
  assert.deepEqual(t.favored, { sponsor: 1, skeptic: 2, neither: 1 });
  assert.deepEqual(t.reviewers.skeptic, { raised: 3, upheld: 2, overruled: 0, neither: 1, rate: 1 });
  assert.deepEqual(t.reviewers.sponsor, { raised: 2, upheld: 1, overruled: 1, neither: 0, rate: 0.5 });
  assert.deepEqual(t.byAssumption.capRate, { sponsor: 0, skeptic: 1, neither: 0 });
  assert.deepEqual(t.byAssumption.dpoMonths, { sponsor: 1, skeptic: 0, neither: 0 });
  const text = renderResolutionTally(t);
  assert.match(text, /4 disagreement\(s\) settled by a document: sponsor favoured 1, skeptic favoured 2, neither 1\./);
  assert.match(text, /Credit skeptic\s+raised\s+3\s+upheld\s+2/);
  assert.equal(tallyResolutions({ dir: w.dir, since: '2027-01-01' }).total, 0);
  assert.equal(tallyResolutions({ dir: makeDir() }).reviewers.sponsor.rate, null);
  assert.equal(readJsonl(join(w.dir, 'audit.jsonl')).filter((l) => l.type === 'uw_panel_resolution').length, 5);

  assert.throws(() => recordResolution({ dir: w.dir, dealId: DEAL, disagreementId: 'd-madeUp', settledBy: 'x', favored: 'skeptic', by: 'Pat Example' }), /not a disagreement in panel.*d-capRate/);
  assert.throws(() => recordResolution({ dir: w.dir, dealId: DEAL, disagreementId: 'd-capRate', settledBy: 'x', favored: 'both', by: 'Pat Example' }), /favored must be one of/);
  assert.throws(() => recordResolution({ dir: w.dir, dealId: DEAL, disagreementId: 'd-capRate', settledBy: 'x', favored: 'skeptic', by: '' }), /--by NAME is required/);
  assert.throws(() => recordResolution({ dir: w.dir, dealId: DEAL, disagreementId: 'd-capRate', settledBy: '', favored: 'skeptic', by: 'Pat Example' }), /--settled-by is required/);
  assert.throws(() => tallyResolutions({ dir: w.dir, since: 'last week' }), /YYYY-MM-DD/);
});
