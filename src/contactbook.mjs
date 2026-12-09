// The contact book (docs/contact-book.md): confirmed, sourced, expiring knowledge about a bank SEAT, built up from the firm's own dealings
// with the bank. One document per account, contactbook/<accountId>.json in the private data folder. Phase 1: a principal records an item by
// hand, and can confirm, reject or withdraw it; nothing here calls a model, and no model-facing action loads contactbook/ (src/uow.mjs,
// test/contactbook-handoff.test.mjs).
//
// What it may hold (docs/listening-sources.md B.6.5 items 2, 4, 6 and 8): the seat (the job at the bank), how the bank decides, and the
// firm's own dealings with the bank. Never a person's life. So:
//   - only an account that has a named person, who is not suppressed, can have a book (the seat is the job that person holds);
//   - the kinds are a closed set from contacts.json (knowledge.kinds); a kind that is not enabled is refused;
//   - every item has a source (a call, meeting or email, or a public page with its quote), a date it was observed, and a date it stops counting;
//   - the personal-life check refuses an email address, a phone number, a street address and the personal-life terms in contacts.json, and
//     the refused text is not stored anywhere (the audit line holds ids and codes only);
//   - a deletion request (src/forget.mjs) replaces the book of every account whose person is forgotten with an empty record.
// Expiry is computed when an item is read (itemState); nothing rewrites the document to expire one. knownFor() is the only reader later
// phases use: it returns the confirmed, unexpired items as plain data.
import { join } from 'node:path';
import { readJson, writeJson, listFiles, audit, safeId } from './store.mjs';
import { suppressedPerson, suppressedEmail } from './guard.mjs';
import { hostBlocked } from './model.mjs';

const DAY = 86400000;
const str = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
const need = (v, what) => { const s = String(v ?? '').trim(); if (!s || s === 'true') throw new Error(`${what} is required.`); return s; };
const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const ymd = (d) => new Date(d).toISOString().slice(0, 10);
const validDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

export const KINDS = Object.freeze(['role', 'decision_process', 'other_decider_seat', 'constraint', 'channel_or_timing', 'commitment', 'next_step', 'tenure', 'public_statement']);
export const SOURCE_TYPES = Object.freeze(['interaction', 'public']);
export const CHANNELS = Object.freeze(['call', 'meeting', 'email']);
export const STATUSES = Object.freeze(['proposed', 'confirmed', 'rejected', 'withdrawn', 'superseded']);
export const WHO = Object.freeze(['us', 'them']);
const DATED = new Set(['commitment', 'next_step']);   // kinds that carry a byDate and expire at byDate plus graceDays
const CATEGORIES = ['family', 'health', 'home', 'religion', 'politics'];

export const bookPath = (dir, id) => join(dir, 'contactbook', `${safeId(id)}.json`);
export const contactbookLoads = (kind, id) => {
  safeId(id);
  if (!['write', 'show'].includes(kind)) throw new Error(`Unknown contact book action "${kind}".`);
  return kind === 'show' ? ['accounts/', 'contactbook/'] : [`accounts/${id}.json`, 'suppression.json', `contactbook/${id}.json`];
};

