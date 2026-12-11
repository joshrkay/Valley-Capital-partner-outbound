// The underwriting panel's chair (docs/underwriting-panel.md). Code first: the chair is arithmetic and bookkeeping, not a third opinion.
//   - chairSynthesis: lines the two reads up by assumption key. Where they agree, it says so. Where they disagree, it shows both positions,
//     the bid CODE computes under each, and the document that would settle it. It gives a bid RANGE from the re-runs and a list of
//     decisions for a principal. It never blends two positions into a midpoint, and it gives no range at all from one read.
//   - renderPanelMemo: the readable memo, complete without any model prose.
//   - runChairProse: an optional model pass that may only write connecting prose over the finished synthesis. It is number-checked like a
//     reviewer and dropped if it fails.
import { callJson, neutralize, estimateCost, addUsage } from './model.mjs';
import { IC_MEMO_DISCLAIMER } from './ic-memo.mjs';
import { REVIEWERS, ROLES, READ_STATUS, RESOLUTION_PATHS } from './uw-panel-reads.mjs';
import { checkFigures, fmtMoney, fmtPct, fmtUnit } from './uw-panel-table.mjs';

export const CHAIR_JOB = 'uwChair';
export const PANEL_STATUS = Object.freeze({ BOTH: 'both_reads', ONE: 'one_read', NONE: 'no_reads' });
const EXIT_LABEL = Object.freeze({ dpo: 'DPO', modify: 'Modify & hold', foreclose: 'Foreclose & sell', oreoDirect: 'Direct REO purchase' });
const DIRECTION_WORDS = Object.freeze({ higher: 'should be HIGHER than the table', lower: 'should be LOWER than the table', unsupported: 'is UNSUPPORTED by the file' });
const RETURN_WORDS = Object.freeze({ below_floor: 'below -50%', above_ceiling: 'above 100%' });
const MAX_NARRATIVE = 4000;

const isNum = (n) => typeof n === 'number' && Number.isFinite(n);

// ---- The synthesis ------------------------------------------------------------------------------------------------------------------------------
function rangeOf(points) {
  const real = points.filter((p) => isNum(p.bid));
  if (!real.length) return null;
  const low = real.reduce((a, b) => (b.bid < a.bid ? b : a));
  const high = real.reduce((a, b) => (b.bid > a.bid ? b : a));
  return { low, high };
}

function buildBidRange(scenarios) {
  const exitNames = Object.keys(scenarios[0].run.exits);
  const byExit = Object.fromEntries(exitNames.map((name) => [name, rangeOf(scenarios.map((s) => ({ scenario: s.label, exit: name, bid: s.run.exits[name]?.maxBid ?? null })))]));
  const overall = rangeOf(Object.values(byExit).filter(Boolean).flatMap((r) => [r.low, r.high]));
  if (!overall) return null;
  return { low: overall.low, high: overall.high, byExit, scenarios: scenarios.map((s) => ({ label: s.label, exits: Object.fromEntries(Object.entries(s.run.exits).map(([k, x]) => [k, x.maxBid])) })) };
}

function principalList({ evaluation, missing, disagreements, agreements, unopposed }) {
  const out = [];
  const add = (kind, text, ref = null) => { out.push({ n: out.length + 1, kind, ref, text }); };
  for (const f of evaluation.killSwitches.flags.filter((x) => x.severity === 'hard')) add('hard_stop', `Clear the hard stop "${f.id}" before any price is indicated: ${f.description}`);
  for (const m of missing) add('missing_read', `The ${REVIEWERS[m.role].label.toLowerCase()} read is missing (${m.status}). Run the panel again; there is no bid range from one read.`);
  if (evaluation.ownershipContext?.verificationStatus !== 'verified_current') add('holder_chain', 'Prove who holds the note today before pricing: the holder chain is not verified.');
  for (const d of disagreements) add('disagreement', `Decide "${d.label}" (${d.id}): the two reads disagree. Settled by: ${d.settledBy}`, d.id);
  for (const a of agreements) add('table_value', `Both reads say "${a.label}" ${DIRECTION_WORDS[a.direction]} (${a.tableValue}). Confirm or change the table value. Settled by: ${a.settledBy}`);
  for (const u of unopposed) add('unopposed', `"${u.label}" was challenged by the one usable read and tested by no second read. Settled by: ${u.settledBy}`);
  if (evaluation.provisional) add('provisional', 'The run is PROVISIONAL: placeholder assumptions, an unsigned handoff or an unverified holder chain. Confirm the assumptions the bid rests on.');
  return out;
}

