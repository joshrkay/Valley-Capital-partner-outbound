// Server only. Every read and action the screens offer, written against the engine and a platform client (src/platform/client.mjs),
// with no framework code, so each can be tested against a fake Supabase REST API. Quick actions run the engine's own function in a
// unit of work; long work (research, drafting, data pulls, scoring) is queued for the worker, never run here (PRD E12-S4, E12-S5).
import { join } from 'node:path';
import { engine, loadRules } from './engine.mjs';
import { visibleCandidates } from './candidates-view.mjs';
import { sortServicers, loansFor, edgarStatus, countyFilingsFor } from './servicers.mjs';
import { partyLink, sellerRow } from './sales-view.mjs';
import { peopleFailureWords } from './status-view.mjs';

const today = () => new Date().toISOString().slice(0, 10);
const need = (v, what) => { const s = typeof v === 'string' ? v.trim() : ''; if (!s) throw new Error(`${what} is required.`); return s; };
const mods = async () => {
  const [uow, store, candidates, pilot, guard, draft, paper] = await Promise.all(['src/uow.mjs', 'src/store.mjs', 'src/candidates.mjs', 'src/pilot.mjs', 'src/guard.mjs', 'src/draft.mjs', 'src/paper.mjs'].map(engine));
  return { LOADS: uow.LOADS, store, candidates, pilot, guard, draft, paper };
};
const suppressionIn = (store, dir) => store.readJson(join(dir, 'suppression.json'), { entries: [] }).entries ?? [];

// ---- Candidates ---------------------------------------------------------------------------------------------------------------
// The Banks list (docs/design-redesign.md, 5.2). The rows carry the item fields the engine's client reads by JSON path when asked
// (itemFields: headline, fitCeiling, city, state, assets in thousands; null for an item scored before they existed). Two more are read
// here the same way, so no migration is needed: the card's sentences, whose second is the reason when there is no headline, and the hard
// filters an excluded bank failed.
export const LIST_EXTRAS = 'key,sentences:item->card->sentences,filtersFailed:item->filtersFailed';

// The extras by key, with the list's filter and order. One read with the principal's token. A failure gives an empty map: the page
// shows what it has.
export async function candidateExtras(rest, { metro } = {}) {
  if (!rest) return new Map();
  try {
    const rows = await rest.get('candidates', { select: LIST_EXTRAS, order: 'score.desc.nullslast,key', limit: 1000, metros: metro ? `cs.{${metro}}` : undefined });
    return new Map((rows ?? []).filter((r) => r && r.key).map((r) => [r.key, r]));
  } catch { return new Map(); }
}

// "New this week": the keys in the latest triage's act now and watch. Read once per page; no triage yet means none is new.
export async function newThisWeek(client) {
  try {
    const t = await latestTriage(client);
    return new Set([...(t?.actNow ?? []), ...(t?.watch ?? [])].map((i) => i.key));
  } catch { return new Set(); }
}

// For one bank page: whether the latest triage lists the bank as new this week (act now or watch) or as already in conversation.
export async function triageFlags(client, key) {
  try {
    const t = await latestTriage(client);
    const has = (list) => (list ?? []).some((i) => i.key === key);
    return { isNew: has(t?.actNow) || has(t?.watch), inConversation: has(t?.inConversation) };
  } catch { return { isNew: false, inConversation: false }; }
}

// tier: 'A' | 'B' | 'all'; anything else means A and B, like the command line's default. With `rest`, each row also carries the card's
// sentences and failed filters, and whether it is new this week.
export async function listCandidates(client, { tier, metro } = {}, { rest = null } = {}) {
  const rows = await listCandidateRows(client, { tier, metro });
  if (!rest) return rows;
  const [extras, fresh] = await Promise.all([candidateExtras(rest, { metro }), newThisWeek(client)]);
  return rows.map((r) => ({ ...r, sentences: extras.get(r.key)?.sentences ?? null, filtersFailed: extras.get(r.key)?.filtersFailed ?? null, isNew: fresh.has(r.key) }));
}

// The candidate items behind This week's act now cards (priority, place, fit ceiling), by key, read one by one as the principal. Only bank
// keys, and a handful: act now is short by design.
export async function candidateItems(client, keys, { max = 24 } = {}) {
  const list = [...new Set((keys ?? []).filter((k) => /^fdic:\d+$/.test(String(k))))].slice(0, max);
  const items = await Promise.all(list.map((k) => client.candidate(k).catch(() => null)));
  return new Map(items.filter(Boolean).map((i) => [i.key, i]));
}

async function listCandidateRows(client, { tier, metro } = {}) {
  const { candidates } = await mods();
  const one = tier === 'A' || tier === 'B' ? tier : undefined;
  let rows = await client.candidates({ tier: one, metro: metro || undefined, limit: 1000, itemFields: true });
  if (!one && tier !== 'all') rows = rows.filter((r) => r.tier === 'A' || r.tier === 'B');
  const snap = await client.load(['suppression.json', 'candidates/decisions.json', 'candidates/aliases.json']);
  const decisions = snap.docs['candidates/decisions.json'] ?? {};
  const signals = new Map();
  for (const r of rows.filter((x) => decisions[x.key]?.status === 'dismissed')) signals.set(r.key, (await client.candidate(r.key))?.signals ?? []);
  return visibleCandidates({
    rows, suppression: snap.docs['suppression.json']?.entries ?? [], decisions, aliases: snap.docs['candidates/aliases.json'] ?? {},
    suppressedBy: candidates.suppressedBy, signalsFor: (k) => signals.get(k) ?? [], today: today(),
  });
}

// The candidate, its decision, its paper estimate (PRD E14-S1) and the loans we can see in county records (docs/county-loans.md): the
// documents paper/fdic-<CERT>.json and loans/banks/fdic-<CERT>.json, and the small loans/state.json that names the watched counties,
// read with the principal's own token like every other document, so row-level security decides. Only this bank's two records are
// loaded, never the whole paper/ or loans/ folder, and never a county document itself (its borrower and address stay out of the page).
export async function candidateDetail(client, key) {
  const item = await client.candidate(need(key, 'A candidate key'));
  if (!item) return null;
  const [{ candidates, paper }, loansMod, counties, rules, sbaMod] = await Promise.all([mods(), engine('src/loans.mjs'), engine('src/counties.mjs'), loadRules(), engine('src/sba504.mjs')]);
  let rel = null, loanRel = null, sbaRel = null;
  try { rel = paper.paperRel(key); loanRel = loansMod.loanBankRel(key); sbaRel = sbaMod.sba504BankRel(key); } catch { rel = null; loanRel = null; sbaRel = null; }   // not a bank key: no record
  const snap = await client.load(['suppression.json', 'candidates/decisions.json', 'candidates/aliases.json', ...(rel ? [rel, loanRel, loansMod.LOAN_STATE_REL, sbaRel] : [])]);
  const suppressed = !!candidates.suppressedBy(item, snap.docs['suppression.json']?.entries ?? [], snap.docs['candidates/aliases.json'] ?? {});
  const watched = counties.watchedCounties({ config: rules.config.counties, state: snap.docs[loansMod.LOAN_STATE_REL] ?? {} });
  const people = await peopleDetail(client, key);
  return { item, decision: (snap.docs['candidates/decisions.json'] ?? {})[key] ?? null, suppressed, paper: rel ? snap.docs[rel] ?? null : null, loans: loanRel ? snap.docs[loanRel] ?? null : null, sba504: sbaRel ? snap.docs[sbaRel] ?? null : null, watched, people };
}

