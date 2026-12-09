// The people directory (docs/people-directory.md): one document per bank, people/<bank>.json in the private data folder, listing for each
// seat that matters the people the tool has ALREADY seen in that seat, with the page that says so. Phase 1 builds it only from what the tool
// holds: the person findings in the briefs of the accounts at the bank (research/<account>.json, the bank.people question) and the person
// facts in the bank's disclosure sweep (sweeps/<bank>.json). Code only: no model is called, no page is requested, and no model-facing
// action loads people/ (src/uow.mjs, test/people-handoff.test.mjs).
//
// What a record holds (docs/listening-sources.md B.6.5 item 2): the person key, the name, the title as the best source writes it, the seat,
// and its sources (page, quote, dates). No biography, history, education, social link, address, number, photo or notes.
//
// Sources are a CLOSED list, not a block list. A page is kept only when it is a page of the bank's own site (not webmail, an intranet or a
// sign-in page), a filing under a filer a principal confirmed for the bank, a page on a listed regulator host, or a press or event page on a host a
// principal listed in people.json (both lists ship empty). Everything else is refused and counted by reason; `people show` lists the refused hosts.
// A quote or title that fails the contact book's personal-life check (an address, a number, a person's life) refuses its source whole.
//
// The person key is the guard's own hash (src/guard.mjs personHashes) of the name at the bank's key. Every comparison of names goes through the
// two helpers below (personKeys gives every key a name may have, sameKeys asks whether two sets share one), so a change in how the guard
// folds a name changes it here too. The state of a person (candidate, sourced, corroborated, on an account, stale) is computed on read.
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { readJson, writeJson, listFiles, audit, safeId } from './store.mjs';
import { REPO } from './paths.mjs';
import { norm, nameTokens, personHashes, personHashesStored, suppressedEmail } from './guard.mjs';
import { hostBlocked, canonUrl } from './model.mjs';
import { ciksInUrl, canonBank, mentionsSuppressed, bankHost, sweepRel } from './sweep.mjs';
import { personalCheck } from './contactbook.mjs';
import { FORUM_QUESTION } from './events.mjs';
import { LOADS } from './uow.mjs';

const DAY = 86400000;
const MAX_SOURCES = 12;
const MAX_TITLE_WORDS = 12;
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
  'web.archive.org', 'archive.org', 'archive.ph', 'archive.is', 'webcache.googleusercontent.com', 'googleusercontent.com', 'bit.ly', 'tinyurl.com', 'ow.ly',
  'whitepages.com', 'spokeo.com', 'truepeoplesearch.com', 'beenverified.com', 'crunchbase.com', 'zoominfo.com', 'rocketreach.co', 'contactout.com', 'leadiq.com', 'apollo.io', 'signalhire.com', 'lusha.com',
]);

// ---- Names: the only place a name is turned into a key or compared ------------------------------------------------------------------
// Every key a name may have at a bank (the guard may give more than one where an old and a newer form differ; the first is the newest form).
export const personKeys = (name, institutionKey) => (nameTokens(name).length ? [...new Set(personHashes(str(name), [institutionKey]))] : []);
// The key a record is stored under: the one canonical (newest-form) hash. Checks use personKeys, which also holds the older forms.
export const personKey = (name, institutionKey) => (nameTokens(name).length ? personHashesStored(str(name), [institutionKey])[0] ?? null : null);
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
// confirmed filers and the aliases are one document each for every bank: they cannot be narrowed.
export function peopleLoads(kind, institutionKey, accountIds = null) {
  const rel = peopleRel(institutionKey);
  if (kind === 'show') return [rel];
  if (kind !== 'build') throw new Error(`Unknown people action "${kind}".`);
  const rest = LOADS.peopleBuild.filter((p) => p !== 'people/' && p !== 'accounts/');
  const ids = Array.isArray(accountIds) ? accountIds.map(safeId) : null;
  return [...(ids ? ids.map((id) => `accounts/${id}.json`) : ['accounts/']), ...rest, ...(ids ? ids.map((id) => `research/${id}.json`) : ['research/']), sweepRel(institutionKey), rel];
}