// reads: { sponsor, skeptic } as runReviewer returns them (a missing role counts as a missing read). rerun: makeRerun's function.
export function chairSynthesis({ evaluation, table, reads, rerun }) {
  if (!evaluation?.ok) throw new Error('The chair needs a valid evaluation.');
  const rows = new Map(table.map((r) => [r.key, r]));
  const base = rerun([]);
  const usable = ROLES.filter((role) => reads?.[role]?.status === READ_STATUS.USABLE);
  const missing = ROLES.filter((role) => !usable.includes(role)).map((role) => ({ role, status: reads?.[role]?.status ?? 'not_run', why: reads?.[role]?.errors?.map((e) => e.code) ?? [] }));
  const challengeOf = (role, key) => (usable.includes(role) ? reads[role].read.challenges.find((c) => c.assumption === key) ?? null : null);
  const position = (role, key) => {
    const row = rows.get(key);
    const c = challengeOf(role, key);
    if (!c) return { reviewer: role, holds: 'table', direction: null, value: row.value, display: row.display, reason: null, evidenceNeeded: null, run: base };
    const hasValue = c.proposedValue !== null;
    return {
      reviewer: role, holds: 'challenge', direction: c.direction, value: c.proposedValue, display: hasValue ? fmtUnit(row.unit, c.proposedValue) : null,
      reason: c.reason, evidenceNeeded: c.evidenceNeeded, run: hasValue ? rerun([{ key, value: c.proposedValue }]) : null,
    };
  };

  const agreements = [];
  const disagreements = [];
  const unopposed = [];
  const unchallenged = [];
  for (const row of table) {
    const raisedBy = ROLES.filter((role) => challengeOf(role, row.key));
    const head = { assumption: row.key, label: row.label, unit: row.unit, tableValue: row.display, settledBy: row.settledBy, raisedBy };
    if (!raisedBy.length) { unchallenged.push(row.key); continue; }
    if (usable.length < ROLES.length) { unopposed.push({ ...head, position: position(raisedBy[0], row.key) }); continue; }
    const positions = Object.fromEntries(ROLES.map((role) => [role, position(role, row.key)]));
    const sameWay = raisedBy.length === ROLES.length && positions.sponsor.direction === positions.skeptic.direction;
    if (sameWay) agreements.push({ ...head, direction: positions.sponsor.direction, valuesDiffer: isNum(positions.sponsor.value) && isNum(positions.skeptic.value) && positions.sponsor.value !== positions.skeptic.value, positions });
    else disagreements.push({ id: `d-${row.key}`, kind: raisedBy.length === ROLES.length ? 'opposed' : 'one_sided', ...head, positions });
  }

  // Each reviewer's whole case: every value it proposed, applied together.
  const caseRuns = Object.fromEntries(usable.map((role) => {
    const changes = reads[role].read.challenges.filter((c) => c.proposedValue !== null).map((c) => ({ key: c.assumption, value: c.proposedValue }));
    return [role, { changes, run: rerun(changes) }];
  }));

  const hardStop = Boolean(evaluation.killSwitches?.hasHardStop);
  const status = usable.length === ROLES.length ? PANEL_STATUS.BOTH : usable.length ? PANEL_STATUS.ONE : PANEL_STATUS.NONE;
  let bidRange = null;
  let bidRangeWithheld = null;
  if (status !== PANEL_STATUS.BOTH) bidRangeWithheld = `A read is missing (${missing.map((m) => REVIEWERS[m.role].label).join(', ')}). The panel gives no bid range from one read.`;
  else if (hardStop) bidRangeWithheld = 'A credit kill-switch fired. The panel gives no bid range until it is cleared.';
  else {
    const scenarios = [{ label: 'Table assumptions', run: base }];
    for (const item of [...disagreements, ...agreements]) {
      for (const role of ROLES) {
        const p = item.positions[role];
        if (p.holds === 'challenge' && p.run) scenarios.push({ label: `${REVIEWERS[role].label}: ${item.label} at ${p.display}`, run: p.run });
      }
    }
    for (const role of ROLES) if (caseRuns[role].changes.length > 1) scenarios.push({ label: `${REVIEWERS[role].label}: all of its proposed values together`, run: caseRuns[role].run });
    bidRange = buildBidRange(scenarios);
    if (!bidRange) bidRangeWithheld = 'No exit produces a viable bid under the table or under either read.';
  }

  const fromRead = (role, field) => (usable.includes(role) ? reads[role].read[field] ?? [] : []);
  return {
    status, usable, missing, base, agreements, disagreements, unopposed, unchallenged, caseRuns, bidRange, bidRangeWithheld,
    // The panel reports arithmetic on stated positions. It never recommends a bid; a principal decides.
    recommendation: null,
    risksToClear: ROLES.flatMap((role) => fromRead(role, 'risks').map((r) => ({ raisedBy: role, ...r }))),
    questions: ROLES.flatMap((role) => fromRead(role, 'questions').map((q) => ({ raisedBy: role, question: q }))),
    forPrincipal: principalList({ evaluation, missing, disagreements, agreements, unopposed }),
  };
}

