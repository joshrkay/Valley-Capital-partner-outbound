// Sourcer Workbench — Market intel tab (src/market-intel.mjs, docs/engagement-pipeline.md).
// The submarket brief for a sector / metro / submarket, and a paste box for listing rows a principal looked up by hand.
// Nothing here fetches a listing site: the only way a listing arrives is a named principal pasting it.
import { join } from 'node:path';
import { readJson } from './store.mjs';
import { SECTORS } from './sourcing.mjs';
import {
  LISTINGS_REL, LISTING_SOURCES, LISTING_FRESH_DAYS, parseListingsCsv, normalizeListing, importListingComps, buildSubmarketBrief, renderSubmarketBrief,
} from './market-intel.mjs';
import { InputError, MAX_BODY_BYTES, MAX_PRINCIPAL_NAME_CHARS, NO_DATA_DIR, validateFields, requireDataDir, asInputError } from './workbench-input.mjs';
import { esc, field, txt, date, sel, opts, resultBox, notice } from './workbench-html.mjs';

export const MAX_LISTINGS_CSV_BYTES = 2 * 1024 * 1024;   // the same cap `outbound market listings-import` puts on its input file
// The pasted text travels inside a JSON string, where every quote and line break takes two bytes: at worst the body is twice the text.
export const MARKET_IMPORT_MAX_BODY_BYTES = 2 * MAX_LISTINGS_CSV_BYTES + MAX_BODY_BYTES;
const MAX_SUBMARKET_CHARS = 120;                          // src/market-intel.mjs normalizeListing
const MAX_ROW_ERRORS_SHOWN = 100;
const NOTHING_FETCHED = 'Nothing on this tab is fetched from Crexi, LoopNet, CoStar or any other listing site. A principal looks the listings up while signed in to their own account, pastes the rows here, and puts their name on the import.';

// ---- State (read-only) ------------------------------------------------------------------------------------------------------------

export function buildMarketIntelState({ dir = null } = {}) {
  const base = { available: false, reason: NO_DATA_DIR, listingCount: 0, newestSeenOn: null, submarkets: [] };
  if (!dir) return base;
  try {
    const stored = readJson(join(dir, LISTINGS_REL), null);
    if (stored !== null && !Array.isArray(stored?.records)) throw new Error('it is not in the expected shape');
    const records = stored?.records ?? [];
    const submarkets = [...new Set(records.map((r) => r?.submarket).filter((s) => typeof s === 'string' && s))].sort((a, b) => a.localeCompare(b));
    const newestSeenOn = records.map((r) => r?.seenOn).filter((d) => typeof d === 'string').sort().at(-1) ?? null;
    return { available: true, reason: null, listingCount: records.length, newestSeenOn, submarkets };
  } catch (err) {
    return { ...base, reason: `The stored listings (${LISTINGS_REL}) could not be read: ${err.message}.` };
  }
}

// ---- The brief, as blocks the page lays out (figures are the module's; this only formats them) ----------------------------------------

const fmtUsd = (n) => (typeof n === 'number' && Number.isFinite(n) ? `$${Math.round(n).toLocaleString('en-US')}` : '—');
const fmtPct = (share, digits = 1) => (typeof share === 'number' && Number.isFinite(share) ? `${(share * 100).toFixed(digits)}%` : '—');
const USE_LABEL = Object.freeze({ outreach_safe: ['OUTREACH-SAFE', 'good'], internal_only: ['INTERNAL ONLY', 'hot'] });

