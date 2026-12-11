// The macro layer of the market brief (docs/macro-layer.md): rates, bank CRE stress, CMBS credit conditions and the maturity wall,
// as a ten-year principal would cite them. The top of one view: macro -> metro -> submarket (src/market-intel.mjs is the bottom).
//   - The indicators, their sources, staleness limits, wording and the sector lens are rules in macro-series.json, not code.
//   - Observations come in two ways to one store (market-evidence/macro.json): a principal's hand import (src/macro-rules.mjs) and
//     the sync of confirmed public endpoints (src/sources/macro.mjs). Both are re-exported here.
//   - buildMacroBrief does every piece of arithmetic (latest, change over 3 and 12 months, age) in code. A stale or missing series
//     goes to `gaps` and is never spoken. Every figure in a talking point is a stored observation shown by the stated rounding rule,
//     with its source and date, and each point lists the observations it used and whether it may go in a message.
// This file reads the store and the rules; it has no network and no model.
import { addMonths, CATEGORIES } from './metrics.mjs';
import { methodVersion } from './improve.mjs';
import { SECTORS } from './sourcing.mjs';
import { SECTOR_NOUNS } from './market-intel.mjs';
import { loadMacroSeries, readMacroStore, isProprietary, isYmd, daysBetween } from './macro-rules.mjs';

export * from './macro-rules.mjs';
export { syncMacro, parseTreasuryYieldXml, parseNyFedSofr, parseFdicAggregate, parseFedDelinquencyHtml, parseFredObservations } from './sources/macro.mjs';

export const PACK_STALE_DAYS = 200;   // [CONFIRM] a market data pack older than this is not "the metro now"
const MONTHS = Object.freeze(['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']);
const SPAN_WORDS = Object.freeze({ 3: 'three months earlier', 12: 'a year earlier' });
const USE_LABEL = (use) => (use === 'outreach_safe' ? 'OK in a message' : 'call prep only');

// ---- Formatting: the stated rounding rule (macro-series.json rounding) ------------------------------------------------------------

// Decimal rounding, half away from zero, on the number as written (so 1.005 at two places is 1.01, not a binary 1.00).
export function roundTo(value, decimals) {
  const magnitude = Number(`${Math.round(Number(`${Math.abs(value)}e${decimals}`))}e-${decimals}`);
  return value < 0 && magnitude !== 0 ? -magnitude : magnitude;
}
const fixed = (value, decimals) => roundTo(value, decimals).toFixed(decimals);
// 4.925 - 4.5 is 0.425, not the binary 0.42499999999999982: subtract in millionths so the rounding sees the decimal answer.
const MILLIONTHS = 1e6;
export const decimalDifference = (later, earlier) => (Math.round(later * MILLIONTHS) - Math.round(earlier * MILLIONTHS)) / MILLIONTHS;
const longDate = (ymd) => `${MONTHS[Number(ymd.slice(5, 7)) - 1]} ${Number(ymd.slice(8, 10))}, ${ymd.slice(0, 4)}`;

export function formatMacroValue(def, value) {
  if (def.unit === 'percent' || def.unit === 'net_percent') return `${fixed(value, def.decimals)}%`;
  if (def.unit === 'points') return `${fixed(value, def.decimals)} points`;
  if (def.unit === 'usd_bn') return `$${roundTo(value, def.decimals).toLocaleString('en-US')} billion`;
  return roundTo(value, def.decimals).toLocaleString('en-US');
}
// A change in a rate is said in points, never as a percent of a percent.
const formatMagnitude = (def, delta) => (def.unit === 'count' || def.unit === 'usd_bn' ? formatMacroValue(def, Math.abs(delta)) : `${fixed(Math.abs(delta), def.decimals)} points`);

// ---- One series as of a date --------------------------------------------------------------------------------------------------------

