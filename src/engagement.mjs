// The engagement pipeline (docs/engagement-pipeline.md): one lead, end to end, up to the point a principal approves.
//   1. Who owns what, and which seat decides          (src/sourcing.mjs, via the Morning Desk)
//   2. Is it worth a touch: buy box, basis, timing    (src/sourcer-desk.mjs)
//   3. What is on the market in that submarket        (src/market-intel.mjs)
//   4. A first touch in a ten-year principal's voice  (cre-knowledge.json emailPlaybook + sectorFluency)
//   5. Through the house gates into the drafts folder (src/lint.mjs, src/guard.mjs), from where the existing
//      `outbound draft approve` and `outbound mailbox draft` put it in the sender's own Gmail as a draft.
//
// Pure code: no model call and no network. Nothing here sends. The message is built from the seat, the sector, the metro and
// market aggregates only; no field of the lead (property, borrower, lender, balance) is ever an input to the text, and a check
// refuses the draft if one appears anyway.
import { join } from 'node:path';
import { readJson, writeJson, writeText, audit, safeId } from './store.mjs';
import { splitMarkers, expandBody, lintEmailTail } from './lint.mjs';
import { assemble, lintOutput, draftPath, factsFor, SEND_STATES } from './draft.mjs';
import { checkTouch, touchFromAccount } from './guard.mjs';
import { SECTORS, resolveMetro } from './sourcing.mjs';
import { buildMorningDesk } from './sourcer-desk.mjs';
import { VETERAN_SEATS } from './cre-veteran.mjs';
import { buildSubmarketBrief, SECTOR_NOUNS } from './market-intel.mjs';
import { methodVersion } from './improve.mjs';

export const ENGAGEMENT_ORIGIN = 'veteran_engagement';
export const ENGAGEMENT_CHANNELS = Object.freeze(['email', 'letter']);
// The audience whose claims and wording rules apply to each seat (claims.json audiences, terminology.json).
export const SEAT_AUDIENCE = Object.freeze({
  special_assets: 'bank', loan_officer: 'bank', servicer: 'servicer', advisor: 'broker', broker: 'broker', counsel: 'counsel',
});
const DEFAULT_SEAT_FOR_AUDIENCE = Object.freeze({ bank: 'special_assets', servicer: 'servicer', broker: 'broker', counsel: 'counsel', receiver: 'counsel' });
const MAX_CLAIMS = 2;
const RISK_APPROACHES = Object.freeze(['ok', 'wait', 'do_not_approach']);   // the briefer's risk screen (src/research.mjs)
const WORTH_A_TOUCH = Object.freeze(['PRIORITY_CHASE', 'WORK_NEXT']);
const MIN_LEAK_TOKEN_CHARS = 4;

// ---- Steps 1 and 2: the lead, who decides, and whether it earns a touch ---------------------------------------------------------

