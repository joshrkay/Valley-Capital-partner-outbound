// Hotel brands (PRD E22, the "brand" route; docs/sba-504.md): the rule file brands.json and the small, pure helpers around the franchise
// names the SBA's 504 file gives.
//
// WHY. A hotel franchisor sees trouble at a franchised hotel early and usually has a letter agreement with the hotel's lender; whoever buys the
// lender's note needs the brand's consent to keep the flag. So a brand's franchise lender-relations or development team is a way in to the
// banks that lend on its hotels. The SBA 504 file names the franchise on most hotel loans, so the route is built from counts the engine
// already stores per bank (sba504/banks/fdic-<cert>.json, written by buildSba504Index).
//
// THE RULE FILE (brands.json), in the style of events.json: a list of brand FAMILIES. Each has a name, the parent company to approach, the exact
// franchise names it covers, the public page where a principal confirmed the parent and the day they checked, and a note. The file names
// COMPANIES, never people: an unknown field is refused, so no contact can be pasted in. A URL that suggests a login, a portal, a members-only
// page or a tracking parameter is refused (the same check as events.json). A franchise name under two families is refused. An entry whose
// note carries [CONFIRM] is a PLACEHOLDER: checked on load, never used.
//
// MATCHING is the engine's own normalised equality on the WHOLE franchise string (franchiseKey: letters and digits, case ignored). The SBA's
// file often gives one field that lists several variants of a brand, separated by "/", "-" or ",", and the same brand under several such
// strings. A string is never split and never matched on a part of it: a family lists every whole string it covers.
//
// Like events.json, nothing here fetches anything, and nothing here is read by a model-facing action.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO } from './paths.mjs';
import { readJson } from './store.mjs';
import { paperFileId } from './paper.mjs';
import { urlProblem } from './events.mjs';

export const FAMILY_FIELDS = new Set(['_note', 'id', 'name', 'parent', 'franchiseNames', 'sourceUrl', 'checkedOn', 'note']);
const MAX_FAMILIES = 60, MAX_NAMES = 500, MAX_NAME_LENGTH = 400;

