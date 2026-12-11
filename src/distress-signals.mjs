// Track 1 Sourcing — distress signals (docs/distress-signals.md, distress-signals.json).
// The classic early tells that a commercial borrower is in trouble before the lender lists the loan: unpaid property tax (the tax lien
// primes the first mortgage, so the lender must advance), a mechanics' lien (capex stalled), a lis pendens, a notice of default or of
// trustee's sale (a hard date), a receivership (the lender is already enforcing) and, weakly, an open code case.
//
// This file: the rules, one normalized signal record, tolerant CSV readers per signal type, and the importer into the private store
// (signals/<county fips>.json). Matching to leads and stacking live in src/distress-signals-match.mjs; the one fetch adapter lives in
// src/sources/distress.mjs. Pure code: no network, no LLM.
//
// PEOPLE. These rolls list natural persons. This platform targets commercial entities only, so a row whose owner is not an entity is
// DROPPED before anything is stored, and a lien claimant, plaintiff or receiver who is a natural person is blanked. Nothing about a
// dropped row is kept: not a name, not an address, only a count. An owner's mailing address is never read.
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { REPO, insideRepo } from './paths.mjs';
import { readJson, writeJson, audit } from './store.mjs';
import { parseCsvRows } from './csv.mjs';
import { resolveCounty } from './sourcing.mjs';

export const SIGNALS_DIR_REL = 'signals';
export const SIGNAL_TYPES = Object.freeze(['tax_delinquency', 'mechanics_lien', 'lis_pendens', 'trustee_sale_notice', 'receivership', 'code_violation']);
export const ACCESS_STATUSES = Object.freeze(['open_data_download', 'manual_export', 'paid_only', 'unverified']);
export const URGENCIES = Object.freeze(['low', 'medium', 'high', 'urgent']);
// Why a row was not stored. Counts only; the row itself is gone.
export const DROP_REASONS = Object.freeze([
  'natural_person', 'no_owner_entity', 'not_commercial', 'class_unknown', 'no_identifier', 'bad_date', 'future_date',
  'missing_amount', 'implausible_amount', 'duplicate_in_file',
]);
const MAX_TEXT = 200;
const MIN_APN_CHARS = 4;
const HEADER_SCAN_ROWS = 10;      // an export often opens with a title and a run date before the header row
const MIN_HEADER_FIELDS = 2;
const DAY_MS = 86400000;

// ---- 1. Rules --------------------------------------------------------------------------------------------------------------------

