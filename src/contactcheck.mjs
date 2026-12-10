// The checks on what goes into the contact book (docs/contact-book.md), kept apart from the store: pure functions of a text and the rule
// file (contacts.json), no files read, nothing written. English only. They are a REMINDER to the principal who is typing, not a wall: a word
// list cannot recognise every way of writing something personal. The walls are elsewhere (the load lists, what knownFor returns, a deletion
// request that removes whole items). What is exact here: contact details are refused by pattern, and anything a list flags is stored only
// with a deliberate, recorded flag (notPersonal).
//   contactDetail      an email address, a phone number, a street address: refused, no override
//   personalCheck      wording about a person's life: knowledge.confirm (wherever it is) and knowledge.confirmWithCue (only with a personal cue in
//                      the sentence or the one before it). A hit is stored only with the flag.
//   namesProblem       a person's name, or their words, in a text: a name on file at the bank written as a name, an honorific and a name, reported
//                      speech pinned on a named person, a long quotation. The same flag.
//   titleProblem       a job title: a closed vocabulary, never a name
//   namesPerson        does an item name this person (a deletion request, src/forget.mjs)?
import { nameTokens, nameWords, namePattern, foldText as guardFold } from './guard.mjs';

const str = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---- Normalising -----------------------------------------------------------------------------------------------------------------
// Compatibility forms (full-width letters, digits and the full-width at sign) become ordinary, invisible format characters (zero-width
// space, soft hyphen) are removed, and the Cyrillic and Greek letters that look like Latin ones are folded. The text that is STORED is
// normalised without the look-alike fold (normaliseStored): the same text a person typed, without hidden characters.
const LOOKALIKE = { а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', х: 'x', у: 'y', і: 'i', ї: 'i', ј: 'j', ѕ: 's', ԁ: 'd', ο: 'o', ѡ: 'w', ϲ: 'c', ɡ: 'g', ӏ: 'l', ᴄ: 'c', ᴅ: 'd', ᴇ: 'e', ɪ: 'i', ᴏ: 'o', ᴜ: 'u', ѵ: 'v', ј: 'j', А: 'A', В: 'B', Е: 'E', К: 'K', М: 'M', Н: 'H', О: 'O', Р: 'P', С: 'C', Т: 'T', Х: 'X' };
const LOOKALIKE_RE = new RegExp(`[${Object.keys(LOOKALIKE).join('')}]`, 'g');
// Control characters (ESC, backspace, NUL, DEL, the C1 range) become a space; format characters (zero-width, soft hyphen) are removed.
export const normaliseStored = (text) => String(text ?? '').normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\p{Cc}/gu, ' ').replace(/\s+/g, ' ').trim();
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
const PHONE_RUN = /\+?\(?\d[\d\s().\/_·−~:|\\・‧*-]{4,}\d/g;                                                                               // digits with any of the usual separators between them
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
// ---- Contact details in an ITEM's text: two tiers -------------------------------------------------------------------------------------------
// contactDetail (above) stays strict: it is used for the name fields and for the people directory. For the text of an item there are two tiers.
//   Refused, flag or no flag: an email address in real syntax (after NFKC and after %40, &#64;, &#x40; and &commat; are read as @; a domain with
//   a dot may start with a letter or a digit ("jordan@53.com"), one without a dot must start with a letter, so "note@85" is not one; an address in
//   brackets ("jordan@[192.0.2.1]") and "jordan @ samplebank.com" with spaces around the @ and a real domain count too), and a phone-shaped number (any Unicode decimal digit counts as its ASCII digit, any dash is a
//   separator): 10 to 15 digits in a run that is one long group, or starts with a plus, or has a bracketed area code, or is at most five groups
//   ending in a group of four digits or more; or the seven-digit 3-4 form. "Branches 101 102 103 104 105 are closing" is not a phone number.
//   Needs the flag, never refused: ten to fifteen digits in groups of four or fewer that are not phone-shaped ("555 867 53 09", "5 5 5 8 6 7 5 3 0 9"),
//   with a space, _ · − ~ : | \ ・ or the usual marks between the digits; "Branches 101 102 103 104 105 are closing" is stored under the flag.
//   Needs the flag, never refused: anything spelled out to get round that ("at ... dot ..."; digits as words), a street address or a PO box.
//   That is a reminder, not a wall: what is spelled out is stored under the flag, with who and when.
const digitValue = (c) => { const cp = c.codePointAt(0); let z = cp; while (/\p{Nd}/u.test(String.fromCodePoint(z - 1))) z--; return (cp - z) % 10; };
const asciiDigits = (s) => s.replace(/\p{Nd}/gu, (c) => (c >= '0' && c <= '9' ? c : String(digitValue(c)))).replace(/\p{Pd}/gu, '-');
const AT_CODES = /%40|&#0*64;|&#x0*40;|&commat;/gi;
// A domain is written in any script ("service@école.fr", "service@例子.公司"); an address literal may carry the "IPv6:" tag ("service@[IPv6:2001:db8::1]").
const REAL_EMAIL = /[^\s@<>()[\]]+@(?:\p{L}[\p{L}\p{M}0-9-]*(?:\.[\p{L}\p{M}0-9-]+)*|[0-9][\p{L}\p{M}0-9-]*(?:\.[\p{L}\p{M}0-9-]+)*\.\p{L}{2,}|\[(?:IPv6:)?[0-9A-Fa-f.:]+\])/iu;
const SPACED_REAL_EMAIL = /[\p{L}0-9][\p{L}\p{M}0-9_.+-]*\s*@\s*\p{L}[\p{L}\p{M}0-9-]*(?:\.[\p{L}\p{M}0-9-]+)*\.\p{L}{2,}(?![\p{L}\p{M}0-9_-])/u;   // jordan @ samplebank.com (spaces around the @, the domain written with real dots)
function realPhone(s) {
  const t = s.replace(DATE_FORMS, ' ').replace(MONEY, ' ');
  if (SHORT_PHONE.test(t)) return true;
  for (const m of t.matchAll(PHONE_RUN)) {
    const run = m[0];
    const groups = run.split(/\D+/).filter(Boolean);
    const digits = groups.join('').length;
    if (digits < 10 || digits > 15) continue;
    if (groups.length > 1 && groups.every((g) => YEAR.test(g))) continue;
    if (groups.length === 1 || run.startsWith('+') || /\(\d{2,4}\)/.test(run) || (groups.length <= 5 && groups.at(-1).length >= 4)) return true;
  }
  return false;
}
function writtenOutNumber(s) {
  const t = s.replace(DATE_FORMS, ' ').replace(MONEY, ' ');
  for (const m of t.matchAll(PHONE_RUN)) {
    const groups = m[0].split(/\D+/).filter(Boolean);
    const digits = groups.join('').length;
    if (digits < 10 || digits > 15 || groups.some((g) => g.length > 4)) continue;
    if (groups.length > 1 && groups.every((g) => YEAR.test(g))) continue;
    return true;
  }
  return false;
}
function streetAddress(s) {
  for (const m of s.matchAll(STREET)) if (/^[A-Z]/.test(m[2]) && m[1].trim().split(/\s+/).every((w) => /^[A-Z0-9]/.test(w))) return true;   // capitalised words and suffix, for every street word
  return false;
}
export function itemDetails(text) {
  const s = asciiDigits(normalise(text).replace(/%25/gi, '%').replace(/&amp;/gi, '&').replace(AT_CODES, '@'));
  if (REAL_EMAIL.test(s) || SPACED_REAL_EMAIL.test(s)) return { refuse: 'email' };
  if (realPhone(s)) return { refuse: 'phone' };
  if (EMAIL_SPACED.test(s) || EMAIL_SPELLED.test(s) || EMAIL_AT_DOMAIN.test(s) || DOT_DOMAIN.test(s)) return { flag: 'spelled out' };
  if (DIGIT_WORDS.test(s)) return { flag: 'digits as words' };
  if (writtenOutNumber(s)) return { flag: 'number written out' };
  if (PO_BOX.test(s) || streetAddress(s)) return { flag: 'street address' };
  return {};
}
const FLAG_REASON = {
  'spelled out': 'It spells out what looks like an email address ("at ... dot ..."). An address belongs on the account (outbound account), not in an item. If it is not a way to reach a person, add --not-personal; it is then stored with your name and the day.',
  'digits as words': 'It writes numbers as words in a row, which can be a phone number. A phone number belongs on the account (outbound account). If it is not a way to reach a person, add --not-personal; it is then stored with your name and the day.',
  'number written out': 'It has a run of digits (ten or more, in small groups) that looks like a phone number written out. A phone number belongs on the account (outbound account). If it is not a way to reach a person, add --not-personal; it is then stored with your name and the day.',
  'street address': 'It looks like a street address. A property\'s address is fine; where a person lives or works is not. If it is a property, add --not-personal; it is then stored with your name and the day. If it is a person\'s, leave it out.',
};
const DETAIL_REASON = {
  email: 'It contains an email address. An address belongs on the account (outbound account), not in an item.',
  phone: 'It contains a phone number, or a long run of digits. A phone number belongs on the account (outbound account); a loan, ticket or reference number does not belong in an item either: leave the number out.',
  address: 'It contains a street address. A business address belongs on the account (outbound account); the contact book holds the seat and the firm\'s dealings, not where anyone is.',
};

// ---- A person's life: the words -----------------------------------------------------------------------------------------------------
// Two lists in contacts.json (knowledge), both stored only with the principal's flag (notPersonal), which is recorded on the item. There is no
// list that refuses: what is refused is a contact detail (above).
//   confirm         wording about a person's life wherever it is (surgery, mental health, treatment for, diagnosis, on leave for, had a baby, ...).
//   confirmWithCue  words that are usually business (hospital, church, funeral, rehab, child, son, daughter, mother, sick, ...), flagged only when
//                   the sentence, or the one before it, has a personal cue: he, she, him, his, her, hers, they, them, their (personalCues), a title
//                   word or "contact" (also personalCues), or when it opens with a bare verb with no subject (cueVerbs).
// ordinaryPhrases ("surgery center", "credit union", "funeral home", "child care", "family office") are taken out of the text before any of the
// lists is looked at. A plural, "s" or "'s" after a word counts as it; a term ending in * matches any ending ("bereav*"); # in a term is any
// number ("turns #").
const termRe = (t) => {
  const raw = normalise(t);
  const star = raw.endsWith('*');
  const body = escapeRe(star ? raw.slice(0, -1) : raw).replace(/ /g, '\\s+').replace(/#/g, '\\d+');   // # is any number ("turns 40")
  return new RegExp(`(?<![\\p{L}\\p{N}])${body}${star ? '[\\p{L}\\p{N}]*' : "(?:['’]?s|es)?"}(?![\\p{L}\\p{N}])`, 'iu');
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
// The words only (no contact details): what personalCheck and itemTextCheck both end with.
function personalWords(text, rules) {
  const s = normalise(text);
  const c = rules?.contacts && typeof rules.contacts === 'object' && !Array.isArray(rules.contacts) ? rules.contacts : rules;
  const k = c?.knowledge ?? {};
  const hit = (tier, cat, m) => ({ ok: false, tier, needsConfirmation: true, category: cat, match: m[0],
    reason: `It contains "${m[0]}", which can be about a person (${cat}) and is not stored yet. If it is about a person, reword it: say what the bank does or decides, not who someone is. If it is about the bank's business, say so by adding --not-personal.` });
  // The words are looked for in a folded copy: accents and the letters of the guard's fold table are plain letters, look-alikes are Latin.
  const plain = variants(guardFold(s).replace(/[σς]/g, 'c')).map((v) => [...termList(k.ordinaryPhrases)].sort((p, q) => q.length - p.length).reduce((t, ph) => t.replace(new RegExp(termRe(ph).source, 'giu'), ' '), v));
  for (const [cat, terms] of tiers(k.confirm)) for (const term of terms) {
    for (const v of plain) for (const re of [termRe(term), ...splitRe(term)]) { const m = re.exec(v); if (m) return hit('confirm', cat, m); }
  }
  for (const v of plain) {
    const ss = sentencesOf(v);
    for (const [i, sentence] of ss.entries()) {
      if (!hasCue(sentence, k) && !(i > 0 && hasCue(ss[i - 1], k))) continue;   // the sentence before counts: "About the CCO. Out sick since June."
      for (const [cat, terms] of tiers(k.confirmWithCue)) for (const term of terms) { const m = termRe(term).exec(sentence); if (m) return hit('confirmWithCue', cat, m); }
    }
  }
  return { ok: true };
}

// The strict check (contact details by the strict patterns, then the words): the name fields' and the people directory's.
export function personalCheck(text, rules) {
  const d = contactDetail(normalise(text));
  if (d) return { ok: false, tier: 'refuse', category: d, reason: DETAIL_REASON[d] };
  return personalWords(text, rules);
}
// The check on the text of an item (and its quote): contact details in two tiers (above), then the words.
export function itemTextCheck(text, rules) {
  const d = itemDetails(text);
  if (d.refuse) return { ok: false, tier: 'refuse', category: d.refuse, reason: DETAIL_REASON[d.refuse] };
  if (d.flag) return { ok: false, tier: 'confirm', needsConfirmation: true, category: d.flag, reason: FLAG_REASON[d.flag] };
  return personalWords(text, rules);
}

// ---- A person's name, or their words -----------------------------------------------------------------------------------------------
const SPEECH = 'said|says|told|thinks|wants|believes|mentioned|stated|asked|confirmed|explained|insisted|prefers|promised|agreed|suggested'.split('|').map((v) => [...v].map((c) => `[${c}${c.toUpperCase()}]`).join('')).join('|');   // any case: "said", "SAID"
const FLAGTXT = " If it is about the bank's business (a name that is also an ordinary word, say), add --not-personal.";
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
    if (m) return { what: 'name', word: m[0], reason: `It contains "${m[0]}", the name of a person at this bank. An item describes the seat, never the person: reword it ("the head of special assets", not a name).${FLAGTXT}` };
  }
  if (/(?<![\p{L}\p{N}])(?:Mr|Mrs|Ms|Miss|Mx|Dr|Prof|Sir|Madam)\.?\s+\p{Lu}\p{L}/u.test(f)) return { what: 'honorific', reason: `It has an honorific followed by a name (Mr, Dr, ...). An item describes the seat, never the person: leave the name out.${FLAGTXT}` };
  const own = ctx?.words ?? new Set();
  const roles = ctx?.roles ?? new Set();   // "The CCO wants bids", "The committee said": a role is not a name
  const named = (w) => !!w && !NOT_A_NAME.has(w.toLowerCase()) && !own.has(w.toLowerCase()) && !roles.has(w.toLowerCase());
  const speech = [
    ...f.matchAll(new RegExp(`(?<![\\p{L}])(\\p{Lu}[\\p{L}'’-]+)\\s+(?:${SPEECH})\\b`, 'gu')),
    ...f.matchAll(/(?<![\p{L}])(?:[Pp]er|[Aa]ccording to)\s+(\p{Lu}[\p{L}'’-]+)/gu),
  ];
  if (speech.some((m) => named(m[1]))) return { what: 'speech', reason: 'It puts words or opinions on a named person ("X said", "per X", "according to X"). Say "the bank said", or keep the person\'s own words in the source quote, which is never handed to a later step.' + FLAGTXT };
  const limit = Number.isInteger(k.quoteWordLimit) ? k.quoteWordLimit : 6;
  for (const m of f.matchAll(/["“„«]([^"”»]+)["”»]|‘([^’]+)’/g)) {
    const n = (m[1] ?? m[2]).trim().split(/\s+/).filter(Boolean).length;
    if (n >= limit) return { what: 'quote', reason: `It quotes ${n} words in a row (the limit is ${limit}). The contact's own words belong in the source quote, which is never handed to a later step. Give the point in your own words here.${FLAGTXT}` };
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

// ---- A deletion request: does this item name the person? -------------------------------------------------------------------------------
// The words of a person's name as they are written on file: when a comma is followed by title words only ("Jordan Sample, Chief Credit
// Officer"), only the part before it, so Chief, Credit and Officer are not names.
export function personNameTokens(name, roles = new Set()) {
  const s = String(name ?? '');
  const comma = s.indexOf(',');
  if (comma >= 0) {
    const right = nameWords(s.slice(comma + 1));
    const left = nameTokens(s.slice(0, comma));
    if (left.length && right.length && right.every((w) => roles.has(w))) return left;
  }
  return nameTokens(s);
}
// The words of the vocabulary of titles (job words, area words, connectives, a seat's keywords): what a role is made of.
export function roleWordsOf(k = {}, seats = []) {
  return new Set([...(k.titleWords ?? []), ...(k.titleAreaWords ?? []), ...(k.titleConnectives ?? []), ...seats.flatMap((x) => x.titleKeywords ?? []).flatMap((w) => nameWords(w))].map((w) => String(w).toLowerCase()));
}
const SKIP = /^(id|kind|status|person|personAlt|accountId|channel|type|who|seat|seatRef|proposalId|supersededBy|index|nextId|forgotten)$|By$|At$|On$|Date$/;
const freeText = (v, key, out) => {
  if (typeof v === 'string') { if (!SKIP.test(key ?? '')) out.push(v); }
  else if (Array.isArray(v)) v.forEach((x) => freeText(x, key, out));
  else if (v && typeof v === 'object') for (const [k2, x] of Object.entries(v)) if (!SKIP.test(k2)) freeText(x, k2, out);
  return out;
};
// A name token written as a name (capitalised or in capitals, with or without a possessive), or dotted initials ("J.S.", "J. S."), in any free-text
// field of an item. Bare initials without dots ("JS") are not recognised. A copy of the text is folded first, so a zero-width character, a soft
// hyphen or mathematical letters cannot hide a name.
export function namesPerson(item, name, roles) {
  const toks = personNameTokens(name, roles).filter((t) => [...t].length >= 2);
  if (!toks.length) return false;
  const B = (body) => new RegExp(`(?<![\p{L}\p{N}])${body}(?![\p{L}\p{N}])`, 'u');
  const res = toks.map((t) => B(/^[a-z]+$/.test(t) && t.length === 2 ? namePattern(t, 'cap') : `(?:${namePattern(t, 'cap')}|${namePattern(t, 'upper')})`));
  const all = personNameTokens(name, roles);
  const i1 = [...(all[0] ?? '')][0]?.toUpperCase();
  const i2 = [...(all.at(-1) ?? '')][0]?.toUpperCase();
  if (all.length >= 2 && /^[A-Z]$/.test(i1 ?? '') && /^[A-Z]$/.test(i2 ?? '')) res.push(B(`${i1}\\.\\s?${i2}\\.?`));
  return freeText(item, '', []).some((t) => { const f = foldText(t); return res.some((re) => re.test(f)); });
}
