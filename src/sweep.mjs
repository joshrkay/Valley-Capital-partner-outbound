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
import { suppressedPerson } from './guard.mjs';
import { callAgent, EFFORTS } from './retrieval/perplexity-agent.mjs';

export const INTERNAL_NOTE = 'Internal: for the firm\'s principals only. It is never sent to anyone and never given to the drafter or the briefer. These are leads found on public pages by a search agent, not verified findings: a principal reads the source before relying on any of them. The verdicts are computed in code from the kept facts, never taken from the model.';
export const TOPICS = Object.freeze(['problem_loan', 'sale', 'charge_off', 'owned_real_estate', 'person', 'event']);
export const SCOPES = Object.freeze(['loan', 'relationship', 'category']);
export const PRICE_RELATIONS = Object.freeze(['below_balance', 'at_balance', 'above_balance', 'not_stated']);
export const REPUBLISHERS = Object.freeze(['bankregreports.com', 'ibanknet.com']);
export const SEC_HOST = 'sec.gov';
export const FDIC_HOST = 'fdic.gov';
const HISTORY_MAX = 5;
const DECISION_TITLE = [/\bchief\s+credit\b/i, /\bchief\s+lending\b/i, /\bspecial\s+assets\b/i, /\bworkouts?\b/i];
const EMAIL = /[^\s@]+@[^\s@]+\.[a-z]{2,}/i;
const PHONE = /(?:\+?1[-. ]?)?\(?\b\d{3}\)?[-. ]\d{3}[-. ]\d{4}\b/;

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

// ---- The rules -------------------------------------------------------------------------------------------------------------------
export function sweepConfig(models = {}) {
  const c = models.sweep ?? {};
  const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
  const list = (v) => (Array.isArray(v) ? v.map((x) => String(x).trim().toLowerCase()).filter(Boolean) : []);
  return {
    effort: EFFORTS.includes(c.effort) ? c.effort : 'low', maxSteps: Math.trunc(num(c.maxSteps, 6)), timeoutMs: num(c.timeoutMs, 180000), maxCostUsd: num(c.maxCostUsd, 1),
    defaultLimit: Math.trunc(num(c.defaultLimit, 10)), maxLimit: Math.trunc(num(c.maxLimit, 50)), parRatio: num(c.parRatio, 0.99),
    blocked: [...new Set([...list(models.research?.fetchBlockedDomains), ...REPUBLISHERS, ...list(c.republisherDomains), ...list(c.excludeDomains)])],
    filingHosts: [...new Set([SEC_HOST, ...list(c.filingHosts)])],
  };
}

// ---- The request -----------------------------------------------------------------------------------------------------------------
const ymd = (d) => new Date(d).toISOString().slice(0, 10);
export function windowFrom(now) { const d = new Date(now); d.setUTCMonth(d.getUTCMonth() - 12); return ymd(d); }

const FACT_PROPS = {
  topic: { type: 'string', enum: [...TOPICS] },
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
};
export const SWEEP_SCHEMA = Object.freeze({
  type: 'object', additionalProperties: false, required: ['identity', 'facts', 'notFound'],
  properties: {
    identity: { type: 'string', enum: ['identified', 'ambiguous'] },
    facts: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['topic', 'scope', 'statement', 'sourceUrl', 'sourceDate', 'quote'], properties: FACT_PROPS } },
    notFound: { type: 'array', items: { type: 'string', enum: [...TOPICS] } },
  },
});

