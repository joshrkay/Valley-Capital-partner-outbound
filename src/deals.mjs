// Deals (docs/underwriting.md): one loan and the property behind it, for the firm's principals only, kept in the data folder as
// deals/<id>.json, with each saved run of the calculator as deals/<id>/run-0001.json (immutable). Every number carries where it came from,
// the date, and, for a number copied from a row the tool holds, that row's id. There is NO field for a borrower, owner, guarantor or any
// individual, and no free-text notes. The property's name, street and city are the only typed text; a deletion request blanks a name or street
// that names a person (src/forget.mjs). A saved run holds no text from the deal at all: numbers, sources, dates, row ids, assumptions and
// outputs, plus the deal's id.
//
// Nothing here contacts anyone, calls a model, or reaches a message, a draft, a brief or a call script: no model-facing action loads deals/
// (src/uow.mjs, test/deals-handoff.test.mjs).
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { readJson, writeJson, listFiles, safeId } from './store.mjs';
import { HOLDER_KINDS, TYPES, SOURCES, FIELDS, FIELD_BY_PATH, ID_RE, validateDeal, validYmd, MAX_SUBMARKETS, isPlainName, submarketsProblem, parseField, parseOverride, textCheck, getPath, setPath, metroOf, stateOfMetro, metroOfCounty, countyFips, countyList, typed, typedAssumption } from './dealfields.mjs';
import { ASSUMPTIONS, underwrite, loadUnderwriting } from './underwrite.mjs';
import { loadDocuments, documentDate, loanParcelsRel } from './loans.mjs';
import { occupancyShare, buildComps, compsFor } from './comps.mjs';
import { freezeGrade, loadGradeInputs } from './dealgrade.mjs';
import { STAGES, STAGE_LABELS, MAX_MOVES, checkMove, checksOf, historyProblem, stageOf as stageOfDeal } from './dealstages.mjs';

export const SCHEMA = 1;
export const GRADE_UNAVAILABLE_MARKER = 'The grade rules could not be read when this run was saved.';
const compsAllConfirmed = (rules) => ['comps.capBand', 'comps.maxValuationAgeYears', 'comps.minCount'].every((p) => rules.confirmed.includes(p));
export const dealPath = (dir, id) => join(dir, 'deals', `${safeId(id)}.json`);
export const runPath = (dir, id, n) => join(dir, 'deals', safeId(id), `run-${String(n).padStart(4, '0')}.json`);
export const newDealId = (rowId = null) => `deal-${rowId ? createHash('sha256').update(String(rowId)).digest('hex').slice(0, 10) : randomBytes(5).toString('hex')}`;
const today = (now) => now.slice(0, 10);
// The deal's updatedAt is what a form carries to prove it was drawn from the stored deal, so it must change on every write: if the clock has not moved
// past the last stamp (two writes in one millisecond, or a clock set back), the stamp is the last one plus a millisecond.
export const nextStamp = (prev, now) => (typeof prev === 'string' && !(prev < now) ? new Date(Date.parse(prev) + 1).toISOString() : now);
const clone = (x) => JSON.parse(JSON.stringify(x));
const need = (v, what) => { const s = String(v ?? '').trim(); if (!s) throw new Error(`${what} is required.`); return s; };

export const readDeal = (dir, id) => readJson(dealPath(dir, id), null);
// The deal a writer is about to change: the record in the file for `id`, refused (before anything is written, naming no other deal) when what is stored
// there is not a record with that id. Only a deletion request writes a record back to a file whose id differs (src/forget.mjs).
export const RECORD_UNREADABLE = "This deal's record could not be read. Nothing was changed.";
const NO_FILE = Symbol('no file');
function readOwnDeal(dir, id) {
  let deal;
  try { deal = readJson(dealPath(dir, id), NO_FILE); } catch { throw new Error(RECORD_UNREADABLE); }   // text that is not JSON is not a record either
  if (deal === NO_FILE) return null;   // no such deal
  // A file that holds anything but a record (a string, a number, true, null, a list) or another deal's record cannot be changed: never a raw type error.
  if (deal === null || typeof deal !== 'object' || Array.isArray(deal) || deal.id !== id) throw new Error(RECORD_UNREADABLE);
  return deal;
}
// The reader the web's actions use before they write: the record, null when there is no such deal, or the plain sentence when the file is not a record.
export const readDealForWrite = readOwnDeal;
export function listDeals(dir) {
  return listFiles(join(dir, 'deals'), '.json').map((f) => readJson(join(dir, 'deals', f), null)).filter((d) => d && ID_RE.test(d.id ?? '')).sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.id < b.id ? -1 : 1));
}
export function readRuns(dir, id) {
  safeId(id);
  return listFiles(join(dir, 'deals', id), '.json').filter((f) => /^run-\d{4}\.json$/.test(f)).sort().map((f) => readJson(join(dir, 'deals', id, f), null)).filter(Boolean);
}