// Every code-computed scenario in a synthesis, and every value under argument: what the chair's prose may quote beyond the reviewers' set.
export function synthesisFigures(synthesis) {
  const positions = [...synthesis.disagreements, ...synthesis.agreements].flatMap((x) => Object.values(x.positions).map((p) => ({ ...p, unit: x.unit })))
    .concat(synthesis.unopposed.map((u) => ({ ...u.position, unit: u.unit })));
  return {
    scenarios: [synthesis.base, ...positions.map((p) => p.run), ...Object.values(synthesis.caseRuns).map((c) => c.run)].filter(Boolean),
    proposed: positions.filter((p) => p.holds === 'challenge' && isNum(p.value)).map((p) => ({ unit: p.unit, value: p.value })),
  };
}

// ---- The memo -----------------------------------------------------------------------------------------------------------------------------------
const bidsLine = (run) => Object.entries(run.exits).map(([k, x]) => `${EXIT_LABEL[k]} ${isNum(x.maxBid) ? fmtMoney(x.maxBid) : `(${x.status})`}`).join(' | ');
const returnsLine = (run) => Object.entries(run.returnAtTableBid ?? {}).map(([k, r]) => `${EXIT_LABEL[k]} ${r.status === 'computed' ? fmtPct(r.value, 1) : RETURN_WORDS[r.status]}`).join(' | ');

function positionLines(p) {
  const who = REVIEWERS[p.reviewer].label;
  if (p.holds === 'table') return [`- **${who}:** did not challenge the table value (${p.display}). Code-computed bids at the table value: ${bidsLine(p.run)}.`];
  const lines = [`- **${who}:** says it ${DIRECTION_WORDS[p.direction]}${p.display ? `; proposes ${p.display} (a proposed input, not a result)` : '; proposes no value'}.`];
  if (p.run) {
    lines.push(`  - Code re-run at ${p.display}: ${bidsLine(p.run)}.`);
    if (p.run.returnAtTableBid && Object.keys(p.run.returnAtTableBid).length) lines.push(`  - If the table's bid were paid and this value is right, code computes an annual unlevered return of: ${returnsLine(p.run)}.`);
  } else lines.push('  - No value proposed, so there is no re-run. The document below settles the direction.');
  lines.push(`  - Reason: ${p.reason}`, `  - Evidence it asks for: ${p.evidenceNeeded}`);
  return lines;
}

