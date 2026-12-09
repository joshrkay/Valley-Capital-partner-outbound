// Agent 1: the suppression and cadence guard. Code only, no model. It decides whether a touch may happen, enforces the sequence and the caps,
// stops everything on a reply or an opt-out, and logs every decision. It has no way to send anything: a person sends, then records it here.
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { readJson, readJsonl, writeJson, appendJsonl, exists, audit } from './store.mjs';

const DAY = 86400000;
export const norm = (s) => String(s ?? '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
const dateOf = (d) => new Date(d);
const ymd = (d) => dateOf(d).toISOString().slice(0, 10);
const dayNum = (d) => Math.floor(Date.parse(`${ymd(d)}T00:00:00Z`) / DAY);
const daysBetween = (a, b) => dayNum(a) - dayNum(b);
const addDays = (d, n) => new Date((dayNum(d) + n) * DAY).toISOString().slice(0, 10);
const emailParts = (e) => { const m = String(e ?? '').toLowerCase().match(/^([^@\s]+)@([^@\s]+)$/); return m ? { local: m[1], domain: m[2] } : null; };
const phrase = (haystackNorm, needle) => { const n = norm(needle); return n.length > 1 && ` ${haystackNorm} `.includes(` ${n} `); };

// A person's name for matching: NFKD with Latin accents folded, lower case, any script, "Last, First" read as "First Last", initials,
// honorifics and suffixes dropped ("Dr. Jordan A. Sample, Jr.", "Sample, Jordan" and "jordan sample" are the same name; "José Sample" and
// "Jose Sample" too; "Léa" and "Léo" are two). A name in another script is a name: the old form turned every run outside a-z0-9 into a
// space, so such a name came out empty and matched every other one. Institutions keep `norm`.
// Stored suppression hashes were made with the old form (legacyNormName), so nameHashes and personHashes return both wherever they
// differ, and no entry stored before stops matching.
const HONORIFICS = new Set(['mr', 'mrs', 'ms', 'miss', 'mx', 'dr', 'prof', 'sir', 'jr', 'sr', 'ii', 'iii', 'iv', 'esq', 'phd', 'cpa', 'cfa']);
// Credentials that follow a name ("Jordan Sample, MBA"). Dropped only at the end of the name and only while two tokens remain, so a surname
// that is also a credential ("Jordan Mai") stays a name.
const CREDENTIALS = new Set(['mba', 'cfp', 'jd', 'ccim', 'mai', 'sior', 'cmb', 'cma', 'cia', 'frm', 'pmp', 'cams', 'crcm']);
// Letters that fold to Latin letters without decomposing under NFD. Exported so that the redaction of a name in a text is built from the SAME
// table the name's tokens are (src/forget.mjs), and the two cannot drift.
export const LETTER_FOLD = Object.freeze({ ø: 'o', ł: 'l', đ: 'd', ð: 'd', ß: 'ss', æ: 'ae', œ: 'oe', þ: 'th', ı: 'i' });
const FOLD_RE = new RegExp(`[${Object.keys(LETTER_FOLD).join('')}]`, 'g');
const foldName = (s) => String(s ?? '').normalize('NFKD').replace(/([A-Za-z])\p{M}+/gu, '$1').normalize('NFC').toLowerCase().replace(FOLD_RE, (c) => LETTER_FOLD[c]).replace(/\bph\.\s?d\b/g, 'phd').replace(/&/g, ' and ');
const tokensOf = (s) => foldName(s).split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean);
const initialOrHonorific = (t) => /^[a-z0-9]$/.test(t) || HONORIFICS.has(t);   // a single non-Latin character can be a whole name, so it stays
const keepName = (tokens) => { const t = tokens.filter((x) => !initialOrHonorific(x)); while (t.length > 2 && CREDENTIALS.has(t.at(-1))) t.pop(); return t; };
export function nameTokens(name) {
  const s = String(name ?? '');
  const parts = s.split(',');
  if (parts.length === 2) {   // "Sample, Jordan": one comma, ONE token on the left, one to three on the right, none of them a suffix or a credential
    const left = keepName(tokensOf(parts[0]));
    const rawRight = tokensOf(parts[1]);
    const right = rawRight.filter((t) => !initialOrHonorific(t));
    if (left.length === 1 && right.length >= 1 && right.length <= 3 && !rawRight.some((t) => HONORIFICS.has(t) || CREDENTIALS.has(t))) return [...right, ...left];
  }
  return keepName(tokensOf(s));   // otherwise the comma is ignored and the order is as written ("Jordan Sample, Chief Credit Officer", "Jordan Sample, MBA")
}
export const normName = (name) => nameTokens(name).join(' ');
// The words of a text, folded the same way (honorifics kept, no reordering, initials dropped): to look for a suppressed name in a page.
export const nameWords = (text) => tokensOf(text).filter((t) => !/^[a-z0-9]$/.test(t));
const legacyNormName = (name) => norm(name).split(' ').filter((t) => t.length > 1 && !HONORIFICS.has(t)).join(' ');
// What a name is checked as. The old form and the new; and, for a name with a comma whose left side is two tokens or more ("Jordan Sample,
// Chief Credit Officer"), the left side alone. More candidate forms is the safe direction on the check side. Never used to STORE an entry.
const leftOfComma = (name) => { const parts = String(name ?? '').split(','); const l = parts.length >= 2 ? keepName(tokensOf(parts[0])) : []; return l.length >= 2 ? l.join(' ') : ''; };
// With exactly one comma, every reading is a candidate: the written order, the swapped order whatever the length of the left side (what the
// first version of this rule stored: right side then left side), and the left side alone.
const commaForms = (name) => {
  const parts = String(name ?? '').split(',');
  if (parts.length !== 2) return [];
  const L = tokensOf(parts[0]);
  const R = tokensOf(parts[1]);
  const l = L.filter((t) => !initialOrHonorific(t));
  const r = R.filter((t) => !initialOrHonorific(t));
  const out = [keepName([...L, ...R]).join(' ')];
  if (l.length && r.length) out.push([...r, ...l].join(' '), [...keepName(R), ...keepName(L)].join(' '));
  return out;
};
const nameForms = (name) => [...new Set([normName(name), legacyNormName(name), leftOfComma(name), ...commaForms(name)].filter(Boolean))];
const ascii = (s) => !/[^\x00-\x7f]/.test(String(s ?? ''));