function changeOver({ def, own, latest, months, toleranceDays }) {
  const anchor = addMonths(latest.date, -months);
  const near = own.filter((o) => o.date < latest.date && Math.abs(daysBetween(o.date, anchor)) <= toleranceDays)
    .sort((a, b) => Math.abs(daysBetween(a.date, anchor)) - Math.abs(daysBetween(b.date, anchor)) || a.date.localeCompare(b.date))[0];
  if (!near) return { months, anchor, value: null, from: null, reason: `No stored observation within ${toleranceDays} days of ${anchor}.` };
  const value = roundTo(decimalDifference(latest.value, near.value), def.decimals);
  const words = value === 0 ? `unchanged from ${SPAN_WORDS[months]}` : `${value > 0 ? 'up' : 'down'} ${formatMagnitude(def, value)} from ${SPAN_WORDS[months]}`;
  return { months, anchor, value, from: { date: near.date, value: near.value, sourceUrl: near.sourceUrl, publisher: near.publisher }, words, figure: value === 0 ? null : formatMagnitude(def, value) };
}

function seriesState({ def, rules, observations, asOfDate }) {
  const own = observations.filter((o) => o.seriesId === def.id && o.date <= asOfDate).sort((a, b) => a.date.localeCompare(b.date));
  const base = { id: def.id, label: def.label, group: def.group, unit: def.unit, cadence: def.cadence, use: def.use, staleDays: def.staleDays, proprietary: isProprietary(rules, def) };
  const latest = own.at(-1) ?? null;
  if (!latest) return { ...base, status: 'missing', latest: null, ageDays: null, change3: null, change12: null };
  const ageDays = daysBetween(latest.date, asOfDate);
  const toleranceDays = rules.changeWindows.toleranceDays[def.cadence];
  return {
    ...base, status: ageDays > def.staleDays ? 'stale' : 'current', ageDays,
    latest: { date: latest.date, value: latest.value, sourceUrl: latest.sourceUrl, publisher: latest.publisher, via: latest.via, shown: formatMacroValue(def, latest.value) },
    change3: changeOver({ def, own, latest, months: 3, toleranceDays }),
    change12: changeOver({ def, own, latest, months: 12, toleranceDays }),
  };
}

// ---- Wording: templates from the rules, filled only from a series' own state ----------------------------------------------------------------

const obsRef = (state, o) => ({ seriesId: state.id, date: o.date, value: o.value, sourceUrl: o.sourceUrl, publisher: o.publisher });

// One token of one series: the text it becomes, the figure strings it puts in the sentence, and the observations behind them.
function tokenOf(def, state, field) {
  const { latest } = state;
  const shown = roundTo(latest.value, def.decimals);
  if (field === 'value') return { text: latest.shown, figures: [latest.shown], observations: [obsRef(state, latest)] };
  if (field === 'abs') { const text = formatMacroValue(def, Math.abs(latest.value)); return { text, figures: [text], observations: [obsRef(state, latest)] }; }
  if (field === 'signWord') return { text: def.signWords[shown > 0 ? 'positive' : shown < 0 ? 'negative' : 'zero'], figures: [], observations: [obsRef(state, latest)] };
  if (field === 'date') return { text: longDate(latest.date), figures: [longDate(latest.date)], observations: [] };
  if (field === 'source') return { text: latest.publisher, figures: [], observations: [] };
  const change = field === 'vs3' ? state.change3 : state.change12;
  if (change.value === null) return { text: '', figures: [], observations: [] };   // no history near the anchor: the clause is left out, never guessed
  return { text: `, ${change.words}`, figures: change.figure ? [change.figure] : [], observations: [obsRef(state, latest), obsRef(state, change.from)] };
}

// Fills {field} (own = a series id) or {series.field} tokens. Returns the sentence with the figures and observations it rests on.
function fill(template, { rules, states, own = null }) {
  const figures = [], observations = new Map();
  const text = template.replace(/\{([^{}]*)\}/g, (_, token) => {
    const [seriesId, field] = own ? [own, token] : token.split('.');
    const t = tokenOf(rules.series.find((d) => d.id === seriesId), states.get(seriesId), field);
    figures.push(...t.figures);
    for (const o of t.observations) observations.set(`${o.seriesId}|${o.date}`, o);
    return t.text;
  });
  return { text, figures: [...new Set(figures)], observations: [...observations.values()] };
}

const TESTS = Object.freeze({ gt: (a, b) => a > b, gte: (a, b) => a >= b, lt: (a, b) => a < b, lte: (a, b) => a <= b });
function lensHolds(rule, states) {
  if (!rule.uses.every((id) => states.get(id)?.status === 'current')) return false;
  if (!rule.when) return true;
  const s = states.get(rule.when.series);
  const actual = rule.when.field === 'value' ? s.latest.value : s[rule.when.field].value;
  return actual !== null && TESTS[rule.when.op](actual, rule.when.threshold);   // a change that could not be computed never fires a rule
}

