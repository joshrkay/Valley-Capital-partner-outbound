// The people directory (docs/people-directory.md): one document per bank, people/<bank>.json in the private data folder, listing for each
// seat that matters the people the tool has ALREADY seen in that seat, with the page that says so. Phase 1 builds it only from what the tool
// holds: the person findings in the briefs of the accounts at the bank (research/<account>.json, the bank.people question) and the person
// facts in the bank's disclosure sweep (sweeps/<bank>.json). Code only: no model is called, no page is requested, and no model-facing
// action loads people/ (src/uow.mjs, test/people-handoff.test.mjs).
//
// What a record holds (docs/listening-sources.md B.6.5 item 2): the person key, the name, the title as the best source writes it, the seat,
// and its sources (page, kind, dates). NO QUOTE is stored (it stays where it already lives, in the finding or fact the source's ref points
// to), no biography, history, education, social link, address, number, photo or notes, and no host that was refused.
//
// Sources are a CLOSED list: the bank's own site, a filing under a confirmed filer, listed regulator hosts, and press and event hosts a principal
// listed in people.json (both ship empty). A title is stored only when it is a bank's job title: no departure word, nothing personal, the contact
// book's closed vocabulary. A seat is placed only when the title EQUALS a form listed for the seat in people.json (after a rank prefix).
//
// Identity. A record is stored under a strict key (strictForm: the guard's folded name, generational suffix and apostrophe kept), so two people are
// one record only when their strict forms are equal. Suppression, rejection and deletion use the guard's generous forms and fail towards removing.
// The state of a person (candidate, sourced, corroborated, on an account, stale) is computed on read, and so is suppression.
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { readJson, writeJson, listFiles, audit, safeId } from './store.mjs';
import { REPO } from './paths.mjs';
import { norm, nameTokens, nameWords, personHashes, personHashesStored, suppressedEmail, suppressedPerson } from './guard.mjs';
import { hostBlocked, canonUrl } from './model.mjs';
import { ciksInUrl, canonBank, mentionsSuppressed, bankHost, sweepRel } from './sweep.mjs';
import { personalCheck, titleProblem, contactDetail } from './contactcheck.mjs';
import { FORUM_QUESTION } from './events.mjs';
import { LOADS } from './uow.mjs';

const DAY = 86400000;
const MAX_SOURCES = 12;
const str = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const ymd = (d) => new Date(d).toISOString().slice(0, 10);
const day = (s) => (/^\d{4}-\d{2}-\d{2}/.test(String(s ?? '')) ? String(s).slice(0, 10) : '');
const need = (v, what) => { const s = String(v ?? '').trim(); if (!s || s === 'true') throw new Error(`${what} is required.`); return s; };
const dayNum = (s) => Math.floor(Date.parse(`${s}T00:00:00Z`) / DAY);

export const KINDS = Object.freeze(['own_site', 'filing', 'regulator', 'press', 'event']);
export const STATES = Object.freeze(['candidate', 'sourced', 'corroborated']);
export const STATE_LABELS = Object.freeze({ candidate: 'Candidate', sourced: 'Sourced', corroborated: 'Corroborated', 'on an account': 'On an account', disagree: 'Roles disagree', stale: 'Stale' });
export const LINKEDIN_LABEL = 'Search LinkedIn (opens in your browser; nothing comes back to this tool)';
const STRONG = new Set(['own_site', 'filing', 'regulator']);   // a page that makes a person more than a candidate
const TRUSTED = STRONG;                                         // and the pages whose newest title decides the seat
// Hosts that are never a source, whatever models.json says (a floor under models.json research.fetchBlockedDomains): LinkedIn, social sites,
// redirectors, archives and caches (a page they hold is a copy of something else), people-search sites and data brokers.
export const FLOOR_BLOCKED = Object.freeze([
  'linkedin.com', 'lnkd.in', 'licdn.com', 'facebook.com', 'fb.com', 'fb.me', 'instagram.com', 'x.com', 'twitter.com', 't.co', 'threads.net', 'bsky.app', 'tiktok.com', 'youtube.com', 'youtu.be', 'github.com',
  'web.archive.org', 'archive.org', 'archive.ph', 'archive.is', 'webcache.googleusercontent.com', 'googleusercontent.com', 'bit.ly', 'tinyurl.com', 'ow.ly', 'bit.us',
  'whitepages.com', 'spokeo.com', 'truepeoplesearch.com', 'beenverified.com', 'radaris.com', 'mylife.com', 'crunchbase.com', 'zoominfo.com', 'rocketreach.co', 'contactout.com', 'leadiq.com', 'apollo.io', 'signalhire.com', 'lusha.com',
  'adapt.io', 'salesintel.io', 'lnkedin.com', 'linkdin.com', 'linked.in', 'familytreenow.com', 'ghostarchive.org', 'cachedview.com', 'searchpeoplefree.com', 'cyberbackgroundchecks.com', 'clustrmaps.com', 'peoplelooker.com', '411.com', 'anywho.com', 'ussearch.com', 'seamless.ai', 'lead411.com', 'cognism.com', 'uplead.com', 'hunter.io',
  'archive.today', 'archive.li', 'archive.vn', 'archive.fo', 'archive.md', 'translate.goog', 'ampproject.org', 'cachedview.nl', 'xing.com', 'theorg.com',
]);
// And any host whose registrable NAME is one of these, under any suffix (linkedin.cn, linkedin.co.uk, xing.de): LinkedIn, professional networks, social
// sites and the common people-search and data-broker sites. A host like this can never be accepted from pressHosts or eventHosts.
export const FLOOR_LABELS = Object.freeze(['linkedin', 'xing', 'theorg', 'facebook', 'instagram', 'twitter', 'tiktok', 'threads', 'whitepages', 'spokeo', 'truepeoplesearch', 'beenverified', 'radaris', 'mylife', 'fastpeoplesearch',
  'peoplefinders', 'intelius', 'zabasearch', 'thatsthem', 'usphonebook', 'idcrawl', 'truthfinder', 'instantcheckmate', 'nuwber', 'peekyou', 'pipl', 'familytreenow', 'ghostarchive', 'cachedview', 'searchpeoplefree', 'cyberbackgroundchecks', 'clustrmaps', 'peoplelooker', '411', 'anywho', 'ussearch', 'lead411', 'cognism', 'uplead', 'zoominfo', 'rocketreach', 'contactout', 'leadiq', 'signalhire', 'lusha', 'crunchbase', 'archive']);
const regLabel = (host) => { const l = String(host ?? '').toLowerCase().split('.').filter(Boolean); if (l.length < 2) return l[0] ?? ''; return (l.at(-1).length === 2 && ['co', 'com', 'org', 'net', 'gov', 'edu', 'ac'].includes(l.at(-2)) && l.length >= 3 ? l.at(-3) : l.at(-2)); };
const LOOKALIKE_LABELS = new Set(['linkedin', 'linked-in', 'linkedln', 'lnkedin', 'linkdin']);   // any host label that is one of these, at any depth
export const isFloorHost = (host) => { const h = String(host ?? '').toLowerCase().replace(/\.$/, ''); return !!h && (FLOOR_BLOCKED.some((d) => h === d || h.endsWith(`.${d}`)) || FLOOR_LABELS.includes(regLabel(h)) || h.split('.').some((l) => LOOKALIKE_LABELS.has(l)) || h.includes('linkedin')); };

