// The people directory (docs/people-directory.md): one document per bank, people/<bank>.json in the private data folder, listing for each
// seat that matters the people the tool has ALREADY seen in that seat, with the page that says so. Phase 1 builds it only from what the tool
// holds: the person findings in the briefs of the accounts at the bank (research/<account>.json, the bank.people question) and the person
// facts in the bank's disclosure sweep (sweeps/<bank>.json). Code only: no model is called, no page is requested, and no model-facing
// action loads people/ (src/uow.mjs, test/people-handoff.test.mjs).
//
// What a record holds (docs/listening-sources.md B.6.5 item 2): the person key, the name, the title as the best source writes it, the seat,
// and its sources (page, quote, dates). No biography, history, education, social link, address, number, photo or notes. A source that is
// on LinkedIn, a social site or a people-data broker (models.json research.fetchBlockedDomains) is refused, whatever a stored finding says,
// and a quote or title that carries an email address or a phone number is stored without it.
//
// The person key is the guard's own hash (src/guard.mjs personHashes) of the name at the bank's key, so a deletion request and the
// suppression list meet the directory with the same hash, and the same name at another bank is another key.
// The state of a person (candidate, sourced, corroborated, on an account, stale) is computed on read (personState), never stored.
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { readJson, writeJson, listFiles, audit, safeId } from './store.mjs';
import { REPO } from './paths.mjs';
import { norm, nameTokens, personHashes } from './guard.mjs';
import { hostBlocked, canonUrl } from './model.mjs';
import { ciksInUrl, canonBank, mentionsSuppressed, hasPhone, bankHost, sweepRel } from './sweep.mjs';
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
const EMAIL = /[^\s@<>()]+@[^\s@<>()]+\.[A-Za-z]{2,}/;

export const KINDS = Object.freeze(['own_site', 'filing', 'regulator', 'press', 'event']);
export const STATES = Object.freeze(['candidate', 'sourced', 'corroborated']);
export const STATE_LABELS = Object.freeze({ candidate: 'Candidate', sourced: 'Sourced', corroborated: 'Corroborated', 'on an account': 'On an account', stale: 'Stale' });
export const LINKEDIN_LABEL = 'Search LinkedIn (opens in your browser; nothing comes back to this tool)';
// Hosts that are never a source, whatever models.json says (a floor under models.json research.fetchBlockedDomains).
const FLOOR_BLOCKED = Object.freeze(['linkedin.com', 'lnkd.in', 'licdn.com']);
const SWEEP_PERSON_TOPIC = 'person';

// ---- Where it lives ----------------------------------------------------------------------------------------------------------------
// One file per bank, named as the sweep names its own: fdic:<CERT> becomes people/fdic-<CERT>.json.
export function peopleRel(institutionKey) {
  const m = /^fdic:(\d{1,10})$/.exec(String(institutionKey ?? '').trim());
  if (!m) throw new Error(`"${institutionKey}" is not a bank key. Keys look like fdic:<CERT>.`);
  return `people/${safeId(`fdic-${m[1]}`)}.json`;
}
export const peoplePath = (dir, institutionKey) => join(dir, peopleRel(institutionKey));

// The person key: the guard's hash of the name at this bank's key (src/guard.mjs personHashes). Never the lookup input.
export const personKey = (name, institutionKey) => personHashes(name, [institutionKey])[0] ?? null;
const KEY_FORM = /^sha256:[0-9a-f]{64}$/;

// What each action loads. LOADS.peopleBuild holds what no other store's own test reserves (the accounts, the suppression list, the bank
// list, the confirmed filers, the aliases, the directory); the briefs and the bank's sweep are added here, narrowed to one bank where the
// stores allow it. Which accounts are at a bank is known only from the accounts themselves, so without `accountIds` accounts/ and
// research/ are loaded whole; with them (accountsAt, from a first read of accounts/) each is one document. The bank list
// (sources/fdic/institutions.json), the confirmed filers and the aliases are one document each for every bank: they cannot be narrowed.
export function peopleLoads(kind, institutionKey, accountIds = null) {
  const rel = peopleRel(institutionKey);
  if (kind === 'show') return [rel];
  if (kind !== 'build') throw new Error(`Unknown people action "${kind}".`);
  const rest = LOADS.peopleBuild.filter((p) => p !== 'people/' && p !== 'accounts/');
  const ids = Array.isArray(accountIds) ? accountIds.map(safeId) : null;
  return [...(ids ? ids.map((id) => `accounts/${id}.json`) : ['accounts/']), ...rest, ...(ids ? ids.map((id) => `research/${id}.json`) : ['research/']), sweepRel(institutionKey), rel];
}

