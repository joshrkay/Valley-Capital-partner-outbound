// A deletion request (PRD E7-S3). A principal, with --by and a reason, removes a person from every record in the data folder that can
// hold them, keeps a suppression entry as hashes (never the name or the address) so they are never contacted or named again, and logs
// the removal with counts only. Every store that can hold a person, and how it is handled:
//
//   accounts/       the person's fields, sources, verification and role are cleared on every account that holds them (the same address,
//                   or the same name at the same institution); their name leaves people lists; other text is redacted. The account keeps
//                   the institution's own data and a `forgotten` record (who, when, the reason redacted).
//   research/       person findings about them, and the findings their fields were sourced from, are removed with their pages; ids
//                   that pointed at them are dropped; other text is redacted. briefs/ is rebuilt from the scrubbed research.
//   facts/          the same findings are removed; other text is redacted.
//   drafts/         a draft that names them is emptied to a record of its step, channel, dates and approval, and cannot be approved.
//   calls/          notes, call briefs, proposals and follow-ups are redacted; they leave every people list.
//   pilot/          truth sheets are redacted; review verdicts on removed findings are dropped.
//   contacts/       they leave the known list (contacts/known.json); vendor reports hold refs only, and are redacted all the same.
//   network/        the firm's network can hold them if the firm knows them: their entry (their name at their institution, or their address
//                   or phone anywhere) is removed, with every route and choice that used it (src/routes.mjs dropNetworkEntries).
//   routes/         a routes file that names them (a target, the direct route's person or candidates, a reasoning line, a checklist) is
//                   rebuilt from the scrubbed research and network (src/routes.mjs buildRoutes); a choice whose route named them goes.
//   sweeps/         the disclosure sweep's documents (src/sweep.mjs): in the sweep of their own institution (the account's institution key,
//                   or a bank the account's names match), a person fact naming them, and any fact whose statement, quote or source link
//                   mentions them, are removed; other facts are redacted; the verdicts and counts are recomputed from what is left. In another
//                   institution's sweep only their address and phone are looked for.
//   contactbook/    the seat and every item stamped with their key (a hash of the name at the institution) are dropped from EVERY book at
//                   their bank, whether or not they are still the account's person; a book whose account holds them also loses what has
//                   no stamp; what remains is redacted as in the calls. A book keeps its id counter and the dates of removals (src/contactbook.mjs).
//   people/         the people directory (src/people.mjs). At their own bank (the account's, and a bank the account's institution matches) the record
//                   with their key, its sources and their key on the rejected list go; a source whose name, title or address mentions
//                   them goes whole (nothing is half redacted: a record whose name is theirs in any form goes, and so does one left with no
//                   source). At every other bank only contact details are looked for, no record is removed and no rejected list is touched; a
//                   record there with the same name key is reported for a principal to look at (peopleReview), because it may be them. A
//                   directory file that cannot be read is replaced by an empty one marked damaged (peopleDamaged). It never waits on people.json.
//   deals/          a deal's property name or street (typed text) that names them is blanked (src/deals.mjs). Saved runs hold no deal text.
//   touches.jsonl   a value that mentions them becomes "[removed]". The event itself (type, account, institution, date) stays: a reply or
//                   an opt-out must keep stopping the sequence. outcomes.jsonl the same (it holds no names by design).
//   suppression.json  plain entries for their address or name become hashes; hashed entries for the address and for the name at this
//                   institution are added.
//   audit.jsonl     never rewritten: it holds ids, codes and counts. One line records the removal: the account, who, when, counts.
//
// How a mention is found. Their address, phone and street address identify them anywhere. Their full name identifies them in the records
// of their own institution (any account there). A first or last name alone is redacted only in their own account's file, drafts and call
// records, where it can only mean them. A name in another institution's records may be someone else, and is left alone.
import { join } from 'node:path';
import { readJson, writeJson, readText, writeText, listFiles, audit, safeId, redactJsonl, REDACTED } from './store.mjs';
import { norm, normName, nameTokens, emailHashes, nameHashes, personHashes, nameHashesStored, personHashesStored, namePattern, storedForms, sameName, foldText, suppressedEmail, suppressedPerson } from './guard.mjs';
import { renderBrief } from './research.mjs';
import { instKey } from './vendors.mjs';
import { LOADS, withUnitOfWork, snapshotFromDir, applyPlanToDir } from './uow.mjs';
import { buildRoutes, dropNetworkEntries, renderRoutes, writeRoutes, validateRoutesRules } from './routes.mjs';
import { networkPath } from './network.mjs';
import { forgetFromBook } from './contactbook.mjs';
import { roleWordsOf } from './contactcheck.mjs';
import { loadRules } from './rules.mjs';
import { computeVerdicts, sweepConfig, factCounts, mentionsSuppressed, canonBank } from './sweep.mjs';
import { writeDeal } from './deals.mjs';
import { loadPeopleRules, defaultPeopleRules, refreshPerson, personKeys, personKey, sameKeys } from './people.mjs';

const need = (v, what) => { const s = String(v ?? '').trim(); if (!s || s === 'true') throw new Error(`${what} is required.`); return s; };
const str = (v) => (typeof v === 'string' ? v.trim() : '');
const lower = (v) => str(v).toLowerCase();
const ymd = (d) => new Date(d).toISOString().slice(0, 10);
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export { canonBank };
const EMPTY_PERSON = Object.freeze({ name: '', title: '', email: '', phone: '', phoneType: '', timezone: '', mailingAddress: '' });

