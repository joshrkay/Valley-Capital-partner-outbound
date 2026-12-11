// Investor lenses (src/investor-lenses.mjs, docs/investor-lenses.md): a deal read through a published investing discipline.
// Invented data only; a throwaway folder outside the repository; a fake model client. No network and no live model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { makeDir, fakeClient, textReply, REPO } from './kit.mjs';
import { readJsonl } from '../src/store.mjs';
import { loadAnalysisPlaybooks } from '../src/analysis.mjs';
import {
  loadLenses, lensProblems, pickLenses, validateLensRead, leanOf, runLenses, loadLensRun, renderLenses, renderLensList,
  FINDINGS, LEANS, LENS_JOB,
} from '../src/investor-lenses.mjs';

const { playbooks, metros } = loadAnalysisPlaybooks();
const NOW = new Date('2026-12-10T15:00:00Z');
const DAY = '2026-12-10';
const DEAL = 'lens-hotel-01';
const doc = loadLenses();
const ZELL = doc.lenses.find((l) => l.id === 'downside_first');
const models = () => ({ [LENS_JOB]: { model: 'fake-model', effort: 'high', maxTokens: 4000 }, prices: { 'fake-model': { in: 0.1, out: 0.5 } }, maxRepairs: 1 });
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
// A reply that answers every question of a lens. `findings` overrides one question's finding by id.
const reply = (lens, findings = {}, over = {}) => ({
  tests: lens.questions.map((q) => { const finding = findings[q.id] ?? 'holds'; return { question: q.id, finding, why: `The file speaks to this (tape.xlsx#R4) for ${q.id}.`, evidenceNeeded: finding === 'cannot_tell' ? `A document that settles ${q.id}` : '' }; }),
  questionsForSeller: ['Is there a current appraisal?'], summary: 'The file is thin on supply and on cost to build.', ...over,
});
// One client serves all three lenses: it answers by the lens named in the system prompt.
const lensOf = (params) => doc.lenses.find((l) => params.system[0].text.includes(`"${l.name}"`));
const clientFor = (make) => fakeClient([(params) => textReply(make(lensOf(params), params))]);
const run = (client, over = {}) => runLenses({ dir: over.dir ?? makeDir(), dealId: DEAL, packet: packet(), client, models: models(), playbooks, metros, now: NOW, ...over });

test('the shipped lens file is valid: three lenses, each with sources a principal can read, principles and questions', () => {
  assert.deepEqual(lensProblems(doc), []);
  assert.deepEqual(doc.lenses.map((l) => [l.id, l.after]), [['downside_first', 'Sam Zell'], ['price_and_cycle', 'Howard Marks'], ['earning_power', 'Warren Buffett']]);
  for (const l of doc.lenses) assert.ok(l.sources.length >= 1 && l.principles.length >= 3 && l.questions.length >= 3, l.id);
  assert.match(doc._note, /never speaks as the person/);
  assert.match(renderLensList(doc), /downside_first: Downside first \(drawn from Sam Zell\)/);
  assert.deepEqual(pickLenses(doc, ['earning_power']).map((l) => l.id), ['earning_power']);
  assert.throws(() => pickLenses(doc, ['gut_feel']), /No lens "gut_feel"/);
  // A broken file is refused with every reason.
  const bad = { version: 1, lenses: [{ ...ZELL, sources: [] }, { ...ZELL }, { ...ZELL, id: 'Bad Id' }, { ...ZELL, id: 'thin', principles: ['one'], questions: [] }] };
  const problems = lensProblems(bad).join('\n');
  for (const want of [/needs at least one published source/, /listed twice/, /lower-case letters/, /needs 3 to 8 principles/, /needs 3 to 8 questions/]) assert.match(problems, want);
  assert.deepEqual(lensProblems({ lenses: [] }), ['The lens file needs a whole-number version.']);
});