function readLines(role, r) {
  const label = REVIEWERS[role].label;
  if (!r) return [`### ${label}: MISSING`, '', 'This read was not run.', ''];
  if (r.status !== READ_STATUS.USABLE) {
    const counts = Map.groupBy(r.errors ?? [], (e) => e.code);
    const why = [...counts].map(([code, list]) => `${code} x${list.length}`).join(', ') || 'no detail';
    return [`### ${label}: MISSING — ${r.verdict} (${r.status})`, '', `The read failed its checks after ${r.repairs} repair attempt(s) and is not shown: ${why}. Nothing it said is used below.`, ''];
  }
  const read = r.read;
  return [
    `### ${label}: ${r.verdict} — stance: ${read.stance}`, '', read.summary, '',
    ...(read.paths?.length ? ['Resolution paths it relies on:', ...read.paths.map((p) => `- **${p.path}** (${RESOLUTION_PATHS[p.path].split(':')[0]}): ${p.case} Depends on: ${p.dependsOn}`), ''] : []),
    ...(read.risks.length ? [role === 'sponsor' ? 'What would break its own case:' : 'How the note loses money:', ...read.risks.map((x) => `- [${x.category}] ${x.risk} Evidence: ${x.evidenceNeeded}`), ''] : []),
  ];
}

