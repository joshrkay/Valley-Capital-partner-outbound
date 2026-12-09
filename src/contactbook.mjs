// The contact book (docs/contact-book.md): confirmed, sourced, expiring knowledge about a bank SEAT, built up from the firm's own dealings
// with the bank. One document per account, contactbook/<accountId>.json in the private data folder. A principal records an item by hand, or
// confirms one that a later phase proposed; nothing here calls a model, and no model-facing action loads contactbook/ (src/uow.mjs,
// test/contactbook-handoff.test.mjs).
//
// What it may hold (docs/listening-sources.md B.6.5 items 2, 4, 6 and 8): the seat (the job at the bank), how the bank decides, and the
// firm's own dealings with the bank. Never a person's life. So:
//   - only an account that has a named person, who is not suppressed, can have a book (the seat is the job that person holds);
//   - the seat and every item are stamped with a KEY for that person (a hash of the normalised name and the institution, built as the
//     suppression entries identify a person, src/guard.mjs personHashes; never the name). Only what carries the account's CURRENT person's
//     key is used: a new person on the account inherits nothing, and a deletion request removes whatever carries the forgotten person's key
//     in every book (src/forget.mjs), whether or not they are still the account's person. A document written before the stamp existed
//     belongs to nobody current;
//   - the kinds are a closed set from contacts.json (knowledge.kinds); a kind that is not enabled is refused;
//   - every item has a source (a call, meeting or email, or a public page with its quote), a date it was observed, and a date it stops counting;
//   - the personal-life check refuses an email address, a phone number, a street address and the personal-life terms in contacts.json, and
//     the refused text is not stored anywhere (the audit line holds ids and codes only). It runs again when a principal confirms an item.
// Expiry is computed when an item is read (itemState); nothing rewrites the document to expire one. knownFor() is the only reader later
// phases use: it returns a small projection of the confirmed, unexpired, current items of enabled kinds. principalView() is the full reader
// for a principal's screen.
import { join } from 'node:path';
import { isIP } from 'node:net';
import { readJson, writeJson, listFiles, audit, safeId } from './store.mjs';
import { suppressedPerson, suppressedEmail, personHashes, nameTokens, normName } from './guard.mjs';
import { hostBlocked } from './model.mjs';

const DAY = 86400000;
const str = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
const lower = (v) => str(v).toLowerCase();
const need = (v, what) => { const s = String(v ?? '').trim(); if (!s || s === 'true') throw new Error(`${what} is required.`); return s; };
const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const ymd = (d) => new Date(d).toISOString().slice(0, 10);
const validDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

export const KINDS = Object.freeze(['role', 'decision_process', 'other_decider_seat', 'constraint', 'channel_or_timing', 'commitment', 'next_step', 'tenure', 'public_statement']);
export const SOURCE_TYPES = Object.freeze(['interaction', 'public']);
export const CHANNELS = Object.freeze(['call', 'meeting', 'email']);
export const STATUSES = Object.freeze(['proposed', 'confirmed', 'rejected', 'withdrawn', 'superseded', 'done']);
export const WHO = Object.freeze(['us', 'them']);
export const EDITABLE = Object.freeze(['text', 'title', 'seatRef', 'who', 'byDate', 'kind']);
const DATED = new Set(['commitment', 'next_step']);   // kinds that carry a byDate and expire at byDate plus graceDays
const PUBLIC_KINDS = new Set(['role']);              // the kinds a public source may support: a code decision, not a rule-file setting
const CORE_CATEGORIES = ['family', 'health', 'home', 'religion', 'politics'];   // always present; any other category name may be added
const PROPOSER = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/;
const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

export const bookPath = (dir, id) => join(dir, 'contactbook', `${safeId(id)}.json`);
// A change reads every account (to see the other people at the bank, for the job-title check), the suppression list and the account's own
// book; showing the bank reads every account and every book. Never another account's book in a change.
export const contactbookLoads = (kind, id) => {
  safeId(id);
  if (!['write', 'show'].includes(kind)) throw new Error(`Unknown contact book action "${kind}".`);
  return kind === 'show' ? ['accounts/', 'contactbook/'] : ['accounts/', 'suppression.json', `contactbook/${id}.json`];
};

// ---- The person key ----------------------------------------------------------------------------------------------------------------
// A hash of the normalised name at the institution, as a suppression entry identifies a person. The institution is the account's key, or
// its name when it has none. The name is never stored.
export const instOf = (a) => str(a?.institutionKey) || str(a?.name);
export const personKey = (name, inst) => (normName(name) && str(inst) ? personHashes(name, [inst])[0] ?? null : null);
export const currentKey = (a) => personKey(a?.person?.name, instOf(a));