// ---- The one place a deal's record is written -------------------------------------------------------------------------------------------------------
// Every write of deals/<id>.json goes through here (this file and src/forget.mjs), with an explicit `stamp`: { at, by } moves updatedAt (strictly forward)
// and sets updatedBy, as every change to a deal's inputs, assumptions, runs or text must, so an open page can tell the deal moved on; `null` writes the record
// exactly as given. Only moveDeal passes null: a stage move changes nothing the calculator or the grade reads, and must not make a saved run look out of
// date. `prev` is the record as stored before this write (for the strictly-forward stamp). Omitting the stamp is an error.
// `file` (a deletion request only) is the name of the file the record was read from: it is written back to that file whatever its body's `id` says. Without
// it the record goes to the file its own id names, and a record whose id is not a deal's id is refused loudly rather than written somewhere else.
// Only moveDeal holds this token (it is not exported), so a "no stamp" write cannot be made by any other function, however the null is passed.
const STAGE_MOVE = Symbol('a stage move');
export function writeDeal(dir, deal, { stamp, prev = null, file = null, move = null } = {}) {
  if (stamp === null && move !== STAGE_MOVE) throw new Error('Only a stage move writes a deal without moving updatedAt.');
  if (stamp === undefined) throw new Error('A write of a deal says whether it moves updatedAt: pass a stamp, or null for a stage move.');
  if (file !== null && !/^[A-Za-z0-9._-]+\.json$/.test(file)) throw new Error('That is not a deal file.');
  if (file === null && !/^deal-[0-9a-f]{10}$/.test(String(deal?.id ?? ''))) throw new Error('A deal is written to the file its own id names, and this record has no valid id.');
  const out = stamp === null ? deal : { ...deal, updatedAt: nextStamp(prev?.updatedAt, stamp.at), updatedBy: stamp.by };
  writeJson(file ? join(dir, 'deals', file) : dealPath(dir, out.id), out);
  return out;
}
// The stage a deal is in (found when it has none).
export const stageOf = stageOfDeal;

// ---- Changing a deal --------------------------------------------------------------------------------------------------------------
const emptyDeal = (id, by, now, startedFrom = null) => ({ id, schema: SCHEMA, createdAt: now, createdBy: by, updatedAt: now, updatedBy: by, startedFrom, runCount: 0, latest: null, property: {}, loan: {}, income: {}, overrides: {}, stage: 'found', moves: [] });