test('the prompt applies a discipline and forbids speaking as the person, arithmetic, guessing and naming anyone', async () => {
  const dry = await run(null, { dryRun: true });
  assert.deepEqual([dry.ok, dry.dryRun, dry.prompts.length], [true, true, 3]);
  const p = dry.prompts[0];
  assert.match(p.system, /You apply ONE discipline to this file: "Downside first"\. It is drawn from what Sam Zell has published\. You are not Sam Zell\./);
  assert.match(p.system, /Do not speak as them, do not quote them, do not mention them, and do not say what they would do/);
  assert.match(p.system, /You do NO arithmetic\. You never state a bid/);
  assert.match(p.system, /Never supply a fact from memory, and never guess/);
  assert.match(p.system, /Never name a borrower, a guarantor or any person/);
  for (const principle of ZELL.principles) assert.ok(p.system.includes(principle));
  for (const q of ZELL.questions) assert.ok(p.user.includes(`- ${q.id}: ${q.ask}`));
  assert.deepEqual(p.schema.properties.tests.items.properties.question.enum, ZELL.questions.map((q) => q.id));
  assert.deepEqual(p.schema.properties.tests.items.properties.finding.enum, [...FINDINGS]);
  // No party's name reaches a lens: the brief is the panel's, which carries labels and code-computed figures only.
  for (const name of ['Example Hotel SPE LLC', 'Example Community Bank', 'inv-hotel-austin-01', 'Pat Example']) assert.ok(!`${p.system}${p.user}`.includes(name), name);
  // Every lens reads the same data block.
  const block = (x) => x.user.slice(x.user.indexOf('<packet_and_evaluation>'));
  assert.equal(new Set(dry.prompts.map(block)).size, 1);
});

test('the lean is code: any fail fails, else any cannot-tell is "cannot tell yet", else it passes', () => {
  const t = (...findings) => findings.map((finding) => ({ finding }));
  assert.deepEqual([leanOf(t('holds', 'holds')), leanOf(t('holds', 'cannot_tell')), leanOf(t('cannot_tell', 'fails')), leanOf(t('fails'))], ['pursue', 'need_more', 'pass', 'pass']);
  assert.deepEqual(Object.keys(LEANS), ['pursue', 'need_more', 'pass']);
});

test('a read must answer every question once, name the document behind a cannot-tell, and never speak for the investor', () => {
  const codes = (data) => validateLensRead({ lens: ZELL, data }).errors.map((e) => e.code);
  assert.deepEqual(codes(reply(ZELL)), []);
  assert.deepEqual(codes(reply(ZELL, { new_supply: 'cannot_tell' })), []);
  const good = reply(ZELL);
  assert.deepEqual(codes({ ...good, tests: good.tests.slice(1) }), ['QUESTION_COUNT']);
  assert.deepEqual(codes({ ...good, tests: [...good.tests, good.tests[0]] }), ['QUESTION_COUNT']);
  assert.deepEqual(codes({ ...good, tests: good.tests.map((x, i) => (i ? x : { ...x, finding: 'cannot_tell', evidenceNeeded: '' })) }), ['NO_EVIDENCE_NAMED']);
  assert.deepEqual(codes({ ...good, tests: good.tests.map((x, i) => (i ? x : { ...x, finding: 'probably' })) }), ['BAD_FINDING']);
  assert.deepEqual(codes({ ...good, summary: '' }), ['BAD_SUMMARY']);
  assert.deepEqual(codes({ ...good, questionsForSeller: 'none' }), ['BAD_SELLER_QUESTIONS']);
  // Any mention of the investor is refused, however it is phrased: curly apostrophe, no verb, first name only.
  for (const summary of ['Sam Zell would buy this.', 'Zell would pass.', "This fits Zell's approach.", 'This fits Zell\u2019s approach.', 'As Zell has written, start with the loss.', 'Per Zell, pass.', 'Sam would pass.', 'sam zell would pass.']) assert.deepEqual(codes({ ...good, summary }), ['SPEAKS_FOR_A_PERSON'], summary);
  // A refusal never carries the reply's own words.
  const stray = codes({ ...good, tests: [...good.tests, { question: 'LEAKED TEXT', finding: 'holds', why: 'x', evidenceNeeded: '' }] });
  assert.deepEqual(stray, ['UNKNOWN_QUESTION']);
  assert.ok(!JSON.stringify(validateLensRead({ lens: ZELL, data: { ...good, tests: [...good.tests, { question: 'LEAKED TEXT', finding: 'cannot_tell', why: 'x', evidenceNeeded: '' }] } }).errors).includes('LEAKED TEXT'));
  // A surname that is also an ordinary word is not a mention by itself.
  const MARKS = doc.lenses.find((l) => l.id === 'price_and_cycle');
  assert.deepEqual(validateLensRead({ lens: MARKS, data: reply(MARKS, {}, { summary: 'The tape marks the loan as matured.' }) }).errors, []);
  assert.deepEqual(validateLensRead({ lens: MARKS, data: reply(MARKS, {}, { summary: 'Marks would look harder here.' }) }).errors.map((e) => e.code), ['SPEAKS_FOR_A_PERSON']);
});