// Suppression without plain text (PRD E7-S3): a forgotten person stays suppressed as hashes, so the list never holds their name or
// address, and the guard still matches them. An address is hashed alone; a person with each name the institution goes by (its name,
// aliases and key), so the same name at another bank is someone else. A plain person entry, hashed, matches the name anywhere, as before.
const H = (s) => `sha256:${createHash('sha256').update(`valley-outbound|${s}`).digest('hex')}`;
export const emailHashes = (email) => { const e = String(email ?? '').trim().toLowerCase(); return e ? [H(`email|${e}`)] : []; };
const instsOf = (institutions) => [...new Set(institutions.map(norm).filter(Boolean))];
// To MATCH: both forms. To STORE a new entry: the new form only, so an entry for "Léa Sample" does not also suppress "Léo Sample" (the old
// form of both is "sample").
export const nameHashes = (name) => nameForms(name).map((n) => H(`person|${n}`));
export const personHashes = (name, institutions = []) => nameForms(name).flatMap((n) => instsOf(institutions).map((i) => H(`person-at|${n}|${i}`)));
export const nameHashesStored = (name) => { const n = normName(name); return n ? [H(`person|${n}`)] : []; };
export const personHashesStored = (name, institutions = []) => { const n = normName(name); return n ? instsOf(institutions).map((i) => H(`person-at|${n}|${i}`)) : []; };
const hit = (e, hashes) => Array.isArray(e.hashes) && hashes.some((h) => e.hashes.includes(h));