export function validateSignalRules(rules) {
  const fail = (why) => { throw new Error(`distress-signals.json: ${why}`); };
  if (!rules || rules.schema !== 1) fail('schema must be 1.');
  for (const type of SIGNAL_TYPES) {
    const s = rules.signals?.[type];
    if (!s) fail(`signal "${type}" is missing.`);
    if (!Number.isFinite(s.weight) || s.weight < 0) fail(`${type}.weight must be a number.`);
    if (!Number.isInteger(s.freshDays) || s.freshDays <= 0) fail(`${type}.freshDays must be a whole number of days.`);
    if (!URGENCIES.includes(s.urgency)) fail(`${type}.urgency must be one of ${URGENCIES.join(', ')}.`);
    if (!rules.channels?.[s.channel]) fail(`${type}.channel "${s.channel}" is not a known channel.`);
    const a = s.amount;
    if (!a || !Number.isFinite(a.minUsd) || !Number.isFinite(a.maxUsd) || a.minUsd > a.maxUsd) fail(`${type}.amount needs minUsd <= maxUsd.`);
  }
  const st = rules.stack;
  if (!st || !['maturityWithinDays', 'maturityWeight', 'repeatWeight', 'maxRepeatsCounted', 'classicBonus', 'maxScore', 'leadMinScore'].every((k) => Number.isFinite(st[k]))) fail('stack is incomplete.');
  if (!Number.isFinite(st.tiers?.elevated) || !Number.isFinite(st.tiers?.strong)) fail('stack.tiers needs elevated and strong.');
  for (const list of ['entityWords', 'corporateSuffixes', 'personalMarkers']) if (!Array.isArray(rules[list]) || !rules[list].length) fail(`${list} must be a list.`);
  for (const [fips, c] of Object.entries(rules.counties ?? {})) {
    for (const channel of Object.keys(rules.channels)) {
      const row = c.access?.[channel];
      if (!row || !ACCESS_STATUSES.includes(row.status)) fail(`county ${fips} ${channel}: status must be one of ${ACCESS_STATUSES.join(', ')}.`);
    }
  }
  // An adapter exists only for a source positively confirmed as open bulk data. Anything else here is a mistake in the file.
  for (const [id, a] of Object.entries(rules.adapters ?? {})) {
    const row = rules.counties?.[a.county]?.access?.[rules.signals[a.signalType]?.channel];
    if (!row || row.status !== 'open_data_download' || row.verified !== true || row.adapter !== id) fail(`adapter "${id}" points at a source that is not a verified open_data_download naming it.`);
    if (!/^https:\/\//.test(a.url ?? '') || !Array.isArray(a.hosts) || !a.hosts.includes(new URL(a.url).host)) fail(`adapter "${id}" needs an https url on one of its hosts.`);
  }
  return rules;
}

export const loadSignalRules = (root = REPO) => validateSignalRules(JSON.parse(readFileSync(join(root, 'distress-signals.json'), 'utf8')));
const loadMetros = (root = REPO) => JSON.parse(readFileSync(join(root, 'metros.json'), 'utf8')).metros ?? [];

// The access row for one county and signal type. A county that was not researched is unverified, never assumed open.
export function signalAccess({ rules, county, signalType }) {
  if (!SIGNAL_TYPES.includes(signalType)) throw new Error(`Unknown signal type "${signalType}". Use one of: ${SIGNAL_TYPES.join(', ')}.`);
  const channel = rules.signals[signalType].channel;
  const row = rules.counties?.[county]?.access?.[channel];
  return row ? { ...row, channel } : { status: 'unverified', verified: false, basis: 'not_checked', channel, source: null, url: null, howTo: 'This county was not researched. A principal exports the list by hand and imports it.' };
}

// ---- 2. Small readers ------------------------------------------------------------------------------------------------------------

const isYmd = (x) => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x) && new Date(`${x}T00:00:00Z`).toISOString().slice(0, 10) === x;
export function ymdOf(now) {
  const s = now instanceof Date ? (Number.isNaN(now.getTime()) ? null : now.toISOString().slice(0, 10)) : now;
  if (!isYmd(s)) throw new Error('now must be a Date or a YYYY-MM-DD date.');
  return s;
}
export const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
export const addDays = (ymd, days) => new Date(Date.parse(`${ymd}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

// 2026-11-03, 2026-11-03T08:00:00, 11/3/2026, 11-03-2026 and 20261103. Anything else is unknown, never guessed.
export function parseDate(text) {
  const s = String(text ?? '').trim();
  if (!s) return null;
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/.exec(s);
  const us = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:\s.*)?$/.exec(s);
  const packed = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  const parts = iso ? [iso[1], iso[2], iso[3]] : us ? [us[3], us[1], us[2]] : packed ? [packed[1], packed[2], packed[3]] : null;
  if (!parts) return null;
  const ymd = `${parts[0]}-${parts[1].padStart(2, '0')}-${parts[2].padStart(2, '0')}`;
  return isYmd(ymd) ? ymd : null;
}

// "$12,345.67", "12345.67", "(1,200.00)". undefined = no value in the cell; null = a value that is not a number.
export function parseMoney(text) {
  if (typeof text === 'number') return Number.isFinite(text) ? text : null;
  let s = String(text ?? '').trim();
  if (!s) return undefined;
  if (/^\(.*\)$/.test(s)) s = `-${s.slice(1, -1)}`;
  s = s.replace(/[$\s]|USD/gi, '');
  if (!/^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(s)) return null;
  return Number(s.replace(/,/g, ''));
}

// A parcel number as a matching key: letters and digits only. Dashes, dots and spaces differ between a treasurer and an assessor.
export function normalizeApn(text) {
  const s = String(text ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return s.length >= MIN_APN_CHARS ? s : null;
}

const plain = (text) => {
  const s = String(text ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, MAX_TEXT) : null;
};

// ---- 3. Entity or person ---------------------------------------------------------------------------------------------------------

const FOLDS = Object.freeze([
  [/\bLIMITED LIABILITY LIMITED PARTNERSHIP\b/g, 'LLLP'], [/\bLIMITED LIABILITY (?:COMPANY|CO)\b/g, 'LLC'], [/\bLIMITED LIABILITY PARTNERSHIP\b/g, 'LLP'],
  [/\bLIMITED PARTNERSHIP\b/g, 'LP'], [/\bINCORPORATED\b/g, 'INC'], [/\bCORPORATION\b/g, 'CORP'], [/\bCOMPANY\b/g, 'CO'], [/\bLIMITED\b/g, 'LTD'],
  [/\bNATIONAL ASSOCIATION\b/g, 'NA'], [/\bET UX\b/g, 'ETUX'], [/\bET VIR\b/g, 'ETVIR'], [/\bET AL\b/g, 'ETAL'], [/\bCO TRUSTEE\b/g, 'COTRUSTEE'],
]);

// A name as whole words, legal forms folded to one spelling: "Sunrise Hotel, L.L.C." and "SUNRISE HOTEL LIMITED LIABILITY COMPANY" agree.
// Only a run of THREE or more single letters is joined ("L L C"): two initials after a surname ("DOE L P") must not become a company.
export function entityTokens(name) {
  let s = String(name ?? '').toUpperCase().replace(/&/g, ' AND ').replace(/[.'’]/g, '').replace(/[^A-Z0-9]+/g, ' ').trim();
  s = s.replace(/\b(?:[A-Z] ){2,3}[A-Z]\b/g, (run) => run.replace(/ /g, ''));
  for (const [pattern, to] of FOLDS) s = s.replace(pattern, to);
  return s ? s.split(' ') : [];
}

// The key two records of one owner share. "THE" and "AND" carry nothing.
export function entityKey(name) {
  const key = entityTokens(name).filter((t) => t !== 'THE' && t !== 'AND').join('');
  return key || null;
}

// 'entity' | 'person' | 'none'. Fails closed: a name with no entity word is a person as far as this platform is concerned.
export function classifyOwner(name, rules) {
  const tokens = entityTokens(name);
  if (!tokens.length) return 'none';
  const entityWords = tokens.filter((t) => rules.entityWords.includes(t));
  if (!entityWords.length) return 'person';
  const corporate = tokens.some((t) => rules.corporateSuffixes.includes(t));
  if (corporate) return 'entity';
  const withoutRealEstate = tokens.join(' ').replace(/\bREAL ESTATE\b/g, ' ').split(' ').filter(Boolean);
  if (withoutRealEstate.some((t) => rules.personalMarkers.includes(t))) return 'person';
  if (entityWords.every((t) => t === 'TRUST') && rules.keepBareTrusts !== true) return 'person';
  return 'entity';
}

const hasPhrase = (text, phrases) => phrases.some((p) => new RegExp(`(?:^|[^A-Z])${p.replace(/[-\s]+/g, '[-\\s]+')}(?:[^A-Z]|$)`).test(text));

// 'commercial' | 'not_commercial' | 'unknown' from the export's land-use or class TEXT. A bare county code is unknown.
export function classifyPropertyClass(text, rules) {
  const s = String(text ?? '').toUpperCase().trim();
  if (!s) return 'unknown';
  if (hasPhrase(s, rules.commercialClass.include)) return 'commercial';
  if (hasPhrase(s, rules.commercialClass.exclude)) return 'not_commercial';
  return 'unknown';
}

export function sectorOfClass(text, rules) {
  const s = String(text ?? '').toUpperCase();
  return Object.entries(rules.commercialClass.sectors).find(([, words]) => hasPhrase(s, words))?.[0] ?? null;
}

// ---- 4. One normalized signal ----------------------------------------------------------------------------------------------------

const dropped = (reason) => ({ ok: false, reason });
const entityOrNull = (name, rules) => (classifyOwner(name, rules) === 'entity' ? plain(name) : null);

function readAmount(raw, bounds) {
  const amount = parseMoney(raw);
  if (amount === undefined) return bounds.required ? dropped('missing_amount') : { ok: true, amount: null };
  if (amount === null || amount < bounds.minUsd || amount > bounds.maxUsd) return dropped('implausible_amount');
  return { ok: true, amount };
}

// A tax roll is a snapshot: the same parcel next month is the same signal with a new amount. A recorded document is itself.
function dedupeKey({ signalType, apn, ownerKey, reference, eventDate, claimant }) {
  const refKey = String(reference ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (signalType === 'tax_delinquency') return `roll:${apn ?? `owner:${ownerKey}`}`;
  if (refKey) return `ref:${refKey}`;
  return `nat:${apn ?? `owner:${ownerKey}`}|${eventDate}|${entityKey(claimant) ?? ''}`;
}

// raw: { apn, situs, owner, amount, date, reference, claimant, receiver, propertyClass, saleDate, firstDelinquentYear } as an export gave them.
// Returns { ok: true, record } or { ok: false, reason }. A dropped row leaves nothing behind but its reason.
export function normalizeSignal(raw, { signalType, county, rules, now, source, by, rollDate = null, requireCommercialClass = false }) {
  if (!raw || typeof raw !== 'object') return dropped('no_identifier');
  const def = rules.signals[signalType];
  const ownerKind = classifyOwner(raw.owner, rules);
  if (ownerKind === 'person') return dropped('natural_person');
  const klass = classifyPropertyClass(raw.propertyClass, rules);
  if (klass === 'not_commercial') return dropped('not_commercial');
  // No owner on the row (a city code case): only a commercial class can vouch that this is not someone's home.
  if (ownerKind === 'none' && klass !== 'commercial') return dropped('no_owner_entity');
  if (requireCommercialClass && klass !== 'commercial') return dropped('class_unknown');

  const apn = normalizeApn(raw.apn);
  const ownerEntity = ownerKind === 'entity' ? plain(raw.owner) : null;
  const ownerKey = ownerEntity ? entityKey(ownerEntity) : null;
  if (!apn && !ownerKey) return dropped('no_identifier');

  const givenDate = parseDate(raw.date);
  const eventDate = givenDate ?? (signalType === 'tax_delinquency' && !String(raw.date ?? '').trim() ? (rollDate ?? now) : null);
  if (!eventDate) return dropped('bad_date');
  if (eventDate > now) return dropped('future_date');

  const amount = readAmount(raw.amount, def.amount);
  if (!amount.ok) return amount;

  const claimant = entityOrNull(raw.claimant, rules);
  const reference = plain(raw.reference);
  const key = dedupeKey({ signalType, apn, ownerKey, reference, eventDate, claimant });
  const year = /^\d{4}$/.test(String(raw.firstDelinquentYear ?? '').trim()) ? Number(String(raw.firstDelinquentYear).trim()) : null;
  return {
    ok: true,
    record: {
      id: createHash('sha256').update(`${county.fips}|${signalType}|${key}`).digest('hex').slice(0, 24),
      signalType, county: county.fips, countyName: county.name, state: county.metro.state, metro: String(county.metro.cbsa),
      apn, situs: plain(raw.situs), ownerEntity, ownerKey,
      amount: amount.amount, eventDate, saleDate: parseDate(raw.saleDate), reference, claimant,
      receiver: signalType === 'receivership' ? entityOrNull(raw.receiver, rules) : null,
      propertyClass: plain(raw.propertyClass), commercial: klass === 'commercial' ? 'yes' : 'unknown', sector: sectorOfClass(raw.propertyClass, rules),
      firstDelinquentYear: signalType === 'tax_delinquency' ? year : null,
      source, importedBy: by, importedOn: now,
    },
  };
}

// Fresh until its window closes. A notice of trustee's sale with a date stays live until a grace period after that date.
export function signalFreshness(signal, asOfDate, rules) {
  const def = rules.signals[signal.signalType];
  const expiresOn = signal.signalType === 'trustee_sale_notice' && signal.saleDate
    ? addDays(signal.saleDate, def.saleGraceDays ?? 0)
    : addDays(signal.eventDate, def.freshDays);
  return { fresh: asOfDate <= expiresOn && signal.eventDate <= asOfDate, ageDays: daysBetween(signal.eventDate, asOfDate), expiresOn };
}

// ---- 5. CSV readers --------------------------------------------------------------------------------------------------------------

// Shared columns, then what each signal type calls its amount, date, document number and the party on the other side. Order matters:
// the first alias present with a value wins, so "Delinquent Total" is read before "Total Due" (which adds the current, not yet late, year).
const COMMON_HEADERS = Object.freeze({
  apn: ['apn', 'ain', 'parcel number', 'parcel no', 'parcel id', 'parcel', 'parcel identification number', 'pin', 'account number', 'account no', 'account', 'property id', 'prop id', 'geo id', 'tax id', 'schedule number', 'schedule no'],
  situs: ['situs address', 'situs', 'property address', 'site address', 'property location', 'location', 'street address', 'address'],
  situsNumber: ['street number', 'situs number', 'house number', 'address house number'],
  situsStreet: ['street name', 'situs street', 'address street name'],
  situsZip: ['property zip', 'situs zip', 'address zip', 'zip'],
  owner: ['owner entity', 'owner name', 'owner of record', 'owner', 'property owner', 'assessed owner', 'taxpayer name', 'taxpayer'],
  propertyClass: ['property class', 'land use description', 'land use', 'property use', 'use description', 'property type', 'property type code', 'use code', 'legal class', 'class'],
});
const RECORDED = ['recorded date', 'recording date', 'date recorded', 'record date', 'rec date', 'filed date', 'filing date', 'date filed', 'file date', 'date'];
const INSTRUMENT = ['instrument number', 'instrument no', 'instrument', 'document number', 'document no', 'doc number', 'doc no', 'recording number', 'recording no', 'reception number', 'reception no', 'case number', 'case no', 'cause number', 'cause no', 'docket number', 'file number'];
const TYPE_HEADERS = Object.freeze({
  tax_delinquency: {
    amount: ['delinquent total', 'total delinquent', 'delinquent amount', 'delinquent taxes', 'amount delinquent', 'taxes due', 'amount due', 'balance due', 'total due', 'minimum bid', 'face amount', 'amount', 'total'],
    date: ['delinquent as of', 'as of date', 'as of', 'roll date', 'delinquent date', 'date'],
    reference: ['certificate number', 'certificate no', 'certificate', 'cause number', 'cause no', 'item number'],
    firstDelinquentYear: ['1st year delinquent', 'first year delinquent', 'first delinquent year', 'default year', 'tax year'],
  },
  mechanics_lien: {
    amount: ['lien amount', 'claim amount', 'amount claimed', 'amount'], date: RECORDED, reference: INSTRUMENT,
    owner: ['owner entity', 'owner name', 'owner', 'property owner', 'grantor', 'debtor'],
    claimant: ['lien claimant', 'claimant', 'contractor', 'grantee', 'creditor'],
  },
  lis_pendens: {
    amount: ['amount in controversy', 'amount'], date: RECORDED, reference: INSTRUMENT,
    owner: ['owner entity', 'owner name', 'owner', 'defendant', 'grantor', 'respondent'],
    claimant: ['plaintiff', 'petitioner', 'grantee', 'claimant'],
  },
  trustee_sale_notice: {
    amount: ['original principal', 'unpaid balance', 'unpaid principal', 'loan amount', 'opening bid', 'principal', 'amount'], date: RECORDED, reference: INSTRUMENT,
    owner: ['owner entity', 'owner name', 'owner', 'trustor', 'borrower', 'grantor'],
    claimant: ['beneficiary', 'lender', 'holder', 'grantee', 'claimant'],
    saleDate: ['trustee sale date', 'sale date', 'auction date', 'date of sale'],
  },
  receivership: {
    amount: ['amount in controversy', 'loan amount', 'amount'], date: ['filed date', 'filing date', 'date filed', 'file date', 'appointed date', 'order date', 'date'],
    reference: ['case number', 'case no', 'cause number', 'cause no', 'docket number', 'docket no', 'file number'],
    owner: ['owner entity', 'owner name', 'owner', 'defendant', 'respondent', 'borrower'],
    claimant: ['plaintiff', 'petitioner', 'lender', 'claimant'],
    receiver: ['receiver', 'receiver firm', 'receiver name'],
  },
  code_violation: {
    amount: ['fine amount', 'penalty amount', 'lien amount'], date: ['date case generated', 'date opened', 'open date', 'opened', 'case date', 'date'],
    reference: ['case number', 'case no', 'case id', 'violation number'],
  },
});
// "Account #" and "Parcel No." read as "account number" and "parcel no".
const headerKey = (h) => String(h ?? '').toLowerCase().replace(/#/g, ' number ').replace(/[^a-z0-9]+/g, ' ').trim();
const headersFor = (signalType) => ({ ...COMMON_HEADERS, ...TYPE_HEADERS[signalType] });

// One export (or a hand-typed sheet) into raw rows for the importer. Columns it cannot name are ignored; the header row is the first
// of the opening rows that names a parcel, owner or document column. Nothing is judged here: importDistressSignals decides what is kept.
export function parseSignalCsv(csvText, signalType) {
  if (!SIGNAL_TYPES.includes(signalType)) throw new Error(`Unknown signal type "${signalType}". Use one of: ${SIGNAL_TYPES.join(', ')}.`);
  const fields = headersFor(signalType);
  const rows = parseCsvRows(csvText).filter((r) => r.some((c) => String(c).trim()));
  const recognized = (row) => { const keys = row.map(headerKey); return Object.entries(fields).filter(([, aliases]) => aliases.some((a) => keys.includes(a))).map(([name]) => name); };
  const headerAt = rows.slice(0, HEADER_SCAN_ROWS).findIndex((row) => { const got = recognized(row); return got.length >= MIN_HEADER_FIELDS && got.some((f) => ['apn', 'owner', 'reference'].includes(f)); });
  if (headerAt < 0) throw new Error(`No header row found for a ${signalType} export. It needs a parcel, owner or document-number column (for example: ${fields.apn.slice(0, 3).join(', ')}; ${fields.owner.slice(0, 2).join(', ')}).`);
  const keys = rows[headerAt].map(headerKey);
  const at = (row, name) => {
    for (const alias of fields[name] ?? []) {
      const i = keys.indexOf(alias);
      const value = i >= 0 ? String(row[i] ?? '').trim() : '';
      if (value) return value;
    }
    return '';
  };
  return rows.slice(headerAt + 1).map((row) => {
    const street = [at(row, 'situsNumber'), at(row, 'situsStreet')].filter(Boolean).join(' ');
    const situs = at(row, 'situs') || (street ? [street, at(row, 'situsZip')].filter(Boolean).join(', ') : '');
    return {
      apn: at(row, 'apn'), situs, owner: at(row, 'owner'), amount: at(row, 'amount'), date: at(row, 'date'), reference: at(row, 'reference'),
      claimant: at(row, 'claimant'), receiver: at(row, 'receiver'), propertyClass: at(row, 'propertyClass'), saleDate: at(row, 'saleDate'),
      firstDelinquentYear: at(row, 'firstDelinquentYear'),
    };
  });
}

export const parseTaxDelinquencyCsv = (csvText) => parseSignalCsv(csvText, 'tax_delinquency');
export const parseMechanicsLienCsv = (csvText) => parseSignalCsv(csvText, 'mechanics_lien');
export const parseLisPendensCsv = (csvText) => parseSignalCsv(csvText, 'lis_pendens');
export const parseTrusteeSaleCsv = (csvText) => parseSignalCsv(csvText, 'trustee_sale_notice');
export const parseReceivershipCsv = (csvText) => parseSignalCsv(csvText, 'receivership');
export const parseCodeViolationCsv = (csvText) => parseSignalCsv(csvText, 'code_violation');

// ---- 6. Import -------------------------------------------------------------------------------------------------------------------

const isName = (x) => typeof x === 'string' && x.trim() === x && x.length > 0 && x.length <= 120 && !/[\u0000-\u001f\u007f]/.test(x);
const signalsPath = (dir, fips) => join(dir, SIGNALS_DIR_REL, `${fips}.json`);

function assertPrivateDir(dir) {
  if (typeof dir !== 'string' || !dir.trim()) throw new Error('A private data directory is required.');
  if (insideRepo(dir)) throw new Error('The data directory is inside the repository. Signals name owner entities and parcels; choose a private folder outside it.');
}

function readStore(dir, fips) {
  const stored = readJson(signalsPath(dir, fips), null);
  if (stored !== null && (stored.schema !== 1 || !Array.isArray(stored.records))) throw new Error(`The stored signals file for county ${fips} is not in the expected shape. Nothing was stored.`);
  return stored?.records ?? [];
}

// Validates the call, judges every row, then merges into signals/<fips>.json. A row seen again replaces its earlier copy unless the
// stored one is newer. Rows are dropped, not refused: a county roll is mostly homes, and one bad row must not stop the commercial ones.
export function importDistressSignals({
  dir, records, signalType, county, source, by, now = new Date(), rules = null, metros = null, rollDate = null, requireCommercialClass = false,
}) {
  assertPrivateDir(dir);
  const activeRules = rules ?? loadSignalRules();
  if (!SIGNAL_TYPES.includes(signalType)) throw new Error(`--type must be one of: ${SIGNAL_TYPES.join(', ')}.`);
  if (!isName(by)) throw new Error('--by NAME is required: the principal who pulled this export.');
  if (!isName(source)) throw new Error('--source is required: where the export came from, in a few words (for example "Clark County Treasurer delinquent notice FY2026").');
  const today = ymdOf(now);
  const asOfRoll = rollDate === null ? null : parseDate(rollDate);
  if (rollDate !== null && (!asOfRoll || asOfRoll > today)) throw new Error('--roll-date must be the YYYY-MM-DD date the roll or notice is as of, not in the future.');
  const countyObj = resolveCounty(metros ?? loadMetros(), county);
  if (!countyObj) throw new Error(`"${county}" is not a county in one of the target metros (metros.json). Give its name or five-digit code.`);
  const maxRows = activeRules.import.maxRows;
  if (!Array.isArray(records) || !records.length || records.length > maxRows) throw new Error(`Give between 1 and ${maxRows} rows. Filter a larger export first.`);

  const drops = {};
  const drop = (reason) => { drops[reason] = (drops[reason] ?? 0) + 1; };
  const incoming = new Map();
  for (const raw of records) {
    const result = normalizeSignal(raw, { signalType, county: countyObj, rules: activeRules, now: today, source, by, rollDate: asOfRoll, requireCommercialClass });
    if (!result.ok) { drop(result.reason); continue; }
    const prior = incoming.get(result.record.id);
    if (prior) drop('duplicate_in_file');
    if (!prior || prior.eventDate <= result.record.eventDate) incoming.set(result.record.id, result.record);
  }

  const byId = new Map(readStore(dir, countyObj.fips).map((r) => [r.id, r]));
  const counts = { added: 0, updated: 0, unchanged: 0 };
  for (const record of incoming.values()) {
    const prior = byId.get(record.id);
    if (prior && prior.eventDate > record.eventDate) { counts.unchanged++; continue; }
    if (prior) counts.updated++; else counts.added++;
    byId.set(record.id, record);
  }
  if (incoming.size) {
    writeJson(signalsPath(dir, countyObj.fips), { schema: 1, county: countyObj.fips, records: [...byId.values()].sort((a, b) => a.id.localeCompare(b.id)) });
    audit(dir, { type: 'distress_signals_import', signalType, county: countyObj.fips, by, read: records.length, kept: incoming.size, ...counts });
  }
  return {
    signalType, county: { fips: countyObj.fips, name: countyObj.name }, source,
    read: records.length, kept: incoming.size, ...counts, dropped: drops, total: byId.size,
    access: signalAccess({ rules: activeRules, county: countyObj.fips, signalType }).status,
  };
}

// A file a principal exported. It must sit outside the repository: an export names owners and parcels, and Git never forgets.
export function readSignalFile(file, rules = null) {
  if (typeof file !== 'string' || !file.trim()) throw new Error('--from-file PATH is required.');
  if (insideRepo(file)) throw new Error(`${file} is inside the repository. Keep county exports in a private folder outside it; nothing was read.`);
  const maxBytes = (rules ?? loadSignalRules()).import.maxFileBytes;
  let size;
  try { size = statSync(file).size; } catch { throw new Error(`Cannot read ${file}. Check the path.`); }
  if (size > maxBytes) throw new Error(`${file} is larger than ${maxBytes} bytes. Filter the export to commercial or entity-owned rows first.`);
  return readFileSync(file, 'utf8');
}

export function importDistressSignalsFile({ file, signalType, rules = null, ...rest }) {
  const activeRules = rules ?? loadSignalRules();
  const records = parseSignalCsv(readSignalFile(file, activeRules), signalType);
  if (!records.length) throw new Error(`${file} has a header row but no data rows. Nothing was stored.`);
  return importDistressSignals({ ...rest, records, signalType, rules: activeRules });
}

// Stored signals, each with its freshness as of a date. Expired ones are left out unless asked for.
export function readSignals({ dir, county = null, asOfDate, includeExpired = false, rules = null, metros = null }) {
  assertPrivateDir(dir);
  const activeRules = rules ?? loadSignalRules();
  const asOf = ymdOf(asOfDate);
  const allMetros = metros ?? loadMetros();
  const wanted = county ? [resolveCounty(allMetros, county)] : allMetros.flatMap((m) => Object.keys(m.counties ?? {}).map((fips) => ({ fips })));
  if (county && !wanted[0]) throw new Error(`"${county}" is not a county in one of the target metros.`);
  return wanted.flatMap(({ fips }) => readStore(dir, fips))
    .map((s) => ({ ...s, ...signalFreshness(s, asOf, activeRules) }))
    .filter((s) => includeExpired || s.fresh)
    .sort((a, b) => b.eventDate.localeCompare(a.eventDate) || a.id.localeCompare(b.id));
}

// ---- 7. Plain-text renderers -----------------------------------------------------------------------------------------------------

const DROP_WORDS = Object.freeze({
  natural_person: 'owner is a person, not an entity (never stored)', no_owner_entity: 'no owner and no commercial class', not_commercial: 'property class is not commercial',
  class_unknown: 'property class not recognized as commercial', no_identifier: 'no parcel number and no owner entity', bad_date: 'date missing or unreadable',
  future_date: 'date is in the future', missing_amount: 'amount missing', implausible_amount: 'amount outside the plausible range', duplicate_in_file: 'repeated in the file',
});

export function renderImportReport(result) {
  const lines = [
    `Distress signals import — ${result.signalType}, ${result.county.name} County (${result.county.fips})`,
    `Source: ${result.source} (access: ${result.access})`,
    `Rows read: ${result.read} | Kept: ${result.kept} | Added: ${result.added} | Updated: ${result.updated} | Unchanged: ${result.unchanged} | Stored for the county: ${result.total}`,
  ];
  const reasons = Object.entries(result.dropped);
  if (reasons.length) lines.push('Dropped (counts only; nothing about these rows is kept):', ...reasons.map(([reason, n]) => `  - ${n}: ${DROP_WORDS[reason] ?? reason}`));
  if (!result.kept) lines.push('Nothing was stored.');
  return lines.join('\n');
}

// The per-county, per-signal access table: where each signal is published and whether code may fetch it.
export function renderSignalAccess({ rules, county = null }) {
  const lines = [`Distress signal sources by county (researched ${rules.researchedOn}). Only open_data_download is ever fetched by code.`, ''];
  for (const [fips, c] of Object.entries(rules.counties).sort((a, b) => a[1].name.localeCompare(b[1].name))) {
    if (county && fips !== county) continue;
    lines.push(`${c.name} County, ${c.state} (${fips})`);
    for (const type of SIGNAL_TYPES) {
      const a = signalAccess({ rules, county: fips, signalType: type });
      lines.push(`  ${rules.signals[type].label}: ${a.status}${a.verified ? '' : ' (not verified by reading the source)'} — ${a.source ?? 'no source found'}`);
      if (a.status !== 'unverified' && a.howTo) lines.push(`    How: ${a.howTo}`);
    }
    lines.push('');
  }
  lines.push(`Federal courts: ${rules.federalCourts.status}. ${rules.federalCourts.note}`);
  return lines.join('\n');
}
