// Track 1 Sourcing — distress signals, part 2 (docs/distress-signals.md): match stored signals to leads, stack them, and turn a
// strong stack with no lead into one for the Ownership Detective.
//
// Why stacking: one signal is noise (a tax bill paid late, a contractor dispute). Several DISTINCT signals on one property are not:
// unpaid tax + a mechanics' lien + a loan maturing inside twelve months is the classic picture of an owner who has run out of cash
// with a refinance it cannot make. Pure code: no network, no LLM, nothing written. Inputs are never mutated.
import { createHash } from 'node:crypto';
import { REPO } from './paths.mjs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveCounty, resolveMetro, SECTORS } from './sourcing.mjs';
import { methodVersion } from './improve.mjs';
import { SIGNAL_TYPES, loadSignalRules, normalizeApn, entityKey, signalFreshness, daysBetween, ymdOf } from './distress-signals.mjs';

const loadMetros = (root = REPO) => JSON.parse(readFileSync(join(root, 'metros.json'), 'utf8')).metros ?? [];
const SALE_SIGNAL = 'trustee_sale_notice';
// Signal types whose other party is the lender (or its trustee): a first lead on who holds the debt.
const LENDER_SIDE = Object.freeze(['trustee_sale_notice', 'receivership']);

// ---- 1. Match --------------------------------------------------------------------------------------------------------------------

// What a lead offers to match on. Leads from a tape or the desk carry a metro and a title entity; a parcel number and a county only
// when the source had them (lead.apn / lead.county, or under lead.property or lead.ownershipInput).
function leadKeys(lead, metros) {
  const countyText = lead.county ?? lead.countyFips ?? lead.property?.county ?? null;
  const names = [lead.ownershipInput?.titleEntity, lead.titleEntity, lead.borrower, lead.ownerEntity, lead.property?.owner];
  return {
    county: countyText ? resolveCounty(metros, countyText)?.fips ?? null : null,
    cbsa: lead.metro ? String(resolveMetro(metros, lead.metro)?.cbsa ?? '') || null : null,
    apn: normalizeApn(lead.apn ?? lead.parcel ?? lead.property?.apn ?? lead.ownershipInput?.apn),
    entities: new Set(names.map(entityKey).filter(Boolean)),
  };
}

// The same place: the lead's county when it has one, otherwise the lead's metro (weaker: an owner entity can hold two properties
// in two counties of one metro).
function sameArea(signal, keys) {
  if (keys.county) return signal.county === keys.county ? 'county' : null;
  return keys.cbsa && signal.metro === keys.cbsa ? 'metro' : null;
}

function matchOne(signal, keys) {
  const area = sameArea(signal, keys);
  if (!area) return null;
  if (signal.apn && keys.apn) {
    // Two parcel numbers that differ are two properties, whoever owns them.
    return signal.apn === keys.apn ? { by: 'apn', confidence: 'high', area } : null;
  }
  if (signal.ownerKey && keys.entities.has(signal.ownerKey)) return { by: 'entity', confidence: area === 'county' ? 'medium' : 'low', area };
  return null;
}

// By parcel number first, then by normalized owner entity in the same county (or metro, when the lead has no county).
// Returns { matches: [{ leadId, signalId, by, confidence, area }], byLead: { leadId: [signal] }, unmatched: [signal] }.
export function matchSignalsToLeads({ signals, leads, metros = null }) {
  if (!Array.isArray(signals) || !Array.isArray(leads)) throw new Error('signals and leads must be lists.');
  const allMetros = metros ?? loadMetros();
  const keyed = leads.filter((l) => l && typeof l === 'object' && l.id != null).map((lead) => ({ id: String(lead.id), keys: leadKeys(lead, allMetros) }));
  const matches = [];
  const byLead = {};
  const unmatched = [];
  for (const signal of signals) {
    const hits = keyed.map(({ id, keys }) => ({ id, hit: matchOne(signal, keys) })).filter((x) => x.hit);
    // A parcel match settles it: the same owner's other leads are other properties.
    const best = hits.some((x) => x.hit.by === 'apn') ? hits.filter((x) => x.hit.by === 'apn') : hits;
    if (!best.length) { unmatched.push(signal); continue; }
    for (const { id, hit } of best) {
      matches.push({ leadId: id, signalId: signal.id, ...hit });
      byLead[id] = [...(byLead[id] ?? []), signal];
    }
  }
  return { matches, byLead, unmatched };
}