// Which suppression entry, if any, covers this address or this person at this institution. Shared by the guard and by the functions
// that name a person or set an address (src/accounts.mjs), so a suppressed person is neither contacted nor named again.
export function suppressedEmail(entries, email) {
  const e = String(email ?? '').trim().toLowerCase();
  if (!e) return null;
  return entries.find((x) => x?.type === 'email' && ((x.value && String(x.value).toLowerCase() === e) || hit(x, emailHashes(e)))) ?? null;
}
export function suppressedPerson(entries, name, institutions = []) {
  if (!normName(name)) return null;
  const hs = [...nameHashes(name), ...personHashes(name, institutions)];
  // A plain entry matches as it always did (the same words), and, when either name has a letter outside ASCII, when any form of the one
  // (new, old, left of a comma) is a form of the other: "Jordan Sample" is still "Jordan Sample (李明)", in either direction.
  const mine = new Set(nameForms(name));
  const plain = (v) => (!!legacyNormName(name) && norm(v) === norm(name)) || (!(ascii(v) && ascii(name)) && nameForms(v).some((f) => mine.has(f)));
  return entries.find((x) => x?.type === 'person' && ((x.value && plain(x.value)) || hit(x, hs))) ?? null;
}

// The kill switch outside config.json: a KILL file (on the platform, a KILL document) or OUTBOUND_KILL=1. checkTouch adds config.killSwitch.
export const killFileOn = (dir, env = process.env) => exists(join(dir, 'KILL')) || env.OUTBOUND_KILL === '1';

export function loadContext({ dir, config, env = process.env }) {
  return {
    config,
    suppression: readJson(join(dir, 'suppression.json'), { entries: [] }).entries ?? [],
    touches: readJsonl(join(dir, 'touches.jsonl')),
    senders: readJson(join(dir, 'senders.json'), { senders: [] }).senders ?? [],
    kill: killFileOn(dir, env),
  };
}

