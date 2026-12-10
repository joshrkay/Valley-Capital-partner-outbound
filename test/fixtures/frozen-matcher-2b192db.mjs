// FROZEN COPY. Do not edit, do not "fix", do not update to follow the engine.
//
// This is `personMatcher` exactly as it was at commit 2b192db (src/forget.mjs), with the three small guard helpers it uses (`norm`, `nameTokens`,
// `normName`, from src/guard.mjs at the same commit) and the few one-line helpers it uses, copied unchanged (`personMatcher` and `nameTokens` are exported so the test can see which words the old matcher saw in a name).
//
// Why it is kept: the matcher that finds a person's name in text when they ask to be forgotten has been rebuilt several times (accents, other
// scripts, page addresses). That commit's matcher is the last one that was simple enough to be checked by eye, and every rebuild since has had to
// do at least what it did. `test/forget-differential.test.mjs` runs this copy and the current `personMatcher` side by side over thousands of random
// names and texts: what this copy redacts, the current one must redact too, and what the current one redacts beyond it must be a variant of the
// same words or a page-address segment. If that test fails, fix the current matcher; changing this file would defeat the test.
import { REDACTED } from '../../src/store.mjs';

const norm = (s) => String(s ?? '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
const HONORIFICS = new Set(['mr', 'mrs', 'ms', 'miss', 'mx', 'dr', 'prof', 'sir', 'jr', 'sr', 'ii', 'iii', 'iv', 'esq', 'phd', 'cpa', 'cfa']);
export const nameTokens = (name) => norm(name).split(' ').filter((t) => t.length > 1 && !HONORIFICS.has(t));
const normName = (name) => nameTokens(name).join(' ');
const str = (v) => (typeof v === 'string' ? v.trim() : '');
const lower = (v) => str(v).toLowerCase();
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---- Finding a person in text ---------------------------------------------------------------------------------------------------
// Levels: 'contact' (address, phone, street address), 'strong' (those and the full name, as written, reversed, or as a page slug), and
// 'weak' (those and a first or last name alone, capitalized, unless the word is part of the institution's own name).
export function personMatcher({ name = '', email = '', phone = '', mailingAddress = '' }, { institutionNames = [] } = {}) {
  const toks = nameTokens(name);
  const instToks = new Set(institutionNames.flatMap((n) => norm(n).split(' ')).filter(Boolean));
  const contact = [];
  if (lower(email)) contact.push(`(?<![A-Za-z0-9._%+-])${esc(lower(email))}(?![A-Za-z0-9-])`);
  const digits = String(phone ?? '').replace(/\D/g, '');
  if (digits.length >= 7) contact.push(`(?<!\\d)${digits.split('').join('[\\s().+-]{0,3}')}(?!\\d)`);
  const addr = String(mailingAddress ?? '').trim().replace(/\s+/g, ' ');
  if (addr.length >= 8) contact.push(addr.split(' ').map(esc).join('\\s+'));
  const names = [];
  const gap = '(?:[\\W_]{1,3}[a-z]\\.?)?[\\W_]{0,3}';   // a space, a hyphen, an underscore, nothing ("jordansample"), or a middle initial
  if (toks.length >= 2) {
    names.push(`(?<![a-z0-9])${toks.map(esc).join(gap)}(?![a-z0-9])`);
    names.push(`(?<![a-z0-9])${esc(toks.at(-1))},?\\s+${toks.slice(0, -1).map(esc).join(gap)}(?![a-z0-9])`);   // "Sample, Jordan"
  } else if (toks.length === 1) names.push(`(?<![a-z0-9])${esc(toks[0])}(?![a-z0-9])`);
  const single = toks.filter((t) => !instToks.has(t)).map((t) => `(?<![A-Za-z0-9])(?:${esc(t[0].toUpperCase() + t.slice(1))}|${esc(t.toUpperCase())})(?![A-Za-z0-9])`);
  const mk = (srcs, flags) => srcs.map((s) => new RegExp(s, flags));
  const sets = {
    contact: mk(contact, 'gi'),
    strong: [...mk(contact, 'gi'), ...mk(names, 'gi')],
    weak: [...mk(contact, 'gi'), ...mk(names, 'gi'), ...mk(single, 'g')],
  };
  const tests = Object.fromEntries(Object.entries(sets).map(([k, rs]) => [k, rs.map((r) => new RegExp(r.source, r.flags.replace('g', '')))]));
  const full = normName(name);
  return {
    redact: (text, level) => sets[level].reduce((t, re) => t.replace(re, REDACTED), String(text)),
    mentions: (text, level) => tests[level].some((re) => re.test(String(text))),
    // A person record (a people list entry, a known-list row) is about them: their address, or their name (by level).
    isName(s, level) {
      if (level === 'contact' || !full) return false;
      if (normName(s) === full) return true;
      if (level !== 'weak') return false;
      const ts = nameTokens(s);
      return ts.length > 0 && ts.every((t) => toks.includes(t) && !instToks.has(t));
    },
    isEmail: (s) => !!lower(email) && lower(s) === lower(email),
  };
}