// The people directory's seat table for a bank's page (docs/people-directory.md): the bank's one document (people/fdic-<CERT>.json), read with the
// principal's own token like every other document, and turned into the table by the engine's own function (src/people.mjs seatTableFrom). Its own
// load, so a failure (or a key that is not a bank) hides only the card, never the page. Nothing is written, and nothing is requested from anyone.
export async function peopleDetail(client, key) {
  try {
    const [pe, rules] = await Promise.all([engine('src/people.mjs'), loadRules()]);
    const loads = pe.peopleLoads('show', key);
    const snap = await client.load(loads);
    // The suppression list is read with the directory: a person suppressed after a build is hidden here, and counted, never named.
    // Fail closed. A missing suppression list is no suppressions; one whose entries are not a list is unreadable, and then nobody is shown. A directory
    // document that is not a directory (or whose rejected list is not a list of strings) is damaged, and is said to be.
    const sup = snap.docs['suppression.json'];
    const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
    const supOk = sup === undefined || sup === null || (isObj(sup) && Array.isArray(sup.entries));
    const doc = snap.docs[loads[0]];
    const damaged = doc !== undefined && doc !== null && !(isObj(doc) && Array.isArray(doc.people) && (doc.rejected === undefined || (Array.isArray(doc.rejected) && doc.rejected.every((h) => typeof h === 'string'))));
    return pe.seatTableFrom({ doc: damaged ? null : doc ?? null, rules: { ...rules, people: pe.loadPeopleRules() }, institutionKey: key, today: new Date().toISOString().slice(0, 10), suppression: supOk ? sup?.entries ?? [] : [], suppressionOk: supOk, damaged });
  } catch { return null; }
}

// The county rows for System status (docs/county-loans.md): each watched county's last run, documents read, new this week and matched to
// a bank, from one small document (loans/state.json). Counts only: no name, no document.
export async function countyCoverage(client, { now = new Date() } = {}) {
  const [loansMod, counties, rules] = await Promise.all([engine('src/loans.mjs'), engine('src/counties.mjs'), loadRules()]);
  const snap = await client.load([loansMod.LOAN_STATE_REL]);
  return counties.countyCoverage({ config: rules.config.counties, state: snap.docs[loansMod.LOAN_STATE_REL] ?? {}, now });
}

export async function promote(client, { key, by }) {
  const { LOADS, store, candidates } = await mods();
  const { result } = await client.unitOfWork(LOADS.candidates, (dir) => candidates.promote({ dir, key: need(key, 'A candidate key'), by, suppression: suppressionIn(store, dir) }));
  return { accountId: result.id, name: result.name, leadSector: result.pipeline?.leadSector ?? null, note: result.pipeline?.leadSectorNote ?? '' };
}

export async function dismiss(client, { key, by, reason }) {
  const { LOADS, candidates } = await mods();
  await client.unitOfWork(LOADS.candidates, (dir) => candidates.dismiss({ dir, key: need(key, 'A candidate key'), by, reason: need(reason, 'A reason') }));
}

export async function snooze(client, { key, by, until }) {
  const { LOADS, candidates } = await mods();
  await client.unitOfWork(LOADS.candidates, (dir) => candidates.snooze({ dir, key: need(key, 'A candidate key'), by, until: need(until, 'A date') }));
}

// ---- Accounts ---------------------------------------------------------------------------------------------------------------------
export async function listAccounts(client, rest) {
  const snap = await client.load(['accounts/']);
  const researched = new Map((await rest.get('documents', { select: 'path,updated_at', path: 'like.research/*', limit: 1000 })).map((d) => [d.path, d.updated_at]));
  return Object.values(snap.docs).filter((a) => a && a.id).sort((a, b) => (a.name ?? a.id).localeCompare(b.name ?? b.id))
    .map((a) => ({ id: a.id, name: a.name, tier: a.tier ?? null, person: a.person?.name || null, roleConfirmed: !!a.contact?.roleConfirmed, fromPipeline: Array.isArray(a.originSignals) && a.originSignals.length > 0, researchedAt: researched.get(`research/${a.id}.json`) ?? null }));
}

// What Outreach needs besides the accounts: each account's drafts (path and status only, never their text) and the touch log (type,
// date and account only). Two reads with the principal's token; a failure leaves them empty and the page shows the account's own record.
export async function outreachSignals(rest) {
  const [docs, lines] = await Promise.all([
    rest.get('documents', { select: 'path,status:body->>status', or: '(path.like."drafts/*")', limit: 5000 }).catch(() => []),
    rest.get('log_lines', { select: 'line', or: '(path.eq."touches.jsonl")', limit: 20000 }).catch(() => []),
  ]);
  const drafts = new Map();
  for (const d of docs ?? []) {
    const m = /^drafts\/([^/]+)\/[^/]+\.json$/.exec(String(d?.path ?? ''));
    if (!m) continue;
    if (!drafts.has(m[1])) drafts.set(m[1], []);
    drafts.get(m[1]).push({ status: d.status ?? d.body?.status ?? null });
  }
  const touches = (lines ?? []).map((l) => l?.line).filter((t) => t && typeof t === 'object').map((t) => ({ accountId: t.accountId ?? null, type: t.type, date: t.date ?? null }));
  return { drafts, touches };
}

// The account's name alone, for the page title: one document, read as the principal.
export async function accountName(client, id) {
  const { store } = await mods();
  store.safeId(need(id, 'An account id'));
  const a = (await client.load([`accounts/${id}.json`])).docs[`accounts/${id}.json`];
  return a ? (a.name ?? a.id ?? null) : null;
}