// touch: { accountId, institution, aliases?, audience, sector, person: {name,email,phone,phoneType,timezone,mailingAddress},
//          contact: {emailStatus, roleConfirmed, provenance}, channel, sender, step, date, text? }
export function checkTouch(touch, ctx) {
  const { config } = ctx;
  const errors = [];
  const warnings = [];
  const err = (code, message) => errors.push({ code, message });
  const warn = (code, message) => warnings.push({ code, message });
  const person = touch.person ?? {};
  const contact = touch.contact ?? {};
  const em = emailParts(person.email);
  const date = touch.date ?? new Date().toISOString();
  const day = ymd(date);

  // 1. Kill switch.
  if (config.killSwitch || ctx.kill) err('KILL_SWITCH', 'The kill switch is on. Nothing sends until it is turned off.');

  // 2. Channel.
  if (config.channels.banned?.[touch.channel]) err('CHANNEL_BANNED', config.channels.banned[touch.channel]);
  else if (!config.channels.allowed.includes(touch.channel)) err('CHANNEL_UNKNOWN', `"${touch.channel}" is not an allowed channel (${config.channels.allowed.join(', ')}).`);

  // 3. Sender, and a complete sender block for the channel.
  const sender = ctx.senders.find((s) => s.id === touch.sender);
  if (!sender) err('SENDER_UNKNOWN', `Sender "${touch.sender}" is not in senders.json.`);
  else {
    const need = config.senderRequired[touch.channel] ?? [];
    const missing = need.filter((k) => !sender[k] || /\[confirm/i.test(String(sender[k])));
    if (missing.length) err('SENDER_INCOMPLETE', `Sender "${sender.id}" is missing ${missing.join(', ')} for a ${touch.channel}. A message without a name, phone and street address must not go out.`);
  }

  // 4. Suppression.
  const instNorm = norm(touch.institution);
  const textNorm = norm(touch.text ?? '');
  for (const e of ctx.suppression) {
    const names = [e.value, ...(e.aliases ?? [])];
    const why = `${e.reason ?? 'suppressed'}${e.added ? `, added ${e.added}` : ''}`;
    if (e.type === 'email' && em && suppressedEmail([e], `${em.local}@${em.domain}`)) err('SUPPRESSED_EMAIL', `This address is suppressed (${why}).`);
    if (e.type === 'domain' && em && (em.domain === String(e.value).toLowerCase() || em.domain.endsWith(`.${String(e.value).toLowerCase()}`))) err('SUPPRESSED_DOMAIN', `This domain is suppressed (${why}).`);
    if (e.type === 'person' && suppressedPerson([e], person.name, [touch.institution, ...(touch.aliases ?? []), touch.institutionKey])) err('SUPPRESSED_PERSON', `This person is suppressed (${why}).`);
    if (e.type === 'institution' && names.some((n) => norm(n) === instNorm || norm(n) === norm(touch.accountId) || (norm(n).length > 3 && phrase(instNorm, n)))) err('SUPPRESSED_INSTITUTION', `This institution is suppressed (${why}).`);
    if (e.type === 'asset' && names.some((n) => phrase(textNorm, n))) err('SUPPRESSED_ASSET_NAMED', `The text names an asset or party under NDA, bid or hold (${why}). Remove it.`);
  }

  // 5. History for this account: a reply, opt-out, meeting or handoff stops the sequence for good.
  const mine = ctx.touches.filter((t) => t.accountId === touch.accountId);
  // Institutions are small worlds: a reply or opt-out from anyone at the bank stops outreach to everyone there, and caps count the whole bank.
  const sameInstitution = (t) => instNorm && t.institution && norm(t.institution) === instNorm;
  const related = ctx.touches.filter((t) => t.accountId === touch.accountId || sameInstitution(t));
  const stop = related.find((t) => (config.stopEvents ?? []).includes(t.type));
  if (stop) err('SEQUENCE_STOPPED', `${stop.accountId === touch.accountId ? 'This account has' : `Another contact at ${touch.institution} (${stop.accountId}) has`} a recorded ${stop.type} (${stop.date}). The sequence is over; a principal takes it from here.`);
  const byDate = (a, b) => dateOf(a.date) - dateOf(b.date);
  const sent = mine.filter((t) => t.type === 'touch').sort(byDate);
  const instSent = related.filter((t) => t.type === 'touch').sort(byDate);
  const quiet = config.caps.institutionOneAtATimeDays ?? 0;
  const other = instSent.filter((t) => t.accountId !== touch.accountId && daysBetween(day, t.date) >= 0 && daysBetween(day, t.date) < quiet).pop();
  if (other) err('OTHER_CONTACT_ACTIVE', `Another person at ${touch.institution} (${other.accountId}) was last contacted ${ymd(other.date)}. One person at a bank at a time: wait until ${addDays(other.date, quiet)}, or ask a principal.`);

  // 6. Contact quality. No touch on any channel until a principal has named the person (PRD E7-S1).
  if (!String(person.name ?? '').trim()) err('PERSON_MISSING', 'No person is named on the account. A principal names one, with a source (outbound account set-person), before any touch.');
  if (touch.channel === 'email') {
    if (!em) err('EMAIL_MISSING', 'No valid business email address on the account.');
    else {
      if ((config.personalDomains ?? []).includes(em.domain)) err('PERSONAL_EMAIL', `${em.domain} is a personal email domain. Business addresses only.`);
      if ((config.roleLocalParts ?? []).includes(em.local)) err('ROLE_EMAIL', `"${em.local}@" is a role address, not a person.`);
    }
    // PRD E7-S3: verified, and sourced. The one rule (emailCheck) that the contact view and the direct route read too.
    for (const p of emailCheck({ address: person.email, contact, day, reverifyDays: config.contacts?.reverifyDays }).problems) err(p.code, p.message);
    if (mine.some((t) => t.type === 'bounce')) err('EMAIL_BOUNCED', 'A previous message to this account bounced.');
  }
  if (touch.channel === 'letter' && !person.mailingAddress) err('ADDRESS_MISSING', 'No mailing address on the account for a letter.');
  if (touch.channel === 'call') {
    if (!person.phone) err('PHONE_MISSING', 'No phone number on the account.');
    else if (!(config.calls?.callablePhoneTypes ?? []).includes(person.phoneType)) err('PHONE_NOT_BUSINESS_LINE', `Phone type is "${person.phoneType ?? 'unknown'}". Only business landlines are called, never mobile or unknown numbers.`);
    // The zone is checked before the time, so a bad zone on the account is named even when the time had to be dropped for it.
    const zoneOk = (tz) => { try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; } };
    if (!person.timezone) err('TIMEZONE_MISSING', 'Calls need the recipient\'s time zone.');
    else if (!zoneOk(person.timezone)) err('TIMEZONE_INVALID', `"${person.timezone}" is not a valid time zone.`);
    else if (!/T\d\d:\d\d/.test(String(date))) err('CALL_TIME_REQUIRED', 'A call needs a date and time (for example 2026-11-17T14:30:00Z) so local calling hours can be checked.');
    else {
      try {
        const parts = new Intl.DateTimeFormat('en-US', { timeZone: person.timezone, hour: 'numeric', hour12: false, weekday: 'short' }).formatToParts(dateOf(date));
        const hour = Number(parts.find((p) => p.type === 'hour').value) % 24;
        const wd = parts.find((p) => p.type === 'weekday').value;
        const [from, to] = config.calls?.hours ?? [9, 17];
        if (['Sat', 'Sun'].includes(wd) || hour < from || hour >= to) err('OUTSIDE_CALL_HOURS', `That is ${wd} ${hour}:00 in ${person.timezone}. Calls go out on weekdays between ${from}:00 and ${to}:00 local time.`);
      } catch { err('TIMEZONE_INVALID', `"${person.timezone}" is not a valid time zone.`); }
    }
  }
  if (!contact.roleConfirmed) err('ROLE_UNCONFIRMED', 'The named person\'s role has not been confirmed. Run the briefer and read its person check first.');
  if (!(contact.provenance ?? []).length) err('NO_PROVENANCE', 'The contact has no recorded source for where its details came from.');

  // 7. Caps.
  const caps = config.caps;
  if (touch.step === 1 && sender) {
    const n = ctx.touches.filter((t) => t.type === 'touch' && t.step === 1 && t.sender === touch.sender && daysBetween(day, t.date) >= 0 && daysBetween(day, t.date) < 7).length;
    if (n >= caps.firstTouchesPerSenderPerWeek) err('CAP_FIRST_TOUCHES_WEEK', `${n} new accounts already touched by ${touch.sender} in the last 7 days (cap ${caps.firstTouchesPerSenderPerWeek}).`);
  }
  if (touch.channel === 'email') {
    const n = ctx.touches.filter((t) => t.type === 'touch' && t.channel === 'email' && t.sender === touch.sender && ymd(t.date) === day).length;
    if (n >= caps.emailsPerSenderPerDay) err('CAP_EMAIL_DAY', `${n} emails already sent by ${touch.sender} on ${day} (cap ${caps.emailsPerSenderPerDay}).`);
  }
  const recent = instSent.filter((t) => daysBetween(day, t.date) >= 0 && daysBetween(day, t.date) < 90).length;
  if (recent >= caps.touchesPerAccountPer90Days) err('CAP_ACCOUNT_90D', `${recent} touches to this institution in the last 90 days (cap ${caps.touchesPerAccountPer90Days}).`);
  const lastAny = instSent[instSent.length - 1];
  if (lastAny && daysBetween(day, lastAny.date) < caps.minGapDays) err('TOO_SOON', `The last touch to this institution was ${ymd(lastAny.date)}. Wait at least ${caps.minGapDays} days between touches.`);
  const last = sent[sent.length - 1];

  // 8. Sequence: the next step, on the right channel, once it is due.
  const seq = config.sequence;
  const expected = seq[sent.length];
  let next = null;
  if (!expected) err('SEQUENCE_COMPLETE', 'The sequence is complete. Move this account to quarterly nurture; do not send another touch.');
  else {
    const due = last ? addDays(last.date, expected.afterDays) : null;
    next = { step: expected.step, channel: expected.channel, due };
    if (touch.step !== expected.step) err('WRONG_STEP', `The next step is ${expected.step}, not ${touch.step}.`);
    if (touch.channel !== expected.channel) err('WRONG_CHANNEL', `Step ${expected.step} is a ${expected.channel}, not a ${touch.channel}.`);
    if (due && day < due) err('NOT_DUE', `Step ${expected.step} is not due until ${due}.`);
  }

  return { allowed: errors.length === 0, errors, warnings, next };
}