// ---- The rules (contacts.json: seats, knowledge) ---------------------------------------------------------------------------------
const contactsOf = (rules) => (isObj(rules?.contacts) ? rules.contacts : rules);
const wordList = (v) => Array.isArray(v) && v.length > 0 && v.every((w) => !!str(w));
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
  if (!str(c.seatsNote)) e.push('seatsNote is required (it says the list is a placeholder a principal may edit, and usable as shipped)');
  const k = c.knowledge;
  if (!isObj(k)) return [...e, 'knowledge is required'];
  if (!Number.isInteger(k.maxTextChars) || k.maxTextChars < 20 || k.maxTextChars > 2000) e.push('knowledge.maxTextChars must be a whole number from 20 to 2000');
  if (!Number.isInteger(k.maxTitleChars) || k.maxTitleChars < 5 || k.maxTitleChars > 200) e.push('knowledge.maxTitleChars must be a whole number from 5 to 200');
  if (!Number.isInteger(k.byDateHorizonDays) || k.byDateHorizonDays < 30 || k.byDateHorizonDays > 3650) e.push('knowledge.byDateHorizonDays must be a whole number of days from 30 to 3650');
  if (!wordList(k.titleWords)) e.push('knowledge.titleWords must be a list of job words (officer, manager, ...)');
  if (!Array.isArray(k.publicSourceHosts) || !k.publicSourceHosts.length || k.publicSourceHosts.some((h) => !HOST.test(String(h)))) e.push('knowledge.publicSourceHosts must be a list of host names (fdic.gov), no scheme, path or wildcard');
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
      // A public page is a source for the role only. A kind that is switched off may still say what it would need; turning it on with
      // public in its sources is refused, so allowing a public source for another kind is a change of the code (PUBLIC_KINDS), not of this file.
      else if (r.sources.includes('public') && !PUBLIC_KINDS.has(name) && r.enabled !== false) e.push(`${at}.sources: public is for role only (a public source for another kind is a change of the code, not of this file)`);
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
  else {
    for (const cat of CORE_CATEGORIES) if (!(cat in k.refuse)) e.push(`knowledge.refuse.${cat} must be a list of words or phrases`);
    for (const [cat, words] of Object.entries(k.refuse)) {
      if (!/^[a-z][a-z_]{1,30}$/.test(cat)) e.push(`knowledge.refuse.${cat} is not a category name (lowercase letters and underscores)`);
      else if (!wordList(words)) e.push(`knowledge.refuse.${cat} must be a list of words or phrases`);
    }
  }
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
// Refuses an email address, a phone number, a street address, and any whole word or phrase of any category in knowledge.refuse. The reason
// names the category and never repeats more than the one matched word or phrase (nothing at all for an address or number). It is a floor.
// The text is normalised first: compatibility forms (full-width letters, digits and at sign), invisible format characters (zero-width
// space, soft hyphen) and the Cyrillic and Greek letters that look like Latin ones.
const LOOKALIKE = { а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', х: 'x', у: 'y', і: 'i', ї: 'i', ј: 'j', ѕ: 's', ԁ: 'd', ο: 'o', А: 'A', В: 'B', Е: 'E', К: 'K', М: 'M', Н: 'H', О: 'O', Р: 'P', С: 'C', Т: 'T', Х: 'X' };
const LOOKALIKE_RE = new RegExp(`[${Object.keys(LOOKALIKE).join('')}]`, 'g');
export const normalise = (text) => String(text ?? '').normalize('NFKC').replace(/\p{Cf}/gu, '').replace(LOOKALIKE_RE, (ch) => LOOKALIKE[ch]).replace(/\s+/g, ' ').trim();

const EMAIL = /[^\s@<>()]+@[^\s@<>()]+/;                                                                      // also an address with no dot in the domain
const EMAIL_SPELLED = /[\w.+-]+\s*[[({<]?\s*\bat\b\s*[\])}>]?\s*[\w-]+(?:\s*[[({<]?\s*\bdot\b\s*[\])}>]?\s*[\w-]+)+/i;   // jordan at acmebank dot test
const DATE_FORMS = /\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g;
const MONEY = /\$\s?[\d,.]+|\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b/g;
const PHONE_RUN = /\+?\(?\d[\d\s().\/-]{4,}\d/g;                  // digits with any of the usual separators between them
const SHORT_PHONE = /(?<![\d$,.-])\d{3}[\s.-]\d{4}(?!\d)/;          // 555 0100
const YEAR = /^(?:19|20)\d\d$/;
function hasPhone(s) {
  const t = s.replace(DATE_FORMS, ' ').replace(MONEY, ' ');
  if (SHORT_PHONE.test(t)) return true;
  for (const m of t.matchAll(PHONE_RUN)) {
    const groups = m[0].split(/\D+/).filter(Boolean);
    const digits = groups.join('').length;
    if (digits < 10 || digits > 15) continue;
    if (groups.length > 1 && groups.every((g) => YEAR.test(g))) continue;   // a list of years is not a number
    return true;
  }
  return false;
}
// Street words. A word that is also everyday English (way, place, court, lane, drive, trail) counts only with capitalised words around it
// ("42 Elm Way"), so "30 days on the way" and "12 loans in place" pass.
const STREET_SURE = new Set(['street', 'st', 'avenue', 'ave', 'road', 'rd', 'boulevard', 'blvd', 'terrace', 'parkway', 'pkwy', 'highway', 'hwy', 'circle']);
const STREET_PLAIN = new Set(['drive', 'dr', 'lane', 'ln', 'court', 'ct', 'way', 'place', 'pl', 'trail', 'trl', 'ter', 'cir', 'square', 'sq']);
const STREET = new RegExp(`(?<![\\d$,.])\\d{1,6}\\s+((?:[A-Za-z0-9.'-]+\\s+){1,4}?)(${[...STREET_SURE, ...STREET_PLAIN].join('|')})\\b\\.?`, 'gi');
const PO_BOX = /\b(?:P\.?\s?O\.?|Post\s+Office)\s*Box\s*#?\d+/i;
function hasAddress(s) {
  if (PO_BOX.test(s)) return true;
  for (const m of s.matchAll(STREET)) {
    const suffix = m[2].toLowerCase();
    if (STREET_SURE.has(suffix)) return true;
    if (/^[A-Z]/.test(m[2]) && m[1].trim().split(/\s+/).every((w) => /^[A-Z0-9]/.test(w))) return true;
  }
  return false;
}
// What a name field (--by) may not hold: an address, a number or a street.
export function contactDetail(text) {
  const s = normalise(text);
  if (EMAIL.test(s) || EMAIL_SPELLED.test(s)) return 'email';
  if (hasPhone(s)) return 'phone';
  if (hasAddress(s)) return 'address';
  return null;
}
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const termRe = (t) => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(normalise(t)).replace(/ /g, '\\s+')}(?![\\p{L}\\p{N}])`, 'iu');
const DETAIL_REASON = {
  email: 'It contains an email address. No address is stored in the contact book.',
  phone: 'It contains a phone number. No number is stored in the contact book.',
  address: 'It contains a street address. The contact book holds the seat and the firm\'s dealings, not where anyone is.',
};
export function personalCheck(text, rules) {
  const s = normalise(text);
  const c = contactsOf(rules);
  const d = contactDetail(s);
  if (d) return { ok: false, category: d, reason: DETAIL_REASON[d] };
  const refuse = c?.knowledge?.refuse ?? {};
  const joined = s.replace(/(?<=\p{L})[-._*·•](?=\p{L})/gu, '');   // "husb-and", "w.i.f.e": the same text with the marks inside words taken out
  for (const cat of Object.keys(refuse)) {
    for (const term of Array.isArray(refuse[cat]) ? refuse[cat] : []) {
      if (!str(term)) continue;
      const re = termRe(term);
      const m = re.exec(s) ?? re.exec(joined);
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
// A principal's name: required, short, and no address or number in it (a name field is not a place for contact details).
function byName(v, what) {
  const s = need(v, what);
  if (s.length > 80 || contactDetail(s)) throw new Error(`${what} must be a name only, with no email address, phone number or street address in it.`);
  return s;
}
function proposerId(v) {
  const s = need(v, 'Who proposed it (proposedBy)');
  if (s.length > 40 || !PROPOSER.test(s)) throw new Error('proposedBy must be an id such as call.extract (lowercase letters, digits, underscores and dots), not a name or an address.');
  return s;
}

// ---- Documents -------------------------------------------------------------------------------------------------------------------
const numOf = (id) => Number(String(id).slice(1)) || 0;
// The next item number: the counter the document keeps, never less than one past the highest id in it. A deletion keeps the counter, so an
// id is never reused.
export const bookNextId = (doc) => Math.max(Number.isInteger(doc?.nextId) ? doc.nextId : 1, (Array.isArray(doc?.items) ? doc.items : []).reduce((m, i) => Math.max(m, numOf(i?.id)), 0) + 1);
// The dates on which a deletion request removed something from this book (never a name). The first version of the document held {at}.
const forgottenDates = (doc) => (Array.isArray(doc?.forgotten) ? doc.forgotten.filter((x) => typeof x === 'string') : typeof doc?.forgotten?.at === 'string' ? [doc.forgotten.at.slice(0, 10)] : []);
const emptyBook = (id) => ({ accountId: id, seat: null, items: [], nextId: 1 });
export function readBook(dir, id) {
  safeId(id);
  const doc = readJson(bookPath(dir, id), null);
  if (!doc || !isObj(doc)) return emptyBook(id);
  const out = { ...doc, accountId: id, seat: doc.seat ?? null, items: Array.isArray(doc.items) ? doc.items : [] };
  out.nextId = bookNextId(out);
  const f = forgottenDates(doc);
  if (f.length) out.forgotten = f; else delete out.forgotten;
  return out;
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
// person's book cannot be started again. Returns the person's key, which stamps whatever is recorded.
function requirePerson(dir, a) {
  const name = String(a.person?.name ?? '').trim();
  if (!name) throw new Error(`${a.name} has no named person, so there is no seat to record anything about. Name one first (outbound account set-person).`);
  const entries = readJson(join(dir, 'suppression.json'), { entries: [] }).entries ?? [];
  const sup = suppressedPerson(entries, name, institutionsOf(a)) ?? (a.person?.email ? suppressedEmail(entries, a.person.email) : null);
  if (sup) throw new Error(`The person on ${a.name} is suppressed (${sup.reason ?? 'suppressed'}). Nothing is recorded about them.`);
  return currentKey(a);
}
const isMine = (entry, key) => !!key && !!entry && typeof entry.person === 'string' && entry.person === key;   // unstamped, or stamped with another person: not current

// A deletion request (src/forget.mjs): drop the seat and every item stamped with one of these keys (and, when the book's own account holds
// the person, whatever has no stamp, since it cannot be told apart), keep the counter, note the date. Returns the same document if nothing
// was removed.
export function removePerson(doc, keys, { dropUnstamped = false, today } = {}) {
  const hit = (e) => !!e && ((typeof e.person === 'string' && keys.has(e.person)) || (dropUnstamped && typeof e.person !== 'string'));
  const items = (Array.isArray(doc.items) ? doc.items : []).filter((i) => !hit(i));
  const seatGone = !!doc.seat && hit(doc.seat);
  const removed = (Array.isArray(doc.items) ? doc.items.length : 0) - items.length + (seatGone ? 1 : 0);
  if (!removed) return { doc, removed: 0 };
  return { doc: { ...doc, seat: seatGone ? null : doc.seat, items, nextId: bookNextId(doc), forgotten: [...new Set([...forgottenDates(doc), today])] }, removed };
}

// ---- The seat --------------------------------------------------------------------------------------------------------------------
export function setSeat({ dir, id, seat, by, rules, now = new Date() }) {
  const who = byName(by, 'A name for who made the change (--by)');
  const c = rulesOf(rules);
  const s = c.seats.find((x) => x.id === str(seat));
  if (!s) throw new Error(`"${str(seat)}" is not a seat in contacts.json. Use ${c.seats.map((x) => x.id).join(', ')}.`);
  const a = loadAccount(dir, id);
  const key = requirePerson(dir, a);
  const doc = readBook(dir, id);
  doc.seat = { id: s.id, person: key, setBy: who, setAt: now.toISOString() };
  saveBook(dir, doc);
  audit(dir, { type: 'contactbook_seat_set', accountId: id, by: who, seat: s.id });
  return doc;
}
export function clearSeat({ dir, id, by, now = new Date() }) {
  const who = byName(by, 'A name for who made the change (--by)');
  loadAccount(dir, id);
  const doc = readBook(dir, id);
  if (!doc.seat) throw new Error('This account has no seat set.');
  doc.seat = null;
  saveBook(dir, doc);
  audit(dir, { type: 'contactbook_seat_cleared', accountId: id, by: who, at: now.toISOString() });
  return doc;
}

// ---- Items -----------------------------------------------------------------------------------------------------------------------
const hostIn = (host, list) => list.some((d) => d && (host === d || host.endsWith(`.${d}`)));
function checkSource(src, kr, c, rules, today, status, a) {
  const s = isObj(src) ? src : {};
  const type = str(s.type);
  if (!SOURCE_TYPES.includes(type)) throw new Error(`The source needs a type: ${SOURCE_TYPES.join(' or ')}.`);
  if (!kr.sources.includes(type)) throw new Error(`A ${kr.name} item cannot come from a ${type} source. It may come from: ${kr.sources.join(', ')}.`);
  if (type === 'public' && !PUBLIC_KINDS.has(kr.name)) throw new Error(`A ${kr.name} item cannot come from a public source. Only ${[...PUBLIC_KINDS].join(', ')} may.`);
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
    const hasIndex = s.index !== undefined && s.index !== null;
    if (hasIndex && (!Number.isInteger(s.index) || s.index < 0 || s.index > 9999)) throw new Error('The place in the proposal (source.index) must be a whole number from 0.');
    if (status === 'proposed' && (!proposalId || !quote)) throw new Error('A proposed item needs the proposal it came from (source.proposalId) and the words it rests on (source.quote).');
    if (status === 'proposed' && !hasIndex) throw new Error('A proposed item needs its place in the proposal (source.index, a whole number from 0), so the same one cannot be stored twice.');
    return { type, on, channel: str(s.channel), ...(proposalId ? { proposalId } : {}), ...(hasIndex ? { index: s.index } : {}), ...(quote ? { quote } : {}) };
  }
  const url = str(s.url);
  let u;
  try { u = new URL(url); } catch { throw new Error('A public source needs the page\'s web address (https://...).'); }
  if (u.protocol !== 'https:' || u.username || u.password) throw new Error('A public source needs an https address with no login in it.');
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (isIP(host) || /^\[.*\]$/.test(host)) throw new Error('A public source cannot be a bare IP address. Use the bank\'s own page or a regulator\'s.');
  const blocked = rules?.models?.research?.fetchBlockedDomains;
  if (!Array.isArray(blocked)) throw new Error('models.json has no research.fetchBlockedDomains, so a public page cannot be checked against it.');
  const hit = hostBlocked(url, blocked);
  if (hit) throw new Error(`${hit} is a site the firm does not read for people (models.json research.fetchBlockedDomains). It cannot be a source.`);
  const own = (a?.domains ?? []).map((x) => lower(x?.domain)).filter(Boolean);
  if (!hostIn(host, own) && !hostIn(host, c.knowledge.publicSourceHosts)) throw new Error(`${host} is not one of ${a?.name ?? 'the account'}'s confirmed domains${own.length ? '' : ' (it has none yet)'} or a regulator's site (contacts.json knowledge.publicSourceHosts). A principal confirms the bank's domain first (add domain).`);
  if (!quote) throw new Error('A public source needs the words the item rests on (a quote).');
  const retrievedAt = str(s.retrievedAt);
  if (!validDate(retrievedAt)) throw new Error('When the page was read is required, as a date (YYYY-MM-DD).');
  if (retrievedAt > today) throw new Error(`The date, ${retrievedAt}, is in the future.`);
  return { type, url, quote, retrievedAt };
}