export async function accountDetail(client, id) {
  const { LOADS, store, pilot } = await mods();
  const rules = await loadRules();
  store.safeId(need(id, 'An account id'));   // checked before it becomes part of a path
  const own = [`accounts/${id}.json`, `briefs/${id}.md`, `research/${id}.json`, `drafts/${id}/`, 'pilot/status.json', 'regulatory/'];
  const regulatory = await engine('src/regulatory.mjs');
  const { result } = await client.unitOfWork(own, (dir) => {
    const account = store.readJson(join(dir, 'accounts', `${id}.json`), null);
    if (!account) return null;
    const research = store.readJson(join(dir, 'research', `${id}.json`), null);
    const drafts = store.listFiles(join(dir, 'drafts', id), '.json').map((f) => store.readJson(join(dir, 'drafts', id, f))).map((d) => ({ channel: d.channel, step: d.step, status: d.status, approvedBy: d.approvedBy }));
    return {
      account, brief: store.readText(join(dir, 'briefs', `${id}.md`), null),
      research: research ? { date: research.date, mode: research.mode ?? 'person', findings: research.findings?.length ?? 0, risk: research.riskScreen?.approach ?? null, person: research.personCheck?.status ?? null } : null,
      gate: pilot.researchGate({ dir, account, config: rules.config }), drafts,
      // Orders in force against the bank, each with whether a principal has confirmed seeing it (D-E3). For principals only.
      orders: regulatory.ordersInForce(dir, account.institutionKey).map((o) => ({ ...o, confirmation: (account.orderConfirmations ?? []).find((c) => c.order === o.id) ?? null })),
    };
  });
  return result;
}

// The engine's own functions (src/accounts.mjs), the same ones `outbound account set-person` and `confirm-role` call. Naming a person
// needs a source (PRD E7-S3): usually the brief's candidate finding. It reads that brief, the suppression list and the vendor passes.
export async function setPerson(client, { id, name, title, by, source }) {
  const [uow, accounts] = await Promise.all([engine('src/uow.mjs'), engine('src/accounts.mjs')]);
  await client.unitOfWork(uow.contactLoads('person', need(id, 'An account id')), (dir) => accounts.setPerson({ dir, id, name, title: typeof title === 'string' ? title : '', by, source: sourceOf(source) }));
}

// Confirming an enforcement order in force (D-E3): the same function `outbound account confirm-order` calls.
export async function confirmOrder(client, { id, order, by }) {
  const [{ LOADS }, accounts] = await Promise.all([engine('src/uow.mjs'), engine('src/accounts.mjs')]);
  const { result } = await client.unitOfWork(LOADS.orderConfirm, (dir) => accounts.confirmOrder({ dir, id: need(id, 'An account id'), order: need(order, 'An order'), by }));
  return { already: result.already, order: result.order };
}

export async function confirmRole(client, { id, by }) {
  const [{ LOADS }, accounts] = await Promise.all([engine('src/uow.mjs'), engine('src/accounts.mjs')]);
  await client.unitOfWork(LOADS.account, (dir) => accounts.confirmRole({ dir, id: need(id, 'An account id'), by }));
}

// ---- Contact details (PRD E7-S3) ------------------------------------------------------------------------------------------------
// Where a field came from, as a form gives it: a source kind, a brief finding id, a URL, a vendor, the date it was seen.
const str = (v) => (typeof v === 'string' ? v.trim() : '');
const sourceOf = (s) => (s && typeof s === 'object' ? { kind: str(s.kind), findingId: str(s.findingId), url: str(s.url), vendor: str(s.vendor), seenOn: str(s.seenOn) } : {});

// The account's contact view (each field's source, the address's state, the domains), the brief's candidate findings to name a person
// from, and the vendors with a recorded pass. Three documents, read as the principal.
export async function accountContact(client, id) {
  const [{ store }, accounts] = await Promise.all([mods(), engine('src/accounts.mjs')]);
  const rules = await loadRules();
  store.safeId(need(id, 'An account id'));
  const { result } = await client.unitOfWork([`accounts/${id}.json`, `research/${id}.json`, 'contacts/vendors.json'], (dir) => {
    const account = store.readJson(join(dir, 'accounts', `${id}.json`), null);
    if (!account) return null;
    const research = store.readJson(join(dir, 'research', `${id}.json`), null);
    const passes = store.readJson(join(dir, 'contacts', 'vendors.json'), { passes: {} }).passes ?? {};
    return {
      account: { id: account.id, name: account.name, person: account.person ?? {} },
      status: accounts.contactStatus(account, { config: rules.config }),
      candidates: (research?.findings ?? []).filter((f) => f.kind === 'person').map((f) => ({ id: f.id, claim: f.claim, url: f.source_url ?? '' })),
      vendors: Object.values(passes).filter((p) => p?.passed).map((p) => p.vendor),
      reverifyDays: rules.config.contacts?.reverifyDays ?? null,
    };
  });
  return result;
}

export async function setEmail(client, { id, email, by, source }) {
  const [uow, accounts] = await Promise.all([engine('src/uow.mjs'), engine('src/accounts.mjs')]);
  const rules = await loadRules();
  await client.unitOfWork(uow.contactLoads('person', need(id, 'An account id')), (dir) => accounts.setEmail({ dir, id, email, by, source: sourceOf(source), config: rules.config }));
}

export async function addDomain(client, { id, domain, by, source }) {
  const [uow, accounts] = await Promise.all([engine('src/uow.mjs'), engine('src/accounts.mjs')]);
  const rules = await loadRules();
  const { result } = await client.unitOfWork(uow.contactLoads('domain', need(id, 'An account id')), (dir) => accounts.addDomain({ dir, id, domain, by, source: sourceOf(source), config: rules.config }));
  return { sharedWith: result.sharedWith };
}

// The checks include one DNS lookup of the domain's MX record (no mail server is contacted). `resolveMx` is for tests.
export async function verifyEmail(client, { id, by, method, url, vendor, seen, resolveMx }) {
  const [uow, accounts] = await Promise.all([engine('src/uow.mjs'), engine('src/accounts.mjs')]);
  const rules = await loadRules();
  const { result } = await client.unitOfWork(uow.contactLoads('verify', need(id, 'An account id')), (dir) => accounts.verifyEmail({ dir, id, by, method: str(method), url: str(url), vendor: str(vendor), seen: str(seen), config: rules.config, ...(resolveMx ? { resolveMx } : {}) }));
  return { ok: result.ok, checks: result.checks };
}