// The one rule for a verified address (PRD E7-S3). The guard, the contact view (src/accounts.mjs contactStatus) and the direct route to
// the decision-maker (src/routes.mjs) all read this, so nothing calls an address verified when the guard would refuse it. An address is
// verified on `day` only when every one of these holds:
//   - a principal verified it (src/accounts.mjs verifyEmail runs the checks and records how they know it): a status of "verified" AND a
//     verification record, for this exact address;
//   - the verification is no older than contacts.reverifyDays. With no period set, nothing counts as verified: the rule fails closed;
//   - the address has a source of its own in contact.provenance (where it was seen, and who recorded it). A source for another address,
//     or an entry that names no field, does not count.
// `problems` holds each rule it breaks, as the guard's code and message: EMAIL_UNVERIFIED (state unverified, other_address or expired)
// and EMAIL_UNSOURCED (state unsourced). With no valid address, the verification rules are still checked and the source rule is not:
// the guard reports the missing address itself (EMAIL_MISSING), and the state is "none".
export function emailCheck({ address, contact = {}, day, reverifyDays }) {
  const em = emailParts(address);
  const addr = em ? `${em.local}@${em.domain}` : null;
  const c = contact && typeof contact === 'object' ? contact : {};
  const problems = [];
  const unverified = verificationProblem({ address: addr, contact: c, day, reverifyDays });
  if (unverified) problems.push({ code: 'EMAIL_UNVERIFIED', ...unverified });
  if (addr && !(Array.isArray(c.provenance) ? c.provenance : []).some((p) => p?.field === 'email' && String(p.value ?? '').trim().toLowerCase() === addr)) {
    problems.push({ code: 'EMAIL_UNSOURCED', state: 'unsourced', message: 'The address has no recorded source (where it was seen, and who recorded it). Set it with its source: outbound account set-email.' });
  }
  return { address: addr, verified: !!addr && !problems.length, state: !addr ? 'none' : problems[0]?.state ?? 'verified', problems };
}
function verificationProblem({ address, contact, day, reverifyDays }) {
  if (contact.emailStatus !== 'verified') return { state: 'unverified', message: `Email status is "${contact.emailStatus ?? 'unknown'}". Only verified addresses are used.` };
  const v = contact.verification;
  if (!v || !v.verifiedOn) return { state: 'unverified', message: 'Email status says verified, but no verification is recorded (who checked it, how and when). Verify it: outbound account verify-email.' };
  if (address && String(v.email ?? '').toLowerCase() !== address) return { state: 'other_address', message: 'The verification on record is for a different address than the current one. Verify the current address: outbound account verify-email.' };
  if (!(Number.isInteger(reverifyDays) && reverifyDays > 0)) return { state: 'unverified', message: 'No re-verification period is set (contacts.json reverifyDays), so no address counts as verified.' };
  if (day && daysBetween(day, v.verifiedOn) > reverifyDays) return { state: 'expired', message: `The address was verified on ${v.verifiedOn}. A verification lasts ${reverifyDays} days (contacts.json reverifyDays), so it expired on ${addDays(v.verifiedOn, reverifyDays)}. Verify it again: outbound account verify-email.` };
  return null;
}