export function evaluateLead({ lead, asOfDate, root }) {
  if (!lead || typeof lead !== 'object' || Array.isArray(lead)) throw new Error('A lead must be one JSON object (the shape `outbound sourcing desk --leads` reads).');
  const desk = buildMorningDesk({ leads: [lead], asOfDate, ...(root ? { root } : {}) });
  const item = Object.values(desk.buckets).flat().find((x) => x && x.screen);
  if (!item) throw new Error('The lead could not be evaluated. It needs at least a sector, a metro and a balance.');

  const holds = [];
  if (!item.screen.inBuyBox) holds.push({ code: 'OUT_OF_BOX', message: 'The lead is outside the buy box. No outreach.' });
  if (item.ownership.capitalStructure === 'unknown_or_unverified') {
    holds.push({ code: 'HOLDER_UNKNOWN', message: 'Nobody is identified as holding the debt yet. Work the ownership checks first; there is no seat to write to.' });
  }
  if (item.screen.inBuyBox && !WORTH_A_TOUCH.includes(item.screen.verdict) && !item.timing.followUpDueNow) {
    holds.push({ code: 'NOT_YET', message: `The 60-second screen says ${item.screen.verdict}. Watch it; nothing about the basis or the timing earns a touch today.` });
  }
  const notes = [];
  if (!holds.length && item.ownership.verificationStatus !== 'verified_current') {
    notes.push(`The holder is ${item.ownership.verificationStatus.replaceAll('_', ' ')}, not verified. A first touch names no asset, so it may go; verify before any bid.`);
  }
  return {
    worthATouch: holds.length === 0, holds, notes,
    verdict: item.screen.verdict, screenScore: item.screen.screenScore,
    sector: item.sector, metro: item.metro,
    whoToContact: {
      seat: item.recommendedOutreach.seat,
      audience: SEAT_AUDIENCE[item.recommendedOutreach.seat],
      capitalStructure: item.ownership.capitalStructure,
      currentHolder: item.ownership.currentHolder,
      decisionSeats: item.ownership.primaryDecisionSeats,
      warmRoutes: item.shadowMatches,
      openOwnershipChecks: item.ownership.verificationGaps,
    },
    timing: item.timing,
  };
}

// ---- Steps 3 and 4: facts the message may stand on, and the message ---------------------------------------------------------------

// The house linter refuses any figure or proper name that is not in a cleared fact. These are the two a template message stands on:
// the firm's own buy box (a rule file) and one market aggregate built from the listing comps. Both are written by code.
export function buildHouseFacts({ knowledge, brief = null }) {
  const box = knowledge.buyBoxSummary;
  const metros = box.metros.join(', ');
  const text = `Valley Capital Partners buys first-lien loans of $1M to $25M on hotels, multifamily and retail in ${metros}.`;
  const facts = [{ id: 'house:buy-box', kind: 'house', claim: text, quote: text, publisher: 'buybox.json', use: 'draft', asset_specific: false }];
  const point = brief?.talkingPoints.find((p) => p.use === 'outreach_safe');
  if (point) {
    facts.push({
      id: `house:market-${point.id}`, kind: 'market', claim: point.text, quote: point.text, publisher: 'Valley Capital Partners listing comps',
      published: brief.asOfDate, comps: point.comps, use: 'draft', asset_specific: false,
    });
  }
  return facts;
}

const fill = (template, vars) => template.replace(/\{\{(\w+)\}\}/g, (whole, key) => (key in vars ? vars[key] : whole));

function chooseClaims({ template, rules, audience, sector, channel }) {
  const required = rules.config.requiredClaims?.[audience]?.[channel] ?? [];
  const usable = (id) => rules.claims.some((c) => c.id === id && c.approved && c.sectors.includes(sector) && c.audiences.includes(audience));
  // A required claim goes in even when it is not approved for the sector, so the linter names the real blocker instead of hiding it.
  return [...new Set([...required, ...template.claimIds.filter(usable)])].slice(0, MAX_CLAIMS);
}

// The drafter's output shape (src/draft.mjs SCHEMAS): the same linter, assembler and approval read it as they read a model's draft.
// The template a method version writes with. A challenger with no variant for this seat falls back to the champion's
// template and is tagged as the champion, so the scoreboard never credits a version with words it did not write.
export function firstTouchMethod({ knowledge, methods, seat, key }) {
  const champion = methods.elements.first_touch.champion;
  const assigned = methodVersion({ methods, element: 'first_touch', key });
  const variant = assigned === champion ? null : knowledge.seats[seat]?.emailPlaybookVersions?.[assigned] ?? null;
  return { version: variant ? assigned : champion, template: variant ?? knowledge.seats[seat]?.emailPlaybook };
}

