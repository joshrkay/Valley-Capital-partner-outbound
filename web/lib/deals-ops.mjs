// Server only. The reads and actions of the Deals pages, written against the engine and a platform client like routes-ops.mjs, so each can be
// tested against a fake Supabase REST API. Everything is code with no model and no network, run in a unit of work as the signed-in principal:
// never a job, never a message. Deals are asset and loan detail for principals only (docs/underwriting.md): every load is narrowed to what the
// engine's load lists name (src/uow.mjs LOADS.deals, LOADS.dealShow, dealLoads, dealShowLoads, dealStartLoads).
import { join } from 'node:path';
import { engine } from './engine.mjs';
import * as board from './deals-board.mjs';
import * as S from './deals-submarket.mjs';

const need = (v, what) => { const s = typeof v === 'string' ? v.trim() : ''; if (!s) throw new Error(`${what} is required.`); return s; };
const mods = async () => {
  // Each module is loaded by name, with a string literal, so a source scan can see exactly which engine modules this file reaches (test/deals-handoff.test.mjs).
  const [uow, deals, fields, uw, comps, grade, area, denver, austin] = await Promise.all([engine('src/uow.mjs'), engine('src/deals.mjs'), engine('src/dealfields.mjs'), engine('src/underwrite.mjs'), engine('src/comps.mjs'), engine('src/dealgrade.mjs'), engine('src/area.mjs'), engine('src/denver.mjs'), engine('src/austin.mjs')]);
  return { uow, deals, fields, uw, comps, grade, area, denver, austin };
};
const todayOf = (now) => now.toISOString().slice(0, 10);
export const DEAL_ID = /^deal-[0-9a-f]{10}$/;
// The deal id from an address segment, or null: a segment that is not valid percent-encoding (or not a deal's id) is not a deal.
export function dealIdOf(raw) {
  let id;
  try { id = decodeURIComponent(String(raw ?? '')); } catch { return null; }
  return DEAL_ID.test(id) ? id : null;
}
const idOf = (id) => { if (!DEAL_ID.test(String(id ?? ''))) throw new Error('That is not a deal.'); return id; };
const plain = (errors) => errors.join(' ');

// ---- The area tables ----------------------------------------------------------------------------------------------------------------------------
// The Census area documents (docs/area.md) a page needs: ONE separate read-only load of exactly the paths for the ZIPs and counties in view, through the principal's
// own reader, never in a unit of work with deals/. A failed read is `failed: true` and the area components then read as "not loaded": the page still renders and
// says the area facts could not be read.
export async function areaLoad(client, places, { loadRules = null } = {}) {
  const { uow } = await mods();
  try {
    const snap = await client.load(uow.areaLoadsFor(places));
    return { failed: false, loadRules, read: (p) => { const d = snap.docs[p]; return d && typeof d === 'object' && !Array.isArray(d) ? d : null; } };
  } catch { return { failed: true, loadRules, read: () => null }; }
}
export const placeOf = (deal) => ({ zip: deal?.property?.zip?.value ?? null, county: deal?.property?.county?.value ?? null });
// The area for one deal from what was loaded: null when no tables are stored, the rules cannot be read, or the load failed.
// `scales`: the width of each graded component's scale, so the page judges a margin the way the grade does (docs/area.md). A rule file that cannot be read is
// told apart from tables that have not been pulled: `loaded.rulesFailed`.
function areaOfDeal(m, loaded, deal, t, scales = {}) {
  let areaRules;
  try { areaRules = (loaded.loadRules ?? m.area.loadAreaRules)(); } catch { loaded.rulesFailed = true; return null; }   // only a failure of the rule file says "the area rules could not be read"
  try { return m.area.areaFor(placeOf(deal), loaded.read, areaRules, m.fields.metroList(), { now: t, scales }); } catch { loaded.figuresFailed = true; return null; }   // anything else: its own line, and no error text
}

// ---- Denver's parcel and permit facts ---------------------------------------------------------------------------------------------------------------
// The Denver documents (docs/denver.md) a deal page needs: ONE separate read-only load of exactly the paths dealDenverLoads names, through the principal's own reader,
// never in a unit of work with deals/ and never at all unless the deal's county is 08031 (Denver). A typed parcel number with no street needs the index first: its
// shard is then one more exact path, in a second read-only load. A failed read is `failed: true`; the panel then says so and the page still renders.
export async function denverLoad(client, deal) {
  const { uow } = await mods();
  const p = deal?.property ?? {};
  const input = { county: p.county?.value ?? null, street: p.street ?? null, parcel: p.parcel?.value ?? null };
  let paths;
  try { paths = uow.dealDenverLoads(input); } catch { return { skipped: false, failed: false, rulesFailed: true, input, read: () => null }; }   // a damaged or missing rule file: its own sentence, no error text
  if (!paths.length) return { skipped: true, failed: false, input, read: () => null };
  try {
    const docs = { ...(await client.load(paths)).docs };
    const read = (path) => { const d = docs[path]; return d && typeof d === 'object' && !Array.isArray(d) ? d : null; };
    const more = uow.dealDenverShardLoads({ parcel: input.parcel, read }).filter((x) => !paths.includes(x));
    if (more.length) Object.assign(docs, (await client.load(more)).docs);
    return { skipped: false, failed: false, input, read };
  } catch { return { skipped: false, failed: true, input, read: () => null }; }
}
// What the panel draws, from what was loaded: where the deal is (a place that is not Denver reads from the county alone, with nothing loaded), and for a Denver
// deal the stored parcel match with the cross-check lines. Rules or figures that cannot be read are told apart; no error text is passed on.
function denverOfDeal(m, loaded, deal, t, { loadRules = null } = {}) {
  const county = deal?.property?.county?.value ?? null;
  const out = { applicable: county === m.denver.DENVER_COUNTY, county, countyName: null, failed: !!loaded.failed, rulesFailed: false, figuresFailed: false, view: null, lines: [], staleDays: null, parcel: deal?.property?.parcel ?? null };
  if (county) out.countyName = m.fields.countyList().find((c) => c.fips === county)?.name ?? county;
  if (!out.applicable) return out;
  if (loaded.rulesFailed) { out.rulesFailed = true; return out; }
  if (loaded.failed || loaded.skipped) return out;
  let rules;
  try { rules = (loadRules ?? m.denver.loadDenverRules)(); } catch { out.rulesFailed = true; return out; }
  out.staleDays = rules.staleDays; out.permitYears = rules.permitYears; out.classLabels = rules.lists.classLabels;
  try {
    const p = deal.property ?? {};
    out.view = m.denver.denverFor({ county, street: p.street ?? null, parcel: p.parcel?.value ?? null }, loaded.read, rules, { now: t });
    if (out.view?.status === 'one') {
      const cell = (c) => (c && c.value !== undefined && c.value !== null ? { value: c.value, source: c.source, asOf: c.asOf } : null);
      const facts = { type: p.type ?? null, yearBuilt: cell(p.yearBuilt), size: cell(p.size), assessorValue: cell(deal.income?.assessorValue), zip: cell(p.zip) };
      out.lines = m.denver.denverCrossChecks(out.view.candidates[0].parcel, facts, rules, m.fields.SOURCES);
    }
  } catch { out.figuresFailed = true; out.view = null; out.lines = []; }
  return out;
}