// Called after a person has actually sent the touch. Re-checks, then logs. Message text is never stored here.
export function recordTouch(dir, touch, ctx) {
  const r = checkTouch(touch, ctx);
  audit(dir, { type: 'guard_check', accountId: touch.accountId, channel: touch.channel, step: touch.step, allowed: r.allowed, codes: r.errors.map((e) => e.code) });
  if (!r.allowed) { const e = new Error(`Not recorded: ${r.errors.map((x) => x.code).join(', ')}`); e.result = r; throw e; }
  const rec = { type: 'touch', accountId: touch.accountId, institution: touch.institution, step: touch.step, channel: touch.channel, sender: touch.sender, date: ymd(touch.date ?? new Date()), recordedAt: new Date().toISOString() };
  appendJsonl(join(dir, 'touches.jsonl'), rec);
  ctx.touches.push(rec);
  return rec;
}

// Who recorded it (a principal's name, from --by or the web app's session), on the log line and its audit line. Absent when not given.
const byOf = (by) => { const b = String(by ?? '').trim(); return b && b !== 'true' ? { by: b } : {}; };

// A send that has already happened: a person sent it, or a mailbox sync saw it leave (PRD E9-S2). It is ALWAYS recorded, because the log
// must match reality: refusing to log a real send would leave the caps, the cadence and the one-at-a-time rule counting from a false
// history. Any rule the send broke (a cap filled, a suppression added after the draft was approved) is kept on the record and audited.
export function recordObservedSend(dir, touch, ctx, { by } = {}) {
  const r = checkTouch(touch, ctx);
  const codes = r.errors.map((e) => e.code);
  const who = byOf(by);
  const rec = { type: 'touch', accountId: touch.accountId, institution: touch.institution, step: touch.step, channel: touch.channel, sender: touch.sender, date: ymd(touch.date ?? new Date()), recordedAt: new Date().toISOString(), observed: true, ...who, ...(codes.length ? { violations: codes } : {}) };
  appendJsonl(join(dir, 'touches.jsonl'), rec);
  ctx.touches.push(rec);
  audit(dir, { type: codes.length ? 'send_recorded_with_violations' : 'send_recorded', accountId: touch.accountId, channel: touch.channel, step: touch.step, codes, ...who });
  return { rec, violations: r.errors };
}