// ---- 2. Stack --------------------------------------------------------------------------------------------------------------------

const tierOf = (score, tiers) => (score >= tiers.strong ? 'strong' : score >= tiers.elevated ? 'elevated' : score > 0 ? 'watch' : 'none');
const fmtUsd = (n) => `$${Math.round(n).toLocaleString('en-US')}`;

function componentLine(c, def) {
  const amount = c.amount != null ? `, ${fmtUsd(c.amount)}` : '';
  const sale = c.saleDate ? `, sale ${c.saleDate}` : '';
  return `${def.label}${c.count > 1 ? ` x${c.count}` : ''} (newest ${c.newest}${amount}${sale}) — ${def.noteBuyerRead}`;
}

// The stack on ONE property: the signals already matched to it (or grouped on it), the lead's maturity date if known.
// Returns the score and its parts, and `desk`: the fields the existing morning desk can already consume (see docs/distress-signals.md).
export function stackSignals({ signals, maturityDate = null, asOfDate, rules = null, methods = null, key = null }) {
  if (!Array.isArray(signals)) throw new Error('signals must be a list.');
  const activeRules = rules ?? loadSignalRules();
  const asOf = ymdOf(asOfDate);
  const st = activeRules.stack;
  const dated = signals.map((s) => ({ ...s, ...signalFreshness(s, asOf, activeRules) }));
  const fresh = dated.filter((s) => s.fresh);

  const components = SIGNAL_TYPES.map((type) => {
    const ofType = fresh.filter((s) => s.signalType === type).sort((a, b) => b.eventDate.localeCompare(a.eventDate));
    if (!ofType.length) return null;
    const repeats = Math.min(ofType.length - 1, st.maxRepeatsCounted);
    const amounts = ofType.map((s) => s.amount).filter((a) => a != null);
    const saleDates = ofType.map((s) => s.saleDate).filter(Boolean).sort();
    return {
      signalType: type, count: ofType.length, points: activeRules.signals[type].weight + repeats * st.repeatWeight,
      newest: ofType[0].eventDate, amount: amounts.length ? amounts.reduce((a, b) => a + b, 0) : null,
      // The next sale still ahead, or the most recent one inside its grace period.
      saleDate: saleDates.find((d) => d >= asOf) ?? saleDates.at(-1) ?? null,
      signalIds: ofType.map((s) => s.id),
    };
  }).filter(Boolean);

  const daysToMaturity = maturityDate ? daysBetween(asOf, ymdOf(maturityDate)) : null;
  const maturityInWindow = daysToMaturity !== null && daysToMaturity <= st.maturityWithinDays;
  const types = components.map((c) => c.signalType);
  const classicStack = maturityInWindow && st.classicTypes.every((t) => types.includes(t));
  const raw = components.reduce((n, c) => n + c.points, 0) + (maturityInWindow && components.length ? st.maturityWeight : 0) + (classicStack ? st.classicBonus : 0);
  const score = Math.min(st.maxScore, raw);
  const tier = tierOf(score, st.tiers);

  const reasons = components.map((c) => componentLine(c, activeRules.signals[c.signalType]));
  if (maturityInWindow && components.length) reasons.push(daysToMaturity <= 0 ? `Loan matured ${-daysToMaturity} days ago (${maturityDate}).` : `Loan matures in ${daysToMaturity} days (${maturityDate}), inside the ${st.maturityWithinDays}-day window.`);
  if (classicStack) reasons.push('Classic stack: unpaid tax, a mechanics\' lien and a near maturity together.');

  const sale = components.find((c) => c.signalType === SALE_SIGNAL);
  return {
    score, tier, distinctTypes: types, classicStack, components, maturityInWindow, daysToMaturity,
    freshCount: fresh.length, expiredCount: dated.length - fresh.length, reasons,
    // What the desk reads today: a sale date and a status. Everything else on this object needs the change the doc describes.
    desk: {
      foreclosureSaleDate: sale?.saleDate ?? null,
      paymentStatus: sale ? 'in_foreclosure' : null,
      signalTriggers: tier === 'none' ? [] : [`Distress signal stack ${tier.toUpperCase()} (${score}/${st.maxScore}): ${types.map((t) => activeRules.signals[t].label).join(' + ')}${maturityInWindow ? ' + near maturity' : ''}.`],
    },
    ...(methods ? { method: { element: 'lead', version: methodVersion({ methods, element: 'lead', key: String(key ?? types.join('+')) }) } } : {}),
  };
}

