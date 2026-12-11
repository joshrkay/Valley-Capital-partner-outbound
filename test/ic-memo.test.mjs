// Track 2 Analysis — Code-Verified IC Memo tests (src/ic-memo.mjs).
// Pure, offline, invented data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadAnalysisPlaybooks, evaluatePacket } from '../src/analysis.mjs';
import {
  IC_MEMO_DISCLAIMER,
  generateDeterministicIcMemo,
  buildIcMemoPrompt,
  verifyIcMemoNumbers,
  extractDollarFigures,
  extractPercentFigures,
} from '../src/ic-memo.mjs';

const { playbooks, metros } = loadAnalysisPlaybooks();
const fact = (value, evidenceRef, source = 'bank_tape', asOf = '2026-12-01') => ({ value, source, asOf, evidenceRef });

const loanPacket = () => ({
  schemaVersion: '1.0',
  track: 'sourcing_handoff',
  assetId: 'inv-hotel-austin-01',
  sector: 'hospitality',
  metro: '12420',
  holderKind: 'bank',
  sourcingSignoff: { by: 'Pat Example', on: '2026-12-10' },
  ownership: { capitalStructure: 'bank_whole_loan', verificationStatus: 'recorded_only', titleEntity: 'Example Hotel SPE LLC', currentHolder: 'Example Community Bank', primaryDecisionSeats: ['Special Assets Officer'] },
  facts: {
    loan_balance: fact(9000000, 'tape.xlsx#R4'),
    total_owed_payoff: fact(9500000, 'payoff.pdf#p1'),
    loan_rate: fact(0.0675, 'note.pdf#p2'),
    lien_position: fact('first', 'title.pdf#schedB', 'public_record'),
    property_size: fact(110, 'appraisal.pdf#p3', 'public_record'),
    noi_t12: fact(1200000, 't12.xlsx#A22', 'bank_tape', '2026-11-30'),
    occupancy: fact(0.71, 'str.pdf#p1', 'bank_tape', '2026-11-30'),
  },
});

const oreoPacket = () => ({
  ...loanPacket(),
  assetId: 'inv-oreo-phoenix-01',
  metro: '38060',
  ownership: { capitalStructure: 'oreo_fee_simple', verificationStatus: 'verified_current', titleEntity: 'Example Bank OREO Holdings LLC', currentHolder: 'Example Bank OREO Holdings LLC' },
  facts: {
    property_size: fact(110, 'appraisal.pdf#p3', 'public_record'),
    noi_t12: fact(1200000, 't12.xlsx#A22'),
    year_built: fact(2012, 'appraisal.pdf#p3', 'public_record'),
  },
});

const evaluate = (packet) => evaluatePacket({ packet, playbooks, metros, asOfDate: '2026-12-10' });

test('refuses cleanly when the evaluation is missing or failed', () => {
  const bad = evaluate({ schemaVersion: '1.0', track: 'sourcing_handoff', assetId: 'x', sector: 'retail', metro: '12420', holderKind: 'bank', facts: { loan_balance: { value: 5 } } });
  assert.equal(bad.ok, false);
  for (const evaluation of [bad, undefined, null, {}]) {
    const memo = generateDeterministicIcMemo({ evaluation, packet: loanPacket() });
    assert.equal(memo.ok, false);
    assert.equal(memo.refused, true);
    assert.deepEqual(memo.sections, []);
    assert.match(memo.markdown, /REFUSED/);
  }
  assert.equal(buildIcMemoPrompt({ evaluation: bad }).ok, false);
  const v = verifyIcMemoNumbers({ memoText: 'Bid $1,000,000.', evaluation: bad, packet: loanPacket() });
  assert.equal(v.usable, false);
  assert.equal(v.verdict, 'NOT USABLE');
});

