// The checks on what goes into the contact book (docs/contact-book.md), kept apart from the store: pure functions of a text and the rule
// file (contacts.json), no files read, nothing written. English only, and a FLOOR: a principal still reads every item.
//   personalCheck      a person's life: an email, a phone number, a street address, and the words of contacts.json knowledge.refuse (always)
//                      and knowledge.refuseWithCue (only with a personal cue in the same sentence)
//   namesProblem       a person's name, or their words, in a text: a name on file at the bank, an honorific and a name, reported speech
//                      pinned on a named person, a long quotation
//   titleProblem       a job title: a closed vocabulary, never a name
//   redactPersonInBook the deletion request's own pass over a book (src/forget.mjs)
import { nameTokens, nameWords, namePattern } from './guard.mjs';

const str = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---- Normalising -----------------------------------------------------------------------------------------------------------------
// Compatibility forms (full-width letters, digits and the full-width at sign) become ordinary, invisible format characters (zero-width
// space, soft hyphen) are removed, and the Cyrillic and Greek letters that look like Latin ones are folded. The text that is STORED is
// normalised without the look-alike fold (normaliseStored): the same text a person typed, without hidden characters.
const LOOKALIKE = { а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', х: 'x', у: 'y', і: 'i', ї: 'i', ј: 'j', ѕ: 's', ԁ: 'd', ο: 'o', А: 'A', В: 'B', Е: 'E', К: 'K', М: 'M', Н: 'H', О: 'O', Р: 'P', С: 'C', Т: 'T', Х: 'X' };
const LOOKALIKE_RE = new RegExp(`[${Object.keys(LOOKALIKE).join('')}]`, 'g');
export const normaliseStored = (text) => String(text ?? '').normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ').trim();
export const normalise = (text) => normaliseStored(text).replace(LOOKALIKE_RE, (ch) => LOOKALIKE[ch]);
const foldMarks = (s) => String(s).normalize('NFKD').replace(/([A-Za-z])\p{M}+/gu, '$1').normalize('NFC');

// ---- An email, a phone number, an address --------------------------------------------------------------------------------------------
const TLD = '(?:com|org|net|edu|gov|mil|bank|us|uk|io|co|biz|info|test|example|invalid)';
const EMAIL = /[^\s@<>()]+@[^\s@<>()]+/;                                                                                      // also an address with no dot in the domain
const EMAIL_SPACED = /[A-Za-z][\w.+-]*\s*@\s*[A-Za-z][\w-]*(?:\s*\.\s*[A-Za-z][\w-]*)+/;                                       // jordan @ acmebank . test
const EMAIL_SPELLED = /[\w.+-]+\s*[[({<]?\s*\bat\b\s*[\])}>]?\s*[\w-]+(?:\s*[[({<]?\s*\bdot\b\s*[\])}>]?\s*[\w-]+)+/i;           // jordan at acmebank dot test
const EMAIL_AT_DOMAIN = new RegExp(`[\\w.+-]+\\s*[[({<]?\\s*\\bat\\b\\s*[\\])}>]?\\s*[\\w-]+(?:\\.[\\w-]+)*\\.${TLD}\\b`, 'i');   // jordan at acmebank.test
const DOT_DOMAIN = new RegExp(`\\b[\\w-]{2,}\\s*(?:[[({<]\\s*dot\\s*[\\])}>]|\\bdot\\b)\\s*${TLD}\\b`, 'i');                       // acmebank dot test
const DATE_FORMS = /\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g;
const MONEY = /\$\s?[\d,.]+|\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b/g;
const PHONE_RUN = /\+?\(?\d[\d\s().\/-]{4,}\d/g;                                                                               // digits with any of the usual separators between them
const SHORT_PHONE = /(?<![\d$,.-])\d{3}[\s.-]\d{4}(?!\d)/;                                                                     // 555 0100
const DIGIT_WORDS = /(?:\b(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)\b[\s,.-]*){7,}/i;                            // five five five, zero one zero ...
const YEAR = /^(?:19|20)\d\d$/;
function hasPhone(s) {
  if (DIGIT_WORDS.test(s)) return true;
  const t = s.replace(DATE_FORMS, ' ').replace(MONEY, ' ');
  if (SHORT_PHONE.test(t)) return true;
  for (const m of t.matchAll(PHONE_RUN)) {
    const groups = m[0].split(/\D+/).filter(Boolean);
    const digits = groups.join('').length;
    if (digits < 10 || digits > 15) continue;
    if (groups.length > 1 && groups.every((g) => YEAR.test(g))) continue;   // a list of years is not a number
    return true;
  }
  return /(?<![\d$,.])\d{10,15}(?![\d,.])/.test(t);
}
// Street words. A word that is also everyday English (way, place, court, lane, drive, trail) counts only with capitalised words around it
// ("42 Elm Way"), so "30 days on the way" and "12 loans in place" pass.
const STREET_SURE = new Set(['street', 'st', 'avenue', 'ave', 'road', 'rd', 'boulevard', 'blvd', 'terrace', 'parkway', 'pkwy', 'highway', 'hwy', 'circle']);
const STREET_PLAIN = new Set(['drive', 'dr', 'lane', 'ln', 'court', 'ct', 'way', 'place', 'pl', 'trail', 'trl', 'ter', 'cir', 'square', 'sq']);
const STREET = new RegExp(`(?<![\\d$,.])\\d{1,6}\\s+((?:[A-Za-z0-9.'-]+\\s+){1,4}?)(${[...STREET_SURE, ...STREET_PLAIN].join('|')})\\b\\.?`, 'gi');
const PO_BOX = /\b(?:P\.?\s?O\.?|Post\s+Office)\s*Box\s*#?\d+/i;
function hasAddress(s) {
  if (PO_BOX.test(s)) return true;
  for (const m of s.matchAll(STREET)) {
    const suffix = m[2].toLowerCase();
    if (STREET_SURE.has(suffix)) return true;
    if (/^[A-Z]/.test(m[2]) && m[1].trim().split(/\s+/).every((w) => /^[A-Z0-9]/.test(w))) return true;
  }
  return false;
}
// What a name field (--by) may not hold, and what no text may hold: an address, a number or a street.
export function contactDetail(text) {
  const s = normalise(text);
  if (EMAIL.test(s) || EMAIL_SPACED.test(s) || EMAIL_SPELLED.test(s) || EMAIL_AT_DOMAIN.test(s) || DOT_DOMAIN.test(s)) return 'email';
  if (hasPhone(s)) return 'phone';
  if (hasAddress(s)) return 'address';
  return null;
}
const DETAIL_REASON = {
  email: 'It contains an email address. An address belongs on the account (outbound account), not in an item.',
  phone: 'It contains a phone number, or a long run of digits. A phone number belongs on the account (outbound account); a loan, ticket or reference number does not belong in an item either: leave the number out.',
  address: 'It contains a street address. A business address belongs on the account (outbound account); the contact book holds the seat and the firm\'s dealings, not where anyone is.',
};

// ---- A person's life: the words -----------------------------------------------------------------------------------------------------
// Three outcomes, from three lists in contacts.json (knowledge):
//   refuse          words and phrases about a person's life that no business use needs. Refused; no override.
//   confirm         wording that is risky whatever surrounds it (surgery, mental health, treatment for, diagnosis, on leave for, had a baby, ...).
//                   Not stored unless a principal says it is not about a person (notPersonal), which is recorded on the item.
//   confirmWithCue  words that are usually business (hospital, church, funeral, rehab, child, son, daughter, mother, sick, ...). The same, but
//                   only when the sentence has a personal cue: he, she, him, his, her, hers, they, them, their (personalCues), a title word
//                   or "contact" (also personalCues), or when it opens with a bare verb with no subject (cueVerbs).
// ordinaryPhrases ("surgery center", "credit union", "funeral home", "child care", "family office") are taken out of the text before any of the
// lists is looked at. A plural, "s" or "'s" after a word counts as it; a term ending in * matches any ending ("bereav*").
const termRe = (t) => {
  const raw = normalise(t);
  const star = raw.endsWith('*');
  const body = escapeRe(star ? raw.slice(0, -1) : raw).replace(/ /g, '\\s+');
  return new RegExp(`(?<![\\p{L}\\p{N}])${body}${star ? '\\p{L}*' : "(?:['’]?s|es)?"}(?![\\p{L}\\p{N}])`, 'iu');
};
const splitRe = (t) => {   // one space inside a long word ("husb and")
  const w = normalise(t);
  if (w.length < 6 || /\s/.test(w) || w.endsWith('*')) return [];
  return [...w].slice(1).map((_, i) => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(w.slice(0, i + 1))}\\s${escapeRe(w.slice(i + 1))}(?:['’]?s|es)?(?![\\p{L}\\p{N}])`, 'iu'));
};
const variants = (s) => {
  const joined = s.replace(/(?<=\p{L})[-._*·•](?=\p{L})/gu, '');                                         // "hus-band", "w.i.f.e"
  const spaced = s.replace(/(?<![\p{L}\p{N}])(?:\p{L}[\s._-]){3,}\p{L}(?![\p{L}\p{N}])/gu, (m) => m.replace(/[\s._-]/g, ''));   // "h u s b a n d"
  return [...new Set([s, joined, spaced, spaced.replace(/(?<=\p{L})[-._*·•](?=\p{L})/gu, '')])];
};
const sentencesOf = (s) => s.split(/(?<=[.!?;:])\s+|\n+/).map((x) => x.trim()).filter(Boolean);
function hasCue(sentence, k) {
  const cues = new Set((k.personalCues ?? []).map((w) => w.toLowerCase()));
  const words = sentence.toLowerCase().split(/[^\p{L}']+/u).filter(Boolean).map((w) => w.replace(/['’]s$/, ''));
  return words.some((w) => cues.has(w)) || (k.cueVerbs ?? []).includes(words[0]);
}
const termList = (v) => (Array.isArray(v) ? v : []).filter((t) => str(t));
const tiers = (o) => Object.entries(o && typeof o === 'object' ? o : {}).map(([cat, terms]) => [cat, termList(terms)]);
export function personalCheck(text, rules) {
  const s = normalise(text);
  const c = rules?.contacts && typeof rules.contacts === 'object' && !Array.isArray(rules.contacts) ? rules.contacts : rules;
  const d = contactDetail(s);
  if (d) return { ok: false, tier: 'refuse', category: d, reason: DETAIL_REASON[d] };
  const k = c?.knowledge ?? {};
  const hit = (tier, cat, m) => ({ ok: false, tier, needsConfirmation: tier !== 'refuse', category: cat, match: m[0],
    reason: tier === 'refuse'
      ? `It contains "${m[0]}", a ${cat} term. An item describes the seat, how the bank decides and the firm's own dealings, never a person's life. Reword it.`
      : `It contains "${m[0]}", which can be about a person (${cat}) and is not stored yet. If it is about a person, reword it: say what the bank does or decides, not who someone is. If it is about the bank's business, say so by adding --not-personal.` });
  const plain = variants(s).map((v) => termList(k.ordinaryPhrases).reduce((t, ph) => t.replace(new RegExp(termRe(ph).source, 'giu'), ' '), v));
  for (const [cat, terms] of tiers(k.refuse)) for (const term of terms) {
    for (const v of plain) for (const re of [termRe(term), ...splitRe(term)]) { const m = re.exec(v); if (m) return hit('refuse', cat, m); }
  }
  for (const [cat, terms] of tiers(k.confirm)) for (const term of terms) {
    const re = termRe(term);
    for (const v of plain) { const m = re.exec(v); if (m) return hit('confirm', cat, m); }
  }
  for (const v of plain) for (const sentence of sentencesOf(v)) {
    if (!hasCue(sentence, k)) continue;
    for (const [cat, terms] of tiers(k.confirmWithCue)) for (const term of terms) { const m = termRe(term).exec(sentence); if (m) return hit('confirmWithCue', cat, m); }
  }
  return { ok: true };
}

// ---- A person's name, or their words -----------------------------------------------------------------------------------------------
const SPEECH = 'said|says|told|thinks|wants|believes|mentioned|stated|asked|confirmed|explained|insisted|prefers|promised|agreed|suggested'.split('|').map((v) => [...v].map((c) => `[${c}${c.toUpperCase()}]`).join('')).join('|');   // any case: "said", "SAID"
const NOT_A_NAME = new Set(['we', 'they', 'he', 'she', 'it', 'i', 'you', 'the', 'this', 'that', 'our', 'their', 'management', 'committee', 'board', 'bank', 'staff', 'credit', 'lending', 'someone', 'everyone', 'nobody', 'who', 'which']);
const foldText = (s) => foldMarks(normalise(s));
// ctx: { people: [[token, ...], ...] (the people on file at this bank now), words: Set (the words of the bank's own names) }
export function namesProblem(text, ctx, k = {}) {
  const f = foldText(text);
  for (const toks of ctx?.people ?? []) for (const t of toks) {
    const letters = [...t].length;
    if (letters < 2) continue;
    // A name on file counts when it is written as a name: capitalised, or in capitals. "Will Price" on file does not refuse "the bank
    // will sell if the price is right"; "Will Price said no" and "WILL PRICE SAID NO" are still refused. (A token with no case, as in
    // Chinese, matches as it is.)
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${letters === 2 && /^[a-z]+$/.test(t) ? namePattern(t, 'cap') : `(?:${namePattern(t, 'cap')}|${namePattern(t, 'upper')})`}(?![\\p{L}\\p{N}])`, 'u');
    const m = re.exec(f);
    if (m) return { what: 'name', word: m[0], reason: `It contains "${m[0]}", the name of a person at this bank. An item describes the seat, never the person: reword it ("the head of special assets", not a name).` };
  }
  if (/(?<![\p{L}\p{N}])(?:Mr|Mrs|Ms|Miss|Mx|Dr|Prof|Sir|Madam)\.?\s+\p{Lu}\p{L}/u.test(f)) return { what: 'honorific', reason: 'It has an honorific followed by a name (Mr, Dr, ...). An item describes the seat, never the person: leave the name out.' };
  const own = ctx?.words ?? new Set();
  const named = (w) => !!w && !NOT_A_NAME.has(w.toLowerCase()) && !own.has(w.toLowerCase());
  const speech = [
    ...f.matchAll(new RegExp(`(?<![\\p{L}])(\\p{Lu}[\\p{L}'’-]+)\\s+(?:${SPEECH})\\b`, 'gu')),
    ...f.matchAll(/(?<![\p{L}])(?:[Pp]er|[Aa]ccording to)\s+(\p{Lu}[\p{L}'’-]+)/gu),
  ];
  if (speech.some((m) => named(m[1]))) return { what: 'speech', reason: 'It puts words or opinions on a named person ("X said", "per X", "according to X"). Say "the bank said", or keep the person\'s own words in the source quote, which is never handed to a later step.' };
  const limit = Number.isInteger(k.quoteWordLimit) ? k.quoteWordLimit : 6;
  for (const m of f.matchAll(/["“„«]([^"”»]+)["”»]|‘([^’]+)’/g)) {
    const n = (m[1] ?? m[2]).trim().split(/\s+/).filter(Boolean).length;
    if (n >= limit) return { what: 'quote', reason: `It quotes ${n} words in a row (the limit is ${limit}). The contact's own words belong in the source quote, which is never handed to a later step. Give the point in your own words here.` };
  }
  return null;
}

// ---- A job title ------------------------------------------------------------------------------------------------------------------
// A closed vocabulary: every word must be in the job-word, area-word or connective lists of contacts.json (or be a word of a seat's
// titleKeywords), and at least one must be a job word. A name cannot be made of them.
export function titleProblem(title, ctx, k, seats = []) {
  const f = foldText(title);
  for (const toks of ctx?.people ?? []) {
    const have = new Set(nameTokens(f));
    if (toks.length && toks.every((w) => have.has(w))) return { what: 'name', reason: 'The job title names a person at this bank. Give the job (Head of loan review), never a name.' };
  }
  const kw = seats.flatMap((s) => s.titleKeywords ?? []).flatMap((w) => nameWords(w));
  const job = new Set([...(k.titleWords ?? []).map((w) => w.toLowerCase()), ...kw]);
  const known = new Set([...job, ...(k.titleAreaWords ?? []).map((w) => w.toLowerCase()), ...(k.titleConnectives ?? []).map((w) => w.toLowerCase())]);
  const words = f.toLowerCase().replace(/&/g, ' and ').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const odd = words.find((w) => !known.has(w));
  if (odd) return { what: 'word', word: odd, reason: `The word "${odd}" is not in the job-word lists (contacts.json knowledge.titleWords, titleAreaWords, titleConnectives). A title is made of job words only, never a name. If "${odd}" is a real job word, a principal can add it to the list.` };
  if (!words.some((w) => job.has(w))) return { what: 'job', reason: `The job title needs a job word (${(k.titleWords ?? []).slice(0, 5).join(', ')}, ...; contacts.json knowledge.titleWords). A title, never a name.` };
  return null;
}

// ---- A deletion request: the book's own pass --------------------------------------------------------------------------------------------
// Replaces, in every free-text field of a book: the full name in either order, with a middle initial, run together or separated by a dot,
// a hyphen or an underscore; an initial and the surname ("J. Sample", "J Sample", "jsample"); the first name and the initial of the
// surname ("jordans"). With `tokens`, also each name token on its own (three letters or more, whole word, capitalised). Letters with
// accents match with or without them. Fields that hold ids, dates, codes or a principal's name are left alone.
const SEP = '[\\s._\'’-]';
const GAP = `(?:${SEP}{1,3}\\p{L}\\.?)?${SEP}{0,3}`;
const SKIP = /^(id|kind|status|person|personAlt|accountId|channel|type|who|seat|seatRef|proposalId|supersededBy|index|nextId|forgotten)$|By$|At$|On$|Date$/;
// One code point in, one code point out (an emoji is one code point, two UTF-16 units: it is never cut in half).
const foldChar = (c) => Array.from(c.normalize('NFD').replace(/\p{M}/gu, ''))[0] ?? c;
export function redactPersonInBook(doc, name, replacement, { tokens = false } = {}) {
  const toks = nameTokens(name);
  if (!toks.length) return doc;
  const first = toks[0];
  const last = toks.at(-1);
  const E = (t) => namePattern(t, 'lower');   // letters with accents, and the letters of the fold table, are found as they are written
  const B = (body) => `(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`;
  const src = [B(toks.map(E).join(GAP))];
  if (toks.length >= 2) {
    src.push(B(`${E(last)},?\\s+${toks.slice(0, -1).map(E).join(GAP)}`));
    if (/^\p{L}/u.test(first)) src.push(B(`${E([...first][0])}\\.?${SEP}{0,2}${E(last)}`));
    src.push(B(`${E(first)}[._]?${E([...last][0])}\\.?`));   // "jordans", "jordan.s"
    if (tokens) src.push(B(`${E(first)}${SEP}{1,2}${E([...last][0])}\\.?`));   // "Jordan S.", at the bank
  }
  const full = src.map((x) => new RegExp(x, 'giu'));
  const one = tokens ? toks.filter((t) => [...t].length >= 3).map((t) => new RegExp(B(`(?:${namePattern(t, 'cap')}|${namePattern(t, 'upper')})`), 'gu')) : [];
  // At the bank, also the capital initials written alone: "J.S.", "J. S.", "JS".
  const i1 = [...first][0].toUpperCase();
  const i2 = [...last][0].toUpperCase();
  if (tokens && toks.length >= 2 && /^[A-Z]$/.test(i1) && /^[A-Z]$/.test(i2)) one.push(new RegExp(B(`${i1}\\.?\\s?${i2}\\.?`), 'gu'));
  const cleanText = (v) => {
    const base = v.normalize('NFC');
    const folded = Array.from(base, foldChar).join('');
    const hay = folded.length === base.length ? folded : base;   // never give the text back untouched: if the fold changed its length, look in the text as written
    const ranges = [];
    for (const re of [...full, ...one]) for (const m of hay.matchAll(re)) ranges.push([m.index, m.index + m[0].length]);
    if (!ranges.length) return v;
    ranges.sort((p, q) => p[0] - q[0]);
    const merged = [];
    for (const r of ranges) { const l = merged.at(-1); if (l && r[0] <= l[1]) l[1] = Math.max(l[1], r[1]); else merged.push([...r]); }
    let out = '';
    let at = 0;
    for (const [a, b] of merged) { out += base.slice(at, a) + replacement; at = b; }
    return out + base.slice(at);
  };
  const walk = (v, key) => {
    if (typeof v === 'string') return SKIP.test(key ?? '') ? v : cleanText(v);
    if (Array.isArray(v)) return v.map((x) => walk(x, key));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k2, x]) => [k2, SKIP.test(k2) ? x : walk(x, k2)]));
    return v;
  };
  return walk(doc, '');
}