// patch: { property: { type, name, street, city, state, metro }, sourced: { 'loan.balance': { value, source, asOf } | null }, interestOnly, overrides: { capRate: number | null } }.
// Returns the changed copy, validated. `now` is an ISO timestamp.
export function applyPatch(deal, patch, { by, now }) {
  const who = need(by, 'Who made the change');
  const next = clone(deal);
  next.property ??= {}; next.loan ??= {}; next.income ??= {}; next.overrides ??= {};
  const P = patch.property ?? {};
  const put = (obj, k, v) => { if ((obj[k] ?? null) !== (v ?? null)) obj[k] = v ?? null; };   // missing and null are the same: an unchanged form changes nothing
  if ('type' in P) { if (P.type !== null && !Object.hasOwn(TYPES, P.type)) throw new Error('The property type must be hotel, apartments or retail.'); put(next.property, 'type', P.type); }
  for (const k of ['name', 'street', 'city']) if (k in P) { const r = textCheck(k, P[k]); if (!r.ok) throw new Error(r.reason); put(next.property, k, r.value); }
  if ('metro' in P) { if (P.metro && !metroOf(P.metro)) throw new Error('The metro must be one of the six.'); put(next.property, 'metro', P.metro || null); }
  if (next.property.metro) put(next.property, 'state', stateOfMetro(next.property.metro));
  else if ('state' in P) { if (P.state && !/^[A-Za-z]{2}$/.test(P.state)) throw new Error('The state is a two-letter code such as TX.'); put(next.property, 'state', P.state ? P.state.toUpperCase() : null); }
  for (const [path, v] of Object.entries(patch.sourced ?? {})) {
    if (!FIELD_BY_PATH[path]) throw new Error(`"${path}" is not a field of a deal.`);
    const prev = getPath(next, path) ?? null;
    if (v === null) { setPath(next, path, undefined); continue; }
    if (!Object.hasOwn(SOURCES, v.source)) throw new Error('Choose where each number came from.');
    if (!validYmd(v.asOf)) throw new Error('Each number needs the date it is as of, year-month-day.');
    let entry = { value: v.value, source: v.source, asOf: v.asOf, rowId: null };
    if (prev) {
      const same = prev.value === v.value, sameLabel = prev.source === v.source && prev.asOf === v.asOf;
      if (same) entry = prev.rowId && prev.source !== v.source
        ? { ...prev, source: v.source, asOf: v.asOf, rowId: null, copiedFrom: prev.rowId }   // a copied number given another source by hand is no longer the row's
        : { ...prev, source: v.source, asOf: v.asOf };
      else if (sameLabel && (prev.rowId || prev.copiedFrom)) entry = { value: v.value, source: 'principal_estimate', asOf: today(now), rowId: null, copiedFrom: prev.rowId ?? prev.copiedFrom };   // a copied number the principal changed is now their estimate
    }
    setPath(next, path, entry);
  }
  // A recorded sub-market (docs/underwriting.md): the principal's statement that this deal sits in a publisher's named area. The publisher and name were chosen from the stored benchmarks
  // before this point (web/lib/deals-ops.mjs); here the entry is tied to the deal's metro and kind of property as they are now, one entry per publisher for each, a small cap.
  if (patch.submarket) {
    const sm = patch.submarket, p2 = next.property;
    // A list already stored that fails the record's own checks is not walked: the same plain sentence as any record that is not valid, and nothing is written (so a damaged list can not be
    // repaired here, by a removal either; it is repaired outside this page).
    { const why = submarketsProblem(p2.submarkets); if (why) throw new Error(`The deal record is not valid: ${why}`); }
    if (sm.op === 'remove') {
      const keep = (p2.submarkets ?? []).filter((e) => !(e.metro === sm.metro && e.type === sm.type && e.publisher === sm.publisher));
      if (keep.length !== (p2.submarkets ?? []).length) { if (keep.length) p2.submarkets = keep; else delete p2.submarkets; }
    } else if (sm.op === 'add') {
      if (!p2.metro || !p2.type) throw new Error('Choose a kind of property and a metro before recording a sub-market.');
      if (sm.metro !== p2.metro || sm.type !== p2.type) throw new Error('This deal\'s metro or kind of property changed since the page was drawn. Reload and try again.');
      if (!isPlainName(sm.publisher) || !isPlainName(sm.name)) throw new Error('Choose one of the listed sub-markets.');
      if (!Object.hasOwn(SOURCES, sm.source)) throw new Error('Sub-market: choose where you learned that the property sits in it.');
      if (!validYmd(sm.asOf)) throw new Error('Sub-market: the "as of" date is year-month-day, such as 2026-12-31.');
      if (sm.asOf > today(now)) throw new Error('Sub-market: the "as of" date cannot be in the future.');
      const entry = { metro: sm.metro, type: sm.type, publisher: sm.publisher, name: sm.name, source: sm.source, asOf: sm.asOf };
      const rest = (p2.submarkets ?? []).filter((e) => !(e.metro === entry.metro && e.type === entry.type && e.publisher === entry.publisher));
      if (rest.length + 1 > MAX_SUBMARKETS) throw new Error(`A deal can hold at most ${MAX_SUBMARKETS} recorded sub-markets. Remove one first.`);
      const same = (p2.submarkets ?? []).find((e) => e.metro === entry.metro && e.type === entry.type && e.publisher === entry.publisher);
      if (!same || JSON.stringify(same) !== JSON.stringify(entry)) p2.submarkets = same ? (p2.submarkets).map((e) => (e === same ? entry : e)) : [...rest, entry];
    } else throw new Error('That is not a sub-market change.');
  }
  // A principal's explicit pick of a Denver parcel (docs/denver.md): the 13 digits and the date the stored table was pulled. Stored as a public-record value that
  // names its row, denver:<the same digits>, so the page can say it was picked and from where. Nothing else sets a row id of this kind.
  if (patch.parcelPick) {
    const v = patch.parcelPick;
    if (!/^\d{13}$/.test(String(v.value ?? ''))) throw new Error('Denver parcel: the 13 digits of the schedule number.');
    if (!validYmd(v.asOf)) throw new Error('Denver parcel: the date the table was pulled is not a date.');
    setPath(next, 'property.parcel', { value: v.value, source: 'public_record', asOf: v.asOf, rowId: `denver:${v.value}` });
  }
  if ('interestOnly' in patch && !!patch.interestOnly !== !!next.loan.interestOnly) next.loan.interestOnly = !!patch.interestOnly;
  if ('holderKind' in patch) {
    if (patch.holderKind !== null && !Object.hasOwn(HOLDER_KINDS, patch.holderKind)) throw new Error('Who holds the loan is a bank, a securitised trust or someone else.');
    if ((next.loan.holderKind ?? null) !== (patch.holderKind ?? null)) { if (patch.holderKind === null) delete next.loan.holderKind; else next.loan.holderKind = patch.holderKind; }
  }
  for (const [key, val] of Object.entries(patch.overrides ?? {})) {
    if (!Object.hasOwn(ASSUMPTIONS, key)) throw new Error(`"${key}" is not an assumption.`);
    if (val === null) { delete next.overrides[key]; continue; }
    if (next.overrides[key]?.value === val) continue;
    next.overrides[key] = { value: val, source: 'principal_estimate', by: who, at: now };
  }
  const cty = next.property.county?.value;
  if (cty && next.property.metro && metroOfCounty(cty)?.cbsa !== next.property.metro) throw new Error('County: the county is not in the metro chosen. Change or clear the county first.');
  const ctySt = cty ? countyList().find((c) => c.fips === cty)?.state : null;
  if (ctySt && next.property.state && next.property.state !== ctySt) throw new Error(`County: the county is in ${ctySt}, but the deal's state is ${next.property.state}. Change one of them.`);
  next.updatedAt = nextStamp(deal.updatedAt, now); next.updatedBy = who;
  return validateDeal(next, { catalogue: ASSUMPTIONS });
}

