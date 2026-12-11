// The data-room reader (docs/data-room.md): a seller's documents in, a cited underwriting packet out.
//   register   src/dataroom-register.mjs   what was received (hash, path, who, when); the file itself is never copied
//   read       src/dataroom-parse.mjs, src/dataroom-rentroll.mjs   CSV / TSV / text exports, read and added up by code
//   extract    src/dataroom-extract.mjs    PDFs through a model; every figure unconfirmed until a principal confirms it
//   packet     this file                   the Sourcing Handoff Packet evaluatePacket accepts (src/analysis.mjs), where every number
//                                          has a citation, plus what is still missing and where two documents disagree
// buildPacket reads and writes nothing under `dir` but the register and the extracted figures; it re-reads every source file by hash.
// It never sets sourcingSignoff: that is a principal's act, so everything it produces is provisional to the analysis engine.
import { REPO } from './paths.mjs';
import { parseCsvRows } from './csv.mjs';
import { loadAnalysisPlaybooks } from './analysis.mjs';
import { ingestLoanTapeCsv } from './sourcing-sync.mjs';
import { methodVersion } from './improve.mjs';
import { validYmd } from './dataroom-register.mjs';
import { loadRegister, loadDocument } from './dataroom-register.mjs';
import { loadFigures, crossCheckFigures } from './dataroom-extract.mjs';
import { readTable, analyzeT12, renderT12Mapping, quoteOf, flag, TEXT_FORMATS } from './dataroom-parse.mjs';
import { analyzeRentRoll, analyzeHotelStats } from './dataroom-rentroll.mjs';

export * from './dataroom-register.mjs';
export * from './dataroom-extract.mjs';
export { readTable, parseAmount, parseRatio, parseDate, monthLabel, parseT12, analyzeT12, classifyT12Line, renderT12Mapping, T12_LINE_MAP, SUM_TOLERANCE_USD } from './dataroom-parse.mjs';
export { parseRentRoll, analyzeRentRoll, parseHotelStats, analyzeHotelStats, REVPAR_TOLERANCE_USD, REVPAR_TOLERANCE_PCT } from './dataroom-rentroll.mjs';

export const METHOD_ELEMENT = 'dataroom';
// [CONFIRM] When two documents state the same field, how far apart the values may be and still count as agreeing.
export const MONEY_AGREEMENT_PCT = 0.005;
export const RATIO_AGREEMENT = 0.005;
const RATIO_FIELDS = new Set(['occupancy', 'loan_rate', 'appraisal_cap_rate']);
const COUNT_FIELDS = new Set(['property_size', 'year_built']);
// When several confirmed documents agree on a field, the one cited first.
const PRIMARY_KINDS = Object.freeze({ noi_t12: ['t12'], egi_t12: ['t12'], opex_t12: ['t12'], occupancy: ['rent_roll', 'str_report', 't12'], property_size: ['rent_roll', 'loan_tape'], in_place_rents: ['rent_roll'] });
const DEFAULT_KIND_ORDER = ['loan_tape', 'note', 't12', 'rent_roll', 'str_report', 'appraisal', 'pca', 'other'];