// Every lead with its stack attached (a new object; the input is untouched). A sale date or a foreclosure status is filled from a
// notice of trustee's sale ONLY where the lead had none, and `signalFilled` says which fields came from a signal.
export function applyStacksToLeads({ leads, signals, asOfDate, rules = null, metros = null, methods = null }) {
  const activeRules = rules ?? loadSignalRules();
  const { matches, byLead, unmatched } = matchSignalsToLeads({ signals, leads, metros });
  const stacked = leads.map((lead) => {
    const mine = lead?.id != null ? byLead[String(lead.id)] : null;
    if (!mine) return lead;
    const stack = stackSignals({ signals: mine, maturityDate: lead.maturityDate ?? null, asOfDate, rules: activeRules, methods, key: lead.id });
    const fill = Object.fromEntries(['foreclosureSaleDate', 'paymentStatus'].filter((f) => lead[f] == null && stack.desk[f] != null).map((f) => [f, stack.desk[f]]));
    return { ...lead, ...fill, signalStack: stack, signalFilled: Object.keys(fill), signalMatches: matches.filter((m) => m.leadId === String(lead.id)) };
  });
  return { leads: stacked, matches, unmatched };
}

// ---- 3. Properties with a strong stack that are not leads yet ---------------------------------------------------------------------

// One property: its parcel number in a county, or (no parcel number) its owner entity in a county. An owner-only group joins the
// owner's parcel group when that owner has exactly one parcel among the signals; with two, it stays apart rather than guess.
function groupByProperty(signals) {
  const groups = new Map();
  const add = (key, s) => groups.set(key, [...(groups.get(key) ?? []), s]);
  for (const s of signals.filter((x) => x.apn)) add(`${s.county}|apn:${s.apn}`, s);
  for (const s of signals.filter((x) => !x.apn && x.ownerKey)) {
    const parcels = [...groups.entries()].filter(([key, list]) => key.startsWith(`${s.county}|apn:`) && list.some((x) => x.ownerKey === s.ownerKey));
    add(parcels.length === 1 ? parcels[0][0] : `${s.county}|owner:${s.ownerKey}`, s);
  }
  return [...groups.values()];
}

const newest = (list, pick) => [...list].sort((a, b) => b.eventDate.localeCompare(a.eventDate)).map(pick).find((v) => v != null) ?? null;

function leadFromGroup(group, stack, methods) {
  const head = group[0];
  const apn = newest(group, (s) => s.apn);
  const owner = newest(group, (s) => s.ownerEntity);
  const situs = newest(group, (s) => s.situs);
  const sector = newest(group, (s) => (SECTORS.includes(s.sector) ? s.sector : null));
  const lender = newest(group.filter((s) => LENDER_SIDE.includes(s.signalType)), (s) => s.claimant);
  const id = `signal-${head.county}-${(apn ?? createHash('sha256').update(String(head.ownerKey)).digest('hex').slice(0, 12)).toLowerCase()}`;
  const needs = ['holder', 'balance', ...(sector ? [] : ['sector']), ...(apn ? [] : ['parcel'])];
  return {
    id,
    label: `${owner ?? 'Owner not on the record'} — ${situs ?? `parcel ${apn}`} (${head.countyName} County)`,
    sourceKind: 'distress_signal',
    sector, metro: head.metro, county: head.county, apn,
    balance: null, size: null, maturityDate: null,
    foreclosureSaleDate: stack.desk.foreclosureSaleDate, paymentStatus: stack.desk.paymentStatus,
    // The holder is NOT known. 'bank' is only the desk's default kind; a beneficiary or plaintiff named on a notice is a recorded
    // lender to verify, never the current holder.
    holderKind: 'bank', holderKnown: false,
    ownershipInput: {
      assetId: id, holderKind: 'bank', titleEntity: owner, titleEvidence: `signals/${head.county}.json#${newest(group, (s) => s.id)}`,
      recordedLender: lender, asOf: newest(group, (s) => s.eventDate),
    },
    signalStack: stack, needs,
    ...(methods ? { method: { element: 'lead', version: methodVersion({ methods, element: 'lead', key: id }) } } : {}),
  };
}