// The people at the account's bank, as name tokens: a job title may not be one of them.
function peopleAtBank(dir, a) {
  const accounts = a.institutionKey
    ? listFiles(join(dir, 'accounts'), '.json').map((f) => readJson(join(dir, 'accounts', f), null)).filter((x) => x && typeof x.id === 'string' && x.institutionKey === a.institutionKey)
    : [];
  if (!accounts.some((x) => x.id === a.id)) accounts.push(a);
  return accounts.map((x) => nameTokens(x.person?.name)).filter((t) => t.length >= 2);
}
function checkTitle(title, c, rules, dir, a) {
  if (title.length > c.knowledge.maxTitleChars) throw new Error(`The job title is ${title.length} characters; the most is ${c.knowledge.maxTitleChars}. A title, never a name.`);
  refuseIfPersonal(rules, 'title', title);
  const have = new Set(nameTokens(normalise(title)));
  if (peopleAtBank(dir, a).some((t) => t.every((w) => have.has(w)))) throw new Error('The job title names a person at this bank. Give the job (Head of loan review), never a name.');
  const words = [...c.knowledge.titleWords, ...c.seats.flatMap((s) => s.titleKeywords)];
  if (!words.some((w) => termRe(w).test(normalise(title)))) throw new Error(`The job title needs a job word (${c.knowledge.titleWords.slice(0, 5).join(', ')}, ...; contacts.json knowledge.titleWords). A title, never a name.`);
}