// What a seller is asked for. Wording a principal can send as it stands.
const DOCUMENT_REQUESTS = Object.freeze({
  common: [
    { id: 'loan', kinds: ['loan_tape', 'note'], priority: 'P0', request: 'Current payoff statement or loan ledger: unpaid principal, accrued and default interest, advances, escrows and fees, with the note rate, maturity date and lien position.' },
    { id: 't12', kinds: ['t12'], priority: 'P0', request: 'Trailing 12-month operating statement, month by month, as a spreadsheet export.' },
    { id: 'appraisal', kinds: ['appraisal'], priority: 'P1', request: 'Most recent appraisal or broker opinion of value, with its valuation date.' },
    { id: 'pca', kinds: ['pca'], priority: 'P1', request: 'Property condition assessment, or the latest schedule of capital needs and deferred maintenance.' },
  ],
  hospitality: [{ id: 'str', kinds: ['str_report'], priority: 'P0', request: 'STR report: trailing 12 to 24 months of occupancy, ADR and RevPAR for the hotel and its competitive set.' }],
  multifamily: [{ id: 'rent_roll', kinds: ['rent_roll'], priority: 'P0', request: 'Current unit-by-unit rent roll: in-place rent, market rent, lease dates, and vacant or down units.' }],
  retail: [{ id: 'rent_roll', kinds: ['rent_roll'], priority: 'P0', request: 'Current rent roll: tenant, suite, square feet, base rent (stating monthly or annual), lease start and expiry, and renewal options.' }],
});
const FIELD_REQUESTS = Object.freeze({
  loan_balance: 'Current unpaid principal balance.', total_owed_payoff: 'Total payoff owed, itemised (principal, interest, default interest, advances, fees).',
  loan_rate: 'Note rate, and the default rate if one is being charged.', lien_position: 'Confirmation of lien position.',
  property_size: 'Number of units, rooms or rentable square feet.', noi_t12: 'Trailing 12-month net operating income (the monthly operating statement).',
  occupancy: 'Current occupancy.', year_built: 'Year built, and year last renovated.',
  hotel_str_occupancy_adr_revpar: 'STR occupancy, ADR and RevPAR against the competitive set.', pip_estimate: 'Franchise property improvement plan and its estimated cost.',
  in_place_rents: 'In-place rents by unit (the rent roll).', deferred_capex: 'Estimate of deferred maintenance and capital needs.',
  lease_rollover_schedule: 'Lease expiry schedule by tenant.', tenant_sales_co_tenancy: 'Tenant sales reports, and any co-tenancy or go-dark clauses in the anchor leases.',
});

// The document that normally carries a field: when that document is itself being requested, the field is not asked for twice.
const FIELD_SUPPLIED_BY = Object.freeze({ loan_balance: ['loan'], total_owed_payoff: ['loan'], loan_rate: ['loan'], lien_position: ['loan'], noi_t12: ['t12'], occupancy: ['rent_roll', 'str'], in_place_rents: ['rent_roll'], lease_rollover_schedule: ['rent_roll'], hotel_str_occupancy_adr_revpar: ['str'], deferred_capex: ['pca'] });

// ---- 1. One document -> candidate figures ---------------------------------------------------------------------------------------------
const candidate = (doc, asOf, field, value, locator, quote, extra = {}) => ({ field, value, docId: doc.id, kind: doc.kind, locator, quote, confirmed: true, basis: 'code_read', asOf, withheld: null, ...extra });
const span = (rows) => (rows.length ? `rows ${Math.min(...rows)}-${Math.max(...rows)}` : 'no rows');

function fromT12(doc, rows, ctx) {
  const t12 = analyzeT12(rows);
  const asOf = ctx.asOf(doc, t12.periodEnd);
  const withheld = t12.usable ? null : 'the statement has a blocking flag';
  const where = `${span(t12.lines.map((l) => l.row))}, ${t12.months[0].label} to ${t12.months.at(-1).label} (added up in code)`;
  const noiLine = t12.lines.find((l) => l.category === 'subtotal_noi');
  const t = t12.totals;
  const formula = `EGI ${t.egi} less operating expenses ${t.opex}`;
  const candidates = [
    candidate(doc, asOf, 'noi_t12', t.noi, where, noiLine ? `${noiLine.quote} [seller's line; used: ${formula}]` : `[${formula}]`, { withheld }),
    candidate(doc, asOf, 'egi_t12', t.egi, where, `[revenue ${t.revenue} less vacancy, concessions and bad debt ${t.deductions}]`, { withheld }),
    candidate(doc, asOf, 'opex_t12', t.opex, where, '[sum of the operating expense lines]', { withheld }),
  ];
  const hotel = ctx.sector === 'hospitality' ? analyzeHotelStats(rows) : null;
  const extra = hotel ? fromHotel(doc, hotel, ctx, false) : { candidates: [], flags: [] };
  return {
    candidates: [...candidates, ...extra.candidates], flags: [...t12.flags, ...extra.flags],
    summary: `T-12: EGI ${t.egi}, operating expenses ${t.opex}, NOI ${t.noi}${t12.usable ? '' : ' (NOT USABLE)'}`,
    t12: { lines: t12.lines.map(({ row, label, category, classifiedBy, total }) => ({ row, label, category, classifiedBy, total })), totals: t, usable: t12.usable },
  };
}

