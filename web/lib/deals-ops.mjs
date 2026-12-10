// Server only. The reads and actions of the Deals pages, written against the engine and a platform client like routes-ops.mjs, so each can be
// tested against a fake Supabase REST API. Everything is code with no model and no network, run in a unit of work as the signed-in principal:
// never a job, never a message. Deals are asset and loan detail for principals only (docs/underwriting.md): every load is narrowed to what the
// engine's load lists name (src/uow.mjs LOADS.deals, LOADS.dealShow, dealLoads, dealShowLoads, dealStartLoads).
import { join } from 'node:path';
import { engine } from './engine.mjs';
import * as board from './deals-board.mjs';

const need = (v, what) => { const s = typeof v === 'string' ? v.trim() : ''; if (!s) throw new Error(`${what} is required.`); return s; };
const mods = async () => {
  // Each module is loaded by name, with a string literal, so a source scan can see exactly which engine modules this file reaches (test/deals-handoff.test.mjs).
  const [uow, deals, fields, uw, comps, grade, area] = await Promise.all([engine('src/uow.mjs'), engine('src/deals.mjs'), engine('src/dealfields.mjs'), engine('src/underwrite.mjs'), engine('src/comps.mjs'), engine('src/dealgrade.mjs'), engine('src/area.mjs')]);
  return { uow, deals, fields, uw, comps, grade, area };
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
export async function dealPage(client, id, { run = null, now = new Date(), rest = null, loadGrade = null, loadAreaRules = null } = {}) {
  const M = await mods();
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
    area, areaFailed: areaDocs.failed, areaRulesFailed: !!areaDocs.rulesFailed, areaFiguresFailed: !!areaDocs.figuresFailed, today: t, deal, title: fields.titleOf(deal), live, chosen, grade: gradeShown, gradeLive: !chosen, rulesHash: gi?.rulesHash ?? null, holderKinds: fields.HOLDER_KINDS, saved: saved.map((r) => ({ n: r.n, ranOn: r.ranOn, by: r.by, at: r.at, provisional: !!r.result?.provisional, notWorked: (r.result?.exitsWorked ?? 0) === 0 })),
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
