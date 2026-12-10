// Server only. The reads and actions of the Deals pages, written against the engine and a platform client like routes-ops.mjs, so each can be
// tested against a fake Supabase REST API. Everything is code with no model and no network, run in a unit of work as the signed-in principal:
// never a job, never a message. Deals are asset and loan detail for principals only (docs/underwriting.md): every load is narrowed to what the
// engine's load lists name (src/uow.mjs LOADS.deals, LOADS.dealShow, dealLoads, dealShowLoads, dealStartLoads).
import { engine } from './engine.mjs';

const need = (v, what) => { const s = typeof v === 'string' ? v.trim() : ''; if (!s) throw new Error(`${what} is required.`); return s; };
const mods = async () => {
  const [uow, deals, fields, uw, comps] = await Promise.all(['src/uow.mjs', 'src/deals.mjs', 'src/dealfields.mjs', 'src/underwrite.mjs', 'src/comps.mjs'].map(engine));
  return { uow, deals, fields, uw, comps };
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

// ---- The list -----------------------------------------------------------------------------------------------------------------------
export async function dealsList(client, { now = new Date() } = {}) {
  const { uow, deals, fields, uw } = await mods();
  const snap = await client.load(uow.LOADS.deals);
  const rules = uw.loadUnderwriting();
  const rows = Object.entries(snap.docs)
    .filter(([p, d]) => /^deals\/deal-[0-9a-f]{10}\.json$/.test(p) && d && typeof d === 'object')
    .map(([, d]) => d)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.id < b.id ? -1 : 1));
  return {
    today: todayOf(now),
    rows: rows.map((d) => { try { return { ok: true, deal: d, title: fields.titleOf(d), summary: deals.summaryOf(d, { rules, now: todayOf(now) }) }; } catch { return { ok: false, deal: d, title: fields.titleOf(d), summary: null }; } }),
    metros: fields.metroList().map((m) => ({ cbsa: m.cbsa, label: m.label, state: m.state })),
    types: Object.entries(fields.TYPES).map(([k, v]) => ({ key: k, label: v.label })),
  };
}

// ---- One deal -----------------------------------------------------------------------------------------------------------------------
// The deal, today's calculation, the comparables for its metro and type, its saved runs, and (when `run` names one) that saved run as it was.
export async function dealPage(client, id, { run = null, now = new Date() } = {}) {
  const { uow, deals, fields, uw, comps } = await mods();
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
  return {
    today: t, deal, title: fields.titleOf(deal), live, chosen, saved: saved.map((r) => ({ n: r.n, ranOn: r.ranOn, by: r.by, at: r.at, provisional: !!r.result?.provisional, notWorked: (r.result?.exitsWorked ?? 0) === 0 })),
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

export async function saveDealRun(client, { id, by }) {
  const { uow, deals } = await mods();
  idOf(id);
  const who = need(by, 'Who saved the run');
  const { result } = await client.unitOfWork(uow.dealLoads(id), (dir) => deals.saveRun({ dir, id, by: who, now: new Date().toISOString() }), { retries: 0 });
  return result;
}