// Every check on an item's fields, shared by recording and confirming (a principal's edits are checked as a new item is). Returns what is
// stored: the cleaned text, source and kind-specific fields, and the dates.
function buildFields({ c, rules, dir, a, kr, text, source, status, given, today }) {
  const body = str(text);
  if (!body) throw new Error('The text of the item is required (--text).');
  if (body.length > c.knowledge.maxTextChars) throw new Error(`The text is ${body.length} characters; the most is ${c.knowledge.maxTextChars}. Say it shorter.`);
  refuseIfPersonal(rules, 'text', body);
  const src = checkSource(source, kr, c, rules, today, status, a);
  const extra = {};
  const g = { seatRef: str(given.seatRef), title: str(given.title), who: str(given.who), byDate: str(given.byDate) };
  const carries = { other_decider_seat: ['seatRef', 'title'], commitment: ['who', 'byDate'], next_step: ['byDate'] }[kr.name] ?? [];
  for (const f of Object.keys(g)) if (g[f] && !carries.includes(f)) throw new Error(`A ${kr.name} item does not carry ${f}.`);
  if (kr.name === 'other_decider_seat') {
    if (!!g.seatRef === !!g.title) throw new Error('Name the other seat by one of: a seat from the list (--seat-ref) or a short job title (--title), not both and not neither.');
    if (g.seatRef) {
      if (!c.seats.some((x) => x.id === g.seatRef)) throw new Error(`"${g.seatRef}" is not a seat in contacts.json. Use ${c.seats.map((x) => x.id).join(', ')}.`);
      extra.seatRef = g.seatRef;
    } else {
      checkTitle(g.title, c, rules, dir, a);
      extra.title = g.title;
    }
  }
  if (kr.name === 'commitment') {
    if (!WHO.includes(g.who)) throw new Error(`Who said it would do it is required: ${WHO.join(' or ')} (--who).`);
    extra.who = g.who;
  }
  const observedOn = src.type === 'interaction' ? src.on : src.retrievedAt;
  if (DATED.has(kr.name)) {
    if (!validDate(g.byDate)) throw new Error('The date it is due is required, as a date (YYYY-MM-DD) (--by-date).');
    if (g.byDate < observedOn) throw new Error(`The date it is due (${g.byDate}) is before the day it was said (${observedOn}).`);
    const horizon = c.knowledge.byDateHorizonDays;
    if (g.byDate > addDays(today, horizon)) throw new Error(`The date it is due (${g.byDate}) is more than ${horizon} days from today (contacts.json knowledge.byDateHorizonDays).`);
    extra.byDate = g.byDate;
  }
  const expiresOn = DATED.has(kr.name) ? addDays(extra.byDate, kr.graceDays) : addDays(observedOn, kr.expiresAfterDays);
  if (expiresOn < today) throw new Error(`This would already have stopped counting (on ${expiresOn}), so there is nothing to record.`);
  return { body, src, extra, observedOn, expiresOn };
}