export function buildSweepPrompt({ candidate, now, buybox = {} }) {
  const sectors = (buybox.sectors?.include ?? []).join(', ') || 'hospitality, multifamily, retail';
  const where = [candidate.city, candidate.state].map((x) => String(x ?? '').trim()).filter(Boolean).join(', ');
  return [
    `Bank: ${candidate.name}${where ? `, ${where}` : ''}. FDIC certificate number ${candidate.cert}.`,
    'Several banks share a name. Confirm that every source you use is about this exact bank (the certificate number, the city and state, or the bank\'s own site or filing). If you cannot tell it apart from another bank of the same or a similar name, set identity to "ambiguous", return no facts and stop.',
    `Task: find what this bank has disclosed publicly between ${windowFrom(now)} and ${ymd(now)}. Report FACTS ONLY. Give no opinion, no ranking, no yes or no verdict and no summary of whether the bank is a seller or a good prospect. Each fact has: topic, scope, statement, sourceUrl, sourceDate (the date of the document, YYYY-MM-DD) and quote (a short verbatim excerpt from that page that supports the statement). Use only URLs that your searches returned.`,
    'Topics:',
    '- problem_loan: a specific non-accrual, classified, criticized, substandard or past-due commercial real estate loan or relationship. scope "loan" or "relationship" only when the source describes that one loan or borrower relationship; a bank-wide or portfolio total is scope "category". Put the balance in amountUsd (a number in US dollars) and the property type in propertyType (one of ' + sectors + ', office, industrial, land, mixed_use, other), using hospitality for hotels, motels and short-term rental portfolios.',
    '- sale: loans held for sale, or a sale of loans or notes. Put the amount in amountUsd. If the source states the price, put it in priceUsd; set priceRelativeToBalance to below_balance, at_balance or above_balance only when the source itself states or plainly shows it, otherwise not_stated.',
    '- charge_off: a charge-off or a specific reserve on a named loan or relationship (scope loan or relationship), or on a category.',
    '- owned_real_estate: real estate the bank has taken in (foreclosed, other real estate owned), added in the period.',
    '- person: the chief executive officer, the president, the chief credit officer, the chief lending officer and the head of special assets or workout. Name and title only, in personName and personTitle, from the bank\'s own site or a filing.',
    '- event: a merger or acquisition, a regulatory order, a capital raise, or a change among the senior credit managers.',
    'Rules: professional information only. No email addresses, phone numbers or home addresses. Do not use LinkedIn or any people-data or contact-lookup site. If you cannot find a topic, do not infer it: leave it out and list the topic in notFound. A figure in a fact must be a figure printed in the source.',
  ].join('\n');
}