// Signals that match no lead, grouped by property and stacked; a group at or above the lead threshold enters as a lead with the
// holder unknown, for the Ownership Detective. Returns { leads, considered, belowThreshold }.
export function signalsToLeads({ signals, leads = [], asOfDate, rules = null, metros = null, methods = null, minScore = null }) {
  const activeRules = rules ?? loadSignalRules();
  const threshold = minScore ?? activeRules.stack.leadMinScore;
  if (!Number.isFinite(threshold)) throw new Error('minScore must be a number.');
  const asOf = ymdOf(asOfDate);
  const { unmatched } = matchSignalsToLeads({ signals, leads, metros });
  const groups = groupByProperty(unmatched.filter((s) => signalFreshness(s, asOf, activeRules).fresh));
  const made = groups.map((group) => ({ group, stack: stackSignals({ signals: group, asOfDate: asOf, rules: activeRules }) }))
    .filter(({ stack }) => stack.score >= threshold)
    .map(({ group, stack }) => leadFromGroup(group, stack, methods))
    .sort((a, b) => b.signalStack.score - a.signalStack.score || a.id.localeCompare(b.id));
  return { leads: made, considered: groups.length, belowThreshold: groups.length - made.length };
}

// ---- 4. Plain-text renderers -----------------------------------------------------------------------------------------------------

export function renderSignalStack(stack) {
  const lines = [`Signal stack: ${stack.tier.toUpperCase()} (${stack.score}) — ${stack.freshCount} fresh signal(s), ${stack.expiredCount} expired and not counted`];
  for (const r of stack.reasons) lines.push(`  - ${r}`);
  if (stack.desk.foreclosureSaleDate) lines.push(`  Hard date: trustee's sale ${stack.desk.foreclosureSaleDate}`);
  return lines.join('\n');
}

export function renderStackedLeads({ leads, unmatched = [] }) {
  const withStack = leads.filter((l) => l.signalStack).sort((a, b) => b.signalStack.score - a.signalStack.score);
  const lines = [`Leads with distress signals: ${withStack.length} of ${leads.length}. Signals matching no lead: ${unmatched.length}.`, ''];
  for (const lead of withStack) {
    const how = [...new Set((lead.signalMatches ?? []).map((m) => `${m.by} (${m.confidence})`))].join(', ');
    lines.push(`${lead.label ?? lead.id}${how ? ` — matched by ${how}` : ''}`, renderSignalStack(lead.signalStack));
    if (lead.signalFilled?.length) lines.push(`  Filled from a signal: ${lead.signalFilled.join(', ')}`);
    lines.push('');
  }
  if (!withStack.length) lines.push('No lead carries a fresh signal.');
  return lines.join('\n').trimEnd();
}

export function renderSignalLeads(result) {
  const lines = [`Properties with a strong signal stack and no lead yet: ${result.leads.length} (of ${result.considered} considered; ${result.belowThreshold} below the threshold).`, 'Holder unknown on every one: these go to the Ownership Detective before any outreach.', ''];
  for (const lead of result.leads) {
    lines.push(`${lead.label} [${lead.id}]`, renderSignalStack(lead.signalStack));
    if (lead.ownershipInput.recordedLender) lines.push(`  Lender named on a notice (to verify, not the confirmed holder): ${lead.ownershipInput.recordedLender}`);
    lines.push(`  Still needed: ${lead.needs.join(', ')}`, '');
  }
  return lines.join('\n').trimEnd();
}