// ---- The rules (people.json), checked where they are used ----------------------------------------------------------------------------
const HOST_FORM = /^(?=.{3,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const WORDS = /^[a-z]+$/;
export function validatePeopleRules(r) {
  if (!isObj(r)) return ['people.json is not an object'];
  const e = [];
  if (!str(r._note)) e.push('_note is required (it says every value is a placeholder)');
  if (!Number.isInteger(r.refreshDays) || r.refreshDays < 1 || r.refreshDays > 3650) e.push('refreshDays must be a whole number of days from 1 to 3650');
  if (!Number.isInteger(r.maxQuoteWords) || r.maxQuoteWords < 5 || r.maxQuoteWords > 200) e.push('maxQuoteWords must be a whole number from 5 to 200');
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
      if (Number.isInteger(k[strong]?.rank) && Number.isInteger(k[weak]?.rank) && k[strong].rank >= k[weak].rank) e.push(`${'sourceKinds.'}${strong} must outrank ${weak} (a lower rank is more trusted)`);
    }
  }
  for (const f of ['pressHosts', 'eventHosts']) if (!Array.isArray(r[f]) || r[f].some((h) => !HOST_FORM.test(String(h)) || FLOOR_BLOCKED.includes(String(h)))) e.push(`${f} must be a list of host names (empty until a principal lists hosts; a blocked site cannot be listed)`);
  const m = r.seatMatch;
  if (!isObj(m)) e.push('seatMatch is required');
  else for (const f of ['cancelNextTo', 'cancelInSegment', 'formerWords']) if (!Array.isArray(m[f]) || m[f].some((w) => !WORDS.test(String(w)))) e.push(`seatMatch.${f} must be a list of lower-case words`);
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
  _note: 'Built-in defaults, used only when people.json cannot be read.', refreshDays: 90, maxQuoteWords: 40,
  sourceKinds: { own_site: { rank: 1, label: 'The bank\'s own site' }, filing: { rank: 2, label: 'A filing under a confirmed filer' }, regulator: { rank: 3, label: 'A regulator\'s page', hosts: ['fdic.gov', 'federalreserve.gov', 'occ.gov', 'occ.treas.gov', 'ncua.gov'] }, press: { rank: 4, label: 'A press article' }, event: { rank: 5, label: 'An event page (a speaker list)' } },
  pressHosts: [], eventHosts: [],
  seatMatch: { cancelNextTo: ['vice', 'assistant', 'associate', 'deputy', 'emeritus', 'elect', 'designate', 'operations', 'trainee', 'intern'], cancelInSegment: ['club', 'rotary', 'chamber', 'foundation', 'society', 'council', 'committee', 'auxiliary', 'another'], formerWords: ['former', 'formerly', 'retired', 'past', 'ex', 'previous', 'prior'] },
});
// `rules` is loadRules() (with `people` when the caller has loaded people.json), the people rules themselves, or nothing: the shipped file.
function peopleRulesOf(rules) {
  const r = rules?.people ?? (rules?.sourceKinds ? rules : null);
  if (!r) return loadPeopleRules();
  const errs = validatePeopleRules(r);
  if (errs.length) throw new Error(`people.json has errors:\n  ${errs.join('\n  ')}`);
  return r;
}
function seatsOf(rules) {
  const seats = (rules?.contacts ?? rules)?.seats;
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
const decodeTwice = (s) => { let u = String(s ?? ''); const seen = [u]; for (let i = 0; i < 2; i++) { try { u = decodeURIComponent(u); } catch { break; } seen.push(u); } return seen; };
// Only a page refused by the closed lists has its host listed for a principal (a blocked site is never written into the document).
const HOST_LISTED = new Set(['notListed', 'filerNotConfirmed', 'webmail']);
const WEBMAIL_HOST = /^(mail|webmail|intranet|portal|login|sso|owa)\./;
const SIGNIN_PATH = /(^|\/)(owa|login|signin|sign-in|wp-admin|account)(\/|$)/i;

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
  const rest = `${u.pathname}${u.search}${u.hash}`;
  if (decodeTwice(rest).concat(decodeTwice(String(url))).some((v) => namesBlocked(v, blocked) || LINKEDIN_TEXT.test(v))) return 'blockedInPath';
  return null;
}
const pathOf = (url) => { try { return decodeTwice(new URL(url).pathname).at(-1); } catch { return ''; } };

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
  if (inList(host, c.bankHosts)) return WEBMAIL_HOST.test(host) || SIGNIN_PATH.test(pathOf(url)) ? { reason: 'webmail' } : { kind: 'own_site' };
  if (hostIn(host, 'sec.gov')) { const ciks = ciksInUrl(url); return ciks.length && ciks.every((x) => c.ciks.has(x)) ? { kind: 'filing' } : { reason: 'filerNotConfirmed' }; }
  if (inList(host, c.regulatorHosts)) return { kind: 'regulator' };
  if (hint === 'event') return inList(host, c.eventHosts) ? { kind: 'event' } : { reason: 'notListed' };
  return inList(host, c.pressHosts) ? { kind: 'press' } : { reason: 'notListed' };
}