export function renderPanelMemo(record) {
  const s = record.synthesis;
  const ev = record.evaluation;
  const banner = s.status !== PANEL_STATUS.BOTH ? `A READ IS MISSING. ${s.bidRangeWithheld}` : (s.bidRangeWithheld ?? (ev.provisional ? 'PROVISIONAL: placeholder assumptions, an unsigned handoff or an unverified holder chain. Indicative only.' : 'Both reads usable.'));
  const lines = [
    `# Underwriting Panel Memo — ${record.dealId}`,
    '',
    `_${IC_MEMO_DISCLAIMER} Run ${record.date}. Two independent reads and a code chair: every bid and return below is computed by code; a reviewer's proposed assumption is marked as a proposed input.${record.method ? ` Method: ${record.method.element} ${record.method.version}.` : ''}_`,
    '',
    `> **${banner}**`,
    '',
    '## 1. The deterministic base (code, table assumptions)',
    '',
    `- ${ev.sector} | ${ev.metro?.label ?? 'n/a'}${ev.metro?.state ? `, ${ev.metro.state}` : ''} | capital structure: ${ev.ownershipContext.capitalStructure} (${ev.ownershipContext.verificationStatus})`,
    `- Base value: ${fmtMoney(s.base.baseValue)} (${s.base.baseValueMethod ?? 'n/a'})`,
    `- Highest bids meeting the target return: ${bidsLine(s.base)}`,
    `- Kill-switches: ${ev.killSwitches.flags.length ? ev.killSwitches.flags.map((f) => `[${f.severity.toUpperCase()}] ${f.id}`).join(', ') : 'none'}`,
    '',
    '## 2. The two reads (each written without sight of the other)',
    '',
    ...ROLES.flatMap((role) => readLines(role, record.reads[role])),
    '## 3. Where the reads agree',
    '',
    ...(s.status !== PANEL_STATUS.BOTH ? ['Not assessed: agreement needs two usable reads.']
      : [
        ...(s.agreements.length ? s.agreements.flatMap((a) => [`**${a.label}** (table: ${a.tableValue}) — both say it ${DIRECTION_WORDS[a.direction]}${a.valuesDiffer ? ', by different amounts' : ''}.`, ...ROLES.flatMap((role) => positionLines(a.positions[role])), `- Settled by: ${a.settledBy}`, '']) : ['Neither read challenged the same value in the same direction.', '']),
        `Unchallenged by both (${s.unchallenged.length} of ${record.table.length} table values): ${s.unchallenged.join(', ') || 'none'}.`,
      ]),
    '',
    '## 4. Where the reads disagree',
    '',
    ...(s.status !== PANEL_STATUS.BOTH
      ? (s.unopposed.length ? ['Challenges from the one usable read, untested by a second read:', '', ...s.unopposed.flatMap((u) => [`**${u.label}** (table: ${u.tableValue})`, ...positionLines(u.position), `- Settled by: ${u.settledBy}`, '']) ] : ['Not assessed: disagreement needs two usable reads.', ''])
      : (s.disagreements.length ? s.disagreements.flatMap((d) => [`**${d.id} — ${d.label}** (table: ${d.tableValue}; ${d.kind === 'opposed' ? 'the reads pull in different directions' : `raised by the ${REVIEWERS[d.raisedBy[0]].label.toLowerCase()} only`})`, ...ROLES.flatMap((role) => positionLines(d.positions[role])), `- **Settled by:** ${d.settledBy}`, '']) : ['The reads do not disagree on any table value.', ''])),
    '## 5. Bid range from the code re-runs',
    '',
    ...(s.bidRange
      ? [
        `**${fmtMoney(s.bidRange.low.bid)} to ${fmtMoney(s.bidRange.high.bid)}.** This is a range, not a recommendation, and no point inside it is the panel's answer.`,
        `- Low end: ${EXIT_LABEL[s.bidRange.low.exit]} under "${s.bidRange.low.scenario}".`,
        `- High end: ${EXIT_LABEL[s.bidRange.high.exit]} under "${s.bidRange.high.scenario}".`,
        '',
        ...Object.entries(s.bidRange.byExit).map(([k, r]) => `- ${EXIT_LABEL[k]}: ${r ? `${fmtMoney(r.low.bid)} ("${r.low.scenario}") to ${fmtMoney(r.high.bid)} ("${r.high.scenario}")` : 'no viable bid in any run'}`),
      ]
      : [`**No bid range.** ${s.bidRangeWithheld}`]),
    '',
    '## 6. For a principal to decide',
    '',
    ...(s.forPrincipal.length ? s.forPrincipal.map((p) => `${p.n}. ${p.text}`) : ['Nothing is open: both reads accept the table and no flag fired. The bid is still a principal\'s decision.']),
    '',
    '## 7. Questions for the seller',
    '',
    ...(s.questions.length ? s.questions.map((q) => `- (${REVIEWERS[q.raisedBy].label}) ${q.question}`) : ['- None raised.']),
    '',
    ...(record.chair?.narrative ? ['## 8. Chair\'s connecting note (model-written prose, number-checked; the sections above stand without it)', '', record.chair.narrative, ''] : []),
    '## Audit',
    '',
    `- Same input to both reviewers: ${record.independence.sameInput ? 'yes' : 'NO'} (input hash ${String(record.independence.inputHash).slice(0, 16)}). Cross-contamination check: ${record.independence.ok ? 'clean' : `FAILED (${record.independence.leaks.join('; ')})`}.`,
    ...ROLES.map((role) => { const r = record.reads[role]; return `- ${REVIEWERS[role].label}: ${r ? `${r.model}, ${r.status}, ${r.repairs} repair(s), prompt hash ${r.promptHash.slice(0, 16)}, est. cost $${r.costUsd}` : 'not run'}`; }),
    ...(record.chair ? [`- Chair prose: ${record.chair.status}${record.chair.model ? `, ${record.chair.model}, est. cost $${record.chair.costUsd}` : ''}`] : ['- Chair prose: not requested (the chair is code).']),
    `- Estimated model cost of this run: $${record.costUsd}`,
    '',
  ];
  return lines.join('\n');
}