// ---- Names: the only place a name is turned into a key or compared ------------------------------------------------------------------
// Every key a name may have at a bank in the guard's own forms (the guard may give more than one where an old and a newer form differ). These are
// the GENEROUS keys: used to check suppression, rejection and deletion, where a wrong match removes a person rather than keeping one.
export const personKeys = (name, institutionKey) => (nameTokens(name).length ? [...new Set(personHashes(str(name), [institutionKey]))] : []);
// The STRICT form of a name, for the record key: the guard's folded words (nameWords) in WRITTEN order, honorifics dropped, a generational suffix kept
// (jr, sr, ii, iii, iv), a single-letter initial KEPT (so "Jordan A. Sample" and "Jordan B. Sample" are two records), an apostrophe between letters
// kept inside the word (O'Sample is osample), and one narrow comma rule: exactly one comma, both sides only name words, the left side one or two words
// -> the right side then the left ("Sample, Jordan" is "Jordan Sample"). A trailing credential is NOT dropped here ("Jordan Sample MBA" is its own
// strict name; the name cleaning drops one written after a comma). Built from the guard's exported helper: its fold table is not copied.
const HONORIFICS = new Set(['mr', 'mrs', 'ms', 'miss', 'mx', 'dr', 'prof', 'sir', 'esq', 'phd', 'cpa', 'cfa']);
const SUFFIXES = new Set(['jr', 'sr', 'ii', 'iii', 'iv']);
const NAME_ONLY = /^[\p{L}\p{M}'’. -]+$/u;
export function strictForm(name) {
  let s = str(name).replace(/(?<=\p{L})['’`](?=\p{L})/gu, '').replace(/\bph\.?\s?d\b\.?/gi, 'phd');
  const parts = s.split(',');
  const rightWords = parts.length === 2 ? nameWords(parts[1]) : [];
  const swap = parts.length === 2 && NAME_ONLY.test(parts[0].trim()) && NAME_ONLY.test(parts[1].trim()) && parts[0].trim().split(/\s+/).length <= 2 && !(rightWords.length && rightWords.every((t) => HONORIFICS.has(t) || SUFFIXES.has(t)));
  if (swap) s = `${parts[1]} ${parts[0]}`;
  const words = nameWords(s.replace(/(?<![\p{L}\p{N}])([A-Za-z])\.?(?![\p{L}\p{N}])/gu, '$1zinit'));   // an initial survives the guard's helper as a word of its own
  const base = words.filter((t) => !HONORIFICS.has(t) && !SUFFIXES.has(t));
  if (!base.length) return '';
  const suffix = words.filter((t) => SUFFIXES.has(t)).at(-1);
  return `${base.join(' ')}${suffix ? ` gen${suffix}` : ''}`;
}
// The key a record is stored under: the guard's hash scheme over the strict form (the canonical hash, the first the guard gives).
export const personKey = (name, institutionKey) => { const f = strictForm(name); return f ? personHashesStored(f, [institutionKey])[0] ?? null : null; };
// Every hash the guard stores for a name (the canonical one first; there may be more than one): what a rejected entry is stored as.
export const storedKeys = (name, institutionKey) => (nameTokens(name).length ? [...new Set(personHashesStored(str(name), [institutionKey]))] : []);
// Are these the same person? Any shared key says so.
export const sameKeys = (a, b) => { const set = new Set(b); return a.some((k) => set.has(k)); };
// A name that mixes scripts inside one word (a Latin name with one Cyrillic letter) is a look-alike, not a name.
const SCRIPTS = [['Latin', /\p{Script=Latin}/u], ['Cyrillic', /\p{Script=Cyrillic}/u], ['Greek', /\p{Script=Greek}/u], ['Armenian', /\p{Script=Armenian}/u], ['Hebrew', /\p{Script=Hebrew}/u], ['Arabic', /\p{Script=Arabic}/u],
  ['Japanese-Chinese', /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u], ['Hangul', /\p{Script=Hangul}/u], ['Devanagari', /\p{Script=Devanagari}/u], ['Thai', /\p{Script=Thai}/u], ['Georgian', /\p{Script=Georgian}/u]];
export const mixesScripts = (name) => String(name ?? '').split(/[^\p{L}\p{M}]+/u).filter(Boolean).some((w) => SCRIPTS.filter(([, re]) => re.test(w)).length > 1);

// ---- Where it lives ----------------------------------------------------------------------------------------------------------------
// One file per bank, named as the sweep names its own: fdic:<CERT> becomes people/fdic-<CERT>.json.
export function peopleRel(institutionKey) {
  const m = /^fdic:(\d{1,10})$/.exec(String(institutionKey ?? '').trim());
  if (!m) throw new Error(`"${institutionKey}" is not a bank key. Keys look like fdic:<CERT>.`);
  return `people/${safeId(`fdic-${m[1]}`)}.json`;
}
export const peoplePath = (dir, institutionKey) => join(dir, peopleRel(institutionKey));
const KEY_FORM = /^sha256:[0-9a-f]{64}$/;

// What each action loads. LOADS.peopleBuild holds what no other store's own hand-off test reserves (the accounts, the suppression list, the bank
// list, the confirmed filers, the aliases, the directory); the briefs and the bank's sweep are added here, narrowed to one bank where the stores
// allow it. Which accounts are at a bank is known only from the accounts themselves, so without `accountIds` accounts/ and research/ are loaded
// whole; with them (accountsAt, from a first read of accounts/) each is one document. The bank list (sources/fdic/institutions.json), the
// confirmed filers and the aliases are one document each for every bank: they cannot be narrowed. Showing reads the bank's one document and the
// suppression list (a person suppressed after a build is hidden on read).
export function peopleLoads(kind, institutionKey, accountIds = null) {
  const rel = peopleRel(institutionKey);
  if (kind === 'show') return [rel, 'suppression.json'];
  if (kind !== 'build') throw new Error(`Unknown people action "${kind}".`);
  const rest = LOADS.peopleBuild.filter((p) => p !== 'people/' && p !== 'accounts/');
  const ids = Array.isArray(accountIds) ? accountIds.map(safeId) : null;
  return [...(ids ? ids.map((id) => `accounts/${id}.json`) : ['accounts/']), ...rest, ...(ids ? ids.map((id) => `research/${id}.json`) : ['research/']), sweepRel(institutionKey), rel];
}

// ---- The rules (people.json), checked where they are used ----------------------------------------------------------------------------
const HOST_FORM = /^(?=.{3,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const WORD_FORM = /^[a-z][a-z0-9_-]*$/;
const WORDS = /^[a-z]+$/;
export function validatePeopleRules(r) {
  if (!isObj(r)) return ['people.json is not an object'];
  const e = [];
  if (!str(r._note)) e.push('_note is required (it says every value is a placeholder)');
  if (!Number.isInteger(r.refreshDays) || r.refreshDays < 1 || r.refreshDays > 3650) e.push('refreshDays must be a whole number of days from 1 to 3650');
  if (r.maxQuoteWords !== undefined) e.push('maxQuoteWords is gone: the directory stores no quote');
  const k = r.sourceKinds;
  if (!isObj(k)) e.push('sourceKinds is required');
  else {
    for (const name of Object.keys(k)) if (!KINDS.includes(name)) e.push(`sourceKinds.${name} is not a kind the code knows (${KINDS.join(', ')})`);
    const ranks = [];
    for (const name of KINDS) {
      const s = k[name];
      if (!isObj(s)) { e.push(`sourceKinds.${name} is required`); continue; }
      if (!Number.isInteger(s.rank) || s.rank < 1 || s.rank > 20) e.push(`sourceKinds.${name}.rank must be a whole number from 1 to 20`);
      else if (ranks.includes(s.rank)) e.push(`sourceKinds.${name}.rank repeats another kind's rank`);
      else ranks.push(s.rank);
      if (!str(s.label)) e.push(`sourceKinds.${name}.label is required`);
      if (name === 'regulator') {
        if (!Array.isArray(s.hosts) || s.hosts.some((h) => !HOST_FORM.test(String(h)) || h === 'sec.gov')) e.push('sourceKinds.regulator.hosts must be a list of host names (sec.gov is a filing, never a regulator page)');
        else for (const h of s.hosts.filter((x) => isFloorHost(x))) e.push(`sourceKinds.regulator.hosts lists ${h}, a blocked site: it can never be a source`);
      } else if (s.hosts !== undefined) e.push(`sourceKinds.${name} has hosts, but only regulator does`);
    }
    for (const strong of ['own_site', 'filing']) for (const weak of ['press', 'event']) {
      if (Number.isInteger(k[strong]?.rank) && Number.isInteger(k[weak]?.rank) && k[strong].rank >= k[weak].rank) e.push(`sourceKinds.${strong} must outrank ${weak} (a lower rank is more trusted)`);
    }
  }
  for (const f of ['pressHosts', 'eventHosts']) {
    if (!Array.isArray(r[f]) || r[f].some((h) => !HOST_FORM.test(String(h)))) e.push(`${f} must be a list of host names (empty until a principal lists hosts)`);
    else for (const h of r[f].filter((x) => isFloorHost(x))) e.push(`${f} lists ${h}, a blocked site (LinkedIn, a social site, a people-search site, an archive or a data broker): it can never be a source`);
  }
  for (const f of ['titleVocabulary', 'signInPrefixes', 'nameRefuseWords', 'nameAmbiguousWords']) if (!Array.isArray(r[f]) || r[f].some((w) => !/^[a-z][a-z0-9-]*$/.test(String(w)))) e.push(`${f} must be a list of lower-case words`);
  const t = r.titleRules;
  if (!isObj(t)) e.push('titleRules is required');
  else {
    if (!Number.isInteger(t.maxWords) || t.maxWords < 2 || t.maxWords > 30) e.push('titleRules.maxWords must be a whole number from 2 to 30');
    if (!Array.isArray(t.cutWords) || !t.cutWords.length || t.cutWords.some((w) => !WORDS.test(String(w)))) e.push('titleRules.cutWords must be a list of lower-case words');
    if (!Array.isArray(t.departedWords) || !t.departedWords.length || t.departedWords.some((w) => !/^[a-z]+( [a-z]+)*$/.test(String(w)))) e.push('titleRules.departedWords must be a list of lower-case words or phrases');
  }
  if (!Array.isArray(r.signInWords) || !r.signInWords.length || r.signInWords.some((w) => !WORD_FORM.test(String(w)))) e.push('signInWords must be a list of lower-case words (sign-in and private areas)');
  if (!Array.isArray(r.rankPrefixes) || r.rankPrefixes.some((w) => !/^[a-z ]+$/.test(String(w)))) e.push('rankPrefixes must be a list of lower-case phrases');
  const s = r.seatTitles;
  if (!isObj(s)) e.push('seatTitles is required (a list of title forms for each seat)');
  else for (const [id, forms] of Object.entries(s)) {
    if (id.startsWith('_')) continue;
    if (!/^[a-z][a-z0-9_]{0,40}$/.test(id)) e.push(`seatTitles.${id} is not a seat id`);
    else if (!Array.isArray(forms) || forms.some((f) => !/^[a-z][a-z .,&'/-]*$/.test(String(f).toLowerCase()) || !norm(f))) e.push(`seatTitles.${id} must be a list of title forms (letters and spaces)`);
  }
  return e;
}
export function loadPeopleRules(root = REPO) {
  let r;
  try { r = JSON.parse(readFileSync(join(root, 'people.json'), 'utf8')); } catch (err) { throw new Error(`people.json could not be read: ${err.message}`); }
  const errs = validatePeopleRules(r);
  if (errs.length) throw new Error(`people.json has errors:\n  ${errs.join('\n  ')}`);
  return r;
}
// Built-in rules, for a deletion request: it must never wait on a rule file (src/forget.mjs).
export const defaultPeopleRules = () => ({
  _note: 'Built-in defaults, used only when people.json cannot be read.', refreshDays: 90,
  sourceKinds: { own_site: { rank: 1, label: 'The bank\'s own site' }, filing: { rank: 2, label: 'A filing under a confirmed filer' }, regulator: { rank: 3, label: 'A regulator\'s page', hosts: ['fdic.gov', 'federalreserve.gov', 'occ.gov', 'occ.treas.gov', 'ncua.gov'] }, press: { rank: 4, label: 'A press article' }, event: { rank: 5, label: 'An event page (a speaker list)' } },
  pressHosts: [], eventHosts: [], titleRules: { maxWords: 16, cutWords: ['since', 'from', 'effective'], departedWords: ['until', 'through', 'thru', 'former', 'formerly', 'retired', 'emeritus', 'emerita', 'ex', 'previously', 'past', 'outgoing', 'late', 'prior'] },
  signInWords: ['login', 'signin', 'sign-in', 'sso', 'owa', 'webmail', 'mail', 'intranet', 'portal', 'employees', 'secure', 'account', 'accounts', 'members', 'attendees', 'vpn', 'remote', 'premium', 'subscribers'], signInPrefixes: ['login', 'logon', 'attendee', 'registrant'], titleVocabulary: [], nameRefuseWords: ['catholic', 'pregnant', 'hiv', 'divorced', 'widow', 'cancer', 'republican', 'democrat'], nameAmbiguousWords: ['christian', 'gay', 'single', 'sober', 'bishop'], rankPrefixes: [], seatTitles: {},   // no seat forms: a record derived again under these is placed by the next build
});
// `rules` is loadRules() (with `people` when the caller has loaded people.json), the people rules themselves, or nothing: the shipped file.
function peopleRulesOf(rules) {
  const r = rules?.people ?? (rules?.sourceKinds ? rules : null);
  if (!r) return loadPeopleRules();
  const errs = validatePeopleRules(r);
  if (errs.length) throw new Error(`people.json has errors:\n  ${errs.join('\n  ')}`);
  return r;
}
const contactsOf = (rules) => (isObj(rules?.contacts) ? rules.contacts : rules);
function seatsOf(rules) {
  const seats = contactsOf(rules)?.seats;
  if (!Array.isArray(seats) || !seats.length || seats.some((s) => !isObj(s) || !str(s.id) || !Array.isArray(s.titleKeywords))) throw new Error('contacts.json has no list of seats, so a person cannot be placed in one.');
  return seats;
}
const blockedOf = (rules) => [...new Set([...FLOOR_BLOCKED, ...((rules?.models ?? rules)?.research?.fetchBlockedDomains ?? []).map((d) => String(d).toLowerCase().replace(/^\*?\./, ''))])];

// ---- Addresses ---------------------------------------------------------------------------------------------------------------------
const hostOf = (url) => { try { return new URL(String(url).trim()).hostname.toLowerCase().replace(/\.$/, '').replace(/^www\./, ''); } catch { return ''; } };
const hostIn = (h, d) => !!h && !!d && (h === d || h.endsWith(`.${d}`));
const inList = (h, list) => (list ?? []).some((d) => hostIn(h, String(d).toLowerCase()));
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const cikNum = (v) => { const d = String(v ?? '').replace(/\D/g, '').replace(/^0+/, ''); return d || ''; };
// A blocked domain written out in a text, as a whole domain: "alex.com" is not "x.com". A dot before it is allowed (a subdomain).
const namesBlocked = (text, blocked) => blocked.some((d) => new RegExp(`(?<![a-z0-9-])${esc(d)}(?![a-z0-9-])`, 'i').test(text));
const LINKEDIN_TEXT = /linkedin|lnkd\.in|licdn/i;
// Percent-decoding until the string stops changing; still changing after five passes is refused.
export function decodeFully(s) {
  let u = String(s ?? '');
  for (let i = 0; i < 6; i++) {
    let n;
    try { n = decodeURIComponent(u); } catch { n = u.replace(/%[0-9a-f]{2}/gi, (m) => { try { return decodeURIComponent(m); } catch { return m; } }); }
    if (n === u) return { value: u, stable: true };
    if (i === 5) return { value: n, stable: false };
    u = n;
  }
  return { value: u, stable: false };
}
// A path segment or query value that is itself an address: "://", "www.", or a host-like token (a dotted name ending in a common suffix, followed by
// a slash or the end). Known false positives: a segment or value that is a file or page name ending in one of these suffixes (acme.com, report.io, x.co).
const HOSTLIKE = /(?<![a-z0-9-])[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.(?:com|net|org|gov|edu|mil|info|biz|io|co|us|uk|de|ly|me|tv|app|dev|ai|xyz|online|site|link|page|cc|ws|to|gl|ink|rs|fm|so)(?=[/?#&=:;\s]|$)/i;
const looksLikeAddress = (v) => /:\/\//.test(v) || /%3a%2f%2f/i.test(v) || /^www\./i.test(v) || HOSTLIKE.test(v);
const b64text = (v) => { if (!/^[A-Za-z0-9+/_-]{16,}={0,2}$/.test(v)) return ''; try { return Buffer.from(v.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'); } catch { return ''; } };
const WEBMAIL_MAIL = /^mail\d*$/;
const segmentsOf = (decoded) => decoded.split(/[/;?&=#]/).map((x) => x.trim().toLowerCase()).filter(Boolean);
// A sign-in or private area: a host label or a path segment (a whole one, a file extension allowed) that is one of the words in people.json, mail
// followed by digits, or a file name that starts with login. "/about/our-staff" passes; "/staff/" and "staff.bank.test" do not.
const SIGNIN_PREFIXES = ['login', 'log-in', 'logon', 'attendee', 'registrant', 'authenticat', 'employee-dir'];
const PEOPLE_WORDS = new Set(['member', 'members', 'membership', 'staff', 'employee', 'employees', 'attendee', 'attendees', 'participant', 'participants', 'delegate', 'delegates', 'registrant', 'registrants', 'subscriber', 'subscribers']);
const AREA_WORDS = new Set(['directory', 'list', 'roster', 'area', 'only', 'portal', 'zone']);
// A segment made of a people word and an area word joined by hyphens or underscores (member-directory, staff_list, members-area, subscriber-only).
const pairsPeopleArea = (seg) => { const parts = seg.replace(/\.[a-z0-9]{1,5}$/, '').split(/[-_]+/); return parts.some((x) => PEOPLE_WORDS.has(x)) && parts.some((x) => AREA_WORDS.has(x)); };
export function signInProblem(url, words, prefixes = SIGNIN_PREFIXES) {
  let u;
  try { u = new URL(String(url).trim()); } catch { return false; }
  const set = new Set(words ?? []);
  const bad = (seg) => { const base = seg.replace(/\.[a-z0-9]{1,5}$/, ''); return pairsPeopleArea(seg) || set.has(seg) || set.has(base) || WEBMAIL_MAIL.test(base) || (prefixes ?? SIGNIN_PREFIXES).some((p) => base.startsWith(p)); };
  const labels = u.hostname.toLowerCase().replace(/\.$/, '').split('.').slice(0, -1);
  if (labels.some((l) => l === 'staff' || set.has(l) || WEBMAIL_MAIL.test(l))) return true;   // a bare /staff path segment is an ordinary page; a staff. host is a staff site
  return segmentsOf(`${decodeFully(u.pathname).value}?${decodeFully(u.search.slice(1)).value}#${decodeFully(u.hash.slice(1)).value}`).some(bad);
}

// Why an address is refused, whatever the kind of page; null when it may be considered.
export function addressProblem(url, blocked = FLOOR_BLOCKED) {
  let u;
  try { u = new URL(String(url).trim()); } catch { return 'unreadable'; }
  if (u.protocol !== 'https:') return u.protocol === 'http:' ? 'notHttps' : 'unreadable';
  if (u.username || u.password || /^https?:\/\/[^/?#]*@/i.test(String(url).trim())) return 'userinfo';
  if (u.port) return 'port';
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (host.startsWith('[') || /^[\d.]+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) return 'ipHost';
  if (host.split('.').some((l) => l.startsWith('xn--'))) return 'punycode';
  if (hostBlocked(url, blocked) || namesBlocked(host, blocked) || isFloorHost(host)) return 'blockedHost';
  const parts = [u.pathname, ...[...u.searchParams.values()], u.search, u.hash];
  const decoded = [];
  for (const p of parts) { const d = decodeFully(p); if (!d.stable) return 'undecodable'; decoded.push(d.value); }
  if (decoded.some((v) => namesBlocked(v, blocked) || LINKEDIN_TEXT.test(v))) return 'blockedInPath';
  const own = [...segmentsOf(decoded[0]), ...[...u.searchParams.values()].map((v) => decodeFully(v).value)];
  if (own.some((v) => looksLikeAddress(v)) || looksLikeAddress(decodeFully(u.hash.slice(1)).value)) return 'embedded';
  const cased = [...decoded[0].split(/[/;?&=#]/), ...[...u.searchParams.values()].flatMap((v) => decodeFully(v).value.split(/[/;?&=#]/))].map((x) => x.trim()).filter(Boolean);   // base64 is case sensitive
  if (cased.some((v) => { const t = b64text(v); return t && (/:\/\//.test(t) || namesBlocked(t, blocked) || looksLikeAddress(t)); })) return 'embedded';
  return null;
}

// Two sources of one site are one source: the registrable domain, as near as a list of two-part endings allows.
const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'gov', 'edu', 'ac']);
export function registrable(host) {
  const l = String(host ?? '').split('.').filter(Boolean);
  if (l.length <= 2) return l.join('.');
  return (l.at(-1).length === 2 && SECOND_LEVEL.has(l.at(-2)) ? l.slice(-3) : l.slice(-2)).join('.');
}

const rankOf = (pr, kind) => pr.sourceKinds[kind]?.rank ?? 99;
const byTrust = (pr) => (a, b) => (rankOf(pr, a.kind) - rankOf(pr, b.kind)) || String(b.pageDate).localeCompare(String(a.pageDate)) || String(b.retrievedAt).localeCompare(String(a.retrievedAt)) || String(a.url).localeCompare(String(b.url));
// The last day a page date can mean ("2026-09" is the end of September), or '' when it has none.
export function pageDay(s) {
  const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(String(s ?? ''));
  if (!m) return '';
  const y = Number(m[1]);
  if (!m[2]) return `${y}-12-31`;
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12) return '';
  const d = m[3] ? Number(m[3]) : new Date(Date.UTC(y, mo, 0)).getUTCDate();
  const out = new Date(Date.UTC(y, mo - 1, d));
  if (y < 1900 || out.getUTCMonth() !== mo - 1 || out.getUTCDate() !== d) return '';   // 2026-02-30 is no date
  return out.toISOString().slice(0, 10);
}
const newestDated = (pr) => (a, b) => String(pageDay(b.pageDate)).localeCompare(String(pageDay(a.pageDate))) || byTrust(pr)(a, b);

// What kind of page this is, or why it is refused. A closed list: the bank's own hosts, a confirmed filer, the listed regulators, and the
// press and event hosts a principal listed. `hint` 'event': the page came from the forum event list.
function classify(url, host, c, hint) {
  if (isFloorHost(host)) return { reason: 'blockedHost' };   // whatever any list says
  if (inList(host, c.bankHosts)) return { kind: 'own_site' };
  if (hostIn(host, 'sec.gov')) { const ciks = ciksInUrl(url); return ciks.length && ciks.every((x) => c.ciks.has(x)) ? { kind: 'filing' } : { reason: 'filerNotConfirmed' }; }
  if (inList(host, c.regulatorHosts)) return { kind: 'regulator' };
  if (hint === 'event') return inList(host, c.eventHosts) ? { kind: 'event' } : { reason: 'unlisted' };
  return inList(host, c.pressHosts) ? { kind: 'press' } : { reason: 'unlisted' };
}

// ---- Names and titles --------------------------------------------------------------------------------------------------------------
const CREDENTIALS = new Set(['mba', 'cfp', 'jd', 'ccim', 'mai', 'sior', 'cmb', 'cma', 'cia', 'frm', 'pmp', 'cams', 'crcm', 'cpa', 'cfa', 'phd', 'esq', 'cre', 'chfc', 'clu', 'cbp', 'cfe']);
const wordsOf = (t) => String(t ?? '').toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);
const departedSet = (pr) => new Set(pr.titleRules.departedWords);
// A departure word, or a departure phrase of several words ("no longer with"), anywhere in a text.
const hasDeparted = (text, pr) => { const t = ` ${wordsOf(text).join(' ')} `; return pr.titleRules.departedWords.some((w) => t.includes(` ${w} `)); };
// The words a job title may use: the contact book's closed vocabulary (contacts.json knowledge) with the extension listed in people.json
// (titleVocabulary) and the words of the bank's own names. Lower case.
function vocabOf(rules, ownNames = []) {
  const k = contactsOf(rules)?.knowledge ?? {};
  const pr = peopleRulesOf(rules);
  return new Set([...(k.titleWords ?? []), ...(k.titleAreaWords ?? []), ...(k.titleConnectives ?? []), ...pr.titleVocabulary, ...ownNames.flatMap((n) => wordsOf(n))].map((w) => String(w).toLowerCase()));
}
// A name is stored as a name and nothing else: bracketed or quoted segments are removed whole (a departure word in one refuses the source as
// departed); a comma cuts the name unless it is "Last, First" (both sides only name words) or the right side is a generational suffix; a credential
// after a comma is dropped; what remains must be two to five name-shaped words (letters, hyphen, apostrophe, an initial with or without a dot), none
// of them a word of the title vocabulary or a departure word. A personal word that is also a surname (Christian, Bishop) cannot be told apart.
// Returns { name } ("Last, First" is returned as "First Last") or { reason: 'name' | 'departed' }.
const wordIn = (set, w) => { const x = String(w).toLowerCase(); return set.has(x) || (x.length > 3 && x.endsWith('s') && set.has(x.slice(0, -1))); };
// The text with its ambiguous words (Christian, Gay, ...) left out: a name that personalCheck flags only because of one of them, in a position the name
// rules allow, is kept.
const withoutAmbiguous = (text, pr) => { const amb = new Set(pr.nameAmbiguousWords ?? []); return String(text ?? '').normalize('NFKC').split(/(\s+)/).filter((w) => !wordIn(amb, w.replace(/[^\p{L}]+/gu, ''))).join(''); };
export function cleanName(raw, rules, ownNames = []) {
  const pr = peopleRulesOf(rules);
  const dep = departedSet(pr);
  const nameRefuse = new Set(pr.nameRefuseWords);
  const ambiguous = new Set(pr.nameAmbiguousWords ?? []);
  const vocab = vocabOf(rules);   // the bank's own words are not excluded from a name: a person may be called Sample at Sample Bank
  let s = str(typeof raw === 'string' ? raw.normalize('NFKC') : raw);   // full-width and other compatibility letters become plain ones
  const removed = [];
  s = str(s.replace(/\([^)]*(?:\)|$)|\[[^\]]*(?:\]|$)|"[^"]*(?:"|$)|“[^”]*(?:”|$)/g, (m) => { removed.push(m); return ' '; }).replace(/[()[\]"“”]/g, ' '));
  if (removed.some((r) => hasDeparted(r, pr))) return { reason: 'departed' };
  const parts = s.split(',').map(str);
  const nonInitials = (ws) => ws.filter((w) => w.replace(/\./g, '').length > 1);
  if (parts.length > 1) {
    const [left, right] = parts;
    const rw = wordsOf(right.replace(/ph\.?\s?d\b\.?/gi, 'phd'));
    const tail = parts.slice(1).join(' ');
    if (hasDeparted(tail, pr)) return { reason: 'departed' };
    // The word lists are applied to the name as WRITTEN, before any "Last, First" reversal or cut: a never-a-name word anywhere, and one ambiguous word after the comma of a name of three or more words ("Jordan Sample, Gay").
    if (s.split(/[^\p{L}]+/u).some((t) => t && wordIn(nameRefuse, t))) return { reason: 'name' };
    const written = s.replace(/,/g, ' ').split(' ').filter(Boolean);
    if (nonInitials(written).length >= 3 && parts.length === 2 && nonInitials(parts[1].split(' ').filter(Boolean)).length === 1 && wordIn(ambiguous, nonInitials(parts[1].split(' ').filter(Boolean))[0].replace(/\./g, ''))) return { reason: 'name' };
    const nameOnly = (x) => /^[\p{L}\p{M}'’. -]+$/u.test(x) && !wordsOf(x).some((w) => w.length > 1 && (vocab.has(w) || dep.has(w))) && x.split(' ').every((w) => !/^\p{Ll}/u.test(w));   // every word capitalised (or without case)
    if (parts.length === 2 && rw.length && rw.every((w) => SUFFIXES.has(w))) s = `${left} ${right}`;
    else if (parts.length === 2 && rw.length && rw.every((w) => CREDENTIALS.has(w))) s = left;
    else if (parts.length === 2 && nameOnly(left) && nameOnly(right) && (left.split(' ').length === 1 ? right.split(' ').length <= 3 : left.split(' ').length === 2 && right.split(' ').length <= 2 && right.split(' ').filter((w) => w.replace(/\.$/, '').length > 1).length === 1)) s = `${right} ${left}`;
    else s = left;
  }
  const words = s.split(' ').filter(Boolean);
  if (words.length < 2 || words.length > 5) return { reason: 'name' };
  for (const w of words) {
    if (!/^\p{L}[\p{L}\p{M}'’-]*\.?$/u.test(w)) return { reason: 'name' };
    const bare = w.toLowerCase().replace(/\.$/, '');
    if (bare.length > 1 && (vocab.has(bare) || dep.has(bare)) && !SUFFIXES.has(bare)) return { reason: 'name' };
  }
  // nameRefuseWords: never part of a name, wherever they stand, in any case, joined by a hyphen or not, with or without a trailing s.
  if (s.split(/[^\p{L}]+/u).some((t) => t && wordIn(nameRefuse, t))) return { reason: 'name' };
  // nameAmbiguousWords: also ordinary names. They refuse only as the LAST word of a name of three or more words ("Jordan Sample Gay").
  if (nonInitials(words).length >= 3 && wordIn(ambiguous, words[words.length - 1].replace(/\.$/, ''))) return { reason: 'name' };   // an initial (a single letter) is not counted
  return { name: words.join(' ') };
}

// A title is stored only when it is a bank's job title, as the source writes it. A bracketed or unbalanced segment is removed whole first (a departure
// word in it refuses the source as departed). It is cut at the first semicolon, " since ", " from ", " effective " or digit; a departure word in it or
// in the part cut off ("until", "former", "emerita", ...) refuses it ("departed": the directory lists people in a seat now); letters, spaces and
// . , & / - ' only, within the word limit; nothing personal (personalCheck on the whole text, every ok:false a refusal: the people build has no confirm
// path); and every word in the contact book's closed job-title vocabulary (titleProblem), extended by people.json titleVocabulary and the words of the
// bank's own names. Returns { title } or { reason }.
export function titleCheck(raw, rules, ownNames = []) {
  const whole = str(raw);
  if (!whole) return { title: '' };
  const pr = peopleRulesOf(rules);
  if (LINKEDIN_TEXT.test(whole) || namesBlocked(whole, FLOOR_BLOCKED)) return { reason: 'personal' };   // no LinkedIn text, even in a bracket
  const removed = [];
  const t0 = str(whole.replace(/\([^)]*(?:\)|$)|\[[^\]]*(?:\]|$)/g, (m) => { removed.push(m); return ' '; }).replace(/[()[\]]/g, ' '));
  if (!t0) return { title: '' };
  const cuts = [t0.indexOf(';'), ...pr.titleRules.cutWords.map((w) => { const m = new RegExp(`\\s${w}\\s`, 'i').exec(t0); return m ? m.index : -1; }), t0.search(/\d/)].filter((i) => i >= 0);
  const cut = cuts.length ? Math.min(...cuts) : t0.length;
  const head = t0.slice(0, cut).trim(), tail = t0.slice(cut);
  if (hasDeparted(`${head} ${tail} ${removed.join(' ')}`, pr)) return { reason: 'departed' };
  if (!personalCheck(whole, contactsOf(rules)).ok) return { reason: 'personal' };
  if (!head || !/^[\p{L} .,&/'’-]+$/u.test(head) || head.split(' ').filter(Boolean).length > pr.titleRules.maxWords || /[@#]/.test(head)) return { reason: 'title' };
  const k = contactsOf(rules)?.knowledge;
  if (!k?.titleWords) return { reason: 'title' };
  const extended = { ...k, titleWords: [...new Set([...k.titleWords, ...pr.titleVocabulary, ...ownNames.flatMap((n) => wordsOf(n))])] };
  if (titleProblem(head, { people: [], words: new Set() }, extended, seatsOf(rules))) return { reason: 'title' };
  return { title: str(head) };
}

// ---- One source, cleaned and judged ------------------------------------------------------------------------------------------------
// `raw` has url, name, title, quote (read here, never stored), pageDate, retrievedAt, quoteChecked, from, ref and, for a page from the forum event
// list, hint: 'event'. Returns the source, or null (and `why` says which rule refused it, and for an address or a title, which page).
// A date is compared at the precision it gives: a year alone is in the future only when the year is, a month alone when the month is.
const ISO_DATE = /^\d{4}(-\d{2}(-\d{2})?)?$/;
export function pageDayFor(pd, today) {
  const d = pageDay(pd);
  if (!d) return '';
  const p = String(pd);
  const future = p.length === 4 ? p > today.slice(0, 4) : p.length === 7 ? p > today.slice(0, 7) : p > today;
  return future ? '' : d > today ? today : d;
}
// A host that holds a suppressed person's name, spaced or run together (jordansample.test): checked before the host is listed anywhere.
function hostSuppressed(sup, host, inst) {
  if (!sup.length) return false;
  const labels = host.split('.').slice(0, -1).flatMap((l) => l.split('-')).map((l) => l.replace(/\d+/g, ''));
  if (mentionsSuppressed(sup, [host.replace(/[.-]+/g, ' ')], inst)) return true;
  return labels.some((l) => { for (let i = 2; i <= l.length - 2; i++) if (mentionsSuppressed(sup, [`${l.slice(0, i)} ${l.slice(i)}`], inst)) return true; return false; });
}
function cleanSource(raw, c, why) {
  const url = str(raw?.url).slice(0, 2000);
  // The suppression list comes FIRST, on the raw name, the cleaned name, the raw title and the page address, before any other reason is recorded: a
  // suppressed source is only counted, and nothing about it (name, address, host) is ever printed or returned.
  if (c.sup.length && mentionsSuppressed(c.sup, [str(typeof raw?.name === 'string' ? raw.name.normalize('NFKC') : ''), cleanName(raw?.name, c.rules, c.ownNames).name, str(raw?.title)].filter(Boolean), c.inst, [url])) return why('suppressed');
  const prob = addressProblem(url, c.blocked);
  if (prob) return why(prob, url);
  if (signInProblem(url, c.signIn, c.signInPrefixes)) return why('signin', url);
  const nm = cleanName(raw?.name, c.rules, c.ownNames);
  if (nm.reason) return why(nm.reason, nm.reason === 'name' ? url : undefined, nm.reason === 'name' ? 'name' : false);
  const name = nm.name.slice(0, 120);
  // A personal word after a name (HIV, Pregnant, Divorced, ...) is not a name: the source is refused and its page is shown to the person running the build.
  // A name flagged only because of an ambiguous word in an allowed position (Robert Gay) is kept.
  const pr = peopleRulesOf(c.rules);
  if (!personalCheck(withoutAmbiguous(str(raw.name), pr), contactsOf(c.rules)).ok || !personalCheck(withoutAmbiguous(name, pr), contactsOf(c.rules)).ok) return why('name', url, 'name');
  if (addressPersonal(url, c.rules)) return why('address', url, 'address');
  if (nameTokens(name).length < 2) return why('noName');
  if (mixesScripts(name)) return why('mixedScript');
  if (!personKey(name, c.institutionKey)) return why('noKey');
  const rawTitle = str(raw.title);
  const all = `${str(raw.name)} ${rawTitle} ${str(raw.quote)}`;
  if (namesBlocked(all, c.blocked) || LINKEDIN_TEXT.test(all)) return why('blockedText');
  if (raw.quoteChecked !== true) return why('unchecked');
  const t = titleCheck(rawTitle, c.rules, c.ownNames);
  if (t.reason) return why(t.reason === 'title' ? 'title' : t.reason, t.reason === 'title' ? url : undefined, t.reason === 'title');
  const host = hostOf(url);
  const k = classify(url, host, c, raw.hint);
  if (k.reason) return why(k.reason, url);
  const pd = ISO_DATE.test(str(raw.pageDate)) ? str(raw.pageDate) : '';
  return {
    url, host, kind: k.kind, name, title: t.title, seats: [], pageDate: pd && pageDayFor(pd, c.today) ? pd : '',   // a date in the future is no date
    retrievedAt: day(raw.retrievedAt) || c.today, quoteChecked: true, from: raw.from === 'sweep' ? 'sweep' : 'brief', ref: str(raw.ref).slice(0, 120),
  };
}
// Personal data in a page address. Only wording that needs no cue is looked for (a job title in a path is not a cue): the contact book's words that are
// personal wherever they stand, the people-side words below, "62 years old" / "aged 62", and an email address in a query value or the fragment. A run of
// digits in a path or a query (an id, a date, a CIK) is not a phone number, so tokens with digits are left out of the word check.
const PATH_ORDINARY = new Set(['bio', 'photo', 'click', 'com', 'engaged', 'profile', 'http', 'https', 'ret', 'retired', 'liberal', 'conservative', 'trans', 'mother', 'father', 'deceased', 'obit', 'obituary']);   // ordinary page names: not read as personal in an address
const AGE_IN_PATH = /\b(?:\d{1,3}[\s-]*(?:years?|yrs?)[\s-]*(?:old|of[\s-]age)|age[ds]?[\s-]*\d{1,3})\b/i;
const FAMILY_IN_PATH = /\b(?:mother|father|mom|dad|wife|husband|son|daughter)[\s-]+of[\s-]+(?:\w+)/i;
export function addressPersonal(url, rules) {
  let u;
  try { u = new URL(String(url).trim()); } catch { return false; }
  const pr = peopleRulesOf(rules);
  const spaced = (t) => t.replace(/[/\-_.=&?+;:]+/g, ' ');
  const dpath = decodeFully(u.pathname).value;
  const values = [...u.searchParams.entries()].flatMap(([k, v]) => [k, decodeFully(v).value]).concat(decodeFully(u.hash.slice(1)).value);
  if (AGE_IN_PATH.test(dpath.replace(/[/_.]+/g, ' ')) || FAMILY_IN_PATH.test(dpath.replace(/[/_.]+/g, ' '))) return true;
  const CONTACT_KEY = /(?:^|[^a-z])(?:phone|tel|telephone|mobile|cell|fax|email|mail|contact)(?:$|[^a-z])/i;
  const PHONE_SHAPE = /^\s*(?:\+\d[\d\s().-]{6,}\d|\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4})\s*$/;
  // A contact key refuses only when its value holds an email address or seven or more digits, whatever stands around them ("tel:+15551234567", "5551234567x12"); a phone-shaped value is refused under any key.
  const looksContact = (d) => contactDetail(d) === 'email' || (d.match(/\d/g) ?? []).length >= 7;
  for (const [k, v] of u.searchParams.entries()) { const d = decodeFully(v).value; if ((str(d) && CONTACT_KEY.test(k) && looksContact(d)) || PHONE_SHAPE.test(d)) return true; }
  if (values.some((v) => contactDetail(v) === 'email') || /[^\s@/]+@[^\s@/]+/.test(dpath)) return true;
  const noDigits = (t) => spaced(t).split(' ').filter((w) => w && !/\d/.test(w));
  const words = [...noDigits(dpath), ...values.flatMap(noDigits)];
  const refuse = new Set([...pr.nameRefuseWords.filter((w) => !PATH_ORDINARY.has(w)), 'sober']);
  if (words.some((w) => wordIn(refuse, w))) return true;
  const c = contactsOf(rules);
  const noCue = { ...c, knowledge: { ...(c?.knowledge ?? {}), confirmWithCue: {} } };
  return !personalCheck(words.join(' '), noCue).ok;
}
const pickSource = (s) => ({ url: s.url, host: s.host, kind: s.kind, name: s.name, title: s.title ?? '', seats: Array.isArray(s.seats) ? s.seats.filter((x) => typeof x === 'string') : [], pageDate: s.pageDate ?? '', retrievedAt: s.retrievedAt ?? '', quoteChecked: s.quoteChecked === true, from: s.from === 'sweep' ? 'sweep' : 'brief', ref: s.ref ?? '' });

// ---- Seats -------------------------------------------------------------------------------------------------------------------------
// The seats a title belongs to, and its markers. The title is read in parts: first a trailing "of the Company and the Bank", "of the Bank", "of the
// Company", "of <one of the bank's own names>" and ", <one of the bank's own names>" are removed; what is left is split at commas, slashes,
// ampersands and "and". A part that is only a rank (rankPrefixes: executive vice president, svp, ...; and "director" standing alone) is ignored; a
// leading marker (interim, acting, co) is removed and reported; a leading rank is stripped. A person is placed in each seat one of whose forms
// (people.json seatTitles) EQUALS a part (or the whole title after a rank, for a form such as "director special assets"). Department-only forms
// are not listed, so "Vice President, Special Assets" holds no seat. "Regional President", "Assistant to the President", "Deputy Chief Credit
// Officer" and "Senior Credit Analyst, Special Assets Group" equal no form.
const MARKERS = ['interim', 'acting', 'co'];
export function placeTitle(title, seats, rules, ownNames = []) {
  const pr = peopleRulesOf(rules);
  const ids = new Set(seats.map((x) => x.id));
  const forms = new Map();
  for (const [id, list] of Object.entries(pr.seatTitles)) if (ids.has(id)) for (const f of list) forms.set(norm(f), id);
  const ranks = [...new Set([...pr.rankPrefixes.map(norm), 'director'])].sort((a, b) => b.length - a.length);
  const flat = (x) => String(x ?? '').toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/[^\p{L}\p{N},/& ]+/gu, ' ').replace(/\s+/g, ' ').trim();
  let u = flat(title);
  const own = ownNames.map(flat).filter(Boolean);
  for (let again = true; again;) {
    const before = u;
    u = u.replace(/\s+of\s+the\s+company\s+and\s+the\s+bank\s*$/, '').replace(/\s+of\s+the\s+(?:bank|company)\s*$/, '');
    for (const n of own) u = u.replace(new RegExp(`\\s+of\\s+(?:the\\s+)?${esc(n)}\\s*$`), '').replace(new RegExp(`\\s*,\\s*(?:the\\s+)?${esc(n)}\\s*$`), '');
    again = u !== before;
  }
  const markers = new Set();
  const lead = (p) => { let w = p; let moved = true; while (moved) { moved = false; for (const m of MARKERS) if (w.startsWith(`${m} `)) { markers.add(m); w = w.slice(m.length + 1); moved = true; } } return w; };
  const stripRank = (p) => { for (const r of ranks) if (r !== 'director' && (p === r || p.startsWith(`${r} `))) return p.slice(r.length).trim().replace(/^and\s+/, ''); return p; };
  const found = [];
  const whole = stripRank(lead(norm(u.replace(/,/g, ' '))));
  if (forms.has(whole)) found.push(forms.get(whole));
  else {
    for (const part of u.split(/\s*[,/&]\s*|\s+and\s+/)) {
      const p = norm(part);
      if (!p || ranks.includes(p)) continue;
      const q = stripRank(lead(p));
      if (!q || ranks.includes(q)) continue;
      if (forms.has(q)) found.push(forms.get(q));
    }
  }
  const seatIds = [...new Set(found)];
  return { seats: seatIds, markers: seatIds.length ? [...markers] : [] };
}
export const seatsOfTitle = (title, seats, rules, ownNames = []) => placeTitle(title, seats, rules, ownNames).seats;
export const placeSeat = (title, seats, rules, ownNames = []) => seatsOfTitle(title, seats, rules, ownNames)[0] ?? null;

// ---- A person, derived from sources ------------------------------------------------------------------------------------------------
// The name is the best source's (most trusted kind, then the newest page). The title and the seats are the newest dated page's among the bank's own
// site, filings and regulators (press and event pages decide only when there is none of those). Each source carries the seats its own title places;
// the record is flagged `disagree` only when two sources place the person in seats with none in common (an unplaced title disagrees with nothing).
// `marker` is interim, acting or co on the deciding title. Used by the build, by a read and by a deletion request.
export function refreshPerson(person, { rules, seats = null, ownNames = [] }) {
  const pr = peopleRulesOf(rules);
  const seatList = seats ?? seatsOf(rules);
  const withSeats = person.sources.map((s) => { const pl = s.title ? placeTitle(s.title, seatList, rules, ownNames) : { seats: [], markers: [] }; return { ...pickSource(s), seats: pl.seats, _m: pl.markers }; });
  const sorted = withSeats.sort(byTrust(pr)).slice(0, MAX_SOURCES);
  const trusted = sorted.filter((s) => TRUSTED.has(s.kind));
  const pool = (trusted.length ? trusted : sorted).filter((s) => s.title).sort(trusted.length ? newestDated(pr) : byTrust(pr));
  const lead = pool[0];
  const placed = sorted.filter((s) => s.seats.length);
  const disagree = placed.some((a) => placed.some((b) => !a.seats.some((x) => b.seats.includes(x))));
  const seen = sorted.map((s) => s.retrievedAt).filter(Boolean).sort();
  return {
    key: person.key, name: sorted[0]?.name ?? person.name, title: lead?.title ?? '', seat: lead?.seats[0] ?? null, seats: lead?.seats ?? [], marker: lead?._m[0] ?? '', disagree,
    sources: sorted.map(({ _m, ...x }) => x),
    firstSeen: [person.firstSeen, seen[0]].filter(Boolean).sort()[0] ?? '', lastSeen: seen.at(-1) ?? person.lastSeen ?? '',
    accountId: person.accountId ?? null,
  };
}

// ---- State, computed on read -------------------------------------------------------------------------------------------------------
// candidate: no page of the bank's own site, no confirmed filing and no regulator page (press or event pages only). sourced: one of those.
// corroborated: two sources of different KINDS that place the person in the SAME seat (an unplaced title, or a source with no title, corroborates
// nothing), one of them the bank's own site or a confirmed filing, and the sources do not disagree. Two own-site pages, on one domain or two, are one
// voice. onAccount: an account at this bank has this person. stale: the newest page is more than refreshDays old: a dated page is as old as its date
// (a date in the future is no date); an undated page of the bank's own site with a checked quote is as fresh as its latest read; any other undated
// page is as old as the first time the person was seen.
export function personState(person, { today = ymd(new Date()), rules } = {}) {
  const pr = peopleRulesOf(rules);
  const sources = Array.isArray(person?.sources) ? person.sources : [];
  const strong = sources.some((s) => STRONG.has(s.kind));
  const placedSeats = Array.isArray(person?.seats) ? person.seats : person?.seat ? [person.seat] : null;   // null: a record with no seat information (a test object)
  const together = (seat) => { const k = new Set(sources.filter((s) => (placedSeats === null ? true : (s.seats ?? []).includes(seat))).map((s) => s.kind)); return k.size >= 2 && (k.has('own_site') || k.has('filing')); };
  const corroborated = strong && !person?.disagree && (placedSeats === null ? together(null) : placedSeats.some(together));
  const state = corroborated ? 'corroborated' : strong ? 'sourced' : 'candidate';
  const first = day(person?.firstSeen);
  const dates = sources.map((s) => { const d = pageDayFor(s.pageDate, today); if (d) return d; return s.kind === 'own_site' && s.quoteChecked === true ? day(s.retrievedAt) : first || day(s.retrievedAt); }).filter(Boolean).sort();
  const fresh = dates.at(-1) ?? day(person?.lastSeen);
  const stale = !fresh || dayNum(today) - dayNum(fresh) > pr.refreshDays;
  const onAccount = !!person?.accountId;
  const disagree = !!person?.disagree;
  const badges = [state, ...(onAccount ? ['on an account'] : []), ...(disagree ? ['disagree'] : []), ...(stale ? ['stale'] : [])];
  return { state, onAccount, stale, disagree, badges, badge: stale ? 'stale' : onAccount ? 'on an account' : state };
}

// ---- The LinkedIn search link ------------------------------------------------------------------------------------------------------
// A link a principal opens in their own browser. This tool never requests it, never stores it and never records a click: it is built from
// the name and the bank's name when a page is shown, and only for a person with at least one public source.
export function linkedInSearchUrl(person, bankName, { blocked = FLOOR_BLOCKED } = {}) {
  const name = str(person?.name), bank = str(bankName);
  if (!name || !bank) return null;
  const public_ = (Array.isArray(person?.sources) ? person.sources : []).some((s) => !addressProblem(s?.url, blocked));
  if (!public_) return null;
  return `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(`${name} ${bank}`)}`;
}

// ---- Reading -----------------------------------------------------------------------------------------------------------------------
// A stored source is trusted no further than the rules would trust it now: its address must pass (and not be a sign-in page), its kind must be one
// the host can have (an own-site page only on a host the document lists as the bank's), its text must name no blocked site, and its title must
// still pass the title rules. A person, and a source, that the suppression list covers are hidden and counted. The seat, title and state are
// derived again, so a rule that tightens later hides what an earlier build stored. A `quote` or `refusedHosts` in an older document is dropped.
function sourceStands(s, { pr, blocked, bankHosts, rules, ownNames }) {
  if (!isObj(s) || typeof s.url !== 'string' || !KINDS.includes(s.kind) || addressProblem(s.url, blocked) || signInProblem(s.url, pr.signInWords, pr.signInPrefixes)) return false;
  if (cleanName(s.name, rules, ownNames).reason || !personalCheck(withoutAmbiguous(str(s.name), pr), contactsOf(rules)).ok || addressPersonal(s.url, rules)) return false;
  const host = hostOf(s.url);
  if (namesBlocked(`${s.title ?? ''} ${s.name ?? ''}`, blocked) || LINKEDIN_TEXT.test(`${s.title ?? ''} ${s.name ?? ''}`)) return false;
  if (str(s.title) && titleCheck(s.title, rules, ownNames).reason) return false;
  switch (s.kind) {
    case 'own_site': return inList(host, bankHosts);
    case 'filing': return hostIn(host, 'sec.gov');
    case 'regulator': return inList(host, pr.sourceKinds.regulator.hosts);
    case 'press': return inList(host, pr.pressHosts);
    default: return inList(host, pr.eventHosts);
  }
}
export function cleanDoc(doc, rules, { suppression = [] } = {}) {
  if (!isObj(doc) || !Array.isArray(doc.people)) return null;
  const pr = peopleRulesOf(rules);
  const R = { ...rules, people: pr };
  const seats = seatsOf(rules);
  const ownNames = (Array.isArray(doc.bankNames) ? doc.bankNames : [doc.bankName]).filter((n) => typeof n === 'string' && n);
  const ctx = { pr, blocked: blockedOf(rules), bankHosts: (Array.isArray(doc.bankHosts) ? doc.bankHosts : []).map(String), rules: R, ownNames };
  const sup = (Array.isArray(suppression) ? suppression : []).filter((e) => e?.type === 'person');
  const bank = str(doc.bankName), ik = str(doc.institutionKey);
  const insts = [...new Set([bank, bank ? canonBank(bank) : '', ik].filter(Boolean))];
  let hidden = 0;
  const people = [];
  let skipped = 0;
  for (const p of doc.people) {
    if (!isObj(p) || !KEY_FORM.test(String(p.key)) || !str(p.name)) { skipped++; continue; }
    if (sup.length && suppressedPerson(sup, p.name, insts)) { hidden++; continue; }
    const sources = (Array.isArray(p.sources) ? p.sources : [])
      .filter((s) => { if (sup.length && isObj(s) && mentionsSuppressed(sup, [s.name, s.title].filter((x) => typeof x === 'string' && x), insts, [typeof s.url === 'string' ? s.url : ''])) { hidden++; return false; } return true; })   // the suppression list first
      .filter((s) => sourceStands(s, ctx)).map((s) => ({ ...s, name: cleanName(s.name, R, ownNames).name, host: hostOf(s.url) }))
      .filter((s) => { if (sup.length && mentionsSuppressed(sup, [s.name, s.title].filter(Boolean), insts, [s.url])) { hidden++; return false; } return true; });
    if (!sources.length) continue;
    try { people.push(refreshPerson({ ...p, sources }, { rules: R, seats, ownNames })); } catch { /* a record that cannot be derived is not shown */ }
  }
  const refused = isObj(doc.refused) ? Object.fromEntries(Object.entries(doc.refused).filter(([k, n]) => /^[a-zA-Z]+$/.test(k) && Number.isInteger(n) && n > 0)) : {};
  const { refusedHosts, ...rest } = doc;
  return { ...rest, people, hidden, skipped, refused, rejected: (Array.isArray(doc.rejected) ? doc.rejected : []).filter((h) => KEY_FORM.test(String(h))) };
}
// The stored document of a bank: { doc, damaged }. A file that cannot be read, or is not a directory, is `damaged`: never silently an empty one.
export function readPeopleDoc(dir, institutionKey) {
  let doc;
  try { doc = readJson(peoplePath(dir, institutionKey), null); } catch (e) { if (/was not loaded/.test(String(e?.message))) throw e; return { doc: null, damaged: true }; }
  if (doc === null || doc === undefined) return { doc: null, damaged: false };
  const listOfStrings = (v) => v === undefined || (Array.isArray(v) && v.every((x) => typeof x === 'string'));
  return isObj(doc) && Array.isArray(doc.people) && listOfStrings(doc.rejected) ? { doc, damaged: false } : { doc: null, damaged: true };   // an unreadable `rejected` is damage, never a TypeError later
}
// The suppression list, read strictly: a missing file means no suppressions (as the guard's own loader reads it); a file that cannot be read, or whose
// entries are not a list, stops the read (nobody is shown) and stops a build (nobody is written).
export const SUPPRESSION_UNREADABLE = 'The suppression list (suppression.json) cannot be read, so the directory is not shown and not built: a suppressed person must never appear. Restore the file, then try again.';
export function suppressionEntries(dir) {
  let v;
  try { v = readJson(join(dir, 'suppression.json'), { entries: [] }); } catch (e) { if (/was not loaded/.test(String(e?.message))) throw e; throw new Error(SUPPRESSION_UNREADABLE); }
  if (!isObj(v) || !Array.isArray(v.entries)) throw new Error(SUPPRESSION_UNREADABLE);
  return v.entries;
}
const suppressionOf = suppressionEntries;
export function readPeople({ dir, institutionKey, rules }) {
  const { doc } = readPeopleDoc(dir, institutionKey);
  return doc ? cleanDoc(doc, rules, { suppression: suppressionOf(dir) }) : null;
}

// ---- Building ----------------------------------------------------------------------------------------------------------------------
// The accounts at a bank (those whose institutionKey is this key), by id. `accountIds`: read exactly those files (a unit of work that
// loaded only them); else every account is read.
export function accountsAt(dir, institutionKey, accountIds = null) {
  const ids = Array.isArray(accountIds) ? accountIds : listFiles(join(dir, 'accounts'), '.json').map((f) => f.replace(/\.json$/, ''));
  return ids.map((id) => readJson(join(dir, 'accounts', `${safeId(id)}.json`), null)).filter((a) => isObj(a) && typeof a.id === 'string' && a.institutionKey === institutionKey).sort((a, b) => a.id.localeCompare(b.id));
}
// Every bank key (fdic:<CERT>) that has an account, for `outbound people build --all`.
export function bankKeysWithAccounts(dir) {
  const keys = listFiles(join(dir, 'accounts'), '.json').map((f) => readJson(join(dir, 'accounts', f), null)).map((a) => a?.institutionKey).filter((k) => /^fdic:\d{1,10}$/.test(String(k ?? '')));
  return [...new Set(keys)].sort();
}

// Only a page refused by the closed lists has its host reported to the person running the build (and never stored).
const HOST_LISTED = new Set(['unlisted', 'filerNotConfirmed', 'signin']);

// The directory of one bank, built from what the tool holds, merged with what it already holds (a person once seen is kept, and goes stale
// rather than disappearing), and written. Idempotent: the same inputs and the same `now` give the same document. A person on the
// suppression list (or whose account address is suppressed) or on the rejected list is never written; a source the closed rules refuse is never
// kept, and the build counts each refusal by reason. A directory file that cannot be read is never overwritten.
export function buildPeople({ dir, institutionKey, rules, now = new Date(), accountIds = null }) {
  const rel = peopleRel(institutionKey);
  const pr = peopleRulesOf(rules);
  const R = { ...rules, people: pr };   // the rules checked once, for the calls below
  const seats = seatsOf(rules);
  const blocked = blockedOf(rules);
  const today = ymd(now);
  const accounts = accountsAt(dir, institutionKey, accountIds);
  const allSup = suppressionEntries(dir);   // strict: an unreadable list stops the build
  const sup = allSup.filter((e) => e?.type === 'person');
  const cert = institutionKey.slice(5);
  const instList = readJson(join(dir, 'sources', 'fdic', 'institutions.json'), {});
  const inst = instList?.[cert] ?? instList?.[String(Number(cert))] ?? null;
  const sweep = (() => { const d = readJson(join(dir, sweepRel(institutionKey)), null); return isObj(d) && d.key === institutionKey && d.status === 'ok' && Array.isArray(d.facts) ? d : null; })();
  const { doc: prior, damaged } = readPeopleDoc(dir, institutionKey);
  if (damaged) throw new Error(`The directory file ${rel} cannot be read, so it was not overwritten: the people a principal rejected are kept only in it. Move it aside, or restore it, and build again.`);
  if (!accounts.length && !sweep && !prior) throw new Error(`Nothing to build ${institutionKey} from: no account at this bank, no disclosure sweep of it and no directory yet.`);
  const aliases = readJson(join(dir, 'candidates', 'aliases.json'), {})?.[institutionKey];
  const bankName = str(inst?.NAME) || str(accounts[0]?.name) || str(sweep?.name) || str(prior?.bankName) || institutionKey;
  const names = [...new Set([bankName, ...accounts.flatMap((a) => [a.name, ...(a.aliases ?? [])]), sweep?.name, ...(Array.isArray(aliases) ? aliases : [])].map(str).filter(Boolean))];
  // The names a suppression entry may be hashed at, as a deletion request hashes them (src/forget.mjs): each name, its legal suffixes stripped, and the key.
  const instNames = [...new Set([...names, ...names.map(canonBank), institutionKey].filter(Boolean))];
  const exactNames = new Set(instNames.map(norm).filter((n) => n.length >= 3));   // a finding belongs to the bank only on an exact name, alias or key
  const filerMap = readJson(join(dir, 'sources', 'edgar', 'filers.json'), {});
  const ciks = new Set(Object.entries(filerMap?.[institutionKey]?.ciks ?? {}).filter(([, d]) => d?.status === 'confirmed').map(([c]) => cikNum(c)).filter(Boolean));
  const personal = new Set((rules?.config?.personalDomains ?? []).map((d) => String(d).toLowerCase()));
  const sweepOwn = (sweep?.facts ?? []).filter((f) => f?.sourceMatch === 'own_site').map((f) => hostOf(f.sourceUrl) || String(f.host ?? '')).filter(Boolean);
  const bankHosts = [...new Set([bankHost(inst?.WEBADDR), ...accounts.flatMap((a) => (a.domains ?? []).map((d) => String(d?.domain ?? '').toLowerCase())), ...sweepOwn].filter((h) => h && !personal.has(h)))].sort();
  const c = { blocked, sup, inst: instNames, bankHosts, ciks, regulatorHosts: pr.sourceKinds.regulator.hosts ?? [], pressHosts: pr.pressHosts, eventHosts: pr.eventHosts, signIn: pr.signInWords, signInPrefixes: pr.signInPrefixes, ownNames: names, today, rules: R, institutionKey };
  const dropped = {};
  const refused = new Map();
  const refusedTitles = new Map();   // page address -> count: for the person running the build only, never stored
  const refusedNames = new Map();
  const refusedAddresses = new Map();
  const why = (reason, url, list = false) => {
    dropped[reason] = (dropped[reason] ?? 0) + 1;
    if (list === 'name' && url) refusedNames.set(url, (refusedNames.get(url) ?? 0) + 1);
    else if (list === 'address' && url) refusedAddresses.set(url, (refusedAddresses.get(url) ?? 0) + 1);
    else if (list && url) refusedTitles.set(url, (refusedTitles.get(url) ?? 0) + 1);
    const h = url ? hostOf(url) : '';
    if (h && HOST_LISTED.has(reason) && !hostSuppressed(sup, h, instNames)) { const k = `${reason}|${h}`; refused.set(k, (refused.get(k) ?? 0) + 1); }
    return null;
  };

  // What is already stored, then what the briefs and the sweep show now, as (name, source) pairs.
  const found = [];
  for (const p of prior?.people ?? []) {
    if (!isObj(p)) continue;
    for (const s of Array.isArray(p.sources) ? p.sources : []) if (isObj(s)) found.push({ ...s, name: s.name || p.name, title: s.title ?? '', quote: '', hint: s.kind === 'event' ? 'event' : undefined });
  }
  for (const a of accounts) {
    const rec = readJson(join(dir, 'research', `${safeId(a.id)}.json`), null);
    if (!isObj(rec)) continue;
    for (const f of Array.isArray(rec.findings) ? rec.findings : []) {
      if (!isObj(f) || !['verified', 'verified_pool'].includes(f.status)) continue;
      const forum = f.question_id === FORUM_QUESTION;
      if (f.question_id !== 'bank.people' && !forum) continue;
      for (const e of Array.isArray(f.entities) ? f.entities : []) {
        if (e?.type !== 'person' || !str(e.name)) continue;
        // A person the quote says works for another firm is not this bank's: the affiliation must be the bank's name, an alias or its key, exactly.
        const aff = str(e.affiliation);
        if (aff && !exactNames.has(norm(aff)) && !exactNames.has(norm(canonBank(aff)))) { why('notThisBank'); continue; }
        found.push({ url: f.source_url, name: e.name, title: e.role, quote: f.quote, pageDate: f.published, retrievedAt: rec.date, quoteChecked: true, from: 'brief', ref: `${a.id}:${f.id}`, hint: forum ? 'event' : undefined });
      }
    }
  }
  for (const f of sweep?.facts ?? []) {
    if (!isObj(f) || f.topic !== 'person' || !str(f.personName) || f.quoteCheck !== 'verified' || f.primary !== true) continue;
    found.push({ url: f.sourceUrl, name: f.personName, title: f.personTitle, quote: f.quote, pageDate: f.sourceDate, retrievedAt: sweep.date, quoteChecked: true, from: 'sweep', ref: `${sweep.key}:${f.id}` });
  }

  const rejected = new Set((prior?.rejected ?? []).filter((h) => KEY_FORM.test(String(h))));
  // An account whose person's address is suppressed: that person is not written (the generous keys: any written form of the name).
  const mailSuppressed = accounts.filter((a) => a.person?.email && suppressedEmail(allSup.filter((e) => e?.type === 'email'), a.person.email)).map((a) => personKeys(a.person.name, institutionKey));
  const groups = [];
  for (const raw of found) {
    const s = cleanSource(raw, c, why);
    if (!s) continue;
    // Two written names are one record only when their STRICT keys are equal. The generous keys are collected for the rejected and suppressed checks.
    const first = personKey(s.name, institutionKey);
    const g = groups.find((x) => x.first === first) ?? (groups.push({ keys: new Set(), byUrl: new Map(), first }), groups.at(-1));
    for (const k of personKeys(s.name, institutionKey)) g.keys.add(k);
    const at = canonUrl(s.url);
    const have = g.byUrl.get(at);
    if (!have || String(s.retrievedAt) >= String(have.retrievedAt)) g.byUrl.set(at, s);   // one source per page, the newest reading of it
  }
  const before = (prior?.people ?? []).filter(isObj);
  const people = [];
  for (const g of groups) {
    const keys = [...g.keys];
    if (rejected.has(g.first)) { dropped.rejected = (dropped.rejected ?? 0) + g.byUrl.size; continue; }
    if (mailSuppressed.some((k) => sameKeys(keys, k))) { dropped.suppressed = (dropped.suppressed ?? 0) + g.byUrl.size; continue; }
    const was = before.find((p) => p.key === g.first || personKey(p.name, institutionKey) === g.first);
    const acct = accounts.find((a) => personKey(a.person?.name, institutionKey) === g.first);
    people.push(refreshPerson({ key: g.first, name: '', firstSeen: was?.firstSeen ?? '', sources: [...g.byUrl.values()], accountId: acct?.id ?? null }, { rules: R, seats, ownNames: names }));
  }
  people.sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
  const refusedHosts = [...refused.entries()].map(([k, count]) => { const [reason, host] = k.split('|'); return { host, reason, count }; }).sort((a, b) => b.count - a.count || a.host.localeCompare(b.host) || a.reason.localeCompare(b.reason)).slice(0, 50);
  const counts = Object.fromEntries(Object.entries(dropped).sort(([a], [b]) => a.localeCompare(b)));
  const doc = { institutionKey, bankName, bankNames: [...names].sort(), bankHosts, builtAt: now.toISOString(), people, rejected: [...rejected].sort(), refused: counts };
  writeJson(join(dir, rel), doc);
  const added = people.filter((p) => !before.some((b) => b.key === p.key || personKey(b.name, institutionKey) === p.key)).length;
  audit(dir, { type: 'people_built', institutionKey, people: people.length, added, refused: Object.values(dropped).reduce((n, x) => n + x, 0) });
  // refusedHosts and refusedTitles are for the person running the build only: they are returned, never stored and never logged.
  return { doc, summary: { institutionKey, bankName, people: people.length, added, onAccount: people.filter((p) => p.accountId).length, dropped: counts, refusedHosts, refusedTitles: [...refusedTitles.entries()].map(([url, count]) => ({ url, count })).sort((a, b) => a.url.localeCompare(b.url)).slice(0, 50),
    refusedNames: [...refusedNames.entries()].map(([url, count]) => ({ url, count })).sort((a, b) => a.url.localeCompare(b.url)).slice(0, 50),
    refusedAddresses: [...refusedAddresses.entries()].map(([url, count]) => ({ url, count })).sort((a, b) => a.url.localeCompare(b.url)).slice(0, 50) } };
}

// A principal says a person is wrong: exactly the one record named goes, and its own strict key goes on the rejected list, so no later build proposes
// that identity again. A later spelling with the same strict identity stays rejected; a different strict identity ("Jordan Sample Jr." against "Jordan
// Sample II") is a different candidate. A deletion request (src/forget.mjs) is the generous one.
export function rejectPerson({ dir, institutionKey, key, by }) {
  const who = need(by, 'A name for who rejected the person (--by)');
  const k = need(key, 'The person key (--person)');
  if (!KEY_FORM.test(k)) throw new Error('That is not a person key. Copy it from `outbound people show`.');
  const { doc, damaged } = readPeopleDoc(dir, institutionKey);
  if (damaged) throw new Error(`The directory file ${peopleRel(institutionKey)} cannot be read, so nobody can be rejected in it. Move it aside, or restore it.`);
  if (!doc) throw new Error(`There is no directory for ${institutionKey} yet. Build it first (outbound people build --bank ${institutionKey}).`);
  const rejected = Array.isArray(doc.rejected) ? doc.rejected : [];
  const rec = doc.people.find((x) => x?.key === k);
  if (!rec) throw new Error(rejected.includes(k) ? 'That person is already rejected.' : `No person with that key is in the directory for ${institutionKey}.`);
  const next = [...new Set([...rejected, k])].sort();
  writeJson(peoplePath(dir, institutionKey), { ...doc, people: doc.people.filter((x) => x?.key !== k), rejected: next });
  audit(dir, { type: 'people_rejected', institutionKey, by: who });
  return { institutionKey, removed: [str(rec.name)], rejected: next.length };
}

// ---- The seat table ----------------------------------------------------------------------------------------------------------------
const strength = (s) => STATES.length - STATES.indexOf(s);
function holderRow(p, { pr, today, bankName, blocked, seatLabels }) {
  const st = personState(p, { today, rules: pr });
  const sources = [...p.sources].sort(byTrust(pr)).map((s) => ({ url: s.url, host: s.host, kind: s.kind, kindLabel: pr.sourceKinds[s.kind]?.label ?? s.kind, title: s.title ?? '', pageDate: s.pageDate ?? '', retrievedAt: s.retrievedAt ?? '', from: s.from, ref: s.ref }));
  const titles = [...new Map(sources.filter((s) => s.title).map((s) => [`${s.title}|${s.pageDate}`, { title: s.title, pageDate: s.pageDate, host: s.host }])).values()];
  const seats = (p.seats ?? (p.seat ? [p.seat] : [])).filter((id) => seatLabels.has(id));
  return {
    key: p.key, name: p.name, title: p.title ?? '', seat: seats[0] ?? null, seats, seatLabel: seats.map((id) => seatLabels.get(id)).join(' and '), ...st, sourceCount: sources.length, kinds: [...new Set(sources.map((s) => s.kind))],
    sources, titles: st.disagree ? titles : [], disagreeNote: st.disagree ? 'Sources name different roles.' : '',
    marker: p.marker ?? '', multiSeat: seats.length > 1, multiSeatNote: seats.length > 1 ? 'Listed under each seat its title names.' : '', sameAs: [],
    firstSeen: p.firstSeen ?? '', lastSeen: p.lastSeen ?? '', accountId: p.accountId ?? null,
    linkedInUrl: st.state === 'candidate' ? null : linkedInSearchUrl(p, bankName, { blocked }),   // offered for sourced or better only
  };
}
// One row per seat of contacts.json (its holders, or nobody found yet), then the candidates (people seen only on pages that do not make them a
// holder, shown apart and never as the person in a seat), then the people not placed in a seat. Pure: the web page uses it on the document it loaded.
export function seatTableFrom({ doc, rules, today = ymd(new Date()), institutionKey = null, damaged = false, suppression = [], suppressionOk = true }) {
  const pr = peopleRulesOf(rules);
  const seats = seatsOf(rules);
  // A suppression list that could not be read: nobody is shown (fail closed).
  const clean = doc && suppressionOk ? cleanDoc(doc, rules, { suppression }) : null;
  const bankName = str(clean?.bankName);
  const blocked = blockedOf(rules);
  const seatLabels = new Map(seats.map((s) => [s.id, s.label ?? s.id]));
  const rows = (clean?.people ?? []).map((p) => holderRow(p, { pr, today, bankName, blocked, seatLabels }))
    .sort((a, b) => (strength(b.state) - strength(a.state)) || String(b.lastSeen).localeCompare(String(a.lastSeen)) || a.name.localeCompare(b.name));
  // Split records are shown, not merged: two records in one seat that share the first and last words of the name may be one person.
  const words = (n) => strictForm(n).split(' ').filter((w) => w && !w.endsWith('zinit') && !w.startsWith('gen') && !CREDENTIALS.has(w));
  for (const a of rows) for (const b of rows) {
    if (a === b || a.key === b.key || !a.seats.some((x) => b.seats.includes(x))) continue;
    const wa = words(a.name), wb = words(b.name);
    if (wa.length >= 2 && wb.length >= 2 && wa[0] === wb[0] && wa.at(-1) === wb.at(-1) && !a.sameAs.includes(b.name)) a.sameAs.push(b.name);
  }
  const holders = rows.filter((r) => r.state !== 'candidate');
  return {
    institutionKey: clean?.institutionKey ?? institutionKey, bankName, built: !!clean && !clean.damaged, damaged: !!damaged, suppressionUnreadable: !suppressionOk, damagedOn: str(clean?.damaged), builtAt: clean?.builtAt ?? null, today,
    seats: seats.map((s) => { const h = holders.filter((r) => r.seats.includes(s.id)); const nc = rows.filter((r) => r.state === 'candidate' && r.seats.includes(s.id)).length; return { id: s.id, label: s.label ?? s.id, holders: h, nobody: !h.length, candidates: nc, note: h.length ? '' : nc ? `No confirmed holder; ${nc} candidate${nc === 1 ? '' : 's'} below` : (clean?.skipped ?? 0) ? `${clean.skipped} record${clean.skipped === 1 ? '' : 's'} in the directory file could not be read` : 'Nobody found yet' }; }),
    candidates: rows.filter((r) => r.state === 'candidate'),
    unplaced: holders.filter((r) => !r.seats.length),
    refused: clean?.refused ?? {}, hidden: clean?.hidden ?? 0, skipped: clean?.skipped ?? 0,
  };
}
export function seatTable({ dir, institutionKey, rules, today = ymd(new Date()) }) {
  const { doc, damaged } = readPeopleDoc(dir, institutionKey);
  return seatTableFrom({ doc, rules, today, institutionKey, damaged, suppression: suppressionEntries(dir) });   // throws (fail closed) when the suppression list cannot be read
}

const REASON_WORDS = Object.freeze({
  unlisted: 'a press or event host nobody listed (people.json)', filerNotConfirmed: 'a filing under a filer nobody confirmed', signin: 'a sign-in, webmail or private page', blockedHost: 'a blocked site', blockedInPath: 'an address that names a blocked site',
  embedded: 'an address that wraps another address', undecodable: 'an address encoded too many times', userinfo: 'an address with a user name in it', ipHost: 'an address that is a number', punycode: 'a look-alike host', port: 'an address with a port',
  notHttps: 'an address that is not https', unreadable: 'an address that could not be read', notThisBank: 'a finding that names another firm', noName: 'a name of fewer than two words', name: 'a name that is not just a name', noKey: 'a name no key could be made for',
  mixedScript: 'a name that mixes alphabets inside a word', unchecked: 'a quote that was not checked', personal: 'a title with personal details', title: 'a title that is not a bank job title', departed: 'a title that says the person has left it',
  blockedText: 'a text that names a blocked site', address: 'a page address that holds personal wording', suppressed: 'a suppressed person', rejected: 'a rejected person',
});
export const REFUSED_REASONS = Object.freeze(Object.keys(REASON_WORDS));
export const reasonWords = (r) => REASON_WORDS[r] ?? 'another reason';

// The seat table in plain text, for the command line. No quote is stored, so none is shown.
export function renderPeople(t) {
  const L = [`People at ${t.bankName || t.institutionKey} (${t.institutionKey})${t.built ? `, built ${String(t.builtAt).slice(0, 10)}` : ''}.`,
    'Internal: for the firm\'s principals only. Names, titles and the pages that say so; never sent to anyone and never given to a model.'];
  if (t.suppressionUnreadable) L.push(SUPPRESSION_UNREADABLE);
  else if (t.damaged) L.push(`The directory file for ${t.institutionKey} cannot be read. Move it aside, or restore it, and build again.`);
  else if (t.damagedOn) L.push(`The directory file for ${t.institutionKey} could not be read on ${t.damagedOn} and was replaced by an empty one during a deletion request. Build it again: outbound people build --bank ${t.institutionKey}`);
  else if (!t.built) L.push(`No directory yet. Build it: outbound people build --bank ${t.institutionKey}`);
  const holder = (h) => {
    L.push(`  ${h.name}, ${h.title || 'no title given'}${h.marker ? ` (${h.marker})` : ''}  [${h.badges.join(', ')}]  last seen ${h.lastSeen || 'unknown'}  key ${h.key}`);
    if (h.multiSeatNote) L.push(`      ${h.multiSeatNote}`);
    if (h.sameAs.length) L.push(`      may be the same person as ${h.sameAs.join(', ')}`);
    if (h.disagreeNote) L.push(`      ${h.disagreeNote} ${h.titles.map((x) => `"${x.title}" (${x.pageDate || 'undated'}, ${x.host})`).join('; ')}`);
    for (const s of h.sources) L.push(`      ${s.kindLabel}: ${s.host}, ${s.pageDate ? `page dated ${s.pageDate}` : 'page undated'}, read ${s.retrievedAt || 'on an unknown date'}`);
  };
  for (const s of t.seats) {
    L.push('', `${s.label}${s.note ? `: ${s.note.charAt(0).toLowerCase()}${s.note.slice(1)}` : ''}`);
    for (const h of s.holders) holder(h);
  }
  if (t.unplaced.length) { L.push('', 'Not placed in a seat (the title equals none of the forms listed for a seat)'); for (const h of t.unplaced) holder(h); }
  if (t.candidates.length) { L.push('', 'Candidates (seen only on pages that do not make them the holder of a seat; not offered a LinkedIn search)'); for (const h of t.candidates) { L.push(`  Seat by title: ${h.seatLabel || 'none'}`); holder(h); } }
  const refused = Object.entries(t.refused ?? {});
  if (refused.length) { L.push('', 'Refused at the last build (counts only):'); for (const [r, n] of refused) L.push(`  ${n}  ${reasonWords(r)}`); }
  if (t.skipped) L.push('', `${t.skipped} record${t.skipped === 1 ? '' : 's'} in the directory file ${t.skipped === 1 ? 'was' : 'were'} skipped because the key or the name is missing or bad: the seats above may be incomplete. Build the directory again.`);
  if (t.hidden) L.push('', `${t.hidden} person${t.hidden === 1 ? '' : 's'} or page${t.hidden === 1 ? '' : 's'} hidden: on the suppression list.`);
  return L.join('\n');
}