export function briefBlocks(brief) {
  const a = brief.asks;
  const figures = [
    ['Listings tracked', String(a.count), a.sources.length ? `from ${a.sources.join(', ')}` : 'none seen'],
    [`Asking basis per ${a.unit}`, a.pricedCount ? `median ${fmtUsd(a.medianPerUnit)} (range ${fmtUsd(a.lowPerUnit)} to ${fmtUsd(a.highPerUnit)})` : '—', `${a.pricedCount} priced listing(s)`],
    ['Asking cap rate', a.capRateCount ? `median ${fmtPct(a.medianCapRate)}` : '—', `${a.capRateCount} listing(s) with a cap rate`],
    ['Days on market', a.daysCount ? `median ${Math.round(a.medianDaysOnMarket)}` : '—', `${a.daysCount} listing(s) with a count`],
    ['Price-cut share', a.count ? fmtPct(a.priceReducedShare, 0) : '—', `${a.count} listing(s)`],
    ...(brief.trades.pricedCount ? [[`Sold, per ${brief.trades.unit}`, `median ${fmtUsd(brief.trades.medianPerUnit)}`, `${brief.trades.pricedCount} priced sale(s)`]] : []),
  ];
  const benchmarkValue = (b) => (b.unit === 'share' ? fmtPct(b.value) : String(b.unit).startsWith('usd') ? fmtUsd(b.value) : Number(b.value).toLocaleString('en-US'));
  return [
    { heading: `On the market now in ${brief.place} (seen in the last ${LISTING_FRESH_DAYS} days)`, table: { headers: ['Measure', 'Value', 'Based on'], rows: figures } },
    brief.benchmarks.length
      ? { heading: 'Published benchmarks', table: { headers: ['Metric', 'Value', 'Publisher', 'Period ending', 'Status'], rows: brief.benchmarks.map((b) => [b.metric, benchmarkValue(b), b.publisher, b.periodEnd, b.status]) } }
      : { heading: 'Published benchmarks', note: 'None stored for this sector and metro.' },
    brief.talkingPoints.length
      ? { heading: 'Talking points', note: 'OUTREACH-SAFE may go in a message. INTERNAL ONLY is call prep: never put it in outreach.', items: brief.talkingPoints.map((p) => ({ badge: USE_LABEL[p.use]?.[0] ?? 'INTERNAL ONLY', tone: USE_LABEL[p.use]?.[1] ?? 'hot', text: p.text })) }
      : { heading: 'Talking points', note: 'None yet: not enough comps to say anything honest.' },
    ...(brief.gaps.length ? [{ heading: 'Gaps to fill', items: brief.gaps.map((g) => ({ text: g })) }] : []),
    { heading: 'Caveat', note: brief.caveat },
  ];
}

// ---- API handlers ------------------------------------------------------------------------------------------------------------------

const BRIEF_SPEC = Object.freeze({
  sector: { type: 'enum', values: SECTORS, required: true },
  metro: { type: 'string', required: true },
  submarket: { type: 'string', max: MAX_SUBMARKET_CHARS },
});
const IMPORT_SPEC = Object.freeze({
  csv: { type: 'text', required: true, max: MAX_LISTINGS_CSV_BYTES },
  by: { type: 'string', required: true, max: MAX_PRINCIPAL_NAME_CHARS },
  source: { type: 'enum', values: LISTING_SOURCES, required: true },   // a pasted sheet has no column for it
  sector: { type: 'enum', values: SECTORS },
  metro: { type: 'string' },
  submarket: { type: 'string', max: MAX_SUBMARKET_CHARS },
  seenOn: { type: 'date' },
});

function rowProblems(rows, { metros, today }) {
  return rows.flatMap((row, i) => {
    try {
      asInputError(() => normalizeListing(row, { metros, now: today }));
      return [];
    } catch (err) {
      if (!(err instanceof InputError)) throw err;
      return [{ row: i + 1, message: err.message }];
    }
  });
}

