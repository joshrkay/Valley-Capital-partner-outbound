// The contact book (docs/contact-book.md): confirmed, sourced, expiring knowledge about a bank SEAT, built up from the firm's own dealings
// with the bank. One document per account, contactbook/<accountId>.json in the private data folder. A principal records an item by hand, or
// confirms one that a later phase proposed; nothing here calls a model, and no model-facing action loads contactbook/ (src/uow.mjs,
// test/contactbook-handoff.test.mjs).
//
// What it may hold (docs/listening-sources.md B.6.5 items 2, 4, 6 and 8): the seat (the job at the bank), how the bank decides, and the
// firm's own dealings with the bank. Never a person's life. So:
//   - only an account that has a named person, who is not suppressed, can have a book (the seat is the job that person holds);
//   - the seat and every item are stamped with KEYS for that person (hashes of the name tokens and the account id; never the name).
//     Only what carries the account's CURRENT person's key (strictly) is used: a new person on the account inherits nothing. A deletion
//     request removes whatever carries the forgotten person's key, or the same first and last name, in the books at their bank
//     (src/forget.mjs), whether or not they are still the account's person. An entry with no stamp, or a stamp of an earlier form, belongs
//     to nobody current;
//   - the kinds are a closed set from contacts.json (knowledge.kinds); a kind that is not enabled is refused;
//   - every item has a source (a call, meeting or email, or a public page with its quote), a date it was observed, and a date it stops counting;
//   - the checks (src/contactcheck.mjs) refuse an email address, a phone number, a street address, the personal-life terms in contacts.json,
//     a person's name and their words, and the refused text is not stored anywhere (the audit line holds ids and codes only). They run
//     again when a principal confirms an item, and the names check runs again when an item is read (knownFor).
// Expiry is computed when an item is read (itemState); nothing rewrites the document to expire one. knownFor() is the only reader later
// phases use: it returns a small projection of the confirmed, unexpired, current items of enabled kinds. principalView() is the full reader
// for a principal's screen.
import { join } from 'node:path';
import { isIP } from 'node:net';
import { createHash } from 'node:crypto';
import { readJson, writeJson, listFiles, audit, safeId } from './store.mjs';
import { suppressedPerson, suppressedEmail, nameTokens, storedForms, norm } from './guard.mjs';
import { personalCheck, itemTextCheck, contactDetail, normaliseStored, namesProblem, titleProblem, namesPerson, personNameTokens, roleWordsOf } from './contactcheck.mjs';
import { hostBlocked } from './model.mjs';
import { mentionsSuppressed, canonBank } from './sweep.mjs';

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
  return kind === 'show' ? ['accounts/', 'suppression.json', 'contactbook/'] : ['accounts/', 'suppression.json', `contactbook/${id}.json`];
};