function howToFill(rules, def) {
  const source = rules.sources[def.source];
  if (source.proprietary) return `Read the current release from ${source.publishers.join(' or ')} and import the figure with its link (outbound macro import). Never copy it by software.`;
  const adapter = def.fetch ? rules.sources[def.fetch.adapter] : null;
  if (adapter && adapter.enabled !== false) return `Run outbound macro sync, or read it at ${source.page} and import it (outbound macro import).`;
  return `Read it at ${source.page} and import it (outbound macro import).${adapter ? ' Its automatic route is switched off in macro-series.json.' : ''}`;
}

// ---- The brief ---------------------------------------------------------------------------------------------------------------------

// `sector` null gives the indicators every sector shares; a sector adds its own series and its lens. `methods` (null = untagged)
// tags the output for the improvement loop as the market_brief element.
export function buildMacroBrief({ dir, asOfDate, sector = null, series: rules = loadMacroSeries(), methods = null, key = null }) {
  if (!isYmd(asOfDate)) throw new Error('asOfDate must be YYYY-MM-DD.');
  if (sector !== null && !SECTORS.includes(sector)) throw new Error(`Unknown sector "${sector}". Use ${SECTORS.join(', ')}, or leave it out.`);
  const lensRules = [...(rules.sectorLens?.all ?? []), ...(sector ? rules.sectorLens?.[sector] ?? [] : [])];
  const lensSeries = new Set(lensRules.flatMap((r) => r.uses));
  const relevant = rules.series.filter((d) => d.sectors.includes('all') || (sector && d.sectors.includes(sector)) || lensSeries.has(d.id));
  const observations = readMacroStore(dir);
  const states = new Map(relevant.map((def) => [def.id, seriesState({ def, rules, observations, asOfDate })]));

  const talkingPoints = [];
  for (const def of relevant) {
    if (!def.point || states.get(def.id).status !== 'current') continue;
    talkingPoints.push({ id: `macro_${def.id}`, kind: 'indicator', group: def.group, use: def.use, ...fill(def.point, { rules, states, own: def.id }) });
  }
  for (const rule of lensRules.filter((r) => lensHolds(r, states))) {
    // A sentence is only as quotable as its least quotable figure.
    const use = rule.use === 'outreach_safe' && rule.uses.every((id) => states.get(id).use === 'outreach_safe') ? 'outreach_safe' : 'internal_only';
    talkingPoints.push({ id: `lens_${rule.id}`, kind: 'lens', group: 'sector_lens', use, ...fill(rule.text, { rules, states }) });
  }

  const gaps = [];
  for (const def of relevant) {
    const s = states.get(def.id);
    if (s.status === 'missing') gaps.push(`No ${def.label} on file. ${howToFill(rules, def)}`);
    if (s.status === 'stale') gaps.push(`${def.label} is ${s.ageDays} days old (dated ${s.latest.date}; the limit is ${def.staleDays} days), so it is left out. ${howToFill(rules, def)}`);
  }

  return {
    track: 'macro_brief', asOfDate, sector,
    series: [...states.values()],
    talkingPoints, gaps,
    rounding: rules.rounding.statement,
    caveat: 'National figures as published: not a forecast and not a view on any one loan. A proprietary figure is call prep only until its licence is read. A figure reaches a message only through the usual claims and lint checks.',
    ...(methods ? { method: { element: 'market_brief', version: methodVersion({ methods, element: 'market_brief', key: key ?? `macro|${sector ?? 'all'}|${asOfDate}` }) } } : {}),
  };
}

const pointLines = (points) => points.map((p) => `  [${USE_LABEL(p.use)}] ${p.text}`);

