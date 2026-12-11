// The Detective's judgement (docs/detective.md): pure code, no model and no network.
// The model proposes structured claims ("A merged into B", "the loan was assigned to C"); this file decides what survives:
//   - a claim whose quote is not in the text really fetched from its URL is kept, marked unusable, and counts for nothing;
//   - a source only counts toward confidence when it is a public record or the institution's own site, and two pages on the
//     same site count once;
//   - the holder, the seat, the verification state and the confidence tier are worked out here, never taken from the model;
//   - a person, an email address or a phone number survives only as a verbatim quote from the institution's own page, and
//     then only as "unconfirmed".
// Fails closed throughout: anything unknown, unparseable or contradicted lowers the verdict, never raises it.
import { checkQuote, canonUrl, hostBlocked, normText } from './model.mjs';
import { resolveOwnershipChain, OWNERSHIP_VERIFICATION_STATES, HOLDER_KINDS } from './sourcing.mjs';
import { VETERAN_SEATS } from './cre-veteran.mjs';
import { SEAT_AUDIENCE } from './engagement.mjs';

export const QUESTION_IDS = Object.freeze(['holder_identity', 'successor', 'assignment', 'servicer', 'loan_status', 'seat']);
export const CLAIM_TYPES = Object.freeze([
  'recorded_beneficiary', 'still_operating', 'successor', 'failed', 'assigned', 'securitized',
  'servicer', 'special_servicer', 'paid_off', 'foreclosed', 'seat_function', 'contact',
]);
export const VALUE_KINDS = Object.freeze(['bank', 'trust', 'servicer', 'fund', 'government', 'other', 'none']);
// Which open question each kind of claim answers.
export const CLAIM_QUESTION = Object.freeze({
  recorded_beneficiary: 'holder_identity', still_operating: 'successor', successor: 'successor', failed: 'successor',
  assigned: 'assignment', securitized: 'assignment', servicer: 'servicer', special_servicer: 'servicer',
  paid_off: 'loan_status', foreclosed: 'loan_status', seat_function: 'seat', contact: 'seat',
});
export const SOURCE_TIERS = Object.freeze(['public_record', 'institution', 'secondary']);
export const CONFIDENCE_TIERS = Object.freeze(['high', 'medium', 'low', 'conflicting']);
// [CONFIRM] How many independent verified primary sources must agree on the holder for "high". One gives "medium".
export const PRIMARY_SOURCES_FOR_HIGH = 2;
// Which seat decides, by capital structure. The same mapping the Morning Desk uses (src/sourcer-desk.mjs), except that an
// unknown structure has no seat here: there is nobody to write to until the holder is known.
export const SEAT_BY_STRUCTURE = Object.freeze({
  bank_whole_loan: 'special_assets', sba_504_first_lien: 'special_assets', cmbs_trust: 'servicer',
  debt_fund_bridge_clo: 'special_assets', fdic_receivership: 'advisor', oreo_fee_simple: 'special_assets', unknown_or_unverified: null,
});
export const CONTACT_STATUS = 'unconfirmed';

const MOVE_CLAIMS = ['successor', 'failed', 'assigned', 'securitized'];           // the debt, or the lender itself, went to someone else
const INSTITUTION_CLAIMS = ['successor', 'failed'];                                 // these contradict "still operating"; a loan sale does not
const HOLDER_VALUE_CLAIMS = ['recorded_beneficiary', ...MOVE_CLAIMS];
const NEEDS_VALUE = [...HOLDER_VALUE_CLAIMS, 'servicer', 'special_servicer', 'foreclosed', 'seat_function'];
const PRIMARY_TIERS = ['public_record', 'institution'];
// Only suffixes nobody outside government can register. A .us name is open to anyone, so a county office on one is listed by a
// principal in primaryDomains instead.
const PUBLIC_RECORD_SUFFIXES = ['.gov', '.mil'];
const MIN_OWN_HOST_TOKEN = 4;                                                       // shortest distinctive name that may match a hostname
const MIN_PHONE_DIGITS = 7;
const MAX_HOPS = 6;
const MAX_GAP_CHARS = 300;
const STATE_RANK = Object.freeze(Object.fromEntries(OWNERSHIP_VERIFICATION_STATES.map((s) => [s, ['unknown', 'recorded_only', 'inferred', 'verified_current'].indexOf(s)])));
const GENERIC_NAME_WORDS = new Set(['bank', 'banking', 'national', 'community', 'trust', 'savings', 'federal', 'credit', 'union', 'association', 'financial', 'group', 'capital', 'of', 'and', 'state', 'commercial', 'mortgage', 'services', 'servicing', 'holdings', 'partners']);
const NAME_SUFFIX = /\b(the|n a|na|national association|inc|incorporated|llc|l l c|corp|corporation|company|co|ltd|lp|fsb|ssb)\b/g;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE_RE = /(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/g;
const REMOVED = '[removed]';

const str = (v) => (typeof v === 'string' ? v.trim() : '');
const digits = (v) => String(v ?? '').replace(/\D/g, '');

// Two spellings of one institution compare equal: case, punctuation and the legal suffix are ignored.
export const nameKey = (name) => normText(name).replace(NAME_SUFFIX, ' ').replace(/\s+/g, ' ').trim();
const mentions = (text, name) => { const k = nameKey(name); return k.length > 1 && ` ${nameKey(text)} `.includes(` ${k} `); };
export const scrubContactDetails = (text) => String(text ?? '').replace(EMAIL_RE, REMOVED).replace(PHONE_RE, REMOVED);

const hostOf = (url) => { try { return new URL(String(url).trim()).hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, ''); } catch { return null; } };
const under = (host, domain) => { const d = String(domain ?? '').toLowerCase().replace(/^\*?\./, ''); return Boolean(d) && (host === d || host.endsWith(`.${d}`)); };