// ---- The person key ----------------------------------------------------------------------------------------------------------------
// A hash of the person's name tokens (src/guard.mjs nameTokens: accents folded, initials and honorifics dropped, "Last, First" read as
// "First Last") and the ACCOUNT ID, which never changes, so setting or changing the institution's key or name orphans nothing. Two keys:
// `person` (all the tokens) decides who is CURRENT, and fails towards not inheriting; `personAlt` (first and last token only) lets a
// deletion request find "Jordan A. Sample" and "Jordan Alex Sample" as "Jordan Sample", and fails towards removing. The name is never stored.
const KH = (s) => `sha256:${createHash('sha256').update(`valley-outbound|contactbook|${s}`).digest('hex')}`;
export function personKeys(accountId, name) {
  const forms = storedForms(name);   // the guard's stored forms: the words as written, and, for a name in two scripts, its Latin words alone
  if (!forms.length) return null;
  const t = forms[0];
  const of = (l) => KH(`person|${accountId}|${[...l].sort().join(' ')}`);
  return { person: of(t), alt: KH(`alt|${accountId}|${[t[0], t.at(-1)].sort().join(' ')}`), forms: forms.map(of) };
}
export const currentKeys = (a) => personKeys(a?.id, a?.person?.name);
export const personKey = (name, accountId) => personKeys(accountId, name)?.person ?? null;   // the strict key of a name in one account's book
// `personForms` is there only for a name in two scripts: the stamps of each of its stored forms, so "Jordan Sample (李明)" and "Jordan Sample" meet.
const stamp = (keys) => ({ person: keys.person, personAlt: keys.alt, ...(keys.forms.length > 1 ? { personForms: keys.forms } : {}) });
const newForm = (e) => typeof e?.person === 'string' && typeof e?.personAlt === 'string';   // an entry with no stamp, or a stamp of an earlier form, is nobody's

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
  if (!wordList(k.titleAreaWords)) e.push('knowledge.titleAreaWords must be a list of area words (credit, lending, assets, ...)');
  if (!wordList(k.titleConnectives)) e.push('knowledge.titleConnectives must be a list of connecting words (of, and, the, ...)');
  for (const f of ['titleWords', 'titleAreaWords', 'titleConnectives']) if (wordList(k[f]) && k[f].some((w) => /[^\p{L}\p{N}]/u.test(String(w)))) e.push(`knowledge.${f} must be single words, no spaces or punctuation`);
  if (!Number.isInteger(k.quoteWordLimit) || k.quoteWordLimit < 3 || k.quoteWordLimit > 50) e.push('knowledge.quoteWordLimit must be a whole number from 3 to 50 (a quotation of that many words in an item is refused)');
  if (!wordList(k.personalCues)) e.push('knowledge.personalCues must be a list of words (he, she, his, her, ...)');
  if (!wordList(k.cueVerbs)) e.push('knowledge.cueVerbs must be a list of verbs (goes, votes, lives, ...)');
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
  for (const tier of ['confirm', 'confirmWithCue']) {
    if (!isObj(k[tier])) e.push(`knowledge.${tier} is required (${tier === 'confirm' ? 'wording about a person\'s life, wherever it is: stored only when a principal says it is not about a person' : 'ambiguous words, needing the same only when a personal cue is in the sentence'})`);
    else for (const [cat, words] of Object.entries(k[tier])) {
      if (!/^[a-z][a-z_]{1,30}$/.test(cat)) e.push(`knowledge.${tier}.${cat} is not a category name (lowercase letters and underscores)`);
      else if (!wordList(words)) e.push(`knowledge.${tier}.${cat} must be a list of words or phrases`);
    }
  }
  if (isObj(k.confirm)) for (const cat of CORE_CATEGORIES) if (!(cat in k.confirm)) e.push(`knowledge.confirm.${cat} must be a list of words or phrases`);
  if (!wordList(k.ordinaryPhrases)) e.push('knowledge.ordinaryPhrases must be a list of ordinary banking phrases ("surgery center", "credit union", ...)');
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

