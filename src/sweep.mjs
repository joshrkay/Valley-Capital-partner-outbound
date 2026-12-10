// The disclosure sweep: for each of the top-ranked banks, one Perplexity Agent API call that asks what the bank has publicly disclosed
// in the last 12 months (problem loans, loan sales, charge-offs, foreclosed property, who decides on credit, corporate events), as FACTS
// only, each with a source URL, the document's date and a short verbatim quote. The model returns no verdicts. Everything that
// decides anything is code, run after the call: a fact is kept only if its URL is one the response's own search results returned and
// its host is not blocked; its quote is checked against the returned snippet; its source is flagged primary (SEC, FDIC, the bank's own
// site); and the four verdicts (inBox, sellerBehavior, decisionMaker, publishesFilings) are computed from the kept facts and the buy box.
// The trial that led to this found the model's own yes/no answers unreliable (it called a category total a "yes").
//
// The sweep is internal. It is prospect data for the firm's principals only: stored one document per bank (sweeps/fdic-<CERT>.json),
// never sent to anyone and never given to the drafter or the briefer. Its facts are leads for a principal, not the briefer's verified
// findings. A job's summary holds counts, verdict counts and cost, never a name. The rules live under `sweep` in models.json
// (placeholders) and in buybox.json.
import { join } from 'node:path';
import { readJson, writeJson, audit, safeId } from './store.mjs';
import { LOADS } from './uow.mjs';
import { canonUrl, hostBlocked, normText } from './model.mjs';
import { suppressedBy } from './candidates.mjs';
import { loadFilers } from './sources/filers.mjs';
import { norm } from './guard.mjs';
import { suppressedPerson, nameWords } from './guard.mjs';
import { callAgent, buildAgentBody, EFFORTS } from './retrieval/perplexity-agent.mjs';
import { GENERAL, fillQuestion, laneDue, loadLanes, pickLane } from './lanes.mjs';

export const INTERNAL_NOTE = 'Internal: for the firm\'s principals only. It is never sent to anyone and never given to the drafter or the briefer. These are leads found on public pages by a search agent, not verified findings: a principal reads the source before relying on any of them. The verdicts are computed in code from the kept facts, never taken from the model.';
export const TOPICS = Object.freeze(['problem_loan', 'sale', 'charge_off', 'owned_real_estate', 'person', 'event']);
export const SCOPES = Object.freeze(['loan', 'relationship', 'category']);
export const PRICE_RELATIONS = Object.freeze(['below_balance', 'at_balance', 'above_balance', 'not_stated']);
export const REPUBLISHERS = Object.freeze(['bankregreports.com', 'ibanknet.com']);
export const SEC_HOST = 'sec.gov';
export const FDIC_HOST = 'fdic.gov';
const HISTORY_MAX = 5;
const EMAIL = /[^\s@]+@[^\s@]+\.[a-z]{2,}/i;
const DAY_MS = 86400000;

// A phone number in a text, found by its form and its context so that dollar amounts, file numbers and plain number runs are not taken
// for one. A "(" area code or a leading "+" is a phone; ddd-ddd-dddd or ddd.ddd.dddd (area code 2 to 9) is a phone unless it follows a
// "$", a file/case/loan/account number word or is followed by a unit ("thousand", "million"); ddd ddd dddd with spaces and a seven-digit
// ddd-dddd need a phone word near them (tel, phone, call, fax, mobile, cell, ext, dial, contact).
const PHONE_WORD = /\b(tel|telephone|phone|call|fax|mobile|cell|ext|extension|dial|contact)\b/i;
const NUMBER_WORD = /(?:\b(?:file|case|docket|loan|account|acct|ref|reference|filing|invoice|order|no|number)\b\.?|#)\s*(?:no\.?|number|#)?\s*$/i;
const UNIT_AFTER = /^\s*(?:thousand|million|billion|trillion|k\b|m\b|mm\b|bn\b|%|percent|dollars|usd)/i;
const PHONE_SHAPES = /\+\s?\d[\d\s().-]{7,}\d|\(\d{3}\)\s*\d{3}[-. ]?\d{4}|(?<![\d.-])[2-9]\d{2}[-. ]\d{3}[-. ]\d{4}(?![\d-])|(?<![\d.-])\d{3}[-. ]\d{4}(?![\d-])/g;
export function hasPhone(text) {
  const t = String(text ?? '');
  for (const m of t.matchAll(PHONE_SHAPES)) {
    const at = m.index, v = m[0];
    const pre = t.slice(Math.max(0, at - 30), at), post = t.slice(at + v.length, at + v.length + 12);
    if (/[$€£]\s*$/.test(pre) || NUMBER_WORD.test(pre) || UNIT_AFTER.test(post)) continue;
    const context = PHONE_WORD.test(pre.slice(-25)) || PHONE_WORD.test(post);
    if (v.startsWith('+') || v.startsWith('(')) { if (/\d{8,}/.test(v.replace(/\D/g, '')) || v.startsWith('(')) return true; continue; }
    if (/^[2-9]\d{2}[-.]\d{3}[-.]\d{4}$/.test(v)) return true;      // 303-555-0100, 303.555.0100
    if (context) return true;                                         // 303 555 0100, 555-0100 beside a phone word
  }
  return false;
}

// What a title must say to count as the person who decides on credit: a chief credit or lending officer, a senior credit officer, or
// the head of special assets, workout or managed assets. Former, retired, ended-interim, "assistant to" and "credit card" titles do not.
export function decisionTitle(title) {
  const t = String(title ?? '').trim();
  if (!t) return false;
  if (/\bformer(ly)?\b|\bretired?\b|\bex-/i.test(t) || /\bassistant\s+to\b/i.test(t) || /\bcredit\s+card\b/i.test(t)) return false;
  if (/\binterim\b/i.test(t) && /\b(until|through|thru|ended|ending|to\s+\d{4})\b/i.test(t)) return false;
  if (/\bchief\s+credit\b/i.test(t) || /\bchief\s+lending\b/i.test(t) || /\bsenior\s+credit\s+officer\b/i.test(t)) return true;
  if (/\bCCO\b/.test(t) && /\bcredit\b/i.test(t) && !/\b(compliance|communications?|content|customer|commercial)\b/i.test(t)) return true;
  if (/\bCLO\b/.test(t) && /\blending\b/i.test(t) && !/\b(legal|learning)\b/i.test(t)) return true;
  return /\b(special\s+assets|workouts?|managed\s+assets)\b/i.test(t) && /\b(head|director|manager|officer|chief|president|vp|svp|evp|executive|lead)\b/i.test(t);
}

// What a sweep reads and writes in a unit of work: the candidate list and its decisions and aliases, the suppression list (a suppressed bank
// is never swept, a suppressed person is never named), the FDIC institution list (the bank's own website host) and its own folder.
// No model-facing action (research, draft, approve, call prep, call notes, the call desk) loads sweeps/, and neither does scoring.
export const sweepLoads = () => [...LOADS.sweep];

export const sweepRel = (key) => {
  const m = /^fdic:(\d{1,10})$/.exec(String(key ?? ''));
  if (!m) throw new Error(`"${key}" is not a bank key. Keys look like fdic:<CERT>.`);
  return `sweeps/${safeId(`fdic-${m[1]}`)}.json`;
};
export const sweepPath = (dir, key) => join(dir, sweepRel(key));
export const readSweep = ({ dir, key }) => readJson(sweepPath(dir, key), null);

// A bank's name for comparing: `norm`, a leading "The" and trailing legal suffixes dropped (N.A., National Association, Inc, Corp,
// Corporation, Co, Company). Anything else, "& Trust" included, stays: "Bank" and "Bank & Trust" are not the same bank.
const LEGAL_SUFFIX = [['national', 'association'], ['n', 'a'], ['na'], ['incorporated'], ['inc'], ['corporation'], ['corp'], ['company'], ['co']];
export function canonBank(name) {
  let t = norm(name).split(' ').filter(Boolean);
  if (t[0] === 'the') t = t.slice(1);
  for (let again = true; again;) { again = false; for (const suf of LEGAL_SUFFIX) if (t.length > suf.length && suf.every((w, i) => t.at(-suf.length + i) === w)) { t = t.slice(0, -suf.length); again = true; } }
  return t.join(' ');
}
// ---- The rules -------------------------------------------------------------------------------------------------------------------
export function sweepConfig(models = {}) {
  const c = models.sweep ?? {};
  const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
  const list = (v) => (Array.isArray(v) ? v.map((x) => String(x).trim().toLowerCase()).filter(Boolean) : []);
  return {
    effort: EFFORTS.includes(c.effort) ? c.effort : 'low', maxSteps: Math.trunc(num(c.maxSteps, 6)), timeoutMs: num(c.timeoutMs, 180000), maxCostUsd: num(c.maxCostUsd, 1),
    defaultLimit: Math.trunc(num(c.defaultLimit, 10)), maxLimit: Math.trunc(num(c.maxLimit, 50)), parRatio: num(c.parRatio, 0.99),
    assumedCallCostUsd: num(c.assumedCallCostUsd, 0.15), windowGraceDays: Number.isFinite(Number(c.windowGraceDays)) && Number(c.windowGraceDays) >= 0 ? Math.trunc(Number(c.windowGraceDays)) : 30,
    blocked: [...new Set([...list(models.research?.fetchBlockedDomains), ...REPUBLISHERS, ...list(c.republisherDomains), ...list(c.excludeDomains)])],
    filingHosts: [...new Set([SEC_HOST, ...list(c.filingHosts)])],
  };
}

// ---- The request -----------------------------------------------------------------------------------------------------------------
const ymd = (d) => new Date(d).toISOString().slice(0, 10);
export function windowFrom(now, months = 12) { const d = new Date(now); d.setUTCMonth(d.getUTCMonth() - months); return ymd(d); }

const factProps = (topics) => ({
  topic: { type: 'string', enum: [...topics] },
  scope: { type: 'string', enum: [...SCOPES] },
  statement: { type: 'string' },
  sourceUrl: { type: 'string' },
  sourceDate: { type: 'string' },
  quote: { type: 'string' },
  amountUsd: { type: ['number', 'null'] },
  propertyType: { type: ['string', 'null'] },
  personName: { type: ['string', 'null'] },
  personTitle: { type: ['string', 'null'] },
  priceUsd: { type: ['number', 'null'] },
  priceRelativeToBalance: { type: 'string', enum: [...PRICE_RELATIONS] },
});
// The answer schema for a set of topics: a lane's topics are the only ones the model may name in a fact or in notFound.
export const schemaFor = (topics) => Object.freeze({
  type: 'object', additionalProperties: false, required: ['identity', 'facts', 'notFound'],
  properties: {
    identity: { type: 'string', enum: ['identified', 'ambiguous'] },
    facts: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['topic', 'scope', 'statement', 'sourceUrl', 'sourceDate', 'quote'], properties: factProps(topics) } },
    notFound: { type: 'array', items: { type: 'string', enum: [...topics] } },
  },
});
export const SWEEP_SCHEMA = schemaFor(TOPICS);