test('one deal through three lenses: each reads alone, the leans are code, and the run is stored, rendered and audited', async () => {
  const dir = makeDir();
  const client = clientFor((lens) => reply(lens, lens.id === 'downside_first' ? { replacement_cost: 'cannot_tell', new_supply: 'cannot_tell' } : lens.id === 'price_and_cycle' ? { margin_for_error: 'fails' } : {}));
  const r = await run(client, { dir });
  assert.equal(r.ok, true);
  assert.equal(client.calls.length, 3);
  assert.deepEqual(r.leans, { downside_first: 'need_more', price_and_cycle: 'pass', earning_power: 'pursue' });
  assert.equal(r.agree, false);
  assert.deepEqual(r.evidenceToGet, ['A document that settles replacement_cost', 'A document that settles new_supply']);
  assert.ok(r.lenses.every((l) => l.status === 'usable' && l.inputHash === r.inputHash && l.read.tests.every((t) => typeof t.ask === 'string')));
  assert.ok(Math.abs(r.costUsd - 3 * (1000 * 0.1 + 500 * 0.5) / 1e6) < 2e-4);   // each lens's cost is rounded to four places before it is summed
  // No lens was sent another lens's name, principles or reply.
  for (const call of client.calls) {
    const lens = lensOf(call.params);
    const sent = JSON.stringify(call.params);
    for (const other of doc.lenses.filter((l) => l.id !== lens.id)) assert.ok(!sent.includes(other.after) && !sent.includes(other.principles[0]), `${lens.id} saw ${other.id}`);
  }

  assert.equal(r.path, join(dir, 'panel', DEAL, 'lenses', `${DAY}.json`));
  const stored = loadLensRun({ dir, dealId: DEAL });
  assert.deepEqual(stored.leans, r.leans);
  const md = readFileSync(r.path.replace(/\.json$/, '.md'), 'utf8');
  assert.equal(md, renderLenses(stored));
  assert.match(md, /It is not a decision and not a bid: a principal decides\./);
  assert.match(md, /## Downside first \(a discipline drawn from Sam Zell\)\n\n\*\*Cannot tell yet\*\*/);
  assert.match(md, /\*\*FAILS\*\* How far can the value fall/);
  assert.match(md, /## Documents that would settle what is open/);
  assert.deepEqual(readJsonl(join(dir, 'audit.jsonl')).map((e) => [e.type, e.dealId, e.run]), [['investor_lenses', DEAL, DAY]]);
  // A second run the same day is kept beside the first.
  assert.equal((await run(clientFor((lens) => reply(lens)), { dir })).run, `${DAY}-2`);
  // Runs are ordered by number, not as text: after ten in a day the latest is still the latest.
  for (let i = 3; i <= 11; i++) assert.equal((await run(clientFor((lens) => reply(lens)), { dir, only: ['downside_first'] })).run, `${DAY}-${i}`);
  assert.equal(loadLensRun({ dir, dealId: DEAL }).lenses.length, 1);
  // A deleted run's name is not reused while a later run exists, so nothing stored is overwritten.
  for (const ext of ['json', 'md']) rmSync(join(dir, 'panel', DEAL, 'lenses', `${DAY}-5.${ext}`));
  assert.equal((await run(clientFor((lens) => reply(lens)), { dir })).run, `${DAY}-12`);
  assert.equal(loadLensRun({ dir, dealId: DEAL }).lenses.length, 3);
  assert.throws(() => loadLensRun({ dir, dealId: DEAL, run: '2020-01-01' }), /No lens run/);
  assert.throws(() => loadLensRun({ dir: makeDir(), dealId: DEAL }), /No lens read has been run/);
});

test('a figure the code did not compute blocks the read after one repair, and its text is not kept', async () => {
  const INVENTED = '$5,000,000';
  const stubborn = clientFor((lens) => reply(lens, {}, { summary: `The note is worth ${INVENTED}.` }));
  const blocked = await run(stubborn, { only: ['downside_first'] });
  assert.equal(stubborn.calls.length, 2);   // the first reply, then one repair
  assert.deepEqual([blocked.lenses[0].status, blocked.lenses[0].lean, blocked.lenses[0].read, blocked.lenses[0].repairs], ['blocked', null, null, 1]);
  assert.deepEqual(blocked.lenses[0].errors.map((e) => e.code), ['FIGURE_NOT_ALLOWED']);
  assert.match(stubborn.calls[1].params.messages.at(-1).content, /Your reply was refused:\n- The figure "\$5,000,000" is not in allowedNumbers/);
  assert.equal(blocked.agree, false);
  assert.ok(!readFileSync(blocked.path, 'utf8').includes('The note is worth'));
  assert.match(readFileSync(blocked.path.replace(/\.json$/, '.md'), 'utf8'), /NOT USABLE \(blocked\)/);

  // A figure written without a $ or % sign cannot be checked, so it blocks too.
  for (const unsigned of ['USD 5,000,000', '12.5 pct']) {
    const r = await run(clientFor((lens) => reply(lens, {}, { summary: `The note is worth ${unsigned}.` })), { only: ['downside_first'] });
    assert.deepEqual([r.lenses[0].status, r.lenses[0].errors.map((e) => e.code)], ['blocked', ['FIGURE_NOT_ALLOWED']], unsigned);
  }
  // Only the checked fields of a reply are stored: an extra field was never scanned.
  const extra = await run(clientFor((lens) => { const r = reply(lens); return { ...r, tests: r.tests.map((t) => ({ ...t, note: 'UNSCANNED $1' })) }; }), { only: ['downside_first'] });
  assert.equal(extra.lenses[0].status, 'usable');
  assert.ok(!readFileSync(extra.path, 'utf8').includes('UNSCANNED'));
  // A lens file handed in directly is checked like the shipped one.
  await assert.rejects(run(clientFor((lens) => reply(lens)), { lenses: { version: 1, lenses: [{ id: 'x' }] } }), /The lenses are not usable/);

  // A repair that fixes it is accepted. A figure from the file is allowed.
  let n = 0;
  const fixed = fakeClient([() => textReply(reply(ZELL, {}, { summary: n++ ? 'The balance is $9,000,000 (tape.xlsx#R4).' : `Worth ${INVENTED}.` }))]);
  const ok = await run(fixed, { only: ['downside_first'] });
  assert.deepEqual([ok.lenses[0].status, ok.lenses[0].repairs, ok.lenses[0].lean], ['usable', 1, 'pursue']);
  // A model call that fails is reported as failed, never as a pass.
  const down = await run(fakeClient([new Error('connection reset (invented)')]), { only: ['downside_first'] });
  assert.deepEqual([down.lenses[0].status, down.lenses[0].lean, down.leans], ['failed', null, { downside_first: null }]);
});

test('fail closed: a refused packet reaches no model; no job, no client, a folder inside the repository', async () => {
  const client = clientFor((lens) => reply(lens));
  const dir = makeDir();
  const refused = await run(client, { dir, packet: packet({ track: 'not_a_handoff' }) });
  assert.deepEqual([refused.ok, refused.refused, client.calls.length], [false, true, 0]);
  assert.equal(existsSync(join(dir, 'panel')), false);
  assert.deepEqual(readJsonl(join(dir, 'audit.jsonl')).map((e) => e.type), ['investor_lenses_refused']);
  await assert.rejects(run(client, { models: { prices: {} } }), /no usable "investorLens" job/);
  await assert.rejects(run(null), /A model client is required/);
  await assert.rejects(run(client, { dir: REPO }), /inside the repository/);
  await assert.rejects(run(client, { only: ['gut_feel'] }), /No lens "gut_feel"/);
  await assert.rejects(run(client, { playbooks: {} }), /analysis playbooks/);
});

test('the shipped models.json has the lens job, and the module sends nothing and touches no outreach record', () => {
  const shipped = JSON.parse(readFileSync(join(REPO, 'models.json'), 'utf8'));
  assert.ok(shipped[LENS_JOB]?.model && Number.isInteger(shipped[LENS_JOB].maxTokens));
  const src = readFileSync(join(REPO, 'src', 'investor-lenses.mjs'), 'utf8');
  assert.ok(!/gmail|mailbox\.mjs|guard\.mjs|draft\.mjs|touches|accounts\//i.test(src));
});