export function addItem({ dir, id, kind, text, source, by, status = 'confirmed', proposedBy, seatRef, title, who, byDate, rules, now = new Date() }) {
  const c = rulesOf(rules);
  const kr = kindRule(c, kind);
  if (!['confirmed', 'proposed'].includes(status)) throw new Error('An item is added as confirmed (by a principal) or proposed (to be confirmed by one).');
  const confirmer = status === 'confirmed' ? byName(by, 'A name for who recorded it (--by)') : null;
  const proposer = status === 'proposed' ? proposerId(proposedBy) : null;
  const a = loadAccount(dir, id);
  const key = requirePerson(dir, a);
  const today = ymd(now);
  const f = buildFields({ c, rules, dir, a, kr, text, source, status, given: { seatRef, title, who, byDate }, today });
  const doc = readBook(dir, id);
  if (f.src.proposalId && Number.isInteger(f.src.index)) {
    const dup = doc.items.find((i) => i.source?.proposalId === f.src.proposalId && i.source?.index === f.src.index);
    if (dup) throw new Error(`Item ${f.src.index} of proposal ${f.src.proposalId} is already stored (${dup.id}, ${dup.status}).`);
  }
  const n = doc.nextId;
  const item = {
    id: `i${n}`, kind: kr.name, text: f.body, seat: isMine(doc.seat, key) ? doc.seat.id : null, ...f.extra, source: f.src, observedOn: f.observedOn, expiresOn: f.expiresOn, person: key, status,
    ...(status === 'proposed' ? { proposedBy: proposer } : { confirmedBy: confirmer, confirmedAt: now.toISOString() }),
  };
  if (status === 'confirmed') settle(doc, item, kr, key);
  doc.items.push(item);
  doc.nextId = n + 1;
  saveBook(dir, doc);
  audit(dir, { type: 'contactbook_item_added', accountId: id, itemId: item.id, kind: item.kind, status, source: f.src.type, by: confirmer ?? proposer });
  return { item, book: doc };
}