export function buildSweepRequest({ candidate, effort, cfg, buybox, now }) {
  const input = buildSweepPrompt({ candidate, now, buybox });
  const deny = cfg.blocked.slice(0, 20);
  return { effort, input, tools: [{ type: 'web_search', filters: { search_domain_filter: deny.map((d) => `-${d}`) } }, { type: 'fetch_url' }], max_steps: cfg.maxSteps,
    response_format: { type: 'json_schema', json_schema: { name: 'sweep', schema: SWEEP_SCHEMA } } };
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
function cleanFact(f) {
  if (!f || typeof f !== 'object' || Array.isArray(f)) return null;
  if (!TOPICS.includes(f.topic) || !SCOPES.includes(f.scope)) return null;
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

// The checks, in code, after the model returns. Returns the kept facts (numbered F1, F2, ...) and what was dropped and why.
export function checkFacts({ facts, results, cfg, bankSite = null, suppression = [] }) {
  const returned = new Map();
  for (const r of results) { const k = canonUrl(r.url); returned.set(k, [...(returned.get(k) ?? []), r.snippet]); }
  const dropped = { malformed: 0, blocked: 0, unparseable: 0, notReturned: 0, contactDetails: 0, suppressedPerson: 0 };
  const kept = [];
  for (const raw of Array.isArray(facts) ? facts : []) {
    const f = cleanFact(raw);
    if (!f) { dropped.malformed++; continue; }
    const block = hostBlocked(f.sourceUrl, cfg.blocked);
    if (block === 'unparseable') { dropped.unparseable++; continue; }
    if (block) { dropped.blocked++; continue; }
    if (!returned.has(canonUrl(f.sourceUrl))) { dropped.notReturned++; continue; }
    if ([f.statement, f.quote, f.personName, f.personTitle].some((x) => x && (EMAIL.test(x) || PHONE.test(x)))) { dropped.contactDetails++; continue; }
    if (f.personName && suppressedPerson(suppression, f.personName)) { dropped.suppressedPerson++; continue; }
    const host = hostOf(f.sourceUrl);
    const primary = hostIn(host, SEC_HOST) || hostIn(host, FDIC_HOST) || (bankSite ? hostIn(host, bankSite) : false);
    kept.push({ id: `F${kept.length + 1}`, ...f, host, primary, quoteCheck: quoteCheck(f.quote, returned.get(canonUrl(f.sourceUrl))) });
  }
  return { kept, dropped };
}

// ---- The verdicts, computed in code -----------------------------------------------------------------------------------------------
const inRange = (n, lo, hi) => Number.isFinite(n) && Number.isFinite(lo) && Number.isFinite(hi) && n >= lo && n <= hi;

export function computeVerdicts({ facts, buybox = {}, cfg }) {
  const sectors = (buybox.sectors?.include ?? []).map((s) => String(s).toLowerCase());
  const { minUsd, maxUsd } = buybox.loanSize ?? {};
  const inBox = facts.filter((f) => f.topic === 'problem_loan' && (f.scope === 'loan' || f.scope === 'relationship') && sectors.includes(f.propertyType ?? '') && inRange(f.amountUsd, minUsd, maxUsd));
  const sales = facts.filter((f) => f.topic === 'sale');
  const relation = (f) => (f.priceUsd !== null && f.amountUsd !== null ? (f.priceUsd < f.amountUsd * cfg.parRatio ? 'below_balance' : 'at_balance') : f.priceRelativeToBalance);
  const rels = sales.map(relation);
  const discount = sales.filter((f, i) => rels[i] === 'below_balance');
  const par = sales.filter((f, i) => rels[i] === 'at_balance' || rels[i] === 'above_balance');
  const decider = facts.filter((f) => f.topic === 'person' && f.primary && f.personName && DECISION_TITLE.some((re) => re.test(f.personTitle ?? '')));
  const filers = facts.filter((f) => cfg.filingHosts.some((d) => hostIn(f.host, d)));
  return {
    verdicts: { inBox: inBox.length ? 'yes' : 'unclear', sellerBehavior: discount.length ? 'discount' : par.length ? 'par' : 'none_seen', decisionMaker: decider.length > 0, publishesFilings: filers.length > 0 },
    basis: { inBox: inBox.map((f) => f.id), sellerBehavior: (discount.length ? discount : par).map((f) => f.id), decisionMaker: decider.map((f) => f.id), publishesFilings: filers.map((f) => f.id) },
  };
}

// ---- One bank --------------------------------------------------------------------------------------------------------------------
export const EMPTY_VERDICTS = Object.freeze({ inBox: 'unclear', sellerBehavior: 'none_seen', decisionMaker: false, publishesFilings: false });

// One call and its checks. Never throws. { ok: true, effort, model, costUsd, status, facts, dropped, ... } or { ok: false, reason, costUsd }.
export async function sweepBank({ candidate, effort, cfg, buybox, now, apiKey, fetchImpl, sleep, bankSite = null, suppression = [] }) {
  const req = buildSweepRequest({ candidate, effort, cfg, buybox, now });
  const r = await callAgent({ input: req.input, effort, maxSteps: cfg.maxSteps, schema: SWEEP_SCHEMA, name: 'sweep', excludeDomains: cfg.blocked, apiKey, fetchImpl, timeoutMs: cfg.timeoutMs, ...(sleep ? { sleep } : {}) });
  if (!r.ok) return { ok: false, reason: r.reason, costUsd: r.costUsd ?? 0 };
  const answer = parseAnswer(r.text);
  if (!answer) return { ok: false, reason: 'invalid_output', costUsd: r.costUsd };
  const base = { ok: true, effort, model: r.model, costUsd: r.costUsd, costKnown: r.costKnown, searchResults: r.results.length };
  if (answer.identity === 'ambiguous') return { ...base, status: 'ambiguous', facts: [], dropped: {}, returned: 0, notFound: [] };
  const { kept, dropped } = checkFacts({ facts: answer.facts, results: r.results, cfg, bankSite, suppression });
  const notFound = (Array.isArray(answer.notFound) ? answer.notFound : []).filter((t) => TOPICS.includes(t));
  return { ...base, status: 'ok', facts: kept, dropped, returned: answer.facts.length, notFound: [...new Set(notFound)] };
}

// The stored document for one bank, from this run and the one it replaces (kept short in `history`: date, effort, verdicts).
export function buildRecord({ candidate, run, calls, buybox, cfg, now, prior = null }) {
  const { verdicts, basis } = run.status === 'ok' ? computeVerdicts({ facts: run.facts, buybox, cfg }) : { verdicts: { ...EMPTY_VERDICTS }, basis: { inBox: [], sellerBehavior: [], decisionMaker: [], publishesFilings: [] } };
  const history = [...(prior ? [{ date: prior.date, effort: prior.effort, verdicts: prior.verdicts }] : []), ...(prior?.history ?? [])].slice(0, HISTORY_MAX);
  const costUsd = Math.round(calls.reduce((s, c) => s + c.costUsd, 0) * 1e6) / 1e6;
  return {
    _note: INTERNAL_NOTE, key: candidate.key, cert: String(candidate.cert), name: candidate.name, city: candidate.city ?? '', state: candidate.state ?? '',
    date: ymd(now), runAt: new Date(now).toISOString(), window: { from: windowFrom(now), to: ymd(now) }, effort: run.effort, model: run.model, status: run.status,
    costUsd, calls: calls.map((c) => ({ effort: c.effort, costUsd: c.costUsd })), costKnown: calls.every((c) => c.costKnown !== false),
    verdicts, basis, notFound: run.notFound,
    checks: { returned: run.returned, kept: run.facts.length, dropped: run.dropped, verified: run.facts.filter((f) => f.quoteCheck === 'verified').length, unchecked: run.facts.filter((f) => f.quoteCheck === 'unchecked').length, primary: run.facts.filter((f) => f.primary).length, searchResults: run.searchResults },
    facts: run.facts, history,
  };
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
  return out;
}

const websiteOf = (institutions, c) => bankHost(c.website ?? institutions?.[String(c.cert)]?.WEBADDR);

// The banks a run covers, in order. An explicit candidate is that bank alone (it must be in the latest list and not suppressed). By
// default: Tier A (or the tier asked for), from a list that is not provisional, not suppressed, scored at the latest period, highest score
// first, up to the limit. Throws a readable message; nothing is spent here.
export function selectBanks({ dir, params, cfg }) {
  const latest = readJson(join(dir, 'candidates', 'latest.json'), null);
  if (!latest) throw new Error('No candidate list yet. Run: outbound score run');
  const aliases = readJson(join(dir, 'candidates', 'aliases.json'), {});
  const suppression = readJson(join(dir, 'suppression.json'), { entries: [] }).entries ?? [];
  const items = Array.isArray(latest.items) ? latest.items : [];
  if (params.candidate) {
    const it = items.find((i) => i.key === params.candidate);
    if (!it) throw new Error(`No candidate "${params.candidate}" in the latest list.`);
    if (suppressedBy(it, suppression, aliases)) throw new Error('That bank is suppressed. It is not swept.');
    return [it];
  }
  if (latest.provisional) throw new Error('The candidate list is provisional (the buy box has [CONFIRM] values), so the default selection is refused. Name a bank with --candidate, or have a principal fill the buy box and run scoring.');
  const tier = params.tier ?? 'A';
  const limit = Math.min(params.limit ?? cfg.defaultLimit, cfg.maxLimit);
  return items.filter((i) => i.tier === tier && i.latestRepdte === latest.latestRepdte && !suppressedBy(i, suppression, aliases))
    .sort((a, b) => (b.score - a.score) || (String(a.cert) < String(b.cert) ? -1 : 1)).slice(0, limit);
}

// ---- The run ---------------------------------------------------------------------------------------------------------------------
const bump = (o, k) => { o[k] = (o[k] ?? 0) + 1; };

// Runs the sweep in the data folder `dir` (a data folder on disk, or a unit of work's mount). Never throws for a bank that fails; a bad
// option or an unusable candidate list throws before anything is spent. With no PERPLEXITY_API_KEY it returns at once, spending nothing.
// dryRun returns the request for the first bank selected and spends nothing.
export async function runSweep({ dir, models, buybox, params = {}, env = process.env, fetchImpl = globalThis.fetch, now = new Date(), sleep, dryRun = false }) {
  const cfg = sweepConfig(models);
  const p = sweepParams(params);
  const effort = p.effort ?? cfg.effort;
  if (!dryRun && !env?.PERPLEXITY_API_KEY) return { ok: false, reason: 'missing_perplexity_key', detail: 'The sweep needs PERPLEXITY_API_KEY. Nothing was requested.', selected: 0, swept: 0, failed: 0, costUsd: 0 };
  const banks = selectBanks({ dir, params: p, cfg });
  if (dryRun) {
    const c = banks[0];
    if (!c) return { ok: true, dryRun: true, selected: 0, request: null, costUsd: 0 };
    return { ok: true, dryRun: true, selected: banks.length, bank: { key: c.key, name: c.name }, request: buildSweepRequest({ candidate: c, effort, cfg, buybox, now }), costUsd: 0 };
  }
  const institutions = readJson(join(dir, 'sources', 'fdic', 'institutions.json'), {});
  const suppression = readJson(join(dir, 'suppression.json'), { entries: [] }).entries ?? [];
  const apiKey = env.PERPLEXITY_API_KEY;
  const res = { ok: true, selected: banks.length, swept: 0, ambiguous: 0, failed: 0, escalated: 0, stoppedForCost: false, notRun: 0, costUsd: 0, maxCostUsd: cfg.maxCostUsd, effort,
    factsKept: 0, factsDropped: 0, failures: {}, verdicts: { inBox: {}, sellerBehavior: {}, decisionMaker: {}, publishesFilings: {} } };
  const spent = () => res.costUsd >= cfg.maxCostUsd;
  for (const [i, c] of banks.entries()) {
    if (spent()) { res.stoppedForCost = true; res.notRun = banks.length - i; break; }
    const bankSite = websiteOf(institutions, c);
    const call = (e) => sweepBank({ candidate: c, effort: e, cfg, buybox, now, apiKey, fetchImpl, sleep, bankSite, suppression });
    const calls = [];
    let run = await call(effort);
    res.costUsd += run.costUsd; calls.push({ effort, costUsd: run.costUsd, costKnown: run.costKnown });
    if (!run.ok) { res.failed++; bump(res.failures, run.reason); continue; }
    if (p.escalate && effort === 'low' && run.status === 'ok' && computeVerdicts({ facts: run.facts, buybox, cfg }).verdicts.publishesFilings) {
      if (spent()) res.stoppedForCost = true;
      else {
        const second = await call('medium');
        res.costUsd += second.costUsd; calls.push({ effort: 'medium', costUsd: second.costUsd, costKnown: second.costKnown });
        if (second.ok) { run = second; res.escalated++; } else bump(res.failures, `escalation_${second.reason}`);
      }
    }
    const prior = readSweep({ dir, key: c.key });
    const rec = buildRecord({ candidate: c, run, calls, buybox, cfg, now, prior });
    writeJson(sweepPath(dir, c.key), rec);
    if (rec.status === 'ambiguous') { res.ambiguous++; continue; }
    res.swept++;
    res.factsKept += rec.checks.kept; res.factsDropped += Object.values(rec.checks.dropped).reduce((s, n) => s + n, 0);
    for (const [k, v] of Object.entries(rec.verdicts)) bump(res.verdicts[k], String(v));
  }
  res.costUsd = Math.round(res.costUsd * 1e6) / 1e6;
  res.ok = res.failed === 0;
  audit(dir, { type: 'sweep_run', selected: res.selected, swept: res.swept, ambiguous: res.ambiguous, failed: res.failed, escalated: res.escalated, stoppedForCost: res.stoppedForCost, costUsd: res.costUsd, effort });
  return res;
}

// A job's stored result: counts, verdict counts and cost. No bank name, key, certificate number or fact.
export const sweepSummary = (r) => (r.reason ? { reason: r.reason } : { selected: r.selected, swept: r.swept, ambiguous: r.ambiguous, failed: r.failed, escalated: r.escalated, stoppedForCost: r.stoppedForCost, notRun: r.notRun,
  effort: r.effort, factsKept: r.factsKept, factsDropped: r.factsDropped, failures: r.failures, verdicts: r.verdicts, costUsd: r.costUsd, maxCostUsd: r.maxCostUsd });

// The stored document in words, for `outbound sweep show`.
export function renderSweep(rec) {
  const L = [`${rec.name} (${rec.key}), swept ${rec.date} at ${rec.effort} effort, model ${rec.model || 'unreported'}, cost $${rec.costUsd.toFixed(4)}`, rec._note, ''];
  if (rec.status === 'ambiguous') return [...L, 'The agent could not tell this bank apart from another of the same name, and stopped. No facts.'].join('\n');
  const v = rec.verdicts;
  L.push(`In the buy box: ${v.inBox}. Seller behavior: ${v.sellerBehavior}. Decision maker named from a primary source: ${v.decisionMaker ? 'yes' : 'no'}. Publishes securities filings: ${v.publishesFilings ? 'yes' : 'no'}.`);
  L.push(`Facts kept ${rec.checks.kept} of ${rec.checks.returned} (${rec.checks.verified} quotes verified, ${rec.checks.unchecked} unchecked, ${rec.checks.primary} from primary sources). Dropped: ${Object.entries(rec.checks.dropped).filter(([, n]) => n).map(([k, n]) => `${k} ${n}`).join(', ') || 'none'}.`, '');
  for (const f of rec.facts) L.push(`${f.id} [${f.topic}/${f.scope}] ${f.statement}${f.amountUsd ? ` ($${f.amountUsd.toLocaleString('en-US')})` : ''}${f.personName ? ` (${f.personName}, ${f.personTitle ?? ''})` : ''}\n    ${f.sourceDate || 'undated'} ${f.primary ? 'PRIMARY' : 'secondary'} quote ${f.quoteCheck}: ${f.sourceUrl}`);
  if (rec.notFound.length) L.push('', `Not found: ${rec.notFound.join(', ')}.`);
  return L.join('\n');
}