// ---- The City of Austin's permit facts ---------------------------------------------------------------------------------------------------------------
// The Austin documents (docs/austin.md) a deal page needs: ONE separate read-only load of exactly the paths dealAustinLoads names, through the principal's own reader, never in a
// unit of work with deals/ and never at all unless the deal is an Austin deal. The deal's own county and metro were read first, in the load of deals/ alone that dealPage made; nothing
// from place/ is loaded for a deal that is not eligible. A failed read is `failed: true`; the panel then says so and the page still renders.
export async function austinLoad(client, deal) {
  const { uow } = await mods();
  const p = deal?.property ?? {};
  const input = { county: p.county?.value ?? null, metro: p.metro ?? null, street: p.street ?? null, zip: p.zip?.value ?? null };
  let paths;
  try { paths = uow.dealAustinLoads(input); } catch { return { skipped: false, failed: false, rulesFailed: true, input, read: () => null }; }   // a damaged or missing rule file: its own sentence, no error text
  if (!paths.length) return { skipped: true, failed: false, input, read: () => null };
  try {
    const docs = { ...(await client.load(paths)).docs };
    const read = (path) => { const d = docs[path]; return d && typeof d === 'object' && !Array.isArray(d) ? d : null; };
    return { skipped: false, failed: false, input, read };
  } catch { return { skipped: false, failed: true, input, read: () => null }; }
}
// What the panel draws, from what was loaded. A deal that is not an Austin deal reads from its county and metro alone, with nothing loaded; a line (never a section) is kept for a deal in
// Texas or in the Austin metro. For an Austin deal: the stored permit match and the ZIP's supply figures. Rules or figures that cannot be read are told apart; no error text is passed on.
function austinOfDeal(m, loaded, deal, t, { loadRules = null } = {}) {
  const p = deal?.property ?? {};
  const county = p.county?.value ?? null;
  const out = { applicable: false, reason: null, county, countyName: null, line: false, failed: !!loaded.failed, rulesFailed: false, figuresFailed: false, view: null, rulesView: null };
  const near = p.state === 'TX' || p.metro === '12420';   // only a deal that may be in Austin gets even a line
  if (county) out.countyName = m.fields.countyList().find((c) => c.fips === county)?.name ?? county;
  if (loaded.rulesFailed) { out.rulesFailed = true; out.line = near; return out; }
  let rules;
  try { rules = (loadRules ?? m.austin.loadAustinRules)(); } catch { out.rulesFailed = true; out.line = near; return out; }
  const el = m.austin.austinEligibility({ county, metro: p.metro ?? null }, rules);
  out.applicable = el.eligible; out.reason = el.reason; out.by = el.by ?? null;
  if (!el.eligible) { out.line = near; return out; }
  out.rulesView = { classLabels: rules.permits.classLabels, statusLabels: rules.permits.statusLabels, staleDays: rules.staleDays, buckets: Object.entries(rules.supply.buckets).map(([key, b]) => ({ key, label: b.label, amount: b.amount })),
    maxUnits: rules.supply.maxUnitsPerPermit, maxSqft: rules.supply.maxSqftPerPermit, leftOut: rules.supply.leftOut };
  if (loaded.failed || loaded.skipped) return out;
  try { out.view = m.austin.austinFor({ county, metro: p.metro ?? null, street: p.street ?? null, zip: p.zip?.value ?? null }, loaded.read, rules, { now: t }); } catch { out.figuresFailed = true; out.view = null; }
  return out;
}