function fromHotel(doc, hotel, ctx, isStrReport) {
  const asOf = ctx.asOf(doc, hotel.periodEnd);
  const where = `header row ${hotel.headerRow}, ${hotel.months.length} months (${hotel.t12?.method ?? 'no 12-month figure'})`;
  const quote = hotel.metricRows.find((r) => r.name === 'occupancy')?.quote ?? `[${hotel.months.length} monthly rows]`;
  const candidates = [];
  if (hotel.t12) {
    const { occupancy, adr, revpar, method } = hotel.t12;
    candidates.push(candidate(doc, asOf, 'occupancy', occupancy, where, quote), candidate(doc, asOf, 'adr_t12', adr, where, quote), candidate(doc, asOf, 'revpar_t12', revpar, where, quote));
    if (isStrReport) candidates.push(candidate(doc, asOf, 'hotel_str_occupancy_adr_revpar', { occupancy, adr, revpar, method }, where, quote));
  }
  if (hotel.rooms !== null) candidates.push(candidate(doc, asOf, 'property_size', hotel.rooms, where, hotel.metricRows.find((r) => r.name === 'rooms')?.quote ?? quote));
  return { candidates, flags: hotel.flags, summary: hotel.t12 ? `Hotel statistics: occupancy ${hotel.t12.occupancy}, ADR ${hotel.t12.adr}, RevPAR ${hotel.t12.revpar}, rooms ${hotel.rooms ?? 'not stated'}` : 'Hotel statistics: no usable 12-month figure' };
}

function fromRentRoll(doc, rows, ctx) {
  if (ctx.sector === 'hospitality') return { candidates: [], flags: [flag('not_read', 'info', 'A rent roll is not read for a hotel.')], summary: 'Not read (hotel).' };
  const rr = analyzeRentRoll(rows, { sector: ctx.sector, asOfDate: ctx.asOfDate });
  const asOf = ctx.asOf(doc, null);
  const s = rr.summary;
  const where = `${span(rr.units.map((u) => u.row))} (${rr.units.length} ${ctx.sector === 'retail' ? 'suites' : 'units'}, added up in code)`;
  const quote = `[header row ${rr.headerRow}: ${rr.columns.join(', ')}]`;
  const withheld = rr.usable ? null : 'the rent roll has a blocking flag';
  const add = (field, value, extra = {}) => (value === null || value === undefined ? [] : [candidate(doc, asOf, field, value, where, quote, extra)]);
  const candidates = ctx.sector === 'multifamily'
    ? [...add('property_size', s.units || null), ...add('occupancy', s.occupancy), ...add('in_place_rents', s.avgInPlaceRent)]
    : [...add('property_size', s.totalSqft), ...add('occupancy', s.occupancy), ...add('base_rent_annual', s.annualBaseRent),
      ...add('lease_rollover_schedule', { waltYearsByRent: s.waltYearsByRent, waltYearsBySqft: s.waltYearsBySqft, rollover: s.rollover, largestTenantShareOfRent: s.largestTenant?.shareOfRent ?? null, largestTenantShareOfSqft: s.largestTenant?.shareOfSqft ?? null }, { withheld })];
  const summary = ctx.sector === 'multifamily'
    ? `Rent roll: ${s.units} units, ${s.occupiedUnits} occupied (${s.occupancy}), average in-place rent ${s.avgInPlaceRent}`
    : `Rent roll: ${s.suites} suites, ${s.totalSqft ?? 'n/a'} sf, occupancy ${s.occupancy ?? 'n/a'}, base rent ${s.annualBaseRent ?? 'n/a'}, WALT ${s.waltYearsByRent ?? s.waltYearsBySqft ?? 'n/a'} yrs, largest tenant ${s.largestTenant?.tenant ?? 'n/a'} (${s.largestTenant?.shareOfRent ?? s.largestTenant?.shareOfSqft ?? 'n/a'})`;
  return { candidates, flags: rr.flags, summary };
}

