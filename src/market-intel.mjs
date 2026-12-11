// Track 1 Sourcing — Submarket Market Intel (docs/engagement-pipeline.md).
// What is on the market right now in a submarket, so a first touch carries a real number:
//   1. Listing comps a principal looked up while signed in to Crexi / LoopNet / a broker's OM, imported by hand (JSON or a CSV export).
//   2. A submarket brief: asking basis, cap rate, days on market and price cuts, plus the published benchmarks already stored
//      by src/opportunities-market.mjs, turned into talking points.
//
// Nothing here fetches a listing site. Crexi's and CoStar/LoopNet's terms bar scraping and automated collection, so a person
// looks, exports or types, and names themselves on the import. Pure code: no network, no LLM. The store lives in the private
// data folder; only aggregates (never a single listing) are marked safe for an outbound message.
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { readJson, writeJson } from './store.mjs';
import { SECTORS, resolveMetro } from './sourcing.mjs';
import { parseCsvRows } from './csv.mjs';

export const LISTINGS_REL = 'market-evidence/listings.json';
export const BENCHMARKS_REL = 'market-evidence/benchmarks.json';
export const LISTING_SOURCES = Object.freeze(['crexi', 'loopnet', 'broker_om', 'auction', 'other']);
export const LISTING_STATUSES = Object.freeze(['active', 'under_contract', 'sold', 'withdrawn']);
export const LISTING_FRESH_DAYS = 60;      // [CONFIRM] an ask older than this is not "what is on the market now"
export const BENCHMARK_STALE_DAYS = 365;   // matches src/opportunities-market.mjs STALE_DAYS
export const MIN_COMPS_TO_SPEAK = 3;       // fewer than this and a "median" would describe one or two identifiable listings
const MAX_IMPORT_ROWS = 2000;
const MAX_CAP_RATE = 0.3;