// A single kind holds one confirmed item for the current person: confirming a newer one makes the earlier one superseded (kept, with who
// replaced it). An item older than the one already confirmed is refused instead of being superseded the moment it is recorded. Items of a
// former contact are not this person's and are left as they are.
function settle(doc, item, kr, key) {
  if (!kr.single) return;
  const live = doc.items.filter((i) => i.kind === item.kind && i.status === 'confirmed' && i.id !== item.id && isMine(i, key));
  const newer = live.find((i) => i.observedOn > item.observedOn);
  if (newer) throw new Error(`A newer ${item.kind} item (${newer.id}, observed ${newer.observedOn}) is already confirmed, so this older one would be superseded at once. Record it only if it is newer.`);
  for (const i of live) { i.status = 'superseded'; i.supersededBy = item.id; }
}
const findItem = (doc, itemId) => {
  const i = doc.items.find((x) => x.id === str(itemId));
  if (!i) throw new Error(`No item "${str(itemId)}" in this account's contact book.`);
  return i;
};

// Confirming a proposed item re-runs every check on it, with the principal's edits (text, title, seatRef, who, byDate, kind) applied, under
// the rules as they are now. The source stays as it was said.
export function confirmItem({ dir, id, item: itemId, by, edits, rules, now = new Date() }) {
  const who = byName(by, 'A name for who confirmed it (--by)');
  const c = rulesOf(rules);
  const a = loadAccount(dir, id);
  const doc = readBook(dir, id);
  const it = findItem(doc, itemId);
  if (it.status !== 'proposed') throw new Error(`Item ${it.id} is ${it.status}; only a proposed item can be confirmed.`);
  const key = requirePerson(dir, a);
  if (!isMine(it, key)) throw new Error(`Item ${it.id} came from dealings with a previous contact, so it cannot be confirmed for the person now on this account.`);
  const today = ymd(now);
  if (it.expiresOn < today) throw new Error(`Item ${it.id} stopped counting on ${it.expiresOn}, so it cannot be confirmed.`);
  const e = isObj(edits) ? edits : {};
  for (const k of Object.keys(e)) if (!EDITABLE.includes(k)) throw new Error(`"${k}" cannot be edited when confirming. A principal may edit ${EDITABLE.join(', ')}.`);
  const kr = kindRule(c, e.kind !== undefined ? e.kind : it.kind);
  const keep = kr.name === it.kind;
  const given = {
    seatRef: 'seatRef' in e ? e.seatRef : 'title' in e ? undefined : keep ? it.seatRef : undefined,
    title: 'title' in e ? e.title : 'seatRef' in e ? undefined : keep ? it.title : undefined,
    who: 'who' in e ? e.who : keep ? it.who : undefined,
    byDate: 'byDate' in e ? e.byDate : keep ? it.byDate : undefined,
  };
  const f = buildFields({ c, rules, dir, a, kr, text: 'text' in e ? e.text : it.text, source: it.source, status: 'proposed', given, today });
  const changed = [];
  if (f.body !== it.text) changed.push('text');
  if (kr.name !== it.kind) changed.push('kind');
  for (const k of ['seatRef', 'title', 'who', 'byDate']) if ((f.extra[k] ?? undefined) !== (it[k] ?? undefined)) changed.push(k);
  for (const k of ['seatRef', 'title', 'who', 'byDate']) delete it[k];
  Object.assign(it, { kind: kr.name, text: f.body, ...f.extra, observedOn: f.observedOn, expiresOn: f.expiresOn, ...(changed.length ? { editedFields: changed } : {}) });
  settle(doc, it, kr, key);
  Object.assign(it, { status: 'confirmed', confirmedBy: who, confirmedAt: now.toISOString() });
  saveBook(dir, doc);
  audit(dir, { type: 'contactbook_item_confirmed', accountId: id, itemId: it.id, kind: it.kind, by: who, ...(changed.length ? { edited: changed } : {}) });
  return { item: it, book: doc };
}
export function rejectItem({ dir, id, item: itemId, by, now = new Date() }) {
  const who = byName(by, 'A name for who rejected it (--by)');
  const doc = readBook(dir, id);
  const it = findItem(doc, itemId);
  if (it.status !== 'proposed') throw new Error(`Item ${it.id} is ${it.status}; only a proposed item can be rejected. To take back a confirmed one, withdraw it.`);
  Object.assign(it, { status: 'rejected', rejectedBy: who, rejectedAt: now.toISOString() });
  saveBook(dir, doc);
  audit(dir, { type: 'contactbook_item_rejected', accountId: id, itemId: it.id, kind: it.kind, by: who });
  return { item: it, book: doc };
}
// Withdrawing a confirmed item of a single kind brings back the most recent earlier one it had superseded, if that one is unexpired and is
// the current person's; otherwise the kind is unknown again. (A proposed item never superseded anything, so rejecting one restores nothing.)
export function withdrawItem({ dir, id, item: itemId, by, now = new Date() }) {
  const who = byName(by, 'A name for who withdrew it (--by)');
  const doc = readBook(dir, id);
  const it = findItem(doc, itemId);
  if (it.status !== 'confirmed') throw new Error(`Item ${it.id} is ${it.status}; only a confirmed item can be withdrawn.`);
  Object.assign(it, { status: 'withdrawn', withdrawnBy: who, withdrawnAt: now.toISOString() });
  const key = currentKey(readJson(join(dir, 'accounts', `${safeId(id)}.json`), null));
  const back = doc.items
    .filter((i) => i.kind === it.kind && i.status === 'superseded' && i.id !== it.id && isMine(i, key) && String(i.expiresOn) >= ymd(now))
    .sort((p, q) => String(q.observedOn).localeCompare(String(p.observedOn)) || numOf(q.id) - numOf(p.id))[0];
  if (back && isMine(it, key) && !doc.items.some((i) => i.kind === it.kind && i.status === 'confirmed' && isMine(i, key))) {
    back.status = 'confirmed';
    delete back.supersededBy;
    back.restoredAt = now.toISOString();
  }
  saveBook(dir, doc);
  audit(dir, { type: 'contactbook_item_withdrawn', accountId: id, itemId: it.id, kind: it.kind, by: who, ...(back?.status === 'confirmed' && back.restoredAt ? { restored: back.id } : {}) });
  return { item: it, book: doc };
}
// A commitment or next step that has been done is not open any more: knownFor leaves it out, a principal's view shows it.
export function closeItem({ dir, id, item: itemId, by, now = new Date() }) {
  const who = byName(by, 'A name for who closed it (--by)');
  const a = loadAccount(dir, id);
  const doc = readBook(dir, id);
  const it = findItem(doc, itemId);
  if (!DATED.has(it.kind)) throw new Error(`Item ${it.id} is a ${it.kind}; only a commitment or a next step can be closed as done.`);
  if (it.status !== 'confirmed') throw new Error(`Item ${it.id} is ${it.status}; only a confirmed item can be closed as done.`);
  if (!isMine(it, currentKey(a))) throw new Error(`Item ${it.id} came from dealings with a previous contact, so it cannot be closed.`);
  Object.assign(it, { status: 'done', doneBy: who, doneOn: ymd(now) });
  saveBook(dir, doc);
  audit(dir, { type: 'contactbook_item_done', accountId: id, itemId: it.id, kind: it.kind, by: who });
  return { item: it, book: doc };
}