export function renderMacroBrief(brief) {
  const lines = [`Macro brief${brief.sector ? ` — ${brief.sector}` : ''} — as of ${brief.asOfDate}`, '', 'Indicators (latest; change over 3 and 12 months):'];
  const change = (c) => (c.value === null ? 'n/a' : c.words.replace(/ from .*/, ''));
  for (const s of brief.series) {
    if (s.status === 'missing') { lines.push(`  ${s.label}: none on file`); continue; }
    lines.push(`  ${s.label}: ${s.latest.shown} — ${s.latest.publisher}, ${s.latest.date}${s.status === 'stale' ? ` (STALE, ${s.ageDays} days old)` : ''}; 3 mo ${change(s.change3)}; 12 mo ${change(s.change12)}`);
  }
  lines.push('', 'Talking points:');
  if (!brief.talkingPoints.length) lines.push('  none yet: no current figure to speak from');
  lines.push(...pointLines(brief.talkingPoints));
  if (brief.gaps.length) lines.push('', 'To fill in:', ...brief.gaps.map((g) => `  - ${g}`));
  lines.push('', brief.rounding, brief.caveat);
  return lines.join('\n');
}

// ---- One view: macro -> metro -> submarket ---------------------------------------------------------------------------------------------

// The metro's own bank and CMBS figures from the quarterly market data pack (src/market.mjs), when one is handed in. Nothing is
// recomputed here: the pack already applied its disclosure guard, and a suppressed cell stays unsaid. Internal only: publishing the
// pack waits for counsel (PRD next-five Q25).
function packPoints({ pack, metro, sector, asOfDate }) {
  if (!pack) return { points: [], gaps: [], notes: [] };
  if (pack.kind !== 'market-pack' || !isYmd(pack.quarter)) throw new Error('marketPack must be a market data pack (outbound market pack).');
  if (daysBetween(pack.quarter, asOfDate) > PACK_STALE_DAYS) return { points: [], notes: [], gaps: [`The market data pack is for the quarter ending ${pack.quarter}, more than ${PACK_STALE_DAYS} days back, so the metro's bank and CMBS figures are left out. Build the current one (outbound market pack).`] };
  const points = [], notes = [];
  const pct = (share) => `${(share * 100).toFixed(2)}%`;
  for (const cat of CATEGORIES.filter((c) => c.sectors.includes(sector))) {
    const cell = pack.fdic?.cells?.[metro.cbsa]?.[cat.id];
    if (!cell) continue;
    if (cell.suppressed) { notes.push(`${metro.label} ${cat.plain.toLowerCase()} loans at banks: not shown, too few banks behind the figure.`); continue; }
    if (cell.noncurrentRatio == null) continue;
    const yoy = cell.noncurrentChangeYoY == null ? '' : cell.noncurrentChangeYoY === 0 ? ', unchanged from a year earlier' : `, ${cell.noncurrentChangeYoY > 0 ? 'up' : 'down'} ${(Math.abs(cell.noncurrentChangeYoY) * 100).toFixed(2)} points from a year earlier`;
    points.push({ id: `pack_bank_noncurrent_${cat.id}`, kind: 'metro_pack', use: 'internal_only', text: `Banks with deposits in ${metro.label} carry ${pct(cell.noncurrentRatio)} of their ${cat.plain.toLowerCase()} loans as noncurrent (quarter ending ${pack.quarter}, ${cell.banks} banks${yoy}). A deposit-share proxy, not a count of loans in the metro.` });
  }
  const cmbs = pack.cmbs?.inSpecialServicing?.[metro.cbsa]?.[sector];
  if (cmbs?.suppressed) notes.push(`${metro.label} ${SECTOR_NOUNS[sector]} CMBS loans in special servicing: not shown, too few loans, trusts or servicers behind the figure.`);
  else if (cmbs?.loans > 0) points.push({ id: 'pack_cmbs_special_servicing', kind: 'metro_pack', use: 'internal_only', text: `${cmbs.loans} ${SECTOR_NOUNS[sector]} CMBS loan(s) in ${metro.label} are in special servicing, $${Math.round(cmbs.balance).toLocaleString('en-US')} in all (trust filings as of ${pack.cmbs.asOf}).` });
  return { points, gaps: [], notes };
}

// A submarket brief's points by the level they describe: a published benchmark for the whole metro is a metro point even in a
// submarket brief; everything else belongs to the place the brief was built for.
function splitSubmarketPoints(brief) {
  const own = brief.submarket ? 'submarket' : 'metro';
  const current = brief.benchmarks.filter((b) => b.status === 'current');
  let nth = 0;
  return brief.talkingPoints.map((p) => {
    if (!p.id.startsWith('benchmark_')) return { ...p, level: own };
    const scope = current[nth++]?.scope?.kind;
    return { ...p, level: scope === 'named-submarket' ? 'submarket' : 'metro' };
  });
}