// ---- The rules (people.json), checked where they are used ----------------------------------------------------------------------------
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
        if (!Array.isArray(s.hosts) || s.hosts.some((h) => !/^(?=.{3,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(String(h)) || h === 'sec.gov')) e.push('sourceKinds.regulator.hosts must be a list of host names (sec.gov is a filing, never a regulator page)');
      } else if (s.hosts !== undefined) e.push(`sourceKinds.${name} has hosts, but only regulator does`);
    }
    for (const strong of ['own_site', 'filing']) for (const weak of ['press', 'event']) {
      if (Number.isInteger(k[strong]?.rank) && Number.isInteger(k[weak]?.rank) && k[strong].rank >= k[weak].rank) e.push(`sourceKinds.${strong} must outrank ${weak} (a lower rank is more trusted)`);
    }
  }
  const m = r.seatMatch;
  if (!isObj(m)) e.push('seatMatch is required');
  else for (const f of ['notAfter', 'unplaceIf']) if (!Array.isArray(m[f]) || m[f].some((w) => !/^[a-z]+$/.test(String(w)))) e.push(`seatMatch.${f} must be a list of lower-case words`);
  return e;
}
export function loadPeopleRules(root = REPO) {
  let r;
  try { r = JSON.parse(readFileSync(join(root, 'people.json'), 'utf8')); } catch (err) { throw new Error(`people.json could not be read: ${err.message}`); }
  const errs = validatePeopleRules(r);
  if (errs.length) throw new Error(`people.json has errors:\n  ${errs.join('\n  ')}`);
  return r;
}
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

// ---- Hosts and sources -------------------------------------------------------------------------------------------------------------
const hostOf = (url) => { try { return new URL(String(url).trim()).hostname.toLowerCase().replace(/\.$/, '').replace(/^www\./, ''); } catch { return ''; } };
const hostIn = (h, d) => !!h && !!d && (h === d || h.endsWith(`.${d}`));
const isWeb = (u) => { try { return ['http:', 'https:'].includes(new URL(String(u).trim()).protocol); } catch { return false; } };
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const cikNum = (v) => { const d = String(v ?? '').replace(/\D/g, '').replace(/^0+/, ''); return d || ''; };
// A blocked domain written out in a text (a profile address in a quote), as a whole domain: "alex.com" is not "x.com".
const namesBlocked = (text, blocked) => blocked.some((d) => new RegExp(`(?<![a-z0-9-])${esc(d)}(?![a-z0-9-])`, 'i').test(text));

const rankOf = (pr, kind) => pr.sourceKinds[kind]?.rank ?? 99;
const byTrust = (pr) => (a, b) => (rankOf(pr, a.kind) - rankOf(pr, b.kind)) || String(b.pageDate).localeCompare(String(a.pageDate)) || String(b.retrievedAt).localeCompare(String(a.retrievedAt)) || String(a.url).localeCompare(String(b.url));