// ---- Reading ---------------------------------------------------------------------------------------------------------------------
// 'expired' is computed here, on read: a confirmed item stops counting the day after its expiresOn.
export const itemState = (item, today = ymd(new Date())) => (item?.status === 'confirmed' && String(item.expiresOn) < today ? 'expired' : item?.status);

// The only reader later phases use: the confirmed, unexpired items of one account that belong to its CURRENT person, of kinds that are
// enabled in the rules now, still open (not done), as a small projection. The source (the quote is the person's own words; the address;
// the channel), the principals' names and the person key are not in it. Ids look like the call inputs' ("contact:i3").
export function knownFor({ dir, id, today = ymd(new Date()), rules }) {
  const c = rulesOf(rules);
  const a = readJson(join(dir, 'accounts', `${safeId(id)}.json`), null);
  const key = a ? currentKey(a) : null;
  if (!key) return [];
  return readBook(dir, id).items
    .filter((i) => isMine(i, key) && itemState(i, today) === 'confirmed' && c.knowledge.kinds[i.kind]?.enabled === true)
    .map((i) => ({
      id: `contact:${i.id}`, kind: i.kind, text: i.text,
      ...(i.seatRef ? { seatRef: i.seatRef } : {}), ...(i.title ? { title: i.title } : {}), ...(i.who ? { who: i.who } : {}), ...(i.byDate ? { byDate: i.byDate } : {}),
      observedOn: i.observedOn, expiresOn: i.expiresOn,
    }));
}
// The enabled kinds with nothing confirmed, unexpired and open for the current person: what is still unknown about the seat.
export function unknownKinds({ dir, id, today = ymd(new Date()), rules }) {
  const c = rulesOf(rules);
  const have = new Set(knownFor({ dir, id, today, rules }).map((i) => i.kind));
  return KINDS.filter((k) => c.knowledge.kinds[k].enabled && !have.has(k)).map((k) => ({ kind: k, label: c.knowledge.kinds[k].label }));
}
// The full reader, for a principal's screen: the seat and the items with their state, split into the current person's and a former
// contact's (kept for the record, never used), and the dates a deletion request removed something. Not for a model.
export function principalView({ dir, id, rules, today = ymd(new Date()) }) {
  rulesOf(rules);
  const a = loadAccount(dir, id);
  const key = currentKey(a);
  const doc = readBook(dir, id);
  const withState = (i) => ({ ...structuredClone(i), state: itemState(i, today) });
  return {
    seat: isMine(doc.seat, key) ? structuredClone(doc.seat) : null,
    formerSeat: doc.seat && !isMine(doc.seat, key) ? { id: doc.seat.id } : null,
    current: doc.items.filter((i) => isMine(i, key)).map(withState),
    former: doc.items.filter((i) => !isMine(i, key)).map(withState),
    forgotten: doc.forgotten ?? [],
  };
}