// One view for the engagement plan and the underwriting packet. Every point keeps its use flag and every gap its level; nothing is
// re-worded or re-rounded here. `marketPack` (optional): latestPack(dir) from src/market.mjs, for the metro's bank and CMBS figures.
export function composeMarketView({ macroBrief, submarketBrief, marketPack = null, methods = null, key = null }) {
  if (macroBrief?.track !== 'macro_brief') throw new Error('macroBrief must come from buildMacroBrief.');
  if (submarketBrief?.track !== 'sourcing_market_intel') throw new Error('submarketBrief must come from buildSubmarketBrief.');
  if (macroBrief.sector !== submarketBrief.sector) throw new Error(`The macro brief is for ${macroBrief.sector ?? 'no sector'} and the submarket brief for ${submarketBrief.sector}. Build both for the same sector.`);
  if (macroBrief.asOfDate !== submarketBrief.asOfDate) throw new Error(`The macro brief is as of ${macroBrief.asOfDate} and the submarket brief as of ${submarketBrief.asOfDate}. Build both for the same date.`);
  const { sector, asOfDate } = submarketBrief;
  const own = submarketBrief.submarket ? 'submarket' : 'metro';
  const pack = packPoints({ pack: marketPack, metro: submarketBrief.metro, sector, asOfDate });
  const local = splitSubmarketPoints(submarketBrief);
  const at = (level) => (list) => list.map((x) => (typeof x === 'string' ? { level, text: x } : { ...x, level }));
  const levels = [
    { level: 'macro', title: 'National', points: at('macro')(macroBrief.talkingPoints), gaps: macroBrief.gaps, notes: [] },
    { level: 'metro', title: submarketBrief.metro.label, points: [...at('metro')(pack.points), ...local.filter((p) => p.level === 'metro')], gaps: [...pack.gaps, ...(own === 'metro' ? submarketBrief.gaps : [])], notes: pack.notes },
    { level: 'submarket', title: submarketBrief.submarket ? submarketBrief.place : null, points: local.filter((p) => p.level === 'submarket'), gaps: own === 'submarket' ? submarketBrief.gaps : [], notes: submarketBrief.submarket ? [] : ['No submarket was named; the metro figures stand in.'] },
  ];
  const talkingPoints = levels.flatMap((l) => l.points);
  const version = methods ? methodVersion({ methods, element: 'market_brief', key: key ?? `view|${sector}|${submarketBrief.metro.cbsa}|${submarketBrief.submarket ?? ''}|${asOfDate}` }) : macroBrief.method?.version ?? null;
  return {
    track: 'market_view', asOfDate, sector, metro: submarketBrief.metro, submarket: submarketBrief.submarket, place: submarketBrief.place,
    levels, talkingPoints,
    outreachSafe: talkingPoints.filter((p) => p.use === 'outreach_safe'),
    gaps: levels.flatMap((l) => at(l.level)(l.gaps)),
    caveats: [macroBrief.caveat, submarketBrief.caveat],
    ...(version ? { method: { element: 'market_brief', version } } : {}),
  };
}

// Plain text. `use: 'outreach_safe'` prints only what may go in a message (the engagement plan); the default prints everything (the
// underwriting packet), each line marked.
export function renderMarketView(view, { use = null } = {}) {
  const lines = [`Market view — ${view.sector}, ${view.place}${view.submarket ? ` (${view.metro.label})` : ''} — as of ${view.asOfDate}${use === 'outreach_safe' ? ' — message-safe points only' : ''}`];
  for (const l of view.levels) {
    const points = l.points.filter((p) => !use || p.use === use);
    lines.push('', `${l.level === 'macro' ? 'National' : l.level === 'metro' ? `Metro: ${l.title}` : `Submarket: ${l.title ?? 'none named'}`}`);
    lines.push(...(points.length ? pointLines(points) : ['  nothing current to say at this level']));
    if (!use) lines.push(...l.notes.map((n) => `  (${n})`));
  }
  if (view.gaps.length) lines.push('', 'To fill in:', ...view.gaps.map((g) => `  - [${g.level}] ${g.text}`));
  lines.push('', ...view.caveats);
  return lines.join('\n');
}