// ---- The published market benchmarks -----------------------------------------------------------------------------------------------------------------
// The principals' private store of manually imported benchmarks (docs/origination.md, "Sector-specific aggregate benchmarks"): ONE separate read-only load of exactly that one document,
// through the principal's own reader, never in a unit of work with deals/. Display only: nothing is written, and nothing from it reaches the grade, the calculator, a saved run or an assumption.
// A failed read is `failed: true`; the panel then says so and the page still renders. None is read for a deal with no kind of property or no metro.
export async function marketLoad(client, deal) {
  const p = deal?.property ?? {};
  if (!p.type || !p.metro) return { skipped: true, failed: false, stored: null };
  const { MARKET_EVIDENCE_REL } = await engine('src/opportunities-market.mjs');
  try {
    const snap = await client.load([MARKET_EVIDENCE_REL]);
    return { skipped: false, failed: false, stored: Object.hasOwn(snap.docs, MARKET_EVIDENCE_REL) ? snap.docs[MARKET_EVIDENCE_REL] : null };
  } catch { return { skipped: false, failed: true, stored: null }; }
}
// What the panel draws, from what was loaded. The matching, the validation and the stale test are the engine's marketEvidenceFor, run on the one property row this deal makes; the ZIP and
// the county are the ones the area panel reads (placeOf). A stored file that does not validate is `unreadable`, with no error text, path or stack passed on.
// States: choose, loadFailed, rulesUnreadable (the rule files the engine checks against cannot be read), unreadable (the stored file does not validate), none (no file, or a file holding
// JSON null), empty (a file with no records), noneForKind (nothing stored for this metro and kind), noScopeMatch (figures for this metro and kind, but none metro-wide or for this deal's county or ZIP), matches.
function marketOfDeal(m, loaded, deal, t, { loadRules = null } = {}) {
  const p = deal?.property ?? {};
  // The recorded list is read only if it passes the very checks the deal's record is held to (src/dealfields.mjs); otherwise none of it is used, and the page says so.
  const listBad = !!m.fields.submarketsProblem(p.submarkets);
  const entries = listBad ? [] : (p.submarkets ?? []);
  // The recorded sub-markets (docs/underwriting.md): listed in every state, so one that cannot be used can still be removed. `records` are the stored records of a store the engine accepted.
  const subOf = (records, staleAfterDays, available) => S.submarketView({ records, entries, metro: p.metro ?? null, type: p.type ?? null, now: t, staleAfterDays: staleAfterDays ?? 365, available });
  const only = (market, available = false) => ({ market, submarkets: { recorded: subOf([], null, available).list, pairs: null, rowsShown: 0, listUnreadable: listBad } });
  if (!p.type || !p.metro) return only({ state: 'choose' });
  if (loaded.failed) return only({ state: 'loadFailed' });
  let rules;
  try { rules = (loadRules ?? m.rulesMod.loadRules)(); } catch { return only({ state: 'rulesUnreadable' }); }
  const { zip, county } = placeOf(deal);
  let ev;
  try { ev = m.market.marketEvidenceFor({ row: { properties: [{ metro: p.metro, sector: p.type, zip, countyFips: county }] }, stored: loaded.stored, now: t, rules }); } catch { return only({ state: 'unreadable' }); }
  const one = ev.properties[0];
  const base = { caveat: ev.caveat, staleAfterDays: ev.staleAfterDays, benchmarks: one.benchmarks, unmatchedScopeCount: one.unmatchedScopeCount, missing: one.missing };
  if (!ev.sourcePresent) return { ...only({ state: 'none', ...base, benchmarks: [] }, true) };
  const records = loaded.stored.records;
  if (!records.length) return { ...only({ state: 'empty', ...base }, true) };
  // Only now that the engine has accepted every stored record may this page read them itself.
  const view = subOf(records, ev.staleAfterDays, true);
  const merged = S.withSubmarkets(one, view.rows, Object.keys(m.market.METRICS[p.type] ?? {}));
  const market = { state: merged.benchmarks.length ? 'matches' : merged.unmatchedScopeCount ? 'noScopeMatch' : 'noneForKind', ...base, ...merged };
  return { market, submarkets: { recorded: view.list, pairs: listBad ? null : S.pairsFor(records, p.metro, p.type), rowsShown: view.rows.length, listUnreadable: listBad } };
}
// The two links to this deal's opportunity review, only when the deal was started from a CMBS row and the stored loans the page already loaded produce that very opportunity. Nothing is read
// beyond those loans; any failure is "no links", never an error.
function opportunityLinkOf(m, loans, deal, id) {
  try {
    if (deal?.startedFrom?.kind !== 'cmbs') return null;
    const found = m.opps.discoverOpportunities({ loans: loans ?? null }).rows.find((r) => r.reviewId === id && r.id === deal.startedFrom.rowId);
    if (!found) return null;
    // The collateral review matches on the loan's own reported place and kind (it does not read this deal's metro, kind or, unless sourced, ZIP and county the same way, and a loan with
    // several properties is read as a portfolio). Say so when this deal differs from the loan's single property, so the two pages are not read as one.
    const p = deal.property ?? {}, { zip, county } = placeOf(deal), row = found.properties[0];
    if (found.collateralCount !== 1 || found.properties.length !== 1) return { reviewHref: `/opportunities?review=${id}`, qualifyHref: `/opportunities/qualify/${id}`, several: true, differs: [] };
    const differs = [];
    if ((p.metro ?? null) !== (row.metro ?? null)) differs.push('metro');
    if ((p.type ?? null) !== (row.sector ?? null)) differs.push('kind');
    if ((zip ?? null) !== (row.zip ?? null)) differs.push('ZIP');
    if ((county ?? null) !== (row.countyFips ?? null)) differs.push('county');
    return { reviewHref: `/opportunities?review=${id}`, qualifyHref: `/opportunities/qualify/${id}`, several: false, differs };
  } catch { return null; }
}