export function composeVeteranOutput({ knowledge, rules, seat, sector, metroLabel, channel, houseFacts, template: givenTemplate = null }) {
  if (!VETERAN_SEATS.includes(seat)) throw new Error(`Unknown seat "${seat}". Use one of: ${VETERAN_SEATS.join(', ')}.`);
  if (!SECTORS.includes(sector)) throw new Error(`Unknown sector "${sector}". Use ${SECTORS.join(', ')}.`);
  if (!ENGAGEMENT_CHANNELS.includes(channel)) throw new Error(`The engagement drafter writes ${ENGAGEMENT_CHANNELS.join(' and ')} only.`);
  const template = givenTemplate ?? knowledge.seats[seat].emailPlaybook;
  const fluency = knowledge.sectorFluency[sector];
  const vars = { metro: metroLabel, sectorNoun: SECTOR_NOUNS[sector] };
  const market = houseFacts.find((f) => f.kind === 'market');
  const claimIds = chooseClaims({ template, rules, audience: SEAT_AUDIENCE[seat], sector, channel });
  const bodyWith = (context) => [fill(template.opener, vars), context, claimIds.map((id) => `{{claim:${id}}}`).join(' '), fill(template.ask, vars)].filter(Boolean).join('\n\n');
  const wordCount = (body) => expandBody(body, rules.claims, rules.config.siteUrl).trim().split(/\s+/).length;
  const maxWords = rules.config.limits?.[channel]?.words?.[1] ?? Infinity;
  // The number matters more than the commentary: when a long place name pushes the message over the limit, the read goes first.
  const full = bodyWith(market ? `${market.claim} ${fluency.marketRead}` : fluency.frictionLine);
  const body = market && wordCount(full) > maxWords ? bodyWith(market.claim) : full;
  return {
    subject: fill(template.subject, vars),
    body,
    personalization: market ? [{ text: market.claim, fact_ids: [market.id] }] : [],
  };
}

// Strings from the lead that must never reach a message: names, ids, entities, and the balance.
function leadSecrets(lead) {
  if (!lead) return [];
  const strings = [];
  const walk = (value, key) => {
    if (typeof value === 'string') { if (!['sector', 'metro', 'holderKind', 'lien', 'paymentStatus', 'sourceKind'].includes(key) && !/^\d{4}-\d{2}-\d{2}/.test(value)) strings.push(value); }
    else if (typeof value === 'number' && key === 'balance') strings.push(String(Math.round(value)));
    else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) walk(v, k);
  };
  walk(lead, '');
  return [...new Set(strings.map((s) => s.trim().toLowerCase()).filter((s) => s.length >= MIN_LEAK_TOKEN_CHARS))];
}

export function findLeadLeaks({ text, lead }) {
  const hay = String(text ?? '').toLowerCase().replace(/[,$]/g, '');
  return leadSecrets(lead).filter((secret) => hay.includes(secret.replace(/[,$]/g, '')));
}

function resolveContext({ rules, knowledge, dir, sector, metro, submarket, asOfDate }) {
  const metros = rules.metros.metros ?? [];
  const metroObj = resolveMetro(metros, metro);
  if (!metroObj) throw new Error(`Unknown metro "${metro}". Use one of the six target metros.`);
  if (!SECTORS.includes(sector)) throw new Error(`Unknown sector "${sector}". Use ${SECTORS.join(', ')}.`);
  const brief = buildSubmarketBrief({ dir, sector, metro: metroObj.cbsa, submarket, asOfDate, metros });
  return { metroObj, brief, houseFacts: buildHouseFacts({ knowledge, brief }) };
}

// ---- The plan: everything up to a preview. Reads only; stores nothing. -------------------------------------------------------------