// The lane the sweep ran before lanes existed, used when a caller names none (a test, or an old caller): the same question, topics and
// deny list. It is the in-code twin of the `general` entry in lanes.json, which the CLI and the worker load: test/sweep-general-snapshot.test.mjs holds this one to the old prompt, and test/sweep-lanes-fixes.test.mjs holds the SHIPPED lanes.json entry to the same prompt and request body.
const GENERAL_QUESTION = 'Task: find what this bank has disclosed publicly between {from} and {to}. Report FACTS ONLY. Give no opinion, no ranking, no yes or no verdict and no summary of whether the bank is a seller or a good prospect. Each fact has: topic, scope, statement, sourceUrl, sourceDate (the date of the document, YYYY-MM-DD) and quote (a short verbatim excerpt from that page that supports the statement). Use only URLs that your searches returned. Every amount is in whole US dollars (a number like 6200000), never in thousands or millions.';
export const GENERAL_LANE = Object.freeze({ id: GENERAL, name: 'General disclosures', topics: Object.freeze([...TOPICS]), question: GENERAL_QUESTION, sites: null, windowMonths: 12, cadenceDays: 30, effort: null, maxSteps: null, maxCostUsdPerRun: null, enabled: true });

const topicLines = (sectors) => ({
  problem_loan: '- problem_loan: a specific non-accrual, classified, criticized, substandard or past-due commercial real estate loan or relationship. scope "loan" or "relationship" only when the source describes that one loan or borrower relationship; a bank-wide or portfolio total is scope "category". Put the balance in amountUsd (a number in US dollars) and the property type in propertyType (one of ' + sectors + ', office, industrial, land, mixed_use, other), using hospitality for hotels, motels and short-term rental portfolios.',
  sale: '- sale: loans held for sale, or a sale of loans or notes. Put the amount in amountUsd. If the source states the price, put it in priceUsd; set priceRelativeToBalance to below_balance, at_balance or above_balance only when the source itself states or plainly shows it, otherwise not_stated.',
  charge_off: '- charge_off: a charge-off or a specific reserve on a named loan or relationship (scope loan or relationship), or on a category.',
  owned_real_estate: '- owned_real_estate: real estate the bank has taken in (foreclosed, other real estate owned), added in the period.',
  person: '- person: the chief executive officer, the president, the chief credit officer, the chief lending officer and the head of special assets or workout. Name and title only, in personName and personTitle, from the bank\'s own site or a filing.',
  event: '- event: a merger or acquisition, a regulatory order, a capital raise, or a change among the senior credit managers.',
});

export function buildSweepPrompt({ candidate, now, buybox = {}, lane = GENERAL_LANE }) {
  const sectors = (buybox.sectors?.include ?? []).join(', ') || 'hospitality, multifamily, retail';
  const where = [candidate.city, candidate.state].map((x) => String(x ?? '').trim()).filter(Boolean).join(', ');
  const ciks = [...new Set((candidate.ciks ?? []).map(cikNum).filter(Boolean))];
  const lines = topicLines(sectors);
  return [
    `Bank: ${candidate.name}${where ? `, ${where}` : ''}. FDIC certificate number ${candidate.cert}.`,
    'Several banks share a name. Confirm that every source you use is about this exact bank (the certificate number, the city and state, or the bank\'s own site or filing). If you cannot tell it apart from another bank of the same or a similar name, set identity to "ambiguous", return no facts and stop.',
    ciks.length
      ? `This bank's SEC filings are filed under CIK ${ciks.join(', ')}. A filing by any other company is not a source for this bank, even if its figures look relevant.`
      : 'No SEC filer is confirmed for this bank. Do not use another company\'s SEC filings.',
    fillQuestion(lane.question, { bank: candidate.name, where, cert: candidate.cert, from: windowFrom(now, lane.windowMonths), to: ymd(now) }),
    'Topics:',
    ...lane.topics.map((t) => lines[t]),
    'Rules: professional information only. No email addresses, phone numbers or home addresses. Do not use LinkedIn or any people-data or contact-lookup site. If you cannot find a topic, do not infer it: leave it out and list the topic in notFound. A figure in a fact must be a figure printed in the source.',
  ].join('\n');
}

// The hosts a lane may read for a bank: the bank's own site (when the lane asks for it and the bank has one) and the lane's named hosts.
// null for a lane with no site list (it uses the blocked list as a deny list instead).
export function laneAllow(lane, candidate) {
  if (!lane.sites) return null;
  return [...new Set([...(lane.sites.bankSite && candidate.site ? [candidate.site] : []), ...lane.sites.hosts])];
}
// The lane's effort and step budget: its own, or the models.json `sweep` value when the lane says null.
export const laneEffort = (lane, cfg) => lane.effort ?? cfg.effort;
export const laneSteps = (lane, cfg) => lane.maxSteps ?? cfg.maxSteps;

// The request one call sends, built here for the real call and for the dry run alike (callBank sends exactly this body).
export function buildSweepRequest({ candidate, effort, cfg, buybox, now, lane = GENERAL_LANE }) {
  const allow = laneAllow(lane, candidate);
  return buildAgentBody({ input: buildSweepPrompt({ candidate, now, buybox, lane }), effort, maxSteps: laneSteps(lane, cfg), schema: schemaFor(lane.topics), name: 'sweep',
    ...(allow ? { allowDomains: allow } : { excludeDomains: cfg.blocked }) });
}

// ---- Reading the model's answer --------------------------------------------------------------------------------------------------
export function parseAnswer(text) {
  let t = String(text ?? '').trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(t);
  if (fence) t = fence[1];
  let j;
  try { j = JSON.parse(t); } catch { return null; }
  if (!j || typeof j !== 'object' || Array.isArray(j) || !Array.isArray(j.facts)) return null;
  return j;
}

const str = (v, max = 600) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const amount = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
const dateOf = (v) => { const s = str(v, 20); return /^\d{4}(-\d{2}(-\d{2})?)?$/.test(s) ? s : ''; };
const hostOf = (url) => { try { return new URL(String(url).trim()).hostname.toLowerCase().replace(/\.$/, '').replace(/^www\./, ''); } catch { return ''; } };
const hostIn = (host, d) => !!host && !!d && (host === d || host.endsWith(`.${d}`));