// Is this hostname the institution's own? Only when a principal listed the domain. A hostname that merely contains the bank's
// name proves nothing: anyone can register firstdesert-bank.example, and a contact copied from it would be an invented one.
export function isInstitutionHost(url, institutionDomains = []) {
  const host = hostOf(url);
  return Boolean(host) && institutionDomains.some((d) => under(host, d));
}

// The tier is decided from the hostname in code. The model's opinion of its own source is never asked.
export function sourceTier(url, { institutionDomains = [], primaryDomains = [] } = {}) {
  const host = hostOf(url);
  if (!host) return 'secondary';
  if (PUBLIC_RECORD_SUFFIXES.some((s) => host.endsWith(s)) || primaryDomains.some((d) => under(host, d))) return 'public_record';
  return isInstitutionHost(url, institutionDomains) ? 'institution' : 'secondary';
}

// Two pages on one site are one source. A .us host is kept whole (co.travis.tx.us and co.bexar.tx.us are different offices).
export function sourceFamily(url) {
  const host = hostOf(url);
  if (!host) return '';
  return host.endsWith('.us') ? host : host.split('.').slice(-2).join('.');
}

export const leadNames = (lead) => {
  const i = lead?.ownershipInput ?? {};
  return [i.recordedLender, i.currentHolder, i.mergedInto, i.specialServicer, i.titleEntity, lead?.label].map(str).filter(Boolean);
};

const CLAIM_TEXT = Object.freeze({
  recorded_beneficiary: (f) => `The recorded lender or beneficiary on the loan to ${f.subject} is ${f.valueName}.`,
  still_operating: (f) => `${f.subject} is still an operating institution under that name.`,
  successor: (f) => `${f.subject} merged into, was acquired by, or was renamed ${f.valueName}.`,
  failed: (f) => `${f.subject} failed, and ${f.valueName} took over or acquired it.`,
  assigned: (f) => `${f.subject} assigned or sold the loan to ${f.valueName}.`,
  securitized: (f) => `The loan from ${f.subject} is held in the securitization trust ${f.valueName}.`,
  servicer: (f) => `${f.valueName} is the master or primary servicer for ${f.subject}.`,
  special_servicer: (f) => `${f.valueName} is the special servicer for ${f.subject}.`,
  paid_off: (f) => `A release, reconveyance or satisfaction of the loan held by ${f.subject} was recorded.`,
  foreclosed: (f) => `${f.subject} took title to the property by foreclosure, in the name of ${f.valueName}.`,
  seat_function: (f) => `${f.subject} has a group named ${f.valueName} that handles problem loans or loan sales.`,
  contact: (f) => `${f.subject} publishes a contact for that group.`,
});

// A contact claim is kept only when every part of it is in the quote. A part that is not is blanked; nothing left means no contact.
function quotedContact(r, quote) {
  const name = str(r.contact_name), role = str(r.contact_role), email = str(r.contact_email).toLowerCase(), phone = str(r.contact_phone);
  const inQuote = (v) => { const n = normText(v); return n.length > 1 && ` ${normText(quote)} `.includes(` ${n} `); };
  const phoneDigits = digits(phone).replace(/^1(?=\d{10}$)/, '');
  const kept = {
    name: name && inQuote(name) ? name : '',
    role: role && inQuote(role) ? role : '',
    email: email && String(quote).toLowerCase().includes(email) ? email : '',
    phone: phoneDigits.length >= MIN_PHONE_DIGITS && digits(quote).includes(phoneDigits) ? phone : '',
  };
  return kept.name || kept.email || kept.phone ? kept : null;
}