// What the web form sends, to a patch, or the plain reasons it was refused. `get(name)` returns the typed text, or null when the form has no such field.
// Field names: type name street city metro state, interestOnly (a checkbox; form=deal marks the whole form), v:<path> s:<path> d:<path> for each
// sourced number, o:<key> for each assumption. A blank number is cleared. A blank override goes back to the rule file's value.
export function parseForm(get, deal, { now }) {
  const errors = [], patch = { property: {}, sourced: {}, overrides: {}, seen: null };
  const t = (k) => { const v = get(k); return v === null || v === undefined ? null : String(v); };
  patch.seen = t('seen');   // the deal's updatedAt as the page was drawn: a save made from an out-of-date page is refused (saveInputs)
  if (t('type') !== null) { const v = t('type').trim(); if (v === '' ) patch.property.type = null; else if (Object.hasOwn(TYPES, v)) patch.property.type = v; else errors.push('Choose hotel, apartments or retail.'); }
  for (const k of ['name', 'street', 'city']) if (t(k) !== null) { const r = textCheck(k, t(k)); if (r.ok) patch.property[k] = r.value; else errors.push(r.reason); }
  if (t('metro') !== null) { const v = t('metro').trim(); if (!v || metroOf(v)) patch.property.metro = v || null; else errors.push('Choose one of the six metros, or none.'); }
  if (t('state') !== null) { const v = t('state').trim().toUpperCase(); if (!v || /^[A-Z]{2}$/.test(v)) patch.property.state = v || null; else errors.push('The state is a two-letter code such as TX.'); }
  if (t('form') === 'deal') patch.interestOnly = t('interestOnly') === 'on';
  if (t('holderKind') !== null) { const v = t('holderKind').trim(); if (!v || Object.hasOwn(HOLDER_KINDS, v)) patch.holderKind = v || null; else errors.push('Who holds the loan: choose a bank, a securitised trust or someone else.'); }
  for (const f of FIELDS) {
    const raw = t(`v:${f.path}`);
    if (raw === null) continue;
    const prev = getPath(deal, f.path);
    if (!raw.trim()) { if (prev) patch.sourced[f.path] = null; continue; }
    // A field counts as changed only when its text differs from what the form showed for the stored value (typed): an unchanged box keeps the stored value
    // exactly, however many decimals it holds, and so keeps its source, date, row id and copiedFrom.
    const unchanged = !!prev && raw.trim() === (f.kind === 'status' || f.kind === 'lien' ? String(prev.value) : typed(f.kind, prev.value));
    const r = unchanged ? { ok: true, value: prev.value } : parseField(f, raw, { now: today(now) });
    if (!r.ok) { errors.push(r.reason); continue; }
    const source = (t(`s:${f.path}`) ?? '').trim() || prev?.source || 'principal_estimate';
    const asOf = (t(`d:${f.path}`) ?? '').trim() || prev?.asOf || today(now);
    if (!Object.hasOwn(SOURCES, source)) { errors.push(`${f.short ?? f.label}: choose where it came from.`); continue; }
    if (!validYmd(asOf)) { errors.push(`${f.short ?? f.label}: the "as of" date is year-month-day, such as 2026-12-31.`); continue; }
    patch.sourced[f.path] = { value: r.value, source, asOf };
  }
  for (const [key, [label, unit]] of Object.entries(ASSUMPTIONS)) {   // (the fourth item of each is how it may be typed)
    const raw = t(`o:${key}`);
    if (raw === null) continue;
    if (!raw.trim()) { patch.overrides[key] = null; continue; }
    const prevOv = deal.overrides?.[key];
    if (prevOv && raw.trim() === typedAssumption(unit, prevOv.value)) { patch.overrides[key] = prevOv.value; continue; }   // unchanged: the stored value, exactly
    const r = parseOverride(unit, raw.trim().replace(/%$/, ''), label, ASSUMPTIONS[key][3]);
    if (r.ok) patch.overrides[key] = r.value; else errors.push(r.reason);
  }
  return { patch, errors };
}

// What every box of the form shows for a deal, by field name: the page draws exactly this, and an unchanged save sends it back.
export function formDefaults(deal) {
  const p = deal.property ?? {};
  const f = { form: 'deal', seen: deal.updatedAt, type: p.type ?? '', metro: p.metro ?? '', state: p.metro ? '' : p.state ?? '', name: p.name ?? '', street: p.street ?? '', city: p.city ?? '' };
  if (deal.loan?.interestOnly) f.interestOnly = 'on';
  f.holderKind = deal.loan?.holderKind ?? '';
  for (const fld of FIELDS) {
    const s = getPath(deal, fld.path);
    f[`v:${fld.path}`] = fld.kind === 'status' || fld.kind === 'lien' ? String(s?.value ?? '') : typed(fld.kind, s?.value);
    f[`s:${fld.path}`] = s?.source ?? 'principal_estimate';
    f[`d:${fld.path}`] = s?.asOf ?? '';
  }
  for (const [key, [, unit]] of Object.entries(ASSUMPTIONS)) f[`o:${key}`] = deal.overrides?.[key] ? typedAssumption(unit, deal.overrides[key].value) : '';
  return f;
}
export const STALE_WORDS = 'Someone changed this deal while you were looking. Reload and try again.';