// A deletion request (src/forget.mjs) loads every store that can hold a person and writes the scrubbed records, the log redactions and
// the suppression entry in one transaction. First it asks the database whether it can redact log lines at all: a database without the
// redaction migration would write the documents and silently leave the person in the touch log.
export async function forgetPerson(client, { id, by, reason, confirm }) {
  const [{ LOADS }, forget] = await Promise.all([engine('src/uow.mjs'), engine('src/forget.mjs')]);
  const rules = await loadRules();   // a routes file that names them is rebuilt with routes.json (PRD E22)
  need(id, 'An account id');
  const probe = await client.flush({ docs: [], lines: [] });
  if (typeof probe?.redacted !== 'number') throw new Error('The platform database has not run the redaction migration (20261114200000_log_redaction.sql), so a deletion request cannot reach the touch log. Nothing was changed. An operator runs the migration first.');
  const { result } = await client.unitOfWork(LOADS.forget, (dir) => forget.forgetPerson({ dir, id, by, reason, confirm, rules }));
  return result;
}

// Research is queued only if the pilot gate would let it run, so a principal hears "not yet" now rather than from a failed job.
export async function queueResearch(client, { id }) {
  const { LOADS, store, pilot } = await mods();
  const rules = await loadRules();
  const { result: gate } = await client.unitOfWork([...LOADS.account, 'pilot/'], (dir) => {
    const account = store.readJson(join(dir, 'accounts', `${need(id, 'An account id')}.json`), null);
    if (!account) throw new Error(`There is no account ${id}.`);
    return pilot.researchGate({ dir, account, config: rules.config });
  });
  if (!gate.allowed) throw new Error(gate.reason);
  return client.enqueue('research.run', { account: id });
}

export async function queueDraft(client, { id, channel, step }) {
  const rules = await loadRules();
  const ch = need(channel, 'A channel');
  if (!rules.config.channels.allowed.includes(ch)) throw new Error(`"${ch}" is not an allowed channel (${rules.config.channels.allowed.join(', ')}).`);
  const n = Number(step);
  if (!Number.isInteger(n) || n < 1) throw new Error('The step must be a whole number, 1 or more.');
  return client.enqueue('draft.run', { account: need(id, 'An account id'), channel: ch, step: n });
}

// ---- Calls (PRD E15) ------------------------------------------------------------------------------------------------------------
// The call brief and reading the notes are model work, so they are queued. Saving the notes, confirming and rejecting are quick, and run
// the engine's own functions (src/calls.mjs) in a unit of work as the signed-in principal. A job's parameters never hold note text.
export async function accountCalls(client, id) {
  const [{ store }, calls] = await Promise.all([mods(), engine('src/calls.mjs')]);
  store.safeId(need(id, 'An account id'));
  const { result } = await client.unitOfWork([`accounts/${id}.json`, `calls/${id}/`], (dir) => calls.listCalls({ dir, id }));
  return {
    ...result, latestBrief: result.briefs[0] ?? null, pending: result.proposals.filter((p) => p.status === 'pending'), latestFollowUp: result.followUps[0] ?? null,
    // What the correction form offers: the fixed list of outcome codes, and who a commitment can be for.
    codes: Object.entries(calls.OUTCOME_CODES).map(([code, help]) => ({ code, help })), who: [...calls.COMMITMENT_WHO],
  };
}

// The correction form, as the account page posts it (web/app/accounts/[id]/calls.jsx), turned into the engine's correction: a checkbox per
// outcome code, the "when" of not_selling_now and the "referral" of wrong_person, one objection per line, and numbered commitment rows
// (who.N, what.N, by.N; a row with no "what" is dropped). Every field is sent, so each is replaced whole. The engine checks the result.
export function proposalEditsFromForm(fd) {
  const get = (k) => str(fd.get(k) ?? '');
  const rows = Math.min(Math.max(Number.parseInt(get('commitmentRows'), 10) || 0, 0), 50);
  return {
    outcomes: fd.getAll('code').map((c) => str(c)).filter(Boolean).map((code) => ({ code, when: code === 'not_selling_now' ? get('when') : '', referral: code === 'wrong_person' ? get('referral') : '' })),
    objections: get('objections').split(/\r?\n/).map((s) => s.trim()).filter(Boolean),
    commitments: Array.from({ length: rows }, (_, i) => ({ who: get(`who.${i}`), what: get(`what.${i}`), by: get(`by.${i}`) })).filter((c) => c.what),
    followUpDate: get('followUpDate'),
  };
}

// A principal corrects a pending proposal (src/calls.mjs editProposal) before confirming it. `seenEdits` is how many corrections the
// form was made from, so a stale form never overwrites another principal's correction. Nothing is recorded until a principal confirms.
export async function editCall(client, { id, proposal, by, edits, seenEdits }) {
  const calls = await engine('src/calls.mjs');
  const { result } = await client.unitOfWork(calls.callLoads('callExtract', need(id, 'An account id')), (dir) => calls.editProposal({ dir, id, proposalId: need(proposal, 'A proposal'), by, edits, seenEdits }));
  return { proposalId: result.proposalId, fields: result.fields };
}

export async function queueCallPrep(client, { id, date }) {
  const [{ store }, calls] = await Promise.all([mods(), engine('src/calls.mjs')]);
  store.safeId(need(id, 'An account id'));
  return client.enqueue('call.prep', { account: id, date: calls.needDate(typeof date === 'string' && date.trim() ? date.trim() : today()) });
}

export async function logCallNotes(client, { id, date, notes, by }) {
  const calls = await engine('src/calls.mjs');
  const day = calls.needDate(need(date, 'The call date'));
  await client.unitOfWork(calls.callLoads('callNotes', need(id, 'An account id')), (dir) => calls.saveNotes({ dir, id, date: day, notes, by }));
  return client.enqueue('call.extract', { account: id, date: day, by });
}

// `seenEdits`: how many corrections the page showed when the principal pressed confirm. A proposal corrected since is not confirmed.
export async function confirmCall(client, { id, proposal, by, seenEdits }) {
  const calls = await engine('src/calls.mjs');
  const rules = await loadRules();
  const { result } = await client.unitOfWork(calls.callLoads('callConfirm', need(id, 'An account id')), (dir) => calls.confirmProposal({ dir, id, proposalId: need(proposal, 'A proposal'), by, rules, seenEdits }));
  return result;
}

export async function rejectCall(client, { id, proposal, by, reason }) {
  const calls = await engine('src/calls.mjs');
  const { result } = await client.unitOfWork(calls.callLoads('callExtract', need(id, 'An account id')), (dir) => calls.rejectProposal({ dir, id, proposalId: need(proposal, 'A proposal'), by, reason: typeof reason === 'string' ? reason : '' }));
  return result;
}