// The same normal form the SBA 504 search's brand filter uses (src/sba504.mjs nameKey): letters and digits only, in capitals.
export const franchiseKey = (v) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
// What a franchise name may hold: letters, digits and ordinary punctuation; the SBA's strings can be long.
const NAME_CHARS = /^[A-Za-z0-9][A-Za-z0-9 .,&'()/:+*!#%-]*$/;
const COMPANY = /^[A-Za-z0-9][A-Za-z0-9 .,&'()/:+-]{0,119}$/;
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const EMAIL_OR_PHONE = /[^\s@]+@[^\s@]+\.[a-z]{2,}|(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\b\d{3})[\s.-]\d{3}[\s.-]\d{4}\b/i;

// A placeholder waits for a principal: [CONFIRM] anywhere in the entry, its note included.
export const isPlaceholder = (f) => /\[CONFIRM/i.test(JSON.stringify(f ?? {}));

// Every problem with the file, as plain sentences.
export function validateBrands(raw) {
  const errors = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return ['the file is not an object'];
  for (const k of Object.keys(raw)) if (!k.startsWith('_') && k !== 'families') errors.push(`unknown field "${k}"`);
  if (!Array.isArray(raw.families)) return [...errors, 'families: a list of brand families'];
  if (raw.families.length > MAX_FAMILIES) errors.push(`families: at most ${MAX_FAMILIES}; the list is meant to be short`);
  const ids = new Set(), names = new Map();
  raw.families.forEach((f, i) => {
    if (!f || typeof f !== 'object' || Array.isArray(f)) { errors.push(`family ${i + 1}: an object`); return; }
    const id = String(f.id ?? '');
    if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(id)) errors.push(`family id "${id}" (family ${i + 1}): lowercase letters, digits and hyphens`);
    else if (ids.has(id)) errors.push(`family id "${id}" is used twice`);
    ids.add(id);
    const at = id || `family ${i + 1}`;
    for (const k of Object.keys(f)) if (!FAMILY_FIELDS.has(k)) errors.push(`${at}: unknown field "${k}": the file names companies (name, parent, franchise names, the source and the day it was checked), never a person`);
    if (f._note !== undefined && typeof f._note !== 'string') errors.push(`${at}: _note is text`);
    if (typeof f.name !== 'string' || !COMPANY.test(f.name.trim())) errors.push(`${at}: name is the brand family's name (up to 120 characters of letters, digits and ordinary punctuation)`);
    if (typeof f.parent !== 'string' || !COMPANY.test(f.parent.trim())) errors.push(`${at}: parent is the parent company to approach (up to 120 characters of letters, digits and ordinary punctuation)`);
    if (typeof f.note !== 'string' || !f.note.trim() || f.note.length > 1500) errors.push(`${at}: a note (up to 1500 characters)`);
    for (const k of ['name', 'parent', 'note', '_note']) if (typeof f[k] === 'string' && EMAIL_OR_PHONE.test(f[k])) errors.push(`${at}: ${k} holds an email address or a phone number: the file names companies, never a way to reach a person`);
    const live = !isPlaceholder(f);
    if (!Array.isArray(f.franchiseNames) || (live && !f.franchiseNames.length)) errors.push(`${at}: franchiseNames lists the exact franchise names the family covers, each as the SBA's file gives it${live ? ' (a confirmed family needs at least one)' : ''}`);
    else {
      if (f.franchiseNames.length > MAX_NAMES) errors.push(`${at}: at most ${MAX_NAMES} franchise names`);
      for (const n of f.franchiseNames) {
        if (typeof n !== 'string' || !n.trim() || n.length > MAX_NAME_LENGTH || !NAME_CHARS.test(n.trim())) { errors.push(`${at}: franchise name "${String(n).slice(0, 60)}" is not a name (up to ${MAX_NAME_LENGTH} characters of letters, digits and ordinary punctuation)`); continue; }
        const key = franchiseKey(n);
        if (!key) { errors.push(`${at}: franchise name "${n.slice(0, 60)}" has no letters or digits`); continue; }
        if (names.has(key) && names.get(key) !== at) errors.push(`${at}: franchise name "${n.slice(0, 60)}" is also listed under ${names.get(key)}: a name belongs to one family`);
        else if (names.get(key) === at) errors.push(`${at}: franchise name "${n.slice(0, 60)}" is listed twice`);
        names.set(key, at);
      }
    }
    if (f.sourceUrl === null || f.sourceUrl === undefined) { if (live) errors.push(`${at}: a confirmed family needs the public page where a principal confirmed the parent (sourceUrl)`); }
    else { const why = urlProblem(f.sourceUrl); if (why) errors.push(`${at}: sourceUrl "${String(f.sourceUrl).slice(0, 120)}" ${why}`); }
    if (f.checkedOn === null || f.checkedOn === undefined) { if (live) errors.push(`${at}: a confirmed family needs checkedOn, the day a principal checked the parent`); }
    else if (!isDate(f.checkedOn)) errors.push(`${at}: checkedOn is the day a principal confirmed the parent, YYYY-MM-DD, or null`);
  });
  return errors;
}

// The file, checked. { families: [{ ...entry, confirmed }] }, every family kept (a placeholder is marked, not dropped). Throws on any problem.
export function parseBrands(raw) {
  const errors = validateBrands(raw);
  if (errors.length) throw new Error(`brands.json: ${errors.join('; ')}`);
  return { families: raw.families.map((f) => ({ ...structuredClone(f), name: f.name.trim(), parent: f.parent.trim(), franchiseNames: f.franchiseNames.map((n) => n.trim()), confirmed: !isPlaceholder(f) })) };
}
export function loadBrands(root = REPO) { return parseBrands(JSON.parse(readFileSync(join(root, 'brands.json'), 'utf8'))); }

// franchiseKey -> the CONFIRMED family that lists it. Placeholders are never in it.
export function familyIndex(brands) {
  const m = new Map();
  for (const f of brands?.families ?? []) if (f.confirmed) for (const n of f.franchiseNames) m.set(franchiseKey(n), f);
  return m;
}

// ---- Counts by franchise name (what the per-bank SBA 504 file stores) -----------------------------------------------------------------
// Loans (the standing view's hotel loans of one bank, or of every bank) grouped by franchise name as the SBA's file gives it (equal under
// franchiseKey; the name kept is the first in order, so the result does not depend on the order of the loans). Counts and dollars only: no
// address, no borrower, no loan id.
const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
export function brandCounts(loans) {
  const groups = new Map();
  const none = { projects: 0, firstMortgageDollars: 0 };
  for (const l of loans) {
    const dollars = l.firstMortgageDollars ?? 0;
    const name = String(l.franchise?.name ?? '').replace(/\s+/g, ' ').trim();
    const key = franchiseKey(name);
    if (!key) { none.projects++; none.firstMortgageDollars += dollars; continue; }
    const g = groups.get(key) ?? { names: [], projects: 0, firstMortgageDollars: 0 };
    g.names.push(name); g.projects++; g.firstMortgageDollars += dollars;
    groups.set(key, g);
  }
  const byFranchise = [...groups.values()].map((g) => ({ name: g.names.sort(byName)[0], projects: g.projects, firstMortgageDollars: g.firstMortgageDollars }))
    .sort((a, b) => (b.firstMortgageDollars - a.firstMortgageDollars) || byName(a.name, b.name));
  return { byFranchise, noFranchise: none };
}

// ---- The per-bank file's brand counts, read by the routes action ------------------------------------------------------------------------
// The one document a routes action may read from the SBA 504 data: that bank's own file, sba504/banks/fdic-<cert>.json (src/uow.mjs
// routesLoads). Never the loans, the base, a saved search or the review list.
const FDIC_KEY = /^fdic:\d+$/;
export const bankFileRel = (key) => (FDIC_KEY.test(String(key ?? '')) ? `sba504/banks/${paperFileId(key)}.json` : null);

export const NEEDS_REFRESH = 'The stored SBA 504 data for this bank was written before brand counts were kept, so there is no brand route. The SBA 504 data needs a refresh: outbound sba504 match rebuilds the bank files from the stored loans without a download (or refresh it from the SBA on the SBA 504 page).';
export const NO_BANK_FILE = 'No SBA 504 file is stored for this bank, so there is no brand route.';
export const NOT_FDIC = 'The brand route is built only for a bank with an FDIC certificate.';
export const NO_BRANDS = 'The bank\'s stored SBA 504 file names no franchise on its hotel loans, so there is no brand route.';

// { status: 'ok' | 'not-fdic' | 'no-file' | 'needs-refresh' | 'none', asOf, file: the brand counts or null, note }
export function readBankBrands({ dir, key }) {
  const rel = bankFileRel(key);
  if (!rel) return { status: 'not-fdic', asOf: null, brands: null, note: NOT_FDIC };
  const doc = readJson(join(dir, ...rel.split('/')), null);
  if (!doc) return { status: 'no-file', asOf: null, brands: null, note: NO_BANK_FILE };
  if (!doc.brands || !Array.isArray(doc.brands.byFranchise)) return { status: 'needs-refresh', asOf: doc.asOf ?? null, brands: null, note: NEEDS_REFRESH };
  if (!doc.brands.byFranchise.length) return { status: 'none', asOf: doc.asOf ?? null, brands: doc.brands, note: NO_BRANDS };
  return { status: 'ok', asOf: doc.asOf ?? null, brands: doc.brands, note: null };
}

// ---- The roll-up across banks (outbound sba504 brands; the web page's table) --------------------------------------------------------
// `loans`: the standing loans, each with `bank` (the matched bank's key, or null) as withBanks gives. One line per franchise name as the SBA
// gives it, each whole string once: hotels, first-mortgage dollars as approved, the number of matched banks holding them, and the confirmed
// family that covers it (or null). Largest dollars first. Placeholder families do not cover a name.
export function brandRollup(loans, brands) {
  const index = familyIndex(brands);
  const groups = new Map();
  let none = { projects: 0, firstMortgageDollars: 0 };
  for (const l of loans) {
    const dollars = l.firstMortgageDollars ?? 0;
    const name = String(l.franchise?.name ?? '').replace(/\s+/g, ' ').trim();
    const key = franchiseKey(name);
    if (!key) { none = { projects: none.projects + 1, firstMortgageDollars: none.firstMortgageDollars + dollars }; continue; }
    const g = groups.get(key) ?? { names: [], projects: 0, firstMortgageDollars: 0, banks: new Set() };
    g.names.push(name); g.projects++; g.firstMortgageDollars += dollars;
    if (l.bank) g.banks.add(l.bank);
    groups.set(key, g);
  }
  const rows = [...groups.entries()].map(([key, g]) => {
    const fam = index.get(key) ?? null;
    return { name: g.names.sort(byName)[0], projects: g.projects, firstMortgageDollars: g.firstMortgageDollars, banks: g.banks.size, family: fam ? { id: fam.id, name: fam.name, parent: fam.parent } : null, covered: !!fam };
  }).sort((a, b) => (b.banks - a.banks) || (b.firstMortgageDollars - a.firstMortgageDollars) || byName(a.name, b.name));
  const families = new Map();
  for (const r of rows) if (r.family) { const e = families.get(r.family.id) ?? { ...r.family, names: 0, projects: 0, firstMortgageDollars: 0, banks: new Set() }; e.names++; e.projects += r.projects; e.firstMortgageDollars += r.firstMortgageDollars; families.set(r.family.id, e); }
  // The banks per family need the loans again (a bank may hold two names of one family).
  const famBanks = new Map();
  for (const l of loans) { const f = index.get(franchiseKey(l.franchise?.name)); if (f && l.bank) famBanks.set(f.id, (famBanks.get(f.id) ?? new Set()).add(l.bank)); }
  const familyRows = [...families.values()].map((e) => ({ id: e.id, name: e.name, parent: e.parent, names: e.names, projects: e.projects, firstMortgageDollars: e.firstMortgageDollars, banks: famBanks.get(e.id)?.size ?? 0 }))
    .sort((a, b) => (b.banks - a.banks) || (b.firstMortgageDollars - a.firstMortgageDollars) || byName(a.id, b.id));
  const withBrand = new Set(), allBanks = new Set();
  for (const l of loans) if (l.bank) { allBanks.add(l.bank); if (franchiseKey(l.franchise?.name)) withBrand.add(l.bank); }
  return { rows, families: familyRows, banks: allBanks.size, banksWithBrand: withBrand.size, projects: loans.length, noFranchise: none, distinct: rows.length, withFranchise: rows.reduce((n, r) => n + r.projects, 0), uncovered: rows.filter((r) => !r.covered).length };
}

export const clip = (s, n = 90) => (String(s).length <= n ? String(s) : `${String(s).slice(0, n - 1).trimEnd()}…`);

// ---- The labels that travel with a census of franchise names (also the per-bank file's notes: src/sba504.mjs LABELS) ----------------------
export const CENSUS_LABELS = Object.freeze({
  asApproved: 'Amounts are as approved, not current balances: the file gives the first mortgage as it stood when the SBA approved the project, and says nothing of what has been paid since.',
  lenderAtApproval: 'The lender is the one named at approval. It may since have sold the loan, or the borrower may have refinanced it away.',
  franchise: 'The franchise is as the SBA\'s file records it, a long string that may list several variants of one brand. A hotel may have changed flag since.',
});

// ---- The brands of one bank, as route units ---------------------------------------------------------------------------------------------
// `byFranchise`: the bank file's counts. One unit per CONFIRMED family that covers any of the names (its names rolled up, the parent named),
// and one per franchise name no confirmed family covers, as the SBA's file gives it. Largest dollars first, then by name.
export function brandUnits(byFranchise, brands) {
  const index = familyIndex(brands);
  const units = new Map();
  for (const b of byFranchise ?? []) {
    const key = franchiseKey(b.name);
    if (!key) continue;
    const fam = index.get(key) ?? null;
    const uk = fam ? `family:${fam.id}` : `name:${key}`;
    const u = units.get(uk) ?? { key: uk, family: fam ? fam.id : null, name: fam ? fam.name : b.name, parent: fam ? fam.parent : null, franchiseNames: [], hotels: 0, firstMortgageDollars: 0 };
    u.franchiseNames.push(b.name); u.hotels += b.projects ?? 0; u.firstMortgageDollars += b.firstMortgageDollars ?? 0;
    units.set(uk, u);
  }
  return [...units.values()].map((u) => ({ ...u, franchiseNames: u.franchiseNames.sort(byName) }))
    .sort((a, b) => (b.firstMortgageDollars - a.firstMortgageDollars) || byName(a.key, b.key));
}