// The bank's own website host, from an FDIC WEBADDR ("www.example.test", "https://example.test/home", ...). Null when there is none.
export function bankHost(website) {
  const w = String(website ?? '').trim();
  if (!w) return null;
  return hostOf(/^[a-z]+:\/\//i.test(w) ? w : `https://${w}`) || null;
}

// A fact as the code accepts it: only the fields it knows, whatever else the model sent (a verdict, a rank) is dropped here.
function cleanFact(f, topics = TOPICS) {
  if (!f || typeof f !== 'object' || Array.isArray(f)) return null;
  if (!topics.includes(f.topic) || !SCOPES.includes(f.scope)) return null;
  const statement = str(f.statement), sourceUrl = str(f.sourceUrl, 2000);
  if (!statement || !sourceUrl) return null;
  const isPerson = f.topic === 'person';
  return {
    topic: f.topic, scope: f.scope, statement, sourceUrl, sourceDate: dateOf(f.sourceDate), quote: str(f.quote),
    amountUsd: amount(f.amountUsd), propertyType: str(f.propertyType, 40).toLowerCase() || null,
    personName: isPerson ? str(f.personName, 120) || null : null, personTitle: isPerson ? str(f.personTitle, 120) || null : null,
    priceUsd: f.topic === 'sale' ? amount(f.priceUsd) : null, priceRelativeToBalance: f.topic === 'sale' && PRICE_RELATIONS.includes(f.priceRelativeToBalance) ? f.priceRelativeToBalance : 'not_stated',
  };
}

// 'verified': the quote (each part, split at "..." or an ellipsis) is in text a search returned for that URL. Else 'unchecked'. A fact is
// never dropped for being unchecked.
export function quoteCheck(quote, snippets) {
  const frags = String(quote ?? '').split(/\.{3}|…/).map(normText).filter(Boolean);
  if (!frags.length || frags.some((f) => f.length < 12)) return 'unchecked';
  const hay = normText(snippets.join(' '));
  return hay && frags.every((f) => hay.includes(f)) ? 'verified' : 'unchecked';
}

// Is a fact's source date inside the 12-month window (with a grace of cfg.windowGraceDays before it)? 'ok', 'outOfWindow' (older, or in
// the future) or 'undated' (no date, or a year alone). A month alone counts if any day of it is inside.
export function dateStatus(date, now, cfg, months = 12) {
  const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(String(date ?? ''));
  if (!m) return 'undated';
  const y = Number(m[1]), mo = Number(m[2]);
  if (mo < 1 || mo > 12) return 'undated';
  const start = Date.UTC(y, mo - 1, m[3] ? Number(m[3]) : 1);
  const end = m[3] ? start : Date.UTC(y, mo, 0);
  if (m[3] && new Date(start).getUTCDate() !== Number(m[3])) return 'undated';
  const from = Date.parse(`${windowFrom(now, months)}T00:00:00Z`) - cfg.windowGraceDays * DAY_MS;
  return end >= from && start <= new Date(now).getTime() ? 'ok' : 'outOfWindow';
}

// Does any name in a text, or in the path of a link, belong to a suppressed person? Suppression entries may be hashes (a deletion request
// keeps no name), so the text is read the way the guard reads a name: every run of two to four consecutive words is tried as a name (at
// each of the bank's names), and also in the other forms a page writes it: last name first ("Sample, Pat"), first and last word of a run
// of three or four ("Pat Jordan Sample" for "Pat Sample"), and both orders of two adjacent words in a link path ("/leadership/pat-sample").
// The cost is a rare false drop (a suppressed "Grant Price" drops a fact that says "grant price concessions"): it errs toward dropping.
export function nameForms(words) {
  const n = words.length, forms = [words];
  if (n === 2) forms.push([words[1], words[0]]);
  if (n >= 3) { const rot = [...words.slice(1), words[0]]; forms.push(rot, [words[0], words[n - 1]], [words[n - 1], words[0]], [rot[0], rot[n - 1]]); }
  return forms;
}
export function mentionsSuppressed(entries, texts, institutions = [], urls = []) {
  if (!entries.some((e) => e?.type === 'person')) return false;
  const tried = new Set();
  // A found "Patricia Sample" is also tried as "Pat Sample" (each prefix of its first word of three or more letters, same last name), as
  // forget's scrub treats a longer first name as the same person. The reverse (a suppressed long form, a found short form) cannot be
  // matched from a hash. Over-dropping a different person with a similar name is the accepted cost.
  const one = (k) => { if (tried.has(k)) return false; tried.add(k); return !!suppressedPerson(entries, k, institutions); };
  const hit = (ws) => { if (one(ws.join(' '))) return true; if (ws.length === 2) for (let k = 3; k < ws[0].length; k++) if (one(`${ws[0].slice(0, k)} ${ws[1]}`)) return true; return false; };
  const scan = (words) => { for (let n = 2; n <= 4; n++) for (let i = 0; i + n <= words.length; i++) if (nameForms(words.slice(i, i + n)).some(hit)) return true; return false; };
  for (const t of texts) if (scan(nameWords(t))) return true;   // initials are dropped, as in a name's match
  for (const u of urls) {
    let path = '';
    try { path = decodeURIComponent(new URL(String(u).trim()).pathname); } catch { path = String(u ?? ''); }
    if (scan(nameWords(path.replace(/[0-9]+/g, ' ')))) return true;
  }
  return false;
}

// ---- Is the source THIS bank's? ----------------------------------------------------------------------------------------------------
// A fact counts only when its source is tied to the bank (`sourceMatch`): 'own_site' (the bank's website), 'filer' (an SEC document under a
// CIK a principal confirmed for this bank, src/sources/filers.mjs), 'cert' (an FDIC page that carries this bank's certificate number) or
// 'named' (the bank's name, an alias or a confirmed filer's name is in the title or a snippet the search returned for that URL).
// Anything else is 'unconfirmed': kept for a principal to read, but counted toward no verdict and never primary. An SEC document under a
// CIK that is not confirmed, and an FDIC page of another certificate, are dropped (another company's filing is not this bank's fact).
const cikNum = (v) => { const d = String(v ?? '').replace(/\D/g, '').replace(/^0+/, ''); return d || ''; };
const decoded = (url) => { let u = String(url ?? ''); for (let i = 0; i < 2; i++) { try { u = decodeURIComponent(u); } catch { break; } } return u; };
// Every filer number an SEC address carries, as digits without leading zeros: the path /Archives/edgar/data/<n>/, a CIK0009990001 path
// segment (data.sec.gov submissions, companyfacts, companyconcept), and cik= / ciks= (a comma list) in the query or the fragment. The address
// is read both normalized by new URL() (so ".." is resolved) and as the decoded raw string (so a number nested in doc=... is found): the union.
const addrViews = (url) => {
  const raw = String(url ?? '').trim();
  const views = [decoded(raw)];
  try { const u = new URL(raw); views.push(decoded(u.pathname + u.search + u.hash)); } catch { /* the raw view alone */ }
  return views;
};
const scanAll = (views, patterns) => { const out = new Set(); for (const v of views) for (const re of patterns) for (const m of v.matchAll(re)) for (const d of String(m[1]).split(/[^0-9]+/).filter(Boolean)) out.add(cikNum(d) || '0'); return [...out]; };
export const ciksInUrl = (url) => scanAll(addrViews(url), [/\/archives\/edgar\/data\/0*(\d+)(?=[/?#&;]|$)/gi, /\/cik0*(\d+)(?!\d)/gi, /(?:^|[^a-z])ciks?\s*[:=]\s*[\[("']*\s*([0-9][0-9,\s"'\]]*)/gi, /\(\s*cik\s*[:#]?\s*0*(\d+)\s*\)/gi]);
// An FDIC `filters` (or `filter`) value the code can read completely: after whitespace, quotes and parentheses are removed, only CERT:<digits>
// terms joined by OR, AND or commas ("CERT:(101 OR 999)" reads as 101 and 999). A range, IN, another field or anything else is not readable.
const READABLE_FILTER = /^CERT:\d+(?:(?:OR|AND|,)(?:CERT:)?\d+)*$/i;
export function fdicFilters(url) {
  let values = [];
  try { const u = new URL(String(url ?? '').trim()); values = [...u.searchParams.getAll('filters'), ...u.searchParams.getAll('filter')]; } catch { return { present: false, readable: true, certs: [] }; }
  const certs = new Set(); let readable = true;
  for (const v of values) {
    const c = String(v).replace(/[\s"'()]/g, '');
    if (READABLE_FILTER.test(c)) for (const d of c.match(/\d+/g)) certs.add(cikNum(d) || '0'); else readable = false;
  }
  return { present: values.length > 0, readable, certs: [...certs] };
}
// Every FDIC certificate number in an address: cert= / cert: (also old_cert=, repeated, or "CERT:101 OR CERT:999") and /details/<n>.
export const certsInUrl = (url) => scanAll(addrViews(url), [/(?:^|[^a-z])certs?\s*[:=]\s*0*(\d+)/gi, /\/details\/0*(\d+)(?=[/?#&;]|$)/gi]);
const padCik = (c) => String(c).padStart(10, '0');
export const sourceTied = (f) => !!f?.sourceMatch && f.sourceMatch !== 'unconfirmed';   // a stored fact with no sourceMatch is an older one: unconfirmed

// `texts`: the returned title and snippets for one URL. The bank's WHOLE name must stand as whole words in the normalized text: an occurrence
// is clean only if (a) it is not followed by what makes a longer name ("and Trust", "Trust", "of <word>" unless that is the bank's own city,
// Holdings, Bancorp, Bancshares, Financial, Corp, Group) and (b) it does not lie inside the longer name of another active institution
// (`tie.longerNames`, from the FDIC list). A longer string that is one of the bank's own names matches cleanly by itself. One clean occurrence
// in any text is enough. When another active institution has the same name, the bank's city must be in that same text too (a confirmed
// filer's name needs neither the city nor the clean check).
const LONGER = new Set(['holdings', 'holding', 'bancorp', 'bancorporation', 'bancshares', 'financial', 'corp', 'corporation', 'group']);
const phraseAt = (words, ph) => { const out = []; if (!ph.length) return out; for (let i = 0; i + ph.length <= words.length; i++) if (ph.every((w, j) => words[i + j] === w)) out.push(i); return out; };
const FINANCIAL_NEXT = new Set(['corp', 'corporation', 'inc', 'incorporated', 'group', 'services', 'holdings', 'partners', 'network']);
const TRUST_NEXT = new Set(['company', 'co', 'corp', 'corporation']);
const makesLonger = (rest, cityWords, matched) => {
  const [w1, w2] = rest;
  if (w1 && canonBank(`${matched.join(' ')} ${w1}`) === canonBank(matched.join(' '))) return false;   // a suffix canonBank strips is no other bank
  if (w1 === 'financial') return rest.length === 1 || FINANCIAL_NEXT.has(w2);
  if (w1 === 'trust') return rest.length === 1 || TRUST_NEXT.has(w2);
  if (w1 === 'group' && w2 === 'of') return false;
  if ((w1 === 'and' && w2 === 'trust') || LONGER.has(w1)) return true;
  return w1 === 'of' && rest.length > 1 && !(cityWords.length && cityWords.every((w, j) => rest[1 + j] === w));
};
function namedIn(texts, tie) {
  const forms = [...new Set((tie.names ?? []).map(norm).filter((n) => n.length >= 3))];
  const filers = [...new Set((tie.filerNames ?? []).flatMap((n) => [norm(n), norm(canonBank(n))]).filter((n) => n.length >= 3))];
  const own = new Set([...forms, ...filers]);
  const longer = [...new Set((tie.longerNames ?? []).map(norm).filter((n) => n && !own.has(n)))].map((n) => n.split(' '));
  const cityWords = norm(tie.city).split(' ').filter(Boolean);
  const city = norm(tie.city);
  for (const t of texts) {
    const hay = ` ${norm(t)} `;
    if (filers.some((n) => hay.includes(` ${n} `))) return true;
    if (tie.shared && !(city && hay.includes(` ${city} `))) continue;
    const words = hay.trim().split(' ');
    const covered = longer.flatMap((l) => phraseAt(words, l).map((j) => [j, j + l.length]));
    for (const n of forms) {
      const ph = n.split(' ');
      for (const i of phraseAt(words, ph)) if (!makesLonger(words.slice(i + ph.length), cityWords, ph) && !covered.some(([x, y]) => x < i + ph.length && i < y)) return true;
    }
  }
  return false;
}

// The checks, in code, after the model returns. Returns the kept facts (numbered F1, F2, ...), what was dropped and why, and the SEC filers
// that were cited but are not confirmed for this bank (`unconfirmedFilers`: cik, how many facts, up to 3 returned titles).
// `institutions` are the bank's names (its name, aliases and key), for a suppression entry that names a person at an institution.
// `tie`: { cert, names, city, shared, ciks, filerNames, longerNames } says which sources are this bank's; with none, only its own site is.
export function checkFacts({ facts, results, cfg, bankSite = null, tie = {}, suppression = [], institutions = [], now = new Date(), topics = TOPICS, allow = null, windowMonths = 12, skipPhrases = [] }) {
  const returned = new Map();
  for (const r of results) { const k = canonUrl(r.url); const e = returned.get(k) ?? { snippets: [], titles: [] }; e.snippets.push(r.snippet); if (r.title) e.titles.push(String(r.title)); returned.set(k, e); }
  const confirmed = new Set((tie.ciks ?? []).map(cikNum).filter(Boolean));
  const dropped = { malformed: 0, blocked: 0, unparseable: 0, notReturned: 0, contactDetails: 0, suppressedPerson: 0, filerNotConfirmed: 0, otherBank: 0, personNotPrimary: 0, ...(allow ? { notAllowedSite: 0 } : {}), ...(skipPhrases.length ? { excludedPhrase: 0 } : {}) };
  const unconf = new Map();
  const kept = [];
  for (const raw of Array.isArray(facts) ? facts : []) {
    const f = cleanFact(raw, topics);
    if (!f) { dropped.malformed++; continue; }
    const block = hostBlocked(f.sourceUrl, cfg.blocked);
    if (block === 'unparseable') { dropped.unparseable++; continue; }
    if (block) { dropped.blocked++; continue; }
    if (allow && !allow.some((d) => hostIn(hostOf(f.sourceUrl), d))) { dropped.notAllowedSite++; continue; }   // a lane with a site list: the host must be one of them (label boundary), whatever the search returned
    // A lane's own phrases (lanes.json skipPhrases) that mark what it must not hold, such as an action against a person: the fact is dropped and counted, nothing more is kept.
    if (skipPhrases.length) { const low = `${f.statement} \n ${f.quote}`.toLowerCase(); if (skipPhrases.some((p) => low.includes(p))) { dropped.excludedPhrase++; continue; } }
    const info = returned.get(canonUrl(f.sourceUrl));
    if (!info) { dropped.notReturned++; continue; }
    const texts = [f.statement, f.quote, f.personName, f.personTitle].filter(Boolean);
    if (texts.some((x) => EMAIL.test(x) || hasPhone(x))) { dropped.contactDetails++; continue; }
    if (mentionsSuppressed(suppression, texts, institutions, [f.sourceUrl])) { dropped.suppressedPerson++; continue; }
    const host = hostOf(f.sourceUrl);
    const own = !!bankSite && hostIn(host, bankSite);
    let sourceMatch;
    const onSec = hostIn(host, SEC_HOST);
    if (own) sourceMatch = 'own_site';
    else {
      const ciks = onSec ? ciksInUrl(f.sourceUrl) : [];
      const onFdic = hostIn(host, FDIC_HOST);
      const filt = onFdic ? fdicFilters(f.sourceUrl) : { present: false, readable: true, certs: [] };
      const certs = onFdic ? [...new Set([...certsInUrl(f.sourceUrl), ...filt.certs])] : [];
      // Every filer number the address carries must be confirmed for this bank; every certificate number must be this bank's.
      if (ciks.length) {
        const bad = ciks.filter((c) => !confirmed.has(c));
        if (bad.length) {
          dropped.filerNotConfirmed++;
          for (const cik of bad) {
            const u = unconf.get(cik) ?? { cik: padCik(cik), facts: 0, titles: [] };
            u.facts++;
            for (const r of results) if (hostIn(hostOf(r.url), SEC_HOST) && ciksInUrl(r.url).includes(cik) && r.title && u.titles.length < 3 && !u.titles.includes(String(r.title)) && !EMAIL.test(String(r.title)) && !hasPhone(String(r.title)) && !mentionsSuppressed(suppression, [r.title], institutions)) u.titles.push(String(r.title));
            unconf.set(cik, u);
          }
          continue;
        }
        sourceMatch = 'filer';
      } else if (onSec) sourceMatch = 'unconfirmed';   // on an SEC host only a confirmed filer counts; the name rule is not consulted
      else if (certs.some((c) => c !== cikNum(tie.cert))) { dropped.otherBank++; continue; }
      else if (filt.present && !filt.readable) sourceMatch = 'unconfirmed';   // a filter the code cannot fully read is not tied by name
      else if (certs.length) sourceMatch = 'cert';
      else sourceMatch = namedIn([...info.titles, ...info.snippets], tie) ? 'named' : 'unconfirmed';
    }
    // On sec.gov only a filing under a confirmed filer number counts at all (every other SEC page is unconfirmed).
    const primary = own || (onSec ? sourceMatch === 'filer' : sourceMatch !== 'unconfirmed' && hostIn(host, FDIC_HOST));
    if (f.topic === 'person' && !primary) { dropped.personNotPrimary++; continue; }   // a person is named only from the bank's own site or a filing of this bank
    kept.push({ id: `F${kept.length + 1}`, ...f, host, primary, sourceMatch, dateStatus: dateStatus(f.sourceDate, now, cfg, windowMonths), quoteCheck: quoteCheck(f.quote, info.snippets) });
  }
  return { kept, dropped, unconfirmedFilers: [...unconf.values()] };
}

// ---- The verdicts, computed in code -----------------------------------------------------------------------------------------------
const inRange = (n, lo, hi) => Number.isFinite(n) && Number.isFinite(lo) && Number.isFinite(hi) && n >= lo && n <= hi;
const trusted = (f) => f.quoteCheck === 'verified' || f.primary;   // a verdict never rests on a label nobody checked

// The price against the balance: from the two numbers when both are there and their ratio is believable (0.2 to 1.5; outside it the
// units were probably mixed, and the relation is treated as not stated), else as the source states it.
export function priceRelation(f, cfg) {
  if (f.priceUsd !== null && f.amountUsd !== null) {
    const ratio = f.priceUsd / f.amountUsd;
    if (ratio < 0.2 || ratio > 1.5) return 'not_stated';
    return ratio < cfg.parRatio ? 'below_balance' : 'at_balance';
  }
  return f.priceRelativeToBalance;
}

// ---- inBox: what the quote itself says -----------------------------------------------------------------------------------------------
// The labels the model puts on a fact (scope, amount, property type) are not trusted. "yes" needs a VERIFIED quote that itself carries the
// fact's amount and reads as one loan, not a category total. A fact labelled as a loan in the box that fails any of these is "possible".
const UNITS = { thousand: 1e3, k: 1e3, million: 1e6, mm: 1e6, m: 1e6, billion: 1e9, bn: 1e9, b: 1e9 };
export function amountMatches(text) {
  const out = [];
  for (const m of String(text ?? '').matchAll(/\$?\s*(\d[\d,]*(?:\.\d+)?)\s*(thousand|million|billion|mm|bn|k|m|b)?\b/gi)) {
    const n = Number(m[1].replace(/,/g, ''));
    if (Number.isFinite(n)) out.push({ value: n * (UNITS[(m[2] ?? '').toLowerCase()] ?? 1), start: m.index, end: m.index + m[0].length });
  }
  return out;
}
export const amountsIn = (text) => amountMatches(text).map((m) => m.value);

// "yes" needs the fact's amount and a SINGULAR loan noun in one clause, in a single-loan construction, and nothing in that clause that makes
// the amount a total. The totals check always runs and always wins; when in doubt the answer is "possible".
//   before the amount:  "a/one/the (adjectives) loan|relationship|credit facility|note (of|for|totaling|was ...) $6.2 million"
//   after the amount:   "a/the $6.2 million (adjectives) loan|relationship|credit facility|note"
const DET = '(?:a|an|one|the|this|that|single|each)';
const NOUN = '(?:loan|relationship|credit\\s+facility|note)';
const ADJ = '(?:(?!loans\\b|notes\\b|credits\\b|relationships\\b)[a-z-]+\\s+){0,3}?';
const BEFORE = new RegExp(`\\b${DET}\\s+${ADJ}${NOUN}\\s+((?:[a-z-]+\\s+){0,4}?)$`, 'i');
const AFTER = new RegExp(`^\\s*${ADJ}${NOUN}\\b`, 'i');
const AFTER_DET = new RegExp(`\\b${DET}\\s*$`, 'i');
const TOTALISH = /\b(?:loans|credits|notes|relationships|portfolio|aggregate|category|segment|overall|in total|totaled|totalled|increased|decreased|rose|fell|declined|grew|were)\b/i;
const CATEGORY_WORDS = /\b(?:portfolio|aggregate|category|segment|in total|overall)\b/i;
const LOANS_TOTAL = /\bloans\b.{0,80}\b(?:increased|decreased|totaled|totalled|were|rose|fell|declined|grew)\b/i;
const clauseAt = (q, start, end) => {
  const cuts = [0, ...[...q.matchAll(/;|,\s|\.\s|\.{3}|…|\s[-—]\s|[()]/g)].map((m) => m.index + m[0].length)];
  const ends = [...q.matchAll(/;|,\s|\.\s|\.{3}|…|\s[-—]\s|[()]/g)].map((m) => m.index);
  const from = Math.max(...cuts.filter((c) => c <= start));
  const to = Math.min(q.length, ...ends.filter((e) => e >= end));
  return { text: q.slice(from, to), start: start - from, end: end - from };
};
export function quoteReadsAsLoan(fact) {
  const q = String(fact.quote ?? '');
  const failed = [];
  if (fact.quoteCheck !== 'verified') failed.push('quote_not_verified');
  const occ = Number.isFinite(fact.amountUsd) ? amountMatches(q).filter((m) => Math.abs(m.value - fact.amountUsd) <= fact.amountUsd * 0.01) : [];
  if (!occ.length) { failed.push('amount_not_in_quote', 'no_single_loan_cue'); if (CATEGORY_WORDS.test(q) || LOANS_TOTAL.test(q)) failed.push('reads_as_category_total'); return failed; }
  let construct = false, total = false;
  for (const o of occ) {
    const c = clauseAt(q, o.start, o.end);
    const left = c.text.slice(0, c.start), right = c.text.slice(c.end);
    const bm = BEFORE.exec(left);
    const single = (bm && !TOTALISH.test(bm[1])) || (AFTER_DET.test(left) && AFTER.test(right));
    if (single) construct = true;
    if (TOTALISH.test(c.text)) total = true;
  }
  if (!construct) failed.push('no_single_loan_cue');
  if (total) failed.push('reads_as_category_total');
  return failed;
}

// `now` dates a fact that has no stored dateStatus (a document from before it was kept): never treated as in the window by default.
export function computeVerdicts({ facts: all, buybox = {}, cfg, now = new Date() }) {
  // Out-of-window and undated facts, and facts whose source is not confirmed as this bank's (or an older fact with no sourceMatch), are stored, never counted.
  const facts = all.filter((f) => sourceTied(f) && (f.dateStatus ?? dateStatus(f.sourceDate, now, cfg)) === 'ok');
  const sectors = (buybox.sectors?.include ?? []).map((s) => String(s).toLowerCase());
  const { minUsd, maxUsd } = buybox.loanSize ?? {};
  const labelled = facts.filter((f) => f.topic === 'problem_loan' && (f.scope === 'loan' || f.scope === 'relationship') && sectors.includes(f.propertyType ?? '') && inRange(f.amountUsd, minUsd, maxUsd));
  const rules = Object.fromEntries(labelled.map((f) => [f.id, quoteReadsAsLoan(f)]));
  const inBoxYes = labelled.filter((f) => rules[f.id].length === 0);
  const sales = facts.filter((f) => f.topic === 'sale');
  const discount = sales.filter((f) => priceRelation(f, cfg) === 'below_balance' && trusted(f));
  const par = sales.filter((f) => ['at_balance', 'above_balance'].includes(priceRelation(f, cfg)) && trusted(f));
  const decider = facts.filter((f) => f.topic === 'person' && f.primary && f.personName && decisionTitle(f.personTitle));
  const filers = facts.filter((f) => cfg.filingHosts.some((d) => hostIn(f.host, d)));
  return {
    verdicts: { inBox: inBoxYes.length ? 'yes' : labelled.length ? 'possible' : 'unclear', sellerBehavior: discount.length ? 'discount' : par.length ? 'par' : 'none_seen', decisionMaker: decider.length > 0, publishesFilings: filers.length > 0 },
    basis: { inBox: (inBoxYes.length ? inBoxYes : labelled).map((f) => f.id), inBoxRules: Object.fromEntries(Object.entries(rules).map(([id, failed]) => [id, failed.length ? failed : 'verified_quote_amount_single_loan'])),
      sellerBehavior: (discount.length ? discount : par).map((f) => f.id), decisionMaker: decider.map((f) => f.id), publishesFilings: filers.map((f) => f.id) },
  };
}

export const EMPTY_VERDICTS = Object.freeze({ inBox: 'unclear', sellerBehavior: 'none_seen', decisionMaker: false, publishesFilings: false });
const EMPTY_BASIS = () => ({ inBox: [], inBoxRules: {}, sellerBehavior: [], decisionMaker: [], publishesFilings: [] });

// The counts a stored document reports about its facts.
export const factCounts = (facts) => ({ kept: facts.length, verified: facts.filter((f) => f.quoteCheck === 'verified').length, unchecked: facts.filter((f) => f.quoteCheck === 'unchecked').length,
  primary: facts.filter((f) => f.primary && sourceTied(f)).length, unconfirmedSource: facts.filter((f) => !sourceTied(f)).length, outOfWindow: facts.filter((f) => f.dateStatus === 'outOfWindow').length, undated: facts.filter((f) => f.dateStatus === 'undated').length });

// ---- One bank: the paid call, then the stored document ------------------------------------------------------------------------------
// The paid call and its checks. Touches no store. Never throws. { ok: true, effort, model, costUsd, costAssumed, status, facts, ... } or
// { ok: false, reason, costUsd, costAssumed }. A call whose cost is not known (no usage.cost, a timeout, a drop after the request went
// out) is counted at cfg.assumedCallCostUsd, so the run's cap holds.
export async function callBank({ candidate, effort, cfg, buybox, now, apiKey, fetchImpl, sleep, lane = GENERAL_LANE }) {
  const bank = { institutions: candidate.institutions ?? [candidate.name, candidate.key], suppression: candidate.suppression ?? [], bankSite: candidate.site ?? null,
    tie: { longerNames: candidate.longerNames ?? [], cert: candidate.cert, names: candidate.names ?? [candidate.name, canonBank(candidate.name)], city: candidate.city ?? '', shared: !!candidate.sharedName, ciks: candidate.ciks ?? [], filerNames: candidate.filerNames ?? [] } };
  const allow = laneAllow(lane, candidate);
  const req = buildSweepRequest({ candidate, effort, cfg, buybox, now, lane });
  const r = await callAgent({ input: req.input, effort, maxSteps: laneSteps(lane, cfg), schema: schemaFor(lane.topics), name: 'sweep', ...(allow ? { allowDomains: allow } : { excludeDomains: cfg.blocked }), apiKey, fetchImpl, timeoutMs: cfg.timeoutMs, ...(sleep ? { sleep } : {}) });
  const assumed = r.costKnown === false;
  const costUsd = assumed ? cfg.assumedCallCostUsd : r.costUsd ?? 0;
  if (!r.ok) return { ok: false, reason: r.reason, costUsd, costAssumed: assumed };
  const answer = parseAnswer(r.text);
  if (!answer) return { ok: false, reason: 'invalid_output', costUsd, costAssumed: assumed };
  const base = { ok: true, effort, model: r.model, costUsd, costAssumed: assumed, searchResults: r.results.length };
  if (answer.identity !== 'identified') return { ...base, status: 'ambiguous', facts: [], dropped: {}, returned: 0, notFound: [] };   // "ambiguous", or anything else: no facts
  const { kept, dropped, unconfirmedFilers } = checkFacts({ facts: answer.facts, results: r.results, cfg, now, topics: lane.topics, allow, windowMonths: lane.windowMonths, skipPhrases: lane.skipPhrases ?? [], ...bank });
  const notFound = (Array.isArray(answer.notFound) ? answer.notFound : []).filter((t) => lane.topics.includes(t));
  return { ...base, status: 'ok', facts: kept, dropped, unconfirmedFilers, returned: answer.facts.length, notFound: [...new Set(notFound)] };
}

// ---- The stored document: one section per lane ----------------------------------------------------------------------------------------
// Top level as before lanes (key, name, date, verdicts, basis, checks, notFound, unconfirmedFilers, facts, history), so everything that
// reads a sweep keeps working; those fields now cover ALL lanes (facts is every lane's current facts, the verdicts are computed over them).
// `lanes` holds one section per lane: { askedAt, date, effort, model, status, window, costUsd, calls, costAssumed, notFound,
// unconfirmedFilers, checks, facts }. A new run REPLACES its own lane's section and never touches another lane's. A fact carries its
// `lane`; its id is F1, F2 ... for the general lane (as before) and <lane>.F1 ... for any other, so ids are unique across the file.
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const laneOrder = (ids) => [...ids].sort((a, b) => (a === GENERAL ? -1 : b === GENERAL ? 1 : a < b ? -1 : a > b ? 1 : 0));
const tagFacts = (facts, laneId) => facts.map((f) => ({ ...f, lane: laneId, id: laneId === GENERAL || String(f.id).startsWith(`${laneId}.`) ? f.id : `${laneId}.${f.id}` }));

// The sections of a stored document. A document from before lanes (no `lanes` map) is read as the general lane's, in memory only: its
// askedAt is its runAt (or its date), its facts take lane "general". Nothing is migrated; the next write stores the new shape.
function rawLanes(doc) {
  if (!isObj(doc)) return {};
  if (isObj(doc.lanes)) {
    return Object.fromEntries(Object.entries(doc.lanes).filter(([, s]) => isObj(s)).map(([id, s]) => [id, { ...s, facts: (Array.isArray(s.facts) ? s.facts : []).filter(isObj).map((f) => ({ ...f, lane: f.lane ?? id })) }]));
  }
  if (!Array.isArray(doc.facts)) return {};
  const askedAt = typeof doc.runAt === 'string' ? doc.runAt : doc.date ? `${doc.date}T00:00:00.000Z` : null;
  return { [GENERAL]: { askedAt, date: doc.date, effort: doc.effort, model: doc.model, status: doc.status, window: doc.window, costUsd: doc.costUsd, calls: doc.calls, costAssumed: doc.costAssumed, notFound: doc.notFound ?? [],
    unconfirmedFilers: doc.unconfirmedFilers ?? [], checks: doc.checks, facts: doc.facts.filter(isObj).map((f) => ({ ...f, lane: f.lane ?? GENERAL })) } };
}
// Was this lane asked for this bank, and when? (a stored document or null in, a lane's section or undefined out)
// A null-prototype map, so a lane named like an object member ("constructor") is never found by inheritance.
export const storedLanes = (doc) => Object.assign(Object.create(null), rawLanes(doc));
export const laneSection = (doc, laneId) => { const s = storedLanes(doc); return Object.hasOwn(s, laneId) ? s[laneId] : undefined; };

const mergeFilers = (sections) => {
  const by = new Map();
  for (const s of sections) for (const u of Array.isArray(s.unconfirmedFilers) ? s.unconfirmedFilers : []) {
    const e = by.get(u.cik) ?? { cik: u.cik, facts: 0, titles: [] };
    e.facts += Number(u.facts) || 0;
    for (const t of u.titles ?? []) if (e.titles.length < 3 && !e.titles.includes(t)) e.titles.push(t);
    by.set(u.cik, e);
  }
  return [...by.values()];
};

// The stored document for one bank, from this run's lane, the sections already stored for the other lanes, and the document it replaces
// (kept short in `history`: date, lane, effort, verdicts).
export function buildRecord({ candidate, lane = GENERAL_LANE, run, calls, buybox, cfg, now, prior = null }) {
  const costUsd = Math.round(calls.reduce((s, c) => s + c.costUsd, 0) * 1e6) / 1e6;
  const callList = calls.map((c) => ({ effort: c.effort, costUsd: c.costUsd, ...(c.costAssumed ? { costAssumed: true } : {}) }));
  const window = { from: windowFrom(now, lane.windowMonths), to: ymd(now), graceDays: cfg.windowGraceDays, months: lane.windowMonths };
  const unconfirmedFilers = Array.isArray(run.unconfirmedFilers) ? run.unconfirmedFilers : [];
  const mine = { askedAt: new Date(now).toISOString(), date: ymd(now), effort: run.effort, model: run.model, status: run.status, window, costUsd, calls: callList, costAssumed: calls.some((c) => c.costAssumed),
    notFound: run.notFound, unconfirmedFilers, checks: { returned: run.returned, dropped: run.dropped, ...factCounts(run.facts), searchResults: run.searchResults }, facts: tagFacts(run.facts, lane.id) };
  const sections = Object.assign(Object.create(null), storedLanes(prior), { [lane.id]: mine });
  // Facts age: each is dated again against its OWN lane's window as of this run, in the lane section too, so a verdict counts only facts in window now.
  for (const id of Object.keys(sections)) {
    const s = sections[id], months = Number(s.window?.months) || 12;
    const aged = s.facts.map((f) => ({ ...f, dateStatus: dateStatus(f.sourceDate, now, cfg, months) }));
    sections[id] = { ...s, facts: aged, checks: { ...(s.checks ?? {}), ...factCounts(aged) } };
  }
  const ids = laneOrder(Object.keys(sections));
  // The union holds one copy of a fact (same source page, same quote, same topic) that two lanes both returned: the lane that comes first.
  // Each lane section keeps its own copy.
  const first = new Map(), facts = [];
  for (const id of ids) for (const f of sections[id].facts) {
    const k = [canonUrl(f.sourceUrl), normText(f.quote), f.topic].join(' | ');
    if (first.has(k) && first.get(k) !== id) continue;
    first.set(k, id); facts.push(f);
  }
  const { verdicts, basis } = computeVerdicts({ facts, buybox, cfg, now });
  const sum = (f) => ids.reduce((s, id) => s + (Number(f(sections[id])) || 0), 0);
  const dropped = {};
  for (const id of ids) for (const [k, n] of Object.entries(sections[id].checks?.dropped ?? {})) dropped[k] = (dropped[k] ?? 0) + (Number(n) || 0);
  const found = new Set(facts.map((f) => f.topic));
  const notFound = [...new Set(ids.flatMap((id) => (Array.isArray(sections[id].notFound) ? sections[id].notFound : [])))].filter((t) => !found.has(t));
  const history = [...(prior && typeof prior === 'object' && prior.date ? [{ date: prior.date, lane: typeof prior.lane === 'string' ? prior.lane : GENERAL, effort: prior.effort, verdicts: prior.verdicts }] : []), ...(Array.isArray(prior?.history) ? prior.history : [])].slice(0, HISTORY_MAX);
  return {
    _note: INTERNAL_NOTE, key: candidate.key, cert: String(candidate.cert), name: candidate.name, city: candidate.city ?? '', state: candidate.state ?? '',
    date: ymd(now), runAt: new Date(now).toISOString(), lane: lane.id, window, effort: run.effort, model: run.model, status: ids.some((id) => sections[id].status === 'ok') ? 'ok' : run.status,
    costUsd, calls: callList, costAssumed: calls.some((c) => c.costAssumed),
    verdicts, basis, notFound, unconfirmedFilers: mergeFilers(ids.map((id) => sections[id])),
    checks: { returned: sum((s) => s.checks?.returned), dropped, ...factCounts(facts), searchResults: sum((s) => s.checks?.searchResults) },
    facts, lanes: Object.fromEntries(ids.map((id) => [id, sections[id]])), history,
  };
}

// Writes one bank's document, merging history from the stored one. No paid call here, so the platform may retry it on a conflict. The
// suppression list is read again HERE, not taken from the start of the run: a person deleted while the run was in flight is dropped from
// what is about to be stored (this run's facts AND the other lanes' stored ones), and the verdicts and counts are recomputed. A stored
// document that is not usable (corrupt) is replaced and its history starts over.
export function storeBank({ dir, candidate, lane = GENERAL_LANE, run, calls, buybox, cfg, now }) {
  let prior = null;
  try { prior = readSweep({ dir, key: candidate.key }); } catch { prior = null; }
  const suppression = readJson(join(dir, 'suppression.json'), { entries: [] }).entries ?? [];
  const insts = candidate.institutions ?? [candidate.name, candidate.key];
  const hit = (f) => mentionsSuppressed(suppression, [f.statement, f.quote, f.personName, f.personTitle].filter(Boolean), insts, [f.sourceUrl]);
  const people = suppression.some((e) => e?.type === 'person');
  let fresh = run;
  if (run.status === 'ok' && people) {
    const facts = run.facts.filter((f) => !hit(f));
    if (facts.length !== run.facts.length) fresh = { ...run, facts, dropped: { ...run.dropped, suppressedPerson: (run.dropped.suppressedPerson ?? 0) + run.facts.length - facts.length } };
  }
  if (run.status === 'ok' && people && Array.isArray(run.unconfirmedFilers)) {
    fresh = { ...fresh, unconfirmedFilers: run.unconfirmedFilers.map((u) => ({ ...u, titles: u.titles.filter((t) => !mentionsSuppressed(suppression, [t], insts)) })) };
  }
  let base = prior;
  if (people && prior) {
    const secs = storedLanes(prior);
    for (const [id, s] of Object.entries(secs)) {
      const facts = s.facts.filter((f) => !hit(f));
      if (facts.length !== s.facts.length) secs[id] = { ...s, facts, checks: { ...(s.checks ?? {}), ...factCounts(facts) } };
    }
    base = { ...prior, lanes: secs };
  }
  const rec = buildRecord({ candidate, lane, run: fresh, calls, buybox, cfg, now, prior: base });
  writeJson(sweepPath(dir, candidate.key), rec);
  audit(dir, { type: 'sweep_bank', key: candidate.key, lane: lane.id, status: rec.status, kept: rec.checks.kept, effort: rec.effort, costUsd: rec.costUsd });
  return rec;
}

// ---- Choosing banks --------------------------------------------------------------------------------------------------------------
const posInt = (v, name) => { if (v === undefined || v === null || v === '') return undefined; const n = Number(v); if (!Number.isInteger(n) || n < 1) throw new Error(`${name} must be a whole number of 1 or more.`); return n; };

// Validates a job's or a command's options. Throws a message a person can read.
export function sweepParams(p = {}) {
  const out = {};
  if (p.candidate !== undefined && p.candidate !== null && p.candidate !== '') { if (!/^fdic:\d{1,10}$/.test(String(p.candidate))) throw new Error(`"${p.candidate}" is not a bank key. Keys look like fdic:<CERT>.`); out.candidate = String(p.candidate); }
  if (p.tier !== undefined && p.tier !== null && p.tier !== '') { if (!['A', 'B'].includes(String(p.tier).toUpperCase())) throw new Error('tier must be A or B.'); out.tier = String(p.tier).toUpperCase(); }
  const limit = posInt(p.limit, 'limit'); if (limit) out.limit = limit;
  if (p.effort !== undefined && p.effort !== null && p.effort !== '') { if (!EFFORTS.includes(String(p.effort))) throw new Error(`effort must be ${EFFORTS.join(' or ')}.`); out.effort = String(p.effort); }
  if (p.escalate !== undefined && p.escalate !== null) out.escalate = p.escalate === true || p.escalate === 'true';
  if (p.lane !== undefined && p.lane !== null && p.lane !== '') { if (typeof p.lane !== 'string' || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(p.lane) || p.lane.length > 40) throw new Error('lane must be a lane id: lower-case letters, digits and hyphens.'); out.lane = p.lane; }
  if (p.force !== undefined && p.force !== null) out.force = p.force === true || p.force === 'true';
  return out;
}

// A principal's decision on a bank, as the candidate list reads it (src/candidates.mjs listCandidates): a bank dismissed (and with no
// new signal since) or snoozed (until its date) is not swept by default. A promoted bank stays in.
const heldBack = (it, d, today) => (d?.status === 'dismissed' ? !(it.signals ?? []).some((s) => !(d.signalIds ?? []).includes(s.id)) : d?.status === 'snoozed' ? today < d.until : false);

// The banks a run covers, in order, each as the small record the run needs (no score, no profile): key, cert, name, city, state, the
// bank's own site, and the names a suppression entry may know it by. An explicit candidate is that bank alone (it must be in the latest
// list and not suppressed). By default: Tier A (or the tier asked for), from a list that is not provisional, not suppressed, not
// dismissed or snoozed, scored at the latest period, highest score first, up to the limit. Throws a readable message; nothing is spent here.
export function selectBanks({ dir, params, cfg, now = new Date() }) {
  const latest = readJson(join(dir, 'candidates', 'latest.json'), null);
  if (!latest) throw new Error('No candidate list yet. Run: outbound score run');
  const aliases = readJson(join(dir, 'candidates', 'aliases.json'), {});
  const decisions = readJson(join(dir, 'candidates', 'decisions.json'), {});
  const institutions = readJson(join(dir, 'sources', 'fdic', 'institutions.json'), {});
  const suppression = readJson(join(dir, 'suppression.json'), { entries: [] }).entries ?? [];
  const filers = loadFilers(dir);   // a missing file means no filer is confirmed for anyone
  const activeCanon = new Map();
  for (const i of Object.values(institutions ?? {})) if (i?.status === 'active' && i.NAME) { const c = canonBank(i.NAME); activeCanon.set(c, [...(activeCanon.get(c) ?? []), String(i.CERT)]); }
  const allNames = Object.values(institutions ?? {}).filter((i) => i?.NAME).map((i) => ({ cert: String(i.CERT), canon: canonBank(i.NAME), forms: [...new Set([norm(i.NAME), canonBank(i.NAME)])] }));   // inactive ones too: a failed bank's name is on FDIC failed-bank pages
  // The normalized names of OTHER institutions, active or not, (another certificate, not the same canonical name) that contain one of this bank's name
  // forms as a whole-word proper substring: "Zephyr Test Bank and Trust" for "Zephyr Test Bank". A mention inside one of them is not this bank.
  const longerOf = (it, names) => {
    const mine = [...new Set(names.map(norm).filter((n) => n.length >= 3))];
    const out = new Set();
    for (const o of allNames) if (o.cert !== String(it.cert) && o.canon !== canonBank(it.name)) for (const f of o.forms) if (f && mine.some((m) => f !== m && ` ${f} `.includes(` ${m} `))) out.add(f);
    return [...out].filter((f) => !mine.includes(f));
  };
  const items = Array.isArray(latest.items) ? latest.items : [];
  const small = (it) => {
    const names = [...new Set([it.name, ...(aliases[it.key] ?? [])].flatMap((n) => (n ? [n, canonBank(n)] : [])).filter(Boolean))];
    const conf = Object.entries(filers?.[it.key]?.ciks ?? {}).filter(([, d]) => d?.status === 'confirmed');
    return { key: it.key, cert: String(it.cert), name: it.name, city: it.city ?? '', state: it.state ?? '', site: bankHost(it.website ?? institutions?.[String(it.cert)]?.WEBADDR),
      names, institutions: [...new Set([...names, it.key])], suppression,
      ciks: conf.map(([c]) => c), filerNames: [...new Set(conf.map(([, d]) => d.filer).filter((n) => typeof n === 'string' && n))],
      sharedName: (activeCanon.get(canonBank(it.name)) ?? []).some((c) => c !== String(it.cert)), longerNames: longerOf(it, names) };
  };
  if (params.candidate) {
    const it = items.find((i) => i.key === params.candidate);
    if (!it) throw new Error(`No candidate "${params.candidate}" in the latest list.`);
    if (suppressedBy(it, suppression, aliases)) throw new Error('That bank is suppressed. It is not swept.');
    return [small(it)];
  }
  if (latest.provisional) throw new Error('The candidate list is provisional (the buy box has [CONFIRM] values), so the default selection is refused. Name a bank with --candidate, or have a principal fill the buy box and run scoring.');
  const tier = params.tier ?? 'A';
  const limit = params.scan ?? Math.min(params.limit ?? cfg.defaultLimit, cfg.maxLimit);   // `scan`: how many to look at when the run checks which are due (sweepRun)
  const today = ymd(now);
  return items.filter((i) => i.tier === tier && i.latestRepdte === latest.latestRepdte && !suppressedBy(i, suppression, aliases) && !heldBack(i, decisions[i.key], today))
    .sort((a, b) => (b.score - a.score) || (String(a.cert) < String(b.cert) ? -1 : 1)).slice(0, limit).map(small);
}

// ---- The run ---------------------------------------------------------------------------------------------------------------------
const bump = (o, k) => { o[k] = (o[k] ?? 0) + 1; };
const round6 = (n) => Math.round(n * 1e6) / 1e6;

// The lane a run uses, or a plain reason it cannot run (nothing is requested). `lanes` is the checked list from lanes.json.
export function resolveLane({ params = {}, lanes, blocked = [] }) {
  let list = lanes;
  if (!list) { try { list = loadLanes(undefined, { topics: TOPICS, blocked }); } catch (e) { return { ok: false, reason: 'lanes_invalid', detail: `${String(e?.message ?? e)} Nothing was requested.` }; } }
  return pickLane(list, params.lane);
}

// The run, for any store. `select()` returns the banks (a read, no spend); `write(key, fn)` runs fn(dir) where one bank's document may be
// written (the CLI: the data folder; the platform: one unit of work over that one path and the suppression list); `readPrior(key)` reads
// one bank's stored document (or null) for the already-asked check. One run covers ONE lane (default general). A bank whose lane is not
// due (never asked, or askedAt + cadenceDays has passed) is skipped with no paid call, unless params.force; skipped pairs are counted.
// The lane's spend in this run is capped by the smaller of its maxCostUsdPerRun and models.json sweep.maxCostUsd. The cap is checked before
// each call, so a run can exceed it by at most one call. Each bank is paid for, then written at once, so a
// failure later in the run never loses a bank already paid for; one bank's failure (a call, a corrupt prior document, a write conflict)
// is counted and the run goes on. Never throws once the options are valid and the banks selected. An unknown or disabled lane, an
// unusable lanes.json or a missing key returns at once, before anything is requested.
export async function sweepRun({ select, write, readPrior, lanes, models, buybox, params = {}, env = process.env, fetchImpl = globalThis.fetch, now = new Date(), sleep, dryRun = false }) {
  const cfg = sweepConfig(models);
  const p = sweepParams(params);
  const picked = resolveLane({ params: p, lanes, blocked: cfg.blocked });
  if (!picked.ok) return { ok: false, reason: picked.reason, detail: picked.detail, selected: 0, swept: 0, failed: 0, costUsd: 0 };
  const lane = picked.lane;
  const effort = p.effort ?? laneEffort(lane, cfg);
  if (!dryRun && !env?.PERPLEXITY_API_KEY) return { ok: false, reason: 'missing_perplexity_key', detail: 'The sweep needs PERPLEXITY_API_KEY. Nothing was requested.', selected: 0, swept: 0, failed: 0, costUsd: 0 };
  if (p.escalate && lane.id !== GENERAL) return { ok: false, reason: 'escalate_general_only', detail: `--escalate (the medium-effort rerun) is for the "${GENERAL}" lane only; it is not available for "${lane.id}". Nothing was requested.`, selected: 0, swept: 0, failed: 0, costUsd: 0 };
  // The limit counts banks that are DUE, not banks looked at: unless the run is forced (or names one bank), the default selection looks at
  // more banks than the limit (ten times the limit, at least the limit and at most 200) and the first `wanted` due ones, in the usual
  // order, are swept. So a repeated run moves on to banks not yet asked instead of meeting the same ones again. Reads only, no paid call.
  const wanted = p.candidate ? 1 : Math.min(p.limit ?? cfg.defaultLimit, cfg.maxLimit);
  const scan = dryRun || p.force || p.candidate || !readPrior ? null : Math.max(wanted, Math.min(wanted * 10, 200));
  const banks = await select({ params: scan ? { ...p, scan } : p, cfg, now });
  if (dryRun) {
    const c = banks[0];
    if (!c) return { ok: true, dryRun: true, lane: lane.id, selected: 0, request: null, costUsd: 0 };
    return { ok: true, dryRun: true, lane: lane.id, selected: banks.length, bank: { key: c.key, name: c.name }, request: buildSweepRequest({ candidate: c, effort, cfg, buybox, now, lane }), costUsd: 0 };
  }
  const apiKey = env.PERPLEXITY_API_KEY;
  const laneCap = lane.maxCostUsdPerRun ?? Infinity;   // null: the lane has no cap of its own and follows models.json sweep.maxCostUsd
  const limitUsd = Math.min(cfg.maxCostUsd, laneCap);
  const res = { ok: true, lane: lane.id, selected: banks.length, skippedNotDue: 0, skippedNoSite: 0, swept: 0, ambiguous: 0, failed: 0, writeFailed: 0, escalated: 0, stoppedForCost: false, stoppedForLaneCap: false, notRun: 0, costUsd: 0, maxCostUsd: cfg.maxCostUsd, laneMaxCostUsd: lane.maxCostUsdPerRun, costAssumed: 0, effort,
    factsKept: 0, factsDropped: 0, filerNotConfirmed: 0, banksWithUnconfirmedFilers: 0, failures: {}, verdicts: { inBox: {}, sellerBehavior: {}, decisionMaker: {}, publishesFilings: {} } };
  // The already-asked check and the site check: reads only, no paid call.
  const todo = [];
  let looked = 0;
  for (const c of banks) {
    if (todo.length >= wanted) break;
    looked++;
    if (!p.force && readPrior) {
      let doc = null;
      try { doc = await readPrior(c.key); } catch { doc = null; }   // an unreadable document is replaced by the next write, so the pair is due
      if (!laneDue(laneSection(doc, lane.id), lane, now)) { res.skippedNotDue++; continue; }
    }
    if (lane.sites && laneAllow(lane, c).length === 0) { res.skippedNoSite++; continue; }   // the lane reads only the bank's own site and the bank has none
    todo.push(c);
  }
  res.selected = looked;
  const spent = () => { if (res.costUsd >= laneCap) res.stoppedForLaneCap = true; return res.costUsd >= limitUsd; };
  for (const [i, c] of todo.entries()) {
    if (spent()) { res.stoppedForCost = true; res.notRun = todo.length - i; break; }
    try {
      const call = (e) => callBank({ candidate: c, effort: e, cfg, buybox, now, apiKey, fetchImpl, sleep, lane });
      const calls = [];
      let run = await call(effort);
      calls.push({ effort, costUsd: run.costUsd, costAssumed: run.costAssumed }); res.costUsd += run.costUsd; if (run.costAssumed) res.costAssumed++;
      if (!run.ok) { res.failed++; bump(res.failures, run.reason); continue; }
      if (p.escalate && lane.id === GENERAL && effort === 'low' && run.status === 'ok' && computeVerdicts({ facts: run.facts, buybox, cfg, now }).verdicts.publishesFilings) {   // the rerun is the same invocation's: the due check does not block it
        if (spent()) res.stoppedForCost = true;
        else {
          const second = await call('medium');
          calls.push({ effort: 'medium', costUsd: second.costUsd, costAssumed: second.costAssumed }); res.costUsd += second.costUsd; if (second.costAssumed) res.costAssumed++;
          if (second.ok) { run = second; res.escalated++; } else bump(res.failures, `escalation_${second.reason}`);
        }
      }
      const rec = await write(c.key, (dir) => storeBank({ dir, candidate: c, lane, run, calls, buybox, cfg, now }));
      if (run.status === 'ambiguous') { res.ambiguous++; continue; }
      res.swept++;
      const mine = rec.lanes?.[lane.id]?.checks ?? rec.checks;   // this lane's counts, not the whole file's
      res.factsKept += mine.kept; res.factsDropped += Object.values(mine.dropped ?? {}).reduce((s, n) => s + n, 0);
      res.filerNotConfirmed += mine.dropped?.filerNotConfirmed ?? 0; if ((rec.lanes?.[lane.id]?.unconfirmedFilers ?? rec.unconfirmedFilers)?.length) res.banksWithUnconfirmedFilers++;
      for (const [k, v] of Object.entries(rec.verdicts)) bump(res.verdicts[k], String(v));
    } catch (e) { res.writeFailed++; bump(res.failures, 'write_failed'); }
  }
  res.costUsd = round6(res.costUsd);
  res.ok = res.failed === 0 && res.writeFailed === 0;
  return res;
}

// The command line's run, over a data folder on disk: every bank is written as soon as it is paid for.
export const runSweep = (o) => sweepRun({ ...o, select: (a) => selectBanks({ dir: o.dir, ...a }), write: async (key, fn) => fn(o.dir), readPrior: async (key) => readSweep({ dir: o.dir, key }) });

// The platform's run: the banks are chosen in a read-only unit of work, every paid call is made outside any unit of work, and each bank
// is written in its own unit of work over its one document and the suppression list, read afresh there (no paid call inside, so a
// conflict may be retried once). The already-asked check reads that one bank's document in its own read-only unit of work.
export const runSweepOn = ({ client, ...o }) => sweepRun({ ...o,
  select: async (a) => (await client.unitOfWork(LOADS.sweepSelect, (dir) => selectBanks({ dir, ...a }), { retries: 1 })).result,
  readPrior: async (key) => (await client.unitOfWork([sweepRel(key)], (dir) => readSweep({ dir, key }), { retries: 1 })).result,
  write: async (key, fn) => (await client.unitOfWork([sweepRel(key), 'suppression.json'], (dir) => fn(dir), { retries: 1 })).result });

// A job's stored result: counts, verdict counts and cost. No bank name, key, certificate number or fact.
export const sweepSummary = (r) => (r.reason ? { reason: r.reason } : { lane: r.lane, selected: r.selected, skippedNotDue: r.skippedNotDue, skippedNoSite: r.skippedNoSite, swept: r.swept, ambiguous: r.ambiguous, failed: r.failed, writeFailed: r.writeFailed, escalated: r.escalated, stoppedForCost: r.stoppedForCost, stoppedForLaneCap: r.stoppedForLaneCap, notRun: r.notRun,
  effort: r.effort, factsKept: r.factsKept, factsDropped: r.factsDropped, filerNotConfirmed: r.filerNotConfirmed, banksWithUnconfirmedFilers: r.banksWithUnconfirmedFilers, costAssumed: r.costAssumed, failures: r.failures, verdicts: r.verdicts, costUsd: r.costUsd, maxCostUsd: r.maxCostUsd, laneMaxCostUsd: r.laneMaxCostUsd });

// The stored document in words, for `outbound sweep show`.
export function renderSweep(rec) {
  const allSecs = Object.values(storedLanes(rec));
  const total = allSecs.reduce((s, x) => s + (Number(x.costUsd) || 0), 0);
  const costText = allSecs.length > 1 ? `$${total.toFixed(4)} across ${allSecs.length} lanes (last run $${rec.costUsd.toFixed(4)})` : `$${rec.costUsd.toFixed(4)}`;
  const L = [`${rec.name} (${rec.key}), swept ${rec.date} at ${rec.effort} effort, model ${rec.model || 'unreported'}, cost ${costText}${rec.costAssumed ? ' (assumed: the exact cost was not reported)' : ''}`, rec._note, ''];
  const secs = storedLanes(rec);
  if (Object.keys(secs).length) L.push(`Lanes asked: ${laneOrder(Object.keys(secs)).map((id) => `${id} ${String(secs[id].askedAt ?? secs[id].date ?? 'unknown date').slice(0, 10)}${secs[id].status === 'ambiguous' ? ' (ambiguous)' : ''}`).join('; ')}. The verdicts below cover the current facts of every lane.`, '');
  if (rec.status === 'ambiguous') return [...L, 'The agent could not tell this bank apart from another of the same name, and stopped. No facts.'].join('\n');
  if ((rec.facts ?? []).some((f) => !f.sourceMatch)) L.push('This record was stored before sources were checked against the bank. Its verdicts may rest on facts that no longer count. Sweep this bank again.', '');
  const v = rec.verdicts;
  L.push(`In the buy box: ${v.inBox}${v.inBox === 'possible' ? ' (labelled so, but no verified quote shows one loan and its amount)' : ''}. Seller behavior: ${v.sellerBehavior}. Decision maker named from a primary source: ${v.decisionMaker ? 'yes' : 'no'}. Publishes securities filings: ${v.publishesFilings ? 'yes' : 'no'}.`);
  L.push(`Facts kept ${rec.checks.kept} of ${rec.checks.returned} (${rec.checks.verified} quotes verified, ${rec.checks.unchecked} unchecked, ${rec.checks.primary} from primary sources, ${rec.checks.outOfWindow ?? 0} out of the window, ${rec.checks.undated ?? 0} undated: those count toward no verdict). Dropped: ${Object.entries(rec.checks.dropped).filter(([, n]) => n).map(([k, n]) => `${k} ${n}`).join(', ') || 'none'}.`, '');
  for (const f of rec.facts) L.push(`${f.id} [${f.topic}/${f.scope}] ${f.statement}${f.amountUsd ? ` ($${f.amountUsd.toLocaleString('en-US')})` : ''}${f.personName ? ` (${f.personName}, ${f.personTitle ?? ''})` : ''}\n    ${f.sourceDate || 'undated'}${f.dateStatus && f.dateStatus !== 'ok' ? ` (${f.dateStatus})` : ''} ${f.primary ? 'PRIMARY' : 'secondary'}${sourceTied(f) ? '' : ' SOURCE NOT CONFIRMED AS THIS BANK\'S (counts toward no verdict)'} quote ${f.quoteCheck}: ${f.sourceUrl}`);
  if (rec.unconfirmedFilers?.length) {
    L.push('', 'SEC filers cited but not confirmed for this bank (their facts were dropped; an SEC filing counts only for a filer a principal has confirmed):');
    for (const u of rec.unconfirmedFilers) L.push(`  CIK ${u.cik}: ${u.facts} fact(s) dropped${u.titles?.length ? `; titles returned: ${u.titles.map((t) => `"${t}"`).join('; ')}` : ''}\n    If it is this bank's filer (usually its holding company), confirm it: outbound filers confirm --bank ${rec.key} --cik ${Number(u.cik)} --by NAME`);
    L.push('  Then re-run the sweep for this bank: outbound sweep run --candidate ' + rec.key);
  }
  if (rec.notFound.length) L.push('', `Not found: ${rec.notFound.join(', ')}.`);
  return L.join('\n');
}