// The seats at the account's bank: each seat in the list (and any seat id that an account holds or an item names but the list no longer has,
// marked) with the accounts that hold it, and the seats and titles that confirmed items name as taking part in the decision, where nobody
// is named. Only a seat or item stamped with an account's CURRENT person counts. Account ids and institution names only: never a person's name.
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
    const key = currentKey(x);
    const book = readBook(dir, x.id);
    if (isMine(book.seat, key)) held.set(book.seat.id, [...(held.get(book.seat.id) ?? []), { accountId: x.id, name: x.name }]);
    for (const i of book.items) {
      if (i.kind !== 'other_decider_seat' || !isMine(i, key) || itemState(i, today) !== 'confirmed') continue;
      if (i.seatRef) named.add(i.seatRef); else if (i.title) titles.set(i.title.toLowerCase(), i.title);
    }
  }
  const listed = c.seats.map((s) => ({ id: s.id, label: s.label, inRuleFile: true }));
  const gone = [...new Set([...held.keys(), ...named])].filter((s) => !c.seats.some((x) => x.id === s)).sort().map((s) => ({ id: s, label: s, inRuleFile: false }));
  const seats = [...listed, ...gone].map((s) => ({ ...s, heldBy: held.get(s.id) ?? [], takesPart: named.has(s.id) }));
  return {
    institutionKey: a.institutionKey ?? null,
    seats,
    unnamed: seats.filter((s) => s.takesPart && !s.heldBy.length).map((s) => ({ seatRef: s.id, label: s.label })),
    titles: [...titles.values()].sort(),
  };
}

// ---- The view, for the command line ------------------------------------------------------------------------------------------------
const sourceLine = (s) => (s.type === 'public'
  ? `a public page (${s.url}), read ${s.retrievedAt}`
  : `${s.channel === 'email' ? 'an email' : `a ${s.channel}`} on ${s.on}${s.proposalId ? `, proposal ${s.proposalId}${Number.isInteger(s.index) ? ` item ${s.index}` : ''}` : ''}`);
export function renderContactBook({ dir, id, rules, today = ymd(new Date()) }) {
  const c = rulesOf(rules);
  const a = loadAccount(dir, id);
  const v = principalView({ dir, id, rules, today });
  const L = [`Contact book: ${a.name} (${id}). For principals only. Nothing here is sent, and no model reads it.`, ''];
  L.push(v.seat ? `Seat: ${seatLabel(c, v.seat.id)} (set by ${v.seat.setBy}, ${v.seat.setAt.slice(0, 10)}).` : 'Seat: not set. Set it with: outbound contactbook seat --account ' + id + ' --set SEAT --by NAME');
  if (v.formerSeat) L.push(`A seat (${seatLabel(c, v.formerSeat.id)}) was set for a previous contact. It is kept for the record and not used.`);
  if (v.forgotten.length) L.push(`A deletion request removed entries from this book on ${v.forgotten.join(', ')}.`);
  L.push('');
  const line = (i) => {
    const extra = [i.seatRef ? `seat ${seatLabel(c, i.seatRef)}` : '', i.title ? `title ${i.title}` : '', i.who ? `who ${i.who}` : '', i.byDate ? `by ${i.byDate}` : ''].filter(Boolean).join(', ');
    L.push(`  ${i.id} [${i.state}] ${i.text}${extra ? ` (${extra})` : ''}`);
    L.push(`      from ${sourceLine(i.source)}; observed ${i.observedOn}; counts until ${i.expiresOn}${i.confirmedBy ? `; confirmed by ${i.confirmedBy}` : i.proposedBy ? `; proposed by ${i.proposedBy}, waiting for a principal` : ''}${i.supersededBy ? `; replaced by ${i.supersededBy}` : ''}${i.withdrawnBy ? `; withdrawn by ${i.withdrawnBy}` : ''}${i.rejectedBy ? `; rejected by ${i.rejectedBy}` : ''}${i.doneBy ? `; done ${i.doneOn}, by ${i.doneBy}` : ''}${i.editedFields ? `; edited when confirmed: ${i.editedFields.join(', ')}` : ''}`);
  };
  let any = false;
  for (const k of KINDS) {
    const items = v.current.filter((i) => i.kind === k);
    if (!items.length) continue;
    any = true;
    L.push(`${c.knowledge.kinds[k].label}${c.knowledge.kinds[k].enabled ? '' : ' (switched off)'}:`);
    items.forEach(line);
  }
  if (!any) L.push('No items yet. Record one with: outbound contactbook know --account ' + id + ' --kind KIND --text "..." --on DATE --channel call|meeting|email --by NAME');
  if (v.former.length) {
    L.push('', 'From dealings with a previous contact: kept for the record, not used:');
    for (const k of KINDS) {
      const items = v.former.filter((i) => i.kind === k);
      if (items.length) { L.push(`${c.knowledge.kinds[k].label}:`); items.forEach(line); }
    }
  }
  const unknown = unknownKinds({ dir, id, today, rules });
  L.push('', unknown.length ? `Still unknown: ${unknown.map((u) => u.label).join(', ')}.` : 'Every kind has a current item.');
  const r = bankRoster({ dir, id, rules, today });
  L.push('', `The bank${r.institutionKey ? ` (${r.institutionKey})` : ''}, seat by seat:`);
  for (const s of r.seats) L.push(`  ${s.label}${s.inRuleFile ? '' : ' (no longer in contacts.json)'}: ${s.heldBy.length ? s.heldBy.map((h) => `${h.accountId}`).join(', ') : s.takesPart ? 'takes part; nobody named' : 'nobody on file'}${s.heldBy.length && s.takesPart ? ' (takes part in the decision)' : ''}`);
  if (r.titles.length) L.push(`  Other jobs named as taking part: ${r.titles.join('; ')}.`);
  return L.join('\n');
}