// ---- Drafts -------------------------------------------------------------------------------------------------------------------
export async function listDrafts(client) {
  const { store } = await mods();
  const { result } = await client.unitOfWork(['drafts/', 'accounts/'], (dir) => {
    const out = [];
    for (const acct of store.listFiles(join(dir, 'drafts'), '')) {
      const account = store.readJson(join(dir, 'accounts', `${acct}.json`), null);
      for (const f of store.listFiles(join(dir, 'drafts', acct), '.json')) {
        const d = store.readJson(join(dir, 'drafts', acct, f));
        if (d.status === 'draft' || d.status === 'blocked') out.push({ account: acct, accountName: account?.name ?? acct, person: account?.person?.name ?? '', channel: d.channel, step: d.step, status: d.status, subject: d.subject, text: d.text, errors: d.lint?.errors ?? [], warnings: d.lint?.warnings ?? [], createdAt: d.createdAt });
      }
    }
    return out.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  });
  return result;
}

// The Approvals count in the navigation: drafts with status "draft". One read of the paths only, filtered on the server by the draft's
// status, so no draft text leaves the database for it. Read with the principal's token; anyone else counts nothing.
export async function countDrafts(rest) {
  const rows = await rest.get('documents', { select: 'path', path: 'like.drafts/*', 'body->>status': 'eq.draft', limit: 1000 });
  return Array.isArray(rows) ? rows.length : 0;
}

// Approving re-runs the linter and the guard on the saved draft (src/draft.mjs). It never sends: sending is a separate press by the draft's own sender (lib/send-ops.mjs).
export async function approve(client, { id, channel, step, by }) {
  const { LOADS, store, guard, draft } = await mods();
  const rules = await loadRules();
  // LOADS.approve: the drafter's list plus regulatory/, so an order in force that no principal has confirmed refuses the approval (D-E3).
  const { result } = await client.unitOfWork(LOADS.approve, (dir) => {
    const account = store.readJson(join(dir, 'accounts', `${need(id, 'An account id')}.json`), null);
    if (!account) throw new Error(`There is no account ${id}.`);
    const ctx = guard.loadContext({ dir, config: rules.config });
    return draft.approveDraft({ dir, account, channel: need(channel, 'A channel'), step: Number(step), by, ctx, rules });
  });
  return result;
}

// ---- Pilot ----------------------------------------------------------------------------------------------------------------------
export async function pilotOverview(client) {
  const { LOADS, pilot } = await mods();
  const { result } = await client.unitOfWork(LOADS.pilot, (dir) => ({ card: pilot.scorecard({ dir }), status: pilot.pilotStatus(dir) }));
  return result;
}

export async function pilotReview(client, id) {
  const { LOADS, pilot } = await mods();
  const { result } = await client.unitOfWork(LOADS.pilot, (dir) => pilot.reviewList({ dir, accountId: need(id, 'An account id') }));
  return result;
}

export async function markVerdict(client, { id, findingId, verdict, by }) {
  const { LOADS, pilot } = await mods();
  await client.unitOfWork(LOADS.pilot, (dir) => pilot.markFinding({ dir, accountId: need(id, 'An account id'), findingId: need(findingId, 'A finding'), verdict, by }));
}

export async function passPilot(client, { by }) {
  const { LOADS, pilot } = await mods();
  const rules = await loadRules();
  const { result } = await client.unitOfWork(LOADS.pilot, (dir) => pilot.passPilot({ dir, by, minAccounts: rules.config.pilot.minAccounts }));
  return result;
}

// ---- Status ---------------------------------------------------------------------------------------------------------------------
export async function statusOverview(rest, client) {
  const rules = await loadRules();
  // A KILL document that cannot be read counts as paused (saying it could not be checked); no error text, path or value is kept.
  const [runs, jobs, killDoc, snap] = await Promise.all([rest.runs(50), rest.jobs(25), rest.killDocument().catch(() => null), client ? client.load(['sources/edgar/state.json']) : { docs: {} }]);
  const lines = runs.map((r) => r.line);
  const send = (await engine('src/sendgate.mjs')).sendDecision({ config: rules.config, killFile: killDoc === true });   // the same decision the send gate makes (src/sendgate.mjs)
  const unreadable = killDoc === null;
  return { runs: lines.slice(0, 20), recentRuns: lines, staleDays: rules.triage?.health?.staleDays ?? {}, jobs, kill: { config: send.kill.config, document: send.kill.file, env: send.kill.env, ...(unreadable ? { unreadable: true } : {}) }, sendingOn: send.on, edgar: edgarStatus({ state: snap.docs['sources/edgar/state.json'] ?? null, runs: lines, jobs }) };
}

// Signal coverage (PRD next-five E18-S1): the engine's own report (src/coverage.mjs), from stored data. The candidates come from their
// projection (the candidates table, summary columns only), as on the Candidates page, so the whole candidate list is not loaded on
// every Status view; the other files are LOADS.coverage's exact paths. The projection carries no run id, so the card shows none.
export async function coverageOverview(client, { pageSize = 1000 } = {}) {
  const [{ LOADS }, coverage] = await Promise.all([engine('src/uow.mjs'), engine('src/coverage.mjs')]);
  const rows = [];
  for (let offset = 0; ; offset += pageSize) {
    const page = await client.candidates({ limit: pageSize, offset });
    rows.push(...page);
    if (page.length < pageSize) break;
  }
  const P = coverage.COVERAGE_PATHS;
  const snap = await client.load(LOADS.coverage.filter((p) => p !== P.latest));
  const doc = (p) => snap.docs[p] ?? null;
  const latest = rows.length ? {
    runId: null, scoredAt: null, provisional: rows.some((r) => r.provisional),
    latestRepdte: rows.map((r) => r.period).filter((p) => /^\d{8}$/.test(String(p ?? ''))).sort().at(-1) ?? null,
    items: rows.map((r) => ({ key: r.key, tier: r.tier ?? null, name: r.name ?? '' })),
  } : null;
  return coverage.buildCoverage({ latest, aliases: doc(P.aliases), filers: doc(P.filers), servicers: doc(P.servicers), ledger: doc(P.ledger), enforcement: doc(P.enforcement), fdicOrders: doc(P.fdicOrders), occOrders: doc(P.occOrders), mergers: doc(P.mergers), institutions: doc(P.institutions) });
}