// A quote to the most words the rules allow, around the name, with an ellipsis where it was cut. Already short: unchanged.
export function trimQuote(quote, name, maxWords) {
  const words = str(quote).split(' ').filter(Boolean);
  if (words.length <= maxWords) return words.join(' ');
  const first = norm(name).split(' ')[0];
  let at = first ? words.findIndex((w) => norm(w).split(' ').includes(first)) : -1;
  if (at < 0) at = 0;
  const start = Math.max(0, Math.min(at - Math.floor(maxWords / 4), words.length - maxWords));
  return `${start > 0 ? '…' : ''}${words.slice(start, start + maxWords).join(' ')}${start + maxWords < words.length ? '…' : ''}`;
}
// A title is cut at its first semicolon and kept to twelve words.
export const cleanTitle = (t) => str(String(t ?? '').split(';')[0]).split(' ').filter(Boolean).slice(0, MAX_TITLE_WORDS).join(' ');

// One source, cleaned and judged, or null (and `why` says which rule refused it, and for an address, which host). `raw` has url, name, title,
// quote, pageDate, retrievedAt, quoteChecked, from, ref and, for a page from the forum event list, hint: 'event'.
function cleanSource(raw, c, why) {
  const url = str(raw?.url).slice(0, 2000);
  const prob = addressProblem(url, c.blocked);
  if (prob) return why(prob, url);
  const name = str(raw.name).slice(0, 120);
  if (nameTokens(name).length < 2) return why('noName');
  if (mixesScripts(name)) return why('mixedScript');
  if (!personKey(name, c.institutionKey)) return why('noKey');
  const rawTitle = str(raw.title), rawQuote = str(raw.quote);
  const all = `${name} ${rawTitle} ${rawQuote}`;
  if (namesBlocked(all, c.blocked) || LINKEDIN_TEXT.test(all)) return why('blockedText');
  if (raw.quoteChecked !== true) return why('unchecked');
  if (c.sup.length && mentionsSuppressed(c.sup, [name, rawTitle, rawQuote].filter(Boolean), c.inst, [url])) return why('suppressed');
  if (!personalCheck(rawTitle, c.rules).ok || !personalCheck(rawQuote, c.rules).ok) return why('personal');
  const host = hostOf(url);
  const k = classify(url, host, c, raw.hint);
  if (k.reason) return why(k.reason, url);
  return {
    url, host, kind: k.kind, name, title: cleanTitle(rawTitle), seat: null, quote: trimQuote(rawQuote, name, c.maxWords),
    pageDate: /^\d{4}(-\d{2}(-\d{2})?)?$/.test(str(raw.pageDate)) ? str(raw.pageDate) : '', retrievedAt: day(raw.retrievedAt) || c.today, quoteChecked: true, from: raw.from === 'sweep' ? 'sweep' : 'brief', ref: str(raw.ref).slice(0, 120),
  };
}