// The events a principal records (stopEvents in config.json says which of them end the sequence).
export const EVENT_TYPES = Object.freeze(['reply', 'opt_out', 'bounce', 'meeting', 'handoff']);

// A reply, opt-out, bounce, meeting or handoff. An opt-out suppresses the person and address at once. `ref` names the record that caused
// the event (a confirmed call's meeting carries "call:<proposal id>"), so a retried action can see that its event is already logged.
export function recordEvent(dir, { accountId, institution, type, date, note, person, ref, by }, ctx) {
  if (!EVENT_TYPES.includes(type)) throw new Error(`Unknown event "${type}". Use ${EVENT_TYPES.join(', ')}.`);
  const who = byOf(by);
  const rec = { type, accountId, institution, date: ymd(date ?? new Date()), note: note ? String(note).slice(0, 200) : undefined, ...(ref ? { ref: String(ref) } : {}), ...who, recordedAt: new Date().toISOString() };
  appendJsonl(join(dir, 'touches.jsonl'), rec);
  ctx.touches.push(rec);
  if (type === 'opt_out' && person) {
    if (person.email) addSuppression(dir, { type: 'email', value: String(person.email).toLowerCase(), reason: 'opt_out', ...who }, ctx);
    if (person.name) addSuppression(dir, { type: 'person', value: person.name, reason: 'opt_out', ...who }, ctx);
  }
  audit(dir, { type: 'event', accountId, event: type, ...who });
  return rec;
}