// ---- The rules (contacts.json: seats, knowledge) ---------------------------------------------------------------------------------
const contactsOf = (rules) => (isObj(rules?.contacts) ? rules.contacts : rules);
export function validateContactRules(c) {
  if (!isObj(c)) return ['contacts.json is not an object'];
  const e = [];
  const seatIds = [];
  if (!Array.isArray(c.seats) || !c.seats.length) e.push('seats must be a list of at least one seat');
  else for (const [i, s] of c.seats.entries()) {
    if (!isObj(s) || !/^[a-z][a-z0-9_]{0,40}$/.test(String(s.id ?? ''))) { e.push(`seats[${i}].id must be lowercase letters, digits and underscores`); continue; }
    if (seatIds.includes(s.id)) e.push(`seats: the id ${s.id} is used twice`);
    seatIds.push(s.id);
    if (!str(s.label)) e.push(`seats.${s.id}.label is required`);
    if (!Array.isArray(s.titleKeywords) || s.titleKeywords.some((w) => !str(w))) e.push(`seats.${s.id}.titleKeywords must be a list of words`);
  }
  if (!str(c.seatsNote)) e.push('seatsNote is required (it says the list is a placeholder to review, and usable as shipped)');
  const k = c.knowledge;
  if (!isObj(k)) return [...e, 'knowledge is required'];
  if (!Number.isInteger(k.maxTextChars) || k.maxTextChars < 20 || k.maxTextChars > 2000) e.push('knowledge.maxTextChars must be a whole number from 20 to 2000');
  if (!Number.isInteger(k.maxTitleChars) || k.maxTitleChars < 5 || k.maxTitleChars > 200) e.push('knowledge.maxTitleChars must be a whole number from 5 to 200');
  if (!isObj(k.kinds)) e.push('knowledge.kinds is required');
  else {
    for (const name of Object.keys(k.kinds)) if (!KINDS.includes(name)) e.push(`knowledge.kinds.${name} is not a kind the code knows (${KINDS.join(', ')})`);
    for (const name of KINDS) {
      const r = k.kinds[name];
      if (!isObj(r)) { e.push(`knowledge.kinds.${name} is required`); continue; }
      const at = `knowledge.kinds.${name}`;
      if (!str(r.label)) e.push(`${at}.label is required`);
      if (typeof r.enabled !== 'boolean') e.push(`${at}.enabled must be true or false`);
      if (typeof r.single !== 'boolean') e.push(`${at}.single must be true or false`);
      if (!Array.isArray(r.sources) || !r.sources.length || r.sources.some((s) => !SOURCE_TYPES.includes(s))) e.push(`${at}.sources must list one or more of ${SOURCE_TYPES.join(', ')}`);
      if (DATED.has(name)) {
        if (!Number.isInteger(r.graceDays) || r.graceDays < 0) e.push(`${at}.graceDays must be a whole number of days, 0 or more`);
        if (r.expiresAfterDays !== undefined) e.push(`${at} carries a date, so it has graceDays, not expiresAfterDays`);
      } else {
        if (!Number.isInteger(r.expiresAfterDays) || r.expiresAfterDays < 1) e.push(`${at}.expiresAfterDays must be a whole number of days, 1 or more`);
        if (r.graceDays !== undefined) e.push(`${at} carries no date, so it has expiresAfterDays, not graceDays`);
      }
      if (/\[CONFIRM/i.test(JSON.stringify(r)) && r.enabled !== false) e.push(`${at} still has [CONFIRM] in it, so it must stay off (enabled: false) until a principal removes the marker`);
    }
  }
  if (!isObj(k.refuse)) e.push('knowledge.refuse is required');
  else for (const cat of CATEGORIES) if (!Array.isArray(k.refuse[cat]) || !k.refuse[cat].length || k.refuse[cat].some((w) => !str(w))) e.push(`knowledge.refuse.${cat} must be a list of words or phrases`);
  return e;
}
// The rules the code uses, checked each time: an error in the rule file stops the action before anything is written.
function rulesOf(rules) {
  const c = contactsOf(rules);
  const errs = validateContactRules(c);
  if (errs.length) throw new Error(`contacts.json has errors:\n  ${errs.join('\n  ')}`);
  return c;
}
function kindRule(c, kind) {
  const name = str(kind);
  if (!KINDS.includes(name)) throw new Error(`"${name}" is not a kind of item. Use ${KINDS.filter((x) => c.knowledge.kinds[x].enabled).join(', ')}.`);
  const r = c.knowledge.kinds[name];
  if (!r.enabled) throw new Error(`The kind ${name} is switched off (contacts.json), so no item of it can be recorded. It stays off until a principal and counsel decide (docs/contact-book.md).`);
  return { name, ...r };
}
export const seatLabel = (rules, id) => contactsOf(rules).seats?.find((s) => s.id === id)?.label ?? id;

// ---- The personal-life check -----------------------------------------------------------------------------------------------------
// Refuses an email address, a phone number, a street address, and any whole word or phrase of knowledge.refuse. The reason names the
// category and never repeats more than the one matched word or phrase (nothing at all for an address or number).
const EMAIL = /[^\s@<>()]+@[^\s@<>()]+\.[A-Za-z]{2,}/;
const PHONES = [
  /(?<![\d$,.])\+\d[\d\s().-]{7,}\d/,                                         // +1 555 010 0199
  /(?<![\d$,.])(?:1[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}(?![\d,])/,        // 555-010-0199, (555) 010 0199
  /(?<![\d$,.-])\d{3}[\s.-]\d{4}(?!\d)/,                                // 555 0100
  /(?<![\d$,.])\d{10}(?![\d,.])/,                                              // 5550100199
];
const STREET = /(?<![\d$,.])\d{1,6}\s+(?:[A-Za-z0-9.'-]+\s+){1,3}(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Drive|Dr|Lane|Ln|Court|Ct|Way|Place|Pl)\b\.?/i;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const termRe = (t) => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(str(t)).replace(/ /g, '\\s+')}(?![\\p{L}\\p{N}])`, 'iu');
export function personalCheck(text, rules) {
  const s = String(text ?? '');
  const c = contactsOf(rules);
  if (EMAIL.test(s)) return { ok: false, category: 'email', reason: 'It contains an email address. No address is stored in the contact book.' };
  if (PHONES.some((re) => re.test(s))) return { ok: false, category: 'phone', reason: 'It contains a phone number. No number is stored in the contact book.' };
  if (STREET.test(s)) return { ok: false, category: 'address', reason: 'It contains a street address. The contact book holds the seat and the firm\'s dealings, not where anyone is.' };
  for (const cat of CATEGORIES) {
    for (const term of c?.knowledge?.refuse?.[cat] ?? []) {
      const m = termRe(term).exec(s);
      if (m) return { ok: false, category: cat, match: m[0], reason: `It contains "${m[0]}", a ${cat} term. An item describes the seat, how the bank decides and the firm's own dealings, never a person's life.` };
    }
  }
  return { ok: true };
}
function refuseIfPersonal(rules, what, value) {
  if (!str(value)) return;
  const r = personalCheck(value, rules);
  if (!r.ok) throw new Error(`The ${what} was not stored. ${r.reason}`);
}

// ---- Documents -------------------------------------------------------------------------------------------------------------------
const emptyBook = (id) => ({ accountId: id, seat: null, items: [] });
export function readBook(dir, id) {
  safeId(id);
  const doc = readJson(bookPath(dir, id), null);
  return doc && isObj(doc) ? { ...doc, accountId: id, seat: doc.seat ?? null, items: Array.isArray(doc.items) ? doc.items : [] } : emptyBook(id);
}
const saveBook = (dir, doc) => writeJson(bookPath(dir, doc.accountId), doc);
const loadAccount = (dir, id) => {
  safeId(id);
  const a = readJson(join(dir, 'accounts', `${id}.json`), null);
  if (!a) throw new Error(`No account "${id}".`);
  return a;
};
const institutionsOf = (a) => [a.name, ...(a.aliases ?? []), a.institutionKey].filter(Boolean);
// The account must have a named person who is not suppressed: the seat is the job that person holds, and a forgotten or opted-out
// person's book cannot be started again.
function requirePerson(dir, a) {
  const name = String(a.person?.name ?? '').trim();
  if (!name) throw new Error(`${a.name} has no named person, so there is no seat to record anything about. Name one first (outbound account set-person).`);
  const entries = readJson(join(dir, 'suppression.json'), { entries: [] }).entries ?? [];
  const sup = suppressedPerson(entries, name, institutionsOf(a)) ?? (a.person?.email ? suppressedEmail(entries, a.person.email) : null);
  if (sup) throw new Error(`The person on ${a.name} is suppressed (${sup.reason ?? 'suppressed'}). Nothing is recorded about them.`);
}

// ---- The seat --------------------------------------------------------------------------------------------------------------------
export function setSeat({ dir, id, seat, by, rules, now = new Date() }) {
  const who = need(by, 'A name for who made the change (--by)');
  const c = rulesOf(rules);
  const s = c.seats.find((x) => x.id === str(seat));
  if (!s) throw new Error(`"${str(seat)}" is not a seat in contacts.json. Use ${c.seats.map((x) => x.id).join(', ')}.`);
  const a = loadAccount(dir, id);
  requirePerson(dir, a);
  const doc = readBook(dir, id);
  doc.seat = { id: s.id, setBy: who, setAt: now.toISOString() };
  saveBook(dir, doc);
  audit(dir, { type: 'contactbook_seat_set', accountId: id, by: who, seat: s.id });
  return doc;
}
export function clearSeat({ dir, id, by, now = new Date() }) {
  const who = need(by, 'A name for who made the change (--by)');
  loadAccount(dir, id);
  const doc = readBook(dir, id);
  if (!doc.seat) throw new Error('This account has no seat set.');
  doc.seat = null;
  saveBook(dir, doc);
  audit(dir, { type: 'contactbook_seat_cleared', accountId: id, by: who, at: now.toISOString() });
  return doc;
}

// ---- Items -----------------------------------------------------------------------------------------------------------------------
function checkSource(src, kr, c, rules, today, status) {
  const s = isObj(src) ? src : {};
  const type = str(s.type);
  if (!SOURCE_TYPES.includes(type)) throw new Error(`The source needs a type: ${SOURCE_TYPES.join(' or ')}.`);
  if (!kr.sources.includes(type)) throw new Error(`A ${kr.name} item cannot come from a ${type} source. It may come from: ${kr.sources.join(', ')}.`);
  const quote = str(s.quote);
  if (quote.length > c.knowledge.maxTextChars) throw new Error(`The quote is ${quote.length} characters; the most is ${c.knowledge.maxTextChars}.`);
  refuseIfPersonal(rules, 'quote', quote);
  if (type === 'interaction') {
    const on = str(s.on);
    if (!validDate(on)) throw new Error('When it was said is required, as a date (YYYY-MM-DD).');
    if (on > today) throw new Error(`The date, ${on}, is in the future.`);
    if (!CHANNELS.includes(str(s.channel))) throw new Error(`How it was said is required: ${CHANNELS.join(', ')}.`);
    const proposalId = str(s.proposalId);
    if (proposalId && !/^[A-Za-z0-9_.:-]{1,80}$/.test(proposalId)) throw new Error('The proposal id is not an id.');
    if (status === 'proposed' && (!proposalId || !quote)) throw new Error('A proposed item needs the proposal it came from (source.proposalId) and the words it rests on (source.quote).');
    return { type, on, channel: str(s.channel), ...(proposalId ? { proposalId } : {}), ...(quote ? { quote } : {}) };
  }
  const url = str(s.url);
  let u;
  try { u = new URL(url); } catch { throw new Error('A public source needs the page\'s web address (https://...).'); }
  if (u.protocol !== 'https:' || u.username || u.password) throw new Error('A public source needs an https address with no login in it.');
  const blocked = rules?.models?.research?.fetchBlockedDomains;
  if (!Array.isArray(blocked)) throw new Error('models.json has no research.fetchBlockedDomains, so a public page cannot be checked against it.');
  const hit = hostBlocked(url, blocked);
  if (hit) throw new Error(`${hit} is a site the firm does not read for people (models.json research.fetchBlockedDomains). It cannot be a source.`);
  if (!quote) throw new Error('A public source needs the words the item rests on (a quote).');
  const retrievedAt = str(s.retrievedAt);
  if (!validDate(retrievedAt)) throw new Error('When the page was read is required, as a date (YYYY-MM-DD).');
  if (retrievedAt > today) throw new Error(`The date, ${retrievedAt}, is in the future.`);
  return { type, url, quote, retrievedAt };
}

export function addItem({ dir, id, kind, text, source, by, status = 'confirmed', proposedBy, seatRef, title, who, byDate, rules, now = new Date() }) {
  const c = rulesOf(rules);
  const kr = kindRule(c, kind);
  if (!['confirmed', 'proposed'].includes(status)) throw new Error('An item is added as confirmed (by a principal) or proposed (to be confirmed by one).');
  const confirmer = status === 'confirmed' ? need(by, 'A name for who recorded it (--by)') : null;
  const proposer = status === 'proposed' ? need(proposedBy, 'Who proposed it (proposedBy)') : null;
  const a = loadAccount(dir, id);
  requirePerson(dir, a);
  const today = ymd(now);
  const body = str(text);
  if (!body) throw new Error('The text of the item is required (--text).');
  if (body.length > c.knowledge.maxTextChars) throw new Error(`The text is ${body.length} characters; the most is ${c.knowledge.maxTextChars}. Say it shorter.`);
  refuseIfPersonal(rules, 'text', body);
  const src = checkSource(source, kr, c, rules, today, status);
  // The fields a kind carries, and only those.
  const extra = {};
  const given = { seatRef: str(seatRef), title: str(title), who: str(who), byDate: str(byDate) };
  const carries = { other_decider_seat: ['seatRef', 'title'], commitment: ['who', 'byDate'], next_step: ['byDate'] }[kr.name] ?? [];
  for (const f of Object.keys(given)) if (given[f] && !carries.includes(f)) throw new Error(`A ${kr.name} item does not carry ${f}.`);
  if (kr.name === 'other_decider_seat') {
    if (!!given.seatRef === !!given.title) throw new Error('Name the other seat by one of: a seat from the list (--seat-ref) or a short job title (--title), not both and not neither.');
    if (given.seatRef) {
      if (!c.seats.some((x) => x.id === given.seatRef)) throw new Error(`"${given.seatRef}" is not a seat in contacts.json. Use ${c.seats.map((x) => x.id).join(', ')}.`);
      extra.seatRef = given.seatRef;
    } else {
      if (given.title.length > c.knowledge.maxTitleChars) throw new Error(`The job title is ${given.title.length} characters; the most is ${c.knowledge.maxTitleChars}. A title, never a name.`);
      refuseIfPersonal(rules, 'title', given.title);
      extra.title = given.title;
    }
  }
  if (kr.name === 'commitment') {
    if (!WHO.includes(given.who)) throw new Error(`Who said it would do it is required: ${WHO.join(' or ')} (--who).`);
    extra.who = given.who;
  }
  if (DATED.has(kr.name)) {
    if (!validDate(given.byDate)) throw new Error('The date it is due is required, as a date (YYYY-MM-DD) (--by-date).');
    extra.byDate = given.byDate;
  }
  const observedOn = src.type === 'interaction' ? src.on : src.retrievedAt;
  const expiresOn = DATED.has(kr.name) ? addDays(extra.byDate, kr.graceDays) : addDays(observedOn, kr.expiresAfterDays);
  if (expiresOn < today) throw new Error(`This would already have stopped counting (on ${expiresOn}), so there is nothing to record.`);
  const doc = readBook(dir, id);
  const n = doc.items.reduce((m, i) => Math.max(m, Number(String(i.id).slice(1)) || 0), 0) + 1;
  const item = {
    id: `i${n}`, kind: kr.name, text: body, seat: doc.seat?.id ?? null, ...extra, source: src, observedOn, expiresOn, status,
    ...(status === 'proposed' ? { proposedBy: proposer } : { confirmedBy: confirmer, confirmedAt: now.toISOString() }),
  };
  if (status === 'confirmed') settle(doc, item, kr);
  doc.items.push(item);
  saveBook(dir, doc);
  audit(dir, { type: 'contactbook_item_added', accountId: id, itemId: item.id, kind: item.kind, status, source: src.type, by: confirmer ?? proposer });
  return { item, book: doc };
}

// A single kind holds one confirmed item: confirming a newer one makes the earlier one superseded (kept, with who replaced it). An item
// older than the one already confirmed is refused instead of being superseded the moment it is recorded.
function settle(doc, item, kr) {
  if (!kr.single) return;
  const live = doc.items.filter((i) => i.kind === item.kind && i.status === 'confirmed' && i.id !== item.id);
  const newer = live.find((i) => i.observedOn > item.observedOn);
  if (newer) throw new Error(`A newer ${item.kind} item (${newer.id}, observed ${newer.observedOn}) is already confirmed, so this older one would be superseded at once. Record it only if it is newer.`);
  for (const i of live) { i.status = 'superseded'; i.supersededBy = item.id; }
}
const findItem = (doc, itemId) => {
  const i = doc.items.find((x) => x.id === str(itemId));
  if (!i) throw new Error(`No item "${str(itemId)}" in this account's contact book.`);
  return i;
};

export function confirmItem({ dir, id, item: itemId, by, rules, now = new Date() }) {
  const who = need(by, 'A name for who confirmed it (--by)');
  const c = rulesOf(rules);
  const a = loadAccount(dir, id);
  const doc = readBook(dir, id);
  const it = findItem(doc, itemId);
  if (it.status !== 'proposed') throw new Error(`Item ${it.id} is ${it.status}; only a proposed item can be confirmed.`);
  const kr = kindRule(c, it.kind);
  requirePerson(dir, a);
  if (it.expiresOn < ymd(now)) throw new Error(`Item ${it.id} stopped counting on ${it.expiresOn}, so it cannot be confirmed.`);
  settle(doc, it, kr);
  Object.assign(it, { status: 'confirmed', confirmedBy: who, confirmedAt: now.toISOString() });
  saveBook(dir, doc);
  audit(dir, { type: 'contactbook_item_confirmed', accountId: id, itemId: it.id, kind: it.kind, by: who });
  return { item: it, book: doc };
}
export function rejectItem({ dir, id, item: itemId, by, now = new Date() }) {
  const who = need(by, 'A name for who rejected it (--by)');
  const doc = readBook(dir, id);
  const it = findItem(doc, itemId);
  if (it.status !== 'proposed') throw new Error(`Item ${it.id} is ${it.status}; only a proposed item can be rejected. To take back a confirmed one, withdraw it.`);
  Object.assign(it, { status: 'rejected', rejectedBy: who, rejectedAt: now.toISOString() });
  saveBook(dir, doc);
  audit(dir, { type: 'contactbook_item_rejected', accountId: id, itemId: it.id, kind: it.kind, by: who });
  return { item: it, book: doc };
}
export function withdrawItem({ dir, id, item: itemId, by, now = new Date() }) {
  const who = need(by, 'A name for who withdrew it (--by)');
  const doc = readBook(dir, id);
  const it = findItem(doc, itemId);
  if (it.status !== 'confirmed') throw new Error(`Item ${it.id} is ${it.status}; only a confirmed item can be withdrawn.`);
  Object.assign(it, { status: 'withdrawn', withdrawnBy: who, withdrawnAt: now.toISOString() });
  saveBook(dir, doc);
  audit(dir, { type: 'contactbook_item_withdrawn', accountId: id, itemId: it.id, kind: it.kind, by: who });
  return { item: it, book: doc };
}

// ---- Reading ---------------------------------------------------------------------------------------------------------------------
// 'expired' is computed here, on read: a confirmed item stops counting the day after its expiresOn.
export const itemState = (item, today = ymd(new Date())) => (item?.status === 'confirmed' && String(item.expiresOn) < today ? 'expired' : item?.status);

// The only reader later phases use: the confirmed, unexpired items of one account, as plain data. Ids look like the call inputs' ("contact:i3").
export function knownFor({ dir, id, today = ymd(new Date()) }) {
  return readBook(dir, id).items.filter((i) => itemState(i, today) === 'confirmed').map((i) => structuredClone({ ...i, itemId: i.id, id: `contact:${i.id}`, accountId: id }));
}
// The enabled kinds with nothing confirmed and unexpired: what is still unknown about the seat.
export function unknownKinds({ dir, id, today = ymd(new Date()), rules }) {
  const c = rulesOf(rules);
  const have = new Set(knownFor({ dir, id, today }).map((i) => i.kind));
  return KINDS.filter((k) => c.knowledge.kinds[k].enabled && !have.has(k)).map((k) => ({ kind: k, label: c.knowledge.kinds[k].label }));
}

// The seats at the account's bank: each seat in the list with the accounts that hold it, and the seats and titles that confirmed items name
// as taking part in the decision, where nobody is named. Account ids and institution names only: never a person's name.
export function bankRoster({ dir, id, rules, today = ymd(new Date()) }) {
  const c = rulesOf(rules);
  const a = loadAccount(dir, id);
  const accounts = a.institutionKey
    ? listFiles(join(dir, 'accounts'), '.json').map((f) => readJson(join(dir, 'accounts', f), null)).filter((x) => x && typeof x.id === 'string' && x.institutionKey === a.institutionKey)
    : [a];
  const held = new Map();   // seat id -> [{ accountId, name }]
  const named = new Set();
  const titles = new Map();
  for (const x of accounts.sort((p, q) => p.id.localeCompare(q.id))) {
    const book = readBook(dir, x.id);
    if (book.seat && String(x.person?.name ?? '').trim()) held.set(book.seat.id, [...(held.get(book.seat.id) ?? []), { accountId: x.id, name: x.name }]);
    for (const i of book.items) {
      if (i.kind !== 'other_decider_seat' || itemState(i, today) !== 'confirmed') continue;
      if (i.seatRef) named.add(i.seatRef); else if (i.title) titles.set(i.title.toLowerCase(), i.title);
    }
  }
  return {
    institutionKey: a.institutionKey ?? null,
    seats: c.seats.map((s) => ({ id: s.id, label: s.label, heldBy: held.get(s.id) ?? [], takesPart: named.has(s.id) })),
    unnamed: c.seats.filter((s) => named.has(s.id) && !held.has(s.id)).map((s) => ({ seatRef: s.id, label: s.label })),
    titles: [...titles.values()].sort(),
  };
}

// ---- The view, for the command line ------------------------------------------------------------------------------------------------
const sourceLine = (s) => (s.type === 'public'
  ? `a public page (${s.url}), read ${s.retrievedAt}`
  : `${s.channel === 'email' ? 'an email' : `a ${s.channel}`} on ${s.on}${s.proposalId ? `, proposal ${s.proposalId}` : ''}`);
export function renderContactBook({ dir, id, rules, today = ymd(new Date()) }) {
  const c = rulesOf(rules);
  const a = loadAccount(dir, id);
  const doc = readBook(dir, id);
  const L = [`Contact book: ${a.name} (${id}). For principals only. Nothing here is sent, and no model reads it.`, ''];
  L.push(doc.seat ? `Seat: ${seatLabel(c, doc.seat.id)} (set by ${doc.seat.setBy}, ${doc.seat.setAt.slice(0, 10)}).` : 'Seat: not set. Set it with: outbound contactbook seat --account ' + id + ' --set SEAT --by NAME');
  L.push('');
  const by = Object.fromEntries(KINDS.map((k) => [k, doc.items.filter((i) => i.kind === k)]));
  let any = false;
  for (const k of KINDS) {
    if (!by[k].length) continue;
    any = true;
    L.push(`${c.knowledge.kinds[k].label}${c.knowledge.kinds[k].enabled ? '' : ' (switched off)'}:`);
    for (const i of by[k]) {
      const st = itemState(i, today);
      const extra = [i.seatRef ? `seat ${seatLabel(c, i.seatRef)}` : '', i.title ? `title ${i.title}` : '', i.who ? `who ${i.who}` : '', i.byDate ? `by ${i.byDate}` : ''].filter(Boolean).join(', ');
      L.push(`  ${i.id} [${st}] ${i.text}${extra ? ` (${extra})` : ''}`);
      L.push(`      from ${sourceLine(i.source)}; observed ${i.observedOn}; counts until ${i.expiresOn}${i.confirmedBy ? `; confirmed by ${i.confirmedBy}` : i.proposedBy ? `; proposed by ${i.proposedBy}, waiting for a principal` : ''}${i.supersededBy ? `; replaced by ${i.supersededBy}` : ''}${i.withdrawnBy ? `; withdrawn by ${i.withdrawnBy}` : ''}${i.rejectedBy ? `; rejected by ${i.rejectedBy}` : ''}`);
    }
  }
  if (!any) L.push('No items yet. Record one with: outbound contactbook know --account ' + id + ' --kind KIND --text "..." --on DATE --channel call|meeting|email --by NAME');
  const unknown = unknownKinds({ dir, id, today, rules });
  L.push('', unknown.length ? `Still unknown: ${unknown.map((u) => u.kind).join(', ')}.` : 'Every kind has a current item.');
  const r = bankRoster({ dir, id, rules, today });
  L.push('', `The bank${r.institutionKey ? ` (${r.institutionKey})` : ''}, seat by seat:`);
  for (const s of r.seats) L.push(`  ${s.label}: ${s.heldBy.length ? s.heldBy.map((h) => `${h.accountId}`).join(', ') : s.takesPart ? 'takes part; nobody named' : 'nobody on file'}${s.heldBy.length && s.takesPart ? ' (takes part in the decision)' : ''}`);
  if (r.titles.length) L.push(`  Other jobs named as taking part: ${r.titles.join('; ')}.`);
  return L.join('\n');
}