// What an unusable finding may still carry: nothing a principal could mistake for a contact.
function seal(f) {
  if (f.usable) return f.claimType === 'contact' ? f : { ...f, quote: scrubContactDetails(f.quote) };
  if (f.claimType === 'contact') return { ...f, subject: '', valueName: '', quote: '', contact: null, claim: 'A contact claim was removed: it could not be verified.' };
  return { ...f, quote: scrubContactDetails(f.quote) };
}

// Turns the model's raw answer into findings held to the ledger of what was really retrieved.
// blockedDomains: models.research.fetchBlockedDomains. A finding from one is dropped outright, not kept.
export function processDetectiveFindings({ raw, ledger, lead, blockedDomains = [], institutionDomains = [], primaryDomains = [] }) {
  const dropped = [];
  const rows = [];
  for (const r of Array.isArray(raw?.findings) ? raw.findings : []) {
    const base = { oldId: str(r?.id), claimType: str(r?.claim_type), subject: str(r?.subject), valueName: str(r?.value_name), quote: str(r?.quote), sourceUrl: str(r?.source_url) };
    if (!CLAIM_TYPES.includes(base.claimType)) { dropped.push({ oldId: base.oldId, reason: `unknown claim type "${base.claimType}"` }); continue; }
    if (!base.quote || !base.sourceUrl || !base.subject) { dropped.push({ oldId: base.oldId, reason: 'missing subject, quote or URL' }); continue; }
    const blockedBy = hostBlocked(base.sourceUrl, blockedDomains);
    if (blockedBy) { dropped.push({ oldId: base.oldId, reason: `source is a blocked domain (${blockedBy})`, blocked: blockedBy }); continue; }
    rows.push({ r, base, quoteStatus: checkQuote(ledger, base.sourceUrl, base.quote) });
  }
  // A name is "known" when the lead carries it, or a verified quote in this run names it as where the debt went next.
  const known = new Set([...leadNames(lead), ...rows.filter((x) => x.quoteStatus === 'verified' && mentions(x.base.quote, x.base.valueName)).map((x) => x.base.valueName)].map(nameKey).filter(Boolean));

  const findings = rows.map(({ r, base, quoteStatus }, n) => {
    const reasons = [];
    if (quoteStatus !== 'verified') reasons.push(QUOTE_REASON[quoteStatus] ?? 'the quote could not be checked');
    const pageText = ledger.sources.get(canonUrl(base.sourceUrl))?.texts.join(' ') ?? '';
    if (!known.has(nameKey(base.subject))) reasons.push(`"${base.subject}" is not a name from the lead or from a verified step in the chain`);
    else if (quoteStatus === 'verified' && !mentions(pageText, base.subject)) reasons.push(`the page does not name ${base.subject}, so it may be about a different institution`);
    if (NEEDS_VALUE.includes(base.claimType) && !mentions(base.quote, base.valueName)) reasons.push('the quote does not name the party the claim names');
    const contact = base.claimType === 'contact' ? quotedContact(r, base.quote) : null;
    const tier = sourceTier(base.sourceUrl, { institutionDomains, primaryDomains });
    if (base.claimType === 'contact') {
      if (!contact) reasons.push('no name, email or phone in the claim appears in the quote');
      if (tier !== 'institution') reasons.push("the page is not the institution's own site");
    }
    const valueId = digits(r.value_id);
    const f = {
      id: `D${n + 1}`, oldId: base.oldId, questionId: CLAIM_QUESTION[base.claimType], claimType: base.claimType, subject: base.subject, valueName: base.valueName,
      valueKind: VALUE_KINDS.includes(r.value_kind) ? r.value_kind : 'other',
      // An identifier (a CIK, an FDIC certificate) is kept only when the quote or the URL shows it.
      valueId: valueId && (digits(base.quote).includes(valueId) || digits(base.sourceUrl).includes(valueId)) ? valueId : '',
      effectiveDate: /^\d{4}(-\d{2}){0,2}$/.test(str(r.effective_date)) ? str(r.effective_date) : '',
      quote: base.quote, sourceUrl: base.sourceUrl, sourceTitle: str(r.source_title), tier, family: sourceFamily(base.sourceUrl),
      quoteStatus, supportVerdict: 'not run', usable: reasons.length === 0, unusableReasons: reasons, ...(base.claimType === 'contact' ? { contact } : {}),
    };
    return seal({ ...f, claim: CLAIM_TEXT[f.claimType](f) });
  });
  const gaps = (Array.isArray(raw?.gaps) ? raw.gaps : []).filter((g) => QUESTION_IDS.includes(g?.question_id))
    .map((g) => ({ questionId: g.question_id, why: scrubContactDetails(str(g.why)).slice(0, MAX_GAP_CHARS) }));
  return { findings, dropped, gaps };
}
const QUOTE_REASON = Object.freeze({
  no_source: 'the cited URL was never retrieved in this run',
  failed: 'the quote is not in the text retrieved from that URL',
  unchecked: 'the URL was seen but its text was not retrieved, so the quote cannot be checked',
  verified_pool: 'the quote was found only in text that cannot be tied to that URL',
});