// ---- The bank rows the holder part reads ------------------------------------------------------------------------------------------------------------------
// One request to the candidates table through the principal's own reader (never inside a deals unit of work, never from candidates/latest.json). It selects
// only the score's own columns, filters by the certificates in view, and sends nothing from a deal but those numbers. A failed read is `error: true`, and the
// holder part says "not enough data" while the page still renders.
export const BANK_COLUMNS = 'key,tier,score,distress,fit,timing,provisional,period,filtered';
export async function bankRows(rest, certs, { withName = false } = {}) {
  const { grade } = await mods();
  const keys = [...new Set((certs ?? []).map((c) => grade.certKey(c)).filter(Boolean))];   // a certificate is a number: 012345 is fdic:12345
  if (!keys.length) return { rows: new Map(), error: false };
  if (!rest?.get) return { rows: new Map(), error: true };
  try {
    const data = await rest.get('candidates', { select: withName ? `${BANK_COLUMNS},name` : BANK_COLUMNS, key: `in.(${keys.join(',')})` });
    return { rows: new Map(data.map((r) => [r.key, r])), error: false };
  } catch { return { rows: new Map(), error: true }; }
}
const certOf = (deal) => deal?.loan?.fdicCert?.value ?? null;
// The grade rules, or null when the file cannot be read or is not valid: the pages then say "Grade unavailable" and the calculator carries on. Nothing of the
// file or of the error is passed on. `loadGrade` is a test's way to hand in a broken loader.
export const GRADE_UNAVAILABLE = { unavailable: true, text: 'Grade unavailable: the grade rules could not be read' };
// A row that cannot be read still needs a name on its row: the property's name when there is one, else a plain placeholder.
const titleSafe = (fields, d) => { try { return d.unreadable ? 'A deal' : fields.titleOf(d); } catch { return 'A deal'; } };
const gradeInputs = (grade, loadGrade) => { try { return (loadGrade ?? grade.loadGradeInputs)(); } catch { return null; } };

// The grade of one deal from what the calculator worked out, the comparables, the bank rows read through the principal's own reader and the grade rules. One
// function for the list, the board and the move, so a card and the check at a move can never disagree about "incomplete".
function gradeOfDeal(m, { deal, result, rules, c, banks, gi, t, area = null }) {
  if (!gi) return GRADE_UNAVAILABLE;
  const { comps, grade, uw } = m;
  const group = deal.property?.metro && deal.property?.type ? comps.compsFor(c, deal.property.metro, deal.property.type) : null;
  const cert = certOf(deal);
  return grade.gradeDeal({ deal, result: result.ok === false ? null : result, comps: group, compsConfirmed: uw.compsConfirmed(rules), minCount: rules.comps.minCount, bank: cert ? banks.rows.get(grade.certKey(cert)) ?? null : null, bankError: banks.error, area, rules: gi.rules, buybox: gi.buybox, scoring: gi.scoring, now: t });
}
// "Incomplete" for the move checks: the overall figure is not worked out, or the grade could not be read at all.
export const gradeIsIncomplete = (g) => !g || g.unavailable === true || g.overall?.status !== 'ok';

// ---- The list -----------------------------------------------------------------------------------------------------------------------
export async function dealsList(client, { now = new Date(), rest = null, loadGrade = null, calculate = null, loadAreaRules = null } = {}) {
  const M = await mods();
  const { uow, deals, fields, uw, comps, grade } = M;
  const st = await engine('src/dealstages.mjs');
  const snap = await client.load(uow.LOADS.dealShow);   // the deals and the stored CMBS loans the comparables are built from
  const rules = uw.loadUnderwriting();
  const rows = Object.entries(snap.docs)
    .filter(([p]) => /^deals\/deal-[0-9a-f]{10}\.json$/.test(p))
    // A document that is not a deal record (empty, or a list), or whose id is not its file's name, is shown as a row that could not be read, under the file's own id.
    .map(([p, d]) => { const fid = p.slice(6, -5); return d && typeof d === 'object' && !Array.isArray(d) && d.id === fid ? d : { id: fid, unreadable: true }; })
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.id < b.id ? -1 : 1));
  const t = todayOf(now);
  const gi = gradeInputs(grade, loadGrade);
  const c = comps.buildComps({ loans: snap.docs['sources/edgar/loans.json'] ?? {}, rules: rules.comps, now: t });
  const banks = await bankRows(rest, rows.map(certOf));
  const areaDocs = await areaLoad(client, rows.map(placeOf), { loadRules: loadAreaRules });
  const gradeOf = (d, result) => gradeOfDeal({ uow, deals, fields, uw, comps, grade }, { deal: d, result, rules, c, banks, gi, t, area: areaOfDeal(M, areaDocs, d, t) });
  // The calculator runs once per deal and its result is shared by the summary and the grade.
  const rowsOut = rows.map((d) => { try { if (d.unreadable || st.historyProblem(d)) throw new Error('unreadable'); const result = (calculate ?? uw.underwrite)({ deal: d, rules, now: t }); return { ok: true, deal: d, title: fields.titleOf(d), summary: deals.summaryOf(d, { rules, now: t, result }), grade: gradeOf(d, result) }; } catch { return { ok: false, deal: d, title: titleSafe(fields, d), summary: null, grade: null }; } });
  return {
    today: todayOf(now), areaFailed: areaDocs.failed || !!areaDocs.rulesFailed || !!areaDocs.figuresFailed, rows: rowsOut,
    metros: fields.metroList().map((m) => ({ cbsa: m.cbsa, label: m.label, state: m.state })),
    types: Object.entries(fields.TYPES).map(([k, v]) => ({ key: k, label: v.label })),
  };
}