export const SIZE_UNITS = Object.freeze({ hospitality: 'key', multifamily: 'unit', retail: 'sq ft' });
export const SECTOR_NOUNS = Object.freeze({ hospitality: 'hotel', multifamily: 'multifamily', retail: 'retail' });
// [CONFIRM] Sanity bounds on asking price per key / unit / square foot. Outside them the size column is almost certainly the wrong one.
const PLAUSIBLE_PER_UNIT = Object.freeze({ hospitality: [10_000, 1_500_000], multifamily: [20_000, 1_500_000], retail: [20, 3_000] });
const ROUND_TO = Object.freeze({ hospitality: 5000, multifamily: 5000, retail: 5 });

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const isYmd = (x) => {
  if (typeof x !== 'string' || !YMD.test(x)) return false;
  const t = Date.parse(`${x}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === x;
};
const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
const isPlain = (x, max) => typeof x === 'string' && x.trim() === x && x.length > 0 && x.length <= max && !/[\u0000-\u001f\u007f]/.test(x);
const isHttps = (x) => { try { return new URL(x).protocol === 'https:' && x.length <= 500; } catch { return false; } };
// One listing, one link: tracking parameters, fragments, host case and a trailing slash do not make a second comp.
const canonicalUrl = (x) => { const u = new URL(x); return `https://${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, '')}`; };
const positive = (x) => typeof x === 'number' && Number.isFinite(x) && x > 0;
const sameText = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();

function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

// ---- 1. Listing comps: validate, parse, import -----------------------------------------------------------------------------------

// One listing as a principal saw it. Throws with the row's problem; never stores a property name or address (the URL is the reference).
export function normalizeListing(raw, { metros, now }) {
  const fail = (why) => { throw new Error(`Listing rejected: ${why}`); };
  if (!raw || typeof raw !== 'object') fail('not an object.');
  if (!SECTORS.includes(raw.sector)) fail(`sector must be one of ${SECTORS.join(', ')}.`);
  const metro = resolveMetro(metros, raw.metro);
  if (!metro) fail(`"${raw.metro}" is not one of the target metros.`);
  if (!LISTING_SOURCES.includes(raw.source)) fail(`source must be one of ${LISTING_SOURCES.join(', ')}.`);
  if (!isHttps(raw.url)) fail('url must be the https link to the listing.');
  if (!LISTING_STATUSES.includes(raw.status ?? 'active')) fail(`status must be one of ${LISTING_STATUSES.join(', ')}.`);
  if (!isYmd(raw.seenOn) || raw.seenOn > now) fail('seenOn must be the YYYY-MM-DD date a person looked at it, not in the future.');
  if (raw.submarket != null && !isPlain(raw.submarket, 120)) fail('submarket must be a short plain name.');
  if (raw.askingPrice != null && !positive(raw.askingPrice)) fail('askingPrice must be a positive number of dollars, or left out when unpriced.');
  if (raw.size != null && !positive(raw.size)) fail(`size must be a positive number of ${SIZE_UNITS[raw.sector]}s.`);
  if (raw.capRate != null && !(positive(raw.capRate) && raw.capRate <= MAX_CAP_RATE)) fail('capRate must be a share such as 0.075.');
  if (raw.daysOnMarket != null && !(Number.isInteger(raw.daysOnMarket) && raw.daysOnMarket >= 0)) fail('daysOnMarket must be a whole number.');
  if (raw.askingPrice != null && raw.size != null) {
    const [low, high] = PLAUSIBLE_PER_UNIT[raw.sector];
    const perUnit = raw.askingPrice / raw.size;
    if (perUnit < low || perUnit > high) fail(`$${Math.round(perUnit).toLocaleString('en-US')} a ${SIZE_UNITS[raw.sector]} is not plausible. Check that size is in ${SIZE_UNITS[raw.sector]}s.`);
  }
  const url = canonicalUrl(raw.url);
  const id = createHash('sha256').update(url).digest('hex').slice(0, 24);
  return {
    id, sector: raw.sector, metro: metro.cbsa, submarket: raw.submarket ?? null, source: raw.source, url,
    status: raw.status ?? 'active', seenOn: raw.seenOn,
    askingPrice: raw.askingPrice ?? null, size: raw.size ?? null, capRate: raw.capRate ?? null,
    daysOnMarket: raw.daysOnMarket ?? null, priceReduced: raw.priceReduced === true,
  };
}

const CSV_HEADERS = Object.freeze({
  url: ['url', 'link', 'listing url', 'listing link', 'property url'],
  askingPrice: ['asking price', 'price', 'list price', 'sale price'],
  capRate: ['cap rate', 'cap', 'cap rate %'],
  daysOnMarket: ['days on market', 'dom', 'days listed'],
  submarket: ['submarket', 'sub market', 'neighborhood'],
  status: ['status', 'listing status'],
  sector: ['sector', 'property type', 'asset type', 'type'],
  metro: ['metro', 'market', 'msa', 'city'],
  priceReduced: ['price reduced', 'reduced', 'price cut'],
});
// The size column depends on the sector: a multifamily sheet with both "Sq Ft" and "Units" must read Units.
const SIZE_HEADERS = Object.freeze({
  hospitality: ['keys', 'rooms', 'number of rooms', 'units', 'size'],
  multifamily: ['units', 'number of units', 'unit count', 'size'],
  retail: ['sq ft', 'sqft', 'square feet', 'square footage', 'building size', 'gla', 'size'],
});
const SECTOR_WORDS = Object.freeze({ hospitality: /hotel|motel|hospitality|lodging/i, multifamily: /multi-?family|apartment/i, retail: /retail|shopping|strip/i });
const STATUS_WORDS = Object.freeze({ under_contract: /contract|pending|escrow/i, sold: /sold|closed/i, withdrawn: /withdrawn|off[- ]market|expired/i });
const headerKey = (h) => String(h ?? '').toLowerCase().replace(/[^a-z0-9%]+/g, ' ').trim();
const numberOf = (text) => {
  const n = Number(String(text ?? '').replace(/[$,%\s]/g, ''));
  return String(text ?? '').trim() !== '' && Number.isFinite(n) ? n : null;
};

// A CSV export (or a hand-typed sheet) into listing records. Columns it cannot read are left out; `defaults` fills what the sheet lacks.
export function parseListingsCsv(csvText, defaults = {}) {
  const rows = parseCsvRows(csvText).filter((r) => r.some((c) => String(c).trim()));
  if (rows.length < 2) return [];
  const headers = rows[0].map(headerKey);
  const at = (row, aliases) => { const i = aliases.map((a) => headers.indexOf(a)).find((x) => x >= 0); return i === undefined ? '' : String(row[i] ?? '').trim(); };
  const cell = (row, name) => at(row, CSV_HEADERS[name]);
  return rows.slice(1).map((row) => {
    const sectorText = cell(row, 'sector');
    const statusText = cell(row, 'status');
    // A property type the sheet names but we do not buy stays as written, so the import refuses the row instead of relabelling it.
    const sector = sectorText ? SECTORS.find((s) => SECTOR_WORDS[s].test(sectorText)) ?? sectorText : defaults.sector;
    const capText = cell(row, 'capRate');
    const cap = numberOf(capText);
    const days = numberOf(cell(row, 'daysOnMarket'));
    return {
      ...defaults,
      sector,
      metro: cell(row, 'metro') || defaults.metro,
      submarket: cell(row, 'submarket') || defaults.submarket || null,
      url: cell(row, 'url'),
      status: LISTING_STATUSES.find((s) => STATUS_WORDS[s]?.test(statusText)) ?? 'active',
      askingPrice: numberOf(cell(row, 'askingPrice')),
      size: numberOf(at(row, SIZE_HEADERS[sector] ?? [])),
      capRate: cap == null ? null : capText.includes('%') || cap > 1 ? Math.round(cap * 1e4) / 1e6 : cap,   // "7.5%", "7.5" and "0.075" all mean 7.5%
      daysOnMarket: days == null ? null : Math.round(days),
      priceReduced: /^(?:y|yes|true|1)$/i.test(cell(row, 'priceReduced')),
    };
  });
}

// Validates every row first, then merges into the private store. A listing seen again replaces its earlier sighting.
export function importListingComps({ dir, records, by, metros, now = new Date().toISOString().slice(0, 10) }) {
  if (!isPlain(by, 120)) throw new Error('--by NAME is required: the principal who looked these listings up.');
  if (!isYmd(now)) throw new Error('now must be YYYY-MM-DD.');
  if (!Array.isArray(records) || !records.length || records.length > MAX_IMPORT_ROWS) {
    throw new Error(`Give between 1 and ${MAX_IMPORT_ROWS} listings.`);
  }
  const incoming = records.map((r, i) => {
    try { return normalizeListing(r, { metros, now }); } catch (err) { throw new Error(`Row ${i + 1}: ${err.message} Nothing was stored.`); }
  });
  const path = join(dir, LISTINGS_REL);
  const stored = readJson(path, null);
  if (stored !== null && (stored.schema !== 1 || !Array.isArray(stored.records))) throw new Error('The stored listings file is not in the expected shape. Nothing was stored.');
  const byId = new Map((stored?.records ?? []).map((r) => [r.id, r]));
  let added = 0;
  let updated = 0;
  for (const r of incoming) {
    const prior = byId.get(r.id);
    if (prior && prior.seenOn > r.seenOn) continue;
    if (prior) updated++; else added++;
    byId.set(r.id, { ...r, importedBy: by, importedOn: now });
  }
  writeJson(path, { schema: 1, records: [...byId.values()].sort((a, b) => a.id.localeCompare(b.id)) });
  return { added, updated, total: byId.size };
}

// ---- 2. Submarket brief ---------------------------------------------------------------------------------------------------------

const fmtUsd = (n) => `$${Math.round(n).toLocaleString('en-US')}`;
const fmtPct = (share, digits = 1) => `${(share * 100).toFixed(digits)}%`;
const roundTo = (n, step) => Math.round(n / step) * step;

function shareWords(share) {
  if (share >= 0.6) return 'most';
  if (share >= 0.42) return 'about half';
  if (share >= 0.28) return 'about a third';
  if (share >= 0.18) return 'about a quarter';
  return null;
}

function summarizeListings(listings, sector) {
  const priced = listings.filter((l) => l.askingPrice && l.size);
  const perUnit = priced.map((l) => l.askingPrice / l.size);
  const caps = listings.map((l) => l.capRate).filter((c) => c != null);
  const days = listings.map((l) => l.daysOnMarket).filter((d) => d != null);
  return {
    count: listings.length,
    unit: SIZE_UNITS[sector],
    pricedCount: perUnit.length,
    medianPerUnit: median(perUnit),
    lowPerUnit: perUnit.length ? Math.min(...perUnit) : null,
    highPerUnit: perUnit.length ? Math.max(...perUnit) : null,
    capRateCount: caps.length,
    medianCapRate: median(caps),
    daysCount: days.length,
    medianDaysOnMarket: median(days),
    priceReducedShare: listings.length ? listings.filter((l) => l.priceReduced).length / listings.length : null,
    pricedReducedShare: priced.length ? priced.filter((l) => l.priceReduced).length / priced.length : null,
    sources: [...new Set(listings.map((l) => l.source))].sort(),
    newestSeenOn: listings.map((l) => l.seenOn).sort().at(-1) ?? null,
  };
}

function latestBenchmarks({ stored, sector, cbsa, submarket, asOfDate }) {
  const inScope = (r) => r.scope?.kind === 'metro' || (submarket && r.scope?.kind === 'named-submarket' && sameText(r.scope.name, submarket));
  const latest = new Map();
  for (const r of stored?.records ?? []) {
    if (r.sector !== sector || r.metro !== cbsa || !inScope(r)) continue;
    const key = `${r.metric}|${r.scope.kind}`;
    if (!latest.has(key) || latest.get(key).period.end < r.period.end) latest.set(key, r);
  }
  return [...latest.values()].map((r) => ({
    metric: r.metric, unit: r.unit, value: r.value, scope: r.scope, periodEnd: r.period.end, publisher: r.source.publisher,
    status: daysBetween(r.period.end, asOfDate) > BENCHMARK_STALE_DAYS ? 'stale' : 'current',
  })).sort((a, b) => a.metric.localeCompare(b.metric) || a.scope.kind.localeCompare(b.scope.kind));
}

function benchmarkValue(b) {
  if (b.unit === 'share') return fmtPct(b.value);
  if (b.unit.startsWith('usd')) return fmtUsd(b.value);
  return b.value.toLocaleString('en-US');
}

// Aggregates only, rounded so no single listing can be read back out. `use: outreach_safe` may go in a message; `internal_only` is call prep.
function buildTalkingPoints({ asks, benchmarks, sector, place }) {
  const points = [];
  const roundedBasis = asks.pricedCount ? roundTo(asks.medianPerUnit, ROUND_TO[sector]) : 0;
  if (asks.pricedCount >= MIN_COMPS_TO_SPEAK && roundedBasis > 0) {
    const basis = fmtUsd(roundedBasis);
    const cut = shareWords(asks.pricedReducedShare);
    points.push({
      id: 'asking_basis', use: 'outreach_safe', comps: asks.pricedCount,
      text: `The ${asks.pricedCount} ${SECTOR_NOUNS[sector]} listings we track in ${place} are asking a median of about ${basis} a ${asks.unit}${cut ? `, and ${cut} have cut price` : ''}.`,
    });
  }
  if (asks.capRateCount >= MIN_COMPS_TO_SPEAK) {
    points.push({
      id: 'asking_cap_rate', use: 'internal_only', comps: asks.capRateCount,
      text: `Median asking cap rate across ${asks.capRateCount} ${place} ${SECTOR_NOUNS[sector]} listings is ${fmtPct(asks.medianCapRate)}. Asking, not closed.`,
    });
  }
  if (asks.daysCount >= MIN_COMPS_TO_SPEAK) {
    points.push({
      id: 'days_on_market', use: 'internal_only', comps: asks.daysCount,
      text: `Median time on market is ${Math.round(asks.medianDaysOnMarket)} days across the ${place} ${SECTOR_NOUNS[sector]} listings we track.`,
    });
  }
  for (const b of benchmarks.filter((x) => x.status === 'current')) {
    points.push({
      id: `benchmark_${b.metric}`, use: 'internal_only', comps: null,
      text: `${b.publisher} reports ${b.metric.replaceAll('_', ' ')} of ${benchmarkValue(b)} for the ${b.scope.kind === 'metro' ? 'metro' : b.scope.name} (period ending ${b.periodEnd}). Check the licence before quoting it outside the firm.`,
    });
  }
  return points;
}

// The same property on Crexi and on LoopNet is one comp: same price and same size, newest sighting kept.
function distinctComps(listings) {
  const seen = new Map();
  for (const l of [...listings].sort((a, b) => b.seenOn.localeCompare(a.seenOn))) {
    const key = l.askingPrice && l.size ? `${l.askingPrice}|${l.size}` : l.id;
    if (!seen.has(key)) seen.set(key, l);
  }
  return [...seen.values()];
}

export function buildSubmarketBrief({ dir, sector, metro, submarket = null, asOfDate, metros }) {
  if (!SECTORS.includes(sector)) throw new Error(`Unknown sector "${sector}". Use ${SECTORS.join(', ')}.`);
  if (!isYmd(asOfDate)) throw new Error('asOfDate must be YYYY-MM-DD.');
  const metroObj = resolveMetro(metros, metro);
  if (!metroObj) throw new Error(`Unknown metro "${metro}".`);
  const all = (dir ? readJson(join(dir, LISTINGS_REL), null)?.records ?? [] : [])
    .filter((l) => l.sector === sector && l.metro === metroObj.cbsa && (!submarket || sameText(l.submarket, submarket)));
  const place = submarket ? all[0]?.submarket ?? submarket : metroObj.label;   // the name as it was recorded, not as it was typed today
  const fresh = distinctComps(all.filter((l) => daysBetween(l.seenOn, asOfDate) <= LISTING_FRESH_DAYS));
  const asks = summarizeListings(fresh.filter((l) => l.status === 'active' || l.status === 'under_contract'), sector);
  const trades = summarizeListings(fresh.filter((l) => l.status === 'sold'), sector);
  const benchmarks = latestBenchmarks({ stored: dir ? readJson(join(dir, BENCHMARKS_REL), null) : null, sector, cbsa: metroObj.cbsa, submarket, asOfDate });

  const gaps = [];
  if (asks.pricedCount < MIN_COMPS_TO_SPEAK) {
    gaps.push(`Only ${asks.pricedCount} priced ${sector} listing(s) seen in ${place} in the last ${LISTING_FRESH_DAYS} days. Look up at least ${MIN_COMPS_TO_SPEAK} on Crexi or LoopNet and import them (outbound market listings-import) before quoting a basis.`);
  }
  if (all.length > fresh.length) gaps.push(`${all.length - fresh.length} stored listing(s) are older than ${LISTING_FRESH_DAYS} days and were left out. Look again to refresh them.`);
  if (!benchmarks.some((b) => b.status === 'current')) {
    gaps.push(`No current published benchmark for ${sector} in ${metroObj.label}. Read a brokerage or tourism report and import the figures (outbound opportunities market-import).`);
  }

  return {
    track: 'sourcing_market_intel',
    asOfDate, sector, submarket,
    metro: { cbsa: metroObj.cbsa, label: metroObj.label },
    place, asks, trades, benchmarks,
    talkingPoints: buildTalkingPoints({ asks, benchmarks, sector, place }),
    gaps,
    caveat: 'Asking prices on listings a principal looked up, not closed trades and not a full market survey. Aggregates only; never name a listing in outreach.',
  };
}

export function renderSubmarketBrief(brief) {
  const a = brief.asks;
  const lines = [
    `Submarket brief — ${brief.sector}, ${brief.place}${brief.submarket ? ` (${brief.metro.label})` : ''} — as of ${brief.asOfDate}`,
    '',
    `On the market (seen in the last ${LISTING_FRESH_DAYS} days): ${a.count} listing(s), ${a.pricedCount} priced${a.sources.length ? `, from ${a.sources.join(', ')}` : ''}`,
  ];
  if (a.pricedCount) lines.push(`  Asking basis per ${a.unit}: median ${fmtUsd(a.medianPerUnit)} (range ${fmtUsd(a.lowPerUnit)} to ${fmtUsd(a.highPerUnit)})`);
  if (a.capRateCount) lines.push(`  Asking cap rate: median ${fmtPct(a.medianCapRate)} across ${a.capRateCount}`);
  if (a.daysCount) lines.push(`  Days on market: median ${Math.round(a.medianDaysOnMarket)}`);
  if (a.count) lines.push(`  Price cuts: ${fmtPct(a.priceReducedShare, 0)} of listings`);
  if (brief.trades.pricedCount) lines.push(`Sold: ${brief.trades.pricedCount} priced, median ${fmtUsd(brief.trades.medianPerUnit)} per ${brief.trades.unit}`);
  lines.push('', 'Published benchmarks:');
  if (!brief.benchmarks.length) lines.push('  none stored');
  for (const b of brief.benchmarks) lines.push(`  ${b.metric}: ${benchmarkValue(b)} — ${b.publisher}, period ending ${b.periodEnd} (${b.status})`);
  lines.push('', 'Talking points:');
  if (!brief.talkingPoints.length) lines.push('  none yet: not enough comps to say anything honest');
  for (const p of brief.talkingPoints) lines.push(`  [${p.use === 'outreach_safe' ? 'OK in a message' : 'call prep only'}] ${p.text}`);
  if (brief.gaps.length) lines.push('', 'To fill in:', ...brief.gaps.map((g) => `  - ${g}`));
  lines.push('', brief.caveat);
  return lines.join('\n');
}