// The support check (src/research.mjs auditSupport): does the quote say what the claim says? `verdicts` is its Map, or null when
// the check did not run. No "yes", no use: a finding the check did not clear cannot raise confidence.
export function applySupportVerdicts(findings, verdicts) {
  return findings.map((f) => {
    if (!f.usable) return f;
    const v = verdicts ? verdicts.get(f.id) ?? 'missing' : 'not run';
    if (v === 'yes') return { ...f, supportVerdict: v };
    return seal({ ...f, supportVerdict: v, usable: false, unusableReasons: [...f.unusableReasons, v === 'not run' ? 'the support check did not run' : `the support check said "${v}"`] });
  });
}

const holderKindOf = (valueKind) => (valueKind === 'bank' ? 'bank' : valueKind === 'trust' ? 'trust' : 'other');
function byValue(findings) {
  const groups = new Map();
  for (const f of findings) { const k = nameKey(f.valueName); groups.set(k, [...(groups.get(k) ?? []), f]); }
  return groups;
}
const conflict = (questionId, subject, findings, note) => ({ questionId, subject, note, claims: findings.map((f) => ({ findingId: f.id, claim: f.claim, sourceUrl: f.sourceUrl })) });

// Follows the verified claims from the holder the lead names to the holder today. Stops, and says so, where sources disagree.
function walkChain({ lead, usable }) {
  const input = lead.ownershipInput ?? {};
  const contradictions = [];
  const path = [];
  let patch = {};
  const baseName = str(input.currentHolder) || str(input.mergedInto) || str(input.recordedLender) || null;
  let current = baseName ? { name: baseName, key: nameKey(baseName), kind: lead.holderKind ?? 'bank' } : null;
  if (!current) {
    const recorded = byValue(usable.filter((f) => f.claimType === 'recorded_beneficiary'));
    if (recorded.size > 1) contradictions.push(conflict('holder_identity', str(input.titleEntity) || lead.id, [...recorded.values()].flat(), 'Verified records name different lenders on this loan.'));
    if (recorded.size === 1) {
      const [key, fs] = [...recorded.entries()][0];
      current = { name: fs[0].valueName, key, kind: holderKindOf(fs[0].valueKind) };
      patch = { recordedLender: fs[0].valueName, holderKind: current.kind };
      path.push({ from: null, to: current.name, claimType: 'recorded_beneficiary', findingIds: fs.map((f) => f.id) });
    }
  }
  const visited = new Set(current ? [current.key] : []);
  let conflicted = contradictions.length > 0;
  for (let hop = 0; current && !conflicted && hop < MAX_HOPS; hop++) {
    const moves = usable.filter((f) => MOVE_CLAIMS.includes(f.claimType) && nameKey(f.subject) === current.key);
    const stays = usable.filter((f) => f.claimType === 'still_operating' && nameKey(f.subject) === current.key);
    const targets = byValue(moves);
    const gone = moves.filter((f) => INSTITUTION_CLAIMS.includes(f.claimType));
    if (targets.size > 1) { contradictions.push(conflict(moves[0].questionId, current.name, moves, `Verified sources disagree about where ${current.name} or its loan went.`)); conflicted = true; break; }
    if (stays.length && gone.length) { contradictions.push(conflict('successor', current.name, [...stays, ...gone], `One verified source says ${current.name} still operates; another says it merged or failed.`)); conflicted = true; break; }
    if (!targets.size) break;
    const [key, fs] = [...targets.entries()][0];
    if (visited.has(key)) break;
    const f = fs[0];
    const receiver = f.claimType === 'failed' && f.valueKind === 'government';
    if (receiver) patch = { ...patch, fdicReceivership: true };
    else if (f.claimType === 'successor' || f.claimType === 'failed') patch = { ...patch, mergedInto: f.valueName };
    else if (f.claimType === 'securitized') patch = { ...patch, holderKind: 'trust', currentHolder: f.valueName, ...(fs.find((x) => x.valueId) ? { cmbsTrustCik: fs.find((x) => x.valueId).valueId } : {}) };
    else patch = { ...patch, holderKind: holderKindOf(f.valueKind), currentHolder: f.valueName };
    path.push({ from: current.name, to: f.valueName, claimType: f.claimType, findingIds: fs.map((x) => x.id) });
    current = { name: f.valueName, key, kind: receiver ? 'other' : f.claimType === 'securitized' ? 'trust' : INSTITUTION_CLAIMS.includes(f.claimType) ? current.kind : holderKindOf(f.valueKind) };
    visited.add(key);
  }
  return { current, patch, path, contradictions, conflicted, fromLead: Boolean(baseName) };
}