// ---- One deal -----------------------------------------------------------------------------------------------------------------------
// The deal, today's calculation, the comparables for its metro and type, its saved runs, and (when `run` names one) that saved run as it was.
export async function dealPage(client, id, { run = null, now = new Date(), rest = null, loadGrade = null, loadAreaRules = null, loadDenverRules = null, loadAustinRules = null, loadMarketRules = null } = {}) {
  const M = { ...(await mods()), market: await engine('src/opportunities-market.mjs'), opps: await engine('src/opportunities.mjs'), rulesMod: await engine('src/rules.mjs') };
  const { uow, deals, fields, uw, comps, grade } = M;
  const st = await engine('src/dealstages.mjs');
  idOf(id);
  const snap = await client.load(uow.dealShowLoads(id));
  if (!Object.hasOwn(snap.docs, `deals/${id}.json`)) return null;   // no such deal
  const deal = snap.docs[`deals/${id}.json`];
  if (deal === null || typeof deal !== 'object' || Array.isArray(deal) || deal.id !== id) throw new Error(deals.RECORD_UNREADABLE);
  const rules = uw.loadUnderwriting();
  const t = todayOf(now);
  const saved = Object.entries(snap.docs).filter(([p]) => p.startsWith(`deals/${id}/run-`)).map(([, r]) => r).filter((r) => r && typeof r.n === 'number').sort((a, b) => a.n - b.n);
  const live = uw.underwrite({ deal, rules, now: t });
  const chosen = run ? saved.find((r) => r.n === Number(run)) ?? null : null;
  const c = comps.buildComps({ loans: snap.docs['sources/edgar/loans.json'] ?? {}, rules: rules.comps, now: t });
  const group = deal.property?.metro && deal.property?.type ? comps.compsFor(c, deal.property.metro, deal.property.type) : null;
  // The grade: today's, from the deal, today's run, the comparables and the bank row read through the principal's own reader; or, for a saved run, its
  // frozen place and position parts with the holder part read live now. Recomputed on every read; stored nowhere on the deal.
  const gi = gradeInputs(grade, loadGrade);
  const areaDocs = await areaLoad(client, [placeOf(deal)], { loadRules: loadAreaRules });   // a separate read-only load, never in a unit of work with deals/
  const spanOf = (id) => { const c = gi?.rules?.place?.components?.[id]; return c ? Math.abs(c.best - c.worst) : null; };
  const scales = gi ? { rentalVacancy: spanOf('areaRentalTightness'), incomeRatio: spanOf('areaIncome'), jobsPerResident: spanOf('areaJobBase') } : {};
  const area = areaOfDeal(M, areaDocs, deal, t, scales);
  const denver = denverOfDeal(M, await denverLoad(client, deal), deal, t, { loadRules: loadDenverRules });   // a separate read-only load, never in a unit of work with deals/, and none unless the county is Denver's
  const austin = austinOfDeal(M, await austinLoad(client, deal), deal, t, { loadRules: loadAustinRules });   // a separate read-only load of the Austin documents, never in a unit of work with deals/, and none unless the deal is an Austin deal
  const { market, submarkets } = marketOfDeal(M, await marketLoad(client, deal), deal, t, { loadRules: loadMarketRules });   // a separate read-only load of the one benchmarks document, never in a unit of work with deals/; display only
  const link0 = opportunityLinkOf(M, snap.docs['sources/edgar/loans.json'], deal, id);
  const opportunityLink = link0 && submarkets.rowsShown ? { ...link0, submarketRows: submarkets.rowsShown } : link0;   // the review does not use a recorded sub-market: say so while this page shows its figures   // from the loans this page already loaded: no read of its own
  const cert = certOf(deal);
  const banks = await bankRows(rest, [cert], { withName: true });
  const bank = cert ? banks.rows.get(grade.certKey(cert)) ?? null : null;
  const common = gi && { deal, rules: gi.rules, buybox: gi.buybox, scoring: gi.scoring, now: t, bank, bankError: banks.error };
  const gradeShown = chosen && !chosen.grade
    ? { unavailable: true, text: chosen.gradeUnavailable ? 'Grade unavailable: the grade rules could not be read when this run was saved' : 'This saved run has no grade stored with it' }
    : !gi ? GRADE_UNAVAILABLE
      : chosen ? grade.gradeFromRun({ frozen: chosen.grade, ...common, rulesHash: gi.rulesHash })
        : grade.gradeDeal({ ...common, area, result: live.ok === false ? null : live, comps: group, compsConfirmed: uw.compsConfirmed(rules), minCount: rules.comps.minCount });
  const damaged = !!st.historyProblem(deal);
  const stage = damaged ? null : st.stageOf(deal);
  const checks = st.checksOf(gi?.rules);
  const liveGrade = gi && !chosen ? gradeShown : gi ? grade.gradeDeal({ ...common, area, result: live.ok === false ? null : live, comps: group, compsConfirmed: uw.compsConfirmed(rules), minCount: rules.comps.minCount }) : GRADE_UNAVAILABLE;
  return {
    stage, stageLabel: damaged ? null : st.STAGE_LABELS[stage], historyUnreadable: damaged ? st.HISTORY_UNREADABLE : null, boardDefaults: st.boardDefaultsInUse(gi?.rules), moves: damaged ? [] : Array.isArray(deal.moves) ? deal.moves : [], moveOptions: damaged ? [] : moveOptions(st, deal, checks, gradeIsIncomplete(liveGrade)),
    stageLabels: st.STAGE_LABELS, reasonLabels: st.REASON_LABELS, flagWords: st.FLAG_WORDS,
    area, denver, austin, market, submarkets, opportunityLink, areaFailed: areaDocs.failed, areaRulesFailed: !!areaDocs.rulesFailed, areaFiguresFailed: !!areaDocs.figuresFailed, today: t, deal, title: fields.titleOf(deal), live, chosen, grade: gradeShown, gradeLive: !chosen, rulesHash: gi?.rulesHash ?? null, holderKinds: fields.HOLDER_KINDS, saved: saved.map((r) => ({ n: r.n, ranOn: r.ranOn, by: r.by, at: r.at, provisional: !!r.result?.provisional, notWorked: (r.result?.exitsWorked ?? 0) === 0 })),
    shown: chosen ? chosen.result : live,
    assumptions: uw.assumptionTable({ deal, rules }),
    comps: group, compsMeta: { placeholder: !uw.compsConfirmed(rules), minCount: c.minCount, maxValuationAgeYears: c.maxValuationAgeYears, capBand: c.capBand, notes: c.notes, hasData: c.propertiesSeen > 0 },
    metros: fields.metroList().map((m) => ({ cbsa: m.cbsa, label: m.label, state: m.state })), counties: fields.countyList(),
    types: Object.entries(fields.TYPES).map(([k, v]) => ({ key: k, label: v.label, sizeLabel: v.sizeLabel })),
    fields: fields.FIELDS, sources: fields.SOURCES, statuses: fields.STATUSES, liens: fields.LIENS,
    runCap: deals.SCHEMA,
  };
}