// ---- Seats -------------------------------------------------------------------------------------------------------------------------
// The seat a title belongs to, or null. The title is cut into segments (commas, semicolons, slashes, ampersands, "and", "now"); a keyword
// is a whole phrase inside one segment, case ignored; the phrase with the most words wins (then the longest, then the seat that comes first).
// A match is cancelled by a seatMatch.cancelNextTo word right before or right after the phrase; a segment with a seatMatch.cancelInSegment
// word or a seatMatch.formerWords word is placed nowhere, and only that segment.
export function placeSeat(title, seats, rules) {
  const sm = peopleRulesOf(rules).seatMatch;
  let best = null;
  for (const seg of String(title ?? '').split(/\s*[;,/&]\s*|\s+and\s+|\s+now\s+/i)) {
    const words = norm(seg).split(' ').filter(Boolean);
    if (!words.length || words.some((w) => sm.formerWords.includes(w) || sm.cancelInSegment.includes(w))) continue;
    seats.forEach((seat, order) => {
      for (const kw of seat.titleKeywords ?? []) {
        const k = norm(kw).split(' ').filter(Boolean);
        if (!k.length) continue;
        for (let i = 0; i + k.length <= words.length; i++) {
          if (!k.every((w, j) => words[i + j] === w)) continue;
          if ((i > 0 && sm.cancelNextTo.includes(words[i - 1])) || (i + k.length < words.length && sm.cancelNextTo.includes(words[i + k.length]))) continue;
          const cand = { id: seat.id, n: k.length, len: k.join(' ').length, order };
          if (!best || cand.n > best.n || (cand.n === best.n && (cand.len > best.len || (cand.len === best.len && cand.order < best.order)))) best = cand;
        }
      }
    });
  }
  return best?.id ?? null;
}

// ---- A person, derived from sources ------------------------------------------------------------------------------------------------
// The name is the best source's (most trusted kind, then the newest page). The title and the seat are the newest dated page's among the bank's
// own site, filings and regulators (press and event pages decide only when there is none of those). Each source carries the seat its own
// title places; when they name different seats the record is flagged `disagree`. Used by the build and by a deletion request.
export function refreshPerson(person, { rules, seats = null }) {
  const pr = peopleRulesOf(rules);
  const seatList = seats ?? seatsOf(rules);
  const sources = [...person.sources].map((s) => ({ ...s, seat: s.title ? placeSeat(s.title, seatList, rules) : null })).sort(byTrust(pr)).slice(0, MAX_SOURCES);
  const trusted = sources.filter((s) => TRUSTED.has(s.kind));
  const pool = (trusted.length ? trusted : sources).filter((s) => s.title).sort(trusted.length ? newestDated(pr) : byTrust(pr));
  const lead = pool[0];
  const seats_ = new Set(sources.filter((s) => s.title).map((s) => s.seat ?? ''));
  const seen = sources.map((s) => s.retrievedAt).filter(Boolean).sort();
  return {
    key: person.key, name: sources[0]?.name ?? person.name, title: lead?.title ?? '', seat: lead?.seat ?? null, disagree: seats_.size > 1,
    sources,
    firstSeen: [person.firstSeen, seen[0]].filter(Boolean).sort()[0] ?? '', lastSeen: seen.at(-1) ?? person.lastSeen ?? '',
    accountId: person.accountId ?? null,
  };
}