export function createDeal({ dir, by, now = new Date().toISOString(), patch = {} }) {
  const who = need(by, 'Who made the change');
  const id = newDealId();
  const deal = applyPatch(emptyDeal(id, who, now), patch, { by: who, now });
  return { id, deal: writeDeal(dir, deal, { stamp: { at: now, by: who } }) };
}
export function saveInputs({ dir, id, patch, by, now = new Date().toISOString() }) {
  const deal = readOwnDeal(dir, id);
  if (!deal) throw new Error('No such deal.');
  // A form carries the deal's updatedAt as the page was drawn (patch.seen). If the stored deal has moved on, this save would undo someone else's, so it
  // is refused whole. A patch made without a form (no `seen` key) is the caller's own.
  if ('seen' in patch && patch.seen !== deal.updatedAt) throw new Error(STALE_WORDS);
  const next = applyPatch(deal, patch, { by, now });
  if (JSON.stringify(next) === JSON.stringify({ ...deal, updatedAt: next.updatedAt, updatedBy: next.updatedBy })) return { id, changed: false };
  writeDeal(dir, next, { stamp: { at: now, by }, prev: deal });
  return { id, changed: true };
}

// ---- Saving a run -----------------------------------------------------------------------------------------------------------------
// The result is computed here from the stored deal, never taken from the page. A run holds no text from the deal.
// `loans`: the stored CMBS loans (sources/edgar/loans.json), when the unit of work loaded them, for the comparables the frozen grade reads; without them
// the comparables are missing from the grade, said so in it.
export function saveRun({ dir, id, by, now = new Date().toISOString(), rules = loadUnderwriting(), loans = null, loadGrade = loadGradeInputs }) {
  const who = need(by, 'Who saved the run');
  const deal = readOwnDeal(dir, id);
  if (!deal) throw new Error('No such deal.');
  const result = underwrite({ deal, rules, now: today(now) });
  if (result.ok === false) throw new Error(`Nothing to save: ${result.reason}.`);
  const n = (deal.runCount ?? 0) + 1;
  const file = runPath(dir, id, n);
  if (readJson(file, null)) throw new Error('That run number is already taken. Reload the deal and try again.');
  // The grade's place and position parts are frozen with the run (the holder part reads a live bank score and is not): points, bands, components, the
  // grade rule file's content hash and whether it was provisional. It holds no text from the deal.
  // If the grade rules cannot be read or are not valid, the run is still saved (the calculator does not depend on them), without a frozen grade and with a
  // short marker that says why. The marker holds no detail of the file.
  let grade = null, gradeUnavailable = null;
  try {
    const gi = loadGrade();
    const group = loans && deal.property?.metro && deal.property?.type ? compsFor(buildComps({ loans, rules: rules.comps, now: today(now) }), deal.property.metro, deal.property.type) : null;
    grade = freezeGrade({ deal, result, comps: group, compsConfirmed: compsAllConfirmed(rules), minCount: rules.comps.minCount, rules: gi.rules, buybox: gi.buybox, scoring: gi.scoring, now: today(now), rulesHash: gi.rulesHash });
  } catch { gradeUnavailable = GRADE_UNAVAILABLE_MARKER; }
  const run = { schema: SCHEMA, dealId: id, n, ranOn: today(now), at: now, by: who, result, ...(grade ? { grade } : { gradeUnavailable }) };
  writeJson(file, run);
  const bids = Object.values(result.exits ?? {}).filter((e) => e?.ok && e.highestBid > 0).map((e) => e.highestBid);   // a bid at or below zero is not a bid: the list shows "no bid meets the target"
  const at = nextStamp(deal.updatedAt, now);   // the deal's updatedAt after this write: a run is current only while updatedAt equals latest.at
  const latest = { n, ranOn: today(now), at, provisional: result.provisional, exitsWorked: result.exitsWorked ?? 0, bidLow: bids.length ? Math.min(...bids) : null, bidHigh: bids.length ? Math.max(...bids) : null };
  writeDeal(dir, { ...deal, runCount: n, latest }, { stamp: { at: now, by: who }, prev: deal });
  return { id, n, provisional: result.provisional };
}

// ---- Starting from a row the tool already holds -----------------------------------------------------------------------------------
const CMBS_STATUS = Object.freeze({ 0: 'current', A: 'current', B: 'current', 1: 'late_30', 2: 'late_60', 3: 'late_90_plus', 4: 'matured_performing', 5: 'matured_nonperforming' });
const SECTOR_TYPES = Object.freeze({ hospitality: 'hospitality', multifamily: 'multifamily', retail: 'retail' });
const ymdOr = (s, fallback) => (validYmd(s) ? s : fallback);
const positive = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);

export const rowKind = (rowId) => (/^denver:/.test(rowId) ? null : /^cmbs:/.test(rowId) ? 'cmbs' : /^sba504:/.test(rowId) ? 'sba504' : /^[a-z0-9][a-z0-9_-]{0,63}:.+/.test(rowId) ? 'county' : null);