// ---- Finding a person in text ---------------------------------------------------------------------------------------------------
// Levels: 'contact' (address, phone, street address), 'strong' (those and the full name, as written, reversed, or as a page slug), and
// 'weak' (those and a first or last name alone, capitalized, unless the word is part of the institution's own name).
export function personMatcher({ name = '', email = '', phone = '', mailingAddress = '' }, { institutionNames = [], alsoNames = [], roleWords = new Set() } = {}) {
  // Every spelling of the person that is known: the one typed, and the stored name of each record that `sameName` says is the same person
  // ("Jose Garcia" typed, "José García" on the account). No new fuzzy patterns: each spelling gets the patterns the typed one gets.
  const spellings = [name, ...alsoNames].filter((n, i, all) => typeof n === 'string' && n.trim() && all.findIndex((x) => x === n) === i);
  const instToks = new Set(institutionNames.flatMap((n) => norm(n).split(' ')).filter(Boolean));
  const contact = [];
  if (lower(email)) contact.push(`(?<![A-Za-z0-9._%+-])${esc(lower(email))}(?![A-Za-z0-9-])`);
  const digits = String(phone ?? '').replace(/\D/g, '');
  if (digits.length >= 7) contact.push(`(?<!\\d)${digits.split('').join('[\\s().+-]{0,3}')}(?!\\d)`);
  const addr = String(mailingAddress ?? '').trim().replace(/\s+/g, ' ');
  if (addr.length >= 8) contact.push(addr.split(' ').map(esc).join('\\s+'));
  const names = [];
  const single = [];
  const allToks = new Set();
  const pairs = [];   // [X, Y]: the initial of X with Y, for the page-address rule
  const gap = '(?:[\\W_]{1,3}[a-z]\\.?)?[\\W_]{0,3}';   // a space, a hyphen, an underscore, nothing ("jordansample"), or a middle initial
  for (const nm of spellings) {
    const toks = nameTokens(nm);
    toks.forEach((t) => allToks.add(t));
    const fancy = /[^\x00-\x7f]/.test(String(nm));   // only a name with accents or another script gets the accent-tolerant patterns; an ASCII name is matched exactly as before
    const P = (t, mode = 'lower') => (fancy ? namePattern(t, mode) : esc(mode === 'lower' ? t : mode === 'cap' ? t[0].toUpperCase() + t.slice(1) : t.toUpperCase()));
    // The name as it is stored, and, for a name in two scripts ("Jordan Sample (李明)"), its Latin words alone: both are searched for.
    for (const l of storedForms(nm)) {
      if (l.length >= 2) {
        names.push(`(?<![a-z0-9])${l.map((t) => P(t)).join(gap)}(?![a-z0-9])`);
        names.push(`(?<![a-z0-9])${P(l.at(-1))},?\\s+${l.slice(0, -1).map((t) => P(t)).join(gap)}(?![a-z0-9])`);   // "Sample, Jordan"
        // The pair of words for the page-address rule: the first word and the last word as typed, and `segmentHits` checks both orders. A doubtful
        // spelling gets NO pair (no initial forms; the full-name patterns above are unchanged), because reading a title or a credential as a first name
        // would remove a colleague's page ("Jordan Sample, CCO" is not "C. Sample").
        //   no comma, or nothing left after it once known credentials are dropped ("Jordan Sample, PhD"): the written order;
        //   one word before the comma and some after ("Sample, Jordan A."): the first word after it and the word before it, unless that word is a
        //     title or credential word;
        //   two or more words before the comma and a word after ("Jordan Sample, CCO", "Sample-Example, Jordan"): it can be read two ways, no pair.
        const comma = String(nm).indexOf(',');
        const left = comma >= 0 ? nameTokens(String(nm).slice(0, comma)) : [], right = comma >= 0 ? nameTokens(String(nm).slice(comma + 1)) : [];
        if (!right.length) pairs.push([l[0], l.at(-1)]);
        else if (left.length === 1 && !roleWords.has(right[0])) pairs.push([right[0], left[0]]);
      } else if (l.length === 1) names.push(`(?<![a-z0-9])${P(l[0])}(?![a-z0-9])`);
    }
    single.push(...toks.filter((t) => !instToks.has(t)).map((t) => `(?<![A-Za-z0-9])(?:${P(t, 'cap')}|${P(t, 'upper')})(?![A-Za-z0-9])`));
  }
  const mk = (srcs, flags) => srcs.map((x) => new RegExp(x, flags));
  const sets = {
    contact: mk(contact, 'gi'),
    strong: [...mk(contact, 'gi'), ...mk(names, 'gi')],
    weak: [...mk(contact, 'gi'), ...mk(names, 'gi'), ...mk(single, 'g')],
  };
  const tests = Object.fromEntries(Object.entries(sets).map(([k, rs]) => [k, rs.map((r) => new RegExp(r.source, r.flags.replace('g', '')))]));

  // A page address (an http:// or https:// token) names the person when one of its path segments spells the initial (or the first name) and the
  // last word of the name, in either order: as separate tokens ("j-sample", "sample_j", "j.sample", "jordan-sample"), or, with no separator
  // ("jsample", "samplej"), only when the segment sits directly under a people section ("/team/jsample") and is not a word of the institution's
  // own name. Only inside a page address, never in free text, never in a name or alias. The pair is the first and the last word as typed, so a
  // request typed surname-first ("Sample Jordan") relies on the natural spelling being on file too. Known limit: with a separator, an initial
  // and a surname that spell two words ("a-sample") are removed too, and a people section not in the list below is not recognised.
  const PEOPLE_SECTIONS = new Set(['team', 'teams', 'our-team', 'people', 'our-people', 'staff', 'leadership', 'leaders', 'executives', 'officers', 'directors', 'bios', 'bio', 'profile', 'profiles', 'authors', 'author', 'lenders', 'bankers', 'advisors', 'experts', 'employees']);
  const URL_RE = /https?:\/\/[^\s<>"'`)\]]+/gi;
  const TRAIL = /[.,;:!?)\]}'"]+$/;
  const decode = (x) => { try { return decodeURIComponent(x); } catch { return x; } };
  const stemOf = (seg) => foldText(decode(seg)).replace(/\.(?:html?|php|aspx?|jsp|shtml|xhtml|cfm|pdf)$/, '');
  const segmentHits = (seg, parent = '') => {
    const parts = stemOf(seg).split(/[-_.+~]+/).filter(Boolean);
    const under = PEOPLE_SECTIONS.has(stemOf(parent));
    return pairs.some(([X, Y]) => [[...X][0], X].some((i) => (parts.length === 1
      ? !instToks.has(parts[0]) && (i === X || under) && (parts[0] === i + Y || parts[0] === Y + i)   // the first name with the surname: anywhere; the initial with it: only under a people section
      : parts.some((t, k) => (t === i && parts[k + 1] === Y) || (t === Y && parts[k + 1] === i)))));
  };
  // The segments of a page address as [segment, parent segment]; the address, the query and the fragment are left as they are.
  const segs = (u) => u.split('/').map((part, k) => { const mm = /^([^?#]*)(.*)$/.exec(part); return { k, seg: mm[1], rest: mm[2] }; });
  const redactUrl = (raw) => {
    const tail = TRAIL.exec(raw)?.[0] ?? '';
    const u = tail ? raw.slice(0, -tail.length) : raw;
    return segs(u).map(({ k, seg, rest }, i, all) => (k < 3 || !seg || !segmentHits(seg, all[i - 1]?.k >= 3 ? all[i - 1].seg : '') ? seg + rest : REDACTED + rest)).join('/') + tail;
  };
  const urlMentions = (text) => [...String(text).matchAll(URL_RE)].some((mm) => { const u = mm[0].replace(TRAIL, ''); const all = segs(u); return all.some(({ k, seg }, i) => k >= 3 && seg && segmentHits(seg, all[i - 1]?.k >= 3 ? all[i - 1].seg : '')); });
  const full = normName(name);
  return {
    redact: (text, level) => {
      let t = String(text);
      if (level !== 'contact' && pairs.length) t = t.replace(URL_RE, redactUrl);
      return sets[level].reduce((x, re) => x.replace(re, REDACTED), t);
    },
    mentions: (text, level) => tests[level].some((re) => re.test(String(text))) || (level !== 'contact' && pairs.length > 0 && urlMentions(text)),
    // A person record (a people list entry, a known-list row) is about them: their address, or their name (by level).
    isName(s, level) {
      if (level === 'contact' || !full) return false;
      if (spellings.some((n) => sameName(s, n))) return true;
      if (level !== 'weak') return false;
      const ts = nameTokens(s);
      return ts.length > 0 && ts.every((t) => allToks.has(t) && !instToks.has(t));
    },
    isEmail: (s) => !!lower(email) && lower(s) === lower(email),
  };
}

// Keys whose values are codes, ids, dates or a principal's name: never redacted.
const SKIP = /^(by|id|accountId|account|institutionKey|key|date|ts|status|type|kind|channel|sender|code|codes|verdict|method|field|step|source|ref|notesDigest)$|By$|At$|On$/;
const about = (o, m, level) => !!o && typeof o === 'object' && !Array.isArray(o) && ((typeof o.email === 'string' && m.isEmail(o.email)) || (typeof o.name === 'string' && m.isName(o.name, level)));

// Redacts every string in a JSON value, and drops any array element that is a record of the person (or that `drop` names).
function scrub(value, m, level, drop = () => false) {
  const walk = (x, key) => {
    if (typeof x === 'string') return key && SKIP.test(key) ? x : m.redact(x, level);
    if (Array.isArray(x)) return x.filter((e) => !about(e, m, level) && !drop(e)).map((e) => walk(e, key));
    if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, walk(v, k)]));
    return x;
  };
  return walk(value, null);
}
const mentionsDeep = (value, m, level) => {
  const walk = (x, key) => (typeof x === 'string' ? !(key && SKIP.test(key)) && m.mentions(x, level) : Array.isArray(x) ? x.some((e) => about(e, m, level) || walk(e, key)) : x && typeof x === 'object' ? Object.entries(x).some(([k, v]) => walk(v, k)) : false);
  return walk(value, null);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const subfolders = (dir, rel) => listFiles(join(dir, rel), '').filter((n) => /^[a-z0-9][a-z0-9_-]{0,63}$/.test(n));
const findingText = (f) => [f.claim, f.quote, f.source_title, f.source_url].map((x) => String(x ?? '')).join(' \n ');

// A log line: a top-level value that mentions them becomes "[removed]", whole. The keys the guard and the outcomes report rely on never
// change; the database refuses a redaction that touches them (supabase/migrations/20261114200000_log_redaction.sql).
export const PROTECTED_LOG_KEYS = Object.freeze(['type', 'accountId', 'institution', 'date', 'id', 'ref']);
const redactLine = (line, m, level) => (line && typeof line === 'object' && !Array.isArray(line)
  ? Object.fromEntries(Object.entries(line).map(([k, v]) => [k, PROTECTED_LOG_KEYS.includes(k) || !mentionsDeep({ [k]: v }, m, level) ? v : REDACTED]))
  : line);

// ---- The deletion -----------------------------------------------------------------------------------------------------------------
// `confirm` is the account's name, typed by the principal. `name` and `email` name a person who is no longer on the account; by default
// it is the account's own person.
// `rules` (loadRules()) rebuilds the routes; it is loaded here when not given.
export function forgetPerson({ dir, id, by, reason, confirm, name, email, rules, peopleRoot, now = new Date() }) {
  const who = need(by, 'A name for who made the request (--by)');
  const why = need(reason, 'A reason');
  safeId(id);
  const acct = readJson(join(dir, 'accounts', `${id}.json`), null);
  if (!acct) throw new Error(`No account "${id}".`);
  if (!str(confirm) || norm(confirm) !== norm(acct.name)) throw new Error(`To forget a person, type the account's name exactly as it is (${acct.name}) to confirm.`);
  // The routes are rebuilt with the committed rules (routes.json). They are checked before anything is written, so an error in the rule
  // file stops the deletion before it starts, never halfway.
  let ruleSet = rules ?? null;
  const routeRules = () => (ruleSet ??= loadRules());
  if (listFiles(join(dir, 'routes'), '.json').length) {
    const errs = validateRoutesRules(routeRules().routes);
    if (errs.length) throw new Error(`routes.json has errors, and the routes must be rebuilt without the person. Nothing was changed:\n  ${errs.join('\n  ')}`);
  }
  const cur = acct.person ?? {};
  const explicit = !!(str(name) || str(email));
  const isCurrent = !explicit || (!!str(name) && sameName(name, cur.name)) || (!!lower(email) && lower(email) === lower(cur.email));
  const target = {
    name: explicit ? str(name) || (isCurrent ? str(cur.name) : '') : str(cur.name),
    email: explicit ? lower(email) || (isCurrent ? lower(cur.email) : '') : lower(cur.email),
    phone: isCurrent ? str(cur.phone) : '',
    mailingAddress: isCurrent ? str(cur.mailingAddress) : '',
  };
  if (!target.name && !target.email) throw new Error(`${acct.name} has no named person to forget. To forget someone no longer on the account, give their name and address (--name, --email).`);

  const instNames = [acct.name, ...(acct.aliases ?? []), acct.institutionKey].filter(Boolean);
  const instSet = new Set(instNames.map(norm));
  // Every spelling of the person that is already on file (the account's person, a known contact, the network, a people record) is searched for
  // too, so a request typed "Jose Garcia" also finds "José García" in their own notes. Only a record `sameName` identifies as them counts.
  // Another spelling counts only when every word of it is already a word of the typed name (after the guard's folding: accents, order and a
  // comma do not matter). A second-script part, a middle name or any extra word makes it someone else ("Jordan Sample (王伟)" is not "Jordan Sample").
  const sameWords = (n, t) => { const have = new Set(nameTokens(t)); const ws = nameTokens(n); return ws.length > 0 && ws.every((w) => have.has(w)); };
  const alsoNames = (() => {
    const out = new Set();
    const take = (n) => { if (typeof n === 'string' && n.trim() && target.name && n.trim() !== target.name && sameName(n, target.name) && sameWords(n, target.name)) out.add(n.trim()); };
    const safe = (f) => { try { return f(); } catch { return null; } };
    const walk = (x, depth = 0) => { if (depth > 6 || !x || typeof x !== 'object') return; if (Array.isArray(x)) { x.forEach((e) => walk(e, depth + 1)); return; } take(x.name); (Array.isArray(x.aliases) ? x.aliases : []).forEach(take); Object.values(x).forEach((v) => walk(v, depth + 1)); };
    for (const f of listFiles(join(dir, 'accounts'), '.json')) take(safe(() => readJson(join(dir, 'accounts', f), null))?.person?.name);
    walk(safe(() => readJson(join(dir, 'contacts', 'known.json'), null)));
    walk(safe(() => readJson(networkPath(dir), null))?.people);
    for (const f of listFiles(join(dir, 'people'), '.json')) walk(safe(() => readJson(join(dir, 'people', f), null)));
    return [...out];
  })();
  const roles = (() => { try { const c = routeRules().contacts; return roleWordsOf(c?.knowledge, c?.seats); } catch { return new Set(); } })();
  const m = personMatcher(target, { institutionNames: instNames, alsoNames, roleWords: roles });
  const at = now.toISOString();
  const accounts = listFiles(join(dir, 'accounts'), '.json').map((f) => readJson(join(dir, 'accounts', f), null)).filter((a) => a && typeof a.id === 'string');
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const sameInst = (a) => a.id === id || (!!acct.institutionKey && a.institutionKey === acct.institutionKey) || [a.name, ...(a.aliases ?? [])].some((n) => instSet.has(norm(n)));
  const isPersonOf = (a) => { const p = a.person ?? {}; return (!!target.email && lower(p.email) === target.email) || (!!target.name && sameName(p.name, target.name) && sameInst(a)); };
  // Someone who is not the person on this account now is found in the contact books by their NAME (the stamps are hashes of it), so an
  // address alone cannot do it, whether or not a book exists: stop before anything is changed.
  if (!target.name && explicit && !isCurrent) throw new Error('To forget someone who is not the person on this account now, give their name as well (--name). The contact books are found by name, and an address alone would leave them. Nothing was changed.');
  // How hard to look in a store of one account: its own file, drafts and calls (weak); its institution (strong); elsewhere (contact).
  const level = (aid, own = false) => (aid === id && own ? 'weak' : !byId.has(aid) ? 'strong' : sameInst(byId.get(aid)) ? 'strong' : 'contact');
  const counts = { accounts: 0, research: 0, facts: 0, briefs: 0, drafts: 0, calls: 0, pilot: 0, touches: 0, outcomes: 0, suppression: 0, contacts: 0, routes: 0, network: 0 };
  const write = (store, path, before, after, text = false) => { if (text ? before === after : same(before, after)) return; text ? writeText(path, after) : writeJson(path, after); counts[store]++; };

  // Accounts, computed first: the briefs are rebuilt from them. Written last.
  const nextAccounts = new Map();
  for (const a of accounts) {
    let next = structuredClone(a);
    if (isPersonOf(a)) { next.person = { ...EMPTY_PERSON }; next.contact = { emailStatus: 'unverified', roleConfirmed: false, provenance: [], verification: null }; }
    next = scrub(next, m, level(a.id, true));
    if (a.id === id) next.forgotten = [...(a.forgotten ?? []), { at, by: who, reason: m.redact(why, 'weak').slice(0, 300) }];
    nextAccounts.set(a.id, next);
  }

  // Research, facts and briefs. The findings to remove: person findings that mention them, and the findings their fields came from.
  const removed = new Map();   // account id -> finding ids removed
  for (const f of listFiles(join(dir, 'research'), '.json')) {
    const aid = f.replace(/\.json$/, '');
    const rec = readJson(join(dir, 'research', f), null);
    if (!rec || typeof rec !== 'object') continue;
    const lv = level(aid);
    const owner = byId.get(aid);
    const sources = new Set((owner && isPersonOf(owner) ? owner.contact?.provenance ?? [] : []).filter((p) => p?.kind === 'brief_finding' && p.findingId).map((p) => `${p.findingId}|${p.url ?? ''}`));
    const findings = Array.isArray(rec.findings) ? rec.findings : [];
    const drop = new Set(findings.filter((x) => sources.has(`${x.id}|${x.source_url ?? ''}`) || (x.kind === 'person' && m.mentions(findingText(x), lv))).map((x) => x.id));
    removed.set(aid, drop);
    const kept = findings.filter((x) => !drop.has(x.id));
    const cited = new Set(kept.flatMap((x) => [x.source_url, ...(x.corroborated_by ?? [])]));
    const gone = new Set(findings.filter((x) => drop.has(x.id)).map((x) => x.source_url).filter((u) => u && !cited.has(u)));
    const ids = (v) => (Array.isArray(v) ? v.filter((i) => !drop.has(i)) : v);
    const pre = structuredClone({ ...rec, findings: kept });
    for (const k of ['personCheck', 'riskScreen', 'angle']) if (pre[k] && typeof pre[k] === 'object') pre[k].finding_ids = ids(pre[k].finding_ids);
    if (pre.angle && Array.isArray(pre.angle.finding_ids) && drop.size) pre.angle.supported = pre.angle.finding_ids.length > 0;
    if (Array.isArray(pre.contradictions)) pre.contradictions = pre.contradictions.map((c) => ({ ...c, finding_ids: ids(c.finding_ids) }));
    if (pre.run && typeof pre.run === 'object') {
      if (Array.isArray(pre.run.sourceList)) pre.run.sourceList = pre.run.sourceList.filter((s) => !gone.has(s?.url));
      if (Array.isArray(pre.run.fetches)) pre.run.fetches = pre.run.fetches.filter((u) => !gone.has(u));
    }
    const clean = scrub(pre, m, lv);
    write('research', join(dir, 'research', f), rec, clean);

    const factsPath = join(dir, 'facts', `${aid}.json`);
    const facts = readJson(factsPath, null);
    if (Array.isArray(facts)) write('facts', factsPath, facts, scrub(facts.filter((x) => !drop.has(String(x?.id ?? '').split(':').pop()) && !(x?.kind === 'person' && m.mentions(findingText({ ...x, source_url: x.url }), lv))), m, lv));

    const briefPath = join(dir, 'briefs', `${aid}.md`);
    const brief = readText(briefPath, null);
    if (brief !== null) {
      let next = m.redact(brief, lv);
      if (!same(rec, clean) && Array.isArray(clean.findings) && clean.run) {
        try { next = m.redact(renderBrief({ account: nextAccounts.get(aid) ?? { name: aid, person: {}, type: '' }, today: clean.date ?? '', result: clean, run: clean.run }), lv); } catch { /* an older record shape: the redacted brief stands */ }
      }
      write('briefs', briefPath, brief, next, true);
    }
  }
  // A brief with no research record.
  for (const f of listFiles(join(dir, 'briefs'), '.md')) {
    const aid = f.replace(/\.md$/, '');
    if (removed.has(aid)) continue;
    const p = join(dir, 'briefs', f); const t = readText(p, null);
    if (t !== null) write('briefs', p, t, m.redact(t, level(aid)), true);
  }

  // Drafts: a draft that names them is emptied. It kept the message to them; what stays is which step went out, and who approved it.
  for (const aid of subfolders(dir, 'drafts')) {
    const lv = level(aid, true);
    const base = join(dir, 'drafts', aid);
    const done = new Set();
    for (const f of listFiles(base, '.json')) {
      const rec = readJson(join(base, f), null);
      if (!rec || rec.status === 'forgotten') continue;
      const md = f.replace(/\.json$/, '.md');
      const mdText = readText(join(base, md), null);
      if (!mentionsDeep(rec, m, lv) && !(mdText !== null && m.mentions(mdText, lv))) continue;
      write('drafts', join(base, f), rec, { account: rec.account, channel: rec.channel, step: rec.step, sender: rec.sender, date: rec.date, status: 'forgotten', statusBefore: rec.status ?? null, claimsUsed: rec.claimsUsed ?? [], factsUsed: rec.factsUsed ?? [], createdAt: rec.createdAt ?? null, approvedBy: rec.approvedBy ?? null, approvedAt: rec.approvedAt ?? null, forgottenAt: at, forgottenBy: who });
      if (mdText !== null) write('drafts', join(base, md), mdText, tombstone(aid, rec.channel, rec.step, at), true);
      done.add(md);
    }
    for (const md of listFiles(base, '.md')) {
      if (done.has(md)) continue;
      const t = readText(join(base, md), null);
      if (t !== null && m.mentions(t, lv)) { const [, step, channel] = md.match(/^(\d+)-(.+)\.md$/) ?? []; write('drafts', join(base, md), t, tombstone(aid, channel ?? '', step ?? '', at), true); }
    }
  }

  // Calls: notes, briefs, proposals and follow-ups of every account.
  for (const aid of subfolders(dir, 'calls')) {
    const lv = level(aid, true);
    for (const rel of [join('calls', aid), join('calls', aid, 'proposals')]) {
      for (const f of listFiles(join(dir, rel), '.json')) { const p = join(dir, rel, f); const v = readJson(p, null); if (v !== null) write('calls', p, v, scrub(v, m, lv)); }
      for (const f of listFiles(join(dir, rel), '.md')) { const p = join(dir, rel, f); const t = readText(p, null); if (t !== null) write('calls', p, t, m.redact(t, lv), true); }
    }
  }

  // Conversations (src/conversations.mjs): a coaching card and its suggested reply greet the recipient by name. Same treatment as calls.
  let conversationsChanged = 0;
  for (const aid of subfolders(dir, 'conversations')) {
    const lv = level(aid, true);
    const rel = join('conversations', aid);
    const bump = (path, before, after, text) => { if (text ? before !== after : !same(before, after)) { text ? writeText(path, after) : writeJson(path, after); conversationsChanged++; } };
    for (const f of listFiles(join(dir, rel), '.json')) { const p = join(dir, rel, f); const v = readJson(p, null); if (v !== null) bump(p, v, scrub(v, m, lv), false); }
    for (const f of listFiles(join(dir, rel), '.md')) { const p = join(dir, rel, f); const t = readText(p, null); if (t !== null) bump(p, t, m.redact(t, lv), true); }
  }
  if (conversationsChanged) counts.conversations = conversationsChanged;

  // The Detective (src/detective.mjs): a record can hold a person's published contact and the page text quoted beside it. The files
  // are named by lead, not by account, so every one is read at the strong level.
  let detectiveChanged = 0;
  for (const f of listFiles(join(dir, 'detective'), '.json')) { const p = join(dir, 'detective', f); const v = readJson(p, null); if (v === null) continue; const after = scrub(v, m, 'strong'); if (!same(v, after)) { writeJson(p, after); detectiveChanged++; } }
  for (const f of listFiles(join(dir, 'detective'), '.md')) { const p = join(dir, 'detective', f); const t = readText(p, null); if (t === null) continue; const after = m.redact(t, 'strong'); if (after !== t) { writeText(p, after); detectiveChanged++; } }
  if (detectiveChanged) counts.detective = detectiveChanged;

  // The pilot: truth sheets and reviews. A verdict on a removed finding goes with it.
  for (const f of listFiles(join(dir, 'pilot'), '.json')) {
    const p = join(dir, 'pilot', f);
    const v = readJson(p, null);
    if (!v || typeof v !== 'object') continue;
    const aid = (f.match(/^(.+)\.(truth|review)\.json$/) ?? [])[1] ?? null;
    let next = structuredClone(v);
    if (aid && next.verdicts && typeof next.verdicts === 'object') for (const fid of removed.get(aid) ?? []) delete next.verdicts[fid];
    next = scrub(next, m, aid ? level(aid) : 'strong');
    write('pilot', p, v, next);
  }

  // The known list for vendor tests: their row goes (their address, or their name at this institution). Reports hold refs only.
  const knownPath = join(dir, 'contacts', 'known.json');
  const known = readJson(knownPath, null);
  if (known && typeof known === 'object') {
    const ours = new Set(instNames.map(instKey).filter(Boolean));
    const keep = (k) => !(k && typeof k === 'object' && ((!!target.email && lower(k.email) === target.email) || (!!target.name && sameName(k.name, target.name) && ours.has(instKey(k.institution)))));
    const list = Array.isArray(known) ? known : known.people;
    if (Array.isArray(list)) {
      const kept = scrub(list.filter(keep), m, 'contact');
      write('contacts', knownPath, known, Array.isArray(known) ? kept : { ...known, people: kept });
    }
  }
  for (const f of listFiles(join(dir, 'contacts', 'vendor-tests'), '.json')) { const p = join(dir, 'contacts', 'vendor-tests', f); const v = readJson(p, null); if (v !== null) write('contacts', p, v, scrub(v, m, 'strong')); }
  for (const f of listFiles(join(dir, 'contacts', 'vendor-tests'), '.md')) { const p = join(dir, 'contacts', 'vendor-tests', f); const t = readText(p, null); if (t !== null) write('contacts', p, t, m.redact(t, 'strong'), true); }

  // The disclosure sweep (src/sweep.mjs): internal documents that name the people who decide on credit at a bank, so they are scrubbed like
  // any other store. Strong at the account's own institution (its key, or its name or an alias), contact details only elsewhere. A fact
  // that names them (a person fact, or any fact whose statement, quote or source link mentions them) is removed with its id; the rest is
  // redacted; the verdicts, the basis and the counts are recomputed from the facts that remain. Counted per document changed, and the
  // count is reported only when it is not zero.
  let sweepsChanged = 0;
  const bankNames = new Set();   // the key and names the sweeps of their own bank use, so the next sweep's check meets the entry
  const bankAliases = readJson(join(dir, 'candidates', 'aliases.json'), {});
  const acctNames = [acct.name, ...(acct.aliases ?? [])].map(canonBank).filter(Boolean);
  // The same bank: its key, a candidate alias of the sweep's bank that is one of the account's names, or the same name once legal suffixes
  // ("N.A.", "Inc", "The") are stripped. "Bank" and "Bank & Trust" are different banks.
  const sameBank = (doc) => (!!acct.institutionKey && doc.key === acct.institutionKey)
    || [doc.name, ...(Array.isArray(bankAliases[doc.key]) ? bankAliases[doc.key] : [])].map(canonBank).some((n) => n && acctNames.includes(n));
  // Beyond the matcher's own forms (full name, "Sample, Jordan"): a middle name, a link that names them, and the same last name with a first
  // name that is a nickname or a longer form (Pat, Patrick). Over-removes toward deletion, only in their own bank's sweep.
  const targetToks = nameTokens(target.name);
  const nameEntry = target.name ? [{ type: 'person', hashes: [...nameHashes(target.name), ...personHashes(target.name, instNames)] }] : [];
  const akin = (n) => { const t = nameTokens(n); return targetToks.length >= 2 && t.length >= 2 && t.at(-1) === targetToks.at(-1) && (t[0].startsWith(targetToks[0]) || targetToks[0].startsWith(t[0])) && Math.min(t[0].length, targetToks[0].length) >= 3; };
  for (const f of listFiles(join(dir, 'sweeps'), '.json')) {
    const p = join(dir, 'sweeps', f);
    const doc = readJson(p, null);
    if (!doc || typeof doc !== 'object' || !Array.isArray(doc.facts)) continue;
    const lv = sameBank(doc) ? 'strong' : 'contact';
    const strong = lv === 'strong';
    if (strong) for (const n of [doc.key, doc.name, ...(Array.isArray(bankAliases[doc.key]) ? bankAliases[doc.key] : [])]) if (typeof n === 'string' && n) bankNames.add(n);
    const text = (x) => [x.statement, x.quote, x.sourceUrl, x.personName, x.personTitle].map((v) => String(v ?? '')).join(' \n ');
    const names = (x) => (x?.topic === 'person' && typeof x.personName === 'string' && (m.isName(x.personName, lv) || (strong && akin(x.personName))))
      || m.mentions(text(x), lv)
      || (strong && mentionsSuppressed(nameEntry, [x.statement, x.quote, x.personName, x.personTitle].filter(Boolean), instNames, [x.sourceUrl]));
    const laneFacts = doc.lanes && typeof doc.lanes === 'object' && !Array.isArray(doc.lanes) ? Object.values(doc.lanes).flatMap((s) => (Array.isArray(s?.facts) ? s.facts : [])) : [];   // a copy the union left out (the same fact from two lanes) is named too
    const gone = new Set([...doc.facts, ...laneFacts].filter(names).map((x) => x.id));
    // The titles the sweep kept for an SEC filer it did not confirm are other companies' page titles: scrubbed the same way.
    // They are another company's titles in EVERY bank's record, so they are scrubbed at the strong level wherever the sweep is.
    const titleGone = (t) => m.mentions(String(t), 'strong') || mentionsSuppressed(nameEntry, [String(t)], instNames);
    const filersNow = Array.isArray(doc.unconfirmedFilers) ? doc.unconfirmedFilers.map((u) => ({ ...u, titles: (u.titles ?? []).filter((t) => !titleGone(t)) })) : doc.unconfirmedFilers;
    const titlesChanged = Array.isArray(doc.unconfirmedFilers) && doc.unconfirmedFilers.some((u, i) => (u.titles ?? []).length !== filersNow[i].titles.length);
    // One section per lane (src/sweep.mjs): the same facts are in each lane's section and in the union above, so a deletion cleans both, and
    // every lane's filer titles too. A document from before lanes has none and is handled as before.
    const lanesIn = doc.lanes && typeof doc.lanes === 'object' && !Array.isArray(doc.lanes) ? doc.lanes : null;
    const secFilers = (s) => (Array.isArray(s?.unconfirmedFilers) ? s.unconfirmedFilers.map((u) => ({ ...u, titles: (u.titles ?? []).filter((t) => !titleGone(t)) })) : s?.unconfirmedFilers);
    const lanesTitles = lanesIn ? Object.values(lanesIn).some((s) => Array.isArray(s?.unconfirmedFilers) && s.unconfirmedFilers.some((u, i) => (u.titles ?? []).length !== secFilers(s)[i].titles.length)) : false;
    if (!gone.size && !titlesChanged && !lanesTitles && !mentionsDeep(doc.facts, m, lv) && !(lanesIn && mentionsDeep(lanesIn, m, lv))) continue;
    const rules2 = routeRules();
    const cfg = sweepConfig(rules2.models);
    const facts = doc.facts.filter((x) => !gone.has(x.id)).map((x) => ({ ...x, statement: m.redact(x.statement ?? '', lv), quote: m.redact(x.quote ?? '', lv) }));
    const { verdicts, basis } = computeVerdicts({ facts, buybox: rules2.buybox, cfg, now });
    const lanesNext = lanesIn ? Object.fromEntries(Object.entries(lanesIn).map(([id, s]) => {
      if (!s || typeof s !== 'object') return [id, s];
      const lf = (Array.isArray(s.facts) ? s.facts : []).filter((x) => !gone.has(x.id)).map((x) => ({ ...x, statement: m.redact(x.statement ?? '', lv), quote: m.redact(x.quote ?? '', lv) }));
      return [id, { ...s, facts: lf, ...(s.unconfirmedFilers !== undefined ? { unconfirmedFilers: secFilers(s) } : {}), checks: { ...(s.checks ?? {}), ...factCounts(lf) } }];
    })) : null;
    const next = { ...doc, facts, verdicts, basis, ...(filersNow !== undefined ? { unconfirmedFilers: filersNow } : {}), ...(lanesNext ? { lanes: lanesNext } : {}), checks: { ...doc.checks, ...factCounts(facts) } };
    if (!same(doc, next)) { writeJson(p, next); sweepsChanged++; }
  }
  if (sweepsChanged) counts.sweeps = sweepsChanged;

  // The contact book (src/contactbook.mjs): the seat and every item carries keys for the person it came from (their name tokens and the book's
  // account id). Every book is walked, and whole items are deleted, never rewritten (an item about a person with the name cut out is still about
  // them). forgetFromBook says exactly what goes; in short:
  //   - the run account's own book is EMPTIED when the person is its current person;
  //   - at their bank an item goes if it carries their stamp (in any form) or names them (a name token written as a name, dotted initials); an
  //     item of a different current person with the same first and last name is kept and the account returned for a look; when the person was a
  //     FORMER person of the run account, every item of that account's book that is not the current person's goes;
  //   - at ANOTHER institution nothing is deleted; a book with a matching stamp is returned in `contactbookReview`.
  // A book that cannot be read or is not a book is replaced by an empty one at an account of their bank (`contactbookDamaged`) and skipped
  // elsewhere (`contactbookSkipped`); one bad file never stops the request. The result holds account ids and counts, never text.
  let booksChanged = 0;
  const review = [];
  const damaged = [];
  const skipped = [];
  const bookRemoved = {};
  for (const f of listFiles(join(dir, 'contactbook'), '.json')) {
    const aid = f.replace(/\.json$/, '');
    const p = join(dir, 'contactbook', f);
    const owner = byId.get(aid);
    const them = !!owner && isPersonOf(owner);
    const atBank = aid === id || !owner || sameInst(owner) || them;
    try {
      let doc = null;
      let bad = false;
      try { doc = readJson(p, null); } catch { bad = true; }
      if (!bad && (!doc || doc.__unreadable || typeof doc !== 'object' || Array.isArray(doc) || (doc.items !== undefined && !Array.isArray(doc.items)) || (doc.seat != null && typeof doc.seat !== 'object'))) bad = true;
      if (bad) {
        if (owner && atBank) { writeJson(p, { accountId: aid, seat: null, items: [], nextId: 1, forgotten: [ymd(at)] }); booksChanged++; damaged.push(aid); } else skipped.push(aid);
        continue;
      }
      const mode = aid === id && isCurrent ? 'empty' : atBank ? 'bank' : 'other';
      const r = forgetFromBook(doc, { accountId: aid, owner, name: target.name, roles, mode, them, runAccount: aid === id, runFormer: aid === id && !isCurrent, today: ymd(at) });
      if (r.look) review.push(aid);
      if (r.byStamp || r.named) { writeJson(p, r.doc); booksChanged++; bookRemoved[aid] = { byStamp: r.byStamp, named: r.named }; }
    } catch { skipped.push(aid); }
  }
  if (booksChanged) counts.contactbook = booksChanged;

  // The people directory (src/people.mjs), one document per bank. At their own bank (the same test as the sweep's: the institution key, a name match,
  // or an old certificate in candidates/aliases.json) their record, its sources and their keys on the rejected list go, in every form of the name
  // the guard knows (forgetting "Jordan Sample II" also removes "Jordan Sample Jr." there, on purpose); at any other bank nothing is removed (a name
  // there may be someone else) and only a record with the same name key is reported. A source that mentions them in any field goes whole. This
  // store can never block the request. A document that cannot be read is never rewritten when it is another bank's (it is reported); at their own
  // bank it is replaced by an empty one that carries over a readable rejected list, and no copy of the bad file is kept (it may hold them). The
  // rules are read only if a directory exists and fall back to built-in ones, and a record that cannot be derived again goes.
  let peopleChanged = 0;
  const peopleReview = [];
  const peopleDamaged = [];
  if (target.name) {
    let peopleRules = null, seats = null;
    const rederive = (x) => {
      if (!peopleRules) { try { peopleRules = loadPeopleRules(peopleRoot); } catch { peopleRules = defaultPeopleRules(); } try { seats = routeRules().contacts.seats; } catch { seats = null; } }
      return refreshPerson(x, { rules: { people: peopleRules, contacts: { seats } }, seats });
    };
    for (const f of listFiles(join(dir, 'people'), '.json')) {
      const p = join(dir, 'people', f);
      let doc = null, unreadable = false;
      try { doc = readJson(p, null); } catch { unreadable = true; }
      if (!unreadable && doc === null) continue;
      const cert = (f.match(/^fdic-(\d{1,10})\.json$/) ?? [])[1];
      const readable = !unreadable && doc && typeof doc === 'object' && Array.isArray(doc.people) && (doc.rejected === undefined || (Array.isArray(doc.rejected) && doc.rejected.every((h) => typeof h === 'string')));
      const ik = readable && typeof doc.institutionKey === 'string' ? doc.institutionKey : cert ? `fdic:${cert}` : null;
      const own = !!ik && (sameBank({ key: ik, name: readable && typeof doc.bankName === 'string' ? doc.bankName : '' }) || accounts.some((a) => a.institutionKey === ik && sameInst(a)));
      const mine = ik ? personKeys(target.name, ik) : [];   // every form of their key: a rejected hash in any form goes
      if (!readable) {
        if (!own) { peopleDamaged.push(`people/${f}`); continue; }
        const carried = doc && typeof doc === 'object' && Array.isArray(doc.rejected) ? doc.rejected.filter((h) => typeof h === 'string' && /^sha256:[0-9a-f]{64}$/.test(h) && !mine.includes(h) && h !== (ik ? personKey(target.name, ik) : null)) : [];
        writeJson(p, { institutionKey: ik, bankName: '', builtAt: null, people: [], rejected: carried, damaged: ymd(at) });
        peopleDamaged.push(`people/${f}`); peopleChanged++;
        continue;
      }
      if (doc.damaged && !doc.people.length) continue;
      const lv = own ? 'strong' : 'contact';
      const isThem = (x) => (typeof x.name === 'string' && x.name ? sameKeys(personKeys(x.name, ik), mine) : mine.includes(String(x.key)));   // the guard's generous keys, compared as sets
      if (!own && doc.people.some((x) => x && isThem(x))) peopleReview.push(ik);
      const hit = (v) => m.mentions(String(v ?? ''), lv);
      const people = [];
      const removedKeys = new Set();   // the keys of the records removed here: they leave the rejected list too
      for (const x of doc.people) {
        if (!x || typeof x !== 'object') continue;
        if ((own && isThem(x)) || hit(x.name)) { if (typeof x.key === 'string') removedKeys.add(x.key); continue; }
        const all = Array.isArray(x.sources) ? x.sources : [];
        const srcs = all.filter((s) => !['name', 'title', 'url', 'host', 'ref'].some((k) => hit(s?.[k]))).map(({ quote, ...rest }) => rest);   // an old document's quote goes
        if (!srcs.length) continue;
        if (srcs.length === all.length && all.every((s) => !('quote' in (s ?? {})))) { people.push(x); continue; }
        try { people.push(rederive({ ...x, sources: srcs })); } catch { /* it cannot be derived again: it goes, and a build brings back what is still allowed */ }
      }
      const rejected = Array.isArray(doc.rejected) ? doc.rejected : [];
      const { refusedHosts, ...kept } = doc;   // no host that was refused is kept
      const next = { ...kept, people, rejected: own ? rejected.filter((h) => !mine.includes(h) && !removedKeys.has(h) && h !== (ik ? personKey(target.name, ik) : null)) : rejected };
      if (!same(doc, next)) { writeJson(p, next); peopleChanged++; }
    }
  }
  if (peopleChanged) counts.people = peopleChanged;

  // The logs. A line of their own account: weak; their institution: strong; elsewhere: contact details only.
  const lineLevel = (l) => (l?.accountId === id ? 'weak' : byId.has(l?.accountId) ? level(l.accountId) : l && instSet.has(norm(l.institution)) ? 'strong' : 'contact');
  counts.touches = redactJsonl(join(dir, 'touches.jsonl'), (l) => redactLine(l, m, lineLevel(l)));
  counts.outcomes = redactJsonl(join(dir, 'outcomes.jsonl'), (l) => redactLine(l, m, lineLevel(l)));

  // Suppression: hashes only. A plain entry for their address or name becomes the same entry as hashes, keeping its reason and date.
  const supPath = join(dir, 'suppression.json');
  const sup = readJson(supPath, { entries: [] });
  const entries = (sup.entries ?? []).map((e) => {
    if (e?.type === 'email' && e.value && target.email && lower(e.value) === target.email) { const { value, ...rest } = e; return { ...rest, reason: m.redact(rest.reason ?? '', 'strong'), hashes: emailHashes(target.email), hashedAt: at }; }
    // Every plain entry for this person becomes hashes: the forms of the target AND of the entry's own value (they may differ in spelling or order).
    if (e?.type === 'person' && e.value && target.name && sameName(e.value, target.name)) { const { value, ...rest } = e; return { ...rest, reason: m.redact(rest.reason ?? '', 'strong'), hashes: [...new Set([...nameHashesStored(target.name), ...nameHashesStored(e.value)])], hashedAt: at }; }
    return e;
  });
  if (target.email && !suppressedEmail(entries, target.email)) entries.push({ type: 'email', hashes: emailHashes(target.email), reason: 'deletion_request', added: ymd(at) });
  // The institution names the entry is hashed at: the account's, each with its legal suffixes stripped (canonBank), and the key and names
  // the sweeps of this bank use (with theirs stripped), so "Zephyr Test Bank, N.A." and "Zephyr Test Bank" meet in both directions.
  const supNames = [...new Set([...instNames, ...bankNames].flatMap((n) => [n, canonBank(n)]).filter(Boolean))];
  // The target's own entry is ALWAYS written (whatever else is on file: another person's plain opt-out must not stand in for it), unless an entry
  // with exactly these hashes is already there.
  const own = target.name ? personHashesStored(target.name, supNames) : [];   // at the bank only: the same name at another bank is someone else
  if (own.length && !entries.some((e) => e?.type === 'person' && Array.isArray(e.hashes) && own.every((h) => e.hashes.includes(h)))) entries.push({ type: 'person', hashes: own, reason: 'deletion_request', added: ymd(at) });
  write('suppression', supPath, sup, { ...sup, entries });

  for (const a of accounts) write('accounts', join(dir, 'accounts', `${a.id}.json`), a, nextAccounts.get(a.id));

  // The firm's network and the routes (PRD E22), after the accounts: a routes file is rebuilt from the accounts, research and network
  // as they now stand. Counted per file changed, the json and the md each.
  const routesBefore = routesFiles(dir);
  const ours = new Set(instNames.map(instKey).filter(Boolean));
  const atInst = (org) => !!str(org) && (instSet.has(norm(org)) || ours.has(instKey(org)));
  // The network (network/network.json) can hold them if the firm knows them: their entry (their name at their institution, or their
  // address or phone anywhere) is removed, and every route and choice that used it goes with it, as when a principal removes an entry.
  // Every other entry is redacted like any record: strongly at their institution, for their contact details elsewhere.
  const netPath = networkPath(dir);
  const net = readJson(netPath, null);
  if (net && typeof net === 'object') {
    const people = net.people && typeof net.people === 'object' ? net.people : {};
    const isThem = (p) => !!p && typeof p === 'object' && (mentionsDeep(p, m, 'contact') || (atInst(p.organization) && [p.name, ...(Array.isArray(p.aliases) ? p.aliases : [])].some((n) => typeof n === 'string' && m.isName(n, 'strong'))));
    const gone = Object.keys(people).filter((k) => isThem(people[k]));
    const keep = Object.fromEntries(Object.entries(people).filter(([k]) => !gone.includes(k)).map(([k, p]) => [k, scrub(p, m, atInst(p?.organization) ? 'strong' : 'contact')]));
    write('network', netPath, net, { ...net, people: keep, ...(net.firms ? { firms: scrub(net.firms, m, 'contact') } : {}), ...(net.memberships ? { memberships: scrub(net.memberships, m, 'contact') } : {}) });
    if (gone.length) dropNetworkEntries({ dir, removed: gone.map((k) => ({ id: k, bucket: 'people' })), now, reason: CHOICE_REMOVED });
  }
  // The routes (routes/<account>.json and .md) hold lender-side names: targets, the direct route's person and candidates, reasoning
  // lines, checklists. A file that still mentions them (at its account's level, as for research) is rebuilt from the scrubbed research
  // and network by the routes' own code (buildRoutes: code only, no model), so it says only what the records now say. A choice whose
  // route named them is removed, saying so. A routes file whose account is gone is redacted instead.
  for (const f of listFiles(join(dir, 'routes'), '.json')) {
    const aid = f.replace(/\.json$/, '');
    const p = join(dir, 'routes', f), mdPath = join(dir, 'routes', `${aid}.md`);
    const rec = readJson(p, null);
    if (!rec || typeof rec !== 'object') continue;
    const lv = level(aid);
    const md = readText(mdPath, null);
    if (!mentionsDeep(rec, m, lv) && !(md !== null && m.mentions(md, lv))) continue;
    const rebuildable = /^[a-z0-9][a-z0-9_-]{0,63}$/.test(aid) && byId.has(aid) && readJson(join(dir, 'accounts', `${aid}.json`), null)?.id === aid;
    if (!rebuildable) { const next = scrub(rec, m, lv); writeJson(p, next); writeText(mdPath, renderRoutes(next)); continue; }
    const named = new Set([...(rec.routes ?? []), ...(rec.held ?? [])].filter((r) => r?.type !== 'direct' && mentionsDeep(r, m, lv)).map((r) => r.id));
    const built = buildRoutes({ dir, id: aid, rules: routeRules(), now, auditLine: false, brandsStrict: false });
    const live = new Set([...built.routes, ...built.held].map((r) => r.id));
    if (built.chosen && !live.has(built.chosen.routeId) && named.has(built.chosen.routeId)) {
      built.chosen = null;
      built.choiceRemoved = { at, reason: CHOICE_REMOVED };
    }
    built.choices = (built.choices ?? []).filter((c) => live.has(c.routeId) || !named.has(c.routeId));
    writeRoutes(dir, built);
  }
  const routesAfter = routesFiles(dir);
  counts.routes = [...new Set([...Object.keys(routesBefore), ...Object.keys(routesAfter)])].filter((k) => routesBefore[k] !== routesAfter[k]).length;

  // Deals (src/deals.mjs, docs/underwriting.md). A deal holds no person field, but its property name and street are typed text, so a name
  // or street that names them (their full name, address, phone or street address, at the 'strong' level: a deal belongs to no institution,
  // so a surname alone is left, as in another institution's records) is blanked in the deal. Saved runs hold no text from the deal, so the
  // record is all there is to rewrite. Counts only: how many deals changed.
  let dealsChanged = 0, dealsUnreadable = 0;
  for (const f of listFiles(join(dir, 'deals'), '.json')) {
    const p = join(dir, 'deals', f);
    let doc;
    try { doc = readJson(p, undefined); } catch { dealsUnreadable++; continue; }   // a file that is not JSON is left as it is, and counted
    if (doc === null || doc === undefined || typeof doc !== 'object' || Array.isArray(doc)) { dealsUnreadable++; continue; }   // a string, a number, true, null or a list is not a record: left as it is, and counted
    if (!doc.property || typeof doc.property !== 'object') continue;   // a record with no property text holds nothing to blank
    const property = { ...doc.property };
    let touched = false;
    for (const k of ['name', 'street']) if (typeof property[k] === 'string' && m.mentions(property[k], 'strong')) { property[k] = null; touched = true; }
    // The Denver parcel (a schedule number the assessor ties to one property) goes with the name or the street whenever either was blanked, so the
    // property cannot be looked up from what is left (docs/denver.md).
    if (touched && property.parcel !== undefined && property.parcel !== null) property.parcel = null;
    // updatedAt moves, so a page drawn before the deletion (it carries the old one) cannot save and write the name or street back (src/deals.mjs saveInputs).
    // The actor is the principal who made the request, as in the audit line; never the person forgotten.
    // stage and moves are spread through untouched: a deletion request changes only the text that names the person, and stamps updatedAt.
    if (touched) { writeDeal(dir, { ...doc, property }, { stamp: { at, by: who }, prev: doc, file: f }); dealsChanged++; }   // back to the file it was read from, whatever its id says
  }
  if (dealsChanged) counts.deals = dealsChanged;

  audit(dir, { type: 'person_forgotten', accountId: id, by: who, at, counts });
  // A deal file that is not a record cannot be rewritten, so it is left as it is and said so, in the same words every page uses for it.
  return { accountId: id, counts, ...(dealsUnreadable ? { dealsUnreadable: { count: dealsUnreadable, words: "This deal's record could not be read. Nothing was changed." } } : {}), ...(review.length ? { contactbookReview: review } : {}), ...(damaged.length ? { contactbookDamaged: damaged } : {}), ...(skipped.length ? { contactbookSkipped: skipped } : {}), ...(Object.keys(bookRemoved).length ? { contactbookRemoved: bookRemoved } : {}), ...(peopleReview.length ? { peopleReview: [...new Set(peopleReview)].sort() } : {}), ...(peopleDamaged.length ? { peopleDamaged } : {}) };
}

const CHOICE_REMOVED = 'A deletion request removed a person it used, so the choice was removed with it.';
// Every routes file, json and md, as text: to count what a deletion changed there.
const routesFiles = (dir) => Object.fromEntries(listFiles(join(dir, 'routes'), '').filter((n) => /\.(json|md)$/.test(n))
  .map((n) => [n, n.endsWith('.json') ? JSON.stringify(readJson(join(dir, 'routes', n), null)) : readText(join(dir, 'routes', n), null)]));

function tombstone(aid, channel, step, at) {
  return `---\naccount: ${aid}\nchannel: ${channel}\nstep: ${step}\nstatus: forgotten\n---\n\nRemoved on a deletion request on ${ymd(at)}. Nothing of the message is kept. Draft it again for another person.\n`;
}

// The command line's run: a unit of work over the folder, so every store is scrubbed in memory first and nothing is written if any step
// fails. The platform runs forgetPerson in a unit of work with the same load list (LOADS.forget) and writes it in one transaction.
export async function forgetInFolder({ dir, ...args }) {
  const { result } = await withUnitOfWork({ load: async (prefixes) => snapshotFromDir(dir, prefixes), flush: async (plan) => applyPlanToDir(plan, dir) }, LOADS.forget, (root) => forgetPerson({ dir: root, ...args }));
  return result;
}
