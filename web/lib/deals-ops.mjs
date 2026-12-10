// Server only. The reads and actions of the Deals pages, written against the engine and a platform client like routes-ops.mjs, so each can be
// tested against a fake Supabase REST API. Everything is code with no model and no network, run in a unit of work as the signed-in principal:
// never a job, never a message. Deals are asset and loan detail for principals only (docs/underwriting.md): every load is narrowed to what the
// engine's load lists name (src/uow.mjs LOADS.deals, LOADS.dealShow, dealLoads, dealShowLoads, dealStartLoads).
import { join } from 'node:path';
import { engine } from './engine.mjs';

const need = (v, what) => { const s = typeof v === 'string' ? v.trim() : ''; if (!s) throw new Error(`${what} is required.`); return s; };
const mods = async () => {
  const [uow, deals, fields, uw, comps, grade] = await Promise.all(['src/uow.mjs', 'src/deals.mjs', 'src/dealfields.mjs', 'src/underwrite.mjs', 'src/comps.mjs', 'src/dealgrade.mjs'].map(engine));
  return { uow, deals, fields, uw, comps, grade };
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
const gradeInputs = (grade, loadGrade) => { try { return (loadGrade ?? grade.loadGradeInputs)(); } catch { return null; } };

// ---- The list -----------------------------------------------------------------------------------------------------------------------
export async function dealsList(client, { now = new Date(), rest = null, loadGrade = null, calculate = null } = {}) {
  const { uow, deals, fields, uw, comps, grade } = await mods();
  const snap = await client.load(uow.LOADS.dealShow);   // the deals and the stored CMBS loans the comparables are built from
  const rules = uw.loadUnderwriting();
  const rows = Object.entries(snap.docs)
    .filter(([p, d]) => /^deals\/deal-[0-9a-f]{10}\.json$/.test(p) && d && typeof d === 'object')
    .map(([, d]) => d)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.id < b.id ? -1 : 1));
  const t = todayOf(now);
  const gi = gradeInputs(grade, loadGrade);
  const c = comps.buildComps({ loans: snap.docs['sources/edgar/loans.json'] ?? {}, rules: rules.comps, now: t });
  const banks = await bankRows(rest, rows.map(certOf));
  const gradeOf = (d, result) => {
    if (!gi) return GRADE_UNAVAILABLE;
    const group = d.property?.metro && d.property?.type ? comps.compsFor(c, d.property.metro, d.property.type) : null;
    const cert = certOf(d);
    return grade.gradeDeal({ deal: d, result: result.ok === false ? null : result, comps: group, compsConfirmed: uw.compsConfirmed(rules), minCount: rules.comps.minCount, bank: cert ? banks.rows.get(grade.certKey(cert)) ?? null : null, bankError: banks.error, rules: gi.rules, buybox: gi.buybox, scoring: gi.scoring, now: t });
  };
  return {
    today: todayOf(now),
    // The calculator runs once per deal and its result is shared by the summary and the grade.
    rows: rows.map((d) => { try { const result = (calculate ?? uw.underwrite)({ deal: d, rules, now: t }); return { ok: true, deal: d, title: fields.titleOf(d), summary: deals.summaryOf(d, { rules, now: t, result }), grade: gradeOf(d, result) }; } catch { return { ok: false, deal: d, title: fields.titleOf(d), summary: null, grade: null }; } }),
    metros: fields.metroList().map((m) => ({ cbsa: m.cbsa, label: m.label, state: m.state })),
    types: Object.entries(fields.TYPES).map(([k, v]) => ({ key: k, label: v.label })),
  };
}

// ---- One deal -----------------------------------------------------------------------------------------------------------------------
// The deal, today's calculation, the comparables for its metro and type, its saved runs, and (when `run` names one) that saved run as it was.
export async function dealPage(client, id, { run = null, now = new Date(), rest = null, loadGrade = null } = {}) {
  const { uow, deals, fields, uw, comps, grade } = await mods();
  idOf(id);
  const snap = await client.load(uow.dealShowLoads(id));
  const deal = snap.docs[`deals/${id}.json`] ?? null;
  if (!deal) return null;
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
  const cert = certOf(deal);
  const banks = await bankRows(rest, [cert], { withName: true });
  const bank = cert ? banks.rows.get(grade.certKey(cert)) ?? null : null;
  const common = gi && { deal, rules: gi.rules, buybox: gi.buybox, scoring: gi.scoring, now: t, bank, bankError: banks.error };
  const gradeShown = chosen && !chosen.grade
    ? { unavailable: true, text: chosen.gradeUnavailable ? 'Grade unavailable: the grade rules could not be read when this run was saved' : 'This saved run has no grade stored with it' }
    : !gi ? GRADE_UNAVAILABLE
      : chosen ? grade.gradeFromRun({ frozen: chosen.grade, ...common, rulesHash: gi.rulesHash })
        : grade.gradeDeal({ ...common, result: live.ok === false ? null : live, comps: group, compsConfirmed: uw.compsConfirmed(rules), minCount: rules.comps.minCount });
  return {
    today: t, deal, title: fields.titleOf(deal), live, chosen, grade: gradeShown, gradeLive: !chosen, rulesHash: gi?.rulesHash ?? null, holderKinds: fields.HOLDER_KINDS, saved: saved.map((r) => ({ n: r.n, ranOn: r.ranOn, by: r.by, at: r.at, provisional: !!r.result?.provisional, notWorked: (r.result?.exitsWorked ?? 0) === 0 })),
    shown: chosen ? chosen.result : live,
    assumptions: uw.assumptionTable({ deal, rules }),
    comps: group, compsMeta: { placeholder: !uw.compsConfirmed(rules), minCount: c.minCount, maxValuationAgeYears: c.maxValuationAgeYears, capBand: c.capBand, notes: c.notes, hasData: c.propertiesSeen > 0 },
    metros: fields.metroList().map((m) => ({ cbsa: m.cbsa, label: m.label, state: m.state })),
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
    const deal = deals.readDeal(dir, id);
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