export function createMarketHandlers({ dir = null, asOfDate, metros, now = () => new Date() }) {
  return {
    marketBrief(body) {
      const input = validateFields(BRIEF_SPEC, body);
      const brief = asInputError(() => buildSubmarketBrief({ dir: requireDataDir(dir), sector: input.sector, metro: input.metro, submarket: input.submarket ?? null, asOfDate, metros }));
      const speakable = brief.talkingPoints.some((p) => p.use === 'outreach_safe');
      return { result: brief, headline: speakable ? 'HAS AN OUTREACH-SAFE LINE' : 'NO OUTREACH-SAFE LINE YET', tone: speakable ? 'good' : 'neutral', text: renderSubmarketBrief(brief), blocks: briefBlocks(brief) };
    },
    // Writes market-evidence/listings.json in the data folder, all rows or none, under the principal's name.
    marketImport(body) {
      const input = validateFields(IMPORT_SPEC, body);
      requireDataDir(dir);
      if (Buffer.byteLength(input.csv, 'utf8') > MAX_LISTINGS_CSV_BYTES) throw new InputError('The pasted listings are larger than 2 MiB. Import them in smaller batches.');
      const today = now().toISOString().slice(0, 10);
      const { csv, by, seenOn = today, ...defaults } = input;
      const rows = asInputError(() => parseListingsCsv(csv, defaults)).map((r) => ({ ...r, seenOn }));
      if (!rows.length) throw new InputError('No listing rows were found. Paste the header row and at least one listing row beneath it.');
      const rowErrors = rowProblems(rows, { metros, today });
      if (rowErrors.length) {
        const shown = rowErrors.slice(0, MAX_ROW_ERRORS_SHOWN);
        throw new InputError(`${rowErrors.length} of ${rows.length} listing row(s) were refused. Nothing was stored.`, {
          rowErrors,
          blocks: [{
            heading: 'Rows to fix (row 1 is the first listing under the header)',
            ...(rowErrors.length > shown.length ? { note: `Showing the first ${shown.length} of ${rowErrors.length}.` } : {}),
            table: { headers: ['Row', 'Problem'], rows: shown.map((e) => [String(e.row), e.message]) },
          }],
        });
      }
      const summary = asInputError(() => importListingComps({ dir, records: rows, by, metros, now: today }));
      const result = { status: 'STORED', ...summary, rows: rows.length, by, seenOn };
      return { result, headline: 'STORED', text: `Stored ${rows.length} row(s): ${summary.added} new, ${summary.updated} seen again and updated. ${summary.total} listing(s) now on file.\nImported by ${by}, seen on ${seenOn}. Reload the page to refresh the submarket list.` };
    },
  };
}

// ---- Panel -------------------------------------------------------------------------------------------------------------------------

export function panelMarket(state) {
  const m = state.marketIntel;
  const intro = notice(NOTHING_FETCHED);
  if (!m?.available) return `${intro}<p class="empty">${esc(m?.reason ?? NO_DATA_DIR)}</p>`;
  const metros = state.metros.map((x) => x.label);
  const onFile = m.listingCount ? `${m.listingCount} listing(s) on file, newest seen ${m.newestSeenOn ?? 'unknown'}.` : 'No listings on file yet. Import some below before asking for a brief.';
  return `${intro}
    <h3>Submarket brief</h3><p class="muted">${esc(onFile)}</p>
    <form class="grid" data-api="/api/market-brief" data-out="market-brief-out">
      ${field('Sector', sel('sector', state.sectors, 'hospitality'))}${field('Metro', sel('metro', metros, metros[0]))}
      ${field('Submarket (optional)', `<input name="submarket" type="text" maxlength="${MAX_SUBMARKET_CHARS}" list="market-submarkets" placeholder="whole metro">`)}
      <datalist id="market-submarkets">${opts(m.submarkets)}</datalist>
      <div class="actions"><button type="submit">Build the brief</button></div></form>${resultBox('market-brief-out')}
    <h3>Import listings you looked up by hand</h3>
    <p class="muted">Paste the rows with their header row (a spreadsheet export or typed CSV, up to 2 MiB). Columns read: Listing URL, Property Type, Asking Price, Keys / Units / Sq Ft, Cap Rate, Days on Market, Price Reduced, Status, Submarket, Metro. Property names and addresses are never stored. Every row is checked first; one bad row and nothing is stored.</p>
    <form class="grid" data-api="/api/market-import" data-out="market-import-out">
      ${field('Your name (the principal who looked)', txt('by', '', { required: true, max: MAX_PRINCIPAL_NAME_CHARS }))}
      ${field('Where you looked', sel('source', LISTING_SOURCES, null, '(choose)'))}
      ${field('Sector, if the sheet has no type column', sel('sector', state.sectors, null, '(from the sheet)'))}
      ${field('Metro, if the sheet has no metro column', sel('metro', metros, null, '(from the sheet)'))}
      ${field('Submarket, if the sheet has none', `<input name="submarket" type="text" maxlength="${MAX_SUBMARKET_CHARS}">`)}
      ${field('Date you looked (default: today)', date('seenOn'))}
      <label class="wide"><span>Listing rows (CSV text)</span><textarea name="csv" rows="8" required spellcheck="false"></textarea></label>
      <div class="actions"><button type="submit">Import listings into the data folder</button></div></form>${resultBox('market-import-out')}`;
}