// ---- The checks (src/contactcheck.mjs) ---------------------------------------------------------------------------------------------
export { personalCheck, contactDetail, normalise } from './contactcheck.mjs';
// The check on one text. A contact detail (email, phone, street address) is refused, with no override. Anything a word list flags is stored only
// when the principal has said it is not about a person (notPersonal), and that is noted in `overrides`. Nothing is stored first and checked later:
// a proposal is checked exactly like a confirmed item.
function checkPersonal(rules, what, value, { notPersonal = false, overrides }) {
  if (!str(value)) return;
  const r = itemTextCheck(value, rules);
  if (r.ok) return;
  if (r.needsConfirmation && notPersonal) { overrides.push({ what, category: r.category }); return; }
  throw new Error(`The ${what} was not stored. ${r.reason}`);
}
// A principal's name: required, short, and no address or number in it (a name field is not a place for contact details).
function byName(v, what) {
  const s = need(normaliseStored(v), what);   // control characters never reach a stored name or a printed line
  if (s.length > 80 || contactDetail(s)) throw new Error(`${what} must be a name only, with no email address, phone number or street address in it.`);
  return s;
}
function proposerId(v) {
  const s = need(normaliseStored(v), 'Who proposed it (proposedBy)');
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
const saveBook = (dir, doc) => writeJson(bookPath(dir, doc.accountId), { ...doc, nextId: bookNextId(doc) });   // the counter never goes back
const loadAccount = (dir, id) => {
  safeId(id);
  const a = readJson(join(dir, 'accounts', `${id}.json`), null);
  if (!a) throw new Error(`No account "${id}".`);
  return a;
};
const institutionsOf = (a) => [a.name, ...(a.aliases ?? []), a.institutionKey].filter(Boolean);
const suppressionEntries = (dir) => readJson(join(dir, 'suppression.json'), { entries: [] }).entries ?? [];
const suppressionOf = (entries, a) => {
  const name = String(a?.person?.name ?? '').trim();
  return (name ? suppressedPerson(entries, name, institutionsOf(a)) : null) ?? (a?.person?.email ? suppressedEmail(entries, a.person.email) : null);
};
// The account's current person's keys, or null when there is no person, no key can be made, or they are suppressed: nothing is current.
const currentOf = (a, entries) => (suppressionOf(entries, a) ? null : currentKeys(a));
// The account must have a named person who is not suppressed: the seat is the job that person holds, and a forgotten or opted-out
// person's book cannot be started again. Returns the person's keys, which stamp whatever is recorded (never a null stamp).
function requirePerson(dir, a) {
  const name = String(a.person?.name ?? '').trim();
  if (!name) throw new Error(`${a.name} has no named person, so there is no seat to record anything about. Name one first (outbound account set-person).`);
  const sup = suppressionOf(suppressionEntries(dir), a);
  if (sup) throw new Error(`The person on ${a.name} is suppressed (${sup.reason ?? 'suppressed'}). Nothing is recorded about them.`);
  const keys = currentKeys(a);
  if (!keys) throw new Error(`The name on ${a.name} has no letters or digits to make a key from, so nothing can be recorded about the person. Write their name out (outbound account set-person).`);
  return keys;
}
// Strict: the entry carries the current person's own stamp (all the name tokens, this account). Anything else, including an entry with no
// stamp or one of an earlier form, is not current, so a doubt fails towards not inheriting.
const isMine = (entry, keys) => !!keys && newForm(entry) && entry.person === keys.person;

// How an entry matches a name in an account's book: 'strict' (all the name tokens), 'alt' (first and last only), or null.
export const stampKind = (entry, accountId, name) => {
  const k = personKeys(accountId, name);
  if (!k || !newForm(entry)) return null;
  // Any stored form of the name against any stored form on the entry (whenever the guard's sameName says so, the entry is theirs).
  const mine = [entry.person, ...(Array.isArray(entry.personForms) ? entry.personForms : [])];
  return entry.person === k.person || k.forms.some((f) => mine.includes(f)) ? 'strict' : entry.personAlt === k.alt ? 'alt' : null;
};
// Does this entry carry the stamp of the account's CURRENT person?
export const carriesCurrent = (entry, a) => isMine(entry, currentKeys(a));
// A deletion request (src/forget.mjs), for ONE book: whole items are deleted, never rewritten. An item goes when
//   (i) it carries the person's stamp in any form (all the name tokens, or first and last only; an earlier form of the stamp; and, in the book of
//       the account the request is run for or of an account that holds the person now, no stamp at all, since it cannot be told apart), or
//   (ii) it names them: a free-text field holds a token of the name written as a name, or dotted initials.
// Not deleted by (i): an item that matches on first and last name only and carries the stamp of that account's CURRENT person, who is someone else
// (the account is returned for a look). When the person was a FORMER person of the run account, every item of that account's book that does not
// carry the current person's stamp goes too. mode: 'empty' (the run account, the person is its current one: the seat and every item), 'bank'
// (an account at their bank), 'other' (another institution: nothing is deleted; `look` says whether a stamp of theirs is there).
export function forgetFromBook(doc, { accountId, owner, name, roles, mode, them = false, runAccount = false, runFormer = false, today }) {
  const items = Array.isArray(doc.items) ? doc.items : [];
  const kindOf = (e) => (name ? stampKind(e, accountId, name) : null) ?? (them && owner?.person?.name ? stampKind(e, accountId, owner.person.name) : null);
  if (mode === 'other') return { doc, byStamp: 0, named: 0, look: [doc.seat, ...items].some((e) => e && kindOf(e)) };
  let look = false;
  const stampHit = (e) => {
    if (mode === 'empty') return true;
    const kind = kindOf(e);
    if (kind === 'strict') return true;
    if (kind === 'alt') { if (!them && owner && carriesCurrent(e, owner)) { look = true; return false; } return true; }
    if (typeof e.person === 'string' && typeof e.personAlt !== 'string') return true;   // an earlier form of the stamp
    if (!newForm(e) && (them || runAccount)) return true;
    return runFormer && !!owner && !carriesCurrent(e, owner);
  };
  const seatGone = !!doc.seat && stampHit(doc.seat);
  let byStamp = seatGone ? 1 : 0;
  let named = 0;
  const kept = items.filter((i) => {
    if (stampHit(i)) { byStamp++; return false; }
    if (name && mode !== 'empty' && namesPerson(i, name, roles)) { named++; return false; }
    return true;
  });
  if (!byStamp && !named) return { doc, byStamp, named, look };
  return { doc: { ...doc, seat: seatGone ? null : doc.seat, items: kept, nextId: bookNextId(doc), forgotten: [...new Set([...forgottenDates(doc), today])] }, byStamp, named, look };
}

// The people on file at the account's bank (its own and every account of the same institution), as name tokens, and the words of the
// bank's own names: what a text may not name, and what is not a person when a word is capitalised.
export function bankAccounts(dir, a) {
  const mine = new Set(institutionsOf(a).map(norm).filter(Boolean));
  const all = listFiles(join(dir, 'accounts'), '.json').map((f) => readJson(join(dir, 'accounts', f), null)).filter((x) => x && typeof x.id === 'string');
  const same = all.filter((x) => x.id === a.id || (!!a.institutionKey && x.institutionKey === a.institutionKey) || institutionsOf(x).some((n) => mine.has(norm(n))));
  if (!same.some((x) => x.id === a.id)) same.push(a);
  return same;
}
function nameContext(dir, a, c) {
  const accounts = bankAccounts(dir, a);
  const roles = roleWordsOf(c?.knowledge, c?.seats);
  return {
    people: accounts.map((x) => personNameTokens(x.person?.name, roles)).filter((t) => t.length),
    roles,
    words: new Set(accounts.flatMap((x) => institutionsOf(x)).flatMap((n) => norm(n).split(' ')).filter(Boolean)),
    // every name the bank goes by, with its legal suffixes stripped too, and its key: what a suppression entry is hashed at
    institutions: [...new Set(accounts.flatMap((x) => institutionsOf(x)).flatMap((n) => [n, canonBank(n)]).filter(Boolean))],
  };
}

// ---- The seat --------------------------------------------------------------------------------------------------------------------
export function setSeat({ dir, id, seat, by, rules, now = new Date() }) {
  const who = byName(by, 'A name for who made the change (--by)');
  const c = rulesOf(rules);
  const s = c.seats.find((x) => x.id === str(seat));
  if (!s) throw new Error(`"${str(seat)}" is not a seat in contacts.json. Use ${c.seats.map((x) => x.id).join(', ')}.`);
  const a = loadAccount(dir, id);
  const keys = requirePerson(dir, a);
  const doc = readBook(dir, id);
  doc.seat = { id: s.id, ...stamp(keys), setBy: who, setAt: now.toISOString() };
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
function checkSource(src, kr, c, rules, today, status, a, personal) {
  const s = isObj(src) ? src : {};
  const type = str(s.type);
  if (!SOURCE_TYPES.includes(type)) throw new Error(`The source needs a type: ${SOURCE_TYPES.join(' or ')}.`);
  if (!kr.sources.includes(type)) throw new Error(`A ${kr.name} item cannot come from a ${type} source. It may come from: ${kr.sources.join(', ')}.`);
  if (type === 'public' && !PUBLIC_KINDS.has(kr.name)) throw new Error(`A ${kr.name} item cannot come from a public source. Only ${[...PUBLIC_KINDS].join(', ')} may.`);
  const quote = str(normaliseStored(s.quote));
  if (quote.length > c.knowledge.maxTextChars) throw new Error(`The quote is ${quote.length} characters; the most is ${c.knowledge.maxTextChars}.`);
  personal('quote', quote);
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


// Every check on an item's fields, shared by recording and confirming (a principal's edits are checked as a new item is). Returns what is
// stored: the cleaned text, source and kind-specific fields, and the dates.
function buildFields({ c, rules, dir, a, kr, text, source, status, given, today, notPersonal = false }) {
  const overrides = [];
  const personal = (what, value) => checkPersonal(rules, what, value, { notPersonal, overrides });
  const body = str(normaliseStored(text));
  if (!body) throw new Error('The text of the item is required (--text).');
  if (body.length > c.knowledge.maxTextChars) throw new Error(`The text is ${body.length} characters; the most is ${c.knowledge.maxTextChars}. Say it shorter.`);
  personal('text', body);
  const ctx = nameContext(dir, a, c);
  const np = namesProblem(body, ctx, c.knowledge);
  if (np) { if (!notPersonal) throw new Error(`The text was not stored. ${np.reason}`); overrides.push({ what: 'text', category: 'names' }); }
  const src = checkSource(source, kr, c, rules, today, status, a, personal);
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
      const title = str(normaliseStored(g.title));
      if (title.length > c.knowledge.maxTitleChars) throw new Error(`The job title is ${title.length} characters; the most is ${c.knowledge.maxTitleChars}. A title, never a name.`);
      personal('title', title);
      const tp = titleProblem(title, ctx, c.knowledge, c.seats);
      if (tp) throw new Error(`The title was not stored. ${tp.reason}`);
      extra.title = title;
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
  return { body, src, extra, observedOn, expiresOn, overrides };
}

// What is kept when a principal said a text is not about a person: who, when, and the kind of wording it was. Never handed to a later step.
const personalNote = (overrides, who, now) => (overrides.length ? { notPersonal: { by: who, at: now.toISOString(), about: [...new Set(overrides.map((o) => `${o.what}: ${o.category}`))] } } : {});

// The same proposal, stored twice: the same (proposalId, index); a proposalId with no index and the same kind and text; a public page with
// the same kind, address and quote. Whatever became of the first (a rejected proposal is not proposed again).
function duplicateOf(doc, kind, body, src) {
  const gone = src.proposalId && (doc.rejected ?? []).some(([p, n]) => p === src.proposalId && (n === null || !Number.isInteger(src.index) || n === src.index));
  if (gone) return { id: '(removed)', status: 'rejected' };
  return doc.items.find((i) => {
    const o = i.source ?? {};
    if (src.proposalId && o.proposalId === src.proposalId) {
      if (Number.isInteger(src.index) && Number.isInteger(o.index)) return o.index === src.index;
      return i.kind === kind && i.text === body;
    }
    return src.type === 'public' && o.type === 'public' && i.kind === kind && o.url === src.url && o.quote === src.quote;
  });
}

export function addItem({ dir, id, kind, text, source, by, status = 'confirmed', proposedBy, seatRef, title, who, byDate, notPersonal = false, rules, now = new Date() }) {
  const c = rulesOf(rules);
  const kr = kindRule(c, kind);
  if (!['confirmed', 'proposed'].includes(status)) throw new Error('An item is added as confirmed (by a principal) or proposed (to be confirmed by one).');
  const confirmer = status === 'confirmed' ? byName(by, 'A name for who recorded it (--by)') : null;
  const proposer = status === 'proposed' ? proposerId(proposedBy) : null;
  const a = loadAccount(dir, id);
  const keys = requirePerson(dir, a);
  const today = ymd(now);
  const f = buildFields({ c, rules, dir, a, kr, text, source, status, given: { seatRef, title, who, byDate }, today, notPersonal: notPersonal === true && status === 'confirmed' });
  const doc = readBook(dir, id);
  const dup = duplicateOf(doc, kr.name, f.body, f.src);
  if (dup) throw new Error(`This is already stored as ${dup.id} (${dup.status}): the same ${f.src.type === 'public' ? 'page and quote' : `proposal${Number.isInteger(f.src.index) ? ` item ${f.src.index}` : ''}`}. It is not stored twice.`);
  const n = doc.nextId;
  const item = {
    id: `i${n}`, kind: kr.name, text: f.body, seat: isMine(doc.seat, keys) ? doc.seat.id : null, ...f.extra, source: f.src, observedOn: f.observedOn, expiresOn: f.expiresOn, ...stamp(keys), status,
    ...(status === 'proposed' ? { proposedBy: proposer } : { confirmedBy: confirmer, confirmedAt: now.toISOString(), ...personalNote(f.overrides, confirmer, now) }),
  };
  if (status === 'confirmed') settle(doc, item, kr, keys);
  doc.items.push(item);
  doc.nextId = n + 1;
  saveBook(dir, doc);
  audit(dir, { type: 'contactbook_item_added', accountId: id, itemId: item.id, kind: item.kind, status, source: f.src.type, by: confirmer ?? proposer });
  return { item, book: doc };
}

// A single kind holds one confirmed item for the current person: confirming a newer one makes the earlier one superseded (kept, with who
// replaced it). An item older than the one already confirmed is refused instead of being superseded the moment it is recorded. Items of a
// former contact are not this person's and are left as they are.
function settle(doc, item, kr, keys) {
  if (!kr.single) return;
  const live = doc.items.filter((i) => i.kind === item.kind && i.status === 'confirmed' && i.id !== item.id && isMine(i, keys));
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
export function confirmItem({ dir, id, item: itemId, by, edits, notPersonal = false, rules, now = new Date() }) {
  const who = byName(by, 'A name for who confirmed it (--by)');
  const c = rulesOf(rules);
  const a = loadAccount(dir, id);
  const doc = readBook(dir, id);
  const it = findItem(doc, itemId);
  if (it.status !== 'proposed') throw new Error(`Item ${it.id} is ${it.status}; only a proposed item can be confirmed.`);
  const keys = requirePerson(dir, a);
  if (!isMine(it, keys)) throw new Error(`Item ${it.id} came from dealings with a previous contact, so it cannot be confirmed for the person now on this account.`);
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
  const f = buildFields({ c, rules, dir, a, kr, text: 'text' in e ? e.text : it.text, source: it.source, status: 'proposed', given, today, notPersonal: notPersonal === true });
  const changed = [];
  if (f.body !== it.text) changed.push('text');
  if (kr.name !== it.kind) changed.push('kind');
  for (const k of ['seatRef', 'title', 'who', 'byDate']) if ((f.extra[k] ?? undefined) !== (it[k] ?? undefined)) changed.push(k);
  for (const k of ['seatRef', 'title', 'who', 'byDate']) delete it[k];
  Object.assign(it, { kind: kr.name, text: f.body, ...f.extra, observedOn: f.observedOn, expiresOn: f.expiresOn, ...(changed.length ? { editedFields: changed } : {}) });
  settle(doc, it, kr, keys);
  Object.assign(it, { status: 'confirmed', confirmedBy: who, confirmedAt: now.toISOString(), ...personalNote(f.overrides, who, now) });
  saveBook(dir, doc);
  audit(dir, { type: 'contactbook_item_confirmed', accountId: id, itemId: it.id, kind: it.kind, by: who, ...(changed.length ? { edited: changed } : {}) });
  return { item: it, book: doc };
}
export function rejectItem({ dir, id, item: itemId, by, now = new Date() }) {
  const who = byName(by, 'A name for who rejected it (--by)');
  const doc = readBook(dir, id);
  const it = findItem(doc, itemId);
  if (it.status !== 'proposed') throw new Error(`Item ${it.id} is ${it.status}; only a proposed item can be rejected. To take back a confirmed one, withdraw it.`);
  // A rejected proposal is removed from the file, text and quote with it. What stays is the pair (proposal, place) so it is not proposed again.
  doc.items = doc.items.filter((x) => x !== it);
  if (it.source?.proposalId) doc.rejected = [...(Array.isArray(doc.rejected) ? doc.rejected : []), [it.source.proposalId, Number.isInteger(it.source.index) ? it.source.index : null]];
  saveBook(dir, doc);
  audit(dir, { type: 'contactbook_item_rejected', accountId: id, itemId: it.id, kind: it.kind, by: who });
  return { item: { id: it.id, kind: it.kind, status: 'rejected', rejectedBy: who, rejectedAt: now.toISOString() }, book: doc };
}
// Withdrawing a confirmed item of a single kind brings back the most recent earlier one it had superseded, if that one is unexpired and is
// the current person's; otherwise the kind is unknown again. (A proposed item never superseded anything, so rejecting one restores nothing.)
export function withdrawItem({ dir, id, item: itemId, by, now = new Date() }) {
  const who = byName(by, 'A name for who withdrew it (--by)');
  const doc = readBook(dir, id);
  const it = findItem(doc, itemId);
  if (it.status !== 'confirmed') throw new Error(`Item ${it.id} is ${it.status}; only a confirmed item can be withdrawn.`);
  Object.assign(it, { status: 'withdrawn', withdrawnBy: who, withdrawnAt: now.toISOString() });
  const a = readJson(join(dir, 'accounts', `${safeId(id)}.json`), null);
  const keys = a ? currentKeys(a) : null;
  const back = doc.items
    .filter((i) => i.kind === it.kind && i.status === 'superseded' && i.id !== it.id && isMine(i, keys) && String(i.expiresOn) >= ymd(now))
    .sort((p, q) => String(q.observedOn).localeCompare(String(p.observedOn)) || numOf(q.id) - numOf(p.id))[0];
  let restored = null;
  if (back && isMine(it, keys) && !doc.items.some((i) => i.kind === it.kind && i.status === 'confirmed' && isMine(i, keys))) {
    back.status = 'confirmed';
    delete back.supersededBy;
    back.restoredAt = now.toISOString();
    restored = back.id;
  }
  saveBook(dir, doc);
  audit(dir, { type: 'contactbook_item_withdrawn', accountId: id, itemId: it.id, kind: it.kind, by: who, ...(restored ? { restored } : {}) });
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
  if (!isMine(it, currentKeys(a))) throw new Error(`Item ${it.id} came from dealings with a previous contact, so it cannot be closed.`);
  Object.assign(it, { status: 'done', doneBy: who, doneOn: ymd(now) });
  saveBook(dir, doc);
  audit(dir, { type: 'contactbook_item_done', accountId: id, itemId: it.id, kind: it.kind, by: who });
  return { item: it, book: doc };
}

// ---- Reading ---------------------------------------------------------------------------------------------------------------------
// 'expired' is computed here, on read: a confirmed item stops counting the day after its expiresOn.
export const itemState = (item, today = ymd(new Date())) => (item?.status === 'confirmed' && String(item.expiresOn) < today ? 'expired' : item?.status);

// The only reader later phases use: the confirmed, unexpired, open items of one account that belong to its CURRENT person, of kinds that are
// enabled in the rules now, as a small projection. Nothing is returned for an account whose person is suppressed. An item whose text or title
// names a person on file at the bank NOW (a person can be put on file after an item was written), or puts words on one, is left out, and
// counted in the array's `withheld` (not part of its JSON). The source (the quote is the person's own words; the address; the channel), the
// principals' names and the person keys are not in it. Ids look like the call inputs' ("contact:i3").
export function knownFor({ dir, id, today = ymd(new Date()), rules }) {
  const c = rulesOf(rules);
  const a = readJson(join(dir, 'accounts', `${safeId(id)}.json`), null);
  const out = [];
  let withheld = 0;
  const entries = suppressionEntries(dir);
  const keys = a ? currentOf(a, entries) : null;
  if (keys) {
    const ctx = nameContext(dir, a, c);
    for (const i of readBook(dir, id).items) {
      if (!isMine(i, keys) || itemState(i, today) !== 'confirmed' || c.knowledge.kinds[i.kind]?.enabled !== true) continue;
      if (i.notPersonal) { withheld++; continue; }   // stored with --not-personal: a principal's reading, never handed on
      // A person on file now, or a person who is suppressed (a forgotten person is no longer on file, but must never come back by name).
      if (namesProblem(i.text, ctx, c.knowledge) || (i.title && (titleProblem(i.title, ctx, c.knowledge, c.seats)?.what === 'name'))
        || mentionsSuppressed(entries, [i.text, i.title].filter(Boolean), ctx.institutions)) { withheld++; continue; }
      out.push({
        id: `contact:${i.id}`, kind: i.kind, text: i.text,
        ...(i.seatRef ? { seatRef: i.seatRef } : {}), ...(i.title ? { title: i.title } : {}), ...(i.who ? { who: i.who } : {}), ...(i.byDate ? { byDate: i.byDate } : {}),
        observedOn: i.observedOn, expiresOn: i.expiresOn,
      });
    }
  }
  Object.defineProperty(out, 'withheld', { value: withheld, enumerable: false });
  return out;
}
// The enabled kinds with nothing confirmed, unexpired and open for the current person: what is still unknown about the seat.
export function unknownKinds({ dir, id, today = ymd(new Date()), rules }) {
  const c = rulesOf(rules);
  const have = new Set(knownFor({ dir, id, today, rules }).map((i) => i.kind));
  return KINDS.filter((k) => c.knowledge.kinds[k].enabled && !have.has(k)).map((k) => ({ kind: k, label: c.knowledge.kinds[k].label }));
}
// The full reader, for a principal's screen: the seat and the items with their state, split into the current person's and a former
// contact's (kept for the record, never used), whether the person is suppressed (then nothing is used), and the dates a deletion request
// removed something. Not for a model.
export function principalView({ dir, id, rules, today = ymd(new Date()) }) {
  const c = rulesOf(rules);
  const a = loadAccount(dir, id);
  const entries = suppressionEntries(dir);
  const sup = suppressionOf(entries, a);
  const keys = currentKeys(a);
  const ctx = nameContext(dir, a, c);
  const doc = readBook(dir, id);
  const withState = (i) => ({ ...structuredClone(i), state: itemState(i, today), ...(namesProblem(i.text, ctx, c.knowledge) ? { names: true } : {}) });
  return {
    suppressed: sup ? (sup.reason ?? 'suppressed') : null,
    seat: isMine(doc.seat, keys) ? structuredClone(doc.seat) : null,
    formerSeat: doc.seat && !isMine(doc.seat, keys) ? { id: doc.seat.id } : null,
    current: doc.items.filter((i) => isMine(i, keys)).map(withState),
    former: doc.items.filter((i) => !isMine(i, keys)).map(withState),
    forgotten: doc.forgotten ?? [],
  };
}

// The seats at the account's bank: each seat in the list (and any seat id that an account holds or an item names but the list no longer has,
// marked) with the accounts that hold it, and the seats and titles that confirmed items name as taking part in the decision, where nobody
// is named. Only a seat or item stamped with an account's CURRENT person counts, and nothing counts for a suppressed person. Account ids and
// institution names only: never a person's name.
export function bankRoster({ dir, id, rules, today = ymd(new Date()) }) {
  const c = rulesOf(rules);
  const a = loadAccount(dir, id);
  const entries = suppressionEntries(dir);
  const accounts = bankAccountsByKey(dir, a);
  const held = new Map();   // seat id -> [{ accountId, name }]
  const named = new Set();
  const titles = new Map();
  for (const x of accounts.sort((p, q) => p.id.localeCompare(q.id))) {
    const keys = currentOf(x, entries);
    const book = readBook(dir, x.id);
    if (isMine(book.seat, keys)) held.set(book.seat.id, [...(held.get(book.seat.id) ?? []), { accountId: x.id, name: x.name }]);
    for (const i of book.items) {
      if (i.kind !== 'other_decider_seat' || !isMine(i, keys) || itemState(i, today) !== 'confirmed') continue;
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
// The roster lists the accounts of the same institution key (or the account alone when it has none).
const bankAccountsByKey = (dir, a) => (a.institutionKey
  ? listFiles(join(dir, 'accounts'), '.json').map((f) => readJson(join(dir, 'accounts', f), null)).filter((x) => x && typeof x.id === 'string' && x.institutionKey === a.institutionKey)
  : [a]);

// ---- The view, for the command line ------------------------------------------------------------------------------------------------
const sourceLine = (s) => (s.type === 'public'
  ? `a public page (${s.url}), read ${s.retrievedAt}`
  : `${s.channel === 'email' ? 'an email' : `a ${s.channel}`} on ${s.on}${s.proposalId ? `, proposal ${s.proposalId}${Number.isInteger(s.index) ? ` item ${s.index}` : ''}` : ''}`);
export function renderContactBook({ dir, id, rules, today = ymd(new Date()) }) {
  const c = rulesOf(rules);
  const a = loadAccount(dir, id);
  const v = principalView({ dir, id, rules, today });
  const L = [`Contact book: ${a.name} (${id}). For principals only. Nothing here is sent, and no model reads it.`, ''];
  if (v.suppressed) L.push(`The person on this account is suppressed (${v.suppressed}). Nothing below is used or handed to a later step.`);
  L.push(v.seat ? `Seat: ${seatLabel(c, v.seat.id)} (set by ${v.seat.setBy}, ${v.seat.setAt.slice(0, 10)}).` : 'Seat: not set. Set it with: outbound contactbook seat --account ' + id + ' --set SEAT --by NAME');
  if (v.formerSeat) L.push(`A seat (${seatLabel(c, v.formerSeat.id)}) was set for a previous contact. It is kept for the record and not used.`);
  if (v.forgotten.length) L.push(`A deletion request removed entries from this book on ${v.forgotten.join(', ')}.`);
  L.push('');
  const line = (i) => {
    const extra = [i.seatRef ? `seat ${seatLabel(c, i.seatRef)}` : '', i.title ? `title ${i.title}` : '', i.who ? `who ${i.who}` : '', i.byDate ? `by ${i.byDate}` : ''].filter(Boolean).join(', ');
    L.push(`  ${i.id} [${i.state}] ${i.text}${extra ? ` (${extra})` : ''}`);
    L.push(`      from ${sourceLine(i.source)}; observed ${i.observedOn}; counts until ${i.expiresOn}${i.confirmedBy ? `; confirmed by ${i.confirmedBy}` : i.proposedBy ? `; proposed by ${i.proposedBy}, waiting for a principal` : ''}${i.supersededBy ? `; replaced by ${i.supersededBy}` : ''}${i.withdrawnBy ? `; withdrawn by ${i.withdrawnBy}` : ''}${i.rejectedBy ? `; rejected by ${i.rejectedBy}` : ''}${i.doneBy ? `; done ${i.doneOn}, by ${i.doneBy}` : ''}${i.editedFields ? `; edited when confirmed: ${i.editedFields.join(', ')}` : ''}${i.names ? '; NOT handed to later steps: it names a person on file at this bank now (reword it: withdraw it and record it again)' : ''}`);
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