// ---- Actions ------------------------------------------------------------------------------------------------------------------------
export async function createDeal(client, { get, by }) {
  const { uow, deals } = await mods();
  const who = need(by, 'Who made the change');
  const now = new Date().toISOString();
  const { patch, errors } = deals.parseForm(get, {}, { now });
  if (errors.length) throw new Error(plain(errors));
  const { result } = await client.unitOfWork(uow.LOADS.deals, (dir) => deals.createDeal({ dir, by: who, now, patch }));
  return { id: result.id };
}

export async function startFromRow(client, { rowId, by }) {
  const { uow, deals } = await mods();
  const who = need(by, 'Who started the deal');
  const row = need(rowId, 'A row id');
  const { result } = await client.unitOfWork(uow.dealStartLoads(row), (dir) => deals.startFromRow({ dir, rowId: row, by: who, now: new Date().toISOString() }));
  return result;
}

export async function saveDealInputs(client, { id, get, by }) {
  const { uow, deals } = await mods();
  idOf(id);
  const who = need(by, 'Who made the change');
  const now = new Date().toISOString();
  const { result } = await client.unitOfWork(uow.dealLoads(id), (dir) => {
    const deal = deals.readDealForWrite(dir, id);
    if (!deal) throw new Error('There is no such deal.');
    const { patch, errors } = deals.parseForm(get, deal, { now });
    if (errors.length) throw new Error(plain(errors));
    return deals.saveInputs({ dir, id, patch, by: who, now });
  });
  return result;
}