// ---- The optional prose pass -----------------------------------------------------------------------------------------------------------------------
const CHAIR_SCHEMA = { type: 'object', additionalProperties: false, required: ['narrative'], properties: { narrative: { type: 'string' } } };

export function buildChairPrompt({ synthesis }) {
  const pos = (p) => ({ holds: p.holds, direction: p.direction, value: p.display, reason: p.reason, bids: p.run ? bidsLine(p.run) : null, returnAtTableBid: p.run?.returnAtTableBid ? returnsLine(p.run) : null });
  const item = (x) => ({ assumption: x.label, tableValue: x.tableValue, settledBy: x.settledBy, sponsor: pos(x.positions.sponsor), skeptic: pos(x.positions.skeptic) });
  const data = {
    tableBids: bidsLine(synthesis.base),
    agreements: synthesis.agreements.map(item),
    disagreements: synthesis.disagreements.map((d) => ({ id: d.id, ...item(d) })),
    bidRange: synthesis.bidRange ? { low: fmtMoney(synthesis.bidRange.low.bid), lowFrom: synthesis.bidRange.low.scenario, high: fmtMoney(synthesis.bidRange.high.bid), highFrom: synthesis.bidRange.high.scenario } : null,
    bidRangeWithheld: synthesis.bidRangeWithheld,
    forPrincipal: synthesis.forPrincipal.map((p) => p.text),
  };
  const system = [
    'You write a short connecting note for an investment committee memo that code has already assembled from two independent underwriting reads.',
    'You may ONLY connect what is in SYNTHESIS: say which disagreements move the bid most, and what a principal should obtain first. You add no fact, no risk, no opinion on which reviewer is right, and no recommendation of a bid.',
    'You do NO arithmetic: no average, midpoint, difference, sum or rounding of the figures. Never offer a single number as the answer. Every dollar figure and percentage you write must be copied verbatim from SYNTHESIS and is machine-checked; one that is not there discards your note.',
    'Plain prose, at most three short paragraphs. Reply with the JSON object only.',
  ].join('\n');
  return { system, user: `SYNTHESIS:\n<synthesis>${neutralize(data)}</synthesis>`, schema: CHAIR_SCHEMA };
}

// Never throws for a model failure, and never blocks the memo: a note that fails is simply not printed.
export async function runChairProse({ client, cfg, prices = {}, maxRepairs = 1, synthesis, allowed }) {
  const prompt = buildChairPrompt({ synthesis });
  const messages = [{ role: 'user', content: prompt.user }];
  let usage = {};
  let costUsd = 0;
  let repairs = 0;
  const done = (status, narrative, errors = []) => ({ status, narrative, errors, repairs, model: cfg.model, usage, costUsd: Math.round(costUsd * 10000) / 10000 });
  for (;;) {
    const r = await callJson({ client, cfg, system: prompt.system, messages, schema: prompt.schema });
    usage = addUsage(usage, r.usage ?? {});
    costUsd += estimateCost(r.usage, prices[cfg.model]) ?? 0;
    if (!r.ok) return done('failed', null, [`The model call failed: ${r.reason}`]);
    const narrative = typeof r.data?.narrative === 'string' ? r.data.narrative.trim() : '';
    const figures = checkFigures({ text: narrative, allowed });
    const errors = [
      ...(!narrative ? ['narrative must be a non-empty string.'] : []),
      ...(narrative.length > MAX_NARRATIVE ? [`narrative is longer than ${MAX_NARRATIVE} characters.`] : []),
      ...figures.unverifiedNumbers.map((raw) => `The figure "${raw}" is not in SYNTHESIS. Remove it.`),
    ];
    if (!errors.length) return done('used', narrative);
    if (repairs >= maxRepairs) return done('dropped', null, errors);
    repairs += 1;
    messages.push({ role: 'assistant', content: r.text }, { role: 'user', content: `Your note failed these checks. Fix every one and return the JSON object again:\n${errors.map((e) => `- ${e}`).join('\n')}` });
  }
}