// The host's kind. `event` is the hint of a page that came from the forum event list; it never outranks the bank's own site or a filing.
function classify(url, host, c, hint) {
  if (c.bankHosts.some((d) => hostIn(host, d))) return 'own_site';
  if (hostIn(host, 'sec.gov')) { const ciks = ciksInUrl(url); return ciks.length && ciks.every((x) => c.ciks.has(x)) ? 'filing' : 'press'; }
  if (hint === 'event') return 'event';
  if (c.regulatorHosts.some((d) => hostIn(host, d))) return 'regulator';
  return 'press';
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

// One source, cleaned and judged, or null (and `why` says which rule refused it). `raw` has url, name, title, quote, pageDate, retrievedAt,
// quoteChecked, from, ref and, for a page from the forum event list, hint: 'event'.
function cleanSource(raw, c, why) {
  const url = str(raw?.url).slice(0, 2000);
  if (!isWeb(url)) return why('notWeb');
  if (hostBlocked(url, c.blocked)) return why('blocked');
  const name = str(raw.name).slice(0, 120);
  if (nameTokens(name).length < 2) return why('noName');
  const rawTitle = str(raw.title).slice(0, 120), rawQuote = str(raw.quote);
  if (namesBlocked(`${name} ${rawTitle} ${rawQuote}`, c.blocked)) return why('blocked');
  if (raw.quoteChecked !== true) return why('unchecked');
  if (c.sup.length && mentionsSuppressed(c.sup, [name, rawTitle, rawQuote].filter(Boolean), c.inst, [url])) return why('suppressed');
  const host = hostOf(url);
  const pageDate = /^\d{4}(-\d{2}(-\d{2})?)?$/.test(str(raw.pageDate)) ? str(raw.pageDate) : '';
  return {
    url, host, kind: classify(url, host, c, raw.hint), name,
    title: EMAIL.test(rawTitle) || hasPhone(rawTitle) ? '' : rawTitle,
    quote: EMAIL.test(rawQuote) || hasPhone(rawQuote) ? '' : trimQuote(rawQuote, name, c.maxWords),
    pageDate, retrievedAt: day(raw.retrievedAt) || c.today, quoteChecked: true, from: raw.from === 'sweep' ? 'sweep' : 'brief', ref: str(raw.ref).slice(0, 120),
  };
}

// ---- Seats -------------------------------------------------------------------------------------------------------------------------
// The seat a title belongs to, or null. A keyword is a whole word or phrase, case ignored; the keyword with the most words wins (then the
// longest, then the seat that comes first); a keyword right after one of seatMatch.notAfter does not count; a title with a word of
// seatMatch.unplaceIf is placed nowhere.
export function placeSeat(title, seats, rules) {
  const pr = peopleRulesOf(rules);
  const words = norm(title).split(' ').filter(Boolean);
  if (!words.length || words.some((w) => pr.seatMatch.unplaceIf.includes(w))) return null;
  let best = null;
  seats.forEach((seat, order) => {
    for (const kw of seat.titleKeywords ?? []) {
      const k = norm(kw).split(' ').filter(Boolean);
      if (!k.length) continue;
      for (let i = 0; i + k.length <= words.length; i++) {
        if (!k.every((w, j) => words[i + j] === w) || (i > 0 && pr.seatMatch.notAfter.includes(words[i - 1]))) continue;
        const cand = { id: seat.id, n: k.length, len: k.join(' ').length, order };
        if (!best || cand.n > best.n || (cand.n === best.n && (cand.len > best.len || (cand.len === best.len && cand.order < best.order)))) best = cand;
      }
    }
  });
  return best?.id ?? null;
}

// ---- A person, derived from sources ------------------------------------------------------------------------------------------------
// The name and the title are the best source's (most trusted kind, then the newest page); the seat is placed from the title; the dates come
// from the sources. Used by the build and by a deletion request, after it drops a source.
export function refreshPerson(person, { rules, seats = null }) {
  const pr = peopleRulesOf(rules);
  const sorted = [...person.sources].sort(byTrust(pr)).slice(0, MAX_SOURCES);
  const best = sorted[0];
  const title = sorted.find((s) => s.title)?.title ?? '';
  const seen = sorted.map((s) => s.retrievedAt).filter(Boolean).sort();
  return {
    key: person.key, name: best?.name ?? person.name, title, seat: placeSeat(title, seats ?? seatsOf(rules), rules),
    sources: sorted,
    firstSeen: [person.firstSeen, seen[0]].filter(Boolean).sort()[0] ?? '', lastSeen: seen.at(-1) ?? person.lastSeen ?? '',
    accountId: person.accountId ?? null,
  };
}

// ---- State, computed on read -------------------------------------------------------------------------------------------------------
// candidate: no page of the bank's own site and no confirmed filing yet (press, a regulator's page or an event page only).
// sourced: one page of the bank's own site, or one confirmed filing. corroborated: two pages on different hosts, at least one of them
// of the bank's own site or a confirmed filing. onAccount: an account at this bank has this person. stale: not seen again within
// refreshDays. `badges` lists every one that applies, the evidence first; `badge` is the one to show alone (stale, then on an account).
export function personState(person, { today = ymd(new Date()), rules } = {}) {
  const pr = peopleRulesOf(rules);
  const sources = Array.isArray(person?.sources) ? person.sources : [];
  const strong = sources.some((s) => s.kind === 'own_site' || s.kind === 'filing');
  const hosts = new Set(sources.map((s) => s.host));
  const state = strong && hosts.size >= 2 ? 'corroborated' : strong ? 'sourced' : 'candidate';
  const last = day(person?.lastSeen);
  const stale = !last || dayNum(today) - dayNum(last) > pr.refreshDays;
  const onAccount = !!person?.accountId;
  const badges = [state, ...(onAccount ? ['on an account'] : []), ...(stale ? ['stale'] : [])];
  return { state, onAccount, stale, badges, badge: stale ? 'stale' : onAccount ? 'on an account' : state };
}

// ---- The LinkedIn search link ------------------------------------------------------------------------------------------------------
// A link a principal opens in their own browser. This tool never requests it, never stores it and never records a click: it is built from
// the name and the bank's name when a page is shown, and only for a person with at least one public source.
export function linkedInSearchUrl(person, bankName, { blocked = FLOOR_BLOCKED } = {}) {
  const name = str(person?.name), bank = str(bankName);
  if (!name || !bank) return null;
  const public_ = (Array.isArray(person?.sources) ? person.sources : []).some((s) => isWeb(s?.url) && !hostBlocked(s.url, blocked));
  if (!public_) return null;
  return `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(`${name} ${bank}`)}`;
}

// ---- Reading -----------------------------------------------------------------------------------------------------------------------
// The stored document, with any source on a blocked host removed (and a person left with none), however it got there.
export function readPeople({ dir, institutionKey, rules }) {
  const doc = readJson(peoplePath(dir, institutionKey), null);
  return doc ? cleanDoc(doc, rules) : null;
}
export function cleanDoc(doc, rules) {
  if (!isObj(doc) || !Array.isArray(doc.people)) return null;
  const blocked = blockedOf(rules);
  const people = doc.people.filter(isObj).map((p) => ({ ...p, sources: (Array.isArray(p.sources) ? p.sources : []).filter((s) => isObj(s) && isWeb(s.url) && !hostBlocked(s.url, blocked) && !namesBlocked(`${s.quote ?? ''} ${s.title ?? ''}`, blocked)) })).filter((p) => p.sources.length);
  return { ...doc, people, rejected: Array.isArray(doc.rejected) ? doc.rejected : [] };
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
// suppression list or on the rejected list is never written; a source on a blocked host is never kept.
export function buildPeople({ dir, institutionKey, rules, now = new Date(), accountIds = null }) {
  const rel = peopleRel(institutionKey);
  const pr = peopleRulesOf(rules);
  const R = { ...rules, people: pr };   // the rules checked once, for the calls below
  const seats = seatsOf(rules);
  const blocked = blockedOf(rules);
  const today = ymd(now);
  const accounts = accountsAt(dir, institutionKey, accountIds);
  const sup = (readJson(join(dir, 'suppression.json'), { entries: [] }).entries ?? []).filter((e) => e?.type === 'person');
  const cert = institutionKey.slice(5);
  const instList = readJson(join(dir, 'sources', 'fdic', 'institutions.json'), {});
  const inst = instList?.[cert] ?? instList?.[String(Number(cert))] ?? null;
  const sweep = (() => { const d = readJson(join(dir, sweepRel(institutionKey)), null); return isObj(d) && d.key === institutionKey && d.status === 'ok' && Array.isArray(d.facts) ? d : null; })();
  const prior = (() => { const d = readJson(join(dir, rel), null); return isObj(d) && Array.isArray(d.people) ? d : null; })();
  if (!accounts.length && !sweep && !prior) throw new Error(`Nothing to build ${institutionKey} from: no account at this bank, no disclosure sweep of it and no directory yet.`);
  const aliases = readJson(join(dir, 'candidates', 'aliases.json'), {})?.[institutionKey];
  const bankName = str(inst?.NAME) || str(accounts[0]?.name) || str(sweep?.name) || str(prior?.bankName) || institutionKey;
  const names = [...new Set([bankName, ...accounts.flatMap((a) => [a.name, ...(a.aliases ?? [])]), sweep?.name, ...(Array.isArray(aliases) ? aliases : [])].map(str).filter(Boolean))];
  // The names a suppression entry may be hashed at, as a deletion request hashes them (src/forget.mjs): each name, its legal suffixes stripped, and the key.
  const instNames = [...new Set([...names, ...names.map(canonBank), institutionKey].filter(Boolean))];
  const filerMap = readJson(join(dir, 'sources', 'edgar', 'filers.json'), {});
  const ciks = new Set(Object.entries(filerMap?.[institutionKey]?.ciks ?? {}).filter(([, d]) => d?.status === 'confirmed').map(([c]) => cikNum(c)).filter(Boolean));
  const personal = new Set((rules?.config?.personalDomains ?? []).map((d) => String(d).toLowerCase()));
  const sweepOwn = (sweep?.facts ?? []).filter((f) => f?.sourceMatch === 'own_site').map((f) => hostOf(f.sourceUrl) || String(f.host ?? '')).filter(Boolean);
  const bankHosts = [...new Set([bankHost(inst?.WEBADDR), ...accounts.flatMap((a) => (a.domains ?? []).map((d) => String(d?.domain ?? '').toLowerCase())), ...sweepOwn].filter((h) => h && !personal.has(h)))];
  const regulatorHosts = pr.sourceKinds.regulator.hosts ?? [];
  const c = { blocked, sup, inst: instNames, bankHosts, ciks, regulatorHosts, maxWords: pr.maxQuoteWords, today };
  const dropped = { blocked: 0, suppressed: 0, rejected: 0, unusable: 0 };
  const why = (reason) => { if (reason === 'blocked') dropped.blocked++; else if (reason === 'suppressed') dropped.suppressed++; else dropped.unusable++; return null; };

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
        // A person who the quote says works for another firm is not this bank's.
        const aff = str(e.affiliation);
        if (aff && !instNames.some((n) => { const x = norm(n), y = norm(aff); return x.length >= 3 && (y.includes(x) || x.includes(y)); })) continue;
        found.push({ url: f.source_url, name: e.name, title: e.role, quote: f.quote, pageDate: f.published, retrievedAt: rec.date, quoteChecked: true, from: 'brief', ref: `${a.id}:${f.id}`, hint: forum ? 'event' : undefined });
      }
    }
  }
  for (const f of sweep?.facts ?? []) {
    if (!isObj(f) || f.topic !== SWEEP_PERSON_TOPIC || !str(f.personName) || f.quoteCheck !== 'verified' || f.primary !== true) continue;
    found.push({ url: f.sourceUrl, name: f.personName, title: f.personTitle, quote: f.quote, pageDate: f.sourceDate, retrievedAt: sweep.date, quoteChecked: true, from: 'sweep', ref: `${sweep.key}:${f.id}` });
  }

  const rejected = new Set((prior?.rejected ?? []).filter((h) => KEY_FORM.test(String(h))));
  const groups = new Map();
  for (const raw of found) {
    const s = cleanSource(raw, c, why);
    if (!s) continue;
    const key = personKey(s.name, institutionKey);
    if (!key) { dropped.unusable++; continue; }
    if (rejected.has(key)) { dropped.rejected++; continue; }
    const g = groups.get(key) ?? new Map();
    const at = canonUrl(s.url);
    const have = g.get(at);
    if (!have || String(s.retrievedAt) >= String(have.retrievedAt)) g.set(at, s);   // one source per page, the newest reading of it
    groups.set(key, g);
  }
  const accountOf = new Map();
  for (const a of accounts) { const k = personKey(a.person?.name, institutionKey); if (k && !accountOf.has(k)) accountOf.set(k, a.id); }
  const before = new Map((prior?.people ?? []).filter(isObj).map((p) => [p.key, p]));
  const people = [...groups.entries()].map(([key, g]) => refreshPerson({ key, name: '', firstSeen: before.get(key)?.firstSeen ?? '', sources: [...g.values()], accountId: accountOf.get(key) ?? null }, { rules: R, seats }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
  const doc = { institutionKey, bankName, builtAt: now.toISOString(), people, rejected: [...rejected].sort() };
  writeJson(join(dir, rel), doc);
  const added = people.filter((p) => !before.has(p.key)).length;
  audit(dir, { type: 'people_built', institutionKey, people: people.length, added, droppedBlocked: dropped.blocked, droppedSuppressed: dropped.suppressed });
  return { doc, summary: { institutionKey, bankName, people: people.length, added, onAccount: people.filter((p) => p.accountId).length, dropped } };
}

// A principal says a person is wrong: the record goes, and the hash goes on the rejected list so no later build proposes them again.
export function rejectPerson({ dir, institutionKey, key, by }) {
  const who = need(by, 'A name for who rejected the person (--by)');
  const k = need(key, 'The person key (--person)');
  if (!KEY_FORM.test(k)) throw new Error('That is not a person key. Copy it from `outbound people show`.');
  const p = peoplePath(dir, institutionKey);
  const doc = readJson(p, null);
  if (!isObj(doc) || !Array.isArray(doc.people)) throw new Error(`There is no directory for ${institutionKey} yet. Build it first (outbound people build --bank ${institutionKey}).`);
  const rejected = Array.isArray(doc.rejected) ? doc.rejected : [];
  if (!doc.people.some((x) => x?.key === k)) throw new Error(rejected.includes(k) ? 'That person is already rejected.' : `No person with that key is in the directory for ${institutionKey}.`);
  writeJson(p, { ...doc, people: doc.people.filter((x) => x?.key !== k), rejected: [...new Set([...rejected, k])].sort() });
  audit(dir, { type: 'people_rejected', institutionKey, by: who });
  return { institutionKey, rejected: rejected.length + 1 };
}

// ---- The seat table ----------------------------------------------------------------------------------------------------------------
const strength = (s) => STATES.length - STATES.indexOf(s);
function holderRow(p, { pr, today, bankName, blocked }) {
  const st = personState(p, { today, rules: pr });
  const sources = [...p.sources].sort(byTrust(pr)).map((s) => ({ url: s.url, host: s.host, kind: s.kind, kindLabel: pr.sourceKinds[s.kind]?.label ?? s.kind, pageDate: s.pageDate ?? '', retrievedAt: s.retrievedAt ?? '', quote: s.quote ?? '', from: s.from, ref: s.ref }));
  return {
    key: p.key, name: p.name, title: p.title ?? '', ...st, sourceCount: sources.length, kinds: [...new Set(sources.map((s) => s.kind))],
    sources, firstSeen: p.firstSeen ?? '', lastSeen: p.lastSeen ?? '', accountId: p.accountId ?? null, linkedInUrl: linkedInSearchUrl(p, bankName, { blocked }),
  };
}
// One row per seat of contacts.json (its holders, or nobody found yet), then the unplaced people. Pure: the web page uses it on the document it
// loaded.
export function seatTableFrom({ doc, rules, today = ymd(new Date()), institutionKey = null }) {
  const pr = peopleRulesOf(rules);
  const seats = seatsOf(rules);
  const clean = doc ? cleanDoc(doc, rules) : null;
  const bankName = str(clean?.bankName);
  const blocked = blockedOf(rules);
  const rows = (clean?.people ?? []).map((p) => holderRow(p, { pr, today, bankName, blocked }))
    .sort((a, b) => (strength(b.state) - strength(a.state)) || String(b.lastSeen).localeCompare(String(a.lastSeen)) || a.name.localeCompare(b.name));
  const known = new Set(seats.map((s) => s.id));
  const seatOf = (key) => clean.people.find((p) => p.key === key)?.seat;
  return {
    institutionKey: clean?.institutionKey ?? institutionKey, bankName, built: !!clean, builtAt: clean?.builtAt ?? null, today,
    seats: seats.map((s) => { const holders = rows.filter((r) => seatOf(r.key) === s.id); return { id: s.id, label: s.label ?? s.id, holders, nobody: !holders.length }; }),
    unplaced: rows.filter((r) => !known.has(seatOf(r.key))),
  };
}
export function seatTable({ dir, institutionKey, rules, today = ymd(new Date()) }) {
  return seatTableFrom({ doc: readJson(peoplePath(dir, institutionKey), null), rules, today, institutionKey });
}

// The seat table in plain text, for the command line. A quote only with `quotes`.
export function renderPeople(t, { quotes = false } = {}) {
  const L = [`People at ${t.bankName || t.institutionKey} (${t.institutionKey})${t.built ? `, built ${String(t.builtAt).slice(0, 10)}` : ''}.`,
    'Internal: for the firm\'s principals only. Names, titles and the pages that say so; never sent to anyone and never given to a model.'];
  if (!t.built) L.push(`No directory yet. Build it: outbound people build --bank ${t.institutionKey}`);
  const holder = (h) => {
    L.push(`  ${h.name}, ${h.title || 'no title given'}  [${h.badges.join(', ')}]  last seen ${h.lastSeen || 'unknown'}  key ${h.key}`);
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
  return L.join('\n');
}