export function addSuppression(dir, entry, ctx) {
  const allowed = ['email', 'domain', 'person', 'institution', 'asset'];
  if (!allowed.includes(entry.type)) throw new Error(`Unknown suppression type "${entry.type}". Use ${allowed.join(', ')}.`);
  if (!entry.value && !(Array.isArray(entry.hashes) && entry.hashes.length)) throw new Error('A suppression entry needs a value (or, for a forgotten person, its hashes).');
  const file = join(dir, 'suppression.json');
  const all = readJson(file, { entries: [] });
  const e = { ...entry, added: entry.added ?? new Date().toISOString().slice(0, 10) };
  all.entries.push(e);
  writeJson(file, all);
  ctx?.suppression.push(e);
  audit(dir, { type: 'suppress', entryType: e.type, reason: e.reason, ...(e.by ? { by: e.by } : {}) });
  return e;
}

// Builds the touch to check from an account record and the choices on the command line.
export function touchFromAccount(account, { channel, step, date, sender, text }) {
  return {
    accountId: account.id, institution: account.name, aliases: account.aliases ?? [], institutionKey: account.institutionKey, audience: account.audience ?? account.type, sector: account.sectors?.[0],
    tier: account.tier, person: account.person ?? {}, contact: account.contact ?? {}, channel, sender, step, date, text,
  };
}

// What is due for each account: the next step, or why it is blocked. Uses the same checks as a real touch.
export function dueList(accounts, ctx, { date, sender }) {
  return accounts.map((a) => {
    const sent = ctx.touches.filter((t) => t.accountId === a.id && t.type === 'touch').length;
    const expected = ctx.config.sequence[sent];
    if (!expected) return { accountId: a.id, state: 'sequence_complete' };
    const probe = checkTouch(touchFromAccount(a, { channel: expected.channel, step: expected.step, date, sender }), ctx);
    return { accountId: a.id, step: expected.step, channel: expected.channel, state: probe.allowed ? 'due' : 'blocked', due: probe.next?.due ?? null, blockedBy: probe.errors.map((e) => e.code) };
  });
}

// A regular-expression pattern for one name token (already folded: lower case, plain letters) that also matches the token as it is written
// with accents or with the letters of LETTER_FOLD ("oyvind" matches "Øyvind", "gross" matches "Groß"). Built from the same table the tokens
// are folded with. mode: 'lower' (the letters as they are), 'cap' (first letter capital), 'upper' (all capitals).
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const VARIANTS = (() => {
  const m = {};
  const add = (base, ch) => { (m[base] ??= new Set()).add(ch); };
  for (let c = 0xc0; c <= 0x24f; c++) { const ch = String.fromCodePoint(c); const base = ch.normalize('NFD').replace(/\p{M}/gu, ''); if (/^[A-Za-z]$/.test(base)) add(base.toLowerCase(), ch); }
  for (const [ch, v] of Object.entries(LETTER_FOLD)) if (v.length === 1) { add(v, ch); add(v, ch.toUpperCase()); }
  return m;
})();
const MULTI = Object.entries(LETTER_FOLD).filter(([, v]) => v.length > 1).map(([ch, v]) => [v, ch]);
export function namePattern(token, mode = 'lower') {
  const chars = [...String(token)];
  let out = '';
  for (let i = 0; i < chars.length;) {
    const upper = mode === 'upper' || (mode === 'cap' && i === 0);
    const rest = chars.slice(i).join('');
    const multi = MULTI.find(([v]) => rest.startsWith(v));
    if (multi) {
      const [v, ch] = multi;
      out += `(?:${reEsc(upper ? (mode === 'upper' ? v.toUpperCase() : v[0].toUpperCase() + v.slice(1)) : v)}|${reEsc(upper ? ch.toUpperCase() : ch)})`;
      i += v.length;
      continue;
    }
    const c = chars[i];
    const lc = c.toLowerCase();
    const alts = [...(VARIANTS[lc] ?? [])].filter((x) => (x === x.toUpperCase() && x !== x.toLowerCase()) === upper);
    out += alts.length ? `[${reEsc(upper ? c.toUpperCase() : c)}${alts.map(reEsc).join('')}]` : reEsc(upper ? c.toUpperCase() : c);
    i++;
  }
  return out;
}