// What each kind of row gives, as { property, sourced: { path: { value, source, asOf } }, notCopied: [plain reasons] }.
// NEVER copied: a party's name (borrower, grantor, owner, holder, servicer), a mailing address, free text, a servicer's comments.
function fromCounty({ dir, rowId, today: t }) {
  const source = rowId.split(':')[0];
  const docs = loadDocuments(dir, source) ?? {};
  const doc = docs[rowId] ?? Object.values(docs).find((d) => d?.id?.toLowerCase() === rowId.toLowerCase());
  if (!doc) throw new Error('That county document is not among the stored documents.');
  const out = { property: {}, sourced: {}, notCopied: [], rowId: doc.id };
  const when = documentDate(doc).date ?? t;
  const asOf = ymdOr(doc.amounts?.unpaidBalance?.asOf, ymdOr(when, t));
  const ub = doc.amounts?.unpaidBalance;
  if (ub?.basis === 'document' && positive(ub.value)) out.sourced['loan.balance'] = { value: Math.round(ub.value * 100) / 100, source: 'public_record', asOf };
  else out.notCopied.push('The document states no unpaid balance.');
  const metro = metroOfCounty(doc.county?.fips);
  if (metro) { out.property.metro = metro.cbsa; out.sourced['property.county'] = { value: String(doc.county.fips), source: 'public_record', asOf: ymdOr(when, t) }; } else if (doc.state) out.property.state = String(doc.state).toUpperCase();
  const addr = String(doc.property?.address ?? '').trim();
  const m = /^(.+?),\s*([^,]+?),\s*([A-Za-z]{2})\s+(\d{5})(?:-\d{4})?$/.exec(addr);
  if (m) {
    const s = textCheck('street', m[1]), c = textCheck('city', m[2]);
    if (s.ok) out.property.street = s.value; else out.notCopied.push('The property\'s street address is not in a form this record accepts.');
    if (c.ok) out.property.city = c.value;
    out.sourced['property.zip'] = { value: m[4], source: 'public_record', asOf: ymdOr(when, t) };   // the five digits only; the four after the dash are dropped
  } else if (addr) {
    const s = textCheck('street', addr);
    if (s.ok) out.property.street = s.value; else out.notCopied.push('The property\'s street address is not in a form this record accepts.');
  }
  const pm = readJson(join(dir, loanParcelsRel(source)), null)?.matches?.[doc.id];
  if (pm?.status === 'matched' && pm.kind === 'commercial' && SECTOR_TYPES[pm.sector]) {
    out.property.type = SECTOR_TYPES[pm.sector];
    const pAsOf = ymdOr(String(pm.checkedAt ?? '').slice(0, 10), t);
    const units = (pm.parcels ?? []).reduce((s, p) => s + (positive(p.units) ?? 0), 0);
    if (pm.sector === 'multifamily' && units > 0) out.sourced['property.size'] = { value: units, source: 'public_record', asOf: pAsOf };
    const value = (pm.parcels ?? []).flatMap((p) => p.codes ?? []).reduce((s, c) => s + (positive(c.value) ?? 0), 0);
    if (value > 0) out.sourced['income.assessorValue'] = { value: Math.round(value * 100) / 100, source: 'public_record', asOf: pAsOf };
  } else out.notCopied.push('The county\'s parcel record does not confirm a hotel, apartment or retail property, so the type is blank.');
  // The bank on the record: the county index (loans/events.json) holds, for each lead, an event per bank with the document's id and the bank's key. When the
  // document has exactly ONE event with relation "current" and its key is a bank certificate, that certificate is copied, as the lender on the record, not
  // confirmed as today's holder, and the holder kind is a bank. None, several, or a key that is not a certificate: nothing is copied.
  const events = Object.values(readJson(join(dir, 'loans', 'events.json'), {}) ?? {}).filter((e) => e && e.documentId === doc.id && e.relation === 'current');
  if (events.length === 1 && /^fdic:\d{1,6}$/.test(String(events[0].key)) && Number(events[0].key.slice(5)) > 0) {
    out.sourced['loan.fdicCert'] = { value: String(Number(events[0].key.slice(5))), source: 'public_record', asOf: ymdOr(events[0].date, ymdOr(when, t)) };
    out.holderKind = 'bank';
    out.notCopied.push('The bank is the lender on the record, not confirmed as today\'s holder.');
  } else out.notCopied.push(events.length === 1 ? 'The lender on the record is not matched to an FDIC bank, so no bank is copied.' : 'No single bank is matched to this notice, so no bank is copied.');
  out.notCopied.push('The notice states no rate, maturity or income, so those are blank. No party\'s name is copied.');
  return out;
}