// What led to conversations (PRD E15-S4), for the Status page: the engine's own report (src/outcomes.mjs), the one `outbound outcomes
// report` prints, built from the confirmed outcome lines, the touch log (meetings recorded by hand) and only the accounts those meetings
// name. Read as the principal; it writes nothing (the command line's run writes reports/). The page shows its counts, never a name.
export async function outcomesOverview(client, { now = new Date() } = {}) {
  const [outcomes, rules] = await Promise.all([engine('src/outcomes.mjs'), loadRules()]);
  const snap = await client.load(['outcomes.jsonl', 'touches.jsonl']);
  const lines = snap.logs['outcomes.jsonl'] ?? [];
  const touches = snap.logs['touches.jsonl'] ?? [];
  const ids = outcomes.accountsNeeded({ touches, lines });
  const docs = ids.length ? (await client.load(ids.map((id) => `accounts/${id}.json`))).docs : {};
  const accounts = Object.fromEntries(ids.map((id) => [id, docs[`accounts/${id}.json`] ?? null]));
  return outcomes.buildOutcomesReport({ lines, touches, accounts, ...outcomes.reportSettings(rules.config), now });
}

export const queueSources = (client) => client.enqueue('sources.fdic', {});
export const queueEdgar = (client) => client.enqueue('sources.edgar', {});
// "Rebuild this list" on a bank's people card (docs/people-directory.md, worker job). Only { bank } is ever queued, for a key of the form fdic:<CERT>; a
// job already queued or running for this bank, or for every bank (no parameters), is not repeated. The result is a code, never text from the database.
const PEOPLE_BANK = /^fdic:\d{1,10}$/;
const coversBank = (j, key) => j?.kind === 'people.build' && (!j.params || Object.keys(j.params).length === 0 || j.params.bank === key);
export async function queuePeopleBuild(client, rest, key) {
  if (typeof key !== 'string' || !PEOPLE_BANK.test(key)) return { status: 'bad_key' };
  const item = await client.candidate(key);
  if (!item || item.key !== key) return { status: 'bad_key' };   // the page's own candidate: nothing else is queued
  const jobs = await rest.jobs(50);
  if (jobs.some((j) => coversBank(j, key) && ['queued', 'running'].includes(j.status))) return { status: 'already' };
  try { await client.enqueue('people.build', { bank: key }); } catch (e) {
    if (/jobs_kind_check|check constraint|23514/i.test(String(e?.message ?? e))) return { status: 'not_set_up' };
    return { status: 'failed' };
  }
  return { status: 'queued' };
}
// The latest people.build job that covers this bank, for the card: its state in plain words and its date. Counts and fixed wording only.
export async function peopleJobState(rest, key) {
  try {
    const j = (await rest.jobs(50)).find((x) => coversBank(x, key));
    if (!j) return null;
    const day = String(j.finished_at ?? j.started_at ?? j.created_at ?? '').slice(0, 10);
    if (j.status === 'queued') return { status: 'queued', line: 'A rebuild is queued.' };
    if (j.status === 'running') return { status: 'running', line: 'A rebuild is running.' };
    if (j.status === 'failed') return { status: 'failed', line: `The last rebuild failed${day ? ` (${day})` : ''}${peopleFailureWords(j.result) ? `: ${peopleFailureWords(j.result)}` : ''}.` };
    return { status: 'done', line: `The last rebuild finished${day ? ` on ${day}` : ''}.` };
  } catch { return null; }
}
// SBA 504 first mortgages (docs/sba-504.md). No filters: the standing view is refreshed (the worker does nothing more when the SBA's
// catalogue shows the as-of date already stored, unless `force`). With filters and a name: an ad hoc search, stored as
// sba504/searches/<name>.json. The parameters are checked here with the engine's own rules, so a bad filter is refused before it is queued,
// and again by the worker.
export async function queueSba504(client, { force = false, filters, name } = {}) {
  const [S, rules] = await Promise.all([engine('src/sba504.mjs'), loadRules()]);
  const searching = !!(filters && Object.keys(filters).length);
  // The institutions and aliases decide whether a name that reads like a person's is a bank's (lenderPolicy), so a refusal here is the worker's.
  const snap = searching ? await client.load(['sources/fdic/institutions.json', 'candidates/aliases.json']) : { docs: {} };
  const lenders = S.lenderMatcher({ institutions: snap.docs['sources/fdic/institutions.json'] ?? {}, aliases: snap.docs['candidates/aliases.json'] ?? {} }).policy;
  const params = S.jobParams({ ...(force ? { force: true } : {}), ...(searching ? { filters, name } : {}) }, S.sba504Rules({ config: rules.config.sba504, buybox: rules.buybox, metros: rules.metros }), { lenders });
  // A name already in use is refused here (and again by the worker, which would fail the job): a saved search is never replaced by a queued one.
  if (params.name) {
    const rel = S.searchRel(params.name);
    if ((await client.load([rel])).docs[rel]) throw new Error(`A saved search named "${params.name}" already exists. Choose another name.`);
  }
  return client.enqueue('sources.sba504', params);
}

// ---- SBA 504 first mortgages: the search page (docs/sba-504.md; src/sba504.mjs) -----------------------------------------------------
// Every read is the engine's own function over stored documents, read as the principal: the standing view from sba504/loans.json, an ad
// hoc search over the base (sba504/base/<cbsa>.json, only the metros the search names), or a saved search. Nothing here downloads or
// waits for the worker. A search the stored data cannot answer (a place outside the stored metros, a status it does not keep) comes back as
// kind 'outside' with the reasons, never as a partial list. Context for principals only.
const SBA_SAVED = 'path,name:body->>name,asOf:body->>asOf,builtAt:body->>builtAt,filters:body->filters,counts:body->counts';
async function sbaContext() {
  const [S, rules] = await Promise.all([engine('src/sba504.mjs'), loadRules()]);
  const R = S.sba504Rules({ config: rules.config.sba504, buybox: rules.buybox, metros: rules.metros });
  return { S, rules, R, metros: rules.metros.metros.map((m) => ({ cbsa: m.cbsa, label: m.label })), sectors: R.allSectors.map((s) => s.sector) };
}
// The banks the app has a page for (the latest scoring run's), by key. A failure gives an empty set: names then show without links.
async function knownBankKeys(rest) {
  if (!rest) return new Set();
  try { return new Set((await rest.get('candidates', { select: 'key', limit: 2000 })).map((r) => r.key)); } catch { return new Set(); }
}
// The saved searches, without their loans: name, as-of date, filters and counts, read by JSON path.
export async function sba504SavedList(rest) {
  if (!rest) return [];
  try { return await rest.get('documents', { select: SBA_SAVED, or: '(path.like."sba504/searches/*")', order: 'path', limit: 200 }); } catch { return []; }
}