// A principal picks one of the stored Denver parcels (or types its number): the parcel is looked up in the stored tables first, in a read-only load of its own, and
// only a parcel that is stored is saved, as a public-record value dated the day the tables were pulled. The save itself is the deal's own unit of work, which loads
// nothing from place/. A deal that is not in Denver's county refuses it.
export async function pickDenverParcel(client, { id, parcel, seen = null, by }) {
  const { uow, deals, denver } = await mods();
  idOf(id);
  const who = need(by, 'Who picked the parcel');
  if (typeof seen !== 'string' || !seen.trim()) throw new Error(deals.STALE_WORDS);   // the stale-page guard is not optional
  const num = denver.parcelNumberOf(parcel);
  if (!num) throw new Error('Denver parcel: the 13 digits of the schedule number.');
  // The deal's own county and street first, in a read of deals/ alone: nothing from place/ is loaded for a deal that is not in Denver's county.
  const snap = await client.load(uow.dealLoads(id));
  if (!Object.hasOwn(snap.docs, `deals/${id}.json`)) throw new Error('There is no such deal.');
  const deal = snap.docs[`deals/${id}.json`];
  if (deal === null || typeof deal !== 'object' || Array.isArray(deal) || deal.id !== id) throw new Error(deals.RECORD_UNREADABLE);   // the sentence every deal page uses
  if (deal.property?.county?.value !== denver.DENVER_COUNTY) throw new Error('Denver parcels are for deals in the City and County of Denver. Set the county first.');
  const street = deal.property?.street ?? null;
  const loaded = await denverLoad(client, { property: { county: { value: denver.DENVER_COUNTY }, street } });
  if (loaded.rulesFailed) throw new Error('The Denver rules could not be read, so nothing was saved.');
  if (loaded.failed) throw new Error('The Denver tables could not be read just now, so nothing was saved.');
  let rules; try { rules = denver.loadDenverRules(); } catch { throw new Error('The Denver rules could not be read, so nothing was saved.'); }
  const v = denver.denverFor({ county: denver.DENVER_COUNTY, street, parcel: null }, loaded.read, rules, {});
  if (!v || !v.candidates?.some((c) => c.parcel.s === num)) throw new Error('That parcel is not one of this deal\'s matches. Nothing was changed.');
  const now = new Date().toISOString();
  const { result } = await client.unitOfWork(uow.dealLoads(id), (dir) => {
    const cur = deals.readDealForWrite(dir, id);
    if (!cur) throw new Error('There is no such deal.');
    if (cur.property?.county?.value !== denver.DENVER_COUNTY) throw new Error('Denver parcels are for deals in the City and County of Denver. Set the county first.');
    return deals.saveInputs({ dir, id, patch: { seen, parcelPick: { value: num, asOf: v.state.pulledOn } }, by: who, now });
  });
  return result;
}
// ---- Recording the publisher's sub-market a deal sits in ----------------------------------------------------------------------------------------------
// The publisher and area name are chosen, never typed: the pair must be one the stored benchmarks hold for the deal's metro and kind of property now. The benchmarks are read in a
// read of their own, checked by the engine's marketEvidenceFor (it refuses the whole file if any record is bad), and only then are their pairs read. The deal itself is then saved in a
// unit of work that loads deals/ alone, with the stale-page guard; the engine ties the entry to the deal's metro and kind as they are at that moment.
export async function recordSubmarket(client, { id, seen = null, metro, type, pair, source, asOf, by, now = new Date() }) {
  const { uow, deals } = await mods();
  const market = await engine('src/opportunities-market.mjs');
  const rulesMod = await engine('src/rules.mjs');
  idOf(id);
  const who = need(by, 'Who recorded the sub-market');
  if (typeof seen !== 'string' || !seen.trim()) throw new Error(deals.STALE_WORDS);
  let publisher, name;
  try { const v = JSON.parse(String(pair ?? '')); if (!Array.isArray(v) || v.length !== 2 || typeof v[0] !== 'string' || typeof v[1] !== 'string') throw new Error('x'); [publisher, name] = v; } catch { throw new Error('Choose one of the listed sub-markets.'); }
  const loaded = await marketLoad(client, { property: { type, metro } });
  if (loaded.failed) throw new Error('The market benchmarks could not be loaded just now, so nothing was recorded.');
  let pairs;
  try {
    market.marketEvidenceFor({ row: { properties: [{ metro, sector: type }] }, stored: loaded.stored, now: todayOf(now), rules: rulesMod.loadRules() });
    pairs = S.pairsFor(loaded.stored?.records ?? [], metro, type);
  } catch { throw new Error('The stored market benchmarks could not be read, so nothing was recorded.'); }
  if (!S.hasPair(pairs, publisher, name)) throw new Error('That sub-market is not among the stored benchmarks for this metro and kind of property now. Nothing was recorded.');
  const stamp = now.toISOString();
  const { result } = await client.unitOfWork(uow.dealLoads(id), (dir) => {
    if (!deals.readDealForWrite(dir, id)) throw new Error('There is no such deal.');
    return deals.saveInputs({ dir, id, patch: { seen, submarket: { op: 'add', metro, type, publisher, name, source, asOf } }, by: who, now: stamp });
  });
  return result;
}
export async function removeSubmarket(client, { id, seen = null, metro, type, publisher, by, now = new Date() }) {
  const { uow, deals } = await mods();
  idOf(id);
  const who = need(by, 'Who removed the sub-market');
  if (typeof seen !== 'string' || !seen.trim()) throw new Error(deals.STALE_WORDS);
  const stamp = now.toISOString();
  const { result } = await client.unitOfWork(uow.dealLoads(id), (dir) => {
    if (!deals.readDealForWrite(dir, id)) throw new Error('There is no such deal.');
    return deals.saveInputs({ dir, id, patch: { seen, submarket: { op: 'remove', metro, type, publisher } }, by: who, now: stamp });
  });
  return result;
}
export async function clearDenverParcel(client, { id, seen = null, by }) {
  const { uow, deals } = await mods();
  idOf(id);
  const who = need(by, 'Who cleared the parcel');
  if (typeof seen !== 'string' || !seen.trim()) throw new Error(deals.STALE_WORDS);
  const now = new Date().toISOString();
  const { result } = await client.unitOfWork(uow.dealLoads(id), (dir) => {
    if (!deals.readDealForWrite(dir, id)) throw new Error('There is no such deal.');
    return deals.saveInputs({ dir, id, patch: { seen, sourced: { 'property.parcel': null } }, by: who, now });
  });
  return result;
}

export async function saveDealRun(client, { id, by, loadGrade = null }) {
  const { uow, deals } = await mods();
  const store = await engine('src/store.mjs');
  idOf(id);
  const who = need(by, 'Who saved the run');
  // The unit of work loads the deal, its runs and the stored CMBS loans (dealShowLoads): the loans give the comparables the frozen grade reads.
  const { result } = await client.unitOfWork(uow.dealShowLoads(id), (dir) => deals.saveRun({ dir, id, by: who, now: new Date().toISOString(), loans: store.readJson(join(dir, 'sources', 'edgar', 'loans.json'), null), ...(loadGrade ? { loadGrade } : {}) }), { retries: 0 });
  return result;
}

// ---- The board ----------------------------------------------------------------------------------------------------------------------
// Everything the board page draws, from the same load as the list (every deal with its runs, and the stored CMBS loans the comparables are built from: a known
// limit, docs/underwriting.md section 8). `params` are the page's searchParams; the query read from them holds codes only.
const DAY = 86400000;
const daysSince = (iso, now) => { const t = Date.parse(iso ?? ''); return Number.isFinite(t) ? Math.max(0, Math.floor((now.getTime() - t) / DAY)) : null; };

// What a move from this card's stage can be: each target with its reasons, the warnings that would need a tick, and, when a hard check would refuse it, the
// refusal in the engine's own words (the server refuses it as well; this only says so beside the button instead of after a click).
function moveOptions(st, deal, checks, gradeIncomplete) {
  const from = st.stageOf(deal);
  const open = st.OPEN_STAGES.includes(from);
  const targets = [...new Set([...st.allowedTo(from), ...(open && checks.wonLostFromBidOnly === 'off' ? ['won', 'lost'] : [])])];
  return targets.map((to) => {
    const r = st.reasonsFor(from, to);
    const warnings = st.warningsFor({ deal, to, checks, gradeIncomplete }).filter((w) => w.check === 'warn');
    const probe = st.checkMove({ deal, to, reason: r.required ? r.list[0] : null, flags: warnings.map((w) => w.flag), checks, gradeIncomplete });
    return { to, label: st.STAGE_LABELS[to], reasons: { required: r.required, list: r.list.map((code) => ({ code, label: st.REASON_LABELS[code] })) }, warnings: warnings.map((w) => ({ flag: w.flag, words: w.words })), refusal: probe.ok ? null : probe.why };
  });
}