function fromCmbs({ dir, rowId, today: t }) {
  const loans = readJson(join(dir, 'sources', 'edgar', 'loans.json'), {}) ?? {};
  const loan = loans[rowId];
  if (!loan) throw new Error('That CMBS loan is not among the stored loans.');
  const out = { property: {}, sourced: {}, notCopied: [], rowId };
  const p = (loan.properties ?? []).find((x) => x?.metro && SECTOR_TYPES[x.sector]) ?? (loan.properties ?? []).find((x) => x?.metro) ?? (loan.properties ?? [])[0];
  if (!p) throw new Error('That loan has no property on file.');
  if ((loan.properties ?? []).length > 1) out.notCopied.push(`The loan has ${loan.properties.length} properties; the first in a target metro was copied.`);
  const asOf = ymdOr(loan.period, t);
  const put = (path, value, a = asOf) => { if (value !== null && value !== undefined) out.sourced[path] = { value, source: 'cmbs_filing', asOf: a }; };
  if (SECTOR_TYPES[p.sector]) out.property.type = SECTOR_TYPES[p.sector]; else out.notCopied.push('The property is mixed use or another type, so the type is blank.');
  const n = textCheck('name', p.name), c = textCheck('city', p.city);
  if (n.ok && n.value) out.property.name = n.value; else if (p.name) out.notCopied.push('The property\'s name is not in a form this record accepts.');
  if (c.ok && c.value) out.property.city = c.value;
  if (p.metro?.cbsa && metroOf(p.metro.cbsa)) out.property.metro = p.metro.cbsa; else if (/^[A-Za-z]{2}$/.test(p.state ?? '')) out.property.state = p.state.toUpperCase();
  const size = positive(p.sector === 'retail' ? p.squareFeet : p.units);
  if (size && Number.isInteger(size)) put('property.size', size);
  if (/^\d{5}$/.test(String(p.zip ?? ''))) put('property.zip', p.zip);
  const fips = p.metro?.cbsa ? countyFips(p.state, p.county) : null;
  if (fips && metroOfCounty(fips)?.cbsa === p.metro.cbsa) put('property.county', fips);
  if (Number.isInteger(p.yearBuilt) && p.yearBuilt >= 1800 && p.yearBuilt <= Number(t.slice(0, 4)) + 3) put('property.yearBuilt', p.yearBuilt);
  const bal = positive(loan.balance);
  if (bal) put('loan.balance', Math.round(bal * 100) / 100); else out.notCopied.push('The filing gives no current balance.');
  const rate = positive(loan.rate);
  if (rate) { const r = rate > 1 ? rate / 100 : rate; if (r > 0 && r <= 0.25) put('loan.rate', Number(r.toFixed(8))); else out.notCopied.push('The filing\'s interest rate is outside what this record accepts.'); }
  const mat = ymdOr(loan.postModificationMaturity, ymdOr(loan.maturity, null));
  if (mat) put('loan.maturity', mat);
  const status = CMBS_STATUS[loan.paymentStatus?.code];
  if (status) put('loan.paymentStatus', status);
  if (typeof p.noi === 'number' && Number.isFinite(p.noi) && p.noi !== 0) { put('income.noi', Math.round(p.noi * 100) / 100); out.notCopied.push('The filing\'s net operating income is "the most recent", and may not be a full year: check it.'); }
  const occ = occupancyShare(p.occupancy);
  if (occ !== null) put('income.occupancy', Number(occ.toFixed(6)));
  const val = positive(p.valuation);
  if (val) put('income.cmbsValuation', Math.round(val * 100) / 100, ymdOr(p.valuationDate, asOf));
  out.notCopied.push('The filing gives no lien position, street address or owner. None is copied.');
  return out;
}

function fromSba({ dir, rowId, today: t }) {
  const loans = readJson(join(dir, 'sba504', 'loans.json'), {}) ?? {};
  const l = loans[rowId];
  if (!l) throw new Error('That SBA 504 loan is not among the stored loans.');
  const out = { property: {}, sourced: {}, notCopied: [], rowId };
  if (l.sector && SECTOR_TYPES[l.sector]) out.property.type = SECTOR_TYPES[l.sector];
  if (l.metro?.cbsa && metroOf(l.metro.cbsa)) out.property.metro = l.metro.cbsa; else if (/^[A-Za-z]{2}$/.test(l.projectState ?? '')) out.property.state = l.projectState.toUpperCase();
  const fm = positive(l.firstMortgageDollars);
  if (fm) out.sourced['loan.balance'] = { value: Math.round(fm * 100) / 100, source: 'sba_504', asOf: ymdOr(l.approvalDate, t) };
  out.sourced['loan.lien'] = { value: 'first', source: 'sba_504', asOf: ymdOr(l.approvalDate, t) };
  out.notCopied.push('The balance is the bank\'s first mortgage as approved, not today\'s balance: correct it.');
  out.notCopied.push('The street, the ZIP code and the county are not copied: the file\'s address can be the owner\'s mailing address. No name is copied.');
  out.notCopied.push('The file has no rate, maturity, income or bank certificate.');
  return out;
}