const PULL_NOTE_PROOF = "The seller's payoff statement and the original note with its endorsements or allonges. No public record proves who holds the note today.";

function openQuestionsFor({ questions, findings, contradictions, gaps, researched, input }) {
  const open = [];
  for (const q of questions) {
    const about = findings.filter((f) => f.questionId === q.id);
    const settled = about.some((f) => f.usable && PRIMARY_TIERS.includes(f.tier)) && !contradictions.some((c) => c.questionId === q.id);
    if (settled) continue;
    const status = contradictions.some((c) => c.questionId === q.id) ? 'contradicted'
      : !researched || !q.researchable ? 'not_researched'
        : about.some((f) => f.usable) ? 'secondary_source_only'
          : about.length ? 'unverified_only' : 'no_evidence';
    const gap = gaps.find((g) => g.questionId === q.id)?.why ?? '';
    open.push({ id: q.id, ask: q.ask, status, pull: q.pull, ...(q.researchable ? {} : { notResearchedBecause: q.blockedBy }), ...(gap ? { researcherNote: gap } : {}), unverifiedClaims: about.filter((f) => !f.usable && f.claimType !== 'contact').map((f) => f.id) });
  }
  if (!input.hasPayoffOrNoteEndorsement && !input.foreclosedToLender) open.push({ id: 'note_proof', ask: 'Does the party named here hold the note today?', status: 'needs_seller_documents', pull: PULL_NOTE_PROOF, unverifiedClaims: [] });
  return open;
}