export function planEngagement({ lead, submarket = null, seat = null, dir = null, asOfDate, rules, knowledge, root = null }) {
  const evaluation = evaluateLead({ lead, asOfDate, root });
  const chosenSeat = seat ?? evaluation.whoToContact.seat;
  const { metroObj, brief, houseFacts } = resolveContext({ rules, knowledge, dir, sector: evaluation.sector, metro: evaluation.metro.cbsa, submarket, asOfDate });
  let preview = null;
  if (evaluation.worthATouch) {
    const out = composeVeteranOutput({ knowledge, rules, seat: chosenSeat, sector: evaluation.sector, metroLabel: metroObj.label, channel: 'email', houseFacts });
    const account = { id: 'preview', name: '', audience: SEAT_AUDIENCE[chosenSeat], sectors: [evaluation.sector], person: { name: '' } };
    const lint = lintOutput({ channel: 'email', account, out, facts: houseFacts, allFacts: houseFacts, rules, sender: null });
    const leaks = findLeadLeaks({ text: `${out.subject}\n${out.body}`, lead });
    preview = {
      seat: chosenSeat, subject: out.subject,
      body: expandBody(out.body, rules.claims, rules.config.siteUrl),   // the claims written out; no greeting or signature
      errors: [...lint.errors, ...leaks.map((s) => ({ code: 'LEAD_DETAIL_LEAK', message: `"${s}" comes from the lead and must not appear in a message.` }))],
      warnings: lint.warnings.filter((w) => w.code !== 'NO_FACTS'),
      words: lint.words,
    };
  }
  return { track: 'engagement_plan', asOfDate, evaluation, brief, preview };
}

// ---- Step 5: a draft in the drafts folder, through the same gates as the model's drafter -------------------------------------------

function nextStepFor({ account, ctx, rules }) {
  const sent = ctx.touches.filter((t) => t.accountId === account.id && t.type === 'touch').length;
  return rules.config.sequence[sent] ?? null;
}