export function startFromRow({ dir, rowId, by, now = new Date().toISOString() }) {
  const who = need(by, 'Who started the deal');
  const row = need(rowId, 'A row id');
  if (!/^[A-Za-z0-9:_./-]{1,160}$/.test(row)) throw new Error('That is not a row id this tool can start a deal from.');
  const kind = rowKind(row);
  if (!kind) throw new Error('That is not a row id this tool can start a deal from.');
  const id = newDealId(row);
  // "No file" is the only case that creates. A file that is not this deal's record (a string, a number, zero, true, false, null, a list, text that is not JSON, or
  // another deal's record) is refused in the plain sentence and left exactly as it is: it is never read as absent and never overwritten.
  const existing = readOwnDeal(dir, id);
  if (existing) return { id, existing: true, created: false, notCopied: [] };
  const t = today(now);
  const got = kind === 'county' ? fromCounty({ dir, rowId: row, today: t }) : kind === 'cmbs' ? fromCmbs({ dir, rowId: row, today: t }) : fromSba({ dir, rowId: row, today: t });
  let deal = emptyDeal(id, who, now, { kind, rowId: got.rowId });
  const sourced = Object.fromEntries(Object.entries(got.sourced).map(([p, v]) => [p, v]));
  deal = applyPatch(deal, { property: got.property, sourced, ...(kind === 'cmbs' ? { holderKind: 'trust' } : got.holderKind ? { holderKind: got.holderKind } : {}) }, { by: who, now });   // a CMBS loan is held by a trust; a county notice's one matched bank is a bank
  // The copied numbers carry the row's id.
  for (const path of Object.keys(sourced)) setPath(deal, path, { ...getPath(deal, path), rowId: got.rowId });
  validateDeal(deal, { catalogue: ASSUMPTIONS });
  writeDeal(dir, deal, { stamp: { at: now, by: who } });
  return { id, existing: false, created: true, kind, copied: Object.keys(sourced), notCopied: got.notCopied };
}

// ---- Seeing a deal ----------------------------------------------------------------------------------------------------------------
// The list row: the deal's own numbers and a live base value and loan-to-value, with the bids of the latest SAVED run.
// `result`: the calculator's result for this deal today, when the caller already has it (the list works it out once per deal and shares it with the grade).
export function summaryOf(deal, { rules = loadUnderwriting(), now, result = null }) {
  const r = result ?? underwrite({ deal, rules, now });
  return {
    id: deal.id, stage: stageOfDeal(deal), type: deal.property?.type ?? null, metro: deal.property?.metro ? metroOf(deal.property.metro)?.label ?? null : null, state: deal.property?.state ?? null,
    balance: deal.loan?.balance?.value ?? null,
    baseValue: r.values?.baseValue?.ok ? r.values.baseValue.base : null,
    ltv: r.position?.ltv?.ok ? r.position.ltv.ltv : null,
    latest: deal.latest ?? null,
  };
}

// ---- Moving a deal between stages ---------------------------------------------------------------------------------------------------------------------------
// One move, in a unit of work over the one deal. It changes only `stage` and `moves` and writes the record WITHOUT moving updatedAt or updatedBy (the one
// named exception, see writeDeal). The order of checks, which a retry after a conflict repeats on the fresh copy: already at `to` (no write, and it says who
// moved it and when); the stage is not the one the principal saw (`expectFrom`); the deal's updatedAt is not the one the page was drawn from (`seen`: the
// grade on the card may have changed); then the rules of the move itself. `by` is the signed-in principal's name from the server, never a form value.
// `gradeIncomplete`: the grade worked out in the same request is not graded (or could not be read).
export function moveDeal({ dir, id, to, reason = null, expectFrom, seen, flags = [], by, now = new Date().toISOString(), checks = null, gradeIncomplete = false }) {
  const who = need(by, 'Who moved the deal');
  const deal = readOwnDeal(dir, id);
  if (!deal) throw new Error('No such deal.');
  if (historyProblem(deal)) throw new Error(`${historyProblem(deal)} It cannot be moved, and nothing was changed.`);
  const stage = stageOfDeal(deal);
  if (!STAGES.includes(to)) throw new Error('That is not a stage.');
  const moves = Array.isArray(deal.moves) ? deal.moves : [];
  if (stage === to) { const last = moves.at(-1) ?? null; return { id, moved: false, already: true, to, by: last?.by ?? null, at: last?.at ?? null }; }
  if (expectFrom !== stage) throw new Error(`Someone moved this deal to ${STAGE_LABELS[stage]} while you were looking. Reload and try again.`);
  if (seen !== deal.updatedAt) throw new Error(STALE_WORDS);
  const r = checkMove({ deal, to, reason: reason || null, flags, checks: checks ?? checksOf(null), gradeIncomplete });
  if (!r.ok) throw new Error(r.why);
  if (moves.length >= MAX_MOVES) throw new Error(`A deal can hold at most ${MAX_MOVES} moves. This one is full.`);
  const move = { at: now, by: who, from: stage, to, reason: reason || null, run: deal.latest?.n ?? null, flags: r.flags };
  const next = { ...deal, stage: to, moves: [...moves, move] };
  validateDeal(next, { catalogue: ASSUMPTIONS });
  writeDeal(dir, next, { stamp: null, move: STAGE_MOVE });   // no stamp: a move is the one write that leaves updatedAt alone
  return { id, moved: true, from: stage, to };
}