// ---- State, computed on read -------------------------------------------------------------------------------------------------------
// candidate: no page of the bank's own site, no confirmed filing and no regulator page yet. sourced: one of those. corroborated: two sources on
// different registrable domains that name the same seat, at least one of them of the bank's own site or a confirmed filing, and the sources do
// not disagree about the seat. onAccount: an account at this bank has this person. stale: the newest page (its own date when it has one, else the
// day it was read) is more than refreshDays old. `badges` lists every one that applies, the evidence first; `badge` is the one to show alone.
export function personState(person, { today = ymd(new Date()), rules } = {}) {
  const pr = peopleRulesOf(rules);
  const sources = Array.isArray(person?.sources) ? person.sources : [];
  const strong = sources.some((s) => STRONG.has(s.kind));
  const own = sources.some((s) => s.kind === 'own_site' || s.kind === 'filing');
  const agree = person?.seat === undefined ? sources : sources.filter((s) => !s.title || (s.seat ?? null) === (person.seat ?? null));   // a source with no title names no other seat
  const domains = new Set(agree.map((s) => registrable(s.host)));
  const state = strong && own && !person?.disagree && domains.size >= 2 ? 'corroborated' : strong ? 'sourced' : 'candidate';
  const dates = sources.map((s) => pageDay(s.pageDate) || day(s.retrievedAt)).filter(Boolean).sort();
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
// A stored source is trusted no further than the rules would trust it now: its address must pass, its kind must be one the host can have (an
// own-site page only on a host the document lists as the bank's), and its text must name no blocked site.
function sourceStands(s, { pr, blocked, bankHosts }) {
  if (!isObj(s) || typeof s.url !== 'string' || !KINDS.includes(s.kind) || addressProblem(s.url, blocked)) return false;
  const host = hostOf(s.url);
  if (namesBlocked(`${s.quote ?? ''} ${s.title ?? ''} ${s.name ?? ''}`, blocked) || LINKEDIN_TEXT.test(`${s.quote ?? ''} ${s.title ?? ''}`)) return false;
  switch (s.kind) {
    case 'own_site': return inList(host, bankHosts) && !WEBMAIL_HOST.test(host) && !SIGNIN_PATH.test(pathOf(s.url));
    case 'filing': return hostIn(host, 'sec.gov');
    case 'regulator': return inList(host, pr.sourceKinds.regulator.hosts);
    case 'press': return inList(host, pr.pressHosts);
    default: return inList(host, pr.eventHosts);
  }
}
export function cleanDoc(doc, rules) {
  if (!isObj(doc) || !Array.isArray(doc.people)) return null;
  const ctx = { pr: peopleRulesOf(rules), blocked: blockedOf(rules), bankHosts: (Array.isArray(doc.bankHosts) ? doc.bankHosts : []).map(String) };
  const people = doc.people.filter((p) => isObj(p) && KEY_FORM.test(String(p.key)) && str(p.name))
    .map((p) => ({ ...p, sources: (Array.isArray(p.sources) ? p.sources : []).filter((s) => sourceStands(s, ctx)).map((s) => ({ ...s, host: hostOf(s.url) })) })).filter((p) => p.sources.length);
  return { ...doc, people, rejected: (Array.isArray(doc.rejected) ? doc.rejected : []).filter((h) => KEY_FORM.test(String(h))), refusedHosts: Array.isArray(doc.refusedHosts) ? doc.refusedHosts.filter((r) => isObj(r) && typeof r.host === 'string') : [] };
}
// The stored document of a bank: { doc, damaged }. A file that cannot be read, or is not a directory, is `damaged`: never silently an empty one.
export function readPeopleDoc(dir, institutionKey) {
  let doc;
  try { doc = readJson(peoplePath(dir, institutionKey), null); } catch (e) { if (/was not loaded/.test(String(e?.message))) throw e; return { doc: null, damaged: true }; }
  if (doc === null || doc === undefined) return { doc: null, damaged: false };
  return isObj(doc) && Array.isArray(doc.people) ? { doc, damaged: false } : { doc: null, damaged: true };
}
export function readPeople({ dir, institutionKey, rules }) {
  const { doc } = readPeopleDoc(dir, institutionKey);
  return doc ? cleanDoc(doc, rules) : null;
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

// The directory of one bank, built from what the tool holds, merged with what it already holds (a person once seen is kept, and goes stale
// rather than disappearing), and written. Idempotent: the same inputs and the same `now` give the same document. A person on the
// suppression list (or whose account address is suppressed) or on the rejected list is never written; a source the closed rules refuse is never
// kept, and the build counts each refusal by reason.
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
  if (damaged) throw new Error(`The directory file ${rel} cannot be read, and the people a principal rejected are kept only in it. Move it aside, or restore it, and build again.`);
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
  const c = { blocked, sup, inst: instNames, bankHosts, ciks, regulatorHosts: pr.sourceKinds.regulator.hosts ?? [], pressHosts: pr.pressHosts, eventHosts: pr.eventHosts, maxWords: pr.maxQuoteWords, today, rules, institutionKey };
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
    for (const s of Array.isArray(p.sources) ? p.sources : []) if (isObj(s)) found.push({ ...s, name: s.name || p.name, title: s.title ?? '', hint: s.kind === 'event' ? 'event' : undefined });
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
  // An account whose person's address is suppressed: that person is not written.
  const mailSuppressed = accounts.filter((a) => a.person?.email && suppressedEmail(allSup.filter((e) => e?.type === 'email'), a.person.email)).map((a) => personKey(a.person.name, institutionKey)).filter(Boolean);
  const groups = [];
  for (const raw of found) {
    const s = cleanSource(raw, c, why);
    if (!s) continue;
    const keys = personKeys(s.name, institutionKey);
    // Two written names are one person when their newest-form keys are equal. The older forms are lossy (they drop an accented letter), so they are
    // used only to recognise a key or a rejected hash already on file, never to join two names.
    const first = personKey(s.name, institutionKey);
    const g = groups.find((x) => x.first === first) ?? (groups.push({ keys: new Set(), byUrl: new Map(), first }), groups.at(-1));
    for (const k of keys) g.keys.add(k);
    const at = canonUrl(s.url);
    const have = g.byUrl.get(at);
    if (!have || String(s.retrievedAt) >= String(have.retrievedAt)) g.byUrl.set(at, s);   // one source per page, the newest reading of it
  }
  const before = (prior?.people ?? []).filter(isObj);
  const people = [];
  for (const g of groups) {
    const keys = [...g.keys];
    if (sameKeys(keys, [...rejected])) { dropped.rejected = (dropped.rejected ?? 0) + g.byUrl.size; continue; }
    if (mailSuppressed.includes(g.first)) { dropped.suppressed = (dropped.suppressed ?? 0) + g.byUrl.size; continue; }
    const was = before.find((p) => p.key === g.first || personKey(p.name, institutionKey) === g.first || (sameKeys([String(p.key)], keys) && !str(p.name)));   // an earlier record, under its old-form key too
    const acct = accounts.find((a) => personKey(a.person?.name, institutionKey) === g.first);
    people.push(refreshPerson({ key: g.first, name: '', firstSeen: was?.firstSeen ?? '', sources: [...g.byUrl.values()], accountId: acct?.id ?? null }, { rules: R, seats }));
  }
  people.sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
  const refusedHosts = [...refused.entries()].map(([k, count]) => { const [reason, host] = k.split('|'); return { host, reason, count }; }).sort((a, b) => b.count - a.count || a.host.localeCompare(b.host) || a.reason.localeCompare(b.reason)).slice(0, 50);
  const doc = { institutionKey, bankName, bankHosts, builtAt: now.toISOString(), people, rejected: [...rejected].sort(), refusedHosts };
  writeJson(join(dir, rel), doc);
  const added = people.filter((p) => !before.some((b) => b.key === p.key || personKey(b.name, institutionKey) === p.key)).length;
  audit(dir, { type: 'people_built', institutionKey, people: people.length, added, refused: Object.values(dropped).reduce((n, x) => n + x, 0) });
  return { doc, summary: { institutionKey, bankName, people: people.length, added, onAccount: people.filter((p) => p.accountId).length, dropped, refusedHosts } };
}

// A principal says a person is wrong: the record goes, and the hash goes on the rejected list so no later build proposes them again.
export function rejectPerson({ dir, institutionKey, key, by }) {
  const who = need(by, 'A name for who rejected the person (--by)');
  const k = need(key, 'The person key (--person)');
  if (!KEY_FORM.test(k)) throw new Error('That is not a person key. Copy it from `outbound people show`.');
  const { doc, damaged } = readPeopleDoc(dir, institutionKey);
  if (damaged) throw new Error(`The directory file ${peopleRel(institutionKey)} cannot be read, so nobody can be rejected in it. Move it aside, or restore it.`);
  if (!doc) throw new Error(`There is no directory for ${institutionKey} yet. Build it first (outbound people build --bank ${institutionKey}).`);
  const rejected = Array.isArray(doc.rejected) ? doc.rejected : [];
  if (!doc.people.some((x) => x?.key === k)) throw new Error(rejected.includes(k) ? 'That person is already rejected.' : `No person with that key is in the directory for ${institutionKey}.`);
  writeJson(peoplePath(dir, institutionKey), { ...doc, people: doc.people.filter((x) => x?.key !== k), rejected: [...new Set([...rejected, k])].sort() });
  audit(dir, { type: 'people_rejected', institutionKey, by: who });
  return { institutionKey, rejected: rejected.length + 1 };
}

// ---- The seat table ----------------------------------------------------------------------------------------------------------------
const strength = (s) => STATES.length - STATES.indexOf(s);
function holderRow(p, { pr, today, bankName, blocked, seatLabels }) {
  const st = personState(p, { today, rules: pr });
  const sources = [...p.sources].sort(byTrust(pr)).map((s) => ({ url: s.url, host: s.host, kind: s.kind, kindLabel: pr.sourceKinds[s.kind]?.label ?? s.kind, title: s.title ?? '', pageDate: s.pageDate ?? '', retrievedAt: s.retrievedAt ?? '', quote: s.quote ?? '', from: s.from, ref: s.ref }));
  const titles = [...new Map(sources.filter((s) => s.title).map((s) => [`${s.title}|${s.pageDate}`, { title: s.title, pageDate: s.pageDate, host: s.host }])).values()];
  return {
    key: p.key, name: p.name, title: p.title ?? '', seat: p.seat ?? null, seatLabel: seatLabels.get(p.seat) ?? '', ...st, sourceCount: sources.length, kinds: [...new Set(sources.map((s) => s.kind))],
    sources, titles: st.disagree ? titles : [], disagreeNote: st.disagree ? 'Two roles on file; this may be two people.' : '',
    firstSeen: p.firstSeen ?? '', lastSeen: p.lastSeen ?? '', accountId: p.accountId ?? null,
    linkedInUrl: st.state === 'candidate' ? null : linkedInSearchUrl(p, bankName, { blocked }),   // offered for sourced or better only
  };
}
// One row per seat of contacts.json (its holders, or nobody found yet), then the candidates (people seen only on pages that do not make them a
// holder, shown apart and never as the person in a seat), then the unplaced people. Pure: the web page uses it on the document it loaded.
export function seatTableFrom({ doc, rules, today = ymd(new Date()), institutionKey = null, damaged = false }) {
  const pr = peopleRulesOf(rules);
  const seats = seatsOf(rules);
  const clean = doc ? cleanDoc(doc, rules) : null;
  const bankName = str(clean?.bankName);
  const blocked = blockedOf(rules);
  const seatLabels = new Map(seats.map((s) => [s.id, s.label ?? s.id]));
  const rows = (clean?.people ?? []).map((p) => holderRow(p, { pr, today, bankName, blocked, seatLabels }))
    .sort((a, b) => (strength(b.state) - strength(a.state)) || String(b.lastSeen).localeCompare(String(a.lastSeen)) || a.name.localeCompare(b.name));
  const holders = rows.filter((r) => r.state !== 'candidate');
  return {
    institutionKey: clean?.institutionKey ?? institutionKey, bankName, built: !!clean, damaged: !!damaged, builtAt: clean?.builtAt ?? null, today,
    seats: seats.map((s) => { const h = holders.filter((r) => r.seat === s.id); return { id: s.id, label: s.label ?? s.id, holders: h, nobody: !h.length }; }),
    candidates: rows.filter((r) => r.state === 'candidate'),
    unplaced: holders.filter((r) => !seatLabels.has(r.seat)),
    refusedHosts: clean?.refusedHosts ?? [],
  };
}
export function seatTable({ dir, institutionKey, rules, today = ymd(new Date()) }) {
  const { doc, damaged } = readPeopleDoc(dir, institutionKey);
  return seatTableFrom({ doc, rules, today, institutionKey, damaged });
}

const REASON_WORDS = Object.freeze({
  notListed: 'not on the press or event hosts a principal listed (people.json)', filerNotConfirmed: 'a filing under a filer nobody confirmed', webmail: 'a webmail, intranet or sign-in page', blockedHost: 'a blocked site', blockedInPath: 'an address that names a blocked site',
  userinfo: 'an address with a user name in it', ipHost: 'an address that is a number', punycode: 'a look-alike host', port: 'an address with a port', notHttps: 'an address that is not https', unreadable: 'an address that could not be read',
  notThisBank: 'a finding that names another firm', noName: 'a name of fewer than two words', noKey: 'a name no key could be made for', mixedScript: 'a name that mixes alphabets inside a word', unchecked: 'a quote that was not checked',
  personal: 'a quote or title with personal details', blockedText: 'a text that names a blocked site',
});
export const reasonWords = (r) => REASON_WORDS[r] ?? r;

// The seat table in plain text, for the command line. A quote only with `quotes`.
export function renderPeople(t, { quotes = false } = {}) {
  const L = [`People at ${t.bankName || t.institutionKey} (${t.institutionKey})${t.built ? `, built ${String(t.builtAt).slice(0, 10)}` : ''}.`,
    'Internal: for the firm\'s principals only. Names, titles and the pages that say so; never sent to anyone and never given to a model.'];
  if (t.damaged) L.push(`The directory file for ${t.institutionKey} cannot be read. Move it aside, or restore it, and build again.`);
  else if (!t.built) L.push(`No directory yet. Build it: outbound people build --bank ${t.institutionKey}`);
  const holder = (h) => {
    L.push(`  ${h.name}, ${h.title || 'no title given'}  [${h.badges.join(', ')}]  last seen ${h.lastSeen || 'unknown'}  key ${h.key}`);
    if (h.disagreeNote) L.push(`      ${h.disagreeNote} ${h.titles.map((x) => `"${x.title}" (${x.pageDate || 'undated'}, ${x.host})`).join('; ')}`);
    for (const s of h.sources) {
      L.push(`      ${s.kindLabel}: ${s.host}, ${s.pageDate ? `page dated ${s.pageDate}` : 'page undated'}, read ${s.retrievedAt || 'on an unknown date'}`);
      if (quotes && s.quote) L.push(`        "${s.quote}"`);
    }
  };
  for (const s of t.seats) {
    L.push('', `${s.label}${s.nobody ? ': nobody found yet' : ''}`);
    for (const h of s.holders) holder(h);
  }
  if (t.unplaced.length) { L.push('', 'Unplaced (the title matches no seat)'); for (const h of t.unplaced) holder(h); }
  if (t.candidates.length) { L.push('', 'Candidates (seen only on pages that do not make them the holder of a seat; not offered a LinkedIn search)'); for (const h of t.candidates) { L.push(`  Seat by title: ${h.seatLabel || 'none'}`); holder(h); } }
  if (t.refusedHosts.length) { L.push('', 'Pages refused at the last build, by host (add a press or event host to people.json to use it):'); for (const r of t.refusedHosts) L.push(`  ${r.host}  ${r.count}  ${reasonWords(r.reason)}`); }
  return L.join('\n');
}