export function writeEngagementDraft({ dir, account, lead = null, sector = null, metro = null, submarket = null, seat = null, senderId, date, ctx, rules, knowledge, methods = null, ackRisk = false, root = null, now = new Date() }) {
  safeId(account.id);
  const blocked = (code, message, extra = {}) => ({ ok: false, blocked: code, message, ...extra });
  const day = date ?? now.toISOString().slice(0, 10);

  const evaluation = lead ? evaluateLead({ lead, asOfDate: day, root }) : null;
  if (evaluation && !evaluation.worthATouch) return blocked('lead', evaluation.holds.map((h) => h.message).join(' '), { holds: evaluation.holds });

  const audience = account.audience ?? account.type;
  const chosenSeat = seat ?? DEFAULT_SEAT_FOR_AUDIENCE[audience];
  if (!chosenSeat) return blocked('audience', `There is no veteran template for the "${audience}" audience. Name one with --seat.`);
  if (SEAT_AUDIENCE[chosenSeat] !== audience && !(audience === 'receiver' && chosenSeat === 'counsel')) {
    return blocked('seat', `Seat "${chosenSeat}" writes to a ${SEAT_AUDIENCE[chosenSeat]}, but ${account.id} is a ${audience}. The wording rules differ; pick a matching seat or account.`);
  }

  // The same risk gate the model's drafter obeys (src/draft.mjs runDrafter).
  const research = readJson(join(dir, 'research', `${account.id}.json`), null);
  const accountFacts = factsFor(dir, account.id);
  if (!research || !accountFacts) return blocked('no_research', `No research for ${account.id}. Run: outbound research run --account ${account.id}`);
  // Fail closed: a research file with no readable risk screen is not a clearance.
  if (!RISK_APPROACHES.includes(research.riskScreen?.approach)) return blocked('risk', `The research for ${account.id} has no readable risk screen. Run the briefer again.`);
  if (research.riskScreen.approach === 'do_not_approach') return blocked('risk', `The risk screen says DO NOT APPROACH: ${(research.riskScreen.reasons ?? []).join(' ')}`);
  if (research.riskScreen.approach === 'wait' && !ackRisk) return blocked('risk', `The risk screen says WAIT: ${(research.riskScreen.reasons ?? []).join(' ')} A principal can proceed with --ack-risk after reading the brief.`);

  const next = nextStepFor({ account, ctx, rules });
  if (!next) return blocked('sequence', 'The sequence for this account is complete. No further touch is drafted.');
  if (!ENGAGEMENT_CHANNELS.includes(next.channel)) {
    return blocked('channel', `The next step for ${account.id} is step ${next.step}, a ${next.channel}. Use the call desk or \`outbound veteran linkedin\` for it; this drafter writes ${ENGAGEMENT_CHANNELS.join(' and ')}.`);
  }
  const { step, channel } = next;
  const existing = readJson(`${draftPath(dir, account.id, step, channel)}.json`, null);
  if (existing && SEND_STATES.includes(existing.status)) return blocked('already_sent', `The ${channel} draft for step ${step} is ${existing.status}. It is not rewritten.`);

  const pre = checkTouch(touchFromAccount(account, { channel, step, date: day, sender: senderId }), ctx);
  if (!pre.allowed) return blocked('guard', `The guard refuses this touch: ${pre.errors.map((e) => e.code).join(', ')}`, { errors: pre.errors });

  const useSector = evaluation?.sector ?? sector ?? account.sectors?.[0];
  const useMetro = evaluation?.metro.cbsa ?? metro;
  if (!useMetro) return blocked('metro', 'Name the metro (--metro) or give a lead file that carries one.');
  const { metroObj, brief, houseFacts } = resolveContext({ rules, knowledge, dir, sector: useSector, metro: useMetro, submarket, asOfDate: day });

  const sender = ctx.senders.find((s) => s.id === senderId);
  const cleared = accountFacts.filter((f) => f.use === 'draft');
  const allFacts = [...accountFacts, ...houseFacts];
  // The improvement loop (src/improve.mjs): the account decides the version, so a redraft never switches arms.
  const method = methods ? firstTouchMethod({ knowledge, methods, seat: chosenSeat, key: account.id }) : null;
  const out = composeVeteranOutput({ knowledge, rules, seat: chosenSeat, sector: useSector, metroLabel: metroObj.label, channel, houseFacts, template: method?.template });
  const lint = lintOutput({ channel, account, out, facts: [...cleared, ...houseFacts], allFacts, rules, sender });
  const text = assemble({ channel, out, account, sender, claims: rules.claims, config: rules.config, date: day });
  const guard = checkTouch(touchFromAccount(account, { channel, step, date: day, sender: senderId, text }), ctx);
  const tail = channel === 'email' ? lintEmailTail({ text, sender, config: rules.config }) : [];
  const leaks = findLeadLeaks({ text, lead }).map((s) => ({ code: 'LEAD_DETAIL_LEAK', message: `"${s}" comes from the lead and must not appear in a message.` }));
  const errors = [...lint.errors, ...tail, ...leaks, ...guard.errors.map((e) => ({ code: `GUARD_${e.code}`, message: e.message }))];

  const record = {
    account: account.id, channel, step, sender: senderId, date: day, status: errors.length ? 'blocked' : 'draft',
    origin: ENGAGEMENT_ORIGIN, seat: chosenSeat, houseFacts,
    ...(method ? { method: { element: 'first_touch', version: method.version, seat: chosenSeat, sector: useSector } } : {}),
    ...(channel === 'email' ? { draftedFor: String(account.person?.email ?? '').trim().toLowerCase() } : {}),
    subject: out.subject, text, bodyRaw: out.body, output: out,
    factsUsed: out.personalization.flatMap((p) => p.fact_ids), claimsUsed: splitMarkers(out.body).claimIds,
    lint: { errors, warnings: lint.warnings, words: lint.words }, repairs: 0,
    model: null, usage: {}, costUsd: 0, createdAt: now.toISOString(), approvedBy: null, approvedAt: null,
  };
  const base = draftPath(dir, account.id, step, channel);
  writeJson(`${base}.json`, record);
  writeText(`${base}.md`, [
    '---', `account: ${account.id}`, `channel: ${channel}`, `step: ${step}`, `status: ${record.status}`, `sender: ${senderId}`,
    `origin: ${ENGAGEMENT_ORIGIN} (template, no model)`, `seat: ${chosenSeat}`, `claims_used: [${record.claimsUsed.join(', ')}]`,
    `errors: ${errors.length}`, `warnings: ${lint.warnings.length}`, '---', '',
    ...(errors.length ? ['## Blocked: fix before approval', ...errors.map((e) => `- **${e.code}:** ${e.message}`), ''] : []),
    ...(lint.warnings.length ? ['## Warnings', ...lint.warnings.map((w) => `- ${w.code}: ${w.message}`), ''] : []),
    text, '',
  ].join('\n'));
  audit(dir, { type: 'draft_done', accountId: account.id, channel, step, status: record.status, origin: ENGAGEMENT_ORIGIN, errors: errors.map((e) => e.code), costUsd: 0 });

  return {
    ok: true, status: record.status, channel, step, seat: chosenSeat, methodVersion: method?.version ?? null, errors, warnings: lint.warnings, path: `${base}.md`, text,
    marketLineUsed: houseFacts.some((f) => f.kind === 'market'), marketGaps: brief.gaps,
    next: errors.length ? [] : [
      `outbound draft approve --account ${account.id} --channel ${channel} --step ${step} --by NAME`,
      ...(channel === 'email' ? [`outbound mailbox draft --account ${account.id} --step ${step} --by NAME   (puts it in your Gmail as a draft; you press Send)`, 'outbound mailbox sync   (records the send and stops the sequence on any reply)'] : [`outbound guard record --account ${account.id} --channel letter --by NAME   (after you post it)`]),
    ],
  };
}