// The tape reader already exists (src/sourcing-sync.mjs). Its facts are re-cited to this document and row.
function fromLoanTape(doc, text, ctx) {
  if (doc.format !== 'csv') return { candidates: [], flags: [flag('not_read', 'block', 'A loan tape is read as CSV. Export it as .csv and register that.')], summary: 'Not read (not CSV).' };
  const asOf = ctx.asOf(doc, null);
  const tape = ingestLoanTapeCsv({ csvText: text, defaultMetro: ctx.reg.metro, defaultSector: ctx.sector, defaultHolderKind: ctx.reg.holderKind, sourceName: doc.id, asOfDate: asOf });
  const flags = tape.warnings.map((w) => flag('tape_warning', 'warn', w));
  const index = tape.leads.length === 1 ? 0 : tape.leads.findIndex((l) => l.id === ctx.reg.assetId);
  if (index < 0) return { candidates: [], flags: [...flags, flag('tape_row_not_found', 'block', `The tape has ${tape.leads.length} loans and none has the id "${ctx.reg.assetId}". Open the room with the tape's loan id as the asset id.`)], summary: `Loan tape: ${tape.leads.length} rows, none matched.` };
  const { handoffPacket } = tape.packets[index];
  if (handoffPacket.sector !== ctx.sector) flags.push(flag('tape_sector_differs', 'warn', `The tape calls this loan "${handoffPacket.sector}"; the room was opened as ${ctx.sector}.`));
  const csvRows = parseCsvRows(text);
  const candidates = Object.entries(handoffPacket.facts).map(([field, f]) => {
    const row = Number(/#row(\d+)$/.exec(f.evidenceRef)?.[1]);
    return candidate(doc, asOf, field, f.value, `row ${row}`, quoteOf(csvRows[row - 1] ?? []));
  });
  return { candidates, flags, summary: `Loan tape: ${candidates.length} fields read from 1 of ${tape.leads.length} rows.`, ownership: handoffPacket.ownership ?? null };
}

function fromModelFigures(doc, ctx) {
  const figures = ctx.figures.filter((f) => f.docId === doc.id);
  if (!figures.length) return { candidates: [], flags: [], summary: 'PDF: not yet extracted.', status: 'awaiting_extraction' };
  const fits = figures.filter((f) => !f.sector || f.sector === ctx.sector);
  const candidates = fits.map((f) => candidate(doc, f.asOf ?? ctx.asOf(doc, null), f.fact, f.value, `page ${f.page}`, f.quote, {
    confirmed: f.confirmed, basis: 'model_extracted', figureId: f.id, period: f.period,
    withheld: f.quoteCheck === 'value_not_in_quote' ? 'the quote does not show this number' : null,
  }));
  return { candidates, flags: crossCheckFigures(figures), summary: `PDF: ${figures.length} figures extracted, ${figures.filter((f) => f.confirmed).length} confirmed.`, status: 'extracted' };
}

function readOne(doc, bytes, ctx) {
  if (doc.format === 'pdf') return fromModelFigures(doc, ctx);
  const text = bytes.toString('utf8');
  if (doc.kind === 'loan_tape') return fromLoanTape(doc, text, ctx);
  if (!TEXT_FORMATS.includes(doc.format) || !['t12', 'rent_roll', 'str_report'].includes(doc.kind)) return { candidates: [], flags: [], summary: 'Registered for the record; there is no reader for this kind as text.', status: 'not_read' };
  const rows = readTable(text, doc.format);
  if (doc.kind === 't12') return fromT12(doc, rows, ctx);
  if (doc.kind === 'rent_roll') return fromRentRoll(doc, rows, ctx);
  const hotel = analyzeHotelStats(rows);
  if (!hotel) throw new Error('No occupancy, ADR or RevPAR rows were found.');
  return fromHotel(doc, hotel, ctx, true);
}

// ---- 2. Candidates -> facts, conflicts, exclusions ----------------------------------------------------------------------------------
function agree(field, a, b) {
  if (typeof a !== 'number' || typeof b !== 'number') return JSON.stringify(a).toLowerCase() === JSON.stringify(b).toLowerCase();
  if (COUNT_FIELDS.has(field)) return a === b;
  if (RATIO_FIELDS.has(field)) return Math.abs(a - b) <= RATIO_AGREEMENT;
  return Math.abs(a - b) <= MONEY_AGREEMENT_PCT * Math.max(Math.abs(a), Math.abs(b));
}
const clusters = (field, list) => list.reduce((acc, c) => { const hit = acc.find((g) => agree(field, g[0].value, c.value)); if (hit) hit.push(c); else acc.push([c]); return acc; }, []);
const kindRank = (field, kind) => { const order = [...(PRIMARY_KINDS[field] ?? []), ...DEFAULT_KIND_ORDER]; const i = order.indexOf(kind); return i < 0 ? order.length : i; };
const refOf = (c) => `${c.docId}#${c.locator}`;
const view = (c) => ({ value: c.value, docId: c.docId, kind: c.kind, locator: c.locator, quote: c.quote, confirmed: c.confirmed, basis: c.basis, ...(c.figureId ? { figureId: c.figureId } : {}), ...(c.period ? { period: c.period } : {}) });

function settle(candidates, resolutions) {
  const facts = {}, conflicts = [], status = {};
  const fields = [...new Set(candidates.map((c) => c.field))];
  for (const field of fields) {
    const all = candidates.filter((c) => c.field === field);
    const live = all.filter((c) => !c.withheld);
    const usable = live.filter((c) => c.confirmed);
    const usableGroups = clusters(field, usable);
    let chosen = null;
    let resolution = null;
    if (usableGroups.length === 1) chosen = [...usableGroups[0]].sort((a, b) => kindRank(field, a.kind) - kindRank(field, b.kind))[0];
    else if (usableGroups.length > 1 && resolutions[field]) {
      const picked = usable.filter((c) => c.docId === resolutions[field].docId);
      if (picked.length && clusters(field, picked).length === 1) { chosen = picked[0]; resolution = resolutions[field]; }
    }
    if (clusters(field, live).length > 1) {
      conflicts.push({ field, status: usableGroups.length > 1 ? (chosen ? 'resolved' : 'unresolved') : 'awaiting_confirmation', values: live.map(view), resolution });
    }
    if (chosen) {
      facts[field] = {
        value: chosen.value, source: `dataroom:${chosen.kind}`, asOf: chosen.asOf, evidenceRef: refOf(chosen), quote: chosen.quote,
        citation: { docId: chosen.docId, kind: chosen.kind, locator: chosen.locator, quote: chosen.quote, confirmed: true, basis: chosen.basis },
        corroboratedBy: usable.filter((c) => c !== chosen && agree(field, c.value, chosen.value)).map(refOf),
      };
    } else status[field] = usableGroups.length > 1 ? 'conflict_unresolved' : (live.length ? 'awaiting_confirmation' : 'withheld');
  }
  const excluded = candidates.filter((c) => c.withheld || !c.confirmed).map((c) => ({ field: c.field, ...view(c), reason: c.withheld ?? 'extracted by a model and not yet confirmed by a principal' }));
  return { facts, conflicts, status, excluded };
}

// ---- 3. What is still missing ---------------------------------------------------------------------------------------------------------
function findGaps({ reg, playbook, facts, status }) {
  const have = new Set(reg.documents.map((d) => d.kind));
  const documents = [...DOCUMENT_REQUESTS.common, ...DOCUMENT_REQUESTS[reg.sector]].filter((r) => !r.kinds.some((k) => have.has(k)))
    .map((r) => ({ type: 'document', id: r.id, priority: r.priority, request: r.request }));
  const tracked = [...playbook.requiredFacts.map((f) => [f, 'P0']), ...playbook.criticalSectorFacts.map((f) => [f, 'P1'])];
  const fields = tracked.filter(([f]) => !(f in facts)).map(([field, priority]) => ({
    type: 'field', field, priority, state: status[field] ?? 'missing', request: FIELD_REQUESTS[field] ?? `${field}.`,
  }));
  return [...documents, ...fields].sort((a, b) => a.priority.localeCompare(b.priority));
}

function nextSteps({ documents, excluded, conflicts }) {
  const steps = documents.filter((d) => d.status === 'awaiting_extraction').map((d) => `Extract ${d.id} (${d.kind}, PDF): no figure has been read from it yet.`);
  const pending = excluded.filter((e) => e.figureId && !e.confirmed && e.reason.startsWith('extracted'));
  if (pending.length) steps.push(`Confirm or reject ${pending.length} model-extracted figure(s) against the cited pages: ${pending.map((e) => `${e.figureId} (${e.field}, ${e.docId} page ${e.locator.replace('page ', '')})`).join('; ')}.`);
  for (const c of conflicts.filter((x) => x.status === 'unresolved')) steps.push(`Settle ${c.field}: ${c.values.filter((v) => v.confirmed).map((v) => `${fmtValue(c.field, v.value)} in ${v.docId} (${v.kind})`).join(' against ')}. The packet carries neither until a principal chooses.`);
  return steps;
}

// ---- 4. The packet ------------------------------------------------------------------------------------------------------------------
// Returns the Sourcing Handoff Packet for evaluatePacket({ packet, playbooks, metros, asOfDate }), with dataroom detail alongside:
// documents, flags, conflicts, gaps, excluded, nextSteps. Throws if a registered file has moved or changed (fix that first: a packet
// built from part of the room would look complete). A document that cannot be parsed is reported as a blocking flag, not thrown.
export function buildPacket({ dir, dealId, asOfDate, playbooks = null, methods = null, root = REPO }) {
  if (!validYmd(asOfDate)) throw new Error('asOfDate must be a real date (YYYY-MM-DD).');
  const reg = loadRegister({ dir, dealId });
  const playbook = (playbooks ?? loadAnalysisPlaybooks(root).playbooks).sectorPlaybooks[reg.sector];
  const flags = [];
  const ctx = {
    dir, reg, sector: reg.sector, asOfDate, figures: loadFigures({ dir, dealId }).figures,
    // The date a document speaks to: what the principal gave, else what the file itself shows, else the day it was registered (flagged).
    asOf: (doc, fromFile) => {
      if (doc.asOf ?? fromFile) return doc.asOf ?? fromFile;
      if (!flags.some((f) => f.code === 'document_date_unknown' && f.docId === doc.id)) flags.push({ ...flag('document_date_unknown', 'warn', `${doc.id} (${doc.kind}) carries no date. Its figures are dated the day it was registered, so their age cannot be judged: register it with its as-of date.`), docId: doc.id });
      return doc.at.slice(0, 10);
    },
  };
  const candidates = [];
  const documents = [];
  let ownership = null;
  for (const doc of reg.documents) {
    const { bytes } = loadDocument({ dir, dealId, docId: doc.id });   // moved or changed: stop here, with the reason
    let read;
    try { read = readOne(doc, bytes, ctx); }
    catch (e) { read = { candidates: [], flags: [flag('unreadable_document', 'block', `${doc.id} (${doc.originalName}) could not be read as ${doc.kind}: ${e.message}`)], summary: 'Could not be read.', status: 'unreadable' }; }
    candidates.push(...read.candidates);
    flags.push(...read.flags.map((f) => ({ ...f, docId: doc.id })));
    ownership = ownership ?? read.ownership ?? null;
    documents.push({ id: doc.id, kind: doc.kind, originalName: doc.originalName, format: doc.format, sha256: doc.sha256, asOf: doc.asOf, status: read.status ?? 'read', summary: read.summary, ...(read.t12 ? { t12: read.t12 } : {}) });
  }
  const { facts, conflicts, status, excluded } = settle(candidates, reg.resolutions ?? {});
  const packet = {
    schemaVersion: '1.0', track: 'sourcing_handoff', assetId: reg.assetId, sector: reg.sector, metro: reg.metro, state: reg.state, holderKind: reg.holderKind,
    facts, ...(ownership ? { ownership } : {}),
    dealId, asOfDate, documents, flags, conflicts, excluded,
    gaps: findGaps({ reg, playbook, facts, status }),
    method: methods?.elements?.[METHOD_ELEMENT] ? { element: METHOD_ELEMENT, version: methodVersion({ methods, element: METHOD_ELEMENT, key: dealId }) } : null,
  };
  return { ...packet, nextSteps: nextSteps(packet) };
}

// ---- 5. Plain-text renderers --------------------------------------------------------------------------------------------------------
const money = (n) => `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
function fmtValue(field, v) {
  if (typeof v !== 'number') return typeof v === 'string' ? v : JSON.stringify(v);
  if (RATIO_FIELDS.has(field)) return `${(v * 100).toFixed(2)}%`;
  return COUNT_FIELDS.has(field) ? String(v) : money(v);
}
const short = (s, n = 110) => (String(s).length > n ? `${String(s).slice(0, n - 1)}…` : String(s));

export function renderDataRoomSummary(packet) {
  const lines = [
    `=== DATA ROOM: ${packet.dealId} (${packet.sector}, metro ${packet.metro}, as of ${packet.asOfDate}) ===`,
    'Every number below was read by code from the cited row, or extracted by a model and confirmed by a principal against the cited page.',
    'Provisional: no sourcing sign-off is recorded here.',
    '',
    `Documents (${packet.documents.length}):`,
    ...(packet.documents.length ? packet.documents.map((d) => `  - ${d.id} ${d.kind.padEnd(10)} ${d.originalName} [${d.status}${d.asOf ? `, as of ${d.asOf}` : ''}] ${d.summary}`) : ['  - none registered']),
    '',
    `Usable figures (${Object.keys(packet.facts).length}):`,
    ...(Object.keys(packet.facts).length ? Object.entries(packet.facts).map(([k, f]) => `  - ${k}: ${short(fmtValue(k, f.value), 70)} — ${f.citation.docId} ${f.citation.kind}, ${f.citation.locator}${f.citation.basis === 'model_extracted' ? ' (model-extracted, confirmed)' : ''}${f.corroboratedBy.length ? `; agrees with ${f.corroboratedBy.length} other` : ''}\n      "${short(f.quote)}"`) : ['  - none']),
    '',
    `Conflicts (${packet.conflicts.length}):`,
    ...(packet.conflicts.length ? packet.conflicts.flatMap((c) => [
      `  - ${c.field} [${c.status}]${c.resolution ? ` — ${c.resolution.by} chose ${c.resolution.docId}: ${c.resolution.reason}` : ''}`,
      ...c.values.map((v) => `      ${short(fmtValue(c.field, v.value), 60)} in ${v.docId} (${v.kind}, ${v.locator}${v.period ? `, ${v.period}` : ''})${v.confirmed ? '' : ' UNCONFIRMED'}`),
    ]) : ['  - none']),
    '',
    `Not usable yet (${packet.excluded.length}):`,
    ...(packet.excluded.length ? packet.excluded.map((e) => `  - ${e.field}: ${short(fmtValue(e.field, e.value), 60)} in ${e.docId} (${e.locator})${e.figureId ? ` ${e.figureId}` : ''} — ${e.reason}`) : ['  - none']),
    '',
    `Flags (${packet.flags.length}):`,
    ...(packet.flags.length ? packet.flags.map((f) => `  - [${f.severity.toUpperCase()}] ${f.docId} ${f.code}: ${f.message}`) : ['  - none']),
    '',
    `Still missing (${packet.gaps.length}): ${packet.gaps.map((g) => (g.type === 'document' ? `${g.id} document` : `${g.field} (${g.state})`)).join(', ') || 'nothing tracked for this sector'}`,
    '',
    'Next steps:',
    ...(packet.nextSteps.length ? packet.nextSteps.map((s) => `  - ${s}`) : ['  - none here; a principal signs off the packet before analysis treats it as final.']),
  ];
  for (const d of packet.documents.filter((x) => x.t12)) lines.push('', `${d.id} ${renderT12Mapping(d.t12)}`);
  return lines.join('\n');
}

// The list a principal can send the seller. It asks only for what is not in the room at all; figures awaiting a principal's
// confirmation and conflicts the principal can settle are in the summary's next steps, not here.
export function renderRequestList(packet) {
  const asked = new Set(packet.gaps.filter((g) => g.type === 'document').map((g) => g.id));
  const ask = packet.gaps.filter((g) => g.type === 'document' || (g.state === 'missing' && !(FIELD_SUPPLIED_BY[g.field] ?? []).some((id) => asked.has(id))));
  const clarify = packet.conflicts.filter((c) => c.status === 'unresolved');
  if (!ask.length && !clarify.length) return 'Nothing outstanding to request from the seller for this sector.';
  const section = (title, items) => (items.length ? [title, ...items.map((g, i) => `  ${i + 1}. ${g.request}`), ''] : []);
  return [
    'Outstanding document and information request',
    '',
    ...section('Needed to price the loan:', ask.filter((g) => g.priority === 'P0')),
    ...section('Needed before a final bid:', ask.filter((g) => g.priority !== 'P0')),
    ...(clarify.length ? ['Please clarify:', ...clarify.map((c, i) => `  ${i + 1}. ${FIELD_REQUESTS[c.field] ?? c.field} The documents provided show ${c.values.filter((v) => v.confirmed).map((v) => `${fmtValue(c.field, v.value)} (${v.kind.replace(/_/g, ' ')})`).join(' and ')}.`), ''] : []),
    '[Draft for a principal to review and send. Nothing is sent automatically.]',
  ].join('\n');
}