// The page's data. `filters` are the engine's filters as the form gave them (web/lib/sba504-view.mjs readQuery); `saved` names a saved search.
// kind: 'none' (no SBA file read yet) | 'standing' | 'results' | 'outside' | 'refused' | 'saved' | 'savedMissing'.
export async function sba504Page(client, { filters = {}, saved = null } = {}, { rest = null } = {}) {
  const { S, R, rules, metros, sectors } = await sbaContext();
  const out = { kind: 'none', metros, sectors, statusGroups: [...R.statusGroups.keys()].filter((g) => g !== 'active'), notes: [...S.LABEL_LIST], area: S.AREA_NOTE, context: S.CONTEXT_NOTE, baseNote: S.BASE_NOTE, maxSearchLoans: R.maxSearchLoans };
  const [snap, known, savedList] = await Promise.all([client.load(['sba504/state.json', 'sources/fdic/institutions.json', 'candidates/aliases.json']), knownBankKeys(rest), sba504SavedList(rest)]);
  const state = snap.docs['sba504/state.json'] ?? {};
  const institutions = snap.docs['sources/fdic/institutions.json'] ?? {}, aliases = snap.docs['candidates/aliases.json'] ?? {};
  const policy = S.lenderMatcher({ institutions, aliases }).policy;
  Object.assign(out, { known, savedList: savedList.map((r) => ({ ...r, filters: S.withheldFilters(r.filters, policy) })), asOf: state.asOf ?? null, newAsOf: state.baselineAsOf && state.baselineAsOf === state.asOf ? null : state.asOf ?? null, baseAsOf: state.base?.asOf ?? null, baseError: state.base?.error ?? null });
  const shape = (r) => ({ loans: S.withBanks(r.loans, { institutions, aliases }), perBank: [...r.perBank.values()], review: r.review, setAside: r.setAside, totals: r.totals, counts: r.counts, coverage: r.coverage, filters: S.describeFilters(r.filters), standing: !!r.standing });
  if (saved) {
    let name;
    try { name = S.searchName(saved); } catch (e) { return { ...out, kind: 'savedMissing', message: e.message }; }
    const stored = (await client.load([S.searchRel(name)])).docs[S.searchRel(name)];
    if (!stored) return { ...out, kind: 'savedMissing', message: `There is no saved search called "${name}".` };
    const doc = S.withheldSearch(stored, policy);   // one with a person's name from before the rule is withheld on the way out
    return { ...out, kind: 'saved', saved: doc, asOf: doc.asOf,
      result: { loans: doc.loans ?? [], perBank: doc.perBank ?? [], review: doc.review ?? [], setAside: doc.setAside ?? [], totals: doc.counts ?? {}, counts: doc.counts ?? {}, coverage: { complete: true, limits: [], since: null }, filters: doc.filters, standing: false } };
  }
  if (!state.asOf) return out;
  if (!Object.keys(filters).length) {
    const more = await client.load(['sba504/loans.json', 'sba504/changes.jsonl']);
    const r = S.standingView({ loans: more.docs['sba504/loans.json'] ?? {}, state, rules: R, institutions, aliases });
    const shaped = shape(r);
    // The hotel brands on the standing list: from the same stored loans, grouped by franchise name (counts and dollars only). Placeholders cover nothing.
    // A mistake in brands.json leaves the brand table out, with the reason, and breaks nothing else on the page (src/brands.mjs loadBrandsSafe).
    const brands = rules.brands?.error ? null : (await engine('src/brands.mjs')).brandRollup(shaped.loans, rules.brands);
    return { ...out, kind: 'standing', result: shaped, brands, ...(rules.brands?.error ? { brandsError: rules.brands.error } : {}), changeLines: (more.logs['sba504/changes.jsonl'] ?? []).filter((l) => l.asOf === state.asOf) };
  }
  let resolved;
  try { resolved = S.resolveFilters(filters, R, { lenders: policy }); } catch (e) { return { ...out, kind: 'refused', message: e.message }; }
  const needs = S.baseNeeds(resolved, R);
  const rels = needs.outside.length ? [] : needs.cbsas.map(S.sba504BaseRel);
  const docs = {};
  if (rels.length) { const b = await client.load(rels); for (const c of needs.cbsas) if (b.docs[S.sba504BaseRel(c)]) docs[c] = b.docs[S.sba504BaseRel(c)]; }
  const r = S.searchBase({ docs, input: filters, rules: R, institutions, aliases });
  if (r.status === 'outside') return { ...out, kind: 'outside', reasons: r.reasons, message: r.message, resultFilters: r.filters };
  return { ...out, kind: 'results', asOf: r.asOf ?? out.asOf, result: shape(r) };
}

// Saves a search the stored data can answer, as a quick action: the engine's own save (src/sba504.mjs saveBaseSearch) in a unit of work over
// exactly the documents it reads. Not stored, with the reason, when the search is outside the stored data, only partly answerable, over the
// cap, or the name is taken. A refused filter or a bad name is a plain error. (A search the base cannot answer is queued instead: queueSba504.)
export async function saveSba504Search(client, { name, filters }) {
  const { S, R } = await sbaContext();
  const n = need(name, 'A name');
  S.searchName(n);
  const snap = await client.load(['sources/fdic/institutions.json', 'candidates/aliases.json']);
  const lenders = S.lenderMatcher({ institutions: snap.docs['sources/fdic/institutions.json'] ?? {}, aliases: snap.docs['candidates/aliases.json'] ?? {} }).policy;
  const resolved = S.resolveFilters(filters ?? {}, R, { lenders });
  const needs = S.baseNeeds(resolved, R);
  if (needs.outside.length) return { stored: false, kind: 'outside', reason: `This search needs the SBA's full file (${needs.outside.map((o) => o.text).join('; ')}). Queue it instead.` };
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
  const { result } = await client.unitOfWork(S.searchLoads(needs.cbsas, n), (dir) => S.saveBaseSearch({ dir, name: n, input: filters, rules: R, runId: `web-${stamp}` }));
  return result;
}

// ---- CMBS servicers (PRD E4-S3) ----------------------------------------------------------------------------------------------------
// The list needs only the per-servicer summary; loans.json is loaded only for one servicer's page.
export async function listServicers(client) {
  const snap = await client.load(['sources/edgar/servicers.json', 'sources/edgar/state.json']);
  return { servicers: sortServicers(snap.docs['sources/edgar/servicers.json'] ?? {}), state: snap.docs['sources/edgar/state.json'] ?? null };
}