// ---- Plain-text renderer -----------------------------------------------------------------------------------------------------------

export function renderEngagementPlan(plan) {
  const e = plan.evaluation;
  const w = e.whoToContact;
  const lines = [
    `Engagement plan — ${e.sector}, ${e.metro.label} — as of ${plan.asOfDate}`,
    '',
    `1. Who holds it: ${w.currentHolder} (${w.capitalStructure.replaceAll('_', ' ')})`,
    `   Write to: ${w.seat.replaceAll('_', ' ')} — ${w.decisionSeats.join('; ')}`,
    ...(w.warmRoutes.length ? [`   Warm routes: ${w.warmRoutes.map((r) => `${r.firmName} (${r.kind})`).join(', ')}`] : []),
    ...(w.openOwnershipChecks.length ? ['   Still to verify:', ...w.openOwnershipChecks.map((g) => `   - ${g}`)] : []),
    '',
    `2. Worth a touch: ${e.worthATouch ? 'YES' : 'NO'} — screen ${e.verdict} (score ${e.screenScore})`,
    ...e.holds.map((h) => `   HOLD ${h.code}: ${h.message}`),
    ...e.notes.map((n) => `   Note: ${n}`),
    '',
    `3. Market: ${plan.brief.talkingPoints.length} talking point(s) for ${plan.brief.place}`,
    ...plan.brief.talkingPoints.map((p) => `   [${p.use === 'outreach_safe' ? 'OK in a message' : 'call prep only'}] ${p.text}`),
    ...plan.brief.gaps.map((g) => `   To fill in: ${g}`),
  ];
  if (plan.preview) {
    const p = plan.preview;
    lines.push('', `4. First touch (preview, ${p.words} words, seat ${p.seat.replaceAll('_', ' ')}):`, `   Subject: ${p.subject}`, '', ...p.body.split('\n').map((l) => `   ${l}`));
    if (p.errors.length) lines.push('', '   The house linter would block this:', ...p.errors.map((x) => `   - ${x.code}: ${x.message}`));
    lines.push('', '5. To put it in Gmail: outbound engage draft --account ID --lead-file PATH, then draft approve, then mailbox draft.');
  }
  return lines.join('\n');
}