// The verdict. Every field is derived here from the deterministic chain and the usable findings.
// researched: false when no model ran (nothing was researchable), so every question is reported as not researched.
export function buildVerdict({ lead, chain, questions, findings, gaps = [], researched = true }) {
  const input = lead.ownershipInput ?? {};
  const usable = findings.filter((f) => f.usable);
  const walk = walkChain({ lead, usable });
  const contradictions = [...walk.contradictions];
  let patch = walk.patch;

  // Servicers (a trust's, or a fund's): one verified name is a fact; two different names is a contradiction, and neither is used.
  const servicers = {};
  for (const [type, field] of [['servicer', 'master'], ['special_servicer', 'special']]) {
    const groups = byValue(usable.filter((f) => f.claimType === type));
    if (groups.size > 1) contradictions.push(conflict('servicer', walk.current?.name ?? lead.id, [...groups.values()].flat(), `Verified sources name different ${type.replace('_', ' ')}s. The latest filing decides; a principal reads both.`));
    if (groups.size === 1) { const fs = [...groups.values()][0]; servicers[field] = { name: fs[0].valueName, findingIds: fs.map((f) => f.id), primary: fs.some((f) => PRIMARY_TIERS.includes(f.tier)) }; }
  }
  if (servicers.special) patch = { ...patch, specialServicer: servicers.special.name };

  const foreclosed = walk.current ? usable.filter((f) => f.claimType === 'foreclosed' && nameKey(f.subject) === walk.current.key) : [];
  if (foreclosed.length) patch = { ...patch, foreclosedToLender: true, titleEntity: foreclosed[0].valueName };
  const released = usable.filter((f) => f.claimType === 'paid_off' && PRIMARY_TIERS.includes(f.tier));
  const loanStatus = released.length ? 'released_or_paid_off' : foreclosed.length ? 'foreclosed_to_lender' : 'no_release_shown';

  const holderKind = HOLDER_KINDS.includes(lead.holderKind) ? lead.holderKind : 'bank';
  const after = resolveOwnershipChain({ assetId: lead.id, holderKind, ...input, ...patch });
  // Only a claim about who holds the loan supports the holder. "The lender still operates" does not say it still holds this note.
  const supports = walk.current ? usable.filter((f) => HOLDER_VALUE_CLAIMS.includes(f.claimType) && nameKey(f.valueName) === walk.current.key) : [];
  const families = [...new Set(supports.filter((f) => PRIMARY_TIERS.includes(f.tier)).map((f) => f.family))].sort();
  const holderConflict = walk.conflicted;

  const tier = holderConflict ? 'conflicting' : families.length >= PRIMARY_SOURCES_FOR_HIGH ? 'high' : families.length === 1 ? 'medium' : 'low';
  // Public records can show who the lender became. Only a seller's documents prove the note is still held, so research alone
  // raises a bank or fund loan no higher than "inferred". A securitized loan is the exception: the trust's own filings are the
  // record, so two independent primary sources and a verified special servicer reach "verified_current".
  const base = chain.verificationStatus;
  let verification = base;
  if (holderConflict) verification = STATE_RANK[base] > STATE_RANK.recorded_only ? 'recorded_only' : base;
  else if (families.length) {
    const raised = after.capitalStructure === 'cmbs_trust' && tier === 'high' && servicers.special?.primary ? 'verified_current' : 'inferred';
    verification = STATE_RANK[raised] > STATE_RANK[base] ? raised : base;
  }

  const fdicName = after.capitalStructure === 'fdic_receivership' ? after.handoffBlock.currentHolder : null;
  const chainName = after.handoffBlock.currentHolder !== 'unknown' ? after.handoffBlock.currentHolder : null;
  const name = fdicName ?? walk.current?.name ?? chainName;
  const holder = {
    name: name ?? null,
    kind: name ? (after.capitalStructure === 'cmbs_trust' ? 'trust' : walk.current?.kind ?? holderKind) : null,
    capitalStructure: after.capitalStructure,
    basis: !name ? 'none' : walk.path.length ? 'research' : 'lead_record',
    path: walk.path, evidence: supports.map((f) => f.id),
  };

  const structureSeat = SEAT_BY_STRUCTURE[after.capitalStructure] ?? null;
  const seatHold = holderConflict ? 'Sources disagree about the holder. Settle that before choosing a seat.'
    : loanStatus === 'released_or_paid_off' ? 'A release of the loan is on record. There may be no loan to buy; confirm before any touch.'
      : !structureSeat ? 'Nobody is identified as holding the debt, so there is no seat to write to.' : '';
  const seatName = seatHold ? null : structureSeat;
  if (seatName && !VETERAN_SEATS.includes(seatName)) throw new Error(`Seat "${seatName}" is not one of the veteran seats (${VETERAN_SEATS.join(', ')}).`);
  const seat = {
    seat: seatName, audience: seatName ? SEAT_AUDIENCE[seatName] : null, basis: 'capital_structure',
    decisionSeats: after.layers.layer3_decisionSeats.primaryDecisionSeats, hold: seatHold,
    evidence: usable.filter((f) => f.claimType === 'seat_function').map((f) => f.id),
  };

  // A contact is a verbatim quote from the institution's own page, and still only a candidate for a principal.
  const contacts = usable.filter((f) => f.claimType === 'contact' && f.tier === 'institution' && f.contact).map((f) => ({
    ...f.contact, institution: f.subject, sourceUrl: f.sourceUrl, quote: f.quote, findingId: f.id, status: CONTACT_STATUS,
    note: "Copied from the institution's own public page. A principal confirms the person and the role before any use.",
  }));

  return {
    holder, seat, verification,
    confidence: { tier, agreeingPrimarySources: families.length, sources: families, rule: `high needs ${PRIMARY_SOURCES_FOR_HIGH} independent verified primary sources that agree; one gives medium; none gives low; a disagreement gives conflicting` },
    contradictions,
    openQuestions: openQuestionsFor({ questions, findings, contradictions, gaps, researched, input }),
    servicers, loanStatus, contacts,
    // What the verified findings would change in the lead's ownershipInput. Proposed only: a principal edits the lead.
    proposedOwnershipInput: patch,
    chainBefore: { capitalStructure: chain.capitalStructure, verificationStatus: chain.verificationStatus },
    chainGaps: after.verificationGaps,
  };
}