export async function boardPage(client, { params = {}, now = new Date(), rest = null, loadGrade = null, calculate = null, loadAreaRules = null } = {}) {
  const { grade } = await mods();
  const st = await engine('src/dealstages.mjs');
  const list = await dealsList(client, { now, rest, loadGrade, calculate, loadAreaRules });
  const query = board.readBoardQuery(params, { stages: st.STAGES, metros: list.metros.map((m) => m.cbsa), types: list.types.map((t) => t.key) });
  const gi = gradeInputs(grade, loadGrade);
  const checks = st.checksOf(gi?.rules);
  const cards = list.rows.map((r, order) => {
    if (!r.ok) return { ok: false, id: r.deal.id, title: r.title, order };
    const d = r.deal;
    const stage = st.stageOf(d);
    const moves = Array.isArray(d.moves) ? d.moves : [];
    const last = moves.at(-1) ?? null;
    const g = r.grade;
    const live = g && !g.unavailable;
    const pts = (p) => (live && g.parts?.[p]?.status === 'ok' ? g.parts[p].points : null);
    const incomplete = gradeIsIncomplete(g);
    const days = daysSince(last && last.to === stage ? last.at : d.createdAt, now);
    return {
      ok: true, id: d.id, title: r.title, order, stage, type: d.property?.type ?? null, typeLabel: list.types.find((t) => t.key === d.property?.type)?.label ?? null,
      cbsa: d.property?.metro ?? null, metroLabel: r.summary.metro ?? r.summary.state ?? null, balance: r.summary.balance, grade: g,
      band: live && g.overall?.status === 'ok' ? g.overall.band : 'none', run: board.runOf(d, r.summary),
      days, lastMove: last ? { by: last.by, at: last.at, to: last.to } : null, seen: d.updatedAt, expectFrom: stage, runCount: d.runCount ?? 0,
      keys: { grade: live && g.overall?.status === 'ok' ? g.overall.points : null, place: pts('place'), position: pts('position'), holder: pts('holder'), balance: r.summary.balance ?? null, days, updated: Date.parse(d.updatedAt) || null },
      options: moveOptions(st, d, checks, incomplete),
    };
  });
  const stageInfo = { open: [...st.OPEN_STAGES], closed: [...st.CLOSED_STAGES] };
  const { notes, ...q } = query;
  return {
    today: list.today, query: q, notes, total: cards.length, shown: board.filterCards(cards, q).length,
    groups: board.groupByStage(cards, q, stageInfo), labels: st.STAGE_LABELS, areaFailed: list.areaFailed, gradeUnavailable: !gi, boardDefaults: st.boardDefaultsInUse(gi?.rules),
    metros: list.metros, types: list.types, bands: board.GRADE_BANDS, anyDeals: cards.length > 0, stagesAll: [...st.STAGES],
  };
}

// The query a form sent back, cleaned to codes only the same way, as an address suffix. A redirect uses this, never the raw text.
export async function cleanQuery(raw) {
  const { fields } = await mods();
  const st = await engine('src/dealstages.mjs');
  const q = board.readBoardQuery(board.paramsOf(raw), { stages: st.STAGES, metros: fields.metroList().map((m) => m.cbsa), types: Object.keys(fields.TYPES) });
  return board.queryOfBoard(q);
}

// ---- One move ---------------------------------------------------------------------------------------------------------------------
// Everything but `by` comes from the page's form; `by` is the signed-in principal's name from the server. The grade is worked out HERE, in the same request, from
// the deal as it is now (so a form cannot say the grade was complete): a grade that cannot be read counts as incomplete, and the board's checks fall back to
// the built-in ones. One unit of work over the one deal, which writes only `stage` and `moves`. The bank row is read first, through the principal's own reader.
export async function moveDealStage(client, { id, to, reason = null, expectFrom, seen, flags = [], by, now = new Date(), rest = null, loadGrade = null, calculate = null }) {
  const M = await mods();
  const { uow, deals, uw, comps, grade } = M;
  const st = await engine('src/dealstages.mjs');
  const store = await engine('src/store.mjs');
  idOf(id);
  const who = need(by, 'Who moved the deal');
  const gi = gradeInputs(grade, loadGrade);
  const checks = st.checksOf(gi?.rules);
  const pre = await client.load(uow.dealLoads(id));
  const banks = await bankRows(rest, [certOf(pre.docs[`deals/${id}.json`])]);
  const areaDocs = await areaLoad(client, [placeOf(pre.docs[`deals/${id}.json`])]);   // the same area the card was graded with; a separate read-only load
  const iso = now.toISOString();
  const { result } = await client.unitOfWork(uow.dealShowLoads(id), (dir) => {
    const deal = deals.readDealForWrite(dir, id);
    if (!deal) throw new Error('There is no such deal.');
    let incomplete = true;
    try {
      const rules = uw.loadUnderwriting();
      const t = todayOf(now);
      const c = comps.buildComps({ loans: store.readJson(join(dir, 'sources', 'edgar', 'loans.json'), null) ?? {}, rules: rules.comps, now: t });
      const result0 = (calculate ?? uw.underwrite)({ deal, rules, now: t });
      incomplete = gradeIsIncomplete(gradeOfDeal({ comps, grade, uw }, { deal, result: result0, rules, c, banks, gi, t, area: areaOfDeal(M, areaDocs, deal, t) }));
    } catch { incomplete = true; }
    return deals.moveDeal({ dir, id, to: String(to ?? ''), reason: reason || null, expectFrom, seen, flags, by: who, now: iso, checks, gradeIncomplete: incomplete });
  });
  return { ...result, toLabel: st.STAGE_LABELS[result.to] ?? result.to };
}