test('loan IC memo has all 7 sections, the disclaimer, cited facts, DPO/Modify/Foreclose exits and a stress matrix — and passes its own verifier', () => {
  const packet = loanPacket();
  const evaluation = evaluate(packet);
  const memo = generateDeterministicIcMemo({ evaluation, packet });
  assert.equal(memo.ok, true);
  assert.deepEqual(memo.sections.map((s) => s.number), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(memo.sections.map((s) => s.id), ['executive_summary', 'ownership_seller_leverage', 'collateral_financial_snapshot', 'valuation_position_refi', 'exit_bids_stress', 'kill_switches_red_team', 'diligence_questions']);
  assert.ok(memo.markdown.includes(IC_MEMO_DISCLAIMER));
  assert.equal(IC_MEMO_DISCLAIMER, 'Highest bid meeting target unlevered return under explicit assumptions. Not investment advice.');
  assert.equal(memo.banner.level, 'PROVISIONAL');

  // Who owns what: title entity, current holder, structure, and the four structures compared.
  const own = memo.sections[1].markdown;
  assert.match(own, /Example Hotel SPE LLC/);
  assert.match(own, /Example Community Bank/);
  assert.match(own, /\*\*Bank Whole Loan .*\(this asset\)\*\*/);
  for (const s of ['OREO / REO Fee Simple', 'SBA 504 First Lien', 'CMBS Trust', 'Bank Whole Loan']) assert.ok(own.includes(s), s);

  // Every fact shows its source, as-of date and evidence reference.
  const snap = memo.sections[2].markdown;
  for (const [k, f] of Object.entries(packet.facts)) {
    const row = snap.split('\n').find((l) => l.startsWith(`| ${k} |`));
    assert.ok(row, `row for ${k}`);
    assert.ok(row.includes(f.source) && row.includes(f.asOf) && row.includes(f.evidenceRef), row);
  }

  // Valuation and refi gap, exit table, stress matrix.
  assert.match(memo.sections[3].markdown, /Refi gap:.*shortfall \$2,794,737/);
  const exits = memo.sections[4].markdown;
  assert.match(exits, /DPO \(discounted payoff\) \| computed/);
  assert.match(exits, /Modify & Hold \| computed/);
  assert.match(exits, /Foreclose & Sell \(REO\) \| computed \| 12 /);
  assert.ok(exits.includes(`$${Math.round(evaluation.baseRun.exits.dpo.maxBid).toLocaleString('en-US')}`));
  assert.match(exits, /Combined downside/);

  // Kill-switches and sector diligence.
  assert.match(memo.sections[5].markdown, /missing_pip/);
  assert.match(memo.sections[5].markdown, /signed_off_unverified/);
  assert.match(memo.sections[6].markdown, /\[P0\] Prove the holder chain/);
  assert.match(memo.sections[6].markdown, /franchise agreement/i);

  const v = verifyIcMemoNumbers({ memoText: memo.markdown, evaluation, packet });
  assert.deepEqual(v.unverifiedNumbers, []);
  assert.equal(v.usable, true);
  assert.equal(v.verdict, 'USABLE');
  assert.ok(v.checkedCount > 30, `checked ${v.checkedCount}`);
});

test('OREO IC memo prices a direct purchase with no loan cap, flags stray loan facts, and passes its own verifier', () => {
  const packet = oreoPacket();
  const evaluation = evaluate(packet);
  const memo = generateDeterministicIcMemo({ evaluation, packet });
  assert.equal(memo.ok, true);
  assert.match(memo.sections[1].markdown, /\*\*OREO \/ REO Fee Simple .*\(this asset\)\*\*/);
  assert.match(memo.sections[1].markdown, /No loan-balance cap/);
  assert.match(memo.sections[3].markdown, /Claim cap:\*\* none — lender already owns title/);
  const exits = memo.sections[4].markdown;
  assert.match(exits, /Direct OREO\/REO Purchase \| computed \| 8 /);
  assert.match(exits, /DPO \| not_applicable/);
  assert.match(exits, /OREO direct bid/);
  assert.match(memo.sections[6].markdown, /extinguished junior liens/);
  assert.doesNotMatch(memo.sections[5].markdown, /loan_facts_on_oreo/);
  assert.equal(verifyIcMemoNumbers({ memoText: memo.markdown, evaluation, packet }).usable, true);

  // A loan balance left on an OREO packet is a red-team contradiction.
  const withLoan = oreoPacket();
  withLoan.facts.loan_balance = fact(9000000, 'old-tape.xlsx#R4');
  const ev2 = evaluate(withLoan);
  const memo2 = generateDeterministicIcMemo({ evaluation: ev2, packet: withLoan });
  assert.match(memo2.sections[5].markdown, /loan_facts_on_oreo/);
  assert.equal(verifyIcMemoNumbers({ memoText: memo2.markdown, evaluation: ev2, packet: withLoan }).usable, true);
});

test('a hard kill-switch puts a HARD STOP banner on the memo', () => {
  const packet = loanPacket();
  packet.facts.lien_position = fact('second', 'title.pdf#schedB', 'public_record');
  const evaluation = evaluate(packet);
  const memo = generateDeterministicIcMemo({ evaluation, packet });
  assert.equal(memo.banner.level, 'HARD_STOP');
  assert.match(memo.sections[0].markdown, /HARD_STOP/);
  assert.match(memo.sections[6].markdown, /\[P0\] Clear hard stop non_first_lien/);
});

test('the verifier catches fabricated dollar and percent figures, and accepts shorthand and rounding within tolerance', () => {
  const packet = loanPacket();
  const evaluation = evaluate(packet);
  assert.equal(evaluation.baseRun.baseValue, 10315789.47);

  const good = verifyIcMemoNumbers({ memoText: 'Base value $10.3M ($10,315,789); payoff $9.5M; NOI $1.2 million; NCF $980K; LTV 87.2%; occupancy 71%; rate 6.75%; readiness 70%.', evaluation, packet });
  assert.deepEqual(good.unverifiedNumbers, []);
  assert.equal(good.usable, true);
  assert.equal(good.checkedCount, 9);

  const bad = verifyIcMemoNumbers({ memoText: 'We could pay $12,345,678 or $3.1M, a 42.0% discount, with a 7.6% yield; base value $10,315,789.', evaluation, packet });
  assert.equal(bad.usable, false);
  assert.equal(bad.verdict, 'NOT USABLE');
  assert.deepEqual(bad.unverifiedNumbers, ['$12,345,678', '$3.1M', '42.0%', '7.6%']);
  assert.equal(bad.checkedCount, 5);

  // ±$1 on a full figure, ±0.1 percentage points on a percent.
  assert.equal(verifyIcMemoNumbers({ memoText: '$10,315,790', evaluation, packet }).usable, true);
  assert.equal(verifyIcMemoNumbers({ memoText: '$10,315,791', evaluation, packet }).usable, false);
  assert.equal(verifyIcMemoNumbers({ memoText: '87.3%', evaluation, packet }).usable, true);
  assert.equal(verifyIcMemoNumbers({ memoText: '87.5%', evaluation, packet }).usable, false);

  // A memo with no figures has nothing to disprove; a non-string memo is never usable.
  assert.equal(verifyIcMemoNumbers({ memoText: 'No figures here.', evaluation, packet }).usable, true);
  assert.equal(verifyIcMemoNumbers({ memoText: null, evaluation, packet }).usable, false);
});

test('a single invented number appended to the code memo flips it to NOT USABLE', () => {
  const packet = loanPacket();
  const evaluation = evaluate(packet);
  const memo = generateDeterministicIcMemo({ evaluation, packet });
  const tampered = `${memo.markdown}\nRed-team note: market comps suggest $11,900,000.`;
  const v = verifyIcMemoNumbers({ memoText: tampered, evaluation, packet });
  assert.equal(v.usable, false);
  assert.deepEqual(v.unverifiedNumbers, ['$11,900,000']);
});

test('extractors read $1,234,567, $9.5M, $9.50MM, $980K, $1.2 million and percents with sensible tolerance', () => {
  const d = extractDollarFigures('A $1,234,567 B $9.5M C $9.50MM D $980K E $1.2 million F $25 G $5 Main St');
  assert.deepEqual(d.map((x) => x.value), [1234567, 9500000, 9500000, 980000, 1200000, 25, 5]);
  assert.deepEqual(d.map((x) => x.tolerance), [1, 50000, 5000, 500, 50000, 1, 1]);
  const p = extractPercentFigures('LTV 87.2%, occupancy 71 %, 6.75%');
  assert.deepEqual(p.map((x) => x.value), [87.2, 71, 6.75]);
});

test('the Red-Team prompt has no tools and carries only the allowed numbers and the cited facts', () => {
  const packet = loanPacket();
  const evaluation = evaluate(packet);
  const prompt = buildIcMemoPrompt({ evaluation, packet });
  assert.equal(prompt.ok, true);
  assert.deepEqual(prompt.tools, []);
  assert.equal(prompt.toolChoice, 'none');
  assert.match(prompt.system, /NO tools/);
  assert.match(prompt.system, /must NOT compute/);
  assert.match(prompt.system, /NOT USABLE/);

  const contract = evaluation.downstreamAgentContract.allowedNumbers;
  const nonNull = Object.keys(contract).filter((k) => typeof contract[k] === 'number');
  assert.deepEqual(Object.keys(prompt.allowedNumbers).sort(), nonNull.sort());
  for (const k of nonNull) assert.equal(prompt.allowedNumbers[k].value, contract[k]);
  assert.equal(prompt.allowedNumbers.ltv.display, '87.2%');
  assert.deepEqual(Object.keys(prompt.citedFacts).sort(), Object.keys(packet.facts).sort());
  for (const [k, f] of Object.entries(prompt.citedFacts)) assert.deepEqual(f, packet.facts[k]);

  // Every "value" in the prompt's number blocks is an allowed number or a cited fact.
  const allowedValues = new Set([...Object.values(contract), ...Object.values(packet.facts).map((f) => f.value)].filter((x) => typeof x === 'number'));
  const json = prompt.user.slice(prompt.user.indexOf('ALLOWED_NUMBERS'));
  for (const m of json.matchAll(/"value": (-?\d+(?:\.\d+)?)/g)) assert.ok(allowedValues.has(Number(m[1])), `prompt value ${m[1]} is not allowed`);
  // The display strings the model is told to copy verify as USABLE.
  const displays = Object.values(prompt.allowedNumbers).map((x) => x.display).join('; ');
  assert.equal(verifyIcMemoNumbers({ memoText: displays, evaluation, packet }).usable, true);
  // Base-run figures outside the contract (e.g. the refi shortfall) are not handed to the model.
  assert.ok(!prompt.user.includes(String(evaluation.baseRun.position.refi.shortfall)));
});

test('the IC memo module is pure: no network, no model, no file system, no dynamic loading', () => {
  const src = readFileSync(new URL('../src/ic-memo.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /^import /m, 'imports nothing');
  assert.doesNotMatch(src, /\bfetch\s*\(|node:http|node:https|node:net|node:fs|anthropic|model\.mjs|gmailsend|sendgate/);
  assert.doesNotMatch(src, /\bimport\s*\(|\brequire\s*\(/);
});
