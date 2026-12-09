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
import { personalCheck, titleProblem } from './contactcheck.mjs';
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
]);

// ---- Names: the only place a name is turned into a key or compared ------------------------------------------------------------------
// Every key a name may have at a bank in the guard's own forms (the guard may give more than one where an old and a newer form differ). These are
// the GENEROUS keys: used to check suppression, rejection and deletion, where a wrong match removes a person rather than keeping one.
export const personKeys = (name, institutionKey) => (nameTokens(name).length ? [...new Set(personHashes(str(name), [institutionKey]))] : []);
// The STRICT form of a name, for the record key: the guard's folded words (nameWords), the honorifics dropped, a generational suffix kept (jr, sr,
// ii, iii, iv), an apostrophe between letters kept inside the word (O'Sample is osample), and the remaining words SORTED, so "Sample, Jordan" and
// "Jordan Sample" are one record whatever the guard does with a comma or with word order. A trailing credential is NOT dropped here: "Jordan Sample
// MBA" is its own strict name. Built from the guard's exported helper: its fold table is not copied.
const HONORIFICS = new Set(['mr', 'mrs', 'ms', 'miss', 'mx', 'dr', 'prof', 'sir', 'esq', 'phd', 'cpa', 'cfa']);
const SUFFIXES = new Set(['jr', 'sr', 'ii', 'iii', 'iv']);
export function strictForm(name) {
  const words = nameWords(str(name).replace(/(?<=\p{L})['’`](?=\p{L})/gu, ''));
  const base = words.filter((t) => !HONORIFICS.has(t) && !SUFFIXES.has(t)).sort();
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
      } else if (s.hosts !== undefined) e.push(`sourceKinds.${name} has hosts, but only regulator does`);
    }
    for (const strong of ['own_site', 'filing']) for (const weak of ['press', 'event']) {
      if (Number.isInteger(k[strong]?.rank) && Number.isInteger(k[weak]?.rank) && k[strong].rank >= k[weak].rank) e.push(`sourceKinds.${strong} must outrank ${weak} (a lower rank is more trusted)`);
    }
  }
  for (const f of ['pressHosts', 'eventHosts']) if (!Array.isArray(r[f]) || r[f].some((h) => !HOST_FORM.test(String(h)) || FLOOR_BLOCKED.includes(String(h)))) e.push(`${f} must be a list of host names (empty until a principal lists hosts; a blocked site cannot be listed)`);
  const t = r.titleRules;
  if (!isObj(t)) e.push('titleRules is required');
  else {
    if (!Number.isInteger(t.maxWords) || t.maxWords < 2 || t.maxWords > 30) e.push('titleRules.maxWords must be a whole number from 2 to 30');
    for (const f of ['cutWords', 'departedWords']) if (!Array.isArray(t[f]) || !t[f].length || t[f].some((w) => !WORDS.test(String(w)))) e.push(`titleRules.${f} must be a list of lower-case words`);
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
  pressHosts: [], eventHosts: [], titleRules: { maxWords: 12, cutWords: ['since', 'from', 'effective'], departedWords: ['until', 'through', 'thru', 'former', 'formerly', 'retired', 'emeritus', 'emerita', 'ex', 'previously', 'past', 'outgoing', 'late', 'prior'] },
  signInWords: ['login', 'signin', 'sign-in', 'sso', 'owa', 'webmail', 'mail', 'intranet', 'portal', 'staff', 'employees', 'secure', 'account', 'accounts'], rankPrefixes: [], seatTitles: {},   // no seat forms: a record derived again under these is placed by the next build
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
export function signInProblem(url, words) {
  let u;
  try { u = new URL(String(url).trim()); } catch { return false; }
  const set = new Set(words ?? []);
  const bad = (seg) => { const base = seg.replace(/\.[a-z0-9]{1,5}$/, ''); return set.has(seg) || set.has(base) || WEBMAIL_MAIL.test(base) || base.startsWith('login') || base.startsWith('log-in') || base.startsWith('logon'); };
  const labels = u.hostname.toLowerCase().replace(/\.$/, '').split('.').slice(0, -1);
  if (labels.some((l) => set.has(l) || WEBMAIL_MAIL.test(l))) return true;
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
  if (hostBlocked(url, blocked) || namesBlocked(host, blocked)) return 'blockedHost';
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
  return new Date(Date.UTC(y, mo - 1, d)).toISOString().slice(0, 10);
}
const newestDated = (pr) => (a, b) => String(pageDay(b.pageDate)).localeCompare(String(pageDay(a.pageDate))) || byTrust(pr)(a, b);

// What kind of page this is, or why it is refused. A closed list: the bank's own hosts, a confirmed filer, the listed regulators, and the
// press and event hosts a principal listed. `hint` 'event': the page came from the forum event list.
function classify(url, host, c, hint) {
  if (inList(host, c.bankHosts)) return { kind: 'own_site' };
  if (hostIn(host, 'sec.gov')) { const ciks = ciksInUrl(url); return ciks.length && ciks.every((x) => c.ciks.has(x)) ? { kind: 'filing' } : { reason: 'filerNotConfirmed' }; }
  if (inList(host, c.regulatorHosts)) return { kind: 'regulator' };
  if (hint === 'event') return inList(host, c.eventHosts) ? { kind: 'event' } : { reason: 'unlisted' };
  return inList(host, c.pressHosts) ? { kind: 'press' } : { reason: 'unlisted' };
}

// ---- Titles ------------------------------------------------------------------------------------------------------------------------
// A title is stored only when it is a bank's job title, as the source writes it: cut at the first semicolon, " since ", " from ", " effective " or
// digit; a departure word in it or in the part cut off ("until", "former", "emerita", ...) refuses it ("departed": the directory lists people in a
// seat now); letters, spaces and . , & / - ' ( ) only, within the word limit; nothing personal (personalCheck, every ok:false is a refusal: the
// people build has no confirm path); and every word in the contact book's closed job-title vocabulary (titleProblem). Returns { title } or { reason }.
export function titleCheck(raw, rules) {
  const t0 = str(raw);
  if (!t0) return { title: '' };
  const pr = peopleRulesOf(rules);
  const cuts = [t0.indexOf(';'), ...pr.titleRules.cutWords.map((w) => { const m = new RegExp(`\\s${w}\\s`, 'i').exec(t0); return m ? m.index : -1; }), t0.search(/\d/)].filter((i) => i >= 0);
  const cut = cuts.length ? Math.min(...cuts) : t0.length;
  const head = t0.slice(0, cut).trim(), tail = t0.slice(cut);
  const words = `${head} ${tail}`.toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);
  if (words.some((w) => pr.titleRules.departedWords.includes(w))) return { reason: 'departed' };
  if (!personalCheck(t0, contactsOf(rules)).ok) return { reason: 'personal' };
  if (!head || !/^[\p{L} .,&/'’()-]+$/u.test(head) || head.split(' ').filter(Boolean).length > pr.titleRules.maxWords || /[@#]/.test(head)) return { reason: 'title' };
  const k = contactsOf(rules)?.knowledge;
  if (!k?.titleWords || titleProblem(head, { people: [], words: new Set() }, k, seatsOf(rules))) return { reason: 'title' };
  return { title: str(head) };
}

// ---- One source, cleaned and judged ------------------------------------------------------------------------------------------------
// `raw` has url, name, title, quote (read here, never stored), pageDate, retrievedAt, quoteChecked, from, ref and, for a page from the forum event
// list, hint: 'event'. Returns the source, or null (and `why` says which rule refused it, and for an address, which host).
function cleanSource(raw, c, why) {
  const url = str(raw?.url).slice(0, 2000);
  const prob = addressProblem(url, c.blocked);
  if (prob) return why(prob, url);
  if (signInProblem(url, c.signIn)) return why('signin', url);
  const name = str(raw.name).slice(0, 120);
  if (nameTokens(name).length < 2) return why('noName');
  if (mixesScripts(name)) return why('mixedScript');
  if (!personKey(name, c.institutionKey)) return why('noKey');
  const rawTitle = str(raw.title);
  const all = `${name} ${rawTitle} ${str(raw.quote)}`;
  if (namesBlocked(all, c.blocked) || LINKEDIN_TEXT.test(all)) return why('blockedText');
  if (raw.quoteChecked !== true) return why('unchecked');
  if (c.sup.length && mentionsSuppressed(c.sup, [name, rawTitle].filter(Boolean), c.inst, [url])) return why('suppressed');
  const t = titleCheck(rawTitle, c.rules);
  if (t.reason) return why(t.reason);
  const host = hostOf(url);
  const k = classify(url, host, c, raw.hint);
  if (k.reason) return why(k.reason, url);
  const pd = /^\d{4}(-\d{2}(-\d{2})?)?$/.test(str(raw.pageDate)) ? str(raw.pageDate) : '';
  return {
    url, host, kind: k.kind, name, title: t.title, seat: null, pageDate: pd && pageDay(pd) && pageDay(pd) <= c.today ? pd : '',   // a date in the future is no date
    retrievedAt: day(raw.retrievedAt) || c.today, quoteChecked: true, from: raw.from === 'sweep' ? 'sweep' : 'brief', ref: str(raw.ref).slice(0, 120),
  };
}
const pickSource = (s) => ({ url: s.url, host: s.host, kind: s.kind, name: s.name, title: s.title ?? '', seat: s.seat ?? null, pageDate: s.pageDate ?? '', retrievedAt: s.retrievedAt ?? '', quoteChecked: s.quoteChecked === true, from: s.from === 'sweep' ? 'sweep' : 'brief', ref: s.ref ?? '' });

// ---- Seats -------------------------------------------------------------------------------------------------------------------------
// The seats a title belongs to ([] when none). A rank prefix (executive vice president, svp, ... and a joining "and") is stripped; what remains must
// EQUAL, after case and spacing, one of the forms listed for a seat in people.json. A title of two parts joined by "and" or "&" is placed when
// each part equals a form, in each seat it names. "Regional President", "Assistant to the President" and "Senior Credit Analyst, Special Assets
// Group" equal no form and are placed nowhere.
export function seatsOfTitle(title, seats, rules) {
  const pr = peopleRulesOf(rules);
  const ids = new Set(seats.map((s) => s.id));
  const forms = new Map();
  for (const [id, list] of Object.entries(pr.seatTitles)) if (ids.has(id)) for (const f of list) forms.set(norm(f), id);
  const prefixes = [...pr.rankPrefixes].sort((a, b) => b.length - a.length);
  const strip = (t) => { for (const p of prefixes) if (t === p || t.startsWith(`${p} `)) { t = t.slice(p.length).trim(); break; } return t.replace(/^and\s+/, ''); };
  const t = strip(norm(title));
  if (!t) return [];
  if (forms.has(t)) return [forms.get(t)];
  const parts = t.split(/\s+and\s+/).map((x) => strip(x.trim()));
  if (parts.length > 1 && parts.every((x) => forms.has(x))) return [...new Set(parts.map((x) => forms.get(x)))];
  return [];
}
export const placeSeat = (title, seats, rules) => seatsOfTitle(title, seats, rules)[0] ?? null;

// ---- A person, derived from sources ------------------------------------------------------------------------------------------------
// The name is the best source's (most trusted kind, then the newest page). The title and the seats are the newest dated page's among the bank's
// own site, filings and regulators (press and event pages decide only when there is none of those). Each source carries the seat its own title
// places; when they name different seats the record is flagged `disagree`. Used by the build, by a read and by a deletion request.
export function refreshPerson(person, { rules, seats = null }) {
  const pr = peopleRulesOf(rules);
  const seatList = seats ?? seatsOf(rules);
  const withSeats = person.sources.map((s) => { const of = s.title ? seatsOfTitle(s.title, seatList, rules) : []; return { ...pickSource(s), seat: of[0] ?? null, _all: of }; });
  const sorted = withSeats.sort(byTrust(pr)).slice(0, MAX_SOURCES);
  const trusted = sorted.filter((s) => TRUSTED.has(s.kind));
  const pool = (trusted.length ? trusted : sorted).filter((s) => s.title).sort(trusted.length ? newestDated(pr) : byTrust(pr));
  const lead = pool[0];
  const titled = new Set(sorted.filter((s) => s.title).map((s) => s._all.join('+')));
  const seen = sorted.map((s) => s.retrievedAt).filter(Boolean).sort();
  return {
    key: person.key, name: sorted[0]?.name ?? person.name, title: lead?.title ?? '', seat: lead?._all[0] ?? null, seats: lead?._all ?? [], disagree: titled.size > 1,
    sources: sorted.map(({ _all, ...s }) => s),
    firstSeen: [person.firstSeen, seen[0]].filter(Boolean).sort()[0] ?? '', lastSeen: seen.at(-1) ?? person.lastSeen ?? '',
    accountId: person.accountId ?? null,
  };
}

// ---- State, computed on read -------------------------------------------------------------------------------------------------------
// candidate: no page of the bank's own site, no confirmed filing and no regulator page (press or event pages only). sourced: one of those.
// corroborated: two sources of different KINDS that name the same seat, one of them the bank's own site or a confirmed filing, and the sources do
// not disagree (two pages of the bank's own site, on one domain or two, are one voice). onAccount: an account at this bank has this person. stale:
// the newest page is more than refreshDays old: a dated page is as old as its date (a future date is no date); an undated page of the bank's own
// site with a checked quote is as fresh as its latest read; any other undated page is as old as the first time the person was seen.
export function personState(person, { today = ymd(new Date()), rules } = {}) {
  const pr = peopleRulesOf(rules);
  const sources = Array.isArray(person?.sources) ? person.sources : [];
  const strong = sources.some((s) => STRONG.has(s.kind));
  const own = sources.some((s) => s.kind === 'own_site' || s.kind === 'filing');
  const agree = person?.seat === undefined ? sources : sources.filter((s) => !s.title || (s.seat ?? null) === (person.seat ?? null));   // a source with no title names no other seat
  const kinds = new Set(agree.map((s) => s.kind));
  const state = strong && own && !person?.disagree && kinds.size >= 2 ? 'corroborated' : strong ? 'sourced' : 'candidate';
  const first = day(person?.firstSeen);
  const dates = sources.map((s) => { const d = pageDay(s.pageDate); if (d && d <= today) return d; return s.kind === 'own_site' && s.quoteChecked === true ? day(s.retrievedAt) : first || day(s.retrievedAt); }).filter(Boolean).sort();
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
function sourceStands(s, { pr, blocked, bankHosts, rules }) {
  if (!isObj(s) || typeof s.url !== 'string' || !KINDS.includes(s.kind) || addressProblem(s.url, blocked) || signInProblem(s.url, pr.signInWords)) return false;
  const host = hostOf(s.url);
  if (namesBlocked(`${s.title ?? ''} ${s.name ?? ''}`, blocked) || LINKEDIN_TEXT.test(`${s.title ?? ''} ${s.name ?? ''}`)) return false;
  if (str(s.title) && titleCheck(s.title, rules).reason) return false;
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
  const ctx = { pr, blocked: blockedOf(rules), bankHosts: (Array.isArray(doc.bankHosts) ? doc.bankHosts : []).map(String), rules: R };
  const sup = (Array.isArray(suppression) ? suppression : []).filter((e) => e?.type === 'person');
  const bank = str(doc.bankName), ik = str(doc.institutionKey);
  const insts = [...new Set([bank, bank ? canonBank(bank) : '', ik].filter(Boolean))];
  let hidden = 0;
  const people = [];
  for (const p of doc.people) {
    if (!isObj(p) || !KEY_FORM.test(String(p.key)) || !str(p.name)) continue;
    if (sup.length && suppressedPerson(sup, p.name, insts)) { hidden++; continue; }
    const sources = (Array.isArray(p.sources) ? p.sources : []).filter((s) => sourceStands(s, ctx)).map((s) => ({ ...s, host: hostOf(s.url) }))
      .filter((s) => { if (sup.length && mentionsSuppressed(sup, [s.name, s.title].filter(Boolean), insts, [s.url])) { hidden++; return false; } return true; });
    if (!sources.length) continue;
    try { people.push(refreshPerson({ ...p, sources }, { rules: R, seats })); } catch { /* a record that cannot be derived is not shown */ }
  }
  const refused = isObj(doc.refused) ? Object.fromEntries(Object.entries(doc.refused).filter(([k, n]) => /^[a-zA-Z]+$/.test(k) && Number.isInteger(n) && n > 0)) : {};
  const { refusedHosts, ...rest } = doc;
  return { ...rest, people, hidden, refused, rejected: (Array.isArray(doc.rejected) ? doc.rejected : []).filter((h) => KEY_FORM.test(String(h))) };
}
// The stored document of a bank: { doc, damaged }. A file that cannot be read, or is not a directory, is `damaged`: never silently an empty one.
export function readPeopleDoc(dir, institutionKey) {
  let doc;
  try { doc = readJson(peoplePath(dir, institutionKey), null); } catch (e) { if (/was not loaded/.test(String(e?.message))) throw e; return { doc: null, damaged: true }; }
  if (doc === null || doc === undefined) return { doc: null, damaged: false };
  return isObj(doc) && Array.isArray(doc.people) ? { doc, damaged: false } : { doc: null, damaged: true };
}
const suppressionOf = (dir) => { try { return readJson(join(dir, 'suppression.json'), { entries: [] }).entries ?? []; } catch (e) { if (/was not loaded/.test(String(e?.message))) throw e; return []; } };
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
  const allSup = readJson(join(dir, 'suppression.json'), { entries: [] }).entries ?? [];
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
  const c = { blocked, sup, inst: instNames, bankHosts, ciks, regulatorHosts: pr.sourceKinds.regulator.hosts ?? [], pressHosts: pr.pressHosts, eventHosts: pr.eventHosts, signIn: pr.signInWords, today, rules: R, institutionKey };
  const dropped = {};
  const refused = new Map();
  const why = (reason, url) => {
    dropped[reason] = (dropped[reason] ?? 0) + 1;
    const h = url ? hostOf(url) : '';
    if (h && HOST_LISTED.has(reason) && !mentionsSuppressed(sup, [h.replace(/[.-]+/g, ' ')], instNames)) { const k = `${reason}|${h}`; refused.set(k, (refused.get(k) ?? 0) + 1); }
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
    if (sameKeys(keys, [...rejected])) { dropped.rejected = (dropped.rejected ?? 0) + g.byUrl.size; continue; }
    if (mailSuppressed.some((k) => sameKeys(keys, k))) { dropped.suppressed = (dropped.suppressed ?? 0) + g.byUrl.size; continue; }
    const was = before.find((p) => p.key === g.first || personKey(p.name, institutionKey) === g.first);
    const acct = accounts.find((a) => personKey(a.person?.name, institutionKey) === g.first);
    people.push(refreshPerson({ key: g.first, name: '', firstSeen: was?.firstSeen ?? '', sources: [...g.byUrl.values()], accountId: acct?.id ?? null }, { rules: R, seats }));
  }
  people.sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
  const refusedHosts = [...refused.entries()].map(([k, count]) => { const [reason, host] = k.split('|'); return { host, reason, count }; }).sort((a, b) => b.count - a.count || a.host.localeCompare(b.host) || a.reason.localeCompare(b.reason)).slice(0, 50);
  const counts = Object.fromEntries(Object.entries(dropped).sort(([a], [b]) => a.localeCompare(b)));
  const doc = { institutionKey, bankName, bankHosts, builtAt: now.toISOString(), people, rejected: [...rejected].sort(), refused: counts };
  writeJson(join(dir, rel), doc);
  const added = people.filter((p) => !before.some((b) => b.key === p.key || personKey(b.name, institutionKey) === p.key)).length;
  audit(dir, { type: 'people_built', institutionKey, people: people.length, added, refused: Object.values(dropped).reduce((n, x) => n + x, 0) });
  // refusedHosts is for the person running the build only: it is returned, never stored and never logged.
  return { doc, summary: { institutionKey, bankName, people: people.length, added, onAccount: people.filter((p) => p.accountId).length, dropped: counts, refusedHosts } };
}

// A principal says a person is wrong: the record goes, and the guard's key for the name goes on the rejected list so no later build proposes
// them again. The key is the generous one: rejecting "Jordan Sample II" also rejects "Jordan Sample Jr." at this bank, on purpose.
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
  const mine = personKeys(rec.name, institutionKey);   // the generous keys: every written form the guard reads as this name
  const gone = (x) => x?.key === k || (typeof x?.name === 'string' && sameKeys(personKeys(x.name, institutionKey), mine));
  const stored = storedKeys(rec.name, institutionKey);
  const next = [...new Set([...rejected, k, ...stored])].sort();   // the record's own key, so a second rejection says so, and the guard's keys for the name
  writeJson(peoplePath(dir, institutionKey), { ...doc, people: doc.people.filter((x) => !gone(x)), rejected: next });
  audit(dir, { type: 'people_rejected', institutionKey, by: who });
  return { institutionKey, rejected: next.length };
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
    sources, titles: st.disagree ? titles : [], disagreeNote: st.disagree ? 'Two roles on file; this may be two people.' : '',
    firstSeen: p.firstSeen ?? '', lastSeen: p.lastSeen ?? '', accountId: p.accountId ?? null,
    linkedInUrl: st.state === 'candidate' ? null : linkedInSearchUrl(p, bankName, { blocked }),   // offered for sourced or better only
  };
}
// One row per seat of contacts.json (its holders, or nobody found yet), then the candidates (people seen only on pages that do not make them a
// holder, shown apart and never as the person in a seat), then the people not placed in a seat. Pure: the web page uses it on the document it loaded.
export function seatTableFrom({ doc, rules, today = ymd(new Date()), institutionKey = null, damaged = false, suppression = [] }) {
  const pr = peopleRulesOf(rules);
  const seats = seatsOf(rules);
  const clean = doc ? cleanDoc(doc, rules, { suppression }) : null;
  const bankName = str(clean?.bankName);
  const blocked = blockedOf(rules);
  const seatLabels = new Map(seats.map((s) => [s.id, s.label ?? s.id]));
  const rows = (clean?.people ?? []).map((p) => holderRow(p, { pr, today, bankName, blocked, seatLabels }))
    .sort((a, b) => (strength(b.state) - strength(a.state)) || String(b.lastSeen).localeCompare(String(a.lastSeen)) || a.name.localeCompare(b.name));
  const holders = rows.filter((r) => r.state !== 'candidate');
  return {
    institutionKey: clean?.institutionKey ?? institutionKey, bankName, built: !!clean && !clean.damaged, damaged: !!damaged, damagedOn: str(clean?.damaged), builtAt: clean?.builtAt ?? null, today,
    seats: seats.map((s) => { const h = holders.filter((r) => r.seats.includes(s.id)); return { id: s.id, label: s.label ?? s.id, holders: h, nobody: !h.length }; }),
    candidates: rows.filter((r) => r.state === 'candidate'),
    unplaced: holders.filter((r) => !r.seats.length),
    refused: clean?.refused ?? {}, hidden: clean?.hidden ?? 0,
  };
}
export function seatTable({ dir, institutionKey, rules, today = ymd(new Date()) }) {
  const { doc, damaged } = readPeopleDoc(dir, institutionKey);
  return seatTableFrom({ doc, rules, today, institutionKey, damaged, suppression: suppressionOf(dir) });
}

const REASON_WORDS = Object.freeze({
  unlisted: 'a press or event host nobody listed (people.json)', filerNotConfirmed: 'a filing under a filer nobody confirmed', signin: 'a sign-in, webmail or private page', blockedHost: 'a blocked site', blockedInPath: 'an address that names a blocked site',
  embedded: 'an address that wraps another address', undecodable: 'an address encoded too many times', userinfo: 'an address with a user name in it', ipHost: 'an address that is a number', punycode: 'a look-alike host', port: 'an address with a port',
  notHttps: 'an address that is not https', unreadable: 'an address that could not be read', notThisBank: 'a finding that names another firm', noName: 'a name of fewer than two words', noKey: 'a name no key could be made for',
  mixedScript: 'a name that mixes alphabets inside a word', unchecked: 'a quote that was not checked', personal: 'a title with personal details', title: 'a title that is not a bank job title', departed: 'a title that says the person has left it',
  blockedText: 'a text that names a blocked site', suppressed: 'a suppressed person', rejected: 'a rejected person',
});
export const reasonWords = (r) => REASON_WORDS[r] ?? r;

// The seat table in plain text, for the command line. No quote is stored, so none is shown.
export function renderPeople(t) {
  const L = [`People at ${t.bankName || t.institutionKey} (${t.institutionKey})${t.built ? `, built ${String(t.builtAt).slice(0, 10)}` : ''}.`,
    'Internal: for the firm\'s principals only. Names, titles and the pages that say so; never sent to anyone and never given to a model.'];
  if (t.damaged) L.push(`The directory file for ${t.institutionKey} cannot be read. Move it aside, or restore it, and build again.`);
  else if (t.damagedOn) L.push(`The directory file for ${t.institutionKey} could not be read on ${t.damagedOn} and was replaced by an empty one during a deletion request. Build it again: outbound people build --bank ${t.institutionKey}`);
  else if (!t.built) L.push(`No directory yet. Build it: outbound people build --bank ${t.institutionKey}`);
  const holder = (h) => {
    L.push(`  ${h.name}, ${h.title || 'no title given'}  [${h.badges.join(', ')}]  last seen ${h.lastSeen || 'unknown'}  key ${h.key}`);
    if (h.disagreeNote) L.push(`      ${h.disagreeNote} ${h.titles.map((x) => `"${x.title}" (${x.pageDate || 'undated'}, ${x.host})`).join('; ')}`);
    for (const s of h.sources) L.push(`      ${s.kindLabel}: ${s.host}, ${s.pageDate ? `page dated ${s.pageDate}` : 'page undated'}, read ${s.retrievedAt || 'on an unknown date'}`);
  };
  for (const s of t.seats) {
    L.push('', `${s.label}${s.nobody ? ': nobody found yet' : ''}`);
    for (const h of s.holders) holder(h);
  }
  if (t.unplaced.length) { L.push('', 'Not placed in a seat (the title equals none of the forms listed for a seat)'); for (const h of t.unplaced) holder(h); }
  if (t.candidates.length) { L.push('', 'Candidates (seen only on pages that do not make them the holder of a seat; not offered a LinkedIn search)'); for (const h of t.candidates) { L.push(`  Seat by title: ${h.seatLabel || 'none'}`); holder(h); } }
  const refused = Object.entries(t.refused ?? {});
  if (refused.length) { L.push('', 'Refused at the last build (counts only):'); for (const [r, n] of refused) L.push(`  ${n}  ${reasonWords(r)}`); }
  if (t.hidden) L.push('', `${t.hidden} person${t.hidden === 1 ? '' : 's'} or page${t.hidden === 1 ? '' : 's'} hidden: on the suppression list.`);
  return L.join('\n');
}