// One servicer's page also lists the county filings linked to its loans (docs/county-loans.md section 9): loans/cmbs.json, one small
// file read with the principal's token, never a county document itself (its borrower and address stay out of the page).
export async function servicerDetail(client, name) {
  const n = need(name, 'A servicer name');
  const snap = await client.load(['sources/edgar/servicers.json', 'sources/edgar/loans.json', 'loans/cmbs.json']);
  const summary = (snap.docs['sources/edgar/servicers.json'] ?? {})[n] ?? null;
  if (!summary) return null;
  return { summary, loans: loansFor(snap.docs['sources/edgar/loans.json'] ?? {}, n), filings: countyFilingsFor(snap.docs['loans/cmbs.json'] ?? null, n) };
}
export const queueScore = (client, { draftBuybox }) => client.enqueue('score.run', { draftBuybox: !!draftBuybox });

// ---- The weekly triage (PRD E6-S5) -------------------------------------------------------------------------------------------------
// The stored triage for `date`, or the latest: the snapshot (triage/state.json) names the latest date, and only that day's record is
// loaded. Internal, for the principals; the worker's triage.run job writes it, and it is never sent anywhere.
const DATE = /^\d{4}-\d{2}-\d{2}$/;
export async function latestTriage(client, { date } = {}) {
  let d = typeof date === 'string' && DATE.test(date) ? date : null;
  if (!d) d = (await client.load(['triage/state.json'])).docs['triage/state.json']?.date ?? null;
  if (typeof d !== 'string' || !DATE.test(d)) return null;
  return (await client.load([`triage/${d}.json`])).docs[`triage/${d}.json`] ?? null;
}
export const queueTriage = (client) => client.enqueue('triage.run', {});

// ---- Who sells to whom (PRD E16) ---------------------------------------------------------------------------------------------------
// One document, the ledger the engine builds; the views are the engine's own (src/sales.mjs). The events of each seller are left out
// of the seller table: it shows counts, the latest date, and a link to the bank's candidate page or the servicer's page.
export async function salesOverview(client, { recent = 50 } = {}) {
  const sales = await engine('src/sales.mjs');
  const snap = await client.load(['sales/ledger.json']);
  const ledger = snap.docs['sales/ledger.json'] ?? null;
  if (!ledger) return { builtAt: null, counts: null, recent: [], sellers: [], buyers: [], pricing: null };
  return {
    builtAt: ledger.builtAt ?? null, runId: ledger.runId ?? null, counts: ledger.counts ?? null,
    recent: sales.eventsOf(ledger).slice(0, recent),
    sellers: sales.groupBySeller(ledger).map(sellerRow),
    buyers: sales.groupBuyers(ledger).map((b) => ({ ...b, link: partyLink(b) })),
    pricing: sales.pricing(ledger),
  };
}

// ---- Intermediaries (PRD next-five E19) -------------------------------------------------------------------------------------------
// The engine's own functions (src/intermediaries.mjs), on the stored registry. For the principals only; never in a message.
const INTERMEDIARY_DOCS = ['intermediaries/registry.json', 'intermediaries/manual.json', 'intermediaries/registrations.json'];
export async function listIntermediaries(client, { kind = null } = {}) {
  const [I, rules] = await Promise.all([engine('src/intermediaries.mjs'), loadRules()]);
  const snap = await client.load(INTERMEDIARY_DOCS);
  const registry = snap.docs['intermediaries/registry.json'] ?? null;
  const regs = snap.docs['intermediaries/registrations.json'] ?? { firms: {} };
  const today = new Date().toISOString().slice(0, 10);
  const rows = registry ? I.rankFirms({ registry, config: rules.config, buybox: rules.buybox, asOf: today }).filter((r) => !kind || r.kinds.includes(kind)) : [];
  return { builtAt: registry?.builtAt ?? null, kinds: I.KINDS, rows: rows.map((r) => ({ ...r, registration: regs.firms?.[r.key]?.state ?? null })) };
}

export async function intermediaryDetail(client, key) {
  const [I, rules] = await Promise.all([engine('src/intermediaries.mjs'), loadRules()]);
  const snap = await client.load(INTERMEDIARY_DOCS);
  const registry = snap.docs['intermediaries/registry.json'] ?? null;
  const firm = registry?.firms?.[need(key, 'A firm key')];
  if (!firm) return null;
  const regs = snap.docs['intermediaries/registrations.json'] ?? { firms: {}, credibilityPackage: null };
  const row = I.rankFirms({ registry, config: rules.config, buybox: rules.buybox, asOf: new Date().toISOString().slice(0, 10) }).find((r) => r.key === key);
  return { firm, row, kinds: I.KINDS, states: I.REG_STATES, mandates: firm.mandates.map((id) => registry.mandates[id]).filter(Boolean).sort((a, b) => String(b.date).localeCompare(String(a.date))),
    registration: regs.firms?.[key] ?? null, credibilityPackage: regs.credibilityPackage ?? null };
}

export async function setRegistration(client, { key, state, by, recertifyBy }) {
  const [{ LOADS }, I] = await Promise.all([engine('src/uow.mjs'), engine('src/intermediaries.mjs')]);
  const { result } = await client.unitOfWork(LOADS.intermediaries, (dir) => I.setRegistration({ dir, key: need(key, 'A firm key'), state, by, recertifyBy: recertifyBy || null }));
  return result;
}

// The route to a seller (E19-S4), for the candidate page.
export async function routeOf(client, sellerKey) {
  const I = await engine('src/intermediaries.mjs');
  const snap = await client.load(INTERMEDIARY_DOCS);
  if (!snap.docs['intermediaries/registry.json']) return null;
  return I.routeFor({ registry: snap.docs['intermediaries/registry.json'], manual: snap.docs['intermediaries/manual.json'] ?? {}, registrations: snap.docs['intermediaries/registrations.json'] ?? {}, sellerKey });
}

// Buyer-list re-certifications due soon (E19-S3), for the Status page.
export async function registrationReminders(client) {
  const [I, rules] = await Promise.all([engine('src/intermediaries.mjs'), loadRules()]);
  const snap = await client.load(['intermediaries/registrations.json']);
  return I.registrationReminders({ registrations: snap.docs['intermediaries/registrations.json'] ?? {}, asOf: new Date().toISOString().slice(0, 10), withinDays: rules.config.intermediaries?.reminderDays ?? 30 });
}

// ---- The market data pack (PRD next-five E20) -----------------------------------------------------------------------------------
// The latest stored pack (market/<quarter>.json), aggregates only. For the principals; publishing waits for counsel (Q25).
export async function latestMarketPack(client) {
  const snap = await client.load(['market/']);
  const keys = Object.keys(snap.docs).filter((k) => /^market\/\d{4}-\d{2}-\d{2}\.json$/.test(k)).sort();
  return keys.length ? snap.docs[keys.at(-1)] : null;
}
